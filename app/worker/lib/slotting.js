// Location suggestions (docs/specifikacio.md 2. BT3, BT6, BT7; 6. ÁTT2): where a unit or pieces of an
// article should go. Used by putaway, replenishment and free transfer.

import { first } from './db.js';

// BT3: a full pallet (the article's full pallet quantity) to a pallet place; anything else (half
// pallet, box) to a shelf or a pallet place, the article's storage mode deciding which first.
// First a shelf where the same article already is, else an empty place. A pallet place holds one unit.
export async function suggestForUnit(db, unit, contents) {
  const main = contents[0];
  const full = unit.type === 'pallet' && contents.length === 1 && main.pallet_qty && main.qty >= main.pallet_qty;
  const kinds = full ? ['pallet'] : main.storage_mode === 'pallet' ? ['pallet', 'shelf'] : ['shelf', 'pallet'];
  if (kinds.includes('shelf')) {
    const same = await first(db, `SELECT l.id, l.code, l.kind FROM locations l WHERE l.kind = 'shelf' AND l.active = 1 AND l.product_id IS NULL
      AND EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.product_id = ? AND s.qty > 0) ORDER BY l.seq, l.code LIMIT 1`, main.product_id);
    if (same) return { ...same, reason: 'Itt már van ebből a cikkből (ha elfér).' };
  }
  for (const kind of kinds) {
    const free = await first(db, `SELECT l.id, l.code, l.kind FROM locations l WHERE l.kind = ? AND l.active = 1 AND l.product_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.qty > 0) ORDER BY l.seq, l.code LIMIT 1`, kind);
    if (free) return { ...free, reason: full ? 'Teli raklap: szabad raklaphely.' : 'Szabad hely.' };
  }
  return null;
}

// BT6 / BT7: the pick face dedicated to the article or where it already is; else an empty one.
// An article without EAN only goes where no other article is, and the place becomes its own.
export async function suggestForPieces(db, product) {
  // its own: dedicated to it, holding it (and nothing else), or the target of its open transfer task
  const own = await first(db, `SELECT l.id, l.code, l.kind, l.product_id FROM locations l WHERE l.kind = 'pickface' AND l.active = 1
    AND (l.product_id = ? OR (l.product_id IS NULL AND (EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.product_id = ? AND s.qty > 0)
        OR EXISTS (SELECT 1 FROM transfer_tasks t WHERE t.to_location_id = l.id AND t.product_id = ? AND t.status IN ('open', 'in_progress')))
      AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.product_id <> ? AND s.qty > 0)))
    ORDER BY l.product_id IS NULL, l.seq, l.code LIMIT 1`, product.id, product.id, product.id, product.id);
  if (own) return { ...own, reason: own.product_id ? 'A cikk saját kispolca.' : 'Itt már van ebből a cikkből.' };
  // an empty one, not promised to another article by an open transfer task
  const free = await first(db, `SELECT l.id, l.code, l.kind, l.product_id FROM locations l WHERE l.kind = 'pickface' AND l.active = 1 AND l.product_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.location_id = l.id AND s.qty > 0)
    AND NOT EXISTS (SELECT 1 FROM transfer_tasks t WHERE t.to_location_id = l.id AND t.status IN ('open', 'in_progress'))
    ORDER BY l.seq, l.code LIMIT 1`);
  return free ? { ...free, reason: product.has_barcode ? 'Üres kispolc.' : 'Üres kispolc: a cikk saját (dedikált) helye lesz.' } : null;
}
