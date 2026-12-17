-- Schema version 2. Applied once, in order; never edit a released migration.
--
-- Per-artifact info button setting. NULL follows the server default
-- (REDROP_INFO_BUTTON_DEFAULT), so existing rows keep it.

ALTER TABLE artifacts ADD COLUMN info_button INTEGER;
