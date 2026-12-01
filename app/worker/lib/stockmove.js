// Moving stock between locations (ÁTT replenishment, SZ free transfer) and the replenishment check.
//
// Stock under picking (reserved by an order already in a picking round) does not move (SZ3). Other
// reservations follow the stock to its new location (SZ, ÁTT: "a foglalás átkerül az új helyre"),
// so picking uses the new place.
//
// ÁTT1-ÁTT2: after every stock movement off a pick face (picking, transfer, correction) the article's
// pick face stock is checked against its minimum (Cikk: kispolc minimum, feltöltési mennyiség); below
// it a transfer task is made: from a pallet place or shelf (FEFO / FIFO) to the article's pick face,
// the refill quantity but at most what is on the source. One open task per article. A reservation
// that had to go to a pallet place because the pick face was short makes the task urgent.

import { all, first, nextNumber, run } from './db.js';
import { movementStmt } from './wms.js';
import { suggestForPieces } from './slotting.js';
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
    left -= take;
  }
  return qty - left;
}

/* ------------------------------------------------------------ ÁTT1-ÁTT2 */
const PICKFACE_QTY = `SELECT COALESCE(SUM(s.qty), 0) AS n FROM stock s JOIN locations l ON l.id = s.location_id
  WHERE s.product_id = ? AND s.status = 'available' AND l.kind = 'pickface'`;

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

// Makes the transfer task when the pick face is below its minimum (or marks the open one urgent).
export async function checkReplenish(ctx, productIds, { urgent = false, orderId = null } = {}) {
  const db = ctx.env.DB;
  const made = [];
  for (const id of [...new Set(productIds.filter(Boolean))]) {
    const p = await first(db, `SELECT p.id, p.sku, p.pickface_min, p.pickface_refill, EXISTS (SELECT 1 FROM barcodes b WHERE b.product_id = p.id) AS has_barcode
      FROM products p WHERE p.id = ?`, id);
    if (!p || p.pickface_min == null || !p.pickface_refill) continue;
    const openTask = await first(db, "SELECT id, urgent FROM transfer_tasks WHERE product_id = ? AND status IN ('open', 'in_progress')", id);
    if (openTask) {
      if (urgent && !openTask.urgent) await run(db, 'UPDATE transfer_tasks SET urgent = 1, order_id = COALESCE(order_id, ?) WHERE id = ?', orderId, openTask.id);
      continue;
    }
    const onFace = (await first(db, PICKFACE_QTY, id)).n;
    if (!urgent && onFace >= p.pickface_min) continue;
    const target = await suggestForPieces(db, { id, has_barcode: !!p.has_barcode });
    const source = await replenishSource(db, id);
    if (!target || !source) continue;
    const number = await nextNumber(db, 'ATT');
    await run(db, `INSERT INTO transfer_tasks (number, product_id, from_location_id, to_location_id, qty, urgent, order_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      number, id, source.location_id, target.id, Math.min(p.pickface_refill, source.movable), urgent ? 1 : 0, orderId);
    made.push(number);
  }
  return made;
}
