// Uploads the sample product photos (tools/sample-photos/<SKU>.jpg) to the articles with those
// article numbers on an instance, as a shift lead or administrator:
//
//   WMS_EMAIL=... WMS_PASSWORD=... node tools/product-photos.mjs https://wms.example
//
// The photos and their authors and licenses: tools/sample-photos/CREDITS.md.

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'sample-photos');
const BASE = (process.argv[2] || '').replace(/\/+$/, '');

let cookie = '';
async function call(method, path, { json, form } = {}) {
  const headers = { 'x-requested-with': 'fl-app', ...(cookie ? { cookie } : {}), ...(json ? { 'content-type': 'application/json' } : {}) };
  const res = await fetch(BASE + path, { method, headers, body: form || (json ? JSON.stringify(json) : undefined) });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data.error ? data.error.message : ''}`);
  return data;
}

// Gives every article with this article number its photo; returns how many got it.
export async function uploadPhotos(api, dir = DIR) {
  let n = 0;
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.jpg'))) {
    const sku = file.replace(/\.jpg$/, '');
    const { items } = await api('GET', `/api/products?q=${encodeURIComponent(sku)}`);
    for (const p of items.filter((x) => x.sku === sku)) {
      const form = new FormData();
      form.append('file', new Blob([readFileSync(join(dir, file))], { type: 'image/jpeg' }), file);
      await api('POST', `/api/products/${p.id}/photo`, { form });
      n++;
    }
  }
  return n;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { WMS_EMAIL: email, WMS_PASSWORD: password } = process.env;
  if (!BASE || !email || !password) {
    console.error('Usage: WMS_EMAIL=... WMS_PASSWORD=... node tools/product-photos.mjs <base url>');
    process.exit(1);
  }
  await call('POST', '/api/auth/login', { json: { email, password } });
  console.log(`${await uploadPhotos(call)} cikk kapott fotót.`);
}
