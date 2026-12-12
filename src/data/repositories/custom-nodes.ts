import { asc, eq } from 'drizzle-orm';
import type { DatabasePort } from '../../application/ports/database';
import type { AppDatabase } from '../db';
import { customNodes } from '../schema';

export type CustomNodeRow = typeof customNodes.$inferSelect;

/** Row shape accepted by {@link CustomNodesRepository.create}. */
export type NewCustomNodeRow = {
  id: string;
  name: string;
  protocol: string;
  /** 1 = 启用, 0 = 停用 (SQLite has no native boolean). */
  enabled: number;
  /** AES-GCM ciphertext of the raw share link; never plaintext. */
  uriEnc: string;
  createdAt: string;
  updatedAt: string;
};

export type CustomNodePatch = {
  name?: string;
  protocol?: string;
  enabled?: number;
  uriEnc?: string;
  updatedAt: string;
};

/**
 * Persistence for the standalone custom node library. Rows hold ciphertext
 * only: the plaintext share link never round-trips through this layer.
 */
export class CustomNodesRepository {
  constructor(
    private readonly db: AppDatabase,
    private readonly rawDb: DatabasePort,
  ) {}

  async listAll(): Promise<CustomNodeRow[]> {
    return this.db.select().from(customNodes).orderBy(asc(customNodes.createdAt), asc(customNodes.id));
  }

  async findById(id: string): Promise<CustomNodeRow | null> {
    const rows = await this.db.select().from(customNodes).where(eq(customNodes.id, id)).limit(1);
    return rows[0] ?? null;
  }

  buildInsertStatement(row: NewCustomNodeRow) {
    return this.rawDb
      .prepare(
        `INSERT INTO custom_nodes (id, name, protocol, enabled, uri_enc, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(row.id, row.name, row.protocol, row.enabled, row.uriEnc, row.createdAt, row.updatedAt);
  }

  async create(row: NewCustomNodeRow): Promise<void> {
    await this.buildInsertStatement(row).run();
  }

  /** Statement that rewrites only the columns the patch actually carries. */
  buildUpdateStatement(id: string, patch: CustomNodePatch) {
    const assignments = ['updated_at = ?'];
    const values: unknown[] = [patch.updatedAt];
    if (patch.name !== undefined) {
      assignments.push('name = ?');
      values.push(patch.name);
    }
    if (patch.protocol !== undefined) {
      assignments.push('protocol = ?');
      values.push(patch.protocol);
    }
    if (patch.enabled !== undefined) {
      assignments.push('enabled = ?');
      values.push(patch.enabled);
    }
    if (patch.uriEnc !== undefined) {
      assignments.push('uri_enc = ?');
      values.push(patch.uriEnc);
    }
    values.push(id);
    return this.rawDb.prepare(`UPDATE custom_nodes SET ${assignments.join(', ')} WHERE id = ?`).bind(...values);
  }

  /**
   * Statement that re-stamps every publication still referencing the node.
   *
   * The stamp is monotonic: when the candidate is not strictly newer than the
   * stored value (an edit within the same millisecond), the stored value is
   * advanced by one millisecond instead of being kept. A publication whose
   * fingerprint is derived from `updated_at` therefore can never reuse the
   * previous cache key after an edit. The referencing publications are resolved
   * inside the same statement, so a binding written concurrently is included
   * without an extra round trip.
   */
  buildTouchPublicationsStatement(nodeId: string, updatedAt: string) {
    return this.rawDb
      .prepare(
        `UPDATE publications
            SET updated_at = CASE
              WHEN ? > updated_at THEN ?
              ELSE strftime('%Y-%m-%dT%H:%M:%fZ', julianday(updated_at) + 1.0 / 86400000)
            END
          WHERE id IN (SELECT publication_id FROM custom_node_bindings WHERE node_id = ?)`,
      )
      .bind(updatedAt, updatedAt, nodeId);
  }

  /**
   * Rewrites the node row and re-stamps every publication bound to it in **one**
   * `DatabasePort.batch`, so the compiled-output invalidation can never be
   * half-applied: if the publication touch fails, the new name / protocol /
   * enable flag / ciphertext is rolled back with it and the stored
   * `publications.updated_at` fingerprint keeps pointing at the old output.
   *
   * Ciphertext only: the plaintext share link is bound as an opaque string.
   */
  async update(id: string, patch: CustomNodePatch): Promise<void> {
    await this.rawDb.batch([
      this.buildUpdateStatement(id, patch),
      this.buildTouchPublicationsStatement(id, patch.updatedAt),
    ]);
  }

  async deleteById(id: string): Promise<void> {
    await this.db.delete(customNodes).where(eq(customNodes.id, id));
  }
}
