-- Csomagolóanyag fogyó készlete: ha egy csomagolóanyag teljes készlete a minimum (alert_qty) alá
-- esik, Teendő nyílik („Rendelni kell”) azoknak, akiknek megvan a „Csomagolóanyagok: Fogyó
-- készlet teendő (rendelés)” joga; a készlet feltöltésével magától lezárul. Üresen nincs jelzés.
ALTER TABLE packaging ADD COLUMN alert_qty INTEGER;
-- the right (lib/perm.js): the roles that already edit the packaging and its stock
UPDATE roles SET permissions = json_set(permissions, '$."packaging.order"', json('true'))
  WHERE json_extract(permissions, '$."packaging.edit"') = 1;
