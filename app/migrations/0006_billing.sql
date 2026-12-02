-- Számlázás (docs/specifikacio.md 12.): the client's price table, the fee ledger filled by the scans,
-- the nightly storage snapshot, the monthly statement and the invoice in Billingo.

-- Díjtábla: the net unit price of a fee item for a client from a day on; on a given day the latest
-- price whose valid_from is not after it applies. item: worker/lib/constants.js FEE_ITEMS.
CREATE TABLE client_prices (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  item TEXT NOT NULL,
  price REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'HUF',
  valid_from TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (client_id, item, valid_from)
);

-- The flat tariffs of 0004 give way to the price table. A database already in use keeps the prices
-- whose meaning did not change, valid from the start; the others (storage per month, the 2nd and
-- 3rd item, discounts, VAT, own items) have no counterpart and are set again in the Díjtábla.
INSERT OR IGNORE INTO client_prices (client_id, item, price, currency, valid_from)
  SELECT client_id, CASE key WHEN 'return_unit' THEN 'return_package' WHEN 'hourly_work' THEN 'custom_work' ELSE key END, value, 'HUF', '2000-01-01'
  FROM client_tariffs WHERE key IN ('order_base', 'inbound_pallet', 'inbound_box', 'inbound_piece', 'return_unit', 'hourly_work') AND value > 0;
DROP TABLE IF EXISTS client_tariff_items;
DROP TABLE IF EXISTS client_tariffs;

-- Díjtétel-napló: every billable event, made by the step it comes from (auto_key: once only), or by
-- hand (custom work, extra inventory, correction). day: the Budapest date it belongs to.
-- unit_price: set when the price is not the client's (packaging at list price, a correction's amount).
CREATE TABLE billing_entries (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  item TEXT NOT NULL,
  qty REAL NOT NULL,
  day TEXT NOT NULL,
  step TEXT NOT NULL DEFAULT '',
  ref_type TEXT NOT NULL DEFAULT '',
  ref_id INTEGER,
  ref_number TEXT NOT NULL DEFAULT '',
  unit_price REAL,
  note TEXT NOT NULL DEFAULT '',
  manual INTEGER NOT NULL DEFAULT 0,
  auto_key TEXT UNIQUE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX billing_entries_client_day ON billing_entries(client_id, day);

-- Éjjeli pillanatkép (00:00): the storage locations holding a client's goods, by location kind.
CREATE TABLE storage_snapshots (
  day TEXT NOT NULL,
  location_id INTEGER NOT NULL REFERENCES locations(id),
  client_id INTEGER NOT NULL REFERENCES clients(id),
  kind TEXT NOT NULL,
  PRIMARY KEY (day, location_id, client_id)
);
CREATE TABLE snapshot_runs (
  day TEXT PRIMARY KEY,
  locations INTEGER NOT NULL,
  taken_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Havi zárás: a client's month, approved by the administrator (its lines frozen), then invoiced.
CREATE TABLE statements (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  period TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'invoiced')),
  currency TEXT NOT NULL DEFAULT 'HUF',
  net REAL NOT NULL DEFAULT 0,
  lines TEXT NOT NULL DEFAULT '[]',
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at TEXT,
  invoice_number TEXT,
  invoice_external_id TEXT,
  invoice_document_id INTEGER REFERENCES documents(id),
  invoice_error TEXT,
  invoice_attempted INTEGER NOT NULL DEFAULT 0,
  invoiced_at TEXT,
  UNIQUE (client_id, period)
);

-- The client's billing data for the invoice (empty: its name and the warehouse e-mail).
ALTER TABLE clients ADD COLUMN billing_name TEXT NOT NULL DEFAULT '';
ALTER TABLE clients ADD COLUMN tax_number TEXT NOT NULL DEFAULT '';
ALTER TABLE clients ADD COLUMN eu_vat_number TEXT NOT NULL DEFAULT '';
ALTER TABLE clients ADD COLUMN country TEXT NOT NULL DEFAULT 'HU';
ALTER TABLE clients ADD COLUMN zip TEXT NOT NULL DEFAULT '';
ALTER TABLE clients ADD COLUMN city TEXT NOT NULL DEFAULT '';
ALTER TABLE clients ADD COLUMN address TEXT NOT NULL DEFAULT '';
ALTER TABLE clients ADD COLUMN billing_email TEXT NOT NULL DEFAULT '';

-- Csomagolóanyag listaáron (CS5): the net list price of a packaging piece.
ALTER TABLE packaging ADD COLUMN list_price REAL NOT NULL DEFAULT 0;

-- A futár valós költsége (CS6, internal): what a parcel costs us, for the margin.
ALTER TABLE packages ADD COLUMN courier_cost REAL;

-- A database already in use: the fees of the events before the ledger, the way the steps make them
-- now (auto_key: once only). Storage has no history of snapshots: it starts with the next night.
INSERT OR IGNORE INTO billing_entries (client_id, item, qty, day, step, ref_type, ref_id, ref_number, auto_key)
  SELECT r.client_id, 'inbound_' || l.unit_type, l.qty, substr(r.closed_at, 1, 10), 'ÁT4', 'receipt', r.id, r.number, 'inbound:' || l.id
  FROM receipt_lines l JOIN receipts r ON r.id = l.receipt_id WHERE r.status = 'closed' AND l.status <> 'pending';
INSERT OR IGNORE INTO billing_entries (client_id, item, qty, day, step, ref_type, ref_id, ref_number, auto_key)
  SELECT o.client_id, 'extra_piece', SUM(l.packed_qty) - 1, substr(COALESCE(o.shipped_at, o.updated_at), 1, 10), 'CS2', 'order', o.id, o.number, 'extra:' || o.id
  FROM orders o JOIN order_lines l ON l.order_id = o.id WHERE o.status IN ('packed', 'shipped') GROUP BY o.id HAVING SUM(l.packed_qty) > 1;
INSERT OR IGNORE INTO billing_entries (client_id, item, qty, day, step, ref_type, ref_id, ref_number, unit_price, note, auto_key)
  SELECT o.client_id, 'packaging', 1, substr(COALESCE(o.shipped_at, o.updated_at), 1, 10), 'CS5', 'order', o.id, o.number, p.list_price, p.name, 'packaging:' || pk.id || ':' || p.id
  FROM packages pk JOIN orders o ON o.id = pk.order_id JOIN packaging p ON p.id = pk.packaging_id OR p.id = pk.filler_id
  WHERE o.status IN ('packed', 'shipped');
INSERT OR IGNORE INTO billing_entries (client_id, item, qty, day, step, ref_type, ref_id, ref_number, auto_key)
  SELECT client_id, 'order_base', 1, substr(shipped_at, 1, 10), 'CS8', 'order', id, number, 'order:' || id FROM orders WHERE status = 'shipped';
INSERT OR IGNORE INTO billing_entries (client_id, item, qty, day, step, ref_type, ref_id, ref_number, auto_key)
  SELECT client_id, 'return_package', 1, substr(created_at, 1, 10), 'VR1', 'return', id, number, 'return:' || id FROM returns WHERE client_id IS NOT NULL;
INSERT OR IGNORE INTO billing_entries (client_id, item, qty, day, step, ref_type, ref_id, ref_number, auto_key)
  SELECT r.client_id, 'return_line', 1, substr(l.created_at, 1, 10), 'VR4', 'return', r.id, r.number, 'rline:' || l.id
  FROM return_lines l JOIN returns r ON r.id = l.return_id WHERE r.client_id IS NOT NULL;
INSERT OR IGNORE INTO billing_entries (client_id, item, qty, day, step, ref_type, ref_id, ref_number, note, auto_key)
  SELECT r.client_id, 'return_decision', 1, substr(l.executed_at, 1, 10), 'VR7', 'return', r.id, r.number, l.decision, 'decision:' || l.id
  FROM return_lines l JOIN returns r ON r.id = l.return_id WHERE l.executed_at IS NOT NULL AND r.client_id IS NOT NULL;
