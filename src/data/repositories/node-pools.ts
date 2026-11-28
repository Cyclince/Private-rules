import { asc, eq, inArray } from 'drizzle-orm';
import type { DatabasePort, DatabaseStatement } from '../../application/ports/database';
import { nodePoolBodySchema, type NodePoolBody, type NodePoolRecord } from '../../shared/schemas/pool';
import type { AppDatabase } from '../db';
import { nodePools } from '../schema';

export type NodePoolRow = typeof nodePools.$inferSelect;
export type NewNodePoolRow = typeof nodePools.$inferInsert;

function parseNodePoolBody(raw: string): NodePoolBody {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const validated = nodePoolBodySchema.safeParse(parsed);
    if (validated.success) return validated.data;
    const record =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    return {
      sources:
        record.sources === 'all' || Array.isArray(record.sources) ? (record.sources as NodePoolBody['sources']) : 'all',
      kind: typeof record.kind === 'string' ? (record.kind as NodePoolBody['kind']) : 'all',
      type: typeof record.type === 'string' ? (record.type as NodePoolBody['type']) : 'url-test',
      ...(typeof record.include === 'string' && record.include ? { include: record.include } : {}),
      ...(typeof record.exclude === 'string' && record.exclude ? { exclude: record.exclude } : {}),
      ...(typeof record.region === 'string' && record.region ? { region: record.region.toUpperCase() } : {}),
      ...(Array.isArray(record.members) && record.members.length > 0 ? { members: record.members as string[] } : {}),
      ...(record.test && typeof record.test === 'object' ? { test: record.test as NodePoolBody['test'] } : {}),
      hidden: typeof record.hidden === 'boolean' ? record.hidden : true,
    };
  } catch {
    return {
      sources: 'all',
      kind: 'all',
      type: 'url-test',
      hidden: true,
    };
  }
}

export function mapNodePoolRow(row: NodePoolRow): NodePoolRecord {
  const body = parseNodePoolBody(row.body);
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    ...(row.icon ? { icon: row.icon } : {}),
    sources: body.sources,
    ...(body.include !== undefined ? { include: body.include } : {}),
    ...(body.exclude !== undefined ? { exclude: body.exclude } : {}),
    ...(body.region !== undefined ? { region: body.region } : {}),
    kind: body.kind,
    type: body.type,
    ...(body.members !== undefined ? { members: body.members } : {}),
    ...(body.test !== undefined ? { test: body.test } : {}),
    hidden: body.hidden,
    origin: 'user',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function serializeNodePoolBody(pool: NodePoolBody): string {
  const body: NodePoolBody = {
    sources: Array.isArray(pool.sources) ? [...pool.sources] : 'all',
    ...(pool.include ? { include: pool.include } : {}),
    ...(pool.exclude ? { exclude: pool.exclude } : {}),
    ...(pool.region ? { region: pool.region.trim().toUpperCase() } : {}),
    kind: pool.kind,
    type: pool.type,
    ...(pool.members && pool.members.length > 0 ? { members: [...pool.members] } : {}),
    ...(pool.test ? { test: structuredClone(pool.test) } : {}),
    hidden: pool.hidden ?? true,
  };
  return JSON.stringify(body);
}

export class NodePoolsRepository {
  constructor(
    private readonly db: AppDatabase,
    private readonly rawDb: DatabasePort,
  ) {}

  async listAll(): Promise<NodePoolRecord[]> {
    const rows = await this.db.select().from(nodePools).orderBy(asc(nodePools.createdAt), asc(nodePools.id));
    return rows.map(mapNodePoolRow);
  }

  async findById(id: string): Promise<NodePoolRecord | null> {
    const rows = await this.db.select().from(nodePools).where(eq(nodePools.id, id)).limit(1);
    return rows[0] ? mapNodePoolRow(rows[0]) : null;
  }

  async findByIds(ids: readonly string[]): Promise<NodePoolRecord[]> {
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return [];
    const results: NodePoolRecord[] = [];
    const chunkSize = 50;
    for (let i = 0; i < unique.length; i += chunkSize) {
      const chunk = unique.slice(i, i + chunkSize);
      const rows = await this.db.select().from(nodePools).where(inArray(nodePools.id, chunk));
      results.push(...rows.map(mapNodePoolRow));
    }
    return results;
  }

  async findBySlug(slug: string): Promise<NodePoolRecord | null> {
    const rows = await this.db.select().from(nodePools).where(eq(nodePools.slug, slug)).limit(1);
    return rows[0] ? mapNodePoolRow(rows[0]) : null;
  }

  buildInsertStatement(row: NewNodePoolRow): DatabaseStatement {
    return this.rawDb
      .prepare(
        `INSERT INTO node_pools (id, slug, name, icon, body, origin, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(row.id, row.slug, row.name, row.icon ?? null, row.body, row.origin ?? 'user', row.createdAt, row.updatedAt);
  }

  async create(row: NewNodePoolRow): Promise<void> {
    await this.buildInsertStatement(row).run();
  }

  async update(
    id: string,
    patch: {
      name?: string;
      icon?: string | null;
      body?: string;
      updatedAt: string;
    },
  ): Promise<void> {
    const setPatch: Partial<Pick<NodePoolRow, 'name' | 'icon' | 'body' | 'updatedAt'>> = {
      updatedAt: patch.updatedAt,
    };
    if (patch.name !== undefined) setPatch.name = patch.name;
    if (patch.icon !== undefined) setPatch.icon = patch.icon;
    if (patch.body !== undefined) setPatch.body = patch.body;
    await this.db.update(nodePools).set(setPatch).where(eq(nodePools.id, id));
  }

  async deleteById(id: string): Promise<void> {
    await this.db.delete(nodePools).where(eq(nodePools.id, id));
  }
}
