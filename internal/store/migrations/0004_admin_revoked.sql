-- Schema version 4. Applied once, in order; never edit a released migration.
--
-- Records an administrator's revocation apart from the owner's, so an owner
-- cannot undo it. Revocations made before it stay owner-revocable.

ALTER TABLE artifacts ADD COLUMN admin_revoked INTEGER NOT NULL DEFAULT 0;
