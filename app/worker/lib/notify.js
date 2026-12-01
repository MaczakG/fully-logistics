// What a client gets from us (constants NOTIFICATIONS, the Értesítések tab of the client's page):
// the settings with their defaults, the recipients, and the scheduled reports. The reports go out
// from the hourly job at the hour set for them (Budapest time): daily every day, weekly on Monday,
// monthly on the 1st; a report with nothing in it (no low stock, nothing shipped) is not sent.
// The e-mails go through the outgoing e-mail queue (emails table) like every other notice.

import { all, first, getSetting, run } from './db.js';
import { NOTIFICATIONS } from './constants.js';
import { storeFile } from './files.js';
import { budapestClock, budapestDate } from './time.js';
import { buildReport } from './reports.js';

export const notificationOf = (kind) => NOTIFICATIONS.find((n) => n.kind === kind);

export const defaultsOf = (n) => ({
  kind: n.kind,
  enabled: !!n.event,
  frequency: n.event ? 'immediate' : n.defaults.frequency,
  format: n.event ? '' : n.defaults.format,
  hour: n.event ? null : n.defaults.hour,
  threshold: n.threshold ? n.threshold.default : null,
  recipients: '',
  last_sent_on: null,
});

// Every notification of a client, saved or default.
export async function notificationSettings(db, clientId) {
  const saved = Object.fromEntries((await all(db, 'SELECT * FROM client_notifications WHERE client_id = ?', clientId)).map((r) => [r.kind, r]));
  return NOTIFICATIONS.map((n) => {
    const s = saved[n.kind];
    return s ? { ...defaultsOf(n), ...s, enabled: !!s.enabled, client_id: undefined, updated_at: undefined } : defaultsOf(n);
  });
}

export async function notificationSetting(db, clientId, kind) {
  return (await notificationSettings(db, clientId)).find((s) => s.kind === kind);
}

// The addresses: the ones set for the notification, else the client's notification e-mail.
export const recipientsOf = (setting, client) => (setting.recipients || '').trim() || (client.email || '').trim();

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const letter = (text, company) => `<p>Tisztelt Partnerünk!</p><p>${esc(text)}</p><p>Üdvözlettel:<br>${esc(company || 'Fully Logistics')}</p>`;

// Builds a report and puts it in the e-mail queue with the file attached. -> { sent, empty, emailId }
export async function sendReport(ctx, client, setting, { day = budapestDate(), force = false } = {}) {
  const db = ctx.env.DB;
  const report = await buildReport(db, client, setting, { day });
  if (report.empty && !force) return { sent: false, empty: true };
  const to = recipientsOf(setting, client);
  const company = ((await getSetting(db, 'company', {})) || {}).name;
  const docId = await storeFile(ctx, { clientId: client.id, kind: 'report', filename: report.filename, contentType: report.contentType, body: report.body });
  const res = await run(db, `INSERT INTO emails (client_id, to_address, subject, body, attachments, status, ref_type, ref_id)
    VALUES (?, ?, ?, ?, ?, ?, 'notification', NULL)`, client.id, to, report.subject, letter(report.text, company), JSON.stringify([docId]), to ? 'queued' : 'skipped');
  return { sent: !!to, empty: report.empty, emailId: res.meta.last_row_id, documentId: docId };
}

// Fogyó készlet, at once: after a reservation (MR4) or an arrival (BT9) the articles are checked;
// the first time an article's free stock is below its threshold (its own, else the client's
// default), the client gets a notice if it asked for it at once. alert_low remembers the notice
// until the free stock is back at the threshold.
export async function lowStockAlert(ctx, productIds) {
  const db = ctx.env.DB;
  const ids = [...new Set((productIds || []).filter(Boolean))];
  if (!ids.length) return [];
  const products = await all(db, `SELECT p.id, p.client_id, p.sku, p.name, p.alert_qty, p.alert_low, c.code AS client_code, c.name AS client_name, c.email,
      (SELECT COALESCE(SUM(s.qty), 0) FROM stock s WHERE s.product_id = p.id AND s.status = 'available')
        - (SELECT COALESCE(SUM(r.qty), 0) FROM reservations r JOIN stock s ON s.id = r.stock_id WHERE s.product_id = p.id) AS free
    FROM products p JOIN clients c ON c.id = p.client_id WHERE p.active = 1 AND p.id IN (${ids.map(() => '?').join(', ')})`, ...ids);
  const settings = new Map();
  const sent = [];
  for (const p of products) {
    if (!settings.has(p.client_id)) settings.set(p.client_id, await notificationSetting(db, p.client_id, 'low_stock'));
    const s = settings.get(p.client_id);
    const limit = p.alert_qty ?? s.threshold;
    if (limit == null) continue;
    const low = Math.max(0, p.free) < limit;
    if (!low) {
      if (p.alert_low) await run(db, 'UPDATE products SET alert_low = 0 WHERE id = ?', p.id);
      continue;
    }
    if (p.alert_low) continue;
    await run(db, 'UPDATE products SET alert_low = 1 WHERE id = ?', p.id);
    if (!s.enabled || s.frequency !== 'immediate') continue;
    const to = recipientsOf(s, p);
    const company = ((await getSetting(db, 'company', {})) || {}).name;
    await run(db, `INSERT INTO emails (client_id, to_address, subject, body, attachments, status, ref_type, ref_id)
      VALUES (?, ?, ?, ?, '[]', ?, 'product', ?)`, p.client_id, to, `Fogyó készlet: ${p.sku} ${p.name}`,
    letter(`A(z) ${p.sku} ${p.name} szabad készlete ${Math.max(0, p.free)} db, a küszöb (${limit} db) alá esett. Érdemes utánrendelni.`, company), to ? 'queued' : 'skipped', p.id);
    sent.push(p.sku);
  }
  return sent;
}

// The hourly job: every report due at this hour that has not gone out today.
export async function runNotifications(env, now = new Date()) {
  const at = now instanceof Date ? now : new Date(now);
  const db = env.DB;
  const ctx = { env, user: null };
  const { hour, weekday } = budapestClock(at);
  const day = budapestDate(at);
  const due = await all(db, `SELECT n.*, c.name, c.code, c.email FROM client_notifications n JOIN clients c ON c.id = n.client_id
    WHERE n.enabled = 1 AND c.active = 1 AND n.frequency IN ('daily', 'weekly', 'monthly') AND n.hour = ?
      AND (n.last_sent_on IS NULL OR n.last_sent_on <> ?)`, hour, day);
  const out = [];
  for (const s of due) {
    if (s.frequency === 'weekly' && weekday !== 1) continue;
    if (s.frequency === 'monthly' && day.slice(8) !== '01') continue;
    const client = { id: s.client_id, name: s.name, code: s.code, email: s.email };
    try {
      const r = await sendReport(ctx, client, s, { day });
      await run(db, 'UPDATE client_notifications SET last_sent_on = ? WHERE client_id = ? AND kind = ?', day, s.client_id, s.kind);
      out.push({ client: s.code, kind: s.kind, ...r });
    } catch (err) {
      console.error(`notification ${s.kind} for ${s.code} failed`, err && err.stack ? err.stack : err);
      out.push({ client: s.code, kind: s.kind, error: String(err && err.message) });
    }
  }
  return out;
}

export const clientById = (db, id) => first(db, 'SELECT id, code, name, email FROM clients WHERE id = ?', id);
