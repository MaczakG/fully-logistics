-- Túlsúlyos csomag: ha a csomag a futár súlyhatára fölött van, Teendő nyílik azoknak, akiknek
-- megvan a „Csomagolás: Túlsúlyos csomag jóváhagyása” joga; futárcímke (a csomag feladása a
-- futárnak) csak az ő jóváhagyásuk után készül. A jóváhagyás a csomagon marad: ki és mikor.
ALTER TABLE packages ADD COLUMN weight_approved_by INTEGER REFERENCES users(id);
ALTER TABLE packages ADD COLUMN weight_approved_at TEXT;
-- the right (lib/perm.js): the desktop roles that close to-dos and see packing (the handheld level
-- has no to-dos); the others in Jogosultságok
UPDATE roles SET permissions = json_set(permissions, '$."packing.overweight"', json('true'))
  WHERE base = 'shift_lead' AND json_extract(permissions, '$."todos.close"') = 1 AND json_extract(permissions, '$."packing.view"') = 1;
