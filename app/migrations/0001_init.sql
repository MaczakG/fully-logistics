-- Fully Logistics WMS, rebuilt to docs/specifikacio.md (step codes ÁT, BT, VR, MR, KS, CS, ÁTT, SZ).
-- Conventions: INTEGER PRIMARY KEY ids, timestamps ISO 8601 UTC text ("2026-11-30T08:30:00.000Z"),
-- calendar dates "YYYY-MM-DD" (Europe/Budapest), quantities INTEGER pieces, weights INTEGER grams.

-- ------------------------------------------------------------------ users, sessions, settings

-- admin | shift_lead (műszakvezető) | operator (raktáros) | client (ügyfélportál)
CREATE TABLE roles (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL
);

CREATE TABLE clients (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',          -- notifications (ÁT9, VR8)
  phone TEXT NOT NULL DEFAULT '',
  track_lot INTEGER NOT NULL DEFAULT 0,    -- LOT asked at receiving
  track_expiry INTEGER NOT NULL DEFAULT 0, -- expiry asked at receiving, FEFO reservation
  track_serial INTEGER NOT NULL DEFAULT 0, -- serial number asked at receiving
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  role_id INTEGER NOT NULL REFERENCES roles(id),
  client_id INTEGER REFERENCES clients(id) ON DELETE CASCADE, -- client portal users only
  free_transfer INTEGER NOT NULL DEFAULT 0,                   -- "Szabad áttárolás" right (SZ1)
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX users_client ON users(client_id);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT ''
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL                      -- JSON
);

-- Running numbers per prefix and year: AT-2026-00001, JK-2026-0001, R-2026-000001 ...
CREATE TABLE sequences (
  prefix TEXT NOT NULL,
  year INTEGER NOT NULL,
  value INTEGER NOT NULL,
  PRIMARY KEY (prefix, year)
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor TEXT NOT NULL DEFAULT '',
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  details TEXT
);
CREATE INDEX audit_at ON audit_log(at);
CREATE INDEX audit_entity ON audit_log(entity, entity_id);

-- Files in the bucket: photos, signatures, protocol PDFs, labels.
CREATE TABLE documents (
  id INTEGER PRIMARY KEY,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'other',      -- photo | product_photo | signature | protocol | label | handover | other
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL DEFAULT 0,
  r2_key TEXT NOT NULL UNIQUE,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  uploaded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Photos and other files attached to a record: entity = receipt_line | receipt_issue | return | return_line | todo ...
CREATE TABLE attachments (
  id INTEGER PRIMARY KEY,
  entity TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX attachments_entity ON attachments(entity, entity_id);

-- ------------------------------------------------------------------ master data

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  photo_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  storage_mode TEXT NOT NULL DEFAULT 'piece' CHECK (storage_mode IN ('pallet', 'box', 'piece')),
  weight_g INTEGER,                        -- per piece; NULL: weigh before putaway (BT1)
  pallet_qty INTEGER,                      -- pieces on a full pallet (BT3)
  pickface_min INTEGER,                    -- replenish the pick face below this (ÁTT1)
  pickface_refill INTEGER,                 -- replenish up to this
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (client_id, sku)
);

-- Codes of a product: client + code is unique (the same EAN can belong to two clients).
CREATE TABLE barcodes (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'EAN-13' CHECK (type IN ('EAN-13', 'EAN-8', 'ITF-14', 'egyéb')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (client_id, code)
);
CREATE INDEX barcodes_product ON barcodes(product_id);
CREATE INDEX barcodes_code ON barcodes(code);

-- kind: pallet (raklaphely) | shelf (polc) | pickface (kispolc) | quarantine | putaway (betárolásra váró zóna)
--       | packing (csomagoló) | dispatch (kiadóhely, carrier) | packaging (csomagolóanyag) | tote (rekesz)
CREATE TABLE locations (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  zone TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('pallet', 'shelf', 'pickface', 'quarantine', 'putaway', 'packing', 'dispatch', 'packaging', 'tote')),
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL, -- dedicated pick face of a product without EAN
  carrier TEXT NOT NULL DEFAULT '',         -- dispatch locations: the courier
  seq INTEGER NOT NULL DEFAULT 0,           -- walking order (KS1)
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX locations_kind ON locations(kind, zone);

-- Boxes, envelopes, filler: each kept at a location of kind packaging (CS5).
CREATE TABLE packaging (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('box', 'envelope', 'filler')),
  name TEXT NOT NULL,
  size TEXT NOT NULL DEFAULT '',
  weight_g INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE packaging_stock (
  location_id INTEGER PRIMARY KEY REFERENCES locations(id),
  packaging_id INTEGER NOT NULL REFERENCES packaging(id),
  qty INTEGER NOT NULL DEFAULT 0
);

-- ------------------------------------------------------------------ stock

-- Handling units: a labelled pallet or box (E-000123); its content is the stock rows with its unit_id.
CREATE TABLE units (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('pallet', 'box')),
  client_id INTEGER NOT NULL REFERENCES clients(id),
  location_id INTEGER REFERENCES locations(id),
  receipt_line_id INTEGER,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- status: putaway (betárolásra vár: in a labelled unit on the putaway zone, BT2-BT3) | available (elérhető)
-- | to_quarantine (karanténba áthelyezendő: the location is assigned, the move not confirmed yet) | quarantine.
-- Received goods not yet in a unit or on a pick face are putaway_items only, not stock.
CREATE TABLE stock (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  location_id INTEGER NOT NULL REFERENCES locations(id),
  unit_id INTEGER REFERENCES units(id),
  lot TEXT NOT NULL DEFAULT '',
  expiry TEXT NOT NULL DEFAULT '',
  serial TEXT NOT NULL DEFAULT '',
  received_on TEXT NOT NULL,                -- FIFO
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('putaway', 'available', 'to_quarantine', 'quarantine')),
  qty INTEGER NOT NULL CHECK (qty >= 0),
  receipt_line_id INTEGER,
  putaway_item_id INTEGER,                  -- the putaway item it came from (BT2: a unit is stored when all of it is)
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX stock_product ON stock(product_id, status);
CREATE INDEX stock_location ON stock(location_id);
CREATE INDEX stock_unit ON stock(unit_id);

-- Reservation of an order line on a stock row (MR4).
CREATE TABLE reservations (
  id INTEGER PRIMARY KEY,
  order_line_id INTEGER NOT NULL,
  stock_id INTEGER NOT NULL REFERENCES stock(id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX reservations_line ON reservations(order_line_id);
CREATE INDEX reservations_stock ON reservations(stock_id);

-- Every stock movement: from, to, product, quantity, who and when (0. Naplózás).
CREATE TABLE movements (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  device TEXT NOT NULL DEFAULT '',
  client_id INTEGER REFERENCES clients(id),
  product_id INTEGER REFERENCES products(id),
  unit_id INTEGER REFERENCES units(id),
  qty INTEGER NOT NULL,
  from_location_id INTEGER REFERENCES locations(id),
  to_location_id INTEGER REFERENCES locations(id),
  lot TEXT NOT NULL DEFAULT '',
  expiry TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,                     -- receipt | putaway | pick | ship | transfer | replenish | return | quarantine | adjust
  ref_type TEXT NOT NULL DEFAULT '',
  ref_id INTEGER,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX movements_at ON movements(at);
CREATE INDEX movements_product ON movements(product_id, at);

-- Every scan: who, when, which device, the code, where, and whether it was accepted.
CREATE TABLE scans (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  device TEXT NOT NULL DEFAULT '',
  step TEXT NOT NULL DEFAULT '',            -- e.g. ÁT4, KS2
  code TEXT NOT NULL,
  location_id INTEGER REFERENCES locations(id),
  ok INTEGER NOT NULL DEFAULT 1,
  message TEXT NOT NULL DEFAULT ''
);
CREATE INDEX scans_at ON scans(at);

-- ------------------------------------------------------------------ receiving (ÁT)

CREATE TABLE receipts (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,              -- AT-2026-00001
  client_id INTEGER NOT NULL REFERENCES clients(id),
  delivery_note TEXT NOT NULL,              -- szállítólevél / CMR szám, required
  carrier_name TEXT NOT NULL DEFAULT '',
  plate TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'receiving', 'closed')),
  protocol_number TEXT,                     -- JK-2026-0001 when there was a discrepancy
  protocol_status TEXT NOT NULL DEFAULT 'none' CHECK (protocol_status IN ('none', 'signed', 'refused')),
  protocol_id INTEGER REFERENCES documents(id),
  warehouse_signature_id INTEGER REFERENCES documents(id),
  driver_signature_id INTEGER REFERENCES documents(id),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  closed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  closed_at TEXT
);
CREATE INDEX receipts_client ON receipts(client_id, created_at);

-- status: pending (függőben: not in the catalogue yet) | received (betárolásra vár) | stored (betárolva)
CREATE TABLE receipt_lines (
  id INTEGER PRIMARY KEY,
  receipt_id INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id),
  pending_text TEXT NOT NULL DEFAULT '',    -- what the pending item is (name, code on it)
  unit_type TEXT NOT NULL CHECK (unit_type IN ('pallet', 'box', 'piece')),
  qty INTEGER NOT NULL CHECK (qty > 0),     -- in the chosen unit (3 doboz), as typed in
  pieces INTEGER,                           -- pieces in it, known at putaway at the latest
  lot TEXT NOT NULL DEFAULT '',
  expiry TEXT NOT NULL DEFAULT '',
  serial TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('pending', 'received', 'stored')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX receipt_lines_receipt ON receipt_lines(receipt_id);

CREATE TABLE receipt_issues (
  id INTEGER PRIMARY KEY,
  receipt_id INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  line_id INTEGER REFERENCES receipt_lines(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('shortage', 'surplus', 'damaged', 'wrong_item', 'other')),
  qty INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '',
  stock_id INTEGER REFERENCES stock(id),    -- damaged goods: the stock row on its quarantine location
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- The putaway list (BT): received goods (from a closed receipt) and sellable returns (VR6).
-- unit_type decides the branch at BT1; qty is in that unit; pieces are counted at putaway for
-- pallets and boxes. deadline_at: 24 hours after arrival.
CREATE TABLE putaway_items (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  unit_type TEXT NOT NULL CHECK (unit_type IN ('pallet', 'box', 'piece')),
  qty INTEGER NOT NULL CHECK (qty > 0),
  done_qty INTEGER NOT NULL DEFAULT 0,      -- units (or pieces) stored so far
  lot TEXT NOT NULL DEFAULT '',
  expiry TEXT NOT NULL DEFAULT '',
  serial TEXT NOT NULL DEFAULT '',
  source_type TEXT NOT NULL CHECK (source_type IN ('receipt', 'return')),
  source_id INTEGER NOT NULL,               -- receipt_lines.id or return_lines.id
  received_on TEXT NOT NULL,
  deadline_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'stored')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX putaway_items_status ON putaway_items(status, deadline_at);

-- ------------------------------------------------------------------ orders (MR), picking (KS), packing (CS)

-- status: received (beérkezett) | shortage (készlethiány) | pickable (kiszedhető) | picking | picked
--         | packing | packed | shipped (feladva) | cancelled
CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,              -- R-2026-000001
  client_id INTEGER NOT NULL REFERENCES clients(id),
  external_number TEXT NOT NULL DEFAULT '', -- the webshop's order number
  source TEXT NOT NULL DEFAULT 'manual',    -- webshop platform or manual
  customer_name TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT 'HU',
  zip TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  carrier TEXT NOT NULL DEFAULT '',         -- gls | dpd | foxpost | mpl | dhl
  service TEXT NOT NULL DEFAULT '',
  pickup_point TEXT NOT NULL DEFAULT '',
  cod_amount REAL NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'received',
  ship_date TEXT NOT NULL,                  -- the working day it leaves on (14:00 cut-off)
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  shipped_at TEXT,
  cancelled_at TEXT,
  fulfillment_synced_at TEXT                -- the parcel numbers went back to the webshop (CS8)
);
CREATE INDEX orders_status ON orders(status, ship_date);
CREATE INDEX orders_client ON orders(client_id, created_at);

CREATE TABLE order_lines (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  picked_qty INTEGER NOT NULL DEFAULT 0,
  packed_qty INTEGER NOT NULL DEFAULT 0,
  external_line_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX order_lines_order ON order_lines(order_id);
CREATE INDEX order_lines_product ON order_lines(product_id);

CREATE TABLE order_events (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  text TEXT NOT NULL
);
CREATE INDEX order_events_order ON order_events(order_id);

-- A picking round: several orders, one tote each, locations in walking order (KS1).
CREATE TABLE pick_tasks (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,              -- K-2026-00001
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'picking', 'done')),
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  started_at TEXT,
  done_at TEXT
);
CREATE TABLE pick_task_orders (
  task_id INTEGER NOT NULL REFERENCES pick_tasks(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  tote_id INTEGER REFERENCES locations(id), -- the tote (rekesz) the order is picked into (KS5)
  PRIMARY KEY (task_id, order_id)
);
CREATE TABLE pick_items (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES pick_tasks(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  order_line_id INTEGER NOT NULL REFERENCES order_lines(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  location_id INTEGER NOT NULL REFERENCES locations(id),
  stock_id INTEGER REFERENCES stock(id),
  qty INTEGER NOT NULL,
  picked_qty INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'short')),
  seq INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX pick_items_task ON pick_items(task_id, seq);

-- A parcel of an order: packaging used, weight worked out, the courier label's id (CS6, VR2).
-- closed_at: the package is done (CS5: its packaging scanned, its weight worked out);
-- location_id: the dispatch location it was put on (CS7).
CREATE TABLE packages (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL DEFAULT 1,
  packaging_id INTEGER REFERENCES packaging(id),
  filler_id INTEGER REFERENCES packaging(id),
  weight_g INTEGER NOT NULL DEFAULT 0,
  closed_at TEXT,
  location_id INTEGER REFERENCES locations(id),
  carrier TEXT NOT NULL DEFAULT '',
  tracking_number TEXT NOT NULL DEFAULT '',
  return_tracking_number TEXT NOT NULL DEFAULT '',
  label_id INTEGER REFERENCES documents(id),
  handover_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX packages_order ON packages(order_id);
CREATE INDEX packages_tracking ON packages(tracking_number);
CREATE INDEX packages_return_tracking ON packages(return_tracking_number);
CREATE TABLE package_items (
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  order_line_id INTEGER NOT NULL REFERENCES order_lines(id),
  qty INTEGER NOT NULL,
  PRIMARY KEY (package_id, order_line_id)
);

-- One label request at a time per order (CS6).
CREATE TABLE courier_label_locks (
  order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  locked_at TEXT NOT NULL
);

-- Handing parcels to a courier: per courier list (PDF) and signature (CS7).
CREATE TABLE handovers (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,              -- FA-2026-00001
  carrier TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  signature_id INTEGER REFERENCES documents(id),
  list_id INTEGER REFERENCES documents(id),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  closed_at TEXT
);

-- ------------------------------------------------------------------ returns (VR)

-- status: investigating (VR3, waits for the shift lead) | open | done | closed (no order found)
CREATE TABLE returns (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,              -- VR-2026-00001
  code TEXT NOT NULL,                       -- the courier label scanned (VR1)
  order_id INTEGER REFERENCES orders(id),
  client_id INTEGER REFERENCES clients(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('investigating', 'open', 'done', 'closed')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  done_at TEXT,
  notified_at TEXT
);
CREATE TABLE return_lines (
  id INTEGER PRIMARY KEY,
  return_id INTEGER NOT NULL REFERENCES returns(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  sellable INTEGER NOT NULL,                -- VR5
  reason TEXT NOT NULL DEFAULT '',          -- sérült | hiányos | bontott
  lot TEXT NOT NULL DEFAULT '',             -- as shipped (from the ship movement of the order)
  expiry TEXT NOT NULL DEFAULT '',
  stock_id INTEGER REFERENCES stock(id),    -- not sellable: the stock row on its quarantine location
  decision TEXT,                            -- the client's choice (VR7)
  decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at TEXT,
  executed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,  -- the warehouse carried the decision out
  executed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ------------------------------------------------------------------ transfers (ÁTT, SZ)

-- status: open | in_progress | done | short (hiánnyal lezárva)
CREATE TABLE transfer_tasks (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,              -- ÁT-feladat: A-2026-00001
  product_id INTEGER NOT NULL REFERENCES products(id),
  from_location_id INTEGER REFERENCES locations(id),
  to_location_id INTEGER NOT NULL REFERENCES locations(id),
  qty INTEGER NOT NULL,
  moved_qty INTEGER NOT NULL DEFAULT 0,
  urgent INTEGER NOT NULL DEFAULT 0,
  order_id INTEGER REFERENCES orders(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'short')),
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  started_at TEXT,
  done_at TEXT
);
CREATE INDEX transfer_tasks_status ON transfer_tasks(status, urgent);

-- ------------------------------------------------------------------ to-dos, notifications

-- audience: shift_lead (Teendők menü) | client (ügyfélportál). Every to-do closes with a decision.
CREATE TABLE todos (
  id INTEGER PRIMARY KEY,
  audience TEXT NOT NULL CHECK (audience IN ('shift_lead', 'client')),
  client_id INTEGER REFERENCES clients(id),
  kind TEXT NOT NULL,                       -- return_unmatched | location_short | weight_missing | order_shortage
                                            -- | packing_mismatch | return_decision | pending_item | order_cancelled
  title TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '{}',       -- JSON
  ref_type TEXT NOT NULL DEFAULT '',
  ref_id INTEGER,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  decision TEXT NOT NULL DEFAULT '',
  decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX todos_open ON todos(audience, status, created_at);
CREATE INDEX todos_ref ON todos(ref_type, ref_id);

-- E-mails to clients (ÁT9, VR8): sent when a sender is set up, else they wait here.
CREATE TABLE emails (
  id INTEGER PRIMARY KEY,
  client_id INTEGER REFERENCES clients(id),
  to_address TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  body TEXT NOT NULL,                       -- HTML
  attachments TEXT NOT NULL DEFAULT '[]',   -- JSON: document ids
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  error TEXT NOT NULL DEFAULT '',
  ref_type TEXT NOT NULL DEFAULT '',
  ref_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  sent_at TEXT
);

-- ------------------------------------------------------------------ integrations (MR1, CS6)

CREATE TABLE webshop_connections (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  shop_url TEXT NOT NULL,
  credentials TEXT NOT NULL DEFAULT '',     -- encrypted
  settings TEXT NOT NULL DEFAULT '{}',
  active INTEGER NOT NULL DEFAULT 1,
  last_sync_at TEXT,
  last_sync_cursor TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE webshop_orders (
  order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  connection_id INTEGER NOT NULL REFERENCES webshop_connections(id) ON DELETE CASCADE,
  remote_id TEXT NOT NULL,
  remote_number TEXT NOT NULL DEFAULT '',
  remote_cancelled_at TEXT,
  fulfillment_attempts INTEGER NOT NULL DEFAULT 0,
  fulfillment_error TEXT NOT NULL DEFAULT '',
  fulfillment_next_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (connection_id, remote_id)
);

-- Webshop orders that cannot be imported yet (unknown article number ...): retried on later syncs.
CREATE TABLE webshop_pending_orders (
  id INTEGER PRIMARY KEY,
  connection_id INTEGER NOT NULL REFERENCES webshop_connections(id) ON DELETE CASCADE,
  remote_id TEXT NOT NULL,
  external_number TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL,
  error TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT NOT NULL,
  last_attempt_at TEXT NOT NULL,
  next_attempt_at TEXT,
  UNIQUE (connection_id, remote_id)
);

-- Per connection: the API token cache, pauses after refused credentials or rate limits, the run lock.
CREATE TABLE webshop_connection_state (
  connection_id INTEGER PRIMARY KEY REFERENCES webshop_connections(id) ON DELETE CASCADE,
  token TEXT NOT NULL DEFAULT '',
  backoff_until TEXT,
  backoff_reason TEXT NOT NULL DEFAULT '',
  failed_credentials TEXT NOT NULL DEFAULT '', -- SHA-256 of the credentials that were refused
  failed_at TEXT,
  lock_until TEXT
);

CREATE TABLE courier_accounts (
  id INTEGER PRIMARY KEY,
  carrier_code TEXT NOT NULL UNIQUE,        -- gls | dpd | foxpost | mpl | dhl
  credentials TEXT NOT NULL DEFAULT '',     -- encrypted
  settings TEXT NOT NULL DEFAULT '{}',
  active INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE integration_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  system TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'out',
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  ok INTEGER NOT NULL DEFAULT 1,
  status INTEGER,
  message TEXT NOT NULL DEFAULT '',
  ref_type TEXT NOT NULL DEFAULT '',
  ref_id INTEGER
);
CREATE INDEX integration_log_at ON integration_log(at);
