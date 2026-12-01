-- The client's prices (Tarifák tab of the client's page): one value per tariff key (worker/lib/constants.js
-- TARIFFS: handling, inbound, storage by location kind, extras, discounts, VAT), and its own items
-- (a monthly fee or a price per unit) for anything else agreed with the client.
CREATE TABLE client_tariffs (
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value REAL NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (client_id, key)
);

CREATE TABLE client_tariff_items (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'db',
  price REAL NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'per_unit' CHECK (kind IN ('monthly', 'per_unit')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX client_tariff_items_client ON client_tariff_items(client_id);
