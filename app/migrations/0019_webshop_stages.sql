-- Intermediate statuses back to the webshop (integrations/webshops/index.js, stages): when picking
-- starts and when the order is packed, as the connection's settings say.
--   stage: waiting to be sent (picking | packed), '' when nothing waits
--   stage_sent: the last one the shop got
--   stage_attempts, stage_error, stage_next_at: failed tries, retried with backoff by the sync
ALTER TABLE webshop_orders ADD COLUMN stage TEXT NOT NULL DEFAULT '';
ALTER TABLE webshop_orders ADD COLUMN stage_sent TEXT NOT NULL DEFAULT '';
ALTER TABLE webshop_orders ADD COLUMN stage_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE webshop_orders ADD COLUMN stage_error TEXT NOT NULL DEFAULT '';
ALTER TABLE webshop_orders ADD COLUMN stage_next_at TEXT;
CREATE INDEX webshop_orders_stage ON webshop_orders (connection_id, stage) WHERE stage <> '';
