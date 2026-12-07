// Kérések: the client's instructions and complaints from the portal (constants REQUEST_KINDS):
// a new address or cash on delivery for an order not sent yet, the order cancelled, a parcel called
// back or delivered again, a damaged or missing item. The shift lead gets a to-do (Ügyfélkérés) and
// answers on the request's page: done or refused, with a word to the client. Done on a new address,
// a new cash on delivery or a cancellation changes the order itself (if it has not left yet).
//
//   GET  /api/requests?status=open|all|<status>&kind=&client_id=&order_id=&q=
//   GET  /api/requests/:id                        with its photos and order
//   POST /api/requests   { kind, order_id | order, text, data, photo_ids }   order: its number or webshop number
//   POST /api/requests/:id/cancel                 the client takes it back while it is open
//   POST /api/requests/:id/close  { status: done | rejected, answer }        the shift lead

import { all, first, nextNumber, run } from '../lib/db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { LEADS, clientScope } from '../lib/perm.js';
import { REQUEST_KINDS } from '../lib/constants.js';
import { closeTodosStmt, openTodo } from '../lib/wms.js';
import { addOrderEvent, cancelOrder } from '../lib/orders.js';
import { nowIso } from '../lib/time.js';

const ROLES = [...LEADS, 'client'];
const NOT_SENT = ['received', 'shortage', 'pickable', 'picking', 'picked', 'packing', 'packed'];
const SENT = ['shipped'];

const SELECT = `SELECT q.*, c.name AS client_name, o.number AS order_number, o.external_number AS order_external, o.status AS order_status,
    o.customer_name AS order_customer, cu.name AS created_by_name, xu.name AS closed_by_name
  FROM requests q JOIN clients c ON c.id = q.client_id LEFT JOIN orders o ON o.id = q.order_id
  LEFT JOIN users cu ON cu.id = q.created_by LEFT JOIN users xu ON xu.id = q.closed_by`;

const out = (row) => {
  let data = {};
  try { data = JSON.parse(row.data); } catch { /* shown empty */ }
  return { ...row, data };
};
const kindLabel = (k) => (REQUEST_KINDS[k] || { label: k }).label;

async function load(ctx, id) {
  const n = Number(id);
  const scope = clientScope(ctx);
  const row = Number.isInteger(n) && n > 0 ? await first(ctx.env.DB, `${SELECT} WHERE q.id = ?${scope ? ' AND q.client_id = ?' : ''}`, n, ...(scope ? [scope] : [])) : null;
  if (!row) throw notFound('A kérés nem található.');
  const photos = await all(ctx.env.DB, "SELECT document_id FROM attachments WHERE entity = 'request' AND entity_id = ? ORDER BY id", row.id);
  return { ...out(row), photos: photos.map((p) => p.document_id) };
}

// What a kind needs, besides the order: the new address, the new amount.
function readData(kind, raw) {
  const d = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  if (kind === 'address') {
    const a = validate(d, {
      customer_name: { type: 'text', max: 200 }, zip: { type: 'text', required: true, max: 20 }, city: { type: 'text', required: true, max: 100 },
      address: { type: 'text', required: true, max: 300 }, phone: { type: 'text', max: 50 },
    });
    return a;
  }
  if (kind === 'cod') return validate(d, { cod_amount: { type: 'num', required: true, min: 0 } });
  return {};
}

async function findOrder(db, clientId, body) {
  if (Number(body.order_id) > 0) return first(db, 'SELECT * FROM orders WHERE id = ? AND client_id = ?', Number(body.order_id), clientId);
  const t = String(body.order || '').trim();
  if (!t) return null;
  return first(db, 'SELECT * FROM orders WHERE client_id = ? AND (number = ? OR external_number = ?) ORDER BY id DESC LIMIT 1', clientId, t, t);
}

export function register(r) {
  r.get('/api/requests', async (ctx) => {
    const where = ['1 = 1'];
    const args = [];
    const scope = clientScope(ctx);
    const client = scope || Number(ctx.query.get('client_id'));
    if (client > 0) { where.push('q.client_id = ?'); args.push(client); }
    const status = ctx.query.get('status') || 'open';
    if (status !== 'all') { where.push('q.status = ?'); args.push(status); }
    const kind = ctx.query.get('kind');
    if (kind) { where.push('q.kind = ?'); args.push(kind); }
    const order = Number(ctx.query.get('order_id'));
    if (order > 0) { where.push('q.order_id = ?'); args.push(order); }
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(q.number LIKE ? OR q.text LIKE ? OR o.number LIKE ? OR o.external_number LIKE ? OR o.customer_name LIKE ?)'); args.push(...Array(5).fill(`%${q}%`)); }
    const rows = await all(ctx.env.DB, `${SELECT} WHERE ${where.join(' AND ')} ORDER BY q.status = 'open' DESC, q.created_at DESC LIMIT 1000`, ...args);
    return { items: rows.map(out) };
  }, { roles: ROLES });

  r.get('/api/requests/:id', (ctx) => load(ctx, ctx.params.id), { roles: ROLES });

  r.post('/api/requests', async (ctx) => {
    const db = ctx.env.DB;
    const body = await ctx.body();
    const d = validate(body, {
      kind: { type: 'enum', values: Object.keys(REQUEST_KINDS), required: true },
      client_id: { type: 'id' },
      text: { type: 'text', max: 4000 },
    });
    const clientId = clientScope(ctx) || d.client_id;
    if (!clientId) throw badRequest('Válassz ügyfelet.', { client_id: 'Válassz ügyfelet.' });
    const def = REQUEST_KINDS[d.kind];
    const order = await findOrder(db, clientId, body);
    if ((body.order || body.order_id) && !order) throw badRequest('Nincs ilyen rendelésed.', { order: 'Nincs ilyen rendelésed (rendelésszám vagy webshop szám).' });
    if (def.order === 'required') {
      if (!order) throw badRequest('Add meg a rendelést.', { order: 'Kötelező.' });
      if (!NOT_SENT.includes(order.status)) throw conflict(`A(z) ${order.number} rendelés már ${order.status === 'cancelled' ? 'törölve' : 'feladva'}: ${def.label.toLowerCase()} már nem lehetséges.`);
    }
    if (def.order === 'shipped') {
      if (!order) throw badRequest('Add meg a rendelést.', { order: 'Kötelező.' });
      if (!SENT.includes(order.status)) throw conflict(`A(z) ${order.number} rendelés még nincs feladva.`);
    }
    if (['cancel', 'damaged', 'missing', 'other', 'return_to_sender', 'redeliver'].includes(d.kind) && !d.text) throw badRequest('Írd le, mit kérsz.', { text: 'Kötelező.' });
    const data = readData(d.kind, body.data);
    const photos = Array.isArray(body.photo_ids) ? body.photo_ids.map(Number) : [];
    for (const doc of photos) {
      if (!(await first(db, `SELECT id FROM documents WHERE id = ? AND kind = 'photo' AND ${clientScope(ctx) ? 'client_id = ?' : '(client_id IS NULL OR client_id = ?)'}`, doc, clientId))) throw badRequest('Ismeretlen fotó.');
    }
    const number = await nextNumber(db, 'KR');
    const res = await run(db, 'INSERT INTO requests (number, client_id, kind, order_id, text, data, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
      number, clientId, d.kind, order ? order.id : null, d.text || '', JSON.stringify(data), ctx.user.id);
    const id = res.meta.last_row_id;
    for (const doc of photos) await run(db, "INSERT INTO attachments (entity, entity_id, document_id) VALUES ('request', ?, ?)", id, doc);
    const client = await first(db, 'SELECT name FROM clients WHERE id = ?', clientId);
    await openTodo(ctx, { kind: 'client_request', clientId, title: `${def.label}: ${client.name}${order ? ` (${order.number})` : ''}`,
      details: { text: d.text || '', number }, refType: 'request', refId: id });
    if (order) await addOrderEvent(ctx, order.id, `Ügyfélkérés: ${def.label} (${number})`);
    await audit(ctx, { module: 'requests', action: 'create', entity: 'request', entityId: id, summary: `${number} ${def.label}${order ? ` (${order.number})` : ''}` });
    return load(ctx, id);
  }, { roles: ROLES });

  r.post('/api/requests/:id/cancel', async (ctx) => {
    const q = await load(ctx, ctx.params.id);
    if (q.status !== 'open') throw conflict('A kérés már le van zárva.');
    await run(ctx.env.DB, "UPDATE requests SET status = 'cancelled', closed_by = ?, closed_at = ? WHERE id = ?", ctx.user.id, nowIso(), q.id);
    await closeTodosStmt(ctx, { kind: 'client_request', refType: 'request', refId: q.id, decision: 'Az ügyfél visszavonta.' }).run();
    if (q.order_id) await addOrderEvent(ctx, q.order_id, `Ügyfélkérés visszavonva (${q.number})`);
    await audit(ctx, { module: 'requests', action: 'cancel', entity: 'request', entityId: q.id, summary: `${q.number} visszavonva` });
    return load(ctx, q.id);
  }, { roles: ROLES });

  r.post('/api/requests/:id/close', async (ctx) => {
    const db = ctx.env.DB;
    if (clientScope(ctx)) throw forbidden();
    const q = await load(ctx, ctx.params.id);
    if (q.status !== 'open') throw conflict('A kérés már le van zárva.');
    const d = validate(await ctx.body(), { status: { type: 'enum', values: ['done', 'rejected'], required: true }, answer: { type: 'text', max: 4000 } });
    if (d.status === 'rejected' && !d.answer) throw badRequest('Írd meg az ügyfélnek, miért nem.', { answer: 'Elutasításnál kötelező.' });
    // done: the order itself changes, while it has not left
    if (d.status === 'done' && q.order_id && ['address', 'cod', 'cancel'].includes(q.kind)) {
      const o = await first(db, 'SELECT id, status FROM orders WHERE id = ?', q.order_id);
      if (!NOT_SENT.includes(o.status)) throw conflict('A rendelés közben elment: utasítsd el, és írd meg, mi a teendő.');
      if (q.kind === 'address') {
        const a = q.data;
        await run(db, `UPDATE orders SET customer_name = CASE WHEN ? <> '' THEN ? ELSE customer_name END, zip = ?, city = ?, address = ?,
          phone = CASE WHEN ? <> '' THEN ? ELSE phone END WHERE id = ?`, a.customer_name || '', a.customer_name || '', a.zip, a.city, a.address, a.phone || '', a.phone || '', o.id);
        await addOrderEvent(ctx, o.id, `Cím módosítva az ügyfél kérésére (${q.number}): ${[a.zip, a.city, a.address].join(' ')}${o.status === 'packed' ? '. A címkét újra kell nyomtatni.' : ''}`);
      } else if (q.kind === 'cod') {
        await run(db, 'UPDATE orders SET cod_amount = ? WHERE id = ?', q.data.cod_amount, o.id);
        await addOrderEvent(ctx, o.id, `Utánvét módosítva az ügyfél kérésére (${q.number}): ${q.data.cod_amount} Ft${o.status === 'packed' ? '. A címkét újra kell nyomtatni.' : ''}`);
      } else {
        await cancelOrder(ctx, o.id, `Az ügyfél kérésére (${q.number})`);
      }
    }
    await run(db, 'UPDATE requests SET status = ?, answer = ?, closed_by = ?, closed_at = ? WHERE id = ?', d.status, d.answer || '', ctx.user.id, nowIso(), q.id);
    await closeTodosStmt(ctx, { kind: 'client_request', refType: 'request', refId: q.id, decision: `${d.status === 'done' ? 'Teljesítve' : 'Elutasítva'}${d.answer ? `: ${d.answer}` : ''}` }).run();
    await audit(ctx, { module: 'requests', action: d.status === 'done' ? 'done' : 'reject', entity: 'request', entityId: q.id,
      summary: `${q.number} ${kindLabel(q.kind)}: ${d.status === 'done' ? 'teljesítve' : 'elutasítva'}` });
    return load(ctx, q.id);
  }, { roles: LEADS });
}
