import type { OutputProfile } from '../shared/clients';
import type { AppCard, PolicyRef } from '../shared/schemas/card';
import type {
  ComplexityTier,
  DnsProfile,
  NodePool,
  NodeSlot,
  TemplateBody,
  TemplateCardRef,
  TemplateGroupMode,
  TemplateRecord,
} from '../shared/schemas/template';
import { DEFAULT_HEALTH_CHECK } from '../domain/templates/model';
import { buildDefaultModulesForComplexity } from '../domain/templates/modules';
import { starterTierToComplexity as mapStarterTierToComplexity } from '../domain/templates/pools';
import { getStageOrder } from '../domain/templates/stages';
import { BUILTIN_POLICY_GROUPS } from './policy-groups';
import { ALL_AUTO_POOL, REGION_POOLS, STABILITY_FALLBACK_POOL, TRAIT_POOLS } from './pools';

/** Canonical 3 beginner-friendly starter tiers (D4, §5.2): 少一点 / 推荐组合 / 全都要. */
export const CANONICAL_STARTER_TIERS = ['less', 'recommended', 'all'] as const;
export type CanonicalStarterTemplateTier = (typeof CANONICAL_STARTER_TIERS)[number];

/** Built-in starter tiers exposed to users. */
export const STARTER_TEMPLATE_TIERS = CANONICAL_STARTER_TIERS;

/** Legacy 4 tier identifiers retained for API & existing template compatibility. */
export const LEGACY_STARTER_TIERS = ['minimal', 'light', 'standard', 'heavy'] as const;
export type LegacyStarterTemplateTier = (typeof LEGACY_STARTER_TIERS)[number];

/** All accepted starter tier values (canonical 3 + legacy 4 aliases). */
export const ALL_STARTER_TEMPLATE_TIERS = [...CANONICAL_STARTER_TIERS, ...LEGACY_STARTER_TIERS] as const;
export type StarterTemplateTier = (typeof ALL_STARTER_TEMPLATE_TIERS)[number];

const LEGACY_TIER_TO_CANONICAL: Readonly<Record<LegacyStarterTemplateTier, CanonicalStarterTemplateTier>> = {
  minimal: 'less',
  light: 'less',
  standard: 'recommended',
  heavy: 'all',
};

const LEGACY_TIER_SLUGS: Readonly<Record<LegacyStarterTemplateTier, string>> = {
  minimal: 'starter-minimal',
  light: 'starter-light',
  standard: 'starter-standard',
  heavy: 'starter-heavy',
};

/** Legacy starter slugs mapped to canonical 3-tier keys. */
export const LEGACY_STARTER_SLUG_MAP: Readonly<Record<string, CanonicalStarterTemplateTier>> = {
  'starter-minimal': 'less',
  'starter-light': 'less',
  'starter-standard': 'recommended',
  'starter-heavy': 'all',
  'starter-less': 'less',
  'starter-recommended': 'recommended',
  'starter-all': 'all',
};

/** Canonical and legacy starter tiers mapped to 3 complexity tiers (design §2, D12). */
export const STARTER_TIER_COMPLEXITY_MAP: Readonly<Record<StarterTemplateTier, ComplexityTier>> = {
  less: 'simple',
  minimal: 'simple',
  light: 'simple',
  recommended: 'advanced',
  standard: 'advanced',
  all: 'pro',
  heavy: 'pro',
};

/** Maps any canonical or legacy starter tier into one of the 3 complexity tiers. */
export function starterTierToComplexity(tier: StarterTemplateTier | string): ComplexityTier {
  return mapStarterTierToComplexity(tier);
}

/** Maps any canonical or legacy starter tier into one of the 3 canonical tiers. */
export function normalizeStarterTier(tier: StarterTemplateTier): CanonicalStarterTemplateTier {
  if (tier === 'less' || tier === 'recommended' || tier === 'all') return tier;
  return LEGACY_TIER_TO_CANONICAL[tier];
}

/** Resolves a canonical or legacy starter slug into its canonical tier, if known. */
export function resolveStarterTierBySlug(slug: string): CanonicalStarterTemplateTier | undefined {
  return LEGACY_STARTER_SLUG_MAP[slug.trim().toLowerCase()];
}

const DEFAULT_SLOT: NodeSlot = {
  id: 'slot-main',
  name: '主力订阅',
  excludeInfo: true,
  udp: true,
  healthCheck: {
    url: DEFAULT_HEALTH_CHECK.url,
    intervalSec: DEFAULT_HEALTH_CHECK.intervalSec,
  },
};

const DEFAULT_DNS_PROFILE: DnsProfile = {
  mode: 'fake-ip',
  enable: true,
  ipv6: false,
  defaultNameserver: ['223.5.5.5', '119.29.29.29'],
  nameserver: ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'],
  fallback: ['https://1.1.1.1/dns-query', 'https://dns.google/dns-query'],
  fakeIpFilter: ['*.lan', '*.local', 'time.*.com', 'ntp.*.com', '+.msftconnecttest.com'],
};

const CORE_REGION_CODES_SET = new Set(['HK', 'TW', 'JP', 'SG', 'US', 'KR']);
const CORE_REGION_POOLS: readonly NodePool[] = REGION_POOLS.filter(
  (p) => p.region && CORE_REGION_CODES_SET.has(p.region),
);

const SIMPLE_POOL_IDS = new Set<string>(['pool-all-auto']);
const ADVANCED_POOL_IDS = new Set<string>(['pool-all-auto', ...CORE_REGION_POOLS.map((p) => p.id)]);
const PRO_STABILITY_POOL: NodePool = {
  ...structuredClone(STABILITY_FALLBACK_POOL),
  members: ['pool-trait-dedicated', 'region-hk', 'region-sg', 'region-jp', 'pool-all-auto'],
};
const PRO_POOL_IDS = new Set<string>([
  ALL_AUTO_POOL.id,
  ...REGION_POOLS.map((p) => p.id),
  ...TRAIT_POOLS.map((p) => p.id),
  PRO_STABILITY_POOL.id,
]);

const TRAIT_POOL_REFS: PolicyRef[] = TRAIT_POOLS.map((pool) => ({
  kind: 'pool',
  poolId: pool.id,
}));
const CORE_REGION_REFS: PolicyRef[] = CORE_REGION_POOLS.map((pool) => ({
  kind: 'region',
  regionGroupId: pool.id,
}));
const ALL_REGION_REFS: PolicyRef[] = REGION_POOLS.map((pool) => ({
  kind: 'region',
  regionGroupId: pool.id,
}));

function sortTierCardsByStageAndHierarchy(cards: readonly AppCard[]): AppCard[] {
  const indexMap = new Map<string, number>(cards.map((card, index) => [card.id, index]));
  const sorted = [...cards].sort((a, b) => {
    const stageDiff = getStageOrder(a.stage) - getStageOrder(b.stage);
    if (stageDiff !== 0) return stageDiff;
    return (indexMap.get(a.id) ?? 0) - (indexMap.get(b.id) ?? 0);
  });

  // Pull L2 children before their parent L1 within the same stage (and across stages when parents precede children).
  let moved = true;
  let guard = 0;
  while (moved && guard < sorted.length * 2) {
    moved = false;
    guard += 1;
    const pos = new Map<string, number>(sorted.map((card, index) => [card.id, index]));
    for (let i = 0; i < sorted.length; i += 1) {
      const card = sorted[i]!;
      if (!card.parent) continue;
      const parentIdx = pos.get(card.parent);
      if (parentIdx === undefined || parentIdx >= i) continue;
      if (getStageOrder(sorted[parentIdx]!.stage) !== getStageOrder(card.stage)) continue;
      sorted.splice(i, 1);
      sorted.splice(parentIdx, 0, card);
      moved = true;
      break;
    }
  }

  return sorted;
}

function buildStarterCardRefsForTier(
  tier: 'simple' | 'advanced' | 'pro',
  allowedPoolIds: ReadonlySet<string>,
): TemplateCardRef[] {
  const tierCards = sortTierCardsByStageAndHierarchy(
    BUILTIN_POLICY_GROUPS.filter((card) => card.starterTiers?.includes(tier)),
  );
  return tierCards.map((card): TemplateCardRef => {
    if (card.id === 'auto-select') {
      return { cardId: 'auto-select', enabled: true };
    }
    if (card.id === 'proxy-select') {
      const candidates: PolicyRef[] =
        tier === 'simple'
          ? [
              { kind: 'pool', poolId: ALL_AUTO_POOL.id },
              { kind: 'card', cardId: 'auto-select' },
              { kind: 'slot', slotId: 'slot-main' },
              { kind: 'builtin', id: 'DIRECT' },
            ]
          : tier === 'advanced'
            ? [
                { kind: 'card', cardId: 'auto-select' },
                { kind: 'pool', poolId: ALL_AUTO_POOL.id },
                ...CORE_REGION_REFS,
                { kind: 'slot', slotId: 'slot-main' },
                { kind: 'builtin', id: 'DIRECT' },
              ]
            : [
                { kind: 'card', cardId: 'auto-select' },
                { kind: 'pool', poolId: PRO_STABILITY_POOL.id },
                ...ALL_REGION_REFS,
                ...TRAIT_POOL_REFS,
                { kind: 'slot', slotId: 'slot-main' },
                { kind: 'builtin', id: 'DIRECT' },
              ];
      return { cardId: 'proxy-select', enabled: true, overrides: { group: { candidates } } };
    }

    const filteredCandidates = card.group.candidates.filter((ref) => {
      if (ref.kind === 'region') return allowedPoolIds.has(ref.regionGroupId);
      if (ref.kind === 'pool') return allowedPoolIds.has(ref.poolId);
      return true;
    });

    const changed = filteredCandidates.length !== card.group.candidates.length;
    if (!changed) {
      return { cardId: card.id, enabled: true };
    }

    const ensuredCandidates =
      filteredCandidates.length > 0
        ? filteredCandidates
        : tier === 'simple'
          ? [
              { kind: 'card', cardId: 'proxy-select' } as const,
              { kind: 'card', cardId: 'auto-select' } as const,
              { kind: 'pool', poolId: ALL_AUTO_POOL.id } as const,
            ]
          : ([
              { kind: 'card', cardId: 'proxy-select' } as const,
              { kind: 'card', cardId: 'auto-select' } as const,
            ] satisfies PolicyRef[]);

    return {
      cardId: card.id,
      enabled: true,
      overrides: {
        group: { candidates: ensuredCandidates },
      },
    };
  });
}

type StarterTemplatePreset = {
  tier: CanonicalStarterTemplateTier;
  id: string;
  slug: string;
  name: string;
  description: string;
  recommended?: boolean;
  buildBody: (groupMode: TemplateGroupMode, output: OutputProfile) => TemplateBody;
};

const STARTER_PRESETS: Record<CanonicalStarterTemplateTier, StarterTemplatePreset> = {
  less: {
    tier: 'less',
    id: 'builtin-less',
    slug: 'starter-less',
    name: '少一点',
    description: '9 个核心策略组配「全部节点」自动测速与 DNS 防泄漏，轻量上手无负担。',
    buildBody: (groupMode, output) => ({
      slots: [structuredClone(DEFAULT_SLOT)],
      pools: [structuredClone(ALL_AUTO_POOL)],
      regionGroups: [],
      cards: buildStarterCardRefsForTier('simple', SIMPLE_POOL_IDS),
      groupMode,
      complexity: 'simple',
      cardLibrary: 'v2',
      emojiPrefix: false,
      final: { kind: 'card', cardId: 'final-fallback' },
      output,
      dns: structuredClone(DEFAULT_DNS_PROFILE),
      general: {
        testUrl: DEFAULT_HEALTH_CHECK.url,
        testIntervalSec: DEFAULT_HEALTH_CHECK.intervalSec,
        ipv6: false,
      },
      modules: buildDefaultModulesForComplexity('simple'),
    }),
  },

  recommended: {
    tier: 'recommended',
    id: 'builtin-recommended',
    slug: 'starter-recommended',
    name: '推荐组合',
    description: '39 个三层精选策略组（L1 全开 + 11 个主力站点）与 6 大核心地区节点池，日常分流均衡推荐。',
    recommended: true,
    buildBody: (groupMode, output) => ({
      slots: [structuredClone(DEFAULT_SLOT)],
      pools: [structuredClone(ALL_AUTO_POOL), ...structuredClone(CORE_REGION_POOLS)],
      regionGroups: [],
      cards: buildStarterCardRefsForTier('advanced', ADVANCED_POOL_IDS),
      groupMode,
      complexity: 'advanced',
      cardLibrary: 'v2',
      emojiPrefix: false,
      final: { kind: 'card', cardId: 'final-fallback' },
      output,
      dns: structuredClone(DEFAULT_DNS_PROFILE),
      general: {
        testUrl: DEFAULT_HEALTH_CHECK.url,
        testIntervalSec: DEFAULT_HEALTH_CHECK.intervalSec,
        ipv6: false,
      },
      modules: buildDefaultModulesForComplexity('advanced'),
    }),
  },

  all: {
    tier: 'all',
    id: 'builtin-all',
    slug: 'starter-all',
    name: '全都要',
    description: '默认启用 60 个核心策略组（另有 23 个社区与长尾扩展可选）配 12 个地区池与特征池，深度分流全覆盖。',
    buildBody: (groupMode, output) => ({
      slots: [structuredClone(DEFAULT_SLOT)],
      pools: [
        structuredClone(ALL_AUTO_POOL),
        ...structuredClone(REGION_POOLS),
        ...structuredClone(TRAIT_POOLS),
        structuredClone(PRO_STABILITY_POOL),
      ],
      regionGroups: [],
      cards: buildStarterCardRefsForTier('pro', PRO_POOL_IDS),
      groupMode,
      complexity: 'pro',
      cardLibrary: 'v2',
      emojiPrefix: false,
      final: { kind: 'card', cardId: 'final-fallback' },
      output,
      dns: structuredClone(DEFAULT_DNS_PROFILE),
      general: {
        testUrl: DEFAULT_HEALTH_CHECK.url,
        testIntervalSec: DEFAULT_HEALTH_CHECK.intervalSec,
        ipv6: false,
      },
      modules: buildDefaultModulesForComplexity('pro'),
    }),
  },
};

export type BuildStarterTemplateOptions = {
  /** Template-level business group mode (`select` or `fallback`, design §10.4). */
  groupMode?: TemplateGroupMode;
  /** Default output profile (`full` or `minimal`, design §10.13). */
  output?: OutputProfile;
};

/**
 * Instantiates one of the 3 built-in starter templates (少一点 / 推荐组合 / 全都要)
 * matching `docs/policy-groups-catalog.md` (9 / 39 / 60 default groups)
 * with backward-compatible mapping for legacy 4-tier names (`minimal` / `light` / `standard` / `heavy`)
 * and preserved legacy slugs (pure function, no I/O).
 */
export function buildStarterTemplate(tier: StarterTemplateTier, options?: BuildStarterTemplateOptions): TemplateRecord {
  const canonicalTier = normalizeStarterTier(tier);
  const preset = STARTER_PRESETS[canonicalTier];
  const groupMode: TemplateGroupMode = options?.groupMode ?? 'select';
  const output: OutputProfile = options?.output ?? 'full';
  const slug = tier in LEGACY_TIER_SLUGS ? LEGACY_TIER_SLUGS[tier as LegacyStarterTemplateTier] : preset.slug;

  return {
    id: preset.id,
    slug,
    name: preset.name,
    description: preset.description,
    baseKind: 'builtin',
    baseBody: preset.buildBody(groupMode, output),
    overlay: [],
    currentVersion: 1,
  };
}

/** The 3 default starter templates (`少一点` / `推荐组合` / `全都要`, `groupMode: 'select'`, `output: 'full'`). */
export const BUILTIN_TEMPLATES: readonly TemplateRecord[] = CANONICAL_STARTER_TIERS.map((tier) =>
  buildStarterTemplate(tier),
);

/**
 * Instantiates a complexity-tier starter template (`simple` | `advanced` | `pro`, design §2, §A.4):
 * - `simple`: 9 policy groups + all-nodes auto pool + `dns-leak-guard` (`TUN` off)
 * - `advanced`: 39 policy groups + 6 core region pools + all-nodes + `dns-leak-guard`/`sniffer`/`disable-quic`/`ad-block`
 * - `pro`: 60 default policy groups (23 `pro-ext` optional) + 12 region pools + residential + low-rate + all modules (`TUN` off)
 */
export function buildComplexityStarterTemplate(
  complexity: ComplexityTier,
  options?: BuildStarterTemplateOptions,
): TemplateRecord {
  if (complexity === 'advanced') {
    return buildStarterTemplate('recommended', options);
  }
  if (complexity === 'pro') {
    return buildStarterTemplate('all', options);
  }

  const starter = buildStarterTemplate('less', options);
  return {
    ...starter,
    id: 'builtin-simple',
    slug: 'starter-simple',
    name: '简易',
    description: '9 个核心策略组配「全部节点」自动测速与 DNS 防泄漏，轻量上手无负担。',
  };
}
