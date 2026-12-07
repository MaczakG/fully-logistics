-- Articles from the client's webshop: the client page's button, and every hour by itself (the
-- interval, or off, in the general settings). Per connection: when the last full read ended, its
-- error, and where an unfinished read goes on (the next page).
ALTER TABLE webshop_connections ADD COLUMN products_synced_at TEXT;
ALTER TABLE webshop_connections ADD COLUMN products_error TEXT NOT NULL DEFAULT '';
ALTER TABLE webshop_connections ADD COLUMN products_cursor TEXT NOT NULL DEFAULT '';
