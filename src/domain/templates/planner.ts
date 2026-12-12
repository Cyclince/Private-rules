import type { TemplateClientId } from '../../shared/clients';
import type { CatalogEntry, Condition, Matcher, RemoteRuleBehavior, RemoteRuleFormat } from '../../shared/schemas/card';
import { validateRemoteSourceUrl } from '../../infrastructure/http/fetch';
import { classifyRuleBehavior } from '../formatters/behavior-split';
import { CLIENT_CAPABILITIES, getRemoteRulesetPlacement, isRuleTypeSupported } from './capabilities';
import { emitsRulesForCard } from './compilers/card-policy';
import type { RulesetSourceRuleEntry } from './compilers/types';
import type { ResolvedTemplateCard } from './model';
import { resolveEquivalentRuleset, type EquivalentRulesetFormat } from './ruleset-equivalents';
import type { OrderedMatcherEmission } from './rule-order';

/** Default remote ruleset refresh interval (8 hours) when unspecified. */
export const DEFAULT_RULESET_UPDATE_INTERVAL_SEC = 28_800;

/** Behavior split order mandated by design §9.5: Domain -> Classical -> IP. */
export const BEHAVIOR_SPLIT_ORDER: readonly RemoteRuleBehavior[] = ['domain', 'classical', 'ipcidr'];

/** Clients with native GEOSITE support (design §10.6). */
const NATIVE_GEOSITE_CLIENTS = new Set<TemplateClientId>(['mihomo', 'stash', 'sing-box']);

/** Hosted translation client-format slugs accepted by `hosted-translation.ts`'s `CLIENT_FORMAT_MAP`. */
const HOSTED_CLIENT_FORMAT: Readonly<Record<TemplateClientId, string>> = {
  mihomo: 'mihomo',
  stash: 'stash',
  'sing-box': 'sing-box',
  surge: 'surge',
  loon: 'loon',
  shadowrocket: 'shadowrocket',
  'quantumult-x': 'qx',
};

/** Formats a planned provider can emit without widening the persisted `RemoteRuleFormat` union. */
export type PlannedRuleFormat = RemoteRuleFormat | 'srs';

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

function rotateRight(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/**
 * Pure, synchronous SHA-256 hex digest. Byte-for-byte identical to
 * `remoteRulesetUrlHash()` / `crypto.subtle.digest('SHA-256', TextEncoder.encode(url))`,
 * but usable from the synchronous compile path in Workers and Node.
 */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const paddedLength = ((bytes.length + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLength = bytes.length * 8;
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x1_0000_0000), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotateRight(w[i - 15]!, 7) ^ rotateRight(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotateRight(w[i - 2]!, 17) ^ rotateRight(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((word) => word.toString(16).padStart(8, '0')).join('');
}

export type PlannedProviderSource =
  | { kind: 'remote'; url: string }
  | { kind: 'catalog'; entryId: string; url: string }
  | { kind: 'ruleset'; ruleSetId: string; url?: string }
  | { kind: 'geosite-hosted'; name: string; url?: string }
  | { kind: 'geoip-ruleset'; name: string };

export type PlannedProvider = {
  /** Deterministic unique provider ID (deduplicated across all cards). */
  id: string;
  /** Canonical deduplication key. */
  dedupeKey: string;
  source: PlannedProviderSource;
  behavior: RemoteRuleBehavior;
  format: PlannedRuleFormat;
  /** True when the provider URL points at the hosted translation endpoint rather than an upstream source. */
  hostedTranslation?: boolean;
  /** Input to the translation, whose format may differ from the emitted provider format. */
  translationSource?: { url: string; format: 'text' | 'yaml'; behavior: RemoteRuleBehavior };
  /**
   * Original upstream identity of a `remote` / `catalog` source, i.e. the normalized URL that was
   * actually declared by the matcher before cross-client rewriting (hosted translation endpoint,
   * sibling format URL, ...).
   *
   * Cached rule bodies (`remoteRules`) and publication access denials (`deniedRemoteUrls`) are both
   * keyed by this identity, so it must never be replaced by the emitted URL: rewriting the output URL
   * must not lose already-synchronised inline bodies nor bypass the access-denied check.
   */
  originalUrl?: string;
  updateIntervalSec: number;
  /** True when the target client must inline this ruleset to preserve rule priority. */
  inlineForPriority: boolean;
  /** Card IDs referencing this provider (in first-seen order, unique). */
  referencedBy: string[];
};

export type PlannedMatcherStrategy = 'provider' | 'native-geosite' | 'native-geoip' | 'self-hosted-ruleset' | 'inline';

export type ResolvedCatalogGeo = {
  geosite?: string;
  geoip?: { name: string; noResolve: boolean };
};

export type PlannedMatcherBinding = {
  cardId: string;
  matcherIndex: number;
  matcher: Matcher;
  strategy: PlannedMatcherStrategy;
  /** Provider IDs in evaluation order (e.g. Domain -> Classical -> IP for split rulesets). */
  providerIds: string[];
  /** Present when `inlineForPriority` forced a remote ruleset to inline on Loon / QX. */
  inlinedForPriority: boolean;
  /** Populated when a `catalog` matcher resolved through GeoSite / GeoIP metadata. */
  resolvedGeo?: ResolvedCatalogGeo;
};

export type PlannerWarningCode =
  | 'CATALOG_ENTRY_MISSING'
  | 'GEOSITE_CONVERTED_TO_SELF_HOSTED'
  | 'REMOTE_INLINED_FOR_LOCAL_FIRST_CLIENT'
  | 'UNSUPPORTED_BINARY_RULESET'
  | 'HOSTED_TRANSLATION_UNAVAILABLE';

export type PlannerWarning = {
  code: PlannerWarningCode;
  cardId: string;
  message: string;
};

export type RulesetPlannerInput = {
  cards: readonly ResolvedTemplateCard[];
  client: TemplateClientId;
  catalogIndex?: ReadonlyMap<string, CatalogEntry> | readonly CatalogEntry[];
  /**
   * Optional per-ruleset behavior breakdown (number of rules in each behavior
   * bucket). When supplied, a `ruleset` matcher emits only non-empty providers
   * in strict `domain -> classical -> ipcidr` order (design §9.5).
   */
  rulesetBehaviors?: ReadonlyMap<string, Partial<Record<RemoteRuleBehavior, number>>>;
  /** Optional ruleset ID -> slug map used when formatting self-hosted ruleset URLs. */
  rulesetSlugs?: ReadonlyMap<string, string>;
  /** Optional base URL for self-hosted rulesets / converted GeoSite endpoints. */
  baseUrl?: string;
  /** Publication access mode used to choose public vs token hosted translation URLs. */
  access?: 'public' | 'token';
  /** Publication subscriber token, only used when `access === 'token'`. Never emitted into logs. */
  token?: string;
  /** Optional ordered matcher emissions (shared with compiler rule ordering, for Loon/QX local-first priority). */
  orderedEmissions?: readonly OrderedMatcherEmission[];
  /** Preserve baseline `6b83626` card-index local-first inlining semantics (`cardIdx < lastInlineCardIdx` using `m.kind === 'inline'`). */
  legacyInlinePriorityCompat?: boolean;
};

export type RulesetPlan = {
  client: TemplateClientId;
  /** Deduplicated provider table — every unique remote ruleset appears exactly once. */
  providers: PlannedProvider[];
  /** Per-card matcher resolution bindings. */
  bindings: PlannedMatcherBinding[];
  warnings: PlannerWarning[];
};

function toCatalogMap(
  catalog?: ReadonlyMap<string, CatalogEntry> | readonly CatalogEntry[],
): Map<string, CatalogEntry> {
  if (!catalog) return new Map();
  if ('entries' in catalog && 'get' in catalog) {
    return new Map(catalog);
  }
  return new Map(catalog.map((entry) => [entry.id, entry]));
}

function normalizeUrl(url: string): string {
  return url.trim();
}

function sanitizeIdPart(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'ruleset'
  );
}

function inferFormatFromUrl(url: string): PlannedRuleFormat {
  const lower = url.toLowerCase();
  if (lower.endsWith('.mrs')) return 'mrs';
  if (lower.endsWith('.srs')) return 'srs';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  return 'text';
}

function buildHostedTranslationUrl(
  baseUrl: string | undefined,
  sourceUrl: string,
  client: TemplateClientId,
  access: 'public' | 'token' | undefined,
  token: string | undefined,
): string | undefined {
  if (!baseUrl) return undefined;
  let normalizedSourceUrl: string;
  try {
    normalizedSourceUrl = validateRemoteSourceUrl(sourceUrl);
  } catch {
    return undefined;
  }
  const trimmedBase = baseUrl.replace(/\/+$/, '');
  const hash = sha256Hex(normalizedSourceUrl);
  const clientFormat = HOSTED_CLIENT_FORMAT[client];
  const tokenValue = access === 'token' ? token?.trim() : undefined;
  const prefix = tokenValue
    ? `${trimmedBase}/sub/${encodeURIComponent(tokenValue)}/remote`
    : `${trimmedBase}/sub/remote`;
  return `${prefix}/${hash}/${clientFormat}`;
}

function buildSelfHostedRulesetUrl(
  baseUrl: string | undefined,
  ruleSetId: string,
  behavior: RemoteRuleBehavior,
  client: TemplateClientId,
  access?: 'public' | 'token',
  token?: string,
): string | undefined {
  if (!baseUrl) return undefined;
  const trimmed = baseUrl.replace(/\/+$/, '');
  const tokenValue = access === 'token' ? token?.trim() : undefined;
  // Never silently fall back to public `/rules/` when token access is requested without a token.
  if (access === 'token' && !tokenValue) return undefined;

  const encodedId = encodeURIComponent(ruleSetId);
  let fileName: string;
  if (client === 'surge') {
    fileName = `${encodedId}_${behavior}-surge.list`;
  } else if (client === 'loon') {
    fileName = `${encodedId}_${behavior}-loon.list`;
  } else if (client === 'quantumult-x') {
    fileName = `${encodedId}_${behavior}-qx.list`;
  } else if (client === 'shadowrocket') {
    fileName = `${encodedId}_${behavior}-shadowrocket.list`;
  } else if (client === 'sing-box') {
    fileName = `${encodedId}-sing-box.json`;
  } else {
    const suffix = behavior === 'domain' ? '_Domain.yaml' : behavior === 'ipcidr' ? '_IPCIDR.yaml' : '_Classical.yaml';
    fileName = `${encodedId}${suffix}`;
  }

  return tokenValue ? `${trimmed}/sub/${encodeURIComponent(tokenValue)}/${fileName}` : `${trimmed}/rules/${fileName}`;
}

function buildSelfHostedGeositeUrl(
  baseUrl: string | undefined,
  name: string,
  client: TemplateClientId,
  access?: 'public' | 'token',
  token?: string,
): string | undefined {
  if (!baseUrl) return undefined;
  const trimmed = baseUrl.replace(/\/+$/, '');
  const encodedName = encodeURIComponent(name.toLowerCase());
  const fileName =
    client === 'sing-box'
      ? `geosite-${encodedName}-sing-box.json`
      : client === 'surge'
        ? `geosite-${encodedName}-surge.list`
        : client === 'loon'
          ? `geosite-${encodedName}-loon.list`
          : client === 'quantumult-x'
            ? `geosite-${encodedName}-qx.list`
            : `geosite-${encodedName}-shadowrocket.list`;
  const tokenValue = access === 'token' ? token?.trim() : undefined;
  return tokenValue ? `${trimmed}/sub/${encodeURIComponent(tokenValue)}/${fileName}` : `${trimmed}/rules/${fileName}`;
}

function conditionCompilesLocalRuleForClient(cond: Condition, client: TemplateClientId, depth = 0): boolean {
  if (cond.op === 'rule') {
    if (!cond.rule.value.trim()) return false;
    return isRuleTypeSupported(client, cond.rule.type);
  }
  const caps = CLIENT_CAPABILITIES[client];
  if (!caps.logicalRules || depth >= 4) return false;
  if (cond.op === 'not') {
    return conditionCompilesLocalRuleForClient(cond.item, client, depth + 1);
  }
  return (
    cond.items.length > 0 && cond.items.every((child) => conditionCompilesLocalRuleForClient(child, client, depth + 1))
  );
}

function matcherEmitsLocalRuleForClient(
  matcher: Matcher,
  client: TemplateClientId,
  catalogMap: ReadonlyMap<string, CatalogEntry>,
): boolean {
  if (matcher.kind === 'inline') {
    return matcher.conditions.some((cond) => conditionCompilesLocalRuleForClient(cond, client));
  }
  if (matcher.kind === 'geoip') {
    return matcher.name.trim().length > 0 && isRuleTypeSupported(client, 'GEOIP');
  }
  if (matcher.kind === 'catalog') {
    const entry = catalogMap.get(matcher.entryId);
    return Boolean(entry?.geoip?.trim()) && isRuleTypeSupported(client, 'GEOIP');
  }
  return false;
}

/**
 * Plans how every card matcher is referenced for a given client, guaranteeing:
 *   1. Identical remote rulesets (including catalog entries pointing to the same
 *      URL/behavior/format) are deduplicated into a single provider entry.
 *   2. Self-hosted rule sets split in deterministic `domain -> classical -> ipcidr` order.
 *   3. Clients without native GEOSITE fall back to deduplicated self-hosted rulesets.
 *   4. Local-first clients (Loon / QX) mark remote providers appearing before a supported
 *      local inline rule emission as `inlineForPriority` according to the effective matcher order.
 */
export function planRulesetReferences(input: RulesetPlannerInput): RulesetPlan {
  const catalogMap = toCatalogMap(input.catalogIndex);
  const providersByKey = new Map<string, PlannedProvider>();
  const usedIds = new Set<string>();
  const bindings: PlannedMatcherBinding[] = [];
  const warnings: PlannerWarning[] = [];

  // `hidden` only suppresses a card's own policy group. `ruleOnly` segment cards are hidden by
  // design (they never own a group) and must still be planned, otherwise their unique remote /
  // GeoSite sources would never be hosted or translated for the other clients.
  const activeCards = input.cards.filter((card) => card.enabled && emitsRulesForCard(card));
  const emissions: Array<{ card: ResolvedTemplateCard; matcher: Matcher; matcherIndex: number }> =
    input.orderedEmissions
      ? input.orderedEmissions.filter((entry) => entry.card.enabled && emitsRulesForCard(entry.card))
      : activeCards.flatMap((card) =>
          card.effective.matchers.map((matcher, matcherIndex) => ({
            card,
            matcher,
            matcherIndex,
          })),
        );

  // For local-first clients (Loon / QX):
  // - Legacy `6b83626` templates compare card indices (`cardIdx < lastInlineCardIdx` for any `inline` matcher),
  //   preserving exact same-card remote-before-inline behavior on legacy bodies.
  // - G2 templates locate the last effective matcher emission producing a supported local rule on that client.
  const { appExpandedLocal } = getRemoteRulesetPlacement(input.client);
  let lastLocalInlineEmissionIdx = -1;
  let lastLegacyInlineCardIdx = -1;
  const legacyCardIndexByCardId = new Map<string, number>();
  if (appExpandedLocal) {
    if (input.legacyInlinePriorityCompat) {
      activeCards.forEach((card, idx) => {
        legacyCardIndexByCardId.set(card.cardId, idx);
        if (card.effective.matchers.some((m) => m.kind === 'inline')) {
          lastLegacyInlineCardIdx = idx;
        }
      });
    } else {
      emissions.forEach((entry, idx) => {
        if (matcherEmitsLocalRuleForClient(entry.matcher, input.client, catalogMap)) {
          lastLocalInlineEmissionIdx = idx;
        }
      });
    }
  }

  const allocateId = (baseSlug: string): string => {
    const clean = sanitizeIdPart(baseSlug);
    if (!usedIds.has(clean)) {
      usedIds.add(clean);
      return clean;
    }
    let suffix = 2;
    while (usedIds.has(`${clean}-${suffix}`)) {
      suffix += 1;
    }
    const candidate = `${clean}-${suffix}`;
    usedIds.add(candidate);
    return candidate;
  };

  const registerProvider = (params: {
    dedupeKey: string;
    preferredId: string;
    source: PlannedProviderSource;
    behavior: RemoteRuleBehavior;
    format: PlannedRuleFormat;
    /** True when the provider URL points at the hosted translation endpoint. */
    hostedTranslation?: boolean;
    translationSource?: PlannedProvider['translationSource'];
    /** Original upstream identity (see `PlannedProvider.originalUrl`). */
    originalUrl?: string;
    updateIntervalSec?: number;
    inlineForPriority: boolean;
    cardId: string;
  }): PlannedProvider => {
    const existing = providersByKey.get(params.dedupeKey);
    const interval = params.updateIntervalSec ?? DEFAULT_RULESET_UPDATE_INTERVAL_SEC;

    if (existing) {
      if (!existing.referencedBy.includes(params.cardId)) {
        existing.referencedBy.push(params.cardId);
      }
      if (params.updateIntervalSec && params.updateIntervalSec < existing.updateIntervalSec) {
        existing.updateIntervalSec = params.updateIntervalSec;
      }
      if (params.inlineForPriority) {
        existing.inlineForPriority = true;
      }
      if (params.hostedTranslation) {
        existing.hostedTranslation = true;
      }
      if (params.originalUrl && !existing.originalUrl) {
        existing.originalUrl = params.originalUrl;
      }
      return existing;
    }

    const provider: PlannedProvider = {
      id: allocateId(params.preferredId),
      dedupeKey: params.dedupeKey,
      source: params.source,
      behavior: params.behavior,
      format: params.format,
      ...(params.hostedTranslation ? { hostedTranslation: true } : {}),
      ...(params.translationSource ? { translationSource: params.translationSource } : {}),
      ...(params.originalUrl ? { originalUrl: params.originalUrl } : {}),
      updateIntervalSec: interval,
      inlineForPriority: params.inlineForPriority,
      referencedBy: [params.cardId],
    };
    providersByKey.set(params.dedupeKey, provider);
    return provider;
  };

  type ResolvedRemoteProvider = {
    url: string;
    behavior: RemoteRuleBehavior;
    format: PlannedRuleFormat;
    hostedTranslation: boolean;
    translationSource?: PlannedProvider['translationSource'];
  };

  const resolveRemoteProvider = (
    sourceUrl: string,
    behavior: RemoteRuleBehavior,
    format: EquivalentRulesetFormat,
    cardId: string,
  ): ResolvedRemoteProvider | null => {
    let resolution: ReturnType<typeof resolveEquivalentRuleset>;
    try {
      resolution = resolveEquivalentRuleset({
        url: sourceUrl,
        behavior,
        format,
        targetClient: input.client,
      });
    } catch {
      if (format === 'mrs' || format === 'srs') {
        warnings.push({
          code: 'UNSUPPORTED_BINARY_RULESET',
          cardId,
          message: `规则源 ${sourceUrl} 的二进制格式 .${format} 无法解析为等价规则集，已在 ${input.client} 中跳过。`,
        });
        return null;
      }
      return { url: sourceUrl, behavior, format, hostedTranslation: false };
    }

    if (resolution.kind === 'unsupported-binary') {
      warnings.push({
        code: 'UNSUPPORTED_BINARY_RULESET',
        cardId,
        message: `规则源 ${resolution.url} 为 ${input.client} 不支持的二进制 .${resolution.format}；${resolution.warning}`,
      });
      return null;
    }

    if (resolution.kind === 'direct') {
      return {
        url: resolution.url,
        behavior: resolution.behavior,
        format: resolution.format,
        hostedTranslation: false,
      };
    }

    const translationSource = {
      url: resolution.sourceUrl,
      behavior: resolution.sourceBehavior,
      format: resolution.sourceFormat,
    };
    if (input.baseUrl) {
      const hostedUrl = buildHostedTranslationUrl(
        input.baseUrl,
        resolution.sourceUrl,
        input.client,
        input.access,
        input.token,
      );
      if (hostedUrl) {
        const usesClassicalYaml = input.client === 'mihomo' || input.client === 'stash';
        return {
          url: hostedUrl,
          behavior: usesClassicalYaml ? 'classical' : resolution.sourceBehavior,
          format: usesClassicalYaml ? 'yaml' : 'text',
          hostedTranslation: true,
          translationSource,
        };
      }
    }

    warnings.push({
      code: 'HOSTED_TRANSLATION_UNAVAILABLE',
      cardId,
      message: `规则源 ${resolution.sourceUrl} 需要为 ${input.client} 转译，但缺少可用的 baseUrl，已回退为原始 URL（可能无法直接使用）。`,
    });
    return {
      url: normalizeUrl(sourceUrl),
      behavior,
      format,
      hostedTranslation: false,
      translationSource,
    };
  };

  const planGeosite = (
    rawName: string,
    updateIntervalSec: number | undefined,
    cardId: string,
    beforeInlineRule: boolean,
  ): { strategy: PlannedMatcherStrategy; providerIds: string[]; inlinedForPriority: boolean } => {
    const normalizedName = rawName.trim().toLowerCase();
    if (NATIVE_GEOSITE_CLIENTS.has(input.client)) {
      if (input.client === 'sing-box') {
        const dedupeKey = `geosite-ruleset:${normalizedName}`;
        const url = buildSelfHostedGeositeUrl(input.baseUrl, normalizedName, input.client, input.access, input.token);
        const provider = registerProvider({
          dedupeKey,
          preferredId: `geosite-${normalizedName}`,
          source: { kind: 'geosite-hosted', name: normalizedName, ...(url ? { url } : {}) },
          behavior: 'domain',
          format: 'text',
          updateIntervalSec,
          inlineForPriority: false,
          cardId,
        });
        return {
          strategy: 'provider',
          providerIds: [provider.id],
          inlinedForPriority: false,
        };
      }
      return {
        strategy: 'native-geosite',
        providerIds: [],
        inlinedForPriority: false,
      };
    }

    // Clients without native GEOSITE use a deduplicated self-hosted ruleset
    const url = buildSelfHostedGeositeUrl(input.baseUrl, normalizedName, input.client, input.access, input.token);
    const dedupeKey = `geosite-hosted:${normalizedName}`;
    const provider = registerProvider({
      dedupeKey,
      preferredId: `geosite-${normalizedName}`,
      source: { kind: 'geosite-hosted', name: normalizedName, url },
      behavior: 'domain',
      format: 'text',
      updateIntervalSec,
      inlineForPriority: beforeInlineRule,
      cardId,
    });
    warnings.push({
      code: 'GEOSITE_CONVERTED_TO_SELF_HOSTED',
      cardId,
      message: `${input.client} 不原生支持 GEOSITE(${rawName})，已规划为自托管规则集 ${provider.id}。`,
    });
    return {
      strategy: beforeInlineRule ? 'inline' : 'self-hosted-ruleset',
      providerIds: [provider.id],
      inlinedForPriority: beforeInlineRule,
    };
  };

  const planGeoip = (
    rawName: string,
    updateIntervalSec: number | undefined,
    cardId: string,
  ): { strategy: PlannedMatcherStrategy; providerIds: string[]; inlinedForPriority: boolean } => {
    const normalizedName = rawName.trim().toLowerCase();
    if (input.client === 'sing-box') {
      const dedupeKey = `geoip-ruleset:${normalizedName}`;
      const provider = registerProvider({
        dedupeKey,
        preferredId: `geoip-${normalizedName}`,
        source: { kind: 'geoip-ruleset', name: normalizedName },
        behavior: 'ipcidr',
        format: 'text',
        updateIntervalSec,
        inlineForPriority: false,
        cardId,
      });
      return {
        strategy: 'provider',
        providerIds: [provider.id],
        inlinedForPriority: false,
      };
    }

    return {
      strategy: 'native-geoip',
      providerIds: [],
      inlinedForPriority: false,
    };
  };

  emissions.forEach(({ card, matcher, matcherIndex }, emissionIdx) => {
    const beforeInlineRule =
      appExpandedLocal &&
      (input.legacyInlinePriorityCompat
        ? (legacyCardIndexByCardId.get(card.cardId) ?? -1) < lastLegacyInlineCardIdx
        : emissionIdx < lastLocalInlineEmissionIdx);

    switch (matcher.kind) {
      case 'inline': {
        bindings.push({
          cardId: card.cardId,
          matcherIndex,
          matcher,
          strategy: 'inline',
          providerIds: [],
          inlinedForPriority: false,
        });
        return;
      }

      case 'remote': {
        const url = normalizeUrl(matcher.url);
        const format = matcher.format ?? inferFormatFromUrl(url);
        const resolved =
          matcher.nativeClient === input.client && !beforeInlineRule
            ? { url, behavior: matcher.behavior, format, hostedTranslation: false }
            : resolveRemoteProvider(url, matcher.behavior, format, card.cardId);
        if (!resolved) return;
        const dedupeKey = `remote:${resolved.url}|${resolved.behavior}|${resolved.format}`;
        const provider = registerProvider({
          dedupeKey,
          preferredId: `remote-${card.effective.slug}-${resolved.behavior}`,
          source: { kind: 'remote', url: resolved.url },
          behavior: resolved.behavior,
          format: resolved.format,
          hostedTranslation: resolved.hostedTranslation,
          translationSource: resolved.translationSource,
          originalUrl: url,
          updateIntervalSec: matcher.updateIntervalSec,
          inlineForPriority: beforeInlineRule,
          cardId: card.cardId,
        });
        if (beforeInlineRule) {
          warnings.push({
            code: 'REMOTE_INLINED_FOR_LOCAL_FIRST_CLIENT',
            cardId: card.cardId,
            message: `${input.client} 会先匹配本地规则，已将排在本地规则之前的远程规则集 ${provider.id} 标记为内联。`,
          });
        }
        bindings.push({
          cardId: card.cardId,
          matcherIndex,
          matcher,
          strategy: beforeInlineRule ? 'inline' : 'provider',
          providerIds: [provider.id],
          inlinedForPriority: beforeInlineRule,
        });
        return;
      }

      case 'catalog': {
        const entry = catalogMap.get(matcher.entryId);
        if (!entry) {
          warnings.push({
            code: 'CATALOG_ENTRY_MISSING',
            cardId: card.cardId,
            message: `组件 ${card.cardId} 引用的规则目录条目 ${matcher.entryId} 未找到。`,
          });
          const fallbackKey = `catalog-unresolved:${matcher.entryId}`;
          const provider = registerProvider({
            dedupeKey: fallbackKey,
            preferredId: `catalog-${matcher.entryId}`,
            source: { kind: 'catalog', entryId: matcher.entryId, url: '' },
            behavior: 'classical',
            format: 'text',
            updateIntervalSec: matcher.updateIntervalSec,
            inlineForPriority: beforeInlineRule,
            cardId: card.cardId,
          });
          bindings.push({
            cardId: card.cardId,
            matcherIndex,
            matcher,
            strategy: beforeInlineRule ? 'inline' : 'provider',
            providerIds: [provider.id],
            inlinedForPriority: beforeInlineRule,
          });
          return;
        }

        if (entry.geosite || entry.geoip) {
          const providerIds: string[] = [];
          let primaryStrategy: PlannedMatcherStrategy = 'native-geoip';
          let inlinedForPriority = false;
          const resolvedGeo: ResolvedCatalogGeo = {};

          if (entry.geosite) {
            const geositeBeforeLocal =
              beforeInlineRule ||
              (!input.legacyInlinePriorityCompat &&
                appExpandedLocal &&
                Boolean(entry.geoip?.trim()) &&
                isRuleTypeSupported(input.client, 'GEOIP') &&
                emissionIdx <= lastLocalInlineEmissionIdx);
            const geoPlan = planGeosite(entry.geosite, matcher.updateIntervalSec, card.cardId, geositeBeforeLocal);
            providerIds.push(...geoPlan.providerIds);
            primaryStrategy = geoPlan.strategy;
            inlinedForPriority = geoPlan.inlinedForPriority;
            resolvedGeo.geosite = entry.geosite;
          }

          if (entry.geoip) {
            const ipPlan = planGeoip(entry.geoip, matcher.updateIntervalSec, card.cardId);
            providerIds.push(...ipPlan.providerIds);
            if (!entry.geosite) {
              primaryStrategy = ipPlan.strategy;
            }
            resolvedGeo.geoip = { name: entry.geoip, noResolve: true };
          }

          bindings.push({
            cardId: card.cardId,
            matcherIndex,
            matcher,
            strategy: primaryStrategy,
            providerIds,
            inlinedForPriority,
            resolvedGeo,
          });
          return;
        }

        const url = normalizeUrl(entry.sourceUrl);
        const behavior = entry.behavior ?? 'classical';
        const format = entry.format ?? inferFormatFromUrl(url);
        const resolved = resolveRemoteProvider(url, behavior, format, card.cardId);
        if (!resolved) return;
        // Share the exact same deduplication namespace as `remote` matchers pointing to the same URL!
        const dedupeKey = `remote:${resolved.url}|${resolved.behavior}|${resolved.format}`;
        const provider = registerProvider({
          dedupeKey,
          preferredId: `catalog-${entry.id}`,
          source: { kind: 'catalog', entryId: entry.id, url: resolved.url },
          behavior: resolved.behavior,
          format: resolved.format,
          hostedTranslation: resolved.hostedTranslation,
          translationSource: resolved.translationSource,
          originalUrl: url,
          updateIntervalSec: matcher.updateIntervalSec,
          inlineForPriority: beforeInlineRule,
          cardId: card.cardId,
        });
        if (beforeInlineRule) {
          warnings.push({
            code: 'REMOTE_INLINED_FOR_LOCAL_FIRST_CLIENT',
            cardId: card.cardId,
            message: `${input.client} 会先匹配本地规则，已将排在本地规则之前的目录规则 ${provider.id} 标记为内联。`,
          });
        }
        bindings.push({
          cardId: card.cardId,
          matcherIndex,
          matcher,
          strategy: beforeInlineRule ? 'inline' : 'provider',
          providerIds: [provider.id],
          inlinedForPriority: beforeInlineRule,
        });
        return;
      }

      case 'ruleset': {
        const publicIdentifier = input.legacyInlinePriorityCompat
          ? matcher.ruleSetId
          : (input.rulesetSlugs?.get(matcher.ruleSetId) ?? matcher.ruleSetId);
        if (input.client === 'sing-box') {
          const url = buildSelfHostedRulesetUrl(
            input.baseUrl,
            publicIdentifier,
            'classical',
            input.client,
            input.access,
            input.token,
          );
          const dedupeKey = `ruleset:${matcher.ruleSetId}|sing-box`;
          const provider = registerProvider({
            dedupeKey,
            preferredId: `ruleset-${matcher.ruleSetId}`,
            source: { kind: 'ruleset', ruleSetId: matcher.ruleSetId, url },
            behavior: 'classical',
            format: 'text',
            updateIntervalSec: matcher.updateIntervalSec,
            inlineForPriority: false,
            cardId: card.cardId,
          });
          bindings.push({
            cardId: card.cardId,
            matcherIndex,
            matcher,
            strategy: 'provider',
            providerIds: [provider.id],
            inlinedForPriority: false,
          });
          return;
        }

        const breakdown = input.rulesetBehaviors?.get(matcher.ruleSetId);
        const behaviors: RemoteRuleBehavior[] = breakdown
          ? BEHAVIOR_SPLIT_ORDER.filter((b) => (breakdown[b] ?? 0) > 0)
          : ['classical'];
        const effectiveBehaviors: RemoteRuleBehavior[] = behaviors.length > 0 ? behaviors : ['classical'];

        const providerIds: string[] = [];
        const selfHostedFormat: RemoteRuleFormat =
          input.client === 'surge' ||
          input.client === 'loon' ||
          input.client === 'quantumult-x' ||
          input.client === 'shadowrocket'
            ? 'text'
            : 'yaml';
        for (const behavior of effectiveBehaviors) {
          const url = buildSelfHostedRulesetUrl(
            input.baseUrl,
            publicIdentifier,
            behavior,
            input.client,
            input.access,
            input.token,
          );
          const dedupeKey = `ruleset:${matcher.ruleSetId}|${behavior}`;
          const provider = registerProvider({
            dedupeKey,
            preferredId: `ruleset-${matcher.ruleSetId}-${behavior}`,
            source: { kind: 'ruleset', ruleSetId: matcher.ruleSetId, url },
            behavior,
            format: selfHostedFormat,
            updateIntervalSec: matcher.updateIntervalSec,
            inlineForPriority: beforeInlineRule,
            cardId: card.cardId,
          });
          providerIds.push(provider.id);
        }

        if (beforeInlineRule) {
          warnings.push({
            code: 'REMOTE_INLINED_FOR_LOCAL_FIRST_CLIENT',
            cardId: card.cardId,
            message: `${input.client} 会先匹配本地规则，已将排在本地规则之前的规则集 ${matcher.ruleSetId} 标记为内联。`,
          });
        }
        bindings.push({
          cardId: card.cardId,
          matcherIndex,
          matcher,
          strategy: beforeInlineRule ? 'inline' : 'provider',
          providerIds,
          inlinedForPriority: beforeInlineRule,
        });
        return;
      }

      case 'geosite': {
        const planned = planGeosite(matcher.name, matcher.updateIntervalSec, card.cardId, beforeInlineRule);
        bindings.push({
          cardId: card.cardId,
          matcherIndex,
          matcher,
          ...planned,
        });
        return;
      }

      case 'geoip': {
        const planned = planGeoip(matcher.name, matcher.updateIntervalSec, card.cardId);
        bindings.push({
          cardId: card.cardId,
          matcherIndex,
          matcher,
          ...planned,
        });
      }
    }
  });

  return {
    client: input.client,
    providers: [...providersByKey.values()],
    bindings,
    warnings,
  };
}

const INLINE_NO_RESOLVE_TYPES = new Set<string>(['IP-CIDR', 'SRC-IP-CIDR', 'IP-ASN', 'GEOIP']);

function formatSourceRuleForInlinePayload(rule: RulesetSourceRuleEntry): string {
  const noResolve = rule.options?.noResolve && INLINE_NO_RESOLVE_TYPES.has(rule.type) ? ',no-resolve' : '';
  return `${rule.type},${rule.value}${noResolve}`;
}

/**
 * Resolves effective inline rule payloads for planned providers, giving priority to
 * explicit `inlineRulePayloads` and falling back to authorized local `rulesetRules`
 * (split by behavior `domain -> classical -> ipcidr`) plus cached `geositeRules` / `remoteRules`.
 */
export function resolveInlinePayloadsForProviders(
  providers: readonly PlannedProvider[],
  rulesetRules?: ReadonlyMap<string, readonly RulesetSourceRuleEntry[]>,
  rulesetBehaviors?: ReadonlyMap<string, Partial<Record<RemoteRuleBehavior, number>>>,
  explicitPayloads?: ReadonlyMap<string, readonly string[]> | Readonly<Record<string, readonly string[]>>,
  sourceCaches?: {
    geositeRules?: ReadonlyMap<string, readonly RulesetSourceRuleEntry[]>;
    remoteRules?: ReadonlyMap<string, readonly RulesetSourceRuleEntry[]>;
  },
): Map<string, readonly string[]> {
  const resolved = new Map<string, readonly string[]>(
    !explicitPayloads ? [] : explicitPayloads instanceof Map ? explicitPayloads : Object.entries(explicitPayloads),
  );
  if (!rulesetRules && !sourceCaches?.geositeRules && !sourceCaches?.remoteRules) return resolved;

  const providerCountByRulesetId = new Map<string, number>();
  for (const provider of providers) {
    if (provider.source.kind === 'ruleset') {
      providerCountByRulesetId.set(
        provider.source.ruleSetId,
        (providerCountByRulesetId.get(provider.source.ruleSetId) ?? 0) + 1,
      );
    }
  }

  for (const provider of providers) {
    if (resolved.has(provider.id)) continue;

    if (provider.source.kind === 'ruleset') {
      const ruleSetId = provider.source.ruleSetId;
      const entries = rulesetRules?.get(ruleSetId);
      if (!entries || entries.length === 0) continue;
      const isSplit = Boolean(rulesetBehaviors?.has(ruleSetId)) || (providerCountByRulesetId.get(ruleSetId) ?? 0) > 1;
      const matching = isSplit
        ? entries.filter((entry) => classifyRuleBehavior({ type: entry.type }) === provider.behavior)
        : entries;
      if (matching.length > 0) {
        resolved.set(provider.id, matching.map(formatSourceRuleForInlinePayload));
      }
      continue;
    }

    if (provider.source.kind === 'geosite-hosted') {
      const entries = sourceCaches?.geositeRules?.get(provider.source.name.toLowerCase());
      if (entries && entries.length > 0) {
        resolved.set(provider.id, entries.map(formatSourceRuleForInlinePayload));
      }
      continue;
    }

    if (provider.source.kind === 'remote' || provider.source.kind === 'catalog') {
      // Cached bodies are keyed by the original upstream identity, never by the emitted
      // (hosted translation / sibling) URL that cross-client rewriting produced.
      const cacheKey = provider.originalUrl ?? provider.source.url;
      if (!cacheKey) continue;
      const entries = sourceCaches?.remoteRules?.get(cacheKey);
      if (entries && entries.length > 0) {
        resolved.set(provider.id, entries.map(formatSourceRuleForInlinePayload));
      }
    }
  }
  return resolved;
}
