import { and, asc, eq } from 'drizzle-orm';
import type { DatabasePort } from '../../application/ports/database';
import type { BuiltinEditKind, BuiltinEditOp } from '../../shared/schemas/builtin-edit';
import type { AppDatabase } from '../db';
import { builtinEdits } from '../schema';

export type BuiltinEditRow = typeof builtinEdits.$inferSelect;

export type BuiltinEditRecord = {
  kind: BuiltinEditKind;
  key: string;
  ops: BuiltinEditOp[];
  baseFingerprint: string;
  baseBody: unknown;
  updatedAt: string;
};

function parseOps(raw: string): BuiltinEditOp[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as BuiltinEditOp[]) : [];
  } catch {
    return [];
  }
}

function parseBaseBody(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export function mapBuiltinEditRow(row: BuiltinEditRow): BuiltinEditRecord {
  return {
    kind: row.kind as BuiltinEditKind,
    key: row.key,
    ops: parseOps(row.ops),
    baseFingerprint: row.baseFingerprint,
    baseBody: parseBaseBody(row.baseBody),
    updatedAt: row.updatedAt,
  };
}

export class BuiltinEditsRepository {
  constructor(
    private readonly db: AppDatabase,
    private readonly rawDb: DatabasePort,
  ) {}

  async listAll(): Promise<BuiltinEditRecord[]> {
    const rows = await this.db.select().from(builtinEdits).orderBy(asc(builtinEdits.kind), asc(builtinEdits.key));
    return rows.map(mapBuiltinEditRow);
  }

  async listByKind(kind: BuiltinEditKind): Promise<BuiltinEditRecord[]> {
    const rows = await this.db
      .select()
      .from(builtinEdits)
      .where(eq(builtinEdits.kind, kind))
      .orderBy(asc(builtinEdits.key));
    return rows.map(mapBuiltinEditRow);
  }

  async find(kind: BuiltinEditKind, key: string): Promise<BuiltinEditRecord | null> {
    const rows = await this.db
      .select()
      .from(builtinEdits)
      .where(and(eq(builtinEdits.kind, kind), eq(builtinEdits.key, key)))
      .limit(1);
    return rows[0] ? mapBuiltinEditRow(rows[0]) : null;
  }

  async upsert(input: {
    kind: BuiltinEditKind;
    key: string;
    ops: string;
    baseFingerprint: string;
    baseBody: string;
    updatedAt: string;
  }): Promise<void> {
    await this.rawDb
      .prepare(
        `INSERT OR REPLACE INTO builtin_edits (kind, key, ops, base_fingerprint, base_body, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(input.kind, input.key, input.ops, input.baseFingerprint, input.baseBody, input.updatedAt)
      .run();
  }

  async delete(kind: BuiltinEditKind, key: string): Promise<void> {
    await this.db.delete(builtinEdits).where(and(eq(builtinEdits.kind, kind), eq(builtinEdits.key, key)));
  }
}
