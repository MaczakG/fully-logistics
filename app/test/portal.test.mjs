// Ügyfélportál: the client sees and does everything on its own goods only. Its orders (the list with
// parcel numbers, a new order of its own, drafts), and never another client's.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';

let srv;
let admin;
let portal;
before(async () => {
  srv = await startServer();
  admin = await srv.admin();
  await srv.seedBasics();
  portal = await srv.userWithRole('client', 'portal-kutya@example.com', 'jelszo-12345', { client_id: 101 });
  await srv.sql(`INSERT INTO orders (id, number, client_id, source, external_number, customer_name, city, status, ship_date, carrier, cod_amount, shipped_at)
      VALUES (700, 'R-2026-000700', 101, 'shoprenter', 'SR-700', 'Kiss Anna', 'Szeged', 'shipped', '2026-11-30', 'gls', 12990, '2026-11-30T13:10:00Z'),
             (701, 'R-2026-000701', 102, 'manual', '', 'Más Ügyfél Vevője', 'Pécs', 'received', '2026-12-01', 'gls', 0, NULL);
    INSERT INTO packages (order_id, seq, carrier, tracking_number) VALUES (700, 1, 'gls', 'GLS123456789');`);
});
after(async () => { await srv.stop(); });

const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };

test('the client sees its own orders only, with the parcel numbers', async () => {
  const all = ok(await portal.get('/api/orders?status=all')).items;
  assert.deepEqual(all.map((o) => o.number), ['R-2026-000700']);
  assert.equal(all[0].tracking, 'GLS123456789');
  assert.equal(all[0].cod_amount, 12990);
  assert.deepEqual(ok(await portal.get('/api/orders?status=all&client_id=102')).items.map((o) => o.id), [700], 'the client filter cannot widen it');
  assert.deepEqual(ok(await portal.get('/api/orders?status=all&q=GLS1234')).items.map((o) => o.id), [700], 'found by its parcel number');
  assert.deepEqual(ok(await portal.get('/api/orders?status=all&carrier=foxpost')).items, []);
  // the order suggestions of Új kérés: a few, with the client
  const staffAll = ok(await admin.get('/api/orders?status=all')).items;
  assert.ok(staffAll.length > 1);
  assert.equal(ok(await admin.get('/api/orders?status=all&limit=1')).items.length, 1, 'limit');
  assert.deepEqual(ok(await portal.get('/api/orders?status=all&q=R-2026&limit=20')).items.map((o) => [o.number, o.client_id]), [['R-2026-000700', 101]]);
  assert.deepEqual(ok(await portal.get('/api/orders?status=all&from=2099-01-01')).items, [], 'arrived in a period');
  assert.deepEqual(ok(await portal.get('/api/orders?status=all&to=2099-12-31')).items.map((o) => o.id), [700]);
  assert.equal(ok(await portal.get('/api/orders/700')).packages[0].tracking_number, 'GLS123456789');
  await srv.sql(`INSERT INTO order_lines (id, order_id, product_id, qty) VALUES (7000, 700, 1001, 1);
    INSERT INTO reservations (order_line_id, stock_id, qty) VALUES (7000, (SELECT id FROM stock WHERE product_id = 1001 LIMIT 1), 1);`);
  const res = ok(await portal.get('/api/orders/700')).lines[0].reservations[0];
  assert.equal(res.qty, 1);
  assert.ok(!('location' in res), 'no storage places on the portal');
  assert.ok('location' in ok(await admin.get('/api/orders/700')).lines[0].reservations[0]);
  await srv.sql('DELETE FROM reservations WHERE order_line_id = 7000; DELETE FROM order_lines WHERE id = 7000;');
  assert.equal((await portal.get('/api/orders/701')).status, 404, 'another client\'s order');
  assert.equal(ok(await admin.get('/api/orders?status=all')).items.length, 2, 'the warehouse sees both');
});

test('the client orders for itself, from a draft; its drafts are its own', async () => {
  const d = ok(await portal.post('/api/drafts', { kind: 'order', client_id: 102, data: { customer_name: 'Telefonos Vevő', lines: [{ text: 'KB-1003', qty: '2' }] } }));
  assert.equal(d.client_id, 101, 'always its own client');
  assert.equal((await portal.post('/api/drafts', { kind: 'receipt', data: {} })).status, 400, 'orders only');
  const other = ok(await admin.post('/api/drafts', { kind: 'order', client_id: 102, data: { customer_name: 'Nem az övé' } }));
  assert.deepEqual(ok(await portal.get('/api/drafts')).items.map((x) => x.id), [d.id]);
  assert.equal((await portal.get(`/api/drafts/${other.id}`)).status, 404);
  assert.equal((await portal.del(`/api/drafts/${other.id}`)).status, 404);

  // its own articles only in the search
  assert.deepEqual(ok(await portal.get('/api/products/find?client_id=102&q=KG-200')).items, []);
  assert.equal(ok(await portal.get('/api/products/find?q=KB-1003')).items[0].id, 1003);

  const o = ok(await portal.post('/api/orders', { client_id: 102, customer_name: 'Telefonos Vevő', zip: '6720', city: 'Szeged', address: 'Kárász utca 1.', carrier: 'gls',
    lines: [{ product_id: 1003, qty: 2 }], draft_id: other.id }));
  assert.equal(o.client_id, 101);
  assert.equal(o.source, 'manual');
  assert.equal((await admin.get(`/api/drafts/${other.id}`)).status, 200, 'another client\'s draft is not consumed');
  assert.equal((await portal.post('/api/orders', { customer_name: 'X', zip: '1', city: 'Y', address: 'Z', carrier: 'gls', lines: [{ product_id: 1102, qty: 1 }] })).status, 400,
    'another client\'s article');
  ok(await portal.post('/api/orders', { customer_name: 'Telefonos Vevő', zip: '6720', city: 'Szeged', address: 'Kárász utca 1.', carrier: 'gls',
    lines: [{ product_id: 1003, qty: 1 }], draft_id: d.id }));
  assert.equal((await portal.get(`/api/drafts/${d.id}`)).status, 404, 'finalized: its draft is gone');
  const log = await srv.query("SELECT summary FROM audit_log WHERE module = 'orders' ORDER BY id");
  assert.ok(log.every((l) => l.summary.includes('ügyfélportál')));
});

const day = (n) => { const d = new Date(Date.now() + n * 86400000); return d.toISOString().slice(0, 10); };

test('Készlet and Utánrendelés: free, reserved, quarantine, incoming, expiry, the reorder', async () => {
  await srv.sql(`UPDATE products SET alert_qty = 50, expiry_alert_days = 30 WHERE id = 1002;
    INSERT INTO products (id, client_id, sku, name, storage_mode) VALUES (1004, 101, 'KB-1004', 'Új póráz', 'piece');
    INSERT INTO stock (id, client_id, product_id, location_id, lot, expiry, received_on, status, qty) VALUES
      (9001, 101, 1002, 20, 'L1', '${day(10)}', '${day(-40)}', 'available', 40),
      (9002, 101, 1002, 1, 'L2', '${day(200)}', '${day(0)}', 'putaway', 12),
      (9003, 101, 1002, 2, 'L0', '${day(5)}', '${day(-60)}', 'quarantine', 3),
      (9004, 102, 1102, 20, '', '', '${day(-5)}', 'available', 99);
    INSERT INTO reservations (order_line_id, stock_id, qty) VALUES (99999, 9001, 5);
    INSERT INTO movements (client_id, product_id, qty, reason, at) VALUES
      (101, 1002, 60, 'ship', '${new Date().toISOString()}'), (101, 1002, 999, 'ship', '2020-01-01T00:00:00Z');`);
  const d = ok(await portal.get('/api/portal/stock?client_id=102'));
  assert.ok(d.articles.every((a) => [1001, 1002, 1003, 1004].includes(a.product_id)), 'its own articles only');
  const a = d.articles.find((x) => x.product_id === 1002);
  assert.deepEqual([a.qty, a.reserved, a.free, a.quarantine, a.incoming], [55, 5, 35, 3, 12]);
  assert.deepEqual([a.nearest_expiry, a.expiring_qty], [day(5), 43], 'quarantine expires too; the incoming one is not counted yet');
  assert.deepEqual([a.shipped, a.daily, a.days_left], [60, 2, 17], 'the last 30 days only');
  // 2 a day for 7 + 30 days = 74, less 35 free and 12 incoming = 27, in boxes of 6 = 30
  assert.equal(a.suggest, 30);
  assert.equal(a.state, 'low', 'below its threshold of 50');
  assert.equal(ok(await portal.get('/api/portal/stock?lead=0&cover=0')).articles.find((x) => x.product_id === 1002).suggest, 6, 'at least up to the threshold');
  assert.equal(d.articles.find((x) => x.product_id === 1004).state, 'none', 'a new article, never in stock');
  assert.equal(d.articles.find((x) => x.product_id === 1001).state, 'ok');
  assert.deepEqual(d.batches.filter((b) => b.product_id === 1002).map((b) => [b.lot, b.status, b.qty]), [['L0', 'quarantine', 3], ['L1', 'available', 40], ['L2', 'putaway', 12]]);
  assert.ok(!('location' in d.batches[0]), 'no storage places on the portal');
  assert.equal((await admin.get('/api/portal/stock')).status, 400, 'the warehouse names the client');
  assert.equal(ok(await admin.get('/api/portal/stock?client_id=102')).articles.find((x) => x.product_id === 1102).free, 30 + 99);
});

test('Kérések: the client asks, the shift lead answers; done changes the order', async () => {
  const lead = await srv.userWithRole('shift_lead', 'lead-portal@example.com');
  await srv.sql(`INSERT INTO orders (id, number, client_id, source, customer_name, zip, city, address, status, ship_date, carrier, cod_amount)
      VALUES (710, 'R-2026-000710', 101, 'manual', 'Nagy Béla', '1111', 'Budapest', 'Régi utca 1.', 'received', '2026-12-08', 'gls', 5000),
             (711, 'R-2026-000711', 101, 'manual', 'Kovács Éva', '4026', 'Debrecen', 'Piac utca 2.', 'received', '2026-12-08', 'gls', 0);`);
  // a new address: the order must not have left yet
  assert.equal((await portal.post('/api/requests', { kind: 'address', order: 'R-2026-000700', data: { zip: '1', city: 'X', address: 'Y' } })).status, 409, 'shipped already');
  assert.equal((await portal.post('/api/requests', { kind: 'address', order: 'R-2026-000701', data: { zip: '1', city: 'X', address: 'Y' } })).status, 400, 'not its order');
  assert.equal((await portal.post('/api/requests', { kind: 'address', order: 'R-2026-000710', data: { zip: '6720' } })).status, 400, 'the whole address');
  const a = ok(await portal.post('/api/requests', { kind: 'address', order: 'R-2026-000710', data: { zip: '6720', city: 'Szeged', address: 'Új utca 5.', phone: '' } }));
  assert.match(a.number, /^KR-\d{4}-00001$/);
  assert.equal(a.order_id, 710);
  const todo = (await srv.query("SELECT * FROM todos WHERE kind = 'client_request' AND ref_id = ?", a.id))[0];
  assert.equal(todo.audience, 'shift_lead');
  assert.equal((await lead.post(`/api/todos/${todo.id}/close`, { decision: 'kész' })).status, 409, 'answered on the request\'s page');
  assert.equal((await portal.post(`/api/requests/${a.id}/close`, { status: 'done' })).status, 403);

  ok(await lead.post(`/api/requests/${a.id}/close`, { status: 'done', answer: 'Átírtuk.' }));
  const o = ok(await admin.get('/api/orders/710'));
  assert.deepEqual([o.zip, o.city, o.address, o.customer_name], ['6720', 'Szeged', 'Új utca 5.', 'Nagy Béla']);
  assert.ok(o.events.some((e) => e.text.includes(a.number)));
  assert.equal((await srv.query('SELECT status FROM todos WHERE id = ?', todo.id))[0].status, 'closed');
  assert.equal(ok(await portal.get(`/api/requests/${a.id}`)).answer, 'Átírtuk.');

  // cash on delivery refused with a reason; a cancellation taken back by the client
  const c = ok(await portal.post('/api/requests', { kind: 'cod', order_id: 711, data: { cod_amount: '12500' } }));
  assert.equal((await lead.post(`/api/requests/${c.id}/close`, { status: 'rejected' })).status, 400, 'a refusal needs a reason');
  ok(await lead.post(`/api/requests/${c.id}/close`, { status: 'rejected', answer: 'A futár már átvette.' }));
  assert.equal(ok(await admin.get('/api/orders/711')).cod_amount, 0, 'refused: nothing changes');
  const x = ok(await portal.post('/api/requests', { kind: 'cancel', order_id: 711, text: 'A vevő lemondta.' }));
  assert.equal((await portal.post('/api/requests', { kind: 'cancel', order_id: 711 })).status, 400, 'why');
  ok(await portal.post(`/api/requests/${x.id}/cancel`));
  assert.equal(ok(await portal.get(`/api/requests/${x.id}`)).status, 'cancelled');
  assert.equal(ok(await admin.get('/api/orders/711')).status, 'received');

  // a complaint about a parcel sent, with a photo; another client's request is not seen
  const r = ok(await portal.post('/api/requests', { kind: 'damaged', order: 'SR-700', text: 'Törött üveg.' }));
  assert.equal(r.order_number, 'R-2026-000700', 'found by its webshop number');
  const theirs = ok(await lead.post('/api/requests', { kind: 'other', client_id: 102, text: 'Telefonon kérték.' }));
  assert.equal((await portal.get(`/api/requests/${theirs.id}`)).status, 404);
  assert.deepEqual(ok(await portal.get('/api/requests')).items.map((q) => q.id), [r.id], 'open ones by default, its own');
  assert.equal(ok(await portal.get('/api/requests?status=all')).items.length, 4);
  assert.equal(ok(await lead.get('/api/requests')).items.length, 2);
  assert.equal(ok(await portal.get('/api/home')).counts.requests, 1);
});

test('Áttekintés: the orders by period, what was sent, what needs attention, the stock', async () => {
  const d = ok(await portal.get('/api/portal/overview'));
  assert.deepEqual(d.orders.map((o) => o.key), ['today', 'week', 'month', 'year']);
  const today = d.orders[0];
  // every order of the client was made today in this test
  const mine = await srv.query("SELECT COUNT(*) AS n FROM orders WHERE client_id = 101 AND status <> 'cancelled'");
  assert.equal(today.n, mine[0].n);
  assert.equal(d.orders[3].n >= today.n, true);
  assert.equal(d.attention.requests, 1);
  assert.ok(d.attention.expiring >= 1, 'KB-1002 has a batch expiring');
  assert.ok(d.running_out.some((a) => a.product_id === 1002));
  assert.ok(d.pipeline.every((p) => p.n > 0 && p.status !== 'shipped'));
  assert.equal((await admin.get('/api/portal/overview')).status, 400);
  const op = await srv.userWithRole('operator', 'op-portal@example.com');
  assert.equal((await op.get('/api/portal/overview?client_id=101')).status, 403);
});
