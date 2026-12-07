// The article master (cikktörzs) from outside: the client's CSV file (Törzsadatok > Cikkek, the
// portal's Cikkek page) and the client's webshop (the client page's button, and every hour by itself).
// Both go through here: checkArticles() reads the rows against the client's articles, saveArticles()
// adds the new ones, updates the known ones (by article number) and adds their new codes.
//
// A row: { line, sku, name, barcode, barcode_type, storage_mode, weight_g, pallet_qty, box_qty,
//   length_cm, width_cm, height_cm } (text, as in a CSV file, or numbers). Article number and name
//   are required; anything else may be empty.

import { all, batch, setClause, stmt } from './db.js';
import { BARCODE_TYPES, STORAGE_MODES } from './constants.js';
import { csvNumber, normalizeHeader } from './csv.js';
import { normCode } from './wms.js';
import { nowIso } from './time.js';

export const MAX_IMPORT_ROWS = 5000;

// EAN-13 / EAN-8 / ITF-14 check digit (GS1).
export function gs1Valid(code) {
  if (!/^\d+$/.test(code)) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop();
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}
const LENGTH = { 'EAN-13': 13, 'EAN-8': 8, 'ITF-14': 14 };
// Whether a code is right for its type: the GS1 types by length and check digit, the rest as they are.
export const codeValid = (code, type) => !LENGTH[type] || (code.length === LENGTH[type] && gs1Valid(code));
// A code's type from its length when the source does not say: 13 digits EAN-13, 8 EAN-8, 14 ITF-14.
export const codeType = (code) => ({ 13: 'EAN-13', 8: 'EAN-8', 14: 'ITF-14' }[/^\d+$/.test(code) ? code.length : 0] || 'egyéb');

const MODE_NAMES = Object.fromEntries(Object.entries(STORAGE_MODES).flatMap(([k, label]) =>
  [[k, k], [normalizeHeader(label), k]]).concat([['darab', 'piece'], ['raklapos', 'pallet'], ['dobozos', 'box']]));
const NUMBERS = {
  weight_g: { label: 'Súly', int: true, min: 1, max: 2000000 },
  pallet_qty: { label: 'Teli raklap', int: true, min: 1, max: 1000000 },
  box_qty: { label: 'Teli doboz', int: true, min: 1, max: 1000000 },
  length_cm: { label: 'Hossz', min: 0.1, max: 10000 },
  width_cm: { label: 'Szélesség', min: 0.1, max: 10000 },
  height_cm: { label: 'Magasság', min: 0.1, max: 10000 },
};
// the values a webshop gives that only fill an empty field of a known article (the warehouse's own
// measurements win)
const MEASURES = ['weight_g', 'length_cm', 'width_cm', 'height_cm'];

// One row to { values, barcode } or a list of problems.
function articleRow(rec) {
  const problems = [];
  const values = {};
  const sku = String(rec.sku ?? '').trim();
  const name = String(rec.name ?? '').trim();
  if (!sku) problems.push('Hiányzik a cikkszám.');
  else if (sku.length > 60) problems.push('A cikkszám legfeljebb 60 karakter lehet.');
  if (!name) problems.push('Hiányzik a megnevezés.');
  else if (name.length > 200) problems.push('A megnevezés legfeljebb 200 karakter lehet.');
  values.sku = sku;
  values.name = name;
  if (rec.storage_mode) {
    const mode = MODE_NAMES[normalizeHeader(rec.storage_mode)];
    if (mode) values.storage_mode = mode;
    else problems.push(`Ismeretlen tárolási mód: ${rec.storage_mode} (raklap, doboz vagy darabos).`);
  }
  for (const [key, n] of Object.entries(NUMBERS)) {
    if (rec[key] == null || rec[key] === '') continue;
    const v = typeof rec[key] === 'number' ? rec[key] : csvNumber(rec[key]);
    if (!Number.isFinite(v) || (n.int && !Number.isInteger(v)) || v < n.min || v > n.max) problems.push(`${n.label}: hibás szám (${rec[key]}).`);
    else values[key] = v;
  }
  let barcode = null;
  if (rec.barcode) {
    const code = normCode(String(rec.barcode));
    const type = rec.barcode_type ? BARCODE_TYPES.find((t) => t.toLowerCase() === String(rec.barcode_type).trim().toLowerCase()) : codeType(code);
    if (/e\+/i.test(code)) problems.push(`A vonalkód tudományos alakban van (${code}): Excelben formázd szövegként az oszlopot.`);
    else if (!type) problems.push(`Ismeretlen kódtípus: ${rec.barcode_type} (${BARCODE_TYPES.join(', ')}).`);
    else if (code.length > 60) problems.push('A vonalkód legfeljebb 60 karakter lehet.');
    else if (!codeValid(code, type)) problems.push(`Ez nem érvényes ${type} kód (hossz vagy ellenőrző számjegy): ${code}.`);
    else barcode = { code, type };
  }
  return problems.length ? { problems } : { values, barcode };
}

// The rows against the client's articles and codes: { rows: [{ id, values, barcode }], errors: [{ line, message }] }.
// A row with a known article number updates that article; a code another article has already is an error.
// where(line) names where a row came from in a message ("a fájl 12. sorában").
export async function checkArticles(db, clientId, records, { where = (line) => `a(z) ${line}. sorban` } = {}) {
  const known = new Map((await all(db, 'SELECT id, sku FROM products WHERE client_id = ?', clientId)).map((p) => [p.sku, p.id]));
  const codes = new Map((await all(db, `SELECT b.code, b.product_id, p.sku FROM barcodes b JOIN products p ON p.id = b.product_id
    WHERE b.client_id = ?`, clientId)).map((b) => [b.code, b]));
  const errors = [];
  const rows = [];
  const seenSku = new Map();
  const seenCode = new Map();
  for (const rec of records) {
    const r = articleRow(rec);
    const fail = (message) => errors.push({ line: rec.line, message });
    if (r.problems) { fail(r.problems.join(' ')); continue; }
    const { values, barcode } = r;
    if (seenSku.has(values.sku)) { fail(`A(z) ${values.sku} cikkszám már szerepel ${where(seenSku.get(values.sku))}.`); continue; }
    const id = known.get(values.sku) || null;
    if (barcode) {
      const taken = codes.get(barcode.code);
      if (taken && taken.product_id !== id) { fail(`A(z) ${barcode.code} kód már a(z) ${taken.sku} cikké.`); continue; }
      if (seenCode.has(barcode.code)) { fail(`A(z) ${barcode.code} kód már szerepel ${where(seenCode.get(barcode.code))}.`); continue; }
      seenCode.set(barcode.code, rec.line);
      if (taken) barcode.has = true; // already this article's
    }
    seenSku.set(values.sku, rec.line);
    rows.push({ id, values, barcode });
  }
  return { rows, errors };
}

// Saves checked rows: the new articles, then their ids by article number, then the new codes.
// fillOnly (the webshop): a known article gets its name, and its weight and size only where they are
// still empty; one with nothing new is left as it is (not counted). -> { created, updated, codes }
export async function saveArticles(db, clientId, rows, { userId = null, fillOnly = false } = {}) {
  const now = nowIso();
  const chunks = (list, n = 100) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
  let updated = 0;
  for (const part of chunks(rows)) {
    const results = await batch(db, part.map(({ id, values }) => {
      if (id && fillOnly) {
        const fill = MEASURES.filter((k) => values[k] != null);
        return stmt(db, `UPDATE products SET name = ?, ${fill.map((k) => `${k} = COALESCE(${k}, ?), `).join('')}updated_at = ?
          WHERE id = ? AND (name <> ?${fill.map((k) => ` OR ${k} IS NULL`).join('')})`,
        values.name, ...fill.map((k) => values[k]), now, id, values.name);
      }
      if (id) {
        const { sku, ...changes } = values;
        const set = setClause({ ...changes, updated_at: now });
        return stmt(db, `UPDATE products SET ${set.sql} WHERE id = ?`, ...set.args, id);
      }
      return stmt(db, `INSERT INTO products (client_id, sku, name, storage_mode, weight_g, pallet_qty, box_qty, length_cm, width_cm, height_cm, active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`, clientId, values.sku, values.name, values.storage_mode || 'piece', values.weight_g ?? null,
      values.pallet_qty ?? null, values.box_qty ?? null, values.length_cm ?? null, values.width_cm ?? null, values.height_cm ?? null);
    }));
    part.forEach((r, i) => { if (r.id && (!fillOnly || (results[i] && results[i].meta && results[i].meta.changes))) updated += 1; });
  }
  const newCodes = rows.filter((r) => r.barcode && !r.barcode.has);
  if (newCodes.length) {
    const ids = new Map((await all(db, 'SELECT id, sku FROM products WHERE client_id = ?', clientId)).map((p) => [p.sku, p.id]));
    for (const part of chunks(newCodes)) {
      await batch(db, part.map((r) => stmt(db, 'INSERT INTO barcodes (client_id, product_id, code, type, created_by) VALUES (?, ?, ?, ?, ?)',
        clientId, ids.get(r.values.sku), r.barcode.code, r.barcode.type, userId)));
    }
  }
  return { created: rows.filter((r) => !r.id).length, updated, codes: newCodes.length };
}
