-- Átvétel és betárolás egységenként (docs/specifikacio.md 1. ÁT4/ÁT6, 2. BT2): the pieces of a full
-- box, the delivery note's pieces, the one broken unit found at receiving, and broken units.

-- Cikktörzs: pieces in a full box (a full pallet is pallet_qty).
ALTER TABLE products ADD COLUMN box_qty INTEGER;

-- ÁT4: the delivery note's pieces of the article (the same on every line of the article in a
-- receipt); ÁT6: the broken unit chosen and confirmed by the operator: its number in the line
-- (1..qty) and its pieces.
ALTER TABLE receipt_lines ADD COLUMN note_qty INTEGER;
ALTER TABLE receipt_lines ADD COLUMN broken_no INTEGER;
ALTER TABLE receipt_lines ADD COLUMN broken_qty INTEGER;

-- BT2: a unit's number among its item's units (3 of 20), and BONTOTT: fewer pieces than a full one.
ALTER TABLE units ADD COLUMN seq INTEGER;
ALTER TABLE units ADD COLUMN broken INTEGER NOT NULL DEFAULT 0;
