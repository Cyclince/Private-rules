-- Custom encrypted node library: exactly one share link per row.
-- The raw URI is persisted only as AES-GCM ciphertext (uri_enc); the AAD is
-- bound to the stable row id (`custom-node:<id>:uri`), so rotating the URI
-- keeps the same binding and a copied ciphertext cannot be replayed.

CREATE TABLE IF NOT EXISTS custom_nodes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  protocol TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  uri_enc TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
