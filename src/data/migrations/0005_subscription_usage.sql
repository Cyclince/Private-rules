-- Airport subscription traffic & expiry cache (beta.4 W13b, design §C.2/C.3).
-- Safe to re-run: tables use IF NOT EXISTS, column additions are guarded by
-- shouldSkipReentrantStatement, and no raw subscription URL is ever stored here.
-- Only the existing binding identifiers (publication_id, slot_id) link the rows.

CREATE TABLE IF NOT EXISTS node_subscription_usage (
  publication_id TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  upload_bytes INTEGER,
  download_bytes INTEGER,
  total_bytes INTEGER,
  expire_at TEXT,
  period_key TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  PRIMARY KEY (publication_id, slot_id),
  FOREIGN KEY (publication_id) REFERENCES publications(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS node_subscription_alerts (
  publication_id TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  period_key TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (publication_id, slot_id, kind, period_key),
  FOREIGN KEY (publication_id) REFERENCES publications(id) ON DELETE CASCADE
);

ALTER TABLE telegram_notifications ADD COLUMN subscription_traffic INTEGER NOT NULL DEFAULT 1;

ALTER TABLE telegram_notifications ADD COLUMN subscription_expiry INTEGER NOT NULL DEFAULT 1;

ALTER TABLE telegram_notifications ADD COLUMN subscription_sync INTEGER NOT NULL DEFAULT 1;
