-- What a client gets from us, set on the Értesítések tab of the client's page (worker/lib/constants.js
-- NOTIFICATIONS): scheduled reports (stock list, daily closing report, ...) with their frequency,
-- format and hour, and the e-mails sent when something happens (receipt, return, shortage). A
-- missing row means the defaults: the event e-mails on, the reports off.
CREATE TABLE client_notifications (
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  frequency TEXT NOT NULL DEFAULT '',       -- daily | weekly | monthly (reports), immediate (events)
  format TEXT NOT NULL DEFAULT '',          -- xlsx | csv | pdf
  hour INTEGER,                             -- the hour of sending, Budapest time (reports)
  threshold INTEGER,                        -- low_stock: pieces; expiry: days
  recipients TEXT NOT NULL DEFAULT '',      -- comma separated; empty: the client's notification e-mail
  last_sent_on TEXT,                        -- Budapest date of the last report sent
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (client_id, kind)
);

-- The article's own low stock threshold (Fogyó készlet): free stock below it is worth a notice to
-- the client (else the client's default threshold). alert_low: the notice went out, not again until
-- the free stock is back at the threshold.
ALTER TABLE products ADD COLUMN alert_qty INTEGER;
ALTER TABLE products ADD COLUMN alert_low INTEGER NOT NULL DEFAULT 0;
