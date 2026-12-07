// Visszáru (docs/specifikacio.md 3., VR1-VR8) and the client's decision on the portal.
//
//   GET  /api/returns?status=&client_id=&q=            list (client portal: its own)
//   GET  /api/returns/:id                              the return: its order and what was shipped, the lines with photos
//   POST /api/returns/scan        { code }             VR1-VR2: the courier label → the order (a parcel number saved at CS6)
//   POST /api/returns/unmatched   { code, photo_ids }  VR3: no match: photo, the shift lead investigates (Teendők)
//   POST /api/returns/:id/link    { order_number }     VR3 → VR4: the shift lead found the order
//   POST /api/returns/:id/no-order { decision }        VR3: closed without an order, the decision recorded
//   POST /api/returns/:id/lines   { code | product_id, qty, sellable, reason, photo_ids }   VR4-VR7
//   DELETE /api/returns/:id/lines/:lineId              a line recorded by mistake (before it is finished)
//   POST /api/returns/:id/finish                       VR8: the notice to the client; decisions to the portal
//   POST /api/returns/:id/archive                      a return without items (scanned by mistake): closed as Archivált
//   POST /api/return-lines/:id/decide  { choice }      VR7: the client's choice (one of the two buttons)
//   POST /api/return-lines/:id/execute                 the warehouse carried the decision out: out of quarantine
//
// Sellable (VR6): to the putaway list as pieces (BT1). Not sellable (VR7): photo, the least filled
// quarantine location, confirmed by scanning it (POST /api/stock/:id/quarantine).

import { all, batch, first, nextNumber, run, stmt } from '../lib/db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { EVERYONE, LEADS, STAFF, clientScope } from '../lib/perm.js';
import { RETURN_REASONS } from '../lib/constants.js';
import { closeTodosStmt, logScan, movementStmt, normCode, openTodo, productByCode, queueEmail, rules, scanError } from '../lib/wms.js';
import { eventStmt } from '../lib/orders.js';
import { quarantineLocation } from './receiving.js';
import { budapestDate, nowIso } from '../lib/time.js';
import { decisionStmt, returnLineStmt, returnStmt } from '../lib/billing.js';
import { consumeDraft } from './drafts.js';
import { putawayDoc, putawayDoneStmt } from './putaway.js';

const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

async function photosOf(db, entity, ids) {
  if (!ids.length) return new Map();
  const rows = await all(db, `SELECT entity_id, document_id FROM attachments WHERE entity = ? AND entity_id IN (${ids.map(() => '?').join(', ')}) ORDER BY id`, entity, ...ids);
  const m = new Map();
  for (const r of rows) { if (!m.has(r.entity_id)) m.set(r.entity_id, []); m.get(r.entity_id).push(r.document_id); }
  return m;
}

async function attach(db, entity, id, photoIds) {
  for (const doc of photoIds) {
    if (!(await first(db, "SELECT id FROM documents WHERE id = ? AND kind = 'photo'", doc))) throw badRequest('Ismeretlen fotó.');
    await run(db, 'INSERT INTO attachments (entity, entity_id, document_id) VALUES (?, ?, ?)', entity, id, doc);
  }
}

async function loadReturn(ctx, id) {
  const r = await first(ctx.env.DB, `SELECT r.*, c.name AS client_name, c.code AS client_code, o.number AS order_number, o.external_number,
      o.customer_name, u.name AS created_by_name, ua.name AS archived_by_name FROM returns r LEFT JOIN clients c ON c.id = r.client_id
      LEFT JOIN orders o ON o.id = r.order_id LEFT JOIN users u ON u.id = r.created_by LEFT JOIN users ua ON ua.id = r.archived_by WHERE r.id = ?`, Number(id));
  if (!r) throw notFound('A visszáru nem található.');
  const scope = clientScope(ctx);
  if (scope && r.client_id !== scope) throw notFound('A visszáru nem található.');
  return r;
}

async function returnDetail(ctx, id) {
  const db = ctx.env.DB;
  const r = await loadReturn(ctx, id);
  const shipped = r.order_id ? await all(db, `SELECT l.product_id, l.packed_qty AS shipped, p.sku, p.name, p.photo_id FROM order_lines l
    JOIN products p ON p.id = l.product_id WHERE l.order_id = ? ORDER BY l.id`, r.order_id) : [];
  const lines = await all(db, `SELECT rl.*, p.sku, p.name, s.status AS stock_status, l.code AS quarantine_location, ud.name AS decided_by_name
    FROM return_lines rl JOIN products p ON p.id = rl.product_id LEFT JOIN stock s ON s.id = rl.stock_id LEFT JOIN locations l ON l.id = s.location_id
    LEFT JOIN users ud ON ud.id = rl.decided_by WHERE rl.return_id = ? ORDER BY rl.id`, r.id);
  const lp = await photosOf(db, 'return_line', lines.map((l) => l.id));
  const rp = await photosOf(db, 'return', [r.id]);
  return {
    ...r, photos: rp.get(r.id) || [],
    shipped: shipped.map((s) => ({ ...s, returned: lines.filter((l) => l.product_id === s.product_id).reduce((a, l) => a + l.qty, 0) })),
    lines: lines.map((l) => ({ ...l, sellable: !!l.sellable, photos: lp.get(l.id) || [] })),
    putaways: await all(db, "SELECT id, number, status FROM putaways WHERE source_type = 'return' AND source_id = ? ORDER BY id", r.id),
  };
}

const openReturn = (r) => { if (r.status !== 'open') throw conflict(r.status === 'investigating' ? 'A visszárut a műszakvezető vizsgálja: előbb rendeljen hozzá rendelést.' : 'Ez a visszáru már le van zárva.'); };

// The order whose parcel (or return label) has this number (VR2).
const orderByParcel = (db, code) => first(db, `SELECT o.id, o.number, o.client_id FROM packages pk JOIN orders o ON o.id = pk.order_id
  WHERE pk.tracking_number = ? OR pk.return_tracking_number = ? ORDER BY pk.id DESC LIMIT 1`, code, code);

export function register(r) {
  r.get('/api/returns', async (ctx) => {
    const where = ['1 = 1'];
    const args = [];
    const scope = clientScope(ctx);
    // an archived one (no items) was a mistake of the warehouse: not shown to the client
    if (scope) { where.push('r.client_id = ? AND r.archived_at IS NULL'); args.push(scope); }
    const status = ctx.query.get('status');
    // open: still being worked on, or a decision of the client still to be made or carried out
    if (status === 'open') where.push(`(r.status IN ('investigating', 'open') OR (r.status = 'done'
      AND EXISTS (SELECT 1 FROM return_lines WHERE return_id = r.id AND sellable = 0 AND executed_at IS NULL)))`);
    else if (status) { where.push('r.status = ?'); args.push(status); }
    const client = Number(ctx.query.get('client_id'));
    if (client > 0) { where.push('r.client_id = ?'); args.push(client); }
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(r.number LIKE ? OR r.code LIKE ? OR o.number LIKE ? OR o.external_number LIKE ? OR o.customer_name LIKE ?)'); args.push(...Array(5).fill(`%${q}%`)); }
    return {
      items: await all(ctx.env.DB, `SELECT r.id, r.number, r.code, CASE WHEN r.archived_at IS NULL THEN r.status ELSE 'archived' END AS status, r.created_at, r.done_at, c.code AS client_code, c.name AS client_name,
          o.number AS order_number, o.external_number, o.customer_name,
          (SELECT COALESCE(SUM(qty), 0) FROM return_lines WHERE return_id = r.id) AS pieces,
          (SELECT COUNT(*) FROM return_lines WHERE return_id = r.id AND sellable = 0) AS unsellable,
          (SELECT COUNT(*) FROM return_lines WHERE return_id = r.id AND sellable = 0 AND decision IS NULL) AS undecided
        FROM returns r LEFT JOIN clients c ON c.id = r.client_id LEFT JOIN orders o ON o.id = r.order_id
        WHERE ${where.join(' AND ')} ORDER BY r.id DESC LIMIT 1000`, ...args),
    };
  }, { roles: EVERYONE });

  r.get('/api/returns/:id', (ctx) => returnDetail(ctx, ctx.params.id), { roles: EVERYONE });

  /* ---------------- VR1-VR2 */
  r.post('/api/returns/scan', async (ctx) => {
    const db = ctx.env.DB;
    const body = await ctx.body();
    const { code } = validate(body, { code: { type: 'str', required: true, max: 120 } });
    const c = normCode(code);
    const existing = await first(db, "SELECT id, status FROM returns WHERE code = ? AND status IN ('investigating', 'open') ORDER BY id DESC LIMIT 1", c);
    if (existing) { await logScan(ctx, { step: 'VR1', code: c, message: 'Folyamatban lévő visszáru' }); await consumeDraft(ctx, 'return', body.draft_id); return returnDetail(ctx, existing.id); }
    const o = await orderByParcel(db, c);
    if (!o) {
      await logScan(ctx, { step: 'VR2', code: c, ok: false, message: 'Nincs ilyen csomagszám' });
      return { unmatched: true, code: c };
    }
    const number = await nextNumber(db, 'VR');
    const res = await run(db, "INSERT INTO returns (number, code, order_id, client_id, status, created_by) VALUES (?, ?, ?, ?, 'open', ?)", number, c, o.id, o.client_id, ctx.user.id);
    await batch(db, [eventStmt(ctx, o.id, `Visszáru érkezett: ${number} (csomagszám: ${c}).`),
      returnStmt(ctx, { id: res.meta.last_row_id, client_id: o.client_id, number })]); // VR1: the return fee
    await logScan(ctx, { step: 'VR2', code: c, message: `${number}: ${o.number}` });
    await consumeDraft(ctx, 'return', body.draft_id); // a finalized draft: it has its number now
    return returnDetail(ctx, res.meta.last_row_id);
  }, { roles: STAFF });

  /* ---------------- VR3 */
  r.post('/api/returns/unmatched', async (ctx) => {
    const db = ctx.env.DB;
    const body = await ctx.body();
    const { code } = validate(body, { code: { type: 'str', required: true, max: 120 } });
    const photos = Array.isArray(body.photo_ids) ? body.photo_ids : [];
    if (!photos.length) throw badRequest('Fényképezd le a csomagot.', { photo_ids: 'Fotó kötelező.' });
    const number = await nextNumber(db, 'VR');
    const res = await run(db, "INSERT INTO returns (number, code, status, created_by) VALUES (?, ?, 'investigating', ?)", number, normCode(code), ctx.user.id);
    const id = res.meta.last_row_id;
    await attach(db, 'return', id, photos);
    await consumeDraft(ctx, 'return', body.draft_id);
    await openTodo(ctx, { kind: 'return_unmatched', title: `Kivizsgálandó visszáru: ${number} (${normCode(code)})`, refType: 'return', refId: id,
      details: { text: 'A csomagszám egyik rendeléshez sem tartozik. Keresd meg a rendelést (pl. a csomagban lévő lap alapján), és rendeld hozzá; ha nincs meg, zárd le a döntéseddel.' } });
    return returnDetail(ctx, id);
  }, { roles: STAFF });

  r.post('/api/returns/:id/link', async (ctx) => {
    const db = ctx.env.DB;
    const rt = await loadReturn(ctx, ctx.params.id);
    if (rt.status !== 'investigating') throw conflict('Ez a visszáru nincs kivizsgálás alatt.');
    const { order_number: num } = validate(await ctx.body(), { order_number: { type: 'str', required: true, max: 80 } });
    const o = await first(db, "SELECT id, number, client_id FROM orders WHERE (number = ? OR external_number = ?) AND status = 'shipped' ORDER BY id DESC LIMIT 1", num.trim(), num.trim());
    if (!o) throw badRequest('Nincs ilyen feladott rendelés.', { order_number: 'Nem található.' });
    await batch(db, [
      stmt(db, "UPDATE returns SET order_id = ?, client_id = ?, status = 'open' WHERE id = ?", o.id, o.client_id, rt.id),
      returnStmt(ctx, { id: rt.id, client_id: o.client_id, number: rt.number }), // VR1, once the client is known
      closeTodosStmt(ctx, { kind: 'return_unmatched', refType: 'return', refId: rt.id, decision: `Rendelés: ${o.number}` }),
      eventStmt(ctx, o.id, `Visszáru érkezett: ${rt.number} (kivizsgálás után hozzárendelve).`),
    ]);
    await audit(ctx, { module: 'returns', action: 'link', entity: 'return', entityId: rt.id, summary: `${rt.number} → ${o.number}` });
    return returnDetail(ctx, rt.id);
  }, { roles: LEADS });

  r.post('/api/returns/:id/no-order', async (ctx) => {
    const db = ctx.env.DB;
    const rt = await loadReturn(ctx, ctx.params.id);
    if (rt.status !== 'investigating') throw conflict('Ez a visszáru nincs kivizsgálás alatt.');
    const { decision } = validate(await ctx.body(), { decision: { type: 'text', required: true, max: 2000 } });
    await batch(db, [
      stmt(db, "UPDATE returns SET status = 'closed', done_at = ? WHERE id = ?", nowIso(), rt.id),
      closeTodosStmt(ctx, { kind: 'return_unmatched', refType: 'return', refId: rt.id, decision }),
    ]);
    await audit(ctx, { module: 'returns', action: 'close', entity: 'return', entityId: rt.id, summary: `${rt.number} lezárva rendelés nélkül: ${decision}` });
    return returnDetail(ctx, rt.id);
  }, { roles: LEADS });

  // archive: a return scanned by mistake, nothing recorded on it (open, or still investigated: its
  // to-do for the shift lead is closed too). Closed as Archivált, its number kept among the closed.
  r.post('/api/returns/:id/archive', async (ctx) => {
    const db = ctx.env.DB;
    const rt = await loadReturn(ctx, ctx.params.id);
    if (!['investigating', 'open'].includes(rt.status)) throw conflict('Ez a visszáru már le van zárva.');
    const lines = (await first(db, 'SELECT COUNT(*) AS n FROM return_lines WHERE return_id = ?', rt.id)).n;
    if (lines) throw conflict(`A(z) ${rt.number} visszárun van tétel: csak tétel nélküli visszáru archiválható.`);
    const at = nowIso();
    const [res] = await batch(db, [
      stmt(db, `UPDATE returns SET status = 'closed', done_at = ?, archived_at = ?, archived_by = ?
        WHERE id = ? AND status IN ('investigating', 'open') AND NOT EXISTS (SELECT 1 FROM return_lines WHERE return_id = returns.id)`, at, at, ctx.user.id, rt.id),
      closeTodosStmt(ctx, { kind: 'return_unmatched', refType: 'return', refId: rt.id, decision: 'Archiválva (tétel nélkül)' }),
    ]);
    if (!res.meta.changes) throw conflict('Közben megváltozott: nézd meg újra a visszárut.');
    await audit(ctx, { module: 'returns', action: 'archive', entity: 'return', entityId: rt.id, summary: `${rt.number} archiválva (tétel nélkül): ${rt.code}` });
    return returnDetail(ctx, rt.id);
  }, { roles: LEADS });

  /* ---------------- VR4-VR7 */
  r.post('/api/returns/:id/lines', async (ctx) => {
    const db = ctx.env.DB;
    const rt = await loadReturn(ctx, ctx.params.id);
    openReturn(rt);
    const body = await ctx.body();
    const d = validate(body, {
      code: { type: 'str', max: 120, default: '' },
      product_id: { type: 'id', nullable: true },
      qty: { type: 'int', min: 1, max: 100000, required: true },
      sellable: { type: 'bool', required: true },
      reason: { type: 'enum', values: Object.keys(RETURN_REASONS), nullable: true },
    });
    let product;
    if (d.code) {
      product = await productByCode(db, rt.client_id, d.code);
      if (!product) throw await scanError(ctx, { step: 'VR4', code: d.code, message: 'Ismeretlen kód ennél az ügyfélnél. Keresd meg név alapján.' });
      await logScan(ctx, { step: 'VR4', code: d.code, message: rt.number });
    } else if (d.product_id) {
      product = await first(db, 'SELECT * FROM products WHERE id = ? AND client_id = ?', d.product_id, rt.client_id);
      if (!product) throw badRequest('Ennek az ügyfélnek a cikkét válaszd.');
    } else throw badRequest('Szkenneld a terméket, vagy válaszd ki a listából.', { code: 'Kötelező.' });
    const photos = Array.isArray(body.photo_ids) ? body.photo_ids : [];
    if (!d.sellable && !photos.length) throw badRequest('Nem értékesíthető árunál a fotó kötelező.', { photo_ids: 'Fotó kötelező.' });
    if (!d.sellable && !d.reason) throw badRequest('Add meg, miért nem értékesíthető.', { reason: 'Kötelező.' });

    // VR4: what the order had and what came back so far
    const warnings = [];
    const line = await first(db, 'SELECT packed_qty FROM order_lines WHERE order_id = ? AND product_id = ?', rt.order_id, product.id);
    const before = (await first(db, 'SELECT COALESCE(SUM(qty), 0) AS n FROM return_lines r JOIN returns x ON x.id = r.return_id WHERE x.order_id = ? AND r.product_id = ?', rt.order_id, product.id)).n;
    if (!line) warnings.push(`${product.sku} nem szerepelt a(z) ${rt.order_number} rendelésben.`);
    else if (before + d.qty > line.packed_qty) warnings.push(`Több ${product.sku} jött vissza (${before + d.qty} db), mint amennyit kiszállítottunk (${line.packed_qty} db).`);
    // as shipped: the LOT and expiry of the ship movement of the order
    const shippedAs = await first(db, "SELECT lot, expiry FROM movements WHERE reason = 'ship' AND ref_type = 'order' AND ref_id = ? AND product_id = ? ORDER BY id LIMIT 1", rt.order_id, product.id) || { lot: '', expiry: '' };

    const res = await run(db, 'INSERT INTO return_lines (return_id, product_id, qty, sellable, reason, lot, expiry) VALUES (?, ?, ?, ?, ?, ?, ?)',
      rt.id, product.id, d.qty, d.sellable ? 1 : 0, d.reason ? RETURN_REASONS[d.reason] : '', shippedAs.lot, shippedAs.expiry);
    const lineId = res.meta.last_row_id;
    await batch(db, [returnLineStmt(ctx, rt, lineId)]); // VR4: the fee per line
    await attach(db, 'return_line', lineId, photos);
    let quarantine = null;
    if (d.sellable) {
      // VR6: to the putaway list, as pieces (BT1)
      // one Betárolás for the return: made with its first sellable line, reopened by a later one
      const rl = await rules(db);
      const bt = await putawayDoc(db, { clientId: rt.client_id, sourceType: 'return', sourceId: rt.id });
      await batch(db, [...bt.stmts, stmt(db, `INSERT INTO putaway_items (number, putaway_id, client_id, product_id, unit_type, qty, lot, expiry, source_type, source_id, received_on, deadline_at)
        VALUES (?, (SELECT id FROM putaways WHERE number = ?), ?, ?, 'piece', ?, ?, ?, 'return', ?, ?, ?)`, bt.number, bt.number, rt.client_id, product.id, d.qty, shippedAs.lot, shippedAs.expiry, lineId, budapestDate(),
      new Date(Date.now() + rl.putaway_hours * 3600 * 1000).toISOString())]);
    } else {
      // VR7: the assigned quarantine location; confirmed when the operator scans it there
      quarantine = await quarantineLocation(db, rt.client_id);
      const s = await run(db, `INSERT INTO stock (client_id, product_id, location_id, lot, expiry, received_on, status, qty) VALUES (?, ?, ?, ?, ?, ?, 'to_quarantine', ?)`,
        rt.client_id, product.id, quarantine.id, shippedAs.lot, shippedAs.expiry, budapestDate(), d.qty);
      await batch(db, [
        stmt(db, 'UPDATE return_lines SET stock_id = ? WHERE id = ?', s.meta.last_row_id, lineId),
        movementStmt(ctx, { clientId: rt.client_id, productId: product.id, qty: d.qty, to: quarantine.id, lot: shippedAs.lot, expiry: shippedAs.expiry, reason: 'return', refType: 'return', refId: rt.id,
          note: `${rt.number}: nem értékesíthető (${RETURN_REASONS[d.reason]})` }),
      ]);
      quarantine = { stock_id: s.meta.last_row_id, location: quarantine.code };
    }
    return { ...(await returnDetail(ctx, rt.id)), warnings, quarantine };
  }, { roles: STAFF });

  r.delete('/api/returns/:id/lines/:lineId', async (ctx) => {
    const db = ctx.env.DB;
    const rt = await loadReturn(ctx, ctx.params.id);
    openReturn(rt);
    const l = await first(db, 'SELECT * FROM return_lines WHERE id = ? AND return_id = ?', Number(ctx.params.lineId), rt.id);
    if (!l) throw notFound('A tétel nem található.');
    const item = await first(db, "SELECT * FROM putaway_items WHERE source_type = 'return' AND source_id = ?", l.id);
    if (item && item.done_qty) throw conflict('Ezt a tételt már elkezdték betárolni.');
    const st = l.stock_id ? await first(db, 'SELECT status FROM stock WHERE id = ?', l.stock_id) : null;
    if (st && st.status !== 'to_quarantine') throw conflict('Ez a tétel már a karantén helyen van: a műszakvezető rendezheti.');
    await batch(db, [
      item ? stmt(db, 'DELETE FROM putaway_items WHERE id = ?', item.id) : null,
      // its Betárolás goes when it has no item left, else it may be all stored now
      item ? stmt(db, 'DELETE FROM putaways WHERE id = ? AND NOT EXISTS (SELECT 1 FROM putaway_items WHERE putaway_id = ?)', item.putaway_id, item.putaway_id) : null,
      item ? putawayDoneStmt(db, item.putaway_id) : null,
      l.stock_id ? stmt(db, 'UPDATE return_lines SET stock_id = NULL WHERE id = ?', l.id) : null,
      l.stock_id ? stmt(db, 'DELETE FROM stock WHERE id = ?', l.stock_id) : null,
      stmt(db, "DELETE FROM attachments WHERE entity = 'return_line' AND entity_id = ?", l.id),
      stmt(db, 'DELETE FROM return_lines WHERE id = ?', l.id),
    ]);
    return returnDetail(ctx, rt.id);
  }, { roles: STAFF });

  /* ---------------- VR8 */
  r.post('/api/returns/:id/finish', async (ctx) => {
    const db = ctx.env.DB;
    const rt = await returnDetail(ctx, ctx.params.id);
    openReturn(rt);
    if (!rt.lines.length) throw conflict('Még nincs rögzített tétel.');
    const waiting = rt.lines.filter((l) => l.stock_status === 'to_quarantine');
    if (waiting.length) throw conflict(`Előbb vidd a nem értékesíthető árut a karantén helyre, és szkenneld be: ${[...new Set(waiting.map((l) => l.quarantine_location))].join(', ')}.`);
    const rl = await rules(db);
    await batch(db, [
      stmt(db, "UPDATE returns SET status = 'done', done_at = ?, notified_at = ? WHERE id = ?", nowIso(), nowIso(), rt.id),
      eventStmt(ctx, rt.order_id, `Visszáru feldolgozva: ${rt.number}, ${rt.lines.reduce((a, l) => a + l.qty, 0)} db.`),
    ]);
    const unsellable = rt.lines.filter((l) => !l.sellable);
    for (const l of unsellable) {
      await openTodo(ctx, { audience: 'client', kind: 'return_decision', clientId: rt.client_id, title: `Visszáru: ${l.sku} ${l.name}, ${l.qty} db (${l.reason})`, refType: 'return_line', refId: l.id,
        details: { text: `${rt.number}, rendelés: ${rt.external_number || rt.order_number}. Nem értékesíthető (${l.reason}). Mi legyen vele?`, photos: l.photos, choices: rl.return_choices } });
    }
    const portal = `${new URL(ctx.req.url).origin}/#/teendok`;
    await queueEmail(ctx, {
      clientId: rt.client_id, refType: 'return', refId: rt.id, attachments: rt.lines.flatMap((l) => l.photos), kind: 'return_notice',
      subject: `Visszáru értesítő: ${rt.external_number || rt.order_number} (${rt.number})`,
      body: `<p>Tisztelt ${esc(rt.client_name)}!</p><p>A(z) ${esc(rt.external_number || rt.order_number)} rendelés visszárujét (${esc(rt.customer_name)}) feldolgoztuk:</p>
        <table border="1" cellpadding="4" cellspacing="0"><tr><th>Cikk</th><th>Mennyiség</th><th>Állapot</th></tr>
        ${rt.lines.map((l) => `<tr><td>${esc(`${l.sku} ${l.name}`)}</td><td>${l.qty} db</td><td>${l.sellable ? 'Újra értékesíthető, visszakerül a készletbe' : `Nem értékesíthető (${esc(l.reason)}), karanténban`}</td></tr>`).join('')}</table>
        ${unsellable.length ? `<p><b>Döntés kell</b> a nem értékesíthető tételekről: <a href="${esc(portal)}">ügyfélportál, Teendők</a>.</p>` : ''}`,
    });
    await audit(ctx, { module: 'returns', action: 'finish', entity: 'return', entityId: rt.id, summary: `${rt.number} feldolgozva` });
    return returnDetail(ctx, rt.id);
  }, { roles: STAFF });

  /* ---------------- VR7: the client decides, the warehouse carries it out */
  r.post('/api/return-lines/:id/decide', async (ctx) => {
    const db = ctx.env.DB;
    const l = await first(db, 'SELECT rl.*, r.client_id, r.number, r.id AS rid, p.sku FROM return_lines rl JOIN returns r ON r.id = rl.return_id JOIN products p ON p.id = rl.product_id WHERE rl.id = ?', Number(ctx.params.id));
    if (!l) throw notFound('A tétel nem található.');
    const role = ctx.user.role_key;
    if (role === 'client' ? l.client_id !== ctx.user.client_id : !LEADS.includes(role)) throw forbidden();
    if (l.sellable) throw conflict('Erről a tételről nem kell dönteni.');
    if (l.decision) throw conflict(`Már döntöttek: ${l.decision}.`);
    const rl = await rules(db);
    const { choice } = validate(await ctx.body(), { choice: { type: 'enum', values: rl.return_choices, required: true } });
    const q = await first(db, 'SELECT l.code FROM stock s JOIN locations l ON l.id = s.location_id WHERE s.id = ?', l.stock_id);
    await batch(db, [
      stmt(db, 'UPDATE return_lines SET decision = ?, decided_by = ?, decided_at = ? WHERE id = ?', choice, ctx.user.id, nowIso(), l.id),
      closeTodosStmt(ctx, { kind: 'return_decision', refType: 'return_line', refId: l.id, decision: choice }),
    ]);
    await openTodo(ctx, { kind: 'return_action', clientId: l.client_id, title: `Végrehajtás: ${choice} · ${l.sku} ${l.qty} db (${l.number})`, refType: 'return_line', refId: l.id,
      details: { text: `Az ügyfél döntése: ${choice}. Az áru a karantén helyen van${q ? `: ${q.code}` : ''}. Ha megtörtént, jelöld végrehajtottnak a visszárunál.` } });
    await audit(ctx, { module: 'returns', action: 'decide', entity: 'return_line', entityId: l.id, summary: `${l.number} ${l.sku}: ${choice}` });
    return { ok: true, decision: choice };
  }, { roles: EVERYONE });

  r.post('/api/return-lines/:id/execute', async (ctx) => {
    const db = ctx.env.DB;
    const l = await first(db, 'SELECT rl.*, r.client_id, r.number, r.id AS rid FROM return_lines rl JOIN returns r ON r.id = rl.return_id WHERE rl.id = ?', Number(ctx.params.id));
    if (!l) throw notFound('A tétel nem található.');
    if (!l.decision) throw conflict('Az ügyfél még nem döntött.');
    if (l.executed_at) throw conflict('Már végrehajtották.');
    const s = l.stock_id ? await first(db, 'SELECT * FROM stock WHERE id = ?', l.stock_id) : null;
    await batch(db, [
      stmt(db, 'UPDATE return_lines SET executed_by = ?, executed_at = ? WHERE id = ?', ctx.user.id, nowIso(), l.id),
      decisionStmt(ctx, l), // VR7: the client's decision carried out
      s && s.qty > 0 ? stmt(db, 'UPDATE stock SET qty = 0, updated_at = ? WHERE id = ?', nowIso(), s.id) : null,
      s && s.qty > 0 ? movementStmt(ctx, { clientId: l.client_id, productId: l.product_id, qty: s.qty, from: s.location_id, lot: s.lot, expiry: s.expiry, reason: 'return', refType: 'return', refId: l.rid,
        note: `${l.number}: ${l.decision}` }) : null,
      closeTodosStmt(ctx, { kind: 'return_action', refType: 'return_line', refId: l.id, decision: `Végrehajtva: ${l.decision}` }),
    ]);
    await audit(ctx, { module: 'returns', action: 'execute', entity: 'return_line', entityId: l.id, summary: `${l.number}: ${l.decision} végrehajtva` });
    return { ok: true };
  }, { roles: LEADS });
}
