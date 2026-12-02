// Rendelések (MR1-MR4): the ship date by the 14:00 cut-off, a manual order (shift lead only), FIFO
// reservation, the shortage resolved by putaway (BT9), cancelling before picking and after shipping.
// The webshop import is in webshops.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';
import { shipDate } from '../worker/lib/orders.js';

let srv;
let lead;
let op;
before(async () => {
  srv = await startServer();
  await srv.admin();
  await srv.seedBasics();
  lead = await srv.userWithRole('shift_lead', 'lead@example.com');
  op = await srv.userWithRole('operator', 'op@example.com');
});
after(async () => { await srv.stop(); });

const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const customer = { customer_name: 'Kiss Anna', zip: '1111', city: 'Budapest', address: 'Fő utca 1.', carrier: 'gls' };

test('ship date: before 14:00 on a working day today, else the next working day', () => {
  assert.equal(shipDate(new Date('2026-11-30T09:00:00Z')), '2026-11-30', 'Monday 10:00');
  assert.equal(shipDate(new Date('2026-11-30T13:30:00Z')), '2026-12-01', 'Monday 14:30');
  assert.equal(shipDate(new Date('2026-12-04T14:00:00Z')), '2026-12-07', 'Friday 15:00: Monday');
  assert.equal(shipDate(new Date('2026-12-05T08:00:00Z')), '2026-12-07', 'Saturday: Monday');
  assert.equal(shipDate(new Date('2026-11-30T11:00:00Z'), '11:30'), '2026-12-01', 'another cut-off');
});

test('a manual order is reserved FIFO on locations', async () => {
  assert.equal((await op.post('/api/orders', { client_id: 102, ...customer, lines: [{ product_id: 1102, qty: 3 }] })).status, 403, 'shift lead only');
  assert.equal((await lead.post('/api/orders', { client_id: 102, ...customer, lines: [{ product_id: 1001, qty: 1 }] })).status, 400, 'another client\'s article');
  const o = ok(await lead.post('/api/orders', { client_id: 102, ...customer, lines: [{ product_id: 1102, qty: 3 }, { product_id: 1102, qty: 2 }] }));
  assert.equal(o.status, 'pickable');
  assert.equal(o.lines.length, 1, 'the same article merged');
  assert.deepEqual(o.lines[0].reservations.map((r) => [r.location, r.qty]), [['A-01-03', 5]]);
  const avail = await srv.query('SELECT s.qty, (SELECT SUM(qty) FROM reservations WHERE stock_id = s.id) AS reserved FROM stock s WHERE s.location_id = 32');
  assert.deepEqual(avail, [{ qty: 30, reserved: 5 }], 'the stock stays on the location, reserved');
  assert.ok(o.events.some((e) => /Készlet lefoglalva \(FIFO\)/.test(e.text)));
});

test('MR3 and BT9: a shortage waits, putaway reserves it', async () => {
  const o = ok(await lead.post('/api/orders', { client_id: 102, ...customer, lines: [{ product_id: 1101, qty: 2 }] }));
  assert.equal(o.status, 'shortage');
  assert.equal((await srv.query("SELECT status FROM todos WHERE kind = 'order_shortage' AND ref_id = ?", o.id))[0].status, 'open');

  const rc = ok(await op.post('/api/receipts', { client_id: 102, delivery_note: 'SZL-9' }));
  ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1101, unit_type: 'piece', qty: 4, note_qty: 4 }));
  ok(await op.post(`/api/receipts/${rc.id}/close`, {}));
  const item = ok(await op.get('/api/putaway')).items.find((i) => i.sku === 'KG-2001');
  ok(await op.post(`/api/putaway/${item.id}/store`, { location: 'A-01-03', qty: 4, confirm: true }));

  const after = ok(await lead.get(`/api/orders/${o.id}`));
  assert.equal(after.status, 'pickable');
  assert.deepEqual(after.lines[0].reservations.map((r) => [r.location, r.qty]), [['A-01-03', 2]]);
  assert.equal((await srv.query("SELECT status FROM todos WHERE kind = 'order_shortage' AND ref_id = ?", o.id))[0].status, 'closed');
});

test('cancel: before picking the reservation is released; a shipped order cannot be cancelled', async () => {
  const o = ok(await lead.post('/api/orders', { client_id: 102, ...customer, lines: [{ product_id: 1103, qty: 1 }] }));
  assert.equal(o.status, 'pickable');
  assert.equal((await lead.post(`/api/orders/${o.id}/cancel`, {})).status, 400, 'a reason is needed');
  const c = ok(await lead.post(`/api/orders/${o.id}/cancel`, { reason: 'A vásárló lemondta.' }));
  assert.equal(c.status, 'cancelled');
  assert.equal(c.put_back, false);
  assert.equal(c.lines[0].reservations.length, 0);

  const s = ok(await lead.post('/api/orders', { client_id: 102, ...customer, lines: [{ product_id: 1103, qty: 1 }] }));
  await srv.sql(`UPDATE orders SET status = 'shipped' WHERE id = ${s.id}`);
  assert.equal((await lead.post(`/api/orders/${s.id}/cancel`, { reason: 'x' })).status, 409);

  const list = ok(await lead.get('/api/orders?status=open')).items;
  assert.ok(!list.some((x) => [o.id, s.id].includes(x.id)), 'cancelled and shipped are not open');
  const every = ok(await lead.get('/api/orders?status=all')).items;
  assert.ok([o.id, s.id].every((id) => every.some((x) => x.id === id)), '"Mind": every status');
});
