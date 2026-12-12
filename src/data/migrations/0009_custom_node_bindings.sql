-- Custom node slot bindings: a publication slot may reference the encrypted
-- custom node library instead of an airport subscription. Only stable node ids
-- live here; the raw share link stays in `custom_nodes.uri_enc`, so no node URI
-- can ever reach a template body. `position` keeps the compiled node order
-- stable across requests.
-- ALTER-free: safe to re-execute on an existing database.

CREATE TABLE IF NOT EXISTS custom_node_bindings (
  publication_id TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (publication_id, slot_id, node_id),
  FOREIGN KEY (publication_id) REFERENCES publications(id) ON DELETE CASCADE,
  FOREIGN KEY (node_id) REFERENCES custom_nodes(id)
);

CREATE INDEX IF NOT EXISTS idx_custom_node_bindings_node ON custom_node_bindings(node_id);

CREATE INDEX IF NOT EXISTS idx_custom_node_bindings_slot
  ON custom_node_bindings(publication_id, slot_id, position);
