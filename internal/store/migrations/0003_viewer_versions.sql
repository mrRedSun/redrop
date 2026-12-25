-- Schema version 3. Applied once, in order; never edit a released migration.
--
-- Whether viewers may open older versions (off unless the owner enables it);
-- a version high-water mark, so each version number is used once per artifact
-- and a saved ?redrop-version=N link never shows other bytes; and whether a
-- version's note may be shown to viewers. Notes written before viewers could
-- see them stay private (0); new notes are public.

ALTER TABLE artifacts ADD COLUMN viewer_old_versions INTEGER NOT NULL DEFAULT 0;
ALTER TABLE versions ADD COLUMN note_public INTEGER NOT NULL DEFAULT 0;
ALTER TABLE artifacts ADD COLUMN last_version INTEGER NOT NULL DEFAULT 0;
UPDATE artifacts SET last_version = max(current_version, coalesce((SELECT max(number) FROM versions WHERE artifact_id = artifacts.id), 0));
