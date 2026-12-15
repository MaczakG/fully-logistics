// Csomagolás és kiadás (docs/specifikacio.md 5., CS1-CS8).
//
//   POST /api/packing/open        { code }              CS1: the tote → its order ("Csomagolás alatt")
//   GET  /api/packing/:id                               the order at packing: lines, packages, the current package
//   POST /api/packing/:id/scan    { code }              CS2: an article (EAN) into the current package
//   POST /api/packing/:id/choose  { product_id }        CS2: an article without EAN, chosen from the list (photo)
//   POST /api/packing/:id/unscan  { product_id }        one piece out of the current package (to split it)
//   POST /api/packing/:id/mismatch { note }             CS4: something is missing: to-do, the rest is picked again
//   POST /api/packing/:id/packaging { code }            CS5: the packaging location scanned (box or envelope, filler)
//   POST /api/packing/:id/close-package                 CS5: every item in it: the weight worked out (one order, one package);
//                                                       over the courier's limit a to-do (Túlsúlyos csomag)
//   POST /api/packing/:id/approve-weight                CS5: the overweight package approved (right packing.overweight)
//   POST /api/packing/:id/label                         CS6: courier labels, one parcel number per package
//   POST /api/packing/:id/tracking { numbers }          CS6 without the courier API: parcel numbers typed in
//   POST /api/packing/:id/dispatch { code }             CS7: onto the courier's dispatch location ("Csomagolva")
//
//   GET  /api/handovers?carrier=&status=                the handovers (desktop, view only) and the parcels waiting for one
//   GET  /api/handovers/carrier/:carrier                the open handover of a courier and the parcels waiting for it
//   POST /api/handovers/scan     { carrier, code }      CS7: a parcel (its label) onto the open handover
//   POST /api/handovers/:id/close { driver_name, plate, signature }  CS7-CS8: the list with the driver's name, plate and
//                                                       signature; the orders "Feladva",
//                                                       out of stock, the parcel numbers back to the webshop
//
// Package weight (CS5): Σ (article weight × pieces) + box or envelope + filler. No weighing.
// Over the courier's limit (CARRIER_MAX_KG) the package waits: a to-do for those with the right
// packing.overweight, and the label (the parcel handed to the courier) only after their approval.

import { all, batch, first, nextNumber, run, stmt } from '../lib/db.js';
import { HttpError, badRequest, conflict, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { LEADS, STAFF } from '../lib/perm.js';
import { CARRIERS, CARRIER_MAX_KG } from '../lib/constants.js';
import { storeFile } from '../lib/files.js';
import { closeTodosStmt, locationByCode, logScan, movementStmt, normCode, openTodo, packagingAlerts, productByCode, scanError, weightTodo } from '../lib/wms.js';
import { allocate, eventStmt } from '../lib/orders.js';
import { closeShipments, createLabel } from '../integrations/couriers/index.js';
import { pushFulfillments, stageReached } from '../integrations/webshops/index.js';
import { nowIso } from '../lib/time.js';
import { courierCost, packedStmts, shippedStmt } from '../lib/billing.js';

const kg = (g) => `${(g / 1000).toFixed(2).replace('.', ',')} kg`;

async function orderRow(db, id) {
  const o = await first(db, 'SELECT o.*, c.name AS client_name FROM orders o JOIN clients c ON c.id = o.client_id WHERE o.id = ?', Number(id));
  if (!o) throw notFound('A rendelés nem található.');
  return o;
}
const atPacking = (o) => { if (o.status !== 'packing') throw conflict(`A(z) ${o.number} rendelés nincs csomagolás alatt.`); };

const totesOf = (db, orderId) => all(db, `SELECT DISTINCT pto.tote_id AS id, l.code FROM pick_task_orders pto JOIN locations l ON l.id = pto.tote_id
  WHERE pto.order_id = ? AND pto.tote_id IS NOT NULL`, orderId);

// The open package of the order, made when first needed.
async function currentPackage(db, o, create = true) {
  const p = await first(db, 'SELECT * FROM packages WHERE order_id = ? AND closed_at IS NULL ORDER BY seq LIMIT 1', o.id);
  if (p || !create) return p;
  const seq = ((await first(db, 'SELECT MAX(seq) AS m FROM packages WHERE order_id = ?', o.id)).m || 0) + 1;
  const res = await run(db, 'INSERT INTO packages (order_id, seq, carrier) VALUES (?, ?, ?)', o.id, seq, o.carrier);
  return first(db, 'SELECT * FROM packages WHERE id = ?', res.meta.last_row_id);
}

async function packingDetail(db, id) {
  const o = await orderRow(db, id);
  const lines = await all(db, `SELECT l.id, l.product_id, l.qty, l.picked_qty, l.packed_qty, p.sku, p.name, p.photo_id, p.weight_g,
      EXISTS (SELECT 1 FROM barcodes b WHERE b.product_id = p.id) AS has_barcode
    FROM order_lines l JOIN products p ON p.id = l.product_id WHERE l.order_id = ? ORDER BY l.id`, o.id);
  const packages = await all(db, `SELECT pk.*, pa.name AS packaging, f.name AS filler, l.code AS location, ua.name AS weight_approved_by_name FROM packages pk
    LEFT JOIN packaging pa ON pa.id = pk.packaging_id LEFT JOIN packaging f ON f.id = pk.filler_id LEFT JOIN locations l ON l.id = pk.location_id
    LEFT JOIN users ua ON ua.id = pk.weight_approved_by WHERE pk.order_id = ? ORDER BY pk.seq`, o.id);
  const max = CARRIER_MAX_KG[o.carrier] || null;
  const items = await all(db, `SELECT pi.package_id, pi.qty, p.sku, p.name FROM package_items pi JOIN order_lines l ON l.id = pi.order_line_id
    JOIN products p ON p.id = l.product_id WHERE l.order_id = ?`, o.id);
  const dispatch = await first(db, "SELECT code FROM locations WHERE kind = 'dispatch' AND carrier = ? AND active = 1 ORDER BY seq, code LIMIT 1", o.carrier);
  return {
    ...o, totes: (await totesOf(db, o.id)).map((t) => t.code),
    lines: lines.map((l) => ({ ...l, has_barcode: !!l.has_barcode })),
    packages: packages.map((p) => ({ ...p, items: items.filter((i) => i.package_id === p.id), overweight: !!(p.closed_at && max && p.weight_g > max * 1000) })),
    // a closed package over the courier's limit, not approved yet: no label until then
    approval_pending: packages.some((p) => p.closed_at && max && p.weight_g > max * 1000 && !p.weight_approved_at),
    complete: lines.every((l) => l.packed_qty === l.qty),
    labelled: packages.length > 0 && packages.every((p) => p.tracking_number),
    dispatch_location: dispatch ? dispatch.code : '',
    max_kg: max,
  };
}

// One piece of a line into the current package (CS2).
async function packOne(ctx, o, line, code) {
  const db = ctx.env.DB;
  if (line.packed_qty >= line.qty) throw await scanError(ctx, { step: 'CS2', code, message: `Több ${line.sku} van, mint a rendelt ${line.qty} db.` });
  const pkg = await currentPackage(db, o);
  await batch(db, [
    stmt(db, `INSERT INTO package_items (package_id, order_line_id, qty) VALUES (?, ?, 1)
      ON CONFLICT (package_id, order_line_id) DO UPDATE SET qty = qty + 1`, pkg.id, line.id),
    stmt(db, 'UPDATE order_lines SET packed_qty = packed_qty + 1 WHERE id = ?', line.id),
  ]);
  await logScan(ctx, { step: 'CS2', code, message: `${o.number}: ${line.sku}` });
  return packingDetail(db, o.id);
}

const lineOf = async (db, o, productId) => first(db, 'SELECT l.*, p.sku FROM order_lines l JOIN products p ON p.id = l.product_id WHERE l.order_id = ? AND l.product_id = ?', o.id, productId);

export function register(r) {
  /* ---------------- CS1 */
  r.post('/api/packing/open', async (ctx) => {
    const db = ctx.env.DB;
    const { code } = validate(await ctx.body(), { code: { type: 'str', required: true, max: 60 } });
    const tote = await locationByCode(db, code);
    if (!tote || tote.kind !== 'tote') throw await scanError(ctx, { step: 'CS1', code, message: 'Ez nem rekesz. Szkenneld a rekesz kódját.' });
    const o = await first(db, `SELECT o.id, o.status, o.number FROM pick_task_orders pto JOIN orders o ON o.id = pto.order_id
      WHERE pto.tote_id = ? AND o.status IN ('picked', 'packing') ORDER BY pto.task_id DESC LIMIT 1`, tote.id);
    if (!o) throw await scanError(ctx, { step: 'CS1', code, locationId: tote.id, message: `A(z) ${tote.code} rekeszhez nincs csomagolásra váró rendelés.` });
    if (o.status === 'picked') {
      await batch(db, [
        stmt(db, "UPDATE orders SET status = 'packing', updated_at = ? WHERE id = ? AND status = 'picked'", nowIso(), o.id),
        eventStmt(ctx, o.id, `Csomagolás alatt (${ctx.user.name}).`),
      ]);
    }
    await logScan(ctx, { step: 'CS1', code, locationId: tote.id, message: o.number });
    return packingDetail(db, o.id);
  }, { roles: STAFF });

  r.get('/api/packing/:id', (ctx) => packingDetail(ctx.env.DB, ctx.params.id), { roles: STAFF });

  /* ---------------- CS2-CS3 */
  r.post('/api/packing/:id/scan', async (ctx) => {
    const db = ctx.env.DB;
    const o = await orderRow(db, ctx.params.id);
    atPacking(o);
    const { code } = validate(await ctx.body(), { code: { type: 'str', required: true, max: 120 } });
    const p = await productByCode(db, o.client_id, code);
    const line = p && await lineOf(db, o, p.id);
    if (!line) throw await scanError(ctx, { step: 'CS2', code, message: p ? `${p.sku} nem szerepel a rendelésben.` : 'Ismeretlen kód ennél az ügyfélnél.' });
    return packOne(ctx, o, line, code);
  }, { roles: STAFF });

  r.post('/api/packing/:id/choose', async (ctx) => {
    const db = ctx.env.DB;
    const o = await orderRow(db, ctx.params.id);
    atPacking(o);
    const { product_id: productId } = validate(await ctx.body(), { product_id: { type: 'id', required: true } });
    const line = await lineOf(db, o, productId);
    if (!line) throw badRequest('Ez a cikk nem szerepel a rendelésben.');
    if (await first(db, 'SELECT id FROM barcodes WHERE product_id = ? LIMIT 1', productId)) throw badRequest(`${line.sku} kódját szkenneld be.`);
    return packOne(ctx, o, line, `lista: ${line.sku}`);
  }, { roles: STAFF });

  r.post('/api/packing/:id/unscan', async (ctx) => {
    const db = ctx.env.DB;
    const o = await orderRow(db, ctx.params.id);
    atPacking(o);
    const { product_id: productId } = validate(await ctx.body(), { product_id: { type: 'id', required: true } });
    const line = await lineOf(db, o, productId);
    const pkg = await currentPackage(db, o, false);
    const item = line && pkg && await first(db, 'SELECT qty FROM package_items WHERE package_id = ? AND order_line_id = ?', pkg.id, line.id);
    if (!item) throw conflict('Ebből a cikkből nincs a nyitott csomagban.');
    await batch(db, [
      item.qty > 1 ? stmt(db, 'UPDATE package_items SET qty = qty - 1 WHERE package_id = ? AND order_line_id = ?', pkg.id, line.id)
        : stmt(db, 'DELETE FROM package_items WHERE package_id = ? AND order_line_id = ?', pkg.id, line.id),
      stmt(db, 'UPDATE order_lines SET packed_qty = packed_qty - 1 WHERE id = ?', line.id),
    ]);
    return packingDetail(db, o.id);
  }, { roles: STAFF });

  /* ---------------- CS4: something is missing */
  r.post('/api/packing/:id/mismatch', async (ctx) => {
    const db = ctx.env.DB;
    const o = await orderRow(db, ctx.params.id);
    atPacking(o);
    const { note } = validate(await ctx.body(), { note: { type: 'text', max: 1000, default: '' } });
    const lines = await all(db, 'SELECT l.*, p.sku FROM order_lines l JOIN products p ON p.id = l.product_id WHERE l.order_id = ?', o.id);
    const short = lines.filter((l) => l.packed_qty < l.qty);
    if (!short.length) throw conflict('Minden tétel megvan: nincs eltérés.');
    const totes = await totesOf(db, o.id);
    const statements = [];
    // what the system thought was picked but is not in the tote goes out of the tote's stock
    for (const l of short) {
      let ghost = l.picked_qty - l.packed_qty;
      for (const t of totes) {
        if (ghost <= 0) break;
        const rows = await all(db, 'SELECT id, qty, lot, expiry, client_id FROM stock WHERE location_id = ? AND product_id = ? AND qty > 0 ORDER BY id', t.id, l.product_id);
        for (const s of rows) {
          if (ghost <= 0) break;
          const take = Math.min(ghost, s.qty);
          statements.push(stmt(db, 'UPDATE stock SET qty = qty - ?, updated_at = ? WHERE id = ?', take, nowIso(), s.id),
            movementStmt(ctx, { clientId: s.client_id, productId: l.product_id, qty: take, from: t.id, lot: s.lot, expiry: s.expiry, reason: 'adjust', refType: 'order', refId: o.id,
              note: `Csomagolási eltérés: nincs a rekeszben (${o.number})` }));
          ghost -= take;
        }
      }
      statements.push(stmt(db, 'UPDATE order_lines SET picked_qty = packed_qty WHERE id = ?', l.id));
    }
    const text = short.map((l) => `${l.sku}: ${l.qty - l.packed_qty} db hiányzik`).join('; ');
    statements.push(stmt(db, "UPDATE orders SET status = 'received', updated_at = ? WHERE id = ?", nowIso(), o.id),
      eventStmt(ctx, o.id, `Csomagolási eltérés: ${text}.${note ? ` ${note}` : ''} A hiányzó tételek újra kiszedésre kerülnek.`));
    await batch(db, statements);
    await openTodo(ctx, { kind: 'packing_mismatch', clientId: o.client_id, title: `Csomagolási eltérés: ${o.number}`, refType: 'order', refId: o.id,
      details: { text: `${text}.${note ? ` Megjegyzés: ${note}` : ''} A hiányzó mennyiség újrakiszedésre került; ellenőrizd, hová lett.` } });
    const status = await allocate(ctx, o.id); // the missing pieces are reserved again and picked in a next round
    await audit(ctx, { module: 'packing', action: 'mismatch', entity: 'order', entityId: o.id, summary: `${o.number}: ${text}` });
    return { ...(await packingDetail(db, o.id)), status };
  }, { roles: STAFF });

  /* ---------------- CS5 */
  r.post('/api/packing/:id/packaging', async (ctx) => {
    const db = ctx.env.DB;
    const o = await orderRow(db, ctx.params.id);
    atPacking(o);
    const { code } = validate(await ctx.body(), { code: { type: 'str', required: true, max: 60 } });
    const loc = await locationByCode(db, code);
    const ps = loc && await first(db, 'SELECT ps.qty, p.* FROM packaging_stock ps JOIN packaging p ON p.id = ps.packaging_id WHERE ps.location_id = ?', loc.id);
    if (!ps) throw await scanError(ctx, { step: 'CS5', code, message: 'Ez nem csomagolóanyag helye. Szkenneld a doboz vagy a töltőanyag helyét.' });
    const pkg = await currentPackage(db, o);
    const field = ps.kind === 'filler' ? 'filler_id' : 'packaging_id';
    const warning = ps.qty <= 0 ? `A(z) ${loc.code} helyen a rendszer szerint elfogyott a(z) ${ps.name}: szólj a műszakvezetőnek.` : '';
    await batch(db, [
      pkg[field] ? stmt(db, 'UPDATE packaging_stock SET qty = qty + 1 WHERE packaging_id = ? AND location_id = (SELECT location_id FROM packaging_stock WHERE packaging_id = ? LIMIT 1)', pkg[field], pkg[field]) : null,
      stmt(db, `UPDATE packages SET ${field} = ? WHERE id = ?`, ps.id, pkg.id),
      stmt(db, 'UPDATE packaging_stock SET qty = MAX(qty - 1, 0) WHERE location_id = ?', loc.id),
    ]);
    await packagingAlerts(ctx, [ps.id, pkg[field]]);
    await logScan(ctx, { step: 'CS5', code, locationId: loc.id, message: `${o.number}: ${ps.name}` });
    return { ...(await packingDetail(db, o.id)), warning };
  }, { roles: STAFF });

  r.post('/api/packing/:id/close-package', async (ctx) => {
    const db = ctx.env.DB;
    const o = await orderRow(db, ctx.params.id);
    atPacking(o);
    const pkg = await currentPackage(db, o, false);
    if (!pkg) throw conflict('Nincs nyitott csomag.');
    const items = await all(db, `SELECT pi.qty, p.id AS product_id, p.sku, p.weight_g FROM package_items pi JOIN order_lines l ON l.id = pi.order_line_id
      JOIN products p ON p.id = l.product_id WHERE pi.package_id = ?`, pkg.id);
    if (!items.length) throw conflict('Üres a csomag: szkenneld be, mi kerül bele.');
    // one order, one package: it closes with every item in it (a missing one: the discrepancy, CS4)
    const open = await all(db, 'SELECT 1 FROM order_lines WHERE order_id = ? AND packed_qty < qty LIMIT 1', o.id);
    if (open.length) throw conflict('Még nincs meg minden tétel: a rendelés egy csomag, minden tételnek benne kell lennie.');
    if (!pkg.packaging_id) throw conflict('Szkenneld be a doboz vagy a boríték helyét (CS5).');
    const box = await first(db, 'SELECT weight_g FROM packaging WHERE id = ?', pkg.packaging_id);
    const filler = pkg.filler_id ? await first(db, 'SELECT weight_g FROM packaging WHERE id = ?', pkg.filler_id) : { weight_g: 0 };
    const weight = items.reduce((s, i) => s + (i.weight_g || 0) * i.qty, 0) + box.weight_g + filler.weight_g;
    const max = CARRIER_MAX_KG[o.carrier];
    const heavy = !!max && weight > max * 1000;
    const over = heavy ? `A csomag ${kg(weight)}, több, mint ${CARRIERS[o.carrier]} súlyhatára (${max} kg): jóváhagyásra vár, a futárcímke csak utána készül.` : '';
    const noWeight = items.filter((i) => !i.weight_g);
    await batch(db, [
      stmt(db, 'UPDATE packages SET weight_g = ?, closed_at = ?, weight_approved_by = NULL, weight_approved_at = NULL WHERE id = ?', weight, nowIso(), pkg.id),
      eventStmt(ctx, o.id, `Csomag kész: ${kg(weight)} (számolt súly).${heavy ? ` Túlsúlyos (${CARRIERS[o.carrier]}: ${max} kg), jóváhagyásra vár.` : ''}`),
    ]);
    if (heavy) {
      await openTodo(ctx, { kind: 'overweight', clientId: o.client_id, title: `Túlsúlyos csomag: ${o.number} (${kg(weight)})`, refType: 'order', refId: o.id,
        details: { text: `A csomag ${kg(weight)}, ${CARRIERS[o.carrier]} súlyhatára ${max} kg. Ha jóváhagyod, elkészülhet a futárcímke, és mehet a futárnak.` } });
    }
    for (const i of noWeight) await weightTodo(ctx, i.product_id);
    const warning = [over, noWeight.length ? `Súly nélküli cikk: ${noWeight.map((i) => i.sku).join(', ')}. A címke a meglévő súlyokkal készül; a cikk a „Súly hiányzik” listára került.` : '']
      .filter(Boolean).join(' ');
    return { ...(await packingDetail(db, o.id)), warning };
  }, { roles: STAFF });

  /* ---------------- CS6 */
  const readyForLabel = async (db, o) => {
    atPacking(o);
    const d = await packingDetail(db, o.id);
    if (!d.complete) throw conflict('Még nincs meg minden tétel. Szkenneld be, vagy jelezd az eltérést.');
    if (!d.packages.length || d.packages.some((p) => !p.closed_at)) throw conflict('Előbb zárd le a csomagot (csomagolóanyag, súly).');
    if (d.labelled) throw conflict('A csomagoknak már van csomagszáma.');
    if (d.approval_pending) throw conflict(`A csomag túlsúlyos (${CARRIERS[o.carrier]}: ${d.max_kg} kg): a futárcímke csak a jóváhagyás után készül (Teendők).`);
    return d;
  };

  // The overweight package approved: it may go to the courier (the to-do closes).
  r.post('/api/packing/:id/approve-weight', async (ctx) => {
    const db = ctx.env.DB;
    const o = await orderRow(db, ctx.params.id);
    atPacking(o);
    const d = await packingDetail(db, o.id);
    const waiting = d.packages.filter((p) => p.overweight && !p.weight_approved_at);
    if (!waiting.length) throw conflict('Nincs jóváhagyásra váró túlsúlyos csomag.');
    const weights = waiting.map((p) => kg(p.weight_g)).join(', ');
    await batch(db, [
      ...waiting.map((p) => stmt(db, 'UPDATE packages SET weight_approved_by = ?, weight_approved_at = ? WHERE id = ?', ctx.user.id, nowIso(), p.id)),
      eventStmt(ctx, o.id, `Túlsúlyos csomag jóváhagyva (${weights}; ${CARRIERS[o.carrier]}: ${d.max_kg} kg): mehet a futárnak.`),
      closeTodosStmt(ctx, { kind: 'overweight', refType: 'order', refId: o.id, decision: `Jóváhagyva: mehet a futárnak (${weights}).` }),
    ]);
    await audit(ctx, { module: 'packing', action: 'approve_weight', entity: 'order', entityId: o.id,
      summary: `${o.number}: túlsúlyos csomag jóváhagyva (${weights}; ${CARRIERS[o.carrier]} súlyhatára ${d.max_kg} kg)` });
    return packingDetail(db, o.id);
  }, { roles: LEADS });

  r.post('/api/packing/:id/label', async (ctx) => {
    const db = ctx.env.DB;
    const o = await orderRow(db, ctx.params.id);
    const d = await readyForLabel(db, o);
    const res = await createLabel(ctx, o.id, { packages: d.packages.map((p) => ({ weightKg: p.weight_g / 1000 })) });
    const cost = await courierCost(ctx.env, o.carrier); // the courier's real cost (internal, for the margin)
    await batch(db, d.packages.map((p, i) => stmt(db, 'UPDATE packages SET tracking_number = ?, label_id = ?, carrier = ?, courier_cost = ? WHERE id = ?',
      res.parcelNumbers[i] || (i === 0 ? res.trackingNumber : ''), res.documentId, o.carrier, cost, p.id)));
    if (res.parcelNumbers.length < d.packages.length) throw conflict(`A futár ${res.parcelNumbers.length} csomagszámot adott ${d.packages.length} csomagra. Add meg a hiányzókat kézzel.`);
    return { ...(await packingDetail(db, o.id)), label_id: res.documentId, warning: [res.labelProblem && `A címke PDF nem érhető el (${res.labelProblem}): nyomtasd a futár felületén.`, ...res.warnings].filter(Boolean).join(' ') };
  }, { roles: STAFF });

  r.post('/api/packing/:id/tracking', async (ctx) => {
    const db = ctx.env.DB;
    const o = await orderRow(db, ctx.params.id);
    const d = await readyForLabel(db, o);
    const body = await ctx.body();
    const numbers = (Array.isArray(body.numbers) ? body.numbers : []).map((n) => normCode(n)).filter(Boolean);
    if (numbers.length !== d.packages.length) throw badRequest(`${d.packages.length} csomagszám kell (csomagonként egy).`, { numbers: 'Csomagonként egy.' });
    if (new Set(numbers).size !== numbers.length) throw badRequest('A csomagszámok legyenek különbözők.');
    const used = await first(db, `SELECT tracking_number FROM packages WHERE tracking_number IN (${numbers.map(() => '?').join(', ')}) LIMIT 1`, ...numbers);
    if (used) throw badRequest(`Ez a csomagszám már egy másik csomagé: ${used.tracking_number}.`);
    const cost = await courierCost(ctx.env, o.carrier);
    await batch(db, [
      ...d.packages.map((p, i) => stmt(db, 'UPDATE packages SET tracking_number = ?, carrier = ?, courier_cost = ? WHERE id = ?', numbers[i], o.carrier, cost, p.id)),
      eventStmt(ctx, o.id, `Csomagszám kézzel megadva: ${numbers.join(', ')}.`),
    ]);
    return packingDetail(db, o.id);
  }, { roles: STAFF });

  /* ---------------- CS7: onto the dispatch location */
  r.post('/api/packing/:id/dispatch', async (ctx) => {
    const db = ctx.env.DB;
    const o = await orderRow(db, ctx.params.id);
    atPacking(o);
    const d = await packingDetail(db, o.id);
    if (!d.labelled) throw conflict('Előbb a futárcímke (CS6).');
    const { code } = validate(await ctx.body(), { code: { type: 'str', required: true, max: 60 } });
    const loc = await locationByCode(db, code);
    if (!loc || loc.kind !== 'dispatch') throw await scanError(ctx, { step: 'CS7', code, message: 'Ez nem kiadóhely.' });
    if (loc.carrier && loc.carrier !== o.carrier) throw await scanError(ctx, { step: 'CS7', code, locationId: loc.id, message: `Ez a(z) ${CARRIERS[loc.carrier] || loc.carrier} kiadóhelye. Ide vidd: ${d.dispatch_location || CARRIERS[o.carrier]}.` });
    // the goods leave the totes (they are in the parcels now); the totes are free again
    const totes = await totesOf(db, o.id);
    const rows = totes.length ? await all(db, `SELECT * FROM stock WHERE location_id IN (${totes.map(() => '?').join(', ')}) AND qty > 0`, ...totes.map((t) => t.id)) : [];
    await batch(db, [
      ...rows.flatMap((s) => [
        stmt(db, 'UPDATE stock SET location_id = ?, updated_at = ? WHERE id = ?', loc.id, nowIso(), s.id),
        movementStmt(ctx, { clientId: s.client_id, productId: s.product_id, qty: s.qty, from: s.location_id, to: loc.id, lot: s.lot, expiry: s.expiry,
          reason: 'transfer', refType: 'order', refId: o.id, note: `Kiadóhelyre: ${o.number}` }),
      ]),
      stmt(db, 'UPDATE packages SET location_id = ? WHERE order_id = ?', loc.id, o.id),
      stmt(db, "UPDATE orders SET status = 'packed', updated_at = ? WHERE id = ?", nowIso(), o.id),
      eventStmt(ctx, o.id, `Csomagolva, kiadóhelyen: ${loc.code}.`),
      ...(await packedStmts(ctx, o)), // CS2: the pieces above the first; CS5: the packaging at list price
    ]);
    await logScan(ctx, { step: 'CS7', code, locationId: loc.id, message: o.number });
    await stageReached(ctx, [o.id], 'packed'); // the shop's status, if the connection sends it
    return packingDetail(db, o.id);
  }, { roles: STAFF });

  /* ---------------- CS7-CS8: handover to the courier */
  r.get('/api/handovers', async (ctx) => {
    const where = ['1 = 1'];
    const args = [];
    const carrier = ctx.query.get('carrier');
    if (carrier) { where.push('h.carrier = ?'); args.push(carrier); }
    const status = ctx.query.get('status');
    if (status) { where.push('h.status = ?'); args.push(status); }
    return {
      items: await all(ctx.env.DB, `SELECT h.*, u.name AS created_by_name, (SELECT COUNT(*) FROM packages WHERE handover_id = h.id) AS packages
        FROM handovers h LEFT JOIN users u ON u.id = h.created_by WHERE ${where.join(' AND ')} ORDER BY h.id DESC LIMIT 1000`, ...args),
      waiting: await all(ctx.env.DB, `SELECT pk.carrier, COUNT(*) AS n FROM packages pk JOIN orders o ON o.id = pk.order_id
        WHERE o.status = 'packed' AND pk.handover_id IS NULL GROUP BY pk.carrier`),
      // every parcel packed and not yet on a handover, of the courier chosen
      parcels: await all(ctx.env.DB, `SELECT pk.id, pk.carrier, pk.seq, pk.tracking_number, pk.weight_g, pk.closed_at, l.code AS location,
          o.id AS order_id, o.number, o.external_number, o.customer_name, o.zip, o.city, o.cod_amount, c.name AS client_name,
          (SELECT COUNT(*) FROM packages x WHERE x.order_id = o.id) AS of_packages
        FROM packages pk JOIN orders o ON o.id = pk.order_id JOIN clients c ON c.id = o.client_id LEFT JOIN locations l ON l.id = pk.location_id
        WHERE o.status = 'packed' AND pk.handover_id IS NULL ${carrier ? 'AND pk.carrier = ?' : ''}
        ORDER BY pk.carrier, pk.closed_at, o.number, pk.seq LIMIT 2000`, ...(carrier ? [carrier] : [])),
    };
  }, { roles: STAFF });

  const handoverDetail = async (db, carrier) => {
    const h = await first(db, "SELECT * FROM handovers WHERE carrier = ? AND status = 'open' ORDER BY id LIMIT 1", carrier);
    const pk = await all(db, `SELECT pk.id, pk.tracking_number, pk.weight_g, pk.handover_id, pk.seq, o.number, o.customer_name, o.city, o.cod_amount, l.code AS location
      FROM packages pk JOIN orders o ON o.id = pk.order_id LEFT JOIN locations l ON l.id = pk.location_id
      WHERE pk.carrier = ? AND o.status = 'packed' AND (pk.handover_id IS NULL ${h ? 'OR pk.handover_id = ?' : ''}) ORDER BY o.number, pk.seq`, carrier, ...(h ? [h.id] : []));
    return { carrier, carrier_name: CARRIERS[carrier], handover: h, scanned: pk.filter((p) => h && p.handover_id === h.id), waiting: pk.filter((p) => !p.handover_id) };
  };

  r.get('/api/handovers/carrier/:carrier', async (ctx) => {
    if (!CARRIERS[ctx.params.carrier]) throw notFound('Ismeretlen futár.');
    return handoverDetail(ctx.env.DB, ctx.params.carrier);
  }, { roles: STAFF });

  r.post('/api/handovers/scan', async (ctx) => {
    const db = ctx.env.DB;
    const d = validate(await ctx.body(), { carrier: { type: 'enum', values: Object.keys(CARRIERS), required: true }, code: { type: 'str', required: true, max: 120 } });
    const pkg = await first(db, `SELECT pk.*, o.status, o.number FROM packages pk JOIN orders o ON o.id = pk.order_id WHERE pk.tracking_number = ?`, normCode(d.code));
    if (!pkg) throw await scanError(ctx, { step: 'CS7', code: d.code, message: 'Ismeretlen csomagszám.' });
    if (pkg.carrier !== d.carrier) throw await scanError(ctx, { step: 'CS7', code: d.code, message: `Ez a csomag a(z) ${CARRIERS[pkg.carrier] || pkg.carrier} futáré.` });
    if (pkg.status !== 'packed') throw await scanError(ctx, { step: 'CS7', code: d.code, message: `A(z) ${pkg.number} rendelés nem átadható (${pkg.status === 'shipped' ? 'már feladva' : 'nincs csomagolva'}).` });
    let h = await first(db, "SELECT * FROM handovers WHERE carrier = ? AND status = 'open' ORDER BY id LIMIT 1", d.carrier);
    if (!h) {
      const number = await nextNumber(db, 'FA');
      const res = await run(db, "INSERT INTO handovers (number, carrier, status, created_by) VALUES (?, ?, 'open', ?)", number, d.carrier, ctx.user.id);
      h = { id: res.meta.last_row_id };
    }
    if (pkg.handover_id && pkg.handover_id !== h.id) throw await scanError(ctx, { step: 'CS7', code: d.code, message: 'Ez a csomag már egy másik átadásban van.' });
    await run(db, 'UPDATE packages SET handover_id = ? WHERE id = ?', h.id, pkg.id);
    await logScan(ctx, { step: 'CS7', code: d.code, locationId: pkg.location_id, message: pkg.number });
    return handoverDetail(db, d.carrier);
  }, { roles: STAFF });

  r.post('/api/handovers/:id/close', async (ctx) => {
    const db = ctx.env.DB;
    const h = await first(db, 'SELECT * FROM handovers WHERE id = ?', Number(ctx.params.id));
    if (!h) throw notFound('Az átadás nem található.');
    if (h.status !== 'open') throw conflict('Ez az átadás már le van zárva.');
    const body = await ctx.body();
    // the driver who takes the parcels: name and vehicle plate (on the list)
    const driver = validate(body, { driver_name: { type: 'str', required: true, max: 120 }, plate: { type: 'str', required: true, max: 20 } });
    const plate = driver.plate.toUpperCase().replace(/\s+/g, ' ').trim();
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(body.signature || ''));
    if (!m) throw badRequest('A futárnak alá kell írnia az átadási listát.', { signature: 'Aláírás kell.' });
    const signature = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
    const pk = await all(db, `SELECT pk.*, o.number, o.external_number, o.customer_name, o.city, o.cod_amount, o.id AS oid FROM packages pk JOIN orders o ON o.id = pk.order_id
      WHERE pk.handover_id = ? ORDER BY o.number, pk.seq`, h.id);
    if (!pk.length) throw conflict('Még nincs csomag az átadásban.');
    const orderIds = [...new Set(pk.map((p) => p.oid))];
    for (const id of orderIds) {
      const missing = await first(db, 'SELECT o.number, pk.seq FROM packages pk JOIN orders o ON o.id = pk.order_id WHERE pk.order_id = ? AND (pk.handover_id IS NULL OR pk.handover_id <> ?) LIMIT 1', id, h.id);
      if (missing) throw conflict(`Hiányzik a(z) ${missing.number} ${missing.seq}. csomagja: szkenneld be azt is.`);
    }
    const company = await first(db, "SELECT value FROM settings WHERE key = 'company'");
    const at = new Date();
    const { handoverPdf } = await import('../lib/handover.js');
    const pdf = handoverPdf({
      company: company ? JSON.parse(company.value).name : '', number: h.number, carrier: CARRIERS[h.carrier], at, user: ctx.user.name, signature,
      driver: driver.driver_name, plate,
      packages: pk.map((p, i) => ({ order: p.number, customer: p.customer_name, city: p.city, tracking: p.tracking_number, weight_g: p.weight_g,
        cod: pk.findIndex((x) => x.oid === p.oid) === i ? p.cod_amount : 0 })),
    });
    const sigId = await storeFile(ctx, { kind: 'signature', filename: `${h.number}-futar.jpg`, contentType: 'image/jpeg', body: signature });
    const listId = await storeFile(ctx, { kind: 'handover', filename: `${h.number}.pdf`, contentType: 'application/pdf', body: pdf });
    // CS8: the goods leave the stock (from the dispatch location), the orders are shipped
    const statements = [stmt(db, "UPDATE handovers SET status = 'closed', closed_at = ?, signature_id = ?, list_id = ?, driver_name = ?, plate = ? WHERE id = ?",
      nowIso(), sigId, listId, driver.driver_name, plate, h.id)];
    for (const id of orderIds) {
      const loc = pk.find((p) => p.oid === id).location_id;
      const lines = await all(db, 'SELECT product_id, packed_qty FROM order_lines WHERE order_id = ?', id);
      for (const l of lines) {
        let left = l.packed_qty;
        const rows = await all(db, 'SELECT * FROM stock WHERE location_id = ? AND product_id = ? AND qty > 0 ORDER BY id', loc, l.product_id);
        for (const s of rows) {
          if (left <= 0) break;
          const take = Math.min(left, s.qty);
          statements.push(stmt(db, 'UPDATE stock SET qty = qty - ?, updated_at = ? WHERE id = ?', take, nowIso(), s.id),
            movementStmt(ctx, { clientId: s.client_id, productId: l.product_id, qty: take, from: loc, lot: s.lot, expiry: s.expiry, reason: 'ship', refType: 'order', refId: id, note: h.number }));
          left -= take;
        }
      }
      const ord = await first(db, 'SELECT id, client_id, number FROM orders WHERE id = ?', id);
      statements.push(shippedStmt(ctx, ord)); // CS8: the order fee
      statements.push(stmt(db, "UPDATE orders SET status = 'shipped', shipped_at = ?, updated_at = ? WHERE id = ?", nowIso(), nowIso(), id),
        eventStmt(ctx, id, `Feladva: átadva a futárnak (${CARRIERS[h.carrier]}, ${h.number}; ${driver.driver_name}, ${plate}).`));
    }
    await batch(db, statements);
    await audit(ctx, { module: 'handover', action: 'close', entity: 'handover', entityId: h.id, summary: `${h.number}: ${pk.length} csomag átadva (${CARRIERS[h.carrier]}; ${driver.driver_name}, ${plate})` });
    const warnings = [];
    try {
      const push = await pushFulfillments(ctx.env, orderIds);
      if (push.errors.length) warnings.push(`Webshop: ${push.errors[0]} (később újrapróbáljuk)`);
    } catch (err) {
      warnings.push(`Webshop: ${err.message}`);
    }
    try {
      const closing = await closeShipments(ctx, h.carrier, { trackingNumbers: pk.map((p) => p.tracking_number) });
      if (closing.required && closing.documentIds.length) warnings.push(`${CARRIERS[h.carrier]} napi zárás kész, jegyzék: ${closing.documentIds.length} PDF.`);
    } catch (err) {
      if (!(err instanceof HttpError && /nincs beállítva/.test(err.message))) warnings.push(err.message);
    }
    return { ...(await first(db, 'SELECT * FROM handovers WHERE id = ?', h.id)), packages: pk.length, orders: orderIds.length, warnings };
  }, { roles: STAFF });
}
