-- Betárolás (BT) as a document per receipt or return: its items are the article lines received.
-- A BT number named one article before; now one receipt (or return) is one BT. The items keep the
-- number column (the document's number) so the handheld lists and the search stay as they were.
-- The items already there each become a document of their own, under the number they had, with
-- the same id (old links to a BT sheet keep working).
CREATE TABLE putaways (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,                -- BT-2026-00001
  client_id INTEGER NOT NULL REFERENCES clients(id),
  source_type TEXT NOT NULL CHECK (source_type IN ('receipt', 'return')),
  source_id INTEGER NOT NULL,                 -- receipts.id or returns.id
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'stored')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  done_at TEXT
);
CREATE INDEX putaways_source ON putaways(source_type, source_id);
CREATE INDEX putaways_status ON putaways(status, created_at);

ALTER TABLE putaway_items ADD COLUMN putaway_id INTEGER REFERENCES putaways(id);

INSERT INTO putaways (id, number, client_id, source_type, source_id, status, created_at, done_at)
  SELECT pi.id, pi.number, pi.client_id, pi.source_type,
    COALESCE(CASE pi.source_type
      WHEN 'receipt' THEN (SELECT receipt_id FROM receipt_lines WHERE id = pi.source_id)
      ELSE (SELECT return_id FROM return_lines WHERE id = pi.source_id) END, 0),
    pi.status, pi.created_at,
    CASE WHEN pi.status = 'stored' THEN (SELECT MAX(m.at) FROM movements m WHERE m.ref_type = 'putaway_item' AND m.ref_id = pi.id) END
  FROM putaway_items pi;

UPDATE putaway_items SET putaway_id = id;

-- the items of a document share its number
DROP INDEX putaway_items_number;
CREATE INDEX putaway_items_by_number ON putaway_items(number);
CREATE INDEX putaway_items_doc ON putaway_items(putaway_id);
