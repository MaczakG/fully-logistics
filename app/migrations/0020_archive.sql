-- Archiválás: a receipt (ÁT) or return (VR) left without items (started by mistake, the truck never
-- unloaded) cannot be closed, so it stayed on the open lists. It can be archived: it is closed
-- (status 'closed'), off the open lists, and kept with its number among the closed ones (Archivált).
ALTER TABLE receipts ADD COLUMN archived_at TEXT;
ALTER TABLE receipts ADD COLUMN archived_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE returns ADD COLUMN archived_at TEXT;
ALTER TABLE returns ADD COLUMN archived_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
-- the right (lib/perm.js): the roles that may close a receipt, or close a return without an order
UPDATE roles SET permissions = json_set(permissions, '$."receipts.archive"', json('true'))
  WHERE json_extract(permissions, '$."receipts.approve"') = 1;
UPDATE roles SET permissions = json_set(permissions, '$."returns.archive"', json('true'))
  WHERE json_extract(permissions, '$."returns.link"') = 1;
