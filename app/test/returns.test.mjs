// Visszáru (VR1-VR8) and the client's decision: the courier label finds the order, an unknown label
// is investigated by the shift lead, every item scanned with warnings against the order, sellable
// to the putaway list, not sellable with a photo to quarantine (confirmed by scanning the place),
// the notice to the client, the decision on the portal with two buttons, the warehouse carries it out.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';

const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAYACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD06iioLy9tLCIS311BbRltoeaQICfTJ78H8qAJ6bLJHDE8szrHGilndjgKB1JPYVjNqmp38pi0fTmijVsPeahG0SD7pO2Lh3OC3XaMjqae3h63u5xPrM8upMuCsM2BbxthslYhwfvHltxAxz3oAd/bkdxcRQ6Vaz6grsN1xEMQIu5Qx8w/KxAJ4XccqQcUVrUUAZk/9tXF/JDB9ms7JPl89syzS5CnKLwqYywy27kD5cdSx0GytLr7bJ5t5fHP+lXTb5ACWOF7IPmIwoAxRRQBp0UUUAFFFFAH/9k=', 'base64');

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
  // a shipped order of KUTYA with its parcel number (CS6) and what left the stock (CS8)
  await srv.sql(`INSERT INTO orders (id, number, client_id, source, external_number, customer_name, status, ship_date, carrier)
      VALUES (500, 'R-2026-000500', 101, 'shopify', '#2001', 'Vevő Vera', 'shipped', '2026-11-27', 'gls');
    INSERT INTO order_lines (order_id, product_id, qty, picked_qty, packed_qty) VALUES (500, 1001, 2, 2, 2), (500, 1003, 3, 3, 3);
    INSERT INTO packages (order_id, seq, carrier, tracking_number, weight_g) VALUES (500, 1, 'gls', 'GLS777', 24600);
    INSERT INTO movements (client_id, product_id, qty, from_location_id, lot, expiry, reason, ref_type, ref_id) VALUES (101, 1001, 2, 5, 'L2409', '2027-01-31', 'ship', 'order', 500)`);
});
after(async () => { await srv.stop(); });

const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const photo = async () => {
  const fd = new FormData();
  fd.append('file', new Blob([JPEG], { type: 'image/jpeg' }), 'foto.jpg');
  fd.append('client_id', '101');
  return ok(await op.post('/api/photos', fd)).id;
};
let ret;

test('VR1-VR2: the courier label finds the order', async () => {
  ret = ok(await op.post('/api/returns/scan', { code: 'GLS777' }));
  assert.match(ret.number, /^VR-\d{4}-\d{5}$/);
  assert.deepEqual([ret.status, ret.order_number, ret.client_code], ['open', 'R-2026-000500', 'KUTYA']);
  assert.deepEqual(ret.shipped.map((s) => [s.sku, s.shipped]), [['KB-1001', 2], ['KB-1003', 3]]);
  assert.equal(ok(await op.post('/api/returns/scan', { code: 'gls777'.toUpperCase() })).id, ret.id, 'the same return again');
});

test('VR3: an unknown label: photo, the shift lead investigates', async () => {
  assert.deepEqual(ok(await op.post('/api/returns/scan', { code: 'XYZ-1' })), { unmatched: true, code: 'XYZ-1' });
  assert.equal((await op.post('/api/returns/unmatched', { code: 'XYZ-1' })).status, 400, 'photo');
  const r = ok(await op.post('/api/returns/unmatched', { code: 'XYZ-1', photo_ids: [await photo()] }));
  assert.equal(r.status, 'investigating');
  const todo = (await lead.get('/api/todos')).data.items.find((t) => t.kind === 'return_unmatched');
  assert.equal(todo.link, `#/visszaruk/${r.id}`);
  assert.equal((await lead.post(`/api/todos/${todo.id}/close`, { decision: 'x' })).status, 409, 'closed on the return page');
  assert.equal((await op.post(`/api/returns/${r.id}/lines`, { code: '5990000010015', qty: 1, sellable: true })).status, 409, 'not before the order is found');
  assert.equal((await op.post(`/api/returns/${r.id}/no-order`, { decision: 'x' })).status, 403, 'shift lead');
  assert.equal((await lead.post(`/api/returns/${r.id}/link`, { order_number: 'R-1' })).status, 400);
  const closed = ok(await lead.post(`/api/returns/${r.id}/no-order`, { decision: 'Nincs rendelésszám a csomagban, visszaküldjük a feladónak.' }));
  assert.equal(closed.status, 'closed');
  assert.equal((await srv.query("SELECT status FROM todos WHERE kind = 'return_unmatched'"))[0].status, 'closed');
});

test('VR4-VR7: items checked against the order; sellable to putaway, not sellable to quarantine', async () => {
  let r = ok(await op.post(`/api/returns/${ret.id}/lines`, { code: '5990000010015', qty: 1, sellable: true }));
  assert.deepEqual(r.warnings, []);
  const item = await srv.query("SELECT unit_type, qty, lot, expiry, status FROM putaway_items WHERE source_type = 'return'");
  assert.deepEqual(item, [{ unit_type: 'piece', qty: 1, lot: 'L2409', expiry: '2027-01-31', status: 'waiting' }], 'as pieces, with the LOT it was shipped with');
  assert.equal((await op.post(`/api/returns/${ret.id}/lines`, { code: '5990000020021', qty: 1, sellable: true })).status, 400, 'another client\'s code');
  r = ok(await op.post(`/api/returns/${ret.id}/lines`, { product_id: 1002, qty: 1, sellable: true }));
  assert.match(r.warnings[0], /KB-1002 nem szerepelt/);
  r = ok(await op.post(`/api/returns/${ret.id}/lines`, { code: '5990000010015', qty: 2, sellable: true }));
  assert.match(r.warnings[0], /Több KB-1001 jött vissza \(3 db\), mint amennyit kiszállítottunk \(2 db\)/);
  // one BT for the return, its sellable lines the items; a line deleted leaves the rest
  const docs = await srv.query("SELECT id, number, status FROM putaways WHERE source_type = 'return' AND source_id = ?", ret.id);
  assert.equal(docs.length, 1);
  assert.deepEqual((await srv.query('SELECT DISTINCT number FROM putaway_items WHERE putaway_id = ?', docs[0].id)).map((x) => x.number), [docs[0].number]);
  assert.deepEqual(r.putaways.map((b) => b.number), [docs[0].number], 'the return links its BT');
  const extra = ok(await op.post(`/api/returns/${ret.id}/lines`, { product_id: 1002, qty: 1, sellable: true })).lines.at(-1);
  ok(await op.del(`/api/returns/${ret.id}/lines/${extra.id}`));
  assert.equal((await srv.query('SELECT COUNT(*) AS n FROM putaway_items WHERE putaway_id = ?', docs[0].id))[0].n, 3);
  assert.equal((await op.post(`/api/returns/${ret.id}/lines`, { code: '5990000010039', qty: 2, sellable: false, reason: 'damaged' })).status, 400, 'photo');
  r = ok(await op.post(`/api/returns/${ret.id}/lines`, { code: '5990000010039', qty: 2, sellable: false, reason: 'damaged', photo_ids: [await photo()] }));
  assert.equal(r.quarantine.location, 'Q-01');
  const ql = r.lines.find((l) => !l.sellable);
  assert.deepEqual([ql.reason, ql.stock_status, ql.photos.length], ['Sérült', 'to_quarantine', 1]);

  assert.equal((await op.post(`/api/returns/${ret.id}/finish`)).status, 409, 'quarantine first');
  ok(await op.post(`/api/stock/${r.quarantine.stock_id}/quarantine`, { code: 'Q-01' }));
  r = ok(await op.post(`/api/returns/${ret.id}/finish`));
  assert.equal(r.status, 'done');
  const mail = (await srv.query("SELECT subject, body, attachments FROM emails WHERE ref_type = 'return'"))[0];
  assert.equal(mail.subject, `Visszáru értesítő: #2001 (${ret.number})`);
  assert.match(mail.body, /Döntés kell/);
  assert.match(mail.body, /#\/teendok/);
  assert.equal(JSON.parse(mail.attachments).length, 1);
});

test('VR7: the client decides on the portal; the warehouse carries it out', async () => {
  const mine = ok(await portal.get('/api/returns')).items;
  assert.deepEqual(mine.map((x) => x.id), [ret.id], 'its own returns, not the one without an order');
  const todos = ok(await portal.get('/api/todos')).items;
  assert.equal(todos.length, 1);
  const t = todos[0];
  assert.equal(t.kind, 'return_decision');
  assert.deepEqual(t.details.choices, ['Selejtezés', 'Visszakérem']);
  assert.equal(t.details.photos.length, 1);
  assert.equal((await portal.post(`/api/todos/${t.id}/close`, { decision: 'x' })).status, 409, 'with one of the two buttons');
  assert.equal((await portal.post(`/api/return-lines/${t.ref_id}/decide`, { choice: 'Eladjuk' })).status, 400);
  ok(await portal.post(`/api/return-lines/${t.ref_id}/decide`, { choice: 'Selejtezés' }));
  assert.equal((await portal.post(`/api/return-lines/${t.ref_id}/decide`, { choice: 'Visszakérem' })).status, 409, 'decided');

  const action = ok(await lead.get('/api/todos')).items.find((x) => x.kind === 'return_action');
  assert.match(action.title, /Végrehajtás: Selejtezés · KB-1003 2 db/);
  assert.equal((await op.post(`/api/return-lines/${t.ref_id}/execute`)).status, 403);
  ok(await lead.post(`/api/return-lines/${t.ref_id}/execute`));
  const st = await srv.query("SELECT s.qty FROM stock s JOIN locations l ON l.id = s.location_id WHERE l.code = 'Q-01'");
  assert.deepEqual(st, [{ qty: 0 }], 'out of quarantine');
  assert.equal((await srv.query("SELECT status FROM todos WHERE kind = 'return_action'"))[0].status, 'closed');
});

test('VR6: the sellable return is put away like any piece item', async () => {
  const items = ok(await op.get('/api/putaway')).items.filter((i) => i.source_type === 'return');
  assert.ok(items.every((i) => i.source_number === ret.number));
  const it = items.find((i) => i.sku === 'KB-1001' && i.qty === 1);
  ok(await op.post(`/api/putaway/${it.id}/store`, { location: 'A-01-01', qty: 1, confirm: true }));
  assert.equal((await srv.query('SELECT status FROM putaway_items WHERE id = ?', it.id))[0].status, 'stored');
});

test('Számlázás: the return, its lines and the decision carried out leave their fees (VR1, VR4, VR7)', async () => {
  const rows = await srv.query("SELECT item, qty, ref_number, auto_key FROM billing_entries WHERE ref_type = 'return' ORDER BY id");
  const returns = await srv.query('SELECT id, number, client_id FROM returns WHERE client_id IS NOT NULL ORDER BY id');
  assert.deepEqual(rows.filter((r) => r.item === 'return_package').map((r) => r.ref_number), returns.map((r) => r.number), 'once its client is known');
  const lines = (await srv.query('SELECT COUNT(*) AS n FROM return_lines'))[0].n;
  assert.equal(rows.filter((r) => r.item === 'return_line').length, lines);
  const done = (await srv.query('SELECT COUNT(*) AS n FROM return_lines WHERE executed_at IS NOT NULL'))[0].n;
  assert.equal(rows.filter((r) => r.item === 'return_decision').length, done);
  assert.ok(done > 0);
});

test('a return left without items is archived: an open one, an investigated one with its to-do; one with items is not', async () => {
  await srv.sql(`INSERT INTO orders (id, number, client_id, source, external_number, customer_name, status, ship_date, carrier)
      VALUES (501, 'R-2026-000501', 101, 'shopify', '#2002', 'Vevő Vilma', 'shipped', '2026-11-28', 'gls');
    INSERT INTO order_lines (order_id, product_id, qty, picked_qty, packed_qty) VALUES (501, 1001, 1, 1, 1);
    INSERT INTO packages (order_id, seq, carrier, tracking_number, weight_g) VALUES (501, 1, 'gls', 'GLS888', 1200)`);
  const r = ok(await op.post('/api/returns/scan', { code: 'GLS888' }));
  assert.equal((await op.post(`/api/returns/${r.id}/archive`)).status, 403, 'shift lead');
  const a = ok(await lead.post(`/api/returns/${r.id}/archive`));
  assert.deepEqual([a.status, !!a.archived_at, !!a.archived_by_name], ['closed', true, true]);
  assert.equal((await lead.post(`/api/returns/${r.id}/archive`)).status, 409, 'once');
  assert.equal(ok(await lead.get('/api/returns?status=open')).items.some((x) => x.id === r.id), false);
  assert.equal(ok(await lead.get('/api/history?type=VR')).items.find((x) => x.id === r.id).status, 'archived');
  assert.equal(ok(await portal.get('/api/history')).items.some((x) => x.type === 'VR' && x.id === r.id), false, 'not the client\'s');
  assert.notEqual(ok(await op.post('/api/returns/scan', { code: 'GLS888' })).id, r.id, 'the label again: a new return');

  const inv = ok(await op.post('/api/returns/unmatched', { code: 'XYZ-2', photo_ids: [await photo()] }));
  ok(await lead.post(`/api/returns/${inv.id}/archive`));
  assert.deepEqual(await srv.query(`SELECT status, decision FROM todos WHERE kind = 'return_unmatched' AND ref_id = ${inv.id}`), [{ status: 'closed', decision: 'Archiválva (tétel nélkül)' }]);

  assert.equal((await lead.post(`/api/returns/${ret.id}/archive`)).status, 409, 'it has items');
});
