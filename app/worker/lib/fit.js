// Befér-e (docs/specifikacio.md 2., BT3-BT4 és BT7-BT8): whether goods fit on a storage place.
//   - one piece of each article fits inside the place by any orientation (its sides against the
//     place's, longest to longest);
//   - what is on the place plus what comes stays within the place's volume (pieces × the volume of
//     one piece; a box or pallet is the sum of its pieces).
// Sizes: the article's piece (length × width × height cm), the inside of the place's location type
// (width × depth × height cm). Where they are not known the check is left out (ok: null).

import { all, first } from './db.js';

const sides = (a, b, c) => [Number(a), Number(b), Number(c)];
const known = (xs) => xs.every((x) => Number.isFinite(x) && x > 0);
const litres = (xs) => (xs[0] * xs[1] * xs[2]) / 1000;
const round1 = (x) => Math.round(x * 10) / 10;
const fmt = (x) => String(round1(x)).replace('.', ',');
const sizeText = (xs) => `${xs.map(fmt).join(' × ')} cm`;

// The inside of a location: its type's size. -> [w, d, h] or null
export async function placeSize(db, locationId) {
  const t = await first(db, `SELECT t.width_cm, t.depth_cm, t.height_cm FROM locations l JOIN location_types t ON t.id = l.type_id WHERE l.id = ?`, locationId);
  const xs = t ? sides(t.width_cm, t.depth_cm, t.height_cm) : null;
  return xs && known(xs) ? xs : null;
}

// items: [{ product_id, qty }] coming to the location.
// -> { ok: true | false | null, reason, used_l, add_l, capacity_l }
export async function fitCheck(db, locationId, items) {
  const place = await placeSize(db, locationId);
  if (!place) return { ok: null, reason: '' };
  const capacity = litres(place);
  const there = await all(db, `SELECT s.product_id, SUM(s.qty) AS qty, p.length_cm, p.width_cm, p.height_cm FROM stock s
    JOIN products p ON p.id = s.product_id WHERE s.location_id = ? AND s.qty > 0 GROUP BY s.product_id`, locationId);
  let used = 0;
  for (const s of there) {
    const xs = sides(s.length_cm, s.width_cm, s.height_cm);
    if (known(xs)) used += litres(xs) * s.qty;
  }
  let add = 0;
  let checked = false;
  const byPlace = [...place].sort((a, b) => b - a);
  for (const it of items) {
    const p = await first(db, 'SELECT sku, length_cm, width_cm, height_cm FROM products WHERE id = ?', it.product_id);
    const xs = p ? sides(p.length_cm, p.width_cm, p.height_cm) : null;
    if (!xs || !known(xs)) continue;
    checked = true;
    const byPiece = [...xs].sort((a, b) => b - a);
    if (byPiece.some((x, i) => x > byPlace[i])) {
      return { ok: false, reason: `${p.sku} egy darabja (${sizeText(xs)}) nem fér be a helyre (${sizeText(place)}).`, used_l: round1(used), add_l: null, capacity_l: round1(capacity) };
    }
    add += litres(xs) * it.qty;
  }
  if (!checked) return { ok: null, reason: '' };
  const out = { used_l: round1(used), add_l: round1(add), capacity_l: round1(capacity) };
  if (used + add > capacity + 1e-9) {
    return { ok: false, reason: `Nem fér be: a helyen már ${fmt(used)} l van, az új áru ${fmt(add)} l, a hely ${fmt(capacity)} l.`, ...out };
  }
  return { ok: true, reason: `Befér: ${fmt(used + add)} l a ${fmt(capacity)} l-ből.`, ...out };
}
