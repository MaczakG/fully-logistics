// Értesítések: what a client gets from us. Defaults (the event e-mails on, the reports off),
// checked settings, a report as Excel, CSV or PDF, the hourly job sending what is due at its hour
// (daily, weekly on Monday, monthly on the 1st) once a day, nothing when a report is empty, and
// an event e-mail switched off is not queued.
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
const item = (list, kind) => list.find((x) => x.kind === kind);
const emails = (where = '1 = 1') => srv.query(`SELECT to_address, subject, attachments, status FROM emails WHERE ${where} ORDER BY id`);

test('defaults: the event e-mails on, the reports off; leads only', async () => {
  const d = ok(await admin.get('/api/clients/101/notifications'));
  assert.equal(d.client_email, 'raktar@kutyabarat.example');
  assert.equal(item(d.items, 'receipt_notice').enabled, true);
  assert.equal(item(d.items, 'stock_list').enabled, false);
  assert.deepEqual([item(d.items, 'stock_list').frequency, item(d.items, 'stock_list').format, item(d.items, 'stock_list').hour], ['weekly', 'xlsx', 6]);
  assert.equal(item(d.items, 'low_stock').threshold, undefined, 'the threshold is the article\'s');
  assert.equal((await op.get('/api/clients/101/notifications')).status, 403);
});

test('settings are checked: frequency and format of the kind, hour, addresses', async () => {
  const bad = await admin.put('/api/clients/101/notifications', { items: [
    { kind: 'daily_report', enabled: true, frequency: 'weekly', format: 'xlsx', hour: 25 },
    { kind: 'low_stock', enabled: true, frequency: 'daily', format: 'csv', hour: 7, recipients: 'nem-cim' },
  ] });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.data.error.fields).sort(),
    ['daily_report.format', 'daily_report.frequency', 'daily_report.hour', 'low_stock.recipients']);
  assert.equal((await admin.put('/api/clients/101/notifications', { items: [{ kind: 'nincs' }] })).status, 400);

  const d = ok(await admin.put('/api/clients/101/notifications', { items: [
    { kind: 'stock_list', enabled: true, frequency: 'daily', format: 'xlsx', hour: 6, recipients: 'a@kutyabarat.example; b@kutyabarat.example' },
    { kind: 'daily_report', enabled: true, frequency: 'daily', format: 'pdf', hour: 18 },
    { kind: 'low_stock', enabled: true, frequency: 'daily', format: 'csv', hour: 7 },
    { kind: 'shipped_list', enabled: true, frequency: 'daily', format: 'csv', hour: 18 },
    { kind: 'expiry', enabled: true, frequency: 'weekly', format: 'xlsx', hour: 7 },
    { kind: 'monthly_summary', enabled: true, frequency: 'monthly', format: 'pdf', hour: 7 },
  ] }));
  assert.equal(item(d.items, 'stock_list').recipients, 'a@kutyabarat.example, b@kutyabarat.example');
  assert.equal(item(d.items, 'receipt_notice').enabled, true, 'not sent: kept as it was');
});

test('the alerts are set on the article: low stock threshold and days before expiry', async () => {
  const p = ok(await admin.patch('/api/products/1002', { alert_qty: 50, expiry_alert_days: 365 }));
  assert.deepEqual([p.alert_qty, p.expiry_alert_days], [50, 365]);
  const bad = await admin.patch('/api/products/1002', { expiry_alert_days: 0 });
  assert.equal(bad.status, 400);
  assert.ok(bad.data.error.fields.expiry_alert_days);
  // KB-1001 has batches expiring 2027-01-31 and 2027-03-31: within 365 days both are listed
  ok(await admin.patch('/api/products/1001', { expiry_alert_days: 365 }));
  ok(await admin.put('/api/clients/101/notifications', { items: [{ kind: 'expiry', enabled: true, frequency: 'weekly', format: 'csv', hour: 7 }] }));
  const csv = new TextDecoder().decode(new Uint8Array(await (await admin.get('/api/clients/101/notifications/expiry/sample', { raw: true })).arrayBuffer()));
  assert.match(csv, /2027-01-31;\d+;KB-1001;/);
  assert.match(csv, /2027-03-31;\d+;KB-1001;/);
  assert.doesNotMatch(csv, /KB-1003/, 'no days set on the article');
});

test('samples: Excel, CSV and PDF as they would go out', async () => {
  const xlsx = await admin.get('/api/clients/101/notifications/stock_list/sample', { raw: true });
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get('content-type'), /spreadsheetml/);
  const bytes = new Uint8Array(await xlsx.arrayBuffer());
  assert.equal(String.fromCharCode(bytes[0], bytes[1]), 'PK');
  const csv = await admin.get('/api/clients/101/notifications/low_stock/sample', { raw: true });
  const raw = new Uint8Array(await csv.arrayBuffer());
  assert.deepEqual([...raw.slice(0, 3)], [0xef, 0xbb, 0xbf], 'BOM: Excel reads the accents');
  const text = new TextDecoder().decode(raw);
  assert.match(text, /^Cikkszám;Megnevezés;Szabad \(db\)/);
  assert.match(text, /KB-1002/, 'no stock at all is below its 50');
  assert.doesNotMatch(text, /KB-1003/, 'no threshold set on the article');
  const pdf = await admin.get('/api/clients/101/notifications/daily_report/sample', { raw: true });
  assert.equal((await pdf.text()).slice(0, 5), '%PDF-');
  assert.equal((await admin.get('/api/clients/101/notifications/receipt_notice/sample')).status, 404, 'an event has no report');
});

test('the hourly job: what is due at its hour, once a day; empty reports are not sent', async () => {
  await srv.sql('DELETE FROM emails');
  // Monday 2026-12-07, 06:05 Budapest (05:05 UTC): the daily stock list
  let out = (await srv.call('notify.runNotifications', ['2026-12-07T05:05:00Z'])).result;
  assert.deepEqual(out.map((x) => x.kind), ['stock_list']);
  let mail = await emails();
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to_address, 'a@kutyabarat.example, b@kutyabarat.example');
  assert.equal(JSON.parse(mail[0].attachments).length, 1);
  assert.deepEqual((await srv.call('notify.runNotifications', ['2026-12-07T05:40:00Z'])).result, [], 'once a day');

  // 07:05: low stock (daily) and expiry (weekly, Monday); the monthly summary only on the 1st
  out = (await srv.call('notify.runNotifications', ['2026-12-07T06:05:00Z'])).result;
  assert.deepEqual(out.map((x) => x.kind).sort(), ['expiry', 'low_stock']);
  mail = await emails("subject LIKE 'Lejáró%' OR subject LIKE 'Fogyó%'");
  assert.equal(mail.length, 2);
  assert.equal(mail[0].to_address, 'raktar@kutyabarat.example', 'no addresses set: the client\'s e-mail');

  // Tuesday 07:05: the weekly one waits for Monday
  out = (await srv.call('notify.runNotifications', ['2026-12-08T06:05:00Z'])).result;
  assert.deepEqual(out.map((x) => x.kind), ['low_stock']);

  // 18:05: nothing shipped, no activity: neither the shipped list nor the daily report goes out
  const before18 = (await emails()).length;
  out = (await srv.call('notify.runNotifications', ['2026-12-08T17:05:00Z'])).result;
  assert.deepEqual(out.map((x) => [x.kind, x.empty]).sort(), [['daily_report', true], ['shipped_list', true]]);
  assert.equal((await emails()).length, before18);

  // the 1st of the month: the monthly summary of the month before
  out = (await srv.call('notify.runNotifications', ['2027-01-01T06:05:00Z'])).result;
  assert.ok(out.some((x) => x.kind === 'monthly_summary' && x.sent));
  assert.equal((await emails("subject LIKE 'Havi forgalmi kimutatás%'"))[0].subject, 'Havi forgalmi kimutatás: Kutyabarát Webshop Kft., 2026. december');
});

test('send now; an event e-mail switched off is not queued', async () => {
  ok(await admin.post('/api/clients/101/notifications/stock_list/send', {}));
  ok(await admin.put('/api/clients/101/notifications', { items: [{ kind: 'receipt_notice', enabled: false }] }));
  await srv.sql('DELETE FROM emails');
  const rc = ok(await op.post('/api/receipts', { client_id: 101, delivery_note: 'SZL-ERT' }));
  ok(await op.post(`/api/receipts/${rc.id}/lines`, { product_id: 1003, unit_type: 'piece', qty: 5, note_qty: 5, lot: 'X', expiry: '2028-01-31' }));
  ok(await op.post(`/api/receipts/${rc.id}/close`, {}));
  assert.deepEqual(await emails("subject LIKE 'Átvételi értesítő%'"), []);
  ok(await admin.put('/api/clients/101/notifications', { items: [{ kind: 'receipt_notice', enabled: true, recipients: 'beszerzes@kutyabarat.example' }] }));
  const rc2 = ok(await op.post('/api/receipts', { client_id: 101, delivery_note: 'SZL-ERT2' }));
  ok(await op.post(`/api/receipts/${rc2.id}/lines`, { product_id: 1003, unit_type: 'piece', qty: 5, note_qty: 5, lot: 'Y', expiry: '2028-01-31' }));
  ok(await op.post(`/api/receipts/${rc2.id}/close`, {}));
  assert.deepEqual((await emails("subject LIKE 'Átvételi értesítő%'")).map((m) => m.to_address), ['beszerzes@kutyabarat.example']);
});

test('Fogyó készlet at once: the article\'s own threshold; one notice until the stock is back', async () => {
  ok(await admin.put('/api/clients/101/notifications', { items: [{ kind: 'low_stock', enabled: true, frequency: 'immediate', format: 'csv', hour: 7 }] }));
  ok(await admin.patch('/api/products/1003', { alert_qty: 118 }));
  await srv.sql('DELETE FROM emails');
  const order = (qty) => admin.post('/api/orders', { client_id: 101, customer_name: 'Teszt Vevő', zip: '1111', city: 'Budapest', address: 'Fő utca 1.', carrier: 'gls', lines: [{ product_id: 1003, qty }] });
  ok(await order(1));
  assert.deepEqual(await emails("subject LIKE 'Fogyó%'"), [], '119 free, not below 118');
  ok(await order(2));
  const mail = await emails("subject LIKE 'Fogyó%'");
  assert.equal(mail.length, 1);
  assert.match(mail[0].subject, /KB-1003/);
  ok(await order(1));
  assert.equal((await emails("subject LIKE 'Fogyó%'")).length, 1, 'once');
  assert.equal((await srv.query('SELECT alert_low FROM products WHERE id = 1003'))[0].alert_low, 1);
  assert.equal((await srv.query('SELECT alert_low FROM products WHERE id = 1001'))[0].alert_low, 0, 'no threshold on the article: not watched');

  // the list: only the articles with a threshold
  const csv = new TextDecoder().decode(new Uint8Array(await (await admin.get('/api/clients/101/notifications/low_stock/sample', { raw: true })).arrayBuffer()));
  assert.match(csv, /KB-1003;[^;]*;116;118;/);
  assert.doesNotMatch(csv, /KB-1001/);
});
