// Árfolyam (devizás számlázás): the MNB official rates by day (fx_rates), the rate a client is
// billed at (middle, or buying / selling: the middle rate less / plus the spread of the billing
// settings), the hourly job that fetches the day's rates, and the conversion of a month's lines
// into the client's currency.

import { all, batch, first, getSetting, stmt } from './db.js';
import { CURRENCIES, FX_INVOICE_HOUR, FX_RATE_TYPES } from './constants.js';
import { addDays, budapestClock, budapestDate } from './time.js';
import * as mnb from '../integrations/rates/mnb.js';

export const FOREIGN = CURRENCIES.filter((c) => c !== 'HUF');
const round2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const round4 = (x) => Math.round((Number(x) || 0) * 10000) / 10000;

export async function storeRates(db, rows) {
  if (!rows.length) return;
  await batch(db, rows.map((r) => stmt(db, `INSERT INTO fx_rates (day, currency, rate, unit, source, fetched_at) VALUES (?, ?, ?, ?, 'MNB', ?)
    ON CONFLICT (day, currency) DO UPDATE SET rate = excluded.rate, unit = excluded.unit, fetched_at = excluded.fetched_at`, r.day, r.currency, r.rate, r.unit, new Date().toISOString())));
}

// The MNB rate valid on a day: the latest one published that day or before. -> { day, mid } (forints for 1)
export async function mnbRateOn(db, currency, day) {
  if (currency === 'HUF') return { day, mid: 1 };
  const r = await first(db, 'SELECT * FROM fx_rates WHERE currency = ? AND day <= ? ORDER BY day DESC LIMIT 1', currency, day);
  return r ? { day: r.day, mid: r.rate / (r.unit || 1) } : null;
}

// The latest rate of every currency (the settings page).
export async function latestRates(db) {
  return all(db, `SELECT r.* FROM fx_rates r WHERE r.day = (SELECT MAX(x.day) FROM fx_rates x WHERE x.currency = r.currency) ORDER BY r.currency`);
}

export const spreadOf = async (db) => {
  const s = (await getSetting(db, 'billing', {})) || {};
  const v = s.fx_spread_pct;
  return v === '' || v == null ? null : Number(v);
};

// The rate for a kind: middle, or the middle rate less (buying) / plus (selling) the spread.
export function applyType(mid, type, spreadPct) {
  if (type === 'mid' || mid === 1) return round4(mid);
  return round4(mid * (1 + ((type === 'sell' ? 1 : -1) * Number(spreadPct || 0)) / 100));
}
export const rateTypeLabel = (type, spreadPct) => (type === 'mid' ? FX_RATE_TYPES.mid
  : `${type === 'sell' ? 'Eladási' : 'Vételi'} árfolyam (MNB közép ${type === 'sell' ? '+' : '−'} ${String(spreadPct ?? 0).replace('.', ',')}%)`);

// The rates of a client on a day for the currencies asked: forints for 1 unit, of its kind.
// -> { type, spread, day, rates: { HUF: 1, EUR: 368.44 }, days: { EUR: '2026-12-01' }, missing: [labels] }
export async function fxFor(db, { type = 'mid', day = budapestDate(), currencies = [] }) {
  const spread = await spreadOf(db);
  const out = { type, spread, day, rates: { HUF: 1 }, days: {}, missing: [] };
  if (type !== 'mid' && !(spread > 0)) out.missing.push('vételi/eladási árfolyam eltérés (Számlázás beállításai)');
  for (const c of new Set(currencies)) {
    if (c === 'HUF') continue;
    const r = await mnbRateOn(db, c, day);
    if (!r) { out.missing.push(`${c} árfolyam`); continue; }
    out.rates[c] = applyType(r.mid, type, spread);
    out.days[c] = r.day;
  }
  return out;
}

// Fetches the MNB rates of the last days up to `day` and stores them.
export async function refreshRates(env, { day = budapestDate(), currencies = FOREIGN, fetch } = {}) {
  const s = (await getSetting(env.DB, 'billing', {})) || {};
  const rows = await mnb.fetchRates({ from: addDays(day, -10), to: day, currencies, url: s.mnb_url, fetch });
  await storeRates(env.DB, rows);
  return rows;
}

// The hourly job: on weekdays from 11:00 to 17:00 (Budapest) until the day's rates are in; the MNB
// publishes them around noon.
export async function ratesJob(env, at = new Date()) {
  const now = new Date(at);
  const { hour, weekday } = budapestClock(now);
  if (weekday > 5 || hour < 11 || hour > 17) return { skipped: true };
  const day = budapestDate(now);
  const have = await first(env.DB, 'SELECT COUNT(*) AS n FROM fx_rates WHERE day = ?', day);
  if (have.n >= FOREIGN.length) return { skipped: true };
  return { fetched: (await refreshRates(env, { day })).length };
}

// A foreign-currency invoice is made from FX_INVOICE_HOUR, when the day's MNB rate is surely out.
export const invoiceOpen = (now = new Date()) => budapestClock(new Date(now)).hour >= FX_INVOICE_HOUR;

/* ------------------------------------------------------------ a month's lines in the client's currency */
// Does the month need a rate: an invoice in a foreign currency, or a line priced in another one.
export const needsRate = (raw, target) => target !== 'HUF' || raw.lines.some((l) => l.currency && l.currency !== target)
  || !!(raw.minimum && raw.minimum.currency !== target);
export const rateCurrencies = (raw, target) => [...new Set([target, ...raw.lines.map((l) => l.currency).filter(Boolean),
  ...(raw.minimum ? [raw.minimum.currency] : [])])].filter((c) => c !== 'HUF');

// raw: { lines: [{ item, name, unit, qty, price, currency, amount }], minimum: { price, currency } | null }
// -> { lines, net, missing } with every line in the target currency; a converted line keeps its
// original price in `orig`. The minimum monthly fee is compared in the target currency.
export function convertLines(raw, target, fx) {
  const missing = new Set();
  const factor = (cur) => {
    if (cur === target) return 1;
    const a = fx.rates[cur];
    const b = fx.rates[target];
    if (a == null || b == null) { missing.add(`${a == null ? cur : target} árfolyam`); return null; }
    return a / b;
  };
  const lines = raw.lines.map((l) => {
    if (l.price == null || !l.currency || l.currency === target) return { ...l };
    const f = factor(l.currency);
    if (f == null) return { ...l, price: null, amount: null, currency: null, orig: { price: l.price, currency: l.currency, amount: l.amount } };
    return { ...l, price: round4(l.price * f), amount: round2(l.amount * f), currency: target, orig: { price: l.price, currency: l.currency, amount: l.amount } };
  });
  const subtotal = round2(lines.reduce((a, l) => a + (l.amount || 0), 0));
  if (raw.minimum) {
    const f = factor(raw.minimum.currency);
    const min = f == null ? null : round2(raw.minimum.price * f);
    if (min != null && subtotal < min) {
      lines.push({ item: 'minimum_monthly', name: 'Minimum havi díj kiegészítés', unit: 'hó', qty: 1, price: round2(min - subtotal), currency: target, amount: round2(min - subtotal),
        note: `A havi díjak összege (${subtotal}) a minimum (${min}) alatt maradt.` });
    }
  }
  return { lines, net: round2(lines.reduce((a, l) => a + (l.amount || 0), 0)), missing: [...missing, ...(needsRate(raw, target) ? fx.missing.filter((m) => !m.endsWith('árfolyam')) : [])] };
}
