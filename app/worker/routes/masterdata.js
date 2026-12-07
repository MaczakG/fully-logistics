// Törzsadatok (docs/specifikacio.md 9.): clients, articles with their codes and photo, locations,
// packaging materials.
//
//   GET POST /api/clients · GET PATCH DELETE /api/clients/:id
//   GET POST /api/products · GET PATCH /api/products/:id · POST /api/products/:id/photo
//   POST /api/products/import        CSV, preview=1 checks, preview=0 saves (new or updated by article number)
//   POST /api/products/:id/barcodes · DELETE /api/barcodes/:id         (shift lead: new code, ÁT5)
//   GET /api/products/find?client_id=&code= | &q=                      scan or search (handheld)
//   GET POST /api/locations · POST /api/locations/bulk · PATCH DELETE /api/locations/:id
//   GET POST /api/packaging · PATCH /api/packaging/:id · PUT /api/packaging/:id/locations   its places (added, moved with
//                                    their count, an empty one given up; the count only by BT and packing)
//   POST /api/packaging/import       CSV, preview=1 checks, preview=0 saves (new or updated by name)
//
// Staff may read; the shift lead and the administrator change master data. The article master
// (cikktörzs) comes from the client: a portal user reads, adds, edits and imports its own articles
// (only the article number and the name are required) and adds their codes.

import { all, batch, first, run, stmt } from '../lib/db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { EVERYONE, LEADS, STAFF, clientScope } from '../lib/perm.js';
import { BARCODE_TYPES, CLIENT_KINDS, CURRENCIES, FX_RATE_TYPES, LOCATION_KINDS, PACKAGING_IMPORT_COLUMNS, PACKAGING_KINDS, PRODUCT_IMPORT_COLUMNS, STORAGE_MODES } from '../lib/constants.js';
import { spreadOf } from '../lib/fx.js';
import { readUpload, storeFile } from '../lib/files.js';
import { normalizeHeader, parseCsv } from '../lib/csv.js';
import { normCode, packagingAlerts, productByCode, searchProducts } from '../lib/wms.js';
import { nowIso } from '../lib/time.js';
import { citiesFor } from '../lib/postcodes.js';
import { packagingClientPrice, packagingPalletPrice, packagingPricing } from '../lib/billing.js';
import { MAX_IMPORT_ROWS, checkArticles, codeValid, saveArticles } from '../lib/articles.js';
import { PLATFORMS } from '../integrations/webshops/index.js';
import { feedbackFields, readSettings } from '../integrations/webshops/common.js';

const idOf = (ctx, what) => {
  const n = Number(ctx.params.id);
  if (!Number.isInteger(n) || n < 1) throw notFound(`${what} nem található.`);
  return n;
};
const update = (db, table, id, data) => {
  const keys = Object.keys(data);
  if (!keys.length) return null;
  const extra = ['clients', 'products'].includes(table) ? ', updated_at = ?' : '';
  return run(db, `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')}${extra} WHERE id = ?`,
    ...keys.map((k) => (typeof data[k] === 'boolean' ? (data[k] ? 1 : 0) : data[k])), ...(extra ? [nowIso()] : []), id);
};
const bools = (row, keys) => { for (const k of keys) if (k in row) row[k] = !!row[k]; return row; };

/* ------------------------------------------------------------ clients */
const CLIENT = {
  code: { type: 'str', required: true, max: 20 },
  name: { type: 'str', required: true, max: 200 },
  // a client, or a packaging supplier (its BT brings packaging; it stays off the client pickers)
  kind: { type: 'enum', values: Object.keys(CLIENT_KINDS), default: 'client' },
  email: { type: 'email', default: '' },
  phone: { type: 'str', max: 40, default: '' },
  track_lot: { type: 'bool', default: false },
  track_expiry: { type: 'bool', default: false },
  track_serial: { type: 'bool', default: false },
  active: { type: 'bool', default: true },
  notes: { type: 'text', max: 2000, default: '' },
  // billing data for the invoice (12.)
  billing_name: { type: 'str', max: 200, default: '' },
  tax_number: { type: 'str', max: 30, default: '' },
  eu_vat_number: { type: 'str', max: 30, default: '' },
  country: { type: 'str', max: 2, default: 'HU' },
  zip: { type: 'str', max: 12, default: '' },
  city: { type: 'str', max: 80, default: '' },
  address: { type: 'str', max: 200, default: '' },
  billing_email: { type: 'str', max: 300, default: '' },
  // the currency of its prices and its invoice, and the rate it is billed at (administrator)
  currency: { type: 'enum', values: CURRENCIES, default: 'HUF' },
  fx_rate_type: { type: 'enum', values: Object.keys(FX_RATE_TYPES), default: 'mid' },
};
// The currency and the kind of rate are the administrator's (like the prices); buying or selling
// needs the spread of the billing settings.
async function checkCurrency(ctx, d, current = { currency: 'HUF', fx_rate_type: 'mid' }) {
  const changed = (d.currency !== undefined && d.currency !== current.currency) || (d.fx_rate_type !== undefined && d.fx_rate_type !== current.fx_rate_type);
  if (!changed) return;
  if (ctx.user.role_key !== 'admin') throw forbidden('A számlázási pénznemet és az árfolyamot az adminisztrátor állítja be.');
  if (d.fx_rate_type && d.fx_rate_type !== 'mid' && !((await spreadOf(ctx.env.DB)) > 0)) {
    throw badRequest('A vételi és az eladási árfolyamhoz előbb add meg az eltérést a Számlázás beállításaiban.', { fx_rate_type: 'Nincs beállítva az eltérés.' });
  }
}
const clientRow = async (db, id) => {
  const c = await first(db, `SELECT c.*, (SELECT COUNT(*) FROM products WHERE client_id = c.id) AS products FROM clients c WHERE c.id = ?`, id);
  if (!c) throw notFound('Az ügyfél nem található.');
  return bools(c, ['track_lot', 'track_expiry', 'track_serial', 'active']);
};
// What goes back to the shop (the settings marked feedback), with their values: the client page's
// Webshop card edits them (PATCH /api/webshops/:id).
const feedbackOf = (w) => {
  const p = PLATFORMS[w.platform];
  if (!p) return [];
  let raw = {};
  try { raw = JSON.parse(w.settings || '{}') || {}; } catch { raw = {}; }
  const values = readSettings(p.settingFields, raw);
  return feedbackFields(p.settingFields).map((f) => ({ key: f.key, label: f.short || f.label, type: f.type, help: f.help || '', value: values[f.key] }));
};
// The client's page: its data, the settlements of its postcode (the city field's suggestions) and
// its webshops (the article import from them, what goes back to them).
const clientPageRow = async (db, id) => {
  const c = await clientRow(db, id);
  const shops = await all(db, `SELECT id, platform, shop_url, active, settings, last_sync_at, products_synced_at, products_error
    FROM webshop_connections WHERE client_id = ? ORDER BY id`, id);
  return { ...c, cities: c.country === 'HU' ? citiesFor(c.zip) : [],
    webshops: shops.map(({ settings, ...w }) => ({ ...w, active: !!w.active, platform_name: (PLATFORMS[w.platform] || {}).name || w.platform,
      feedback: feedbackOf({ ...w, settings }) })) };
};

/* ------------------------------------------------------------ products */
const PRODUCT = {
  client_id: { type: 'id', required: true },
  sku: { type: 'str', required: true, max: 60 },
  name: { type: 'str', required: true, max: 200 },
  storage_mode: { type: 'enum', values: Object.keys(STORAGE_MODES), default: 'piece' },
  weight_g: { type: 'int', min: 1, max: 2000000, nullable: true },
  pallet_qty: { type: 'int', min: 1, max: 1000000, nullable: true },
  box_qty: { type: 'int', min: 1, max: 1000000, nullable: true },
  // the size of one piece (cm): whether it fits on a place at putaway
  length_cm: { type: 'num', min: 0.1, max: 10000, nullable: true },
  width_cm: { type: 'num', min: 0.1, max: 10000, nullable: true },
  height_cm: { type: 'num', min: 0.1, max: 10000, nullable: true },
  alert_qty: { type: 'int', min: 1, max: 1000000, nullable: true },
  expiry_alert_days: { type: 'int', min: 1, max: 3650, nullable: true },
  active: { type: 'bool', default: true },
};
const PRODUCT_SELECT = `SELECT p.*, c.code AS client_code, c.name AS client_name,
    (SELECT GROUP_CONCAT(code, ' ') FROM barcodes WHERE product_id = p.id) AS codes,
    (SELECT COALESCE(SUM(qty), 0) FROM stock WHERE product_id = p.id) AS on_hand
  FROM products p JOIN clients c ON c.id = p.client_id`;
async function productRow(db, id) {
  const p = await first(db, `${PRODUCT_SELECT} WHERE p.id = ?`, id);
  if (!p) throw notFound('A cikk nem található.');
  p.active = !!p.active;
  p.barcodes = await all(db, 'SELECT id, code, type, created_at FROM barcodes WHERE product_id = ? ORDER BY id', id);
  p.pickfaces = await all(db, "SELECT id, code FROM locations WHERE product_id = ? AND kind = 'pickface'", id);
  return p;
}
// The article, for a portal user only its own client's (another client's reads as not found).
async function ownProduct(ctx, id) {
  const p = await productRow(ctx.env.DB, id);
  const scope = clientScope(ctx);
  if (scope && p.client_id !== scope) throw notFound('A cikk nem található.');
  return p;
}
const ARTICLE_ROLES = [...LEADS, 'client'];
export async function addBarcode(ctx, product, code, type) {
  const db = ctx.env.DB;
  code = normCode(code);
  if (!code) throw badRequest('Add meg a kódot.', { code: 'Kötelező.' });
  if (!BARCODE_TYPES.includes(type)) throw badRequest('Ismeretlen kódtípus.', { type: 'Válassz típust.' });
  if (!codeValid(code, type)) {
    throw badRequest(`Ez nem érvényes ${type} kód (hossz vagy ellenőrző számjegy).`, { code: 'Hibás kód.' });
  }
  const taken = await productByCode(db, product.client_id, code);
  if (taken) throw conflict(`Ez a kód már a(z) ${taken.sku} ${taken.name} cikké ennél az ügyfélnél.`, { code: 'Foglalt kód.' });
  const res = await run(db, 'INSERT INTO barcodes (client_id, product_id, code, type, created_by) VALUES (?, ?, ?, ?, ?)',
    product.client_id, product.id, code, type, ctx.user.id);
  await audit(ctx, { module: 'products', action: 'barcode', entity: 'product', entityId: product.id, summary: `Új kód: ${code} (${type}) → ${product.sku}` });
  return res.meta.last_row_id;
}

/* ------------------------------------------------------------ article import (cikktörzs) */
// The client sends its article master as a CSV file (the portal's Cikkek page, or the shift lead
// imports the file it sent). Cikkszám and Megnevezés are required, every other column may be empty
// or missing. A row with an article number the client already has updates that article (its name
// and the columns filled in); any other row adds a new article. preview=1 only checks.
const IMPORT_FIELDS = Object.fromEntries(PRODUCT_IMPORT_COLUMNS.flatMap(([field, label, more]) =>
  [normalizeHeader(label), ...more].map((h) => [h, field])));

async function importProducts(ctx) {
  const db = ctx.env.DB;
  const { file, form } = await readUpload(ctx);
  const preview = String(form.get('preview') ?? '1') !== '0';
  const clientId = clientScope(ctx) || Number(form.get('client_id'));
  const client = clientId > 0 ? await first(db, 'SELECT id, name FROM clients WHERE id = ?', clientId) : null;
  if (!client) throw badRequest('Válaszd ki, melyik ügyfél cikktörzse.', { client_id: 'Válassz ügyfelet.' });
  const { headers, records } = parseCsv(await file.text());
  const fields = headers.map((h) => IMPORT_FIELDS[h] || null);
  if (!fields.includes('sku') || !fields.includes('name')) {
    throw badRequest('A fájl első sorában legyen Cikkszám és Megnevezés oszlop (a sablon szerint).');
  }
  if (records.length > MAX_IMPORT_ROWS) throw badRequest(`Egyszerre legfeljebb ${MAX_IMPORT_ROWS} sor importálható.`);
  const recs = records.map((raw) => {
    const rec = { line: raw._line };
    headers.forEach((h, i) => { if (fields[i] && !rec[fields[i]]) rec[fields[i]] = raw[h]; });
    return rec;
  });
  const { rows, errors } = await checkArticles(db, client.id, recs, { where: (line) => `a fájl ${line}. sorában` });
  const created = rows.filter((r) => !r.id).length;
  const summary = { rows: records.length, valid: rows.length, errors, warnings: [], created, updated: rows.length - created };
  if (preview || !rows.length) return summary;
  const saved = await saveArticles(db, client.id, rows, { userId: ctx.user.id });
  await audit(ctx, { module: 'products', action: 'import', entity: 'client', entityId: client.id,
    summary: `Cikktörzs import (${client.name}): ${saved.created} új, ${saved.updated} frissítve, ${saved.codes} új kód` });
  return { ...summary, imported: rows.length };
}

/* ------------------------------------------------------------ locations */
const LOCATION = {
  code: { type: 'str', required: true, max: 40 },
  zone: { type: 'str', max: 20, default: '' },
  kind: { type: 'enum', values: Object.keys(LOCATION_KINDS), required: true },
  product_id: { type: 'id', nullable: true },
  carrier: { type: 'str', max: 20, default: '' },
  seq: { type: 'int', min: 0, max: 1000000, default: 0 },
  type_id: { type: 'id', nullable: true },
  active: { type: 'bool', default: true },
};
const TYPE_KINDS = ['pallet', 'shelf', 'pickface', 'quarantine'];
const LOCATION_TYPE = {
  code: { type: 'str', required: true, max: 20 },
  name: { type: 'str', required: true, max: 120 },
  kind: { type: 'enum', values: TYPE_KINDS, required: true },
  size: { type: 'str', max: 60, default: '' },
  // the inside (cm): whether goods fit on a place of this type at putaway
  width_cm: { type: 'num', min: 1, max: 100000, nullable: true },
  depth_cm: { type: 'num', min: 1, max: 100000, nullable: true },
  height_cm: { type: 'num', min: 1, max: 100000, nullable: true },
  notes: { type: 'text', max: 500, default: '' },
  active: { type: 'bool', default: true },
};
// The size as text (the price table's note, lists) follows the numbers when all three are given.
const typeSize = (d, t = {}) => {
  const xs = ['width_cm', 'depth_cm', 'height_cm'].map((k) => (d[k] !== undefined ? d[k] : t[k]));
  return xs.every((x) => x > 0) ? `${xs.map((x) => String(x).replace('.', ',')).join('x')} cm` : null;
};
// A location's type must be of the location's kind.
async function checkType(db, kind, typeId) {
  if (!typeId) return;
  const t = await first(db, 'SELECT * FROM location_types WHERE id = ?', typeId);
  if (!t) throw badRequest('Ismeretlen helytípus.', { type_id: 'Ismeretlen.' });
  if (t.kind !== kind) throw badRequest(`A(z) ${t.name} típus ${LOCATION_KINDS[t.kind].toLowerCase()} típus, ez a hely ${LOCATION_KINDS[kind].toLowerCase()}.`, { type_id: 'Más helyfajta.' });
}
async function checkDedicated(db, kind, productId) {
  if (!productId) return;
  if (kind !== 'pickface') throw badRequest('Cikkhez csak kispolc rendelhető.', { product_id: 'Csak kispolcnál.' });
  if (!(await first(db, 'SELECT id FROM products WHERE id = ?', productId))) throw badRequest('Ismeretlen cikk.', { product_id: 'Ismeretlen cikk.' });
}

/* ------------------------------------------------------------ packaging */
const PACKAGING = {
  kind: { type: 'enum', values: Object.keys(PACKAGING_KINDS), required: true },
  name: { type: 'str', required: true, max: 120 },
  size: { type: 'str', max: 60, default: '' },
  weight_g: { type: 'int', min: 0, max: 100000, default: 0 },
  list_price: { type: 'num', min: 0, max: 1000000, default: 0 },
  alert_qty: { type: 'int', min: 1, max: 10000000, nullable: true },
  active: { type: 'bool', default: true },
};

/* ------------------------------------------------------------ packaging import */
// The packaging list from a CSV file (a supplier's price list, say). Megnevezés is required; a row
// whose name is already in the list (case does not matter) updates it with the columns filled in,
// any other row adds a new one (then Típus is required too). Raktárhely links it to a packaging
// location, made if there is none with that code; Készlet sets how many are there (empty: an
// existing count stays, a new place starts at 0). preview=1 only checks.
const PACKAGING_IMPORT_FIELDS = Object.fromEntries(PACKAGING_IMPORT_COLUMNS.flatMap(([field, label, more]) =>
  [normalizeHeader(label), ...more].map((h) => [h, field])));
const KIND_WORDS = {
  doboz: 'box', box: 'box', kartondoboz: 'box', boritek: 'envelope', tasak: 'envelope', boritek_tasak: 'envelope', futartasak: 'envelope',
  envelope: 'envelope', toltoanyag: 'filler', filler: 'filler',
};
const YES_WORDS = ['igen', 'i', 'yes', 'y', '1', 'true', 'aktiv', 'x'];
const NO_WORDS = ['nem', 'n', 'no', '0', 'false', 'inaktiv'];
const MAX_PACKAGING_ROWS = 500;

// "1 234,5 Ft" -> 1234.5; null when it is not a number in range.
function importNumber(v, { int = false, max }) {
  const t = String(v).replace(/[\s ]/g, '').replace(/(ft|huf|gramm|g|db)$/i, '').replace(',', '.');
  const n = Number(t);
  if (!t || !Number.isFinite(n) || n < 0 || n > max) return null;
  return int ? Math.round(n) : Math.round(n * 100) / 100;
}

async function checkPackagingImport(ctx, headers, records) {
  const db = ctx.env.DB;
  const rights = (ctx.user && ctx.user.rights) || new Set();
  const fields = headers.map((h) => PACKAGING_IMPORT_FIELDS[h] || null);
  const byName = new Map((await all(db, 'SELECT id, name FROM packaging')).map((p) => [p.name.trim().toLowerCase(), p]));
  const names = new Set();
  const places = new Set();
  const rows = [];
  const errors = [];
  const warnings = [];
  for (const raw of records) {
    const rec = {};
    headers.forEach((h, i) => { if (fields[i] && rec[fields[i]] === undefined) rec[fields[i]] = String(raw[h] ?? '').trim(); });
    const line = raw._line;
    const name = rec.name || '';
    if (!name) { errors.push({ line, message: 'Hiányzik a megnevezés.' }); continue; }
    if (names.has(name.toLowerCase())) { errors.push({ line, message: `${name}: kétszer szerepel a fájlban.` }); continue; }
    names.add(name.toLowerCase());
    const cur = byName.get(name.toLowerCase()) || null;
    const row = { line, id: cur ? cur.id : null, name: cur ? cur.name : name, set: {} };
    const problems = [];
    if (name.length > 120) problems.push('a megnevezés legfeljebb 120 karakter');
    if (!cur && !rights.has('packaging.create')) problems.push('új csomagolóanyag felvételéhez nincs jogosultságod');
    if (rec.kind) {
      const kind = KIND_WORDS[normalizeHeader(rec.kind)];
      if (kind) row.set.kind = kind;
      else problems.push(`ismeretlen típus: ${rec.kind} (Doboz, Boríték, tasak vagy Töltőanyag)`);
    } else if (!cur) problems.push('új csomagolóanyagnál a típus kötelező (Doboz, Boríték, tasak vagy Töltőanyag)');
    if (rec.size) {
      if (rec.size.length > 60) problems.push('a méret legfeljebb 60 karakter');
      else row.set.size = rec.size;
    }
    if (rec.weight_g) {
      const n = importNumber(rec.weight_g, { int: true, max: 100000 });
      if (n === null) problems.push(`hibás súly: ${rec.weight_g}`);
      else row.set.weight_g = n;
    }
    if (rec.list_price) {
      const n = importNumber(rec.list_price, { max: 1000000 });
      if (n === null) problems.push(`hibás listaár: ${rec.list_price}`);
      else row.set.list_price = n;
    }
    if (rec.active) {
      const a = normalizeHeader(rec.active);
      if (YES_WORDS.includes(a)) row.set.active = 1;
      else if (NO_WORDS.includes(a)) row.set.active = 0;
      else problems.push(`az Aktív oszlopba Igen vagy Nem kell (${rec.active})`);
    }
    if (rec.location) {
      const code = rec.location.toUpperCase();
      const loc = await first(db, 'SELECT id, code, kind FROM locations WHERE code = ?', code);
      if (places.has(code)) problems.push(`a(z) ${code} hely egy másik sorban is szerepel`);
      else if (loc && loc.kind !== 'packaging') problems.push(`a(z) ${loc.code} nem csomagolóanyag-hely`);
      else if (loc) {
        const held = await first(db, 'SELECT s.packaging_id, p.name FROM packaging_stock s JOIN packaging p ON p.id = s.packaging_id WHERE s.location_id = ?', loc.id);
        if (held && held.packaging_id !== row.id) problems.push(`a(z) ${loc.code} helyen ${held.name} van`);
      } else if (code.length > 40) problems.push('a helykód legfeljebb 40 karakter');
      else if (!rights.has('locations.create')) problems.push(`nincs ${code} kódú hely, és új helyet nem vehetsz fel`);
      places.add(code);
      row.location = { id: loc ? loc.id : null, code: loc ? loc.code : code };
    }
    if (rec.qty) {
      const n = importNumber(rec.qty, { int: true, max: 10000000 });
      if (!rec.location) problems.push('a készlethez add meg a raktárhelyet is');
      else if (n === null) problems.push(`hibás készlet: ${rec.qty}`);
      else row.qty = n;
    }
    if (problems.length) { errors.push({ line, message: `${name}: ${problems.join('; ')}.` }); continue; }
    if (row.location && !row.location.id) warnings.push({ line, message: `${name}: új csomagolóanyag-hely készül (${row.location.code}).` });
    rows.push(row);
  }
  return { rows, errors, warnings };
}

async function importPackaging(ctx) {
  const db = ctx.env.DB;
  const { file, form } = await readUpload(ctx);
  const preview = String(form.get('preview') ?? '1') !== '0';
  const { headers, records } = parseCsv(await file.text());
  if (!headers.some((h) => PACKAGING_IMPORT_FIELDS[h] === 'name')) {
    throw badRequest('A fájl első sorában legyen Megnevezés oszlop (a sablon szerint).');
  }
  if (records.length > MAX_PACKAGING_ROWS) throw badRequest(`Egyszerre legfeljebb ${MAX_PACKAGING_ROWS} sor importálható.`);
  const { rows, errors, warnings } = await checkPackagingImport(ctx, headers, records);
  const created = rows.filter((r) => !r.id).length;
  const summary = { rows: records.length, valid: rows.length, errors, warnings, created, updated: rows.length - created };
  if (preview || !rows.length) return summary;
  let places = 0;
  const touched = [];
  for (const r of rows) {
    let id = r.id;
    if (!id) {
      const res = await run(db, 'INSERT INTO packaging (kind, name, size, weight_g, list_price, active) VALUES (?, ?, ?, ?, ?, ?)',
        r.set.kind, r.name, r.set.size ?? '', r.set.weight_g ?? 0, r.set.list_price ?? 0, r.set.active ?? 1);
      id = res.meta.last_row_id;
    } else await update(db, 'packaging', id, r.set);
    touched.push(id);
    if (!r.location) continue;
    let locationId = r.location.id;
    if (!locationId) {
      const res = await run(db, "INSERT INTO locations (code, kind) VALUES (?, 'packaging')", r.location.code);
      locationId = res.meta.last_row_id;
      places++;
    }
    if (r.qty === undefined) await run(db, 'INSERT INTO packaging_stock (location_id, packaging_id, qty) VALUES (?, ?, 0) ON CONFLICT (location_id) DO NOTHING', locationId, id);
    else await run(db, 'INSERT INTO packaging_stock (location_id, packaging_id, qty) VALUES (?, ?, ?) ON CONFLICT (location_id) DO UPDATE SET qty = excluded.qty', locationId, id, r.qty);
  }
  await packagingAlerts(ctx, touched);
  await audit(ctx, { module: 'packaging', action: 'import', entity: 'packaging',
    summary: `Csomagolóanyag import: ${created} új, ${rows.length - created} frissítve${places ? `, ${places} új hely` : ''}` });
  return { ...summary, imported: rows.length };
}

export function register(r) {
  /* ---------------- clients */
  r.get('/api/clients', async (ctx) => {
    const q = `%${(ctx.query.get('q') || '').trim()}%`;
    const rows = await all(ctx.env.DB, `SELECT c.*, (SELECT COUNT(*) FROM products WHERE client_id = c.id) AS products FROM clients c
      WHERE (c.code LIKE ? OR c.name LIKE ?) ORDER BY c.active DESC, c.name`, q, q);
    return { items: rows.map((c) => bools(c, ['track_lot', 'track_expiry', 'track_serial', 'active'])) };
  });
  r.get('/api/clients/:id', (ctx) => clientPageRow(ctx.env.DB, idOf(ctx, 'Az ügyfél')));
  r.post('/api/clients', async (ctx) => {
    const d = validate(await ctx.body(), CLIENT);
    d.code = d.code.toUpperCase();
    if (await first(ctx.env.DB, 'SELECT id FROM clients WHERE code = ?', d.code)) throw conflict('Ez az ügyfélkód már foglalt.', { code: 'Foglalt kód.' });
    await checkCurrency(ctx, d);
    const res = await run(ctx.env.DB, `INSERT INTO clients (code, name, kind, email, phone, track_lot, track_expiry, track_serial, active, notes,
        billing_name, tax_number, eu_vat_number, country, zip, city, address, billing_email, currency, fx_rate_type)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, d.code, d.name, d.kind || 'client', d.email, d.phone, d.track_lot ? 1 : 0, d.track_expiry ? 1 : 0, d.track_serial ? 1 : 0, d.active ? 1 : 0, d.notes,
    d.billing_name, d.tax_number, d.eu_vat_number, (d.country || 'HU').toUpperCase(), d.zip, d.city, d.address, d.billing_email, d.currency || 'HUF', d.fx_rate_type || 'mid');
    await audit(ctx, { module: 'clients', action: 'create', entity: 'client', entityId: res.meta.last_row_id, summary: `Új ${d.kind === 'packaging' ? 'csomagolóanyag-beszállító' : 'ügyfél'}: ${d.name}` });
    return clientRow(ctx.env.DB, res.meta.last_row_id);
  }, { roles: LEADS });
  r.patch('/api/clients/:id', async (ctx) => {
    const id = idOf(ctx, 'Az ügyfél');
    const current = await clientRow(ctx.env.DB, id);
    const d = validate(await ctx.body(), CLIENT, { partial: true });
    await checkCurrency(ctx, d, current);
    if (d.code) {
      d.code = d.code.toUpperCase();
      if (await first(ctx.env.DB, 'SELECT id FROM clients WHERE code = ? AND id <> ?', d.code, id)) throw conflict('Ez az ügyfélkód már foglalt.', { code: 'Foglalt kód.' });
    }
    if (d.country !== undefined) d.country = (d.country || 'HU').toUpperCase();
    // a client with goods, receipts or orders stays a client
    if (d.kind === 'packaging' && current.kind !== 'packaging' && (await first(ctx.env.DB, `SELECT (SELECT COUNT(*) FROM products WHERE client_id = ?)
      + (SELECT COUNT(*) FROM receipts WHERE client_id = ?) + (SELECT COUNT(*) FROM orders WHERE client_id = ?) + (SELECT COUNT(*) FROM returns WHERE client_id = ?) AS n`, id, id, id, id)).n) {
      throw conflict('Ennek az ügyfélnek már vannak cikkei vagy bizonylatai, nem lehet csomagolóanyag-beszállító.', { kind: 'Vannak cikkei vagy bizonylatai.' });
    }
    // A Hungarian postcode fills in the city, unless the city already matches it.
    if (d.zip !== undefined && (d.country || current.country) === 'HU') {
      const cities = citiesFor(d.zip);
      if (cities.length && !cities.includes(d.city ?? current.city)) d.city = cities[0];
    }
    await update(ctx.env.DB, 'clients', id, d);
    await audit(ctx, { module: 'clients', action: 'edit', entity: 'client', entityId: id, summary: 'Ügyfél módosítva', details: d });
    return clientPageRow(ctx.env.DB, id);
  }, { roles: LEADS });
  r.delete('/api/clients/:id', async (ctx) => {
    const id = idOf(ctx, 'Az ügyfél');
    const c = await clientRow(ctx.env.DB, id);
    const used = (await first(ctx.env.DB, `SELECT (SELECT COUNT(*) FROM products WHERE client_id = ?) + (SELECT COUNT(*) FROM receipts WHERE client_id = ?)
      + (SELECT COUNT(*) FROM orders WHERE client_id = ?) AS n`, id, id, id)).n;
    if (used) throw conflict('Ennek az ügyfélnek már vannak cikkei vagy mozgásai. Állítsd inaktívra.');
    await run(ctx.env.DB, 'DELETE FROM clients WHERE id = ?', id);
    await audit(ctx, { module: 'clients', action: 'delete', entity: 'client', entityId: id, summary: `Ügyfél törölve: ${c.name}` });
    return { ok: true };
  }, { roles: LEADS });

  /* ---------------- products */
  r.get('/api/products', async (ctx) => {
    const where = ['1 = 1'];
    const args = [];
    const client = clientScope(ctx) || Number(ctx.query.get('client_id'));
    if (client > 0) { where.push('p.client_id = ?'); args.push(client); }
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(p.sku LIKE ? OR p.name LIKE ? OR EXISTS (SELECT 1 FROM barcodes b WHERE b.product_id = p.id AND b.code LIKE ?))'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    const active = ctx.query.get('active');
    if (active === '1' || active === '0') { where.push('p.active = ?'); args.push(Number(active)); }
    if (ctx.query.get('no_weight') === '1') where.push('p.weight_g IS NULL');
    const rows = await all(ctx.env.DB, `${PRODUCT_SELECT} WHERE ${where.join(' AND ')} ORDER BY c.name, p.sku LIMIT 1000`, ...args);
    return { items: rows.map((p) => ({ ...p, active: !!p.active })) };
  }, { roles: EVERYONE });
  // Scan or search for the handheld: by code (client + code) or by name / article number.
  // the client portal searches its own articles (a manual order)
  r.get('/api/products/find', async (ctx) => {
    const clientId = clientScope(ctx) || Number(ctx.query.get('client_id'));
    if (!clientId) throw badRequest('Előbb válassz ügyfelet.');
    const code = ctx.query.get('code');
    if (code) {
      const p = await productByCode(ctx.env.DB, clientId, code);
      return { items: p ? [{ id: p.id, sku: p.sku, name: p.name, photo_id: p.photo_id, storage_mode: p.storage_mode, weight_g: p.weight_g, pallet_qty: p.pallet_qty, box_qty: p.box_qty, codes: p.scanned_code }] : [] };
    }
    return { items: await searchProducts(ctx.env.DB, clientId, ctx.query.get('q') || '') };
  }, { roles: EVERYONE });
  r.get('/api/products/:id', (ctx) => ownProduct(ctx, idOf(ctx, 'A cikk')), { roles: EVERYONE });
  r.post('/api/products', async (ctx) => {
    const db = ctx.env.DB;
    const body = await ctx.body();
    if (clientScope(ctx)) body.client_id = clientScope(ctx);
    const d = validate(body, PRODUCT);
    if (!(await first(db, 'SELECT id FROM clients WHERE id = ?', d.client_id))) throw badRequest('Ismeretlen ügyfél.', { client_id: 'Válassz ügyfelet.' });
    if (await first(db, 'SELECT id FROM products WHERE client_id = ? AND sku = ?', d.client_id, d.sku)) throw conflict('Ennél az ügyfélnél már van ilyen cikkszám.', { sku: 'Foglalt cikkszám.' });
    const res = await run(db, `INSERT INTO products (client_id, sku, name, storage_mode, weight_g, pallet_qty, box_qty, length_cm, width_cm, height_cm, alert_qty, expiry_alert_days, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, d.client_id, d.sku, d.name, d.storage_mode, d.weight_g, d.pallet_qty, d.box_qty ?? null,
    d.length_cm ?? null, d.width_cm ?? null, d.height_cm ?? null, d.alert_qty ?? null, d.expiry_alert_days ?? null, d.active ? 1 : 0);
    const product = { id: res.meta.last_row_id, client_id: d.client_id, sku: d.sku };
    if (body.barcode) await addBarcode(ctx, product, body.barcode, body.barcode_type || 'EAN-13');
    await audit(ctx, { module: 'products', action: 'create', entity: 'product', entityId: product.id, summary: `Új cikk: ${d.sku} ${d.name}` });
    return productRow(db, product.id);
  }, { roles: ARTICLE_ROLES });
  r.patch('/api/products/:id', async (ctx) => {
    const db = ctx.env.DB;
    const id = idOf(ctx, 'A cikk');
    const p = await ownProduct(ctx, id);
    const d = validate(await ctx.body(), PRODUCT, { partial: true });
    delete d.client_id; // an article stays with its client
    if (d.sku && await first(db, 'SELECT id FROM products WHERE client_id = ? AND sku = ? AND id <> ?', p.client_id, d.sku, id)) throw conflict('Ennél az ügyfélnél már van ilyen cikkszám.', { sku: 'Foglalt cikkszám.' });
    await update(db, 'products', id, d);
    await audit(ctx, { module: 'products', action: 'edit', entity: 'product', entityId: id, summary: `Cikk módosítva: ${p.sku}`, details: d });
    return productRow(db, id);
  }, { roles: ARTICLE_ROLES });
  // The weight measured before putaway (BT1): any staff, once per article.
  r.post('/api/products/:id/weight', async (ctx) => {
    const db = ctx.env.DB;
    const id = idOf(ctx, 'A cikk');
    const p = await productRow(db, id);
    const { weight_g } = validate(await ctx.body(), { weight_g: { type: 'int', min: 1, max: 2000000, required: true } });
    await run(db, 'UPDATE products SET weight_g = ?, updated_at = ? WHERE id = ?', weight_g, nowIso(), id);
    await run(db, "UPDATE todos SET status = 'closed', decision = 'Lemérve', decided_by = ?, decided_at = ? WHERE kind = 'weight_missing' AND ref_type = 'product' AND ref_id = ? AND status = 'open'", ctx.user.id, nowIso(), id);
    await audit(ctx, { module: 'products', action: 'weight', entity: 'product', entityId: id, summary: `Súly lemérve: ${p.sku} ${weight_g} g` });
    return productRow(db, id);
  }, { roles: STAFF });
  r.post('/api/products/:id/photo', async (ctx) => {
    const db = ctx.env.DB;
    const id = idOf(ctx, 'A cikk');
    const p = await ownProduct(ctx, id);
    const { file } = await readUpload(ctx);
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw badRequest('JPEG, PNG vagy WebP képet tölts fel.');
    const docId = await storeFile(ctx, { clientId: p.client_id, kind: 'product_photo', filename: file.name || 'foto.jpg', contentType: file.type, body: await file.arrayBuffer() });
    await run(db, 'UPDATE products SET photo_id = ?, updated_at = ? WHERE id = ?', docId, nowIso(), id);
    return productRow(db, id);
  }, { roles: ARTICLE_ROLES });
  r.post('/api/products/:id/barcodes', async (ctx) => {
    const p = await ownProduct(ctx, idOf(ctx, 'A cikk'));
    const d = validate(await ctx.body(), { code: { type: 'str', required: true, max: 60 }, type: { type: 'enum', values: BARCODE_TYPES, default: 'EAN-13' } });
    await addBarcode(ctx, p, d.code, d.type);
    return productRow(ctx.env.DB, p.id);
  }, { roles: ARTICLE_ROLES });
  r.post('/api/products/import', (ctx) => importProducts(ctx), { roles: ARTICLE_ROLES });
  r.delete('/api/barcodes/:id', async (ctx) => {
    const b = await first(ctx.env.DB, 'SELECT * FROM barcodes WHERE id = ?', idOf(ctx, 'A kód'));
    if (!b) throw notFound('A kód nem található.');
    await run(ctx.env.DB, 'DELETE FROM barcodes WHERE id = ?', b.id);
    await audit(ctx, { module: 'products', action: 'barcode', entity: 'product', entityId: b.product_id, summary: `Kód törölve: ${b.code}` });
    return productRow(ctx.env.DB, b.product_id);
  }, { roles: LEADS });

  /* ---------------- locations */
  /* ---------------- location types (Helytípusok): priced per type for storage */
  r.get('/api/location-types', async (ctx) => {
    const rows = await all(ctx.env.DB, `SELECT t.*, (SELECT COUNT(*) FROM locations WHERE type_id = t.id) AS locations,
        (SELECT COUNT(*) FROM locations l WHERE l.type_id = t.id AND EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.qty > 0)) AS occupied
      FROM location_types t ORDER BY t.active DESC, t.kind, t.name`);
    return { items: rows.map((t) => bools(t, ['active'])) };
  });
  r.post('/api/location-types', async (ctx) => {
    const db = ctx.env.DB;
    const d = validate(await ctx.body(), LOCATION_TYPE);
    d.code = d.code.toUpperCase();
    if (await first(db, 'SELECT id FROM location_types WHERE code = ?', d.code)) throw conflict('Ez a típuskód már foglalt.', { code: 'Foglalt kód.' });
    const res = await run(db, 'INSERT INTO location_types (code, name, kind, size, width_cm, depth_cm, height_cm, notes, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      d.code, d.name, d.kind, typeSize(d) || d.size, d.width_cm ?? null, d.depth_cm ?? null, d.height_cm ?? null, d.notes, d.active ? 1 : 0);
    await audit(ctx, { module: 'locations', action: 'type_create', entity: 'location_type', entityId: res.meta.last_row_id, summary: `Új helytípus: ${d.name}` });
    return bools(await first(db, 'SELECT * FROM location_types WHERE id = ?', res.meta.last_row_id), ['active']);
  }, { roles: LEADS });
  r.patch('/api/location-types/:id', async (ctx) => {
    const db = ctx.env.DB;
    const id = idOf(ctx, 'A helytípus');
    const t = await first(db, 'SELECT * FROM location_types WHERE id = ?', id);
    if (!t) throw notFound('A helytípus nem található.');
    const d = validate(await ctx.body(), LOCATION_TYPE, { partial: true });
    if (d.code) d.code = d.code.toUpperCase();
    if (d.code && await first(db, 'SELECT id FROM location_types WHERE code = ? AND id <> ?', d.code, id)) throw conflict('Ez a típuskód már foglalt.', { code: 'Foglalt kód.' });
    if (d.kind && d.kind !== t.kind && await first(db, 'SELECT id FROM locations WHERE type_id = ? LIMIT 1', id)) throw conflict('A helyfajta nem változtatható, amíg helyek tartoznak a típushoz.', { kind: 'Helyek tartoznak hozzá.' });
    const size = typeSize(d, t);
    if (size) d.size = size;
    await update(db, 'location_types', id, d);
    await audit(ctx, { module: 'locations', action: 'type_edit', entity: 'location_type', entityId: id, summary: `Helytípus módosítva: ${t.name}`, details: d });
    return bools(await first(db, 'SELECT * FROM location_types WHERE id = ?', id), ['active']);
  }, { roles: LEADS });
  r.delete('/api/location-types/:id', async (ctx) => {
    const db = ctx.env.DB;
    const id = idOf(ctx, 'A helytípus');
    const t = await first(db, 'SELECT * FROM location_types WHERE id = ?', id);
    if (!t) throw notFound('A helytípus nem található.');
    const used = await first(db, `SELECT (SELECT COUNT(*) FROM locations WHERE type_id = ?) + (SELECT COUNT(*) FROM client_prices WHERE item = ?)
      + (SELECT COUNT(*) FROM billing_entries WHERE item = ?) AS n`, id, `storage_type:${id}`, `storage_type:${id}`);
    if (used.n) throw conflict('A típushoz helyek, árak vagy díjtételek tartoznak: állítsd inaktívra.');
    await run(db, 'DELETE FROM location_types WHERE id = ?', id);
    await audit(ctx, { module: 'locations', action: 'type_delete', entity: 'location_type', entityId: id, summary: `Helytípus törölve: ${t.name}` });
    return { ok: true };
  }, { roles: LEADS });

  r.get('/api/locations', async (ctx) => {
    const where = ['1 = 1'];
    const args = [];
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(l.code LIKE ? OR l.zone LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
    const kind = ctx.query.get('kind');
    if (kind && LOCATION_KINDS[kind]) { where.push('l.kind = ?'); args.push(kind); }
    const active = ctx.query.get('active');
    if (active === '1' || active === '0') { where.push('l.active = ?'); args.push(Number(active)); }
    const type = Number(ctx.query.get('type_id'));
    if (type > 0) { where.push('l.type_id = ?'); args.push(type); }
    const rows = await all(ctx.env.DB, `SELECT l.*, p.sku AS product_sku, p.name AS product_name, t.name AS type_name, t.code AS type_code,
        (SELECT COALESCE(SUM(qty), 0) FROM stock WHERE location_id = l.id) AS pieces,
        (SELECT COUNT(DISTINCT product_id) FROM stock WHERE location_id = l.id AND qty > 0) AS products
      FROM locations l LEFT JOIN products p ON p.id = l.product_id LEFT JOIN location_types t ON t.id = l.type_id
      WHERE ${where.join(' AND ')} ORDER BY l.seq, l.code LIMIT 5000`, ...args);
    return { items: rows.map((l) => ({ ...l, active: !!l.active })) };
  });
  r.post('/api/locations', async (ctx) => {
    const db = ctx.env.DB;
    const d = validate(await ctx.body(), LOCATION);
    d.code = d.code.toUpperCase();
    await checkDedicated(db, d.kind, d.product_id);
    await checkType(db, d.kind, d.type_id);
    if (await first(db, 'SELECT id FROM locations WHERE code = ?', d.code)) throw conflict('Ez a helykód már foglalt.', { code: 'Foglalt kód.' });
    const res = await run(db, 'INSERT INTO locations (code, zone, kind, product_id, carrier, seq, type_id, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      d.code, d.zone, d.kind, d.product_id, d.carrier, d.seq, d.type_id ?? null, d.active ? 1 : 0);
    await audit(ctx, { module: 'locations', action: 'create', entity: 'location', entityId: res.meta.last_row_id, summary: `Új hely: ${d.code}` });
    return first(db, 'SELECT * FROM locations WHERE id = ?', res.meta.last_row_id);
  }, { roles: LEADS });
  // Many at once: PREFIX-<rack>-<level>, e.g. A-01-01 .. A-10-05; existing codes are skipped.
  r.post('/api/locations/bulk', async (ctx) => {
    const db = ctx.env.DB;
    const d = validate(await ctx.body(), {
      prefix: { type: 'str', required: true, max: 10 },
      rack_from: { type: 'int', min: 1, max: 999, required: true },
      rack_to: { type: 'int', min: 1, max: 999, required: true },
      level_from: { type: 'int', min: 1, max: 99, required: true },
      level_to: { type: 'int', min: 1, max: 99, required: true },
      kind: { type: 'enum', values: Object.keys(LOCATION_KINDS), required: true },
      zone: { type: 'str', max: 20, default: '' },
      seq_start: { type: 'int', min: 0, max: 1000000, default: 0 },
      type_id: { type: 'id', nullable: true },
      preview: { type: 'bool', default: false },
    });
    await checkType(db, d.kind, d.type_id);
    if (d.rack_to < d.rack_from || d.level_to < d.level_from) throw badRequest('A tartomány vége nem lehet kisebb az elejénél.');
    const codes = [];
    for (let rk = d.rack_from; rk <= d.rack_to; rk++) for (let lv = d.level_from; lv <= d.level_to; lv++) codes.push(`${d.prefix.toUpperCase()}-${String(rk).padStart(2, '0')}-${String(lv).padStart(2, '0')}`);
    if (codes.length > 2000) throw badRequest('Egyszerre legfeljebb 2000 hely vehető fel.');
    const existing = new Set((await all(db, `SELECT code FROM locations WHERE code IN (${codes.map(() => '?').join(', ')})`, ...codes)).map((x) => x.code));
    const fresh = codes.filter((c) => !existing.has(c));
    if (d.preview) return { codes: fresh, skipped: [...existing] };
    let seq = d.seq_start;
    for (const code of fresh) await run(db, 'INSERT INTO locations (code, zone, kind, seq, type_id) VALUES (?, ?, ?, ?, ?)', code, d.zone || d.prefix.toUpperCase(), d.kind, seq++, d.type_id ?? null);
    await audit(ctx, { module: 'locations', action: 'create', entity: 'location', summary: `${fresh.length} új hely (${d.prefix}-...)` });
    return { created: fresh.length, skipped: [...existing] };
  }, { roles: LEADS });
  r.patch('/api/locations/:id', async (ctx) => {
    const db = ctx.env.DB;
    const id = idOf(ctx, 'A hely');
    const l = await first(db, 'SELECT * FROM locations WHERE id = ?', id);
    if (!l) throw notFound('A hely nem található.');
    const d = validate(await ctx.body(), LOCATION, { partial: true });
    if (d.code) d.code = d.code.toUpperCase();
    await checkDedicated(db, d.kind || l.kind, d.product_id !== undefined ? d.product_id : l.product_id);
    if (d.type_id !== undefined || d.kind) await checkType(db, d.kind || l.kind, d.type_id !== undefined ? d.type_id : l.type_id);
    if (d.code && await first(db, 'SELECT id FROM locations WHERE code = ? AND id <> ?', d.code, id)) throw conflict('Ez a helykód már foglalt.', { code: 'Foglalt kód.' });
    if (d.kind && d.kind !== l.kind && await first(db, 'SELECT id FROM stock WHERE location_id = ? AND qty > 0 LIMIT 1', id)) throw conflict('Készlettel teli hely típusa nem változtatható.');
    await update(db, 'locations', id, d);
    await audit(ctx, { module: 'locations', action: 'edit', entity: 'location', entityId: id, summary: `Hely módosítva: ${l.code}`, details: d });
    return first(db, 'SELECT * FROM locations WHERE id = ?', id);
  }, { roles: LEADS });
  r.delete('/api/locations/:id', async (ctx) => {
    const db = ctx.env.DB;
    const id = idOf(ctx, 'A hely');
    const l = await first(db, 'SELECT * FROM locations WHERE id = ?', id);
    if (!l) throw notFound('A hely nem található.');
    const used = (await first(db, `SELECT (SELECT COUNT(*) FROM stock WHERE location_id = ?) + (SELECT COUNT(*) FROM movements WHERE from_location_id = ? OR to_location_id = ?)
      + (SELECT COUNT(*) FROM packaging_stock WHERE location_id = ?) AS n`, id, id, id, id)).n;
    if (used) throw conflict('Ezen a helyen már volt készlet. Állítsd inaktívra.');
    await run(db, 'DELETE FROM locations WHERE id = ?', id);
    await audit(ctx, { module: 'locations', action: 'delete', entity: 'location', entityId: id, summary: `Hely törölve: ${l.code}` });
    return { ok: true };
  }, { roles: LEADS });

  /* ---------------- packaging */
  // With each its client price (list price + markup) and its price by the pallet (list price less
  // the pallet discount); both percentages are set in Számlázás > Beállítások.
  r.get('/api/packaging', async (ctx) => {
    const pricing = await packagingPricing(ctx.env);
    return {
      pricing,
      items: (await all(ctx.env.DB, `SELECT p.*, (SELECT GROUP_CONCAT(l.code, ' ') FROM packaging_stock s JOIN locations l ON l.id = s.location_id WHERE s.packaging_id = p.id) AS locations,
        (SELECT COALESCE(SUM(qty), 0) FROM packaging_stock WHERE packaging_id = p.id) AS qty,
        (SELECT json_group_array(json_object('location_id', x.location_id, 'code', x.code, 'qty', x.qty)) FROM (SELECT s.location_id, l.code, s.qty
          FROM packaging_stock s JOIN locations l ON l.id = s.location_id WHERE s.packaging_id = p.id ORDER BY l.code) x) AS places
        FROM packaging p ORDER BY p.active DESC, p.kind, p.name`))
        .map((p) => ({ ...p, active: !!p.active, places: JSON.parse(p.places || '[]'),
          client_price: packagingClientPrice(p.list_price, pricing.markup_pct), pallet_price: packagingPalletPrice(p.list_price, pricing.pallet_discount_pct) })),
    };
  });
  r.post('/api/packaging', async (ctx) => {
    const d = validate(await ctx.body(), PACKAGING);
    const res = await run(ctx.env.DB, 'INSERT INTO packaging (kind, name, size, weight_g, list_price, alert_qty, active) VALUES (?, ?, ?, ?, ?, ?, ?)',
      d.kind, d.name, d.size, d.weight_g, d.list_price || 0, d.alert_qty ?? null, d.active ? 1 : 0);
    await packagingAlerts(ctx, [res.meta.last_row_id]);
    await audit(ctx, { module: 'packaging', action: 'create', entity: 'packaging', entityId: res.meta.last_row_id, summary: `Új csomagolóanyag: ${d.name}` });
    return first(ctx.env.DB, 'SELECT * FROM packaging WHERE id = ?', res.meta.last_row_id);
  }, { roles: LEADS });
  r.post('/api/packaging/import', (ctx) => importPackaging(ctx), { roles: LEADS });
  r.patch('/api/packaging/:id', async (ctx) => {
    const id = idOf(ctx, 'A csomagolóanyag');
    if (!(await first(ctx.env.DB, 'SELECT id FROM packaging WHERE id = ?', id))) throw notFound('A csomagolóanyag nem található.');
    const d = validate(await ctx.body(), PACKAGING, { partial: true });
    await update(ctx.env.DB, 'packaging', id, d);
    await packagingAlerts(ctx, [id]);
    return first(ctx.env.DB, 'SELECT * FROM packaging WHERE id = ?', id);
  }, { roles: LEADS });
  // The places of a packaging (locations of kind packaging) and how many are on each: the whole
  // list, as the Hely és készlet dialog saves it. A place left out is given up, a new one taken; a
  // place holds one packaging. Errors are per row (location_id_<i>, qty_<i>).
  // Where a packaging is kept: a place added (empty), or moved (its count goes with it), or an empty
  // one given up. The count itself changes only by a BT (putaway) and by packing (CS5).
  // { locations: [{ from_location_id, location_id }] }: from = the place the row was (null: new).
  r.put('/api/packaging/:id/locations', async (ctx) => {
    const db = ctx.env.DB;
    const id = idOf(ctx, 'A csomagolóanyag');
    const p = await first(db, 'SELECT * FROM packaging WHERE id = ?', id);
    if (!p) throw notFound('A csomagolóanyag nem található.');
    const rows = (await ctx.body()).locations;
    if (!Array.isArray(rows) || rows.length > 20) throw badRequest('Legfeljebb 20 hely adható meg.');
    const now = await all(db, 'SELECT s.location_id, s.qty, l.code FROM packaging_stock s JOIN locations l ON l.id = s.location_id WHERE s.packaging_id = ?', id);
    const have = new Map(now.map((x) => [x.location_id, x]));
    const fields = {};
    const list = [];
    for (const [i, row] of rows.entries()) {
      const loc = Number(row && row.location_id);
      const from = Number(row && row.from_location_id) || null;
      if (from && !have.has(from)) { fields[`location_id_${i}`] = 'Ez a hely közben megváltozott: nyisd meg újra az ablakot.'; continue; }
      if (from && list.some((x) => x.from === from)) { fields[`location_id_${i}`] = 'Ez a hely már szerepel.'; continue; }
      if (!Number.isInteger(loc) || loc < 1) { fields[`location_id_${i}`] = 'Válassz helyet.'; continue; }
      if (list.some((x) => x.loc === loc)) { fields[`location_id_${i}`] = 'Ez a hely már szerepel.'; continue; }
      const l = await first(db, 'SELECT code, kind FROM locations WHERE id = ?', loc);
      if (!l || l.kind !== 'packaging') { fields[`location_id_${i}`] = 'Csomagolóanyag-hely kell.'; continue; }
      const other = await first(db, 'SELECT p.name FROM packaging_stock s JOIN packaging p ON p.id = s.packaging_id WHERE s.location_id = ? AND s.packaging_id <> ?', loc, id);
      if (other) { fields[`location_id_${i}`] = `Ezen a helyen ${other.name} van.`; continue; }
      list.push({ loc, from, code: l.code, qty: from ? have.get(from).qty : 0 });
    }
    if (Object.keys(fields).length) throw badRequest('Ellenőrizd a megjelölt sorokat.', fields);
    // a place with stock is not given up: its count would be lost (moved, it goes with it)
    const taken = new Set(list.map((x) => x.from).filter(Boolean));
    const full = now.filter((x) => !taken.has(x.location_id) && x.qty > 0);
    if (full.length) throw badRequest(`Készletes hely nem szüntethető meg: ${full.map((x) => `${x.code} (${x.qty} db)`).join(', ')}. Áthelyezéshez írd át a helyet.`);
    await batch(db, [
      stmt(db, 'DELETE FROM packaging_stock WHERE packaging_id = ?', id),
      ...list.map((x) => stmt(db, 'INSERT INTO packaging_stock (location_id, packaging_id, qty) VALUES (?, ?, ?)', x.loc, id, x.qty)),
    ]);
    const moved = list.filter((x) => x.from && x.from !== x.loc).map((x) => `${have.get(x.from).code} → ${x.code} (${x.qty} db)`);
    const added = list.filter((x) => !x.from).map((x) => x.code);
    const dropped = now.filter((x) => !taken.has(x.location_id)).map((x) => x.code);
    await audit(ctx, { module: 'packaging', action: 'places', entity: 'packaging', entityId: id,
      summary: `${p.name}: ${[moved.length && `áthelyezve ${moved.join(', ')}`, added.length && `új hely ${added.join(', ')}`, dropped.length && `megszüntetve ${dropped.join(', ')}`].filter(Boolean).join('; ') || 'nincs változás'}` });
    return { ok: true };
  }, { roles: LEADS });
}
