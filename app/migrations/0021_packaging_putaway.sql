-- Csomagolóanyag betárolása: the packaging bought from a supplier is stored with a BT of its own.
-- A partner is a client (the default) or a packaging supplier (csomagolóanyag-beszállító); the
-- suppliers stay off the client pickers (orders, receipts, billing). Their BT is made on the
-- desktop in one go: the packaging, how many, and the packaging location it goes to.
ALTER TABLE clients ADD COLUMN kind TEXT NOT NULL DEFAULT 'client' CHECK (kind IN ('client', 'packaging'));

-- putaways gets the source 'packaging' (no receipt or return behind it) and who made it. SQLite
-- cannot change a CHECK in place, so the table is rebuilt under its own name: its rows are copied
-- aside, it is dropped and made again, and the rows go back. putaway_items points at it by name;
-- the deferred check counts the items left without their document by the drop and takes them back
-- as the rows return, so nothing is missing when the migration commits.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE putaways_copy AS SELECT * FROM putaways;
DROP TABLE putaways;
CREATE TABLE putaways (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,                -- BT-2026-00001
  client_id INTEGER NOT NULL REFERENCES clients(id),
  source_type TEXT NOT NULL CHECK (source_type IN ('receipt', 'return', 'packaging')),
  source_id INTEGER NOT NULL,                 -- receipts.id or returns.id; 0 for packaging
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'stored')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  done_at TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);
INSERT INTO putaways (id, number, client_id, source_type, source_id, status, created_at, done_at)
  SELECT id, number, client_id, source_type, source_id, status, created_at, done_at FROM putaways_copy;
DROP TABLE putaways_copy;
CREATE INDEX putaways_source ON putaways(source_type, source_id);
CREATE INDEX putaways_status ON putaways(status, created_at);

-- the lines of a packaging BT: which packaging, how many, onto which packaging location
CREATE TABLE putaway_packaging (
  id INTEGER PRIMARY KEY,
  putaway_id INTEGER NOT NULL REFERENCES putaways(id) ON DELETE CASCADE,
  packaging_id INTEGER NOT NULL REFERENCES packaging(id),
  location_id INTEGER NOT NULL REFERENCES locations(id),
  qty INTEGER NOT NULL CHECK (qty > 0)
);
CREATE INDEX putaway_packaging_doc ON putaway_packaging(putaway_id);
