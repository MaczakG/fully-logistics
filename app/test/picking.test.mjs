// Kiszedés (KS1-KS5): the operator sees the orders to pick (customer, numbers, address) and takes
// one; a tote for it; location then article (or unit label) then quantity into the tote in walking
// order, wrong scans stop, a shortage moves the rest to another location and puts the location on
// the shift lead's list, the tote goes to packing. Rekeszek: what each tote holds.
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
const EAN = { 'KB-1001': '5990000010015', 'KB-1003': '5990000010039', 'KG-2002': '5990000020021' };

test('KS1: the orders to pick, only customer, numbers and address; the operator takes one', async () => {
  const d = ok(await op.get('/api/picking'));
  assert.equal(d.waiting, 3);
  assert.deepEqual(d.pickable.map((o) => [o.id, o.customer_name, o.zip, o.city, o.address]), [
    [ids.o1, 'Vevő', '1111', 'Budapest', 'Fő utca 1.'], [ids.o2, 'Vevő', '1111', 'Budapest', 'Fő utca 1.'], [ids.o3, 'Vevő', '1111', 'Budapest', 'Fő utca 1.'],
  ], 'the earliest first');
  assert.deepEqual(Object.keys(d.pickable[0]).sort(), ['address', 'city', 'country', 'customer_name', 'external_number', 'id', 'number', 'tote', 'zip']);
  const queue = ok(await lead.get('/api/picking')).queue;
  assert.deepEqual(queue.map((o) => [o.id, o.status, o.lines, o.pieces, o.task_id]), [
    [ids.o1, 'pickable', 1, 3, null], [ids.o2, 'pickable', 2, 7, null], [ids.o3, 'pickable', 1, 8, null],
  ], 'komissiók: the queue in the order KS1 lists it');
  assert.deepEqual(ok(await op.get('/api/picking')).queue, [], 'for the shift lead');

  task = ok(await op.post('/api/picking', { order_id: ids.o3 }));
  assert.match(task.number, /^K-\d{4}-\d{5}$/);
  assert.deepEqual(task.orders.map((o) => o.order_id), [ids.o3], 'one picking, one order');
  assert.deepEqual(task.items.map((i) => [i.location, i.sku, i.qty]), [['P-01-01', 'KB-1001', 4], ['A-01-01', 'KB-1001', 4]], 'FEFO reservations, by location sequence');
  assert.deepEqual((await srv.query(`SELECT id, status FROM orders WHERE id IN (${Object.values(ids).join(',')}) ORDER BY id`)).map((o) => o.status), ['pickable', 'pickable', 'picking']);
  assert.deepEqual(ok(await op.get('/api/picking')).pickable.map((o) => o.id), [ids.o1, ids.o2], 'taken off the list');
  const picking = ok(await lead.get('/api/picking')).queue.find((o) => o.id === ids.o3);
  assert.deepEqual([picking.status, picking.task_number, picking.picked], ['picking', task.number, 0]);

  assert.equal(ok(await op.post('/api/picking', { order_id: ids.o3 })).id, task.id, 'the same picking again');
  assert.equal(ok(await op.post('/api/picking')).id, task.id, 'the one in progress first');
  assert.equal((await op.post('/api/picking', { order_id: ids.o1 })).status, 409, 'one at a time');
  assert.equal((await op2.post('/api/picking', { order_id: ids.o3 })).status, 409, 'another operator has it');
  assert.equal((await op2.post('/api/picking', { order_id: 999999 })).status, 404);
  assert.equal((await op2.post(`/api/picking/${task.id}/tote`, { order_id: ids.o3, code: 'T-001' })).status, 403, 'another operator\'s picking');
});

test('KS5: an empty tote for the order', async () => {
  const item = task.items[0];
  assert.equal((await op.post(`/api/picking/${task.id}/items/${item.id}/pick`, { qty: 4, tote: 'T-003' })).status, 409, 'no tote yet');
  assert.equal((await op.post(`/api/picking/${task.id}/tote`, { order_id: ids.o3, code: 'B-01-01' })).status, 400, 'not a tote');
  // another operator takes the first in line and its tote
  const t1 = ok(await op2.post('/api/picking'));
  assert.deepEqual(t1.orders.map((o) => o.order_id), [ids.o1]);
  ok(await op2.post(`/api/picking/${t1.id}/tote`, { order_id: ids.o1, code: 't-001' }));
  assert.equal((await op.post(`/api/picking/${task.id}/tote`, { order_id: ids.o3, code: 'T-001' })).status, 400, 'taken by another order');
  task = ok(await op.post(`/api/picking/${task.id}/tote`, { order_id: ids.o3, code: 'T-003' }));
  assert.deepEqual(task.totes_missing, []);
});

test('KS2: location, article, quantity into the tote; wrong scans stop', async () => {
  const item = task.next;
  assert.equal(item.location, 'P-01-01');
  const base = `/api/picking/${task.id}/items/${item.id}`;
  assert.equal((await op.post(`${base}/location`, { code: 'P-01-02' })).status, 400);
  assert.deepEqual(ok(await op.post(`${base}/location`, { code: 'P-01-01' })), { ok: true, identified: false });
  assert.equal((await op.post(`${base}/product`, { code: EAN['KB-1003'] })).status, 400, 'another article');
  ok(await op.post(`${base}/product`, { code: EAN['KB-1001'] }));
  assert.equal((await op.post(`${base}/pick`, { qty: 4, tote: 'T-001' })).status, 400, 'another order\'s tote, when one is scanned');
  assert.equal((await op.post(`${base}/pick`, { qty: 5 })).status, 400, 'more than asked');
  // no tote scan per item: into the order's tote, scanned when the picking started
  task = ok(await op.post(`${base}/pick`, { qty: 4 }));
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
  assert.deepEqual(['T-001', 'T-002', 'T-003'].map((c) => [by[c].state, by[c].order_id, by[c].picked, by[c].ordered, by[c].missing, by[c].worker]), [
    ['picking', ids.o1, 0, 3, 3, 'Teszt operator'], ['free', null, 0, 0, 0, null], ['picking', ids.o3, 4, 8, 4, 'Teszt operator'],
  ], 'the picker works on it');
  const t3 = ok(await lead.get(`/api/totes/${by['T-003'].id}`));
  assert.equal(t3.task_number, task.number);
  assert.deepEqual(t3.lines.map((l) => [l.sku, l.qty, l.picked_qty, l.missing, l.open_from, l.state]), [['KB-1001', 8, 4, 4, 'A-01-01 (4 db)', 'open']]);
  assert.deepEqual(t3.goods.map((g) => [g.sku, g.qty]), [['KB-1001', 4]]);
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
  const shortItem = task.next;
  assert.deepEqual([shortItem.location, shortItem.qty, shortItem.order_id], ['A-01-01', 4, ids.o3]);
  const base = `/api/picking/${task.id}/items/${shortItem.id}`;
  ok(await op.post(`${base}/location`, { code: 'A-01-01' }));
  ok(await op.post(`${base}/product`, { code: EAN['KB-1001'] }));
  task = ok(await op.post(`${base}/pick`, { qty: 1, tote: 'T-003' }));
  assert.deepEqual(task.short, { missing: 3, replacement: 'P-01-01' });
  const added = task.items[task.items.length - 1];
  assert.deepEqual([added.location, added.qty, added.status, added.order_id], ['P-01-01', 3, 'open', ids.o3]);
  const todo = await srv.query("SELECT title, status FROM todos WHERE kind = 'location_short'");
  assert.deepEqual(todo, [{ title: 'Hiányos hely: A-01-01 (KB-1001)', status: 'open' }]);
  const t3 = ok(await lead.get(`/api/totes/${(await srv.query("SELECT id FROM locations WHERE code = 'T-003'"))[0].id}`));
  assert.deepEqual(t3.lines.map((l) => [l.picked_qty, l.missing, l.open_from]), [[5, 3, 'P-01-01 (3 db)']], 'the rest from the other location');

  // a new order is not reserved on the location under review
  const c = { customer_name: 'Más', zip: '1', city: 'B', address: 'C', carrier: 'gls' };
  const o = ok(await lead.post('/api/orders', { client_id: 101, ...c, lines: [{ product_id: 1001, qty: 1 }] }));
  assert.deepEqual(o.lines[0].reservations.map((x) => x.location), ['P-01-01']);
});

test('KS5: the tote to the packing station; then the next order; without EAN the location identifies the article', async () => {
  const it = task.next;
  const base = `/api/picking/${task.id}/items/${it.id}`;
  ok(await op.post(`${base}/location`, { code: it.location }));
  ok(await op.post(`${base}/product`, { code: EAN[it.sku] }));
  task = ok(await op.post(`${base}/pick`, { qty: it.qty, tote: 'T-003' }));
  assert.equal(task.done, true);
  task = ok(await op.post(`/api/picking/${task.id}/finish`, {}), 'KS5: the tote closed, no packing station');
  assert.equal(task.status, 'done');
  assert.equal((await srv.query(`SELECT status FROM orders WHERE id = ${ids.o3}`))[0].status, 'picked');
  assert.deepEqual(await srv.query(`SELECT qty, picked_qty FROM order_lines WHERE order_id = ${ids.o3}`), [{ qty: 8, picked_qty: 8 }]);
  assert.equal((await srv.query(`SELECT COUNT(*) AS n FROM reservations r JOIN order_lines l ON l.id = r.order_line_id WHERE l.order_id = ${ids.o3}`))[0].n, 0);
  const tote = ok(await lead.get('/api/totes')).items.find((t) => t.code === 'T-003');
  assert.deepEqual([tote.state, tote.missing], ['picked', 0], 'waits for packing');

  // the next one: the operator picks again from the list
  const next = ok(await op.post('/api/picking', { order_id: ids.o2 }));
  assert.deepEqual(next.items.map((i) => [i.location, i.sku, i.qty]), [['A-01-01', 'KB-1001', 2], ['A-01-02', 'KB-1003', 5]]);

  // an article without EAN: the dedicated pick face identifies it
  const c = { customer_name: 'X', zip: '1', city: 'B', address: 'C', carrier: 'gls' };
  const x = ok(await lead.post('/api/orders', { client_id: 102, ...c, lines: [{ product_id: 1103, qty: 2 }] }));
  const t2 = ok(await lead.post('/api/picking', { order_id: x.id }));
  const item = t2.items.find((i) => i.sku === 'KG-2003');
  assert.deepEqual(ok(await lead.post(`/api/picking/${t2.id}/items/${item.id}/location`, { code: 'A-01-04' })), { ok: true, identified: true });
  const rounds = ok(await lead.get('/api/picking')).rounds;
  assert.deepEqual(rounds.map((r) => [r.order_number, r.status]).sort(), [
    [next.orders[0].number, 'picking'], [t2.orders[0].number, 'picking'], [task.orders[0].number, 'done'],
    [(await srv.query(`SELECT number FROM orders WHERE id = ${ids.o1}`))[0].number, 'picking'],
  ].sort());
});

test('Kilépés: the order back to the list; a tote scanned stays the order\'s, the rest is picked next time into it', async () => {
  const toteOf = async (code) => ok(await lead.get('/api/totes')).items.find((t) => t.code === code);
  const statusOf = async (id) => (await srv.query('SELECT status FROM orders WHERE id = ?', id))[0].status;
  // no tote yet: as if it was never taken
  const mine = ok(await op.get('/api/picking')).active;
  const o2 = (await srv.query('SELECT number FROM orders WHERE id = ?', ids.o2))[0].number;
  assert.deepEqual([mine.order_number, mine.customer_name], [o2, 'Vevő'], 'the one in progress, on top of the list');
  assert.equal((await op2.post(`/api/picking/${mine.id}/leave`, {})).status, 403, 'another operator\'s picking');
  assert.deepEqual(ok(await op.post(`/api/picking/${mine.id}/leave`, {})), { ok: true, kept: false, tote: null });
  assert.equal(await statusOf(ids.o2), 'pickable');
  assert.deepEqual(await srv.query('SELECT id FROM pick_tasks WHERE id = ?', mine.id), [], 'the picking goes');
  const d = ok(await op.get('/api/picking'));
  assert.equal(d.active, null);
  assert.ok(d.pickable.some((o) => o.id === ids.o2), 'back on the list');
  // op2 left after the tote scan, nothing in it yet: the tote stays the order's
  const t1 = ok(await op2.get('/api/picking')).active;
  assert.deepEqual(ok(await op2.post(`/api/picking/${t1.id}/leave`, {})), { ok: true, kept: false, tote: 'T-001' });
  let held = await toteOf('T-001');
  assert.deepEqual([await statusOf(ids.o1), held.state, held.order_id, held.worker], ['pickable', 'paused', ids.o1, null], 'Kiszedésre vár, nobody on it');
  assert.equal(ok(await op.get('/api/picking')).pickable.find((o) => o.id === ids.o1).tote, 'T-001', 'the list shows its tote');

  // something picked: it stays in the tote, the picking closes with it
  let t = ok(await op.post('/api/picking', { order_id: ids.o2 }));
  t = ok(await op.post(`/api/picking/${t.id}/tote`, { order_id: ids.o2, code: 'T-002' }));
  const it = t.next;
  ok(await op.post(`/api/picking/${t.id}/items/${it.id}/location`, { code: it.location }));
  ok(await op.post(`/api/picking/${t.id}/items/${it.id}/product`, { code: EAN[it.sku] }));
  t = ok(await op.post(`/api/picking/${t.id}/items/${it.id}/pick`, { qty: it.qty }));
  assert.deepEqual(ok(await op.post(`/api/picking/${t.id}/leave`, {})), { ok: true, kept: true, tote: 'T-002' });
  assert.equal(await statusOf(ids.o2), 'pickable', 'not Kiszedés alatt');
  assert.deepEqual(await srv.query('SELECT status FROM pick_tasks WHERE id = ?', t.id), [{ status: 'done' }]);
  assert.equal((await op.post(`/api/picking/${t.id}/leave`, {})).status, 409, 'closed already');
  assert.deepEqual(await stockAt('T-002'), [{ sku: 'KB-1001', qty: 2 }]);
  const tote = await toteOf('T-002');
  assert.deepEqual([tote.state, tote.order_id, tote.picked, tote.missing, tote.worker], ['paused', ids.o2, 2, 5, null], 'nobody works on it');
  const lines = ok(await lead.get(`/api/totes/${tote.id}`)).lines;
  assert.deepEqual(lines.map((l) => [l.sku, l.missing, l.state]), [['KB-1001', 0, 'done'], ['KB-1003', 5, 'open']]);
  // o1 taken again: into its tote without a scan; o2's tote is not free for it
  const other = ok(await op2.post('/api/picking', { order_id: ids.o1 }));
  assert.deepEqual([other.orders[0].tote, other.totes_missing], ['T-001', []]);
  held = await toteOf('T-001');
  assert.deepEqual([held.state, held.worker], ['picking', 'Teszt operator']);
  assert.equal((await op2.post(`/api/picking/${other.id}/tote`, { order_id: ids.o1, code: 'T-002' })).status, 400, 'T-002 is o2\'s');
  assert.deepEqual(ok(await op2.post(`/api/picking/${other.id}/leave`, {})).tote, 'T-001');
  // an empty tote held by a left order is not free for another one either
  const c = { customer_name: 'Y', zip: '1', city: 'B', address: 'C', carrier: 'gls' };
  const y = ok(await lead.post('/api/orders', { client_id: 101, ...c, lines: [{ product_id: 1001, qty: 1 }] }));
  const ty = ok(await op.post('/api/picking', { order_id: y.id }));
  assert.equal((await op.post(`/api/picking/${ty.id}/tote`, { order_id: y.id, code: 'T-001' })).status, 400, 'T-001 is o1\'s');
  assert.deepEqual(ok(await op.post(`/api/picking/${ty.id}/leave`, {})), { ok: true, kept: false, tote: null });

  // anyone goes on with it: the rest only, into the same tote without a scan
  t = ok(await op2.post('/api/picking', { order_id: ids.o2 }));
  assert.deepEqual(t.items.map((i) => [i.sku, i.qty]), [['KB-1003', 5]]);
  assert.deepEqual([t.orders[0].tote, t.totes_missing], ['T-002', []]);
  assert.equal((await toteOf('T-002')).state, 'picking');
});
