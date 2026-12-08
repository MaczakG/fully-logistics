// Shared warehouse helpers: the scan log, stock movements, finding a product by code or a location
// by its label, to-dos (Teendők) and e-mails. Every step of docs/specifikacio.md uses these.

import { all, batch, first, getSetting, run, stmt } from './db.js';
import { badRequest } from './http.js';
import { budapestDate, nowIso } from './time.js';
import { notificationSetting } from './notify.js';

/* ------------------------------------------------------------ scans (0. Naplózás) */
// Records a scan: who, when, which device, the code, where, accepted or not.
export function logScan(ctx, { step, code, locationId = null, ok = true, message = '' }) {
  return run(ctx.env.DB, 'INSERT INTO scans (user_id, device, step, code, location_id, ok, message) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ctx.user ? ctx.user.id : null, ctx.device || '', step, String(code).slice(0, 200), locationId, ok ? 1 : 0, message);
}

// A wrong scan: logged, then a 400 with the message for the handheld screen.
export async function scanError(ctx, { step, code, locationId = null, message }) {
  await logScan(ctx, { step, code, locationId, ok: false, message });
  return badRequest(message, { code: message });
}

/* ------------------------------------------------------------ movements */
// One row of the movement log (a statement, for batches).
export function movementStmt(ctx, m) {
  return stmt(ctx.env.DB, `INSERT INTO movements (user_id, device, client_id, product_id, unit_id, qty, from_location_id, to_location_id, lot, expiry, reason, ref_type, ref_id, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ctx.user ? ctx.user.id : null, ctx.device || '', m.clientId ?? null, m.productId ?? null, m.unitId ?? null, m.qty,
  m.from ?? null, m.to ?? null, m.lot || '', m.expiry || '', m.reason, m.refType || '', m.refId ?? null, m.note || '');
}

/* ------------------------------------------------------------ codes */
export const normCode = (code) => String(code || '').trim();

// The product with this code at this client (client + code is unique), or null.
export function productByCode(db, clientId, code) {
  return first(db, `SELECT p.*, b.code AS scanned_code, b.type AS code_type FROM barcodes b JOIN products p ON p.id = b.product_id
    WHERE b.client_id = ? AND b.code = ?`, clientId, normCode(code));
}

// Products of a client by name or article number, for items without a code (photo in the list).
export function searchProducts(db, clientId, q, limit = 20) {
  const like = `%${String(q || '').trim()}%`;
  return all(db, `SELECT p.id, p.sku, p.name, p.photo_id, p.storage_mode, p.weight_g, p.pallet_qty, p.box_qty,
      (SELECT GROUP_CONCAT(code, ' ') FROM barcodes WHERE product_id = p.id) AS codes
    FROM products p WHERE p.client_id = ? AND p.active = 1 AND (p.sku LIKE ? OR p.name LIKE ?
      OR EXISTS (SELECT 1 FROM barcodes b WHERE b.product_id = p.id AND b.code LIKE ?))
    ORDER BY p.name LIMIT ?`, clientId, like, like, like, limit);
}

export const hasBarcode = async (db, productId) => !!(await first(db, 'SELECT id FROM barcodes WHERE product_id = ? LIMIT 1', productId));

export function locationByCode(db, code) {
  return first(db, 'SELECT * FROM locations WHERE code = ? AND active = 1', normCode(code));
}

/* ------------------------------------------------------------ to-dos */
// Opens a to-do unless the same one (kind + record) is already open. Returns its id.
export async function openTodo(ctx, { audience = 'shift_lead', clientId = null, kind, title, details = {}, refType = '', refId = null }) {
  const db = ctx.env.DB;
  if (refType && refId != null) {
    const open = await first(db, "SELECT id FROM todos WHERE kind = ? AND ref_type = ? AND ref_id = ? AND audience = ? AND status = 'open'", kind, refType, refId, audience);
    if (open) return open.id;
  }
  const res = await run(db, 'INSERT INTO todos (audience, client_id, kind, title, details, ref_type, ref_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
    audience, clientId, kind, title, JSON.stringify(details), refType, refId);
  return res.meta.last_row_id;
}

// "Súly hiányzik" (0., BT): an article to put away has no weight yet; measured at the start of putaway.
export async function weightTodo(ctx, productId) {
  const p = await first(ctx.env.DB, 'SELECT id, client_id, sku, name, weight_g FROM products WHERE id = ?', productId);
  if (!p || p.weight_g) return null;
  return openTodo(ctx, { kind: 'weight_missing', clientId: p.client_id, title: `Súly hiányzik: ${p.sku} ${p.name}`,
    details: { text: 'Betárolás előtt 1 darabot le kell mérni (a kézi eszköz kéri). Ha lemérték, a teendő magától lezárul.' }, refType: 'product', refId: p.id });
}

// Csomagolóanyag fogyó készlete: when a packaging's whole stock falls below its minimum (alert_qty),
// a to-do "Rendelni kell" for those with the right packaging.order; it closes itself once the stock
// is back at the minimum (the supplier's BT, the stock set by hand) or the minimum is taken off.
export async function packagingAlerts(ctx, ids) {
  const db = ctx.env.DB;
  const list = [...new Set((ids || []).filter(Boolean).map(Number))];
  if (!list.length) return;
  const rows = await all(db, `SELECT p.id, p.name, p.size, p.alert_qty, p.active, (SELECT COALESCE(SUM(qty), 0) FROM packaging_stock WHERE packaging_id = p.id) AS qty
    FROM packaging p WHERE p.id IN (${list.map(() => '?').join(', ')})`, ...list);
  for (const p of rows) {
    if (p.active && p.alert_qty != null && p.qty < p.alert_qty) {
      await openTodo(ctx, { kind: 'packaging_low', title: `Rendelni kell: ${p.name}${p.size ? ` (${p.size})` : ''}`, refType: 'packaging', refId: p.id,
        details: { text: `A készlet ${p.qty} db, a minimum ${p.alert_qty} db. Ha a beszállítótól megérkezik és betárolják (BT), a teendő magától lezárul.` } });
    } else {
      await batch(db, [closeTodosStmt(ctx, { kind: 'packaging_low', refType: 'packaging', refId: p.id, decision: `A készlet ${p.qty} db, nem kevesebb a minimumnál.` })]);
    }
  }
}

export function closeTodosStmt(ctx, { kind, refType, refId, decision }) {
  return stmt(ctx.env.DB, `UPDATE todos SET status = 'closed', decision = ?, decided_by = ?, decided_at = ?
    WHERE kind = ? AND ref_type = ? AND ref_id = ? AND status = 'open'`, decision, ctx.user ? ctx.user.id : null, nowIso(), kind, refType, refId);
}

/* ------------------------------------------------------------ e-mails (ÁT9, VR8) */
// Queues an e-mail to the client's notification address; the sender job sends it when set up.
// kind: the client's notification it belongs to (Értesítések tab): not queued when switched off,
// and sent to the addresses set there (else the client's notification e-mail).
export async function queueEmail(ctx, { clientId, subject, body, attachments = [], refType = '', refId = null, kind = '' }) {
  const client = await first(ctx.env.DB, 'SELECT email FROM clients WHERE id = ?', clientId);
  let to = client ? client.email : '';
  if (kind) {
    const setting = await notificationSetting(ctx.env.DB, clientId, kind);
    if (setting && !setting.enabled) return null;
    if (setting && setting.recipients) to = setting.recipients;
  }
  await run(ctx.env.DB, `INSERT INTO emails (client_id, to_address, subject, body, attachments, status, ref_type, ref_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, clientId, to, subject, body, JSON.stringify(attachments), to ? 'queued' : 'skipped', refType, refId);
}

/* ------------------------------------------------------------ one client per location */
// Egy hely egy ügyfélé (2. BT3, 7. SZ3, 12.: the storage fee is per location): another client's
// stock on the location keeps this client's goods off it.
export async function otherClientOn(db, locationId, clientId) {
  return !!(await first(db, 'SELECT id FROM stock WHERE location_id = ? AND client_id <> ? AND qty > 0 LIMIT 1', locationId, clientId));
}
export const otherClientMessage = (code) => `A(z) ${code} helyen másik ügyfél áruja van: egy helyen csak egy ügyfél áruja lehet.`;

/* ------------------------------------------------------------ rules */
export async function rules(db) {
  const r = await getSetting(db, 'rules', {});
  return { cutoff: r.cutoff || '14:00', putaway_hours: Number(r.putaway_hours) || 24, return_choices: r.return_choices || ['Selejtezés', 'Visszakérem'] };
}

export const today = () => budapestDate();

// The movements of a document, with who made them, the article, the locations and the unit.
export const MOVES_SQL = `SELECT m.id, m.at, m.reason, m.qty, m.lot, m.note, u.name AS user_name, p.sku, p.name AS product_name,
    lf.code AS from_code, lt.code AS to_code, un.code AS unit
  FROM movements m LEFT JOIN users u ON u.id = m.user_id LEFT JOIN products p ON p.id = m.product_id
  LEFT JOIN locations lf ON lf.id = m.from_location_id LEFT JOIN locations lt ON lt.id = m.to_location_id LEFT JOIN units un ON un.id = m.unit_id`;
