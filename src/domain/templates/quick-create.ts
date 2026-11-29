import type { TemplateClientId } from '../../shared/clients';
import type { AppCard, PolicyRef } from '../../shared/schemas/card';
import type {
  NodeCombineMode,
  QuickCreateNodePoolOptions,
  QuickCreatePreviewSummary,
  QuickCreateScenarioInput,
  WizardGroupMode,
  WizardRouteTarget,
  WizardScenarioId,
} from '../../shared/schemas/quick-create';
import type {
  ComplexityTier,
  NodePool,
  NodeSlot,
  RegionGroup,
  TemplateBody,
  TemplateCardRef,
  TemplateModuleBinding,
} from '../../shared/schemas/template';
import { getRegionDefinition } from '../nodes/regions';
import { DEFAULT_HEALTH_CHECK } from './model';
import { buildDefaultModulesForComplexity, type EnhancementModule } from './modules';
import { extractBuiltinPoolPresets, regionGroupToNodePool } from './pools';
import { buildProviderPools } from './provider-pools';

export type WizardPresetTier = 'less' | 'recommended' | 'all';
export type LegacyWizardPresetTier = 'minimal' | 'light' | 'standard' | 'heavy';
export type AnyWizardPresetTier = WizardPresetTier | LegacyWizardPresetTier;

export function normalizeWizardPresetTier(tier: AnyWizardPresetTier): WizardPresetTier {
  if (tier === 'less' || tier === 'recommended' || tier === 'all') return tier;
  if (tier === 'minimal' || tier === 'light') return 'less';
  if (tier === 'standard') return 'recommended';
  return 'all';
}

export type WizardScenarioDefinition = {
  id: WizardScenarioId;
  defaultEnabled: boolean;
  configurableRoute: boolean;
  defaultRoute: WizardRouteTarget;
  cardIds: readonly string[];
};

/**
 * Exact scenario-to-built-in-card mapping from plan §4.6.
 */
export const WIZARD_SCENARIO_DEFINITIONS: readonly WizardScenarioDefinition[] = [
  {
    id: 'domestic-direct',
    defaultEnabled: true,
    configurableRoute: false,
    defaultRoute: 'direct',
    cardIds: ['lan-direct', 'custom-direct', 'domestic-direct'],
  },
  {
    id: 'ad-block',
    defaultEnabled: true,
    configurableRoute: false,
    defaultRoute: 'reject',
    cardIds: ['ad-block'],
  },
  {
    id: 'ai',
    defaultEnabled: true,
    configurableRoute: true,
    defaultRoute: 'auto',
    cardIds: ['openai', 'ai-services'],
  },
  {
    id: 'telegram',
    defaultEnabled: true,
    configurableRoute: true,
    defaultRoute: 'proxy',
    cardIds: ['telegram'],
  },
  {
    id: 'streaming',
    defaultEnabled: true,
    configurableRoute: true,
    defaultRoute: 'proxy',
    cardIds: ['youtube', 'netflix', 'disney-plus', 'spotify', 'tiktok'],
  },
  {
    id: 'bilibili-hkmt',
    defaultEnabled: false,
    configurableRoute: true,
    defaultRoute: 'proxy',
    cardIds: ['bilibili-hkmt'],
  },
  {
    id: 'social',
    defaultEnabled: false,
    configurableRoute: true,
    defaultRoute: 'proxy',
    cardIds: ['twitter', 'discord'],
  },
  {
    id: 'github',
    defaultEnabled: false,
    configurableRoute: true,
    defaultRoute: 'proxy',
    cardIds: ['github'],
  },
  {
    id: 'gaming',
    defaultEnabled: false,
    configurableRoute: true,
    defaultRoute: 'proxy',
    cardIds: ['steam', 'gaming-platforms'],
  },
  {
    id: 'apple-ms-google',
    defaultEnabled: false,
    configurableRoute: true,
    defaultRoute: 'proxy',
    cardIds: ['apple', 'microsoft', 'onedrive', 'google', 'google-fcm'],
  },
];

export const WIZARD_SCENARIO_MAP = new Map<WizardScenarioId, WizardScenarioDefinition>(
  WIZARD_SCENARIO_DEFINITIONS.map((def) => [def.id, def]),
);

/**
 * Always-enabled infrastructure & fallback cards (plan §4.6).
 * Not shown as toggleable switches in the wizard.
 */
export const ALWAYS_ENABLED_CARD_IDS: readonly string[] = [
  'auto-select',
  'proxy-select',
  'direct-select',
  'reject-select',
  'foreign-domain-fallback',
  'gfw-proxy',
  'non-standard-ports',
  'speedtest',
  'final-fallback',
];

/** Canonical 7-layer stage order of all built-in cards. */
export const CANONICAL_BUILTIN_CARD_ORDER: readonly string[] = [
  // Stage 1: pre-direct (base direct/reject hubs first, then pre-direct matchers)
  'direct-select',
  'reject-select',
  'lan-direct',
  'custom-direct',
  'apple-push',
  'iptv',
  'gaming-download',
  'pt-tracker',
  'ad-block',
  'tracker-block',
  // Stage 2: app (L2 before parent L1)
  'openai',
  'claude',
  'gemini',
  'copilot',
  'grok',
  'perplexity',
  'ai-services',
  'ai-cn',
  'telegram',
  'discord',
  'whatsapp',
  'line',
  'zoom',
  'messaging',
  'twitter',
  'facebook-instagram',
  'reddit',
  'tiktok',
  'social-media',
  'youtube',
  'netflix',
  'disney-plus',
  'hbo-max',
  'prime-video',
  'apple-tvplus',
  'twitch',
  'bahamut',
  'tvb',
  'bilibili-hkmt',
  'spotify',
  'apple-music',
  'emby',
  'foreign-media',
  'steam',
  'epic',
  'playstation',
  'xbox',
  'nintendo',
  'gaming-platforms',
  'github',
  'gitlab',
  'docker-hub',
  'npm',
  'huggingface',
  'containers',
  'developer-services',
  'google-scholar',
  'scholar',
  'onedrive',
  'dropbox',
  'notion',
  'foreign-netdisk',
  'google-fcm',
  'google',
  'icloud',
  'apple',
  'microsoft',
  'paypal',
  'stripe',
  'amazon',
  'ebay',
  'ecommerce',
  'binance',
  'cryptocurrency',
  'speedtest',
  // Stage 3: proxy-fallback
  'proxy-select',
  'auto-select',
  'foreign-domain-fallback',
  'gfw-proxy',
  // Stage 4: legacy ip
  'proxy-ip',
  // Stage 5: domestic
  'domestic-direct',
  'domestic-cdn',
  // Stage 6: port
  'non-standard-ports',
  // Stage 7: final
  'final-fallback',
];

export const CORE_REGION_CODES: readonly string[] = ['HK', 'TW', 'JP', 'SG', 'US', 'KR'];

export function buildRegionGroupId(code: string): string {
  return `region-${code.trim().toLowerCase()}`;
}

export function buildRegionGroupForCode(code: string, slotId: string | null = 'slot-main'): RegionGroup | null {
  const normalized = code.trim().toUpperCase();
  const def = getRegionDefinition(normalized);
  if (!def) return null;
  return {
    id: buildRegionGroupId(def.code),
    name: `${def.flag} ${def.nameZh}节点`,
    region: def.code,
    type: 'url-test',
    ...(slotId ? { slotId } : {}),
    test: { ...DEFAULT_HEALTH_CHECK },
  };
}

/**
 * Normalizes and deduplicates an airport subscription display name.
 * Blank names default to `机场 1`, `机场 2`, ... skipping already-used names.
 */
export function normalizeSubscriptionName(
  rawName: string | undefined,
  index: number,
  usedLowerNames: Set<string>,
): string {
  const trimmed = rawName?.trim();
  if (!trimmed) {
    let seq = index + 1;
    let candidate = `机场 ${seq}`;
    while (usedLowerNames.has(candidate.toLowerCase())) {
      seq += 1;
      candidate = `机场 ${seq}`;
    }
    usedLowerNames.add(candidate.toLowerCase());
    return candidate;
  }

  if (!usedLowerNames.has(trimmed.toLowerCase())) {
    usedLowerNames.add(trimmed.toLowerCase());
    return trimmed;
  }

  let suffix = 2;
  let candidate = `${trimmed} (${suffix})`;
  while (usedLowerNames.has(candidate.toLowerCase())) {
    suffix += 1;
    candidate = `${trimmed} (${suffix})`;
  }
  usedLowerNames.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Allocates a stable, human-readable slot ID.
 * Keeps `slot-main` for the first slot on an empty list to stay compatible
 * with legacy single-slot templates; subsequent slots use `slot-2`, `slot-3`, ...
 */
export function allocateSubscriptionSlotId(existingSlotIds: Set<string>): string {
  if (existingSlotIds.size === 0 && !existingSlotIds.has('slot-main')) {
    existingSlotIds.add('slot-main');
    return 'slot-main';
  }
  let seq = 2;
  let candidate = `slot-${seq}`;
  while (existingSlotIds.has(candidate)) {
    seq += 1;
    candidate = `slot-${seq}`;
  }
  existingSlotIds.add(candidate);
  return candidate;
}

/**
 * Builds normalized, deduplicated `NodeSlot[]` from quick-create subscription entries.
 * First subscription gets `slot-main`; subsequent ones get `slot-2`, `slot-3`, ...
 */
export function buildNormalizedQuickCreateSlots(subscriptions: ReadonlyArray<{ name?: string }>): NodeSlot[] {
  const usedLowerNames = new Set<string>();
  const usedSlotIds = new Set<string>();
  return subscriptions.map((sub, idx) => ({
    id: allocateSubscriptionSlotId(usedSlotIds),
    name: normalizeSubscriptionName(sub.name, idx, usedLowerNames),
    excludeInfo: true,
    udp: true,
  }));
}

export function buildCoreRegionGroups(): RegionGroup[] {
  return CORE_REGION_CODES.map((code) => buildRegionGroupForCode(code)).filter(
    (item): item is RegionGroup => item !== null,
  );
}

/**
 * Infers default route destination for a user ruleset based on its name (plan §4.2):
 *   - Contains Direct / 直连 -> 'direct'
 *   - Contains Reject / AD / 广告 / 拦截 -> 'reject'
 *   - Otherwise -> 'proxy'
 */
export function inferDefaultRouteForRulesetName(name: string): WizardRouteTarget {
  const trimmed = name.trim();
  if (!trimmed) return 'proxy';

  if (/(?:direct|直连|直連)/i.test(trimmed)) {
    return 'direct';
  }

  if (
    /(?:reject|广告|廣告|拦截|攔截|adblock|adguard)/i.test(trimmed) ||
    /(?:^|[^a-z])ad(?:s)?(?:$|[^a-z])/i.test(trimmed) ||
    /(?<![A-Z])AD(?![a-z])/.test(trimmed)
  ) {
    return 'reject';
  }

  return 'proxy';
}

const PRESET_ENABLED_SCENARIOS: Readonly<Record<WizardPresetTier, readonly WizardScenarioId[]>> = {
  less: ['domestic-direct', 'ai'],
  recommended: ['domestic-direct', 'ad-block', 'ai', 'telegram', 'streaming'],
  all: WIZARD_SCENARIO_DEFINITIONS.map((def) => def.id),
};

/**
 * Returns the scenario checkbox map for one of the 3 quick presets in wizard step 2 (D4, §5.2).
 * Accepts legacy 4-tier names (`minimal` / `light` / `standard` / `heavy`) for compatibility.
 */
export function getPresetScenarioSelection(tier: AnyWizardPresetTier): Record<WizardScenarioId, boolean> {
  const canonical = normalizeWizardPresetTier(tier);
  const enabledSet = new Set<WizardScenarioId>(PRESET_ENABLED_SCENARIOS[canonical]);
  const result = {} as Record<WizardScenarioId, boolean>;
  for (const def of WIZARD_SCENARIO_DEFINITIONS) {
    result[def.id] = enabledSet.has(def.id);
  }
  return result;
}

/**
 * Returns the matching preset tier if the current scenario checkbox map matches
 * one of the 3 presets exactly, otherwise `null`.
 */
export function detectMatchingPresetTier(
  selection: Readonly<Record<WizardScenarioId, boolean>>,
): WizardPresetTier | null {
  for (const tier of ['less', 'recommended', 'all'] as const) {
    const expected = getPresetScenarioSelection(tier);
    const matches = WIZARD_SCENARIO_DEFINITIONS.every((def) => Boolean(selection[def.id]) === expected[def.id]);
    if (matches) return tier;
  }
  return null;
}

export function getDefaultWizardScenarios(): QuickCreateScenarioInput[] {
  return WIZARD_SCENARIO_DEFINITIONS.map((def) => ({
    id: def.id,
    enabled: def.defaultEnabled,
    ...(def.configurableRoute ? { route: def.defaultRoute } : {}),
  }));
}

export type WizardClientOptionId =
  | 'clash-verge-rev'
  | 'flclash'
  | 'clash-party'
  | 'sing-box'
  | 'shadowrocket'
  | 'stash'
  | 'surge'
  | 'loon'
  | 'quantumult-x';

export type WizardClientOption = {
  id: WizardClientOptionId;
  client: TemplateClientId;
  displayName: string;
  shortDisplayNameZh: string;
  shortDisplayNameEn: string;
  groups: readonly ('desktop-android' | 'apple')[];
};

export const WIZARD_CLIENT_OPTIONS: readonly WizardClientOption[] = [
  {
    id: 'clash-verge-rev',
    client: 'mihomo',
    displayName: 'Clash Verge Rev',
    shortDisplayNameZh: 'Clash Verge Rev',
    shortDisplayNameEn: 'Clash Verge Rev',
    groups: ['desktop-android'],
  },
  {
    id: 'flclash',
    client: 'mihomo',
    displayName: 'FlClash',
    shortDisplayNameZh: 'FlClash',
    shortDisplayNameEn: 'FlClash',
    groups: ['desktop-android'],
  },
  {
    id: 'clash-party',
    client: 'mihomo',
    displayName: 'Clash Party',
    shortDisplayNameZh: 'Clash Party',
    shortDisplayNameEn: 'Clash Party',
    groups: ['desktop-android'],
  },
  {
    id: 'sing-box',
    client: 'sing-box',
    displayName: 'sing-box',
    shortDisplayNameZh: 'sing-box',
    shortDisplayNameEn: 'sing-box',
    groups: ['desktop-android', 'apple'],
  },
  {
    id: 'shadowrocket',
    client: 'shadowrocket',
    displayName: 'Shadowrocket',
    shortDisplayNameZh: '小火箭',
    shortDisplayNameEn: 'Shadowrocket',
    groups: ['apple'],
  },
  {
    id: 'stash',
    client: 'stash',
    displayName: 'Stash',
    shortDisplayNameZh: 'Stash',
    shortDisplayNameEn: 'Stash',
    groups: ['apple'],
  },
  {
    id: 'surge',
    client: 'surge',
    displayName: 'Surge',
    shortDisplayNameZh: 'Surge',
    shortDisplayNameEn: 'Surge',
    groups: ['apple'],
  },
  {
    id: 'loon',
    client: 'loon',
    displayName: 'Loon',
    shortDisplayNameZh: 'Loon',
    shortDisplayNameEn: 'Loon',
    groups: ['apple'],
  },
  {
    id: 'quantumult-x',
    client: 'quantumult-x',
    displayName: 'Quantumult X',
    shortDisplayNameZh: '圈X',
    shortDisplayNameEn: 'Quantumult X',
    groups: ['apple'],
  },
];

const WIZARD_CLIENT_OPTION_MAP = new Map<WizardClientOptionId, WizardClientOption>(
  WIZARD_CLIENT_OPTIONS.map((opt) => [opt.id, opt]),
);

/**
 * Maps selected wizard client option IDs into deduplicated `TEMPLATE_CLIENTS` IDs
 * while preserving user-facing display names (Clash Verge Rev / FlClash / Clash Party -> mihomo).
 */
export function mapWizardClientSelection(selectedIds: readonly WizardClientOptionId[]): {
  clients: TemplateClientId[];
  clientDisplayNames: string[];
  clientLabels: Partial<Record<TemplateClientId, string>>;
} {
  const seenOptions = new Set<WizardClientOptionId>();
  const clients: TemplateClientId[] = [];
  const seenClients = new Set<TemplateClientId>();
  const clientDisplayNames: string[] = [];
  const namesByClient = new Map<TemplateClientId, string[]>();

  for (const optId of selectedIds) {
    if (seenOptions.has(optId)) continue;
    const opt = WIZARD_CLIENT_OPTION_MAP.get(optId);
    if (!opt) continue;
    seenOptions.add(optId);
    clientDisplayNames.push(opt.displayName);
    if (!seenClients.has(opt.client)) {
      seenClients.add(opt.client);
      clients.push(opt.client);
    }
    const existingNames = namesByClient.get(opt.client) ?? [];
    existingNames.push(opt.displayName);
    namesByClient.set(opt.client, existingNames);
  }

  const clientLabels: Partial<Record<TemplateClientId, string>> = {};
  for (const [client, names] of namesByClient) {
    clientLabels[client] = names.join(' / ');
  }

  return { clients, clientDisplayNames, clientLabels };
}

function dedupePolicyRefs(refs: readonly PolicyRef[]): PolicyRef[] {
  const result: PolicyRef[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const key =
      ref.kind === 'builtin'
        ? `builtin:${ref.id}`
        : ref.kind === 'card'
          ? `card:${ref.cardId}`
          : ref.kind === 'region'
            ? `region:${ref.regionGroupId}`
            : ref.kind === 'pool'
              ? `pool:${ref.poolId}`
              : `slot:${ref.slotId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(ref);
  }
  return result;
}

export function extractRegionCodeFromRoute(route: WizardRouteTarget | undefined): string | null {
  if (!route || !route.startsWith('region:')) return null;
  const code = route.slice('region:'.length).trim().toUpperCase();
  return code || null;
}

/**
 * Resolves the template's `regionGroups` according to `groupMode` (plan §5):
 *   - `auto`: no region groups (except explicitly routed region targets)
 *   - `select`: no region groups (except explicitly routed region targets)
 *   - `region`: only regions present in subscription nodes, or `CORE_REGION_GROUPS` when no subscription
 */
export function resolveWizardRegionGroups(options: {
  groupMode: WizardGroupMode;
  hasSubscription: boolean;
  detectedRegions?: readonly string[];
  requiredRegionCodes?: readonly string[];
  slotId?: string | null;
}): RegionGroup[] {
  const codes: string[] = [];
  const seen = new Set<string>();
  const addCode = (raw: string) => {
    const normalized = raw.trim().toUpperCase();
    if (!normalized || seen.has(normalized)) return;
    if (!getRegionDefinition(normalized)) return;
    seen.add(normalized);
    codes.push(normalized);
  };

  if (options.groupMode === 'region') {
    const validDetected = (options.detectedRegions ?? []).filter((code) => Boolean(getRegionDefinition(code)));
    if (options.hasSubscription && validDetected.length > 0) {
      for (const code of validDetected) addCode(code);
    } else {
      for (const code of CORE_REGION_CODES) addCode(code);
    }
  }

  for (const code of options.requiredRegionCodes ?? []) {
    addCode(code);
  }

  const targetSlotId = options.slotId === undefined ? 'slot-main' : options.slotId;
  return codes
    .map((code) => buildRegionGroupForCode(code, targetSlotId))
    .filter((item): item is RegionGroup => item !== null);
}

/**
 * Maps a wizard route destination (`proxy | auto | direct | reject | region:XX`)
 * to ordered `PolicyRef[]` candidates.
 */
export function buildRouteCandidates(
  route: WizardRouteTarget,
  options: {
    availableRegionGroupIds: readonly string[];
    groupMode: WizardGroupMode;
  },
): PolicyRef[] {
  const regionRefs: PolicyRef[] = options.availableRegionGroupIds.map((regionGroupId) => ({
    kind: 'region',
    regionGroupId,
  }));

  if (route === 'direct') {
    return dedupePolicyRefs([
      { kind: 'builtin', id: 'DIRECT' },
      { kind: 'card', cardId: options.groupMode === 'auto' ? 'auto-select' : 'proxy-select' },
    ]);
  }

  if (route === 'reject') {
    return dedupePolicyRefs([
      { kind: 'builtin', id: 'REJECT' },
      { kind: 'builtin', id: 'REJECT-DROP' },
      { kind: 'builtin', id: 'DIRECT' },
    ]);
  }

  if (route === 'auto') {
    return dedupePolicyRefs([
      { kind: 'card', cardId: 'auto-select' },
      { kind: 'card', cardId: 'proxy-select' },
      ...regionRefs,
      { kind: 'builtin', id: 'DIRECT' },
    ]);
  }

  if (route.startsWith('region:')) {
    const code = route.slice('region:'.length).toUpperCase();
    const regionGroupId = buildRegionGroupId(code);
    const hasRegion = options.availableRegionGroupIds.includes(regionGroupId);
    return dedupePolicyRefs([
      ...(hasRegion ? [{ kind: 'region' as const, regionGroupId }] : []),
      { kind: 'card', cardId: options.groupMode === 'auto' ? 'auto-select' : 'proxy-select' },
      { kind: 'card', cardId: 'auto-select' },
      { kind: 'card', cardId: 'proxy-select' },
      { kind: 'builtin', id: 'DIRECT' },
    ]);
  }

  // 'proxy'
  return dedupePolicyRefs([
    { kind: 'card', cardId: 'proxy-select' },
    { kind: 'card', cardId: 'auto-select' },
    ...regionRefs,
    { kind: 'builtin', id: 'DIRECT' },
  ]);
}

export type QuickCreateResolvedRuleset = {
  rulesetId: string;
  name: string;
  slug: string;
  route: WizardRouteTarget;
  cardId: string;
  cardSlug: string;
};

export type BuildQuickCreateTemplateBodyInput = {
  standardBaseBody: TemplateBody;
  builtinCards: readonly AppCard[];
  builtinPools: readonly NodePool[];
  complexity?: ComplexityTier;
  scenarios: readonly QuickCreateScenarioInput[];
  rulesets: readonly QuickCreateResolvedRuleset[];
  groupMode: WizardGroupMode;
  combineMode?: NodeCombineMode;
  slots?: readonly NodeSlot[];
  hasSubscription: boolean;
  detectedRegions?: readonly string[];
  clientDisplayNames?: readonly string[];
  clientLabels?: Partial<Record<TemplateClientId, string>>;
  previewSummary?: QuickCreatePreviewSummary;
  subscriptionPreviews?: Record<string, QuickCreatePreviewSummary>;
  nodePoolOptions?: QuickCreateNodePoolOptions;
  modules?: readonly TemplateModuleBinding[];
  moduleRegistry?: readonly EnhancementModule[];
};

export type BuildQuickCreateTemplateBodyResult = {
  body: TemplateBody;
  generatedCards: AppCard[];
  normalizedScenarios: QuickCreateScenarioInput[];
};

function buildSimpleRulesetCandidates(route: WizardRouteTarget, allAutoPoolId: string): PolicyRef[] {
  if (route === 'direct') {
    return dedupePolicyRefs([
      { kind: 'builtin', id: 'DIRECT' },
      { kind: 'card', cardId: 'proxy-select' },
    ]);
  }
  if (route === 'reject') {
    return dedupePolicyRefs([
      { kind: 'builtin', id: 'REJECT' },
      { kind: 'builtin', id: 'REJECT-DROP' },
      { kind: 'builtin', id: 'DIRECT' },
    ]);
  }
  if (route === 'auto') {
    return dedupePolicyRefs([
      { kind: 'pool', poolId: allAutoPoolId },
      { kind: 'card', cardId: 'proxy-select' },
      { kind: 'builtin', id: 'DIRECT' },
    ]);
  }
  return dedupePolicyRefs([
    { kind: 'card', cardId: 'proxy-select' },
    { kind: 'pool', poolId: allAutoPoolId },
    { kind: 'builtin', id: 'DIRECT' },
  ]);
}

function buildProPools(options: {
  regionGroups: readonly RegionGroup[];
  slots: readonly NodeSlot[];
  groupMode: WizardGroupMode;
  combineMode: NodeCombineMode;
  includeProviderPools?: boolean;
  traitPoolIds?: readonly string[];
  allAutoPool: NodePool;
  traitPools: readonly NodePool[];
  stabilityFallbackPool: NodePool;
}): {
  pools: NodePool[];
  traitRefs: PolicyRef[];
  hasStabilityPool: boolean;
} {
  const defaultRegionHidden = options.groupMode !== 'region';
  const regionPools = options.regionGroups.map((rg) =>
    regionGroupToNodePool(rg, { defaultHidden: defaultRegionHidden }),
  );
  const providerPools =
    options.includeProviderPools === false
      ? []
      : buildProviderPools(options.slots, { hidden: options.combineMode !== 'perProvider' });
  const allowedTraits = options.traitPoolIds ? new Set(options.traitPoolIds) : null;
  const traitPools = (
    allowedTraits ? options.traitPools.filter((pool) => allowedTraits.has(pool.id)) : options.traitPools
  ).map((pool) => structuredClone(pool));
  const allPool = structuredClone(options.allAutoPool);

  const presentIds = new Set<string>([
    allPool.id,
    ...regionPools.map((p) => p.id),
    ...providerPools.map((p) => p.id),
    ...traitPools.map((p) => p.id),
  ]);
  const filteredMembers = (options.stabilityFallbackPool.members ?? []).filter((id) => presentIds.has(id));
  const stabilityPool: NodePool = {
    ...structuredClone(options.stabilityFallbackPool),
    members: filteredMembers.length > 0 ? filteredMembers : [options.allAutoPool.id],
  };

  return {
    pools: [allPool, ...regionPools, ...providerPools, ...traitPools, stabilityPool],
    traitRefs: traitPools.map((pool) => ({ kind: 'pool', poolId: pool.id })),
    hasStabilityPool: true,
  };
}

/**
 * Pure domain builder for `POST /api/templates/quick-create`:
 * supports 3 complexity tiers (`simple` default per D13, `advanced`, `pro`),
 * prepends user ruleset cards in exact input order, maps routes and `groupMode`,
 * and embeds `wizardMeta` for M2b simple-view editing.
 */
export function buildQuickCreateTemplateBody(
  input: BuildQuickCreateTemplateBodyInput,
): BuildQuickCreateTemplateBodyResult {
  const builtinCardMap = new Map<string, AppCard>(input.builtinCards.map((card) => [card.id, card]));
  const poolPresets = extractBuiltinPoolPresets(input.builtinPools);
  const { allAutoPool, regionCodes, traitPools: builtinTraitPools, stabilityFallbackPool } = poolPresets;
  const complexity: ComplexityTier = input.complexity ?? 'simple';

  const effectiveSlots: NodeSlot[] = input.slots
    ? structuredClone([...input.slots])
    : structuredClone(input.standardBaseBody.slots);
  const singleMainSlot = effectiveSlots.length === 1 && effectiveSlots[0].id === 'slot-main';
  const combineMode: NodeCombineMode = input.combineMode ?? 'merge';
  const slotRefs: PolicyRef[] = effectiveSlots.map((slot) => ({ kind: 'slot', slotId: slot.id }));
  const baseBody = structuredClone(input.standardBaseBody);

  // Simple tier (default D13):
  // - Single hidden auto-test pool (all nodes)
  // - Strictly 3 visible policy groups: 🚀 代理, 🎯 直连, 🚫 拦截
  // - Rule order: user rulesets first -> LAN/private direct -> ad-block -> domestic direct -> catch-all proxy
  if (complexity === 'simple') {
    const scenarioOverrideMap = new Map<WizardScenarioId, QuickCreateScenarioInput>();
    for (const item of input.scenarios ?? []) {
      scenarioOverrideMap.set(item.id, item);
    }
    const normalizedScenarios: QuickCreateScenarioInput[] = WIZARD_SCENARIO_DEFINITIONS.map((def) => {
      const provided = scenarioOverrideMap.get(def.id);
      const isSimpleCore = def.id === 'domestic-direct' || def.id === 'ad-block';
      const route = def.configurableRoute ? (provided?.route ?? def.defaultRoute) : def.defaultRoute;
      return {
        id: def.id,
        enabled: isSimpleCore,
        ...(def.configurableRoute ? { route } : {}),
      };
    });

    const generatedCards: AppCard[] = input.rulesets.map((rs) => ({
      id: rs.cardId,
      slug: rs.cardSlug,
      name: rs.name,
      category: 'other',
      stage: 'pre-direct',
      origin: 'user',
      group: {
        type: 'select',
        candidates: buildSimpleRulesetCandidates(rs.route, allAutoPool.id),
      },
      matchers: [{ kind: 'ruleset', ruleSetId: rs.rulesetId, updateIntervalSec: 1800 }],
    }));

    const simplePoolOnlyCandidates = (baseCard: AppCard | undefined): PolicyRef[] => {
      if (!baseCard)
        return [
          { kind: 'card', cardId: 'proxy-select' },
          { kind: 'card', cardId: 'auto-select' },
        ];
      const filtered = baseCard.group.candidates.filter(
        (ref) => ref.kind !== 'region' && (ref.kind !== 'pool' || ref.poolId === allAutoPool.id),
      );
      return filtered.length > 0
        ? dedupePolicyRefs(filtered)
        : [
            { kind: 'card', cardId: 'proxy-select' },
            { kind: 'card', cardId: 'auto-select' },
            { kind: 'pool', poolId: allAutoPool.id },
          ];
    };

    const makeSimpleCardRef = (cardId: string): TemplateCardRef => {
      const baseCard = builtinCardMap.get(cardId);
      const candidates = simplePoolOnlyCandidates(baseCard);
      const changed = !baseCard || JSON.stringify(candidates) !== JSON.stringify(baseCard.group.candidates);
      return changed ? { cardId, enabled: true, overrides: { group: { candidates } } } : { cardId, enabled: true };
    };

    const cards: TemplateCardRef[] = [
      { cardId: 'direct-select', enabled: true },
      { cardId: 'reject-select', enabled: true },
      ...generatedCards.map((card): TemplateCardRef => ({ cardId: card.id, enabled: true })),
      makeSimpleCardRef('ai-services'),
      makeSimpleCardRef('foreign-media'),
      makeSimpleCardRef('apple'),
      makeSimpleCardRef('google'),
      {
        cardId: 'proxy-select',
        enabled: true,
        overrides: {
          group: {
            type: 'select',
            candidates: dedupePolicyRefs([
              { kind: 'pool', poolId: allAutoPool.id },
              { kind: 'card', cardId: 'auto-select' },
              ...slotRefs,
              { kind: 'builtin', id: 'DIRECT' },
            ]),
          },
        },
      },
      { cardId: 'auto-select', enabled: true },
      makeSimpleCardRef('final-fallback'),
    ];

    const wizardMeta: TemplateBody['wizardMeta'] = {
      createdByWizard: true,
      complexity: 'simple',
      groupMode: input.groupMode,
      combineMode,
      ...(input.clientDisplayNames && input.clientDisplayNames.length > 0
        ? { clientDisplayNames: [...input.clientDisplayNames] }
        : {}),
      ...(input.clientLabels && Object.keys(input.clientLabels).length > 0
        ? { clientLabels: { ...input.clientLabels } }
        : {}),
      scenarios: normalizedScenarios,
      rulesets: input.rulesets.map((rs) => ({ rulesetId: rs.rulesetId, route: rs.route })),
      ...(input.previewSummary ? { previewSummary: input.previewSummary } : {}),
      ...(input.subscriptionPreviews && Object.keys(input.subscriptionPreviews).length > 0
        ? { subscriptionPreviews: structuredClone(input.subscriptionPreviews) }
        : {}),
    };

    const body: TemplateBody = {
      ...baseBody,
      slots: effectiveSlots,
      pools: [structuredClone(allAutoPool)],
      regionGroups: [],
      complexity: 'simple',
      cardLibrary: 'v2',
      emojiPrefix: false,
      cards,
      groupMode: 'select',
      combineMode,
      final: { kind: 'card', cardId: 'final-fallback' },
      output: 'full',
      modules: buildDefaultModulesForComplexity('simple', input.moduleRegistry),
      wizardMeta,
    };

    return { body, generatedCards, normalizedScenarios };
  }

  // Normalize scenarios: advanced uses §4.6 defaults; pro enables all scenarios unless explicitly toggled off
  const scenarioOverrideMap = new Map<WizardScenarioId, QuickCreateScenarioInput>();
  for (const item of input.scenarios) {
    scenarioOverrideMap.set(item.id, item);
  }
  const normalizedScenarios: QuickCreateScenarioInput[] = WIZARD_SCENARIO_DEFINITIONS.map((def) => {
    const provided = scenarioOverrideMap.get(def.id);
    const defaultEnabled = complexity === 'pro' ? true : def.defaultEnabled;
    const enabled = provided ? provided.enabled : defaultEnabled;
    const route = def.configurableRoute ? (provided?.route ?? def.defaultRoute) : def.defaultRoute;
    return {
      id: def.id,
      enabled,
      ...(def.configurableRoute ? { route } : {}),
    };
  });

  // Collect any region codes explicitly referenced by enabled scenarios or rulesets
  const requiredRegionCodes: string[] = [];
  for (const sc of normalizedScenarios) {
    if (!sc.enabled) continue;
    const code = extractRegionCodeFromRoute(sc.route);
    if (code) requiredRegionCodes.push(code);
  }
  for (const rs of input.rulesets) {
    const code = extractRegionCodeFromRoute(rs.route);
    if (code) requiredRegionCodes.push(code);
  }

  const explicitSelectedRegions = input.nodePoolOptions?.selectedRegions;
  const regionGroups =
    explicitSelectedRegions !== undefined
      ? resolveWizardRegionGroups({
          groupMode:
            explicitSelectedRegions.length > 0 && (complexity === 'pro' || input.groupMode === 'region')
              ? 'region'
              : 'auto',
          hasSubscription: explicitSelectedRegions.length > 0,
          detectedRegions: explicitSelectedRegions,
          requiredRegionCodes,
          slotId: singleMainSlot ? 'slot-main' : null,
        })
      : complexity === 'pro'
        ? resolveWizardRegionGroups({
            groupMode: 'region',
            hasSubscription: input.hasSubscription,
            detectedRegions:
              input.hasSubscription && (input.detectedRegions?.length ?? 0) > 0 ? input.detectedRegions : regionCodes,
            requiredRegionCodes,
            slotId: singleMainSlot ? 'slot-main' : null,
          })
        : resolveWizardRegionGroups({
            groupMode: input.groupMode,
            hasSubscription: input.hasSubscription,
            detectedRegions: input.detectedRegions,
            requiredRegionCodes,
            slotId: singleMainSlot ? 'slot-main' : null,
          });
  const availableRegionGroupIds = regionGroups.map((group) => group.id);
  const availableRegionSet = new Set(availableRegionGroupIds);
  const regionRefs: PolicyRef[] = availableRegionGroupIds.map((regionGroupId) => ({
    kind: 'region',
    regionGroupId,
  }));

  const proPoolResult =
    complexity === 'pro'
      ? buildProPools({
          regionGroups,
          slots: effectiveSlots,
          groupMode: input.groupMode,
          combineMode,
          includeProviderPools: input.nodePoolOptions?.includeProviderPools,
          traitPoolIds: input.nodePoolOptions?.traitPoolIds,
          allAutoPool,
          traitPools: builtinTraitPools,
          stabilityFallbackPool,
        })
      : null;

  // 1. Build generated AppCard records for referenced rulesets (ordered as input)
  const generatedCards: AppCard[] = input.rulesets.map((rs) => ({
    id: rs.cardId,
    slug: rs.cardSlug,
    name: rs.name,
    category: 'other',
    stage: 'pre-direct',
    origin: 'user',
    group: {
      type: 'select',
      candidates: buildRouteCandidates(rs.route, {
        availableRegionGroupIds,
        groupMode: input.groupMode,
      }),
    },
    matchers: [{ kind: 'ruleset', ruleSetId: rs.rulesetId, updateIntervalSec: 1800 }],
  }));

  // 2. Determine enabled built-in cards and per-card route overrides
  const enabledBuiltinCardIds = new Set<string>(ALWAYS_ENABLED_CARD_IDS);
  const cardRouteOverride = new Map<string, WizardRouteTarget>();

  for (const sc of normalizedScenarios) {
    const def = WIZARD_SCENARIO_MAP.get(sc.id);
    if (!def) continue;
    if (!sc.enabled) continue;
    for (const cardId of def.cardIds) {
      enabledBuiltinCardIds.add(cardId);
      if (def.configurableRoute && sc.route) {
        cardRouteOverride.set(cardId, sc.route);
      }
    }
  }

  const filterExistingRegions = (candidates: readonly PolicyRef[]): PolicyRef[] =>
    candidates.filter((ref) => ref.kind !== 'region' || availableRegionSet.has(ref.regionGroupId));

  const buildAutoSelectRef = (): TemplateCardRef => {
    if (singleMainSlot) {
      return { cardId: 'auto-select', enabled: true };
    }
    return {
      cardId: 'auto-select',
      enabled: true,
      overrides: {
        group: {
          candidates: slotRefs,
        },
      },
    };
  };

  const buildProxySelectRef = (): TemplateCardRef => {
    const extraProRefs: PolicyRef[] = proPoolResult
      ? [{ kind: 'pool', poolId: stabilityFallbackPool.id }, ...regionRefs, ...proPoolResult.traitRefs]
      : [...regionRefs];
    const candidates: PolicyRef[] =
      input.groupMode === 'select'
        ? dedupePolicyRefs([
            ...slotRefs,
            { kind: 'card', cardId: 'auto-select' },
            ...extraProRefs,
            { kind: 'builtin', id: 'DIRECT' },
          ])
        : dedupePolicyRefs([
            { kind: 'card', cardId: 'auto-select' },
            ...extraProRefs,
            ...slotRefs,
            { kind: 'builtin', id: 'DIRECT' },
          ]);
    return {
      cardId: 'proxy-select',
      enabled: true,
      overrides: {
        group: {
          type: 'select',
          candidates,
        },
      },
    };
  };

  // 3. Assemble final ordered cards:
  //    [auto-select, proxy-select] -> [user ruleset cards in input order] -> [enabled built-in cards in 7-layer order]
  const cards: TemplateCardRef[] = [
    buildAutoSelectRef(),
    buildProxySelectRef(),
    ...generatedCards.map((card): TemplateCardRef => ({ cardId: card.id, enabled: true })),
  ];

  for (const cardId of CANONICAL_BUILTIN_CARD_ORDER) {
    if (cardId === 'auto-select' || cardId === 'proxy-select') continue;
    if (!enabledBuiltinCardIds.has(cardId)) continue;
    const baseCard = builtinCardMap.get(cardId);
    if (!baseCard) continue;

    const explicitRoute = cardRouteOverride.get(cardId);
    if (explicitRoute) {
      cards.push({
        cardId,
        enabled: true,
        overrides: {
          group: {
            candidates: buildRouteCandidates(explicitRoute, {
              availableRegionGroupIds,
              groupMode: input.groupMode,
            }),
          },
        },
      });
      continue;
    }

    // Always-on routing cards: prefer auto-select in 'auto' mode, add stability pool in pro, and strip unavailable region refs
    if (cardId === 'gfw-proxy' || cardId === 'proxy-ip' || cardId === 'final-fallback') {
      const baseFiltered = filterExistingRegions(baseCard.group.candidates);
      const withStability = proPoolResult
        ? [{ kind: 'pool' as const, poolId: stabilityFallbackPool.id }, ...baseFiltered]
        : baseFiltered;
      const adjusted =
        input.groupMode === 'auto'
          ? dedupePolicyRefs([{ kind: 'card', cardId: 'auto-select' }, ...withStability])
          : dedupePolicyRefs(withStability);
      const changed = JSON.stringify(adjusted) !== JSON.stringify(baseCard.group.candidates);
      cards.push(
        changed
          ? {
              cardId,
              enabled: true,
              overrides: { group: { candidates: adjusted } },
            }
          : { cardId, enabled: true },
      );
      continue;
    }

    // Other non-configurable built-in cards (lan-direct, custom-direct, ad-block, domestic-direct, speedtest, non-standard-ports)
    const filtered = filterExistingRegions(baseCard.group.candidates);
    const changed = filtered.length !== baseCard.group.candidates.length;
    cards.push(
      changed
        ? {
            cardId,
            enabled: true,
            overrides: { group: { candidates: filtered } },
          }
        : { cardId, enabled: true },
    );
  }

  const pools = proPoolResult
    ? proPoolResult.pools
    : regionGroups.map((rg) => regionGroupToNodePool(rg, { defaultHidden: input.groupMode !== 'region' }));
  const wizardMeta: TemplateBody['wizardMeta'] = {
    createdByWizard: true,
    complexity,
    groupMode: input.groupMode,
    combineMode,
    ...(input.clientDisplayNames && input.clientDisplayNames.length > 0
      ? { clientDisplayNames: [...input.clientDisplayNames] }
      : {}),
    ...(input.clientLabels && Object.keys(input.clientLabels).length > 0
      ? { clientLabels: { ...input.clientLabels } }
      : {}),
    scenarios: normalizedScenarios,
    rulesets: input.rulesets.map((rs) => ({ rulesetId: rs.rulesetId, route: rs.route })),
    ...(input.previewSummary ? { previewSummary: input.previewSummary } : {}),
    ...(input.subscriptionPreviews && Object.keys(input.subscriptionPreviews).length > 0
      ? { subscriptionPreviews: structuredClone(input.subscriptionPreviews) }
      : {}),
  };
  const defaultModules = buildDefaultModulesForComplexity(complexity, input.moduleRegistry);
  let resolvedModules = defaultModules;
  if (complexity === 'pro' && input.modules && input.modules.length > 0) {
    const overrideMap = new Map(input.modules.map((item) => [item.id, item]));
    resolvedModules = defaultModules.map((mod) => {
      const override = overrideMap.get(mod.id);
      return override ? { ...mod, enabled: override.enabled } : mod;
    });
  }
  const body: TemplateBody = {
    ...baseBody,
    slots: effectiveSlots,
    pools,
    regionGroups,
    complexity,
    cardLibrary: 'v2',
    emojiPrefix: false,
    cards,
    groupMode: 'select',
    combineMode,
    final: { kind: 'card', cardId: 'final-fallback' },
    output: 'full',
    modules: resolvedModules,
    wizardMeta,
  };

  return { body, generatedCards, normalizedScenarios };
}
