// Törzsadatok (docs/specifikacio.md 9.): clients, articles with their codes and photo, locations,
// packaging materials.
//
//   GET POST /api/clients · GET PATCH DELETE /api/clients/:id
//   GET POST /api/products · GET PATCH /api/products/:id · POST /api/products/:id/photo
//   POST /api/products/:id/barcodes · DELETE /api/barcodes/:id         (shift lead: new code, ÁT5)
//   GET /api/products/find?client_id=&code= | &q=                      scan or search (handheld)
//   GET POST /api/locations · POST /api/locations/bulk · PATCH DELETE /api/locations/:id
//   GET POST /api/packaging · PATCH /api/packaging/:id · PUT /api/packaging/:id/stock
//
// Staff may read; the shift lead and the administrator change master data.

import { all, batch, first, run, stmt } from '../lib/db.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { LEADS, STAFF } from '../lib/perm.js';
import { BARCODE_TYPES, LOCATION_KINDS, PACKAGING_KINDS, STORAGE_MODES, TARIFFS, TARIFF_ITEM_KINDS } from '../lib/constants.js';
import { readUpload, storeFile } from '../lib/files.js';
import { normCode, productByCode, searchProducts } from '../lib/wms.js';
import { nowIso } from '../lib/time.js';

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
  email: { type: 'email', default: '' },
  phone: { type: 'str', max: 40, default: '' },
  track_lot: { type: 'bool', default: false },
  track_expiry: { type: 'bool', default: false },
  track_serial: { type: 'bool', default: false },
  active: { type: 'bool', default: true },
  notes: { type: 'text', max: 2000, default: '' },
};
const clientRow = async (db, id) => {
  const c = await first(db, `SELECT c.*, (SELECT COUNT(*) FROM products WHERE client_id = c.id) AS products FROM clients c WHERE c.id = ?`, id);
  if (!c) throw notFound('Az ügyfél nem található.');
  return bools(c, ['track_lot', 'track_expiry', 'track_serial', 'active']);
};

/* ------------------------------------------------------------ products */
const PRODUCT = {
  client_id: { type: 'id', required: true },
  sku: { type: 'str', required: true, max: 60 },
  name: { type: 'str', required: true, max: 200 },
  storage_mode: { type: 'enum', values: Object.keys(STORAGE_MODES), default: 'piece' },
  weight_g: { type: 'int', min: 1, max: 2000000, nullable: true },
  pallet_qty: { type: 'int', min: 1, max: 1000000, nullable: true },
  pickface_min: { type: 'int', min: 0, max: 1000000, nullable: true },
  pickface_refill: { type: 'int', min: 1, max: 1000000, nullable: true },
  alert_qty: { type: 'int', min: 1, max: 1000000, nullable: true },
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
function checkPickface(d) {
  if (d.pickface_min != null && d.pickface_refill != null && d.pickface_refill <= d.pickface_min) {
    throw badRequest('A feltöltési mennyiség legyen nagyobb a minimumnál.', { pickface_refill: 'Nagyobb legyen a minimumnál.' });
  }
}
// EAN-13 / EAN-8 / ITF-14 check digit (GS1).
export function gs1Valid(code) {
  if (!/^\d+$/.test(code)) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop();
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}
const LENGTH = { 'EAN-13': 13, 'EAN-8': 8, 'ITF-14': 14 };
export async function addBarcode(ctx, product, code, type) {
  const db = ctx.env.DB;
  code = normCode(code);
  if (!code) throw badRequest('Add meg a kódot.', { code: 'Kötelező.' });
  if (!BARCODE_TYPES.includes(type)) throw badRequest('Ismeretlen kódtípus.', { type: 'Válassz típust.' });
  if (LENGTH[type] && (code.length !== LENGTH[type] || !gs1Valid(code))) {
    throw badRequest(`Ez nem érvényes ${type} kód (hossz vagy ellenőrző számjegy).`, { code: 'Hibás kód.' });
  }
  const taken = await productByCode(db, product.client_id, code);
  if (taken) throw conflict(`Ez a kód már a(z) ${taken.sku} ${taken.name} cikké ennél az ügyfélnél.`, { code: 'Foglalt kód.' });
  const res = await run(db, 'INSERT INTO barcodes (client_id, product_id, code, type, created_by) VALUES (?, ?, ?, ?, ?)',
    product.client_id, product.id, code, type, ctx.user.id);
  await audit(ctx, { module: 'products', action: 'barcode', entity: 'product', entityId: product.id, summary: `Új kód: ${code} (${type}) → ${product.sku}` });
  return res.meta.last_row_id;
}

/* ------------------------------------------------------------ locations */
const LOCATION = {
  code: { type: 'str', required: true, max: 40 },
  zone: { type: 'str', max: 20, default: '' },
  kind: { type: 'enum', values: Object.keys(LOCATION_KINDS), required: true },
  product_id: { type: 'id', nullable: true },
  carrier: { type: 'str', max: 20, default: '' },
  seq: { type: 'int', min: 0, max: 1000000, default: 0 },
  active: { type: 'bool', default: true },
};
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
  active: { type: 'bool', default: true },
};

export function register(r) {
  /* ---------------- clients */
  r.get('/api/clients', async (ctx) => {
    const q = `%${(ctx.query.get('q') || '').trim()}%`;
    const rows = await all(ctx.env.DB, `SELECT c.*, (SELECT COUNT(*) FROM products WHERE client_id = c.id) AS products FROM clients c
      WHERE (c.code LIKE ? OR c.name LIKE ?) ORDER BY c.active DESC, c.name`, q, q);
    return { items: rows.map((c) => bools(c, ['track_lot', 'track_expiry', 'track_serial', 'active'])) };
  });
  r.get('/api/clients/:id', (ctx) => clientRow(ctx.env.DB, idOf(ctx, 'Az ügyfél')));
  r.post('/api/clients', async (ctx) => {
    const d = validate(await ctx.body(), CLIENT);
    d.code = d.code.toUpperCase();
    if (await first(ctx.env.DB, 'SELECT id FROM clients WHERE code = ?', d.code)) throw conflict('Ez az ügyfélkód már foglalt.', { code: 'Foglalt kód.' });
    const res = await run(ctx.env.DB, `INSERT INTO clients (code, name, email, phone, track_lot, track_expiry, track_serial, active, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, d.code, d.name, d.email, d.phone, d.track_lot ? 1 : 0, d.track_expiry ? 1 : 0, d.track_serial ? 1 : 0, d.active ? 1 : 0, d.notes);
    await audit(ctx, { module: 'clients', action: 'create', entity: 'client', entityId: res.meta.last_row_id, summary: `Új ügyfél: ${d.name}` });
    return clientRow(ctx.env.DB, res.meta.last_row_id);
  }, { roles: LEADS });
  r.patch('/api/clients/:id', async (ctx) => {
    const id = idOf(ctx, 'Az ügyfél');
    await clientRow(ctx.env.DB, id);
    const d = validate(await ctx.body(), CLIENT, { partial: true });
    if (d.code) {
      d.code = d.code.toUpperCase();
      if (await first(ctx.env.DB, 'SELECT id FROM clients WHERE code = ? AND id <> ?', d.code, id)) throw conflict('Ez az ügyfélkód már foglalt.', { code: 'Foglalt kód.' });
    }
    await update(ctx.env.DB, 'clients', id, d);
    await audit(ctx, { module: 'clients', action: 'edit', entity: 'client', entityId: id, summary: 'Ügyfél módosítva', details: d });
    return clientRow(ctx.env.DB, id);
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

  /* ---------------- the client's prices (Tarifák) */
  const tariffsOf = async (db, id) => ({
    values: Object.fromEntries((await all(db, 'SELECT key, value FROM client_tariffs WHERE client_id = ?', id)).map((t) => [t.key, t.value])),
    items: (await all(db, 'SELECT * FROM client_tariff_items WHERE client_id = ? ORDER BY active DESC, name', id)).map((t) => bools(t, ['active'])),
  });
  r.get('/api/clients/:id/tariffs', async (ctx) => {
    const id = idOf(ctx, 'Az ügyfél');
    await clientRow(ctx.env.DB, id);
    return tariffsOf(ctx.env.DB, id);
  }, { roles: LEADS });
  // { key: number | null, ... }: null (or empty) clears a price; unknown keys are refused.
  r.put('/api/clients/:id/tariffs', async (ctx) => {
    const db = ctx.env.DB;
    const id = idOf(ctx, 'Az ügyfél');
    const c = await clientRow(db, id);
    const body = await ctx.body();
    const fields = {};
    const statements = [];
    for (const [key, raw] of Object.entries(body || {})) {
      const t = TARIFFS.find((x) => x.key === key);
      if (!t) throw badRequest(`Ismeretlen tarifa: ${key}.`);
      if (raw === null || raw === '') { statements.push(stmt(db, 'DELETE FROM client_tariffs WHERE client_id = ? AND key = ?', id, key)); continue; }
      const v = Number(raw);
      if (!Number.isFinite(v) || v < 0 || v > (t.pct ? 100 : 1e9)) { fields[key] = t.pct ? '0 és 100 közötti szám.' : 'Nem negatív szám.'; continue; }
      statements.push(stmt(db, `INSERT INTO client_tariffs (client_id, key, value, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (client_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, id, key, v, nowIso()));
    }
    if (Object.keys(fields).length) throw badRequest('Ellenőrizd a megjelölt árakat.', fields);
    if (statements.length) await batch(db, statements);
    await audit(ctx, { module: 'clients', action: 'tariffs', entity: 'client', entityId: id, summary: `Tarifák módosítva: ${c.name}`, details: body });
    return tariffsOf(db, id);
  }, { roles: LEADS });
  const TARIFF_ITEM = {
    name: { type: 'str', required: true, max: 120 },
    unit: { type: 'str', max: 30 },
    price: { type: 'num', min: 0, max: 1e9, required: true },
    kind: { type: 'enum', values: Object.keys(TARIFF_ITEM_KINDS) },
    active: { type: 'bool' },
  };
  r.post('/api/clients/:id/tariff-items', async (ctx) => {
    const db = ctx.env.DB;
    const id = idOf(ctx, 'Az ügyfél');
    await clientRow(db, id);
    const d = validate(await ctx.body(), TARIFF_ITEM);
    await run(db, 'INSERT INTO client_tariff_items (client_id, name, unit, price, kind, active) VALUES (?, ?, ?, ?, ?, ?)',
      id, d.name, d.unit || 'db', d.price, d.kind || 'per_unit', d.active === false ? 0 : 1);
    await audit(ctx, { module: 'clients', action: 'tariffs', entity: 'client', entityId: id, summary: `Egyedi tarifatétel: ${d.name}` });
    return tariffsOf(db, id);
  }, { roles: LEADS });
  r.patch('/api/tariff-items/:id', async (ctx) => {
    const db = ctx.env.DB;
    const item = await first(db, 'SELECT * FROM client_tariff_items WHERE id = ?', idOf(ctx, 'A tétel'));
    if (!item) throw notFound('A tarifatétel nem található.');
    const d = validate(await ctx.body(), TARIFF_ITEM, { partial: true });
    await update(db, 'client_tariff_items', item.id, d);
    await audit(ctx, { module: 'clients', action: 'tariffs', entity: 'client', entityId: item.client_id, summary: `Egyedi tarifatétel módosítva: ${item.name}` });
    return tariffsOf(db, item.client_id);
  }, { roles: LEADS });
  r.delete('/api/tariff-items/:id', async (ctx) => {
    const db = ctx.env.DB;
    const item = await first(db, 'SELECT * FROM client_tariff_items WHERE id = ?', idOf(ctx, 'A tétel'));
    if (!item) throw notFound('A tarifatétel nem található.');
    await run(db, 'DELETE FROM client_tariff_items WHERE id = ?', item.id);
    await audit(ctx, { module: 'clients', action: 'tariffs', entity: 'client', entityId: item.client_id, summary: `Egyedi tarifatétel törölve: ${item.name}` });
    return tariffsOf(db, item.client_id);
  }, { roles: LEADS });

  /* ---------------- products */
  r.get('/api/products', async (ctx) => {
    const where = ['1 = 1'];
    const args = [];
    const client = Number(ctx.query.get('client_id'));
    if (client > 0) { where.push('p.client_id = ?'); args.push(client); }
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(p.sku LIKE ? OR p.name LIKE ? OR EXISTS (SELECT 1 FROM barcodes b WHERE b.product_id = p.id AND b.code LIKE ?))'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    const active = ctx.query.get('active');
    if (active === '1' || active === '0') { where.push('p.active = ?'); args.push(Number(active)); }
    if (ctx.query.get('no_weight') === '1') where.push('p.weight_g IS NULL');
    const rows = await all(ctx.env.DB, `${PRODUCT_SELECT} WHERE ${where.join(' AND ')} ORDER BY c.name, p.sku LIMIT 1000`, ...args);
    return { items: rows.map((p) => ({ ...p, active: !!p.active })) };
  });
  // Scan or search for the handheld: by code (client + code) or by name / article number.
  r.get('/api/products/find', async (ctx) => {
    const clientId = Number(ctx.query.get('client_id'));
    if (!clientId) throw badRequest('Előbb válassz ügyfelet.');
    const code = ctx.query.get('code');
    if (code) {
      const p = await productByCode(ctx.env.DB, clientId, code);
      return { items: p ? [{ id: p.id, sku: p.sku, name: p.name, photo_id: p.photo_id, storage_mode: p.storage_mode, weight_g: p.weight_g, codes: p.scanned_code }] : [] };
    }
    return { items: await searchProducts(ctx.env.DB, clientId, ctx.query.get('q') || '') };
  });
  r.get('/api/products/:id', (ctx) => productRow(ctx.env.DB, idOf(ctx, 'A cikk')));
  r.post('/api/products', async (ctx) => {
    const db = ctx.env.DB;
    const body = await ctx.body();
    const d = validate(body, PRODUCT);
    checkPickface(d);
    if (!(await first(db, 'SELECT id FROM clients WHERE id = ?', d.client_id))) throw badRequest('Ismeretlen ügyfél.', { client_id: 'Válassz ügyfelet.' });
    if (await first(db, 'SELECT id FROM products WHERE client_id = ? AND sku = ?', d.client_id, d.sku)) throw conflict('Ennél az ügyfélnél már van ilyen cikkszám.', { sku: 'Foglalt cikkszám.' });
    const res = await run(db, `INSERT INTO products (client_id, sku, name, storage_mode, weight_g, pallet_qty, pickface_min, pickface_refill, alert_qty, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, d.client_id, d.sku, d.name, d.storage_mode, d.weight_g, d.pallet_qty, d.pickface_min, d.pickface_refill, d.alert_qty ?? null, d.active ? 1 : 0);
    const product = { id: res.meta.last_row_id, client_id: d.client_id, sku: d.sku };
    if (body.barcode) await addBarcode(ctx, product, body.barcode, body.barcode_type || 'EAN-13');
    await audit(ctx, { module: 'products', action: 'create', entity: 'product', entityId: product.id, summary: `Új cikk: ${d.sku} ${d.name}` });
    return productRow(db, product.id);
  }, { roles: LEADS });
  r.patch('/api/products/:id', async (ctx) => {
    const db = ctx.env.DB;
    const id = idOf(ctx, 'A cikk');
    const p = await productRow(db, id);
    const d = validate(await ctx.body(), PRODUCT, { partial: true });
    delete d.client_id; // an article stays with its client
    checkPickface({ pickface_min: d.pickface_min !== undefined ? d.pickface_min : p.pickface_min, pickface_refill: d.pickface_refill !== undefined ? d.pickface_refill : p.pickface_refill });
    if (d.sku && await first(db, 'SELECT id FROM products WHERE client_id = ? AND sku = ? AND id <> ?', p.client_id, d.sku, id)) throw conflict('Ennél az ügyfélnél már van ilyen cikkszám.', { sku: 'Foglalt cikkszám.' });
    await update(db, 'products', id, d);
    await audit(ctx, { module: 'products', action: 'edit', entity: 'product', entityId: id, summary: `Cikk módosítva: ${p.sku}`, details: d });
    return productRow(db, id);
  }, { roles: LEADS });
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
    const p = await productRow(db, id);
    const { file } = await readUpload(ctx);
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw badRequest('JPEG, PNG vagy WebP képet tölts fel.');
    const docId = await storeFile(ctx, { clientId: p.client_id, kind: 'product_photo', filename: file.name || 'foto.jpg', contentType: file.type, body: await file.arrayBuffer() });
    await run(db, 'UPDATE products SET photo_id = ?, updated_at = ? WHERE id = ?', docId, nowIso(), id);
    return productRow(db, id);
  }, { roles: LEADS });
  r.post('/api/products/:id/barcodes', async (ctx) => {
    const p = await productRow(ctx.env.DB, idOf(ctx, 'A cikk'));
    const d = validate(await ctx.body(), { code: { type: 'str', required: true, max: 60 }, type: { type: 'enum', values: BARCODE_TYPES, default: 'EAN-13' } });
    await addBarcode(ctx, p, d.code, d.type);
    return productRow(ctx.env.DB, p.id);
  }, { roles: LEADS });
  r.delete('/api/barcodes/:id', async (ctx) => {
    const b = await first(ctx.env.DB, 'SELECT * FROM barcodes WHERE id = ?', idOf(ctx, 'A kód'));
    if (!b) throw notFound('A kód nem található.');
    await run(ctx.env.DB, 'DELETE FROM barcodes WHERE id = ?', b.id);
    await audit(ctx, { module: 'products', action: 'barcode', entity: 'product', entityId: b.product_id, summary: `Kód törölve: ${b.code}` });
    return productRow(ctx.env.DB, b.product_id);
  }, { roles: LEADS });

  /* ---------------- locations */
  r.get('/api/locations', async (ctx) => {
    const where = ['1 = 1'];
    const args = [];
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(l.code LIKE ? OR l.zone LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
    const kind = ctx.query.get('kind');
    if (kind && LOCATION_KINDS[kind]) { where.push('l.kind = ?'); args.push(kind); }
    const active = ctx.query.get('active');
    if (active === '1' || active === '0') { where.push('l.active = ?'); args.push(Number(active)); }
    const rows = await all(ctx.env.DB, `SELECT l.*, p.sku AS product_sku, p.name AS product_name,
        (SELECT COALESCE(SUM(qty), 0) FROM stock WHERE location_id = l.id) AS pieces,
        (SELECT COUNT(DISTINCT product_id) FROM stock WHERE location_id = l.id AND qty > 0) AS products
      FROM locations l LEFT JOIN products p ON p.id = l.product_id WHERE ${where.join(' AND ')} ORDER BY l.seq, l.code LIMIT 5000`, ...args);
    return { items: rows.map((l) => ({ ...l, active: !!l.active })) };
  });
  r.post('/api/locations', async (ctx) => {
    const db = ctx.env.DB;
    const d = validate(await ctx.body(), LOCATION);
    d.code = d.code.toUpperCase();
    await checkDedicated(db, d.kind, d.product_id);
    if (await first(db, 'SELECT id FROM locations WHERE code = ?', d.code)) throw conflict('Ez a helykód már foglalt.', { code: 'Foglalt kód.' });
    const res = await run(db, 'INSERT INTO locations (code, zone, kind, product_id, carrier, seq, active) VALUES (?, ?, ?, ?, ?, ?, ?)',
      d.code, d.zone, d.kind, d.product_id, d.carrier, d.seq, d.active ? 1 : 0);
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
      preview: { type: 'bool', default: false },
    });
    if (d.rack_to < d.rack_from || d.level_to < d.level_from) throw badRequest('A tartomány vége nem lehet kisebb az elejénél.');
    const codes = [];
    for (let rk = d.rack_from; rk <= d.rack_to; rk++) for (let lv = d.level_from; lv <= d.level_to; lv++) codes.push(`${d.prefix.toUpperCase()}-${String(rk).padStart(2, '0')}-${String(lv).padStart(2, '0')}`);
    if (codes.length > 2000) throw badRequest('Egyszerre legfeljebb 2000 hely vehető fel.');
    const existing = new Set((await all(db, `SELECT code FROM locations WHERE code IN (${codes.map(() => '?').join(', ')})`, ...codes)).map((x) => x.code));
    const fresh = codes.filter((c) => !existing.has(c));
    if (d.preview) return { codes: fresh, skipped: [...existing] };
    let seq = d.seq_start;
    for (const code of fresh) await run(db, 'INSERT INTO locations (code, zone, kind, seq) VALUES (?, ?, ?, ?)', code, d.zone || d.prefix.toUpperCase(), d.kind, seq++);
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
  r.get('/api/packaging', async (ctx) => ({
    items: (await all(ctx.env.DB, `SELECT p.*, (SELECT GROUP_CONCAT(l.code, ' ') FROM packaging_stock s JOIN locations l ON l.id = s.location_id WHERE s.packaging_id = p.id) AS locations,
      (SELECT COALESCE(SUM(qty), 0) FROM packaging_stock WHERE packaging_id = p.id) AS qty FROM packaging p ORDER BY p.active DESC, p.kind, p.name`))
      .map((p) => ({ ...p, active: !!p.active })),
  }));
  r.post('/api/packaging', async (ctx) => {
    const d = validate(await ctx.body(), PACKAGING);
    const res = await run(ctx.env.DB, 'INSERT INTO packaging (kind, name, size, weight_g, active) VALUES (?, ?, ?, ?, ?)', d.kind, d.name, d.size, d.weight_g, d.active ? 1 : 0);
    await audit(ctx, { module: 'packaging', action: 'create', entity: 'packaging', entityId: res.meta.last_row_id, summary: `Új csomagolóanyag: ${d.name}` });
    return first(ctx.env.DB, 'SELECT * FROM packaging WHERE id = ?', res.meta.last_row_id);
  }, { roles: LEADS });
  r.patch('/api/packaging/:id', async (ctx) => {
    const id = idOf(ctx, 'A csomagolóanyag');
    if (!(await first(ctx.env.DB, 'SELECT id FROM packaging WHERE id = ?', id))) throw notFound('A csomagolóanyag nem található.');
    const d = validate(await ctx.body(), PACKAGING, { partial: true });
    await update(ctx.env.DB, 'packaging', id, d);
    return first(ctx.env.DB, 'SELECT * FROM packaging WHERE id = ?', id);
  }, { roles: LEADS });
  // The packaging kept at a location (of kind packaging) and how many there are.
  r.put('/api/packaging/:id/stock', async (ctx) => {
    const db = ctx.env.DB;
    const id = idOf(ctx, 'A csomagolóanyag');
    const p = await first(db, 'SELECT * FROM packaging WHERE id = ?', id);
    if (!p) throw notFound('A csomagolóanyag nem található.');
    const d = validate(await ctx.body(), { location_id: { type: 'id', required: true }, qty: { type: 'int', min: 0, max: 10000000, required: true } });
    const l = await first(db, 'SELECT * FROM locations WHERE id = ?', d.location_id);
    if (!l || l.kind !== 'packaging') throw badRequest('Csomagolóanyag-helyet válassz.', { location_id: 'Csomagolóanyag típusú hely kell.' });
    const other = await first(db, 'SELECT packaging_id FROM packaging_stock WHERE location_id = ? AND packaging_id <> ?', d.location_id, id);
    if (other) throw conflict('Ezen a helyen más csomagolóanyag van.', { location_id: 'Foglalt hely.' });
    await run(db, 'INSERT INTO packaging_stock (location_id, packaging_id, qty) VALUES (?, ?, ?) ON CONFLICT (location_id) DO UPDATE SET qty = excluded.qty', d.location_id, id, d.qty);
    await audit(ctx, { module: 'packaging', action: 'stock', entity: 'packaging', entityId: id, summary: `${p.name}: ${l.code} = ${d.qty} db` });
    return { ok: true };
  }, { roles: LEADS });
}
