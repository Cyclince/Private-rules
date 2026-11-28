import { BUILTIN_POOL_ENTRIES, getBuiltinPoolByKey, isBuiltinPoolRef } from '../builtin/pools';
import type { DatabasePort, DatabaseStatement } from '../application/ports/database';
import { id, slugify } from '../domain/rules/slug';
import {
  canonicalPoolFingerprint,
  matchBuiltinPoolKey,
  migrateTemplateBody,
  resolvePoolsFromRefs,
  type InferComplexityHints,
} from '../domain/templates/pools';
import type { NodePoolRecord } from '../shared/schemas/pool';
import {
  templateBodySchema,
  templateOverlaySchema,
  type NodePool,
  type TemplateBody,
} from '../shared/schemas/template';
import { applyOverlay } from '../domain/templates/overlay';
import { mapNodePoolRow, serializeNodePoolBody, type NodePoolRow } from './repositories/node-pools';

const FALLBACK_MIGRATION_BODY: TemplateBody = {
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

function parseRawTemplateBodyForMigration(
  raw: string,
  hints?: InferComplexityHints,
): {
  body: TemplateBody;
  alreadyHasPoolRefs: boolean;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return { body: structuredClone(FALLBACK_MIGRATION_BODY), alreadyHasPoolRefs: false };
  }

  const alreadyHasPoolRefs =
    Boolean(parsed) &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    Array.isArray((parsed as { poolRefs?: unknown }).poolRefs);

  const validated = templateBodySchema.safeParse(parsed);
  if (validated.success) {
    return {
      body: migrateTemplateBody(validated.data, hints),
      alreadyHasPoolRefs,
    };
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return {
      body: migrateTemplateBody({ ...FALLBACK_MIGRATION_BODY, ...(parsed as Partial<TemplateBody>) }, hints),
      alreadyHasPoolRefs,
    };
  }
  return { body: structuredClone(FALLBACK_MIGRATION_BODY), alreadyHasPoolRefs: false };
}

function allocateUniquePoolSlug(name: string, takenSlugs: Set<string>): string {
  const base = slugify(name).toLowerCase().slice(0, 48) || 'pool';
  const candidate = `${base}-${id().slice(-6).toLowerCase()}`;
  if (!takenSlugs.has(candidate)) {
    takenSlugs.add(candidate);
    return candidate;
  }
  let counter = 2;
  while (takenSlugs.has(`${base}-${counter}`)) {
    counter += 1;
  }
  const unique = `${base}-${counter}`;
  takenSlugs.add(unique);
  return unique;
}

export type PoolMigrationResult = {
  migratedTemplates: number;
  createdPools: number;
  reusedPools: number;
  builtinRefs: number;
};

/**
 * Step 3 of `0004` migration (application-layer idempotent task, shared by Node SQLite and Workers D1):
 * - Converts inline pools identical to a built-in static pool into `builtin:<key>` refs
 * - Creates deduplicated `node_pools` rows for non-builtin inline pools (keeping original name without suffix)
 * - Dual-writes `poolRefs` (and `poolLocalIds` if local ID differs) while preserving inline `pools`
 * - Writes one `reason='migrate'` snapshot per migrated template
 * - Reentrant: templates that already have `poolRefs` are skipped cleanly.
 */
export async function migrateTemplateInlinePools(database: DatabasePort): Promise<PoolMigrationResult> {
  const templateRows = await database
    .prepare(
      'SELECT id, slug, base_body, overlay, created_at, updated_at FROM templates ORDER BY created_at ASC, id ASC',
    )
    .all<{
      id: string;
      slug: string;
      base_body: string;
      overlay: string;
      created_at: string;
      updated_at: string;
    }>();

  const candidates: Array<{
    id: string;
    slug: string;
    body: TemplateBody;
    overlayRaw: string;
    createdAt: string;
    updatedAt: string;
  }> = [];

  for (const row of templateRows.results ?? []) {
    const parsed = parseRawTemplateBodyForMigration(row.base_body, { slug: row.slug });
    if (parsed.alreadyHasPoolRefs) continue;
    candidates.push({
      id: row.id,
      slug: row.slug,
      body: parsed.body,
      overlayRaw: row.overlay,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  if (candidates.length === 0) {
    return { migratedTemplates: 0, createdPools: 0, reusedPools: 0, builtinRefs: 0 };
  }

  const existingPoolRows = await database
    .prepare(
      'SELECT id, slug, name, icon, body, origin, created_at, updated_at FROM node_pools ORDER BY created_at ASC, id ASC',
    )
    .all<NodePoolRow>();

  const takenSlugs = new Set<string>();
  const poolByFingerprint = new Map<string, NodePoolRecord>();
  const customPoolsById = new Map<string, NodePoolRecord>();

  for (const row of existingPoolRows.results ?? []) {
    takenSlugs.add(row.slug.toLowerCase());
    const mapped = mapNodePoolRow(row);
    customPoolsById.set(mapped.id, mapped);
    const fp = canonicalPoolFingerprint(mapped);
    if (!poolByFingerprint.has(fp)) {
      poolByFingerprint.set(fp, mapped);
    }
  }

  const statements: DatabaseStatement[] = [];
  const timestamp = new Date().toISOString();
  let createdPools = 0;
  let reusedPools = 0;
  let builtinRefs = 0;

  for (const tpl of candidates) {
    const inlinePools: NodePool[] = tpl.body.pools ?? [];
    const poolRefs: string[] = [];
    const poolLocalIds: Record<string, string> = {};

    for (const pool of inlinePools) {
      const builtinKey = matchBuiltinPoolKey(pool, BUILTIN_POOL_ENTRIES);
      if (builtinKey) {
        const ref = `builtin:${builtinKey}`;
        poolRefs.push(ref);
        builtinRefs += 1;
        continue;
      }

      const fp = canonicalPoolFingerprint(pool);
      let targetPool = poolByFingerprint.get(fp);
      if (targetPool) {
        reusedPools += 1;
      } else {
        const newPoolId = id('pool');
        const newSlug = allocateUniquePoolSlug(pool.name, takenSlugs);
        const bodyJson = serializeNodePoolBody({
          sources: pool.sources,
          ...(pool.include ? { include: pool.include } : {}),
          ...(pool.exclude ? { exclude: pool.exclude } : {}),
          ...(pool.region ? { region: pool.region } : {}),
          kind: pool.kind,
          type: pool.type,
          ...(pool.members ? { members: pool.members } : {}),
          ...(pool.test ? { test: pool.test } : {}),
          hidden: pool.hidden ?? true,
        });
        const createdAt = tpl.createdAt || timestamp;
        const updatedAt = tpl.updatedAt || createdAt;
        statements.push(
          database
            .prepare(
              `INSERT INTO node_pools (id, slug, name, icon, body, origin, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(newPoolId, newSlug, pool.name, pool.icon ?? null, bodyJson, 'user', createdAt, updatedAt),
        );
        targetPool = {
          id: newPoolId,
          slug: newSlug,
          name: pool.name,
          ...(pool.icon ? { icon: pool.icon } : {}),
          sources: pool.sources,
          ...(pool.include ? { include: pool.include } : {}),
          ...(pool.exclude ? { exclude: pool.exclude } : {}),
          ...(pool.region ? { region: pool.region } : {}),
          kind: pool.kind,
          type: pool.type,
          ...(pool.members ? { members: pool.members } : {}),
          ...(pool.test ? { test: pool.test } : {}),
          hidden: pool.hidden ?? true,
          origin: 'user',
          createdAt,
          updatedAt,
        };
        poolByFingerprint.set(fp, targetPool);
        customPoolsById.set(newPoolId, targetPool);
        createdPools += 1;
      }

      poolRefs.push(targetPool.id);
      if (pool.id !== targetPool.id) {
        poolLocalIds[targetPool.id] = pool.id;
      }
    }

    const resolvedPools = resolvePoolsFromRefs({
      poolRefs,
      poolLocalIds: Object.keys(poolLocalIds).length > 0 ? poolLocalIds : undefined,
      customPoolsById,
      fallbackInlinePools: inlinePools,
      lookupBuiltinPool: getBuiltinPoolByKey,
    });

    const nextBaseBody: TemplateBody = {
      ...tpl.body,
      poolRefs,
      ...(Object.keys(poolLocalIds).length > 0 ? { poolLocalIds } : {}),
      pools: resolvedPools,
    };

    statements.push(
      database.prepare('UPDATE templates SET base_body = ? WHERE id = ?').bind(JSON.stringify(nextBaseBody), tpl.id),
    );

    let parsedOverlay: ReturnType<typeof templateOverlaySchema.parse> = [];
    try {
      const overlayRes = templateOverlaySchema.safeParse(JSON.parse(tpl.overlayRaw));
      if (overlayRes.success) parsedOverlay = overlayRes.data;
    } catch {
      parsedOverlay = [];
    }

    const resolvedSnapshotBody = applyOverlay(nextBaseBody, parsedOverlay).resolved;
    const snapCreatedAt = tpl.updatedAt || tpl.createdAt || timestamp;
    statements.push(
      database
        .prepare(
          `INSERT OR IGNORE INTO snapshots (id, kind, object_id, created_at, reason, summary, body, pinned)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          `pool-migrate:${tpl.id}`,
          'template',
          tpl.id,
          snapCreatedAt,
          'migrate',
          '迁移节点池引用',
          JSON.stringify(resolvedSnapshotBody),
          0,
        ),
    );
  }

  if (statements.length > 0) {
    // Execute in bounded chunks so D1 batch limits are respected on large DBs.
    const chunkSize = 80;
    for (let i = 0; i < statements.length; i += chunkSize) {
      await database.batch(statements.slice(i, i + chunkSize));
    }
  }

  return {
    migratedTemplates: candidates.length,
    createdPools,
    reusedPools,
    builtinRefs,
  };
}

/** Collects all non-builtin `poolRefs` referenced by a parsed template body. */
export function collectCustomPoolRefs(body: Pick<TemplateBody, 'poolRefs'>): string[] {
  if (!body.poolRefs) return [];
  return body.poolRefs.filter((ref) => !isBuiltinPoolRef(ref));
}
