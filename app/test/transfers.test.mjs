// Áttár (ÁTT1-ÁTT7) and Szabad áttárolás (SZ1-SZ5): the pick face below its minimum makes a task
// after picking, a reservation that needs the pallet makes it urgent, one operator works a task
// (source, article, quantity, pick face; another pick face needs a confirmation), a short source goes
// to Teendők and the rest comes from another one; free transfer only with the right, its target
// rules, a unit moves whole, reservations follow the stock, stock under picking does not move.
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

test('ÁTT1-ÁTT2: picking takes the pick face below its minimum: a task from the pallet', async () => {
  const o = ok(await lead.post('/api/orders', { client_id: 101, ...customer, lines: [{ product_id: 1001, qty: 3 }] }));
  assert.deepEqual(o.lines[0].reservations.map((r) => r.location), ['A-01-01']);
  assert.equal((await tasks()).length, 0, 'the pick face has enough: nothing urgent');
  let t = ok(await op.post('/api/picking'));
  ok(await op.post(`/api/picking/${t.id}/tote`, { order_id: o.id, code: 'T-001' }));
  const it = ok(await op.get(`/api/picking/${t.id}`)).next;
  ok(await op.post(`/api/picking/${t.id}/items/${it.id}/location`, { code: 'A-01-01' }));
  ok(await op.post(`/api/picking/${t.id}/items/${it.id}/product`, { code: '5990000010015' }));
  t = ok(await op.post(`/api/picking/${t.id}/items/${it.id}/pick`, { qty: 3, tote: 'T-001' }));
  const list = await tasks();
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].sku, list[0].from_code, list[0].to_code, list[0].qty, list[0].urgent, list[0].status], ['KB-1001', 'P-01-01', 'A-01-01', 12, false, 'open']);
  assert.match(list[0].number, /^ATT-\d{4}-\d{5}$/);
});

test('ÁTT3-ÁTT7: one operator works it: source, article, quantity, the pick face', async () => {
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
});

test('urgent: an order the pick face cannot cover makes the task urgent; reservations follow the stock', async () => {
  const o = ok(await lead.post('/api/orders', { client_id: 101, ...customer, lines: [{ product_id: 1001, qty: 20 }] }));
  assert.equal(o.status, 'pickable');
  assert.deepEqual(o.lines[0].reservations.map((r) => [r.location, r.qty]), [['P-01-01', 5], ['A-01-01', 3], ['A-01-01', 12]], 'FEFO, listed in walking order');
  const [task] = await tasks();
  assert.deepEqual([task.urgent, task.order_id, task.from_code], [true, o.id, 'P-01-01']);

  // a free transfer of most of the pallet: the reservation follows the pieces that moved
  assert.equal((await op.post('/api/free-transfer/move', { source: 'P-01-01', code: '5990000010015', qty: 26, target: 'P-02-01' })).status, 403, 'only with the right');
  ok(await free.post('/api/free-transfer/move', { source: 'P-01-01', code: '5990000010015', qty: 26, target: 'P-02-01' }));
  const res = await srv.query(`SELECT l.code, r.qty FROM reservations r JOIN stock s ON s.id = r.stock_id JOIN locations l ON l.id = s.location_id
    JOIN order_lines ol ON ol.id = r.order_line_id WHERE ol.order_id = ? ORDER BY l.code, r.qty`, o.id);
  assert.deepEqual(res.map((x) => [x.code, x.qty]), [['A-01-01', 3], ['A-01-01', 12], ['P-01-01', 2], ['P-02-01', 3]]);
  assert.equal(await qtyAt('P-01-01', 'KB-1001'), 2);
});

test('ÁTT5-ÁTT6: the source has less: Teendők, the rest from another source', async () => {
  await srv.sql(`INSERT INTO stock (client_id, product_id, location_id, lot, expiry, received_on, status, qty) VALUES
    (101, 1002, 20, 'M1', '2028-01-31', '2026-09-01', 'available', 10), (101, 1002, 21, 'M2', '2028-06-30', '2026-10-01', 'available', 30)`);
  ok(await free.post('/api/free-transfer/move', { source: 'B-01-02', code: '5990000010022', qty: 1, target: 'B-01-01' }));
  const task = (await tasks()).find((t) => t.sku === 'KB-1002');
  assert.deepEqual([task.from_code, task.to_code, task.qty], ['B-01-01', 'A-01-05', 10], 'FEFO source, an empty pick face');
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

test('two articles never get the same empty pick face from their tasks', async () => {
  await srv.sql(`INSERT INTO locations (id, code, zone, kind, seq) VALUES (36, 'A-01-07', 'A', 'pickface', 36), (37, 'A-01-08', 'A', 'pickface', 37);
    INSERT INTO products (id, client_id, sku, name, storage_mode, weight_g, pickface_min, pickface_refill) VALUES (1105, 102, 'KG-2005', 'Vízforraló', 'box', 900, 1, 5);
    INSERT INTO stock (client_id, product_id, location_id, received_on, status, qty) VALUES (102, 1101, 21, '2026-11-01', 'available', 10), (102, 1105, 21, '2026-11-01', 'available', 10)`);
  ok(await lead.post('/api/orders', { client_id: 102, ...customer, lines: [{ product_id: 1101, qty: 1 }, { product_id: 1105, qty: 1 }] }));
  const open = (await tasks()).filter((t) => ['KG-2001', 'KG-2005'].includes(t.sku));
  assert.deepEqual(open.map((t) => [t.sku, t.to_code, t.urgent]).sort(), [['KG-2001', 'A-01-07', true], ['KG-2005', 'A-01-08', true]]);
});

test('a task left half done goes back to open (shift lead)', async () => {
  await srv.sql("UPDATE products SET pickface_min = 40, pickface_refill = 10 WHERE id = 1003; INSERT INTO stock (client_id, product_id, location_id, received_on, status, qty) VALUES (101, 1003, 12, '2026-11-01', 'available', 50)");
  assert.equal((await free.post('/api/free-transfer/move', { source: 'A-01-02', code: '5990000010039', qty: 90, target: 'A-01-02' })).status, 400, 'the same place');
  // to a shelf with no other client's goods on it (a location is one client's)
  const shelf = (await srv.query(`SELECT l.code FROM locations l WHERE l.kind = 'shelf'
    AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.qty > 0 AND s.client_id <> 101) ORDER BY l.seq LIMIT 1`))[0].code;
  const r = await free.post('/api/free-transfer/move', { source: 'A-01-02', code: '5990000010039', qty: 90, target: shelf });
  ok(r);
  const task = (await tasks()).find((t) => t.sku === 'KB-1003');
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
