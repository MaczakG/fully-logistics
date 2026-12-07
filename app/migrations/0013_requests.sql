-- Kérések: the client's instructions and complaints from the portal (a new address, the cash on
-- delivery changed, the parcel called back, a damaged or missing item ...). The shift lead gets a
-- to-do and answers it: done or refused, with a word to the client.
CREATE TABLE requests (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,                -- KR-2026-00001
  client_id INTEGER NOT NULL REFERENCES clients(id),
  kind TEXT NOT NULL,                         -- constants REQUEST_KINDS
  order_id INTEGER REFERENCES orders(id),
  text TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL DEFAULT '{}',            -- JSON: the new address, the new cash on delivery
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'rejected', 'cancelled')),
  answer TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  closed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  closed_at TEXT
);
CREATE INDEX requests_client ON requests(client_id, status, created_at);
CREATE INDEX requests_order ON requests(order_id);
