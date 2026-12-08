// Sample data for a fresh WMS instance, through its own API (as the warehouse would work):
// three clients with articles, codes and photos (tools/sample-photos), locations, packaging, users, then receipts, putaway,
// orders, a picking round, packing, a handover and a return. Some work is left open on purpose,
// so that every handheld process has something to try:
//   Átvétel: an open receipt with a pending item · Betárolás: a pallet to label, an article to weigh
//   Kiszedés: an order waiting · Csomagolás: picked orders
//   Visszáru: a decision on the client portal, an unknown parcel for the shift lead.
//
//   SETUP_TOKEN=... node tools/sample-data.mjs https://wms.example        (a fresh instance: makes the first admin)
//
// Prints the users and their passwords at the end (the shift lead's is temporary: changed at the
// first login). Only for a fresh instance: it refuses when the instance is already set up.

import { uploadPhotos } from './product-photos.mjs';

const BASE = (process.argv[2] || '').replace(/\/+$/, '');
const TOKEN = process.env.SETUP_TOKEN || '';
if (!BASE || !TOKEN) {
  console.error('Usage: SETUP_TOKEN=... node tools/sample-data.mjs <base url>');
  process.exit(1);
}

const PHOTO_B64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAYACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD06iioLy9tLCIS311BbRltoeaQICfTJ78H8qAJ6bLJHDE8szrHGilndjgKB1JPYVjNqmp38pi0fTmijVsPeahG0SD7pO2Lh3OC3XaMjqae3h63u5xPrM8upMuCsM2BbxthslYhwfvHltxAxz3oAd/bkdxcRQ6Vaz6grsN1xEMQIu5Qx8w/KxAJ4XccqQcUVrUUAZk/9tXF/JDB9ms7JPl89syzS5CnKLwqYywy27kD5cdSx0GytLr7bJ5t5fHP+lXTb5ACWOF7IPmIwoAxRRQBp0UUUAFFFFAH/9k=';
const SIGNATURE = `data:image/jpeg;base64,${PHOTO_B64}`;

// a client of the API with its own session
function client(device) {
  let cookie = '';
  const call = async (method, path, body, { form, allow = [] } = {}) => {
    const headers = { 'x-requested-with': 'fl-app', 'x-device': device };
    if (cookie) headers.cookie = cookie;
    if (body !== undefined && !form) headers['content-type'] = 'application/json';
    const res = await fetch(BASE + path, { method, headers, body: form || (body !== undefined ? JSON.stringify(body) : undefined) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text();
    if (!res.ok && !allow.includes(res.status)) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data).slice(0, 300)}`);
    return res.ok ? data : { status: res.status, ...data };
  };
  return {
    get: (p) => call('GET', p),
    post: (p, b, o) => call('POST', p, b ?? {}, o),
    put: (p, b) => call('PUT', p, b ?? {}),
    patch: (p, b) => call('PATCH', p, b ?? {}),
    login: (email, password) => call('POST', '/api/auth/login', { email, password }),
  };
}

const password = () => `${Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('')}-${Math.floor(Math.random() * 90 + 10)}`;
const ean13 = (base12) => {
  const d = base12.split('').map(Number);
  const sum = d.reduce((s, x, i) => s + x * (i % 2 ? 3 : 1), 0);
  return base12 + ((10 - (sum % 10)) % 10);
};
const photo = async (api, clientId) => {
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.from(PHOTO_B64, 'base64')], { type: 'image/jpeg' }), 'foto.jpg');
  fd.append('client_id', String(clientId));
  return (await api.post('/api/photos', undefined, { form: fd })).id;
};
const step = (t) => console.log(`· ${t}`);

/* ------------------------------------------------------------------ master data */
const CLIENTS = [
  { code: 'KUTYA', name: 'Kutyabarát Webshop Kft.', email: 'raktar@kutyabarat.example', track_lot: true, track_expiry: true,
    tax_number: '12345678-2-13', zip: '1111', city: 'Budapest', address: 'Minta utca 1.', billing_email: 'szamla@kutyabarat.example' },
  { code: 'KONYHA', name: 'Konyhagép Zrt.', email: 'logisztika@konyhagep.example', tax_number: '23456789-2-41', zip: '6720', city: 'Szeged', address: 'Gép utca 12.' },
  { code: 'DIVAT', name: 'Divat Kuckó Bt.', email: 'info@divatkucko.example', tax_number: '34567890-1-05', zip: '9021', city: 'Győr', address: 'Divat tér 3.' },
];
// [client, sku, name, mode, weight g, full pallet, full box, EAN base or null]
const PRODUCTS = [
  ['KUTYA', 'KB-1001', 'Prémium kutyatáp 12 kg', 'pallet', 12100, 48, null, '599000001001'],
  ['KUTYA', 'KB-1002', 'Macskaalom 10 l', 'box', 6000, 60, 20, '599000001002'],
  ['KUTYA', 'KB-1003', 'Rágócsont, 3 db', 'piece', null, null, null, '599000001003'],
  ['KUTYA', 'KB-1004', 'Kutyapóráz, piros', 'piece', 150, null, null, '599000001004'],
  ['KUTYA', 'KB-1005', 'Jutalomfalat 200 g', 'piece', null, null, null, '599000001005'],
  ['KONYHA', 'KG-2001', 'Konyhai robotgép KR-500', 'box', 7500, 24, 4, '599000002001'],
  ['KONYHA', 'KG-2002', 'Botmixer BM-200', 'piece', 1200, null, null, '599000002002'],
  ['KONYHA', 'KG-2003', 'Kézzel kötött edényfogó', 'piece', 80, null, null, null],
  ['KONYHA', 'KG-2004', 'Kávéfőző KF-9', 'box', 2100, 40, 6, '599000002004'],
  ['DIVAT', 'DK-3001', 'Pamut póló, fehér, M', 'piece', 180, null, null, '599000003001'],
  ['DIVAT', 'DK-3002', 'Pamut póló, fekete, L', 'piece', 190, null, null, '599000003002'],
  ['DIVAT', 'DK-3003', 'Farmernadrág 32/32', 'piece', 650, null, null, '599000003003'],
  ['DIVAT', 'DK-3004', 'Téli sál, szürke', 'piece', 220, null, null, '599000003004'],
];

const admin = client('Asztali gép');
const adminPassword = password();
step('Első adminisztrátor');
await admin.post('/api/setup', { token: TOKEN, name: 'Adminisztrátor', email: 'admin@fully.hu', password: adminPassword });
await admin.login('admin@fully.hu', adminPassword);
await admin.put('/api/settings', { company: { name: 'Fully Logistics Kft.', address: '', email: '', phone: '' } });

step('Felhasználók');
const users = {};
for (const [key, u] of Object.entries({
  lead: { name: 'Nagy Anna', email: 'anna.nagy@example.com', role: 'shift_lead' },
  op: { name: 'Kovács Péter', email: 'peter.kovacs@example.com', role: 'operator', free_transfer: true },
  op2: { name: 'Szabó Dávid', email: 'david.szabo@example.com', role: 'operator' },
})) users[key] = { ...u, password: (await admin.post('/api/users', { ...u, active: true })).password };

step('Ügyfelek, cikkek, vonalkódok');
const clientId = {};
for (const c of CLIENTS) clientId[c.code] = (await admin.post('/api/clients', c)).id;
users.portal = { name: 'Kutyabarát ügyfél', email: 'ugyfel@kutyabarat.example', role: 'client', client_id: clientId.KUTYA };
users.portal.password = (await admin.post('/api/users', { ...users.portal, active: true })).password;
const product = {};
// the size of one piece (cm), length x width x height: whether it fits at putaway
const PIECE_SIZES = { 'KB-1001': [60, 40, 12], 'KB-1002': [30, 20, 15], 'KB-1003': [12, 6, 4], 'KB-1004': [15, 10, 4], 'KG-2001': [40, 30, 30],
  'KG-2002': [30, 8, 8], 'KG-2004': [30, 25, 35], 'DK-3001': [25, 20, 2] };
for (const [c, sku, name, mode, weight, pallet, box, base] of PRODUCTS) {
  const [l, w, h] = PIECE_SIZES[sku] || [];
  const p = await admin.post('/api/products', { client_id: clientId[c], sku, name, storage_mode: mode, weight_g: weight, pallet_qty: pallet, box_qty: box,
    length_cm: l ?? null, width_cm: w ?? null, height_cm: h ?? null,
    ...(base ? { barcode: ean13(base), barcode_type: 'EAN-13' } : {}) });
  product[sku] = { id: p.id, ean: base ? ean13(base) : null, client: c };
}

step('Cikkfotók');
await uploadPhotos((method, path, { form } = {}) => (method === 'GET' ? admin.get(path) : admin.post(path, undefined, { form })));

step('Helyek');
const one = async (code, kind, extra = {}) => (await admin.post('/api/locations', { code, kind, ...extra })).id;
await one('BETAROLAS', 'putaway', { zone: 'R' });
for (const q of ['Q-01', 'Q-02']) await one(q, 'quarantine', { zone: 'Q' });
for (const c of ['CSOMAGOLO-1', 'CSOMAGOLO-2']) await one(c, 'packing', { zone: 'C' });
for (const [code, carrier] of [['KIADO-GLS', 'gls'], ['KIADO-FOXPOST', 'foxpost'], ['KIADO-MPL', 'mpl'], ['KIADO-DPD', 'dpd']]) await one(code, 'dispatch', { zone: 'K', carrier });
const material = [];
for (let i = 1; i <= 9; i++) material.push(await one(`ANYAG-0${i}`, 'packaging', { zone: 'C' }));
// location types: storage is priced per type (Díjtábla)
const types = {};
// the inside in cm: whether goods fit at putaway
const inside = (w, d, h) => ({ width_cm: w, depth_cm: d, height_cm: h });
for (const t of [{ code: 'EUR', name: 'EUR raklaphely', kind: 'pallet', ...inside(120, 80, 180) }, { code: 'POLC-M', name: 'Polc M', kind: 'shelf', ...inside(60, 40, 40) },
  { code: 'POLC-L', name: 'Polc L', kind: 'shelf', ...inside(120, 60, 60) }, { code: 'KIS-S', name: 'Kispolc S', kind: 'pickface', ...inside(40, 60, 40) }]) types[t.code] = (await admin.post('/api/location-types', t)).id;
await admin.post('/api/locations/bulk', { prefix: 'P', rack_from: 1, rack_to: 3, level_from: 1, level_to: 3, kind: 'pallet', zone: 'P', seq_start: 100, type_id: types.EUR });
await admin.post('/api/locations/bulk', { prefix: 'B', rack_from: 1, rack_to: 1, level_from: 1, level_to: 4, kind: 'shelf', zone: 'B', seq_start: 200, type_id: types['POLC-M'] });
await admin.post('/api/locations/bulk', { prefix: 'B', rack_from: 2, rack_to: 2, level_from: 1, level_to: 4, kind: 'shelf', zone: 'B', seq_start: 204, type_id: types['POLC-L'] });
await admin.post('/api/locations/bulk', { prefix: 'A', rack_from: 1, rack_to: 3, level_from: 1, level_to: 6, kind: 'pickface', zone: 'A', seq_start: 300, type_id: types['KIS-S'] });
for (let i = 1; i <= 20; i++) await one(`T-${String(i).padStart(3, '0')}`, 'tote', { zone: 'T' });

step('Csomagolóanyagok');
// the boxes (3-layer cardboard, 25 a pack) and the courier bags (100 a pack) at the supplier's net
// price per piece (Frogpack, December 2026)
const packaging = [
  { kind: 'box', name: 'Doboz S', size: '20x15x10', weight_g: 63, list_price: 77 }, { kind: 'box', name: 'Doboz M', size: '30x20x15', weight_g: 128, list_price: 133 },
  { kind: 'box', name: 'Doboz L', size: '40x30x20', weight_g: 258, list_price: 278 }, { kind: 'envelope', name: 'Boríték A4', size: '32x23', weight_g: 40, list_price: 70 },
  { kind: 'filler', name: 'Papír töltőanyag', size: '', weight_g: 30, list_price: 25 },
  { kind: 'envelope', name: 'Futártasak S', size: '17,5x25,5', weight_g: 5, list_price: 18 }, { kind: 'envelope', name: 'Futártasak M (A4)', size: '22,5x32,5', weight_g: 8, list_price: 26 },
  { kind: 'envelope', name: 'Futártasak L', size: '32,5x42,5', weight_g: 15, list_price: 40 }, { kind: 'envelope', name: 'Futártasak XL', size: '40x50', weight_g: 20, list_price: 59 },
];
for (const [i, p] of packaging.entries()) {
  const row = await admin.post('/api/packaging', p);
  await admin.put(`/api/packaging/${row.id}/stock`, { location_id: material[i], qty: 500 });
}

step('Díjtábla, számlázás');
// the price table of the specification (12.), the same for the three sample clients from 1 January
const PRICES = { storage_pallet: 150, storage_shelf: 90, storage_pickface: 45, inbound_pallet: 1800, inbound_box: 350, inbound_piece: 30, order_base: 690,
  extra_piece: 80, return_package: 450, return_line: 120, return_decision: 900, inventory: 400, custom_work: 6500, minimum_monthly: 60000 };
const TYPE_PRICES = { EUR: 160, 'POLC-M': 80, 'POLC-L': 120, 'KIS-S': 40 };
for (const id of Object.values(clientId)) {
  for (const [item, price] of Object.entries(PRICES)) await admin.post(`/api/clients/${id}/prices`, { item, price, currency: 'HUF', valid_from: `${new Date().getFullYear()}-01-01` });
  for (const [code, price] of Object.entries(TYPE_PRICES)) await admin.post(`/api/clients/${id}/prices`, { item: `storage_type:${types[code]}`, price, currency: 'HUF', valid_from: `${new Date().getFullYear()}-01-01` });
}
await admin.put('/api/billing-settings', { vat_pct: 27, due_days: 8, courier_costs: { gls: 1150, dpd: 1250, foxpost: 890, mpl: 1100 } });

/* ------------------------------------------------------------------ receiving */
const op = client('Kézi 1');
await op.login(users.op.email, users.op.password);
const opPassword = password();
await op.post('/api/me/password', { current: users.op.password, next: opPassword });
users.op.password = opPassword;
await op.login(users.op.email, opPassword);
const lead = client('Asztali gép');
await lead.login(users.lead.email, users.lead.password);
const leadPassword = password();
await lead.post('/api/me/password', { current: users.lead.password, next: leadPassword });
await lead.login(users.lead.email, leadPassword);

step('Átvételek');
// note_qty: the delivery note's pieces (ÁT4); broken: the broken unit the operator points out (ÁT6)
const receive = async (c, note, carrier, plate, lines, { issue, broken, close = true } = {}) => {
  const rc = await op.post('/api/receipts', { client_id: clientId[c], delivery_note: note, carrier_name: carrier, plate });
  let d;
  for (const l of lines) d = await op.post(`/api/receipts/${rc.id}/lines`, l);
  if (broken) {
    const line = d.lines.find((x) => x.product_id === product[broken.sku].id);
    d = await op.post(`/api/receipts/${rc.id}/lines/${line.id}/broken`, { no: broken.no });
  }
  if (issue) {
    const line = d.lines.find((x) => x.product_id === product[issue.sku].id);
    const r = await op.post(`/api/receipts/${rc.id}/issues`, { line_id: line.id, type: issue.type, qty: issue.qty, description: issue.description, photo_ids: [await photo(op, clientId[c])] });
    if (r.quarantine) await op.post(`/api/stock/${r.quarantine.stock_id}/quarantine`, { code: r.quarantine.location });
  }
  if (close) await op.post(`/api/receipts/${rc.id}/close`, issue ? { warehouse_signature: SIGNATURE, driver_signature: SIGNATURE } : {});
  return rc;
};
await receive('KUTYA', 'CMR-2026-120101', 'Gyors Fuvar Bt.', 'ABC-123', [
  { product_id: product['KB-1001'].id, unit_type: 'pallet', qty: 2, note_qty: 96, lot: 'L2611', expiry: '2027-11-30' },
  { product_id: product['KB-1002'].id, unit_type: 'box', qty: 3, note_qty: 60, lot: 'M2611', expiry: '2028-01-31' },
  { product_id: product['KB-1003'].id, unit_type: 'piece', qty: 200, note_qty: 200, lot: 'C2611', expiry: '2028-02-28' },
  { product_id: product['KB-1004'].id, unit_type: 'piece', qty: 50, note_qty: 50, lot: 'PZ01', expiry: '2030-12-31' },
  { product_id: product['KB-1005'].id, unit_type: 'piece', qty: 300, note_qty: 300, lot: 'J2611', expiry: '2027-06-30' },
], { issue: { sku: 'KB-1001', type: 'damaged', qty: 3, description: 'Szakadt zsák, kifolyt táp; a raklap sarka benyomódott.' } });
await receive('KONYHA', 'SZL-55102', 'Trans Kft.', 'KLM-456', [
  { product_id: product['KG-2001'].id, unit_type: 'box', qty: 2, note_qty: 8 },
  { product_id: product['KG-2002'].id, unit_type: 'piece', qty: 40, note_qty: 40 },
  { product_id: product['KG-2003'].id, unit_type: 'piece', qty: 25, note_qty: 25 },
  { product_id: product['KG-2004'].id, unit_type: 'box', qty: 2, note_qty: 10 },
], { broken: { sku: 'KG-2004', no: 2 } }); // 2 boxes of 6, 10 on the note: the 2nd box holds 4
await receive('DIVAT', 'SZL-9001', 'Posta Logisztika', 'XYZ-789', ['DK-3001', 'DK-3002', 'DK-3003', 'DK-3004'].map((sku, i) => ({ product_id: product[sku].id, unit_type: 'piece', qty: [60, 60, 30, 40][i], note_qty: [60, 60, 30, 40][i] })));
const open = await receive('KONYHA', 'SZL-55103', 'Trans Kft.', 'KLM-456', [], { close: false });
await op.post(`/api/receipts/${open.id}/lines`, { pending_text: 'Turmixgép TG-1 (a dobozon: TG-1 BLENDER)', unit_type: 'box', qty: 2, photo_ids: [await photo(op, clientId.KONYHA)] });
await op.post(`/api/receipts/${open.id}/lines`, { product_id: product['KG-2002'].id, unit_type: 'piece', qty: 10, note_qty: 10 });

/* ------------------------------------------------------------------ putaway */
step('Betárolás');
const withConfirm = async (fn) => {
  const r = await fn(false);
  return r && r.status === 409 && r.error && r.error.code === 'needs_confirm' ? fn(true) : r;
};
const putawayPieces = async (item) => {
  const d = await op.get(`/api/putaway/${item.id}`);
  const target = d.suggestion ? d.suggestion.code : null;
  if (!target) throw new Error(`Nincs szabad kispolc: ${item.sku}`);
  if (d.has_barcode) await op.post(`/api/putaway/${item.id}/product`, { code: product[item.sku].ean });
  await withConfirm((confirm) => op.post(`/api/putaway/${item.id}/store`, { location: target, qty: item.remaining, confirm }, { allow: [409] }));
};
// BT2: a label for every unit at once (pieces from the article, the broken one from receiving), then
// the first `count` of them stored
const putawayUnits = async (item, count = item.remaining) => {
  const { plan } = await op.get(`/api/putaway/${item.id}`);
  const { units } = await op.post(`/api/putaway/${item.id}/labels`, { units: plan.units.map((u) => ({ no: u.no })) });
  for (const unit of units.slice(0, count)) {
    const scanned = await op.post('/api/units/scan', { code: unit.code });
    await withConfirm((confirm) => op.post(`/api/units/${unit.id}/store`, { location: scanned.suggestion.code, confirm }, { allow: [409] }));
  }
};
await op.post(`/api/products/${product['KB-1003'].id}/weight`, { weight_g: 145 });
const waiting = (await op.get('/api/putaway')).items;
const item = (sku) => waiting.find((i) => i.sku === sku);
await putawayUnits(item('KB-1001'), 1); // the other pallet is labelled and waits for its place
await putawayUnits(item('KB-1002'));
await putawayUnits(item('KG-2001'));
await putawayUnits(item('KG-2004'));
for (const sku of ['KB-1003', 'KB-1004', 'KG-2002', 'KG-2003', 'DK-3001', 'DK-3002', 'DK-3003', 'DK-3004']) await putawayPieces(item(sku));
// KB-1005 (no weight yet) waits: the handheld asks to weigh it first

/* ------------------------------------------------------------------ orders */
step('Rendelések');
const address = (zip, city, street) => ({ zip, city, address: street, phone: '+36301234567', email: 'vevo@example.com' });
const ORDERS = [
  ['KUTYA', 'Kiss Anna', 'gls', '#10021', address('1111', 'Budapest', 'Fő utca 1.'), [['KB-1003', 2], ['KB-1004', 1]]],
  ['KUTYA', 'Nagy Béla', 'foxpost', '#10022', { ...address('4024', 'Debrecen', 'Piac utca 10.'), pickup_point: 'HU1234', cod_amount: 12990 }, [['KB-1001', 1], ['KB-1005', 2]]],
  ['KUTYA', 'Tóth Csilla', 'mpl', '#10023', address('6720', 'Szeged', 'Kárász utca 5.'), [['KB-1002', 1]]],
  ['KONYHA', 'Szabó Gergely', 'gls', 'KG-5501', address('9021', 'Győr', 'Baross út 12.'), [['KG-2002', 1], ['KG-2003', 1]]],
  ['KONYHA', 'Varga Eszter', 'dpd', 'KG-5502', address('7621', 'Pécs', 'Király utca 3.'), [['KG-2001', 1]]],
  ['DIVAT', 'Molnár Lili', 'gls', 'DK-701', address('8000', 'Székesfehérvár', 'Fő utca 7.'), [['DK-3001', 2], ['DK-3003', 1]]],
  ['DIVAT', 'Farkas Bence', 'foxpost', 'DK-702', { ...address('3530', 'Miskolc', 'Széchenyi utca 20.'), pickup_point: 'HU5678' }, [['DK-3002', 1], ['DK-3004', 1]]],
  ['DIVAT', 'Kovács Réka', 'gls', 'DK-703', address('2600', 'Vác', 'Március 15. tér 2.'), [['DK-3001', 1], ['DK-3002', 1]]],
  ['KONYHA', 'Balogh Tamás', 'mpl', 'KG-5503', address('5000', 'Szolnok', 'Kossuth tér 4.'), [['KG-2004', 1], ['KG-2002', 2]]],
  ['KUTYA', 'Horváth Zsófia', 'gls', '#10024', address('1052', 'Budapest', 'Váci utca 15.'), [['KB-1004', 2], ['KB-1003', 3]]],
];
const orders = [];
for (const [c, name, carrier, ext, addr, lines] of ORDERS) {
  orders.push(await lead.post('/api/orders', { client_id: clientId[c], customer_name: name, carrier, external_number: ext, ...addr,
    lines: lines.map(([sku, qty]) => ({ product_id: product[sku].id, qty })) }));
}

/* ------------------------------------------------------------------ picking */
step('Kiszedés');
let round = await op.post('/api/picking');
for (const [i, o] of round.orders.entries()) await op.post(`/api/picking/${round.id}/tote`, { order_id: o.order_id, code: `T-${String(i + 1).padStart(3, '0')}` });
round = await op.get(`/api/picking/${round.id}`);
const totes = Object.fromEntries(round.orders.map((o) => [o.order_id, o.tote]));
while (round.next) {
  const it = round.next;
  const base = `/api/picking/${round.id}/items/${it.id}`;
  const loc = await op.post(`${base}/location`, { code: it.location });
  if (!loc.identified) await op.post(`${base}/product`, { code: it.unit || product[it.sku].ean });
  round = await op.post(`${base}/pick`, { qty: it.qty, tote: totes[it.order_id] });
}
await op.post(`/api/picking/${round.id}/finish`, {});

/* ------------------------------------------------------------------ packing and handover */
step('Csomagolás és átadás');
const shipped = [];
let parcel = 1;
for (const o of round.orders.filter((x) => x.carrier === 'gls').slice(0, 3)) {
  const d = await op.post('/api/packing/open', { code: o.tote });
  for (const l of d.lines) {
    for (let i = 0; i < l.qty; i++) {
      if (l.has_barcode) await op.post(`/api/packing/${d.id}/scan`, { code: product[l.sku].ean });
      else await op.post(`/api/packing/${d.id}/choose`, { product_id: l.product_id });
    }
  }
  await op.post(`/api/packing/${d.id}/packaging`, { code: 'ANYAG-02' });
  await op.post(`/api/packing/${d.id}/close-package`);
  const tracking = `GLS${String(90000000000 + parcel++)}`;
  await op.post(`/api/packing/${d.id}/tracking`, { numbers: [tracking] });
  await op.post(`/api/packing/${d.id}/dispatch`, { code: 'KIADO-GLS' });
  await op.post('/api/handovers/scan', { carrier: 'gls', code: tracking });
  shipped.push({ order: d, tracking });
}
const handover = await op.get('/api/handovers/carrier/gls');
await op.post(`/api/handovers/${handover.handover.id}/close`, { driver_name: 'Kovács Gábor', plate: 'GLS-001', signature: SIGNATURE });

/* ------------------------------------------------------------------ returns */
step('Visszáru');
const kutya = shipped.find((s) => s.order.client_id === clientId.KUTYA) || shipped[0];
const rt = await op.post('/api/returns/scan', { code: kutya.tracking });
const lines = kutya.order.lines;
await op.post(`/api/returns/${rt.id}/lines`, { product_id: lines[0].product_id, qty: 1, sellable: true });
if (lines[1]) {
  const r = await op.post(`/api/returns/${rt.id}/lines`, { product_id: lines[1].product_id, qty: 1, sellable: false, reason: 'damaged', photo_ids: [await photo(op, kutya.order.client_id)] });
  await op.post(`/api/stock/${r.quarantine.stock_id}/quarantine`, { code: r.quarantine.location });
}
await op.post(`/api/returns/${rt.id}/finish`);
await op.post('/api/returns/unmatched', { code: 'MPL7700112233', photo_ids: [await photo(op, '')] });

/* ------------------------------------------------------------------ done */
console.log(`\nKész: ${BASE}\n`);
console.log(`Adminisztrátor: admin@fully.hu / ${adminPassword}`);
console.log(`Műszakvezető:   ${users.lead.email} / ${leadPassword}`);
console.log(`Raktáros:       ${users.op.email} / ${users.op.password} (szabad áttárolás joggal)`);
console.log(`Raktáros 2:     ${users.op2.email} / ${users.op2.password} (ideiglenes, első belépéskor csere)`);
console.log(`Ügyfélportál:   ${users.portal.email} / ${users.portal.password} (ideiglenes, első belépéskor csere)`);
