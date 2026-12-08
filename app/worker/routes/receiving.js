// Áruátvétel (docs/specifikacio.md 1., ÁT1-ÁT9).
//
//   GET  /api/receipts?status=&client_id=&q=        list (client portal: its own)
//   GET  /api/receipts/:id                          detail: lines, discrepancies with photos, protocol
//   POST /api/receipts                              ÁT1-ÁT2: start; the delivery note / CMR number is required
//   POST /api/receipts/:id/scan       { code }      ÁT4: the article of this client with this code, or unknown (ÁT5)
//   POST /api/receipts/:id/codes      { product_id, code, type }   ÁT5: new code for an article (shift lead)
//   POST /api/receipts/:id/lines      { product_id | pending_text, unit_type, qty, note_qty, unit_size, lot, expiry, serial, photo_ids }
//                                                   ÁT4: qty units, note_qty the delivery note's pieces of the article;
//                                                   unit_size: the pieces of a full pallet / box when the article has none
//   DELETE /api/receipts/:id/lines/:lineId          a line recorded by mistake (before closing)
//   POST /api/receipts/:id/lines/:lineId/broken { no }   ÁT6: the broken unit is this line's no-th one (confirmed)
//   POST /api/receipts/:id/issues     { line_id, type, qty, description, photo_ids }   ÁT7
//   POST /api/receipts/:id/close      { warehouse_signature, driver_signature | driver_refused }   ÁT8-ÁT9
//   POST /api/receipts/:id/archive                  a receipt without items (no line, no discrepancy): closed as Archivált
//   POST /api/receipt-lines/:id/resolve { product_id }   a pending line gets its new article (shift lead)
//   POST /api/photos (multipart: file, entity, entity_id)  a photo (JPEG) for a line, a discrepancy, a return ...
//   POST /api/stock/:id/quarantine   { code }        the goods are on the assigned quarantine location (Karantén)
//
// A line is what was received, in the unit chosen at receiving (pallet, box or piece), as many of
// them as typed in, with the delivery note's pieces of the article; nothing is filled in in advance.
// ÁT6 checks every article (lib/receiptcheck.js): full units, one broken unit the operator points
// out, or a mismatch to be recorded as a discrepancy. Damaged goods are a discrepancy with a quantity
// in pieces: they get a quarantine location, the operator takes them there and scans it.

import { all, batch, first, nextNumber, run, stmt } from '../lib/db.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { EVERYONE, LEADS, clientScope } from '../lib/perm.js';
import { ISSUE_TYPES, UNIT_TYPES } from '../lib/constants.js';
import { readUpload, storeFile } from '../lib/files.js';
import { logScan, movementStmt, normCode, openTodo, productByCode, queueEmail, rules, scanError, weightTodo } from '../lib/wms.js';
import { addBarcode } from './masterdata.js';
import { budapestDate, nowIso } from '../lib/time.js';
import { inboundStmt } from '../lib/billing.js';
import { articleChecks, closeProblems, unitSize } from '../lib/receiptcheck.js';
import { consumeDraft } from './drafts.js';
import { putawayDoc } from './putaway.js';

const idOf = (v, what) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw notFound(`${what} nem található.`);
  return n;
};

async function loadReceipt(ctx, id) {
  const r = await first(ctx.env.DB, `SELECT r.*, c.code AS client_code, c.name AS client_name, c.track_lot, c.track_expiry, c.track_serial,
      u.name AS created_by_name, ua.name AS archived_by_name FROM receipts r JOIN clients c ON c.id = r.client_id LEFT JOIN users u ON u.id = r.created_by
      LEFT JOIN users ua ON ua.id = r.archived_by WHERE r.id = ?`, id);
  if (!r) throw notFound('Az átvétel nem található.');
  const scope = clientScope(ctx);
  if (scope && r.client_id !== scope) throw notFound('Az átvétel nem található.');
  return r;
}
const open = (r) => { if (r.status === 'closed') throw conflict(`A(z) ${r.number} átvétel már le van zárva.`); };

async function photosOf(db, entity, ids) {
  if (!ids.length) return new Map();
  const rows = await all(db, `SELECT entity_id, document_id FROM attachments WHERE entity = ? AND entity_id IN (${ids.map(() => '?').join(', ')}) ORDER BY id`, entity, ...ids);
  const m = new Map();
  for (const r of rows) { if (!m.has(r.entity_id)) m.set(r.entity_id, []); m.get(r.entity_id).push(r.document_id); }
  return m;
}

async function detail(ctx, id) {
  const db = ctx.env.DB;
  const r = await loadReceipt(ctx, id);
  const lines = await all(db, `SELECT l.*, p.sku, p.name, p.photo_id AS product_photo_id, p.pallet_qty, p.box_qty, u.name AS created_by_name FROM receipt_lines l
    LEFT JOIN products p ON p.id = l.product_id LEFT JOIN users u ON u.id = l.created_by WHERE l.receipt_id = ? ORDER BY l.id`, id);
  const issues = await all(db, `SELECT i.*, p.sku, p.name, l2.code AS quarantine_location, s.status AS quarantine_status FROM receipt_issues i
    LEFT JOIN receipt_lines l ON l.id = i.line_id LEFT JOIN products p ON p.id = l.product_id
    LEFT JOIN stock s ON s.id = i.stock_id LEFT JOIN locations l2 ON l2.id = s.location_id WHERE i.receipt_id = ? ORDER BY i.id`, id);
  const lp = await photosOf(db, 'receipt_line', lines.map((l) => l.id));
  const ip = await photosOf(db, 'receipt_issue', issues.map((i) => i.id));
  return {
    ...r, track_lot: !!r.track_lot, track_expiry: !!r.track_expiry, track_serial: !!r.track_serial,
    lines: lines.map((l) => ({ ...l, photos: lp.get(l.id) || [] })),
    issues: issues.map((i) => ({ ...i, photos: ip.get(i.id) || [] })),
    checks: articleChecks(lines, issues),
    putaways: await all(db, "SELECT id, number, status FROM putaways WHERE source_type = 'receipt' AND source_id = ? ORDER BY id", id),
  };
}

// The quarantine location with the least on it (Karantén: the system assigns it).
// The quarantine location for a client's goods: one already holding this client's quarantine
// stock, else an empty one (a location is one client's, 12.).
export async function quarantineLocation(db, clientId) {
  const l = await first(db, `SELECT l.id, l.code FROM locations l WHERE l.kind = 'quarantine' AND l.active = 1
      AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.qty > 0 AND s.client_id <> ?)
    ORDER BY NOT EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.qty > 0), l.seq, l.code LIMIT 1`, clientId);
  if (!l) throw conflict('Nincs szabad karantén hely ennek az ügyfélnek. A Törzsadatok > Helyek alatt vegyél fel egyet.');
  return l;
}

async function attach(ctx, entity, entityId, photoIds = []) {
  for (const doc of photoIds) {
    if (!(await first(ctx.env.DB, "SELECT id FROM documents WHERE id = ? AND kind = 'photo'", doc))) throw badRequest('Ismeretlen fotó.');
    await run(ctx.env.DB, 'INSERT INTO attachments (entity, entity_id, document_id) VALUES (?, ?, ?)', entity, entityId, doc);
  }
}

const dataUrlBytes = (s) => {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(s || ''));
  if (!m) return null;
  const bytes = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
  if (bytes.length > 2 * 1024 * 1024) throw badRequest('Az aláírás képe túl nagy.');
  return bytes;
};

export function register(r) {
  /* ---------------- photos */
  // the client portal too (a photo of a damaged item with its complaint): always its own
  r.post('/api/photos', async (ctx) => {
    const { file, form } = await readUpload(ctx);
    if (file.type !== 'image/jpeg') throw badRequest('JPEG fotót várunk.');
    const clientId = clientScope(ctx) || Number(form.get('client_id')) || null;
    const id = await storeFile(ctx, { clientId, kind: 'photo', filename: file.name || 'foto.jpg', contentType: 'image/jpeg', body: await file.arrayBuffer() });
    return { id };
  }, { roles: EVERYONE });

  /* ---------------- list, detail */
  r.get('/api/receipts', async (ctx) => {
    const where = ['1 = 1'];
    const args = [];
    const scope = clientScope(ctx);
    // an archived one (no items) was a mistake of the warehouse: not shown to the client
    if (scope) { where.push('r.client_id = ? AND r.archived_at IS NULL'); args.push(scope); }
    const status = ctx.query.get('status');
    if (status === 'open') where.push("r.status <> 'closed'");
    else if (status) { where.push('r.status = ?'); args.push(status); }
    const client = Number(ctx.query.get('client_id'));
    if (client > 0) { where.push('r.client_id = ?'); args.push(client); }
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(r.number LIKE ? OR r.delivery_note LIKE ? OR r.plate LIKE ? OR r.carrier_name LIKE ?)'); args.push(...Array(4).fill(`%${q}%`)); }
    return {
      items: await all(ctx.env.DB, `SELECT r.id, r.number, CASE WHEN r.archived_at IS NULL THEN r.status ELSE 'archived' END AS status, r.delivery_note, r.carrier_name, r.plate, r.protocol_number, r.protocol_status, r.protocol_id,
          r.created_at, r.closed_at, c.code AS client_code, c.name AS client_name, u.name AS created_by_name,
          (SELECT COUNT(*) FROM receipt_lines WHERE receipt_id = r.id) AS lines,
          (SELECT COUNT(*) FROM receipt_lines WHERE receipt_id = r.id AND status = 'pending') AS pending,
          (SELECT COUNT(*) FROM receipt_issues WHERE receipt_id = r.id) AS issues
        FROM receipts r JOIN clients c ON c.id = r.client_id LEFT JOIN users u ON u.id = r.created_by
        WHERE ${where.join(' AND ')} ORDER BY r.id DESC LIMIT 1000`, ...args),
    };
  }, { roles: EVERYONE });

  r.get('/api/receipts/:id', (ctx) => detail(ctx, idOf(ctx.params.id, 'Az átvétel')), { roles: EVERYONE });

  /* ---------------- ÁT1-ÁT2: start */
  r.post('/api/receipts', async (ctx) => {
    const db = ctx.env.DB;
    const body = await ctx.body();
    const d = validate(body, {
      client_id: { type: 'id', required: true },
      delivery_note: { type: 'str', required: true, max: 80 },
      carrier_name: { type: 'str', max: 120, default: '' },
      plate: { type: 'str', max: 20, default: '' },
    });
    const c = await first(db, 'SELECT id, name, active FROM clients WHERE id = ?', d.client_id);
    if (!c || !c.active) throw badRequest('Válassz aktív ügyfelet.', { client_id: 'Válassz ügyfelet.' });
    const number = await nextNumber(db, 'AT');
    const res = await run(db, "INSERT INTO receipts (number, client_id, delivery_note, carrier_name, plate, status, created_by) VALUES (?, ?, ?, ?, ?, 'receiving', ?)",
      number, d.client_id, d.delivery_note, d.carrier_name, d.plate.toUpperCase(), ctx.user.id);
    await consumeDraft(ctx, 'receipt', body.draft_id); // a finalized draft: it has its number now
    await audit(ctx, { module: 'receiving', action: 'create', entity: 'receipt', entityId: res.meta.last_row_id, summary: `${number} átvétel indult: ${c.name}, ${d.delivery_note}` });
    return detail(ctx, res.meta.last_row_id);
  });

  /* ---------------- ÁT4: what is this code */
  r.post('/api/receipts/:id/scan', async (ctx) => {
    const db = ctx.env.DB;
    const rc = await loadReceipt(ctx, idOf(ctx.params.id, 'Az átvétel'));
    open(rc);
    const { code } = validate(await ctx.body(), { code: { type: 'str', required: true, max: 120 } });
    const p = await productByCode(db, rc.client_id, code);
    if (!p) {
      await logScan(ctx, { step: 'ÁT4', code, ok: false, message: 'Ismeretlen kód' });
      return { unknown: true, code: normCode(code) };
    }
    await logScan(ctx, { step: 'ÁT4', code });
    return { product: { id: p.id, sku: p.sku, name: p.name, photo_id: p.photo_id, storage_mode: p.storage_mode, pallet_qty: p.pallet_qty, box_qty: p.box_qty } };
  });

  /* ---------------- ÁT5: a new code for an article (shift lead only) */
  r.post('/api/receipts/:id/codes', async (ctx) => {
    const db = ctx.env.DB;
    const rc = await loadReceipt(ctx, idOf(ctx.params.id, 'Az átvétel'));
    const d = validate(await ctx.body(), { product_id: { type: 'id', required: true }, code: { type: 'str', required: true, max: 60 }, type: { type: 'str', required: true, max: 10 } });
    const p = await first(db, 'SELECT id, client_id, sku, name, photo_id, storage_mode, pallet_qty, box_qty FROM products WHERE id = ?', d.product_id);
    if (!p || p.client_id !== rc.client_id) throw badRequest('Ennek az ügyfélnek a cikkét válaszd.', { product_id: 'Másik ügyfél cikke.' });
    await addBarcode(ctx, p, d.code, d.type);
    await logScan(ctx, { step: 'ÁT5', code: d.code, message: `Új kód: ${p.sku}` });
    return { product: p };
  }, { roles: LEADS });

  /* ---------------- ÁT4: a line */
  r.post('/api/receipts/:id/lines', async (ctx) => {
    const db = ctx.env.DB;
    const rc = await loadReceipt(ctx, idOf(ctx.params.id, 'Az átvétel'));
    open(rc);
    const body = await ctx.body();
    const d = validate(body, {
      product_id: { type: 'id', nullable: true },
      pending_text: { type: 'str', max: 300, default: '' },
      unit_type: { type: 'enum', values: Object.keys(UNIT_TYPES), required: true },
      qty: { type: 'int', min: 1, max: 1000000, required: true },
      note_qty: { type: 'int', min: 0, max: 100000000, nullable: true },
      unit_size: { type: 'int', min: 1, max: 1000000, nullable: true },
      lot: { type: 'str', max: 60, default: '' },
      expiry: { type: 'date', nullable: true },
      serial: { type: 'str', max: 120, default: '' },
    });
    if (!d.unit_type) throw badRequest('Válaszd ki az egységet: Raklap, Doboz vagy Darab.', { unit_type: 'Kötelező.' });
    let status = 'received';
    let sizeStmt = null;
    if (d.product_id) {
      const p = await first(db, 'SELECT client_id, pallet_qty, box_qty FROM products WHERE id = ?', d.product_id);
      if (!p || p.client_id !== rc.client_id) throw badRequest('Ennek az ügyfélnek a cikkét válaszd.', { product_id: 'Másik ügyfél cikke.' });
      if (d.note_qty == null) throw badRequest('Írd be a szállítólevél szerinti darabszámot.', { note_qty: 'Kötelező.' });
      // ÁT6 needs the pieces of a full unit: asked once, saved to the article
      if (d.unit_type !== 'piece' && !unitSize(d.unit_type, p)) {
        const what = d.unit_type === 'pallet' ? 'raklapon' : 'dobozban';
        if (!d.unit_size) throw badRequest(`A cikknél nincs megadva, hány darab van egy teli ${what}. Írd be, a cikktörzsbe mentjük.`, { unit_size: 'Kötelező.' });
        sizeStmt = stmt(db, `UPDATE products SET ${d.unit_type === 'pallet' ? 'pallet_qty' : 'box_qty'} = ?, updated_at = ? WHERE id = ?`, d.unit_size, nowIso(), d.product_id);
      }
      const missing = {};
      if (rc.track_lot && !d.lot) missing.lot = 'Ennél az ügyfélnél kötelező a LOT.';
      if (rc.track_expiry && !d.expiry) missing.expiry = 'Ennél az ügyfélnél kötelező a lejárat.';
      if (rc.track_serial && !d.serial) missing.serial = 'Ennél az ügyfélnél kötelező a sorozatszám.';
      if (Object.keys(missing).length) throw badRequest(Object.values(missing)[0], missing);
    } else {
      // not in the catalogue: pending with a photo, the client is asked for the data
      if (!d.pending_text) throw badRequest('Írd le, mi ez a tétel (felirat, kód).', { pending_text: 'Kötelező.' });
      if (!Array.isArray(body.photo_ids) || !body.photo_ids.length) throw badRequest('Fényképezd le a tételt.', { photo_ids: 'Fotó kötelező.' });
      status = 'pending';
    }
    if (sizeStmt) await batch(db, [sizeStmt]);
    const res = await run(db, `INSERT INTO receipt_lines (receipt_id, product_id, pending_text, unit_type, qty, note_qty, lot, expiry, serial, status, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, rc.id, d.product_id || null, d.pending_text, d.unit_type, d.qty, d.note_qty ?? null, d.lot, d.expiry || '', d.serial, status, ctx.user.id);
    const lineId = res.meta.last_row_id;
    // the delivery note's number is the article's: the same on its every line; the lines changed, so
    // a broken unit chosen before is chosen again
    if (d.product_id) {
      await run(db, 'UPDATE receipt_lines SET note_qty = ?, broken_no = NULL, broken_qty = NULL WHERE receipt_id = ? AND product_id = ?', d.note_qty, rc.id, d.product_id);
    }
    await attach(ctx, 'receipt_line', lineId, Array.isArray(body.photo_ids) ? body.photo_ids : []);
    if (status === 'pending') {
      await openTodo(ctx, {
        kind: 'pending_item', clientId: rc.client_id, title: `Függőben: ${d.pending_text} (${rc.number}, ${rc.client_name})`,
        details: { text: 'A cikk nincs a cikktörzsben: kérd be az ügyféltől az adatait (súllyal együtt), vedd fel, és rendeld a tételhez.', receipt: rc.number },
        refType: 'receipt_line', refId: lineId,
      });
    }
    return detail(ctx, rc.id);
  });

  r.delete('/api/receipts/:id/lines/:lineId', async (ctx) => {
    const db = ctx.env.DB;
    const rc = await loadReceipt(ctx, idOf(ctx.params.id, 'Az átvétel'));
    open(rc);
    const line = await first(db, 'SELECT * FROM receipt_lines WHERE id = ? AND receipt_id = ?', idOf(ctx.params.lineId, 'A tétel'), rc.id);
    if (!line) throw notFound('A tétel nem található.');
    const issues = await all(db, 'SELECT stock_id FROM receipt_issues WHERE line_id = ? AND stock_id IS NOT NULL', line.id);
    if (issues.length) throw conflict('Ehhez a tételhez karanténba tett áru tartozik: előbb az eltérést kell rendezni.');
    await batch(db, [
      stmt(db, 'DELETE FROM receipt_issues WHERE line_id = ?', line.id),
      stmt(db, "DELETE FROM attachments WHERE entity = 'receipt_line' AND entity_id = ?", line.id),
      stmt(db, "UPDATE todos SET status = 'closed', decision = 'A tételt törölték az átvételből.', decided_at = ? WHERE ref_type = 'receipt_line' AND ref_id = ? AND status = 'open'", nowIso(), line.id),
      stmt(db, 'DELETE FROM receipt_lines WHERE id = ?', line.id),
      stmt(db, 'UPDATE receipt_lines SET broken_no = NULL, broken_qty = NULL WHERE receipt_id = ? AND product_id = ?', rc.id, line.product_id),
    ]);
    return detail(ctx, rc.id);
  });

  /* ---------------- ÁT6: the broken unit, chosen by the operator */
  r.post('/api/receipts/:id/lines/:lineId/broken', async (ctx) => {
    const db = ctx.env.DB;
    const rc = await loadReceipt(ctx, idOf(ctx.params.id, 'Az átvétel'));
    open(rc);
    const lineId = idOf(ctx.params.lineId, 'A tétel');
    const { no } = validate(await ctx.body(), { no: { type: 'int', min: 1, max: 1000000, required: true } });
    const full = await detail(ctx, rc.id);
    const line = full.lines.find((l) => l.id === lineId);
    if (!line) throw notFound('A tétel nem található.');
    const check = full.checks.find((c) => c.product_id === line.product_id);
    const cand = check && check.broken && check.broken.candidates.find((x) => x.line_id === lineId);
    if (!cand) throw conflict('Ennél a tételnél nincs bontott egység a szállítólevél szerint.');
    if (no > line.qty) throw badRequest(`1 és ${line.qty} között válassz.`, { no: `Legfeljebb ${line.qty}.` });
    await batch(db, [
      stmt(db, 'UPDATE receipt_lines SET broken_no = NULL, broken_qty = NULL WHERE receipt_id = ? AND product_id = ?', rc.id, line.product_id),
      stmt(db, 'UPDATE receipt_lines SET broken_no = ?, broken_qty = ? WHERE id = ?', no, cand.qty, lineId),
    ]);
    await logScan(ctx, { step: 'ÁT6', code: line.sku, message: `Bontott egység: ${no}. ${UNIT_TYPES[line.unit_type].toLowerCase()}, ${cand.qty} db` });
    return detail(ctx, rc.id);
  });

  /* ---------------- ÁT7: a discrepancy */
  r.post('/api/receipts/:id/issues', async (ctx) => {
    const db = ctx.env.DB;
    const rc = await loadReceipt(ctx, idOf(ctx.params.id, 'Az átvétel'));
    open(rc);
    const body = await ctx.body();
    const d = validate(body, {
      line_id: { type: 'id', required: true },
      type: { type: 'enum', values: Object.keys(ISSUE_TYPES), required: true },
      qty: { type: 'int', min: 0, max: 1000000, required: true },
      description: { type: 'text', max: 2000, default: '' },
    });
    const line = await first(db, 'SELECT * FROM receipt_lines WHERE id = ? AND receipt_id = ?', d.line_id, rc.id);
    if (!line) throw badRequest('Ismeretlen tétel.', { line_id: 'Válassz tételt.' });
    const photos = Array.isArray(body.photo_ids) ? body.photo_ids : [];
    if (d.type === 'damaged' && !photos.length) throw badRequest('Sérült árunál a fotó kötelező.', { photo_ids: 'Fotó kötelező.' });
    if (d.type === 'damaged' && !d.qty) throw badRequest('Add meg a sérült mennyiséget (db).', { qty: 'Legalább 1.' });
    let stockId = null;
    let quarantine = null;
    if (d.type === 'damaged') {
      if (!line.product_id) throw conflict('Függőben lévő tételt nem lehet karanténba tenni: előbb legyen cikke.');
      quarantine = await quarantineLocation(db, rc.client_id);
      const s = await run(db, `INSERT INTO stock (client_id, product_id, location_id, lot, expiry, serial, received_on, status, qty, receipt_line_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'to_quarantine', ?, ?)`, rc.client_id, line.product_id, quarantine.id, line.lot, line.expiry, line.serial, budapestDate(), d.qty, line.id);
      stockId = s.meta.last_row_id;
      await batch(db, [movementStmt(ctx, { clientId: rc.client_id, productId: line.product_id, qty: d.qty, to: quarantine.id, lot: line.lot, expiry: line.expiry,
        reason: 'quarantine', refType: 'receipt', refId: rc.id, note: `Sérült áru átvételkor (${rc.number})` })]);
    }
    const res = await run(db, 'INSERT INTO receipt_issues (receipt_id, line_id, type, qty, description, stock_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
      rc.id, line.id, d.type, d.qty, d.description, stockId, ctx.user.id);
    await attach(ctx, 'receipt_issue', res.meta.last_row_id, photos);
    return { ...(await detail(ctx, rc.id)), quarantine: quarantine ? { stock_id: stockId, location: quarantine.code } : null };
  });

  /* ---------------- Karantén: the goods are there */
  r.post('/api/stock/:id/quarantine', async (ctx) => {
    const db = ctx.env.DB;
    const s = await first(db, 'SELECT s.*, l.code FROM stock s JOIN locations l ON l.id = s.location_id WHERE s.id = ?', idOf(ctx.params.id, 'A készlet'));
    if (!s) throw notFound('A készlet nem található.');
    if (s.status !== 'to_quarantine') throw conflict('Ez a készlet már a karantén helyén van.');
    const { code } = validate(await ctx.body(), { code: { type: 'str', required: true, max: 120 } });
    if (normCode(code).toUpperCase() !== s.code.toUpperCase()) throw await scanError(ctx, { step: 'Karantén', code, message: `Rossz hely. A kiosztott karantén hely: ${s.code}.` });
    await run(db, "UPDATE stock SET status = 'quarantine', updated_at = ? WHERE id = ?", nowIso(), s.id);
    await logScan(ctx, { step: 'Karantén', code, locationId: s.location_id });
    return { ok: true, location: s.code };
  });

  /* ---------------- ÁT8-ÁT9: close */
  r.post('/api/receipts/:id/close', async (ctx) => {
    const db = ctx.env.DB;
    const rc = await loadReceipt(ctx, idOf(ctx.params.id, 'Az átvétel'));
    open(rc);
    const body = await ctx.body();
    const full = await detail(ctx, rc.id);
    if (!full.lines.length) throw conflict('Üres átvétel nem zárható le.');
    const problems = closeProblems(full.checks);
    if (problems.length) throw conflict(problems.join(' '));
    const waiting = full.issues.filter((i) => i.quarantine_status === 'to_quarantine');
    if (waiting.length) throw conflict(`A sérült árut előbb vidd a karantén helyre és szkenneld be: ${waiting.map((i) => i.quarantine_location).join(', ')}.`);
    const withProtocol = full.issues.length > 0;
    let warehouseSig = null;
    let driverSig = null;
    const refused = !!body.driver_refused;
    if (withProtocol) {
      warehouseSig = dataUrlBytes(body.warehouse_signature);
      if (!warehouseSig) throw badRequest('A jegyzőkönyvet a raktárosnak alá kell írnia.', { warehouse_signature: 'Aláírás kell.' });
      driverSig = refused ? null : dataUrlBytes(body.driver_signature);
      if (!driverSig && !refused) throw badRequest('Kell a sofőr aláírása, vagy jelöld, hogy megtagadta.', { driver_signature: 'Aláírás kell.' });
    }
    const rl = await rules(db);
    const now = new Date();
    let protocol = { number: null, id: null, status: 'none', wsig: null, dsig: null };
    if (withProtocol) {
      const company = (await first(db, "SELECT value FROM settings WHERE key = 'company'")) || { value: '{}' };
      protocol.number = await nextNumber(db, 'JK', 4);
      protocol.wsig = await storeFile(ctx, { clientId: rc.client_id, kind: 'signature', filename: `${protocol.number}-raktaros.jpg`, contentType: 'image/jpeg', body: warehouseSig });
      if (driverSig) protocol.dsig = await storeFile(ctx, { clientId: rc.client_id, kind: 'signature', filename: `${protocol.number}-sofor.jpg`, contentType: 'image/jpeg', body: driverSig });
      const photoBytes = async (docId) => {
        const doc = await first(db, 'SELECT r2_key FROM documents WHERE id = ?', docId);
        const obj = doc && await ctx.env.FILES.get(doc.r2_key);
        return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
      };
      const issues = [];
      for (const i of full.issues) {
        issues.push({
          sku: i.sku || 'Függőben', name: i.name || '', type: ISSUE_TYPES[i.type], qty: i.qty, description: i.description,
          photos: (await Promise.all(i.photos.map(photoBytes))).filter(Boolean),
        });
      }
      const { protocolPdf } = await import('../lib/protocol.js');
      const pdf = protocolPdf({
        company: JSON.parse(company.value).name, number: protocol.number, receipt: rc, client: { name: rc.client_name, code: rc.client_code },
        receiver: ctx.user.name, issues, warehouseSignature: warehouseSig, driverSignature: driverSig, driverRefused: refused, at: now,
      });
      protocol.id = await storeFile(ctx, { clientId: rc.client_id, kind: 'protocol', filename: `${protocol.number}.pdf`, contentType: 'application/pdf', body: pdf });
      protocol.status = refused ? 'refused' : 'signed';
    }
    const deadline = new Date(Date.parse(rc.created_at) + rl.putaway_hours * 3600 * 1000).toISOString();
    const zone = await first(db, "SELECT id FROM locations WHERE kind = 'putaway' AND active = 1 ORDER BY seq, code LIMIT 1");
    const receivedOn = budapestDate(new Date(rc.created_at));
    const statements = [
      stmt(db, `UPDATE receipts SET status = 'closed', closed_by = ?, closed_at = ?, protocol_number = ?, protocol_status = ?, protocol_id = ?,
        warehouse_signature_id = ?, driver_signature_id = ? WHERE id = ? AND status <> 'closed'`,
      ctx.user.id, nowIso(), protocol.number, protocol.status, protocol.id, protocol.wsig, protocol.dsig, rc.id),
    ];
    // BT1: one Betárolás for the receipt, its items the lines received
    const received = full.lines.filter((x) => x.status === 'received');
    const bt = received.length ? await putawayDoc(db, { clientId: rc.client_id, sourceType: 'receipt', sourceId: rc.id }) : null;
    if (bt) statements.push(...bt.stmts);
    for (const l of received) {
      statements.push(stmt(db, `INSERT INTO putaway_items (number, putaway_id, client_id, product_id, unit_type, qty, lot, expiry, serial, source_type, source_id, received_on, deadline_at)
        VALUES (?, (SELECT id FROM putaways WHERE number = ?), ?, ?, ?, ?, ?, ?, ?, 'receipt', ?, ?, ?)`, bt.number, bt.number, rc.client_id, l.product_id, l.unit_type, l.qty, l.lot, l.expiry, l.serial, l.id, receivedOn, deadline));
      statements.push(inboundStmt(ctx, rc, l)); // ÁT4: the fee per unit chosen at receiving
      statements.push(movementStmt(ctx, { clientId: rc.client_id, productId: l.product_id, qty: l.qty, to: zone ? zone.id : null, lot: l.lot, expiry: l.expiry, reason: 'receipt', refType: 'receipt', refId: rc.id,
        note: `${rc.number}: ${l.qty} ${UNIT_TYPES[l.unit_type].toLowerCase()}, betárolásra vár` }));
    }
    await batch(db, statements);
    for (const pid of new Set(full.lines.filter((x) => x.status === 'received').map((x) => x.product_id))) await weightTodo(ctx, pid);

    // ÁT9: the notice to the client, with the protocol and the photos
    const unit = (l) => `${l.qty} ${UNIT_TYPES[l.unit_type].toLowerCase()}`;
    const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    const body2 = `<p>Tisztelt ${esc(rc.client_name)}!</p><p>A(z) ${esc(rc.delivery_note)} szállítólevélen érkezett árut átvettük (${esc(rc.number)}).</p>
      <table border="1" cellpadding="4" cellspacing="0"><tr><th>Cikk</th><th>Mennyiség</th><th>LOT</th><th>Lejárat</th></tr>
      ${full.lines.map((l) => `<tr><td>${esc(l.sku ? `${l.sku} ${l.name}` : `Függőben: ${l.pending_text}`)}</td><td>${esc(unit(l))}</td><td>${esc(l.lot)}</td><td>${esc(l.expiry)}</td></tr>`).join('')}</table>
      ${full.issues.length ? `<p><b>Eltérések</b> (jegyzőkönyv: ${esc(protocol.number)}):</p><ul>${full.issues.map((i) => `<li>${esc(i.sku || 'Függőben')}: ${esc(ISSUE_TYPES[i.type])}, ${i.qty} db. ${esc(i.description)}</li>`).join('')}</ul>` : '<p>Eltérés nem volt.</p>'}`;
    await queueEmail(ctx, {
      clientId: rc.client_id, subject: `Átvételi értesítő: ${rc.number}${protocol.number ? `, jegyzőkönyv ${protocol.number}` : ''}`, body: body2,
      attachments: [...(protocol.id ? [protocol.id] : []), ...full.issues.flatMap((i) => i.photos)], refType: 'receipt', refId: rc.id, kind: 'receipt_notice',
    });
    await audit(ctx, { module: 'receiving', action: 'close', entity: 'receipt', entityId: rc.id, summary: `${rc.number} lezárva${protocol.number ? `, jegyzőkönyv: ${protocol.number}` : ''}` });
    return detail(ctx, rc.id);
  });

  /* ---------------- archive: a receipt started by mistake, nothing received on it */
  // It cannot be closed (no items), so it would stay on the open lists: closed as Archivált, with
  // its number kept among the closed ones. No notice, no putaway, nothing billed.
  r.post('/api/receipts/:id/archive', async (ctx) => {
    const rc = await loadReceipt(ctx, idOf(ctx.params.id, 'Az átvétel'));
    open(rc);
    const at = nowIso();
    const res = await run(ctx.env.DB, `UPDATE receipts SET status = 'closed', closed_at = ?, closed_by = ?, archived_at = ?, archived_by = ?
      WHERE id = ? AND status <> 'closed' AND NOT EXISTS (SELECT 1 FROM receipt_lines WHERE receipt_id = receipts.id)
        AND NOT EXISTS (SELECT 1 FROM receipt_issues WHERE receipt_id = receipts.id)`, at, ctx.user.id, at, ctx.user.id, rc.id);
    if (!res.meta.changes) throw conflict(`A(z) ${rc.number} átvételen van tétel: csak tétel nélküli átvétel archiválható.`);
    await audit(ctx, { module: 'receiving', action: 'archive', entity: 'receipt', entityId: rc.id, summary: `${rc.number} archiválva (tétel nélkül): ${rc.client_name}, ${rc.delivery_note}` });
    return detail(ctx, rc.id);
  }, { roles: LEADS });

  /* ---------------- a pending line gets its article */
  r.post('/api/receipt-lines/:id/resolve', async (ctx) => {
    const db = ctx.env.DB;
    const line = await first(db, 'SELECT l.*, r.client_id, r.status AS receipt_status, r.number, r.created_at AS receipt_created FROM receipt_lines l JOIN receipts r ON r.id = l.receipt_id WHERE l.id = ?', idOf(ctx.params.id, 'A tétel'));
    if (!line) throw notFound('A tétel nem található.');
    if (line.status !== 'pending') throw conflict('Ez a tétel nincs függőben.');
    const { product_id: productId } = validate(await ctx.body(), { product_id: { type: 'id', required: true } });
    const p = await first(db, 'SELECT id, client_id, sku FROM products WHERE id = ?', productId);
    if (!p || p.client_id !== line.client_id) throw badRequest('Ennek az ügyfélnek a cikkét válaszd.', { product_id: 'Másik ügyfél cikke.' });
    const statements = [stmt(db, "UPDATE receipt_lines SET product_id = ?, status = 'received' WHERE id = ?", p.id, line.id)];
    if (line.receipt_status === 'closed') {
      const rl = await rules(db);
      // the receipt's Betárolás gets the item (reopened if it was stored already)
      const bt = await putawayDoc(db, { clientId: line.client_id, sourceType: 'receipt', sourceId: line.receipt_id });
      statements.push(...bt.stmts);
      statements.push(stmt(db, `INSERT INTO putaway_items (number, putaway_id, client_id, product_id, unit_type, qty, lot, expiry, serial, source_type, source_id, received_on, deadline_at)
        VALUES (?, (SELECT id FROM putaways WHERE number = ?), ?, ?, ?, ?, ?, ?, ?, 'receipt', ?, ?, ?)`, bt.number, bt.number, line.client_id, p.id, line.unit_type, line.qty, line.lot, line.expiry, line.serial, line.id,
      budapestDate(new Date(line.receipt_created)), new Date(Date.now() + rl.putaway_hours * 3600 * 1000).toISOString()));
      statements.push(inboundStmt(ctx, { id: line.receipt_id, client_id: line.client_id, number: line.number }, line));
    }
    statements.push(stmt(db, "UPDATE todos SET status = 'closed', decision = ?, decided_by = ?, decided_at = ? WHERE ref_type = 'receipt_line' AND ref_id = ? AND status = 'open'",
      `Felvett cikk: ${p.sku}`, ctx.user.id, nowIso(), line.id));
    await batch(db, statements);
    if (line.receipt_status === 'closed') await weightTodo(ctx, p.id);
    await audit(ctx, { module: 'receiving', action: 'resolve', entity: 'receipt_line', entityId: line.id, summary: `${line.number}: függő tétel → ${p.sku}` });
    return { ok: true };
  }, { roles: LEADS });
}
