import type { TemplateClientId } from '../../../shared/clients';
import type { Condition, Matcher } from '../../../shared/schemas/card';
import { getClientCapabilities, isRuleTypeSupported } from '../capabilities';
import type { PlannedMatcherBinding, PlannedProvider, RulesetPlan } from '../planner';
import type { OrderedMatcherEmission } from '../rule-order';
import type { ResolvedTemplateCard } from '../model';
import { emitsRulesForCard } from './card-policy';
import type { CompatibilityItem, CompatibilityItemCode } from './types';

/**
 * Per-source rule conversion details for the template output page (A3).
 *
 * This is a *projection of the compiler's real plan and diagnostics*: every entry is derived from
 * the same `RulesetPlan`, the same ordered emission list and the same `CompatibilityItem[]` the
 * compiler just produced, so it can never claim a success the config body did not actually emit.
 *
 * Deliberate restrictions (task card A3):
 * - No source URLs, no `dedupeKey`, no matcher objects, no tokens, no node addresses.
 * - Only stable identifiers (`cardId`, `matcherIndex`, `providerId`) plus rule source type,
 *   action, target format, Geo name and already-existing diagnostic codes.
 */

/** Where the rules of one matcher really come from. GeoIP and GeoSite are kept separate. */
export type RuleConversionSourceKind =
  /** Native GeoIP (`GEOIP,<country>,<policy>`) database rule. */
  | 'geoip'
  /** GeoSite (`GEOSITE,<name>,<policy>`) database rule. */
  | 'geosite'
  /** Local rule library (user ruleset) referenced by URL or inlined. */
  | 'local-ruleset'
  /** Remote / catalog URL ruleset. */
  | 'url-ruleset'
  /** Rules written inline in the template itself. */
  | 'inline-rule';

/**
 * How the rules reach the client:
 * - `native`: emitted as the client's own Geo database keyword.
 * - `remote-reference`: the client fetches the rule body itself at runtime.
 * - `inline`: the rule body was actually written into the generated config.
 * - `unavailable`: nothing usable was emitted (denied / missing / no body / unsupported).
 */
export type RuleConversionMode = 'native' | 'remote-reference' | 'inline' | 'unavailable';

export type RuleConversionEntry = {
  cardId: string;
  matcherIndex: number;
  providerId?: string;
  source: RuleConversionSourceKind;
  mode: RuleConversionMode;
  /** Resolved policy / proxy group name the rules are bound to. */
  action?: string;
  /** Format requested from the client for this source (`yaml` / `text` / `mrs` / `srs`). */
  targetFormat?: string;
  /** Lowercased Geo database name (`geosite` / `geoip` name). */
  geoName?: string;
  /** Existing diagnostic codes attached to this source, verbatim. */
  diagnosticCodes?: CompatibilityItemCode[];
};

/** Codes that mean "this source produced no usable rules". */
const UNAVAILABLE_CODES: ReadonlySet<CompatibilityItemCode> = new Set<CompatibilityItemCode>([
  'RULESET_ACCESS_DENIED',
  'MISSING_RULESET_SOURCE',
  'MISSING_RULESET_URL',
  'UNSUPPORTED_BINARY_RULESET',
  'HOSTED_TRANSLATION_UNAVAILABLE',
]);

/** Stable rule source type of a planned provider (no URL is ever read here). */
export function ruleConversionSourceOf(provider: PlannedProvider): RuleConversionSourceKind {
  switch (provider.source.kind) {
    case 'geosite-hosted':
      return 'geosite';
    case 'geoip-ruleset':
      return 'geoip';
    case 'ruleset':
      return 'local-ruleset';
    case 'remote':
    case 'catalog':
      return 'url-ruleset';
  }
}

export type BuildRuleConversionsInput = {
  client: TemplateClientId;
  plan: RulesetPlan;
  /** The emission order the compiler actually iterated. */
  emissions: readonly OrderedMatcherEmission[];
  /** The compiler's finished diagnostic list (used verbatim; nothing is re-fetched). */
  items: readonly CompatibilityItem[];
  /** Whether the compiler really had an inline body for a provider at emission time. */
  inlinePayloadAvailable?: (providerId: string) => boolean;
  /** Resolves the policy / group name the compiler bound the rules to. */
  resolveAction?: (card: ResolvedTemplateCard) => string | undefined;
  /**
   * Per-provider overrides recorded by the compiler where its real emission path differs from what
   * the plan alone implies (e.g. a GeoSite body inlined because it was already prepared, or a
   * provider dropped because the local source is authoritatively empty). The actual path always wins.
   */
  overrides?: ReadonlyMap<string, RuleConversionMode>;
  resolveProviderMode?: (bindingId: string, providerId: string) => RuleConversionMode | undefined;
  /**
   * Compiler-specific override for a *matcher-level* Geo database entry, i.e. one that owns no
   * provider at all. mihomo/stash emit well-known GeoSite/GeoIP names through a generated `.mrs`
   * rule-provider instead of the native keyword, which is a remote reference, not a database rule.
   */
  resolveMatcherMode?: (ctx: {
    cardId: string;
    matcherIndex: number;
    source: RuleConversionSourceKind;
    geoName: string;
  }) => RuleConversionMode | undefined;
};

function supportsCondition(client: TemplateClientId, condition: Condition): boolean {
  if (condition.op === 'rule') return isRuleTypeSupported(client, condition.rule.type);
  if (!getClientCapabilities(client).logicalRules) return false;
  return condition.op === 'not'
    ? supportsCondition(client, condition.item)
    : condition.items.every((item) => supportsCondition(client, item));
}

function geoNameOf(matcher: Matcher, binding: PlannedMatcherBinding | undefined): string | undefined {
  if (matcher.kind === 'geosite') return matcher.name.toLowerCase();
  if (matcher.kind === 'geoip') return matcher.name.toLowerCase();
  if (binding?.resolvedGeo?.geosite) return binding.resolvedGeo.geosite.toLowerCase();
  return undefined;
}

function codesForProvider(
  items: readonly CompatibilityItem[],
  cardId: string,
  providerId: string,
): CompatibilityItemCode[] {
  const codes: CompatibilityItemCode[] = [];
  for (const item of items) {
    if (!item.location) continue;
    if (item.location.providerId !== undefined && item.location.providerId !== providerId) continue;
    if (item.location.providerId === undefined && item.location.cardId !== cardId) continue;
    if (item.location.cardId !== undefined && item.location.cardId !== cardId) continue;
    if (!codes.includes(item.code)) codes.push(item.code);
  }
  return codes;
}

function resolveProviderMode(
  provider: PlannedProvider,
  codes: readonly CompatibilityItemCode[],
  inlineAvailable: boolean,
): RuleConversionMode {
  // Authorization denied / preparation failed / source unsupported must never look like a success.
  if (codes.some((code) => UNAVAILABLE_CODES.has(code))) return 'unavailable';

  // A ruleset the target client cannot fetch as-is (binary containers, `srs`) is a real failure.
  if (codes.includes('UNSUPPORTED_REMOTE_FORMAT')) return 'unavailable';

  if (provider.inlineForPriority) {
    return inlineAvailable ? 'inline' : 'unavailable';
  }

  const hasUrl =
    provider.source.kind === 'remote' ||
    provider.source.kind === 'catalog' ||
    (provider.source.kind === 'ruleset' && Boolean(provider.source.url)) ||
    (provider.source.kind === 'geosite-hosted' && Boolean(provider.source.url));

  return hasUrl ? 'remote-reference' : 'unavailable';
}

/**
 * Projects the compiler's real plan + diagnostics into per-source rule conversion details.
 * Domain-pure: no I/O, no clock, no additional rule-source lookups.
 */
export function buildRuleConversions(input: BuildRuleConversionsInput): RuleConversionEntry[] {
  const { client, plan, emissions, items, inlinePayloadAvailable, resolveAction, overrides, resolveMatcherMode } =
    input;
  const providerById = new Map<string, PlannedProvider>();
  for (const provider of plan.providers) providerById.set(provider.id, provider);

  const bindingByKey = new Map<string, PlannedMatcherBinding>();
  for (const binding of plan.bindings) bindingByKey.set(`${binding.cardId}:${binding.matcherIndex}`, binding);

  const entries: RuleConversionEntry[] = [];

  for (const { card, matcher, matcherIndex } of emissions) {
    // Disabled cards and non-emitting segments are never registered.
    if (!emitsRulesForCard(card)) continue;
    const action = resolveAction?.(card);
    if (resolveAction && !action) continue;
    const binding = bindingByKey.get(`${card.cardId}:${matcherIndex}`);

    if (matcher.kind === 'geoip' && !binding?.providerIds.length) {
      const geoName = matcher.name.toLowerCase();
      entries.push({
        cardId: card.cardId,
        matcherIndex,
        source: 'geoip',
        mode: resolveMatcherMode?.({ cardId: card.cardId, matcherIndex, source: 'geoip', geoName }) ?? 'native',
        action,
        geoName,
      });
      continue;
    }

    if (matcher.kind === 'inline') {
      const usable = matcher.conditions.some((condition) => supportsCondition(client, condition));
      entries.push({
        cardId: card.cardId,
        matcherIndex,
        source: 'inline-rule',
        mode: usable ? 'inline' : 'unavailable',
        action,
      });
      continue;
    }

    if (binding?.strategy === 'native-geosite' || binding?.strategy === 'native-geoip') {
      const geos =
        matcher.kind === 'catalog'
          ? ([
              ['geosite', binding.resolvedGeo?.geosite],
              ['geoip', binding.resolvedGeo?.geoip?.name],
            ] as const)
          : ([[binding.strategy === 'native-geosite' ? 'geosite' : 'geoip', geoNameOf(matcher, binding)]] as const);
      for (const [source, rawName] of geos) {
        if (!rawName) continue;
        const geoName = rawName.toLowerCase();
        const mode = resolveMatcherMode
          ? (resolveMatcherMode({ cardId: card.cardId, matcherIndex, source, geoName }) ?? 'unavailable')
          : 'native';
        entries.push({ cardId: card.cardId, matcherIndex, source, mode, action, geoName });
      }
      continue;
    }

    // A rejected matcher (no binding) emitted nothing at all.
    if (!binding) {
      entries.push({ cardId: card.cardId, matcherIndex, source: 'url-ruleset', mode: 'unavailable', action });
      continue;
    }

    for (const providerId of binding.providerIds) {
      const provider = providerById.get(providerId);
      if (!provider) continue;
      const codes = codesForProvider(items, card.cardId, providerId);
      const source = ruleConversionSourceOf(provider);
      const inlineAvailable = inlinePayloadAvailable?.(providerId) === true;
      const mode =
        input.resolveProviderMode?.(`${card.cardId}:${matcherIndex}`, providerId) ??
        overrides?.get(providerId) ??
        resolveProviderMode(provider, codes, inlineAvailable);
      const targetFormat =
        mode === 'inline' ? (client === 'mihomo' || client === 'stash' ? 'yaml' : 'text') : provider.format;
      const geoName =
        source === 'geosite' || source === 'geoip'
          ? provider.source.kind === 'geosite-hosted' || provider.source.kind === 'geoip-ruleset'
            ? provider.source.name.toLowerCase()
            : geoNameOf(matcher, binding)
          : undefined;
      entries.push({
        cardId: card.cardId,
        matcherIndex,
        providerId,
        source,
        mode,
        action,
        targetFormat,
        ...(geoName ? { geoName } : {}),
        ...(codes.length > 0 ? { diagnosticCodes: codes } : {}),
      });
    }

    // A catalog matcher may additionally emit resolved Geo database rules itself (no provider owns them).
    // When the compiler provides `resolveMatcherMode`, an `undefined` answer means "this compiler did not
    // emit that Geo database rule", so the entry is omitted instead of being invented.
    if (binding.providerIds.length === 0 && binding.resolvedGeo) {
      for (const source of ['geosite', 'geoip'] as const) {
        const resolved = source === 'geosite' ? binding.resolvedGeo.geosite : binding.resolvedGeo.geoip?.name;
        if (!resolved) continue;
        const geoName = resolved.toLowerCase();
        const resolvedMode = resolveMatcherMode?.({ cardId: card.cardId, matcherIndex, source, geoName });
        if (resolveMatcherMode && resolvedMode === undefined) continue;
        entries.push({
          cardId: card.cardId,
          matcherIndex,
          source,
          mode: resolvedMode ?? 'native',
          action,
          geoName,
        });
      }
    }
  }

  return entries;
}

/**
 * Reconciles already-emitted conversion details with diagnostics appended *after* compilation
 * (application-layer source preparation). A source whose preparation was denied, missing or empty
 * must never keep a success mode, even though the synchronous compiler never saw that diagnostic.
 */
export function reconcileRuleConversions(report: {
  items: readonly CompatibilityItem[];
  ruleConversions?: RuleConversionEntry[];
}): void {
  for (const item of report.items) {
    if (item.code === 'UNSUPPORTED_BINARY_RULESET' || item.code === 'HOSTED_TRANSLATION_UNAVAILABLE') {
      item.severity = 'error';
    }
  }
  if (!report.ruleConversions || report.ruleConversions.length === 0) return;

  for (const entry of report.ruleConversions) {
    if (!entry.providerId) continue;
    const codes = codesForProvider(report.items, entry.cardId, entry.providerId);
    if (codes.length === 0) continue;
    const preparationFailed = report.items.some(
      (item) =>
        item.code === 'INLINE_PAYLOAD_UNAVAILABLE' &&
        item.severity === 'error' &&
        item.location?.providerId === entry.providerId,
    );
    if (preparationFailed || codes.some((code) => UNAVAILABLE_CODES.has(code))) entry.mode = 'unavailable';
    const merged = [...(entry.diagnosticCodes ?? [])];
    for (const code of codes) if (!merged.includes(code)) merged.push(code);
    entry.diagnosticCodes = merged;
  }
}
