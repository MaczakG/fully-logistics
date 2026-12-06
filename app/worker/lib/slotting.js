// Location suggestions (docs/specifikacio.md 2. BT3, BT6, BT7; 6. ÁTT2): where a unit or pieces of an
// article should go. Used by putaway, replenishment and free transfer.

import { all, first } from './db.js';
import { fitCheck } from './fit.js';

// The first candidate place where the goods fit (or whose fit is not known), with the fit's word.
async function firstFitting(db, places, items, reason) {
  for (const l of places) {
    const fit = await fitCheck(db, l.id, items);
    if (fit.ok !== false) return { ...l, reason: fit.ok ? `${typeof reason === 'function' ? reason(l) : reason} ${fit.reason}` : typeof reason === 'function' ? reason(l) : reason, fit };
  }
  return null;
}

// BT3: a full pallet (the article's full pallet quantity) to a pallet place; anything else (half
// pallet, box) to a shelf or a pallet place, the article's storage mode deciding which first.
// First a shelf where the same article already is and it fits, else an empty place where it fits
// (the size check: lib/fit.js). A pallet place holds one unit.
export async function suggestForUnit(db, unit, contents) {
  const main = contents[0];
  const items = contents.map((c) => ({ product_id: c.product_id, qty: c.qty }));
  const full = unit.type === 'pallet' && contents.length === 1 && main.pallet_qty && main.qty >= main.pallet_qty;
  const kinds = full ? ['pallet'] : main.storage_mode === 'pallet' ? ['pallet', 'shelf'] : ['shelf', 'pallet'];
  if (kinds.includes('shelf')) {
    const same = await all(db, `SELECT l.id, l.code, l.kind FROM locations l WHERE l.kind = 'shelf' AND l.active = 1 AND l.product_id IS NULL
      AND EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.product_id = ? AND s.qty > 0)
      AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.qty > 0 AND s.client_id <> ?) ORDER BY l.seq, l.code LIMIT 30`, main.product_id, unit.client_id);
    const hit = await firstFitting(db, same, items, 'Itt már van ebből a cikkből.');
    if (hit) return hit;
  }
  for (const kind of kinds) {
    const free = await all(db, `SELECT l.id, l.code, l.kind FROM locations l WHERE l.kind = ? AND l.active = 1 AND l.product_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.qty > 0) ORDER BY l.seq, l.code LIMIT 200`, kind);
    const hit = await firstFitting(db, free, items, full ? 'Teli raklap: szabad raklaphely.' : 'Szabad hely.');
    if (hit) return hit;
  }
  return null;
}

// BT6 / BT7: the pick face dedicated to the article or where it already is; else an empty one.
// An article without EAN only goes where no other article is, and the place becomes its own.
// qty: the pieces to put there; a place where they do not fit is passed over (an article without EAN
// keeps its own pick face: the size is checked when it is scanned).
export async function suggestForPieces(db, product, qty = 0) {
  const items = [{ product_id: product.id, qty }];
  // its own: dedicated to it, holding it (and nothing else), or the target of its open transfer task
  const own = await first(db, `SELECT l.id, l.code, l.kind, l.product_id FROM locations l WHERE l.kind = 'pickface' AND l.active = 1
    AND (l.product_id = ? OR (l.product_id IS NULL AND (EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.product_id = ? AND s.qty > 0)
        OR EXISTS (SELECT 1 FROM transfer_tasks t WHERE t.to_location_id = l.id AND t.product_id = ? AND t.status IN ('open', 'in_progress')))
      AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.product_id <> ? AND s.qty > 0)))
    ORDER BY l.product_id IS NULL, l.seq, l.code LIMIT 1`, product.id, product.id, product.id, product.id);
  if (own) {
    const fit = qty ? await fitCheck(db, own.id, items) : { ok: null };
    const reason = own.product_id ? 'A cikk saját kispolca.' : 'Itt már van ebből a cikkből.';
    if (fit.ok !== false || !product.has_barcode) return { ...own, reason: fit.reason ? `${reason} ${fit.reason}` : reason, fit };
  }
  // an empty one where it fits, not promised to another article by an open transfer task
  const free = await all(db, `SELECT l.id, l.code, l.kind, l.product_id FROM locations l WHERE l.kind = 'pickface' AND l.active = 1 AND l.product_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.qty > 0)
    AND NOT EXISTS (SELECT 1 FROM transfer_tasks t WHERE t.to_location_id = l.id AND t.status IN ('open', 'in_progress'))
    ORDER BY l.seq, l.code LIMIT 200`);
  return firstFitting(db, free, items, product.has_barcode ? 'Üres kispolc.' : 'Üres kispolc: a cikk saját (dedikált) helye lesz.');
}
