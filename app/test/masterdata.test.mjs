// Törzsadatok: clients, articles with codes (client + code unique, GS1 check digit), the weight
// measured before putaway, locations (bulk, dedicated pick face), packaging at a location, the packaging import.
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

test('packaging: places added, moved with their count or given up empty; the count only by BT and packing', async () => {
  const box = ok(await admin.post('/api/packaging', { kind: 'box', name: 'Doboz L', size: '40x30x20', weight_g: 350 }));
  const put = (locations, who = admin) => who.put(`/api/packaging/${box.id}/locations`, { locations });
  let r = await put([{ location_id: 20 }]);
  assert.equal(r.status, 400);
  assert.match(r.data.error.fields.location_id_0, /Csomagolóanyag-hely/, 'not a packaging location');
  r = await put([{ location_id: 7 }]);
  assert.match(r.data.error.fields.location_id_0, /Doboz S/, 'Doboz S is there');
  ok(await admin.post('/api/locations', { code: 'ANYAG-02', kind: 'packaging' }));
  ok(await admin.post('/api/locations', { code: 'ANYAG-03', kind: 'packaging' }));
  ok(await admin.post('/api/locations', { code: 'ANYAG-04', kind: 'packaging' }));
  const [l2, l3, l4] = (await srv.query("SELECT id FROM locations WHERE code IN ('ANYAG-02', 'ANYAG-03', 'ANYAG-04') ORDER BY code")).map((x) => x.id);
  const places = async () => ok(await op.get('/api/packaging')).items.find((p) => p.id === box.id);
  // a new place is empty: a count sent along is not taken
  ok(await put([{ location_id: l3, qty: 80 }, { location_id: l2 }]));
  let p = await places();
  assert.deepEqual([p.places.map((x) => [x.code, x.qty]), p.qty], [[['ANYAG-02', 0], ['ANYAG-03', 0]], 0]);
  // the count comes with a BT from the supplier
  const sup = ok(await admin.post('/api/clients', { code: 'PKSUP', name: 'Doboz Beszállító Kft.', kind: 'packaging' }));
  ok(await admin.post('/api/putaways/packaging', { client_id: sup.id, lines: [{ packaging_id: box.id, qty: 80, location_id: l3 }] }));
  r = await put([{ from_location_id: l2, location_id: l2 }, { from_location_id: l2, location_id: l4 }]);
  assert.deepEqual(Object.keys(r.data.error.fields), ['location_id_1'], 'one place twice');
  // a place with stock is not given up (its count would be lost)
  r = await put([{ from_location_id: l2, location_id: l2 }]);
  assert.equal(r.status, 400);
  assert.match(r.data.error.message, /ANYAG-03 \(80 db\)/);
  // moved: ANYAG-03 to ANYAG-04, its 80 pieces with it (a count sent along is not taken); ANYAG-02 (empty) given up
  ok(await put([{ from_location_id: l3, location_id: l4, qty: 5 }]));
  p = await places();
  assert.deepEqual([p.places.map((x) => [x.code, x.qty]), p.qty], [[['ANYAG-04', 80]], 80]);
  assert.equal((await srv.query(`SELECT COUNT(*) AS n FROM packaging_stock WHERE location_id IN (${l2}, ${l3})`))[0].n, 0);
  // and back to ANYAG-02
  ok(await put([{ from_location_id: l4, location_id: l2 }]));
  assert.deepEqual((await places()).places.map((x) => [x.code, x.qty]), [['ANYAG-02', 80]]);
  r = await put([{ from_location_id: l3, location_id: l3 }]);
  assert.match(r.data.error.fields.location_id_0, /megváltozott/, 'an old place');
  assert.equal((await put([], op)).status, 403);
});

// GS1 check digit, for test codes.
const ean = (base) => {
  const sum = base.split('').reverse().reduce((s, d, i) => s + Number(d) * (i % 2 === 0 ? 3 : 1), 0);
  return base + ((10 - (sum % 10)) % 10);
};
const csv = (text) => { const f = new FormData(); f.append('file', new Blob([`﻿${text}`], { type: 'text/csv' }), 'cikkek.csv'); return f; };
const upload = (who, text, fields = {}) => {
  const f = csv(text);
  for (const [k, v] of Object.entries(fields)) f.append(k, String(v));
  return who.post('/api/products/import', f);
};

test('article master from the client: own articles only, article number and name required', async () => {
  const portal = await srv.userWithRole('client', 'portal@kutyabarat.example', 'jelszo-12345', { client_id: 101 });
  // a new article with only the two required fields; the client comes from the login
  const p = ok(await portal.post('/api/products', { client_id: 102, sku: 'KB-2001', name: 'Macskakaparó' }));
  assert.equal(p.client_id, 101, 'a portal user adds to its own client');
  assert.equal(p.weight_g, null);
  assert.equal((await portal.post('/api/products', { sku: 'KB-2002' })).status, 400, 'the name is required');
  assert.equal((await portal.post('/api/products', { name: 'Név' })).status, 400, 'the article number is required');
  ok(await portal.patch(`/api/products/${p.id}`, { weight_g: 2400, box_qty: 4 }));
  ok(await portal.post(`/api/products/${p.id}/barcodes`, { code: ean('599000001004'), type: 'EAN-13' }));
  // only its own client's articles
  const list = ok(await portal.get('/api/products?client_id=102')).items;
  assert.ok(list.length && list.every((x) => x.client_id === 101));
  assert.equal((await portal.get('/api/products/1101')).status, 404);
  assert.equal((await portal.patch('/api/products/1101', { name: 'x' })).status, 404);
  assert.equal((await portal.del(`/api/barcodes/1`)).status, 403, 'removing a code stays with the shift lead');
  // the article search (a new order on the portal): its own articles only, whatever client it names
  assert.deepEqual((await portal.get('/api/products/find?client_id=102&q=KG-2')).data.items, []);
});

test('article import: preview, then new and updated articles with their codes', async () => {
  const portal = await srv.userWithRole('client', 'import@kutyabarat.example', 'jelszo-12345', { client_id: 101 });
  const newCode = ean('599000001011');
  const text = [
    'Cikkszám;Megnevezés;Vonalkód;Tárolási mód;Súly (g);Teli raklap (db);Teli doboz (db)',
    `KB-3001;Kutyaágy M;${newCode};Doboz;1500;;8`,
    'KB-3002;Jutalomfalat 100 g;;;;;',
    'KB-1003;Rágócsont, 3 db (új név);5990000010039;;150;;',
    ';Név cikkszám nélkül;;;;;',
    'KB-3003;;;;;;',
    'KB-3004;Hibás kód;5990000010016;;;;',
    'KB-3005;Foglalt kód;5990000010015;;;;',
    'KB-3006;Rossz súly;;;abc;;',
    'KB-3001;Kétszer;;;;;',
  ].join('\r\n');
  const pre = ok(await upload(portal, text, { preview: 1, client_id: 102 }));
  assert.deepEqual([pre.rows, pre.valid, pre.created, pre.updated], [9, 3, 2, 1]);
  assert.deepEqual(pre.errors.map((e) => e.line), [5, 6, 7, 8, 9, 10]);
  assert.match(pre.errors[0].message, /cikkszám/);
  assert.match(pre.errors[1].message, /megnevezés/);
  assert.match(pre.errors[3].message, /KB-1001/);
  assert.equal((await srv.query("SELECT COUNT(*) AS n FROM products WHERE sku LIKE 'KB-300%'"))[0].n, 0, 'the preview saves nothing');

  const done = ok(await upload(portal, text, { preview: 0 }));
  assert.equal(done.imported, 3);
  const bed = ok(await portal.get('/api/products?q=KB-3001')).items[0];
  assert.deepEqual([bed.client_id, bed.storage_mode, bed.weight_g, bed.box_qty, bed.pallet_qty, bed.codes], [101, 'box', 1500, 8, null, newCode]);
  const treat = ok(await portal.get('/api/products?q=KB-3002')).items[0];
  assert.deepEqual([treat.storage_mode, treat.weight_g, treat.codes], ['piece', null, null], 'only the two required columns');
  const bone = ok(await portal.get('/api/products/1003'));
  assert.deepEqual([bone.name, bone.weight_g, bone.barcodes.length], ['Rágócsont, 3 db (új név)', 150, 1], 'updated, its code kept once');

  // the shift lead imports a file for a client it picks; columns in another order, comma separated
  const lead = ok(await upload(admin, 'Megnevezés,Cikkszám\r\nTálca,KG-4001\r\n', { preview: 0, client_id: 102 }));
  assert.equal(lead.created, 1);
  assert.equal(ok(await admin.get('/api/products?client_id=102&q=KG-4001')).items[0].name, 'Tálca');
  assert.equal((await upload(admin, 'Cikkszám;Megnevezés\r\nX;Y\r\n', { preview: 1 })).status, 400, 'staff must pick the client');
  assert.equal((await upload(admin, 'Név;Ár\r\nX;1\r\n', { preview: 1, client_id: 102 })).status, 400, 'the two required columns');
  assert.equal((await upload(op, 'Cikkszám;Megnevezés\r\nX;Y\r\n', { preview: 1, client_id: 102 })).status, 403);
});

test('packaging import: a supplier list updates by name, adds new ones with their place, never sets stock', async () => {
  const pk = (who, text, fields = {}) => {
    const f = csv(text);
    for (const [k, v] of Object.entries(fields)) f.append(k, String(v));
    return who.post('/api/packaging/import', f);
  };
  const text = [
    'Megnevezés;Típus;Méret;Súly (g);Listaár (nettó Ft/db);Raktárhely;Készlet (db)',
    'doboz s;;;63;77 Ft;;',
    'Doboz L;;;258;278;ANYAG-02;',
    'Futártasak S;Boríték, tasak;17,5x25,5;5;18;ANYAG-06;300',
    'Futártasak M;tasak;22,5x32,5;8;26,5;anyag-07;',
    'Futártasak XL;;40x50;20;59;;',
    'Buborékfólia;Fólia;;;;;',
    'Futártasak L;Boríték;32,5x42,5;15;40;B-01-01;10',
    'Doboz M;;;;;ANYAG-01;5',
    ';Doboz;;;;;',
  ].join('\r\n');
  const pre = ok(await pk(admin, text, { preview: 1 }));
  assert.deepEqual([pre.rows, pre.valid, pre.created, pre.updated], [9, 4, 2, 2]);
  assert.deepEqual(pre.errors.map((e) => e.line), [6, 7, 8, 9, 10]);
  const msg = pre.errors.map((e) => e.message);
  assert.match(msg[0], /Futártasak XL: új csomagolóanyagnál a típus kötelező/);
  assert.match(msg[1], /ismeretlen típus: Fólia/);
  assert.match(msg[2], /B-01-01 nem csomagolóanyag-hely/);
  assert.match(msg[3], /ANYAG-01 helyen Doboz S van/);
  assert.match(msg[4], /Hiányzik a megnevezés/);
  // an old file with a Készlet column: skipped with a warning, stock comes in by putaway (BT) alone
  assert.deepEqual(pre.warnings.map((w) => w.message), ['A Készlet oszlopot nem vesszük figyelembe: a készlet csak betárolással (BT) kerül be.', 'Futártasak S: új csomagolóanyag-hely készül (ANYAG-06).', 'Futártasak M: új csomagolóanyag-hely készül (ANYAG-07).']);
  assert.equal((await srv.query("SELECT COUNT(*) AS n FROM packaging WHERE name LIKE 'Futártasak%'"))[0].n, 0, 'the preview saves nothing');

  assert.equal(ok(await pk(admin, text, { preview: 0 })).imported, 4);
  let list = ok(await op.get('/api/packaging')).items;
  const by = (n) => list.find((p) => p.name === n);
  assert.deepEqual([by('Doboz S').weight_g, by('Doboz S').list_price, by('Doboz S').size, by('Doboz S').qty], [63, 77, '20x15x10', 500], 'only the columns filled in');
  assert.deepEqual([by('Doboz L').list_price, by('Doboz L').locations, by('Doboz L').qty], [278, 'ANYAG-02', 80], 'its place, the count stays');
  assert.deepEqual([by('Futártasak S').kind, by('Futártasak S').size, by('Futártasak S').weight_g, by('Futártasak S').locations, by('Futártasak S').qty, by('Futártasak S').active],
    ['envelope', '17,5x25,5', 5, 'ANYAG-06', 0, true]);
  assert.deepEqual([by('Futártasak M').list_price, by('Futártasak M').locations, by('Futártasak M').qty], [26.5, 'ANYAG-07', 0]);
  assert.deepEqual(await srv.query("SELECT code, kind FROM locations WHERE code IN ('ANYAG-06', 'ANYAG-07') ORDER BY code"), [{ code: 'ANYAG-06', kind: 'packaging' }, { code: 'ANYAG-07', kind: 'packaging' }]);

  // again: the state changes, the count does not, nothing is added twice
  ok(await pk(admin, 'Megnevezés;Raktárhely;Készlet (db);Aktív\r\nFutártasak S;ANYAG-06;250;nem\r\n', { preview: 0 }));
  list = ok(await op.get('/api/packaging')).items;
  assert.deepEqual([by('Futártasak S').qty, by('Futártasak S').active, list.filter((p) => p.name === 'Futártasak S').length], [0, false, 1]);
  // the operator may not import; a file without Megnevezés is refused
  assert.equal((await op.post('/api/packaging/import', csv('Megnevezés\r\nX\r\n'))).status, 403);
  assert.equal((await admin.post('/api/packaging/import', csv('Név nélkül;Ár\r\nX;1\r\n'))).status, 400);
});

test('packaging low stock: a to-do "Rendelni kell" for the right holders, closed by itself once refilled', async () => {
  const lead = await srv.userWithRole('shift_lead', 'pk-lead@example.com');
  const box = ok(await admin.post('/api/packaging', { kind: 'box', name: 'Doboz minimum', size: '25x20x10', weight_g: 150 }));
  const loc = ok(await admin.post('/api/locations', { code: 'ANYAG-MIN', kind: 'packaging' }));
  const sup = ok(await admin.post('/api/clients', { code: 'MINSUP', name: 'Minimum Beszállító Kft.', kind: 'packaging' }));
  const bt = (qty) => admin.post('/api/putaways/packaging', { client_id: sup.id, lines: [{ packaging_id: box.id, qty, location_id: loc.id }] });
  ok(await bt(40));
  const low = async (who) => ok(await who.get('/api/todos')).items.filter((t) => t.kind === 'packaging_low' && t.ref_id === box.id);
  assert.equal((await low(lead)).length, 0, 'no minimum, no to-do');

  // the minimum set on the packaging: 40 is below 50
  assert.equal((await lead.patch(`/api/packaging/${box.id}`, { alert_qty: 0 })).status, 400);
  ok(await lead.patch(`/api/packaging/${box.id}`, { alert_qty: 50 }));
  const [todo] = await low(lead);
  assert.match(todo.title, /^Rendelni kell: Doboz minimum \(25x20x10\)/);
  assert.match(todo.details.text, /40 db, a minimum 50 db/);
  assert.equal(todo.link, '#/torzsadatok/csomagoloanyagok');
  ok(await lead.patch(`/api/packaging/${box.id}`, { list_price: 99 }));
  assert.equal((await low(lead)).length, 1, 'once only');
  assert.equal(ok(await op.get('/api/packaging')).items.find((p) => p.id === box.id).alert_qty, 50);

  // the right: a role without it does not see the to-do or count it, nor close it
  const count = async (who) => ok(await who.get('/api/home')).counts.todos;
  const before = await count(lead);
  await srv.sql(`UPDATE roles SET permissions = json_set(permissions, '$."packaging.order"', json('false')) WHERE key = 'shift_lead'`);
  assert.equal((await low(lead)).length, 0);
  assert.equal(await count(lead), before - 1);
  assert.equal((await lead.post(`/api/todos/${todo.id}/close`, { decision: 'x' })).status, 403);
  assert.equal((await low(admin)).length, 1, 'the full role sees everything');
  await srv.sql(`UPDATE roles SET permissions = json_set(permissions, '$."packaging.order"', json('true')) WHERE key = 'shift_lead'`);

  // refilled by a BT: at the minimum it closes by itself; under it again (used at packing): a new one
  ok(await bt(10));
  assert.equal((await low(lead)).length, 0);
  const closed = await srv.query("SELECT status, decision FROM todos WHERE kind = 'packaging_low' AND ref_id = ?", box.id);
  assert.deepEqual(closed.map((t) => t.status), ['closed']);
  assert.match(closed[0].decision, /50 db/);
  await srv.sql(`UPDATE packaging_stock SET qty = 10 WHERE location_id = ${loc.id}`);
  ok(await lead.patch(`/api/packaging/${box.id}`, { list_price: 98 }));
  assert.equal((await low(lead)).length, 1);
  // the minimum taken off closes it too
  ok(await lead.patch(`/api/packaging/${box.id}`, { alert_qty: null }));
  assert.equal((await low(lead)).length, 0);
});
