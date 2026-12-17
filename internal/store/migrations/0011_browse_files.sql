-- Schema version 11. Applied once, in order; never edit a released migration.
--
-- Whether viewers may browse the files of a bundle with an entry page
-- (DESIGN.md "Code browser"). Off for every existing artifact: such a bundle's
-- unlinked file names stay undiscoverable until its owner opts in. Artifacts
-- whose files already have a listing ignore it.

ALTER TABLE artifacts ADD COLUMN browse_files INTEGER NOT NULL DEFAULT 0;
