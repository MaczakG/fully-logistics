-- Jogosultság mátrix: roles of one's own, built on the four built-in ones (lib/perm.js).
--   base: the built-in role it is built on (its face and the most it can reach); the built-in
--         roles have their own key here
--   permissions: {"area.action": true|false}; a built-in role: what is switched off from its
--         defaults; one of one's own: what it may do
ALTER TABLE roles ADD COLUMN base TEXT NOT NULL DEFAULT '';
ALTER TABLE roles ADD COLUMN permissions TEXT NOT NULL DEFAULT '{}';
ALTER TABLE roles ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE roles ADD COLUMN created_at TEXT;
ALTER TABLE roles ADD COLUMN updated_at TEXT;
UPDATE roles SET base = key;
