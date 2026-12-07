// Áruátvétel (ÁT1-ÁT9): the delivery note is required, client + code lookup, the unit is chosen,
// LOT / expiry when the client tracks them, unknown codes (shift lead), pending items, discrepancies
// with photos, damaged goods to quarantine, the protocol PDF with signatures, putaway items, the notice.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';

const JPEG_B64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAYACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD06iioLy9tLCIS311BbRltoeaQICfTJ78H8qAJ6bLJHDE8szrHGilndjgKB1JPYVjNqmp38pi0fTmijVsPeahG0SD7pO2Lh3OC3XaMjqae3h63u5xPrM8upMuCsM2BbxthslYhwfvHltxAxz3oAd/bkdxcRQ6Vaz6grsN1xEMQIu5Qx8w/KxAJ4XccqQcUVrUUAZk/9tXF/JDB9ms7JPl89syzS5CnKLwqYywy27kD5cdSx0GytLr7bJ5t5fHP+lXTb5ACWOF7IPmIwoAxRRQBp0UUUAFFFFAH/9k=';
const JPEG = Buffer.from(JPEG_B64, 'base64');
const SIG = `data:image/jpeg;base64,${JPEG_B64}`;

let srv;
let lead;
let op;
let portal;
before(async () => {
  srv = await startServer();
  await srv.admin();
  await srv.seedBasics();
  lead = await srv.userWithRole('shift_lead', 'lead@example.com');
  op = await srv.userWithRole('operator', 'op@example.com');
  portal = await srv.userWithRole('client', 'portal@example.com', 'jelszo-12345', { client_id: 101 });
});
after(async () => { await srv.stop(); });

const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const photo = async (client, clientId) => {
  const fd = new FormData();
  fd.append('file', new Blob([JPEG], { type: 'image/jpeg' }), 'foto.jpg');
  fd.append('client_id', String(clientId));
  return ok(await client.post('/api/photos', fd)).id;
};

test('ÁT2: no delivery note, no receipt', async () => {
  const r = await op.post('/api/receipts', { client_id: 101, delivery_note: '', carrier_name: 'Trans Kft.' });
  assert.equal(r.status, 400);
  assert.ok(r.data.error.fields.delivery_note);
});

test('a receipt without discrepancies: lines in the chosen unit, putaway items, the notice', async () => {
  const rc = ok(await op.post('/api/receipts', { client_id: 101, delivery_note: 'SZL-1001', carrier_name: 'Trans Kft.', plate: 'abc-123' }));
  assert.match(rc.number, /^AT-\d{4}-\d{5}$/);
  assert.equal(rc.plate, 'ABC-123');
  assert.equal(rc.status, 'receiving');

  // ÁT4: client + code; the same EAN at another client is another article
  assert.equal(ok(await op.post(`/api/receipts/${rc.id}/scan`, { code: '5990000010015' })).product.sku, 'KB-1001');
  assert.equal(ok(await op.post(`/api/receipts/${rc.id}/scan`, { code: '5990000020014' })).unknown, true, 'KONYHA\'s code at KUTYA');

  // the unit has no default, LOT and expiry are required at KUTYA
  assert.equal((await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1001, qty: 3, lot: 'L1', expiry: '2027-05-31' })).status, 400);
  const noLot = await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1001, unit_type: 'pallet', qty: 3, note_qty: 144 });
  assert.equal(noLot.status, 400);
  assert.ok(noLot.data.error.fields.lot && noLot.data.error.fields.expiry);
  assert.equal((await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1101, unit_type: 'box', qty: 3 })).status, 400, 'another client\'s article');

  // 3 boxes + 5 pieces of the same article: two lines, their sum against the delivery note (6 in a box)
  ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1002, unit_type: 'box', qty: 3, note_qty: 23, lot: 'M1', expiry: '2028-01-31' }));
  const d = ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1002, unit_type: 'piece', qty: 5, note_qty: 23, lot: 'M1', expiry: '2028-01-31' }));
  assert.deepEqual(d.lines.map((l) => [l.unit_type, l.qty, l.note_qty]), [['box', 3, 23], ['piece', 5, 23]]);
  assert.deepEqual(d.checks.map((c) => [c.sku, c.state, c.full_qty]), [['KB-1002', 'ok', 23]]);

  const closed = ok(await op.post(`/api/receipts/${rc.id}/close`, {}));
  assert.equal(closed.status, 'closed');
  assert.equal(closed.protocol_number, null, 'no discrepancy, no protocol');
  assert.equal((await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1002, unit_type: 'box', qty: 1, lot: 'M1', expiry: '2028-01-31' })).status, 409);

  const items = await srv.query('SELECT unit_type, qty, lot, status, source_type, deadline_at FROM putaway_items ORDER BY id');
  assert.deepEqual(items.map((i) => [i.unit_type, i.qty, i.lot, i.status, i.source_type]), [['box', 3, 'M1', 'waiting', 'receipt'], ['piece', 5, 'M1', 'waiting', 'receipt']]);
  const hours = (Date.parse(items[0].deadline_at) - Date.parse(closed.created_at)) / 3600000;
  assert.equal(Math.round(hours), 24, '24 hours from arrival');

  const mail = (await srv.query("SELECT to_address, subject, status, body FROM emails WHERE ref_type = 'receipt' AND ref_id = ?", rc.id))[0];
  assert.equal(mail.to_address, 'raktar@kutyabarat.example');
  assert.equal(mail.status, 'queued');
  assert.match(mail.body, /SZL-1001/);
  assert.match(mail.body, /3 doboz/);
  assert.match(mail.body, /Eltérés nem volt/);
  const moves = await srv.query("SELECT qty, to_location_id, reason FROM movements WHERE ref_type = 'receipt' AND ref_id = ?", rc.id);
  assert.deepEqual(moves.map((m) => [m.qty, m.to_location_id, m.reason]), [[3, 1, 'receipt'], [5, 1, 'receipt']]);
  const scans = await srv.query("SELECT step, code, ok FROM scans WHERE step = 'ÁT4' ORDER BY id");
  assert.deepEqual(scans.map((s) => [s.code, s.ok]), [['5990000010015', 1], ['5990000020014', 0]]);
});

test('ÁT5: an unknown code gets an article, only by the shift lead', async () => {
  const rc = ok(await op.post('/api/receipts', { client_id: 102, delivery_note: 'CMR-77' }));
  assert.equal(ok(await op.post(`/api/receipts/${rc.id}/scan`, { code: '5990000020038' })).unknown, true);
  assert.equal((await op.post(`/api/receipts/${rc.id}/codes`, { product_id: 1101, code: '5990000020038', type: 'EAN-13' })).status, 403);
  assert.equal((await lead.post(`/api/receipts/${rc.id}/codes`, { product_id: 1001, code: '5990000020038', type: 'EAN-13' })).status, 400, 'KUTYA\'s article');
  ok(await lead.post(`/api/receipts/${rc.id}/codes`, { product_id: 1101, code: '5990000020038', type: 'EAN-13' }));
  assert.equal(ok(await op.post(`/api/receipts/${rc.id}/scan`, { code: '5990000020038' })).product.sku, 'KG-2001');
});

test('pending item: photo required, a to-do, resolved by the shift lead after closing', async () => {
  const rc = ok(await op.post('/api/receipts', { client_id: 102, delivery_note: 'CMR-78' }));
  assert.equal((await op.post(`/api/receipts/${rc.id}/lines`, { pending_text: 'Kávéfőző, KF-9 felirat', unit_type: 'box', qty: 2 })).status, 400, 'photo');
  const ph = await photo(op, 102);
  const d = ok(await op.post(`/api/receipts/${rc.id}/lines`, { pending_text: 'Kávéfőző, KF-9 felirat', unit_type: 'box', qty: 2, photo_ids: [ph] }));
  const line = d.lines[0];
  assert.equal(line.status, 'pending');
  assert.deepEqual(line.photos, [ph]);
  const todo = (await srv.query("SELECT kind, status, client_id FROM todos WHERE ref_type = 'receipt_line' AND ref_id = ?", line.id))[0];
  assert.deepEqual(todo, { kind: 'pending_item', status: 'open', client_id: 102 });

  ok(await op.post(`/api/receipts/${rc.id}/close`, {}));
  assert.equal((await srv.query('SELECT COUNT(*) AS n FROM putaway_items WHERE source_id = ?', line.id))[0].n, 0, 'waits for its article');
  assert.equal((await srv.query("SELECT COUNT(*) AS n FROM putaways WHERE source_type = 'receipt' AND source_id = ?", rc.id))[0].n, 0, 'no BT without an item');

  const p = ok(await lead.post('/api/products', { client_id: 102, sku: 'KG-2009', name: 'Kávéfőző KF-9', storage_mode: 'box', weight_g: 2100 }));
  assert.equal((await op.post(`/api/receipt-lines/${line.id}/resolve`, { product_id: p.id })).status, 403);
  ok(await lead.post(`/api/receipt-lines/${line.id}/resolve`, { product_id: p.id }));
  const item = (await srv.query('SELECT product_id, unit_type, qty FROM putaway_items WHERE source_id = ?', line.id))[0];
  assert.deepEqual(item, { product_id: p.id, unit_type: 'box', qty: 2 });
  const bt = await srv.query("SELECT pw.status, pw.number = pi.number AS same FROM putaways pw JOIN putaway_items pi ON pi.putaway_id = pw.id WHERE pw.source_type = 'receipt' AND pw.source_id = ?", rc.id);
  assert.deepEqual(bt, [{ status: 'waiting', same: 1 }], 'the receipt gets its BT with the item');
  assert.equal((await srv.query("SELECT status FROM todos WHERE ref_type = 'receipt_line' AND ref_id = ?", line.id))[0].status, 'closed');
});

test('ÁT7-ÁT9: damaged goods to quarantine, protocol with signatures, the notice with the PDF', async () => {
  const rc = ok(await op.post('/api/receipts', { client_id: 101, delivery_note: 'CMR-2001', carrier_name: 'Gyors Fuvar Bt.', plate: 'XYZ-987' }));
  let d = ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1001, unit_type: 'pallet', qty: 2, note_qty: 96, lot: 'L7', expiry: '2027-08-31' }));
  const line = d.lines[0];

  assert.equal((await op.post(`/api/receipts/${rc.id}/issues`, { line_id: line.id, type: 'damaged', qty: 3, description: 'Szakadt zsák' })).status, 400, 'photo required');
  const ph = await photo(op, 101);
  d = ok(await op.post(`/api/receipts/${rc.id}/issues`, { line_id: line.id, type: 'damaged', qty: 3, description: 'Szakadt zsák, kifolyt táp', photo_ids: [ph] }));
  assert.equal(d.quarantine.location, 'Q-01', 'the least-filled quarantine location');
  ok(await op.post(`/api/receipts/${rc.id}/issues`, { line_id: line.id, type: 'shortage', qty: 4, description: 'A szállítólevél 52 zsákot ír.' }));

  // the goods must be on the quarantine location first
  assert.equal((await op.post(`/api/receipts/${rc.id}/close`, { warehouse_signature: SIG, driver_refused: true })).status, 409);
  assert.equal((await op.post(`/api/stock/${d.quarantine.stock_id}/quarantine`, { code: 'Q-02' })).status, 400, 'wrong location');
  ok(await op.post(`/api/stock/${d.quarantine.stock_id}/quarantine`, { code: 'q-01' }));
  const st = (await srv.query('SELECT status, qty, location_id, lot FROM stock WHERE id = ?', d.quarantine.stock_id))[0];
  assert.deepEqual(st, { status: 'quarantine', qty: 3, location_id: 2, lot: 'L7' });

  assert.equal((await op.post(`/api/receipts/${rc.id}/close`, {})).status, 400, 'signature');
  assert.equal((await op.post(`/api/receipts/${rc.id}/close`, { warehouse_signature: SIG })).status, 400, 'driver signature or refused');
  const closed = ok(await op.post(`/api/receipts/${rc.id}/close`, { warehouse_signature: SIG, driver_refused: true }));
  assert.match(closed.protocol_number, /^JK-\d{4}-\d{4}$/);
  assert.equal(closed.protocol_status, 'refused');
  assert.ok(closed.protocol_id && closed.warehouse_signature_id);
  assert.equal(closed.driver_signature_id, null);

  const pdf = await op.get(`/api/documents/${closed.protocol_id}`, { raw: true });
  assert.equal(pdf.status, 200);
  const bytes = Buffer.from(await pdf.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  assert.ok(bytes.includes('/DCTDecode'), 'photo and signature embedded');

  const mail = (await srv.query("SELECT subject, attachments, body FROM emails WHERE ref_type = 'receipt' AND ref_id = ?", rc.id))[0];
  assert.match(mail.subject, new RegExp(closed.protocol_number));
  assert.deepEqual(JSON.parse(mail.attachments), [closed.protocol_id, ph]);
  assert.match(mail.body, /Sérült, 3 db/);

  // the client portal sees its own receipts and protocol, not the other client's
  const mine = ok(await portal.get('/api/receipts')).items;
  assert.ok(mine.every((r) => r.client_code === 'KUTYA'));
  assert.ok(mine.some((r) => r.id === rc.id));
  assert.equal((await portal.get(`/api/documents/${closed.protocol_id}`, { raw: true })).status, 200);
  const other = ok(await op.get('/api/receipts?client_id=102')).items[0];
  assert.equal((await portal.get(`/api/receipts/${other.id}`)).status, 404);
});

test('driver signs: both signatures on the protocol', async () => {
  const rc = ok(await op.post('/api/receipts', { client_id: 102, delivery_note: 'CMR-3001' }));
  const d = ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1102, unit_type: 'piece', qty: 10, note_qty: 10 }));
  ok(await op.post(`/api/receipts/${rc.id}/issues`, { line_id: d.lines[0].id, type: 'surplus', qty: 2 }));
  const closed = ok(await op.post(`/api/receipts/${rc.id}/close`, { warehouse_signature: SIG, driver_signature: SIG }));
  assert.equal(closed.protocol_status, 'signed');
  assert.ok(closed.driver_signature_id);
  assert.equal((await op.post(`/api/receipts/${rc.id}/close`, {})).status, 409, 'closed already');
});

test('a line recorded by mistake can be deleted before closing', async () => {
  const rc = ok(await op.post('/api/receipts', { client_id: 102, delivery_note: 'CMR-4001' }));
  const d = ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1102, unit_type: 'piece', qty: 10, note_qty: 10 }));
  assert.equal(ok(await op.del(`/api/receipts/${rc.id}/lines/${d.lines[0].id}`)).lines.length, 0);
  assert.equal((await op.post(`/api/receipts/${rc.id}/close`, {})).status, 409, 'empty');
});

test('ÁT6: the delivery note against the units: all full, one broken unit to point out, a mismatch to record', async () => {
  const check = (d, productId) => d.checks.find((c) => c.product_id === productId);
  const rc = ok(await op.post('/api/receipts', { client_id: 102, delivery_note: 'SZL-AT6' }));
  // the delivery note's pieces are required
  const noNote = await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1101, unit_type: 'box', qty: 3 });
  assert.equal(noNote.status, 400);
  assert.ok(noNote.data.error.fields.note_qty);
  // KG-2001, 4 in a full box: 3 boxes, 12 on the note: every box full
  let d = ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1101, unit_type: 'box', qty: 3, note_qty: 12 }));
  assert.deepEqual([check(d, 1101).state, check(d, 1101).full_qty], ['ok', 12]);

  // KG-2002 has no box quantity: asked once and saved to the article
  const noSize = await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1102, unit_type: 'box', qty: 2, note_qty: 19 });
  assert.equal(noSize.status, 400);
  assert.ok(noSize.data.error.fields.unit_size);
  d = ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1102, unit_type: 'box', qty: 2, note_qty: 19, unit_size: 10 }));
  assert.equal((await srv.query('SELECT box_qty FROM products WHERE id = 1102'))[0].box_qty, 10);
  let c = check(d, 1102);
  assert.deepEqual([c.state, c.full_qty, c.broken.qty], ['broken', 20, 9], '20 - 10 < 19 < 20: one box of 19 - 1 x 10 = 9');
  const line = d.lines.find((l) => l.product_id === 1102);

  // KG-2003 in pieces: 5 counted, 6 on the note: a mismatch
  d = ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1103, unit_type: 'piece', qty: 5, note_qty: 6 }));
  assert.equal(check(d, 1103).state, 'mismatch');

  // closing waits for the broken box and for the discrepancy
  let blocked = await op.post(`/api/receipts/${rc.id}/close`, {});
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error.message, /KG-2002: válaszd ki a bontott egységet \(9 db\)/);
  assert.match(blocked.data.error.message, /KG-2003: a szállítólevél szerint 6 db, a beírt egységekből 5 db/);
  assert.equal((await op.post(`/api/receipts/${rc.id}/lines/${line.id}/broken`, { no: 3 })).status, 400, 'there are 2 boxes');
  d = ok(await op.post(`/api/receipts/${rc.id}/lines/${line.id}/broken`, { no: 2 }));
  c = check(d, 1102);
  assert.deepEqual([c.state, c.broken.no, c.broken.qty], ['broken_confirmed', 2, 9]);
  const l3 = d.lines.find((l) => l.product_id === 1103);
  assert.equal((await op.post(`/api/receipts/${rc.id}/lines/${l3.id}/broken`, { no: 1 })).status, 409, 'a mismatch has no broken unit');
  ok(await op.post(`/api/receipts/${rc.id}/issues`, { line_id: l3.id, type: 'shortage', qty: 1, description: 'Eggyel kevesebb jött, mint a szállítólevélen.' }));
  blocked = await op.post(`/api/receipts/${rc.id}/close`, {});
  assert.equal(blocked.status, 400, 'now only the protocol signatures are missing');
  const closed = ok(await op.post(`/api/receipts/${rc.id}/close`, { warehouse_signature: SIG, driver_refused: true }));
  assert.ok(closed.protocol_number);

  // more than the units can hold is a mismatch too
  const rc2 = ok(await op.post('/api/receipts', { client_id: 102, delivery_note: 'SZL-AT6-2' }));
  d = ok(await op.post(`/api/receipts/${rc2.id}/lines`, { product_id: 1101, unit_type: 'box', qty: 2, note_qty: 11 }));
  assert.equal(check(d, 1101).state, 'mismatch', '2 boxes of 4 cannot hold 11');
  // 3 boxes, 10 on the note: the 3rd box has 2; another line of the article and it is chosen again
  ok(await op.del(`/api/receipts/${rc2.id}/lines/${d.lines[0].id}`));
  d = ok(await op.post(`/api/receipts/${rc2.id}/lines`, { product_id: 1101, unit_type: 'box', qty: 3, note_qty: 10 }));
  d = ok(await op.post(`/api/receipts/${rc2.id}/lines/${d.lines[0].id}/broken`, { no: 3 }));
  assert.equal(check(d, 1101).state, 'broken_confirmed');
  d = ok(await op.post(`/api/receipts/${rc2.id}/lines`, { product_id: 1101, unit_type: 'piece', qty: 2, note_qty: 12 }));
  assert.deepEqual(d.lines.map((l) => l.note_qty), [12, 12], 'the delivery note number is the article\'s');
  assert.deepEqual([check(d, 1101).state, check(d, 1101).full_qty, check(d, 1101).broken.qty], ['broken', 14, 2], 'the lines changed: chosen again');
});

test('a receipt left without items is archived: off the open lists, kept among the closed, not shown to the client', async () => {
  const rc = ok(await op.post('/api/receipts', { client_id: 101, delivery_note: 'SZL-EMPTY' }));
  const d = ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1003, unit_type: 'piece', qty: 2, note_qty: 2, lot: 'X', expiry: '2027-01-31' }));
  assert.equal((await lead.post(`/api/receipts/${rc.id}/archive`)).status, 409, 'it has an item');
  ok(await op.del(`/api/receipts/${rc.id}/lines/${d.lines[0].id}`));
  assert.equal((await op.post(`/api/receipts/${rc.id}/archive`)).status, 403, 'shift lead');
  const a = ok(await lead.post(`/api/receipts/${rc.id}/archive`));
  assert.equal(a.status, 'closed');
  assert.ok(a.archived_at && a.closed_at);
  assert.ok(a.archived_by_name);
  assert.equal((await lead.post(`/api/receipts/${rc.id}/archive`)).status, 409, 'once');
  assert.equal((await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1003, unit_type: 'piece', qty: 1, note_qty: 1, lot: 'X', expiry: '2027-01-31' })).status, 409, 'closed');
  assert.equal(ok(await lead.get('/api/receipts?status=open')).items.some((r) => r.id === rc.id), false);
  assert.equal(ok(await lead.get('/api/receipts')).items.find((r) => r.id === rc.id).status, 'archived');
  assert.equal(ok(await lead.get('/api/history?type=AT')).items.find((r) => r.id === rc.id).status, 'archived', 'among the closed');
  assert.equal(ok(await portal.get('/api/receipts')).items.some((r) => r.id === rc.id), false);
  assert.equal(ok(await portal.get('/api/history')).items.some((r) => r.type === 'AT' && r.id === rc.id), false);
  assert.equal((await srv.query(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'archive' AND entity_id = '${rc.id}'`))[0].n, 1);
});
