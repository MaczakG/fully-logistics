// Betárolás (docs/specifikacio.md 2., BT1-BT9).
//
//   GET  /api/putaways?client_id=&q=&state=open|closed|all  the BT documents (one per receipt or return), the open ones
//                                                         by default: the deadline first, how many items are stored
//   GET  /api/putaways/:id                                one BT: its items (the article lines), their pallets and
//                                                         boxes, where they went, and the putaway movements; a
//                                                         packaging BT its packaging lines
//   POST /api/putaways/packaging { client_id, lines: [{ packaging_id, qty, location_id }] }   packaging from a
//                                                         supplier (a partner of kind packaging) onto packaging
//                                                         locations, on the desktop in one go: the BT is stored
//   GET  /api/putaway?client_id=&q=                       the handheld list: items still to label or store, labelled units
//                                                         on the putaway zone; the deadline (24 h from arrival) first
//   GET  /api/putaway/:id                                 one item, with the pick face suggestion for pieces (BT6, BT7)
//                                                         and its units so far (one row per pallet or box)
//   POST /api/putaway/:id/labels { units: [{ no, qty, broken }], unit_size }   BT2: a label for every pallet or box
//                                                         of the item still to label, at once: the pieces of a full
//                                                         unit from the article (unit_size when it has none, saved
//                                                         to it), the broken one found at receiving with its count
//   POST /api/putaway/:id/units  { contents: [{ item_id, qty }] }    BT2: one mixed unit (more articles share it)
//   POST /api/units/:id/broken   { qty }                  BONTOTT: a labelled unit has fewer pieces (relabelled)
//   POST /api/units/scan         { code }                 BT3: the unit by its label, its contents, the suggested location
//   POST /api/units/:id/store    { location, confirm }    BT4: onto the location; another one than suggested needs confirm
//   POST /api/putaway/:id/product { code }                BT7: the scanned article must be the item's
//   POST /api/putaway/:id/store  { location, qty, confirm }    BT8: pieces onto a pick face
//
// Before any of it the article needs a weight (POST /api/products/:id/weight: "Mérd le a terméket").
// BT1: the unit chosen at receiving decides the branch: pallet or box → BT2, piece → BT5.

import { all, batch, first, nextNumber, run, stmt } from '../lib/db.js';
import { HttpError, badRequest, conflict, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { STAFF } from '../lib/perm.js';
import { MOVES_SQL, locationByCode, logScan, movementStmt, normCode, otherClientMessage, otherClientOn, packagingAlerts, productByCode, scanError } from '../lib/wms.js';
import { nowIso } from '../lib/time.js';
import { recheckShortages } from '../lib/orders.js';
import { suggestForPieces, suggestForUnit } from '../lib/slotting.js';
import { unitSize } from '../lib/receiptcheck.js';
import { fitCheck } from '../lib/fit.js';

const ITEM_SQL = `SELECT pi.*, p.sku, p.name, p.photo_id, p.weight_g, p.storage_mode, p.pallet_qty, p.box_qty,
    EXISTS (SELECT 1 FROM barcodes b WHERE b.product_id = p.id) AS has_barcode, c.code AS client_code, c.name AS client_name,
    COALESCE(r.number, rt.number, '') AS source_number, rl.note_qty
  FROM putaway_items pi JOIN products p ON p.id = pi.product_id JOIN clients c ON c.id = pi.client_id
  LEFT JOIN receipt_lines rl ON pi.source_type = 'receipt' AND rl.id = pi.source_id LEFT JOIN receipts r ON r.id = rl.receipt_id
  LEFT JOIN return_lines xl ON pi.source_type = 'return' AND xl.id = pi.source_id LEFT JOIN returns rt ON rt.id = xl.return_id`;

// A BT document: its client, its source (receipt or return) and the figures of its items, an item
// being an article with one LOT (the lines of one article and LOT count once). A packaging BT
// (source 'packaging') has packaging lines instead, stored when it is made.
const PACKAGING_LINES = '(SELECT COUNT(*) FROM putaway_packaging WHERE putaway_id = pw.id)';
const DOC_SQL = `SELECT pw.*, c.code AS client_code, c.name AS client_name, COALESCE(r.number, rt.number, '') AS source_number,
    (SELECT name FROM users WHERE id = pw.created_by) AS created_by_name,
    (SELECT MIN(deadline_at) FROM putaway_items WHERE putaway_id = pw.id AND status = 'waiting') AS deadline_at,
    (SELECT MIN(received_on) FROM putaway_items WHERE putaway_id = pw.id) AS received_on,
    (SELECT COUNT(DISTINCT product_id || '|' || lot) FROM putaway_items WHERE putaway_id = pw.id) + ${PACKAGING_LINES} AS items,
    (SELECT COUNT(DISTINCT product_id || '|' || lot) FROM putaway_items WHERE putaway_id = pw.id) + ${PACKAGING_LINES}
      - (SELECT COUNT(DISTINCT product_id || '|' || lot) FROM putaway_items WHERE putaway_id = pw.id AND status <> 'stored') AS stored,
    COALESCE((SELECT GROUP_CONCAT(t, ', ') FROM (SELECT DISTINCT p.sku || ' ' || p.name AS t FROM putaway_items pi JOIN products p ON p.id = pi.product_id
      WHERE pi.putaway_id = pw.id ORDER BY pi.id)),
      (SELECT GROUP_CONCAT(t, ', ') FROM (SELECT DISTINCT p.name AS t FROM putaway_packaging pp JOIN packaging p ON p.id = pp.packaging_id
      WHERE pp.putaway_id = pw.id ORDER BY pp.id))) AS articles,
    (SELECT COUNT(*) FROM putaway_items pi JOIN products p ON p.id = pi.product_id WHERE pi.putaway_id = pw.id AND pi.status = 'waiting' AND COALESCE(p.weight_g, 0) = 0) AS no_weight,
    (SELECT COALESCE(SUM(qty - done_qty), 0) FROM putaway_items WHERE putaway_id = pw.id AND unit_type <> 'piece' AND status = 'waiting') AS to_label,
    (SELECT COUNT(DISTINCT s.unit_id) FROM stock s JOIN putaway_items pi ON pi.id = s.putaway_item_id
      WHERE pi.putaway_id = pw.id AND s.status = 'putaway' AND s.qty > 0 AND s.unit_id IS NOT NULL) AS labelled
  FROM putaways pw JOIN clients c ON c.id = pw.client_id
  LEFT JOIN receipts r ON pw.source_type = 'receipt' AND r.id = pw.source_id LEFT JOIN returns rt ON pw.source_type = 'return' AND rt.id = pw.source_id`;

// The Betárolás (BT) of a receipt or return: one document per source, made with its first item and
// reopened when an item comes later (a pending line resolved, one more returned piece).
// -> { number, stmts }: the statements make or reopen it; an item takes the document by its number.
export async function putawayDoc(db, { clientId, sourceType, sourceId }) {
  const doc = await first(db, 'SELECT id, number FROM putaways WHERE source_type = ? AND source_id = ? ORDER BY id DESC LIMIT 1', sourceType, sourceId);
  if (doc) return { number: doc.number, stmts: [stmt(db, "UPDATE putaways SET status = 'waiting', done_at = NULL WHERE id = ?", doc.id)] };
  const number = await nextNumber(db, 'BT');
  return { number, stmts: [stmt(db, 'INSERT INTO putaways (number, client_id, source_type, source_id) VALUES (?, ?, ?, ?)', number, clientId, sourceType, sourceId)] };
}

// A BT is stored when every item of it is (and it has any).
export const putawayDoneStmt = (db, docId) => stmt(db, `UPDATE putaways SET status = 'stored', done_at = ? WHERE id = ? AND status = 'waiting'
  AND EXISTS (SELECT 1 FROM putaway_items WHERE putaway_id = putaways.id) AND NOT EXISTS (SELECT 1 FROM putaway_items WHERE putaway_id = putaways.id AND status <> 'stored')`, nowIso(), docId);

const needConfirm = (message, suggestion) => Object.assign(new HttpError(409, message, 'needs_confirm'), { fields: { location: message, suggestion: suggestion ? suggestion.code : '' } });

async function loadItem(db, id) {
  const it = await first(db, `${ITEM_SQL} WHERE pi.id = ?`, Number(id));
  if (!it) throw notFound('A betárolandó tétel nem található.');
  return { ...it, has_barcode: !!it.has_barcode, remaining: it.qty - it.done_qty };
}

// BT2: the units of an item still to label, numbered on from the ones made: a full one's pieces from
// the article, the broken one chosen at receiving (ÁT6) with its own count.
async function labelPlan(db, it) {
  if (it.unit_type === 'piece') return null;
  const line = it.source_type === 'receipt' ? await first(db, 'SELECT broken_no, broken_qty FROM receipt_lines WHERE id = ?', it.source_id) : null;
  const p = await first(db, 'SELECT pallet_qty, box_qty FROM products WHERE id = ?', it.product_id);
  const size = unitSize(it.unit_type, p);
  const units = [];
  for (let no = it.done_qty + 1; no <= it.qty; no++) {
    const broken = !!(line && line.broken_no === no);
    units.push({ no, qty: broken ? line.broken_qty : size, broken });
  }
  return { size, units };
}

// Makes a unit on the putaway zone with its contents (BT2). -> the unit's id
async function makeUnit(ctx, zone, it, parts, { seq = null, broken = false } = {}) {
  const db = ctx.env.DB;
  const res = await run(db, 'INSERT INTO units (code, type, client_id, location_id, receipt_line_id, created_by, seq, broken) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    `E-TMP-${crypto.randomUUID()}`, it.unit_type, it.client_id, zone.id, it.source_type === 'receipt' ? it.source_id : null, ctx.user.id, seq, broken ? 1 : 0);
  const unitId = res.meta.last_row_id;
  const statements = [stmt(db, 'UPDATE units SET code = ? WHERE id = ?', `E-${String(unitId).padStart(6, '0')}`, unitId)];
  for (const { item, qty } of parts) {
    statements.push(stmt(db, `INSERT INTO stock (client_id, product_id, location_id, unit_id, lot, expiry, serial, received_on, status, qty, receipt_line_id, putaway_item_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'putaway', ?, ?, ?)`, item.client_id, item.product_id, zone.id, unitId, item.lot, item.expiry, item.serial, item.received_on, qty,
    item.source_type === 'receipt' ? item.source_id : null, item.id));
    statements.push(stmt(db, 'UPDATE putaway_items SET done_qty = done_qty + 1 WHERE id = ?', item.id));
  }
  await batch(db, statements);
  return unitId;
}

const weighFirst = (it) => {
  if (!it.weight_g) throw new HttpError(409, `Mérd le a terméket: ${it.sku} ${it.name}. 1 darab súlya kell a cikktörzsbe.`, 'weight_missing');
};

async function putawayZone(db) {
  const z = await first(db, "SELECT id, code FROM locations WHERE kind = 'putaway' AND active = 1 ORDER BY seq, code LIMIT 1");
  if (!z) throw conflict('Nincs betárolásra váró zóna. A Törzsadatok > Helyek alatt vegyél fel egyet.');
  return z;
}

const occupied = async (db, locationId) => !!(await first(db, 'SELECT id FROM stock WHERE location_id = ? AND qty > 0 LIMIT 1', locationId));

// An item is stored when every unit of it was labelled and every labelled part is on a location.
function finishStmts(db, items) {
  return items.flatMap((id) => [
    stmt(db, `UPDATE putaway_items SET status = 'stored' WHERE id = ? AND status = 'waiting' AND done_qty >= qty
      AND NOT EXISTS (SELECT 1 FROM stock WHERE putaway_item_id = ? AND status = 'putaway' AND qty > 0)`, id, id),
    stmt(db, `UPDATE receipt_lines SET status = 'stored' WHERE id = (SELECT source_id FROM putaway_items WHERE id = ? AND source_type = 'receipt' AND status = 'stored')`, id),
    stmt(db, `UPDATE putaways SET status = 'stored', done_at = ? WHERE id = (SELECT putaway_id FROM putaway_items WHERE id = ? AND status = 'stored') AND status = 'waiting'
      AND NOT EXISTS (SELECT 1 FROM putaway_items WHERE putaway_id = putaways.id AND status <> 'stored')`, nowIso(), id),
  ]);
}

async function unitDetail(db, unitId) {
  const u = await first(db, `SELECT u.*, l.code AS location, l.kind AS location_kind, c.name AS client_name, c.code AS client_code,
      (SELECT pi.qty FROM stock s JOIN putaway_items pi ON pi.id = s.putaway_item_id WHERE s.unit_id = u.id LIMIT 1) AS of_units FROM units u
    LEFT JOIN locations l ON l.id = u.location_id JOIN clients c ON c.id = u.client_id WHERE u.id = ?`, unitId);
  if (!u) throw notFound('Az egység nem található.');
  const contents = await all(db, `SELECT s.id AS stock_id, s.product_id, s.qty, s.lot, s.expiry, s.serial, s.status, s.putaway_item_id,
      p.sku, p.name, p.photo_id, p.storage_mode, p.pallet_qty, p.weight_g, pi.deadline_at, pi.number, COALESCE(r.number, rt.number, '') AS source_number
    FROM stock s JOIN products p ON p.id = s.product_id LEFT JOIN putaway_items pi ON pi.id = s.putaway_item_id
    LEFT JOIN receipt_lines rl ON pi.source_type = 'receipt' AND rl.id = pi.source_id LEFT JOIN receipts r ON r.id = rl.receipt_id
    LEFT JOIN return_lines xl ON pi.source_type = 'return' AND xl.id = pi.source_id LEFT JOIN returns rt ON rt.id = xl.return_id
    WHERE s.unit_id = ? AND s.qty > 0 ORDER BY s.id`, unitId);
  return { ...u, contents, deadline_at: contents.map((c) => c.deadline_at).filter(Boolean).sort()[0] || null };
}

// The pallets or boxes of an item labelled so far, in order: the label, the pieces of the item in
// it, where it is, and when and by whom it was stored (its putaway movement).
export async function unitsOfItem(db, itemId) {
  return all(db, `SELECT u.id, u.code, u.type, u.seq, u.broken, u.created_at, l.code AS location, l.kind AS location_kind, cb.name AS created_by_name,
      (SELECT COALESCE(SUM(s.qty), 0) FROM stock s WHERE s.unit_id = u.id AND s.putaway_item_id = ? AND s.status = 'putaway') AS waiting_qty,
      m.qty AS stored_qty, m.at AS stored_at, mu.name AS stored_by, ml.code AS stored_to
    FROM units u LEFT JOIN locations l ON l.id = u.location_id LEFT JOIN users cb ON cb.id = u.created_by
    LEFT JOIN movements m ON m.id = (SELECT MIN(x.id) FROM movements x WHERE x.unit_id = u.id AND x.reason = 'putaway' AND x.ref_type = 'putaway_item' AND x.ref_id = ?)
    LEFT JOIN users mu ON mu.id = m.user_id LEFT JOIN locations ml ON ml.id = m.to_location_id
    WHERE u.id IN (SELECT unit_id FROM stock WHERE putaway_item_id = ? AND unit_id IS NOT NULL
      UNION SELECT unit_id FROM movements WHERE ref_type = 'putaway_item' AND ref_id = ? AND unit_id IS NOT NULL)
    ORDER BY u.id`, itemId, itemId, itemId, itemId);
}

export function register(r) {
  /* ---------------- the BT documents (desktop) */
  r.get('/api/putaways', async (ctx) => {
    const where = [];
    const args = [];
    const state = ctx.query.get('state') || 'open';
    if (state === 'open') where.push("pw.status = 'waiting'");
    else if (state === 'closed') where.push("pw.status = 'stored'");
    const client = Number(ctx.query.get('client_id'));
    if (client > 0) { where.push('pw.client_id = ?'); args.push(client); }
    const q = (ctx.query.get('q') || '').trim();
    if (q) {
      // the number, the receipt or return, an article of it, a unit label of it
      where.push(`(pw.number LIKE ? OR r.number LIKE ? OR rt.number LIKE ?
        OR EXISTS (SELECT 1 FROM putaway_items pi JOIN products p ON p.id = pi.product_id WHERE pi.putaway_id = pw.id AND (p.sku LIKE ? OR p.name LIKE ?))
        OR EXISTS (SELECT 1 FROM stock s JOIN putaway_items pi ON pi.id = s.putaway_item_id JOIN units u ON u.id = s.unit_id WHERE pi.putaway_id = pw.id AND u.code LIKE ?)
        OR EXISTS (SELECT 1 FROM putaway_packaging pp JOIN packaging p ON p.id = pp.packaging_id WHERE pp.putaway_id = pw.id AND p.name LIKE ?))`);
      args.push(...Array(7).fill(`%${q}%`));
    }
    const items = await all(ctx.env.DB, `SELECT * FROM (${DOC_SQL}${where.length ? ` WHERE ${where.join(' AND ')}` : ''})
      ORDER BY status = 'stored', deadline_at, number LIMIT 1000`, ...args);
    return { items };
  }, { roles: STAFF });

  r.get('/api/putaways/:id', async (ctx) => {
    const db = ctx.env.DB;
    const doc = await first(db, `${DOC_SQL} WHERE pw.id = ?`, Number(ctx.params.id));
    if (!doc) throw notFound('A betárolás nem található.');
    const items = await all(db, `${ITEM_SQL} WHERE pi.putaway_id = ? ORDER BY pi.id`, doc.id);
    for (const it of items) {
      it.has_barcode = !!it.has_barcode;
      it.units = it.unit_type === 'piece' ? [] : await unitsOfItem(db, it.id);
      // where it went: the locations of its putaway movements, with the quantity each
      it.places = await all(db, `SELECT l.code, SUM(m.qty) AS qty FROM movements m JOIN locations l ON l.id = m.to_location_id
        WHERE m.ref_type = 'putaway_item' AND m.ref_id = ? AND m.reason = 'putaway' GROUP BY l.code ORDER BY MIN(m.id)`, it.id);
    }
    const ids = items.map((it) => it.id);
    const movements = ids.length ? await all(db, `${MOVES_SQL} WHERE m.ref_type = 'putaway_item' AND m.ref_id IN (${ids.map(() => '?').join(', ')}) ORDER BY m.id`, ...ids) : [];
    const packaging = await all(db, `SELECT pp.id, pp.packaging_id, pp.qty, p.name, p.kind, p.size, l.code AS location_code
      FROM putaway_packaging pp JOIN packaging p ON p.id = pp.packaging_id JOIN locations l ON l.id = pp.location_id WHERE pp.putaway_id = ? ORDER BY pp.id`, doc.id);
    return { doc, items, movements, packaging };
  }, { roles: STAFF });

  // Packaging from a supplier: each line a packaging, how many, and the packaging location it goes
  // onto (its own place, or a free one). The BT is made stored, the count added to the place.
  r.post('/api/putaways/packaging', async (ctx) => {
    const db = ctx.env.DB;
    const body = await ctx.body();
    const fields = {};
    const client = await first(db, 'SELECT id, name, kind, active FROM clients WHERE id = ?', Number(body.client_id) || 0);
    if (!client || client.kind !== 'packaging' || !client.active) fields.client_id = 'Válassz csomagolóanyag-beszállítót.';
    const rows = Array.isArray(body.lines) ? body.lines : [];
    if (!rows.length) throw badRequest('Adj meg legalább egy csomagolóanyagot.', fields);
    if (rows.length > 50) throw badRequest('Egy betárolásban legfeljebb 50 sor lehet.', fields);
    const lines = [];
    const placed = new Map(); // location id -> packaging id of this BT
    for (const [i, row] of rows.entries()) {
      const pkg = await first(db, 'SELECT id, name, active FROM packaging WHERE id = ?', Number(row && row.packaging_id) || 0);
      if (!pkg || !pkg.active) { fields[`packaging_id_${i}`] = 'Válassz csomagolóanyagot.'; continue; }
      const qty = Number(row.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > 10000000) { fields[`qty_${i}`] = 'Egész szám, legalább 1.'; continue; }
      const loc = await first(db, 'SELECT id, code, kind, active FROM locations WHERE id = ?', Number(row.location_id) || 0);
      if (!loc || loc.kind !== 'packaging' || !loc.active) { fields[`location_id_${i}`] = 'Válassz csomagolóanyag-helyet.'; continue; }
      const other = await first(db, 'SELECT p.name FROM packaging_stock s JOIN packaging p ON p.id = s.packaging_id WHERE s.location_id = ? AND s.packaging_id <> ?', loc.id, pkg.id);
      if (other) { fields[`location_id_${i}`] = `Ezen a helyen ${other.name} van.`; continue; }
      if (placed.has(loc.id) && placed.get(loc.id) !== pkg.id) { fields[`location_id_${i}`] = 'Erre a helyre ebben a betárolásban már más csomagolóanyag kerül.'; continue; }
      placed.set(loc.id, pkg.id);
      lines.push({ pkg, qty, loc });
    }
    if (Object.keys(fields).length) throw badRequest('Ellenőrizd a megjelölt mezőket.', fields);
    const number = await nextNumber(db, 'BT');
    const doc = `(SELECT id FROM putaways WHERE number = ?)`;
    await batch(db, [
      stmt(db, `INSERT INTO putaways (number, client_id, source_type, source_id, status, done_at, created_by) VALUES (?, ?, 'packaging', 0, 'stored', ?, ?)`,
        number, client.id, nowIso(), ctx.user.id),
      ...lines.flatMap((l) => [
        stmt(db, `INSERT INTO putaway_packaging (putaway_id, packaging_id, location_id, qty) VALUES (${doc}, ?, ?, ?)`, number, l.pkg.id, l.loc.id, l.qty),
        stmt(db, 'INSERT INTO packaging_stock (location_id, packaging_id, qty) VALUES (?, ?, ?) ON CONFLICT (location_id) DO UPDATE SET qty = qty + excluded.qty', l.loc.id, l.pkg.id, l.qty),
      ]),
    ]);
    const id = (await first(db, 'SELECT id FROM putaways WHERE number = ?', number)).id;
    await packagingAlerts(ctx, lines.map((l) => l.pkg.id));
    await audit(ctx, { module: 'putaway', action: 'packaging', entity: 'putaway', entityId: id,
      summary: `${number} ${client.name}: ${lines.map((l) => `${l.pkg.name} ${l.qty} db → ${l.loc.code}`).join(', ')}` });
    return { id, number };
  }, { roles: STAFF });

  /* ---------------- the handheld list */
  r.get('/api/putaway', async (ctx) => {
    const db = ctx.env.DB;
    const where = ["pi.status = 'waiting'", 'pi.done_qty < pi.qty'];
    const args = [];
    const client = Number(ctx.query.get('client_id'));
    if (client > 0) { where.push('pi.client_id = ?'); args.push(client); }
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(p.sku LIKE ? OR p.name LIKE ? OR r.number LIKE ? OR rt.number LIKE ? OR pi.number LIKE ?)'); args.push(...Array(5).fill(`%${q}%`)); }
    const items = await all(db, `${ITEM_SQL} WHERE ${where.join(' AND ')} ORDER BY pi.deadline_at, pi.id LIMIT 1000`, ...args);
    const unitRows = await all(db, `SELECT u.id FROM units u JOIN locations l ON l.id = u.location_id WHERE l.kind = 'putaway'
      ${client > 0 ? 'AND u.client_id = ?' : ''} ORDER BY u.id`, ...(client > 0 ? [client] : []));
    const units = [];
    const needle = q.toLowerCase();
    for (const u of unitRows) {
      const unit = await unitDetail(db, u.id);
      // the search covers the labelled units too: their code, articles and receipt
      if (!needle || [unit.code, ...unit.contents.flatMap((c) => [c.sku, c.name, c.source_number, c.number])].some((t) => String(t).toLowerCase().includes(needle))) units.push(unit);
    }
    return {
      items: items.map((it) => ({ ...it, has_barcode: !!it.has_barcode, remaining: it.qty - it.done_qty })),
      units: units.sort((a, b) => String(a.deadline_at).localeCompare(String(b.deadline_at))),
      now: nowIso(),
    };
  }, { roles: STAFF });

  r.get('/api/putaway/:id', async (ctx) => {
    const it = await loadItem(ctx.env.DB, ctx.params.id);
    const suggestion = it.unit_type === 'piece' && it.status === 'waiting' ? await suggestForPieces(ctx.env.DB, { id: it.product_id, has_barcode: it.has_barcode }, it.remaining) : null;
    // other waiting items of the same client and unit type, for a mixed unit (BT2)
    const others = it.unit_type === 'piece' ? [] : await all(ctx.env.DB, `${ITEM_SQL} WHERE pi.status = 'waiting' AND pi.done_qty < pi.qty AND pi.client_id = ?
      AND pi.unit_type = ? AND pi.id <> ? ORDER BY pi.deadline_at LIMIT 100`, it.client_id, it.unit_type, it.id);
    return { ...it, suggestion, others: others.map((o) => ({ ...o, has_barcode: !!o.has_barcode, remaining: o.qty - o.done_qty })),
      units: it.unit_type === 'piece' ? [] : await unitsOfItem(ctx.env.DB, it.id), plan: await labelPlan(ctx.env.DB, it) };
  }, { roles: STAFF });

  /* ---------------- BT2: a label for every unit, at once */
  r.post('/api/putaway/:id/labels', async (ctx) => {
    const db = ctx.env.DB;
    const it = await loadItem(db, ctx.params.id);
    if (it.unit_type === 'piece') throw conflict('Darabos tételhez nem kell egységcímke: kispolcra kerül (BT5).');
    if (it.status !== 'waiting' || it.remaining < 1) throw conflict('Ennek a tételnek már minden egysége fel van címkézve.');
    weighFirst(it);
    const body = await ctx.body();
    const d = validate(body, { unit_size: { type: 'int', min: 1, max: 1000000, nullable: true } });
    const plan = await labelPlan(db, it);
    let size = plan.size;
    if (!size) {
      const what = it.unit_type === 'pallet' ? 'ezen a raklapon' : 'ebben a dobozban';
      if (!d.unit_size) throw badRequest(`Hány darab van ${what}? A cikknél nincs megadva; a cikktörzsbe mentjük.`, { unit_size: 'Kötelező.' });
      size = d.unit_size;
      await run(db, `UPDATE products SET ${it.unit_type === 'pallet' ? 'pallet_qty' : 'box_qty'} = ?, updated_at = ? WHERE id = ?`, size, nowIso(), it.product_id);
    }
    const sent = Array.isArray(body.units) ? body.units : [];
    if (sent.length !== plan.units.length) throw badRequest(`Mind a(z) ${plan.units.length} egység címkéje egyszerre készül.`);
    const units = plan.units.map((u, i) => {
      const x = validate(sent[i] || {}, { no: { type: 'int', required: true }, qty: { type: 'int', min: 1, max: 1000000, nullable: true }, broken: { type: 'bool', default: false } });
      if (x.no !== u.no) throw badRequest('Az egységek sorrendje nem egyezik. Töltsd be újra a képernyőt.');
      const qty = x.qty || u.qty || size;
      return { no: u.no, qty, broken: x.broken || u.broken || qty < size };
    });
    const zone = await putawayZone(db);
    const made = [];
    for (const u of units) made.push(await makeUnit(ctx, zone, it, [{ item: it, qty: u.qty }], { seq: u.no, broken: u.broken }));
    await audit(ctx, { module: 'putaway', action: 'labels', entity: 'putaway_item', entityId: it.id,
      summary: `${it.number}: ${made.length} címke, ${units.filter((u) => u.broken).map((u) => `${u.no}. bontott ${u.qty} db`).join(', ') || 'mind teli'}` });
    const out = [];
    for (const id of made) out.push(await unitDetail(db, id));
    return { units: out };
  }, { roles: STAFF });

  /* ---------------- BONTOTT: a labelled unit found to hold fewer pieces */
  r.post('/api/units/:id/broken', async (ctx) => {
    const db = ctx.env.DB;
    const unit = await unitDetail(db, Number(ctx.params.id));
    if (unit.location_kind !== 'putaway') throw conflict(`Ez az egység már a helyén van: ${unit.location}.`);
    const { qty } = validate(await ctx.body(), { qty: { type: 'int', min: 1, max: 1000000, required: true } });
    if (unit.contents.length !== 1) throw conflict('Vegyes egységnél a tartalmat cikkenként kell javítani: szólj a műszakvezetőnek.');
    const c = unit.contents[0];
    await batch(db, [
      stmt(db, 'UPDATE stock SET qty = ?, updated_at = ? WHERE id = ?', qty, nowIso(), c.stock_id),
      stmt(db, 'UPDATE units SET broken = 1 WHERE id = ?', unit.id),
    ]);
    await logScan(ctx, { step: 'BT3', code: unit.code, locationId: unit.location_id, message: `Bontott: ${c.sku} ${c.qty} → ${qty} db` });
    await audit(ctx, { module: 'putaway', action: 'broken', entity: 'unit', entityId: unit.id, summary: `${unit.code} bontott: ${c.sku} ${qty} db (címkén ${c.qty} db volt)` });
    return unitDetail(db, unit.id);
  }, { roles: STAFF });

  /* ---------------- BT2: a unit and its label */
  r.post('/api/putaway/:id/units', async (ctx) => {
    const db = ctx.env.DB;
    const it = await loadItem(db, ctx.params.id);
    if (it.unit_type === 'piece') throw conflict('Darabos tételhez nem kell egységcímke: kispolcra kerül (BT5).');
    const body = await ctx.body();
    const contents = Array.isArray(body.contents) ? body.contents : [];
    if (!contents.length || contents.length > 20) throw badRequest('Add meg, mennyi van az egységben.', { qty: 'Kötelező.' });
    const parts = [];
    for (const [i, c] of contents.entries()) {
      const d = validate(c, { item_id: { type: 'id', required: true }, qty: { type: 'int', min: 1, max: 1000000, required: true } });
      if (i === 0 && d.item_id !== it.id) throw badRequest('Az első tartalom a kiválasztott tétel legyen.');
      if (parts.some((p) => p.item.id === d.item_id)) throw badRequest('Egy tétel egyszer szerepelhet egy egységben.');
      const x = i === 0 ? it : await loadItem(db, d.item_id);
      if (x.status !== 'waiting' || x.remaining < 1) throw conflict(`${x.sku}: ehhez a tételhez már minden egység elkészült.`);
      if (x.client_id !== it.client_id || x.unit_type !== it.unit_type) throw badRequest('Egy egységbe csak ugyanannak az ügyfélnek, ugyanolyan egységű tételei kerülhetnek.');
      weighFirst(x);
      parts.push({ item: x, qty: d.qty });
    }
    const zone = await putawayZone(db);
    const size = unitSize(it.unit_type, it);
    const unitId = await makeUnit(ctx, zone, it, parts, { seq: parts.length === 1 ? it.done_qty + 1 : null, broken: parts.length === 1 && !!size && parts[0].qty < size });
    const code = `E-${String(unitId).padStart(6, '0')}`;
    await audit(ctx, { module: 'putaway', action: 'unit', entity: 'unit', entityId: unitId, summary: `${code}: ${parts.map((p) => `${p.item.sku} ${p.qty} db`).join(', ')}` });
    return unitDetail(db, unitId);
  }, { roles: STAFF });

  /* ---------------- BT3: the unit by its label */
  r.post('/api/units/scan', async (ctx) => {
    const db = ctx.env.DB;
    const { code } = validate(await ctx.body(), { code: { type: 'str', required: true, max: 60 } });
    const u = await first(db, 'SELECT id FROM units WHERE code = ? COLLATE NOCASE', normCode(code));
    if (!u) throw await scanError(ctx, { step: 'BT3', code, message: 'Ismeretlen egységcímke.' });
    const unit = await unitDetail(db, u.id);
    if (unit.location_kind !== 'putaway') throw await scanError(ctx, { step: 'BT3', code, message: `Ez az egység már a helyén van: ${unit.location}.` });
    await logScan(ctx, { step: 'BT3', code, locationId: unit.location_id });
    return { ...unit, suggestion: await suggestForUnit(db, unit, unit.contents) };
  }, { roles: STAFF });

  /* ---------------- BT4: onto the location */
  r.post('/api/units/:id/store', async (ctx) => {
    const db = ctx.env.DB;
    const unit = await unitDetail(db, Number(ctx.params.id));
    if (unit.location_kind !== 'putaway') throw conflict(`Ez az egység már a helyén van: ${unit.location}.`);
    const d = validate(await ctx.body(), { location: { type: 'str', required: true, max: 60 }, confirm: { type: 'bool', default: false } });
    const loc = await locationByCode(db, d.location);
    if (!loc) throw await scanError(ctx, { step: 'BT4', code: d.location, message: 'Ismeretlen hely.' });
    if (!['pallet', 'shelf'].includes(loc.kind)) throw await scanError(ctx, { step: 'BT4', code: d.location, locationId: loc.id, message: `A(z) ${loc.code} nem raklaphely vagy polc.` });
    if (loc.kind === 'pallet' && await occupied(db, loc.id)) throw await scanError(ctx, { step: 'BT4', code: d.location, locationId: loc.id, message: `A(z) ${loc.code} raklaphely foglalt.` });
    if (await otherClientOn(db, loc.id, unit.client_id)) throw await scanError(ctx, { step: 'BT4', code: d.location, locationId: loc.id, message: otherClientMessage(loc.code) });
    const suggestion = await suggestForUnit(db, unit, unit.contents);
    // Befér-e: the unit's pieces with what is on the place already
    const fit = await fitCheck(db, loc.id, unit.contents.map((c) => ({ product_id: c.product_id, qty: c.qty })));
    if (!d.confirm && fit.ok === false) {
      await logScan(ctx, { step: 'BT4', code: d.location, locationId: loc.id, ok: false, message: fit.reason });
      throw needConfirm(`${fit.reason} Biztosan a(z) ${loc.code} helyre teszed?`, suggestion);
    }
    if (!d.confirm && suggestion && suggestion.id !== loc.id) {
      await logScan(ctx, { step: 'BT4', code: d.location, locationId: loc.id, ok: false, message: `Eltér a javaslattól (${suggestion.code})` });
      throw needConfirm(`Nem a javasolt hely (${suggestion.code}). Biztosan a(z) ${loc.code} helyre teszed?`, suggestion);
    }
    const waiting = unit.contents.filter((c) => c.status === 'putaway');
    await batch(db, [
      stmt(db, 'UPDATE units SET location_id = ? WHERE id = ?', loc.id, unit.id),
      stmt(db, "UPDATE stock SET location_id = ?, status = 'available', updated_at = ? WHERE unit_id = ? AND status = 'putaway'", loc.id, nowIso(), unit.id),
      ...waiting.map((c) => movementStmt(ctx, { clientId: unit.client_id, productId: c.product_id, unitId: unit.id, qty: c.qty, from: unit.location_id, to: loc.id,
        lot: c.lot, expiry: c.expiry, reason: 'putaway', refType: c.putaway_item_id ? 'putaway_item' : 'unit', refId: c.putaway_item_id || unit.id, note: unit.code })),
      ...finishStmts(db, [...new Set(waiting.map((c) => c.putaway_item_id).filter(Boolean))]),
    ]);
    await logScan(ctx, { step: 'BT4', code: d.location, locationId: loc.id, message: unit.code });
    await recheckShortages(ctx, waiting.map((c) => c.product_id)); // BT9: waiting orders get their stock
    return { ok: true, unit: unit.code, location: loc.code };
  }, { roles: STAFF });

  /* ---------------- BT7: the article by its code */
  r.post('/api/putaway/:id/product', async (ctx) => {
    const db = ctx.env.DB;
    const it = await loadItem(db, ctx.params.id);
    const { code } = validate(await ctx.body(), { code: { type: 'str', required: true, max: 120 } });
    const p = await productByCode(db, it.client_id, code);
    if (!p || p.id !== it.product_id) throw await scanError(ctx, { step: 'BT7', code, message: p ? `Rossz termék: ez a(z) ${p.sku}, nem a(z) ${it.sku}.` : 'Ismeretlen kód ennél az ügyfélnél.' });
    await logScan(ctx, { step: 'BT7', code });
    return { ok: true };
  }, { roles: STAFF });

  /* ---------------- BT8: pieces onto a pick face */
  r.post('/api/putaway/:id/store', async (ctx) => {
    const db = ctx.env.DB;
    const it = await loadItem(db, ctx.params.id);
    if (it.unit_type !== 'piece') throw conflict('Raklapos vagy dobozos tételnél előbb egységcímke kell (BT2).');
    if (it.status !== 'waiting' || it.remaining < 1) throw conflict('Ez a tétel már be van tárolva.');
    weighFirst(it);
    const d = validate(await ctx.body(), {
      location: { type: 'str', required: true, max: 60 },
      qty: { type: 'int', min: 1, max: it.remaining, required: true },
      confirm: { type: 'bool', default: false },
    });
    const loc = await locationByCode(db, d.location);
    if (!loc) throw await scanError(ctx, { step: 'BT8', code: d.location, message: 'Ismeretlen hely.' });
    if (loc.kind !== 'pickface') throw await scanError(ctx, { step: 'BT8', code: d.location, locationId: loc.id, message: `A(z) ${loc.code} nem kispolc.` });
    if (loc.product_id && loc.product_id !== it.product_id) throw await scanError(ctx, { step: 'BT8', code: d.location, locationId: loc.id, message: `A(z) ${loc.code} egy másik cikk saját helye.` });
    if (await otherClientOn(db, loc.id, it.client_id)) throw await scanError(ctx, { step: 'BT8', code: d.location, locationId: loc.id, message: otherClientMessage(loc.code) });
    const other = await first(db, 'SELECT id FROM stock WHERE location_id = ? AND product_id <> ? AND qty > 0 LIMIT 1', loc.id, it.product_id);
    if (!it.has_barcode && other) throw await scanError(ctx, { step: 'BT8', code: d.location, locationId: loc.id, message: `EAN nélküli cikk csak üres vagy saját kispolcra kerülhet; a(z) ${loc.code} helyen más cikk van.` });
    const suggestion = await suggestForPieces(db, { id: it.product_id, has_barcode: it.has_barcode }, d.qty);
    const fit = await fitCheck(db, loc.id, [{ product_id: it.product_id, qty: d.qty }]);
    if (!d.confirm && fit.ok === false) {
      await logScan(ctx, { step: 'BT8', code: d.location, locationId: loc.id, ok: false, message: fit.reason });
      throw needConfirm(`${fit.reason} Biztosan a(z) ${loc.code} helyre teszed?`, suggestion);
    }
    if (!d.confirm && suggestion && suggestion.id !== loc.id) {
      await logScan(ctx, { step: 'BT8', code: d.location, locationId: loc.id, ok: false, message: `Eltér a javaslattól (${suggestion.code})` });
      throw needConfirm(`Nem a javasolt hely (${suggestion.code}). Biztosan a(z) ${loc.code} helyre teszed?`, suggestion);
    }
    const zone = await putawayZone(db);
    const same = await first(db, `SELECT id FROM stock WHERE location_id = ? AND product_id = ? AND unit_id IS NULL AND status = 'available'
      AND lot = ? AND expiry = ? AND serial = ? AND received_on = ?`, loc.id, it.product_id, it.lot, it.expiry, it.serial, it.received_on);
    await batch(db, [
      same ? stmt(db, 'UPDATE stock SET qty = qty + ?, updated_at = ? WHERE id = ?', d.qty, nowIso(), same.id)
        : stmt(db, `INSERT INTO stock (client_id, product_id, location_id, lot, expiry, serial, received_on, status, qty, receipt_line_id, putaway_item_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'available', ?, ?, ?)`, it.client_id, it.product_id, loc.id, it.lot, it.expiry, it.serial, it.received_on, d.qty,
        it.source_type === 'receipt' ? it.source_id : null, it.id),
      // BT6: an article without EAN makes the pick face its own
      !it.has_barcode && !loc.product_id ? stmt(db, 'UPDATE locations SET product_id = ? WHERE id = ?', it.product_id, loc.id) : null,
      stmt(db, 'UPDATE putaway_items SET done_qty = done_qty + ? WHERE id = ?', d.qty, it.id),
      movementStmt(ctx, { clientId: it.client_id, productId: it.product_id, qty: d.qty, from: zone.id, to: loc.id, lot: it.lot, expiry: it.expiry,
        reason: 'putaway', refType: 'putaway_item', refId: it.id }),
      ...finishStmts(db, [it.id]),
    ]);
    await logScan(ctx, { step: 'BT8', code: d.location, locationId: loc.id, message: `${it.sku} ${d.qty} db` });
    await recheckShortages(ctx, [it.product_id]); // BT9
    return { ok: true, location: loc.code, remaining: it.remaining - d.qty, dedicated: !it.has_barcode };
  }, { roles: STAFF });
}
