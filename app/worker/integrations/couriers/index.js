// Courier integrations (GLS, DPD, Foxpost, MPL, DHL): labels (CS6) and the daily closing (CS7).
//
//   listCouriers()                          -> [{ code, name, credentialFields, settingFields, features }]
//   isConfigured(env, carrierCode)          -> Promise<boolean>  account saved, active, required fields filled
//   createLabel(ctx, orderId, { packages }) -> Promise<{ parcelNumbers, trackingNumber, documentId, labelProblem, warnings, trackingUrl }>
//        packages: [{ weightKg }] the weight the system worked out per package (CS5). One shipment
//        with the courier of the order, one parcel number per package; the label PDF (every
//        package's label) is stored as a document of kind "label". The caller saves the parcel
//        numbers on the packages even when labelProblem says the PDF could not be kept, so a retry
//        never books the parcels twice. Throws HttpError with a Hungarian message (409 setup or the
//        courier unavailable, 400 order data refused).
//   trackingUrl(carrierCode, trackingNumber) -> string ('' if unknown)
//   testConnection(env, carrierCode)        -> Promise<{ ok, message }>
//   closeShipments(ctx, carrierCode, { trackingNumbers }) -> Promise<{ required, documentIds, closed }>
//        Daily closing where the courier needs it (MPL "zárás", with the manifest PDFs); others
//        answer { required: false }.
//
// Order fields used: customer_name, company, email, phone, country, zip, city, address,
// pickup_point (parcel locker or pickup point), cod_amount, service (GLS extra service, DPD
// service code, MPL delivery mode HA/PM/PP/CS, DHL product code). Sender: the account settings
// sender_* override the company settings.
//
// Adapters (one file per courier) export: code, name, credentialFields, settingFields,
// requiredCredentials, requiredSettings, features, trackingUrl(n), validate(shipment, account),
// createShipment(shipment, account, http), testConnection(account, http) and optionally
// closeShipments(account, http, opts). They use only common.js and are tested in plain Node.
// The hidden account setting api_base_url (only http://127.0.0.1 or http://localhost, see
// common.baseUrl) points an adapter at a fake courier server in tests.

import { first, getSetting, run } from '../../lib/db.js';
import { badRequest, conflict, notFound } from '../../lib/http.js';
import { getCourierAccount, setCourierError } from '../../lib/accounts.js';
import { storeFile } from '../../lib/files.js';
import { addOrderEvent } from '../../lib/orders.js';
import { audit, integrationLog } from '../../lib/audit.js';
import { CourierError, budapestDay, isPdf, isTestMode, makeHttp, normalizePhone, round, splitStreet } from './common.js';
import * as gls from './gls.js';
import * as dpd from './dpd.js';
import * as foxpost from './foxpost.js';
import * as mpl from './mpl.js';
import * as dhl from './dhl.js';

const ADAPTERS = { gls, dpd, foxpost, mpl, dhl };
const WHO = { gls: 'a GLS', dpd: 'a DPD', foxpost: 'a Foxpost', mpl: 'az MPL', dhl: 'a DHL' };
const LOCK_MS = 2 * 60 * 1000;

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export const listCouriers = () => Object.values(ADAPTERS).map((a) => ({
  code: a.code,
  name: a.name,
  credentialFields: a.credentialFields,
  settingFields: a.settingFields,
  features: a.features,
}));

const fieldLabel = (fields, key) => (fields.find((f) => f.key === key) || { label: key }).label;

function missingFields(adapter, account) {
  const blank = (v) => v === undefined || v === null || String(v).trim() === '';
  return [
    ...adapter.requiredCredentials.filter((k) => blank(account.credentials[k])).map((k) => fieldLabel(adapter.credentialFields, k)),
    ...adapter.requiredSettings.filter((k) => blank(account.settings[k])).map((k) => fieldLabel(adapter.settingFields, k)),
  ];
}

export async function isConfigured(env, carrierCode) {
  const adapter = ADAPTERS[carrierCode];
  if (!adapter) return false;
  const account = await getCourierAccount(env, carrierCode);
  return !!account && account.active && missingFields(adapter, account).length === 0;
}

export function trackingUrl(carrierCode, trackingNumber) {
  const adapter = ADAPTERS[carrierCode];
  const n = String(trackingNumber || '').trim();
  return adapter && n ? adapter.trackingUrl(n) : '';
}

// ---------------------------------------------------------------- shipment from an order

// The packages with the weight the system worked out (CS5), at least 0.1 kg each.
function normalizePackages(packages) {
  if (!Array.isArray(packages) || !packages.length) throw badRequest('Nincs csomag a címkéhez.');
  if (packages.length > 99) throw badRequest('Legfeljebb 99 csomag adható meg.');
  return packages.map((p) => ({ weightKg: Math.max(0.1, round(Number(p.weightKg) || 0, 3)), lengthCm: null, widthCm: null, heightCm: null, size: '' }));
}

export async function buildShipment(env, order, account, packages) {
  const company = (await getSetting(env.DB, 'company', {})) || {};
  const s = account.settings || {};
  const senderAddress = String(s.sender_address || company.address || '').trim();
  const sender = {
    name: String(s.sender_name || company.name || '').trim(),
    contactName: String(s.sender_name || company.name || '').trim(),
    email: String(s.sender_email || company.email || '').trim(),
    phone: normalizePhone(s.sender_phone || company.phone, 'HU'),
    country: String(company.country || 'HU').toUpperCase(),
    zip: String(s.sender_zip || company.zip || '').trim(),
    city: String(s.sender_city || company.city || '').trim(),
    address: senderAddress,
    ...splitStreet(senderAddress),
  };
  const country = String(order.country || 'HU').toUpperCase();
  const address = String(order.address || '').trim();
  const recipient = {
    name: String(order.customer_name || '').trim(),
    company: String(order.company || '').trim(),
    email: String(order.email || '').trim(),
    phone: normalizePhone(order.phone, country),
    country,
    zip: String(order.zip || '').trim(),
    city: String(order.city || '').trim(),
    address,
    ...splitStreet(address),
  };
  const pk = normalizePackages(packages);
  const cod = Number(order.cod_amount) > 0 ? { amount: Number(order.cod_amount), currency: 'HUF' } : null;
  return {
    orderId: order.id,
    orderNumber: order.number,
    reference: order.external_number || order.number,
    content: order.external_number ? `${order.number} (${order.external_number})` : order.number,
    recipient,
    sender,
    pickupPointId: String(order.pickup_point || '').trim(),
    service: String(order.service || '').trim(),
    cod,
    packages: pk,
    totalWeightKg: round(pk.reduce((sum, p) => sum + p.weightKg, 0), 3),
    shipDate: budapestDay(),
  };
}

// ---------------------------------------------------------------- label

async function lockOrder(env, orderId) {
  const now = Date.now();
  const row = await first(env.DB,
    `INSERT INTO courier_label_locks (order_id, locked_at) VALUES (?, ?)
     ON CONFLICT (order_id) DO UPDATE SET locked_at = excluded.locked_at WHERE courier_label_locks.locked_at < ?
     RETURNING order_id`,
    orderId, new Date(now).toISOString(), new Date(now - LOCK_MS).toISOString());
  return !!row;
}

const unlockOrder = (env, orderId) => run(env.DB, 'DELETE FROM courier_label_locks WHERE order_id = ?', orderId);

const logFor = (env, code, order) => (e) => integrationLog(env, {
  system: code, clientId: order ? order.client_id : null, action: e.action, ok: e.ok, status: e.status,
  message: order ? `${order.number}: ${e.message}` : e.message, refType: order ? 'order' : '', refId: order ? order.id : null,
});

// Saves the problem as the account's last error and turns it into an HttpError.
async function fail(env, code, order, message, status) {
  try {
    await setCourierError(env, code, order ? `${order.number}: ${message}` : message);
    await integrationLog(env, { system: code, clientId: order ? order.client_id : null, action: 'createLabel', ok: false, message: order ? `${order.number}: ${message}` : message, refType: order ? 'order' : '', refId: order ? order.id : null });
  } catch {
    // The original problem matters more than a failed log write.
  }
  return status === 400 ? badRequest(message) : conflict(message);
}

export async function createLabel(ctx, orderId, { packages } = {}) {
  const env = ctx.env;
  const order = await first(env.DB, 'SELECT * FROM orders WHERE id = ?', orderId);
  if (!order) throw notFound('A rendelés nem található.');
  const code = order.carrier || '';
  const adapter = ADAPTERS[code];
  if (!adapter) throw conflict('A rendeléshez nincs futár rendelve. Add meg kézzel a csomagszámot.');
  if (order.status !== 'packing') throw conflict(`A(z) ${order.number} rendelés nincs csomagolás alatt, ehhez nem készíthető címke.`);
  const booked = await first(env.DB, "SELECT tracking_number FROM packages WHERE order_id = ? AND tracking_number <> '' LIMIT 1", order.id);
  if (booked) throw conflict(`A(z) ${order.number} rendelés csomagjainak már van csomagszáma (${booked.tracking_number}).`);
  const account = await getCourierAccount(env, code);
  if (!account || !account.active) {
    throw conflict(`${capital(WHO[code])} fiók nincs beállítva vagy ki van kapcsolva (Beállítások > Futárszolgálatok). Addig add meg kézzel a csomagszámot.`);
  }
  const missing = missingFields(adapter, account);
  if (missing.length) throw await fail(env, code, order, `Hiányzó ${adapter.name} beállítás: ${missing.join(', ')} (Beállítások > Futárszolgálatok).`, 409);

  const shipment = await buildShipment(env, order, account, packages);
  const problems = adapter.validate(shipment, account);
  if (problems.length) throw await fail(env, code, order, `Nem készült el ${WHO[code]} címke: ${problems.join(' ')}`, 400);

  if (!(await lockOrder(env, order.id))) throw conflict(`A(z) ${order.number} rendeléshez éppen készül a címke. Várj pár másodpercet.`);
  try {
    const http = makeHttp({ log: logFor(env, code, order) });
    let result;
    try {
      result = await adapter.createShipment(shipment, account, http);
      if (!result || !result.trackingNumber) throw new CourierError('nem érkezett csomagszám.', { kind: 'response' });
    } catch (err) {
      if (!(err instanceof CourierError)) throw err;
      const hint = err.kind === 'unavailable' || err.kind === 'response' ? ' Ha sürgős, add meg kézzel a csomagszámot.' : '';
      throw await fail(env, code, order, `Nem készült el ${WHO[code]} címke: ${err.message}${hint}`, err.kind === 'rejected' ? 400 : 409);
    }
    // the parcels are booked from here: the numbers go back to the caller whatever happens to the PDF
    const parcels = result.parcelNumbers && result.parcelNumbers.length ? result.parcelNumbers : [result.trackingNumber];
    const testNote = isTestMode(account) ? ' (teszt környezet)' : '';
    let documentId = null;
    let labelProblem = result.labelError || (isPdf(result.label) ? '' : 'a kapott címke nem PDF');
    if (!labelProblem) {
      try {
        documentId = await storeFile(ctx, { kind: 'label', clientId: order.client_id, filename: `${order.number}_${code}_${result.trackingNumber}.pdf`, contentType: 'application/pdf', body: result.label });
      } catch (err) {
        labelProblem = `a PDF mentése nem sikerült (${String((err && err.message) || err).slice(0, 200)})`;
      }
    }
    const warnings = result.warnings || [];
    await addOrderEvent(ctx, order.id, [
      `${adapter.name} címke elkészült${testNote}, ${shipment.packages.length} csomag, ${String(shipment.totalWeightKg).replace('.', ',')} kg.`,
      `${parcels.length > 1 ? 'Csomagszámok' : 'Csomagszám'}: ${parcels.join(', ')}.`,
      warnings.length ? `Figyelmeztetés: ${warnings.join(' ')}` : '',
      labelProblem ? `A címke nem érhető el (${labelProblem}), a futár felületén nyomtasd ki.` : '',
    ].filter(Boolean).join(' '));
    await audit(ctx, { module: 'packing', action: 'label', entity: 'order', entityId: order.id, summary: `${order.number}: ${adapter.name} címke (${parcels.join(', ')})${testNote}` });
    await integrationLog(env, { system: code, clientId: order.client_id, action: 'createLabel', ok: !labelProblem, message: `${order.number}: ${parcels.join(', ')}${testNote}${labelProblem ? `, címke nélkül: ${labelProblem}` : ''}`, refType: 'order', refId: order.id });
    await setCourierError(env, code, labelProblem ? `${order.number}: a címke nem érhető el: ${labelProblem}` : '');
    return { trackingNumber: result.trackingNumber, parcelNumbers: parcels, documentId, labelProblem, warnings, carrierCode: code, trackingUrl: adapter.trackingUrl(result.trackingNumber) };
  } finally {
    await unlockOrder(env, order.id);
  }
}

// ---------------------------------------------------------------- connection test

export async function testConnection(env, carrierCode) {
  const adapter = ADAPTERS[carrierCode];
  if (!adapter) return { ok: false, message: 'Ismeretlen futárszolgálat.' };
  const account = await getCourierAccount(env, carrierCode);
  if (!account) return { ok: false, message: `Előbb mentsd el ${WHO[carrierCode]} fiók adatait.` };
  const missing = missingFields(adapter, account);
  if (missing.length) return { ok: false, message: `Hiányzó adatok: ${missing.join(', ')}.` };
  const http = makeHttp({ log: logFor(env, carrierCode, null), timeoutMs: 20000 });
  let out;
  try {
    out = await adapter.testConnection(account, http);
  } catch (err) {
    if (!(err instanceof CourierError)) throw err;
    out = { ok: false, message: `${adapter.name}: ${err.message}` };
  }
  if (out.ok && isTestMode(account)) out = { ...out, message: `${out.message} (teszt környezet)` };
  if (out.ok && !account.active) out = { ...out, message: `${out.message} A fiók még nincs bekapcsolva.` };
  await setCourierError(env, carrierCode, out.ok ? '' : out.message);
  await integrationLog(env, { system: carrierCode, action: 'testConnection', ok: out.ok, message: out.message });
  return out;
}

// ---------------------------------------------------------------- daily closing

export async function closeShipments(ctx, carrierCode, { trackingNumbers = [] } = {}) {
  const env = ctx.env;
  const adapter = ADAPTERS[carrierCode];
  if (!adapter) throw badRequest('Ismeretlen futárszolgálat.');
  if (!adapter.closeShipments) return { required: false, documentIds: [], closed: 0 };
  const account = await getCourierAccount(env, carrierCode);
  if (!account || !account.active) throw conflict(`${capital(WHO[carrierCode])} fiók nincs beállítva vagy ki van kapcsolva.`);
  const missing = missingFields(adapter, account);
  if (missing.length) throw conflict(`Hiányzó ${adapter.name} beállítás: ${missing.join(', ')}.`);
  const http = makeHttp({ log: logFor(env, carrierCode, null), timeoutMs: 60000 });
  let res;
  try {
    res = await adapter.closeShipments(account, http, { trackingNumbers: (trackingNumbers || []).map(String).filter(Boolean) });
  } catch (err) {
    if (!(err instanceof CourierError)) throw err;
    const message = `Nem sikerült a napi zárás ${WHO[carrierCode]} felé: ${err.message}`;
    await setCourierError(env, carrierCode, message);
    await integrationLog(env, { system: carrierCode, action: 'closeShipments', ok: false, message });
    throw err.kind === 'rejected' ? badRequest(message) : conflict(message);
  }
  const day = budapestDay();
  const documentIds = [];
  for (const [i, pdf] of res.manifests.entries()) {
    documentIds.push(await storeFile(ctx, { kind: 'manifest', filename: `${carrierCode}_jegyzek_${day}_${i + 1}.pdf`, contentType: 'application/pdf', body: pdf }));
  }
  const closed = res.prices.length || trackingNumbers.length;
  await audit(ctx, { module: 'handover', action: 'close', entity: 'courier_closing', entityId: carrierCode, summary: `${adapter.name} napi zárás: ${closed} küldemény, ${documentIds.length} jegyzék` });
  await integrationLog(env, { system: carrierCode, action: 'closeShipments', ok: true, message: `${closed} küldemény lezárva.` });
  return { required: true, documentIds, closed };
}
