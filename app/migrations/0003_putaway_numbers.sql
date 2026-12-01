-- Betárolás documents get their own number (BT-2026-00001), like every other document (bizonylat)
-- that moves stock: ÁT, BT, R, K, FA, VR, ÁTT. The ones already there are numbered in order, per
-- year, and the running number goes on from there.
ALTER TABLE putaway_items ADD COLUMN number TEXT;

UPDATE putaway_items SET number = 'BT-' || strftime('%Y', created_at) || '-' || printf('%05d', (
  SELECT COUNT(*) FROM putaway_items p2
  WHERE strftime('%Y', p2.created_at) = strftime('%Y', putaway_items.created_at) AND p2.id <= putaway_items.id));

INSERT INTO sequences (prefix, year, value)
  SELECT 'BT', CAST(strftime('%Y', created_at) AS INTEGER), COUNT(*) FROM putaway_items WHERE 1 GROUP BY 2
  ON CONFLICT (prefix, year) DO UPDATE SET value = MAX(value, excluded.value);

CREATE UNIQUE INDEX putaway_items_number ON putaway_items(number);

-- A labelled unit's putaway movement belongs to the Betárolás of each of its contents (it named the
-- unit before): point the old ones at the item where the stock row still tells which one it was.
UPDATE movements SET ref_type = 'putaway_item', ref_id = (
  SELECT s.putaway_item_id FROM stock s
  WHERE s.unit_id = movements.ref_id AND s.product_id = movements.product_id AND s.lot = movements.lot AND s.putaway_item_id IS NOT NULL
  ORDER BY s.id LIMIT 1)
WHERE reason = 'putaway' AND ref_type = 'unit' AND EXISTS (
  SELECT 1 FROM stock s
  WHERE s.unit_id = movements.ref_id AND s.product_id = movements.product_id AND s.lot = movements.lot AND s.putaway_item_id IS NOT NULL);
