-- Schema version 13. Applied once, in order; never edit a released migration.
--
-- An artifact's class (DESIGN.md "Tunnels", "Review guides", "End-to-end
-- encrypted links") becomes a column of its own instead of being read from
-- its current version's kind and the e2e flag. Every version of an artifact
-- has the same class, so the backfill can read any of them. A tunnel created
-- from now on has no version row; tunnels created before keep their one
-- synthetic version.

ALTER TABLE artifacts ADD COLUMN kind TEXT NOT NULL DEFAULT 'plain' CHECK (kind IN ('plain', 'e2e', 'review', 'tunnel'));

UPDATE artifacts SET kind = CASE
    WHEN EXISTS (SELECT 1 FROM versions v WHERE v.artifact_id = artifacts.id AND v.kind = 'tunnel') THEN 'tunnel'
    WHEN EXISTS (SELECT 1 FROM versions v WHERE v.artifact_id = artifacts.id AND v.kind = 'review') THEN 'review'
    WHEN e2e = 1 THEN 'e2e'
    ELSE 'plain'
END;

-- The per-user tunnel limit counts by class.
CREATE INDEX artifacts_user_kind ON artifacts(user_id, kind);
