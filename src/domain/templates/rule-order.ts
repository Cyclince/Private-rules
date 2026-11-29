import type { CatalogEntry, Matcher } from '../../shared/schemas/card';
import type { TemplateBody } from '../../shared/schemas/template';
import type { ResolvedTemplateCard } from './model';

/**
 * Rule emission strata ordered per `docs/design-beta4.md` §A.1:
 *  1. Private networks, custom direct/proxy overrides, ad/tracker block, Apple Push, IPTV
 *  2. Domestic games, game download CDNs, PT / Tracker direct
 *  3. L2 single-site groups (child sites sorted before any parent L2)
 *  4. L1 merged category groups
 *  5. `gfw` fallback
 *  6. Non-private/non-cn GEOIP rules (with `no-resolve`)
 *  7. `geolocation-!cn`
 *  8. `cn` & `GEOIP,cn`
 *  9. Non-standard ports
 * 10. Final stage (catch-all emitted separately by each compiler)
 */
export const enum RuleOrderStep {
  PrivateAndCustom = 1,
  DomesticGamesAndPt = 2,
  L2SingleSite = 3,
  L1Merged = 4,
  GfwFallback = 5,
  GeoipNoResolve = 6,
  GeolocationNotCn = 7,
  CnDomestic = 8,
  NonStandardPorts = 9,
  Final = 10,
}

export interface OrderRuleEmissionsInput {
  enabledCards: readonly ResolvedTemplateCard[];
  body: TemplateBody;
  catalogIndex?: ReadonlyMap<string, CatalogEntry> | readonly CatalogEntry[];
}

export interface OrderedMatcherEmission {
  card: ResolvedTemplateCard;
  matcher: Matcher;
  matcherIndex: number;
  step: RuleOrderStep;
}

/**
 * Built-in card IDs that existed in beta.3 before the 83-group v2 policy library.
 * Used exclusively to preserve byte-identical compilation for legacy beta.3 templates
 * that do not enable any new policy groups.
 */
export const LEGACY_BETA3_CARD_IDS = new Set<string>([
  'proxy-select',
  'auto-select',
  'lan-direct',
  'direct-select',
  'custom-direct',
  'ad-block',
  'openai',
  'ai-services',
  'telegram',
  'twitter',
  'discord',
  'youtube',
  'netflix',
  'disney-plus',
  'bilibili-hkmt',
  'spotify',
  'tiktok',
  'github',
  'google-fcm',
  'google',
  'apple',
  'onedrive',
  'microsoft',
  'steam',
  'gaming-platforms',
  'speedtest',
  'gfw-proxy',
  'proxy-ip',
  'domestic-direct',
  'non-standard-ports',
  'final-fallback',
]);

const STEP2_CARD_IDS = new Set<string>(['gaming-download', 'pt-tracker', 'domestic-games']);
const STEP2_GEOSITE_NAMES = new Set<string>([
  'category-games@cn',
  'category-game-platforms-download',
  'category-pt',
  'category-public-tracker',
  'category-cdn-cn',
]);

/** Known GeoSite subset -> superset map used when pulling child groups before parent groups. */
const GEOSITE_PARENT_MAP = new Map<string, readonly string[]>(
  Object.entries({
    openai: ['category-ai-!cn', 'category-ai-chat-!cn'],
    anthropic: ['category-ai-!cn', 'category-ai-chat-!cn'],
    claude: ['category-ai-!cn', 'category-ai-chat-!cn'],
    'google-gemini': ['category-ai-!cn', 'google'],
    gemini: ['category-ai-!cn', 'google'],
    'github-copilot': ['category-ai-!cn'],
    xai: ['category-ai-!cn'],
    perplexity: ['category-ai-!cn'],
    telegram: ['category-communication'],
    discord: ['category-communication'],
    whatsapp: ['category-communication'],
    line: ['category-communication'],
    zoom: ['category-communication'],
    twitter: ['category-social-media-!cn'],
    facebook: ['category-social-media-!cn'],
    instagram: ['category-social-media-!cn'],
    reddit: ['category-social-media-!cn'],
    tiktok: ['category-social-media-!cn', 'category-media', 'category-entertainment'],
    youtube: ['google', 'category-media', 'category-entertainment'],
    netflix: ['category-media', 'category-entertainment'],
    disney: ['category-media', 'category-entertainment'],
    hbo: ['category-media', 'category-entertainment'],
    primevideo: ['category-media', 'category-entertainment'],
    'apple-tvplus': ['apple', 'category-media', 'category-entertainment'],
    'apple-tv': ['apple', 'category-media', 'category-entertainment'],
    twitch: ['category-media', 'category-entertainment'],
    bahamut: ['category-media', 'category-entertainment'],
    tvb: ['category-media', 'category-entertainment'],
    spotify: ['category-media', 'category-entertainment'],
    applemusic: ['apple', 'category-media', 'category-entertainment'],
    steam: ['category-games'],
    epicgames: ['category-games'],
    playstation: ['category-games'],
    xbox: ['category-games'],
    nintendo: ['category-games'],
    github: ['category-dev'],
    gitlab: ['category-dev'],
    npm: ['category-dev'],
    huggingface: ['category-dev'],
    docker: ['category-container'],
    'google-scholar': ['category-scholar-!cn'],
    onedrive: ['microsoft', 'category-netdisk-!cn'],
    dropbox: ['category-netdisk-!cn'],
    notion: ['category-netdisk-!cn'],
    icloud: ['apple'],
    googlefcm: ['google'],
    paypal: ['category-ecommerce'],
    stripe: ['category-ecommerce'],
    amazon: ['category-ecommerce'],
    ebay: ['category-ecommerce'],
    okx: ['category-cryptocurrency'],
    bybit: ['category-cryptocurrency'],
    binance: ['category-cryptocurrency'],
    coinbase: ['category-cryptocurrency'],
  }),
);

function toCatalogMap(
  catalog?: ReadonlyMap<string, CatalogEntry> | readonly CatalogEntry[],
): Map<string, CatalogEntry> {
  if (!catalog) return new Map();
  if ('entries' in catalog && 'get' in catalog) return new Map(catalog);
  return new Map(catalog.map((entry) => [entry.id, entry]));
}

function getCardGeosites(card: ResolvedTemplateCard, catalogMap: ReadonlyMap<string, CatalogEntry>): Set<string> {
  const names = new Set<string>();
  for (const matcher of card.effective.matchers) {
    if (matcher.kind === 'geosite') {
      names.add(matcher.name.trim().toLowerCase());
    } else if (matcher.kind === 'catalog') {
      const geo = catalogMap.get(matcher.entryId)?.geosite?.trim().toLowerCase();
      if (geo) names.add(geo);
    }
  }
  return names;
}

function hasParentDependency(
  child: ResolvedTemplateCard,
  potentialParent: ResolvedTemplateCard,
  cardById: ReadonlyMap<string, ResolvedTemplateCard>,
  catalogMap: ReadonlyMap<string, CatalogEntry>,
): boolean {
  if (child.cardId === potentialParent.cardId) return false;

  // 1. Explicit `parent` chain on AppCard
  let curParentId = child.effective.parent;
  const visited = new Set<string>([child.cardId]);
  let guard = 0;
  while (curParentId && !visited.has(curParentId) && guard < 16) {
    if (curParentId === potentialParent.cardId) return true;
    visited.add(curParentId);
    curParentId = cardById.get(curParentId)?.effective.parent;
    guard += 1;
  }

  // 2. Semantic GeoSite subset -> superset check
  const childGeos = getCardGeosites(child, catalogMap);
  const parentGeos = getCardGeosites(potentialParent, catalogMap);
  for (const cg of childGeos) {
    const queue = [cg];
    const seen = new Set<string>([cg]);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const sup of GEOSITE_PARENT_MAP.get(curr) ?? []) {
        if (parentGeos.has(sup) && !childGeos.has(sup)) {
          return true;
        }
        if (!seen.has(sup)) {
          seen.add(sup);
          queue.push(sup);
        }
      }
    }
  }

  return false;
}

/**
 * Ensures any child card appears before its parent card while preserving the original
 * relative order of unrelated cards as much as possible.
 */
function pullChildrenBeforeParents(
  cards: readonly ResolvedTemplateCard[],
  catalogMap: ReadonlyMap<string, CatalogEntry>,
): ResolvedTemplateCard[] {
  const ordered = [...cards];
  const cardById = new Map(ordered.map((c) => [c.cardId, c]));
  const maxPasses = ordered.length * ordered.length;

  for (let pass = 0; pass < maxPasses; pass += 1) {
    let moved = false;
    for (let parentIdx = 0; parentIdx < ordered.length; parentIdx += 1) {
      const parentCard = ordered[parentIdx]!;
      for (let childIdx = parentIdx + 1; childIdx < ordered.length; childIdx += 1) {
        const childCard = ordered[childIdx]!;
        if (hasParentDependency(childCard, parentCard, cardById, catalogMap)) {
          ordered.splice(childIdx, 1);
          ordered.splice(parentIdx, 0, childCard);
          moved = true;
          break;
        }
      }
      if (moved) break;
    }
    if (!moved) break;
  }

  return ordered;
}

function usesBeta3CompatOrder(enabledCards: readonly ResolvedTemplateCard[]): boolean {
  let hasLegacyProxyIp = false;
  for (const card of enabledCards) {
    if (card.cardId === 'proxy-ip') {
      hasLegacyProxyIp = true;
    }
    if (!LEGACY_BETA3_CARD_IDS.has(card.cardId) && !card.cardId.startsWith('module-')) {
      return false;
    }
    if (card.effective.stage === 'app' && card.effective.matchers.some((m) => m.kind === 'geoip')) {
      return false;
    }
  }
  return hasLegacyProxyIp;
}

function normalizeRuleStage(rawStage: string | undefined): string {
  switch (rawStage) {
    case 'override':
    case 'pre-direct':
      return 'pre-direct';
    case 'service':
    case 'app':
      return 'app';
    case 'fallback':
    case 'proxy-fallback':
      return 'proxy-fallback';
    case 'ip':
      return 'ip';
    case 'direct':
    case 'domestic':
      return 'domestic';
    case 'port':
      return 'port';
    case 'final':
      return 'final';
    default:
      return 'app';
  }
}

function classifyMatcherStep(
  card: ResolvedTemplateCard,
  matcher: Matcher,
  catalogMap: ReadonlyMap<string, CatalogEntry>,
  beta3Compat: boolean,
): RuleOrderStep {
  const stage = normalizeRuleStage(card.effective.stage);

  if (matcher.kind === 'geoip') {
    const geoName = matcher.name.trim().toLowerCase();
    if (geoName === 'private' || stage === 'pre-direct') return RuleOrderStep.PrivateAndCustom;
    if (geoName === 'cn' || stage === 'domestic') return RuleOrderStep.CnDomestic;
    return RuleOrderStep.GeoipNoResolve;
  }

  if (stage === 'pre-direct') {
    if (STEP2_CARD_IDS.has(card.cardId)) return RuleOrderStep.DomesticGamesAndPt;
    if (
      card.cardId !== 'module-game-download-direct' &&
      matcher.kind === 'geosite' &&
      STEP2_GEOSITE_NAMES.has(matcher.name.trim().toLowerCase())
    ) {
      return RuleOrderStep.DomesticGamesAndPt;
    }
    return RuleOrderStep.PrivateAndCustom;
  }

  if (stage === 'app') {
    if (STEP2_CARD_IDS.has(card.cardId)) return RuleOrderStep.DomesticGamesAndPt;
    if (
      card.cardId !== 'module-game-download-direct' &&
      matcher.kind === 'geosite' &&
      STEP2_GEOSITE_NAMES.has(matcher.name.trim().toLowerCase())
    ) {
      return RuleOrderStep.DomesticGamesAndPt;
    }
    if (matcher.kind === 'catalog') {
      const catEntry = catalogMap.get(matcher.entryId);
      const geoipName = catEntry?.geoip?.trim().toLowerCase();
      if (geoipName && !catEntry?.geosite && geoipName !== 'private' && geoipName !== 'cn') {
        return RuleOrderStep.GeoipNoResolve;
      }
    }
    if (beta3Compat) {
      // Keep beta.3 starter-recommended / starter-all L1 vs unrelated L2 positions untouched.
      return RuleOrderStep.L2SingleSite;
    }
    return card.effective.tier === 'L2' || card.effective.tier === 'L3'
      ? RuleOrderStep.L2SingleSite
      : RuleOrderStep.L1Merged;
  }

  if (stage === 'proxy-fallback') {
    if (
      card.cardId === 'foreign-domain-fallback' ||
      (matcher.kind === 'geosite' && matcher.name.trim().toLowerCase() === 'geolocation-!cn')
    ) {
      return RuleOrderStep.GeolocationNotCn;
    }
    return RuleOrderStep.GfwFallback;
  }

  if (stage === 'ip') {
    return RuleOrderStep.GeoipNoResolve;
  }

  if (stage === 'domestic') {
    return RuleOrderStep.CnDomestic;
  }

  if (stage === 'port') {
    return RuleOrderStep.NonStandardPorts;
  }

  return RuleOrderStep.Final;
}

/**
 * Determines whether a template body should keep exact stored card emission order
 * (`6b83626` / beta.3 behavior) rather than applying G2 §A.1 10-step auto-sorting.
 */
export function usesLegacyRuleOrder(
  body: Pick<TemplateBody, 'cardLibrary' | 'cards'>,
  enabledCards: readonly ResolvedTemplateCard[],
): boolean {
  if (body.cardLibrary === 'legacy') return true;
  if (body.cardLibrary === 'v2') return false;
  for (const card of enabledCards) {
    if (card.cardId.startsWith('module-')) continue;
    // Any enabled built-in card introduced in G2 adopts §A.1 ordering.
    if (card.effective.origin === 'builtin' && !LEGACY_BETA3_CARD_IDS.has(card.cardId)) {
      return false;
    }
    // Custom cards explicitly carrying G2 hierarchy metadata (`tier` / `parent`) also opt into §A.1 ordering.
    if (
      card.effective.origin !== 'builtin' &&
      !LEGACY_BETA3_CARD_IDS.has(card.cardId) &&
      (card.effective.tier !== undefined || card.effective.parent !== undefined)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Produces compiled rule emissions in canonical §A.1 order while automatically placing
 * L2 child groups before their parent L1 groups.
 *
 * Preserves stored order verbatim when `body.manualCardOrder` is `true` OR when the
 * template uses the legacy catalog without opting into G2 sorting.
 */
export function orderTemplateRuleEmissions(input: OrderRuleEmissionsInput): OrderedMatcherEmission[] {
  const { enabledCards, body } = input;
  if (body.manualCardOrder || usesLegacyRuleOrder(body, enabledCards)) {
    const preservedEmissions: OrderedMatcherEmission[] = [];
    for (const card of enabledCards) {
      card.effective.matchers.forEach((matcher, matcherIndex) => {
        preservedEmissions.push({
          card,
          matcher,
          matcherIndex,
          step: RuleOrderStep.L1Merged,
        });
      });
    }
    return preservedEmissions;
  }

  const catalogMap = toCatalogMap(input.catalogIndex);
  const beta3Compat = usesBeta3CompatOrder(enabledCards);
  const cardsWithChildrenFirst = pullChildrenBeforeParents(enabledCards, catalogMap);

  const collected: Array<OrderedMatcherEmission & { cardOrderIndex: number }> = [];
  cardsWithChildrenFirst.forEach((card, cardOrderIndex) => {
    card.effective.matchers.forEach((matcher, matcherIndex) => {
      collected.push({
        card,
        matcher,
        matcherIndex,
        step: classifyMatcherStep(card, matcher, catalogMap, beta3Compat),
        cardOrderIndex,
      });
    });
  });

  collected.sort((a, b) => {
    if (a.step !== b.step) return a.step - b.step;
    if (a.cardOrderIndex !== b.cardOrderIndex) return a.cardOrderIndex - b.cardOrderIndex;
    return a.matcherIndex - b.matcherIndex;
  });

  return collected.map(({ card, matcher, matcherIndex, step }) => ({
    card,
    matcher,
    matcherIndex,
    step,
  }));
}
