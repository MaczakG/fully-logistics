// Devizás számlázás: the client's currency and kind of rate (administrator), its prices in it, the
// MNB rates (a stand-in on a loopback address answers the SOAP call), the hourly job, a month with a
// forint line converted into euro, the invoice only from 15:00 with the day's rate, and the rate on
// the Billingo document.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startServer } from './helpers.mjs';
import { parseRates, requestBody } from '../worker/integrations/rates/mnb.js';
import { applyType, convertLines } from '../worker/lib/fx.js';
import { invoiceItems, roundAmount } from '../worker/lib/billing.js';

let srv;
let admin;
let lead;
let mnb;
let billingo;
const mnbCalls = [];
const docs = [];
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Budapest' }).format(new Date());

// The MNB answers with the escaped XML inside GetExchangeRatesResult: the first and the last day
// asked, EUR 390 then 400, JPY per 100 units.
const answer = (days) => `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><GetExchangeRatesResponse xmlns="http://www.mnb.hu/webservices/"><GetExchangeRatesResult>${
  `<MNBExchangeRates>${days.map(([day, eur]) => `<Day date="${day}"><Rate unit="1" curr="EUR">${String(eur).replace('.', ',')}</Rate><Rate unit="100" curr="JPY">211,22</Rate></Day>`).join('')}</MNBExchangeRates>`
    .replace(/</g, '&lt;').replace(/>/g, '&gt;')}</GetExchangeRatesResult></GetExchangeRatesResponse></s:Body></s:Envelope>`;

before(async () => {
  srv = await startServer();
  admin = await srv.admin();
  await srv.seedBasics();
  lead = await srv.userWithRole('shift_lead', 'lead@example.com');
  mnb = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      mnbCalls.push({ action: req.headers.soapaction, body });
      const from = /<web:startDate>([\d-]+)</.exec(body)[1];
      const to = /<web:endDate>([\d-]+)</.exec(body)[1];
      res.writeHead(200, { 'content-type': 'text/xml; charset=utf-8' });
      res.end(answer([[to, 400], [from, 390]]));
    });
  });
  billingo = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const send = (status, data, type = 'application/json') => { res.writeHead(status, { 'content-type': type }); res.end(type === 'application/json' ? JSON.stringify(data) : data); };
      if (req.url.startsWith('/partners?')) return send(200, { data: [] });
      if (req.url === '/partners') return send(201, { id: 56 });
      if (req.url === '/documents') { docs.push(JSON.parse(body)); return send(201, { id: 9101, invoice_number: 'FL-2026-000101' }); }
      if (req.url === '/documents/9101/download') return send(200, '%PDF-1.4 számla', 'application/pdf');
      return send(404, { error: { message: 'nincs' } });
    });
  });
  await new Promise((r) => mnb.listen(0, '127.0.0.1', r));
  await new Promise((r) => billingo.listen(0, '127.0.0.1', r));
});
after(async () => { mnb.close(); billingo.close(); await srv.stop(); });

const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const setting = (path, value) => srv.sql(`UPDATE settings SET value = json_set(value, '$.${path}', '${value}') WHERE key = 'billing'`);

test('MNB: the request and the answer (decimal comma, units of 100)', () => {
  assert.match(requestBody('2026-11-24', '2026-12-01', ['EUR', 'JPY']), /<web:startDate>2026-11-24<\/web:startDate><web:endDate>2026-12-01<\/web:endDate><web:currencyNames>EUR,JPY</);
  const rows = parseRates(answer([['2026-12-01', '368.44'], ['2026-11-30', 370.25]]));
  assert.deepEqual(rows[0], { day: '2026-12-01', currency: 'EUR', unit: 1, rate: 368.44 });
  assert.deepEqual(rows[1], { day: '2026-12-01', currency: 'JPY', unit: 100, rate: 211.22 });
  assert.equal(rows.length, 4);
  assert.throws(() => parseRates('<html>hiba</html>'), /nem értelmezhető/);
});

test('rates and conversion: middle, buying, selling; a forint line in euro; the minimum in euro', () => {
  assert.equal(applyType(400, 'mid', 2), 400);
  assert.equal(applyType(400, 'sell', 2), 408);
  assert.equal(applyType(400, 'buy', 2), 392);
  const raw = {
    lines: [
      { item: 'order_base', name: 'Rendelés alapdíj', unit: 'rendelés', qty: 10, price: 2.5, currency: 'EUR', amount: 25 },
      { item: 'packaging', name: 'Csomagolóanyag: Doboz S', unit: 'db', qty: 2, price: 300, currency: 'HUF', amount: 600 },
    ],
    minimum: { price: 40, currency: 'EUR' },
  };
  const out = convertLines(raw, 'EUR', { rates: { HUF: 1, EUR: 400 }, missing: [] });
  assert.deepEqual(out.lines[1], { ...raw.lines[1], price: 0.75, amount: 1.5, currency: 'EUR', orig: { price: 300, currency: 'HUF', amount: 600 } });
  assert.equal(out.lines[2].item, 'minimum_monthly');
  assert.equal(out.lines[2].amount, 13.5, '40 - 26.50');
  assert.equal(out.net, 40);
  const noRate = convertLines(raw, 'EUR', { rates: { HUF: 1 }, missing: ['EUR árfolyam'] });
  assert.deepEqual(noRate.missing, ['EUR árfolyam']);
  assert.equal(noRate.lines[1].price, null);
  // euro amounts to the cent on the invoice, forints whole
  assert.equal(roundAmount(1.005, 'EUR'), 1.01);
  assert.equal(roundAmount(1.5, 'HUF'), 2);
  assert.deepEqual(invoiceItems([{ name: 'Tárolás', qty: 3, unit: 'nap', price: 0.3333, amount: 1 }], 27, 2, 'EUR')[0], { name: 'Tárolás', qty: 1, unit: 'tétel', unitPrice: 1, vatPct: 27, net: 1, comment: '3 nap x 0,3333' });
});

test('the client\'s currency and kind of rate: the administrator sets them; buying or selling needs the spread', async () => {
  const c = ok(await admin.get('/api/clients/102'));
  assert.deepEqual([c.currency, c.fx_rate_type], ['HUF', 'mid']);
  assert.equal((await lead.patch('/api/clients/102', { currency: 'EUR' })).status, 403);
  ok(await lead.patch('/api/clients/102', { phone: '+36 1 111 1111', currency: 'HUF' }), 'unchanged: anyone who edits the client');
  const bad = await admin.patch('/api/clients/102', { currency: 'EUR', fx_rate_type: 'sell' });
  assert.equal(bad.status, 400);
  assert.ok(bad.data.error.fields.fx_rate_type);
  ok(await admin.put('/api/billing-settings', { block_id: 42, api_key: 'bg-key', vat_pct: 27, due_days: 8, fx_spread_pct: 2 }));
  const eur = ok(await admin.patch('/api/clients/102', { currency: 'EUR', fx_rate_type: 'sell' }));
  assert.deepEqual([eur.currency, eur.fx_rate_type], ['EUR', 'sell']);
  const keep = await admin.put('/api/billing-settings', { block_id: 42, vat_pct: 27, due_days: 8, fx_spread_pct: null });
  assert.equal(keep.status, 400, 'a client bills at the selling rate: the spread stays');
  assert.equal((await admin.patch('/api/clients/102', { currency: 'XYZ' })).status, 400);
});

test('prices are in the client\'s currency', async () => {
  ok(await admin.post('/api/clients/102/prices', { item: 'order_base', price: 2.5, currency: 'HUF', valid_from: '2026-01-01' }));
  ok(await admin.post('/api/clients/102/prices', { item: 'minimum_monthly', price: 40, valid_from: '2026-01-01' }));
  const t = ok(await admin.get('/api/clients/102/prices'));
  assert.equal(t.currency, 'EUR');
  assert.equal(t.items.find((i) => i.key === 'order_base').current.currency, 'EUR', 'the currency sent is ignored');
  assert.match(t.fx_label, /Eladási árfolyam \(MNB közép \+ 2%\)/);
  assert.equal(t.other_currency, 0);
});

test('MNB rates: fetched now by the administrator; the hourly job on weekdays from 11:00 until they are in', async () => {
  await setting('mnb_url', `http://127.0.0.1:${mnb.address().port}/arfolyamok.asmx`);
  assert.equal((await lead.post('/api/fx-rates/refresh', {})).status, 403);
  const r = ok(await admin.post('/api/fx-rates/refresh', {}));
  assert.ok(r.fetched >= 2);
  assert.equal(mnbCalls[0].action, '"http://www.mnb.hu/webservices/MNBArfolyamServiceSoap/GetExchangeRates"');
  assert.match(mnbCalls[0].body, /<web:currencyNames>EUR,USD,GBP,CHF,CZK,PLN,RON</);
  const eur = r.items.find((x) => x.currency === 'EUR');
  assert.equal(eur.mid, 400);
  assert.equal(r.items.find((x) => x.currency === 'JPY').mid, 2.1122, 'forints for 1 yen');
  ok(await lead.get('/api/fx-rates'));

  const calls = mnbCalls.length;
  // Saturday 2026-12-05 12:05 Budapest: no rates on weekends; Monday 09:05: too early
  assert.deepEqual((await srv.call('fx.ratesJob', ['2026-12-05T11:05:00Z'])).result, { skipped: true });
  assert.deepEqual((await srv.call('fx.ratesJob', ['2026-12-07T08:05:00Z'])).result, { skipped: true });
  // Monday 12:05: fetched; 13:05: the day's rates are in, nothing to do
  assert.ok((await srv.call('fx.ratesJob', ['2026-12-07T11:05:00Z'])).result.fetched > 0);
  await srv.sql("INSERT OR IGNORE INTO fx_rates (day, currency, rate, unit) VALUES ('2026-12-07', 'USD', 330, 1), ('2026-12-07', 'GBP', 450, 1), ('2026-12-07', 'CHF', 420, 1), ('2026-12-07', 'CZK', 15, 1), ('2026-12-07', 'PLN', 90, 1), ('2026-12-07', 'RON', 75, 1)");
  assert.deepEqual((await srv.call('fx.ratesJob', ['2026-12-07T12:05:00Z'])).result, { skipped: true });
  assert.equal(mnbCalls.length, calls + 1);
  await srv.sql("DELETE FROM fx_rates WHERE day > date('now')");
});

test('a euro month: a forint line converted, approved; the invoice from 15:00 with the day\'s selling rate', async () => {
  await srv.sql(`INSERT INTO billing_entries (client_id, item, qty, day, step, ref_type, ref_number, unit_price, note, auto_key) VALUES
    (102, 'order_base', 10, '2026-10-05', 'CS8', 'order', 'R-1', NULL, '', 'test-eur-1'),
    (102, 'packaging', 2, '2026-10-05', 'CS5', 'order', 'R-1', 408, 'Doboz S', 'test-eur-2')`);
  const m = ok(await admin.get('/api/billing/102/2026-10'));
  assert.equal(m.currency, 'EUR');
  assert.equal(m.fx.needed, true);
  assert.equal(m.fx.rate, 408, 'MNB 400 + 2%');
  const pack = m.lines.find((l) => l.item === 'packaging');
  assert.deepEqual([pack.price, pack.amount, pack.currency, pack.orig.currency], [1, 2, 'EUR', 'HUF'], '2 x 408 Ft at 408');
  assert.equal(m.net, 40, '25 + 2, the minimum 40 EUR');

  // a correction of a euro client is in euro
  ok(await admin.post('/api/billing/102/2026-10/entries', { item: 'correction', amount: -5, note: 'Jóváírás' }));
  assert.equal((await srv.query("SELECT currency FROM billing_entries WHERE client_id = 102 AND item = 'correction'"))[0].currency, 'EUR');
  assert.equal(ok(await admin.get('/api/billing/102/2026-10')).net, 40, 'still under the minimum');

  const approved = ok(await admin.post('/api/billing/102/2026-10/approve', {}));
  assert.equal(approved.status, 'approved');
  const st = (await srv.query('SELECT * FROM statements WHERE client_id = 102 AND period = ?', '2026-10'))[0];
  assert.equal(st.currency, 'EUR');
  assert.ok(JSON.parse(st.source).lines.some((l) => l.currency === 'HUF'), 'the lines before conversion are kept');

  await setting('api_base', `http://127.0.0.1:${billingo.address().port}`);
  ok(await admin.patch('/api/clients/102', { billing_name: 'Konyhagép Zrt.', tax_number: '87654321-2-41', zip: '1111', city: 'Budapest', address: 'Fő utca 2.' }));
  // 13:00 Budapest: too early
  const early = await srv.call('billing.issueInvoice', [st.id, { now: `${TODAY}T12:00:00Z` }]);
  assert.equal(early.status, 409);
  assert.match(early.error, /15:00 után/);
  assert.equal(docs.length, 0);
  // the MNB now answers 420 for today: the invoice is made at 420 + 2%
  mnb.removeAllListeners('request');
  mnb.on('request', (req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const to = /<web:endDate>([\d-]+)</.exec(body)[1];
      res.writeHead(200, { 'content-type': 'text/xml; charset=utf-8' });
      res.end(answer([[to, 420]]));
    });
  });
  const done = await srv.call('billing.issueInvoice', [st.id, { now: `${TODAY}T14:30:00Z` }]);
  assert.equal(done.ok, true, JSON.stringify(done));
  const doc = docs[0];
  assert.equal(doc.currency, 'EUR');
  assert.equal(doc.conversion_rate, 428.4);
  assert.match(doc.comment, /Árfolyam: 1 EUR = 428,4 Ft \(Eladási árfolyam \(MNB közép \+ 2%\)/);
  const invoiced = (await srv.query('SELECT * FROM statements WHERE id = ?', st.id))[0];
  assert.deepEqual([invoiced.status, invoiced.fx_currency, invoiced.fx_rate, invoiced.fx_day, invoiced.fx_type], ['invoiced', 'EUR', 428.4, TODAY, 'sell']);
  const lines = JSON.parse(invoiced.lines);
  assert.equal(lines.find((l) => l.item === 'packaging').price, 0.9524, '408 Ft at 428.4');
  assert.equal(invoiced.net, 40, 'the minimum makes up the difference');
  assert.equal(Math.round(doc.items.reduce((a, i) => a + i.unit_price * i.quantity, 0) * 100) / 100, 40);
  const shown = ok(await admin.get('/api/billing/102/2026-10'));
  assert.deepEqual([shown.fx.fixed, shown.fx.rate, shown.fx.day], [true, 428.4, TODAY]);
});

test('a forint client invoices at any hour, no rate asked', async () => {
  await srv.sql(`INSERT INTO billing_entries (client_id, item, qty, day, step, unit_price, note, manual) VALUES (101, 'correction', 1, '2026-09-10', 'kézi', 1000, 'Teszt', 1)`);
  ok(await admin.post('/api/billing/101/2026-09/approve', {}));
  const st = (await srv.query("SELECT * FROM statements WHERE client_id = 101 AND period = '2026-09'"))[0];
  ok(await admin.patch('/api/clients/101', { billing_name: 'Kutyabarát Webshop Kft.', tax_number: '12345678-2-13', zip: '1111', city: 'Budapest', address: 'Minta utca 1.' }));
  const calls = mnbCalls.length;
  const r = await srv.call('billing.issueInvoice', [st.id, { now: `${TODAY}T07:00:00Z` }]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(docs.at(-1).currency, 'HUF');
  assert.equal(docs.at(-1).conversion_rate, 1);
  assert.equal(mnbCalls.length, calls);
});
