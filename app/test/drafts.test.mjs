// Piszkozatok: a receipt, order or return typed in by hand is a draft first, without a number; it
// can be changed or deleted, and gets its number only when it is finalized (draft_id on the create).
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
  op = await srv.userWithRole('operator', 'op-drafts@example.com');
});
after(async () => { await srv.stop(); });

const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const seq = async (prefix) => ((await srv.query('SELECT value FROM sequences WHERE prefix = ?', prefix))[0] || { value: 0 }).value;

test('a receipt draft: no number, changed, deleted; the number comes when it is finalized', async () => {
  // half typed in: a line without an article, no delivery note yet
  const d = ok(await admin.post('/api/drafts', { kind: 'receipt', client_id: 101, data: { delivery_note: '', lines: [{ text: 'KB-10', qty: '2' }] } }));
  assert.equal(d.kind, 'receipt');
  assert.equal(d.client_name.length > 0, true);
  assert.equal(await seq('AT'), 0, 'a draft takes no number');
  assert.equal((await op.post('/api/drafts', { kind: 'receipt', client_id: 101, data: {} })).status, 403, 'shift lead only');
  assert.equal((await admin.post('/api/drafts', { kind: 'invoice', data: {} })).status, 400);

  const changed = ok(await admin.put(`/api/drafts/${d.id}`, { client_id: 101, data: { delivery_note: 'SZL-1', lines: [] } }));
  assert.equal(changed.data.delivery_note, 'SZL-1');
  assert.deepEqual(ok(await admin.get('/api/drafts?kind=receipt')).items.map((x) => x.id), [d.id]);
  assert.deepEqual(ok(await admin.get('/api/drafts?kind=order')).items, []);

  // a second draft deleted: nothing is left of it, and no number is skipped
  const gone = ok(await admin.post('/api/drafts', { kind: 'receipt', client_id: 101, data: { delivery_note: 'tévedés' } }));
  ok(await admin.del(`/api/drafts/${gone.id}`));
  assert.equal((await admin.get(`/api/drafts/${gone.id}`)).status, 404);

  const rc = ok(await admin.post('/api/receipts', { client_id: 101, delivery_note: 'SZL-1', draft_id: d.id }));
  assert.match(rc.number, /^AT-\d{4}-00001$/, 'the first number: the deleted draft used none');
  assert.equal((await admin.get(`/api/drafts/${d.id}`)).status, 404, 'finalized: the draft is gone');
  const log = await srv.query("SELECT action, summary FROM audit_log WHERE module = 'drafts' ORDER BY id");
  assert.deepEqual(log.map((l) => l.action), ['create', 'create', 'delete']);
});

test('an order draft finalized; a return draft stays while its parcel is not found', async () => {
  const d = ok(await admin.post('/api/drafts', { kind: 'order', client_id: 102, data: { customer_name: 'Teszt Vevő', lines: [{ text: 'KG', qty: '' }] } }));
  const o = ok(await admin.post('/api/orders', { client_id: 102, customer_name: 'Teszt Vevő', zip: '1111', city: 'Budapest', address: 'Fő utca 1.', carrier: 'gls',
    lines: [{ product_id: 1102, qty: 1 }], draft_id: d.id }));
  assert.ok(o.number);
  assert.equal((await admin.get(`/api/drafts/${d.id}`)).status, 404);

  const r = ok(await admin.post('/api/drafts', { kind: 'return', data: { code: 'NINCS-ILYEN-1' } }));
  const scan = ok(await admin.post('/api/returns/scan', { code: 'NINCS-ILYEN-1', draft_id: r.id }));
  assert.equal(scan.unmatched, true);
  assert.equal(ok(await admin.get(`/api/drafts/${r.id}`)).data.code, 'NINCS-ILYEN-1', 'no return made yet: the draft stays');
  assert.equal(await seq('VR'), 0);
});
