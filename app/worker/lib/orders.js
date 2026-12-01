// Orders (docs/specifikacio.md 4., MR1-MR4): creating one (from a webshop, or by hand by the shift
// lead), the available stock (MR2), reserving it on locations FEFO / FIFO (MR4) or waiting with a
// shortage (MR3), re-checking shortages when stock becomes available (BT9), cancelling.
//
// Available (MR2) = stock "Elérhető" on a storage location (pallet place, shelf, pick face) minus what
// is reserved; quarantine and goods waiting for putaway do not count, nor a location found short at
// picking (KS4) until the shift lead has checked it (its to-do closed). An order is reserved in full or
// not at all: with any line short it waits as "Készlethiány".

import { all, batch, first, nextNumber, run, stmt } from './db.js';
import { badRequest, conflict, notFound } from './http.js';
import { validate } from './validate.js';
import { closeTodosStmt, openTodo, queueEmail, rules } from './wms.js';
import { CARRIERS } from './constants.js';
import { TZ, nowIso } from './time.js';
import { checkReplenish } from './stockmove.js';
import { lowStockAlert } from './notify.js';

export const BEFORE_PICKING = ['received', 'shortage', 'pickable'];
export const STORAGE_KINDS = ['pallet', 'shelf', 'pickface'];

/* ------------------------------------------------------------ the ship date (14:00 cut-off) */
const partsFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
const addDay = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekend = (iso) => [0, 6].includes(new Date(`${iso}T12:00:00Z`).getUTCDay());

// The working day the order leaves on: today when it arrived on a working day before the cut-off,
// else the next working day (Monday to Friday).
export function shipDate(at, cutoff = '14:00') {
  const p = Object.fromEntries(partsFmt.formatToParts(at).map((x) => [x.type, x.value]));
  let day = `${p.year}-${p.month}-${p.day}`;
  if (weekend(day) || `${p.hour}:${p.minute}` >= cutoff) {
    day = addDay(day, 1);
    while (weekend(day)) day = addDay(day, 1);
  }
  return day;
}

/* ------------------------------------------------------------ events */
export const eventStmt = (ctx, orderId, text) => stmt(ctx.env.DB, 'INSERT INTO order_events (order_id, user_id, text) VALUES (?, ?, ?)',
  orderId, ctx.user ? ctx.user.id : null, String(text).slice(0, 2000));
export const addOrderEvent = (ctx, orderId, text) => eventStmt(ctx, orderId, text).run();

/* ------------------------------------------------------------ create (MR1) */
const ORDER_FIELDS = {
  client_id: { type: 'id', required: true },
  source: { type: 'str', max: 40, default: 'manual' },
  external_number: { type: 'str', max: 80, default: '' },
  customer_name: { type: 'str', required: true, max: 200 },
  company: { type: 'str', max: 200, default: '' },
  email: { type: 'str', max: 254, default: '' },
  phone: { type: 'str', max: 60, default: '' },
  country: { type: 'str', max: 2, default: 'HU' },
  zip: { type: 'str', max: 20, default: '' },
  city: { type: 'str', max: 120, default: '' },
  address: { type: 'str', max: 300, default: '' },
  carrier: { type: 'str', max: 20, default: '' },
  service: { type: 'str', max: 120, default: '' },
  pickup_point: { type: 'str', max: 120, default: '' },
  cod_amount: { type: 'num', min: 0, max: 100000000, default: 0 },
  note: { type: 'text', max: 2000, default: '' },
};

// input: the fields above (webshop adapters give carrier_code, carrier_service, pickup_point_id too)
// and lines [{ sku | product_id, qty, external_line_id }]. Unknown article numbers are a 400 with the
// article number in the message (the webshop import keeps such orders waiting and retries).
export async function createOrder(ctx, input) {
  const db = ctx.env.DB;
  const src = { ...input };
  if (src.carrier === undefined && src.carrier_code !== undefined) src.carrier = src.carrier_code;
  if (src.service === undefined && src.carrier_service !== undefined) src.service = src.carrier_service;
  if (src.pickup_point === undefined && src.pickup_point_id !== undefined) src.pickup_point = src.pickup_point_id;
  const d = validate(src, ORDER_FIELDS);
  if (d.carrier && !CARRIERS[d.carrier]) throw badRequest('Ismeretlen futár.', { carrier: 'Válassz futárt.' });
  const client = await first(db, 'SELECT id, name, active FROM clients WHERE id = ?', d.client_id);
  if (!client || !client.active) throw badRequest('Az ügyfél nem található vagy inaktív.', { client_id: 'Válassz aktív ügyfelet.' });
  const lines = Array.isArray(src.lines) ? src.lines : [];
  if (!lines.length) throw badRequest('A rendelésnek nincs tétele.', { lines: 'Legalább egy tétel kell.' });
  const merged = new Map();
  for (const l of lines) {
    const qty = Number(l.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 100000) throw badRequest(`Hibás mennyiség: ${l.sku || l.product_id}.`, { lines: 'A mennyiség pozitív egész szám.' });
    const p = l.product_id
      ? await first(db, 'SELECT id, sku, active FROM products WHERE id = ? AND client_id = ?', Number(l.product_id), d.client_id)
      : await first(db, 'SELECT id, sku, active FROM products WHERE sku = ? AND client_id = ?', String(l.sku || '').trim(), d.client_id);
    if (!p) throw badRequest(`Ismeretlen cikkszám: ${l.sku || l.product_id}. Vedd fel a cikktörzsbe.`, { lines: `Ismeretlen cikkszám: ${l.sku || l.product_id}.` });
    if (!p.active) throw badRequest(`Inaktív cikk: ${p.sku}.`, { lines: `Inaktív cikk: ${p.sku}.` });
    const cur = merged.get(p.id) || { product_id: p.id, qty: 0, external_line_id: String(l.external_line_id || '') };
    cur.qty += qty;
    merged.set(p.id, cur);
  }
  const rl = await rules(db);
  const number = await nextNumber(db, 'R', 6);
  const res = await run(db, `INSERT INTO orders (number, client_id, external_number, source, customer_name, company, email, phone, country, zip, city, address,
      carrier, service, pickup_point, cod_amount, note, status, ship_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?)`,
  number, d.client_id, d.external_number, d.source, d.customer_name, d.company, d.email.toLowerCase(), d.phone, (d.country || 'HU').toUpperCase(), d.zip, d.city, d.address,
  d.carrier, d.service, d.pickup_point, d.cod_amount, d.note, shipDate(new Date(), rl.cutoff));
  const id = res.meta.last_row_id;
  await batch(db, [
    ...[...merged.values()].map((l) => stmt(db, 'INSERT INTO order_lines (order_id, product_id, qty, external_line_id) VALUES (?, ?, ?, ?)', id, l.product_id, l.qty, l.external_line_id)),
    eventStmt(ctx, id, d.source === 'manual' ? 'Beérkezett (kézi rögzítés).' : `Beérkezett a webshopból (${d.source}${d.external_number ? `, ${d.external_number}` : ''}).`),
  ]);
  const status = await allocate(ctx, id);
  return { id, number, status };
}

/* ------------------------------------------------------------ MR2-MR4 */
// The stock rows an article can be reserved on, in reservation order, with what is still free.
export async function freeStock(db, productId, fefo) {
  const rows = await all(db, `SELECT s.id, s.location_id, s.unit_id, s.lot, s.expiry, s.received_on, l.code AS location, l.kind,
      s.qty - COALESCE((SELECT SUM(r.qty) FROM reservations r WHERE r.stock_id = s.id), 0) AS free
    FROM stock s JOIN locations l ON l.id = s.location_id
    WHERE s.product_id = ? AND s.status = 'available' AND l.active = 1 AND l.kind IN ('pallet', 'shelf', 'pickface')
      AND NOT EXISTS (SELECT 1 FROM todos t WHERE t.kind = 'location_short' AND t.status = 'open' AND t.ref_type = 'location' AND t.ref_id = s.location_id)
    ORDER BY ${fefo ? "s.expiry = '', s.expiry," : ''} s.received_on, l.kind <> 'pickface', l.seq, l.code, s.id`, productId);
  return rows.filter((r) => r.free > 0);
}

export async function available(db, productIds) {
  const out = {};
  for (const id of productIds) out[id] = (await freeStock(db, id, false)).reduce((a, r) => a + r.free, 0);
  return out;
}

// Reserves the whole order or marks the shortage. Returns the new status.
export async function allocate(ctx, orderId) {
  const db = ctx.env.DB;
  const o = await first(db, 'SELECT o.*, c.track_expiry, c.name AS client_name FROM orders o JOIN clients c ON c.id = o.client_id WHERE o.id = ?', orderId);
  if (!o) throw notFound('A rendelés nem található.');
  if (!['received', 'shortage'].includes(o.status)) return o.status;
  // what is still to reserve: a new order all of it, one sent back to picking (CS4) the rest
  const lines = await all(db, `SELECT l.*, p.sku, p.name, (SELECT COALESCE(SUM(qty), 0) FROM reservations WHERE order_line_id = l.id) AS reserved
    FROM order_lines l JOIN products p ON p.id = l.product_id WHERE l.order_id = ? ORDER BY l.id`, orderId);
  const plan = [];
  const short = [];
  const urgent = []; // the pick face is short for the order, a pallet place has it (ÁTT: urgent replenishment)
  for (const l of lines) {
    let need = l.qty - l.picked_qty - l.reserved;
    const rows = await freeStock(db, l.product_id, !!o.track_expiry);
    if (need > 0 && rows.filter((r) => r.kind === 'pickface').reduce((a, r) => a + r.free, 0) < need && rows.some((r) => r.kind !== 'pickface')) urgent.push(l.product_id);
    for (const s of rows) {
      if (!need) break;
      const take = Math.min(need, s.free);
      plan.push({ line: l, stock: s, qty: take });
      need -= take;
    }
    if (need > 0) short.push({ sku: l.sku, name: l.name, qty: l.qty - l.picked_qty - l.reserved, missing: need });
  }
  if (short.length) {
    const text = short.map((x) => `${x.sku}: ${x.missing} db hiányzik (${x.qty} db-ból)`).join('; ');
    if (o.status !== 'shortage') {
      await batch(db, [
        stmt(db, "UPDATE orders SET status = 'shortage', updated_at = ? WHERE id = ? AND status = 'received'", nowIso(), o.id),
        eventStmt(ctx, o.id, `Készlethiány: ${text}.`),
      ]);
      await openTodo(ctx, { kind: 'order_shortage', clientId: o.client_id, title: `Készlethiány: ${o.number} (${o.client_name})`,
        details: { text: `${text}. Amikor készlet érkezik, a rendszer magától újra ellenőrzi és lefoglalja.` }, refType: 'order', refId: o.id });
      await queueEmail(ctx, { clientId: o.client_id, subject: `Készlethiány: ${o.external_number || o.number}`, refType: 'order', refId: o.id, kind: 'shortage_notice',
        body: `<p>Tisztelt ${o.client_name}!</p><p>A(z) ${o.external_number || o.number} rendelés (${o.customer_name}) nem teljesíthető, mert nincs elég készlet:</p>
          <ul>${short.map((x) => `<li>${x.sku} ${x.name}: ${x.missing} db hiányzik</li>`).join('')}</ul><p>Amint a készlet megérkezik, a rendelést kiszedjük.</p>` });
    }
    await lowStockAlert(ctx, lines.map((l) => l.product_id));
    return 'shortage';
  }
  const where = plan.map((p) => `${p.line.sku} ${p.qty} db: ${p.stock.location}${p.stock.lot ? ` (LOT ${p.stock.lot})` : ''}`).join('; ');
  // the status change claims the order (a parallel run finds it no longer waiting)
  const upd = await run(db, "UPDATE orders SET status = 'pickable', updated_at = ? WHERE id = ? AND status IN ('received', 'shortage')", nowIso(), o.id);
  if (!upd.meta.changes) return (await first(db, 'SELECT status FROM orders WHERE id = ?', o.id)).status;
  await batch(db, [
    ...plan.map((p) => stmt(db, 'INSERT INTO reservations (order_line_id, stock_id, qty) VALUES (?, ?, ?)', p.line.id, p.stock.id, p.qty)),
    eventStmt(ctx, o.id, `Készlet lefoglalva (${o.track_expiry ? 'FEFO' : 'FIFO'}): ${where}.`),
    closeTodosStmt(ctx, { kind: 'order_shortage', refType: 'order', refId: o.id, decision: 'Készlet érkezett, a rendelés lefoglalva.' }),
  ]);
  if (urgent.length) await checkReplenish(ctx, urgent, { urgent: true, orderId: o.id });
  await lowStockAlert(ctx, lines.map((l) => l.product_id));
  return 'pickable';
}

// BT9 and every other arrival of available stock: the waiting orders of these articles are tried
// again, the oldest ship date first.
export async function recheckShortages(ctx, productIds) {
  const ids = [...new Set(productIds.filter(Boolean))];
  if (!ids.length) return 0;
  await lowStockAlert(ctx, ids); // stock arrived: an article back at its threshold may warn again later
  const orders = await all(ctx.env.DB, `SELECT DISTINCT o.id FROM orders o JOIN order_lines l ON l.order_id = o.id
    WHERE o.status = 'shortage' AND l.product_id IN (${ids.map(() => '?').join(', ')}) ORDER BY o.ship_date, o.created_at, o.id`, ...ids);
  let n = 0;
  for (const o of orders) if ((await allocate(ctx, o.id)) === 'pickable') n++;
  return n;
}

/* ------------------------------------------------------------ cancel */
// Before picking the reservation is released; after it a to-do for the shift lead (the goods go
// back to stock); a shipped order cannot be cancelled.
export async function cancelOrder(ctx, orderId, reason) {
  const db = ctx.env.DB;
  const o = await first(db, 'SELECT * FROM orders WHERE id = ?', orderId);
  if (!o) throw notFound('A rendelés nem található.');
  if (o.status === 'cancelled') return { status: 'cancelled', putBack: false };
  if (o.status === 'shipped') throw conflict('Feladott rendelés nem törölhető.');
  const before = BEFORE_PICKING.includes(o.status);
  await batch(db, [
    stmt(db, 'DELETE FROM reservations WHERE order_line_id IN (SELECT id FROM order_lines WHERE order_id = ?)', o.id),
    stmt(db, "UPDATE orders SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ?", nowIso(), nowIso(), o.id),
    eventStmt(ctx, o.id, `Törölve: ${reason}${before ? ' A foglalás felszabadult.' : ' A kiszedett áru visszatárolásra vár.'}`),
    closeTodosStmt(ctx, { kind: 'order_shortage', refType: 'order', refId: o.id, decision: 'A rendelést törölték.' }),
  ]);
  if (!before) {
    const tote = await first(db, `SELECT l.code FROM pick_task_orders pto JOIN locations l ON l.id = pto.tote_id WHERE pto.order_id = ? ORDER BY pto.task_id DESC LIMIT 1`, o.id);
    await openTodo(ctx, { kind: 'order_cancelled', clientId: o.client_id, title: `Visszatárolás: ${o.number} törölve kiszedés után`,
      details: { text: `${reason} A kiszedett árut${tote ? ` (rekesz: ${tote.code})` : ''} vissza kell tárolni (Áttár > Szabad áttárolás).` }, refType: 'order', refId: o.id });
  }
  return { status: 'cancelled', putBack: !before };
}
