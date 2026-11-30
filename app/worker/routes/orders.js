// Rendelések (docs/specifikacio.md 4., MR1-MR4) and the webshop connections they come from.
//
//   GET  /api/orders?status=&client_id=&q=&ship_date=     list
//   GET  /api/orders/:id                                  lines with their reservations, events, parcels
//   POST /api/orders                                      by hand (shift lead), when the webshop cannot send it
//   POST /api/orders/:id/allocate                         try the reservation again (MR2-MR4)
//   POST /api/orders/:id/cancel   { reason }              before picking: the reservation is released
//
//   GET  /api/webshops                                    connections, platforms with their fields
//   POST /api/webshops · PATCH DELETE /api/webshops/:id   (credentials stored encrypted, shown masked)
//   POST /api/webshops/:id/test · /sync                   check the connection, import now (MR1)
//   GET  /api/webshops/:id/pending                        shop orders that cannot be imported yet, and why

import { all, first, parseJson, run } from '../lib/db.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { LEADS, STAFF } from '../lib/perm.js';
import { decryptJson, encryptJson, maskCredentials } from '../lib/crypto.js';
import { allocate, cancelOrder, createOrder } from '../lib/orders.js';
import { listPendingOrders, listPlatforms, syncAll, syncConnection, testConnection } from '../integrations/webshops/index.js';
import { registerJob } from '../cron.js';

registerJob('*/10 * * * *', 'webshops', (env) => syncAll(env));

const idOf = (v, what) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw notFound(`${what} nem található.`);
  return n;
};

async function orderDetail(db, id) {
  const o = await first(db, `SELECT o.*, c.code AS client_code, c.name AS client_name, w.remote_id, wc.platform, wc.shop_url
    FROM orders o JOIN clients c ON c.id = o.client_id LEFT JOIN webshop_orders w ON w.order_id = o.id
    LEFT JOIN webshop_connections wc ON wc.id = w.connection_id WHERE o.id = ?`, id);
  if (!o) throw notFound('A rendelés nem található.');
  const lines = await all(db, `SELECT l.*, p.sku, p.name, p.photo_id, p.weight_g FROM order_lines l JOIN products p ON p.id = l.product_id
    WHERE l.order_id = ? ORDER BY l.id`, id);
  const res = await all(db, `SELECT r.order_line_id, r.qty, s.lot, s.expiry, l.code AS location FROM reservations r JOIN stock s ON s.id = r.stock_id
    JOIN locations l ON l.id = s.location_id WHERE r.order_line_id IN (SELECT id FROM order_lines WHERE order_id = ?) ORDER BY l.seq, l.code`, id);
  const events = await all(db, 'SELECT e.at, e.text, u.name AS user_name FROM order_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.order_id = ? ORDER BY e.id', id);
  const packages = await all(db, 'SELECT id, seq, carrier, tracking_number, return_tracking_number, weight_g, label_id FROM packages WHERE order_id = ? ORDER BY seq', id);
  return { ...o, lines: lines.map((l) => ({ ...l, reservations: res.filter((r) => r.order_line_id === l.id) })), events, packages };
}

/* ------------------------------------------------------------ webshop connection helpers */
const fieldsOf = (list) => (Array.isArray(list) ? list.filter((f) => f && f.key) : []);
const optionList = (options) => (Array.isArray(options) ? options.map((o) => (Array.isArray(o) ? { value: String(o[0]), label: String(o[1] ?? o[0]) }
  : o && typeof o === 'object' ? { value: String(o.value), label: String(o.label ?? o.value) } : { value: String(o), label: String(o) })) : []);
const BOOL = new Set(['checkbox', 'bool', 'boolean']);
const NUM = new Set(['number', 'int', 'integer', 'num']);

// Settings from the platform's setting fields; errors keyed "set_<key>".
function readSettings(fields, incoming, stored = {}) {
  const out = {};
  const errors = {};
  const src = incoming && typeof incoming === 'object' ? incoming : {};
  for (const f of fieldsOf(fields)) {
    const raw = Object.prototype.hasOwnProperty.call(src, f.key) ? src[f.key] : stored[f.key];
    const t = String(f.type || 'text').toLowerCase();
    if (BOOL.has(t)) { out[f.key] = raw === undefined ? !!f.default : raw === true || raw === 1 || raw === '1' || raw === 'true' || raw === 'on'; continue; }
    if (raw === undefined || raw === null || String(raw).trim() === '') {
      if (f.required) errors[`set_${f.key}`] = 'Kötelező mező.';
      else if (f.default !== undefined) out[f.key] = f.default;
      continue;
    }
    if (NUM.has(t)) {
      const x = Number(String(raw).replace(',', '.'));
      if (!Number.isFinite(x)) errors[`set_${f.key}`] = 'Számot várunk.';
      else out[f.key] = x;
    } else if (t === 'select') {
      if (!optionList(f.options).some((o) => o.value === String(raw))) errors[`set_${f.key}`] = 'Érvénytelen érték.';
      else out[f.key] = String(raw);
    } else {
      const v = String(raw).trim();
      if (v.length > 2000) errors[`set_${f.key}`] = 'Legfeljebb 2000 karakter lehet.';
      else out[f.key] = v;
    }
  }
  return { settings: out, errors };
}

// Credentials merged with the stored ones: empty keeps what is stored. Errors keyed "cred_<key>".
function mergeCredentials(fields, incoming, stored = {}) {
  const out = {};
  const errors = {};
  const src = incoming && typeof incoming === 'object' ? incoming : {};
  for (const f of fieldsOf(fields)) {
    const v = src[f.key];
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      const s = String(v).trim();
      if (s.length > 4000) errors[`cred_${f.key}`] = 'Túl hosszú érték.';
      else out[f.key] = s;
    } else if (v !== null && stored[f.key] != null && String(stored[f.key]) !== '') out[f.key] = stored[f.key];
    if (f.required && !out[f.key] && !errors[`cred_${f.key}`]) errors[`cred_${f.key}`] = 'Kötelező mező.';
  }
  return { credentials: out, errors };
}

function normalizeShopUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return { error: 'Add meg a webshop címét.' };
  let u;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return { error: 'Érvényes webcímet adj meg, pl. https://bolt.hu' };
  }
  if (u.protocol !== 'https:') return { error: 'A webshop címe https:// kezdetű legyen.' };
  if (!u.hostname.includes('.') || u.username || u.password) return { error: 'Érvényes webcímet adj meg, pl. https://bolt.hu' };
  return { url: `https://${u.host}${u.pathname.replace(/\/+$/, '')}` };
}

async function connectionOut(env, row) {
  const def = listPlatforms().find((p) => p.code === row.platform);
  let creds = {};
  let credentialsError = '';
  try {
    creds = row.credentials ? await decryptJson(env, row.credentials) : {};
  } catch {
    credentialsError = 'A mentett hozzáférési adatok nem olvashatók. Add meg őket újra.';
  }
  const client = await first(env.DB, 'SELECT code, name FROM clients WHERE id = ?', row.client_id);
  const pending = await first(env.DB, 'SELECT COUNT(*) AS n FROM webshop_pending_orders WHERE connection_id = ?', row.id);
  return {
    id: row.id, client_id: row.client_id, client_name: client ? client.name : '', client_code: client ? client.code : '',
    platform: row.platform, platform_name: def ? def.name : row.platform, shop_url: row.shop_url, active: !!row.active,
    settings: parseJson(row.settings, {}), credentials: maskCredentials(creds), credentials_error: credentialsError,
    last_sync_at: row.last_sync_at, last_error: row.last_error, pending: pending.n, created_at: row.created_at,
  };
}

async function connectionOf(db, id) {
  const c = await first(db, 'SELECT * FROM webshop_connections WHERE id = ?', idOf(id, 'A webshop kapcsolat'));
  if (!c) throw notFound('A webshop kapcsolat nem található.');
  return c;
}

export function register(r) {
  /* ---------------- orders */
  r.get('/api/orders', async (ctx) => {
    const where = ['1 = 1'];
    const args = [];
    const status = ctx.query.get('status');
    if (status === 'open') where.push("o.status NOT IN ('shipped', 'cancelled')");
    else if (status) { where.push('o.status = ?'); args.push(status); }
    const client = Number(ctx.query.get('client_id'));
    if (client > 0) { where.push('o.client_id = ?'); args.push(client); }
    const day = ctx.query.get('ship_date');
    if (day) { where.push('o.ship_date = ?'); args.push(day); }
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(o.number LIKE ? OR o.external_number LIKE ? OR o.customer_name LIKE ? OR o.city LIKE ?)'); args.push(...Array(4).fill(`%${q}%`)); }
    return {
      items: await all(ctx.env.DB, `SELECT o.id, o.number, o.external_number, o.source, o.customer_name, o.city, o.carrier, o.status, o.ship_date, o.created_at,
          c.code AS client_code, (SELECT COALESCE(SUM(qty), 0) FROM order_lines WHERE order_id = o.id) AS pieces,
          (SELECT COUNT(*) FROM order_lines WHERE order_id = o.id) AS lines
        FROM orders o JOIN clients c ON c.id = o.client_id WHERE ${where.join(' AND ')} ORDER BY o.ship_date DESC, o.created_at DESC LIMIT 2000`, ...args),
    };
  }, { roles: STAFF });

  r.get('/api/orders/:id', (ctx) => orderDetail(ctx.env.DB, idOf(ctx.params.id, 'A rendelés')), { roles: STAFF });

  r.post('/api/orders', async (ctx) => {
    const body = await ctx.body();
    const o = await createOrder(ctx, { ...body, source: 'manual', lines: Array.isArray(body.lines) ? body.lines.map((l) => ({ product_id: l.product_id, qty: l.qty })) : [] });
    await audit(ctx, { module: 'orders', action: 'create', entity: 'order', entityId: o.id, summary: `${o.number} rendelés rögzítve kézzel` });
    return orderDetail(ctx.env.DB, o.id);
  }, { roles: LEADS });

  r.post('/api/orders/:id/allocate', async (ctx) => {
    const id = idOf(ctx.params.id, 'A rendelés');
    await allocate(ctx, id);
    return orderDetail(ctx.env.DB, id);
  }, { roles: LEADS });

  r.post('/api/orders/:id/cancel', async (ctx) => {
    const id = idOf(ctx.params.id, 'A rendelés');
    const { reason } = validate(await ctx.body(), { reason: { type: 'text', required: true, max: 500 } });
    const res = await cancelOrder(ctx, id, reason);
    const o = await orderDetail(ctx.env.DB, id);
    await audit(ctx, { module: 'orders', action: 'cancel', entity: 'order', entityId: id, summary: `${o.number} törölve: ${reason}` });
    return { ...o, put_back: res.putBack };
  }, { roles: LEADS });

  /* ---------------- webshop connections */
  r.get('/api/webshops', async (ctx) => {
    const rows = await all(ctx.env.DB, 'SELECT * FROM webshop_connections ORDER BY id');
    return {
      platforms: listPlatforms().map((d) => ({
        code: d.code, name: d.name, shopUrl: d.shopUrl,
        credentialFields: fieldsOf(d.credentialFields).map((f) => ({ ...f, options: f.options ? optionList(f.options) : undefined })),
        settingFields: fieldsOf(d.settingFields).map((f) => ({ ...f, options: f.options ? optionList(f.options) : undefined })),
      })),
      items: await Promise.all(rows.map((row) => connectionOut(ctx.env, row))),
    };
  }, { roles: LEADS });

  r.post('/api/webshops', async (ctx) => {
    const db = ctx.env.DB;
    const body = await ctx.body();
    const def = listPlatforms().find((d) => d.code === body.platform);
    if (!def) throw badRequest('Válassz platformot.', { platform: 'Válassz platformot.' });
    const client = await first(db, 'SELECT id, name FROM clients WHERE id = ? AND active = 1', Number(body.client_id));
    if (!client) throw badRequest('Válassz aktív ügyfelet.', { client_id: 'Válassz ügyfelet.' });
    const errors = {};
    const shop = normalizeShopUrl(body.shop_url);
    if (shop.error) errors.shop_url = shop.error;
    const creds = mergeCredentials(def.credentialFields, body.credentials, {});
    const sets = readSettings(def.settingFields, body.settings, {});
    Object.assign(errors, creds.errors, sets.errors);
    if (Object.keys(errors).length) throw badRequest('Ellenőrizd a megjelölt mezőket.', errors);
    const res = await run(db, 'INSERT INTO webshop_connections (client_id, platform, shop_url, credentials, settings, active) VALUES (?, ?, ?, ?, ?, ?)',
      client.id, def.code, shop.url, await encryptJson(ctx.env, creds.credentials), JSON.stringify(sets.settings), body.active === false ? 0 : 1);
    const id = res.meta.last_row_id;
    await audit(ctx, { module: 'webshops', action: 'create', entity: 'webshop_connection', entityId: id, summary: `Webshop kapcsolat: ${def.name} ${shop.url} (${client.name})` });
    return connectionOut(ctx.env, await first(db, 'SELECT * FROM webshop_connections WHERE id = ?', id));
  }, { roles: LEADS });

  r.patch('/api/webshops/:id', async (ctx) => {
    const db = ctx.env.DB;
    const cur = await connectionOf(db, ctx.params.id);
    const body = await ctx.body();
    const def = listPlatforms().find((d) => d.code === cur.platform);
    if (!def) throw conflict('Ehhez a platformhoz nincs elérhető integráció.');
    const changes = {};
    const errors = {};
    if (body.shop_url !== undefined) {
      const shop = normalizeShopUrl(body.shop_url);
      if (shop.error) errors.shop_url = shop.error;
      else changes.shop_url = shop.url;
    }
    if (body.active !== undefined) changes.active = body.active ? 1 : 0;
    if (body.credentials !== undefined) {
      let stored = {};
      try { stored = await decryptJson(ctx.env, cur.credentials); } catch { stored = {}; }
      const creds = mergeCredentials(def.credentialFields, body.credentials, stored);
      Object.assign(errors, creds.errors);
      changes.credentials = await encryptJson(ctx.env, creds.credentials);
    }
    if (body.settings !== undefined) {
      const sets = readSettings(def.settingFields, body.settings, parseJson(cur.settings, {}));
      Object.assign(errors, sets.errors);
      changes.settings = JSON.stringify(sets.settings);
    }
    if (Object.keys(errors).length) throw badRequest('Ellenőrizd a megjelölt mezőket.', errors);
    const keys = Object.keys(changes);
    if (keys.length) await run(db, `UPDATE webshop_connections SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => changes[k]), cur.id);
    await audit(ctx, { module: 'webshops', action: 'update', entity: 'webshop_connection', entityId: cur.id, summary: `Webshop kapcsolat módosítva: ${changes.shop_url || cur.shop_url}`,
      details: { fields: keys.map((k) => (k === 'credentials' ? 'credentials (titkosítva)' : k)) } });
    return connectionOut(ctx.env, await first(db, 'SELECT * FROM webshop_connections WHERE id = ?', cur.id));
  }, { roles: LEADS });

  r.delete('/api/webshops/:id', async (ctx) => {
    const cur = await connectionOf(ctx.env.DB, ctx.params.id);
    await run(ctx.env.DB, 'DELETE FROM webshop_connections WHERE id = ?', cur.id);
    await audit(ctx, { module: 'webshops', action: 'delete', entity: 'webshop_connection', entityId: cur.id, summary: `Webshop kapcsolat törölve: ${cur.shop_url}` });
    return { ok: true };
  }, { roles: LEADS });

  r.post('/api/webshops/:id/test', async (ctx) => {
    const cur = await connectionOf(ctx.env.DB, ctx.params.id);
    const result = await testConnection(ctx.env, cur.id);
    return { result, connection: await connectionOut(ctx.env, await first(ctx.env.DB, 'SELECT * FROM webshop_connections WHERE id = ?', cur.id)) };
  }, { roles: LEADS });

  r.post('/api/webshops/:id/sync', async (ctx) => {
    const cur = await connectionOf(ctx.env.DB, ctx.params.id);
    if (!cur.active) throw conflict('Kikapcsolt kapcsolat nem szinkronizálható. Előbb kapcsold be.');
    const result = await syncConnection(ctx.env, cur.id);
    await audit(ctx, { module: 'webshops', action: 'sync', entity: 'webshop_connection', entityId: cur.id, summary: `Webshop szinkron: ${cur.shop_url}, ${result.imported} új rendelés, ${result.errors.length} hiba` });
    return { result, connection: await connectionOut(ctx.env, await first(ctx.env.DB, 'SELECT * FROM webshop_connections WHERE id = ?', cur.id)) };
  }, { roles: LEADS });

  r.get('/api/webshops/:id/pending', async (ctx) => {
    const cur = await connectionOf(ctx.env.DB, ctx.params.id);
    return { items: await listPendingOrders(ctx.env, cur.id) };
  }, { roles: LEADS });
}
