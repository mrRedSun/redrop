-- Schema version 5. Applied once, in order; never edit a released migration.
--
-- Records the last authenticator time step accepted per user, so a code
-- cannot be used twice.

ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0;
