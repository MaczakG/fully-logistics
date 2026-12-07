// Számlázás (docs/specifikacio.md 12.). Every fee comes from the scans already made: the steps put
// a row in the fee ledger (billing_entries) the moment they happen, the nightly snapshot adds the
// storage days. A row's price is the client's price valid on its day (client_prices); packaging is
// at its list price plus the packaging markup, a correction carries its own amount. The month of a client adds up to a
// statement; the administrator checks and corrects it, approves it (its lines are frozen) and sends
// the invoice to Billingo.

import { all, batch, first, getSetting, run, setSetting, stmt } from './db.js';
import { CARRIERS, CORRECTION, FEE_ITEMS } from './constants.js';
import { addDays, budapestDate, monthRange, nowIso } from './time.js';
import { decryptJson, encryptJson } from './crypto.js';
import { storeFile } from './files.js';
import { conflict, HttpError, notFound } from './http.js';
import { integrationLog } from './audit.js';
import { convertLines, fxFor, invoiceOpen, needsRate, rateCurrencies, rateTypeLabel, refreshRates, spreadOf } from './fx.js';
import { FX_INVOICE_HOUR } from './constants.js';
import * as billingo from '../integrations/invoicing/billingo.js';

// A storage fee of a location type (Helytípusok): 'storage_type:<id>', priced like the others.
export const TYPE_PREFIX = 'storage_type:';
const typeItem = (key, type) => ({ key, label: `Tárolás, ${type ? type.name : 'helytípus'}`, unit: 'hely/nap', step: 'Éjjeli pillanatkép', type: true });
export const feeItem = (key, types) => {
  if (key === CORRECTION.key) return CORRECTION;
  if (String(key).startsWith(TYPE_PREFIX)) return typeItem(key, types && types.get(Number(key.slice(TYPE_PREFIX.length))));
  return FEE_ITEMS.find((f) => f.key === key);
};
export async function locationTypes(db) {
  return new Map((await all(db, 'SELECT * FROM location_types ORDER BY kind, name')).map((t) => [t.id, t]));
}
// The fee items of the price table: the specification's, the location types' after the storage ones.
export async function feeItemsWithTypes(db) {
  const types = [...(await locationTypes(db)).values()];
  const out = [];
  for (const f of FEE_ITEMS) {
    out.push(f);
    if (f.key === 'storage_pickface') {
      for (const t of types) out.push({ ...typeItem(`${TYPE_PREFIX}${t.id}`, t), note: `Helytípus: ${t.code}${t.size ? `, ${t.size}` : ''}${t.active ? '' : ' (inaktív)'}.`, kind: t.kind });
    }
  }
  return out;
}

// Rounds to whole forints the way an invoice does (half away from zero).
export function roundHuf(x) {
  const n = Number(x) || 0;
  const r = Math.round(Math.round(Math.abs(n) * 100) / 100);
  return r === 0 ? 0 : n < 0 ? -r : r;
}
const round2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
// An invoice amount: whole forints, cents of a foreign currency.
export function roundAmount(x, currency = 'HUF') {
  if (currency === 'HUF') return roundHuf(x);
  const n = Number(x) || 0;
  const r = Math.round(Math.round(Math.abs(n) * 10000) / 100) / 100;
  return r === 0 ? 0 : n < 0 ? -r : r;
}

/* ------------------------------------------------------------ the ledger */
// One automatic row; key makes it once only (a step done twice, a retried request).
export function entryStmt(ctx, { clientId, item, qty, day = budapestDate(), refType = '', refId = null, refNumber = '', unitPrice = null, note = '', key }) {
  return stmt(ctx.env.DB, `INSERT OR IGNORE INTO billing_entries (client_id, item, qty, day, step, ref_type, ref_id, ref_number, unit_price, note, manual, auto_key, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`, clientId, item, qty, day, feeItem(item).step, refType, refId, refNumber, unitPrice, note, key, ctx.user ? ctx.user.id : null);
}

// ÁT4: a received receipt line, in the unit chosen at receiving.
export const inboundStmt = (ctx, receipt, line) => entryStmt(ctx, {
  clientId: receipt.client_id, item: `inbound_${line.unit_type}`, qty: line.qty, refType: 'receipt', refId: receipt.id, refNumber: receipt.number, key: `inbound:${line.id}`,
});

// CS2 and CS5, when the order is packed: the pieces above the first, and every packaging piece of
// its parcels at its list price plus the client's markup of the day (rows already made keep their
// price).
export async function packedStmts(ctx, order) {
  const db = ctx.env.DB;
  const { pct: markup } = await clientPackagingMarkup(ctx.env, order.client_id);
  const pieces = (await first(db, 'SELECT COALESCE(SUM(packed_qty), 0) AS n FROM order_lines WHERE order_id = ?', order.id)).n;
  const out = [];
  if (pieces > 1) out.push(entryStmt(ctx, { clientId: order.client_id, item: 'extra_piece', qty: pieces - 1, refType: 'order', refId: order.id, refNumber: order.number, key: `extra:${order.id}` }));
  const used = await all(db, `SELECT pk.id AS package_id, p.id, p.name, p.list_price FROM packages pk
    JOIN packaging p ON p.id = pk.packaging_id OR p.id = pk.filler_id WHERE pk.order_id = ? ORDER BY pk.seq, p.id`, order.id);
  for (const u of used) {
    out.push(entryStmt(ctx, { clientId: order.client_id, item: 'packaging', qty: 1, unitPrice: packagingClientPrice(u.list_price, markup), note: u.name, refType: 'order', refId: order.id,
      refNumber: order.number, key: `packaging:${u.package_id}:${u.id}` }));
  }
  return out;
}

// CS8: the order handed to the courier.
export const shippedStmt = (ctx, order) => entryStmt(ctx, {
  clientId: order.client_id, item: 'order_base', qty: 1, refType: 'order', refId: order.id, refNumber: order.number, key: `order:${order.id}`,
});

// VR1: a return once its client is known; VR4: a line of it; VR7: a decision carried out.
export const returnStmt = (ctx, ret) => entryStmt(ctx, {
  clientId: ret.client_id, item: 'return_package', qty: 1, refType: 'return', refId: ret.id, refNumber: ret.number, key: `return:${ret.id}`,
});
export const returnLineStmt = (ctx, ret, lineId) => entryStmt(ctx, {
  clientId: ret.client_id, item: 'return_line', qty: 1, refType: 'return', refId: ret.id, refNumber: ret.number, key: `rline:${lineId}`,
});
export const decisionStmt = (ctx, line) => entryStmt(ctx, {
  clientId: line.client_id, item: 'return_decision', qty: 1, refType: 'return', refId: line.rid, refNumber: line.number, note: line.decision, key: `decision:${line.id}`,
});

/* ------------------------------------------------------------ the nightly storage snapshot */
const STORAGE_ITEM = { pallet: 'storage_pallet', quarantine: 'storage_pallet', shelf: 'storage_shelf', pickface: 'storage_pickface' };

// The storage locations holding goods at 00:00, by client and location kind; one ledger row a
// client and kind with the number of locations (hely/nap). Once a day: the first run after midnight.
export async function storageSnapshot(env, day = budapestDate()) {
  const db = env.DB;
  if (await first(db, 'SELECT day FROM snapshot_runs WHERE day = ?', day)) return null;
  const rows = await all(db, `SELECT DISTINCT s.location_id, s.client_id, l.kind, l.type_id FROM stock s JOIN locations l ON l.id = s.location_id
    WHERE s.qty > 0 AND l.kind IN ('pallet', 'shelf', 'pickface', 'quarantine')`);
  const counts = new Map();
  for (const r of rows) {
    // a location with a type is priced by its type, one without by its kind
    const k = `${r.client_id}|${r.type_id ? `${TYPE_PREFIX}${r.type_id}` : STORAGE_ITEM[r.kind]}`;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const ctx = { env, user: null };
  await batch(db, [
    ...rows.map((r) => stmt(db, 'INSERT OR IGNORE INTO storage_snapshots (day, location_id, client_id, kind, type_id) VALUES (?, ?, ?, ?, ?)', day, r.location_id, r.client_id, r.kind, r.type_id)),
    ...[...counts].map(([k, n]) => {
      const [clientId, item] = k.split('|');
      return entryStmt(ctx, { clientId: Number(clientId), item, qty: n, day, refType: 'snapshot', key: `storage:${day}:${clientId}:${item}` });
    }),
    stmt(db, 'INSERT OR IGNORE INTO snapshot_runs (day, locations) VALUES (?, ?)', day, rows.length),
  ]);
  return { day, locations: rows.length, entries: counts.size };
}

/* ------------------------------------------------------------ prices */
export async function pricesOf(db, clientId) {
  return all(db, `SELECT p.*, u.name AS created_by_name FROM client_prices p LEFT JOIN users u ON u.id = p.created_by
    WHERE p.client_id = ? ORDER BY p.item, p.valid_from`, clientId);
}
// The price of an item on a day: the latest one valid from that day or earlier.
export function priceOn(prices, item, day) {
  let hit = null;
  for (const p of prices) if (p.item === item && p.valid_from <= day && (!hit || p.valid_from >= hit.valid_from)) hit = p;
  return hit;
}

/* ------------------------------------------------------------ the statement of a month */
// The month's lines in the currency of their prices (raw), then in the client's currency at the
// client's kind of rate (fx: the latest rates when not given; the invoice gives the day's).
// -> { period, lines: [{ item, name, unit, qty, price, currency, amount, orig? }], raw, net, currency,
//      fx, fx_needed, missing: [labels], entries }
export async function computeStatement(db, clientId, period, { fx } = {}) {
  const { from, to } = monthRange(period);
  const client = (await first(db, 'SELECT currency, fx_rate_type FROM clients WHERE id = ?', clientId)) || {};
  const target = client.currency || 'HUF';
  const entries = await all(db, `SELECT e.*, u.name AS created_by_name FROM billing_entries e LEFT JOIN users u ON u.id = e.created_by
    WHERE e.client_id = ? AND e.day >= ? AND e.day <= ? ORDER BY e.day, e.id`, clientId, from, to);
  const prices = await pricesOf(db, clientId);
  const types = await locationTypes(db);
  const groups = new Map();
  const missing = new Set();
  for (const e of entries) {
    const f = feeItem(e.item, types) || { label: e.item, unit: '' };
    e.label = f.label;
    let price = null;
    let currency = 'HUF';
    if (e.unit_price != null) { price = e.unit_price; currency = e.currency || 'HUF'; }
    else {
      const p = priceOn(prices, e.item, e.day);
      if (p) { price = p.price; currency = p.currency; } else missing.add(f.label);
    }
    e.price = price;
    e.currency = price == null ? null : currency;
    e.amount = price == null ? null : round2(e.qty * price);
    const name = e.item === 'packaging' ? `${f.label}: ${e.note}` : e.item === CORRECTION.key ? `${f.label}: ${e.note}` : f.label;
    const key = e.item === CORRECTION.key ? `c${e.id}` : `${e.item}|${name}|${price}|${currency}`;
    const order = f.type ? FEE_ITEMS.findIndex((x) => x.key === 'storage_pickface') + 0.5 : FEE_ITEMS.findIndex((x) => x.key === e.item);
    const g = groups.get(key) || { item: e.item, name, unit: f.unit, qty: 0, price, currency: e.currency, amount: 0, order };
    g.qty = round2(g.qty + e.qty);
    if (price != null) g.amount = round2(g.amount + e.qty * price);
    groups.set(key, g);
  }
  const lines = [...groups.values()].sort((a, b) => (a.order < 0 ? 99 : a.order) - (b.order < 0 ? 99 : b.order) || a.name.localeCompare(b.name, 'hu'));
  for (const l of lines) { if (l.price == null) l.amount = null; delete l.order; }
  const min = priceOn(prices, 'minimum_monthly', to);
  const raw = { lines, minimum: min ? { price: min.price, currency: min.currency } : null };
  const rate = fx || await fxFor(db, { type: client.fx_rate_type || 'mid', currencies: rateCurrencies(raw, target) });
  const out = convertLines(raw, target, rate);
  return {
    period, lines: out.lines, raw, entries, missing: [...missing, ...out.missing],
    net: out.net, currency: target, fx: rate, fx_needed: needsRate(raw, target),
  };
}

// The margin (internal, 12.): the order fees and the courier's real cost of the month's parcels.
export async function marginOf(db, clientId, period) {
  const { from, to } = monthRange(period);
  const cost = await first(db, `SELECT COALESCE(SUM(pk.courier_cost), 0) AS cost, COUNT(pk.id) AS parcels FROM packages pk JOIN orders o ON o.id = pk.order_id
    WHERE o.client_id = ? AND o.status = 'shipped' AND substr(o.shipped_at, 1, 10) BETWEEN ? AND ?`, clientId, addDays(from, -1), to);
  return { courier_cost: round2(cost.cost), parcels: cost.parcels };
}

export async function statementRow(db, clientId, period) {
  const st = await first(db, 'SELECT * FROM statements WHERE client_id = ? AND period = ?', clientId, period);
  if (st) st.lines = JSON.parse(st.lines || '[]');
  return st;
}

// A month can be closed once it is over; a closed (approved) month takes no hand-made rows.
export const monthOver = (period, today = budapestDate()) => monthRange(period).to < today;

/* ------------------------------------------------------------ settings (Beállítások > Számlázás) */
const SETTINGS_KEY = 'billing';
const SECRET_KEY = 'billing_secret';
export const BILLING_DEFAULTS = { block_id: '', bank_account_id: '', e_invoice: false, language: 'hu', fulfillment_date: 'period_end', send_email: false, due_days: 8, vat_pct: 27, fx_spread_pct: null, courier_costs: {},
  packaging_markup_pct: 0, packaging_pallet_discount_pct: 10 };

// Packaging prices from the supplier's list price: the client pays it plus the markup, we pay it
// less the pallet discount when buying a whole pallet (the Frogpack list gives 10 %).
export const packagingClientPrice = (list, pct) => round2((Number(list) || 0) * (1 + (Number(pct) || 0) / 100));
export const packagingPalletPrice = (list, pct) => round2((Number(list) || 0) * (1 - (Number(pct) || 0) / 100));
export async function packagingPricing(env) {
  const s = { ...BILLING_DEFAULTS, ...((await getSetting(env.DB, SETTINGS_KEY, {})) || {}) };
  return { markup_pct: Number(s.packaging_markup_pct) || 0, pallet_discount_pct: Number(s.packaging_pallet_discount_pct) || 0 };
}
// The markup a client pays: its own (Tarifák) if set, else the general one.
export async function clientPackagingMarkup(env, clientId) {
  const general = (await packagingPricing(env)).markup_pct;
  const c = await first(env.DB, 'SELECT packaging_markup_pct AS pct FROM clients WHERE id = ?', clientId);
  const own = c && c.pct != null ? Number(c.pct) : null;
  return { pct: own ?? general, own, general };
}

export async function billingSettings(env) {
  const s = { ...BILLING_DEFAULTS, ...((await getSetting(env.DB, SETTINGS_KEY, {})) || {}) };
  const secret = await getSetting(env.DB, SECRET_KEY, null);
  let creds = {};
  if (secret) {
    try { creds = await decryptJson(env, secret); } catch { creds = {}; }
  }
  return { settings: s, credentials: creds, configured: billingo.isConfigured(creds, s) };
}

export async function saveBillingSettings(env, settings, apiKey) {
  await setSetting(env.DB, SETTINGS_KEY, { ...BILLING_DEFAULTS, ...settings });
  if (apiKey) await setSetting(env.DB, SECRET_KEY, await encryptJson(env, { api_key: apiKey }));
}

// CS6: what a parcel of this courier costs us (internal), set when the parcel gets its label.
export async function courierCost(env, carrier) {
  const s = (await getSetting(env.DB, SETTINGS_KEY, {})) || {};
  const v = s.courier_costs && s.courier_costs[carrier];
  return v === '' || v == null ? null : Number(v);
}

/* ------------------------------------------------------------ the invoice */
const MONTHS = ['január', 'február', 'március', 'április', 'május', 'június', 'július', 'augusztus', 'szeptember', 'október', 'november', 'december'];
export const periodLabel = (period) => `${period.slice(0, 4)}. ${MONTHS[Number(period.slice(5, 7)) - 1]}`;
const plain = (n) => String(round2(n)).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

// Statement lines -> invoice items. An item's net is the line's rounded amount; its unit price
// (2 decimals for Billingo) times its quantity must round to exactly that, otherwise the item is
// "1 tétel" at the line amount with the quantity in the comment.
export function invoiceItems(lines, vatPct, decimals = 2, currency = 'HUF') {
  const scale = 10 ** decimals;
  const round = (x) => roundAmount(x, currency);
  return lines.filter((l) => round(l.amount) !== 0).map((l) => {
    const amount = round(l.amount);
    const qty = Number(l.qty);
    const unitPrice = Math.round(Number(l.price) * scale) / scale;
    const exact = qty > 0 && round(qty * unitPrice) === amount;
    return {
      name: l.name,
      qty: exact ? qty : 1,
      unit: exact ? l.unit || 'db' : 'tétel',
      unitPrice: exact ? unitPrice : amount,
      vatPct: Number(vatPct),
      net: amount,
      comment: exact ? '' : `${plain(qty)} ${l.unit} x ${String(Math.round(Number(l.price) * 10000) / 10000).replace('.', ',')}`,
    };
  });
}

export function fulfillmentDate(mode, { periodEnd, issueDate, dueDate }) {
  if (mode === 'period_end') return periodEnd;
  if (mode === 'issue_date') return issueDate;
  const latest = addDays(periodEnd, 60);
  if (dueDate < periodEnd) return periodEnd;
  return dueDate > latest ? latest : dueDate;
}

// The lines of an approved month before conversion (a month approved before 0009: its lines).
const sourceOf = (st) => (st.source ? JSON.parse(st.source) : { lines: JSON.parse(st.lines || '[]'), minimum: null });

// A month in a foreign currency, or with lines priced in one, is invoiced from FX_INVOICE_HOUR with
// the MNB rate of the day (fetched now; the stored one of today if the MNB does not answer). Its
// lines are converted again at that rate and frozen with it.
async function rateTheInvoice(ctx, st, client, { fetch, now }) {
  const db = ctx.env.DB;
  const raw = sourceOf(st);
  const target = st.currency || 'HUF';
  if (!needsRate(raw, target)) return { st, rate: null };
  if (!invoiceOpen(now)) throw conflict(`Devizás számla ${FX_INVOICE_HOUR}:00 után állítható ki, a napi MNB árfolyammal.`);
  const day = budapestDate(now);
  const currencies = rateCurrencies(raw, target);
  try {
    await refreshRates(ctx.env, { day, currencies, fetch });
  } catch (err) {
    const stored = await first(db, `SELECT COUNT(*) AS n FROM fx_rates WHERE day = ? AND currency IN (${currencies.map(() => '?').join(', ')})`, day, ...currencies);
    if (stored.n < currencies.length) throw conflict(`Nem sikerült lekérni a mai MNB árfolyamot: ${err.message}`);
  }
  const fx = await fxFor(db, { type: client.fx_rate_type || 'mid', day, currencies });
  const out = convertLines(raw, target, fx);
  if (out.missing.length) throw conflict(`Hiányzik: ${out.missing.join(', ')}.`);
  const fxCurrency = target !== 'HUF' ? target : currencies[0];
  await run(db, 'UPDATE statements SET lines = ?, net = ?, fx_currency = ?, fx_rate = ?, fx_day = ?, fx_type = ? WHERE id = ?',
    JSON.stringify(out.lines), out.net, fxCurrency, fx.rates[fxCurrency], fx.days[fxCurrency], fx.type, st.id);
  return {
    st: { ...st, lines: JSON.stringify(out.lines), net: out.net },
    rate: { currency: fxCurrency, rate: fx.rates[fxCurrency], day: fx.days[fxCurrency], label: rateTypeLabel(fx.type, fx.spread) },
  };
}

// Creates the invoice of an approved statement in Billingo, stores its PDF. A previous attempt
// that ended without an answer is looked up by its reference first (no double invoice).
export async function issueInvoice(ctx, statementId, { fetch, rateFetch, now: at = new Date() } = {}) {
  const db = ctx.env.DB;
  const now = new Date(at);
  let st = await first(db, 'SELECT * FROM statements WHERE id = ?', statementId);
  if (!st) throw notFound('Az elszámolás nem található.');
  if (st.status === 'invoiced' && st.invoice_document_id) throw conflict(`Ez a hónap már számlázva: ${st.invoice_number}.`);
  const client = await first(db, 'SELECT * FROM clients WHERE id = ?', st.client_id);
  const { settings, credentials, configured } = await billingSettings(ctx.env);
  if (!configured) throw conflict('A Billingo nincs beállítva (Beállítások > Számlázás).');
  const currency = st.currency || 'HUF';
  let rate = null;
  if (!st.invoice_attempted) ({ st, rate } = await rateTheInvoice(ctx, st, client, { fetch: rateFetch, now }));
  else if (st.fx_rate) rate = { currency: st.fx_currency, rate: st.fx_rate, day: st.fx_day, label: rateTypeLabel(st.fx_type || 'mid', await spreadOf(db)) };
  const lines = JSON.parse(st.lines || '[]');
  const items = invoiceItems(lines, settings.vat_pct, 2, currency);
  if (!items.length) throw conflict('Nincs számlázható tétel.');
  const net = roundAmount(items.reduce((a, i) => a + i.net, 0), currency);
  const vat = roundAmount(items.reduce((a, i) => a + roundAmount((i.net * i.vatPct) / 100, currency), 0), currency);
  const today = budapestDate(now);
  const due = addDays(today, Number(settings.due_days) || 8);
  const periodEnd = monthRange(st.period).to;
  const pick = (a, b) => String(a || '').trim() || String(b || '').trim();
  const doc = {
    reference: `FL-${st.period}-${client.code}`,
    orderNumber: `FL-${st.period}-${client.code}`,
    period: st.period,
    issueDate: today,
    fulfillmentDate: fulfillmentDate(settings.fulfillment_date, { periodEnd, issueDate: today, dueDate: due }),
    dueDate: due,
    currency,
    conversionRate: currency !== 'HUF' && rate ? rate.rate : 1,
    language: settings.language || 'hu',
    comment: `Raktári és logisztikai szolgáltatások, ${periodLabel(st.period)}.${currency !== 'HUF' && rate
      ? ` Árfolyam: 1 ${currency} = ${String(rate.rate).replace('.', ',')} Ft (${rate.label}, ${rate.day}).` : ''}`,
    buyer: {
      name: pick(client.billing_name, client.name), country: (client.country || 'HU').toUpperCase(), zip: client.zip, city: client.city, address: client.address,
      email: pick(client.billing_email, client.email), taxNumber: client.tax_number, euVatNumber: client.eu_vat_number,
    },
    items,
    totals: { net, vat, gross: roundAmount(net + vat, currency) },
  };
  if (!doc.buyer.zip || !doc.buyer.city || !doc.buyer.address) throw conflict('Hiányzik az ügyfél számlázási címe (ügyfél adatlapja, Adatok fül).');
  await run(db, 'UPDATE statements SET invoice_attempted = 1, invoice_error = NULL WHERE id = ?', st.id);
  let result;
  try {
    result = await billingo.issue(doc, {
      credentials, settings, fetch, recover: !!st.invoice_attempted,
      log: (action, ok, status, message) => integrationLog(ctx.env, { system: 'billingo', clientId: client.id, action, ok, status, message, refType: 'statement', refId: st.id }),
    });
  } catch (err) {
    await run(db, 'UPDATE statements SET invoice_error = ? WHERE id = ?', err.message, st.id);
    throw new HttpError(err.uncertain ? 502 : 409, err.message, 'invoice_failed');
  }
  const docId = result.pdf ? await storeFile(ctx, { clientId: client.id, kind: 'invoice', filename: `${result.invoiceNumber || doc.reference}.pdf`, contentType: 'application/pdf', body: result.pdf }) : null;
  await run(db, `UPDATE statements SET status = 'invoiced', invoice_number = ?, invoice_external_id = ?, invoice_document_id = COALESCE(?, invoice_document_id),
    invoice_error = ?, invoiced_at = ? WHERE id = ?`, result.invoiceNumber, result.externalId, docId, result.warnings.join(' ') || null, nowIso(), st.id);
  return { invoiceNumber: result.invoiceNumber, documentId: docId, warnings: result.warnings };
}

export const testBilling = async (env, { fetch } = {}) => {
  const { settings, credentials } = await billingSettings(env);
  return billingo.test({ credentials, settings, fetch });
};

export const carriersForCosts = () => Object.entries(CARRIERS);
