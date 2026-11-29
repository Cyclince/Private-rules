import type { CatalogEntry, Condition, InlineRule, Matcher, Stage } from '../../../shared/schemas/card';
import { parseCidrRange } from '../../rules/conflicts';
import { resolveTemplateCards } from '../model';
import type { ProbeCaches, ProbeRuleEntry } from '../probe';
import { orderTemplateRuleEmissions } from '../rule-order';
import type { LintIssue, LintTemplateInput } from './types';

function toCatalogMap(
  catalog?: ReadonlyMap<string, CatalogEntry> | readonly CatalogEntry[],
): Map<string, CatalogEntry> {
  if (!catalog) return new Map();
  if ('entries' in catalog && 'get' in catalog) return new Map(catalog);
  return new Map(catalog.map((entry) => [entry.id, entry]));
}

function parsePortRange(value: string): { start: number; end: number } | null {
  const [startText, endText = startText] = value.trim().split('-');
  const start = Number(startText);
  const end = Number(endText);
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
  return { start, end };
}

/**
 * Returns a human-readable reason if `earlier` completely covers `later`,
 * meaning `later` can never be matched after `earlier`.
 */
export function ruleCompletelyShadows(earlier: ProbeRuleEntry, later: ProbeRuleEntry): string | null {
  const eVal = earlier.value.trim().toLowerCase();
  const lVal = later.value.trim().toLowerCase();

  if (earlier.type === later.type && eVal === lVal) {
    return `规则 ${later.type},${later.value} 与更早出现的规则完全重复`;
  }

  if (earlier.type === 'DOMAIN-SUFFIX') {
    if (later.type === 'DOMAIN' && (lVal === eVal || lVal.endsWith(`.${eVal}`))) {
      return `DOMAIN-SUFFIX,${earlier.value} 已完全覆盖精确域名 ${later.value}`;
    }
    if (later.type === 'DOMAIN-SUFFIX' && (lVal === eVal || lVal.endsWith(`.${eVal}`))) {
      return `DOMAIN-SUFFIX,${earlier.value} 已完全覆盖更窄的后缀 ${later.value}`;
    }
  }

  if (earlier.type === 'DOMAIN-KEYWORD') {
    if (
      (later.type === 'DOMAIN' || later.type === 'DOMAIN-SUFFIX' || later.type === 'DOMAIN-KEYWORD') &&
      lVal.includes(eVal)
    ) {
      return `DOMAIN-KEYWORD,${earlier.value} 已完全覆盖包含该关键词的规则 ${later.type},${later.value}`;
    }
  }

  if ((earlier.type === 'IP-CIDR' || earlier.type === 'SRC-IP-CIDR') && earlier.type === later.type) {
    const eRange = parseCidrRange(eVal);
    const lRange = parseCidrRange(lVal);
    if (eRange && lRange && eRange.ipv6 === lRange.ipv6 && eRange.start <= lRange.start && eRange.end >= lRange.end) {
      return `${earlier.type},${earlier.value} 网段已完全包含 ${later.value}`;
    }
  }

  if ((earlier.type === 'DST-PORT' || earlier.type === 'SRC-PORT') && earlier.type === later.type) {
    const ePort = parsePortRange(eVal);
    const lPort = parsePortRange(lVal);
    if (ePort && lPort && ePort.start <= lPort.start && ePort.end >= lPort.end) {
      return `${earlier.type},${earlier.value} 端口范围已完全包含 ${later.value}`;
    }
  }

  return null;
}

type FlattenedRule = {
  cardId: string;
  cardName: string;
  cardIndex: number;
  stage: Stage;
  matcherIndex: number;
  ruleIndex?: number;
  rule: ProbeRuleEntry;
};

type FlattenedMatcherKey = {
  key: string;
  label: string;
  cardId: string;
  cardName: string;
  cardIndex: number;
  stage: Stage;
  matcherIndex: number;
};

function extractTopLevelAtomicRules(cond: Condition, out: InlineRule[]): void {
  // Only unconditional rules (or OR branches) unconditionally match on their own.
  // Rules nested inside AND / NOT are narrower conjunctions and do not shadow standalone rules.
  if (cond.op === 'rule') {
    out.push(cond.rule);
    return;
  }
  if (cond.op === 'or') {
    for (const item of cond.items) {
      extractTopLevelAtomicRules(item, out);
    }
  }
}

function matcherCanonicalKey(matcher: Matcher): { key: string; label: string } | null {
  switch (matcher.kind) {
    case 'geosite':
      return { key: `geosite:${matcher.name.trim().toLowerCase()}`, label: `GEOSITE,${matcher.name}` };
    case 'geoip':
      return { key: `geoip:${matcher.name.trim().toLowerCase()}`, label: `GEOIP,${matcher.name}` };
    case 'ruleset':
      return { key: `ruleset:${matcher.ruleSetId.trim()}`, label: `ruleset:${matcher.ruleSetId}` };
    case 'catalog':
      return { key: `catalog:${matcher.entryId.trim()}`, label: `catalog:${matcher.entryId}` };
    case 'remote':
      return { key: `remote:${matcher.behavior}:${matcher.url.trim()}`, label: `remote:${matcher.url}` };
    case 'inline':
      return null;
  }
}

function resolveMatcherConcreteRules(
  matcher: Matcher,
  caches: ProbeCaches | undefined,
  catalogMap: ReadonlyMap<string, CatalogEntry>,
): { resolved: boolean; rules: Array<{ rule: ProbeRuleEntry; ruleIndex?: number }> } {
  const rules: Array<{ rule: ProbeRuleEntry; ruleIndex?: number }> = [];
  if (matcher.kind === 'inline') {
    const atomic: InlineRule[] = [];
    for (const cond of matcher.conditions) {
      extractTopLevelAtomicRules(cond, atomic);
    }
    atomic.forEach((rule, idx) => rules.push({ rule, ruleIndex: idx }));
    return { resolved: true, rules };
  }
  if (matcher.kind === 'ruleset') {
    const cached = caches?.rulesetRules?.get(matcher.ruleSetId);
    if (!cached) return { resolved: false, rules };
    cached.forEach((rule, idx) => rules.push({ rule, ruleIndex: idx }));
    return { resolved: true, rules };
  }
  if (matcher.kind === 'remote') {
    const cached = caches?.remoteRules?.get(matcher.url);
    if (!cached) return { resolved: false, rules };
    cached.forEach((rule, idx) => rules.push({ rule, ruleIndex: idx }));
    return { resolved: true, rules };
  }
  if (matcher.kind === 'catalog') {
    const entry = catalogMap.get(matcher.entryId);
    const cached =
      caches?.catalogRules?.get(matcher.entryId) ??
      (entry ? caches?.remoteRules?.get(entry.sourceUrl) : undefined) ??
      (entry?.geosite ? caches?.geositeRules?.get(entry.geosite.trim().toLowerCase()) : undefined);
    if (!cached) return { resolved: false, rules };
    cached.forEach((rule, idx) => rules.push({ rule, ruleIndex: idx }));
    return { resolved: true, rules };
  }
  if (matcher.kind === 'geosite') {
    const cached = caches?.geositeRules?.get(matcher.name.trim().toLowerCase());
    if (!cached) return { resolved: false, rules };
    cached.forEach((rule, idx) => rules.push({ rule, ruleIndex: idx }));
    return { resolved: true, rules };
  }
  return { resolved: false, rules };
}

/**
 * Detects rules or matchers that are completely covered by an earlier rule or
 * matcher and therefore can never take effect (design §10.7).
 */
export function checkRuleShadowing(
  input: Pick<LintTemplateInput, 'body' | 'cards' | 'caches' | 'catalogIndex'>,
): LintIssue[] {
  const resolved = resolveTemplateCards(
    { ...input.body, final: input.body.final ?? { kind: 'builtin', id: 'DIRECT' } },
    input.cards,
  );
  const cardIndexById = new Map(input.body.cards.map((ref, idx) => [ref.cardId, idx]));
  const catalogMap = toCatalogMap(input.catalogIndex ?? input.caches?.catalogIndex);

  const issues: LintIssue[] = [];
  const seenRules: FlattenedRule[] = [];
  const seenMatchers = new Map<string, FlattenedMatcherKey>();

  const enabledCards = resolved.cards.filter((entry) => entry.enabled && !entry.effective.hidden);
  const orderedEmissions = orderTemplateRuleEmissions({
    enabledCards,
    body: resolved.body,
    catalogIndex: catalogMap,
  });

  for (const { card: resolvedCard, matcher, matcherIndex } of orderedEmissions) {
    const card = resolvedCard.effective;
    const cardIndex = cardIndexById.get(card.id) ?? 0;

    // 1. Exact duplicate non-inline matchers (e.g. duplicate GEOSITE / GEOIP / remote / catalog / ruleset)
    const canonical = matcherCanonicalKey(matcher);
    if (canonical) {
      const previous = seenMatchers.get(canonical.key);
      if (previous) {
        issues.push({
          code: 'rule-shadowing',
          severity: 'warning',
          message: `组件 ${card.name} 的匹配源「${canonical.label}」已被更早的组件 ${previous.cardName} 完全遮蔽，永远不会生效。`,
          location: {
            cardId: card.id,
            cardIndex,
            matcherIndex,
            stage: card.stage,
          },
          suggestion:
            previous.cardId === card.id
              ? `删除组件 ${card.name} 中重复的匹配源「${canonical.label}」。`
              : `移除重复的匹配源，或调整 ${card.name} 与 ${previous.cardName} 的先后顺序。`,
          details: {
            shadowedByCardId: previous.cardId,
            shadowedByMatcherIndex: previous.matcherIndex,
            matcherLabel: canonical.label,
          },
        });
      } else {
        seenMatchers.set(canonical.key, {
          key: canonical.key,
          label: canonical.label,
          cardId: card.id,
          cardName: card.name,
          cardIndex,
          stage: card.stage,
          matcherIndex,
        });
      }
    }

    // 2. Collect rule entries (inline rules + cached rules from rulesets/remote/catalog/geosite)
    const { rules: currentRules } = resolveMatcherConcreteRules(matcher, input.caches, catalogMap);

    for (const { rule, ruleIndex } of currentRules) {
      let shadowedBy: { entry: FlattenedRule; reason: string } | null = null;
      for (const earlier of seenRules) {
        const reason = ruleCompletelyShadows(earlier.rule, rule);
        if (reason) {
          shadowedBy = { entry: earlier, reason };
          break;
        }
      }

      if (shadowedBy) {
        issues.push({
          code: 'rule-shadowing',
          severity: 'warning',
          message: `组件 ${card.name} 中的规则「${rule.type},${rule.value}」被更早的组件 ${shadowedBy.entry.cardName} 遮蔽（${shadowedBy.reason}）。`,
          location: {
            cardId: card.id,
            cardIndex,
            matcherIndex,
            ...(ruleIndex !== undefined ? { ruleIndex } : {}),
            stage: card.stage,
          },
          suggestion:
            shadowedBy.entry.cardId === card.id
              ? `删除组件 ${card.name} 中被遮蔽的冗余规则「${rule.type},${rule.value}」。`
              : `如果希望「${rule.type},${rule.value}」走 ${card.name}，请将 ${card.name} 移到 ${shadowedBy.entry.cardName} 之前；否则可删除该冗余规则。`,
          details: {
            rule: `${rule.type},${rule.value}`,
            shadowedByCardId: shadowedBy.entry.cardId,
            shadowedByRule: `${shadowedBy.entry.rule.type},${shadowedBy.entry.rule.value}`,
          },
        });
      }

      seenRules.push({
        cardId: card.id,
        cardName: card.name,
        cardIndex,
        stage: card.stage,
        matcherIndex,
        ruleIndex,
        rule,
      });
    }
  }

  return issues;
}

/**
 * Known semantic subset -> superset relationships for GeoSite names (design §10.7).
 * Each key is a narrower GeoSite set contained inside every listed superset.
 */
const GEOSITE_SUPERSETS = new Map<string, readonly string[]>(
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
    googlefcm: ['google'],
    'google-cn': ['google'],
    youtube: ['google', 'category-media', 'category-entertainment'],
    onedrive: ['microsoft', 'category-netdisk-!cn'],
    dropbox: ['category-netdisk-!cn'],
    notion: ['category-netdisk-!cn'],
    icloud: ['apple'],
    'apple-tvplus': ['apple', 'category-media', 'category-entertainment'],
    'apple-tv': ['apple', 'category-media', 'category-entertainment'],
    'apple-cn': ['apple'],
    'steam@cn': ['steam', 'category-games'],
    steam: ['category-games'],
    epicgames: ['category-games'],
    blizzard: ['category-games'],
    ea: ['category-games'],
    ubisoft: ['category-games'],
    playstation: ['category-games'],
    sony: ['category-games'],
    xbox: ['category-games'],
    nintendo: ['category-games'],
    github: ['category-dev'],
    gitlab: ['category-dev'],
    npm: ['category-dev'],
    huggingface: ['category-dev'],
    docker: ['category-container'],
    'google-scholar': ['category-scholar-!cn'],
    netflix: ['category-media', 'category-entertainment'],
    disney: ['category-media', 'category-entertainment'],
    hbo: ['category-media', 'category-entertainment'],
    primevideo: ['category-media', 'category-entertainment'],
    twitch: ['category-media', 'category-entertainment'],
    bahamut: ['category-media', 'category-entertainment'],
    tvb: ['category-media', 'category-entertainment'],
    spotify: ['category-media', 'category-entertainment'],
    applemusic: ['apple', 'category-media', 'category-entertainment'],
    tiktok: ['category-social-media-!cn', 'category-media', 'category-entertainment'],
    paypal: ['category-ecommerce'],
    stripe: ['category-ecommerce'],
    amazon: ['category-ecommerce'],
    ebay: ['category-ecommerce'],
    okx: ['category-cryptocurrency'],
    bybit: ['category-cryptocurrency'],
    binance: ['category-cryptocurrency'],
    coinbase: ['category-cryptocurrency'],
    'bilibili@cn': ['bilibili'],
  }),
);

/** Fallback map from built-in catalog IDs to GeoSite names when catalog entry omits `geosite`. */
const CATALOG_TO_GEOSITE = new Map<string, string>(
  Object.entries({
    'ai-all': 'category-ai-!cn',
    'ai-openai': 'openai',
    'ai-claude': 'anthropic',
    'ai-gemini': 'google-gemini',
    'ai-copilot': 'github-copilot',
    'streaming-global': 'category-media',
    'streaming-youtube': 'youtube',
    'streaming-netflix': 'netflix',
    'streaming-disney': 'disney',
    'streaming-bilibili': 'bilibili',
    'streaming-spotify': 'spotify',
    'streaming-tiktok': 'tiktok',
    'streaming-apple-tv': 'apple-tvplus',
    'social-telegram': 'telegram',
    'social-twitter': 'twitter',
    'social-discord': 'discord',
    'social-facebook': 'facebook',
    'gaming-all': 'category-games',
    'gaming-steam': 'steam',
    'gaming-steam-cn': 'steam@cn',
    'gaming-epic': 'epicgames',
    'infra-github': 'github',
    'infra-google': 'google',
    'infra-google-fcm': 'googlefcm',
    'infra-apple': 'apple',
    'infra-microsoft': 'microsoft',
    'infra-onedrive': 'onedrive',
    'infra-gfw': 'gfw',
    'infra-encrypted-dns': 'category-doh',
    'infra-tunnel-direct': 'tailscale',
    'other-speedtest': 'category-speedtest',
    'other-paypal': 'paypal',
    'ads-all': 'category-ads-all',
    'domestic-china-domain': 'cn',
  }),
);

type SemanticToken = {
  cardId: string;
  cardName: string;
  cardIndex: number;
  stage: Stage;
  matcherIndex: number;
  label: string;
  geositeName?: string;
  catalogId?: string;
};

function getCatalogAncestors(catalogId: string, catalogMap: ReadonlyMap<string, CatalogEntry>): Set<string> {
  const ancestors = new Set<string>();
  let current = catalogMap.get(catalogId)?.parentId;
  let guard = 0;
  while (current && !ancestors.has(current) && guard < 16) {
    ancestors.add(current);
    current = catalogMap.get(current)?.parentId;
    guard += 1;
  }
  return ancestors;
}

function getGeositeSupersets(name: string): Set<string> {
  const result = new Set<string>();
  const queue = [name.toLowerCase()];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const parent of GEOSITE_SUPERSETS.get(current) ?? []) {
      if (!result.has(parent)) {
        result.add(parent);
        queue.push(parent);
      }
    }
  }
  return result;
}

function getCardParentAncestors(
  cardId: string,
  cardMap: ReadonlyMap<string, { effective: { parent?: string } }>,
): Set<string> {
  const ancestors = new Set<string>();
  let current = cardMap.get(cardId)?.effective.parent;
  let guard = 0;
  while (current && !ancestors.has(current) && guard < 16) {
    ancestors.add(current);
    current = cardMap.get(current)?.effective.parent;
    guard += 1;
  }
  return ancestors;
}

function isSemanticSubsetToken(
  narrow: SemanticToken,
  broad: SemanticToken,
  catalogMap: ReadonlyMap<string, CatalogEntry>,
): boolean {
  if (narrow.cardId === broad.cardId) return false;

  // 1. Catalog parentId hierarchy (transitive)
  if (narrow.catalogId && broad.catalogId) {
    const ancestors = getCatalogAncestors(narrow.catalogId, catalogMap);
    if (ancestors.has(broad.catalogId)) return true;
  }

  // 2. GeoSite hierarchy (derived from catalog entry `geosite`, with fallback map)
  const resolveCatalogGeosite = (catalogId: string | undefined): string | undefined => {
    if (!catalogId) return undefined;
    return catalogMap.get(catalogId)?.geosite?.trim().toLowerCase() ?? CATALOG_TO_GEOSITE.get(catalogId);
  };
  const narrowGeo = narrow.geositeName ?? resolveCatalogGeosite(narrow.catalogId);
  const broadGeo = broad.geositeName ?? resolveCatalogGeosite(broad.catalogId);
  if (narrowGeo && broadGeo && narrowGeo !== broadGeo) {
    const supersets = getGeositeSupersets(narrowGeo);
    if (supersets.has(broadGeo)) return true;
  }

  return false;
}

type SeenCardSummary = {
  cardId: string;
  cardName: string;
  cardIndex: number;
  stage: Stage;
  tokens: SemanticToken[];
  concreteRules: ProbeRuleEntry[];
  hasUnverifiedSource: boolean;
};

/**
 * Checks whether a narrower matcher/card (e.g. `openai`, `googlefcm`, `steam`, `onedrive`)
 * is positioned after a broader superset matcher/card (e.g. `category-ai-!cn`, `google`,
 * `category-games`, `microsoft`) (design §10.7, §10.10, §A.2).
 */
export function checkSubsetAfterSuperset(
  input: Pick<LintTemplateInput, 'body' | 'cards' | 'catalogIndex' | 'caches'>,
): LintIssue[] {
  const catalogMap = toCatalogMap(input.catalogIndex ?? input.caches?.catalogIndex);
  const resolved = resolveTemplateCards(
    { ...input.body, final: input.body.final ?? { kind: 'builtin', id: 'DIRECT' } },
    input.cards,
  );
  const cardIndexById = new Map(input.body.cards.map((ref, idx) => [ref.cardId, idx]));
  const resolvedCardById = new Map(resolved.cards.map((entry) => [entry.cardId, entry]));

  const enabledCards = resolved.cards.filter((entry) => entry.enabled && !entry.effective.hidden);
  const orderedEmissions = orderTemplateRuleEmissions({
    enabledCards,
    body: resolved.body,
    catalogIndex: catalogMap,
  });

  // Count non-geoip emissions per card so parent-child evaluation sees all non-geoip matchers of the card.
  const nonGeoipTotalByCard = new Map<string, number>();
  for (const emission of orderedEmissions) {
    if (emission.matcher.kind === 'geoip') continue;
    nonGeoipTotalByCard.set(emission.card.cardId, (nonGeoipTotalByCard.get(emission.card.cardId) ?? 0) + 1);
  }
  const nonGeoipSeenByCard = new Map<string, number>();

  const seenTokens: SemanticToken[] = [];
  const seenCardSummaries = new Map<string, SeenCardSummary>();
  const issues: LintIssue[] = [];
  const reportedPairs = new Set<string>();

  for (const { card: resolvedCard, matcher, matcherIndex } of orderedEmissions) {
    if (matcher.kind === 'geoip') continue;

    const card = resolvedCard.effective;
    const cardIndex = cardIndexById.get(card.id) ?? 0;
    const parentAncestors = getCardParentAncestors(card.id, resolvedCardById);

    const token: SemanticToken =
      matcher.kind === 'geosite'
        ? {
            cardId: card.id,
            cardName: card.name,
            cardIndex,
            stage: card.stage,
            matcherIndex,
            label: `GEOSITE,${matcher.name}`,
            geositeName: matcher.name.trim().toLowerCase(),
          }
        : matcher.kind === 'catalog'
          ? {
              cardId: card.id,
              cardName: card.name,
              cardIndex,
              stage: card.stage,
              matcherIndex,
              label: `catalog:${matcher.entryId}`,
              catalogId: matcher.entryId,
            }
          : {
              cardId: card.id,
              cardName: card.name,
              cardIndex,
              stage: card.stage,
              matcherIndex,
              label: matcherCanonicalKey(matcher)?.label ?? matcher.kind,
            };

    // Direct semantic subset detection across earlier matchers (GeoSite / Catalog superset proof)
    for (const earlier of seenTokens) {
      if (isSemanticSubsetToken(token, earlier, catalogMap)) {
        const pairKey = parentAncestors.has(earlier.cardId)
          ? `${earlier.cardId}>>${token.cardId}`
          : `${earlier.cardId}>>${token.cardId}:${token.matcherIndex}`;
        if (!reportedPairs.has(pairKey)) {
          reportedPairs.add(pairKey);
          issues.push({
            code: 'subset-after-superset',
            severity: 'warning',
            message: `此组被『${earlier.cardName}』完全遮蔽（${card.name} 的 ${token.label} 排在 ${earlier.cardName} 的 ${earlier.label} 之后，将优先被后者截获）。`,
            location: {
              cardId: card.id,
              cardIndex,
              matcherIndex,
              stage: card.stage,
            },
            suggestion: `遵循“窄在前、宽在后”原则，将 ${card.name} 拖动到 ${earlier.cardName} 之前。`,
            details: {
              coverageStatus: 'full',
              subsetMatcher: token.label,
              supersetCardId: earlier.cardId,
              supersetMatcher: earlier.label,
            },
          });
        }
      }
    }

    const concrete = resolveMatcherConcreteRules(matcher, input.caches, catalogMap);
    let summary = seenCardSummaries.get(card.id);
    if (!summary) {
      summary = {
        cardId: card.id,
        cardName: card.name,
        cardIndex,
        stage: card.stage,
        tokens: [],
        concreteRules: [],
        hasUnverifiedSource: false,
      };
      seenCardSummaries.set(card.id, summary);
    }
    summary.tokens.push(token);
    for (const item of concrete.rules) {
      summary.concreteRules.push(item.rule);
    }
    if (!concrete.resolved) {
      summary.hasUnverifiedSource = true;
    }

    seenTokens.push(token);

    const processedCount = (nonGeoipSeenByCard.get(card.id) ?? 0) + 1;
    nonGeoipSeenByCard.set(card.id, processedCount);
    const isLastNonGeoipForCard = processedCount === (nonGeoipTotalByCard.get(card.id) ?? 0);

    // Parent-child coverage check evaluated after all non-geoip matchers of `card` are collected
    // (registers all earlier parents regardless of whether the parent itself had ancestors).
    if (isLastNonGeoipForCard && parentAncestors.size > 0) {
      for (const ancestorId of parentAncestors) {
        if (ancestorId === card.id) continue;
        const ancestor = seenCardSummaries.get(ancestorId);
        if (!ancestor || ancestor.tokens.length === 0) continue;

        const pairKey = `${ancestor.cardId}>>${card.id}`;
        if (reportedPairs.has(pairKey)) continue;
        reportedPairs.add(pairKey);

        const allSemanticallyCovered = summary.tokens.every((t) =>
          ancestor.tokens.some((broadToken) => isSemanticSubsetToken(t, broadToken, catalogMap)),
        );
        if (allSemanticallyCovered) {
          issues.push({
            code: 'subset-after-superset',
            severity: 'warning',
            message: `此组被『${ancestor.cardName}』完全遮蔽（${card.name} 排在父级 ${ancestor.cardName} 之后，将优先被后者截获）。`,
            location: {
              cardId: card.id,
              cardIndex,
              matcherIndex: 0,
              stage: card.stage,
            },
            suggestion: `遵循“窄在前、宽在后”原则，将 ${card.name} 拖动到 ${ancestor.cardName} 之前。`,
            details: {
              coverageStatus: 'full',
              subsetMatcher: card.id,
              supersetCardId: ancestor.cardId,
              supersetMatcher: ancestor.tokens[0]!.label,
            },
          });
          continue;
        }

        const childRules = summary.concreteRules;
        const ancestorRules = ancestor.concreteRules;
        const coveredCount =
          childRules.length > 0 && ancestorRules.length > 0
            ? childRules.filter((r) => ancestorRules.some((broad) => ruleCompletelyShadows(broad, r) !== null)).length
            : 0;
        const bothFullyResolved = !summary.hasUnverifiedSource && !ancestor.hasUnverifiedSource;

        if (bothFullyResolved && childRules.length > 0 && ancestorRules.length > 0) {
          if (coveredCount === 0) {
            // Disjoint concrete rules: no actual shadowing even under parent-child hierarchy.
            continue;
          }
          if (coveredCount === childRules.length) {
            issues.push({
              code: 'subset-after-superset',
              severity: 'warning',
              message: `此组被『${ancestor.cardName}』完全遮蔽（${card.name} 排在父级 ${ancestor.cardName} 之后，其全部 ${childRules.length} 条规则均被后者覆盖）。`,
              location: {
                cardId: card.id,
                cardIndex,
                matcherIndex: 0,
                stage: card.stage,
              },
              suggestion: `遵循“窄在前、宽在后”原则，将 ${card.name} 拖动到 ${ancestor.cardName} 之前。`,
              details: {
                coverageStatus: 'full',
                coveredRules: coveredCount,
                totalRules: childRules.length,
                supersetCardId: ancestor.cardId,
                supersetMatcher: ancestor.tokens[0]!.label,
              },
            });
            continue;
          }
          issues.push({
            code: 'subset-after-superset',
            severity: 'warning',
            message: `此组与更早的父级『${ancestor.cardName}』存在部分规则重叠（${coveredCount}/${childRules.length} 条规则会先被 ${ancestor.cardName} 截获，其余规则仍会继续匹配）。`,
            location: {
              cardId: card.id,
              cardIndex,
              matcherIndex: 0,
              stage: card.stage,
            },
            suggestion: `如需子组规则全部优先生效，请将 ${card.name} 拖动到 ${ancestor.cardName} 之前。`,
            details: {
              coverageStatus: 'partial',
              coveredRules: coveredCount,
              totalRules: childRules.length,
              supersetCardId: ancestor.cardId,
              supersetMatcher: ancestor.tokens[0]!.label,
            },
          });
          continue;
        }

        if (coveredCount > 0) {
          issues.push({
            code: 'subset-after-superset',
            severity: 'warning',
            message: `此组与更早的父级『${ancestor.cardName}』存在部分已知规则重叠（至少 ${coveredCount} 条规则会先被 ${ancestor.cardName} 截获，其余规则来源未完全展开）。`,
            location: {
              cardId: card.id,
              cardIndex,
              matcherIndex: 0,
              stage: card.stage,
            },
            suggestion: `遵循“窄在前、宽在后”原则，将 ${card.name} 拖动到 ${ancestor.cardName} 之前。`,
            details: {
              coverageStatus: 'partial',
              coveredRules: coveredCount,
              supersetCardId: ancestor.cardId,
              supersetMatcher: ancestor.tokens[0]!.label,
            },
          });
          continue;
        }

        // Uncached external sources & no concrete overlap proven yet -> qualified conditional hint.
        issues.push({
          code: 'subset-after-superset',
          severity: 'info',
          message: `『${card.name}』排在父级『${ancestor.cardName}』之后；因部分规则来源内容未加载，无法确认是否完全遮蔽。`,
          location: {
            cardId: card.id,
            cardIndex,
            matcherIndex: 0,
            stage: card.stage,
          },
          suggestion: `如希望子组优先于父级匹配，建议开启自动排序或手动将 ${card.name} 移到 ${ancestor.cardName} 之前。`,
          details: {
            coverageStatus: 'unverified',
            subsetMatcher: card.id,
            supersetCardId: ancestor.cardId,
            supersetMatcher: ancestor.tokens[0]!.label,
          },
        });
      }
    }
  }

  return issues;
}
