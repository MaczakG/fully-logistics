// Áttár and Szabad áttárolás. The pick face is a storage place and is not replenished: picking
// below the old minimum makes no task, orders are reserved strictly FEFO / FIFO from any place
// (pick face, shelf, pallet place). A transfer task still open from before is worked to the end by
// one operator (source, article, quantity, pick face; another pick face needs a confirmation), a
// short source goes to Teendők and the rest comes from another one. Free transfer only with the
// right, its target rules, a unit moves whole, reservations follow the stock, stock under picking
// does not move.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';

let srv;
let lead;
let op;
let op2;
let free;
before(async () => {
  srv = await startServer();
  await srv.admin();
  await srv.seedBasics();
  lead = await srv.userWithRole('shift_lead', 'lead@example.com');
  op = await srv.userWithRole('operator', 'op@example.com');
  op2 = await srv.userWithRole('operator', 'op2@example.com');
  free = await srv.userWithRole('operator', 'free@example.com', 'jelszo-12345', { free_transfer: true });
  await srv.sql(`INSERT INTO locations (id, code, zone, kind, seq) VALUES (34, 'A-01-05', 'A', 'pickface', 34), (35, 'A-01-06', 'A', 'pickface', 35),
    (13, 'P-03-01', 'P', 'pallet', 13), (14, 'P-03-02', 'P', 'pallet', 14)`);
});
after(async () => { await srv.stop(); });

const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const customer = { customer_name: 'Vevő', zip: '1111', city: 'Budapest', address: 'Fő utca 1.', carrier: 'gls' };
const qtyAt = async (code, sku) => (await srv.query(`SELECT COALESCE(SUM(s.qty), 0) AS n FROM stock s JOIN locations l ON l.id = s.location_id
  JOIN products p ON p.id = s.product_id WHERE l.code = ? AND p.sku = ?`, code, sku))[0].n;
const tasks = async () => ok(await op.get('/api/transfers')).items;

test('no replenishment: picking a pick face below its old minimum makes no task', async () => {
  const o = ok(await lead.post('/api/orders', { client_id: 101, ...customer, lines: [{ product_id: 1001, qty: 3 }] }));
  assert.deepEqual(o.lines[0].reservations.map((r) => r.location), ['A-01-01'], 'FEFO: the lot on the pick face expires first');
  const t = ok(await op.post('/api/picking'));
  ok(await op.post(`/api/picking/${t.id}/tote`, { order_id: o.id, code: 'T-001' }));
  const it = ok(await op.get(`/api/picking/${t.id}`)).next;
  ok(await op.post(`/api/picking/${t.id}/items/${it.id}/location`, { code: 'A-01-01' }));
  ok(await op.post(`/api/picking/${t.id}/items/${it.id}/product`, { code: '5990000010015' }));
  ok(await op.post(`/api/picking/${t.id}/items/${it.id}/pick`, { qty: 3, tote: 'T-001' }));
  assert.equal(await qtyAt('A-01-01', 'KB-1001'), 3, 'below the old minimum of 4');
  assert.deepEqual(await tasks(), [], 'the pick face is not refilled');
});

test('orders are reserved FEFO / FIFO from any place; a free transfer takes the reservation along', async () => {
  // FEFO: the 3 left on the pick face expire first, the rest straight from the pallet place, no task
  const o = ok(await lead.post('/api/orders', { client_id: 101, ...customer, lines: [{ product_id: 1001, qty: 20 }] }));
  assert.equal(o.status, 'pickable');
  assert.deepEqual(o.lines[0].reservations.map((r) => [r.location, r.qty]).sort(), [['A-01-01', 3], ['P-01-01', 17]]);
  // FIFO (no expiry tracking): an older pallet before a newer pick face
  await srv.sql(`INSERT INTO locations (id, code, zone, kind, seq) VALUES (38, 'A-02-01', 'A', 'pickface', 38), (15, 'P-04-01', 'P', 'pallet', 15);
    INSERT INTO stock (client_id, product_id, location_id, received_on, status, qty) VALUES (102, 1101, 38, '2026-10-20', 'available', 5), (102, 1101, 15, '2026-09-15', 'available', 10)`);
  const f = ok(await lead.post('/api/orders', { client_id: 102, ...customer, lines: [{ product_id: 1101, qty: 12 }] }));
  assert.deepEqual(f.lines[0].reservations.map((r) => [r.location, r.qty]).sort(), [['A-02-01', 2], ['P-04-01', 10]]);
  assert.deepEqual(await tasks(), []);

  // a free transfer of most of the pallet: the reservation follows the pieces that moved
  assert.equal((await op.post('/api/free-transfer/move', { source: 'P-04-01', code: '5990000020014', qty: 8, target: 'P-02-01' })).status, 403, 'only with the right');
  ok(await free.post('/api/free-transfer/move', { source: 'P-04-01', code: '5990000020014', qty: 8, target: 'P-02-01' }));
  const res = await srv.query(`SELECT l.code, r.qty FROM reservations r JOIN stock s ON s.id = r.stock_id JOIN locations l ON l.id = s.location_id
    JOIN order_lines ol ON ol.id = r.order_line_id WHERE ol.order_id = ? ORDER BY l.code, r.qty`, f.id);
  assert.deepEqual(res.map((x) => [x.code, x.qty]), [['A-02-01', 2], ['P-02-01', 8], ['P-04-01', 2]]);
  assert.deepEqual(await tasks(), [], 'a transfer makes no task either');
});

test('a task still open from before is worked to the end: source, article, quantity, the pick face', async () => {
  await srv.sql("INSERT INTO transfer_tasks (number, product_id, from_location_id, to_location_id, qty) VALUES ('ATT-2026-00001', 1001, 10, 30, 12)");
  const [task] = await tasks();
  const base = `/api/transfers/${task.id}`;
  assert.equal((await op.post(`${base}/source`, { code: 'P-01-01' })).status, 409, 'open it first');
  ok(await op.post(`${base}/start`));
  assert.equal((await op2.post(`${base}/start`)).status, 409, 'taken');
  assert.equal((await op2.post(`${base}/source`, { code: 'P-01-01' })).status, 403);
  assert.equal((await op.post(`${base}/source`, { code: 'P-01-02' })).status, 400);
  ok(await op.post(`${base}/source`, { code: 'P-01-01' }));
  assert.equal((await op.post(`${base}/product`, { code: '5990000010039' })).status, 400);
  ok(await op.post(`${base}/product`, { code: '5990000010015' }));
  assert.equal((await op.post(`${base}/move`, { qty: 12, target: 'B-01-01' })).status, 400, 'not a pick face');
  const other = await op.post(`${base}/move`, { qty: 12, target: 'A-01-02' });
  assert.equal(other.status, 409);
  assert.equal(other.data.error.code, 'needs_confirm');
  const done = ok(await op.post(`${base}/move`, { qty: 12, target: 'A-01-01' }));
  assert.equal(done.status, 'done');
  assert.equal(await qtyAt('A-01-01', 'KB-1001'), 15);
  assert.equal(await qtyAt('P-01-01', 'KB-1001'), 28);
  assert.equal((await srv.query("SELECT SUM(qty) AS n FROM movements WHERE reason = 'replenish'"))[0].n, 12);
  assert.deepEqual((await tasks()).filter((t) => t.status === 'open'), [], 'finishing it makes no new one');
});

test('ÁTT5-ÁTT6: the source has less: Teendők, the rest from another source', async () => {
  await srv.sql(`INSERT INTO stock (client_id, product_id, location_id, lot, expiry, received_on, status, qty) VALUES
    (101, 1002, 20, 'M1', '2028-01-31', '2026-09-01', 'available', 10), (101, 1002, 21, 'M2', '2028-06-30', '2026-10-01', 'available', 30);
    INSERT INTO transfer_tasks (number, product_id, from_location_id, to_location_id, qty) VALUES ('ATT-2026-00002', 1002, 20, 34, 10)`);
  const task = (await tasks()).find((t) => t.sku === 'KB-1002');
  assert.deepEqual([task.from_code, task.to_code, task.qty], ['B-01-01', 'A-01-05', 10]);
  const base = `/api/transfers/${task.id}`;
  ok(await op.post(`${base}/start`));
  const r = ok(await op.post(`${base}/move`, { qty: 4, target: 'A-01-05', short: true }));
  assert.deepEqual([r.status, r.next, r.from_code, r.moved_qty, r.qty], ['in_progress', 'B-01-02', 'B-01-02', 4, 10]);
  assert.equal((await srv.query("SELECT status FROM todos WHERE kind = 'location_short' AND title LIKE '%B-01-01%'"))[0].status, 'open');
  ok(await op.post(`${base}/source`, { code: 'B-01-02' }));
  assert.equal(ok(await op.post(`${base}/move`, { qty: 6, target: 'A-01-05' })).status, 'done');
  assert.equal(await qtyAt('A-01-05', 'KB-1002'), 10);
});

test('SZ3: target rules; a unit moves whole; stock under picking stays', async () => {
  // quarantine stock only to quarantine, and nothing else there
  await srv.sql("INSERT INTO stock (client_id, product_id, location_id, received_on, status, qty) VALUES (101, 1003, 2, '2026-11-01', 'quarantine', 4)");
  assert.equal((await free.post('/api/free-transfer/move', { source: 'Q-01', code: '5990000010039', qty: 4, target: 'P-03-01' })).status, 400);
  ok(await free.post('/api/free-transfer/move', { source: 'Q-01', code: '5990000010039', qty: 4, target: 'Q-02' }));
  assert.equal((await free.post('/api/free-transfer/move', { source: 'A-01-02', code: '5990000010039', qty: 1, target: 'Q-01' })).status, 400);
  // an article without EAN: only its own or an empty pick face, which becomes its own
  assert.equal((await free.post('/api/free-transfer/move', { source: 'A-01-04', product_id: 1103, qty: 2, target: 'A-01-01' })).status, 400);
  ok(await free.post('/api/free-transfer/move', { source: 'A-01-04', product_id: 1103, qty: 2, target: 'A-01-06' }));
  assert.equal((await srv.query("SELECT product_id FROM locations WHERE code = 'A-01-06'"))[0].product_id, 1103);
  // a unit label moves the whole unit; a pallet place holds one
  await srv.sql(`INSERT INTO units (id, code, type, client_id, location_id) VALUES (900, 'E-000900', 'pallet', 101, 13);
    INSERT INTO stock (client_id, product_id, location_id, unit_id, lot, expiry, received_on, status, qty) VALUES (101, 1001, 13, 900, 'L9', '2027-09-30', '2026-11-01', 'available', 48)`);
  assert.equal((await free.post('/api/free-transfer/move', { source: 'P-03-01', code: 'E-000900', target: 'P-02-01' })).status, 400, 'occupied');
  const moved = ok(await free.post('/api/free-transfer/move', { source: 'P-03-01', code: 'e-000900', target: 'P-01-02' }));
  assert.deepEqual([moved.unit, moved.moved], ['E-000900', 48]);
  assert.equal((await srv.query('SELECT l.code FROM units u JOIN locations l ON l.id = u.location_id WHERE u.id = 900'))[0].code, 'P-01-02');
  // stock reserved by an order being picked does not move
  const o = ok(await lead.post('/api/orders', { client_id: 102, ...customer, lines: [{ product_id: 1102, qty: 30 }] }));
  await srv.sql(`UPDATE orders SET status = 'picking' WHERE id = ${o.id}`);
  const r = await free.post('/api/free-transfer/move', { source: 'A-01-03', code: '5990000020021', qty: 1, target: 'B-01-02' });
  assert.equal(r.status, 400);
  assert.match(r.data.error.message, /0 db mozgatható/);
  const src = ok(await free.post('/api/free-transfer/source', { code: 'A-01-03' }));
  assert.deepEqual(src.stock.map((s) => [s.sku, s.qty, s.picking]), [['KG-2002', 30, 30]]);
});

test('a task left half done goes back to open (shift lead)', async () => {
  await srv.sql("INSERT INTO transfer_tasks (number, product_id, from_location_id, to_location_id, qty) VALUES ('ATT-2026-00003', 1003, 31, 34, 5)");
  assert.equal((await free.post('/api/free-transfer/move', { source: 'A-01-02', code: '5990000010039', qty: 90, target: 'A-01-02' })).status, 400, 'the same place');
  const task = (await tasks()).find((t) => t.number === 'ATT-2026-00003');
  ok(await op2.post(`/api/transfers/${task.id}/start`));
  assert.equal((await op.post(`/api/transfers/${task.id}/reset`)).status, 403);
  const back = ok(await lead.post(`/api/transfers/${task.id}/reset`));
  assert.deepEqual([back.status, back.user_id], ['open', null]);
});

test('Rendeléstörténet: a transfer task\'s sheet with its movements', async () => {
  const done = ok(await lead.get('/api/history?type=ATT')).items;
  assert.ok(done.length && done.every((d) => d.type === 'ATT' && d.closed));
  const sheet = ok(await lead.get(`/api/history/att/${done[0].id}`));
  assert.equal(sheet.doc.number, done[0].number);
  assert.ok(sheet.movements.length && sheet.movements.every((m) => m.to_code === sheet.doc.to_code));
});

test('a location is one client\'s: another client\'s goods cannot go there (SZ3)', async () => {
  // A-01-03 holds client 102's KG-2002 (fixture); move client 101's KB-1003 there
  const src = (await srv.query("SELECT l.code FROM stock s JOIN locations l ON l.id = s.location_id WHERE s.product_id = 1003 AND s.qty > 0 AND l.kind = 'pickface' LIMIT 1"))[0];
  const other = (await srv.query("SELECT l.code FROM stock s JOIN locations l ON l.id = s.location_id WHERE s.client_id = 102 AND s.qty > 0 AND l.kind IN ('pickface', 'shelf') LIMIT 1"))[0];
  const r = await free.post('/api/free-transfer/move', { source: src.code, code: '5990000010039', qty: 1, target: other.code });
  assert.equal(r.status, 400);
  assert.match(r.data.error.message, /másik ügyfél áruja van/);
});
