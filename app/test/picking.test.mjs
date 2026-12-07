// Kiszedés (KS1-KS5): a round of several orders in walking order, a tote per order, location then
// article (or unit label) then quantity into the right tote, wrong scans stop, a shortage moves the
// rest to another location and puts the location on the shift lead's list, the totes go to packing.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';

let srv;
let lead;
let op;
let op2;
const ids = {};
before(async () => {
  srv = await startServer();
  await srv.admin();
  await srv.seedBasics();
  lead = await srv.userWithRole('shift_lead', 'lead@example.com');
  op = await srv.userWithRole('operator', 'op@example.com');
  op2 = await srv.userWithRole('operator', 'op2@example.com');
  const c = { customer_name: 'Vevő', zip: '1111', city: 'Budapest', address: 'Fő utca 1.', carrier: 'gls' };
  const make = async (key, client, lines) => { ids[key] = (await lead.post('/api/orders', { client_id: client, ...c, lines })).data.id; };
  await make('o1', 102, [{ product_id: 1102, qty: 3 }]);
  await make('o2', 101, [{ product_id: 1001, qty: 2 }, { product_id: 1003, qty: 5 }]);
  await make('o3', 101, [{ product_id: 1001, qty: 8 }]);
});
after(async () => { await srv.stop(); });

const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const stockAt = async (code) => (await srv.query('SELECT p.sku, s.qty FROM stock s JOIN products p ON p.id = s.product_id JOIN locations l ON l.id = s.location_id WHERE l.code = ? AND s.qty > 0 ORDER BY p.sku', code));
let task;

test('KS1: a round of the waiting orders, items in walking order', async () => {
  assert.equal(ok(await op.get('/api/picking')).waiting, 3);
  const queue = ok(await lead.get('/api/picking')).queue;
  assert.deepEqual(queue.map((o) => [o.id, o.status, o.lines, o.pieces, o.task_id]), [
    [ids.o1, 'pickable', 1, 3, null], [ids.o2, 'pickable', 2, 7, null], [ids.o3, 'pickable', 1, 8, null],
  ], 'komissiók: the queue in the order KS1 takes it');
  assert.deepEqual(ok(await op.get('/api/picking')).queue, [], 'for the shift lead');
  task = ok(await op.post('/api/picking'));
  const picking = ok(await lead.get('/api/picking')).queue;
  assert.ok(picking.length === 3 && picking.every((o) => o.status === 'picking' && o.task_number === task.number && o.picker && o.picked === 0), 'being picked: the round and the operator');
  assert.match(task.number, /^K-\d{4}-\d{5}$/);
  assert.equal(task.orders.length, 3);
  assert.deepEqual(task.items.map((i) => [i.location, i.sku, i.qty, i.order_id]), [
    ['P-01-01', 'KB-1001', 4, ids.o3],
    ['A-01-01', 'KB-1001', 2, ids.o2], ['A-01-01', 'KB-1001', 4, ids.o3],
    ['A-01-02', 'KB-1003', 5, ids.o2],
    ['A-01-03', 'KG-2002', 3, ids.o1],
  ], 'FEFO reservations, by location sequence');
  assert.deepEqual((await srv.query(`SELECT DISTINCT status FROM orders WHERE id IN (${Object.values(ids).join(',')})`)), [{ status: 'picking' }]);
  assert.equal(ok(await op.post('/api/picking')).id, task.id, 'the same round again, not a new one');
  assert.equal((await op2.post('/api/picking')).status, 409, 'nothing left for another operator');
  assert.equal((await op2.post(`/api/picking/${task.id}/tote`, { order_id: ids.o1, code: 'T-001' })).status, 403, 'another operator\'s round');
});

test('KS5: one empty tote per order', async () => {
  const item = task.items[0];
  assert.equal((await op.post(`/api/picking/${task.id}/items/${item.id}/pick`, { qty: 4, tote: 'T-003' })).status, 409, 'no tote yet');
  assert.equal((await op.post(`/api/picking/${task.id}/tote`, { order_id: ids.o1, code: 'B-01-01' })).status, 400, 'not a tote');
  ok(await op.post(`/api/picking/${task.id}/tote`, { order_id: ids.o1, code: 't-001' }));
  assert.equal((await op.post(`/api/picking/${task.id}/tote`, { order_id: ids.o2, code: 'T-001' })).status, 400, 'taken by another order');
  ok(await op.post(`/api/picking/${task.id}/tote`, { order_id: ids.o2, code: 'T-002' }));
  task = ok(await op.post(`/api/picking/${task.id}/tote`, { order_id: ids.o3, code: 'T-003' }));
  assert.deepEqual(task.totes_missing, []);
});

test('KS2: location, article, quantity into the order\'s tote; wrong scans stop', async () => {
  const item = task.next;
  assert.equal(item.location, 'P-01-01');
  const base = `/api/picking/${task.id}/items/${item.id}`;
  assert.equal((await op.post(`${base}/location`, { code: 'P-01-02' })).status, 400);
  assert.deepEqual(ok(await op.post(`${base}/location`, { code: 'P-01-01' })), { ok: true, identified: false });
  assert.equal((await op.post(`${base}/product`, { code: '5990000010039' })).status, 400, 'another article');
  ok(await op.post(`${base}/product`, { code: '5990000010015' }));
  assert.equal((await op.post(`${base}/pick`, { qty: 4, tote: 'T-002' })).status, 400, 'another order\'s tote');
  assert.equal((await op.post(`${base}/pick`, { qty: 5, tote: 'T-003' })).status, 400, 'more than asked');
  task = ok(await op.post(`${base}/pick`, { qty: 4, tote: 'T-003' }));
  assert.deepEqual(await stockAt('P-01-01'), [{ sku: 'KB-1001', qty: 36 }]);
  assert.deepEqual(await stockAt('T-003'), [{ sku: 'KB-1001', qty: 4 }]);
  const mv = await srv.query("SELECT qty, reason FROM movements WHERE reason = 'pick'");
  assert.deepEqual(mv, [{ qty: 4, reason: 'pick' }]);
  const bad = await srv.query("SELECT COUNT(*) AS n FROM scans WHERE step IN ('KS2', 'KS5') AND ok = 0");
  assert.ok(bad[0].n >= 4, 'wrong scans logged');
});

test('Rekeszek: the order in each tote, what is picked and what is still missing', async () => {
  assert.equal((await op.get('/api/totes')).status, 403, 'for the shift lead');
  const list = ok(await lead.get('/api/totes')).items;
  const by = Object.fromEntries(list.map((t) => [t.code, t]));
  assert.deepEqual(['T-001', 'T-002', 'T-003'].map((c) => [by[c].state, by[c].order_id, by[c].picked, by[c].ordered, by[c].missing]), [
    ['picking', ids.o1, 0, 3, 3], ['picking', ids.o2, 0, 7, 7], ['picking', ids.o3, 4, 8, 4],
  ]);
  const t3 = ok(await lead.get(`/api/totes/${by['T-003'].id}`));
  assert.equal(t3.task_number, task.number);
  assert.deepEqual(t3.lines.map((l) => [l.sku, l.qty, l.picked_qty, l.missing, l.open_from, l.state]), [['KB-1001', 8, 4, 4, 'A-01-01 (4 db)', 'open']]);
  assert.deepEqual(t3.goods.map((g) => [g.sku, g.qty]), [['KB-1001', 4]]);
  assert.deepEqual(t3.before, []);
  assert.equal((await lead.get('/api/totes/999999')).status, 404);

  // new totes: R-001..R-003, an existing code is skipped
  assert.equal((await op.post('/api/totes', { prefix: 'r-', from: 1, to: 3 })).status, 403);
  assert.deepEqual(ok(await lead.post('/api/totes', { prefix: 'r-', from: 1, to: 3 })), { created: 3, skipped: [] });
  assert.deepEqual(ok(await lead.post('/api/totes', { prefix: 'R-', from: 3, to: 4 })), { created: 1, skipped: ['R-003'] });
  assert.equal((await lead.post('/api/totes', { prefix: 'R-', from: 5, to: 4 })).status, 400);
  const fresh = ok(await lead.get('/api/totes')).items.filter((t) => t.code.startsWith('R-'));
  assert.deepEqual(fresh.map((t) => [t.code, t.state]), [['R-001', 'free'], ['R-002', 'free'], ['R-003', 'free'], ['R-004', 'free']]);
});

test('KS3-KS4: less on the location: another location, the location to Teendők', async () => {
  const pickAll = async (item, qty, tote) => {
    const base = `/api/picking/${task.id}/items/${item.id}`;
    ok(await op.post(`${base}/location`, { code: item.location }));
    ok(await op.post(`${base}/product`, { code: '5990000010015' }));
    return ok(await op.post(`${base}/pick`, { qty, tote }));
  };
  task = await pickAll(task.next, 2, 'T-002');
  const shortItem = task.next;
  assert.deepEqual([shortItem.location, shortItem.qty, shortItem.order_id], ['A-01-01', 4, ids.o3]);
  task = await pickAll(shortItem, 1, 'T-003');
  assert.deepEqual(task.short, { missing: 3, replacement: 'P-01-01' });
  const added = task.items[task.items.length - 1];
  assert.deepEqual([added.location, added.qty, added.status, added.order_id], ['P-01-01', 3, 'open', ids.o3]);
  const todo = await srv.query("SELECT title, status FROM todos WHERE kind = 'location_short'");
  assert.deepEqual(todo, [{ title: 'Hiányos hely: A-01-01 (KB-1001)', status: 'open' }]);

  // a new order is not reserved on the location under review
  const c = { customer_name: 'Más', zip: '1', city: 'B', address: 'C', carrier: 'gls' };
  const o = ok(await lead.post('/api/orders', { client_id: 101, ...c, lines: [{ product_id: 1001, qty: 1 }] }));
  assert.deepEqual(o.lines[0].reservations.map((x) => x.location), ['P-01-01']);
});

test('without EAN the location identifies the article; KS5 the totes to the packing station', async () => {
  let n = 0;
  while (task.next) {
    const it = task.next;
    const base = `/api/picking/${task.id}/items/${it.id}`;
    const loc = ok(await op.post(`${base}/location`, { code: it.location }));
    if (!loc.identified) ok(await op.post(`${base}/product`, { code: { 'KB-1001': '5990000010015', 'KB-1003': '5990000010039', 'KG-2002': '5990000020021' }[it.sku] }));
    const tote = task.orders.find((o) => o.order_id === it.order_id).tote;
    task = ok(await op.post(`${base}/pick`, { qty: it.qty, tote }));
    n++;
  }
  assert.equal(n, 3);
  assert.equal(task.done, true);
  assert.equal((await op.post(`/api/picking/${task.id}/finish`, { code: 'T-001' })).status, 400, 'not a packing station');
  task = ok(await op.post(`/api/picking/${task.id}/finish`, { code: 'CSOMAGOLO-1' }));
  assert.equal(task.status, 'done');
  const orders = await srv.query(`SELECT id, status FROM orders WHERE id IN (${ids.o1}, ${ids.o2}, ${ids.o3}) ORDER BY id`);
  assert.deepEqual(orders.map((o) => o.status), ['picked', 'picked', 'picked']);
  const lines = await srv.query(`SELECT qty, picked_qty FROM order_lines WHERE order_id = ${ids.o3}`);
  assert.deepEqual(lines, [{ qty: 8, picked_qty: 8 }]);
  assert.equal((await srv.query(`SELECT COUNT(*) AS n FROM reservations r JOIN order_lines l ON l.id = r.order_line_id WHERE l.order_id IN (${ids.o1}, ${ids.o2}, ${ids.o3})`))[0].n, 0);

  // an article without EAN: the dedicated pick face identifies it
  const c = { customer_name: 'X', zip: '1', city: 'B', address: 'C', carrier: 'gls' };
  ok(await lead.post('/api/orders', { client_id: 102, ...c, lines: [{ product_id: 1103, qty: 2 }] }));
  const t2 = ok(await op.post('/api/picking'));
  const it = t2.items.find((i) => i.sku === 'KG-2003');
  assert.deepEqual(ok(await op.post(`/api/picking/${t2.id}/items/${it.id}/location`, { code: 'A-01-04' })), { ok: true, identified: true });
  const rounds = ok(await lead.get('/api/picking')).rounds;
  assert.deepEqual(rounds.map((r) => r.status), ['picking', 'done']);
});
