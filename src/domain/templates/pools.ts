import type { NodePoolRecord } from '../../shared/schemas/pool';
import type { ComplexityTier, NodePool, NodePoolKind, RegionGroup, TemplateBody } from '../../shared/schemas/template';
import { recognizeGroupEmoji } from './icons-emoji';

export const BUILTIN_POOL_PREFIX = 'builtin:' as const;

export function toBuiltinPoolRef(key: string): string {
  return `${BUILTIN_POOL_PREFIX}${key}`;
}

export function isBuiltinPoolRef(ref: string): boolean {
  return ref.startsWith(BUILTIN_POOL_PREFIX);
}

export function parseBuiltinPoolRef(ref: string): string | null {
  if (!ref.startsWith(BUILTIN_POOL_PREFIX)) return null;
  const key = ref.slice(BUILTIN_POOL_PREFIX.length);
  return key.length > 0 ? key : null;
}

export type BuiltinPoolEntryLike = {
  key: string;
  pool: NodePool;
};

export type BuiltinPoolLookup =
  ((key: string) => NodePool | undefined) | ReadonlyMap<string, NodePool> | readonly BuiltinPoolEntryLike[];

export type BuiltinPoolPresets = {
  allAutoPool: NodePool;
  regionCodes: string[];
  traitPools: NodePool[];
  stabilityFallbackPool: NodePool;
  byId: Map<string, NodePool>;
};

/**
 * Extracts structured built-in pool presets from an injected pool list so domain
 * builders remain pure without importing `src/builtin`.
 */
export function extractBuiltinPoolPresets(builtinPools: readonly NodePool[]): BuiltinPoolPresets {
  const byId = new Map<string, NodePool>(builtinPools.map((pool) => [pool.id, pool]));
  const allAutoPool = byId.get('pool-all-auto') ?? builtinPools.find((p) => p.kind === 'all' && p.type === 'url-test');
  if (!allAutoPool) {
    throw new Error('builtinPools must include an all-auto pool');
  }
  const stabilityFallbackPool =
    byId.get('pool-stability-fallback') ?? builtinPools.find((p) => p.kind === 'stability' && p.type === 'fallback');
  if (!stabilityFallbackPool) {
    throw new Error('builtinPools must include a stability-fallback pool');
  }
  const regionCodes = builtinPools
    .filter((p) => p.kind === 'region' && Boolean(p.region))
    .map((p) => p.region!.trim().toUpperCase());
  const traitPools = builtinPools.filter((p) => p.kind === 'trait');
  return {
    allAutoPool,
    regionCodes,
    traitPools,
    stabilityFallbackPool,
    byId,
  };
}

function resolveBuiltinPoolFromLookup(lookup: BuiltinPoolLookup, key: string): NodePool | undefined {
  if (typeof lookup === 'function') {
    return lookup(key);
  }
  if (Array.isArray(lookup)) {
    return lookup.find((entry) => entry.key === key)?.pool;
  }
  return (lookup as ReadonlyMap<string, NodePool>).get(key);
}

const DEFAULT_POOL_ICON_BY_KIND: Readonly<Record<NodePoolKind, string>> = {
  region: '🌐',
  provider: '🛫',
  trait: '🏷️',
  all: '🌐',
  stability: '🔁',
};

const STARTER_TIER_TO_COMPLEXITY: Readonly<Record<string, ComplexityTier>> = {
  less: 'simple',
  minimal: 'simple',
  light: 'simple',
  simple: 'simple',
  recommended: 'advanced',
  standard: 'advanced',
  advanced: 'advanced',
  all: 'pro',
  heavy: 'pro',
  pro: 'pro',
};

const SLUG_TO_COMPLEXITY: Readonly<Record<string, ComplexityTier>> = {
  'starter-less': 'simple',
  'starter-minimal': 'simple',
  'starter-light': 'simple',
  'starter-simple': 'simple',
  less: 'simple',
  minimal: 'simple',
  light: 'simple',
  simple: 'simple',
  'starter-recommended': 'advanced',
  'starter-standard': 'advanced',
  'starter-advanced': 'advanced',
  recommended: 'advanced',
  standard: 'advanced',
  advanced: 'advanced',
  'starter-all': 'pro',
  'starter-heavy': 'pro',
  'starter-pro': 'pro',
  all: 'pro',
  heavy: 'pro',
  pro: 'pro',
};

/** Resolves a pool display icon (auto-recognized via `recognizeGroupIcon` when omitted). */
export function resolvePoolIcon(input: Pick<NodePool, 'name' | 'icon' | 'region' | 'type' | 'kind'>): string {
  const explicit = input.icon?.trim();
  if (explicit) return explicit;
  const recognized = recognizeGroupEmoji({
    name: input.name,
    region: input.region,
    groupType: input.kind === 'all' || input.kind === 'stability' ? input.type : undefined,
  });
  if (recognized.source !== 'fallback' && recognized.emoji) {
    return recognized.emoji;
  }
  return DEFAULT_POOL_ICON_BY_KIND[input.kind];
}

/** Converts a legacy `RegionGroup` entry into a `kind: 'region'` `NodePool` (design §3). */
export function regionGroupToNodePool(regionGroup: RegionGroup, options?: { defaultHidden?: boolean }): NodePool {
  const region = regionGroup.region.trim().toUpperCase();
  const icon = resolvePoolIcon({
    name: regionGroup.name,
    region,
    type: regionGroup.type,
    kind: 'region',
  });
  return {
    id: regionGroup.id,
    name: regionGroup.name,
    icon,
    sources: regionGroup.slotId ? [regionGroup.slotId] : 'all',
    ...(regionGroup.extraInclude ? { include: regionGroup.extraInclude } : {}),
    ...(regionGroup.extraExclude ? { exclude: regionGroup.extraExclude } : {}),
    region,
    kind: 'region',
    type: regionGroup.type,
    ...(regionGroup.test ? { test: structuredClone(regionGroup.test) } : {}),
    hidden: regionGroup.hidden ?? options?.defaultHidden ?? true,
  };
}

/** Converts a `kind: 'region'` `NodePool` back into a legacy `RegionGroup` for round-trip checks. */
export function nodePoolToRegionGroup(pool: NodePool): RegionGroup | null {
  if (pool.kind !== 'region' && !pool.region) {
    return null;
  }
  const region = (pool.region ?? '').trim().toUpperCase();
  if (!region) return null;

  return {
    id: pool.id,
    name: pool.name,
    region,
    type: pool.type,
    ...(pool.include ? { extraInclude: pool.include } : {}),
    ...(pool.exclude ? { extraExclude: pool.exclude } : {}),
    ...(pool.test ? { test: structuredClone(pool.test) } : {}),
    ...(Array.isArray(pool.sources) && pool.sources.length === 1 ? { slotId: pool.sources[0] } : {}),
    ...(pool.hidden !== undefined ? { hidden: pool.hidden } : {}),
  };
}

/** Normalizes a `NodePool`, filling default `icon` and `hidden: true` when omitted. */
export function normalizeNodePool(pool: NodePool, options?: { defaultHidden?: boolean }): NodePool {
  return {
    id: pool.id,
    name: pool.name,
    icon: resolvePoolIcon(pool),
    sources: Array.isArray(pool.sources) ? [...pool.sources] : 'all',
    ...(pool.include ? { include: pool.include } : {}),
    ...(pool.exclude ? { exclude: pool.exclude } : {}),
    ...(pool.region ? { region: pool.region.trim().toUpperCase() } : {}),
    kind: pool.kind,
    type: pool.type,
    ...(pool.members ? { members: [...pool.members] } : {}),
    ...(pool.test ? { test: structuredClone(pool.test) } : {}),
    hidden: pool.hidden ?? options?.defaultHidden ?? true,
  };
}

/** Maps a canonical/legacy starter tier name into the 3 complexity tiers (D12). */
export function starterTierToComplexity(tier: string): ComplexityTier {
  return STARTER_TIER_TO_COMPLEXITY[tier.trim().toLowerCase()] ?? 'advanced';
}

/** Resolves a canonical/legacy template slug into a `ComplexityTier`, if known. */
export function resolveComplexityBySlug(slug?: string | null): ComplexityTier | undefined {
  if (!slug) return undefined;
  return SLUG_TO_COMPLEXITY[slug.trim().toLowerCase()];
}

export type InferComplexityHints = {
  starterTier?: string;
  slug?: string;
};

/**
 * Infers a template's complexity tier (`simple` | `advanced` | `pro`) when `body.complexity`
 * is absent, inspecting explicit hints (`starterTier` / `slug`), `wizardMeta`, or `pools`.
 * Falls back to `'advanced'` when no signal can determine a tier (design §2).
 */
export function inferTemplateComplexity(
  body: Pick<TemplateBody, 'complexity' | 'wizardMeta' | 'regionGroups' | 'pools' | 'cards'>,
  hints?: InferComplexityHints,
): ComplexityTier {
  if (body.complexity) {
    return body.complexity;
  }
  if (hints?.starterTier) {
    return STARTER_TIER_TO_COMPLEXITY[hints.starterTier.trim().toLowerCase()] ?? 'advanced';
  }
  const bySlug = resolveComplexityBySlug(hints?.slug);
  if (bySlug) {
    return bySlug;
  }

  const wizardMeta = body.wizardMeta;
  if (wizardMeta) {
    if (wizardMeta.combineMode === 'perProvider') {
      return 'pro';
    }
    if (wizardMeta.groupMode === 'region') {
      return 'advanced';
    }
    const hasAdvancedScenarios = (wizardMeta.scenarios ?? []).some(
      (sc) => sc.enabled && sc.id !== 'domestic-direct' && sc.id !== 'ad-block',
    );
    const hasRulesets = (wizardMeta.rulesets ?? []).length > 0;
    const hasRegions = (body.regionGroups?.length ?? 0) > 0 || (body.pools?.some((p) => p.kind === 'region') ?? false);
    if (hasAdvancedScenarios || hasRulesets || hasRegions) {
      return 'advanced';
    }
    return 'simple';
  }

  return 'advanced';
}

/**
 * Returns the normalized `NodePool[]` for any `TemplateBody` without mutating the caller object.
 * Reads `body.pools` when present and appends/converts any legacy `body.regionGroups`.
 */
export function getNormalizedBodyPools(body: TemplateBody): NodePool[] {
  const defaultRegionHidden = body.wizardMeta?.groupMode === 'region' ? false : true;
  if (body.pools) {
    const pools = body.pools.map((pool) =>
      normalizeNodePool(pool, {
        defaultHidden: pool.kind === 'region' ? defaultRegionHidden : true,
      }),
    );
    const existingIds = new Set(pools.map((pool) => pool.id));
    for (const rg of body.regionGroups ?? []) {
      if (!existingIds.has(rg.id)) {
        pools.push(regionGroupToNodePool(rg, { defaultHidden: defaultRegionHidden }));
        existingIds.add(rg.id);
      }
    }
    return pools;
  }
  return (body.regionGroups ?? []).map((rg) => regionGroupToNodePool(rg, { defaultHidden: defaultRegionHidden }));
}

/**
 * Purely migrates a legacy or partial `TemplateBody` on read:
 *   - Converts legacy `regionGroups` into `kind: 'region'` `pools` (omitting `regionGroups`)
 *   - Auto-fills missing pool icons via `recognizeGroupIcon`
 *   - Infers `complexity` when missing (`simple` / `advanced` / `pro`, default `advanced`)
 */
export function migrateTemplateBody(body: TemplateBody, hints?: InferComplexityHints): TemplateBody {
  const next = structuredClone(body);
  next.pools = getNormalizedBodyPools(next);
  next.complexity = inferTemplateComplexity(next, hints);
  delete next.regionGroups;
  return next;
}

/**
 * Prepares a `TemplateBody` for DB persistence so write-back writes ONLY `pools`
 * (never legacy `regionGroups`) and always carries a resolved `complexity` tier.
 */
export function prepareTemplateBodyForStorage(body: TemplateBody, hints?: InferComplexityHints): TemplateBody {
  return migrateTemplateBody(body, hints);
}

/** Serializes a `TemplateBody` cleanly for SQLite/D1 storage (only `pools`, never `regionGroups`). */
export function serializeTemplateBodyForStorage(body: TemplateBody, hints?: InferComplexityHints): string {
  return JSON.stringify(prepareTemplateBodyForStorage(body, hints));
}

function stablePoolJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stablePoolJson).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stablePoolJson(v)}`).join(',')}}`;
}

/**
 * Returns a deterministic canonical fingerprint for a pool's content (excluding `id`),
 * used to match built-in pools and deduplicate identical custom pools across templates.
 */
export function canonicalPoolFingerprint(pool: Omit<NodePool, 'id'> & { id?: string }): string {
  const normalized = normalizeNodePool({
    ...pool,
    id: pool.id?.trim() || '__pool__',
  });
  return stablePoolJson({
    name: normalized.name,
    icon: normalized.icon,
    sources: normalized.sources,
    include: normalized.include,
    exclude: normalized.exclude,
    region: normalized.region,
    kind: normalized.kind,
    type: normalized.type,
    members: normalized.members,
    test: normalized.test,
    hidden: normalized.hidden,
  });
}

/** Converts a persisted `NodePoolRecord` into a template-level `NodePool` with the given local `id`. */
export function nodePoolRecordToNodePool(record: NodePoolRecord, localId?: string): NodePool {
  return normalizeNodePool({
    id: localId ?? record.id,
    name: record.name,
    icon: record.icon,
    sources: record.sources,
    ...(record.include !== undefined ? { include: record.include } : {}),
    ...(record.exclude !== undefined ? { exclude: record.exclude } : {}),
    ...(record.region !== undefined ? { region: record.region } : {}),
    kind: record.kind,
    type: record.type,
    ...(record.members !== undefined ? { members: record.members } : {}),
    ...(record.test !== undefined ? { test: record.test } : {}),
    hidden: record.hidden,
  });
}

/**
 * Returns the built-in pool key (`hk`, `all-auto`, ...) when `pool` has the same ID
 * and completely identical normalized content as that built-in pool.
 */
export function matchBuiltinPoolKey(
  pool: NodePool,
  builtinPools: readonly BuiltinPoolEntryLike[] | ReadonlyMap<string, NodePool>,
): string | undefined {
  const poolFp = canonicalPoolFingerprint(pool);
  if (Array.isArray(builtinPools)) {
    for (const entry of builtinPools) {
      if (entry.pool.id === pool.id && poolFp === canonicalPoolFingerprint(entry.pool)) {
        return entry.key;
      }
    }
    return undefined;
  }
  for (const [key, builtin] of builtinPools as ReadonlyMap<string, NodePool>) {
    if (builtin.id === pool.id && poolFp === canonicalPoolFingerprint(builtin)) {
      return key;
    }
  }
  return undefined;
}

/**
 * Resolves `TemplateBody.poolRefs` against built-in pools and `node_pools` records.
 * Preserves template-local pool IDs from `poolLocalIds` (or `fallbackInlinePools`)
 * so existing card / stability / `final` references stay intact.
 */
export function resolvePoolsFromRefs(options: {
  poolRefs: readonly string[];
  poolLocalIds?: Readonly<Record<string, string>>;
  customPoolsById: ReadonlyMap<string, NodePoolRecord>;
  fallbackInlinePools?: readonly NodePool[];
  lookupBuiltinPool: BuiltinPoolLookup;
}): NodePool[] {
  const fallbackById = new Map<string, NodePool>(
    (options.fallbackInlinePools ?? []).map((pool) => [pool.id, normalizeNodePool(pool)]),
  );
  const fallbackInlinePools = options.fallbackInlinePools ?? [];
  const resolved: NodePool[] = [];

  // A deduplicated `node_pools` row can be referenced more than once when a template declares
  // several content-identical pools whose template-local ids differ (e.g. `pool-a` and
  // `pool-b`). `poolLocalIds` maps a row id to a single local id, so it cannot carry every
  // occurrence. Recover each occurrence's own local id from the positionally-aligned inline
  // fallback pool (its order always mirrors `poolRefs`) so every reference stays resolvable while
  // still pointing at the same shared pool content. Non-duplicated refs keep the legacy lookup.
  const refCounts = new Map<string, number>();
  for (const ref of options.poolRefs) {
    refCounts.set(ref, (refCounts.get(ref) ?? 0) + 1);
  }

  for (let index = 0; index < options.poolRefs.length; index += 1) {
    const ref = options.poolRefs[index];
    const builtinKey = parseBuiltinPoolRef(ref);
    if (builtinKey) {
      const builtin = resolveBuiltinPoolFromLookup(options.lookupBuiltinPool, builtinKey);
      if (builtin) {
        const localId = options.poolLocalIds?.[ref] ?? builtin.id;
        resolved.push(normalizeNodePool({ ...builtin, id: localId }));
        continue;
      }
      const fallbackId = options.poolLocalIds?.[ref];
      if (fallbackId && fallbackById.has(fallbackId)) {
        resolved.push(fallbackById.get(fallbackId)!);
      }
      continue;
    }

    const custom = options.customPoolsById.get(ref);
    if (custom) {
      let localId = options.poolLocalIds?.[ref] ?? custom.id;
      if ((refCounts.get(ref) ?? 0) > 1) {
        const inlineAtPosition = fallbackInlinePools[index];
        if (
          inlineAtPosition &&
          canonicalPoolFingerprint(inlineAtPosition) === canonicalPoolFingerprint(nodePoolRecordToNodePool(custom))
        ) {
          localId = inlineAtPosition.id;
        }
      }
      resolved.push(nodePoolRecordToNodePool(custom, localId));
      continue;
    }

    const fallbackId = options.poolLocalIds?.[ref] ?? ref;
    const fallbackPool = fallbackById.get(fallbackId);
    if (fallbackPool) {
      resolved.push(fallbackPool);
    }
  }

  return resolved;
}
