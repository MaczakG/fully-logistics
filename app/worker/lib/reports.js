// The reports a client gets from us (Értesítések, constants NOTIFICATIONS): each one built for one
// client as a file. Tables come as Excel or CSV, the daily closing report and the monthly summary as
// PDF. Every builder returns { filename, contentType, body, empty, subject, text }: empty when there
// is nothing to say (no low stock, nothing shipped), so the scheduled job sends nothing.

import { all, first, getSetting } from './db.js';
import { toCsv } from './csv.js';
import { XLSX_TYPE, xlsx } from './xlsx.js';
import { Pdf, PAGE } from './pdf.js';
import { addDays, budapestDate, budapestDayBounds, monthRange } from './time.js';
import { CARRIERS, LOCATION_KINDS, STATUSES, UNIT_TYPES } from './constants.js';

const huDate = (d) => (d ? `${d.slice(0, 4)}. ${d.slice(5, 7)}. ${d.slice(8, 10)}.` : '');
const huDateTime = (iso) => (iso ? new Intl.DateTimeFormat('hu-HU', { timeZone: 'Europe/Budapest', dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso)) : '');
const int = (n) => Math.round(Number(n) || 0).toLocaleString('hu-HU');
const MONTHS = ['január', 'február', 'március', 'április', 'május', 'június', 'július', 'augusztus', 'szeptember', 'október', 'november', 'december'];
const monthLabel = (period) => `${period.slice(0, 4)}. ${MONTHS[Number(period.slice(5, 7)) - 1]}`;
const slug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();

// sheets: [{ name, columns: [{ label, width, value(row) }], rows }] -> the file in xlsx or csv (the
// first sheet only).
function table(format, name, sheets) {
  if (format === 'csv') {
    const s = sheets[0];
    return { filename: `${name}.csv`, contentType: 'text/csv; charset=utf-8', body: new TextEncoder().encode(toCsv(s.columns, s.rows)) };
  }
  return {
    filename: `${name}.xlsx`,
    contentType: XLSX_TYPE,
    body: xlsx(sheets.map((s) => ({ name: s.name, columns: s.columns, rows: s.rows.map((r) => s.columns.map((c) => c.value(r))) }))),
  };
}

/* ------------------------------------------------------------ stock list */
async function stockRows(db, clientId) {
  return all(db, `SELECT s.id, s.qty, s.status, s.lot, s.expiry, s.received_on, l.code AS location, l.kind AS location_kind, u.code AS unit,
      p.id AS product_id, p.sku, p.name, (SELECT GROUP_CONCAT(code, ' ') FROM barcodes WHERE product_id = p.id) AS codes,
      (SELECT COALESCE(SUM(qty), 0) FROM reservations WHERE stock_id = s.id) AS reserved
    FROM stock s JOIN products p ON p.id = s.product_id JOIN locations l ON l.id = s.location_id LEFT JOIN units u ON u.id = s.unit_id
    WHERE s.client_id = ? AND s.qty > 0 ORDER BY p.sku, l.seq, l.code`, clientId);
}
const free = (s) => (s.status === 'available' ? s.qty - s.reserved : 0);

export async function stockList(db, client, { format = 'xlsx', day = budapestDate() } = {}) {
  const rows = await stockRows(db, client.id);
  const byArticle = new Map();
  for (const s of rows) {
    const a = byArticle.get(s.product_id) || { sku: s.sku, name: s.name, codes: s.codes || '', qty: 0, reserved: 0, free: 0, quarantine: 0 };
    a.qty += s.qty;
    a.reserved += s.reserved;
    a.free += free(s);
    if (s.status !== 'available') a.quarantine += s.qty;
    byArticle.set(s.product_id, a);
  }
  const file = table(format, `keszlet-${slug(client.code)}-${day}`, [
    { name: 'Cikkenként', rows: [...byArticle.values()], columns: [
      { label: 'Cikkszám', width: 14, value: (a) => a.sku },
      { label: 'Megnevezés', width: 36, value: (a) => a.name },
      { label: 'Vonalkód', width: 16, value: (a) => a.codes },
      { label: 'Készlet (db)', value: (a) => a.qty },
      { label: 'Foglalt (db)', value: (a) => a.reserved },
      { label: 'Szabad (db)', value: (a) => a.free },
      { label: 'Nem eladható (db)', width: 18, value: (a) => a.quarantine },
    ] },
    { name: 'Helyenként', rows, columns: [
      { label: 'Cikkszám', width: 14, value: (s) => s.sku },
      { label: 'Megnevezés', width: 36, value: (s) => s.name },
      { label: 'Vonalkód', width: 16, value: (s) => s.codes || '' },
      { label: 'Hely', value: (s) => s.location },
      { label: 'Helytípus', width: 14, value: (s) => LOCATION_KINDS[s.location_kind] || s.location_kind },
      { label: 'Egység', value: (s) => s.unit || '' },
      { label: 'LOT', value: (s) => s.lot },
      { label: 'Lejárat', value: (s) => s.expiry },
      { label: 'Beérkezett', value: (s) => s.received_on },
      { label: 'Mennyiség (db)', width: 15, value: (s) => s.qty },
      { label: 'Foglalt (db)', value: (s) => s.reserved },
      { label: 'Állapot', width: 22, value: (s) => (STATUSES.stock[s.status] || {}).label || s.status },
    ] },
  ]);
  return { ...file, empty: false, subject: `Készletlista: ${client.name}, ${huDate(day)}`, text: `Mellékelten küldjük a(z) ${huDate(day)} napi készletlistát: ${byArticle.size} cikk, ${int(rows.reduce((a, s) => a + s.qty, 0))} db.` };
}

/* ------------------------------------------------------------ shipped list */
async function shippedOrders(db, clientId, day) {
  const [from, to] = budapestDayBounds(day);
  return all(db, `SELECT o.id, o.number, o.external_number, o.customer_name, o.city, o.carrier, o.shipped_at, o.cod_amount,
      (SELECT GROUP_CONCAT(tracking_number, ', ') FROM packages WHERE order_id = o.id AND tracking_number <> '') AS tracking,
      (SELECT COUNT(*) FROM packages WHERE order_id = o.id) AS packages,
      (SELECT COALESCE(SUM(qty), 0) FROM order_lines WHERE order_id = o.id) AS pieces
    FROM orders o WHERE o.client_id = ? AND o.status = 'shipped' AND o.shipped_at >= ? AND o.shipped_at < ? ORDER BY o.shipped_at, o.number`, clientId, from, to);
}

export async function shippedList(db, client, { format = 'xlsx', day = budapestDate() } = {}) {
  const rows = await shippedOrders(db, client.id, day);
  const file = table(format, `feladas-${slug(client.code)}-${day}`, [{ name: 'Feladva', rows, columns: [
    { label: 'Webshop rendelésszám', width: 20, value: (o) => o.external_number || '' },
    { label: 'Rendelés', width: 16, value: (o) => o.number },
    { label: 'Vásárló', width: 26, value: (o) => o.customer_name },
    { label: 'Város', width: 16, value: (o) => o.city },
    { label: 'Futár', width: 18, value: (o) => CARRIERS[o.carrier] || o.carrier || '' },
    { label: 'Csomagszám', width: 30, value: (o) => o.tracking || '' },
    { label: 'Csomag', value: (o) => o.packages },
    { label: 'Darab', value: (o) => o.pieces },
    { label: 'Utánvét (Ft)', width: 14, value: (o) => o.cod_amount || '' },
    { label: 'Feladva', width: 18, value: (o) => huDateTime(o.shipped_at) },
  ] }]);
  return { ...file, empty: !rows.length, subject: `Feladási lista: ${client.name}, ${huDate(day)}`, text: `A(z) ${huDate(day)} napon ${rows.length} rendelést adtunk fel. A csomagszámokat a melléklet tartalmazza.` };
}

/* ------------------------------------------------------------ low stock, expiring stock */
// Fogyó készlet: the articles whose free stock is below the threshold set on the article's page.
export async function lowStock(db, client, { format = 'xlsx', day = budapestDate() } = {}) {
  const rows = (await all(db, `SELECT p.sku, p.name, p.alert_qty,
      (SELECT COALESCE(SUM(s.qty), 0) FROM stock s WHERE s.product_id = p.id AND s.status = 'available') AS available,
      (SELECT COALESCE(SUM(r.qty), 0) FROM reservations r JOIN stock s ON s.id = r.stock_id WHERE s.product_id = p.id) AS reserved,
      (SELECT COALESCE(SUM(s.qty), 0) FROM stock s WHERE s.product_id = p.id AND s.status = 'putaway') AS incoming
    FROM products p WHERE p.client_id = ? AND p.active = 1 ORDER BY p.sku`, client.id))
    .map((p) => ({ ...p, free: Math.max(0, p.available - p.reserved), limit: p.alert_qty }))
    .filter((p) => p.limit != null && p.free < p.limit);
  const file = table(format, `fogyo-keszlet-${slug(client.code)}-${day}`, [{ name: 'Fogyó készlet', rows, columns: [
    { label: 'Cikkszám', width: 14, value: (p) => p.sku },
    { label: 'Megnevezés', width: 36, value: (p) => p.name },
    { label: 'Szabad (db)', value: (p) => p.free },
    { label: 'Küszöb (db)', value: (p) => p.limit },
    { label: 'Foglalt (db)', value: (p) => p.reserved },
    { label: 'Betárolás alatt (db)', width: 20, value: (p) => p.incoming },
  ] }]);
  return { ...file, empty: !rows.length, subject: `Fogyó készlet: ${client.name}, ${rows.length} cikk`, text: `${rows.length} cikk szabad készlete a küszöb alá esett. A listát a melléklet tartalmazza.` };
}

// Lejáró készlet: the batches whose expiry is nearer than the days set on the article's page.
export async function expiringStock(db, client, { format = 'xlsx', day = budapestDate() } = {}) {
  const rows = (await all(db, `SELECT s.qty, s.lot, s.expiry, s.status, l.code AS location, p.sku, p.name, p.expiry_alert_days
    FROM stock s JOIN products p ON p.id = s.product_id JOIN locations l ON l.id = s.location_id
    WHERE s.client_id = ? AND s.qty > 0 AND s.expiry <> '' AND p.expiry_alert_days IS NOT NULL ORDER BY s.expiry, p.sku`, client.id))
    .filter((s) => s.expiry <= addDays(day, s.expiry_alert_days));
  const file = table(format, `lejaro-keszlet-${slug(client.code)}-${day}`, [{ name: 'Lejáró készlet', rows, columns: [
    { label: 'Lejárat', value: (s) => s.expiry },
    { label: 'Hátra (nap)', value: (s) => Math.round((Date.parse(s.expiry) - Date.parse(day)) / 86400000) },
    { label: 'Cikkszám', width: 14, value: (s) => s.sku },
    { label: 'Megnevezés', width: 36, value: (s) => s.name },
    { label: 'LOT', value: (s) => s.lot },
    { label: 'Hely', value: (s) => s.location },
    { label: 'Mennyiség (db)', width: 15, value: (s) => s.qty },
    { label: 'Figyelés (nap)', width: 15, value: (s) => s.expiry_alert_days },
    { label: 'Állapot', width: 22, value: (s) => (STATUSES.stock[s.status] || {}).label || s.status },
  ] }]);
  return { ...file, empty: !rows.length, subject: `Lejáró készlet: ${client.name}, ${rows.length} tétel`, text: `${rows.length} készlettétel lejárata közeleg (a cikkeknél beállított napszámon belül). A listát a melléklet tartalmazza.` };
}

/* ------------------------------------------------------------ PDF pieces */
const M = 40;
const R = PAGE.width - M;

function pdfDoc(company, title, sub) {
  const pdf = new Pdf();
  const st = { pdf, y: M + 10 };
  pdf.text(company || 'Fully Logistics', M, st.y, { size: 9, gray: 0.35 });
  st.y += 24;
  pdf.text(title, M, st.y, { size: 18, bold: true });
  st.y += 18;
  pdf.text(sub, M, st.y, { size: 10, gray: 0.35 });
  st.y += 24;
  return st;
}
const need = (st, h) => { if (st.y + h > PAGE.height - M) { st.pdf.addPage(); st.y = M + 10; } };

// Key figures, two columns of label: value.
function figures(st, items) {
  const half = (R - M) / 2;
  items.forEach(([label, value], i) => {
    const x = M + (i % 2) * half;
    if (i % 2 === 0) need(st, 16);
    st.pdf.text(label, x, st.y, { size: 10, gray: 0.35 });
    st.pdf.text(String(value), x + half - 20, st.y, { size: 10, bold: true, align: 'right' });
    if (i % 2 === 1 || i === items.length - 1) st.y += 16;
  });
  st.y += 10;
}

// A titled table; cols: [{ label, w (share of the width), align, value(row) }].
function pdfTable(st, title, cols, rows, empty) {
  need(st, 50);
  st.pdf.text(title, M, st.y, { size: 12, bold: true });
  st.y += 8;
  if (!rows.length) {
    st.y += 12;
    st.pdf.text(empty, M, st.y, { size: 9, gray: 0.35 });
    st.y += 22;
    return;
  }
  const total = cols.reduce((a, c) => a + c.w, 0);
  const xs = [];
  let x = M;
  for (const c of cols) { xs.push(x); x += ((R - M) * c.w) / total; }
  const fit = (s, w) => {
    let t = String(s ?? '');
    while (t && st.pdf.width(t, 8) > w - 8) t = t.slice(0, -1);
    return t.length < String(s ?? '').length ? `${t.slice(0, -1)}…` : t;
  };
  const head = () => {
    st.pdf.rect(M, st.y, R - M, 16);
    cols.forEach((c, i) => {
      const w = ((R - M) * c.w) / total;
      st.pdf.text(c.label, c.align === 'right' ? xs[i] + w - 4 : xs[i] + 4, st.y + 11, { size: 8, bold: true, align: c.align || 'left' });
    });
    st.y += 16;
  };
  head();
  for (const r of rows) {
    if (st.y + 14 > PAGE.height - M) { st.pdf.addPage(); st.y = M + 10; head(); }
    cols.forEach((c, i) => {
      const w = ((R - M) * c.w) / total;
      st.pdf.text(fit(c.value(r), w), c.align === 'right' ? xs[i] + w - 4 : xs[i] + 4, st.y + 10, { size: 8, align: c.align || 'left' });
    });
    st.y += 14;
    st.pdf.line(M, st.y, R, st.y);
  }
  st.y += 22;
}

/* ------------------------------------------------------------ daily closing report */
export async function dailyReport(db, client, { day = budapestDate() } = {}) {
  const company = (await getSetting(db, 'company', {})) || {};
  const [from, to] = budapestDayBounds(day);
  const received = await all(db, 'SELECT id FROM orders WHERE client_id = ? AND created_at >= ? AND created_at < ?', client.id, from, to);
  const shipped = await shippedOrders(db, client.id, day);
  const open = await all(db, `SELECT o.number, o.external_number, o.customer_name, o.status, o.created_at FROM orders o
    WHERE o.client_id = ? AND o.status NOT IN ('shipped', 'cancelled') ORDER BY o.created_at`, client.id);
  const receipts = await all(db, `SELECT r.number, r.delivery_note, (SELECT COUNT(*) FROM receipt_lines WHERE receipt_id = r.id) AS lines,
      (SELECT COUNT(*) FROM receipt_issues WHERE receipt_id = r.id) AS issues
    FROM receipts r WHERE r.client_id = ? AND r.status = 'closed' AND r.archived_at IS NULL AND r.closed_at >= ? AND r.closed_at < ? ORDER BY r.closed_at`, client.id, from, to);
  const returns = await all(db, `SELECT r.number, r.status, COALESCE(o.external_number, o.number, '') AS order_number,
      (SELECT COALESCE(SUM(qty), 0) FROM return_lines WHERE return_id = r.id) AS pieces
    FROM returns r LEFT JOIN orders o ON o.id = r.order_id WHERE r.client_id = ? AND r.archived_at IS NULL AND r.created_at >= ? AND r.created_at < ? ORDER BY r.created_at`, client.id, from, to);
  const shortage = open.filter((o) => o.status === 'shortage');

  const st = pdfDoc(company.name, `Napi záró jelentés: ${huDate(day)}`, `${client.name} (${client.code})`);
  figures(st, [
    ['Beérkezett rendelés', int(received.length)],
    ['Feladott rendelés', int(shipped.length)],
    ['Feladott csomag', int(shipped.reduce((a, o) => a + o.packages, 0))],
    ['Feladott darab', int(shipped.reduce((a, o) => a + o.pieces, 0))],
    ['Nyitott rendelés', int(open.length)],
    ['Ebből készlethiányos', int(shortage.length)],
    ['Lezárt átvétel', int(receipts.length)],
    ['Beérkezett visszáru', int(returns.length)],
  ]);
  pdfTable(st, 'Feladott rendelések', [
    { label: 'Webshop szám', w: 2, value: (o) => o.external_number || '' },
    { label: 'Rendelés', w: 2, value: (o) => o.number },
    { label: 'Vásárló', w: 3, value: (o) => o.customer_name },
    { label: 'Futár', w: 2, value: (o) => CARRIERS[o.carrier] || o.carrier || '' },
    { label: 'Csomagszám', w: 4, value: (o) => o.tracking || '' },
    { label: 'Db', w: 1, align: 'right', value: (o) => int(o.pieces) },
  ], shipped, 'Ma nem adtunk fel rendelést.');
  if (shortage.length) {
    pdfTable(st, 'Készlethiány miatt váró rendelések', [
      { label: 'Webshop szám', w: 2, value: (o) => o.external_number || '' },
      { label: 'Rendelés', w: 2, value: (o) => o.number },
      { label: 'Vásárló', w: 4, value: (o) => o.customer_name },
      { label: 'Beérkezett', w: 3, value: (o) => huDateTime(o.created_at) },
    ], shortage, '');
  }
  pdfTable(st, 'Lezárt átvételek', [
    { label: 'Átvétel', w: 2, value: (r) => r.number },
    { label: 'Szállítólevél / CMR', w: 4, value: (r) => r.delivery_note },
    { label: 'Tételek', w: 1, align: 'right', value: (r) => int(r.lines) },
    { label: 'Eltérés', w: 1, align: 'right', value: (r) => (r.issues ? int(r.issues) : '') },
  ], receipts, 'Ma nem zártunk le átvételt.');
  pdfTable(st, 'Beérkezett visszáruk', [
    { label: 'Visszáru', w: 2, value: (r) => r.number },
    { label: 'Rendelés', w: 3, value: (r) => r.order_number },
    { label: 'Db', w: 1, align: 'right', value: (r) => int(r.pieces) },
    { label: 'Állapot', w: 3, value: (r) => (STATUSES.return[r.status] || {}).label || r.status },
  ], returns, 'Ma nem érkezett visszáru.');

  const activity = received.length + shipped.length + receipts.length + returns.length;
  return {
    filename: `napi-zaro-${slug(client.code)}-${day}.pdf`, contentType: 'application/pdf', body: st.pdf.output(), empty: activity === 0,
    subject: `Napi záró jelentés: ${client.name}, ${huDate(day)}`,
    text: `A(z) ${huDate(day)} napon: ${received.length} rendelés érkezett, ${shipped.length} rendelést adtunk fel, ${open.length} rendelés nyitott${shortage.length ? ` (ebből ${shortage.length} készlethiány miatt vár)` : ''}. A részletek a mellékelt PDF-ben.`,
  };
}

/* ------------------------------------------------------------ monthly summary */
export async function monthlySummary(db, client, { period } = {}) {
  const company = (await getSetting(db, 'company', {})) || {};
  const { from, to, days } = monthRange(period);
  const [start] = budapestDayBounds(from);
  const [, end] = budapestDayBounds(to);
  const rows = [];
  for (let i = 0; i < days; i++) rows.push({ day: addDays(from, i), received: 0, shipped: 0, pieces: 0, packages: 0, inbound: 0, returns: 0 });
  const at = (iso) => rows.find((r) => r.day === budapestDate(new Date(iso)));
  for (const o of await all(db, 'SELECT created_at FROM orders WHERE client_id = ? AND created_at >= ? AND created_at < ?', client.id, start, end)) at(o.created_at).received++;
  for (const o of await all(db, `SELECT o.shipped_at, (SELECT COALESCE(SUM(qty), 0) FROM order_lines WHERE order_id = o.id) AS pieces,
      (SELECT COUNT(*) FROM packages WHERE order_id = o.id) AS packages
    FROM orders o WHERE o.client_id = ? AND o.status = 'shipped' AND o.shipped_at >= ? AND o.shipped_at < ?`, client.id, start, end)) {
    const r = at(o.shipped_at);
    r.shipped++;
    r.pieces += o.pieces;
    r.packages += o.packages;
  }
  const units = { pallet: 0, box: 0, piece: 0 };
  for (const l of await all(db, `SELECT r.closed_at, l.unit_type, l.qty FROM receipt_lines l JOIN receipts r ON r.id = l.receipt_id
    WHERE r.client_id = ? AND r.status = 'closed' AND r.closed_at >= ? AND r.closed_at < ?`, client.id, start, end)) {
    at(l.closed_at).inbound += l.qty;
    units[l.unit_type] += l.qty;
  }
  for (const r of await all(db, 'SELECT created_at FROM returns WHERE client_id = ? AND archived_at IS NULL AND created_at >= ? AND created_at < ?', client.id, start, end)) at(r.created_at).returns++;
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);

  const st = pdfDoc(company.name, `Havi forgalmi kimutatás: ${monthLabel(period)}`, `${client.name} (${client.code})`);
  figures(st, [
    ['Beérkezett rendelés', int(sum('received'))],
    ['Feladott rendelés', int(sum('shipped'))],
    ['Feladott darab', int(sum('pieces'))],
    ['Feladott csomag', int(sum('packages'))],
    ['Átvett raklap', int(units.pallet)],
    ['Átvett doboz', int(units.box)],
    ['Átvett darab', int(units.piece)],
    ['Visszáru (csomag)', int(sum('returns'))],
  ]);
  pdfTable(st, 'Napi bontás', [
    { label: 'Nap', w: 2, value: (r) => huDate(r.day) },
    { label: 'Beérkezett', w: 2, align: 'right', value: (r) => int(r.received) },
    { label: 'Feladott', w: 2, align: 'right', value: (r) => int(r.shipped) },
    { label: 'Darab', w: 2, align: 'right', value: (r) => int(r.pieces) },
    { label: 'Csomag', w: 2, align: 'right', value: (r) => int(r.packages) },
    { label: 'Átvett egység', w: 2, align: 'right', value: (r) => int(r.inbound) },
    { label: 'Visszáru', w: 2, align: 'right', value: (r) => int(r.returns) },
  ], rows, '');
  return {
    filename: `havi-kimutatas-${slug(client.code)}-${period}.pdf`, contentType: 'application/pdf', body: st.pdf.output(), empty: false,
    subject: `Havi forgalmi kimutatás: ${client.name}, ${monthLabel(period)}`,
    text: `Mellékelten küldjük a(z) ${monthLabel(period)} havi forgalmi kimutatást: ${int(sum('shipped'))} feladott rendelés, ${int(sum('pieces'))} darab, ${int(sum('packages'))} csomag.`,
  };
}

// The report of a notification kind for a client. -> the builder's result
export async function buildReport(db, client, setting, { day = budapestDate() } = {}) {
  const opts = { format: setting.format, day };
  switch (setting.kind) {
    case 'stock_list': return stockList(db, client, opts);
    case 'daily_report': return dailyReport(db, client, opts);
    case 'shipped_list': return shippedList(db, client, opts);
    case 'low_stock': return lowStock(db, client, opts);
    case 'expiry': return expiringStock(db, client, opts);
    case 'monthly_summary': return monthlySummary(db, client, { period: addDays(`${day.slice(0, 7)}-01`, -1).slice(0, 7) });
    default: throw new Error(`no report for ${setting.kind}`);
  }
}

export const clientRowFor = (db, id) => first(db, 'SELECT * FROM clients WHERE id = ?', id);
