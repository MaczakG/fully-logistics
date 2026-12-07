-- A password lasts 30 days: after that the login asks for a new one (its own form, no warning
-- before). The age counts from the last change; for the users already there from now.
ALTER TABLE users ADD COLUMN password_changed_at TEXT;
UPDATE users SET password_changed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
