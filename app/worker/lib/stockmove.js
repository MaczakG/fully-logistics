// Moving stock between locations (SZ free transfer, and the ÁTT tasks still open from before).
//
// Stock under picking (reserved by an order already in a picking round) does not move (SZ3). Other
// reservations follow the stock to its new location (SZ, ÁTT: "a foglalás átkerül az új helyre"),
// so picking uses the new place. The pick face is not replenished: no transfer task is made.

import { all, first, run } from './db.js';
import { movementStmt } from './wms.js';
import { nowIso } from './time.js';

// What of a stock row is held by orders already being picked.
export async function pickingHeld(db, stockId) {
  return (await first(db, `SELECT COALESCE(SUM(r.qty), 0) AS n FROM reservations r JOIN order_lines l ON l.id = r.order_line_id
    JOIN orders o ON o.id = l.order_id WHERE r.stock_id = ? AND o.status = 'picking'`, stockId)).n;
}

// The rows of an article on a location, in FEFO / FIFO order, each with what can be moved.
export async function movableRows(db, locationId, productId, { status = null } = {}) {
  const rows = await all(db, `SELECT s.*, c.track_expiry FROM stock s JOIN clients c ON c.id = s.client_id
    WHERE s.location_id = ? AND s.product_id = ? AND s.qty > 0 ${status ? 'AND s.status = ?' : "AND s.status IN ('available', 'quarantine')"}
    ORDER BY CASE WHEN c.track_expiry = 1 THEN s.expiry = '' ELSE 0 END, CASE WHEN c.track_expiry = 1 THEN s.expiry ELSE '' END, s.received_on, s.id`,
  locationId, productId, ...(status ? [status] : []));
  for (const r of rows) r.movable = r.qty - await pickingHeld(db, r.id);
  return rows.filter((r) => r.movable > 0);
}

// Moves qty pieces from these rows (in order) to the target. Returns the pieces moved.
// m: { reason, refType, refId, note, keepUnit (whole unit moves: the rows keep their unit_id) }
export async function moveRows(ctx, rows, qty, target, m) {
  const db = ctx.env.DB;
  let left = qty;
  for (const s of rows) {
    if (left <= 0) break;
    const take = Math.min(left, s.movable);
    if (take <= 0) continue;
    let targetId;
    if (take === s.qty && (m.keepUnit || !s.unit_id)) {
      // the whole row moves
      await run(db, 'UPDATE stock SET location_id = ?, updated_at = ? WHERE id = ?', target.id, nowIso(), s.id);
      targetId = s.id;
    } else {
      const same = await first(db, `SELECT id FROM stock WHERE location_id = ? AND product_id = ? AND status = ? AND lot = ? AND expiry = ? AND serial = ?
        AND received_on = ? AND unit_id IS NULL`, target.id, s.product_id, s.status, s.lot, s.expiry, s.serial, s.received_on);
      await run(db, 'UPDATE stock SET qty = qty - ?, updated_at = ? WHERE id = ?', take, nowIso(), s.id);
      if (same) {
        await run(db, 'UPDATE stock SET qty = qty + ?, updated_at = ? WHERE id = ?', take, nowIso(), same.id);
        targetId = same.id;
      } else {
        targetId = (await run(db, `INSERT INTO stock (client_id, product_id, location_id, lot, expiry, serial, received_on, status, qty, receipt_line_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, s.client_id, s.product_id, target.id, s.lot, s.expiry, s.serial, s.received_on, s.status, take, s.receipt_line_id)).meta.last_row_id;
      }
      // the reservations of orders not yet picked follow the pieces that moved
      let excess = (await first(db, `SELECT COALESCE(SUM(r.qty), 0) AS n FROM reservations r JOIN order_lines l ON l.id = r.order_line_id
        JOIN orders o ON o.id = l.order_id WHERE r.stock_id = ?`, s.id)).n - (s.qty - take);
      const res = excess > 0 ? await all(db, `SELECT r.id, r.qty FROM reservations r JOIN order_lines l ON l.id = r.order_line_id JOIN orders o ON o.id = l.order_id
        WHERE r.stock_id = ? AND o.status <> 'picking' ORDER BY r.id DESC`, s.id) : [];
      for (const r of res) {
        if (excess <= 0) break;
        const shift = Math.min(excess, r.qty);
        if (shift === r.qty) await run(db, 'UPDATE reservations SET stock_id = ? WHERE id = ?', targetId, r.id);
        else {
          await run(db, 'UPDATE reservations SET qty = qty - ? WHERE id = ?', shift, r.id);
          await run(db, 'INSERT INTO reservations (order_line_id, stock_id, qty) SELECT order_line_id, ?, ? FROM reservations WHERE id = ?', targetId, shift, r.id);
        }
        excess -= shift;
      }
    }
    await movementStmt(ctx, { clientId: s.client_id, productId: s.product_id, unitId: m.keepUnit ? s.unit_id : null, qty: take, from: s.location_id, to: target.id,
      lot: s.lot, expiry: s.expiry, reason: m.reason, refType: m.refType, refId: m.refId, note: m.note }).run();
    if (s.unit_id && !m.keepUnit && take < s.qty) await markBroken(db, [s.unit_id]);
    left -= take;
  }
  return qty - left;
}

/* ------------------------------------------------------------ BONTOTT */
// A unit of one article whose pieces fell below a full one (picked from, part of it moved) is
// marked broken (docs/specifikacio.md 2.: "a rendszer automatikusan bontottnak jelöli").
export async function markBroken(db, unitIds) {
  for (const id of new Set(unitIds.filter(Boolean))) {
    const u = await first(db, `SELECT u.id, u.type, u.broken, COUNT(DISTINCT s.product_id) AS products, COALESCE(SUM(s.qty), 0) AS qty,
        MAX(p.pallet_qty) AS pallet_qty, MAX(p.box_qty) AS box_qty
      FROM units u LEFT JOIN stock s ON s.unit_id = u.id AND s.qty > 0 LEFT JOIN products p ON p.id = s.product_id WHERE u.id = ? GROUP BY u.id`, id);
    if (!u || u.broken || u.products !== 1) continue;
    const full = u.type === 'pallet' ? u.pallet_qty : u.box_qty;
    if (full && u.qty < full) await run(db, 'UPDATE units SET broken = 1 WHERE id = ?', id);
  }
}

/* ------------------------------------------------------------ ÁTT6 */
// The source of a replenishment: a pallet place or shelf with the article, FEFO / FIFO, not one
// found short and under review.
export async function replenishSource(db, productId, exceptLocationId = null) {
  const rows = await all(db, `SELECT s.id, s.location_id, l.code, s.qty FROM stock s JOIN locations l ON l.id = s.location_id JOIN clients c ON c.id = s.client_id
    WHERE s.product_id = ? AND s.status = 'available' AND s.qty > 0 AND l.kind IN ('pallet', 'shelf') AND l.active = 1 AND l.id IS NOT ?
      AND NOT EXISTS (SELECT 1 FROM todos t WHERE t.kind = 'location_short' AND t.status = 'open' AND t.ref_type = 'location' AND t.ref_id = l.id)
    ORDER BY CASE WHEN c.track_expiry = 1 THEN s.expiry = '' ELSE 0 END, CASE WHEN c.track_expiry = 1 THEN s.expiry ELSE '' END, s.received_on, l.seq, s.id`,
  productId, exceptLocationId);
  for (const r of rows) {
    r.movable = r.qty - await pickingHeld(db, r.id);
    if (r.movable > 0) return r;
  }
  return null;
}
