// Betárolás (docs/specifikacio.md 2., BT1-BT9).
//
//   GET  /api/putaway?client_id=&q=                       the list: items still to label or store, labelled units
//                                                         on the putaway zone; the deadline (24 h from arrival) first
//   GET  /api/putaway/:id                                 one item, with the pick face suggestion for pieces (BT6, BT7)
//   POST /api/putaway/:id/units  { contents: [{ item_id, qty }] }    BT2: a pallet or box unit, E-000123, with what is
//                                                         in it (pieces typed in; more articles may share a unit)
//   POST /api/units/scan         { code }                 BT3: the unit by its label, its contents, the suggested location
//   POST /api/units/:id/store    { location, confirm }    BT4: onto the location; another one than suggested needs confirm
//   POST /api/putaway/:id/product { code }                BT7: the scanned article must be the item's
//   POST /api/putaway/:id/store  { location, qty, confirm }    BT8: pieces onto a pick face
//
// Before any of it the article needs a weight (POST /api/products/:id/weight: "Mérd le a terméket").
// BT1: the unit chosen at receiving decides the branch: pallet or box → BT2, piece → BT5.

import { all, batch, first, run, stmt } from '../lib/db.js';
import { HttpError, badRequest, conflict, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { STAFF } from '../lib/perm.js';
import { locationByCode, logScan, movementStmt, normCode, productByCode, scanError } from '../lib/wms.js';
import { nowIso } from '../lib/time.js';
import { recheckShortages } from '../lib/orders.js';

const ITEM_SQL = `SELECT pi.*, p.sku, p.name, p.photo_id, p.weight_g, p.storage_mode, p.pallet_qty,
    EXISTS (SELECT 1 FROM barcodes b WHERE b.product_id = p.id) AS has_barcode, c.code AS client_code, c.name AS client_name,
    COALESCE(r.number, rt.number, '') AS source_number
  FROM putaway_items pi JOIN products p ON p.id = pi.product_id JOIN clients c ON c.id = pi.client_id
  LEFT JOIN receipt_lines rl ON pi.source_type = 'receipt' AND rl.id = pi.source_id LEFT JOIN receipts r ON r.id = rl.receipt_id
  LEFT JOIN return_lines xl ON pi.source_type = 'return' AND xl.id = pi.source_id LEFT JOIN returns rt ON rt.id = xl.return_id`;

const needConfirm = (message, suggestion) => Object.assign(new HttpError(409, message, 'needs_confirm'), { fields: { location: message, suggestion: suggestion ? suggestion.code : '' } });

async function loadItem(db, id) {
  const it = await first(db, `${ITEM_SQL} WHERE pi.id = ?`, Number(id));
  if (!it) throw notFound('A betárolandó tétel nem található.');
  return { ...it, has_barcode: !!it.has_barcode, remaining: it.qty - it.done_qty };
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

// BT3: a full pallet (the article's full pallet quantity) to a pallet place; anything else (half
// pallet, box) to a shelf or a pallet place, the article's storage mode deciding which first.
// First a shelf where the same article already is, else an empty place. A pallet place holds one unit.
export async function suggestForUnit(db, unit, contents) {
  const main = contents[0];
  const full = unit.type === 'pallet' && contents.length === 1 && main.pallet_qty && main.qty >= main.pallet_qty;
  const kinds = full ? ['pallet'] : main.storage_mode === 'pallet' ? ['pallet', 'shelf'] : ['shelf', 'pallet'];
  if (kinds.includes('shelf')) {
    const same = await first(db, `SELECT l.id, l.code, l.kind FROM locations l WHERE l.kind = 'shelf' AND l.active = 1 AND l.product_id IS NULL
      AND EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.product_id = ? AND s.qty > 0) ORDER BY l.seq, l.code LIMIT 1`, main.product_id);
    if (same) return { ...same, reason: 'Itt már van ebből a cikkből (ha elfér).' };
  }
  for (const kind of kinds) {
    const free = await first(db, `SELECT l.id, l.code, l.kind FROM locations l WHERE l.kind = ? AND l.active = 1 AND l.product_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.qty > 0) ORDER BY l.seq, l.code LIMIT 1`, kind);
    if (free) return { ...free, reason: full ? 'Teli raklap: szabad raklaphely.' : 'Szabad hely.' };
  }
  return null;
}

// BT6 / BT7: the pick face dedicated to the article or where it already is; else an empty one.
// An article without EAN only goes where no other article is, and the place becomes its own.
export async function suggestForPieces(db, product) {
  const own = await first(db, `SELECT l.id, l.code, l.kind, l.product_id FROM locations l WHERE l.kind = 'pickface' AND l.active = 1
    AND (l.product_id = ? OR (l.product_id IS NULL AND EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.product_id = ? AND s.qty > 0)
      AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.product_id <> ? AND s.qty > 0)))
    ORDER BY l.product_id IS NULL, l.seq, l.code LIMIT 1`, product.id, product.id, product.id);
  if (own) return { ...own, reason: own.product_id ? 'A cikk saját kispolca.' : 'Itt már van ebből a cikkből.' };
  const free = await first(db, `SELECT l.id, l.code, l.kind, l.product_id FROM locations l WHERE l.kind = 'pickface' AND l.active = 1 AND l.product_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.qty > 0) ORDER BY l.seq, l.code LIMIT 1`);
  return free ? { ...free, reason: product.has_barcode ? 'Üres kispolc.' : 'Üres kispolc: a cikk saját (dedikált) helye lesz.' } : null;
}

// An item is stored when every unit of it was labelled and every labelled part is on a location.
function finishStmts(db, items) {
  return items.flatMap((id) => [
    stmt(db, `UPDATE putaway_items SET status = 'stored' WHERE id = ? AND status = 'waiting' AND done_qty >= qty
      AND NOT EXISTS (SELECT 1 FROM stock WHERE putaway_item_id = ? AND status = 'putaway' AND qty > 0)`, id, id),
    stmt(db, `UPDATE receipt_lines SET status = 'stored' WHERE id = (SELECT source_id FROM putaway_items WHERE id = ? AND source_type = 'receipt' AND status = 'stored')`, id),
  ]);
}

async function unitDetail(db, unitId) {
  const u = await first(db, `SELECT u.*, l.code AS location, l.kind AS location_kind, c.name AS client_name FROM units u
    LEFT JOIN locations l ON l.id = u.location_id JOIN clients c ON c.id = u.client_id WHERE u.id = ?`, unitId);
  if (!u) throw notFound('Az egység nem található.');
  const contents = await all(db, `SELECT s.id AS stock_id, s.product_id, s.qty, s.lot, s.expiry, s.serial, s.status, s.putaway_item_id,
      p.sku, p.name, p.photo_id, p.storage_mode, p.pallet_qty, pi.deadline_at
    FROM stock s JOIN products p ON p.id = s.product_id LEFT JOIN putaway_items pi ON pi.id = s.putaway_item_id WHERE s.unit_id = ? AND s.qty > 0 ORDER BY s.id`, unitId);
  return { ...u, contents, deadline_at: contents.map((c) => c.deadline_at).filter(Boolean).sort()[0] || null };
}

export function register(r) {
  r.get('/api/putaway', async (ctx) => {
    const db = ctx.env.DB;
    const where = ["pi.status = 'waiting'", 'pi.done_qty < pi.qty'];
    const args = [];
    const client = Number(ctx.query.get('client_id'));
    if (client > 0) { where.push('pi.client_id = ?'); args.push(client); }
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(p.sku LIKE ? OR p.name LIKE ? OR r.number LIKE ? OR rt.number LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
    const items = await all(db, `${ITEM_SQL} WHERE ${where.join(' AND ')} ORDER BY pi.deadline_at, pi.id LIMIT 1000`, ...args);
    const unitRows = await all(db, `SELECT u.id FROM units u JOIN locations l ON l.id = u.location_id WHERE l.kind = 'putaway'
      ${client > 0 ? 'AND u.client_id = ?' : ''} ORDER BY u.id`, ...(client > 0 ? [client] : []));
    const units = [];
    for (const u of unitRows) units.push(await unitDetail(db, u.id));
    return {
      items: items.map((it) => ({ ...it, has_barcode: !!it.has_barcode, remaining: it.qty - it.done_qty })),
      units: units.sort((a, b) => String(a.deadline_at).localeCompare(String(b.deadline_at))),
      now: nowIso(),
    };
  }, { roles: STAFF });

  r.get('/api/putaway/:id', async (ctx) => {
    const it = await loadItem(ctx.env.DB, ctx.params.id);
    const suggestion = it.unit_type === 'piece' && it.status === 'waiting' ? await suggestForPieces(ctx.env.DB, { id: it.product_id, has_barcode: it.has_barcode }) : null;
    // other waiting items of the same client and unit type, for a mixed unit (BT2)
    const others = it.unit_type === 'piece' ? [] : await all(ctx.env.DB, `${ITEM_SQL} WHERE pi.status = 'waiting' AND pi.done_qty < pi.qty AND pi.client_id = ?
      AND pi.unit_type = ? AND pi.id <> ? ORDER BY pi.deadline_at LIMIT 100`, it.client_id, it.unit_type, it.id);
    return { ...it, suggestion, others: others.map((o) => ({ ...o, has_barcode: !!o.has_barcode, remaining: o.qty - o.done_qty })) };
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
    const res = await run(db, 'INSERT INTO units (code, type, client_id, location_id, receipt_line_id, created_by) VALUES (?, ?, ?, ?, ?, ?)',
      `E-TMP-${crypto.randomUUID()}`, it.unit_type, it.client_id, zone.id, it.source_type === 'receipt' ? it.source_id : null, ctx.user.id);
    const unitId = res.meta.last_row_id;
    const code = `E-${String(unitId).padStart(6, '0')}`;
    const statements = [stmt(db, 'UPDATE units SET code = ? WHERE id = ?', code, unitId)];
    for (const { item, qty } of parts) {
      statements.push(stmt(db, `INSERT INTO stock (client_id, product_id, location_id, unit_id, lot, expiry, serial, received_on, status, qty, receipt_line_id, putaway_item_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'putaway', ?, ?, ?)`, item.client_id, item.product_id, zone.id, unitId, item.lot, item.expiry, item.serial, item.received_on, qty,
      item.source_type === 'receipt' ? item.source_id : null, item.id));
      statements.push(stmt(db, 'UPDATE putaway_items SET done_qty = done_qty + 1 WHERE id = ?', item.id));
    }
    await batch(db, statements);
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
    const suggestion = await suggestForUnit(db, unit, unit.contents);
    if (!d.confirm && suggestion && suggestion.id !== loc.id) {
      await logScan(ctx, { step: 'BT4', code: d.location, locationId: loc.id, ok: false, message: `Eltér a javaslattól (${suggestion.code})` });
      throw needConfirm(`Nem a javasolt hely (${suggestion.code}). Biztosan a(z) ${loc.code} helyre teszed?`, suggestion);
    }
    const waiting = unit.contents.filter((c) => c.status === 'putaway');
    await batch(db, [
      stmt(db, 'UPDATE units SET location_id = ? WHERE id = ?', loc.id, unit.id),
      stmt(db, "UPDATE stock SET location_id = ?, status = 'available', updated_at = ? WHERE unit_id = ? AND status = 'putaway'", loc.id, nowIso(), unit.id),
      ...waiting.map((c) => movementStmt(ctx, { clientId: unit.client_id, productId: c.product_id, unitId: unit.id, qty: c.qty, from: unit.location_id, to: loc.id,
        lot: c.lot, expiry: c.expiry, reason: 'putaway', refType: 'unit', refId: unit.id, note: unit.code })),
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
    const other = await first(db, 'SELECT id FROM stock WHERE location_id = ? AND product_id <> ? AND qty > 0 LIMIT 1', loc.id, it.product_id);
    if (!it.has_barcode && other) throw await scanError(ctx, { step: 'BT8', code: d.location, locationId: loc.id, message: `EAN nélküli cikk csak üres vagy saját kispolcra kerülhet; a(z) ${loc.code} helyen más cikk van.` });
    const suggestion = await suggestForPieces(db, { id: it.product_id, has_barcode: it.has_barcode });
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
