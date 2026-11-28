-- Building blocks (node_pools, builtin_edits) and timestamp snapshots (beta.4 P1a).
-- Safe to re-run: DDL uses IF NOT EXISTS / shouldSkipReentrantStatement,
-- and snapshot/publication backfills use deterministic checks.

CREATE TABLE IF NOT EXISTS node_pools (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  icon TEXT,
  body TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'user',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS builtin_edits (
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  ops TEXT NOT NULL,
  base_fingerprint TEXT NOT NULL,
  base_body TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, key)
);

CREATE TABLE IF NOT EXISTS snapshots (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  object_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_snapshots_object_created ON snapshots(kind, object_id, created_at);

INSERT OR IGNORE INTO snapshots (id, kind, object_id, created_at, reason, summary, body, pinned)
SELECT
  'tv:' || template_id || ':' || version,
  'template',
  template_id,
  created_at,
  'migrate',
  note,
  resolved_body,
  0
FROM template_versions;

ALTER TABLE publications ADD COLUMN pinned_snapshot_id TEXT REFERENCES snapshots(id) ON DELETE RESTRICT;

UPDATE publications
SET pinned_snapshot_id = 'tv:' || template_id || ':' || pinned_version
WHERE pinned_snapshot_id IS NULL
  AND pinned_version IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM snapshots s
    WHERE s.id = 'tv:' || publications.template_id || ':' || publications.pinned_version
      AND s.kind = 'template'
      AND s.object_id = publications.template_id
  );
