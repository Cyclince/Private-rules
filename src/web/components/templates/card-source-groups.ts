import type { AppCard, PolicyRef, Stage } from '../../../shared/schemas/card';
import type { TemplateBody, TemplateCardRef, TemplateRecord } from '../../../shared/schemas/template';
import { buildEmbeddedCardMap, isFragmentRuleId, resolveSimpleFragmentLabel } from './simple-mode-helpers';

export type CardSourceKind = 'embedded' | 'user' | 'builtin';

export type GroupedCardFragment = {
  cardId: string;
  targetCardId: string;
  enabled: boolean;
  label: string;
  matcherCount: number;
};

export type GroupedCardItem = {
  cardRef: TemplateCardRef;
  cardId: string;
  bodyIndex: number;
  enabled: boolean;
  label: string;
  icon?: string;
  stage?: Stage;
  matcherCount: number;
  source: CardSourceKind;
  isEmbedded: boolean;
  def?: AppCard;
  dependents: string[];
  fragments: GroupedCardFragment[];
};

export type CardSourceSection = {
  source: CardSourceKind;
  sourceKey: string;
  externalLabel?: string;
  defaultCollapsed: boolean;
  items: GroupedCardItem[];
};

export type GroupedTemplateCardsResult = {
  sections: CardSourceSection[];
  orphanFragments: GroupedCardFragment[];
  hasExternalCards: boolean;
};

function cardReferencesTarget(ref: TemplateCardRef, def: AppCard | undefined, targetCardId: string): boolean {
  const candidates: readonly PolicyRef[] = ref.overrides?.group?.candidates ?? def?.group?.candidates ?? [];
  return candidates.some((candidate) => candidate.kind === 'card' && candidate.cardId === targetCardId);
}

function resolveDisplayLabel(
  cardRef: TemplateCardRef,
  embedded: AppCard | undefined,
  globalCard: AppCard | undefined,
  fallbackLabel: string,
): string {
  if (cardRef.overrides?.name && !isFragmentRuleId(cardRef.overrides.name)) {
    return cardRef.overrides.name;
  }
  if (embedded?.name && !isFragmentRuleId(embedded.name)) {
    return embedded.name;
  }
  if (globalCard?.name && !isFragmentRuleId(globalCard.name)) {
    return globalCard.name;
  }
  if (!isFragmentRuleId(cardRef.cardId)) {
    return cardRef.cardId;
  }
  return resolveSimpleFragmentLabel(
    cardRef,
    embedded ? new Map([[cardRef.cardId, embedded]]) : new Map(),
    globalCard ? new Map([[cardRef.cardId, globalCard]]) : new Map(),
    fallbackLabel,
  );
}

function classifyCardSource(embedded: AppCard | undefined, globalCard: AppCard | undefined): CardSourceKind {
  if (embedded) return 'embedded';
  if (globalCard && (globalCard.origin === 'user' || globalCard.origin === 'fork')) {
    return 'user';
  }
  return 'builtin';
}

/**
 * Groups a template's ordered `body.cards` by source (`embedded`, `user`, `builtin`) for UI
 * collapsible sections without ever mutating `body.cards` order, merging distinct IDs by name,
 * or displaying fragment card-IDs as group names.
 */
export function groupTemplateCardsBySource(input: {
  body: TemplateBody;
  cardMap: ReadonlyMap<string, AppCard>;
  externalSourceLabel?: string;
  fragmentFallbackLabel?: string;
}): GroupedTemplateCardsResult {
  const { body, cardMap, externalSourceLabel, fragmentFallbackLabel = 'Rule fragment' } = input;
  const embeddedMap = buildEmbeddedCardMap(body);

  const mainEntries: Array<{ ref: TemplateCardRef; bodyIndex: number }> = [];
  const fragmentEntries: Array<{ ref: TemplateCardRef; def: AppCard; targetCardId: string }> = [];

  for (let i = 0; i < body.cards.length; i += 1) {
    const ref = body.cards[i];
    const def = embeddedMap.get(ref.cardId) ?? cardMap.get(ref.cardId);
    if (def?.ruleOnly && def.targetCardId) {
      fragmentEntries.push({ ref, def, targetCardId: def.targetCardId });
    } else {
      mainEntries.push({ ref, bodyIndex: i });
    }
  }

  const labelById = new Map<string, string>();
  for (const { ref } of mainEntries) {
    labelById.set(
      ref.cardId,
      resolveDisplayLabel(ref, embeddedMap.get(ref.cardId), cardMap.get(ref.cardId), fragmentFallbackLabel),
    );
  }

  const mainIdSet = new Set(mainEntries.map((entry) => entry.ref.cardId));
  const fragmentsByTarget = new Map<string, GroupedCardFragment[]>();
  const orphanFragments: GroupedCardFragment[] = [];

  for (const { ref, def, targetCardId } of fragmentEntries) {
    const item: GroupedCardFragment = {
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

  const buckets: Record<CardSourceKind, GroupedCardItem[]> = {
    embedded: [],
    user: [],
    builtin: [],
  };

  for (const { ref, bodyIndex } of mainEntries) {
    const embedded = embeddedMap.get(ref.cardId);
    const globalCard = cardMap.get(ref.cardId);
    const def = embedded ?? globalCard;
    const source = classifyCardSource(embedded, globalCard);
    const dependents: string[] = [];

    if (body.final.kind === 'card' && body.final.cardId === ref.cardId) {
      dependents.push('FINAL');
    }

    for (const { ref: other } of mainEntries) {
      if (other.cardId === ref.cardId || !other.enabled) continue;
      const otherDef = embeddedMap.get(other.cardId) ?? cardMap.get(other.cardId);
      if (cardReferencesTarget(other, otherDef, ref.cardId)) {
        dependents.push(labelById.get(other.cardId) ?? other.cardId);
      }
    }

    buckets[source].push({
      cardRef: ref,
      cardId: ref.cardId,
      bodyIndex,
      enabled: ref.enabled,
      label: labelById.get(ref.cardId) ?? ref.cardId,
      icon: def?.icon,
      stage: ref.overrides?.stage ?? def?.stage,
      matcherCount: def?.matchers.length ?? 0,
      source,
      isEmbedded: Boolean(embedded),
      def,
      dependents,
      fragments: fragmentsByTarget.get(ref.cardId) ?? [],
    });
  }

  const hasExternalCards = buckets.embedded.length > 0;
  const sections: CardSourceSection[] = [];

  if (buckets.embedded.length > 0) {
    sections.push({
      source: 'embedded',
      sourceKey: 'embedded',
      externalLabel: externalSourceLabel,
      defaultCollapsed: false,
      items: buckets.embedded,
    });
  }

  if (buckets.user.length > 0) {
    sections.push({
      source: 'user',
      sourceKey: 'user',
      defaultCollapsed: false,
      items: buckets.user,
    });
  }

  if (buckets.builtin.length > 0) {
    sections.push({
      source: 'builtin',
      sourceKey: 'builtin',
      defaultCollapsed: hasExternalCards,
      items: buckets.builtin,
    });
  }

  return {
    sections,
    orphanFragments,
    hasExternalCards,
  };
}

export type TemplateEmbeddedGroupCardItem = {
  templateId: string;
  templateName: string;
  sourceLabel: string;
  cardId: string;
  name: string;
  icon?: string;
  category: AppCard['category'];
  stage: AppCard['stage'];
  matcherCount: number;
  fragmentCount: number;
};

/**
 * Collects template-private `embeddedCards` across templates for `/templates/groups`
 * without writing to global `app_cards` or merging distinct IDs that share a display name.
 */
export function buildTemplateEmbeddedGroupCards(
  templates: readonly TemplateRecord[],
  detailBodies?: ReadonlyMap<string, TemplateBody>,
): TemplateEmbeddedGroupCardItem[] {
  const items: TemplateEmbeddedGroupCardItem[] = [];

  for (const tpl of templates) {
    const body = detailBodies?.get(tpl.id) ?? tpl.baseBody;
    const embedded = body.embeddedCards ?? [];
    if (embedded.length === 0) continue;

    const fragmentCounts = new Map<string, number>();
    for (const card of embedded) {
      if (card.ruleOnly && card.targetCardId) {
        fragmentCounts.set(card.targetCardId, (fragmentCounts.get(card.targetCardId) ?? 0) + 1);
      }
    }

    const sourceLabel = tpl.upstreamMeta?.sourceName?.trim() || tpl.name;
    for (const card of embedded) {
      if (card.ruleOnly) continue;
      const displayName = !isFragmentRuleId(card.name)
        ? card.name
        : resolveSimpleFragmentLabel(
            { cardId: card.id, enabled: true },
            new Map([[card.id, card]]),
            new Map(),
            tpl.name,
          );
      items.push({
        templateId: tpl.id,
        templateName: tpl.name,
        sourceLabel,
        cardId: card.id,
        name: displayName,
        icon: card.icon,
        category: card.category,
        stage: card.stage,
        matcherCount: card.matchers.length,
        fragmentCount: fragmentCounts.get(card.id) ?? 0,
      });
    }
  }

  return items;
}
