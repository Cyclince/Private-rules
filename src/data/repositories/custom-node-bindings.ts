import { and, asc, eq, sql } from 'drizzle-orm';
import type { DatabasePort } from '../../application/ports/database';
import type { AppDatabase } from '../db';
import { customNodeBindings } from '../schema';

export type CustomNodeBindingRow = typeof customNodeBindings.$inferSelect;
export type ResolvedCustomNodeBinding = { nodeId: string; position: number };

/**
 * Slot → custom node references. Only stable node ids are persisted here; the
 * raw share link never leaves `custom_nodes.uri_enc`, so a template body can
 * never contain a node URI.
 *
 * Every write is a single `DatabasePort.batch` so the airport binding for the
 * same slot, any node snapshot, the traffic cache and `publications.updated_at`
 * always move together with the reference rows.
 */
export class CustomNodeBindingsRepository {
  constructor(
    private readonly db: AppDatabase,
    private readonly rawDb: DatabasePort,
  ) {}

  async listByPublication(publicationId: string): Promise<CustomNodeBindingRow[]> {
    return this.db
      .select()
      .from(customNodeBindings)
      .where(eq(customNodeBindings.publicationId, publicationId))
      .orderBy(asc(customNodeBindings.slotId), asc(customNodeBindings.position));
  }

  async findBySlot(publicationId: string, slotId: string): Promise<CustomNodeBindingRow[]> {
    return this.db
      .select()
      .from(customNodeBindings)
      .where(and(eq(customNodeBindings.publicationId, publicationId), eq(customNodeBindings.slotId, slotId)))
      .orderBy(asc(customNodeBindings.position));
  }

  /** Stable ordering: the reference order is the compiled node order. */
  async listNodeIdsBySlot(publicationId: string, slotId: string): Promise<string[]> {
    const rows = await this.findBySlot(publicationId, slotId);
    return rows.map((row) => row.nodeId);
  }

  /** Reference counts of every bound node in one aggregate query. */
  async countGroupedByNode(): Promise<Map<string, number>> {
    const rows = await this.db
      .select({ nodeId: customNodeBindings.nodeId, value: sql<number>`count(*)` })
      .from(customNodeBindings)
      .groupBy(customNodeBindings.nodeId);
    return new Map(rows.map((row) => [row.nodeId, Number(row.value ?? 0)]));
  }

  /** "all" means every publication that points at this node. */
  async countByNode(nodeId: string): Promise<number> {
    const row = await this.db
      .select({ value: sql<number>`count(*)` })
      .from(customNodeBindings)
      .where(eq(customNodeBindings.nodeId, nodeId));
    return Number(row[0]?.value ?? 0);
  }

  async listPublicationIdsByNode(nodeId: string): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ publicationId: customNodeBindings.publicationId })
      .from(customNodeBindings)
      .where(eq(customNodeBindings.nodeId, nodeId));
    return rows.map((row) => row.publicationId);
  }

  /**
   * Replaces the whole custom-node reference list of one slot. Owns the slot, so
   * the airport binding, the node snapshot and the traffic cache for the same
   * slot are cleared atomically — a slot never mixes both kinds.
   */
  async replaceSlot(
    input: { publicationId: string; slotId: string; nodeIds: readonly string[] },
    publicationUpdatedAt: string,
  ): Promise<void> {
    const statements = [
      this.rawDb
        .prepare('DELETE FROM custom_node_bindings WHERE publication_id = ? AND slot_id = ?')
        .bind(input.publicationId, input.slotId),
      this.rawDb
        .prepare('DELETE FROM node_bindings WHERE publication_id = ? AND slot_id = ?')
        .bind(input.publicationId, input.slotId),
      this.rawDb
        .prepare('DELETE FROM node_snapshots WHERE publication_id = ? AND slot_id = ?')
        .bind(input.publicationId, input.slotId),
      this.rawDb
        .prepare('DELETE FROM node_subscription_usage WHERE publication_id = ? AND slot_id = ?')
        .bind(input.publicationId, input.slotId),
      this.rawDb
        .prepare('DELETE FROM node_subscription_alerts WHERE publication_id = ? AND slot_id = ?')
        .bind(input.publicationId, input.slotId),
    ];
    input.nodeIds.forEach((nodeId, index) => {
      statements.push(
        this.rawDb
          .prepare(
            `INSERT INTO custom_node_bindings (publication_id, slot_id, node_id, position)
             VALUES (?, ?, ?, ?)`,
          )
          .bind(input.publicationId, input.slotId, nodeId, index),
      );
    });
    statements.push(
      this.rawDb
        .prepare('UPDATE publications SET updated_at = ? WHERE id = ?')
        .bind(publicationUpdatedAt, input.publicationId),
    );
    await this.rawDb.batch(statements);
  }

  /** Clears only the custom references of a slot plus its stale snapshot/caches. */
  async deleteBySlot(publicationId: string, slotId: string, publicationUpdatedAt: string): Promise<void> {
    await this.rawDb.batch([
      this.rawDb
        .prepare('DELETE FROM custom_node_bindings WHERE publication_id = ? AND slot_id = ?')
        .bind(publicationId, slotId),
      this.rawDb
        .prepare('DELETE FROM node_snapshots WHERE publication_id = ? AND slot_id = ?')
        .bind(publicationId, slotId),
      this.rawDb
        .prepare('DELETE FROM node_subscription_usage WHERE publication_id = ? AND slot_id = ?')
        .bind(publicationId, slotId),
      this.rawDb
        .prepare('DELETE FROM node_subscription_alerts WHERE publication_id = ? AND slot_id = ?')
        .bind(publicationId, slotId),
      this.rawDb
        .prepare('UPDATE publications SET updated_at = ? WHERE id = ?')
        .bind(publicationUpdatedAt, publicationId),
    ]);
  }

  /** Touches the referencing publication caches after a library edit/disable. */
  async touchPublications(publicationIds: readonly string[], publicationUpdatedAt: string): Promise<void> {
    if (publicationIds.length === 0) return;
    await this.rawDb.batch(
      publicationIds.map((publicationId) =>
        this.rawDb
          .prepare('UPDATE publications SET updated_at = ? WHERE id = ?')
          .bind(publicationUpdatedAt, publicationId),
      ),
    );
  }
}
