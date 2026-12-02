-- Lejáró készlet per article: how many days before its expiry the client wants to know about a
-- batch of this article (set on the article's page, like the low stock threshold alert_qty).
ALTER TABLE products ADD COLUMN expiry_alert_days INTEGER;
