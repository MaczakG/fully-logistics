// Törzsadatok: clients, articles with codes (client + code unique, GS1 check digit), the weight
// measured before putaway, locations (bulk, dedicated pick face), packaging at a location.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';

let srv;
let admin;
let op;
before(async () => {
  srv = await startServer();
  admin = await srv.admin();
  await srv.seedBasics();
  op = await srv.userWithRole('operator', 'op@example.com');
});
after(async () => { await srv.stop(); });

const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };

test('clients: unique code, tracking switches, delete only when unused', async () => {
  const c = ok(await admin.post('/api/clients', { code: 'teszt', name: 'Teszt Kft.', email: 'info@teszt.example', track_serial: true }));
  assert.equal(c.code, 'TESZT');
  assert.equal(c.track_serial, true);
  assert.equal((await admin.post('/api/clients', { code: 'TESZT', name: 'Másik' })).status, 409);
  assert.equal((await admin.del('/api/clients/101')).status, 409, 'has articles');
  ok(await admin.del(`/api/clients/${c.id}`));
});

test('articles: codes per client, check digit, find by code or name', async () => {
  const p = ok(await admin.post('/api/products', { client_id: 102, sku: 'KG-3001', name: 'Kenyérpirító', storage_mode: 'box', weight_g: 1800, barcode: '5990000010015' }));
  assert.equal(p.barcodes[0].code, '5990000010015', 'the same EAN as KUTYA\'s tap: another client, allowed');
  assert.equal((await admin.post(`/api/products/${p.id}/barcodes`, { code: '5990000020014', type: 'EAN-13' })).status, 409, 'taken at this client');
  assert.equal((await admin.post(`/api/products/${p.id}/barcodes`, { code: '5990000020015', type: 'EAN-13' })).status, 400, 'wrong check digit');
  ok(await admin.post(`/api/products/${p.id}/barcodes`, { code: '96385074', type: 'EAN-8' }));
  assert.equal((await op.post(`/api/products/${p.id}/barcodes`, { code: '5990000020038', type: 'EAN-13' })).status, 403, 'only the shift lead adds codes');

  const byCode = ok(await op.get('/api/products/find?client_id=102&code=5990000010015')).items;
  assert.deepEqual(byCode.map((x) => x.sku), ['KG-3001']);
  assert.deepEqual(ok(await op.get('/api/products/find?client_id=101&code=5990000010015')).items.map((x) => x.sku), ['KB-1001']);
  assert.deepEqual(ok(await op.get('/api/products/find?client_id=102&q=edényfogó')).items.map((x) => x.sku), ['KG-2003'], 'an article without a code, by name');
  assert.equal((await admin.post('/api/products', { client_id: 102, sku: 'KG-3001', name: 'x' })).status, 409);
  assert.equal((await admin.post('/api/products', { client_id: 102, sku: 'KG-3002', name: 'x', pickface_min: 10, pickface_refill: 5 })).status, 400);
});

test('weight: measured once by the operator closes the "Súly hiányzik" to-do', async () => {
  await srv.sql("INSERT INTO todos (audience, kind, title, ref_type, ref_id) VALUES ('shift_lead', 'weight_missing', 'Súly hiányzik: KB-1003', 'product', 1003)");
  assert.equal(ok(await op.get('/api/products?client_id=101&no_weight=1')).items.length, 1);
  assert.equal(ok(await op.post('/api/products/1003/weight', { weight_g: 145 })).weight_g, 145);
  const todo = (await srv.query("SELECT status, decision FROM todos WHERE kind = 'weight_missing'"))[0];
  assert.deepEqual(todo, { status: 'closed', decision: 'Lemérve' });
});

test('locations: bulk with preview, dedicated pick face only for a pick face', async () => {
  const pre = ok(await admin.post('/api/locations/bulk', { prefix: 'b', rack_from: 1, rack_to: 2, level_from: 1, level_to: 3, kind: 'shelf', preview: true }));
  assert.deepEqual(pre.skipped.sort(), ['B-01-01', 'B-01-02']);
  assert.equal(pre.codes.length, 4);
  assert.equal(ok(await admin.post('/api/locations/bulk', { prefix: 'B', rack_from: 1, rack_to: 2, level_from: 1, level_to: 3, kind: 'shelf' })).created, 4);
  assert.equal((await admin.post('/api/locations', { code: 'P-09-09', kind: 'pallet', product_id: 1103 })).status, 400);
  ok(await admin.post('/api/locations', { code: 'A-09-09', kind: 'pickface', product_id: 1103 }));
  assert.equal((await admin.del('/api/locations/10')).status, 409, 'it has stock');
});

test('packaging: kept at a packaging location', async () => {
  const box = ok(await admin.post('/api/packaging', { kind: 'box', name: 'Doboz L', size: '40x30x20', weight_g: 350 }));
  assert.equal((await admin.put(`/api/packaging/${box.id}/stock`, { location_id: 20, qty: 10 })).status, 400, 'not a packaging location');
  assert.equal((await admin.put(`/api/packaging/${box.id}/stock`, { location_id: 7, qty: 10 })).status, 409, 'Doboz S is there');
  ok(await admin.post('/api/locations', { code: 'ANYAG-02', kind: 'packaging' }));
  const loc = (await srv.query("SELECT id FROM locations WHERE code = 'ANYAG-02'"))[0].id;
  ok(await admin.put(`/api/packaging/${box.id}/stock`, { location_id: loc, qty: 80 }));
  assert.equal(ok(await op.get('/api/packaging')).items.find((p) => p.id === box.id).qty, 80);
});

test('a client\'s tariffs: prices by key, a percentage up to 100, its own items; leads only', async () => {
  let t = ok(await admin.put('/api/clients/101/tariffs', { order_base: 600, item_extra: '50', storage_pallet: 4500, vat_pct: 27 }));
  assert.deepEqual(t.values, { order_base: 600, item_extra: 50, storage_pallet: 4500, vat_pct: 27 });
  const bad = await admin.put('/api/clients/101/tariffs', { vat_pct: 127, order_base: -1 });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.data.error.fields).sort(), ['order_base', 'vat_pct']);
  assert.equal((await admin.put('/api/clients/101/tariffs', { nincs_ilyen: 1 })).status, 400);
  t = ok(await admin.put('/api/clients/101/tariffs', { item_extra: null, order_base: 650 }));
  assert.deepEqual(t.values, { order_base: 650, storage_pallet: 4500, vat_pct: 27 }, 'cleared, changed, the rest kept');
  assert.deepEqual(ok(await admin.get('/api/clients/102/tariffs')).values, {}, 'per client');

  t = ok(await admin.post('/api/clients/101/tariff-items', { name: 'Szettképzés', unit: 'szett', price: 120 }));
  assert.equal(t.items.length, 1);
  assert.equal(t.items[0].kind, 'per_unit');
  t = ok(await admin.patch(`/api/tariff-items/${t.items[0].id}`, { kind: 'monthly', price: 25000 }));
  assert.deepEqual([t.items[0].kind, t.items[0].price], ['monthly', 25000]);
  t = ok(await admin.del(`/api/tariff-items/${t.items[0].id}`));
  assert.equal(t.items.length, 0);
  assert.equal((await op.get('/api/clients/101/tariffs')).status, 403);
  assert.ok(ok(await admin.get('/api/meta')).tariffs.some((x) => x.key === 'storage_pickface'));
});
