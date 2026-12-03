import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { DatabasePort, DatabaseStatement } from '../../application/ports/database';
import type { SnapshotKind, SnapshotReason, SnapshotRecord, SnapshotSummary } from '../../shared/schemas/snapshot';
import type { AppDatabase } from '../db';
import { snapshots } from '../schema';

export type SnapshotRow = typeof snapshots.$inferSelect;
export type NewSnapshotRow = typeof snapshots.$inferInsert;

export type PruneCandidateSnapshot = {
  id: string;
  createdAt: string;
  pinned: boolean;
};

function parseSnapshotBody(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

export function mapSnapshotSummaryRow(row: Omit<SnapshotRow, 'body'>): SnapshotSummary {
  return {
    id: row.id,
    kind: row.kind as SnapshotKind,
    objectId: row.objectId,
    createdAt: row.createdAt,
    reason: row.reason as SnapshotReason,
    summary: row.summary,
    pinned: row.pinned === 1,
  };
}

export function mapSnapshotRow(row: SnapshotRow): SnapshotRecord {
  return {
    ...mapSnapshotSummaryRow(row),
    body: parseSnapshotBody(row.body),
  };
}

export class SnapshotsRepository {
  constructor(
    private readonly db: AppDatabase,
    private readonly rawDb: DatabasePort,
  ) {}

  buildInsertStatement(input: {
    id: string;
    kind: SnapshotKind;
    objectId: string;
    createdAt: string;
    reason: SnapshotReason;
    summary: string;
    body: string;
    pinned?: number;
  }): DatabaseStatement {
    return this.rawDb
      .prepare(
        `INSERT INTO snapshots (id, kind, object_id, created_at, reason, summary, body, pinned)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.id,
        input.kind,
        input.objectId,
        input.createdAt,
        input.reason,
        input.summary,
        input.body,
        input.pinned ?? 0,
      );
  }

  /**
   * Builds a conditional snapshot INSERT that only inserts when the preceding
   * statement in the same DB batch modified a row (`changes() > 0`) and the
   * target template now holds `expectedTemplateUpdatedAt`.
   */
  buildConditionalTemplateInsertStatement(input: {
    id: string;
    kind: SnapshotKind;
    objectId: string;
    createdAt: string;
    reason: SnapshotReason;
    summary: string;
    body: string;
    pinned?: number;
    expectedTemplateUpdatedAt: string;
  }): DatabaseStatement {
    return this.rawDb
      .prepare(
        `INSERT INTO snapshots (id, kind, object_id, created_at, reason, summary, body, pinned)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE changes() > 0
           AND EXISTS (SELECT 1 FROM templates WHERE id = ? AND updated_at = ?)`,
      )
      .bind(
        input.id,
        input.kind,
        input.objectId,
        input.createdAt,
        input.reason,
        input.summary,
        input.body,
        input.pinned ?? 0,
        input.objectId,
        input.expectedTemplateUpdatedAt,
      );
  }

  async insert(input: {
    id: string;
    kind: SnapshotKind;
    objectId: string;
    createdAt: string;
    reason: SnapshotReason;
    summary: string;
    body: string;
    pinned?: number;
  }): Promise<void> {
    await this.buildInsertStatement(input).run();
  }

  async findById(id: string): Promise<SnapshotRecord | null> {
    const rows = await this.db.select().from(snapshots).where(eq(snapshots.id, id)).limit(1);
    return rows[0] ? mapSnapshotRow(rows[0]) : null;
  }

  async findByIds(ids: readonly string[]): Promise<SnapshotRecord[]> {
    if (ids.length === 0) return [];
    const results: SnapshotRecord[] = [];
    const chunkSize = 50;
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize);
      const rows = await this.db
        .select()
        .from(snapshots)
        .where(inArray(snapshots.id, chunk))
        .orderBy(asc(snapshots.createdAt), asc(sql`rowid`));
      results.push(...rows.map(mapSnapshotRow));
    }
    return results;
  }

  async listByObject(kind: SnapshotKind, objectId: string): Promise<SnapshotSummary[]> {
    const rows = await this.db
      .select({
        id: snapshots.id,
        kind: snapshots.kind,
        objectId: snapshots.objectId,
        createdAt: snapshots.createdAt,
        reason: snapshots.reason,
        summary: snapshots.summary,
        pinned: snapshots.pinned,
      })
      .from(snapshots)
      .where(and(eq(snapshots.kind, kind), eq(snapshots.objectId, objectId)))
      .orderBy(desc(snapshots.createdAt), desc(sql`rowid`));
    return rows.map(mapSnapshotSummaryRow);
  }

  async listForPrune(kind: SnapshotKind, objectId: string): Promise<PruneCandidateSnapshot[]> {
    const rows = await this.db
      .select({
        id: snapshots.id,
        createdAt: snapshots.createdAt,
        pinned: snapshots.pinned,
      })
      .from(snapshots)
      .where(and(eq(snapshots.kind, kind), eq(snapshots.objectId, objectId)))
      .orderBy(desc(snapshots.createdAt), desc(sql`rowid`));
    return rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt,
      pinned: row.pinned === 1,
    }));
  }

  async deleteByIds(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    // Chunk IN (...) clauses to stay well below D1/SQLite bound-parameter limits, and
    // re-check `pinned = 0` and publication references at DELETE execution time to avoid prune/pin races.
    const chunkSize = 50;
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => '?').join(', ');
      await this.rawDb
        .prepare(
          `DELETE FROM snapshots
           WHERE id IN (${placeholders})
             AND pinned = 0
             AND NOT EXISTS (
               SELECT 1 FROM publications p WHERE p.pinned_snapshot_id = snapshots.id
             )`,
        )
        .bind(...chunk)
        .run();
    }
  }

  async setPinned(id: string, pinned: boolean): Promise<boolean> {
    const result = await this.rawDb
      .prepare('UPDATE snapshots SET pinned = ? WHERE id = ?')
      .bind(pinned ? 1 : 0, id)
      .run();
    return (result.changes ?? 0) > 0;
  }

  async listAll(): Promise<SnapshotRecord[]> {
    const rows = await this.db
      .select()
      .from(snapshots)
      .orderBy(asc(snapshots.createdAt), asc(sql`rowid`));
    return rows.map(mapSnapshotRow);
  }
}
