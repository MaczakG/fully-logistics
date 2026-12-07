// Betárolás (BT1-BT9): weigh first, units with labels (pallet, box, mixed), the location suggestion
// (full pallet to a pallet place, shelf where the article is, else empty), a pallet place holds one
// unit, another location than suggested needs a confirmation, pieces to a pick face (EAN checked),
// an article without EAN only to its own pick face; the item and the receipt line end up stored.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';

let srv;
let op;
let admin;
const items = {};
before(async () => {
  srv = await startServer();
  admin = await srv.admin();
  await srv.seedBasics();
  op = await srv.userWithRole('operator', 'op@example.com');
  await srv.sql("INSERT INTO locations (id, code, zone, kind, seq) VALUES (34, 'A-01-05', 'A', 'pickface', 34)");
  await admin.post('/api/products', { client_id: 102, sku: 'KG-2004', name: 'Horgolt alátét', storage_mode: 'piece', weight_g: 50 });

  const receive = async (clientId, note, lines) => {
    const rc = (await op.post('/api/receipts', { client_id: clientId, delivery_note: note })).data;
    for (const l of lines) {
      const r = await op.post(`/api/receipts/${rc.id}/lines`, l);
      assert.equal(r.status, 200, JSON.stringify(r.data));
    }
    assert.equal((await op.post(`/api/receipts/${rc.id}/close`, {})).status, 200);
  };
  await receive(101, 'SZL-1', [
    { product_id: 1001, unit_type: 'pallet', qty: 1, note_qty: 48, lot: 'P1', expiry: '2027-06-30' },
    { product_id: 1002, unit_type: 'box', qty: 2, note_qty: 18, lot: 'B1', expiry: '2028-01-31' },
    { product_id: 1002, unit_type: 'box', qty: 1, note_qty: 18, lot: 'B2', expiry: '2028-03-31' },
    { product_id: 1003, unit_type: 'piece', qty: 30, note_qty: 30, lot: 'C1', expiry: '2028-02-28' },
  ]);
  const kg2004 = (await srv.query("SELECT id FROM products WHERE sku = 'KG-2004'"))[0].id;
  await receive(102, 'SZL-2', [
    { product_id: 1103, unit_type: 'piece', qty: 10, note_qty: 10 },
    { product_id: kg2004, unit_type: 'piece', qty: 5, note_qty: 5 },
  ]);
  for (const it of (await op.get('/api/putaway')).data.items) items[`${it.sku}/${it.lot}`] = it;
});
after(async () => { await srv.stop(); });

const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };

test('the list: every item with its 24-hour deadline', async () => {
  const list = ok(await op.get('/api/putaway'));
  assert.equal(list.items.length, 6);
  assert.ok(list.items.every((i) => i.source_number.startsWith('AT-') && i.deadline_at));
  assert.deepEqual(Object.keys(items).sort(), ['KB-1001/P1', 'KB-1002/B1', 'KB-1002/B2', 'KB-1003/C1', 'KG-2003/', 'KG-2004/']);
  assert.equal(ok(await op.get('/api/home')).counts.putaway, 6);
  // one BT per receipt: its items are the lines received, told apart by article and LOT
  const docs = ok(await op.get('/api/putaways')).items;
  assert.deepEqual(docs.map((b) => [b.client_id, b.source_number.slice(0, 3), b.items, b.stored, b.status]), [[101, 'AT-', 4, 0, 'waiting'], [102, 'AT-', 2, 0, 'waiting']]);
  assert.ok(docs.every((b) => /^BT-\d{4}-\d{5}$/.test(b.number) && b.deadline_at));
  assert.match(docs[0].articles, /^KB-1001 [^,]+, KB-1002 [^,]+, KB-1003 /, 'every article once');
  assert.equal(docs[0].to_label, 4, '1 pallet and 3 boxes to label');
  assert.equal(ok(await op.get('/api/home')).counts.putaways, 2);
  assert.deepEqual(ok(await op.get('/api/putaways?q=KG-2004')).items.map((b) => b.id), [docs[1].id], 'found by an article of it');
  const [{ receipt_id: receiptId }] = await srv.query('SELECT receipt_id FROM receipt_lines WHERE id = ?', items['KB-1001/P1'].source_id);
  const receipt = ok(await op.get(`/api/receipts/${receiptId}`));
  assert.deepEqual(receipt.putaways.map((b) => b.number), [docs[0].number], 'the receipt links its BT');
});

test('weigh first: the article without weight cannot be put away, measuring closes the to-do', async () => {
  const it = items['KB-1003/C1'];
  const todo = await srv.query("SELECT status FROM todos WHERE kind = 'weight_missing' AND ref_id = 1003");
  assert.deepEqual(todo, [{ status: 'open' }], 'opened when the receipt was closed');
  const r = await op.post(`/api/putaway/${it.id}/store`, { location: 'A-01-02', qty: 5 });
  assert.equal(r.status, 409);
  assert.equal(r.data.error.code, 'weight_missing');
  ok(await op.post('/api/products/1003/weight', { weight_g: 145 }));
  assert.equal((await srv.query("SELECT status FROM todos WHERE kind = 'weight_missing' AND ref_id = 1003"))[0].status, 'closed');
});

test('BT2-BT4: a full pallet goes to an empty pallet place; another place needs a confirmation', async () => {
  const it = items['KB-1001/P1'];
  assert.equal((await op.post(`/api/putaway/${it.id}/units`, { contents: [] })).status, 400, 'the pieces are typed in');
  const unit = ok(await op.post(`/api/putaway/${it.id}/units`, { contents: [{ item_id: it.id, qty: 48 }] }));
  assert.match(unit.code, /^E-\d{6}$/);
  assert.equal(unit.location_kind, 'putaway');
  assert.equal((await op.post(`/api/putaway/${it.id}/units`, { contents: [{ item_id: it.id, qty: 48 }] })).status, 409, 'one pallet, one unit');

  const scanned = ok(await op.post('/api/units/scan', { code: unit.code.toLowerCase() }));
  assert.equal(scanned.suggestion.code, 'P-01-02', 'full pallet: the first empty pallet place');
  assert.equal((await op.post(`/api/units/${unit.id}/store`, { location: 'P-01-01' })).status, 400, 'a pallet place holds one unit');
  assert.equal((await op.post(`/api/units/${unit.id}/store`, { location: 'A-01-01' })).status, 400, 'not a pallet place or shelf');
  const differ = await op.post(`/api/units/${unit.id}/store`, { location: 'P-02-01' });
  assert.equal(differ.status, 409);
  assert.equal(differ.data.error.code, 'needs_confirm');
  assert.equal(differ.data.error.fields.suggestion, 'P-01-02');
  ok(await op.post(`/api/units/${unit.id}/store`, { location: 'P-02-01', confirm: true }));

  const st = await srv.query('SELECT location_id, status, qty, lot FROM stock WHERE unit_id = ?', unit.id);
  assert.deepEqual(st, [{ location_id: 12, status: 'available', qty: 48, lot: 'P1' }]);
  assert.equal((await srv.query('SELECT status FROM putaway_items WHERE id = ?', it.id))[0].status, 'stored');
  assert.equal((await srv.query('SELECT status FROM receipt_lines WHERE id = ?', it.source_id))[0].status, 'stored');
  assert.equal((await op.post('/api/units/scan', { code: unit.code })).status, 400, 'already on its place');
  const mv = await srv.query("SELECT from_location_id, to_location_id, qty FROM movements WHERE reason = 'putaway' AND unit_id = ?", unit.id);
  assert.deepEqual(mv, [{ from_location_id: 1, to_location_id: 12, qty: 48 }]);
});

test('boxes: a mixed unit, a shelf first, then the shelf where the article already is', async () => {
  const a = items['KB-1002/B1'];
  const b = items['KB-1002/B2'];
  const mixed = ok(await op.post(`/api/putaway/${a.id}/units`, { contents: [{ item_id: a.id, qty: 20 }, { item_id: b.id, qty: 10 }] }));
  assert.equal(mixed.contents.length, 2);
  assert.ok(mixed.contents.every((c) => c.status === 'putaway'));
  const list = ok(await op.get('/api/putaway'));
  assert.deepEqual(list.units.map((u) => u.code), [mixed.code], 'labelled, waiting on the putaway zone');
  assert.deepEqual(ok(await op.get(`/api/putaway?q=${mixed.code}`)).units.map((u) => u.code), [mixed.code], 'the search finds it by its label');
  assert.deepEqual(ok(await op.get('/api/putaway?q=nincs-ilyen')).units, [], 'and leaves it out otherwise');
  assert.deepEqual([list.units[0].client_code, list.units[0].contents[0].source_number.slice(0, 3)], ['KUTYA', 'AT-']);
  assert.ok(!list.items.some((i) => i.id === b.id), 'B2 has no unit left to label');
  // the item's boxes so far, one row each: labelled, waiting for its place
  const boxes = ok(await op.get(`/api/putaway/${a.id}`)).units;
  assert.deepEqual(boxes.map((u) => [u.code, u.waiting_qty, u.stored_at, u.location]), [[mixed.code, 20, null, 'BETAROLAS']]);

  assert.equal(ok(await op.post('/api/units/scan', { code: mixed.code })).suggestion.code, 'B-01-01', 'box: an empty shelf first');
  ok(await op.post(`/api/units/${mixed.id}/store`, { location: 'B-01-01' }));
  assert.equal((await srv.query('SELECT status FROM putaway_items WHERE id = ?', b.id))[0].status, 'stored');
  assert.equal((await srv.query('SELECT status FROM putaway_items WHERE id = ?', a.id))[0].status, 'waiting', 'one more box of B1');

  const second = ok(await op.post(`/api/putaway/${a.id}/units`, { contents: [{ item_id: a.id, qty: 20 }] }));
  assert.equal(ok(await op.post('/api/units/scan', { code: second.code })).suggestion.code, 'B-01-01', 'where the article already is');
  ok(await op.post(`/api/units/${second.id}/store`, { location: 'B-01-01' }));
  assert.equal((await srv.query('SELECT status FROM putaway_items WHERE id = ?', a.id))[0].status, 'stored');
  // the BT adatlap: every box of an item with its pieces, where it went, when
  const sheet = ok(await admin.get(`/api/putaways/${a.putaway_id}`));
  const units = sheet.items.find((x) => x.id === a.id).units;
  assert.deepEqual(units.map((u) => [u.code, u.stored_qty, u.stored_to, u.waiting_qty]), [[mixed.code, 20, 'B-01-01', 0], [second.code, 20, 'B-01-01', 0]]);
  assert.ok(units.every((u) => u.stored_at && u.stored_by));
  assert.deepEqual(sheet.items.find((x) => x.id === b.id).units.map((u) => [u.code, u.stored_qty]), [[mixed.code, 10]], 'a mixed box: the pieces of this item');
  assert.deepEqual(sheet.items.find((x) => x.id === a.id).places, [{ code: 'B-01-01', qty: 40 }]);
});

test('BT5-BT8: pieces with EAN to the pick face where the article is, in parts', async () => {
  const it = items['KB-1003/C1'];
  const d = ok(await op.get(`/api/putaway/${it.id}`));
  assert.equal(d.suggestion.code, 'A-01-02');
  assert.equal((await op.post(`/api/putaway/${it.id}/product`, { code: '5990000010015' })).status, 400, 'another article');
  ok(await op.post(`/api/putaway/${it.id}/product`, { code: '5990000010039' }));
  assert.equal((await op.post(`/api/putaway/${it.id}/store`, { location: 'A-01-02', qty: 31 })).status, 400, 'more than received');
  assert.equal((await op.post(`/api/putaway/${it.id}/store`, { location: 'B-01-02', qty: 5 })).status, 400, 'not a pick face');
  assert.equal(ok(await op.post(`/api/putaway/${it.id}/store`, { location: 'A-01-02', qty: 20 })).remaining, 10);
  ok(await op.post(`/api/putaway/${it.id}/store`, { location: 'A-01-02', qty: 10 }));
  const st = await srv.query("SELECT qty, lot FROM stock WHERE location_id = 31 AND lot = 'C1'");
  assert.deepEqual(st, [{ qty: 30, lot: 'C1' }], 'one row, the two parts merged');
  assert.equal((await srv.query('SELECT status FROM putaway_items WHERE id = ?', it.id))[0].status, 'stored');
});

test('BT6: an article without EAN to its own pick face only; an empty one becomes its own', async () => {
  const own = items['KG-2003/'];
  assert.equal(ok(await op.get(`/api/putaway/${own.id}`)).suggestion.code, 'A-01-04', 'its dedicated pick face');
  assert.equal((await op.post(`/api/putaway/${own.id}/store`, { location: 'A-01-01', qty: 10, confirm: true })).status, 400, 'another article is there');
  ok(await op.post(`/api/putaway/${own.id}/store`, { location: 'A-01-04', qty: 10 }));

  const fresh = items['KG-2004/'];
  assert.equal(ok(await op.get(`/api/putaway/${fresh.id}`)).suggestion.code, 'A-01-05', 'an empty pick face');
  ok(await op.post(`/api/putaway/${fresh.id}/store`, { location: 'A-01-05', qty: 5 }));
  assert.equal((await srv.query("SELECT product_id FROM locations WHERE code = 'A-01-05'"))[0].product_id, fresh.product_id, 'now its own');

  assert.equal(ok(await op.get('/api/putaway')).items.length, 0);
  assert.equal(ok(await op.get('/api/home')).counts.putaway, 0);
  const scans = await srv.query("SELECT step, ok FROM scans WHERE step LIKE 'BT%' ORDER BY id");
  assert.ok(scans.some((s) => s.step === 'BT4' && s.ok === 0) && scans.some((s) => s.step === 'BT8' && s.ok === 1));
});

test('the article page: its own stock rows and movements only', async () => {
  const stock = ok(await admin.get('/api/stock?product_id=1003')).items;
  assert.ok(stock.length && stock.every((s) => s.product_id === 1003));
  assert.equal(stock.reduce((a, s) => a + s.qty, 0), (await srv.query('SELECT SUM(qty) AS n FROM stock WHERE product_id = 1003'))[0].n);
  const moves = ok(await admin.get('/api/movements?product_id=1003')).items;
  assert.ok(moves.length && moves.every((m) => m.sku === 'KB-1003'));
  assert.ok(moves.some((m) => m.reason === 'putaway' && m.qty === 20), 'the putaway in parts');
});

test('BT numbers: one per receipt; Rendeléstörténet: the closed documents, a client sees its own', async () => {
  const bts = await srv.query('SELECT pi.number, pi.putaway_id, pw.number AS doc_number FROM putaway_items pi JOIN putaways pw ON pw.id = pi.putaway_id ORDER BY pi.id');
  assert.equal(bts.length, 6);
  assert.ok(bts.every((b) => /^BT-\d{4}-\d{5}$/.test(b.number) && b.number === b.doc_number), 'an item carries its BT number');
  assert.equal(new Set(bts.map((b) => b.number)).size, 2, 'two receipts, two BT');
  assert.equal((await srv.query("SELECT COUNT(*) AS n FROM movements WHERE reason = 'putaway' AND ref_type = 'unit'"))[0].n, 0, 'a unit putaway belongs to its BT');
  assert.deepEqual((await srv.query('SELECT status, done_at IS NOT NULL AS done FROM putaways ORDER BY id')), [{ status: 'stored', done: 1 }, { status: 'stored', done: 1 }], 'every item stored: the BT too');
  assert.deepEqual(ok(await op.get('/api/putaways')).items, [], 'none open');
  assert.equal(ok(await op.get('/api/putaways?state=closed')).items.length, 2);

  const closed = ok(await admin.get('/api/history')).items;
  assert.deepEqual([...new Set(closed.map((d) => d.type))].sort(), ['AT', 'BT']);
  assert.ok(closed.every((d) => d.closed));
  const btRows = closed.filter((d) => d.type === 'BT');
  assert.deepEqual(btRows.map((d) => [d.qty, d.qty_unit]).sort(), [[2, 'line'], [4, 'line']]);
  assert.equal(ok(await admin.get('/api/history?state=open')).items.length, 0);
  assert.deepEqual(ok(await admin.get('/api/history?type=AT&state=all')).items.map((d) => d.number).sort(), ['AT-2026-00001', 'AT-2026-00002'].map((n) => n.replace('2026', String(new Date().getFullYear()))));
  assert.equal(ok(await admin.get(`/api/history?q=${bts[0].number}`)).items.length, 1);
  assert.equal(ok(await admin.get('/api/history?q=KB-1003')).items.filter((d) => d.type === 'BT').length, 1, 'by an article of it');

  const c1 = (await srv.query("SELECT putaway_id FROM putaway_items WHERE lot = 'C1'"))[0];
  const sheet = ok(await admin.get(`/api/putaways/${c1.putaway_id}`));
  assert.equal(sheet.doc.number, bts[0].number);
  assert.deepEqual(sheet.items.map((i) => `${i.sku}/${i.lot}`), ['KB-1001/P1', 'KB-1002/B1', 'KB-1002/B2', 'KB-1003/C1'], 'article and LOT');
  assert.deepEqual(sheet.movements.filter((m) => m.lot === 'C1').map((m) => m.qty), [20, 10], 'stored in two parts');
  assert.equal((await admin.get(`/api/history/bt/${c1.putaway_id}`)).status, 400, 'a BT has its own page');
  assert.equal((await admin.get('/api/history/at/1')).status, 400, 'a receipt has its own page');
  assert.equal((await op.get('/api/history')).status, 403);

  const portal = await srv.userWithRole('client', 'portal@example.com', 'jelszo-12345', { client_id: 101 });
  const own = ok(await portal.get('/api/history?state=all')).items;
  assert.deepEqual([...new Set(own.map((d) => `${d.type}/${d.client_id}`))], ['AT/101']);
  assert.equal((await portal.get(`/api/putaways/${c1.putaway_id}`)).status, 403);
  assert.equal((await portal.get('/api/putaways')).status, 403);
});

test('BT2: a label for every box at once, pieces from the article, the broken one from receiving; BONTOTT', async () => {
  // 3 boxes of KG-2001 (4 in a box), 10 on the delivery note: the 2nd box has 2
  const rc = ok(await op.post('/api/receipts', { client_id: 102, delivery_note: 'SZL-BT2' }));
  const d = ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1101, unit_type: 'box', qty: 3, note_qty: 10 }));
  ok(await op.post(`/api/receipts/${rc.id}/lines/${d.lines[0].id}/broken`, { no: 2 }));
  ok(await op.post(`/api/receipts/${rc.id}/close`, {}));
  const it = ok(await op.get('/api/putaway')).items.find((x) => x.source_number === rc.number);
  const plan = ok(await op.get(`/api/putaway/${it.id}`)).plan;
  assert.deepEqual(plan, { size: 4, units: [{ no: 1, qty: 4, broken: false }, { no: 2, qty: 2, broken: true }, { no: 3, qty: 4, broken: false }] });

  // all at once; the 3rd turns out to hold 3 (Bontott before printing)
  assert.equal((await op.post(`/api/putaway/${it.id}/labels`, { units: [{ no: 1 }, { no: 2 }] })).status, 400, 'every label at once');
  const made = ok(await op.post(`/api/putaway/${it.id}/labels`, { units: [{ no: 1 }, { no: 2 }, { no: 3, qty: 3, broken: true }] })).units;
  assert.deepEqual(made.map((u) => [u.seq, u.broken, u.contents[0].qty, u.of_units]), [[1, 0, 4, 3], [2, 1, 2, 3], [3, 1, 3, 3]]);
  assert.equal((await srv.query('SELECT done_qty FROM putaway_items WHERE id = ?', it.id))[0].done_qty, 3);
  assert.equal((await op.post(`/api/putaway/${it.id}/labels`, { units: [] })).status, 409, 'nothing left to label');

  // a labelled box found to hold fewer on scanning: Bontott, its count corrected
  const fixed = ok(await op.post(`/api/units/${made[2].id}/broken`, { qty: 2 }));
  assert.deepEqual([fixed.broken, fixed.contents[0].qty], [1, 2]);

  // a full box picked from becomes broken by itself
  const scanned = ok(await op.post('/api/units/scan', { code: made[0].code }));
  ok(await op.post(`/api/units/${made[0].id}/store`, { location: scanned.suggestion.code }));
  const o = ok(await admin.post('/api/orders', { client_id: 102, customer_name: 'Vevő', zip: '1111', city: 'Budapest', address: 'Fő utca 1.', carrier: 'gls', lines: [{ product_id: 1101, qty: 1 }] }));
  const t = ok(await op.post('/api/picking'));
  ok(await op.post(`/api/picking/${t.id}/tote`, { order_id: o.id, code: 'T-002' }));
  const next = ok(await op.get(`/api/picking/${t.id}`)).next;
  ok(await op.post(`/api/picking/${t.id}/items/${next.id}/location`, { code: scanned.suggestion.code }));
  ok(await op.post(`/api/picking/${t.id}/items/${next.id}/product`, { code: '5990000020014' }));
  ok(await op.post(`/api/picking/${t.id}/items/${next.id}/pick`, { qty: 1, tote: 'T-002' }));
  assert.equal((await srv.query('SELECT broken FROM units WHERE id = ?', made[0].id))[0].broken, 1, '3 left of 4');

  // the BT adatlap shows every box with its count and the broken mark
  const sheet = ok(await admin.get(`/api/putaways/${it.putaway_id}`));
  assert.deepEqual(sheet.items[0].units.map((u) => [u.seq, u.broken, u.waiting_qty || u.stored_qty]), [[1, 1, 4], [2, 1, 2], [3, 1, 2]]);
});

test('Befér-e: the size of a piece against the inside of the place, with what is there already', async () => {
  const ean13 = (b) => b + ((10 - (b.split('').reduce((a, x, i) => a + Number(x) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
  const code = ean13('599000009999');
  // a location type with its inside as numbers; the size text follows
  const xs = ok(await admin.post('/api/location-types', { code: 'KIS-XS', name: 'Kispolc XS', kind: 'pickface', width_cm: 20, depth_cm: 20, height_cm: 20 }));
  const fitT = ok(await admin.post('/api/location-types', { code: 'KIS-FIT', name: 'Kispolc 36 l', kind: 'pickface', width_cm: 40, depth_cm: 30, height_cm: 30 }));
  assert.equal(fitT.size, '40x30x30 cm');
  await srv.sql(`INSERT INTO locations (id, code, zone, kind, seq, type_id) VALUES (90, 'A-09-01', 'A', 'pickface', 1, ${xs.id}), (91, 'A-09-02', 'A', 'pickface', 2, ${fitT.id})`);
  // one piece: 30 x 20 x 10 cm = 6 l; it does not fit into 20 x 20 x 20 by any turn
  const p = ok(await admin.post('/api/products', { client_id: 102, sku: 'KG-FIT', name: 'Tálca', storage_mode: 'piece', weight_g: 300, length_cm: 30, width_cm: 20, height_cm: 10, barcode: code, barcode_type: 'EAN-13' }));
  assert.deepEqual([p.length_cm, p.width_cm, p.height_cm], [30, 20, 10]);
  const receive = async (qty) => {
    const rc = ok(await op.post('/api/receipts', { client_id: 102, delivery_note: `SZL-FIT-${qty}` }));
    ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: p.id, unit_type: 'piece', qty, note_qty: qty }));
    ok(await op.post(`/api/receipts/${rc.id}/close`, {}));
    return ok(await op.get('/api/putaway')).items.find((x) => x.source_number === rc.number);
  };
  const it = await receive(5);
  const d = ok(await op.get(`/api/putaway/${it.id}`));
  assert.equal(d.suggestion.code, 'A-09-02', 'A-09-01 is passed over: a piece does not fit');
  assert.match(d.suggestion.reason, /Befér: 30 l a 36 l-ből/);
  ok(await op.post(`/api/putaway/${it.id}/product`, { code }));
  const tooSmall = await op.post(`/api/putaway/${it.id}/store`, { location: 'A-09-01', qty: 1 });
  assert.equal(tooSmall.status, 409);
  assert.match(tooSmall.data.error.message, /KG-FIT egy darabja \(30 × 20 × 10 cm\) nem fér be a helyre \(20 × 20 × 20 cm\)/);
  ok(await op.post(`/api/putaway/${it.id}/store`, { location: 'A-09-02', qty: 5 }));

  // 3 more: 30 l there + 18 l > 36 l; the suggestion is another place, A-09-02 needs a confirmation
  const it2 = await receive(3);
  const s2 = ok(await op.get(`/api/putaway/${it2.id}`)).suggestion;
  assert.ok(!s2 || s2.code !== 'A-09-02', 'not where it does not fit');
  ok(await op.post(`/api/putaway/${it2.id}/product`, { code }));
  const full = await op.post(`/api/putaway/${it2.id}/store`, { location: 'A-09-02', qty: 3 });
  assert.equal(full.status, 409);
  assert.equal(full.data.error.code, 'needs_confirm');
  assert.match(full.data.error.message, /Nem fér be: a helyen már 30 l van, az új áru 18 l, a hely 36 l/);
  ok(await op.post(`/api/putaway/${it2.id}/store`, { location: 'A-09-02', qty: 3, confirm: true }), 'the sizes may be rough: accepted on confirmation');

  // a size typed in as text before becomes the numbers (migration 0011)
  const sql = (await import('node:fs')).readFileSync(new URL('../migrations/0011_sizes.sql', import.meta.url), 'utf8');
  await srv.sql("INSERT INTO location_types (id, code, name, kind, size) VALUES (900, 'EUR-OLD', 'Régi raklaphely', 'pallet', '120 x 80 x 180 cm')");
  await srv.sql(sql.slice(sql.indexOf('UPDATE location_types')));
  assert.deepEqual(Object.values((await srv.query('SELECT width_cm, depth_cm, height_cm FROM location_types WHERE id = 900'))[0]), [120, 80, 180]);
});

test('Csomagolóanyag betárolása: a packaging supplier brings packaging onto packaging locations with a BT of its own', async () => {
  const lead = await srv.userWithRole('shift_lead', 'lead-pk@example.com');
  const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
  // the partner type: a supplier stays off the client pickers and billing; a client with goods stays a client
  const sup = ok(await admin.post('/api/clients', { code: 'FROG', name: 'Frogpack Kft.', kind: 'packaging' }));
  assert.equal(sup.kind, 'packaging');
  const names = async (path) => ok(await admin.get(path)).items.map((c) => c.name);
  assert.ok(!(await names('/api/lookup/clients')).includes('Frogpack Kft.'));
  assert.deepEqual(await names('/api/lookup/clients?kind=packaging'), ['Frogpack Kft.']);
  assert.ok((await names('/api/lookup/clients?kind=all')).includes('Frogpack Kft.'));
  assert.ok(!ok(await admin.get('/api/billing')).items.some((m) => m.client_id === sup.id), 'not billed');
  const r409 = await admin.patch('/api/clients/101', { kind: 'packaging' });
  assert.equal(r409.status, 409);
  assert.ok(r409.data.error.fields.kind);

  ok(await admin.post('/api/locations', { code: 'ANYAG-02', kind: 'packaging' }));
  const l2 = (await srv.query("SELECT id FROM locations WHERE code = 'ANYAG-02'"))[0].id;
  const put = (body, who = lead) => who.post('/api/putaways/packaging', body);
  // the errors, row by row: not a supplier, a shelf, a place another packaging holds, a bad count
  let r = await put({ client_id: 101, lines: [{ packaging_id: 1, qty: 10, location_id: 7 }] });
  assert.equal(r.status, 400);
  assert.ok(r.data.error.fields.client_id, 'a client is not a supplier');
  r = await put({ client_id: sup.id, lines: [{ packaging_id: 2, qty: 10, location_id: 7 }, { packaging_id: 1, qty: 0, location_id: 7 }, { packaging_id: 1, qty: 5, location_id: 20 }] });
  assert.deepEqual(r.data.error.fields, { location_id_0: 'Ezen a helyen Doboz S van.', qty_1: 'Egész szám, legalább 1.', location_id_2: 'Válassz csomagolóanyag-helyet.' });
  assert.equal((await put({ client_id: sup.id, lines: [] })).status, 400);
  const portal = await srv.userWithRole('client', 'c-pk@example.com', 'jelszo-12345', { client_id: 101 });
  assert.equal((await put({ client_id: sup.id, lines: [{ packaging_id: 1, qty: 5, location_id: 7 }] }, portal)).status, 403);

  // Doboz S onto its own place (added to the 500 there), Doboz M onto the free ANYAG-02
  const made = ok(await put({ client_id: sup.id, lines: [{ packaging_id: 1, qty: 200, location_id: 7 }, { packaging_id: 2, qty: 150, location_id: l2 }] }));
  assert.match(made.number, /^BT-/);
  const stock = await srv.query('SELECT location_id, packaging_id, qty FROM packaging_stock ORDER BY location_id');
  assert.deepEqual(stock.map((s) => [s.location_id, s.packaging_id, s.qty]), [[7, 1, 700], [l2, 2, 150]]);
  // its sheet: stored, the supplier, the lines; not on the open list; in Rendeléstörténet among the closed ones
  const sheet = ok(await lead.get(`/api/putaways/${made.id}`));
  assert.deepEqual([sheet.doc.status, sheet.doc.source_type, sheet.doc.client_name, sheet.doc.items, sheet.doc.stored, sheet.doc.created_by_name],
    ['stored', 'packaging', 'Frogpack Kft.', 2, 2, 'Teszt shift_lead']);
  assert.deepEqual(sheet.packaging.map((l) => [l.name, l.qty, l.location_code]), [['Doboz S', 200, 'ANYAG-01'], ['Doboz M', 150, 'ANYAG-02']]);
  assert.deepEqual(sheet.items, []);
  assert.ok(!ok(await lead.get('/api/putaways')).items.some((b) => b.id === made.id));
  assert.equal(ok(await lead.get('/api/putaways?state=closed&q=Doboz%20M')).items[0].id, made.id);
  const hist = ok(await lead.get(`/api/history?type=BT&client_id=${sup.id}&state=all`)).items;
  assert.deepEqual(hist.map((h) => [h.number, h.article, h.qty]), [[made.number, 'Doboz S, Doboz M', 2]]);
  assert.ok(hist[0].user_name);
  const packs = ok(await lead.get('/api/packaging')).items;
  assert.equal(packs.find((p) => p.id === 2).locations, 'ANYAG-02');
});
