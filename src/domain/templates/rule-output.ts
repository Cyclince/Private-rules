import type { TemplateClientId } from '../../shared/clients';
import type { TemplateBody } from '../../shared/schemas/template';
import type { CompatibilityItem } from './compilers/types';
import { applyOverlay } from './overlay';

/** Resolve a client's rule settings against the selected template version before preparing any sources. */
export function selectTemplateRuleOutput(body: TemplateBody, client: TemplateClientId) {
  const config = body.ruleOutput;
  const profile = config?.profiles[client];
  const items: CompatibilityItem[] = [];
  if (profile === 'native-geo' && client === 'mihomo') {
    return { body: { ...body, legacyGeodata: true }, items, profile };
  }
  if (!config || profile !== 'url-rulesets') return { body, items, profile };

  let effective = client === 'mihomo' && body.legacyGeodata ? { ...body, legacyGeodata: false } : body;
  if (config.urlOverrides?.length) {
    const result = applyOverlay(
      effective,
      config.urlOverrides.map(({ cardId, overrides }) => ({ op: 'setCardOverride', cardId, overrides })),
    );
    effective = result.resolved;
    for (const conflict of result.conflicts) {
      items.push({
        code: 'MISSING_CARD_REFERENCE',
        severity: 'error',
        message: `URL 规则集配置引用了不可用的策略组 ${conflict.targetId}，请更新该配置中的来源或策略。`,
        location: { cardId: conflict.targetId },
      });
    }
  }

  const order = config.urlCardOrder;
  if (order?.length) {
    const byId = new Map(effective.cards.map((card) => [card.cardId, card]));
    const ids = new Set(order);
    const missing = order.find((id) => !byId.has(id));
    if (missing || ids.size !== order.length) {
      items.push({
        code: 'MISSING_CARD_REFERENCE',
        severity: 'error',
        message: missing ? `URL 规则集配置排序中的策略组 ${missing} 不存在。` : 'URL 规则集配置排序包含重复的策略组。',
        ...(missing ? { location: { cardId: missing } } : {}),
      });
    } else {
      // Replace only the positions of explicitly ordered cards. Upstream additions keep their slots.
      const ordered = order.map((id) => byId.get(id)!);
      let index = 0;
      effective = {
        ...effective,
        cards: effective.cards.map((card) => (ids.has(card.cardId) ? ordered[index++]! : card)),
        manualCardOrder: true,
      };
    }
  }
  return { body: effective, items, profile };
}
