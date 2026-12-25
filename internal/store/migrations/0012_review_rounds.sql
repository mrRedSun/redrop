-- Schema version 12. Applied once, in order; never edit a released migration.
--
-- Review rounds (DESIGN.md "Review guides"): one per version of a review
-- artifact, its committed event log, and the owner's comment resolutions.
-- Everything goes with its version, so pruning or deleting a version deletes
-- its responses. An older server ignores the tables, but it would also serve
-- review artifacts as bundles: roll back with a backup.

CREATE TABLE review_rounds (
    artifact_id   TEXT NOT NULL,
    version       INTEGER NOT NULL,
    state         TEXT NOT NULL DEFAULT 'open',
    last_seq      INTEGER NOT NULL DEFAULT 0,
    event_bytes   INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL,
    finished_at   INTEGER,
    superseded_at INTEGER,
    PRIMARY KEY (artifact_id, version),
    FOREIGN KEY (artifact_id, version) REFERENCES versions(artifact_id, number) ON DELETE CASCADE
);
CREATE TABLE review_events (
    artifact_id  TEXT NOT NULL,
    version      INTEGER NOT NULL,
    seq          INTEGER NOT NULL,
    event_id     TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    type         TEXT NOT NULL,
    at           INTEGER NOT NULL,
    payload      TEXT NOT NULL,
    PRIMARY KEY (artifact_id, version, seq),
    UNIQUE (artifact_id, version, event_id),
    FOREIGN KEY (artifact_id, version) REFERENCES review_rounds(artifact_id, version) ON DELETE CASCADE
);
CREATE TABLE review_resolutions (
    artifact_id TEXT NOT NULL,
    version     INTEGER NOT NULL,
    comment_id  TEXT NOT NULL,
    resolved_at INTEGER NOT NULL,
    PRIMARY KEY (artifact_id, version, comment_id),
    FOREIGN KEY (artifact_id, version) REFERENCES review_rounds(artifact_id, version) ON DELETE CASCADE
);
