import { and, desc, eq } from 'drizzle-orm';
import type { DatabasePort, DatabaseStatement } from '../../application/ports/database';
import { isBuiltinPoolRef } from '../../builtin/pools';
import { getRegisteredBuiltinPoolByKey } from '../../builtin/registry';
import { applyBuiltinEditOps, canonicalBuiltinJson } from '../../domain/builtin-edits';
import {
  migrateTemplateBody,
  resolvePoolsFromRefs,
  serializeTemplateBodyForStorage,
  type InferComplexityHints,
} from '../../domain/templates/pools';
import { AppError } from '../../shared/errors';
import type { NodePoolRecord } from '../../shared/schemas/pool';
import {
  nodePoolSchema,
  templateBodySchema,
  templateOverlaySchema,
  templateUpstreamMetaSchema,
  type NodePool,
  type TemplateBaseKind,
  type TemplateBody,
  type TemplateOverlay,
  type TemplateRecord,
  type TemplateUpstreamMeta,
} from '../../shared/schemas/template';
import type { AppDatabase } from '../db';
import { templates, templateVersions } from '../schema';
import { BuiltinEditsRepository } from './builtin-edits';
import { NodePoolsRepository } from './node-pools';

export const TEMPLATE_VERSION_RETENTION = 50;

export type TemplateRow = typeof templates.$inferSelect;
export type NewTemplateRow = typeof templates.$inferInsert;
export type TemplateVersionRow = typeof templateVersions.$inferSelect;

export type TemplateVersionSummary = {
  templateId: string;
  version: number;
  note: string;
  createdAt: string;
};

export type TemplateVersionRecord = TemplateVersionSummary & {
  resolvedBody: TemplateBody;
};

const EMPTY_FALLBACK_BODY: TemplateBody = {
  slots: [],
  pools: [],
  complexity: 'advanced',
  cards: [],
  groupMode: 'select',
  final: { kind: 'builtin', id: 'DIRECT' },
  output: 'full',
  dns: { mode: 'fake-ip' },
  modules: [],
};

function parseTemplateBody(raw: string, hints?: InferComplexityHints): TemplateBody {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const validated = templateBodySchema.safeParse(parsed);
    if (validated.success) {
      return migrateTemplateBody(validated.data, hints);
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return migrateTemplateBody({ ...EMPTY_FALLBACK_BODY, ...(parsed as Partial<TemplateBody>) }, hints);
    }
    return structuredClone(EMPTY_FALLBACK_BODY);
  } catch {
    return structuredClone(EMPTY_FALLBACK_BODY);
  }
}

function normalizeBodyJsonForStorage(raw: string, hints?: InferComplexityHints): string {
  return serializeTemplateBodyForStorage(parseTemplateBody(raw, hints), hints);
}

function parseTemplateOverlay(raw: string): TemplateOverlay {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const validated = templateOverlaySchema.safeParse(parsed);
    return validated.success ? validated.data : [];
  } catch {
    return [];
  }
}

function parseUpstreamMeta(raw: string | null | undefined): TemplateUpstreamMeta | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    const validated = templateUpstreamMetaSchema.safeParse(parsed);
    return validated.success ? validated.data : undefined;
  } catch {
    return undefined;
  }
}

function normalizeUpstreamMetaJson(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parsed = parseUpstreamMeta(raw);
  return parsed ? JSON.stringify(parsed) : null;
}

export function mapTemplateRow(row: TemplateRow): TemplateRecord {
  const upstreamMeta = parseUpstreamMeta(row.upstreamMeta);
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    baseKind: row.baseKind as TemplateBaseKind,
    baseSourceUrl: row.baseSourceUrl ?? undefined,
    ...(upstreamMeta ? { upstreamMeta } : {}),
    baseBody: parseTemplateBody(row.baseBody, { slug: row.slug }),
    overlay: parseTemplateOverlay(row.overlay),
    currentVersion: row.currentVersion,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapTemplateVersionRow(row: TemplateVersionRow): TemplateVersionRecord {
  return {
    templateId: row.templateId,
    version: row.version,
    resolvedBody: parseTemplateBody(row.resolvedBody),
    note: row.note,
    createdAt: row.createdAt,
  };
}

export class TemplatesRepository {
  private readonly nodePoolsRepo: NodePoolsRepository;
  private readonly builtinEditsRepo: BuiltinEditsRepository;

  constructor(
    private readonly db: AppDatabase,
    private readonly rawDb: DatabasePort,
  ) {
    this.nodePoolsRepo = new NodePoolsRepository(db, rawDb);
    this.builtinEditsRepo = new BuiltinEditsRepository(db, rawDb);
  }

  private async resolvePoolRefsOnRecords(records: TemplateRecord[]): Promise<TemplateRecord[]> {
    const customPoolIds: string[] = [];
    let hasAnyPoolRefs = false;
    let hasAnyBuiltinPoolRefs = false;
    for (const record of records) {
      if (!record.baseBody.poolRefs) continue;
      hasAnyPoolRefs = true;
      for (const ref of record.baseBody.poolRefs) {
        if (isBuiltinPoolRef(ref)) {
          hasAnyBuiltinPoolRefs = true;
        } else {
          customPoolIds.push(ref);
        }
      }
    }
    if (!hasAnyPoolRefs) return records;

    const [customPools, poolEdits] = await Promise.all([
      customPoolIds.length > 0 ? this.nodePoolsRepo.findByIds(customPoolIds) : Promise.resolve([]),
      hasAnyBuiltinPoolRefs ? this.builtinEditsRepo.listByKind('pool') : Promise.resolve([]),
    ]);
    const customPoolsById = new Map<string, NodePoolRecord>(customPools.map((pool) => [pool.id, pool]));

    let lookupBuiltinPool: (key: string) => NodePool | undefined = getRegisteredBuiltinPoolByKey;
    if (poolEdits.length > 0) {
      const effectiveByKey = new Map<string, NodePool>();
      for (const edit of poolEdits) {
        const currentBase = getRegisteredBuiltinPoolByKey(edit.key);
        if (!currentBase) continue;
        if (edit.ops.length === 0) {
          effectiveByKey.set(edit.key, currentBase);
          continue;
        }
        let activeBase = currentBase;
        const digest = await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(canonicalBuiltinJson(currentBase)),
        );
        const currentFingerprint = Array.from(new Uint8Array(digest), (byte) =>
          byte.toString(16).padStart(2, '0'),
        ).join('');
        if (edit.baseFingerprint !== currentFingerprint) {
          const parsedBase = nodePoolSchema.safeParse(edit.baseBody);
          if (parsedBase.success) {
            activeBase = parsedBase.data;
          }
        }
        const applied = applyBuiltinEditOps('pool', activeBase, edit.ops);
        effectiveByKey.set(edit.key, applied.ok ? applied.resolved : activeBase);
      }
      lookupBuiltinPool = (key: string) => effectiveByKey.get(key) ?? getRegisteredBuiltinPoolByKey(key);
    }

    for (const record of records) {
      if (!record.baseBody.poolRefs) continue;
      record.baseBody = {
        ...record.baseBody,
        pools: resolvePoolsFromRefs({
          poolRefs: record.baseBody.poolRefs,
          poolLocalIds: record.baseBody.poolLocalIds,
          customPoolsById,
          fallbackInlinePools: record.baseBody.pools,
          lookupBuiltinPool,
        }),
      };
    }
    return records;
  }

  async listAll(): Promise<TemplateRecord[]> {
    const rows = await this.db.select().from(templates).orderBy(desc(templates.updatedAt), desc(templates.createdAt));
    return this.resolvePoolRefsOnRecords(rows.map(mapTemplateRow));
  }

  async findById(id: string): Promise<TemplateRecord | null> {
    const rows = await this.db.select().from(templates).where(eq(templates.id, id)).limit(1);
    if (!rows[0]) return null;
    const [resolved] = await this.resolvePoolRefsOnRecords([mapTemplateRow(rows[0])]);
    return resolved ?? null;
  }

  async findBySlug(slug: string): Promise<TemplateRecord | null> {
    const rows = await this.db.select().from(templates).where(eq(templates.slug, slug)).limit(1);
    if (!rows[0]) return null;
    const [resolved] = await this.resolvePoolRefsOnRecords([mapTemplateRow(rows[0])]);
    return resolved ?? null;
  }

  buildCreateStatement(template: NewTemplateRow): DatabaseStatement {
    const hints: InferComplexityHints = { slug: template.slug };
    const normalizedBaseBody = normalizeBodyJsonForStorage(template.baseBody, hints);
    const normalizedUpstreamMeta = normalizeUpstreamMetaJson(template.upstreamMeta);
    return this.rawDb
      .prepare(
        `INSERT INTO templates
          (id, slug, name, description, base_kind, base_source_url, upstream_meta, base_body, overlay, current_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        template.id,
        template.slug,
        template.name,
        template.description ?? '',
        template.baseKind,
        template.baseSourceUrl ?? null,
        normalizedUpstreamMeta,
        normalizedBaseBody,
        template.overlay ?? '[]',
        template.currentVersion ?? 1,
        template.createdAt,
        template.updatedAt,
      );
  }

  /** Creates a template row (`template_versions` is read-only since beta.4 P1a). */
  async create(template: NewTemplateRow): Promise<void> {
    await this.buildCreateStatement(template).run();
  }

  /** Atomically creates a template row and its initial snapshot in a single DB batch. */
  async createWithSnapshot(template: NewTemplateRow, snapshotStmt: DatabaseStatement): Promise<void> {
    await this.rawDb.batch([this.buildCreateStatement(template), snapshotStmt]);
  }

  buildSaveSnapshotStateStatement(input: {
    id: string;
    slug: string;
    name: string;
    description: string;
    baseKind: TemplateBaseKind;
    baseSourceUrl: string | null;
    upstreamMeta?: string | null;
    baseBody: string;
    overlay: string;
    updatedAt: string;
    expectedUpdatedAt?: string;
  }): DatabaseStatement {
    const hints: InferComplexityHints = { slug: input.slug };
    const normalizedBaseBody = normalizeBodyJsonForStorage(input.baseBody, hints);
    const hasExpected = input.expectedUpdatedAt !== undefined;
    const whereClause = hasExpected ? 'WHERE id = ? AND updated_at = ?' : 'WHERE id = ?';

    if (input.upstreamMeta !== undefined) {
      const normalizedUpstreamMeta = normalizeUpstreamMetaJson(input.upstreamMeta);
      const params: unknown[] = [
        input.slug,
        input.name,
        input.description,
        input.baseKind,
        input.baseSourceUrl,
        normalizedUpstreamMeta,
        normalizedBaseBody,
        input.overlay,
        input.updatedAt,
        input.id,
      ];
      if (hasExpected) params.push(input.expectedUpdatedAt);
      return this.rawDb
        .prepare(
          `UPDATE templates
           SET slug = ?, name = ?, description = ?, base_kind = ?, base_source_url = ?, upstream_meta = ?, base_body = ?, overlay = ?, updated_at = ?
           ${whereClause}`,
        )
        .bind(...params);
    }

    const params: unknown[] = [
      input.slug,
      input.name,
      input.description,
      input.baseKind,
      input.baseSourceUrl,
      normalizedBaseBody,
      input.overlay,
      input.updatedAt,
      input.id,
    ];
    if (hasExpected) params.push(input.expectedUpdatedAt);
    return this.rawDb
      .prepare(
        `UPDATE templates
         SET slug = ?, name = ?, description = ?, base_kind = ?, base_source_url = ?, base_body = ?, overlay = ?, updated_at = ?
         ${whereClause}`,
      )
      .bind(...params);
  }

  /**
   * Updates a template row without modifying `current_version` or writing
   * `template_versions` (both are read-only since beta.4 P1a; callers record
   * timestamp snapshots via `src/application/snapshots`).
   */
  async saveSnapshotState(input: {
    id: string;
    slug: string;
    name: string;
    description: string;
    baseKind: TemplateBaseKind;
    baseSourceUrl: string | null;
    upstreamMeta?: string | null;
    baseBody: string;
    overlay: string;
    updatedAt: string;
    expectedUpdatedAt?: string;
  }): Promise<void> {
    const result = await this.buildSaveSnapshotStateStatement(input).run();
    if (input.expectedUpdatedAt !== undefined && (result.changes ?? 0) === 0) {
      throw new AppError('TEMPLATE_CONFLICT', '模板已被其他操作更新，请刷新后重试。');
    }
  }

  /** Atomically updates template state and inserts a timestamp snapshot in a single DB batch. */
  async saveSnapshotStateWithSnapshot(
    input: {
      id: string;
      slug: string;
      name: string;
      description: string;
      baseKind: TemplateBaseKind;
      baseSourceUrl: string | null;
      upstreamMeta?: string | null;
      baseBody: string;
      overlay: string;
      updatedAt: string;
      expectedUpdatedAt?: string;
    },
    snapshotStmt: DatabaseStatement,
  ): Promise<void> {
    const results = await this.rawDb.batch([this.buildSaveSnapshotStateStatement(input), snapshotStmt]);
    if (input.expectedUpdatedAt !== undefined && (results[0]?.changes ?? 0) === 0) {
      throw new AppError('TEMPLATE_CONFLICT', '模板已被其他操作更新，请刷新后重试。');
    }
  }

  /** Updates only `upstream_meta` (e.g. during upstream check) without mutating `base_body` or `overlay`. */
  async updateUpstreamMeta(
    id: string,
    upstreamMeta: TemplateUpstreamMeta | null,
    expectedUpdatedAt?: string,
  ): Promise<boolean> {
    const serialized = upstreamMeta ? JSON.stringify(upstreamMeta) : null;
    if (expectedUpdatedAt !== undefined) {
      const result = await this.rawDb
        .prepare('UPDATE templates SET upstream_meta = ? WHERE id = ? AND updated_at = ?')
        .bind(serialized, id, expectedUpdatedAt)
        .run();
      return (result.changes ?? 0) > 0;
    }
    const result = await this.rawDb
      .prepare('UPDATE templates SET upstream_meta = ? WHERE id = ?')
      .bind(serialized, id)
      .run();
    return (result.changes ?? 0) > 0;
  }

  async listVersions(templateId: string, limit = TEMPLATE_VERSION_RETENTION): Promise<TemplateVersionSummary[]> {
    return this.db
      .select({
        templateId: templateVersions.templateId,
        version: templateVersions.version,
        note: templateVersions.note,
        createdAt: templateVersions.createdAt,
      })
      .from(templateVersions)
      .where(eq(templateVersions.templateId, templateId))
      .orderBy(desc(templateVersions.version))
      .limit(limit);
  }

  async findVersion(templateId: string, version: number): Promise<TemplateVersionRecord | null> {
    const rows = await this.db
      .select()
      .from(templateVersions)
      .where(and(eq(templateVersions.templateId, templateId), eq(templateVersions.version, version)))
      .limit(1);
    return rows[0] ? mapTemplateVersionRow(rows[0]) : null;
  }

  async countVersions(templateId: string): Promise<number> {
    const rows = await this.db
      .select({ version: templateVersions.version })
      .from(templateVersions)
      .where(eq(templateVersions.templateId, templateId));
    return rows.length;
  }

  async deleteById(id: string): Promise<void> {
    await this.db.delete(templates).where(eq(templates.id, id));
  }
}
