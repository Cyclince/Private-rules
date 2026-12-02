-- Community template provenance and re-fetchable cross-client ruleset cache.
-- Successful timestamps must not be reconstructed from failed attempts.
-- ALTER statements are guarded by the runtime migrator on repeated execution.

ALTER TABLE templates ADD COLUMN upstream_meta TEXT;
ALTER TABLE category_sources ADD COLUMN last_success_at TEXT;
ALTER TABLE icon_pack_cache ADD COLUMN last_success_at TEXT;

UPDATE category_sources SET last_success_at = last_synced_at
WHERE last_status = 'success' AND last_success_at IS NULL;
UPDATE icon_pack_cache SET last_success_at = updated_at
WHERE last_status = 'success' AND last_success_at IS NULL;

CREATE TABLE IF NOT EXISTS remote_ruleset_cache (
  url_hash TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  raw_content TEXT,
  format TEXT NOT NULL,
  etag TEXT,
  content_hash TEXT,
  last_fetched_at TEXT,
  last_success_at TEXT,
  expires_at TEXT,
  last_status TEXT NOT NULL DEFAULT 'pending',
  last_error_code TEXT,
  byte_size INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_remote_ruleset_cache_expires ON remote_ruleset_cache(expires_at);
