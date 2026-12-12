import { listEnhancementModuleMetadata } from '../../../domain/templates/modules/metadata';
import type { EnhancementModuleMetadata } from '../../../domain/templates/modules/types';
import type { AppCard, Condition, PolicyRef } from '../../../shared/schemas/card';
import type { TemplateBody, TemplateCardRef } from '../../../shared/schemas/template';
import { checkModuleToggleConflict } from '../../lib/module-checks';
import { formatRemoteMatcherDisplay } from './community-routing-helpers';

const FRAGMENT_RULE_ID_RE = /^card-[a-z0-9-]+-rule-\d+$/i;

export function isFragmentRuleId(value: string): boolean {
  return FRAGMENT_RULE_ID_RE.test(value.trim());
}

export function buildEmbeddedCardMap(body: TemplateBody): Map<string, AppCard> {
  return new Map((body.embeddedCards ?? []).map((card) => [card.id, card]));
}

function formatConditionSummary(cond?: Condition): string | null {
  if (!cond) return null;
  if (cond.op === 'rule') {
    return `${cond.rule.type},${cond.rule.value}`;
  }
  if (cond.op === 'not') {
    const inner = formatConditionSummary(cond.item);
    return inner ? `NOT (${inner})` : null;
  }
  return formatConditionSummary(cond.items[0]);
}

function summarizeFirstMatcher(card?: AppCard): string | null {
  const first = card?.matchers?.[0];
  if (!first) return null;
  switch (first.kind) {
    case 'geosite':
      return `geosite:${first.name}`;
    case 'geoip':
      return `geoip:${first.name}`;
    case 'catalog':
      return first.entryId;
    case 'ruleset':
      return first.ruleSetId;
    case 'remote':
      return formatRemoteMatcherDisplay(first.url).sanitizedUrl;
    case 'inline':
      return formatConditionSummary(first.conditions[0]);
  }
}

export function resolveSimpleCardLabel(
  cardRef: TemplateCardRef,
  embeddedMap: ReadonlyMap<string, AppCard>,
  cardMap: ReadonlyMap<string, AppCard>,
): string {
  const embedded = embeddedMap.get(cardRef.cardId);
  if (embedded?.name && !isFragmentRuleId(embedded.name)) {
    return embedded.name;
  }
  const globalCard = cardMap.get(cardRef.cardId);
  if (globalCard?.name && !isFragmentRuleId(globalCard.name)) {
    return globalCard.name;
  }
  if (!isFragmentRuleId(cardRef.cardId)) {
    return cardRef.cardId;
  }
  return summarizeFirstMatcher(embedded ?? globalCard) ?? 'Rule';
}

export function resolveSimpleFragmentLabel(
  cardRef: TemplateCardRef,
  embeddedMap: ReadonlyMap<string, AppCard>,
  cardMap: ReadonlyMap<string, AppCard>,
  fallbackLabel: string,
): string {
  const def = embeddedMap.get(cardRef.cardId) ?? cardMap.get(cardRef.cardId);
  if (def?.name && !isFragmentRuleId(def.name)) {
    return def.name;
  }
  return summarizeFirstMatcher(def) ?? fallbackLabel;
}

export type SimpleFragmentItem = {
  cardId: string;
  targetCardId: string;
  enabled: boolean;
  label: string;
  matcherCount: number;
};

export type SimpleCardItem = {
  cardId: string;
  enabled: boolean;
  label: string;
  icon?: string;
  stage?: string;
  matcherCount: number;
  isEmbedded: boolean;
  /** Human-readable names of other enabled cards / FINAL / fragments that depend on this card. */
  dependents: string[];
  fragments: SimpleFragmentItem[];
};

export type SimpleModuleItem = {
  meta: EnhancementModuleMetadata;
  enabled: boolean;
  conflictReason: string | null;
};

function cardReferencesTarget(ref: TemplateCardRef, def: AppCard | undefined, targetCardId: string): boolean {
  const candidates: readonly PolicyRef[] = ref.overrides?.group?.candidates ?? def?.group?.candidates ?? [];
  return candidates.some((candidate) => candidate.kind === 'card' && candidate.cardId === targetCardId);
}

export function buildSimpleCardItems(
  body: TemplateBody,
  cardMap: ReadonlyMap<string, AppCard>,
  fragmentFallbackLabel = 'Rule fragment',
): { cards: SimpleCardItem[]; orphanFragments: SimpleFragmentItem[] } {
  const embeddedMap = buildEmbeddedCardMap(body);
  const mainRefs: TemplateCardRef[] = [];
  const fragmentRefs: Array<{ ref: TemplateCardRef; def: AppCard; targetCardId: string }> = [];

  for (const ref of body.cards) {
    const def = embeddedMap.get(ref.cardId) ?? cardMap.get(ref.cardId);
    if (def?.ruleOnly && def.targetCardId) {
      fragmentRefs.push({ ref, def, targetCardId: def.targetCardId });
    } else {
      mainRefs.push(ref);
    }
  }

  const labelById = new Map<string, string>();
  for (const ref of mainRefs) {
    labelById.set(ref.cardId, resolveSimpleCardLabel(ref, embeddedMap, cardMap));
  }

  const fragmentsByTarget = new Map<string, SimpleFragmentItem[]>();
  const orphanFragments: SimpleFragmentItem[] = [];
  const mainIdSet = new Set(mainRefs.map((r) => r.cardId));

  for (const { ref, def, targetCardId } of fragmentRefs) {
    const item: SimpleFragmentItem = {
      cardId: ref.cardId,
      targetCardId,
      enabled: ref.enabled,
      label: resolveSimpleFragmentLabel(ref, embeddedMap, cardMap, fragmentFallbackLabel),
      matcherCount: def.matchers.length,
    };
    if (mainIdSet.has(targetCardId)) {
      const list = fragmentsByTarget.get(targetCardId) ?? [];
      list.push(item);
      fragmentsByTarget.set(targetCardId, list);
    } else {
      orphanFragments.push(item);
    }
  }

  const cards: SimpleCardItem[] = mainRefs.map((ref) => {
    const embedded = embeddedMap.get(ref.cardId);
    const def = embedded ?? cardMap.get(ref.cardId);
    const dependents: string[] = [];

    if (body.final.kind === 'card' && body.final.cardId === ref.cardId) {
      dependents.push('FINAL');
    }

    for (const other of mainRefs) {
      if (other.cardId === ref.cardId || !other.enabled) continue;
      const otherDef = embeddedMap.get(other.cardId) ?? cardMap.get(other.cardId);
      if (cardReferencesTarget(other, otherDef, ref.cardId)) {
        dependents.push(labelById.get(other.cardId) ?? other.cardId);
      }
    }

    const fragments = fragmentsByTarget.get(ref.cardId) ?? [];
    return {
      cardId: ref.cardId,
      enabled: ref.enabled,
      label: labelById.get(ref.cardId) ?? ref.cardId,
      icon: def?.icon,
      stage: ref.overrides?.stage ?? def?.stage,
      matcherCount: def?.matchers.length ?? 0,
      isEmbedded: Boolean(embedded),
      dependents,
      fragments,
    };
  });

  return { cards, orphanFragments };
}

export function buildSimpleModuleItems(body: TemplateBody): SimpleModuleItem[] {
  const enabledMap = new Map(body.modules.map((item) => [item.id, item.enabled]));
  return listEnhancementModuleMetadata().map((meta) => {
    const enabled = enabledMap.get(meta.id) ?? false;
    const check = !enabled ? checkModuleToggleConflict(body.modules, meta.id, true) : null;
    return {
      meta,
      enabled,
      conflictReason: check && !check.allowed ? (check.reason ?? null) : null,
    };
  });
}
