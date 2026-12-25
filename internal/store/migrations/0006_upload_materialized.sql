-- Schema version 6. Applied once, in order; never edit a released migration.
--
-- Accounts for decompressed publication bytes while an upload is open.

ALTER TABLE uploads ADD COLUMN materialized INTEGER NOT NULL DEFAULT 0;
UPDATE uploads SET expires_at = min(expires_at, unixepoch() + 3600);
