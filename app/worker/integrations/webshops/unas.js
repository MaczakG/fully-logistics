// UNAS: XML API (https://unas.hu/tudastar/api).
//
// Authentication: POST https://api.unas.eu/shop/login <Params><ApiKey/><WebshopInfo>true</WebshopInfo></Params>
//   -> <Token> valid for 2 hours (ExpireTime), sent as "Authorization: Bearer <token>".
// Limits that matter here (https://unas.hu/tudastar/api/limitaciok):
//   - failed logins: 5 per hour; 10 unidentifiable calls in 10 minutes ban the IP for every shop
//     for 2 hours. So a refused login is never retried automatically: the engine stops syncing the
//     connection until the API key changes (see index.js, auth backoff).
//   - getOrder with several orders per call: 30 calls per hour (PREMIUM), so at most two pages
//     per sync; the token is cached for its lifetime.
//   - maintenance around midnight (plus or minus 10 minutes): the cron skips UNAS then.
// Orders: getOrder <TimeModStart> (unix time) <Order>modify_time_asc</Order> <LimitNum>/<LimitStart>.
// Articles: getProduct <ContentType>normal</ContentType> <LimitNum>/<LimitStart>, 500 a call (several
//   products a call: 30 calls per hour on PREMIUM). Every live product with its own SKU (the
//   children of a merged type are products of their own; the selectable variants have no SKU, so
//   they are not articles); Weight is in kg. UNAS keeps no EAN and no size of its own.
// Fulfilment: setOrder <Action>modify</Action> <Key/> <Status/> <StatusEmail/>
//   <Shipping><PackageNumber/><TrackingUrl/></Shipping>.
// Intermediate statuses: getOrder <Key> (the order as it is in the shop now), then setOrder
//   <Action>modify</Action> <Key/> <Status/> <StatusEmail/> with the picking_status / packed_status.

import {
  WebshopError, checkStageStatuses, commonSettingFields, excerpt, stageStatusFields, fromBudapestLocal, isCod, list, money, orderInput, orderLines, remoteOrder, resolveShipping,
} from './common.js';
import { buildXml, parseXml } from './xml.js';

export const API = 'https://api.unas.eu/shop';
const PER_PAGE = 100;
const PRODUCTS_PER_PAGE = 500;
const SPECIAL_ITEMS = new Set(['handel-cost', 'shipping-cost', 'discount-amount', 'discount-percent']);
const XML_HEADERS = { 'content-type': 'application/xml; charset=UTF-8', accept: 'application/xml' };

export const credentialFields = [
  { key: 'api_key', label: 'API kulcs', type: 'password', required: true,
    help: 'Az áruház adminjában: Beállítások > Külső kapcsolatok > API kapcsolat. Engedélyezd a getOrder és setOrder funkciót, a cikkek átvételéhez a getProduct funkciót is.' },
];

export const settingFields = [
  { key: 'import_statuses', label: 'Importált rendelési állapotok', type: 'text', required: false, default: '',
    help: 'Az állapotok neve vagy azonosítója vesszővel elválasztva. Üresen minden normál nyitott állapotú rendelés bekerül.' },
  { key: 'cancel_statuses', label: 'Törölt rendelési állapotok', type: 'text', required: false, default: '',
    help: 'Azok az állapotok (név vagy azonosító), amelyek a rendelés visszavonását jelentik. A sikertelenül lezárt állapotokat magunktól is töröltnek vesszük.' },
  ...stageStatusFields({ example: 'az állapot neve, például: Feldolgozás alatt' }),
  { key: 'shipped_status', label: 'Feladott állapot', short: 'Feladáskor', type: 'text', required: false, default: '', feedback: true,
    help: 'Erre az állapotra állítjuk a rendelést feladáskor (név vagy azonosító). Üresen csak a csomagszámot írjuk be.' },
  { key: 'status_email', label: 'Státusz e-mail a vásárlónak', short: 'Státusz e-mail', type: 'checkbox', required: false, default: true, feedback: true,
    help: 'Az állapot módosításakor (kiszedés, csomagolás, feladás) az UNAS kiküldi a beállított státusz e-mailt.' },
  ...commonSettingFields({ codDefault: 'cod', carrierHelp: ', illetve az átvételi pont csoportjából' }),
];

// The UNAS API answers <Error>text</Error> on failure.
function errorText(doc, raw) {
  if (doc && doc.name === 'Error') return doc.text() || 'ismeretlen hiba';
  if (!doc) return excerpt(raw, 200) || 'üres válasz';
  return '';
}

function parse(text) {
  try {
    return parseXml(text);
  } catch {
    return null;
  }
}

// "IP is banned till 02.28.2022 10:00:00" -> milliseconds to wait (one hour if unreadable).
function banWait(message) {
  const m = String(message).match(/(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    const iso = fromBudapestLocal(`${m[3]}-${m[1]}-${m[2]}T${m[4]}:${m[5]}:${m[6] || '00'}`);
    if (iso) return Math.max(Date.parse(iso) - Date.now(), 60000);
  }
  return 60 * 60 * 1000;
}

// Pickup point groups ("gls_api_dropoffpoints" ...) to our carriers.
export function deliveryGroupCarrier(group) {
  const g = String(group || '').toLowerCase();
  if (g.startsWith('gls')) return 'gls';
  if (g.includes('foxpost')) return 'foxpost';
  if (g.includes('posta') || g.startsWith('mpl')) return 'mpl';
  if (g.startsWith('dpd')) return 'dpd';
  return '';
}

// MPL delivery mode from the pickup point group type (posta, postapont, csomagautomata).
export function subGroupMplMode(subGroup) {
  return { posta: 'PM', postapont: 'PP', csomagautomata: 'CS' }[String(subGroup || '').trim().toLowerCase()] || '';
}

export function connect({ credentials = {}, settings, http, tokens }) {
  if (!credentials.api_key) throw new WebshopError('Add meg az UNAS API kulcsot.', { kind: 'config' });
  let shopName = '';
  let permissions = null;

  async function login({ fresh = false } = {}) {
    if (!fresh) {
      const cached = await tokens.get();
      if (cached && cached.token && cached.expiresAt > Date.now() + 60000) return cached.token;
    }
    // Never retried: failed logins are counted by UNAS (5 per hour).
    const res = await http('login', `${API}/login`, {
      method: 'POST', headers: XML_HEADERS, parse: 'text', retries: 0,
      body: buildXml('Params', { ApiKey: credentials.api_key, WebshopInfo: 'true' }),
    });
    const doc = parse(res.text);
    const token = doc && doc.name !== 'Error' ? doc.text('Token') : '';
    if (!token) {
      const msg = errorText(doc, res.text) || 'nincs token a válaszban';
      if (/banned|tiltva|letilt/i.test(msg)) throw new WebshopError(`Az UNAS ideiglenesen letiltotta a hozzáférést: ${msg}`, { kind: 'banned', retryAfter: banWait(msg) });
      throw new WebshopError(`Az UNAS bejelentkezés sikertelen (${msg}). Ellenőrizd az API kulcsot. Hibás kulccsal nem próbálkozunk újra, amíg nem módosítod.`, { kind: 'auth', status: res.status });
    }
    shopName = doc.text('WebshopInfo/WebshopName');
    const perms = doc.get('Permissions');
    permissions = perms ? perms.all('Permission').map((p) => p.text()) : null;
    const expireTime = Number(doc.text('ExpireTime'));
    await tokens.set(token, (Number.isFinite(expireTime) && expireTime > 0 ? expireTime * 1000 : Date.now() + 2 * 3600 * 1000) - 5 * 60 * 1000);
    return token;
  }

  async function call(action, endpoint, rootName, value) {
    for (const fresh of [false, true]) {
      const token = await login({ fresh });
      const res = await http(action, `${API}/${endpoint}`, {
        method: 'POST', headers: { ...XML_HEADERS, authorization: `Bearer ${token}` }, parse: 'text', retries: 1, body: buildXml(rootName, value),
      });
      const doc = parse(res.text);
      const err = errorText(doc, res.text);
      if (err) {
        if (/banned|tiltva|letilt/i.test(err)) throw new WebshopError(`Az UNAS ideiglenesen letiltotta a hozzáférést: ${err}`, { kind: 'banned', retryAfter: banWait(err) });
        // An expired or revoked token: log in again once.
        if (!fresh && /token|authori|unauthori/i.test(err)) {
          await tokens.set('', 0);
          continue;
        }
        if (/permission|jogosults/i.test(err)) throw new WebshopError(`Az UNAS API kulcsnak nincs joga ehhez (${endpoint}): ${err}`, { kind: 'config', status: res.status });
        throw new WebshopError(`UNAS hiba (${endpoint}): ${err}`, { status: res.status });
      }
      if (res.status < 200 || res.status >= 300) throw new WebshopError(`UNAS hiba (${endpoint}, ${res.status}).`, { status: res.status });
      return doc;
    }
    throw new WebshopError('Az UNAS nem fogadta el az új tokent sem.', { kind: 'auth' });
  }

  function normalize(o) {
    const key = o.text('Key');
    const statusName = o.text('Status');
    const statusId = o.text('StatusID');
    const statusType = o.text('StatusType');
    const base = { remoteId: key, externalId: o.text('Id') || key, number: key, updatedAt: fromBudapestLocal(o.text('DateMod')) || new Date().toISOString() };
    const match = (setting) => {
      const wanted = list(setting).map((s) => s.toLowerCase());
      return wanted.includes(statusName.toLowerCase()) || (statusId !== '' && wanted.includes(statusId.toLowerCase()));
    };
    if (statusType === 'close_fault' || match(settings.cancel_statuses)) {
      return remoteOrder(base, { state: 'cancelled', reason: `Törölt állapot az UNAS-ban (${statusName || statusType}).` });
    }
    const wanted = list(settings.import_statuses).length ? match(settings.import_statuses) : statusType === 'open_normal';
    if (!wanted) return remoteOrder(base, { state: 'skip', reason: `Állapot: ${statusName || statusType || 'ismeretlen'}.` });

    const ship = o.get('Customer/Addresses/Shipping');
    const inv = o.get('Customer/Addresses/Invoice');
    const contact = o.get('Customer/Contact');
    const t = (node, path) => (node ? node.text(path) : '');
    const pickup = t(ship, 'DeliveryPointID');
    const shipping = resolveShipping(settings, [o.text('Shipping/Name')], {
      hint: deliveryGroupCarrier(t(ship, 'DeliveryPointGroup')), mplMode: subGroupMplMode(t(ship, 'DeliveryPointSubGroup')), pickupPointId: pickup,
    });
    const payType = o.text('Payment/Type').toLowerCase();
    const cod = payType === 'cod' || isCod(settings, [o.text('Payment/Name'), payType]);
    const comments = [];
    const legacy = o.text('Customer/Comment');
    if (legacy) comments.push(legacy);
    for (const c of o.get('Comments') ? o.get('Comments').all('Comment') : []) {
      if (['customer', 'customer_shipping'].includes(c.text('Type')) && c.text('Text') && !comments.includes(c.text('Text'))) comments.push(c.text('Text'));
    }
    const input = orderInput({
      customer_name: (pickup ? t(ship, 'RecipientName') : '') || t(ship, 'Name') || t(inv, 'Name') || t(contact, 'Name'),
      email: o.text('Customer/Email'),
      phone: t(contact, 'Mobile') || t(contact, 'Phone'),
      country: t(ship, 'CountryCode') || t(inv, 'CountryCode'),
      zip: t(ship, 'ZIP'),
      city: t(ship, 'City'),
      address: t(ship, 'Street'),
      pickup_point_id: pickup,
      ...shipping,
      cod_amount: cod ? money(o.text('SumPriceGross')) : 0,
      currency: o.text('Currency'),
      note: comments.join('\n'),
      ordered_at: fromBudapestLocal(o.text('Date')),
    });
    const items = o.get('Items') ? o.get('Items').all('Item') : [];
    const { lines, problems } = orderLines(settings, items
      .filter((it) => !SPECIAL_ITEMS.has(it.text('Id')) && !SPECIAL_ITEMS.has(it.text('Sku')))
      .map((it) => ({ sku: it.text('Sku'), qty: Number(it.text('Quantity')), name: it.text('Name'), external_line_id: '' })));
    return remoteOrder(base, { input, lines, problems });
  }

  return {
    async test() {
      await login({ fresh: true });
      const missing = permissions ? ['getOrder', 'setOrder'].filter((p) => !permissions.includes(p)) : [];
      return `Kapcsolat rendben: ${shopName || 'UNAS webshop'}.${missing.length ? ` Figyelem, az API kulcsnak nincs joga: ${missing.join(', ')}.` : ''}`;
    },

    async listOrders({ since, page }) {
      const start = Number(page) || 0;
      const doc = await call('orders.list', 'getOrder', 'Params', {
        TimeModStart: Math.floor(since.getTime() / 1000) - 1, Order: 'modify_time_asc', LimitNum: PER_PAGE, LimitStart: start,
      });
      const nodes = doc.name === 'Orders' ? doc.all('Order') : [];
      return { orders: nodes.map(normalize), nextPage: nodes.length >= PER_PAGE ? start + PER_PAGE : null };
    },

    async listProducts({ page }) {
      const start = Number(page) || 0;
      const doc = await call('products.list', 'getProduct', 'Params', { State: 'live', ContentType: 'normal', LimitNum: PRODUCTS_PER_PAGE, LimitStart: start });
      const nodes = doc.name === 'Products' ? doc.all('Product') : [];
      const products = nodes.map((p) => {
        const kg = Number(String(p.text('Weight') || '').replace(',', '.'));
        return { sku: p.text('Sku'), name: p.text('Name'), weight_g: kg > 0 ? kg * 1000 : null };
      });
      return { products, nextPage: nodes.length >= PRODUCTS_PER_PAGE ? start + PRODUCTS_PER_PAGE : null };
    },

    async fulfill(f) {
      const order = { Action: 'modify', Key: f.remoteId };
      if (settings.shipped_status) {
        order.Status = settings.shipped_status;
        order.StatusEmail = settings.status_email ? 'yes' : 'no';
      }
      if (f.trackingNumbers.length) {
        order.Shipping = { PackageNumber: f.trackingNumbers.join(', ') };
        if (f.trackingUrls[0]) order.Shipping.TrackingUrl = f.trackingUrls[0];
      }
      if (!order.Status && !order.Shipping) {
        throw new WebshopError('Nincs mit visszaküldeni az UNAS-ba: állítsd be a Feladott állapotot, vagy adj meg csomagszámot.', { kind: 'config' });
      }
      const doc = await call('order.update', 'setOrder', 'Orders', { Order: order });
      const res = doc.get('Order');
      if (!res || res.text('Status') !== 'ok') throw new WebshopError(`UNAS: ${(res && res.text('Error')) || 'a rendelés módosítása sikertelen'}.`, { kind: 'data' });
      return { message: 'Feladás visszaküldve az UNAS-ba.' };
    },

    // Kiszedés indul / Csomagolva: the status the settings name. The order is read first: one cancelled
    // or closed in the shop since the last sync keeps its status (the sync then cancels it here).
    async setStage({ remoteId, stage }) {
      const status = String(settings[`${stage}_status`] || '').trim();
      const found = await call('order.get', 'getOrder', 'Params', { Key: remoteId });
      const o = found.name === 'Orders' ? found.all('Order')[0] : null;
      if (!o) throw new WebshopError(`A rendelés (${remoteId}) nem található az UNAS-ban.`, { kind: 'data' });
      const now = o.text('Status');
      const type = o.text('StatusType');
      const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
      if (same(now, status) || same(o.text('StatusID'), status)) return { status, already: true };
      const cancelled = list(settings.cancel_statuses).some((x) => same(x, now) || same(x, o.text('StatusID')));
      if (cancelled || type.startsWith('close') || (settings.shipped_status && same(now, settings.shipped_status))) {
        return { status: now, skipped: `a rendelés ${now || type} állapotú` };
      }
      const doc = await call('order.stage', 'setOrder', 'Orders', { Order: { Action: 'modify', Key: remoteId, Status: status, StatusEmail: settings.status_email ? 'yes' : 'no' } });
      const res = doc.get('Order');
      if (!res || res.text('Status') !== 'ok') throw new WebshopError(`UNAS: ${(res && res.text('Error')) || 'a rendelés módosítása sikertelen'}.`, { kind: 'data' });
      return { status };
    },
  };
}

const checkSettings = (settings) => checkStageStatuses(settings, list(settings.cancel_statuses).map((x) => x.toLowerCase()));

// Two pages per sync at most (getOrder with several orders: 30 calls per hour on PREMIUM).
export const platform = { code: 'unas', name: 'UNAS', sorted: true, maxPages: 2, credentialFields, settingFields, checkSettings, connect };
