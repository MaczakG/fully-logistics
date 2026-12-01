-- Devizás számlázás: the client's currency (its prices and its invoice) and the rate it is billed at
-- (MNB középárfolyam, or the buying or selling rate: the middle rate less or plus the spread set in
-- Beállítások > Számlázás). One setting on the client, its prices follow it.
ALTER TABLE clients ADD COLUMN currency TEXT NOT NULL DEFAULT 'HUF';
ALTER TABLE clients ADD COLUMN fx_rate_type TEXT NOT NULL DEFAULT 'mid' CHECK (fx_rate_type IN ('mid', 'buy', 'sell'));

-- The MNB official rates by day: rate forints for `unit` units of the currency (JPY: 100).
CREATE TABLE fx_rates (
  day TEXT NOT NULL,
  currency TEXT NOT NULL,
  rate REAL NOT NULL,
  unit INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'MNB',
  fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (day, currency)
);

-- A hand-made row's amount is in the client's currency (a correction of a EUR client in EUR);
-- empty: forint (packaging at its list price, the rows before this).
ALTER TABLE billing_entries ADD COLUMN currency TEXT;

-- The month's lines before conversion (each in its own price's currency) and the rate the invoice
-- was made at: forints for 1 unit of fx_currency (the statement's currency, or for a forint invoice
-- the currency its lines were converted from), the MNB day and the kind of rate.
ALTER TABLE statements ADD COLUMN source TEXT;
ALTER TABLE statements ADD COLUMN fx_currency TEXT;
ALTER TABLE statements ADD COLUMN fx_rate REAL;
ALTER TABLE statements ADD COLUMN fx_day TEXT;
ALTER TABLE statements ADD COLUMN fx_type TEXT;

-- A client whose prices were all set in one other currency is billed in it.
UPDATE clients SET currency = (SELECT MIN(p.currency) FROM client_prices p WHERE p.client_id = clients.id)
  WHERE (SELECT COUNT(DISTINCT p.currency) FROM client_prices p WHERE p.client_id = clients.id) = 1
    AND (SELECT MIN(p.currency) FROM client_prices p WHERE p.client_id = clients.id) <> 'HUF';
