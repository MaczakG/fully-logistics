-- Helytípusok: the types of storage places by size or build (Polc M, EUR raklaphely, ...), each of
-- one location kind. A location may have a type; the storage fee is priced per type (client_prices
-- item 'storage_type:<id>'), a location without a type keeps the price of its kind.
CREATE TABLE location_types (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pallet', 'shelf', 'pickface', 'quarantine')),
  size TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

ALTER TABLE locations ADD COLUMN type_id INTEGER REFERENCES location_types(id);

-- the nightly snapshot keeps the type a location had that night
ALTER TABLE storage_snapshots ADD COLUMN type_id INTEGER;
