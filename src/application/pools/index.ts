import { getRegisteredBuiltinPoolByKey, isBuiltinPoolRef, parseBuiltinPoolRef, toBuiltinPoolRef } from '../../builtin';
import { createRepositories, serializeNodePoolBody } from '../../data/repositories';
import { buildPoolEditOpsFromPatch } from '../../domain/builtin-edits';
import { id, slugify } from '../../domain/rules/slug';
import { diffSnapshotObjects, summarizeChangedFields } from '../../domain/snapshots';
import {
  canonicalPoolFingerprint,
  matchBuiltinPoolKey,
  migrateTemplateBody,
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
import type { NodePool, TemplateBody, TemplateRecord } from '../../shared/schemas/template';
import type { Env } from '../../types';
import { applyAndSaveBuiltinEditOps, deleteBuiltinEdit, loadEffectiveBuiltinPools } from '../builtin-edits';
import type { DatabaseStatement } from '../ports/database';
import { now } from '../rulesets';
import { recordSnapshot } from '../snapshots/record';
import { syncTemplatesReferencingPool } from './sync';

export { syncTemplatesReferencingPool };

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

function buildUsageByPoolId(
  templates: readonly TemplateRecord[],
  builtinEntries: readonly { key: string; pool: NodePool }[],
): Map<string, PoolUsageRef[]> {
  const usageMap = new Map<string, PoolUsageRef[]>();
  for (const tpl of templates) {
    const refSet = new Set<string>();
    if (tpl.baseBody.poolRefs) {
      for (const ref of tpl.baseBody.poolRefs) {
        refSet.add(ref);
      }
    } else {
      for (const pool of tpl.baseBody.pools ?? []) {
        const builtinKey = matchBuiltinPoolKey(pool, builtinEntries);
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

function toBuiltinPoolApiItem(
  key: string,
  ref: string,
  pool: NodePool,
  usedBy: PoolUsageRef[],
  edited = false,
  updatedAt?: string,
): PoolApiItem {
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
    edited,
    usedBy,
    ...(updatedAt ? { updatedAt } : {}),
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
  const [effectiveBuiltins, userPools, templates] = await Promise.all([
    loadEffectiveBuiltinPools(env),
    repos.nodePools.listAll(),
    repos.templates.listAll(),
  ]);
  const usageMap = buildUsageByPoolId(templates, effectiveBuiltins.entries);

  const builtins = effectiveBuiltins.entries.map((entry) =>
    toBuiltinPoolApiItem(
      entry.key,
      entry.ref,
      entry.pool,
      usageMap.get(entry.ref) ?? [],
      effectiveBuiltins.editedKeys.has(entry.key),
      effectiveBuiltins.updatedAtByKey.get(entry.key),
    ),
  );
  const custom = userPools.map((row) => toUserPoolApiItem(row, usageMap.get(row.id) ?? []));

  return { pools: [...builtins, ...custom] };
}

export async function getPoolById(env: Env, poolId: string): Promise<PoolApiItem> {
  const repos = createRepositories(env.DB);
  if (isBuiltinPoolRef(poolId)) {
    const key = parseBuiltinPoolRef(poolId);
    const [effectiveBuiltins, templates] = await Promise.all([
      loadEffectiveBuiltinPools(env),
      repos.templates.listAll(),
    ]);
    const builtin = key ? effectiveBuiltins.byKey.get(key) : undefined;
    if (!key || !builtin) {
      throw new AppError('NOT_FOUND', `内置节点池 ${poolId} 不存在。`);
    }
    const usageMap = buildUsageByPoolId(templates, effectiveBuiltins.entries);
    return toBuiltinPoolApiItem(
      key,
      poolId,
      builtin,
      usageMap.get(poolId) ?? [],
      effectiveBuiltins.editedKeys.has(key),
      effectiveBuiltins.updatedAtByKey.get(key),
    );
  }

  const record = await repos.nodePools.findById(poolId);
  if (!record) {
    throw new AppError('NOT_FOUND', '节点池不存在。');
  }
  const [effectiveBuiltins, templates] = await Promise.all([loadEffectiveBuiltinPools(env), repos.templates.listAll()]);
  const usageMap = buildUsageByPoolId(templates, effectiveBuiltins.entries);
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
    summary: { key: 'initialCreate' },
    createdAt: timestamp,
  });

  return toUserPoolApiItem(created, []);
}

export async function updatePool(
  env: Env,
  poolId: string,
  patch: UpdateNodePoolInput,
): Promise<{ pool: PoolApiItem; updatedTemplateIds: string[] }> {
  const repos = createRepositories(env.DB);
  if (isBuiltinPoolRef(poolId)) {
    const key = parseBuiltinPoolRef(poolId);
    const rawBuiltin = key ? getRegisteredBuiltinPoolByKey(key) : undefined;
    if (!key || !rawBuiltin) {
      throw new AppError('NOT_FOUND', `内置节点池 ${poolId} 不存在。`);
    }
    if (patch.name !== undefined && !patch.name.trim()) {
      throw new AppError('VALIDATION_FAILED', '节点池名称不能为空。');
    }
    const existingEdit = await repos.builtinEdits.find('pool', key);
    const { nextOps, applied } = buildPoolEditOpsFromPatch(rawBuiltin, existingEdit?.ops ?? [], patch);
    if (!applied.ok) {
      throw new AppError('VALIDATION_FAILED', applied.errors[0]?.message ?? '节点池参数无效。', {
        errors: applied.errors,
      });
    }
    const saved = await applyAndSaveBuiltinEditOps(env, 'pool', key, nextOps);
    const [effectiveBuiltins, allTemplates] = await Promise.all([
      loadEffectiveBuiltinPools(env),
      repos.templates.listAll(),
    ]);
    const usageMap = buildUsageByPoolId(allTemplates, effectiveBuiltins.entries);
    return {
      pool: toBuiltinPoolApiItem(
        key,
        poolId,
        saved.effective as NodePool,
        usageMap.get(poolId) ?? [],
        saved.edited,
        saved.updatedAt ?? undefined,
      ),
      updatedTemplateIds: saved.updatedTemplateIds,
    };
  }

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
    summary: { key: 'changedFields', fields: changedFields },
    createdAt: timestamp,
  });

  const { updatedTemplateIds } = await syncTemplatesReferencingPool(env, updated, {
    snapshotSummary: {
      key: 'i18n',
      zhCN: `节点池「${updated.name}」已修改`,
      zhTW: `節點池「${updated.name}」已修改`,
      en: `Node pool "${updated.name}" updated`,
    },
    timestamp,
  });

  const [effectiveBuiltins, allTemplates] = await Promise.all([
    loadEffectiveBuiltinPools(env),
    repos.templates.listAll(),
  ]);
  const usageMap = buildUsageByPoolId(allTemplates, effectiveBuiltins.entries);

  return {
    pool: toUserPoolApiItem(updated, usageMap.get(updated.id) ?? []),
    updatedTemplateIds,
  };
}

export async function deletePool(
  env: Env,
  poolId: string,
): Promise<{ deletedId: string; restored?: boolean; updatedTemplateIds?: string[] }> {
  if (isBuiltinPoolRef(poolId)) {
    const key = parseBuiltinPoolRef(poolId);
    if (!key || !getRegisteredBuiltinPoolByKey(key)) {
      throw new AppError('NOT_FOUND', `内置节点池 ${poolId} 不存在。`);
    }
    const resetResult = await deleteBuiltinEdit(env, 'pool', key);
    return {
      deletedId: poolId,
      restored: true,
      updatedTemplateIds: resetResult.updatedTemplateIds,
    };
  }

  const repos = createRepositories(env.DB);
  const existing = await repos.nodePools.findById(poolId);
  if (!existing) {
    throw new AppError('NOT_FOUND', '节点池不存在。');
  }

  const [effectiveBuiltins, templates] = await Promise.all([loadEffectiveBuiltinPools(env), repos.templates.listAll()]);
  const usedBy = buildUsageByPoolId(templates, effectiveBuiltins.entries).get(existing.id) ?? [];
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

/** Builds the persisted `node_pools` body payload for a template-level `NodePool`. */
function nodePoolBodyFromNodePool(pool: NodePool): NodePoolBody {
  return {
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
}

/**
 * Prepares a `TemplateBody` for persistence with dual-write (`poolRefs` + resolved inline `pools`):
 * - If `poolRefs` is provided and authoritative (created with `poolRefs` or `poolRefs` changed / `pools` unchanged),
 *   validates all refs against `BUILTIN_POOL_BY_KEY` and `node_pools`, and resolves `pools`.
 * - Otherwise (e.g. `quickCreateTemplate`, `patchSimpleTemplateView`, `importTemplate`, or inline `pools` edits),
 *   syncs `poolRefs` from `pools` by matching built-in pools (`builtin:<key>`) and deduplicating/creating
 *   `node_pools` rows while preserving inline `pools`.
 *
 * `preserveSnapshotPoolContent` is a restore-only mode (snapshot / version restore): a `poolRefs` entry is
 * reused only when the referenced pool still holds the content recorded in the snapshot's inline `pools`.
 * Otherwise the snapshot content is matched to (or materialised as) a row of identical content, so resolving
 * the restored `poolRefs` never silently swaps in a pool that was edited after the snapshot was taken.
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
    /** Restore-only: keep the inline pool content recorded in the snapshot instead of the current pool rows. */
    preserveSnapshotPoolContent?: boolean;
  } = {},
): Promise<TemplateBody> {
  const repos = createRepositories(env.DB);
  const effectiveBuiltins = await loadEffectiveBuiltinPools(env);
  const lookupEffectiveBuiltin = (key: string) => effectiveBuiltins.byKey.get(key);
  const normalized = migrateTemplateBody(inputBody, options.hints);
  const existingBody = options.existingBody;
  const timestamp = options.timestamp ?? now();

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
        if (!key || !lookupEffectiveBuiltin(key)) {
          throw new AppError('VALIDATION_FAILED', `引用的内置节点池不存在：${ref}`);
        }
      } else {
        customIds.push(ref);
      }
    }
    const customRows = customIds.length > 0 ? await repos.nodePools.findByIds(customIds) : [];
    const resolvedCustomPoolsById = new Map<string, NodePoolRecord>(customRows.map((row) => [row.id, row]));
    for (const customId of customIds) {
      if (!resolvedCustomPoolsById.has(customId)) {
        throw new AppError('VALIDATION_FAILED', `引用的节点池不存在：${customId}`);
      }
    }

    const rawLocalIds = inputBody.poolLocalIds;
    const inlinePools = normalized.pools ?? [];
    const localIds: Record<string, string> = {};
    let nextRefs: string[] = [...refs];

    if (options.preserveSnapshotPoolContent) {
      let knownPoolsCache: { takenSlugs: Set<string>; byFingerprint: Map<string, NodePoolRecord> } | null = null;
      /** Returns a `node_pools` row id whose content equals `pool`, creating the row when needed. */
      const materializeSnapshotPool = async (pool: NodePool): Promise<string> => {
        if (!knownPoolsCache) {
          const knownPools = await repos.nodePools.listAll();
          const byFingerprint = new Map<string, NodePoolRecord>();
          for (const item of knownPools) {
            const knownFp = canonicalPoolFingerprint(item);
            if (!byFingerprint.has(knownFp)) {
              byFingerprint.set(knownFp, item);
            }
          }
          knownPoolsCache = {
            takenSlugs: new Set(knownPools.map((item) => item.slug.toLowerCase())),
            byFingerprint,
          };
        }
        const { takenSlugs, byFingerprint } = knownPoolsCache;
        const fp = canonicalPoolFingerprint(pool);
        const matched = byFingerprint.get(fp);
        if (matched) {
          resolvedCustomPoolsById.set(matched.id, matched);
          return matched.id;
        }
        const newPoolId = id('pool');
        const newSlug = allocateUniquePoolSlug(pool.name, takenSlugs);
        const bodyPayload = nodePoolBodyFromNodePool(pool);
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
        const createdRow: NodePoolRecord = {
          id: newPoolId,
          slug: newSlug,
          name: pool.name,
          ...(pool.icon ? { icon: pool.icon } : {}),
          ...bodyPayload,
          origin: 'user',
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        byFingerprint.set(fp, createdRow);
        resolvedCustomPoolsById.set(newPoolId, createdRow);
        return newPoolId;
      };

      nextRefs = [];
      for (let index = 0; index < refs.length; index += 1) {
        const ref = refs[index];
        const inline = inlinePools[index];
        const builtinKey = parseBuiltinPoolRef(ref);
        let targetRef = ref;
        if (builtinKey) {
          const builtin = lookupEffectiveBuiltin(builtinKey);
          if (builtin && inline && canonicalPoolFingerprint(inline) !== canonicalPoolFingerprint(builtin)) {
            targetRef = await materializeSnapshotPool(inline);
          }
        } else if (inline) {
          const row = resolvedCustomPoolsById.get(ref);
          if (row && canonicalPoolFingerprint(inline) !== canonicalPoolFingerprint(row)) {
            targetRef = await materializeSnapshotPool(inline);
          }
        }
        nextRefs.push(targetRef);
        const inlineLocalId = inline ? inline.id : (rawLocalIds?.[ref] ?? undefined);
        if (inlineLocalId && inlineLocalId !== targetRef && localIds[targetRef] === undefined) {
          localIds[targetRef] = inlineLocalId;
        }
      }
    } else if (rawLocalIds) {
      for (const ref of refs) {
        const localId = rawLocalIds[ref];
        if (!localId) continue;
        if (isBuiltinPoolRef(ref)) {
          const builtin = lookupEffectiveBuiltin(parseBuiltinPoolRef(ref)!);
          if (builtin && localId !== builtin.id) {
            localIds[ref] = localId;
          }
        } else if (localId !== ref) {
          localIds[ref] = localId;
        }
      }
    }

    const resolvedPools = resolvePoolsFromRefs({
      poolRefs: nextRefs,
      poolLocalIds: Object.keys(localIds).length > 0 ? localIds : undefined,
      customPoolsById: resolvedCustomPoolsById,
      fallbackInlinePools: inlinePools,
      lookupBuiltinPool: lookupEffectiveBuiltin,
    });

    const nextBody: TemplateBody = {
      ...normalized,
      poolRefs: nextRefs,
      pools: resolvedPools,
    };
    if (Object.keys(localIds).length > 0) {
      nextBody.poolLocalIds = localIds;
    } else {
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

  const poolRefs: string[] = [];
  const poolLocalIds: Record<string, string> = {};

  for (const pool of normalized.pools ?? []) {
    const builtinKey = matchBuiltinPoolKey(pool, effectiveBuiltins.entries);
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
      const bodyPayload = nodePoolBodyFromNodePool(pool);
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
