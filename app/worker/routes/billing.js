// Számlázás (docs/specifikacio.md 12., lib/billing.js).
//
//   GET  /api/clients/:id/prices                 the price table: every fee item, its current price and history
//   POST /api/clients/:id/prices                 { item, price, valid_from }   a price from a day, in the client's currency (admin)
//   DELETE /api/prices/:id                       a price not used by a closed month (admin)
//   PUT  /api/clients/:id/packaging-markup       { pct }  the client's packaging markup; null: the general one (admin)
//   GET  /api/billing?period=YYYY-MM             the month of every client: amount, missing prices, state, margin
//   GET  /api/billing/:clientId/:period          a client's month: lines, ledger rows, state
//   POST /api/billing/:clientId/:period/entries  { item: custom_work | inventory | correction, day, qty, amount, note }
//   DELETE /api/billing-entries/:id              a hand-made row of an open month (admin)
//   POST /api/billing/:clientId/:period/approve  freezes the lines (admin; the month is over, every price known)
//   POST /api/billing/:clientId/:period/reopen   back to open while not invoiced (admin)
//   POST /api/billing/:clientId/:period/invoice  the invoice in Billingo (admin)
//   GET/PUT /api/billing-settings, POST /api/billing-settings/test   Billingo, VAT, courier costs (admin)
//   GET  /api/costs?period=                      the client portal: its month so far, item by item
//   GET  /api/fx-rates, POST /api/fx-rates/refresh   the latest MNB rates; fetch them now (admin)

import { all, first, run } from '../lib/db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { ADMIN, LEADS } from '../lib/perm.js';
import { CARRIERS, CORRECTION, FEE_ITEMS, FX_INVOICE_HOUR } from '../lib/constants.js';
import { budapestDate, isDate, monthRange, nowIso } from '../lib/time.js';
import { maskCredentials } from '../lib/crypto.js';
import { registerJob } from '../cron.js';
import {
  BILLING_DEFAULTS, billingSettings, clientPackagingMarkup, computeStatement, feeItem, feeItemsWithTypes, issueInvoice, locationTypes, marginOf, monthOver, pricesOf, priceOn, saveBillingSettings,
  statementRow, storageSnapshot, testBilling,
} from '../lib/billing.js';
import { FOREIGN, fxFor, invoiceOpen, latestRates, rateTypeLabel, ratesJob, refreshRates, spreadOf } from '../lib/fx.js';

registerJob('5 * * * *', 'storage-snapshot', (env) => storageSnapshot(env));
registerJob('5 * * * *', 'fx-rates', (env) => ratesJob(env));

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const periodOf = (s) => {
  if (!PERIOD.test(String(s || ''))) throw badRequest('Hónap: ÉÉÉÉ-HH.');
  return s;
};
const currentPeriod = () => budapestDate().slice(0, 7);

async function clientOf(db, id) {
  const c = await first(db, 'SELECT * FROM clients WHERE id = ?', Number(id));
  if (!c) throw notFound('Az ügyfél nem található.');
  return c;
}

// A client's month: frozen when approved, else computed from the ledger now. fx: the currency,
// the kind of rate, the forints of 1 unit (the invoice's once made, else the latest) and whether a
// rate is needed (then the invoice is made from FX_INVOICE_HOUR with the day's MNB rate).
async function monthOf(db, client, period) {
  const st = await statementRow(db, client.id, period);
  const live = await computeStatement(db, client.id, period);
  const currency = st ? st.currency : live.currency;
  const needed = st ? (currency !== 'HUF' || !!st.fx_rate || (st.source ? JSON.parse(st.source).lines.some((l) => l.currency && l.currency !== currency) : false)) : live.fx_needed;
  const latest = currency === 'HUF' ? null : await fxFor(db, { type: client.fx_rate_type || 'mid', currencies: [currency] });
  const fx = {
    needed,
    currency,
    type: st && st.fx_type ? st.fx_type : client.fx_rate_type || 'mid',
    label: rateTypeLabel(st && st.fx_type ? st.fx_type : client.fx_rate_type || 'mid', await spreadOf(db)),
    rate: st && st.fx_rate ? st.fx_rate : latest ? latest.rates[currency] ?? null : null,
    day: st && st.fx_day ? st.fx_day : latest ? latest.days[currency] ?? null : null,
    rate_currency: st && st.fx_currency ? st.fx_currency : currency,
    fixed: !!(st && st.fx_rate),
    invoice_hour: FX_INVOICE_HOUR,
    invoice_open: invoiceOpen(),
  };
  return {
    client: { id: client.id, code: client.code, name: client.name },
    period,
    status: st ? st.status : 'open',
    statement: st ? { ...st, lines: undefined, source: undefined } : null,
    lines: st ? st.lines : live.lines,
    net: st ? st.net : live.net,
    currency,
    fx,
    huf_rate: currency === 'HUF' ? 1 : fx.rate,
    missing: st ? [] : live.missing,
    entries: live.entries,
    month_over: monthOver(period),
  };
}

export function register(r) {
  /* ---------------- price table */
  r.get('/api/clients/:id/prices', async (ctx) => {
    const db = ctx.env.DB;
    const c = await clientOf(db, ctx.params.id);
    const prices = await pricesOf(db, c.id);
    const today = budapestDate();
    return {
      currency: c.currency || 'HUF',
      fx_rate_type: c.fx_rate_type || 'mid',
      fx_label: rateTypeLabel(c.fx_rate_type || 'mid', await spreadOf(db)),
      other_currency: prices.filter((p) => p.currency !== (c.currency || 'HUF') && (p.valid_from > today || priceOn(prices, p.item, today) === p)).length,
      packaging_markup: await clientPackagingMarkup(ctx.env, c.id),
      items: (await feeItemsWithTypes(db)).map((f) => ({
        ...f,
        current: f.listPrice ? null : priceOn(prices, f.key, today),
        next: f.listPrice ? null : prices.filter((p) => p.item === f.key && p.valid_from > today).sort((a, b) => a.valid_from.localeCompare(b.valid_from))[0] || null,
        history: prices.filter((p) => p.item === f.key).reverse(),
      })),
    };
  }, { roles: LEADS });

  r.post('/api/clients/:id/prices', async (ctx) => {
    const db = ctx.env.DB;
    const c = await clientOf(db, ctx.params.id);
    const items = (await feeItemsWithTypes(db)).filter((f) => !f.listPrice).map((f) => f.key);
    const d = validate(await ctx.body(), {
      item: { type: 'enum', values: items, required: true },
      price: { type: 'num', min: 0, max: 100000000, required: true },
      valid_from: { type: 'str', required: true, max: 10 },
    });
    // the client's currency (its Adatok tab): every price of the client in it
    d.currency = c.currency || 'HUF';
    if (!isDate(d.valid_from)) throw badRequest('Érvényesség kezdete: dátum.', { valid_from: 'ÉÉÉÉ-HH-NN.' });
    const closed = await first(db, "SELECT period FROM statements WHERE client_id = ? AND period >= ? ORDER BY period LIMIT 1", c.id, d.valid_from.slice(0, 7));
    if (closed) throw conflict(`A(z) ${closed.period} hónap már le van zárva: az ár csak a következő hónaptól érvényes.`, { valid_from: 'Lezárt hónap.' });
    await run(db, `INSERT INTO client_prices (client_id, item, price, currency, valid_from, created_by) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (client_id, item, valid_from) DO UPDATE SET price = excluded.price, currency = excluded.currency, created_by = excluded.created_by, created_at = excluded.created_at`,
    c.id, d.item, d.price, d.currency, d.valid_from, ctx.user.id);
    await audit(ctx, { module: 'billing', action: 'price', entity: 'client', entityId: c.id, summary: `Ár: ${c.name}, ${feeItem(d.item, await locationTypes(db)).label} ${d.price} ${d.currency} ${d.valid_from}-tól` });
    return { ok: true };
  }, { roles: ADMIN });

  // Csomagolóanyag felára (Tarifák): the percentage on the list price this client pays for packaging,
  // from the next packed parcel on; null gives the client the general markup again.
  r.put('/api/clients/:id/packaging-markup', async (ctx) => {
    const db = ctx.env.DB;
    const c = await clientOf(db, ctx.params.id);
    const body = await ctx.body();
    const d = validate({ pct: body.pct === '' ? null : body.pct }, { pct: { type: 'num', min: 0, max: 1000, nullable: true } });
    const pct = d.pct ?? null;
    await run(db, 'UPDATE clients SET packaging_markup_pct = ? WHERE id = ?', pct, c.id);
    await audit(ctx, { module: 'billing', action: 'price', entity: 'client', entityId: c.id, summary: `Csomagolóanyag felára: ${c.name}, ${pct === null ? 'az általános' : `${pct} %`}` });
    return clientPackagingMarkup(ctx.env, c.id);
  }, { roles: ADMIN });

  r.delete('/api/prices/:id', async (ctx) => {
    const db = ctx.env.DB;
    const p = await first(db, 'SELECT * FROM client_prices WHERE id = ?', Number(ctx.params.id));
    if (!p) throw notFound('Az ár nem található.');
    if (await first(db, 'SELECT id FROM statements WHERE client_id = ? AND period >= ? LIMIT 1', p.client_id, p.valid_from.slice(0, 7))) throw conflict('Lezárt hónapban használt ár nem törölhető.');
    await run(db, 'DELETE FROM client_prices WHERE id = ?', p.id);
    await audit(ctx, { module: 'billing', action: 'price_delete', entity: 'client', entityId: p.client_id, summary: `Ár törölve: ${feeItem(p.item, await locationTypes(db)).label} ${p.valid_from}` });
    return { ok: true };
  }, { roles: ADMIN });

  /* ---------------- the month of every client */
  r.get('/api/billing', async (ctx) => {
    const db = ctx.env.DB;
    const period = periodOf(ctx.query.get('period') || currentPeriod());
    const { from, to } = monthRange(period);
    const clients = await all(db, `SELECT c.* FROM clients c WHERE c.kind = 'client' AND (c.active = 1
      OR EXISTS (SELECT 1 FROM billing_entries e WHERE e.client_id = c.id AND e.day BETWEEN ? AND ?)) ORDER BY c.name`, from, to);
    const items = [];
    for (const c of clients) {
      const m = await monthOf(db, c, period);
      const margin = await marginOf(db, c.id, period);
      const orderFees = m.lines.filter((l) => l.item === 'order_base').reduce((a, l) => a + (l.amount || 0), 0);
      // the margin in forints: the order fees at the month's rate (the latest while not invoiced)
      const orderFeesHuf = m.huf_rate == null ? null : Math.round(orderFees * m.huf_rate * 100) / 100;
      items.push({
        client_id: c.id, client_code: c.code, client_name: c.name, status: m.status, entries: m.entries.length, net: m.net, currency: m.currency, huf_rate: m.huf_rate,
        missing: m.missing, invoice_number: m.statement ? m.statement.invoice_number : null, invoice_error: m.statement ? m.statement.invoice_error : null,
        order_fees: orderFees, courier_cost: margin.courier_cost, parcels: margin.parcels,
        margin: orderFeesHuf == null ? null : Math.round((orderFeesHuf - margin.courier_cost) * 100) / 100,
      });
    }
    const conf = await billingSettings(ctx.env);
    return { period, month_over: monthOver(period), billingo: conf.configured, items };
  }, { roles: LEADS });

  r.get('/api/billing/:clientId/:period', async (ctx) => {
    const db = ctx.env.DB;
    const c = await clientOf(db, ctx.params.clientId);
    const m = await monthOf(db, c, periodOf(ctx.params.period));
    return { ...m, margin: await marginOf(db, c.id, m.period), billingo: (await billingSettings(ctx.env)).configured };
  }, { roles: LEADS });

  /* ---------------- hand-made rows: custom work, extra inventory (leads), correction (admin) */
  r.post('/api/billing/:clientId/:period/entries', async (ctx) => {
    const db = ctx.env.DB;
    const c = await clientOf(db, ctx.params.clientId);
    const period = periodOf(ctx.params.period);
    const d = validate(await ctx.body(), {
      item: { type: 'enum', values: [...FEE_ITEMS.filter((f) => f.manual).map((f) => f.key), CORRECTION.key], required: true },
      day: { type: 'str', max: 10 },
      qty: { type: 'num', min: 0.01, max: 1000000 },
      amount: { type: 'num', min: -100000000, max: 100000000 },
      note: { type: 'text', max: 500, default: '' },
    });
    const f = feeItem(d.item);
    if (!f.manual.includes(ctx.user.role_key)) throw forbidden(`${f.label}: csak ${f.manual.includes('shift_lead') ? 'műszakvezető vagy adminisztrátor' : 'adminisztrátor'} rögzítheti.`);
    if (await statementRow(db, c.id, period)) throw conflict('Ez a hónap le van zárva: előbb nyisd újra.');
    const day = d.day || (period === currentPeriod() ? budapestDate() : monthRange(period).to);
    if (!isDate(day) || day.slice(0, 7) !== period) throw badRequest('A nap legyen ebben a hónapban.', { day: 'Ebben a hónapban.' });
    let qty = d.qty;
    let unitPrice = null;
    if (d.item === CORRECTION.key) {
      if (!d.amount) throw badRequest('Add meg a korrekció összegét (lehet negatív is).', { amount: 'Kötelező.' });
      if (!d.note.trim()) throw badRequest('A korrekcióhoz indoklás kell.', { note: 'Kötelező.' });
      qty = 1;
      unitPrice = d.amount;
    } else if (!qty) throw badRequest('Add meg a mennyiséget.', { qty: 'Kötelező.' });
    // a correction's amount is in the client's currency
    const currency = unitPrice != null ? c.currency || 'HUF' : null;
    const res = await run(db, `INSERT INTO billing_entries (client_id, item, qty, day, step, unit_price, currency, note, manual, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`, c.id, d.item, qty, day, f.step, unitPrice, currency, d.note.trim(), ctx.user.id);
    await audit(ctx, { module: 'billing', action: 'entry', entity: 'client', entityId: c.id, summary: `${f.label}: ${c.name}, ${unitPrice != null ? `${unitPrice} ${currency}` : `${qty} ${f.unit}`} (${day})${d.note ? `: ${d.note}` : ''}` });
    return { id: res.meta.last_row_id };
  }, { roles: LEADS });

  r.delete('/api/billing-entries/:id', async (ctx) => {
    const db = ctx.env.DB;
    const e = await first(db, 'SELECT * FROM billing_entries WHERE id = ?', Number(ctx.params.id));
    if (!e) throw notFound('A tétel nem található.');
    if (!e.manual) throw conflict('Csak kézzel rögzített tétel törölhető; a többit a lépések adják. Eltérésre korrekciót rögzíts.');
    if (await statementRow(db, e.client_id, e.day.slice(0, 7))) throw conflict('Ez a hónap le van zárva.');
    await run(db, 'DELETE FROM billing_entries WHERE id = ?', e.id);
    await audit(ctx, { module: 'billing', action: 'entry_delete', entity: 'client', entityId: e.client_id, summary: `Kézi tétel törölve: ${feeItem(e.item).label} ${e.day}` });
    return { ok: true };
  }, { roles: ADMIN });

  /* ---------------- monthly close */
  r.post('/api/billing/:clientId/:period/approve', async (ctx) => {
    const db = ctx.env.DB;
    const c = await clientOf(db, ctx.params.clientId);
    const period = periodOf(ctx.params.period);
    if (!monthOver(period)) throw conflict('A hónap még nem ért véget.');
    if (await statementRow(db, c.id, period)) throw conflict('Ez a hónap már jóvá van hagyva.');
    const live = await computeStatement(db, c.id, period);
    if (live.missing.length) throw conflict(`Hiányzik: ${live.missing.join(', ')}. Add meg a díjtáblában, illetve a számlázás beállításaiban.`);
    // the lines at the latest rate; a month that needs a rate is converted again when invoiced
    await run(db, `INSERT INTO statements (client_id, period, status, currency, net, lines, source, approved_by, approved_at) VALUES (?, ?, 'approved', ?, ?, ?, ?, ?, ?)`,
      c.id, period, live.currency, live.net, JSON.stringify(live.lines), JSON.stringify(live.raw), ctx.user.id, nowIso());
    await audit(ctx, { module: 'billing', action: 'approve', entity: 'client', entityId: c.id, summary: `Havi zárás: ${c.name} ${period}, ${live.net} ${live.currency}` });
    return monthOf(db, c, period);
  }, { roles: ADMIN });

  r.post('/api/billing/:clientId/:period/reopen', async (ctx) => {
    const db = ctx.env.DB;
    const c = await clientOf(db, ctx.params.clientId);
    const period = periodOf(ctx.params.period);
    const st = await statementRow(db, c.id, period);
    if (!st) throw conflict('Ez a hónap nincs lezárva.');
    if (st.status === 'invoiced' || st.invoice_attempted) throw conflict('A számla már elkészült (vagy kiállítása folyamatban): a hónap nem nyitható újra. Eltérést a következő hónapban korrekcióval rögzíts.');
    await run(db, 'DELETE FROM statements WHERE id = ?', st.id);
    await audit(ctx, { module: 'billing', action: 'reopen', entity: 'client', entityId: c.id, summary: `Havi zárás visszavonva: ${c.name} ${period}` });
    return monthOf(db, c, period);
  }, { roles: ADMIN });

  r.post('/api/billing/:clientId/:period/invoice', async (ctx) => {
    const db = ctx.env.DB;
    const c = await clientOf(db, ctx.params.clientId);
    const period = periodOf(ctx.params.period);
    const st = await statementRow(db, c.id, period);
    if (!st) throw conflict('Előbb hagyd jóvá a hónapot.');
    const res = await issueInvoice(ctx, st.id);
    await audit(ctx, { module: 'billing', action: 'invoice', entity: 'client', entityId: c.id, summary: `Számla: ${c.name} ${period}: ${res.invoiceNumber}` });
    return { ...(await monthOf(db, c, period)), warnings: res.warnings };
  }, { roles: ADMIN });

  /* ---------------- settings */
  r.get('/api/billing-settings', async (ctx) => {
    const conf = await billingSettings(ctx.env);
    return { settings: conf.settings, api_key: maskCredentials(conf.credentials).api_key || '', configured: conf.configured, carriers: CARRIERS };
  }, { roles: ADMIN });

  r.put('/api/billing-settings', async (ctx) => {
    const body = await ctx.body();
    const d = validate(body, {
      block_id: { type: 'int', min: 1, max: 1000000000, nullable: true },
      bank_account_id: { type: 'int', min: 1, max: 1000000000, nullable: true },
      e_invoice: { type: 'bool', default: false },
      send_email: { type: 'bool', default: false },
      language: { type: 'enum', values: ['hu', 'en', 'de'], default: 'hu' },
      fulfillment_date: { type: 'enum', values: ['period_end', 'issue_date', 'due_date'], default: 'period_end' },
      due_days: { type: 'int', min: 0, max: 120, default: 8 },
      vat_pct: { type: 'num', min: 0, max: 27, default: 27 },
      fx_spread_pct: { type: 'num', min: 0, max: 20, nullable: true },
      packaging_markup_pct: { type: 'num', min: 0, max: 1000, default: 0 },
      packaging_pallet_discount_pct: { type: 'num', min: 0, max: 100, default: 10 },
      api_key: { type: 'str', max: 200, default: '' },
    });
    if (!(d.fx_spread_pct > 0) && await first(ctx.env.DB, "SELECT id FROM clients WHERE fx_rate_type <> 'mid' LIMIT 1")) {
      throw badRequest('Van ügyfél vételi vagy eladási árfolyammal: az eltérés nem lehet üres.', { fx_spread_pct: 'Kötelező, amíg ügyfél vételi vagy eladási árfolyamon számláz.' });
    }
    const costs = {};
    for (const k of Object.keys(CARRIERS)) {
      const v = body.courier_costs && body.courier_costs[k];
      if (v === '' || v == null) continue;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw badRequest('A futárköltség nem negatív szám.', { [`courier_costs.${k}`]: 'Nem negatív szám.' });
      costs[k] = n;
    }
    const { api_key: apiKey, ...settings } = d;
    await saveBillingSettings(ctx.env, { ...BILLING_DEFAULTS, ...settings, block_id: settings.block_id || '', bank_account_id: settings.bank_account_id || '', fx_spread_pct: settings.fx_spread_pct ?? null, courier_costs: costs }, apiKey.trim());
    await audit(ctx, { module: 'billing', action: 'settings', entity: 'settings', summary: `Számlázási beállítások mentve${apiKey ? ' (új API kulcs)' : ''}` });
    const conf = await billingSettings(ctx.env);
    return { settings: conf.settings, api_key: maskCredentials(conf.credentials).api_key || '', configured: conf.configured, carriers: CARRIERS };
  }, { roles: ADMIN });

  r.post('/api/billing-settings/test', async (ctx) => testBilling(ctx.env), { roles: ADMIN });

  /* ---------------- MNB rates */
  const ratesOut = async (db) => ({
    items: (await latestRates(db)).map((r) => ({ currency: r.currency, day: r.day, unit: r.unit, rate: r.rate, mid: Math.round((r.rate / (r.unit || 1)) * 10000) / 10000, fetched_at: r.fetched_at })),
    spread: await spreadOf(db), invoice_hour: FX_INVOICE_HOUR, currencies: FOREIGN,
  });
  r.get('/api/fx-rates', async (ctx) => ratesOut(ctx.env.DB), { roles: LEADS });
  r.post('/api/fx-rates/refresh', async (ctx) => {
    let fetched;
    try {
      fetched = (await refreshRates(ctx.env)).length;
    } catch (err) {
      throw conflict(err.message);
    }
    await audit(ctx, { module: 'billing', action: 'fx_refresh', entity: 'settings', summary: `MNB árfolyam lekérve: ${fetched} árfolyam` });
    return { fetched, ...(await ratesOut(ctx.env.DB)) };
  }, { roles: ADMIN });

  /* ---------------- the client portal: its month so far */
  r.get('/api/costs', async (ctx) => {
    if (ctx.user.role_key !== 'client' || !ctx.user.client_id) throw forbidden();
    const db = ctx.env.DB;
    const c = await clientOf(db, ctx.user.client_id);
    const m = await monthOf(db, c, periodOf(ctx.query.get('period') || currentPeriod()));
    return {
      period: m.period, status: m.status, lines: m.lines, net: m.net, currency: m.currency, missing: m.missing,
      entries: m.entries.map((e) => ({ day: e.day, item: e.item, label: e.label, qty: e.qty, ref_number: e.ref_number, note: e.item === CORRECTION.key || e.item === 'packaging' || e.manual ? e.note : '', amount: e.amount, currency: e.currency })),
    };
  }, { roles: ['client'] });
}
