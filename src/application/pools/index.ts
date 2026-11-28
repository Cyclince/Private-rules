import {
  BUILTIN_POOL_ENTRIES,
  getBuiltinPoolByKey,
  isBuiltinPoolRef,
  parseBuiltinPoolRef,
  toBuiltinPoolRef,
} from '../../builtin/pools';
import { createRepositories, serializeNodePoolBody } from '../../data/repositories';
import { id, slugify } from '../../domain/rules/slug';
import { diffSnapshotObjects, summarizeChangedFields } from '../../domain/snapshots';
import {
  applyOverlay,
  canonicalPoolFingerprint,
  matchBuiltinPoolKey,
  migrateTemplateBody,
  nodePoolRecordToNodePool,
  normalizeNodePool,
  resolvePoolsFromRefs,
  serializeTemplateBodyForStorage,
  type InferComplexityHints,
} from '../../domain/templates';
import { AppError } from '../../shared/errors';
import {
  nodePoolBodySchema,
  type CreateNodePoolInput,
  type NodePoolBody,
  type NodePoolOrigin,
  type NodePoolRecord,
  type UpdateNodePoolInput,
} from '../../shared/schemas/pool';
import type { SnapshotReason } from '../../shared/schemas/snapshot';
import type { NodePool, TemplateBody, TemplateRecord } from '../../shared/schemas/template';
import type { Env } from '../../types';
import type { DatabaseStatement } from '../ports/database';
import { now } from '../rulesets';
import { recordSnapshot } from '../snapshots';

export type PoolUsageRef = {
  id: string;
  name: string;
};

export type PoolApiItem = {
  id: string;
  poolId: string;
  slug: string;
  name: string;
  icon?: string;
  sources: NodePool['sources'];
  include?: string;
  exclude?: string;
  region?: string;
  kind: NodePool['kind'];
  type: NodePool['type'];
  members?: string[];
  test?: NodePool['test'];
  hidden: boolean;
  origin: NodePoolOrigin;
  edited: boolean;
  usedBy: PoolUsageRef[];
  createdAt?: string;
  updatedAt?: string;
};

export function poolSnapshotBody(
  pool: Pick<
    NodePoolRecord,
    'name' | 'icon' | 'sources' | 'include' | 'exclude' | 'region' | 'kind' | 'type' | 'members' | 'test' | 'hidden'
  >,
) {
  return {
    name: pool.name,
    ...(pool.icon !== undefined ? { icon: pool.icon } : {}),
    sources: pool.sources,
    ...(pool.include !== undefined ? { include: pool.include } : {}),
    ...(pool.exclude !== undefined ? { exclude: pool.exclude } : {}),
    ...(pool.region !== undefined ? { region: pool.region } : {}),
    kind: pool.kind,
    type: pool.type,
    ...(pool.members !== undefined ? { members: pool.members } : {}),
    ...(pool.test !== undefined ? { test: pool.test } : {}),
    hidden: pool.hidden,
  };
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

function buildUsageByPoolId(templates: readonly TemplateRecord[]): Map<string, PoolUsageRef[]> {
  const usageMap = new Map<string, PoolUsageRef[]>();
  for (const tpl of templates) {
    const refSet = new Set<string>();
    if (tpl.baseBody.poolRefs) {
      for (const ref of tpl.baseBody.poolRefs) {
        refSet.add(ref);
      }
    } else {
      for (const pool of tpl.baseBody.pools ?? []) {
        const builtinKey = matchBuiltinPoolKey(pool);
        refSet.add(builtinKey ? toBuiltinPoolRef(builtinKey) : pool.id);
      }
    }
    for (const ref of refSet) {
      const list = usageMap.get(ref) ?? [];
      list.push({ id: tpl.id, name: tpl.name });
      usageMap.set(ref, list);
    }
  }
  return usageMap;
}

function toBuiltinPoolApiItem(key: string, ref: string, pool: NodePool, usedBy: PoolUsageRef[]): PoolApiItem {
  return {
    id: ref,
    poolId: pool.id,
    slug: key,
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
    origin: 'builtin',
    edited: false,
    usedBy,
  };
}

function toUserPoolApiItem(record: NodePoolRecord, usedBy: PoolUsageRef[]): PoolApiItem {
  return {
    id: record.id,
    poolId: record.id,
    slug: record.slug,
    name: record.name,
    ...(record.icon ? { icon: record.icon } : {}),
    sources: record.sources,
    ...(record.include ? { include: record.include } : {}),
    ...(record.exclude ? { exclude: record.exclude } : {}),
    ...(record.region ? { region: record.region } : {}),
    kind: record.kind,
    type: record.type,
    ...(record.members ? { members: record.members } : {}),
    ...(record.test ? { test: record.test } : {}),
    hidden: record.hidden,
    origin: 'user',
    edited: false,
    usedBy,
    ...(record.createdAt ? { createdAt: record.createdAt } : {}),
    ...(record.updatedAt ? { updatedAt: record.updatedAt } : {}),
  };
}

export async function listPools(env: Env): Promise<{ pools: PoolApiItem[] }> {
  const repos = createRepositories(env.DB);
  const [userPools, templates] = await Promise.all([repos.nodePools.listAll(), repos.templates.listAll()]);
  const usageMap = buildUsageByPoolId(templates);

  const builtins = BUILTIN_POOL_ENTRIES.map((entry) =>
    toBuiltinPoolApiItem(entry.key, entry.ref, entry.pool, usageMap.get(entry.ref) ?? []),
  );
  const custom = userPools.map((row) => toUserPoolApiItem(row, usageMap.get(row.id) ?? []));

  return { pools: [...builtins, ...custom] };
}

export async function getPoolById(env: Env, poolId: string): Promise<PoolApiItem> {
  const repos = createRepositories(env.DB);
  if (isBuiltinPoolRef(poolId)) {
    const key = parseBuiltinPoolRef(poolId);
    const builtin = key ? getBuiltinPoolByKey(key) : undefined;
    if (!key || !builtin) {
      throw new AppError('NOT_FOUND', `内置节点池 ${poolId} 不存在。`);
    }
    const templates = await repos.templates.listAll();
    const usageMap = buildUsageByPoolId(templates);
    return toBuiltinPoolApiItem(key, poolId, builtin, usageMap.get(poolId) ?? []);
  }

  const record = await repos.nodePools.findById(poolId);
  if (!record) {
    throw new AppError('NOT_FOUND', '节点池不存在。');
  }
  const templates = await repos.templates.listAll();
  const usageMap = buildUsageByPoolId(templates);
  return toUserPoolApiItem(record, usageMap.get(record.id) ?? []);
}

export async function createPool(env: Env, input: CreateNodePoolInput): Promise<PoolApiItem> {
  const repos = createRepositories(env.DB);
  const existing = await repos.nodePools.listAll();
  const takenSlugs = new Set(existing.map((item) => item.slug.toLowerCase()));
  const poolId = id('pool');
  const slug = allocateUniquePoolSlug(input.name, takenSlugs);
  const timestamp = now();

  const validatedBody = nodePoolBodySchema.parse({
    sources: input.sources ?? 'all',
    ...(input.include !== undefined ? { include: input.include } : {}),
    ...(input.exclude !== undefined ? { exclude: input.exclude } : {}),
    ...(input.region !== undefined ? { region: input.region } : {}),
    kind: input.kind,
    type: input.type,
    ...(input.members !== undefined ? { members: input.members } : {}),
    ...(input.test !== undefined ? { test: input.test } : {}),
    hidden: input.hidden ?? true,
  });

  await repos.nodePools.create({
    id: poolId,
    slug,
    name: input.name.trim(),
    icon: input.icon?.trim() || null,
    body: serializeNodePoolBody(validatedBody),
    origin: 'user',
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  const created = await repos.nodePools.findById(poolId);
  if (!created) throw new AppError('INTERNAL', '创建节点池失败。');

  await recordSnapshot(env, {
    kind: 'pool',
    objectId: created.id,
    reason: 'save',
    body: poolSnapshotBody(created),
    summary: '初始创建',
    createdAt: timestamp,
  });

  return toUserPoolApiItem(created, []);
}

/**
 * Propagates a user pool modification (or snapshot restore) into every template that
 * references `pool.id` via `poolRefs`, keeping dual-written `base_body.pools` in sync
 * and recording one template snapshot per affected template.
 */
export async function syncTemplatesReferencingPool(
  env: Env,
  pool: NodePoolRecord,
  options: {
    snapshotSummary: string;
    snapshotReason?: SnapshotReason;
    timestamp?: string;
  },
): Promise<{ updatedTemplateIds: string[] }> {
  const repos = createRepositories(env.DB);
  const allTemplates = await repos.templates.listAll();
  const timestamp = options.timestamp ?? now();
  const updatedTemplateIds: string[] = [];

  for (const tpl of allTemplates) {
    if (!tpl.baseBody.poolRefs?.includes(pool.id)) continue;

    // `repos.templates.listAll()` already resolved `tpl.baseBody.pools` from the latest `node_pools` rows.
    const nextBaseBody: TemplateBody = {
      ...tpl.baseBody,
      pools: tpl.baseBody.pools ?? [],
    };
    const storedBaseBodyJson = serializeTemplateBodyForStorage(nextBaseBody, { slug: tpl.slug });
    const resolvedBody = applyOverlay(nextBaseBody, tpl.overlay).resolved;

    await repos.templates.saveSnapshotState({
      id: tpl.id,
      slug: tpl.slug,
      name: tpl.name,
      description: tpl.description,
      baseKind: tpl.baseKind,
      baseSourceUrl: tpl.baseSourceUrl ?? null,
      baseBody: storedBaseBodyJson,
      overlay: JSON.stringify(tpl.overlay),
      updatedAt: timestamp,
    });

    await recordSnapshot(env, {
      kind: 'template',
      objectId: tpl.id,
      reason: options.snapshotReason ?? 'save',
      body: resolvedBody,
      summary: options.snapshotSummary,
      createdAt: timestamp,
    });

    updatedTemplateIds.push(tpl.id);
  }

  return { updatedTemplateIds };
}

export async function updatePool(
  env: Env,
  poolId: string,
  patch: UpdateNodePoolInput,
): Promise<{ pool: PoolApiItem; updatedTemplateIds: string[] }> {
  if (isBuiltinPoolRef(poolId)) {
    throw new AppError('VALIDATION_FAILED', '内置池的修改在后续版本提供。');
  }

  const repos = createRepositories(env.DB);
  const existing = await repos.nodePools.findById(poolId);
  if (!existing) {
    throw new AppError('NOT_FOUND', '节点池不存在。');
  }

  const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
  if (!nextName) {
    throw new AppError('VALIDATION_FAILED', '节点池名称不能为空。');
  }
  const nextIcon = patch.icon === undefined ? (existing.icon ?? null) : patch.icon?.trim() || null;

  const mergedBodyInput = {
    sources: patch.sources ?? existing.sources,
    include: patch.include === undefined ? existing.include : (patch.include ?? undefined),
    exclude: patch.exclude === undefined ? existing.exclude : (patch.exclude ?? undefined),
    region: patch.region === undefined ? existing.region : (patch.region ?? undefined),
    kind: patch.kind ?? existing.kind,
    type: patch.type ?? existing.type,
    members: patch.members === undefined ? existing.members : (patch.members ?? undefined),
    test: patch.test === undefined ? existing.test : (patch.test ?? undefined),
    hidden: patch.hidden ?? existing.hidden,
  };

  const validatedBody = nodePoolBodySchema.safeParse(mergedBodyInput);
  if (!validatedBody.success) {
    throw new AppError('VALIDATION_FAILED', validatedBody.error.issues[0]?.message ?? '节点池参数无效。', {
      issues: validatedBody.error.issues,
    });
  }

  const timestamp = now();
  await repos.nodePools.update(existing.id, {
    name: nextName,
    icon: nextIcon,
    body: serializeNodePoolBody(validatedBody.data),
    updatedAt: timestamp,
  });

  const updated = await repos.nodePools.findById(existing.id);
  if (!updated) throw new AppError('NOT_FOUND', '节点池不存在。');

  const changedFields = diffSnapshotObjects(poolSnapshotBody(existing), poolSnapshotBody(updated)).changedFields;
  await recordSnapshot(env, {
    kind: 'pool',
    objectId: updated.id,
    reason: 'save',
    body: poolSnapshotBody(updated),
    summary: summarizeChangedFields(changedFields),
    createdAt: timestamp,
  });

  const { updatedTemplateIds } = await syncTemplatesReferencingPool(env, updated, {
    snapshotSummary: `节点池「${updated.name}」已修改`,
    timestamp,
  });

  const allTemplates = await repos.templates.listAll();
  const usageMap = buildUsageByPoolId(allTemplates);

  return {
    pool: toUserPoolApiItem(updated, usageMap.get(updated.id) ?? []),
    updatedTemplateIds,
  };
}

export async function deletePool(env: Env, poolId: string): Promise<{ deletedId: string }> {
  if (isBuiltinPoolRef(poolId)) {
    throw new AppError('VALIDATION_FAILED', '内置池的修改在后续版本提供。');
  }

  const repos = createRepositories(env.DB);
  const existing = await repos.nodePools.findById(poolId);
  if (!existing) {
    throw new AppError('NOT_FOUND', '节点池不存在。');
  }

  const templates = await repos.templates.listAll();
  const usedBy = buildUsageByPoolId(templates).get(existing.id) ?? [];
  if (usedBy.length > 0) {
    throw new AppError('CONFLICT', '该节点池仍被模板引用，请先移除引用后再删除。', {
      usedBy,
    });
  }

  await repos.nodePools.deleteById(existing.id);
  return { deletedId: existing.id };
}

function canonicalPoolsListFingerprint(pools?: readonly NodePool[]): string {
  if (!pools || pools.length === 0) return '[]';
  return JSON.stringify(pools.map((p) => `${p.id}:${canonicalPoolFingerprint(p)}`));
}

function sameStringArray(a?: readonly string[], b?: readonly string[]): boolean {
  if (!a && !b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((item, idx) => item === b[idx]);
}

/**
 * Prepares a `TemplateBody` for persistence with dual-write (`poolRefs` + resolved inline `pools`):
 * - If `poolRefs` is provided and authoritative (created with `poolRefs` or `poolRefs` changed / `pools` unchanged),
 *   validates all refs against `BUILTIN_POOL_BY_KEY` and `node_pools`, and resolves `pools`.
 * - Otherwise (e.g. `quickCreateTemplate`, `patchSimpleTemplateView`, `importTemplate`, or inline `pools` edits),
 *   syncs `poolRefs` from `pools` by matching built-in pools (`builtin:<key>`) and deduplicating/creating
 *   `node_pools` rows while preserving inline `pools`.
 */
export async function prepareTemplatePoolsForSave(
  env: Env,
  inputBody: TemplateBody,
  options: {
    existingBody?: TemplateBody;
    hints?: InferComplexityHints;
    /** When supplied, new `node_pools` INSERT statements are appended here instead of running immediately. */
    batchPoolStatements?: DatabaseStatement[];
    timestamp?: string;
  } = {},
): Promise<TemplateBody> {
  const repos = createRepositories(env.DB);
  const normalized = migrateTemplateBody(inputBody, options.hints);
  const existingBody = options.existingBody;

  const hasPoolRefs = Array.isArray(inputBody.poolRefs);
  const poolRefsChanged = hasPoolRefs && !sameStringArray(inputBody.poolRefs, existingBody?.poolRefs);
  const poolsChanged = existingBody
    ? canonicalPoolsListFingerprint(normalized.pools) !== canonicalPoolsListFingerprint(existingBody.pools)
    : (normalized.pools?.length ?? 0) > 0;

  if (hasPoolRefs && (!poolsChanged || poolRefsChanged)) {
    const refs = inputBody.poolRefs!;
    const customIds: string[] = [];
    for (const ref of refs) {
      if (isBuiltinPoolRef(ref)) {
        const key = parseBuiltinPoolRef(ref);
        if (!key || !getBuiltinPoolByKey(key)) {
          throw new AppError('VALIDATION_FAILED', `引用的内置节点池不存在：${ref}`);
        }
      } else {
        customIds.push(ref);
      }
    }
    const customRows = customIds.length > 0 ? await repos.nodePools.findByIds(customIds) : [];
    const customPoolsById = new Map<string, NodePoolRecord>(customRows.map((row) => [row.id, row]));
    for (const customId of customIds) {
      if (!customPoolsById.has(customId)) {
        throw new AppError('VALIDATION_FAILED', `引用的节点池不存在：${customId}`);
      }
    }

    const rawLocalIds = inputBody.poolLocalIds;
    const cleanLocalIds: Record<string, string> = {};
    if (rawLocalIds) {
      for (const ref of refs) {
        const localId = rawLocalIds[ref];
        if (!localId) continue;
        if (isBuiltinPoolRef(ref)) {
          const builtin = getBuiltinPoolByKey(parseBuiltinPoolRef(ref)!);
          if (builtin && localId !== builtin.id) {
            cleanLocalIds[ref] = localId;
          }
        } else if (localId !== ref) {
          cleanLocalIds[ref] = localId;
        }
      }
    }

    const resolvedPools = resolvePoolsFromRefs({
      poolRefs: refs,
      poolLocalIds: Object.keys(cleanLocalIds).length > 0 ? cleanLocalIds : undefined,
      customPoolsById,
      fallbackInlinePools: normalized.pools,
    });

    const nextBody: TemplateBody = {
      ...normalized,
      poolRefs: [...refs],
      ...(Object.keys(cleanLocalIds).length > 0 ? { poolLocalIds: cleanLocalIds } : {}),
      pools: resolvedPools,
    };
    if (Object.keys(cleanLocalIds).length === 0) {
      delete nextBody.poolLocalIds;
    }
    return nextBody;
  }

  // Sync `poolRefs` FROM `normalized.pools` (match built-in or reuse/create `node_pools` rows)
  const existingPools = await repos.nodePools.listAll();
  const takenSlugs = new Set(existingPools.map((item) => item.slug.toLowerCase()));
  const poolById = new Map<string, NodePoolRecord>(existingPools.map((item) => [item.id, item]));
  const poolByFingerprint = new Map<string, NodePoolRecord>();
  for (const item of existingPools) {
    const fp = canonicalPoolFingerprint(item);
    if (!poolByFingerprint.has(fp)) {
      poolByFingerprint.set(fp, item);
    }
  }

  const existingLocalToRef = new Map<string, string>();
  if (existingBody?.poolRefs) {
    for (const ref of existingBody.poolRefs) {
      if (isBuiltinPoolRef(ref)) continue;
      const localId = existingBody.poolLocalIds?.[ref] ?? ref;
      existingLocalToRef.set(localId, ref);
    }
  }

  const timestamp = options.timestamp ?? now();
  const poolRefs: string[] = [];
  const poolLocalIds: Record<string, string> = {};

  for (const pool of normalized.pools ?? []) {
    const builtinKey = matchBuiltinPoolKey(pool);
    if (builtinKey) {
      poolRefs.push(toBuiltinPoolRef(builtinKey));
      continue;
    }

    const fp = canonicalPoolFingerprint(pool);
    let targetPool: NodePoolRecord | undefined;

    const preferredRef = existingLocalToRef.get(pool.id);
    if (preferredRef) {
      const preferredRow = poolById.get(preferredRef);
      if (preferredRow && canonicalPoolFingerprint(preferredRow) === fp) {
        targetPool = preferredRow;
      }
    }

    if (!targetPool) {
      targetPool = poolByFingerprint.get(fp);
    }

    if (!targetPool) {
      const newPoolId = id('pool');
      const newSlug = allocateUniquePoolSlug(pool.name, takenSlugs);
      const bodyPayload: NodePoolBody = {
        sources: pool.sources,
        ...(pool.include ? { include: pool.include } : {}),
        ...(pool.exclude ? { exclude: pool.exclude } : {}),
        ...(pool.region ? { region: pool.region } : {}),
        kind: pool.kind,
        type: pool.type,
        ...(pool.members ? { members: pool.members } : {}),
        ...(pool.test ? { test: pool.test } : {}),
        hidden: pool.hidden ?? true,
      };
      const rowInput = {
        id: newPoolId,
        slug: newSlug,
        name: pool.name,
        icon: pool.icon ?? null,
        body: serializeNodePoolBody(bodyPayload),
        origin: 'user' as const,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      if (options.batchPoolStatements) {
        options.batchPoolStatements.push(repos.nodePools.buildInsertStatement(rowInput));
      } else {
        await repos.nodePools.create(rowInput);
      }

      targetPool = {
        id: newPoolId,
        slug: newSlug,
        name: pool.name,
        ...(pool.icon ? { icon: pool.icon } : {}),
        ...bodyPayload,
        origin: 'user',
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      poolById.set(newPoolId, targetPool);
      poolByFingerprint.set(fp, targetPool);
    }

    poolRefs.push(targetPool.id);
    if (pool.id !== targetPool.id) {
      poolLocalIds[targetPool.id] = pool.id;
    }
  }

  const nextBody: TemplateBody = {
    ...normalized,
    poolRefs,
    ...(Object.keys(poolLocalIds).length > 0 ? { poolLocalIds } : {}),
    pools: (normalized.pools ?? []).map((p) => normalizeNodePool(p)),
  };
  if (Object.keys(poolLocalIds).length === 0) {
    delete nextBody.poolLocalIds;
  }
  return nextBody;
}
