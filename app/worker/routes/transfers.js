// Áttár (docs/specifikacio.md 6., ÁTT3-ÁTT7) and Szabad áttárolás (7., SZ1-SZ5). The pick face is
// not replenished any more (no ÁTT1-ÁTT2, the pick face is a storage place like the others and
// orders are picked from where the stock is): no new tasks are made; the tasks still open from
// before can be worked to the end.
//
//   GET  /api/transfers?status=                  the tasks: open and in progress first, urgent first
//   GET  /api/transfers/:id                      one task
//   POST /api/transfers/:id/start                ÁTT3: the operator takes it ("Folyamatban")
//   POST /api/transfers/:id/source   { code }    ÁTT4: the source location scanned
//   POST /api/transfers/:id/product  { code }    ÁTT4: the article's EAN or the unit label
//   POST /api/transfers/:id/move     { qty, target, short, confirm }   ÁTT5-ÁTT7: onto the pick face; short: the source
//                                                had less (to Teendők, another source for the rest)
//   POST /api/transfers/:id/reset                a task left half done back to "Nyitott" (shift lead)
//
//   POST /api/free-transfer/source   { code }    SZ2: what is on the location
//   POST /api/free-transfer/move     { source, code | product_id, qty, target }   SZ2-SZ5 (a unit label moves the whole unit)
//
// Target rules (SZ3, ÁTT7): an article without EAN only to its own or an empty pick face; quarantine
// stock only to a quarantine location and nothing else there; stock under picking does not move.

import { all, first, run } from '../lib/db.js';
import { HttpError, badRequest, conflict, forbidden, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { LEADS, STAFF } from '../lib/perm.js';
import { locationByCode, logScan, normCode, openTodo, otherClientMessage, otherClientOn, productByCode, scanError } from '../lib/wms.js';
import { movableRows, moveRows, replenishSource } from '../lib/stockmove.js';
import { nowIso } from '../lib/time.js';

const STORAGE = ['pallet', 'shelf', 'pickface'];
const needConfirm = (message) => Object.assign(new HttpError(409, message, 'needs_confirm'), { fields: { target: message } });

const TASK_SQL = `SELECT t.*, p.sku, p.name, p.photo_id, lf.code AS from_code, lt.code AS to_code, u.name AS user_name, o.number AS order_number,
    EXISTS (SELECT 1 FROM barcodes b WHERE b.product_id = t.product_id) AS has_barcode
  FROM transfer_tasks t JOIN products p ON p.id = t.product_id LEFT JOIN locations lf ON lf.id = t.from_location_id
  JOIN locations lt ON lt.id = t.to_location_id LEFT JOIN users u ON u.id = t.user_id LEFT JOIN orders o ON o.id = t.order_id`;

async function taskOf(ctx, id) {
  const t = await first(ctx.env.DB, `${TASK_SQL} WHERE t.id = ?`, Number(id));
  if (!t) throw notFound('Az áttár feladat nem található.');
  return { ...t, has_barcode: !!t.has_barcode, urgent: !!t.urgent, remaining: t.qty - t.moved_qty };
}
const working = (ctx, t) => {
  if (t.status !== 'in_progress') throw conflict(t.status === 'open' ? 'Előbb nyisd meg a feladatot.' : 'Ez a feladat már lezárult.');
  if (t.user_id !== ctx.user.id && !LEADS.includes(ctx.user.role_key)) throw forbidden('Ez a feladat egy másik raktárosé.');
};

// SZ3 / ÁTT7: may these pieces go to this location?
async function targetProblem(db, loc, { product, quarantine, hasBarcode, unit, clientId }) {
  if (!loc) return 'Ismeretlen hely.';
  if (clientId && await otherClientOn(db, loc.id, clientId)) return otherClientMessage(loc.code);
  if (quarantine) return loc.kind === 'quarantine' ? '' : 'Karantén készlet csak karantén helyre kerülhet.';
  if (loc.kind === 'quarantine') return 'Karantén helyre csak karantén készlet kerülhet.';
  if (unit) {
    if (!['pallet', 'shelf'].includes(loc.kind)) return 'Egységet raklaphelyre vagy polcra tehetsz.';
    if (loc.kind === 'pallet' && await first(db, 'SELECT id FROM stock WHERE location_id = ? AND qty > 0 LIMIT 1', loc.id)) return `A(z) ${loc.code} raklaphely foglalt.`;
    return '';
  }
  if (!STORAGE.includes(loc.kind)) return `A(z) ${loc.code} nem tárolóhely.`;
  if (loc.product_id && loc.product_id !== product.id) return `A(z) ${loc.code} egy másik cikk saját kispolca.`;
  if (!hasBarcode) {
    if (loc.kind !== 'pickface') return 'EAN nélküli cikk csak kispolcra kerülhet.';
    if (await first(db, 'SELECT id FROM stock WHERE location_id = ? AND product_id <> ? AND qty > 0 LIMIT 1', loc.id, product.id)) return `EAN nélküli cikk csak üres vagy saját kispolcra kerülhet; a(z) ${loc.code} helyen más cikk van.`;
  }
  return '';
}

export function register(r) {
  /* ---------------- ÁTT3 */
  r.get('/api/transfers', async (ctx) => {
    const status = ctx.query.get('status') || 'active';
    const where = status === 'active' ? "t.status IN ('open', 'in_progress')" : status === 'all' ? '1 = 1' : 't.status = ?';
    const items = await all(ctx.env.DB, `${TASK_SQL} WHERE ${where} ORDER BY t.status IN ('done', 'short'), t.urgent DESC, t.id LIMIT 1000`,
      ...(['active', 'all'].includes(status) ? [] : [status]));
    return { items: items.map((t) => ({ ...t, has_barcode: !!t.has_barcode, urgent: !!t.urgent, remaining: t.qty - t.moved_qty })) };
  }, { roles: STAFF });

  r.get('/api/transfers/:id', (ctx) => taskOf(ctx, ctx.params.id), { roles: STAFF });

  r.post('/api/transfers/:id/start', async (ctx) => {
    const t = await taskOf(ctx, ctx.params.id);
    if (t.status === 'in_progress' && t.user_id === ctx.user.id) return t;
    if (t.status !== 'open') throw conflict(t.status === 'in_progress' ? `Ezt a feladatot ${t.user_name} végzi.` : 'Ez a feladat már lezárult.');
    const res = await run(ctx.env.DB, "UPDATE transfer_tasks SET status = 'in_progress', user_id = ?, started_at = ? WHERE id = ? AND status = 'open'", ctx.user.id, nowIso(), t.id);
    if (!res.meta.changes) throw conflict('Közben valaki más elvitte ezt a feladatot.');
    return taskOf(ctx, t.id);
  }, { roles: STAFF });

  r.post('/api/transfers/:id/reset', async (ctx) => {
    const t = await taskOf(ctx, ctx.params.id);
    if (t.status !== 'in_progress') throw conflict('Csak folyamatban lévő feladat állítható vissza.');
    await run(ctx.env.DB, "UPDATE transfer_tasks SET status = 'open', user_id = NULL WHERE id = ?", t.id);
    await audit(ctx, { module: 'transfers', action: 'reset', entity: 'transfer_task', entityId: t.id, summary: `${t.number} visszaállítva nyitottra (${t.user_name})` });
    return taskOf(ctx, t.id);
  }, { roles: LEADS });

  /* ---------------- ÁTT4 */
  r.post('/api/transfers/:id/source', async (ctx) => {
    const t = await taskOf(ctx, ctx.params.id);
    working(ctx, t);
    const { code } = validate(await ctx.body(), { code: { type: 'str', required: true, max: 60 } });
    if (normCode(code).toUpperCase() !== String(t.from_code).toUpperCase()) throw await scanError(ctx, { step: 'ÁTT4', code, message: `Rossz hely. Menj ide: ${t.from_code}.` });
    await logScan(ctx, { step: 'ÁTT4', code, locationId: t.from_location_id, message: t.number });
    return { ok: true, identified: !t.has_barcode };
  }, { roles: STAFF });

  r.post('/api/transfers/:id/product', async (ctx) => {
    const db = ctx.env.DB;
    const t = await taskOf(ctx, ctx.params.id);
    working(ctx, t);
    const { code } = validate(await ctx.body(), { code: { type: 'str', required: true, max: 120 } });
    const unit = await first(db, `SELECT u.id FROM units u JOIN stock s ON s.unit_id = u.id WHERE u.code = ? COLLATE NOCASE AND u.location_id = ? AND s.product_id = ? LIMIT 1`,
      normCode(code), t.from_location_id, t.product_id);
    if (!unit) {
      const client = await first(db, 'SELECT client_id FROM products WHERE id = ?', t.product_id);
      const p = await productByCode(db, client.client_id, code);
      if (!p || p.id !== t.product_id) throw await scanError(ctx, { step: 'ÁTT4', code, locationId: t.from_location_id, message: p ? `Rossz termék: ez a(z) ${p.sku}, a(z) ${t.sku} kell.` : 'Ismeretlen kód.' });
    }
    await logScan(ctx, { step: 'ÁTT4', code, locationId: t.from_location_id, message: t.number });
    return { ok: true };
  }, { roles: STAFF });

  /* ---------------- ÁTT5-ÁTT7 */
  r.post('/api/transfers/:id/move', async (ctx) => {
    const db = ctx.env.DB;
    const t = await taskOf(ctx, ctx.params.id);
    working(ctx, t);
    const d = validate(await ctx.body(), {
      qty: { type: 'int', min: 0, max: t.remaining, required: true },
      target: { type: 'str', max: 60, default: '' },
      short: { type: 'bool', default: false },
      confirm: { type: 'bool', default: false },
    });
    const rows = await movableRows(db, t.from_location_id, t.product_id, { status: 'available' });
    const there = rows.reduce((a, s) => a + s.movable, 0);
    if (d.qty > there) throw badRequest(`A rendszer szerint a(z) ${t.from_code} helyen csak ${there} db mozgatható.`, { qty: `Legfeljebb ${there}.` });
    let moved = 0;
    if (d.qty > 0) {
      const loc = await locationByCode(db, d.target);
      const product = { id: t.product_id };
      const problem = await targetProblem(db, loc, { product, hasBarcode: t.has_barcode, clientId: rows[0] && rows[0].client_id });
      if (problem) throw await scanError(ctx, { step: 'ÁTT7', code: d.target || '-', message: problem });
      if (loc.kind !== 'pickface') throw await scanError(ctx, { step: 'ÁTT7', code: d.target, locationId: loc.id, message: 'Az utántöltés kispolcra megy.' });
      if (loc.id !== t.to_location_id) {
        if (!t.has_barcode) throw await scanError(ctx, { step: 'ÁTT7', code: d.target, locationId: loc.id, message: `EAN nélküli cikk csak a saját kispolcára kerülhet: ${t.to_code}.` });
        if (!d.confirm) throw needConfirm(`Nem a javasolt kispolc (${t.to_code}). Biztosan a(z) ${loc.code} helyre teszed?`);
      }
      moved = await moveRows(ctx, rows, d.qty, loc, { reason: 'replenish', refType: 'transfer_task', refId: t.id, note: t.number });
      if (!t.has_barcode && !loc.product_id) await run(db, 'UPDATE locations SET product_id = ? WHERE id = ?', t.product_id, loc.id);
      await logScan(ctx, { step: 'ÁTT7', code: d.target, locationId: loc.id, message: `${t.number}: ${moved} db` });
    }
    const left = t.remaining - moved;
    let next = null;
    if (left > 0 && d.short) {
      // ÁTT6: the source had less: it goes to Teendők, the rest from another source
      await openTodo(ctx, { kind: 'location_short', title: `Hiányos hely: ${t.from_code} (${t.sku})`, refType: 'location', refId: t.from_location_id,
        details: { text: `Utántöltéskor (${t.number}) ${t.remaining} db helyett ${moved} db volt itt. Ellenőrizd a hely készletét.` } });
      next = await replenishSource(db, t.product_id, t.from_location_id);
    }
    const done = left <= 0 || (d.short && !next);
    await run(db, `UPDATE transfer_tasks SET moved_qty = moved_qty + ?, from_location_id = ?, qty = ?, status = ?, done_at = ? WHERE id = ?`,
      moved, next ? next.location_id : t.from_location_id, next ? t.moved_qty + moved + Math.min(left, next.movable) : t.qty,
      done ? (left > 0 ? 'short' : 'done') : 'in_progress', done ? nowIso() : null, t.id);
    return { ...(await taskOf(ctx, t.id)), next: next ? next.code : null };
  }, { roles: STAFF });

  /* ---------------- SZ1-SZ5 */
  const mayFree = (ctx) => { if (!ctx.user.free_transfer) throw forbidden('Szabad áttároláshoz külön jog kell (Beállítások > Felhasználók).'); };

  r.post('/api/free-transfer/source', async (ctx) => {
    mayFree(ctx);
    const db = ctx.env.DB;
    const { code } = validate(await ctx.body(), { code: { type: 'str', required: true, max: 60 } });
    const loc = await locationByCode(db, code);
    if (!loc) throw await scanError(ctx, { step: 'SZ2', code, message: 'Ismeretlen hely.' });
    const stock = await all(db, `SELECT s.id, s.product_id, s.qty, s.status, s.lot, s.expiry, s.unit_id, u.code AS unit, p.sku, p.name, p.photo_id,
        EXISTS (SELECT 1 FROM barcodes b WHERE b.product_id = p.id) AS has_barcode, (SELECT GROUP_CONCAT(code, ' ') FROM barcodes WHERE product_id = p.id) AS codes,
        (SELECT COALESCE(SUM(r.qty), 0) FROM reservations r JOIN order_lines l ON l.id = r.order_line_id JOIN orders o ON o.id = l.order_id WHERE r.stock_id = s.id AND o.status = 'picking') AS picking
      FROM stock s JOIN products p ON p.id = s.product_id LEFT JOIN units u ON u.id = s.unit_id WHERE s.location_id = ? AND s.qty > 0 ORDER BY p.sku`, loc.id);
    await logScan(ctx, { step: 'SZ2', code, locationId: loc.id });
    return { location: { id: loc.id, code: loc.code, kind: loc.kind }, stock: stock.map((s) => ({ ...s, has_barcode: !!s.has_barcode })) };
  }, { roles: STAFF });

  r.post('/api/free-transfer/move', async (ctx) => {
    mayFree(ctx);
    const db = ctx.env.DB;
    const d = validate(await ctx.body(), {
      source: { type: 'str', required: true, max: 60 },
      code: { type: 'str', max: 120, default: '' },
      product_id: { type: 'id', nullable: true },
      qty: { type: 'int', min: 1, max: 1000000, nullable: true },
      target: { type: 'str', required: true, max: 60 },
    });
    const src = await locationByCode(db, d.source);
    if (!src) throw badRequest('Ismeretlen forráshely.');
    const target = await locationByCode(db, d.target);
    if (target && target.id === src.id) throw await scanError(ctx, { step: 'SZ3', code: d.target, message: 'A célhely ugyanaz, mint a forrás.' });
    // a unit label moves the whole unit
    const unit = d.code ? await first(db, 'SELECT * FROM units WHERE code = ? COLLATE NOCASE AND location_id = ?', normCode(d.code), src.id) : null;
    let product = null;
    let rows;
    let qty;
    if (unit) {
      rows = await all(db, "SELECT s.* FROM stock s WHERE s.unit_id = ? AND s.qty > 0 AND s.status IN ('available', 'quarantine')", unit.id);
      for (const s of rows) {
        const held = (await first(db, `SELECT COALESCE(SUM(r.qty), 0) AS n FROM reservations r JOIN order_lines l ON l.id = r.order_line_id JOIN orders o ON o.id = l.order_id
          WHERE r.stock_id = ? AND o.status = 'picking'`, s.id)).n;
        if (held) throw await scanError(ctx, { step: 'SZ2', code: d.code, locationId: src.id, message: 'Az egységből éppen kiszednek: most nem mozgatható.' });
        s.movable = s.qty;
      }
      if (!rows.length) throw badRequest('Az egység üres.');
      const problem = await targetProblem(db, target, { unit: true, quarantine: rows.some((s) => s.status === 'quarantine'), clientId: rows[0].client_id });
      if (problem) throw await scanError(ctx, { step: 'SZ3', code: d.target, locationId: target ? target.id : null, message: problem });
      qty = rows.reduce((a, s) => a + s.qty, 0);
    } else {
      if (d.code) {
        const cands = await all(db, `SELECT DISTINCT p.* FROM stock s JOIN products p ON p.id = s.product_id JOIN barcodes b ON b.product_id = p.id
          WHERE s.location_id = ? AND s.qty > 0 AND b.code = ?`, src.id, normCode(d.code));
        product = cands[0] || null;
        if (!product) throw await scanError(ctx, { step: 'SZ2', code: d.code, locationId: src.id, message: 'Ez a termék nincs ezen a helyen.' });
      } else if (d.product_id) {
        product = await first(db, 'SELECT * FROM products WHERE id = ?', d.product_id);
        if (!product || await first(db, 'SELECT id FROM barcodes WHERE product_id = ? LIMIT 1', product.id)) throw badRequest('A terméket szkenneld be (EAN).');
      } else throw badRequest('Szkenneld a terméket vagy az egységcímkét.', { code: 'Kötelező.' });
      if (!d.qty) throw badRequest('Add meg a mennyiséget.', { qty: 'Kötelező.' });
      rows = await movableRows(db, src.id, product.id);
      const statuses = [...new Set(rows.map((s) => s.status))];
      if (statuses.length > 1) rows = rows.filter((s) => s.status === 'available');
      const there = rows.reduce((a, s) => a + s.movable, 0);
      if (d.qty > there) throw badRequest(`A helyen ${there} db mozgatható (ami kiszedés alatt áll, nem mozgatható).`, { qty: `Legfeljebb ${there}.` });
      const hasBarcode = !!(await first(db, 'SELECT id FROM barcodes WHERE product_id = ? LIMIT 1', product.id));
      const problem = await targetProblem(db, target, { product, hasBarcode, quarantine: rows[0] && rows[0].status === 'quarantine', clientId: product.client_id });
      if (problem) throw await scanError(ctx, { step: 'SZ3', code: d.target, locationId: target ? target.id : null, message: problem });
      if (!hasBarcode && target.kind === 'pickface' && !target.product_id) await run(db, 'UPDATE locations SET product_id = ? WHERE id = ?', product.id, target.id);
      qty = d.qty;
    }
    const moved = await moveRows(ctx, rows, qty, target, { reason: 'transfer', refType: unit ? 'unit' : 'location', refId: unit ? unit.id : src.id, note: `Szabad áttárolás: ${src.code} → ${target.code}`, keepUnit: !!unit });
    if (unit) await run(db, 'UPDATE units SET location_id = ? WHERE id = ?', target.id, unit.id);
    await logScan(ctx, { step: 'SZ5', code: d.target, locationId: target.id, message: `${unit ? unit.code : product.sku} ${moved} db ${src.code} → ${target.code}` });
    return { ok: true, moved, from: src.code, to: target.code, unit: unit ? unit.code : null };
  }, { roles: STAFF });
}
