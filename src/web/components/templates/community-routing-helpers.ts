import { orderTemplateRuleEmissions, usesLegacyRuleOrder } from '../../../domain/templates/rule-order';
import type { ResolvedTemplateCard } from '../../../domain/templates/model';
import type { Condition, Matcher, PolicyRef } from '../../../shared/schemas/card';
import type {
  TemplateBody,
  TemplateOverlay,
  TemplateOverlayOp,
  TemplateRecord,
} from '../../../shared/schemas/template';
import { appendOverlayOp } from '../../lib/overlay-ops';

export type WorkbenchMainRow = {
  kind: 'main';
  card: ResolvedTemplateCard;
  matcherCount: number;
  isCandidateOnly: boolean;
  validCandidates: PolicyRef[];
  defaultCandidateKey: string | null;
  modified: boolean;
};

export type WorkbenchFragmentRow = {
  kind: 'fragment';
  card: ResolvedTemplateCard;
  targetCardId: string | undefined;
  targetCard: ResolvedTemplateCard | undefined;
  targetMissing: boolean;
  disabledByMain: boolean;
  effectivelyDisabled: boolean;
  matcherCount: number;
  modified: boolean;
};

export type WorkbenchRow = WorkbenchMainRow | WorkbenchFragmentRow;

export type WorkbenchFilter = {
  search: string;
  enabledOnly: boolean;
  modifiedOnly: boolean;
};

export type RemoteMatcherDisplay = {
  host: string;
  pathLabel: string;
  sanitizedUrl: string;
};

export type MatcherSummary = {
  kind: Matcher['kind'];
  title: string;
  detail?: string;
  badge: string;
  inlineCount?: number;
};

/**
 * Determines whether the template should render the community routing workbench
 * instead of the legacy starter `TemplateSimpleRoutingTab`.
 */
export function isCommunityRoutingTemplate(
  template?: Pick<TemplateRecord, 'upstreamMeta' | 'baseBody'> | null,
  resolvedBody?: Pick<TemplateBody, 'embeddedCards'> | null,
): boolean {
  if (!template && !resolvedBody) return false;
  if (template?.upstreamMeta) return true;
  if ((resolvedBody?.embeddedCards?.length ?? 0) > 0) return true;
  if ((template?.baseBody.embeddedCards?.length ?? 0) > 0) return true;
  return false;
}

/**
 * Orders resolved template cards according to actual rule emission priority and
 * `body.manualCardOrder`:
 * - When `manualCardOrder` is true or `usesLegacyRuleOrder` applies, keeps `body.cards` order verbatim.
 * - Otherwise follows `orderTemplateRuleEmissions` (§A.1 + child-before-parent), placing
 *   zero-matcher candidate-only groups after rule-emitting groups (with `final` last).
 */
export function orderWorkbenchCards(
  resolvedCards: readonly ResolvedTemplateCard[],
  body: TemplateBody,
): ResolvedTemplateCard[] {
  if (body.manualCardOrder || usesLegacyRuleOrder(body, resolvedCards)) {
    return [...resolvedCards];
  }

  const emissions = orderTemplateRuleEmissions({
    enabledCards: resolvedCards,
    body,
  });

  const firstEmissionRank = new Map<string, number>();
  emissions.forEach((emission, idx) => {
    if (!firstEmissionRank.has(emission.card.cardId)) {
      firstEmissionRank.set(emission.card.cardId, idx);
    }
  });

  const originalIndex = new Map<string, number>();
  resolvedCards.forEach((card, idx) => {
    originalIndex.set(card.cardId, idx);
  });

  return [...resolvedCards].sort((a, b) => {
    const rankA = firstEmissionRank.get(a.cardId);
    const rankB = firstEmissionRank.get(b.cardId);

    if (rankA !== undefined && rankB !== undefined) {
      return rankA - rankB;
    }
    if (rankA !== undefined) return -1;
    if (rankB !== undefined) return 1;

    const finalA = a.effective.stage === 'final' ? 1 : 0;
    const finalB = b.effective.stage === 'final' ? 1 : 0;
    if (finalA !== finalB) return finalA - finalB;

    return (originalIndex.get(a.cardId) ?? 0) - (originalIndex.get(b.cardId) ?? 0);
  });
}

/**
 * Collects all `cardId`s modified either via `ref.overrides` or via overlay ops
 * targeting a card (`setCardEnabled`, `setCardOverride`, `addCard`, `moveCard`).
 */
export function collectModifiedCardIds(
  overlay: readonly TemplateOverlayOp[],
  resolvedCards: readonly ResolvedTemplateCard[],
): Set<string> {
  const modified = new Set<string>();
  for (const card of resolvedCards) {
    if (card.hasOverrides) {
      modified.add(card.cardId);
    }
  }
  for (const op of overlay) {
    switch (op.op) {
      case 'setCardEnabled':
      case 'setCardOverride':
      case 'addCard':
      case 'moveCard':
        modified.add(op.cardId);
        break;
      default:
        break;
    }
  }
  return modified;
}

/** Stable string key for a `PolicyRef` within a card's candidate list. */
export function serializePolicyRefKey(ref: PolicyRef): string {
  switch (ref.kind) {
    case 'builtin':
      return `builtin:${ref.id}`;
    case 'card':
      return `card:${ref.cardId}`;
    case 'pool':
      return `pool:${ref.poolId}`;
    case 'region':
      return `region:${ref.regionGroupId}`;
    case 'slot': {
      const filterPart = ref.filter ? JSON.stringify(ref.filter) : '';
      return `slot:${ref.slotId}:${filterPart}`;
    }
  }
}

/** Checks whether a `PolicyRef` points to an existing, enabled, non-fragment target inside `body`. */
export function isValidPolicyRefInBody(
  ref: PolicyRef,
  body: TemplateBody,
  ownerCardId: string,
  resolvedCardById?: ReadonlyMap<string, ResolvedTemplateCard>,
): boolean {
  switch (ref.kind) {
    case 'builtin':
      return true;
    case 'card': {
      if (ref.cardId === ownerCardId) return false;
      if (resolvedCardById) {
        const target = resolvedCardById.get(ref.cardId);
        return Boolean(target && target.enabled && !target.effective.ruleOnly);
      }
      const cardRef = body.cards.find((c) => c.cardId === ref.cardId);
      if (!cardRef || !cardRef.enabled) return false;
      const embedded = (body.embeddedCards ?? []).find((c) => c.id === ref.cardId);
      if (embedded?.ruleOnly) return false;
      return true;
    }
    case 'pool':
      return (
        (body.pools ?? []).some((p) => p.id === ref.poolId) ||
        (body.regionGroups ?? []).some((g) => g.id === ref.poolId)
      );
    case 'region':
      return (
        (body.regionGroups ?? []).some((g) => g.id === ref.regionGroupId) ||
        (body.pools ?? []).some((p) => p.id === ref.regionGroupId)
      );
    case 'slot':
      return body.slots.some((s) => s.id === ref.slotId);
  }
}

/** Returns valid deduplicated candidate `PolicyRef`s for a policy group card. */
export function getValidCandidatesForCard(
  card: ResolvedTemplateCard,
  body: TemplateBody,
  resolvedCardById?: ReadonlyMap<string, ResolvedTemplateCard>,
): PolicyRef[] {
  const seen = new Set<string>();
  const valid: PolicyRef[] = [];
  for (const candidate of card.effective.group.candidates) {
    if (!isValidPolicyRefInBody(candidate, body, card.cardId, resolvedCardById)) continue;
    const key = serializePolicyRefKey(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    valid.push(candidate);
  }
  return valid;
}

/**
 * Moves the candidate matching `selectedKey` to index `0` while preserving the
 * relative order of all other candidates. Returns `null` if unchanged or missing.
 */
export function reorderCandidatesForDefault(candidates: readonly PolicyRef[], selectedKey: string): PolicyRef[] | null {
  const idx = candidates.findIndex((c) => serializePolicyRefKey(c) === selectedKey);
  if (idx <= 0) return null;
  const selected = candidates[idx];
  if (!selected) return null;
  return [selected, ...candidates.filter((_, i) => i !== idx)];
}

/**
 * Builds the next overlay for a default-destination change using `setCardOverride`
 * without modifying `baseBody` or dropping existing group/card overrides.
 */
export function buildDefaultCandidateOverlay(
  latestOverlay: TemplateOverlay,
  cardId: string,
  rawCandidates: readonly PolicyRef[],
  selectedKey: string,
): TemplateOverlay | null {
  const nextCandidates = reorderCandidatesForDefault(rawCandidates, selectedKey);
  if (!nextCandidates) return null;
  return appendOverlayOp(latestOverlay, {
    op: 'setCardOverride',
    cardId,
    overrides: {
      group: {
        candidates: nextCandidates,
      },
    },
  });
}

/**
 * Builds the next overlay for an L1 card enable/disable toggle using `setCardEnabled`.
 */
export function buildCardEnabledOverlay(
  latestOverlay: TemplateOverlay,
  cardId: string,
  enabled: boolean,
): TemplateOverlay {
  return appendOverlayOp(latestOverlay, {
    op: 'setCardEnabled',
    cardId,
    enabled,
  });
}

/**
 * Formats a remote matcher URL for safe display, stripping embedded credentials,
 * arbitrary path segments, and query/hash parameters so private tokens are never exposed.
 */
export function formatRemoteMatcherDisplay(rawUrl: string): RemoteMatcherDisplay {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { host: 'invalid-url', pathLabel: '[redacted]', sanitizedUrl: '[redacted]' };
    }
    const host = parsed.hostname;
    return {
      host,
      pathLabel: '/…',
      sanitizedUrl: `${parsed.protocol}//${host}/…`,
    };
  } catch {
    return { host: 'invalid-url', pathLabel: '[redacted]', sanitizedUrl: '[redacted]' };
  }
}

function countConditionLeaves(conditions: readonly Condition[]): number {
  let count = 0;
  for (const cond of conditions) {
    if (cond.op === 'rule') {
      count += 1;
    } else if (cond.op === 'not') {
      count += countConditionLeaves([cond.item]);
    } else {
      count += countConditionLeaves(cond.items);
    }
  }
  return count;
}

/** Summarizes a `Matcher` into safe, display-ready metadata. */
export function summarizeMatcher(matcher: Matcher): MatcherSummary {
  switch (matcher.kind) {
    case 'remote': {
      const display = formatRemoteMatcherDisplay(matcher.url);
      return {
        kind: 'remote',
        title: display.host,
        detail: display.pathLabel,
        badge: matcher.format ? `${matcher.behavior} · ${matcher.format}` : matcher.behavior,
      };
    }
    case 'geosite':
      return {
        kind: 'geosite',
        title: matcher.name,
        badge: 'GEOSITE',
      };
    case 'geoip':
      return {
        kind: 'geoip',
        title: matcher.name,
        badge: matcher.noResolve ? 'GEOIP · no-resolve' : 'GEOIP',
      };
    case 'catalog':
      return {
        kind: 'catalog',
        title: matcher.entryId,
        badge: 'Catalog',
      };
    case 'ruleset':
      return {
        kind: 'ruleset',
        title: matcher.ruleSetId,
        badge: 'Ruleset',
      };
    case 'inline': {
      const inlineCount = countConditionLeaves(matcher.conditions);
      return {
        kind: 'inline',
        title: '',
        badge: 'Inline',
        inlineCount,
      };
    }
  }
}

/**
 * Builds ordered workbench rows, separating `ruleOnly` fragments from independent
 * policy groups while linking each fragment to its target main card's state.
 */
export function buildWorkbenchRows(
  resolvedCards: readonly ResolvedTemplateCard[],
  body: TemplateBody,
  overlay: readonly TemplateOverlayOp[],
): WorkbenchRow[] {
  const ordered = orderWorkbenchCards(resolvedCards, body);
  const cardById = new Map(resolvedCards.map((card) => [card.cardId, card]));
  const modifiedIds = collectModifiedCardIds(overlay, resolvedCards);

  return ordered.map((card): WorkbenchRow => {
    const matcherCount = card.effective.matchers.length;
    const modified = modifiedIds.has(card.cardId);

    if (card.effective.ruleOnly) {
      const targetCardId = card.effective.targetCardId;
      const targetCard = targetCardId ? cardById.get(targetCardId) : undefined;
      const targetIsFragment = Boolean(targetCard?.effective.ruleOnly);
      const targetMissing = !targetCardId || !targetCard || targetIsFragment;
      const disabledByMain = Boolean(targetCard && !targetIsFragment && !targetCard.enabled);
      const effectivelyDisabled = !card.enabled || targetMissing || disabledByMain;

      return {
        kind: 'fragment',
        card,
        targetCardId,
        targetCard: targetIsFragment ? undefined : targetCard,
        targetMissing,
        disabledByMain,
        effectivelyDisabled,
        matcherCount,
        modified,
      };
    }

    const validCandidates = getValidCandidatesForCard(card, body, cardById);
    const defaultCandidateKey = validCandidates[0] ? serializePolicyRefKey(validCandidates[0]) : null;

    return {
      kind: 'main',
      card,
      matcherCount,
      isCandidateOnly: matcherCount === 0,
      validCandidates,
      defaultCandidateKey,
      modified,
    };
  });
}

/** Filters workbench rows by name search, enabled-only, and modified-only flags. */
export function filterWorkbenchRows(rows: readonly WorkbenchRow[], filter: WorkbenchFilter): WorkbenchRow[] {
  const query = filter.search.trim().toLowerCase();

  return rows.filter((row) => {
    if (filter.enabledOnly) {
      if (row.kind === 'main' && !row.card.enabled) return false;
      if (row.kind === 'fragment' && row.effectivelyDisabled) return false;
    }

    if (filter.modifiedOnly && !row.modified) {
      return false;
    }

    if (query) {
      if (row.kind === 'main') {
        const nameMatch = row.card.effective.name.toLowerCase().includes(query);
        const idMatch = row.card.cardId.toLowerCase().includes(query);
        if (!nameMatch && !idMatch) return false;
      } else {
        const nameMatch = row.card.effective.name.toLowerCase().includes(query);
        const idMatch = row.card.cardId.toLowerCase().includes(query);
        const targetNameMatch = row.targetCard?.effective.name.toLowerCase().includes(query) ?? false;
        const targetIdMatch = row.targetCardId?.toLowerCase().includes(query) ?? false;
        if (!nameMatch && !idMatch && !targetNameMatch && !targetIdMatch) return false;
      }
    }

    return true;
  });
}
