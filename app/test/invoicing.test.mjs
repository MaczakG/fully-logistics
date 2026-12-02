// Billingo adapter with a stubbed fetch: the exact JSON we send, partner reuse, errors, recovery
// after a lost answer, the connection test; and the statement lines turned into invoice items.
// Runs in Node, no server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as billingo from '../worker/integrations/invoicing/billingo.js';
import { invoiceItems } from '../worker/lib/billing.js';

const PDF = new TextEncoder().encode('%PDF-1.4 teszt számla');

const LINES = [
  { name: 'Rendelés alapdíj', qty: 5, unit: 'rendelés', price: 650, amount: 3250 },
  { name: 'Tárolás, raklaphely', qty: 25, unit: 'hely/nap', price: 26.666, amount: 666.65 },
  { name: 'Korrekció: jóváírás', qty: 1, unit: 'tétel', price: -469, amount: -469 },
  { name: 'Ár nélküli', qty: 3, unit: 'db', price: 0, amount: 0 },
  { name: 'Apró egységár', qty: 1000, unit: 'db', price: 0.0049, amount: 4.9 },
];

function doc(items) {
  return {
    reference: 'EL-2026-00007-20261003101500',
    orderNumber: 'EL-2026-00007',
    period: '2026-09',
    issueDate: '2026-10-03',
    fulfillmentDate: '2026-10-11',
    dueDate: '2026-10-11',
    currency: 'HUF',
    language: 'hu',
    comment: 'Teszt & <megjegyzés>',
    buyer: {
      name: 'Kutyabarát Webshop Kft.', country: 'HU', countryName: 'Magyarország', zip: '1111', city: 'Budapest', address: 'Minta utca 1.',
      email: 'szamla@kutyabarat.example', taxNumber: '12345678-2-13', euVatNumber: '',
    },
    seller: { name: 'Fully Logistics', bankAccount: '11111111-22222222-33333333' },
    items,
    totals: { net: 3793, vat: 1024, gross: 4817 },
  };
}

// fetch stub: answers from a list of handlers, records every request.
function stub(handlers) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const call = { url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body };
    if (init.body instanceof FormData) {
      call.fields = [...init.body.keys()];
      const file = init.body.get(call.fields[0]);
      call.fileName = file.name;
      call.fileType = file.type;
      call.xml = await file.text();
    } else if (typeof init.body === 'string') call.json = JSON.parse(init.body);
    calls.push(call);
    const h = handlers.shift();
    if (!h) throw new Error(`unexpected call ${call.method} ${call.url}`);
    return typeof h === 'function' ? h(call) : h;
  };
  fn.calls = calls;
  return fn;
}

const json = (status, data, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

// ---------------------------------------------------------------- Billingo

const BG_CREDS = { api_key: 'bg-secret-key' };
const BG_SETTINGS = { block_id: 42, bank_account_id: 7, e_invoice: true, language: 'hu', send_email: true };
const API = 'https://api.billingo.hu/v3';

test('Billingo: VAT codes', () => {
  assert.equal(billingo.vatCode(27), '27%');
  assert.equal(billingo.vatCode(5.5), '5,5%');
  assert.equal(billingo.vatCode(0), '0%');
  assert.throws(() => billingo.vatCode(33), /33% ÁFA kulcs a Billingóban nem használható/);
});

test('Billingo: creates the partner, the invoice, e-mails it and downloads the PDF after a 202', async () => {
  const items = invoiceItems(LINES, 27);
  const f = stub([
    json(200, { data: [{ id: 3, name: 'Más Kft.', taxcode: '99999999-2-13' }], total: 1 }),
    json(201, { id: 55, name: 'Kutyabarát Webshop Kft.' }),
    json(201, { id: 9001, invoice_number: 'FL-2026-000012', gross_total: 4817, summary: { net_amount: 3793 } }),
    json(200, { emails: ['szamla@kutyabarat.example'] }),
    new Response(null, { status: 202 }),
    new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } }),
  ]);
  const sleeps = [];
  const logs = [];
  const r = await billingo.issue(doc(items), { credentials: BG_CREDS, settings: BG_SETTINGS, fetch: f, sleep: async (ms) => sleeps.push(ms), log: async (...a) => logs.push(a) });
  assert.deepEqual(f.calls.map((c) => `${c.method} ${c.url}`), [
    `GET ${API}/partners?query=12345678-2-13&per_page=100`,
    `POST ${API}/partners`,
    `POST ${API}/documents`,
    `POST ${API}/documents/9001/send`,
    `GET ${API}/documents/9001/download`,
    `GET ${API}/documents/9001/download`,
  ]);
  for (const c of f.calls) assert.equal(c.headers['X-API-KEY'], 'bg-secret-key');
  assert.equal(f.calls[1].headers['content-type'], 'application/json');
  assert.equal(f.calls[4].headers.accept, 'application/pdf');
  assert.deepEqual(f.calls[1].json, {
    name: 'Kutyabarát Webshop Kft.',
    address: { country_code: 'HU', post_code: '1111', city: 'Budapest', address: 'Minta utca 1.' },
    emails: ['szamla@kutyabarat.example'],
    taxcode: '12345678-2-13',
    tax_type: 'HAS_TAX_NUMBER',
  });
  assert.deepEqual(f.calls[2].json, {
    vendor_id: 'EL-2026-00007-20261003101500',
    partner_id: 55,
    block_id: 42,
    type: 'invoice',
    fulfillment_date: '2026-10-11',
    due_date: '2026-10-11',
    payment_method: 'wire_transfer',
    language: 'hu',
    currency: 'HUF',
    conversion_rate: 1,
    electronic: true,
    paid: false,
    items: [
      { name: 'Rendelés alapdíj', unit_price: 650, unit_price_type: 'net', quantity: 5, unit: 'rendelés', vat: '27%' },
      { name: 'Tárolás, raklaphely', unit_price: 26.67, unit_price_type: 'net', quantity: 25, unit: 'hely/nap', vat: '27%' },
      { name: 'Korrekció: jóváírás', unit_price: -469, unit_price_type: 'net', quantity: 1, unit: 'tétel', vat: '27%' },
      { name: 'Apró egységár', unit_price: 5, unit_price_type: 'net', quantity: 1, unit: 'tétel', vat: '27%', comment: '1 000 db x 0,0049' },
    ],
    comment: 'Teszt & <megjegyzés>',
    settings: { round: 'none', order_number: 'EL-2026-00007' },
    bank_account_id: 7,
  });
  assert.deepEqual(f.calls[3].json, { emails: ['szamla@kutyabarat.example'] });
  assert.deepEqual(sleeps, [1000]);
  assert.deepEqual([r.invoiceNumber, r.externalId, r.gross, r.net], ['FL-2026-000012', '9001', 4817, 3793]);
  assert.deepEqual([...r.pdf], [...PDF]);
  assert.deepEqual(r.warnings, []);
  assert.ok(!JSON.stringify(logs).includes('bg-secret-key'));
});

test('Billingo: an existing partner is reused and updated when its billing data changed', async () => {
  const items = invoiceItems(LINES.slice(0, 1), 27);
  const existing = { id: 55, name: 'Kutyabarát Kft.', taxcode: '12345678213', emails: [], address: { country_code: 'HU', post_code: '1111', city: 'Budapest', address: 'Régi utca 2.' }, custom_billing_settings: { due_days: 8 } };
  const f = stub([
    json(200, { data: [existing] }),
    json(200, { ...existing }),
    json(201, { id: 9002, invoice_number: 'FL-2026-000013', gross_total: 4128 }),
    new Response(PDF, { status: 200 }),
  ]);
  const d = doc(items);
  d.totals = { net: 3250, vat: 878, gross: 4128 };
  const r = await billingo.issue(d, { credentials: BG_CREDS, settings: { block_id: 42 }, fetch: f, sleep: async () => {} });
  assert.equal(f.calls[1].method, 'PUT');
  assert.equal(f.calls[1].url, `${API}/partners/55`);
  assert.deepEqual(f.calls[1].json, {
    name: 'Kutyabarát Webshop Kft.', taxcode: '12345678-2-13', tax_type: 'HAS_TAX_NUMBER', emails: ['szamla@kutyabarat.example'],
    address: { country_code: 'HU', post_code: '1111', city: 'Budapest', address: 'Minta utca 1.' }, custom_billing_settings: { due_days: 8 },
  });
  assert.equal(f.calls[2].json.partner_id, 55);
  assert.equal(f.calls[2].json.bank_account_id, undefined);
  assert.equal(r.invoiceNumber, 'FL-2026-000013');
});

test('Billingo: errors, recovery by vendor_id and the connection test', async () => {
  const items = invoiceItems(LINES.slice(0, 1), 27);
  const invalid = stub([
    json(200, { data: [] }),
    json(201, { id: 55 }),
    json(422, { message: 'The given data was invalid.', errors: [{ field: 'block_id', message: 'The selected block id is invalid.' }] }),
  ]);
  await assert.rejects(billingo.issue(doc(items), { credentials: BG_CREDS, settings: { block_id: 42 }, fetch: invalid }), (e) => {
    assert.equal(e.message, 'A Billingo nem fogadta el az adatokat: block_id: The selected block id is invalid.');
    assert.equal(e.uncertain, false);
    return true;
  });
  const unauthorized = stub([json(401, { error: { message: 'Authorization information is missing or invalid.' } })]);
  await assert.rejects(billingo.issue(doc(items), { credentials: BG_CREDS, settings: { block_id: 42 }, fetch: unauthorized }), /nem fogadta el az API kulcsot/);
  const busy = stub([json(200, { data: [] }), json(201, { id: 55 }), json(429, { error: { message: 'Too many requests' } }, { 'retry-after': '30' })]);
  await assert.rejects(billingo.issue(doc(items), { credentials: BG_CREDS, settings: { block_id: 42 }, fetch: busy }), /30 másodperc múlva/);
  const lost = stub([json(200, { data: [] }), json(201, { id: 55 }), json(502, { error: { message: 'Bad gateway', trace_id: 'x' } })]);
  await assert.rejects(billingo.issue(doc(items), { credentials: BG_CREDS, settings: { block_id: 42 }, fetch: lost }), (e) => e.uncertain === true);
  await assert.rejects(billingo.issue(doc(items), { credentials: BG_CREDS, settings: {}, fetch: stub([]) }), /számlatömb azonosító/);

  // Recovery: the invoice exists under the vendor id, so only its PDF is fetched.
  const rec = stub([json(200, { id: 9001, invoice_number: 'FL-2026-000012', gross_total: 4128, cancelled: false }), new Response(PDF, { status: 200 })]);
  const r = await billingo.issue(doc(items), { credentials: BG_CREDS, settings: { block_id: 42 }, fetch: rec, recover: true, sleep: async () => {} });
  assert.deepEqual(rec.calls.map((c) => c.url), [`${API}/documents/vendor/EL-2026-00007-20261003101500`, `${API}/documents/9001/download`]);
  assert.deepEqual([r.recovered, r.invoiceNumber, r.externalId], [true, 'FL-2026-000012', '9001']);
  // Not found under the vendor id: create as usual.
  const fresh = stub([json(404, { error: { message: 'Not found' } }), json(200, { data: [] }), json(201, { id: 55 }), json(201, { id: 9003, invoice_number: 'FL-3' }), new Response(PDF, { status: 200 })]);
  const r2 = await billingo.issue(doc(items), { credentials: BG_CREDS, settings: { block_id: 42 }, fetch: fresh, recover: true, sleep: async () => {} });
  assert.equal(r2.invoiceNumber, 'FL-3');

  const blocks = { data: [{ id: 42, name: 'Számlák', prefix: 'FL', type: 'invoice' }, { id: 43, name: 'Teszt', prefix: '', type: 'invoice' }] };
  assert.deepEqual(await billingo.test({ credentials: BG_CREDS, settings: { block_id: 42 }, fetch: stub([json(200, blocks)]) }), { ok: true, message: 'A Billingo kapcsolat rendben. Számlatömb: Számlák (FL).' });
  const wrong = await billingo.test({ credentials: BG_CREDS, settings: { block_id: 99 }, fetch: stub([json(200, blocks)]) });
  assert.deepEqual(wrong, { ok: false, message: 'A(z) 99 számlatömb nem található. Elérhető számlatömbök: 42 (Számlák, FL), 43 (Teszt).' });
  const bank = await billingo.test({ credentials: BG_CREDS, settings: { block_id: 42, bank_account_id: 5 }, fetch: stub([json(200, blocks), json(200, { data: [{ id: 7, name: 'OTP' }] })]) });
  assert.equal(bank.ok, false);
  assert.match(bank.message, /5 bankszámla nem található. Elérhető bankszámlák: 7 \(OTP\)/);
  assert.equal((await billingo.test({ credentials: BG_CREDS, settings: {}, fetch: stub([json(401, {})]) })).ok, false);
});

test('the adapter only accepts a loopback address as a test endpoint', async () => {
  const h = stub([json(200, { data: [] })]);
  await billingo.test({ credentials: BG_CREDS, settings: { api_base: 'http://localhost.evil.example' }, fetch: h });
  assert.equal(h.calls[0].url, `${API}/document-blocks?type=invoice&per_page=100`);
  const g = stub([json(200, { data: [] })]);
  await billingo.test({ credentials: BG_CREDS, settings: { api_base: 'http://127.0.0.1:9999' }, fetch: g });
  assert.equal(g.calls[0].url, 'http://127.0.0.1:9999/document-blocks?type=invoice&per_page=100');
});

test('statement lines to invoice items: exact quantity x price, else one item at the line amount', () => {
  const items = invoiceItems(LINES, 27);
  assert.deepEqual(items.map((i) => [i.name, i.qty, i.unit, i.unitPrice, i.net]), [
    ['Rendelés alapdíj', 5, 'rendelés', 650, 3250],
    ['Tárolás, raklaphely', 25, 'hely/nap', 26.67, 667],
    ['Korrekció: jóváírás', 1, 'tétel', -469, -469],
    ['Apró egységár', 1, 'tétel', 5, 5],
  ], 'no item for a zero line');
  assert.equal(items[3].comment, '1 000 db x 0,0049');
  assert.equal(items[1].comment, '');
});
