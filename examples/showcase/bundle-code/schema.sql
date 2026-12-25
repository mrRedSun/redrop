CREATE TABLE IF NOT EXISTS response_cache (
  cache_key   TEXT PRIMARY KEY,
  etag        TEXT NOT NULL,
  body        BLOB NOT NULL,
  ttl_seconds INTEGER NOT NULL CHECK (ttl_seconds > 0),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_response_cache_created
  ON response_cache (created_at);
