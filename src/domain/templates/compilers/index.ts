import type { TemplateClientId } from '../../../shared/clients';
import { resolveTemplateCards } from '../model';
import { emitsRulesForCardInTemplate } from './card-policy';
import { compileLoon } from './loon';
import { compileMihomo } from './mihomo';
import { compileQuanx } from './quanx';
import { compileShadowrocket } from './shadowrocket';
import { compileSingbox } from './singbox';
import { compileStash } from './stash';
import { compileSurge } from './surge';
import type { CompiledConfigResult, CompileTemplateInput } from './types';

export {
  compileLoon,
  quoteLoonParam,
  sanitizeLoonFilterName,
  sanitizeLoonGroupName,
  sanitizeLoonNodeName,
  sanitizeLoonRuleValue,
  sanitizeLoonScalar,
  sanitizeLoonUrl,
} from './loon';
export {
  compileMihomo,
  sanitizeMihomoGroupName,
  sanitizeMihomoNodeName,
  sanitizeMihomoProviderKey,
  sanitizeMihomoRuleValue,
  sanitizeMihomoScalar,
} from './mihomo';
export {
  compileQuanx,
  sanitizeQuanxGroupName,
  sanitizeQuanxNodeName,
  sanitizeQuanxRuleValue,
  sanitizeQuanxScalar,
  sanitizeQuanxUrl,
} from './quanx';
export {
  compileShadowrocket,
  quoteShadowrocketParam,
  sanitizeShadowrocketGroupName,
  sanitizeShadowrocketNodeName,
  sanitizeShadowrocketRuleValue,
  sanitizeShadowrocketScalar,
  sanitizeShadowrocketUrl,
} from './shadowrocket';
export {
  SINGBOX_MIN_VERSION,
  compileSingbox,
  formatSingboxDuration,
  mapParsedNodeToSingboxOutbound,
  sanitizeSingboxRuleSetTag,
  sanitizeSingboxScalar,
  sanitizeSingboxTag,
} from './singbox';
export {
  compileStash,
  sanitizeStashGroupName,
  sanitizeStashNodeName,
  sanitizeStashProviderKey,
  sanitizeStashRuleValue,
  sanitizeStashScalar,
} from './stash';
export {
  compileSurge,
  quoteSurgeParam,
  sanitizeSurgeGroupName,
  sanitizeSurgeNodeName,
  sanitizeSurgeRulesetName,
  sanitizeSurgeRuleValue,
  sanitizeSurgeScalar,
  sanitizeSurgeUrl,
} from './surge';
export type {
  CompatibilityItem,
  CompatibilityItemCode,
  CompatibilityReport,
  CompatibilitySeverity,
  CompileTemplateInput,
  CompiledConfigResult,
  CompiledNodeSlotBinding,
  InlineProxyNode,
} from './types';

/**
 * Dispatches template compilation to the target client's pure compiler.
 * Ensures any enabled, rule-emitting card referencing a denied ruleset records
 * a `RULESET_ACCESS_DENIED` error so public publication delivery is blocked.
 */
export function compileTemplate(client: TemplateClientId, input: CompileTemplateInput): CompiledConfigResult {
  const result = compileClientConfig(client, input);
  if (input.deniedRulesetIds && input.deniedRulesetIds.size > 0) {
    const resolved = resolveTemplateCards(input.body, input.cards);
    const seenDenied = new Set<string>();
    for (const card of resolved.cards) {
      if (!emitsRulesForCardInTemplate(card, resolved.cards)) continue;
      for (const matcher of card.effective.matchers) {
        if (matcher.kind !== 'ruleset') continue;
        if (!input.deniedRulesetIds.has(matcher.ruleSetId)) continue;
        if (seenDenied.has(matcher.ruleSetId)) continue;
        seenDenied.add(matcher.ruleSetId);
        const alreadyReported = result.report.items.some(
          (item) =>
            item.code === 'RULESET_ACCESS_DENIED' && item.severity === 'error' && item.location?.cardId === card.cardId,
        );
        if (!alreadyReported) {
          result.report.items.push({
            code: 'RULESET_ACCESS_DENIED',
            severity: 'error',
            message: `规则集 ${matcher.ruleSetId} 未授权在当前访问模式下输出。`,
            location: { cardId: card.cardId },
          });
        }
      }
    }
  }
  return result;
}

function compileClientConfig(client: TemplateClientId, input: CompileTemplateInput): CompiledConfigResult {
  switch (client) {
    case 'mihomo':
      return compileMihomo(input);
    case 'stash':
      return compileStash(input);
    case 'surge':
      return compileSurge(input);
    case 'sing-box':
      return compileSingbox(input);
    case 'loon':
      return compileLoon(input);
    case 'quantumult-x':
      return compileQuanx(input);
    case 'shadowrocket':
      return compileShadowrocket(input);
    default:
      throw new Error(`Unsupported compiler target client: ${client}`);
  }
}
