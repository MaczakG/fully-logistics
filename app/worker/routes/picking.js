// Kiszedés (docs/specifikacio.md 4., KS1-KS5).
//
//   GET  /api/picking                                   my picking in progress, the orders to pick (customer, number,
//                                                       address; the earliest ship date first, 14:00 cut-off); for the
//                                                       shift lead the pickings and the komissiók (desktop): the orders
//                                                       waiting, in that order, and those being picked
//   POST /api/picking                   { order_id }    KS1: the operator takes one order (without order_id: the first in
//                                                       line); its items in walking order. One picking = one order, one tote.
//   GET  /api/picking/:id                               the picking: its order with the tote, items, the next item
//   POST /api/picking/:id/tote          { order_id, code }      KS5: the order's tote (an empty tote location)
//   POST /api/picking/:id/items/:item/location { code }         KS2: at the location (without EAN this identifies the article)
//   POST /api/picking/:id/items/:item/product  { code }         KS2: the article's EAN, or the unit label of a pallet / box
//   POST /api/picking/:id/items/:item/pick     { qty, tote? }   KS2-KS4: the quantity into the order's tote (scanned once, at
//                                                       the start; tote: a check, when given); less than asked is a
//                                                       shortage: another location if there is one, the location to Teendők
//   POST /api/picking/:id/finish                        KS5: every item in the tote: the picker closes the tote, the
//                                                       order goes to packing
//   POST /api/picking/:id/leave                         Kilépés: the order goes back to the queue (Kiszedhető); a tote
//                                                       scanned stays the order's, the rest is picked next time into it
//   GET  /api/totes                                     Rekeszek: every tote with the order in it now, who works on it,
//                                                       picked / missing
//   GET  /api/totes/:id                                 a tote: its order's lines (ordered, picked, missing, where from),
//                                                       the goods on it
//   POST /api/totes                     { prefix, from, to }    new totes PREFIX001..; existing codes are skipped
//
// Picked goods are stock on the tote (a location of kind tote): they no longer count as available.

import { all, batch, first, nextNumber, run, stmt } from '../lib/db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { LEADS, STAFF } from '../lib/perm.js';
import { locationByCode, logScan, movementStmt, normCode, openTodo, productByCode, scanError } from '../lib/wms.js';
import { BEFORE_PICKING, eventStmt, freeStock } from '../lib/orders.js';
import { nowIso } from '../lib/time.js';
import { markBroken } from '../lib/stockmove.js';
import { stageReached } from '../integrations/webshops/index.js';


// An order holds its tote from the tote scan (KS5) until it is packed, also while it waits to be picked
// on (Kilépés, a packing discrepancy): its latest tote. HOLDS(x): the pick_task_orders row x is such a hold.
const HOLDS = (x, o) => `${o}.status IN ('received', 'shortage', 'pickable', 'picking', 'picked', 'packing')
  AND ${x}.task_id = (SELECT MAX(z.task_id) FROM pick_task_orders z WHERE z.order_id = ${x}.order_id AND z.tote_id IS NOT NULL)`;
// The order in a tote now: the one holding it.
const TOTE_LINK = `LEFT JOIN pick_task_orders pto ON pto.rowid = (SELECT x.rowid FROM pick_task_orders x JOIN orders xo ON xo.id = x.order_id
      WHERE x.tote_id = l.id AND ${HOLDS('x', 'xo')} ORDER BY x.task_id DESC LIMIT 1)
    LEFT JOIN pick_tasks t ON t.id = pto.task_id LEFT JOIN users u ON u.id = t.user_id
    LEFT JOIN orders o ON o.id = pto.order_id LEFT JOIN clients c ON c.id = o.client_id`;
const TOTE_COLS = `l.id, l.code, l.zone, l.active, pto.task_id, t.number AS task_number, t.status AS task_status, u.name AS picker,
    o.id AS order_id, o.number AS order_number, o.status AS order_status, o.customer_name, o.carrier, c.name AS client_name,
    (SELECT COALESCE(SUM(qty), 0) FROM order_lines WHERE order_id = o.id) AS ordered,
    (SELECT COALESCE(SUM(picked_qty), 0) FROM order_lines WHERE order_id = o.id) AS picked,
    (SELECT COALESCE(SUM(qty), 0) FROM stock WHERE location_id = l.id) AS on_tote,
    CASE WHEN o.status = 'picking' AND t.status <> 'done' THEN u.name
      WHEN o.status = 'packing' THEN (SELECT su.name FROM scans sc JOIN users su ON su.id = sc.user_id
        WHERE sc.location_id = l.id AND sc.step = 'CS1' AND sc.ok = 1 ORDER BY sc.id DESC LIMIT 1) END AS worker`;
// worker: who works on the tote now: the picker while picking, the packer (the last CS1 scan of it) while packing.
// free: empty and no order; picking: being picked into it; paused: its order waits to be picked on into
// it (the picker left; part of it may be in it already); picked: all in, to packing; packing: the packer scanned it (CS1); goods: something
// is in it without an order
const toteState = (x) => {
  if (!x.order_id) return x.on_tote > 0 ? 'goods' : 'free';
  if (BEFORE_PICKING.includes(x.order_status)) return 'paused';
  if (x.order_status === 'picking' && x.task_status !== 'done') return 'picking';
  return x.order_status === 'packing' ? 'packing' : 'picked';
};
const toteRow = (x) => ({ ...x, active: !!x.active, missing: x.order_id ? Math.max(0, x.ordered - x.picked) : 0, state: toteState(x) });

const ITEM_SQL = `SELECT pi.*, p.sku, p.name, p.photo_id, l.code AS location, l.kind AS location_kind, l.product_id AS dedicated,
    s.lot, s.expiry, s.unit_id, u.code AS unit, o.number AS order_number, o.status AS order_status, t.code AS tote,
    EXISTS (SELECT 1 FROM barcodes b WHERE b.product_id = pi.product_id) AS has_barcode
  FROM pick_items pi JOIN products p ON p.id = pi.product_id JOIN locations l ON l.id = pi.location_id
  LEFT JOIN stock s ON s.id = pi.stock_id LEFT JOIN units u ON u.id = s.unit_id JOIN orders o ON o.id = pi.order_id
  LEFT JOIN pick_task_orders pto ON pto.task_id = pi.task_id AND pto.order_id = pi.order_id LEFT JOIN locations t ON t.id = pto.tote_id`;

async function loadTask(ctx, id) {
  const t = await first(ctx.env.DB, 'SELECT t.*, u.name AS user_name FROM pick_tasks t LEFT JOIN users u ON u.id = t.user_id WHERE t.id = ?', Number(id));
  if (!t) throw notFound('A kiszedés nem található.');
  return t;
}
const mine = (ctx, t) => {
  if (t.status === 'done') throw conflict(`A(z) ${t.number} kiszedés már lezárult.`);
  if (t.user_id !== ctx.user.id && !LEADS.includes(ctx.user.role_key)) throw forbidden('Ezt a rendelést egy másik raktáros szedi.');
};

async function taskDetail(ctx, id) {
  const db = ctx.env.DB;
  const t = await loadTask(ctx, id);
  const orders = (await all(db, `SELECT pto.order_id, pto.tote_id, l.code AS tote, o.number, o.status, o.customer_name, o.ship_date, o.carrier,
      EXISTS (SELECT 1 FROM pick_task_orders x WHERE x.order_id = pto.order_id AND x.task_id < pto.task_id) AS again
    FROM pick_task_orders pto JOIN orders o ON o.id = pto.order_id LEFT JOIN locations l ON l.id = pto.tote_id WHERE pto.task_id = ? ORDER BY pto.rowid`, t.id))
    .map((o) => ({ ...o, again: !!o.again }));
  const items = (await all(db, `${ITEM_SQL} WHERE pi.task_id = ? ORDER BY pi.seq, pi.id`, t.id)).map((i) => ({ ...i, has_barcode: !!i.has_barcode }));
  const live = items.filter((i) => i.order_status !== 'cancelled');
  const next = live.find((i) => i.status === 'open') || null;
  return {
    ...t, orders, items,
    totes_missing: orders.filter((o) => !o.tote_id && o.status !== 'cancelled').map((o) => o.order_id),
    next, done: items.length > 0 && !next,
  };
}

async function itemOf(ctx, taskId, itemId) {
  const it = await first(ctx.env.DB, `${ITEM_SQL} WHERE pi.id = ? AND pi.task_id = ?`, Number(itemId), Number(taskId));
  if (!it) throw notFound('A kiszedési tétel nem található.');
  if (it.status !== 'open') throw conflict('Ez a tétel már kész.');
  if (it.order_status === 'cancelled') throw conflict(`A(z) ${it.order_number} rendelést törölték: hagyd ki.`);
  return { ...it, has_barcode: !!it.has_barcode };
}

export function register(r) {
  r.get('/api/picking', async (ctx) => {
    const db = ctx.env.DB;
    const active = await first(db, `SELECT t.id, t.number, t.status, o.number AS order_number, o.customer_name FROM pick_tasks t
      LEFT JOIN pick_task_orders pto ON pto.rowid = (SELECT MIN(rowid) FROM pick_task_orders WHERE task_id = t.id) LEFT JOIN orders o ON o.id = pto.order_id
      WHERE t.user_id = ? AND t.status <> 'done' ORDER BY t.id LIMIT 1`, ctx.user.id);
    // the handheld list: who it goes to, its numbers and address, nothing more
    const pickable = await all(db, `SELECT o.id, o.number, o.external_number, o.customer_name, o.zip, o.city, o.address, o.country,
        (SELECT l.code FROM pick_task_orders z JOIN locations l ON l.id = z.tote_id WHERE z.order_id = o.id AND z.tote_id IS NOT NULL
          ORDER BY z.task_id DESC LIMIT 1) AS tote
      FROM orders o WHERE o.status = 'pickable' ORDER BY o.ship_date, o.created_at, o.id LIMIT 500`);
    const waiting = (await first(db, "SELECT COUNT(*) AS n FROM orders WHERE status = 'pickable'")).n;
    const rounds = LEADS.includes(ctx.user.role_key) ? await all(db, `SELECT t.id, t.number, t.status, t.created_at, t.done_at, u.name AS user_name,
        (SELECT COUNT(*) FROM pick_task_orders WHERE task_id = t.id) AS orders,
        (SELECT o.id FROM pick_task_orders x JOIN orders o ON o.id = x.order_id WHERE x.task_id = t.id ORDER BY x.rowid LIMIT 1) AS order_id,
        (SELECT o.number FROM pick_task_orders x JOIN orders o ON o.id = x.order_id WHERE x.task_id = t.id ORDER BY x.rowid LIMIT 1) AS order_number,
        (SELECT o.customer_name FROM pick_task_orders x JOIN orders o ON o.id = x.order_id WHERE x.task_id = t.id ORDER BY x.rowid LIMIT 1) AS customer_name,
        (SELECT l.code FROM pick_task_orders x JOIN locations l ON l.id = x.tote_id WHERE x.task_id = t.id ORDER BY x.rowid LIMIT 1) AS tote,
        (SELECT COUNT(*) FROM pick_items WHERE task_id = t.id) AS items,
        (SELECT COUNT(*) FROM pick_items WHERE task_id = t.id AND status <> 'open') AS items_done,
        (SELECT COUNT(*) FROM pick_items WHERE task_id = t.id AND status = 'short') AS short
      FROM pick_tasks t LEFT JOIN users u ON u.id = t.user_id ORDER BY t.status = 'done', t.id DESC LIMIT 300`) : [];
    // komissiók: being picked first, then the queue in KS1's order (ship date, arrival)
    const queue = LEADS.includes(ctx.user.role_key) ? await all(db, `SELECT o.id, o.number, o.external_number, o.status, o.customer_name, o.city, o.carrier,
        o.ship_date, o.created_at, c.name AS client_name, c.id AS client_id,
        (SELECT COUNT(*) FROM order_lines WHERE order_id = o.id) AS lines,
        (SELECT COALESCE(SUM(qty), 0) FROM order_lines WHERE order_id = o.id) AS pieces,
        t.id AS task_id, t.number AS task_number, u.name AS picker, tl.code AS tote,
        (SELECT COALESCE(SUM(picked_qty), 0) FROM pick_items WHERE task_id = t.id AND order_id = o.id) AS picked,
        (SELECT COUNT(*) FROM pick_items WHERE task_id = t.id AND order_id = o.id AND status = 'short') AS short
      FROM orders o JOIN clients c ON c.id = o.client_id
      LEFT JOIN pick_task_orders pto ON o.status = 'picking' AND pto.order_id = o.id
        AND pto.task_id = (SELECT MAX(task_id) FROM pick_task_orders WHERE order_id = o.id)
      LEFT JOIN pick_tasks t ON t.id = pto.task_id LEFT JOIN users u ON u.id = t.user_id LEFT JOIN locations tl ON tl.id = pto.tote_id
      WHERE o.status IN ('pickable', 'picking')
      ORDER BY o.status = 'pickable', t.id, o.ship_date, o.created_at, o.id LIMIT 1000`) : [];
    return { active, waiting, pickable, rounds, queue };
  }, { roles: STAFF });

  /* ---------------- Rekeszek */
  r.get('/api/totes', async (ctx) => {
    const rows = await all(ctx.env.DB, `SELECT ${TOTE_COLS} FROM locations l ${TOTE_LINK} WHERE l.kind = 'tote' ORDER BY l.seq, l.code LIMIT 2000`);
    return { items: rows.map(toteRow) };
  }, { roles: LEADS });

  r.get('/api/totes/:id', async (ctx) => {
    const db = ctx.env.DB;
    const row = await first(db, `SELECT ${TOTE_COLS} FROM locations l ${TOTE_LINK} WHERE l.kind = 'tote' AND l.id = ?`, Number(ctx.params.id));
    if (!row) throw notFound('Nincs ilyen rekesz.');
    const tote = toteRow(row);
    // the order's lines: how much is in the tote and how much is still missing; the locations it
    // is still to be picked from (open items of the picking); nothing open and still missing is a shortage
    const lines = tote.order_id ? (await all(db, `SELECT ol.id, ol.qty, ol.picked_qty, p.id AS product_id, p.sku, p.name, p.photo_id,
        (SELECT GROUP_CONCAT(lc.code || ' (' || (pi.qty - pi.picked_qty) || ' db)', ', ') FROM pick_items pi JOIN locations lc ON lc.id = pi.location_id
          WHERE pi.order_line_id = ol.id AND pi.task_id = ? AND pi.status = 'open') AS open_from,
        (SELECT COUNT(*) FROM pick_items pi WHERE pi.order_line_id = ol.id AND pi.task_id = ? AND pi.status = 'short') AS shorts,
        (SELECT COALESCE(SUM(qty), 0) FROM reservations WHERE order_line_id = ol.id) AS reserved
      FROM order_lines ol JOIN products p ON p.id = ol.product_id WHERE ol.order_id = ? ORDER BY ol.id`, tote.task_id, tote.task_id, tote.order_id))
      .map((l) => {
        const missing = Math.max(0, l.qty - l.picked_qty);
        return { ...l, missing, state: !missing ? 'done' : l.open_from || l.reserved ? 'open' : l.shorts || tote.state !== 'picking' ? 'short' : 'open' };
      }) : [];
    const goods = await all(db, `SELECT s.id, s.qty, s.lot, s.expiry, p.id AS product_id, p.sku, p.name FROM stock s JOIN products p ON p.id = s.product_id
      WHERE s.location_id = ? AND s.qty > 0 ORDER BY p.sku`, tote.id);
    return { ...tote, lines, goods };
  }, { roles: LEADS });

  r.post('/api/totes', async (ctx) => {
    const db = ctx.env.DB;
    const d = validate(await ctx.body(), {
      prefix: { type: 'str', required: true, max: 10 },
      from: { type: 'int', min: 0, max: 99999, required: true },
      to: { type: 'int', min: 0, max: 99999, required: true },
    });
    if (d.to < d.from) throw badRequest('A tartomány vége nem lehet kisebb az elejénél.', { to: 'Legalább a kezdő szám.' });
    if (d.to - d.from >= 500) throw badRequest('Egyszerre legfeljebb 500 rekesz vehető fel.', { to: 'Legfeljebb 500 rekesz.' });
    const width = Math.max(3, String(d.to).length);
    const prefix = d.prefix.toUpperCase();
    const codes = [];
    for (let n = d.from; n <= d.to; n++) codes.push(`${prefix}${String(n).padStart(width, '0')}`);
    const existing = new Set((await all(db, `SELECT code FROM locations WHERE code IN (${codes.map(() => '?').join(', ')})`, ...codes)).map((x) => x.code));
    const fresh = codes.filter((x) => !existing.has(x));
    const seq = ((await first(db, "SELECT MAX(seq) AS m FROM locations WHERE kind = 'tote'")).m || 0) + 1;
    if (fresh.length) await batch(db, fresh.map((code, i) => stmt(db, "INSERT INTO locations (code, zone, kind, seq) VALUES (?, 'REKESZ', 'tote', ?)", code, seq + i)));
    await audit(ctx, { module: 'locations', action: 'create', entity: 'location', summary: `${fresh.length} új rekesz (${prefix}...)` });
    return { created: fresh.length, skipped: [...existing] };
  }, { roles: LEADS });

  /* ---------------- KS1: the operator takes one order */
  r.post('/api/picking', async (ctx) => {
    const db = ctx.env.DB;
    let body = {};
    try { body = await ctx.body(); } catch { /* no body: the first in line */ }
    const d = validate(body, { order_id: { type: 'id', nullable: true } });
    const active = await first(db, "SELECT id FROM pick_tasks WHERE user_id = ? AND status <> 'done' ORDER BY id LIMIT 1", ctx.user.id);
    if (active) {
      if (d.order_id && !(await first(db, 'SELECT order_id FROM pick_task_orders WHERE task_id = ? AND order_id = ?', active.id, d.order_id))) {
        const cur = await first(db, 'SELECT o.number FROM pick_task_orders pto JOIN orders o ON o.id = pto.order_id WHERE pto.task_id = ? LIMIT 1', active.id);
        throw conflict(`Előbb fejezd be a(z) ${cur ? cur.number : 'megkezdett'} rendelés kiszedését, vagy lépj ki belőle.`);
      }
      return taskDetail(ctx, active.id);
    }
    let order;
    if (d.order_id) {
      order = await first(db, 'SELECT id, number, status FROM orders WHERE id = ?', d.order_id);
      if (!order) throw notFound('A rendelés nem található.');
      if (order.status !== 'pickable') {
        throw conflict(order.status === 'picking' ? `A(z) ${order.number} rendelést már más szedi. Válassz másikat.` : `A(z) ${order.number} rendelés most nem szedhető ki.`);
      }
    } else {
      order = await first(db, "SELECT id, number FROM orders WHERE status = 'pickable' ORDER BY ship_date, created_at, id LIMIT 1");
      if (!order) throw conflict('Nincs kiszedhető rendelés.');
    }
    const number = await nextNumber(db, 'K');
    const res = await run(db, "INSERT INTO pick_tasks (number, status, user_id, started_at) VALUES (?, 'picking', ?, ?)", number, ctx.user.id, nowIso());
    const taskId = res.meta.last_row_id;
    // claim the order first: one order is picked by one operator
    const claimed = await run(db, "UPDATE orders SET status = 'picking', updated_at = ? WHERE id = ? AND status = 'pickable'", nowIso(), order.id);
    if (!claimed.meta.changes) {
      await run(db, 'DELETE FROM pick_tasks WHERE id = ?', taskId);
      throw conflict(`A(z) ${order.number} rendelést közben más vette át. Válassz másikat.`);
    }
    const items = await all(db, `SELECT r.qty, r.stock_id, ol.id AS line_id, ol.order_id, ol.product_id, s.location_id
      FROM reservations r JOIN order_lines ol ON ol.id = r.order_line_id JOIN stock s ON s.id = r.stock_id JOIN locations l ON l.id = s.location_id
      WHERE ol.order_id = ? ORDER BY l.seq, l.code, ol.id`, order.id);
    // Picked again (after a packing discrepancy): into the tote the rest of the order is in, without
    // a tote scan, unless another order holds that tote meanwhile. One order, one tote, one package.
    const prev = await first(db, `SELECT pto.tote_id, l.code FROM pick_task_orders pto JOIN locations l ON l.id = pto.tote_id
      WHERE pto.order_id = ? AND pto.tote_id IS NOT NULL ORDER BY pto.task_id DESC LIMIT 1`, order.id);
    const taken = prev && await first(db, `SELECT 1 FROM pick_task_orders pto JOIN orders o ON o.id = pto.order_id
      WHERE pto.tote_id = ? AND pto.order_id <> ? AND ${HOLDS('pto', 'o')} LIMIT 1`, prev.tote_id, order.id);
    const tote = prev && !taken ? prev : null;
    await batch(db, [
      stmt(db, 'INSERT INTO pick_task_orders (task_id, order_id, tote_id) VALUES (?, ?, ?)', taskId, order.id, tote ? tote.tote_id : null),
      ...items.map((x, i) => stmt(db, `INSERT INTO pick_items (task_id, order_id, order_line_id, product_id, location_id, stock_id, qty, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        taskId, x.order_id, x.line_id, x.product_id, x.location_id, x.stock_id, x.qty, i + 1)),
      eventStmt(ctx, order.id, `Kiszedés alatt: ${number} (${ctx.user.name})${tote ? `, a rendelés rekeszébe (${tote.code})` : ''}.`),
    ]);
    await audit(ctx, { module: 'picking', action: 'create', entity: 'pick_task', entityId: taskId, summary: `${number}: ${order.number}` });
    await stageReached(ctx, [order.id], 'picking'); // the shop's status, if the connection sends it
    return taskDetail(ctx, taskId);
  }, { roles: STAFF });

  r.get('/api/picking/:id', (ctx) => taskDetail(ctx, ctx.params.id), { roles: STAFF });

  /* ---------------- KS5: a tote for each order */
  r.post('/api/picking/:id/tote', async (ctx) => {
    const db = ctx.env.DB;
    const t = await loadTask(ctx, ctx.params.id);
    mine(ctx, t);
    const d = validate(await ctx.body(), { order_id: { type: 'id', required: true }, code: { type: 'str', required: true, max: 60 } });
    const link = await first(db, 'SELECT * FROM pick_task_orders WHERE task_id = ? AND order_id = ?', t.id, d.order_id);
    if (!link) throw notFound('A rendelés nem ehhez a kiszedéshez tartozik.');
    const tote = await locationByCode(db, d.code);
    if (!tote || tote.kind !== 'tote') throw await scanError(ctx, { step: 'KS5', code: d.code, message: 'Ez nem rekesz.' });
    const busy = await first(db, `SELECT o.number FROM pick_task_orders pto JOIN orders o ON o.id = pto.order_id
      WHERE pto.tote_id = ? AND ${HOLDS('pto', 'o')} AND pto.order_id <> ? LIMIT 1`, tote.id, d.order_id);
    if (busy) throw await scanError(ctx, { step: 'KS5', code: d.code, locationId: tote.id, message: `A(z) ${tote.code} rekesz foglalt: ${busy.number}.` });
    // goods in it are fine when they are this order's (it was in this tote before)
    const ours = await first(db, 'SELECT 1 FROM pick_task_orders WHERE tote_id = ? AND order_id = ? AND task_id <> ? LIMIT 1', tote.id, d.order_id, t.id);
    if (!ours && await first(db, 'SELECT id FROM stock WHERE location_id = ? AND qty > 0 LIMIT 1', tote.id)) {
      throw await scanError(ctx, { step: 'KS5', code: d.code, locationId: tote.id, message: `A(z) ${tote.code} rekeszben áru van. Válassz üres rekeszt.` });
    }
    await run(db, 'UPDATE pick_task_orders SET tote_id = ? WHERE task_id = ? AND order_id = ?', tote.id, t.id, d.order_id);
    await logScan(ctx, { step: 'KS5', code: d.code, locationId: tote.id });
    return taskDetail(ctx, t.id);
  }, { roles: STAFF });

  /* ---------------- KS2: the location */
  r.post('/api/picking/:id/items/:item/location', async (ctx) => {
    const t = await loadTask(ctx, ctx.params.id);
    mine(ctx, t);
    const it = await itemOf(ctx, t.id, ctx.params.item);
    const { code } = validate(await ctx.body(), { code: { type: 'str', required: true, max: 60 } });
    if (normCode(code).toUpperCase() !== it.location.toUpperCase()) {
      throw await scanError(ctx, { step: 'KS2', code, message: `Rossz hely. Menj ide: ${it.location}.` });
    }
    await logScan(ctx, { step: 'KS2', code, locationId: it.location_id });
    // without EAN the dedicated location identifies the article
    return { ok: true, identified: !it.has_barcode };
  }, { roles: STAFF });

  /* ---------------- KS2: the article (or the unit label) */
  r.post('/api/picking/:id/items/:item/product', async (ctx) => {
    const db = ctx.env.DB;
    const t = await loadTask(ctx, ctx.params.id);
    mine(ctx, t);
    const it = await itemOf(ctx, t.id, ctx.params.item);
    const { code } = validate(await ctx.body(), { code: { type: 'str', required: true, max: 120 } });
    if (it.unit && normCode(code).toUpperCase() === it.unit.toUpperCase()) {
      await logScan(ctx, { step: 'KS2', code, locationId: it.location_id, message: 'Egységcímke' });
      return { ok: true };
    }
    const client = await first(db, 'SELECT client_id FROM products WHERE id = ?', it.product_id);
    const p = await productByCode(db, client.client_id, code);
    if (!p || p.id !== it.product_id) throw await scanError(ctx, { step: 'KS2', code, locationId: it.location_id, message: p ? `Rossz termék: ez a(z) ${p.sku}, a(z) ${it.sku} kell.` : 'Ismeretlen kód. Szkenneld a termék EAN kódját.' });
    await logScan(ctx, { step: 'KS2', code, locationId: it.location_id });
    return { ok: true };
  }, { roles: STAFF });

  /* ---------------- KS2-KS4: into the tote */
  r.post('/api/picking/:id/items/:item/pick', async (ctx) => {
    const db = ctx.env.DB;
    const t = await loadTask(ctx, ctx.params.id);
    mine(ctx, t);
    const it = await itemOf(ctx, t.id, ctx.params.item);
    const d = validate(await ctx.body(), { qty: { type: 'int', min: 0, max: it.qty, required: true }, tote: { type: 'str', max: 60, default: '' } });
    const link = await first(db, 'SELECT pto.tote_id, l.code FROM pick_task_orders pto LEFT JOIN locations l ON l.id = pto.tote_id WHERE pto.task_id = ? AND pto.order_id = ?', t.id, it.order_id);
    if (!link.tote_id) throw conflict(`Előbb rendelj rekeszt a(z) ${it.order_number} rendeléshez.`);
    // the tote was scanned when the picking started: the goods go into it without another scan
    if (d.qty > 0 && d.tote && normCode(d.tote).toUpperCase() !== link.code.toUpperCase()) {
      throw await scanError(ctx, { step: 'KS5', code: d.tote || '-', message: `Rossz rekesz. A(z) ${it.order_number} rekesze: ${link.code}.` });
    }
    const stock = await first(db, 'SELECT * FROM stock WHERE id = ?', it.stock_id);
    if (stock && d.qty > stock.qty) throw badRequest(`A rendszer szerint a helyen csak ${stock.qty} db van.`, { qty: `Legfeljebb ${stock.qty}.` });
    const statements = [];
    if (d.qty > 0) {
      const same = await first(db, `SELECT id FROM stock WHERE location_id = ? AND product_id = ? AND lot = ? AND expiry = ? AND serial = ? AND received_on = ? AND unit_id IS NULL`,
        link.tote_id, it.product_id, stock.lot, stock.expiry, stock.serial, stock.received_on);
      statements.push(
        stmt(db, 'UPDATE stock SET qty = qty - ?, updated_at = ? WHERE id = ?', d.qty, nowIso(), stock.id),
        same ? stmt(db, 'UPDATE stock SET qty = qty + ? WHERE id = ?', d.qty, same.id)
          : stmt(db, `INSERT INTO stock (client_id, product_id, location_id, lot, expiry, serial, received_on, status, qty, receipt_line_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'available', ?, ?)`, stock.client_id, it.product_id, link.tote_id, stock.lot, stock.expiry, stock.serial, stock.received_on, d.qty, stock.receipt_line_id),
        stmt(db, 'UPDATE order_lines SET picked_qty = picked_qty + ? WHERE id = ?', d.qty, it.order_line_id),
        movementStmt(ctx, { clientId: stock.client_id, productId: it.product_id, unitId: stock.unit_id, qty: d.qty, from: it.location_id, to: link.tote_id,
          lot: stock.lot, expiry: stock.expiry, reason: 'pick', refType: 'order', refId: it.order_id, note: `${t.number} → ${link.code}` }),
      );
    }
    // the reservation of this item is used up (picked) or released (short)
    const resv = '(SELECT id FROM reservations WHERE order_line_id = ? AND stock_id = ? ORDER BY id LIMIT 1)';
    statements.push(stmt(db, `DELETE FROM reservations WHERE id = ${resv} AND qty <= ?`, it.order_line_id, it.stock_id, it.qty));
    statements.push(stmt(db, `UPDATE reservations SET qty = qty - ? WHERE id = ${resv} AND qty > ?`, it.qty, it.order_line_id, it.stock_id, it.qty));
    const missing = it.qty - d.qty;
    statements.push(stmt(db, 'UPDATE pick_items SET picked_qty = ?, status = ? WHERE id = ?', d.qty, missing ? 'short' : 'done', it.id));
    await batch(db, statements);
    await logScan(ctx, { step: 'KS2', code: link.code, locationId: link.tote_id, message: `${it.sku} ${d.qty}/${it.qty} db → ${it.order_number}` });
    if (d.qty > 0 && stock.unit_id) await markBroken(db, [stock.unit_id]); // picked from a unit: BONTOTT

    let replacement = null;
    if (missing) {
      // KS4: the location to the shift lead, the rest from another location if there is one
      await openTodo(ctx, { kind: 'location_short', title: `Hiányos hely: ${it.location} (${it.sku})`, refType: 'location', refId: it.location_id,
        details: { text: `Kiszedéskor (${t.number}, ${it.order_number}) ${it.qty} db helyett ${d.qty} db volt itt. Ellenőrizd a hely készletét, és javítsd.` } });
      const c = await first(db, 'SELECT c.track_expiry FROM orders o JOIN clients c ON c.id = o.client_id WHERE o.id = ?', it.order_id);
      const other = (await freeStock(db, it.product_id, !!c.track_expiry)).filter((s) => s.location_id !== it.location_id);
      let need = missing;
      const add = [];
      const maxSeq = (await first(db, 'SELECT MAX(seq) AS m FROM pick_items WHERE task_id = ?', t.id)).m || 0;
      for (const s of other) {
        if (!need) break;
        const take = Math.min(need, s.free);
        add.push(stmt(db, 'INSERT INTO reservations (order_line_id, stock_id, qty) VALUES (?, ?, ?)', it.order_line_id, s.id, take),
          stmt(db, 'INSERT INTO pick_items (task_id, order_id, order_line_id, product_id, location_id, stock_id, qty, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            t.id, it.order_id, it.order_line_id, it.product_id, s.location_id, s.id, take, maxSeq + add.length / 2 + 1));
        replacement = replacement || s.location;
        need -= take;
      }
      add.push(eventStmt(ctx, it.order_id, `Kiszedési hiány: ${it.sku} ${missing} db a(z) ${it.location} helyen${replacement ? `, másik hely: ${replacement}` : ', és nincs más hely'}.`));
      await batch(db, add);
      await audit(ctx, { module: 'picking', action: 'short', entity: 'pick_item', entityId: it.id, summary: `${t.number}: ${it.location} ${it.sku} hiány ${missing} db` });
    }
    return { ...(await taskDetail(ctx, t.id)), short: missing ? { missing, replacement } : null };
  }, { roles: STAFF });

  /* ---------------- KS5: the totes at the packing station */
  r.post('/api/picking/:id/finish', async (ctx) => {
    const db = ctx.env.DB;
    const t = await loadTask(ctx, ctx.params.id);
    mine(ctx, t);
    const detail = await taskDetail(ctx, t.id);
    if (detail.next) throw conflict('Még van kiszedendő tétel.');
    const live = detail.orders.filter((o) => o.status === 'picking');
    await batch(db, [
      stmt(db, "UPDATE pick_tasks SET status = 'done', done_at = ? WHERE id = ?", nowIso(), t.id),
      ...live.map((o) => stmt(db, "UPDATE orders SET status = 'picked', updated_at = ? WHERE id = ? AND status = 'picking'", nowIso(), o.order_id)),
      ...live.map((o) => eventStmt(ctx, o.order_id, `Kiszedve, a rekesz (${o.tote}) lezárva.`)),
    ]);
    return taskDetail(ctx, t.id);
  }, { roles: STAFF });

  /* ---------------- Kilépés: the order back to the queue */
  // No tote scanned yet: as if it was never taken (the task goes). A tote scanned: the order keeps it
  // (HOLDS), with whatever is picked into it; the task closes; the rest keeps its reservations and is
  // picked next time, by anyone, into the same tote without a scan (see KS1).
  r.post('/api/picking/:id/leave', async (ctx) => {
    const db = ctx.env.DB;
    const t = await loadTask(ctx, ctx.params.id);
    mine(ctx, t);
    const detail = await taskDetail(ctx, t.id);
    const started = detail.items.some((i) => i.status !== 'open');
    const live = detail.orders.filter((o) => o.status === 'picking');
    const keep = started || live.some((o) => o.tote_id);
    const now = nowIso();
    await batch(db, [
      ...(keep ? [
        stmt(db, "DELETE FROM pick_items WHERE task_id = ? AND status = 'open'", t.id),
        stmt(db, "UPDATE pick_tasks SET status = 'done', done_at = ? WHERE id = ?", now, t.id),
      ] : [
        stmt(db, 'DELETE FROM pick_items WHERE task_id = ?', t.id),
        stmt(db, 'DELETE FROM pick_task_orders WHERE task_id = ?', t.id),
        stmt(db, 'DELETE FROM pick_tasks WHERE id = ?', t.id),
      ]),
      ...live.map((o) => stmt(db, "UPDATE orders SET status = 'pickable', updated_at = ? WHERE id = ? AND status = 'picking'", now, o.order_id)),
      ...live.map((o) => eventStmt(ctx, o.order_id, o.tote
        ? `Kiszedés félbehagyva: ${t.number} (${ctx.user.name}). A rekesz (${o.tote}) a rendelésé marad${started ? ', ami kész, benne van' : ''}; a többi újra kiszedhető.`
        : `Kiszedés megszakítva: ${t.number} (${ctx.user.name}). A rendelés újra kiszedhető.`)),
    ]);
    await audit(ctx, { module: 'picking', action: 'leave', entity: 'pick_task', entityId: t.id,
      summary: `${t.number}: ${live.map((o) => o.number).join(', ')} ${keep ? 'félbehagyva' : 'megszakítva'}` });
    return { ok: true, kept: started, tote: live.map((o) => o.tote).find(Boolean) || null };
  }, { roles: STAFF });
}
