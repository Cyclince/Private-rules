import type { PoolApiItem } from '../../../application/pools';
import type { GroupType } from '../../../shared/schemas/card';
import type { CreateNodePoolInput, UpdateNodePoolInput } from '../../../shared/schemas/pool';
import type { NodePoolKind } from '../../../shared/schemas/template';
import type { MessageKey } from '../../i18n/zh-CN';

/** Selectable pool behaviours (design §4.1): auto speed test, failover, balance, manual. */
export const POOL_TYPE_OPTIONS: ReadonlyArray<{ value: GroupType; labelKey: MessageKey }> = [
  { value: 'url-test', labelKey: 'templateDetail.poolType.url-test' },
  { value: 'select', labelKey: 'templateDetail.poolType.select' },
  { value: 'fallback', labelKey: 'templateDetail.poolType.fallback' },
  { value: 'load-balance', labelKey: 'templateDetail.poolType.load-balance' },
];

const POOL_TYPE_KEYS: Readonly<Record<GroupType, MessageKey>> = {
  'url-test': 'templateDetail.poolType.url-test',
  select: 'templateDetail.poolType.select',
  fallback: 'templateDetail.poolType.fallback',
  'load-balance': 'templateDetail.poolType.load-balance',
};

const POOL_KIND_KEYS: Readonly<Record<NodePoolKind, MessageKey>> = {
  region: 'pools.kind.region',
  provider: 'pools.kind.provider',
  trait: 'pools.kind.trait',
  all: 'pools.kind.all',
  stability: 'pools.kind.stability',
};

export function poolTypeLabelKey(type: GroupType): MessageKey {
  return POOL_TYPE_KEYS[type] ?? 'templateDetail.poolType.url-test';
}

export function poolKindLabelKey(kind: NodePoolKind): MessageKey {
  return POOL_KIND_KEYS[kind] ?? 'pools.kind.trait';
}

export type PoolDeleteGuard = {
  allowed: boolean;
  referencingTemplates: Array<{ id: string; name: string }>;
};

/** Evaluates whether a custom pool can be deleted or is blocked by referencing templates. */
export function evaluatePoolDeleteGuard(pool: Pick<PoolApiItem, 'origin' | 'usedBy'>): PoolDeleteGuard {
  const referencingTemplates = pool.usedBy ?? [];
  return {
    allowed: pool.origin === 'user' && referencingTemplates.length === 0,
    referencingTemplates,
  };
}

export type PoolGroups = { builtin: PoolApiItem[]; custom: PoolApiItem[] };

/** Splits the flat `/api/pools` payload into the two list sections, keeping server order. */
export function splitPoolsByOrigin(pools: readonly PoolApiItem[]): PoolGroups {
  const builtin: PoolApiItem[] = [];
  const custom: PoolApiItem[] = [];
  for (const pool of pools) {
    if (pool.origin === 'builtin') builtin.push(pool);
    else custom.push(pool);
  }
  return { builtin, custom };
}

export type PoolCardSummary = {
  type: GroupType;
  region?: string;
  include?: string;
  exclude?: string;
  memberCount: number;
  sourceCount: number;
  usageCount: number;
  edited: boolean;
};

/** Collects the small facts a pool card shows, without any presentation strings. */
export function summarizePoolCard(pool: PoolApiItem): PoolCardSummary {
  return {
    type: pool.type,
    ...(pool.region ? { region: pool.region.toUpperCase() } : {}),
    ...(pool.include ? { include: pool.include } : {}),
    ...(pool.exclude ? { exclude: pool.exclude } : {}),
    memberCount: pool.members?.length ?? 0,
    sourceCount: pool.sources === 'all' ? 0 : pool.sources.length,
    usageCount: pool.usedBy.length,
    edited: pool.edited,
  };
}

/** True when several pools share the same display name (the list then adds a created-at hint). */
export function duplicatePoolNames(pools: readonly PoolApiItem[]): Set<string> {
  const counts = new Map<string, number>();
  for (const pool of pools) {
    const key = pool.name.trim();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([name]) => name));
}

export function isBuiltinPoolId(id: string): boolean {
  return id.startsWith('builtin:');
}

/** `builtin:hk` -> `hk`; anything else -> null. */
export function builtinPoolKey(id: string): string | null {
  if (!isBuiltinPoolId(id)) return null;
  const key = id.slice('builtin:'.length);
  return key ? key : null;
}

/**
 * History rows for a built-in pool live under the built-in edit object (`pool:<key>`),
 * because built-ins have no `node_pools` row. User pools use `kind='pool'`.
 */
export function poolHistoryTarget(pool: Pick<PoolApiItem, 'id' | 'origin'>): {
  kind: 'pool' | 'builtin-edit';
  objectId: string;
} {
  const key = pool.origin === 'builtin' ? builtinPoolKey(pool.id) : null;
  if (key) return { kind: 'builtin-edit', objectId: `pool:${key}` };
  return { kind: 'pool', objectId: pool.id };
}

export type PoolDraft = {
  name: string;
  icon: string;
  sourceMode: 'all' | 'slots';
  sourceIds: string[];
  region: string;
  include: string;
  exclude: string;
  type: GroupType;
  testEnabled: boolean;
  testUrl: string;
  testIntervalSec: string;
  testToleranceMs: string;
  visible: boolean;
  members: string[];
};

export const DEFAULT_TEST_URL = 'https://cp.cloudflare.com/generate_204';
export const DEFAULT_TEST_INTERVAL_SEC = 300;
export const DEFAULT_TEST_TOLERANCE_MS = 50;

/** Converts an API pool into the local edit form state. */
export function poolToDraft(pool: PoolApiItem): PoolDraft {
  return {
    name: pool.name,
    icon: pool.icon ?? '',
    sourceMode: pool.sources === 'all' ? 'all' : 'slots',
    sourceIds: pool.sources === 'all' ? [] : [...pool.sources],
    region: pool.region ?? '',
    include: pool.include ?? '',
    exclude: pool.exclude ?? '',
    type: pool.type,
    testEnabled: Boolean(pool.test),
    testUrl: pool.test?.url ?? DEFAULT_TEST_URL,
    testIntervalSec: String(pool.test?.intervalSec ?? DEFAULT_TEST_INTERVAL_SEC),
    testToleranceMs: String(pool.test?.toleranceMs ?? DEFAULT_TEST_TOLERANCE_MS),
    visible: !pool.hidden,
    members: pool.members ? [...pool.members] : [],
  };
}

export type PoolDraftIssue = 'name' | 'region' | 'testUrl' | 'testInterval' | 'testTolerance' | 'sources' | 'members';

function parsePositiveInt(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  return value > 0 ? value : null;
}

function parseNonNegativeInt(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null;
  return Number(raw.trim());
}

/** Local validation mirroring the server schema, so a bad form never reaches the API. */
export function validatePoolDraft(draft: PoolDraft, kind?: NodePoolKind): PoolDraftIssue | null {
  if (!draft.name.trim()) return 'name';
  if (kind === 'region' && !draft.region.trim()) return 'region';
  if (kind === 'stability' && draft.members.length === 0) return 'members';
  if (draft.testEnabled) {
    if (!/^https?:\/\/\S+$/i.test(draft.testUrl.trim())) return 'testUrl';
    const interval = parsePositiveInt(draft.testIntervalSec);
    if (interval === null || interval > 86_400) return 'testInterval';
    const tolerance = parseNonNegativeInt(draft.testToleranceMs);
    if (tolerance === null || tolerance > 10_000) return 'testTolerance';
  }
  if (draft.sourceMode === 'slots' && draft.sourceIds.length === 0) return 'sources';
  return null;
}

/**
 * Builds the `PUT /api/pools/:id` body. Omitted values are left untouched by the server,
 * so only changed-meaningful fields are sent explicitly.
 */
export function draftToUpdateBody(draft: PoolDraft, original: PoolApiItem): UpdateNodePoolInput {
  const interval = parsePositiveInt(draft.testIntervalSec) ?? DEFAULT_TEST_INTERVAL_SEC;
  const tolerance = parseNonNegativeInt(draft.testToleranceMs) ?? DEFAULT_TEST_TOLERANCE_MS;
  const body: UpdateNodePoolInput = {
    name: draft.name.trim(),
    sources: draft.sourceMode === 'all' ? 'all' : [...draft.sourceIds],
    include: draft.include.trim() || null,
    exclude: draft.exclude.trim() || null,
    region: draft.region.trim() ? draft.region.trim().toUpperCase() : null,
    type: draft.type,
    test: draft.testEnabled
      ? {
          url: draft.testUrl.trim(),
          intervalSec: interval,
          toleranceMs: tolerance,
        }
      : null,
    hidden: !draft.visible,
  };
  if (original.kind === 'stability') {
    body.members = draft.members.length > 0 ? [...draft.members] : null;
  }
  // Only write the icon when the user actually changed it, so unchanged pools keep their payload
  // byte-identical (and the built-in "my changes" history stays quiet).
  const icon = draft.icon.trim();
  if (icon !== (original.icon ?? '')) body.icon = icon || null;
  return body;
}

/** Default payload for the "new pool" dialog. */
export function draftToCreateBody(draft: Pick<PoolDraft, 'name' | 'type' | 'include' | 'exclude'>, visible = false) {
  const include = draft.include.trim();
  const exclude = draft.exclude.trim();
  const body: CreateNodePoolInput = {
    name: draft.name.trim(),
    kind: 'trait',
    type: draft.type,
    sources: 'all',
    hidden: !visible,
    ...(include ? { include } : {}),
    ...(exclude ? { exclude } : {}),
  };
  return body;
}

/** Plain label for a slot id, falling back to the id when the slot is gone. */
export function slotLabel(slotId: string, slotNames: ReadonlyMap<string, string>): string {
  return slotNames.get(slotId) ?? slotId;
}

/** Human-readable source line for a card: all airports or the number of chosen ones. */
export function poolSourceCount(pool: Pick<PoolApiItem, 'sources'>): number {
  return pool.sources === 'all' ? 0 : pool.sources.length;
}

/**
 * B4-POLISH1: pools of your own that no template references yet ("我建的节点池").
 * Built-in pools are catalog entries the app always ships, so they never count here.
 */
export function unusedCustomPools(pools: readonly PoolApiItem[]): PoolApiItem[] {
  return pools.filter((pool) => pool.origin !== 'builtin' && (pool.usedBy?.length ?? 0) === 0);
}

/**
 * B4-POLISH1: list filter driven by the "有 N 个节点池没有被任何模板使用" summary row.
 * Only the display is filtered; deleting in bulk still needs a back-end endpoint.
 */
export function filterPoolsForList(pools: readonly PoolApiItem[], unusedOnly: boolean): PoolGroups {
  const groups = splitPoolsByOrigin(pools);
  if (!unusedOnly) return groups;
  const unusedIds = new Set(unusedCustomPools(pools).map((pool) => pool.id));
  return {
    builtin: [],
    custom: groups.custom.filter((pool) => unusedIds.has(pool.id)),
  };
}
