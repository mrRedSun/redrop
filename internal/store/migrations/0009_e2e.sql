-- Schema version 9. Applied once, in order; never edit a released migration.
--
-- Marks end-to-end encrypted artifacts and versions (DESIGN.md "End-to-end
-- encrypted links"), with the key check the server compares every new version
-- against, and records what each upload was declared for, so plaintext for an
-- encrypted artifact is refused before any byte arrives. Existing rows are
-- plaintext and undeclared.

ALTER TABLE artifacts ADD COLUMN e2e INTEGER NOT NULL DEFAULT 0;
ALTER TABLE artifacts ADD COLUMN e2e_key_check TEXT NOT NULL DEFAULT '';
ALTER TABLE versions ADD COLUMN e2e INTEGER NOT NULL DEFAULT 0;
ALTER TABLE uploads ADD COLUMN artifact_id TEXT NOT NULL DEFAULT '';
ALTER TABLE uploads ADD COLUMN e2e INTEGER NOT NULL DEFAULT 0;
