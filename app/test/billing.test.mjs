// Számlázás (docs/specifikacio.md 12.): the client's price table with validity, the ledger filled
// by the steps (ÁT4 here; CS and VR in packing and returns tests), the nightly storage snapshot,
// the month of a client with the minimum monthly fee, hand-made rows by role, the monthly close and
// the invoice in Billingo (a local stand-in answers on a loopback address), the portal's costs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startServer } from './helpers.mjs';

let srv;
let admin;
let lead;
let op;
let billingo;
const calls = [];
before(async () => {
  srv = await startServer();
  admin = await srv.admin();
  await srv.seedBasics();
  lead = await srv.userWithRole('shift_lead', 'lead@example.com');
  op = await srv.userWithRole('operator', 'op@example.com');
  // Billingo stand-in
  billingo = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, key: req.headers['x-api-key'], json: body ? JSON.parse(body) : null });
      const send = (status, data, type = 'application/json') => { res.writeHead(status, { 'content-type': type }); res.end(type === 'application/json' ? JSON.stringify(data) : data); };
      if (req.url.startsWith('/partners?')) return send(200, { data: [] });
      if (req.url === '/partners') return send(201, { id: 55 });
      if (req.url === '/documents') return send(201, { id: 9001, invoice_number: 'FL-2026-000001', gross_total: 0 });
      if (req.url === '/documents/9001/download') return send(200, '%PDF-1.4 számla', 'application/pdf');
      return send(404, { error: { message: 'nincs' } });
    });
  });
  await new Promise((r) => billingo.listen(0, '127.0.0.1', r));
});
after(async () => { billingo.close(); await srv.stop(); });

const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const price = (item, p, validFrom, currency = 'HUF') => admin.post('/api/clients/101/prices', { item, price: p, currency, valid_from: validFrom });

test('the price table: from a day on, the latest valid one; set by the administrator', async () => {
  ok(await price('inbound_pallet', 1500, '2026-01-01'));
  ok(await price('inbound_pallet', 1800, '2026-11-01'));
  ok(await price('inbound_piece', 25, '2026-01-01'));
  ok(await price('storage_pallet', 120, '2026-01-01'));
  ok(await price('storage_pickface', 40, '2026-01-01'));
  ok(await price('custom_work', 6000, '2026-01-01'));
  ok(await price('minimum_monthly', 50000, '2026-01-01'));
  assert.equal((await lead.post('/api/clients/101/prices', { item: 'order_base', price: 1, valid_from: '2026-01-01' })).status, 403, 'leads see it, the administrator sets it');
  assert.equal((await price('packaging', 10, '2026-01-01')).status, 400, 'packaging is at its list price');
  assert.equal((await price('inbound_box', 10, '2026-02-30')).status, 400);
  const t = ok(await lead.get('/api/clients/101/prices'));
  const pallet = t.items.find((i) => i.key === 'inbound_pallet');
  assert.equal(pallet.history.length, 2);
  assert.equal(t.items.find((i) => i.key === 'packaging').listPrice, true);
  assert.equal((await op.get('/api/clients/101/prices')).status, 403);
});

test('ÁT4: a closed receipt leaves a fee per unit chosen at receiving', async () => {
  const rc = ok(await op.post('/api/receipts', { client_id: 101, delivery_note: 'SZL-BILL' }));
  ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1001, unit_type: 'pallet', qty: 2, note_qty: 96, lot: 'B1', expiry: '2028-01-31' }));
  ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1003, unit_type: 'piece', qty: 30, note_qty: 30, lot: 'B2', expiry: '2028-01-31' }));
  ok(await op.post(`/api/receipts/${rc.id}/close`, {}));
  const rows = await srv.query("SELECT item, qty, step, ref_number FROM billing_entries WHERE ref_type = 'receipt' ORDER BY id");
  assert.deepEqual(rows.map((r) => [r.item, r.qty, r.step]), [['inbound_pallet', 2, 'ÁT4'], ['inbound_piece', 30, 'ÁT4']]);
  assert.match(rows[0].ref_number, /^AT-/);
});

test('the nightly snapshot: the storage locations of a client by kind, once a day', async () => {
  const r = (await srv.call('billing.storageSnapshot', ['2026-11-30'])).result;
  assert.ok(r.locations > 0);
  assert.equal((await srv.call('billing.storageSnapshot', ['2026-11-30'])).result, null, 'once a day');
  const rows = await srv.query("SELECT client_id, item, qty FROM billing_entries WHERE ref_type = 'snapshot' AND day = '2026-11-30' ORDER BY client_id, item");
  const expected = await srv.query(`SELECT s.client_id, l.kind, COUNT(DISTINCT s.location_id) AS n FROM stock s JOIN locations l ON l.id = s.location_id
    WHERE s.qty > 0 AND l.kind IN ('pallet', 'shelf', 'pickface', 'quarantine') GROUP BY s.client_id, l.kind`);
  const pickface101 = expected.find((x) => x.client_id === 101 && x.kind === 'pickface');
  assert.equal(rows.find((x) => x.client_id === 101 && x.item === 'storage_pickface').qty, pickface101.n);
});

test('a month: lines by price valid on the day, the minimum fee, hand-made rows by role', async () => {
  // October: 3 pallets at 1500 (the price before November), 10 location-days at 120
  await srv.sql(`INSERT INTO billing_entries (client_id, item, qty, day, step) VALUES
    (101, 'inbound_pallet', 3, '2026-10-05', 'ÁT4'), (101, 'storage_pallet', 10, '2026-10-06', 'Éjjeli pillanatkép'), (101, 'order_base', 4, '2026-10-07', 'CS8')`);
  let m = ok(await lead.get('/api/billing/101/2026-10'));
  assert.deepEqual(m.missing, ['Rendelés alapdíj'], 'no price yet');
  assert.equal((await admin.post('/api/billing/101/2026-10/approve', {})).status, 409, 'not with a missing price');
  ok(await price('order_base', 650, '2026-01-01'));
  m = ok(await lead.get('/api/billing/101/2026-10'));
  const line = (item) => m.lines.find((l) => l.item === item);
  assert.deepEqual([line('inbound_pallet').qty, line('inbound_pallet').price, line('inbound_pallet').amount], [3, 1500, 4500]);
  assert.equal(line('storage_pallet').amount, 1200);
  assert.equal(line('order_base').amount, 2600);
  assert.equal(line('minimum_monthly').amount, 50000 - 8300, 'the difference to the minimum');
  assert.equal(m.net, 50000);

  // custom work by the shift lead; a correction only by the administrator, with a reason
  ok(await lead.post('/api/billing/101/2026-10/entries', { item: 'custom_work', qty: 2.5, day: '2026-10-20', note: 'Szettképzés' }));
  assert.equal((await lead.post('/api/billing/101/2026-10/entries', { item: 'correction', amount: -1000, note: 'x' })).status, 403);
  assert.equal((await admin.post('/api/billing/101/2026-10/entries', { item: 'correction', amount: -1000 })).status, 400, 'a reason');
  assert.equal((await admin.post('/api/billing/101/2026-10/entries', { item: 'custom_work', qty: 1, day: '2026-11-02' })).status, 400, 'a day of this month');
  ok(await admin.post('/api/billing/101/2026-10/entries', { item: 'correction', amount: -1000, note: 'Jóváírás: sérült doboz' }));
  m = ok(await lead.get('/api/billing/101/2026-10'));
  assert.equal(m.lines.find((l) => l.item === 'custom_work').amount, 15000);
  assert.equal(m.lines.find((l) => l.item === 'correction').amount, -1000);
  assert.equal(m.lines.find((l) => l.item === 'minimum_monthly').amount, 50000 - 22300);
  const auto = m.entries.find((e) => !e.manual);
  assert.equal((await admin.del(`/api/billing-entries/${auto.id}`)).status, 409, 'only hand-made rows');
});

test('monthly close: approve (lines frozen), no more rows; the invoice in Billingo', async () => {
  assert.equal((await admin.post(`/api/billing/101/${new Date().toISOString().slice(0, 7)}/approve`, {})).status, 409, 'the month is not over');
  assert.equal((await lead.post('/api/billing/101/2026-10/approve', {})).status, 403);
  const m = ok(await admin.post('/api/billing/101/2026-10/approve', {}));
  assert.equal(m.status, 'approved');
  assert.equal(m.net, 50000);
  assert.equal((await lead.post('/api/billing/101/2026-10/entries', { item: 'custom_work', qty: 1 })).status, 409, 'closed');
  assert.equal((await price('order_base', 700, '2026-10-15')).status, 409, 'no price into a closed month');

  assert.equal((await admin.post('/api/billing/101/2026-10/invoice', {})).status, 409, 'Billingo not set up');
  ok(await admin.put('/api/billing-settings', { api_key: 'bg-test-key', block_id: 42, vat_pct: 27, due_days: 8, courier_costs: { gls: 950 } }));
  const s = ok(await admin.get('/api/billing-settings'));
  assert.equal(s.configured, true);
  assert.notEqual(s.api_key, 'bg-test-key', 'masked');
  await srv.sql(`UPDATE settings SET value = json_set(value, '$.api_base', 'http://127.0.0.1:${billingo.address().port}') WHERE key = 'billing'`);
  assert.equal((await admin.post('/api/billing/101/2026-10/invoice', {})).status, 409, 'the billing address is missing');
  ok(await admin.patch('/api/clients/101', { billing_name: 'Kutyabarát Webshop Kft.', tax_number: '12345678-2-13', zip: '1111', city: 'Budapest', address: 'Minta utca 1.', billing_email: 'szamla@kutyabarat.example' }));
  const inv = ok(await admin.post('/api/billing/101/2026-10/invoice', {}));
  assert.equal(inv.status, 'invoiced');
  assert.equal(inv.statement.invoice_number, 'FL-2026-000001');
  assert.ok(inv.statement.invoice_document_id);
  const doc = calls.find((c) => c.url === '/documents').json;
  assert.equal(calls[0].key, 'bg-test-key');
  assert.equal(doc.block_id, 42);
  assert.equal(doc.vendor_id, 'FL-2026-10-KUTYA');
  assert.equal(doc.items.reduce((a, i) => a + Math.round(i.unit_price * i.quantity), 0), 50000, 'the items add up to the month');
  assert.ok(doc.items.every((i) => i.vat === '27%' && i.unit_price_type === 'net'));
  assert.equal((await admin.post('/api/billing/101/2026-10/reopen', {})).status, 409, 'invoiced: not reopened');
  const list = ok(await lead.get('/api/billing?period=2026-10'));
  assert.equal(list.items.find((x) => x.client_id === 101).invoice_number, 'FL-2026-000001');
});

test('the client portal sees its own month item by item; nobody else\'s', async () => {
  const portal = await srv.userWithRole('client', 'portal@example.com', 'jelszo-12345', { client_id: 101 });
  const c = ok(await portal.get('/api/costs?period=2026-10'));
  assert.equal(c.net, 50000);
  assert.ok(c.lines.some((l) => l.item === 'custom_work'));
  assert.equal(c.entries.find((e) => e.item === 'custom_work').note, 'Szettképzés');
  assert.equal((await portal.get('/api/billing/101/2026-10')).status, 403);
  assert.equal((await admin.get('/api/costs')).status, 403);
});

test('location types: priced per type; a location without a type keeps the price of its kind', async () => {
  const polcM = ok(await lead.post('/api/location-types', { code: 'polc-m', name: 'Polc M', kind: 'shelf', size: '60x40x40' }));
  const kisS = ok(await lead.post('/api/location-types', { code: 'KIS-S', name: 'Kispolc S', kind: 'pickface' }));
  assert.equal(polcM.code, 'POLC-M');
  assert.equal((await lead.post('/api/location-types', { code: 'POLC-M', name: 'Más', kind: 'shelf' })).status, 409);
  // put the type on the client's pick faces (A-01-...) holding its goods; a shelf type does not fit a pick face
  const faces = await srv.query("SELECT DISTINCT l.id FROM locations l JOIN stock s ON s.location_id = l.id WHERE l.kind = 'pickface' AND s.client_id = 101 AND s.qty > 0");
  assert.ok(faces.length >= 1);
  assert.equal((await lead.patch(`/api/locations/${faces[0].id}`, { type_id: polcM.id })).status, 400, 'a shelf type on a pick face');
  ok(await lead.patch(`/api/locations/${faces[0].id}`, { type_id: kisS.id }));
  assert.equal(ok(await lead.get(`/api/locations?type_id=${kisS.id}`)).items[0].type_name, 'Kispolc S');
  assert.equal((await lead.del(`/api/location-types/${kisS.id}`)).status, 409, 'in use');

  // the price table lists the types after the storage items; a price per type
  const table = ok(await lead.get('/api/clients/101/prices')).items;
  const keys = table.map((i) => i.key);
  assert.ok(keys.indexOf(`storage_type:${kisS.id}`) === keys.indexOf('storage_pickface') + 1 || keys.indexOf(`storage_type:${polcM.id}`) === keys.indexOf('storage_pickface') + 1);
  ok(await price(`storage_type:${kisS.id}`, 70, '2026-11-01')); // October is closed
  assert.equal((await price('storage_type:99999', 70, '2026-01-01')).status, 400);

  const r = (await srv.call('billing.storageSnapshot', ['2026-12-02'])).result;
  assert.ok(r.entries > 0);
  const rows = await srv.query("SELECT item, qty FROM billing_entries WHERE client_id = 101 AND day = '2026-12-02' ORDER BY item");
  assert.equal(rows.find((x) => x.item === `storage_type:${kisS.id}`).qty, 1, 'the typed pick face by its type');
  assert.equal(rows.find((x) => x.item === 'storage_pickface').qty, faces.length - 1, 'the others by their kind');
  const m = ok(await lead.get('/api/billing/101/2026-12'));
  const line = m.lines.find((l) => l.item === `storage_type:${kisS.id}`);
  assert.deepEqual([line.name, line.price, line.amount], ['Tárolás, Kispolc S', 70, 70]);
  assert.equal(m.entries.find((e) => e.item === `storage_type:${kisS.id}`).label, 'Tárolás, Kispolc S');
});
