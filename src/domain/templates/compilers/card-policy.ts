import type { ResolvedTemplateCard } from '../model';

/** A segmented community-import card emits rules only and must never create its own policy group. */
export function isRuleOnlyCard(card: ResolvedTemplateCard): boolean {
  return card.effective.ruleOnly === true;
}

/**
 * Whether a card's rules must still be compiled even though the card itself is `hidden`.
 *
 * `hidden: true` only means "do not render a policy group". Segmented community-import cards are
 * `ruleOnly` **and** hidden on purpose (they own no group at all), so hiding them must never be
 * interpreted as "disabled": their rules still have to be emitted and routed to the owner card.
 * A non-`ruleOnly` hidden card keeps the previous behavior (auxiliary plumbing cards stay silent).
 */
export function emitsRulesForCard(card: ResolvedTemplateCard): boolean {
  return !card.effective.hidden || isRuleOnlyCard(card);
}

/**
 * Resolves the effective policy-group name for a card's rules.
 * `ruleOnly` cards point at the enabled main card's final (emoji-aware) group name.
 * Returns `undefined` when a segmented card's target is disabled or missing.
 */
export function resolveRulePolicyName(
  card: ResolvedTemplateCard,
  cardGroupNameById: ReadonlyMap<string, string>,
): string | undefined {
  if (!isRuleOnlyCard(card)) return cardGroupNameById.get(card.cardId);
  const targetCardId = card.effective.targetCardId?.trim();
  if (!targetCardId) return card.effective.nativeBuiltinPolicy;
  return cardGroupNameById.get(targetCardId);
}

/**
 * Client-independent mirror of the compiler rule gate, for source registration.
 *
 * The compilers emit a card's rules only when `emitsRulesForCard(card)` holds **and**
 * `resolveRulePolicyName` finds a policy group for it. A `ruleOnly` fragment resolves that
 * name through its target main card, so a fragment whose target is missing, disabled, or
 * itself `ruleOnly` (and therefore never allocated a group of its own) has every one of its
 * rules dropped.
 *
 * Hosted-source registration and referenced-source collection must apply this same predicate:
 * allowlisting a fragment whose target is gone keeps fetching and hosting rules no subscriber
 * can ever receive.
 */
export function emitsRulesForCardInTemplate(
  card: ResolvedTemplateCard,
  resolvedCards: readonly ResolvedTemplateCard[],
): boolean {
  if (!card.enabled || !emitsRulesForCard(card)) return false;
  if (!isRuleOnlyCard(card)) return true;
  const targetCardId = card.effective.targetCardId?.trim();
  if (!targetCardId) return card.effective.nativeBuiltinPolicy !== undefined;
  const target = resolvedCards.find((candidate) => candidate.cardId === targetCardId);
  return Boolean(target && target.enabled && !isRuleOnlyCard(target));
}
