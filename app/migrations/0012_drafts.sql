-- Piszkozatok: a document typed in by hand on the desktop (Új átvétel, Új megrendelés, Új visszáru)
-- is saved as a draft first, without a number. A draft can be changed or deleted any time; the
-- document gets its number only when it is finalized (the receipt, order or return is made then,
-- with the usual checks, and the draft is gone), so no number is used up by a mistake.
CREATE TABLE drafts (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('receipt', 'order', 'return')),
  client_id INTEGER REFERENCES clients(id) ON DELETE CASCADE,
  data TEXT NOT NULL DEFAULT '{}',          -- the form as typed: its fields and lines (JSON)
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX drafts_kind ON drafts(kind, updated_at);
