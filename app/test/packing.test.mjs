// Csomagolás és kiadás (CS1-CS8): the tote opens the order, every piece scanned (without EAN chosen
// from the list), too many or a foreign article stops, a mismatch sends the rest back to picking (same tote, same package),
// the packaging location scanned, the weight worked out (no weighing) and checked against the
// courier's limit, the parcel numbers (courier API or typed in), the dispatch location, the
// handover with the driver's name, plate and signature: shipped, out of stock. Courier accounts in Beállítások.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';

const SIG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAYACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD06iioLy9tLCIS311BbRltoeaQICfTJ78H8qAJ6bLJHDE8szrHGilndjgKB1JPYVjNqmp38pi0fTmijVsPeahG0SD7pO2Lh3OC3XaMjqae3h63u5xPrM8upMuCsM2BbxthslYhwfvHltxAxz3oAd/bkdxcRQ6Vaz6grsN1xEMQIu5Qx8w/KxAJ4XccqQcUVrUUAZk/9tXF/JDB9ms7JPl89syzS5CnKLwqYywy27kD5cdSx0GytLr7bJ5t5fHP+lXTb5ACWOF7IPmIwoAxRRQBp0UUUAFFFFAH/9k=';

let srv;
let admin;
let lead;
let op;
before(async () => {
  srv = await startServer();
  admin = await srv.admin();
  await srv.seedBasics();
  lead = await srv.userWithRole('shift_lead', 'lead@example.com');
  op = await srv.userWithRole('operator', 'op@example.com');
  // packaging list prices and a 20 % markup: the client pays list + 20 % (CS5); client 102 has its
  // own 50 % on its Tarifák tab
  await srv.sql('UPDATE packaging SET list_price = CASE id WHEN 1 THEN 300 WHEN 2 THEN 455 ELSE 12.5 END');
  // Doboz S has 500 at ANYAG-01 and a minimum of 500: the first box used makes it low (CS5)
  await srv.sql('UPDATE packaging SET alert_qty = 500 WHERE id = 1');
  ok(await admin.put('/api/billing-settings', { vat_pct: 27, due_days: 8, packaging_markup_pct: 20 }));
  ok(await admin.put('/api/clients/102/packaging-markup', { pct: 50 }));
});
after(async () => { await srv.stop(); });

const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const EAN = { 'KB-1001': '5990000010015', 'KB-1003': '5990000010039', 'KG-2002': '5990000020021' };
const customer = { customer_name: 'Kiss Anna', zip: '1111', city: 'Budapest', address: 'Fő utca 1.', phone: '+36301112222' };
const stockAt = async (code) => srv.query('SELECT p.sku, s.qty FROM stock s JOIN products p ON p.id = s.product_id JOIN locations l ON l.id = s.location_id WHERE l.code = ? AND s.qty > 0 ORDER BY p.sku', code);

// An order picked into its tote (KS1-KS5), ready for packing.
async function pickedOrder(client, carrier, lines, tote) {
  const o = ok(await lead.post('/api/orders', { client_id: client, carrier, ...customer, lines }));
  assert.equal(o.status, 'pickable');
  let t = ok(await op.post('/api/picking'));
  ok(await op.post(`/api/picking/${t.id}/tote`, { order_id: o.id, code: tote }));
  t = ok(await op.get(`/api/picking/${t.id}`));
  while (t.next) {
    const it = t.next;
    const base = `/api/picking/${t.id}/items/${it.id}`;
    const loc = ok(await op.post(`${base}/location`, { code: it.location }));
    if (!loc.identified) ok(await op.post(`${base}/product`, { code: EAN[it.sku] }));
    t = ok(await op.post(`${base}/pick`, { qty: it.qty, tote }));
  }
  ok(await op.post(`/api/picking/${t.id}/finish`, {}));
  return o;
}

let first;
test('CS1-CS3: the tote opens the order, every piece scanned', async () => {
  first = await pickedOrder(102, 'gls', [{ product_id: 1102, qty: 2 }, { product_id: 1103, qty: 1 }], 'T-001');
  assert.equal((await op.post('/api/packing/open', { code: 'T-002' })).status, 400, 'nothing in that tote');
  const toteOf = async () => {
    const t = ok(await lead.get('/api/totes')).items.find((x) => x.code === 'T-001');
    return [t.state, t.worker];
  };
  assert.deepEqual(await toteOf(), ['picked', null], 'Csomagolásra vár, nobody on it');
  let d = ok(await op.post('/api/packing/open', { code: 'T-001' }));
  assert.deepEqual([d.id, d.status, d.complete], [first.id, 'packing', false]);
  assert.deepEqual(await toteOf(), ['packing', 'Teszt operator'], 'the packer scanned it: Csomagolás alatt, the packer on it');
  d = ok(await op.post(`/api/packing/${first.id}/scan`, { code: EAN['KG-2002'] }));
  d = ok(await op.post(`/api/packing/${first.id}/scan`, { code: EAN['KG-2002'] }));
  assert.equal((await op.post(`/api/packing/${first.id}/scan`, { code: EAN['KG-2002'] })).status, 400, 'more than ordered');
  assert.equal((await op.post(`/api/packing/${first.id}/scan`, { code: '5990000020014' })).status, 400, 'not in the order');
  assert.equal((await op.post(`/api/packing/${first.id}/choose`, { product_id: 1102 })).status, 400, 'an article with EAN is scanned');
  d = ok(await op.post(`/api/packing/${first.id}/choose`, { product_id: 1103 }));
  assert.equal(d.complete, true);
  assert.deepEqual(d.packages[0].items.map((i) => [i.sku, i.qty]).sort(), [['KG-2002', 2], ['KG-2003', 1]]);
});

test('CS5: the packaging location, the weight worked out', async () => {
  assert.equal((await op.post(`/api/packing/${first.id}/close-package`)).status, 409, 'packaging first');
  assert.equal((await op.post(`/api/packing/${first.id}/packaging`, { code: 'B-01-01' })).status, 400);
  ok(await op.post(`/api/packing/${first.id}/packaging`, { code: 'ANYAG-01' }));
  assert.equal((await srv.query('SELECT qty FROM packaging_stock WHERE location_id = 7'))[0].qty, 499, 'one box used');
  const d = ok(await op.post(`/api/packing/${first.id}/close-package`));
  assert.equal(d.packages[0].weight_g, 2 * 1200 + 80 + 120, 'articles + box, no weighing');
  assert.equal(d.packages[0].packaging, 'Doboz S');
});

test('CS6-CS8: parcel number, dispatch location, handover with signature', async () => {
  const label = await op.post(`/api/packing/${first.id}/label`);
  assert.equal(label.status, 409, 'no GLS account: the parcel number is typed in');
  assert.match(label.data.error.message, /GLS fiók nincs beállítva/);
  assert.equal((await op.post(`/api/packing/${first.id}/tracking`, { numbers: ['A', 'B'] })).status, 400, 'one per package');
  let d = ok(await op.post(`/api/packing/${first.id}/tracking`, { numbers: ['GLS0001'] }));
  assert.equal(d.labelled, true);
  assert.equal((await op.post(`/api/packing/${first.id}/dispatch`, { code: 'KIADO-FOXPOST' })).status, 400, 'another courier\'s place');
  // a webshop order whose connection sends the packed status (switched off here: the sync sends it later)
  await srv.sql(`INSERT INTO webshop_connections (id, client_id, platform, shop_url, settings, active) VALUES (90, 102, 'woocommerce', 'https://bolt.example.hu', '{"packed_status":"ready-to-ship"}', 0);
    INSERT INTO webshop_orders (order_id, connection_id, remote_id, remote_number) VALUES (${first.id}, 90, '900', '900')`);
  d = ok(await op.post(`/api/packing/${first.id}/dispatch`, { code: 'KIADO-GLS' }));
  assert.equal(d.status, 'packed');
  assert.deepEqual(await srv.query('SELECT stage, stage_sent FROM webshop_orders WHERE order_id = ?', first.id), [{ stage: 'packed', stage_sent: '' }], 'packed: queued for the shop');
  assert.deepEqual(await stockAt('T-001'), [], 'the tote is free');
  assert.deepEqual(await stockAt('KIADO-GLS'), [{ sku: 'KG-2002', qty: 2 }, { sku: 'KG-2003', qty: 1 }]);
  assert.equal(ok(await op.get('/api/home')).counts.handover, 1);

  // the desktop Átadások page (view only): the parcel waiting, by courier
  const list = ok(await lead.get('/api/handovers?carrier=gls&status=open'));
  assert.deepEqual(list.parcels.map((p) => [p.number, p.tracking_number, p.location]), [[first.number, 'GLS0001', 'KIADO-GLS']]);
  assert.equal(ok(await lead.get('/api/handovers?carrier=dpd&status=open')).parcels.length, 0, 'another courier');
  let h = ok(await op.get('/api/handovers/carrier/gls'));
  assert.deepEqual([h.waiting.length, h.scanned.length], [1, 0]);
  assert.equal((await op.post('/api/handovers/scan', { carrier: 'gls', code: 'XXX' })).status, 400);
  assert.equal((await op.post('/api/handovers/scan', { carrier: 'foxpost', code: 'GLS0001' })).status, 400, 'another courier');
  h = ok(await op.post('/api/handovers/scan', { carrier: 'gls', code: 'GLS0001' }));
  assert.deepEqual([h.waiting.length, h.scanned.length], [0, 1]);
  assert.match(h.handover.number, /^FA-\d{4}-\d{5}$/);
  assert.equal(ok(await lead.get('/api/handovers?carrier=gls&status=open')).parcels.length, 0, 'on the handover in progress now');
  assert.equal((await op.post(`/api/handovers/${h.handover.id}/close`, { signature: SIG })).status, 400, 'the driver\'s name and plate');
  assert.equal((await op.post(`/api/handovers/${h.handover.id}/close`, { driver_name: 'Kiss Péter', plate: 'abc-123' })).status, 400, 'the driver signs');
  const closed = ok(await op.post(`/api/handovers/${h.handover.id}/close`, { driver_name: 'Kiss Péter', plate: 'abc 123', signature: SIG }));
  const fa = (await srv.query('SELECT driver_name, plate FROM handovers WHERE id = ?', h.handover.id))[0];
  assert.deepEqual([fa.driver_name, fa.plate], ['Kiss Péter', 'ABC 123']);
  assert.deepEqual([closed.status, closed.orders, closed.packages], ['closed', 1, 1]);
  const pdf = await op.get(`/api/documents/${closed.list_id}`, { raw: true });
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  assert.equal((await srv.query('SELECT status FROM orders WHERE id = ?', first.id))[0].status, 'shipped');
  assert.deepEqual(await stockAt('KIADO-GLS'), [], 'out of stock');
  const mv = await srv.query("SELECT SUM(qty) AS n FROM movements WHERE reason = 'ship' AND ref_id = ?", first.id);
  assert.equal(mv[0].n, 3);
});

test('CS4: a missing piece: to-do, the rest is picked again, packing goes on', async () => {
  const o = await pickedOrder(102, 'gls', [{ product_id: 1102, qty: 3 }], 'T-002');
  ok(await op.post('/api/packing/open', { code: 'T-002' }));
  ok(await op.post(`/api/packing/${o.id}/scan`, { code: EAN['KG-2002'] }));
  ok(await op.post(`/api/packing/${o.id}/scan`, { code: EAN['KG-2002'] }));
  assert.equal((await op.post(`/api/packing/${o.id}/label`)).status, 409, 'not complete');
  const m = ok(await op.post(`/api/packing/${o.id}/mismatch`, { note: 'Csak kettő volt a rekeszben.' }));
  assert.equal(m.status, 'pickable');
  assert.deepEqual(await stockAt('T-002'), [{ sku: 'KG-2002', qty: 2 }], 'the missing piece went out of the tote');
  assert.equal((await srv.query("SELECT status FROM todos WHERE kind = 'packing_mismatch' AND ref_id = ?", o.id))[0].status, 'open');
  const res = await srv.query('SELECT r.qty FROM reservations r JOIN order_lines l ON l.id = r.order_line_id WHERE l.order_id = ?', o.id);
  assert.deepEqual(res, [{ qty: 1 }], 'only the missing piece is reserved');

  // picked again into the same tote, without a tote scan: one order, one tote, one package
  let t = ok(await op.post('/api/picking'));
  assert.deepEqual(t.totes_missing, [], 'no tote to choose');
  assert.deepEqual([t.orders[0].tote, t.orders[0].again], ['T-002', true]);
  assert.deepEqual(t.items.map((i) => i.qty), [1]);
  const it = t.next;
  ok(await op.post(`/api/picking/${t.id}/items/${it.id}/location`, { code: it.location }));
  ok(await op.post(`/api/picking/${t.id}/items/${it.id}/product`, { code: EAN['KG-2002'] }));
  ok(await op.post(`/api/picking/${t.id}/items/${it.id}/pick`, { qty: 1, tote: 'T-002' }));
  ok(await op.post(`/api/picking/${t.id}/finish`, {}));
  assert.deepEqual(await stockAt('T-002'), [{ sku: 'KG-2002', qty: 3 }]);
  const d = ok(await op.post('/api/packing/open', { code: 'T-002' }));
  assert.deepEqual(d.totes, ['T-002']);
  assert.deepEqual(d.lines.map((l) => [l.packed_qty, l.qty]), [[2, 3]], 'what was packed stays');
  const done = ok(await op.post(`/api/packing/${o.id}/scan`, { code: EAN['KG-2002'] }));
  assert.equal(done.complete, true);
  assert.deepEqual(done.packages.map((p) => p.items.map((i) => i.qty)), [[3]], 'the same package');
});

test('CS5: one order is one package: it closes with every item in it; over the weight limit it waits for approval', async () => {
  const o = await pickedOrder(101, 'foxpost', [{ product_id: 1001, qty: 3 }], 'T-001');
  ok(await op.post('/api/packing/open', { code: 'T-001' }));
  for (let i = 0; i < 2; i++) ok(await op.post(`/api/packing/${o.id}/scan`, { code: EAN['KB-1001'] }));
  ok(await op.post(`/api/packing/${o.id}/packaging`, { code: 'ANYAG-01' }));
  const early = await op.post(`/api/packing/${o.id}/close-package`);
  assert.equal(early.status, 409, 'not every item in it');
  assert.match(early.data.error.message, /egy csomag/);
  ok(await op.post(`/api/packing/${o.id}/scan`, { code: EAN['KB-1001'] }));
  const d = ok(await op.post(`/api/packing/${o.id}/close-package`));
  assert.match(d.warning, /Foxpost súlyhatára \(25 kg\): jóváhagyásra vár/);
  assert.deepEqual(d.packages.map((p) => p.weight_g), [3 * 12100 + 120]);
  assert.deepEqual([d.approval_pending, d.packages[0].overweight], [true, true]);
  // no label (nor parcel numbers by hand) before the approval
  for (const r of [await op.post(`/api/packing/${o.id}/label`), await op.post(`/api/packing/${o.id}/tracking`, { numbers: ['FOX1'] })]) {
    assert.equal(r.status, 409);
    assert.match(r.data.error.message, /jóváhagyás után/);
  }
  // the to-do: for those with the right packing.overweight; approved with its button, not closed by hand
  const overweight = async (who) => ok(await who.get('/api/todos?kind=overweight')).items.filter((t) => t.ref_id === o.id);
  const [todo] = await overweight(lead);
  assert.match(todo.title, /^Túlsúlyos csomag: .* \(36,42 kg\)$/);
  assert.equal((await lead.post(`/api/todos/${todo.id}/close`, { decision: 'x' })).status, 409);
  assert.equal((await op.post(`/api/packing/${o.id}/approve-weight`)).status, 403, 'the handheld level has no such right');
  await srv.sql(`UPDATE roles SET permissions = json_set(permissions, '$."packing.overweight"', json('false')) WHERE key = 'shift_lead'`);
  assert.equal((await overweight(lead)).length, 0);
  assert.equal((await lead.post(`/api/packing/${o.id}/approve-weight`)).status, 403);
  assert.equal((await overweight(admin)).length, 1, 'the full role sees everything');
  await srv.sql(`UPDATE roles SET permissions = json_set(permissions, '$."packing.overweight"', json('true')) WHERE key = 'shift_lead'`);
  const a = ok(await lead.post(`/api/packing/${o.id}/approve-weight`));
  assert.equal(a.approval_pending, false);
  assert.ok(a.packages[0].weight_approved_at && a.packages[0].weight_approved_by_name);
  assert.equal((await lead.post(`/api/packing/${o.id}/approve-weight`)).status, 409, 'once');
  const [closed] = await srv.query("SELECT status, decision FROM todos WHERE kind = 'overweight' AND ref_id = ?", o.id);
  assert.equal(closed.status, 'closed');
  assert.match(closed.decision, /^Jóváhagyva: mehet a futárnak/);
  ok(await op.post(`/api/packing/${o.id}/tracking`, { numbers: ['FOX1'] }));
  ok(await op.post(`/api/packing/${o.id}/dispatch`, { code: 'KIADO-FOXPOST' }));
  const h = ok(await op.post('/api/handovers/scan', { carrier: 'foxpost', code: 'FOX1' }));
  ok(await op.post(`/api/handovers/${h.handover.id}/close`, { driver_name: 'Nagy Anna', plate: 'XYZ-987', signature: SIG }));
  assert.equal((await srv.query('SELECT status FROM orders WHERE id = ?', o.id))[0].status, 'shipped');
});

test('Rendeléstörténet: the picking rounds and the handovers with their sheets', async () => {
  const docs = ok(await lead.get('/api/history?state=all')).items;
  const k = docs.find((d) => d.type === 'K');
  const fa = docs.find((d) => d.type === 'FA' && d.closed);
  assert.ok(k && fa);
  const ks = ok(await lead.get(`/api/history/k/${k.id}`));
  assert.ok(ks.orders.length && ks.lines.every((l) => l.location && l.sku));
  const fs = ok(await lead.get(`/api/history/fa/${fa.id}`));
  assert.ok(fs.packages.length && fs.doc.signature_id);
  assert.ok(docs.filter((d) => d.type === 'R' && d.status === 'shipped').every((d) => d.closed));
});

test('packaging low stock: a box used under the minimum opens "Rendelni kell" (CS5)', async () => {
  const todos = ok(await lead.get('/api/todos')).items.filter((t) => t.kind === 'packaging_low');
  assert.deepEqual(todos.map((t) => [t.ref_id, t.title]), [[1, 'Rendelni kell: Doboz S (20x15x10)']]);
});

test('packaging prices: the markup and the pallet discount are set in the billing settings', async () => {
  const list = ok(await lead.get('/api/packaging'));
  assert.deepEqual(list.pricing, { markup_pct: 20, pallet_discount_pct: 10 }, 'the pallet discount defaults to 10 %');
  const s = list.items.find((p) => p.id === 2);
  assert.deepEqual([s.list_price, s.client_price, s.pallet_price], [455, 546, 409.5]);
  for (const bad of [{ packaging_markup_pct: -1 }, { packaging_pallet_discount_pct: 101 }]) {
    const r = await admin.put('/api/billing-settings', { vat_pct: 27, due_days: 8, ...bad });
    assert.equal(r.status, 400);
    assert.ok(r.data.error.fields[Object.keys(bad)[0]]);
  }
  assert.equal((await lead.put('/api/billing-settings', { packaging_markup_pct: 50 })).status, 403);
  ok(await admin.put('/api/billing-settings', { vat_pct: 27, due_days: 8, packaging_markup_pct: 20, packaging_pallet_discount_pct: 12.5 }));
  assert.equal(ok(await lead.get('/api/packaging')).items.find((p) => p.id === 1).pallet_price, 262.5);

  // the client's own markup on its Tarifák tab; empty: the general one again
  assert.deepEqual(ok(await lead.get('/api/clients/102/prices')).packaging_markup, { pct: 50, own: 50, general: 20 });
  assert.deepEqual(ok(await lead.get('/api/clients/101/prices')).packaging_markup, { pct: 20, own: null, general: 20 });
  assert.equal((await lead.put('/api/clients/102/packaging-markup', { pct: 10 })).status, 403);
  const bad = await admin.put('/api/clients/102/packaging-markup', { pct: -5 });
  assert.equal(bad.status, 400);
  assert.ok(bad.data.error.fields.pct);
  assert.deepEqual(ok(await admin.put('/api/clients/102/packaging-markup', { pct: null })), { pct: 20, own: null, general: 20 });
  assert.deepEqual(ok(await admin.put('/api/clients/102/packaging-markup', { pct: 0 })), { pct: 0, own: 0, general: 20 }, '0 % is a markup of its own');
});

test('courier accounts: required fields to switch on, secrets masked', async () => {
  const list = ok(await lead.get('/api/couriers')).items;
  assert.deepEqual(list.map((c) => c.code), ['gls', 'dpd', 'foxpost', 'mpl', 'dhl']);
  assert.equal((await op.get('/api/couriers')).status, 403);
  assert.equal((await lead.put('/api/couriers/gls', { active: true, credentials: {}, settings: {} })).status, 400);
  const saved = ok(await lead.put('/api/couriers/gls', { active: false, credentials: { username: 'fully', password: 'titkos-jelszo-123' }, settings: { client_number: '12345' } }));
  assert.equal(saved.credentials.password, 'ti••••23');
  assert.equal(Number(saved.settings.client_number), 12345);
});

test('Számlázás: packed and shipped orders leave their fees in the ledger (CS2, CS5, CS8)', async () => {
  const rows = await srv.query(`SELECT e.item, e.qty, e.unit_price, e.ref_number, e.step FROM billing_entries e WHERE e.ref_type = 'order' ORDER BY e.id`);
  const shipped = await srv.query("SELECT number FROM orders WHERE status = 'shipped' ORDER BY id");
  assert.deepEqual(rows.filter((r) => r.item === 'order_base').map((r) => r.ref_number).sort(), shipped.map((o) => o.number).sort(), 'one order fee per shipped order');
  assert.ok(rows.filter((r) => r.item === 'order_base').every((r) => r.qty === 1 && r.step === 'CS8'));
  const packaging = await srv.query("SELECT e.client_id, e.unit_price, e.step, p.list_price FROM billing_entries e JOIN packaging p ON p.name = e.note WHERE e.item = 'packaging'");
  assert.ok(packaging.length && packaging.every((r) => r.step === 'CS5'));
  for (const r of packaging) {
    const pct = r.client_id === 102 ? 50 : 20;
    assert.equal(r.unit_price, Math.round(r.list_price * (100 + pct)) / 100, `client ${r.client_id}: ${r.list_price} Ft + ${pct} %`);
  }
  const pieces = await srv.query(`SELECT o.number, SUM(l.packed_qty) AS n FROM orders o JOIN order_lines l ON l.order_id = o.id WHERE o.status IN ('packed', 'shipped') GROUP BY o.id`);
  for (const o of pieces) {
    const extra = rows.find((r) => r.item === 'extra_piece' && r.ref_number === o.number);
    if (o.n > 1) assert.equal(extra.qty, o.n - 1, `${o.number}: the pieces above the first`);
    else assert.equal(extra, undefined);
  }
});
