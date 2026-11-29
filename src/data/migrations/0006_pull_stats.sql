-- Subscription pull counting (beta.4 W3b, design r3 §2 / §3, beta.4 §C.3).
-- Stores aggregate counters only: how many times a published link was pulled, per
-- UTC day and client category. No IP address, no raw User-Agent, no token.
-- Safe to re-run: tables/indexes use IF NOT EXISTS and the notification column is
-- guarded by shouldSkipReentrantStatement.

CREATE TABLE IF NOT EXISTS pull_stats (
  object_type TEXT NOT NULL,
  object_id TEXT NOT NULL,
  day TEXT NOT NULL,
  client_kind TEXT NOT NULL,
  pull_count INTEGER NOT NULL DEFAULT 0,
  not_modified_count INTEGER NOT NULL DEFAULT 0,
  last_pulled_at TEXT NOT NULL,
  PRIMARY KEY (object_type, object_id, day, client_kind)
);

CREATE INDEX IF NOT EXISTS idx_pull_stats_day ON pull_stats(day);

CREATE INDEX IF NOT EXISTS idx_pull_stats_object ON pull_stats(object_type, object_id);

-- First time each client category pulled a published link. Used to send the
-- "new client category" reminder at most once per link and category.
CREATE TABLE IF NOT EXISTS pull_client_kinds (
  object_type TEXT NOT NULL,
  object_id TEXT NOT NULL,
  client_kind TEXT NOT NULL,
  first_pulled_at TEXT NOT NULL,
  PRIMARY KEY (object_type, object_id, client_kind)
);

ALTER TABLE telegram_notifications ADD COLUMN new_client INTEGER NOT NULL DEFAULT 0;
