// Értesítések tab of the client's page: what the client gets from us, how often, in which format,
// to whom (lib/notify.js, constants NOTIFICATIONS). The leads set it; a sample of a report can be
// downloaded or sent right away.
//
//   GET  /api/clients/:id/notifications                 every notification with its setting
//   PUT  /api/clients/:id/notifications                 { items: [{ kind, enabled, frequency, format, hour, threshold, recipients }] }
//   GET  /api/clients/:id/notifications/:kind/sample    the report as it would go out now (download)
//   POST /api/clients/:id/notifications/:kind/send      into the e-mail queue now

import { batch, stmt } from '../lib/db.js';
import { badRequest, download, notFound } from '../lib/http.js';
import { LEADS } from '../lib/perm.js';
import { NOTIFICATIONS } from '../lib/constants.js';
import { audit } from '../lib/audit.js';
import { nowIso } from '../lib/time.js';
import { buildReport } from '../lib/reports.js';
import { clientById, notificationOf, notificationSettings, sendReport } from '../lib/notify.js';
import { registerJob } from '../cron.js';
import { runNotifications } from '../lib/notify.js';

registerJob('5 * * * *', 'notifications', (env) => runNotifications(env));

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

async function clientOf(ctx) {
  const id = Number(ctx.params.id);
  const c = id > 0 ? await clientById(ctx.env.DB, id) : null;
  if (!c) throw notFound('Az ügyfél nem található.');
  return c;
}

function checked(item) {
  const n = notificationOf(item.kind);
  if (!n) throw badRequest(`Ismeretlen értesítés: ${item.kind}.`);
  const errors = {};
  const out = { kind: n.kind, enabled: !!item.enabled, frequency: 'immediate', format: '', hour: null, threshold: null, recipients: '' };
  if (!n.event) {
    out.frequency = n.frequencies.includes(item.frequency) ? item.frequency : (errors.frequency = 'Válassz gyakoriságot.', n.defaults.frequency);
    out.format = n.formats.includes(item.format) ? item.format : (errors.format = 'Válassz formátumot.', n.defaults.format);
    const hour = Number(item.hour);
    out.hour = Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : (errors.hour = 'Óra 0 és 23 között.', n.defaults.hour);
  }
  if (n.threshold) {
    const empty = item.threshold == null || item.threshold === '';
    const t = Number(item.threshold);
    if (empty && n.threshold.optional) out.threshold = null;
    else out.threshold = Number.isInteger(t) && t >= 1 && t <= 100000 ? t : (errors.threshold = 'Pozitív egész szám.', n.threshold.default);
  }
  const list = String(item.recipients || '').split(/[\s,;]+/).filter(Boolean);
  if (list.some((a) => !EMAIL.test(a))) errors.recipients = 'Érvénytelen e-mail cím.';
  out.recipients = list.join(', ');
  return { out, errors };
}

export function register(r) {
  r.get('/api/clients/:id/notifications', async (ctx) => {
    const c = await clientOf(ctx);
    return { client_email: c.email || '', items: await notificationSettings(ctx.env.DB, c.id) };
  }, { roles: LEADS });

  r.put('/api/clients/:id/notifications', async (ctx) => {
    const db = ctx.env.DB;
    const c = await clientOf(ctx);
    const body = await ctx.body();
    const items = Array.isArray(body && body.items) ? body.items : [];
    const fields = {};
    const rows = items.map((item) => {
      const { out, errors } = checked(item);
      for (const [k, v] of Object.entries(errors)) fields[`${out.kind}.${k}`] = v;
      return out;
    });
    if (Object.keys(fields).length) throw badRequest('Ellenőrizd a megjelölt beállításokat.', fields);
    await batch(db, rows.map((x) => stmt(db, `INSERT INTO client_notifications (client_id, kind, enabled, frequency, format, hour, threshold, recipients, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (client_id, kind) DO UPDATE SET enabled = excluded.enabled, frequency = excluded.frequency, format = excluded.format,
        hour = excluded.hour, threshold = excluded.threshold, recipients = excluded.recipients, updated_at = excluded.updated_at`,
    c.id, x.kind, x.enabled ? 1 : 0, x.frequency, x.format, x.hour, x.threshold, x.recipients, nowIso())));
    await audit(ctx, { module: 'clients', action: 'notifications', entity: 'client', entityId: c.id, summary: `Értesítések beállítva: ${c.name}`,
      details: rows.filter((x) => x.enabled).map((x) => x.kind) });
    return { client_email: c.email || '', items: await notificationSettings(db, c.id) };
  }, { roles: LEADS });

  const reportSetting = async (ctx, c) => {
    const s = (await notificationSettings(ctx.env.DB, c.id)).find((x) => x.kind === ctx.params.kind);
    if (!s || !notificationOf(s.kind) || notificationOf(s.kind).event) throw notFound('Ennek az értesítésnek nincs jelentése.');
    return s;
  };

  r.get('/api/clients/:id/notifications/:kind/sample', async (ctx) => {
    const c = await clientOf(ctx);
    const report = await buildReport(ctx.env.DB, c, await reportSetting(ctx, c));
    return download(report.body, report.filename, report.contentType);
  }, { roles: LEADS });

  r.post('/api/clients/:id/notifications/:kind/send', async (ctx) => {
    const c = await clientOf(ctx);
    const s = await reportSetting(ctx, c);
    const res = await sendReport(ctx, c, s, { force: true });
    await audit(ctx, { module: 'clients', action: 'notifications', entity: 'client', entityId: c.id, summary: `Jelentés kiküldve most: ${notificationOf(s.kind).label}` });
    return res;
  }, { roles: LEADS });
}

export const KINDS = NOTIFICATIONS.map((n) => n.kind);
