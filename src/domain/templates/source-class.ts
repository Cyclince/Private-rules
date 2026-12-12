import type { CommunitySourceClass } from '../../shared/community-template-catalog';
import type { Matcher } from '../../shared/schemas/card';
import type { TemplateBody } from '../../shared/schemas/template';
import { emitsRulesForCardInTemplate } from './compilers/card-policy';
import { resolveTemplateCards, type CardLookup } from './model';

type LinkedSource = Extract<Matcher, { kind: 'ruleset' | 'catalog' }>;
type LinkedSourceKind = { kind: 'local' | 'remote' | 'unknown' | 'geosite' } | { kind: 'geoip'; name: string };

export function classifyTemplateRuleSources(
  body: TemplateBody,
  lookup: CardLookup,
  classifyLink: (matcher: LinkedSource) => LinkedSourceKind,
): CommunitySourceClass {
  const { cards, missingCardIds } = resolveTemplateCards(body, lookup);
  const enabledIds = new Set(body.cards.filter((ref) => ref.enabled).map((ref) => ref.cardId));
  if (missingCardIds.some((id) => enabledIds.has(id))) return 'unknown';

  let remote = false;
  let geosite = false;
  const geoip = new Set<string>();
  for (const card of cards) {
    if (!emitsRulesForCardInTemplate(card, cards)) continue;
    for (const matcher of card.effective.matchers) {
      switch (matcher.kind) {
        case 'geoip':
          geoip.add(matcher.name.toLowerCase());
          break;
        case 'geosite':
          geosite = true;
          break;
        case 'remote':
          remote = true;
          break;
        case 'ruleset':
        case 'catalog': {
          const linkClass = classifyLink(matcher);
          if (linkClass.kind === 'unknown') return 'unknown';
          remote ||= linkClass.kind === 'remote';
          geosite ||= linkClass.kind === 'geosite';
          if (linkClass.kind === 'geoip') geoip.add(linkClass.name.toLowerCase());
          break;
        }
      }
    }
  }

  const defaultGeoip = new Set(['cn', 'private', 'lan']);
  const substantiveGeo = geosite || (geoip.size > 1 && [...geoip].some((name) => !defaultGeoip.has(name)));
  if (substantiveGeo) return remote ? 'mixed' : 'geo';
  if (geoip.size && ((!remote && geoip.has('cn')) || [...geoip].some((name) => !defaultGeoip.has(name))))
    return 'unknown';
  return remote ? 'remote' : 'local';
}
