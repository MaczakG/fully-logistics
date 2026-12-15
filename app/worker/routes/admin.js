// Teendők, logs, stock overview, settings.
//
//   GET  /api/todos?status=&kind=        the shift lead's to-dos (staff), or the client's own (portal)
//   POST /api/todos/:id/close            closes a to-do with a decision (shift lead; client: own)
//   GET  /api/stock?q=&client_id=&status=&location=     stock rows with location, unit, product
//   GET  /api/movements · GET /api/scans                the logs (0. Naplózás)
//   GET  /api/emails                                    e-mails to clients (ÁT9, VR8)
//   GET PUT /api/settings                               company, rules (cut-off, putaway hours, VR7 buttons), e-mail sending
//   POST /api/settings/email-test                       a test e-mail to the signed-in user (Mailgun)

import { all, first, getSetting, run, setSetting } from '../lib/db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { ADMIN, EVERYONE, LEADS, todoRightsSql } from '../lib/perm.js';
import { nowIso } from '../lib/time.js';
import { maskCredentials } from '../lib/crypto.js';
import { mailSettings, saveMailSettings, sendMail, sendQueued } from '../lib/mail.js';
import { registerJob } from '../cron.js';

// The queued e-mails go out every 10 minutes once sending is set up (lib/mail.js).
registerJob('*/10 * * * *', 'emails', (env) => sendQueued(env));

const mailOut = (conf) => ({ ...conf.settings, api_key: maskCredentials({ k: conf.apiKey }).k, configured: conf.configured });
const DOMAIN = /^(?=.{3,200}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

const like = (q) => `%${String(q || '').trim()}%`;

export function register(r) {
  /* ---------------- to-dos */
  r.get('/api/todos', async (ctx) => {
    const client = ctx.user.role_key === 'client';
    const status = ctx.query.get('status') || 'open';
    const own = client ? { sql: '', args: [] } : todoRightsSql(ctx);
    const where = [client ? "t.audience = 'client' AND t.client_id = ?" : `t.audience = 'shift_lead'${own.sql}`];
    const args = client ? [ctx.user.client_id] : [...own.args];
    if (status !== 'all') { where.push('t.status = ?'); args.push(status); }
    const kind = ctx.query.get('kind');
    if (kind) { where.push('t.kind = ?'); args.push(kind); }
    const rows = await all(ctx.env.DB, `SELECT t.*, c.name AS client_name, u.name AS decided_by_name,
        CASE t.ref_type WHEN 'receipt_line' THEN '#/atvetelek/' || (SELECT receipt_id FROM receipt_lines WHERE id = t.ref_id)
          WHEN 'order' THEN '#/rendelesek/' || t.ref_id WHEN 'return' THEN '#/visszaruk/' || t.ref_id
          WHEN 'return_line' THEN '#/visszaruk/' || (SELECT return_id FROM return_lines WHERE id = t.ref_id)
          WHEN 'request' THEN '#/keresek/' || t.ref_id WHEN 'packaging' THEN '#/torzsadatok/csomagoloanyagok' END AS link FROM todos t
      LEFT JOIN clients c ON c.id = t.client_id LEFT JOIN users u ON u.id = t.decided_by
      WHERE ${where.join(' AND ')} ORDER BY t.status, t.created_at DESC LIMIT 500`, ...args);
    return { items: rows.map((t) => ({ ...t, details: JSON.parse(t.details || '{}'), link: t.link || '' })) };
  }, { roles: EVERYONE });

  r.post('/api/todos/:id/close', async (ctx) => {
    const db = ctx.env.DB;
    const t = await first(db, 'SELECT * FROM todos WHERE id = ?', Number(ctx.params.id));
    if (!t) throw notFound('A teendő nem található.');
    const role = ctx.user.role_key;
    if (t.audience === 'client' ? !(role === 'client' && t.client_id === ctx.user.client_id) && !LEADS.includes(role) : !LEADS.includes(role)) throw forbidden();
    if (t.audience !== 'client' && todoRightsSql(ctx).args.includes(t.kind)) throw forbidden();
    if (t.status !== 'open') throw conflict('Ez a teendő már le van zárva.');
    // a client's decision on a return is made where the return is (VR7)
    if (t.kind === 'return_decision') throw conflict('A két gomb egyikével dönts.');
    if (t.kind === 'return_unmatched') throw conflict('A visszáru oldalán rendeld hozzá a rendelést, vagy zárd le rendelés nélkül.');
    if (t.kind === 'return_action') throw conflict('A visszáru oldalán jelöld végrehajtottnak.');
    if (t.kind === 'client_request') throw conflict('A kérés oldalán válaszolj az ügyfélnek: teljesítve vagy elutasítva.');
    if (t.kind === 'overweight') throw conflict('A Jóváhagyás gombbal hagyd jóvá: utána készülhet a futárcímke.');
    const { decision } = validate(await ctx.body(), { decision: { type: 'text', required: true, max: 2000 } });
    await run(db, "UPDATE todos SET status = 'closed', decision = ?, decided_by = ?, decided_at = ? WHERE id = ?", decision, ctx.user.id, nowIso(), t.id);
    await audit(ctx, { module: 'todos', action: 'close', entity: 'todo', entityId: t.id, summary: `Teendő lezárva: ${t.title}`, details: { decision } });
    return { ok: true };
  }, { roles: EVERYONE });

  /* ---------------- stock */
  r.get('/api/stock', async (ctx) => {
    const where = ['s.qty > 0'];
    const args = [];
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(p.sku LIKE ? OR p.name LIKE ? OR l.code LIKE ? OR u.code LIKE ? OR s.lot LIKE ?)'); args.push(like(q), like(q), like(q), like(q), like(q)); }
    const client = Number(ctx.query.get('client_id'));
    if (client > 0) { where.push('s.client_id = ?'); args.push(client); }
    const status = ctx.query.get('status');
    if (status) { where.push('s.status = ?'); args.push(status); }
    const kind = ctx.query.get('kind');
    if (kind) { where.push('l.kind = ?'); args.push(kind); }
    const product = Number(ctx.query.get('product_id'));
    if (product > 0) { where.push('s.product_id = ?'); args.push(product); }
    const rows = await all(ctx.env.DB, `SELECT s.id, s.qty, s.status, s.lot, s.expiry, s.serial, s.received_on, l.code AS location, l.kind AS location_kind,
        u.code AS unit, p.id AS product_id, p.sku, p.name, c.code AS client_code, c.name AS client_name,
        (SELECT COALESCE(SUM(qty), 0) FROM reservations WHERE stock_id = s.id) AS reserved
      FROM stock s JOIN products p ON p.id = s.product_id JOIN locations l ON l.id = s.location_id JOIN clients c ON c.id = s.client_id
      LEFT JOIN units u ON u.id = s.unit_id WHERE ${where.join(' AND ')} ORDER BY l.seq, l.code, p.sku LIMIT 5000`, ...args);
    return { items: rows };
  });

  /* ---------------- logs */
  r.get('/api/movements', async (ctx) => {
    const where = ['1 = 1'];
    const args = [];
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(p.sku LIKE ? OR p.name LIKE ? OR lf.code LIKE ? OR lt.code LIKE ?)'); args.push(like(q), like(q), like(q), like(q)); }
    const reason = ctx.query.get('reason');
    if (reason) { where.push('m.reason = ?'); args.push(reason); }
    const from = ctx.query.get('from');
    if (from) { where.push('m.at >= ?'); args.push(`${from}T00:00:00.000Z`); }
    const product = Number(ctx.query.get('product_id'));
    if (product > 0) { where.push('m.product_id = ?'); args.push(product); }
    return {
      items: await all(ctx.env.DB, `SELECT m.*, u.name AS user_name, p.sku, p.name AS product_name, lf.code AS from_code, lt.code AS to_code, un.code AS unit
        FROM movements m LEFT JOIN users u ON u.id = m.user_id LEFT JOIN products p ON p.id = m.product_id
        LEFT JOIN locations lf ON lf.id = m.from_location_id LEFT JOIN locations lt ON lt.id = m.to_location_id LEFT JOIN units un ON un.id = m.unit_id
        WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT 2000`, ...args),
    };
  }, { roles: LEADS });

  r.get('/api/scans', async (ctx) => {
    const where = ['1 = 1'];
    const args = [];
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(s.code LIKE ? OR s.step LIKE ? OR u.name LIKE ?)'); args.push(like(q), like(q), like(q)); }
    if (ctx.query.get('errors') === '1') where.push('s.ok = 0');
    return {
      items: await all(ctx.env.DB, `SELECT s.*, u.name AS user_name, l.code AS location FROM scans s LEFT JOIN users u ON u.id = s.user_id
        LEFT JOIN locations l ON l.id = s.location_id WHERE ${where.join(' AND ')} ORDER BY s.id DESC LIMIT 2000`, ...args),
    };
  }, { roles: LEADS });

  r.get('/api/emails', async (ctx) => ({
    items: await all(ctx.env.DB, `SELECT e.id, e.client_id, c.name AS client_name, e.to_address, e.subject, e.status, e.error, e.created_at, e.sent_at
      FROM emails e LEFT JOIN clients c ON c.id = e.client_id ORDER BY e.id DESC LIMIT 1000`),
  }), { roles: LEADS });

  /* ---------------- settings */
  r.get('/api/settings', async (ctx) => ({
    company: await getSetting(ctx.env.DB, 'company', {}),
    rules: await getSetting(ctx.env.DB, 'rules', {}),
    email: mailOut(await mailSettings(ctx.env)),
  }), { roles: LEADS });

  r.put('/api/settings', async (ctx) => {
    const db = ctx.env.DB;
    const body = await ctx.body();
    let mail = null;
    if (body.email) {
      try {
        const d = validate(body.email, {
          domain: { type: 'str', max: 200, default: '' }, region: { type: 'enum', values: ['eu', 'us'], default: 'eu' },
          from: { type: 'email', default: '' }, from_name: { type: 'str', max: 100, default: '' }, reply_to: { type: 'email', default: '' },
          api_key: { type: 'str', max: 200, default: '' },
        });
        d.domain = d.domain.trim().toLowerCase();
        if (d.domain && !DOMAIN.test(d.domain)) throw badRequest('Érvénytelen domain.', { domain: 'Például mg.fully.hu' });
        const { api_key: apiKey, ...settings } = d;
        mail = { settings, apiKey: apiKey.trim() };
      } catch (err) {
        // the fields are mail_* on the page
        if (err.fields) err.fields = Object.fromEntries(Object.entries(err.fields).map(([k, v]) => [`mail_${k}`, v]));
        throw err;
      }
    }
    if (body.company) {
      const d = validate(body.company, { name: { type: 'str', required: true, max: 200 }, address: { type: 'str', max: 300, default: '' }, email: { type: 'email', default: '' }, phone: { type: 'str', max: 40, default: '' } });
      await setSetting(db, 'company', d);
    }
    if (body.rules) {
      const d = validate(body.rules, { cutoff: { type: 'time', required: true }, putaway_hours: { type: 'int', min: 1, max: 720, required: true },
        // the articles from the webshops every this many hours, 0 = off
        product_import_hours: { type: 'int', min: 0, max: 168, default: 1 } });
      const choices = body.rules.return_choices;
      if (!Array.isArray(choices) || choices.length !== 2 || choices.some((c) => typeof c !== 'string' || !c.trim() || c.length > 40)) {
        throw badRequest('A visszáru döntéshez két gombfelirat kell.', { return_choices: 'Két felirat, legfeljebb 40 karakter.' });
      }
      await setSetting(db, 'rules', { ...d, return_choices: choices.map((c) => c.trim()) });
    }
    if (mail) await saveMailSettings(ctx.env, mail.settings, mail.apiKey);
    await audit(ctx, { module: 'settings', action: 'edit', entity: 'settings', summary: `Beállítások módosítva${body.email && body.email.api_key ? ' (új Mailgun kulcs)' : ''}`, details: Object.keys(body) });
    return { ok: true, email: mailOut(await mailSettings(ctx.env)) };
  }, { roles: ADMIN });

  r.post('/api/settings/email-test', async (ctx) => {
    const conf = await mailSettings(ctx.env);
    if (!conf.configured) throw conflict('Előbb add meg a domaint, a feladót és az API kulcsot, és mentsd.');
    const me = await first(ctx.env.DB, 'SELECT email FROM users WHERE id = ?', ctx.user.id);
    const r = await sendMail(conf, { to: me.email, subject: 'Fully Logistics: próbalevél', html: '<p>Ez egy próbalevél. A kimenő e-mailek küldése működik.</p>' });
    if (!r.ok) throw badRequest(r.error);
    return { ok: true, message: `Próbalevél elküldve: ${me.email}` };
  }, { roles: ADMIN });
}

