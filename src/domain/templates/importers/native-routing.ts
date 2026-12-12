import type { AppCard, GroupHealthCheck, Matcher, PolicyRef } from '../../../shared/schemas/card';
import type { TemplateBody } from '../../../shared/schemas/template';
import { NATIVE_INI_IMPORT_TARGETS, type NativeIniImportFormat } from '../../../shared/template-import-formats';
import { DEFAULT_HEALTH_CHECK, validateTemplateGraph } from '../model';
import { parseNativeIni, type NativeIniRule } from './native-ini';
import { parseNativeYamlJson, type NativeYamlJsonRule } from './native-yaml-json';
import { isSafeNativeNodeFilter, readNativeNodeDependencies } from './native-node-dependencies';
import { fnv1aHex, parseBuiltinPolicy, parseInlineRuleParts } from './shared';
import type { ImportCompatibilityItem, ImportedTemplateResult, ImportTemplateOptions } from './types';

const RULE_ALIASES: Readonly<Record<string, string>> = {
  HOST: 'DOMAIN',
  'HOST-SUFFIX': 'DOMAIN-SUFFIX',
  'HOST-KEYWORD': 'DOMAIN-KEYWORD',
  'HOST-WILDCARD': 'DOMAIN-WILDCARD',
  'IP6-CIDR': 'IP-CIDR',
  domain: 'DOMAIN',
  domain_suffix: 'DOMAIN-SUFFIX',
  domain_keyword: 'DOMAIN-KEYWORD',
  ip_cidr: 'IP-CIDR',
  source_ip_cidr: 'SRC-IP-CIDR',
  port: 'DST-PORT',
  source_port: 'SRC-PORT',
  network: 'NETWORK',
  process_name: 'PROCESS-NAME',
  process_path: 'PROCESS-PATH',
};
const SLOT_ID = 'native-nodes';
const FINAL: PolicyRef = { kind: 'builtin', id: 'DIRECT' };

function safeIdentifier(value: string): boolean {
  return value.length > 0 && value.length <= 160 && !/[=,\r\n\t]/.test(value) && !value.includes('://');
}

function safeRuleUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

function toMatcher(
  rule: NativeIniRule | NativeYamlJsonRule,
  client: (typeof NATIVE_INI_IMPORT_TARGETS)[NativeIniImportFormat],
): Matcher | undefined {
  if (rule.kind === 'remote') {
    if (!safeRuleUrl(rule.value)) return undefined;
    return {
      kind: 'remote',
      url: rule.value,
      behavior:
        rule.type === 'DOMAIN-SET' ? 'domain' : 'behavior' in rule && rule.behavior ? rule.behavior : 'classical',
      nativeClient: client,
      ...(rule.type === 'DOMAIN-SET' ? { nativeDomainSet: true } : {}),
      ...(rule.type.startsWith('SING_BOX_')
        ? {}
        : { format: 'format' in rule && rule.format ? rule.format : ('text' as const) }),
      ...(rule.noResolve === undefined ? {} : { noResolve: rule.noResolve }),
      ...(rule.intervalSec === undefined ? {} : { updateIntervalSec: rule.intervalSec }),
    };
  }
  if (rule.type === 'GEOSITE' && /^[\w@-]+$/.test(rule.value)) return { kind: 'geosite', name: rule.value };
  if (rule.type === 'GEOIP' && /^[\w-]+$/.test(rule.value)) {
    return { kind: 'geoip', name: rule.value, ...(rule.noResolve ? { noResolve: true } : {}) };
  }
  if (!rule.value || !safeIdentifier(rule.value)) return undefined;
  const atom = parseInlineRuleParts(RULE_ALIASES[rule.type] ?? rule.type, rule.value, Boolean(rule.noResolve));
  return atom ? { kind: 'inline', conditions: [{ op: 'rule', rule: atom }] } : undefined;
}

export function importNativeRouting(
  format: NativeIniImportFormat,
  text: string,
  options?: ImportTemplateOptions,
): ImportedTemplateResult {
  const client = NATIVE_INI_IMPORT_TARGETS[format];
  const parsed =
    client === 'stash' || client === 'sing-box' ? parseNativeYamlJson(text, client) : parseNativeIni(text, client);
  const items: ImportCompatibilityItem[] = parsed.diagnostics.map(({ severity, line, code, message }) => ({
    severity: [
      'GROUP_PARAM_UNKNOWN',
      'GROUP_EXTRA_KEYS_IGNORED',
      'GROUP_UNSUPPORTED_TYPE',
      'RULE_UNKNOWN_OPTION',
    ].includes(code)
      ? 'block'
      : severity,
    source: line ? `line ${line}` : 'profile',
    code,
    message: message
      .replace(/https?:\/\/[^\s「」]+/gi, '[redacted]')
      .replace(/(?:password|token|secret|uuid)\s*[=:]\s*[^\s,「」]+/gi, '[redacted]'),
  }));
  const block = (line: number | undefined, code: string, message: string) => {
    items.push({ severity: 'block', code, source: line ? `line ${line}` : 'profile', message });
  };

  items.push({
    severity: 'info',
    code: 'NATIVE_ROUTING_ONLY',
    source: 'profile',
    message: '仅导入分流结构；节点需重新绑定，DNS/TUN、脚本、证书及原始订阅不继承。',
  });
  const dependencies = readNativeNodeDependencies(text, format);
  const groupIds = new Map<string, string>();
  const cardNativeIds: Record<string, string> = {};
  for (const group of parsed.groups) {
    if (!safeIdentifier(group.name) || groupIds.has(group.name) || parseBuiltinPolicy(group.name)) {
      block(group.line, 'NATIVE_GROUP_NAME', 'The policy group name is invalid, reserved, or duplicated.');
      continue;
    }
    const cardId = `native-group-${fnv1aHex(group.name)}-${fnv1aHex(group.name.split('').reverse().join(''))}`;
    if (Object.hasOwn(cardNativeIds, cardId)) {
      block(group.line, 'NATIVE_GROUP_ID_COLLISION', 'Two policy groups resolve to the same identifier.');
      continue;
    }
    groupIds.set(group.name, cardId);
    cardNativeIds[cardId] = `group:${group.name}`;
  }

  const cards: AppCard[] = [];
  const nodeSlots = new Map<string, string>();
  let needsSlot = false;
  const resolvePolicy = (name: string): Extract<PolicyRef, { kind: 'card' | 'builtin' | 'slot' }> | undefined => {
    const cardId = groupIds.get(name);
    if (cardId) return { kind: 'card', cardId };
    const builtin = dependencies.builtinTags.get(name) ?? parseBuiltinPolicy(name);
    if (builtin) return { kind: 'builtin', id: builtin };
    if (dependencies.nodes.has(name)) {
      if (!nodeSlots.has(name)) nodeSlots.set(name, `native-outbound-${fnv1aHex(name)}`);
      return { kind: 'slot', slotId: nodeSlots.get(name)! };
    }
    const filter = dependencies.filters.get(name);
    if (filter) {
      needsSlot = true;
      return { kind: 'slot', slotId: SLOT_ID, filter: { include: filter } };
    }
    return undefined;
  };

  for (const group of parsed.groups) {
    const cardId = groupIds.get(group.name);
    if (!cardId || cards.some((card) => card.id === cardId)) continue;
    if (
      ('filter' in group && group.filter && !isSafeNativeNodeFilter(group.filter)) ||
      ('excludeFilter' in group && group.excludeFilter && !isSafeNativeNodeFilter(group.excludeFilter))
    ) {
      block(group.line, 'NATIVE_REGEX_COMPLEXITY', 'The node filter exceeds safe complexity limits.');
      continue;
    }
    const candidates: PolicyRef[] = [];
    const includedNames = 'includedGroups' in group ? (group.includedGroups ?? []) : [];
    const includedIds: string[] = [];
    for (const name of includedNames) {
      const includedId = groupIds.get(name);
      if (!includedId) {
        block(group.line, 'NATIVE_INCLUDED_GROUP', 'An included policy group is missing.');
        continue;
      }
      includedIds.push(includedId);
      candidates.push({ kind: 'card', cardId: includedId });
    }
    if ('usesNodes' in group && group.usesNodes && !includedNames.length) {
      const key = `surge-source:${cardId}`;
      const slotId = `native-source-${fnv1aHex(cardId)}`;
      nodeSlots.set(key, slotId);
      candidates.push({ kind: 'slot', slotId });
    }
    for (const name of group.candidates) {
      const policy = resolvePolicy(name);
      if (policy) candidates.push(policy);
      else block(group.line, 'NATIVE_GROUP_CANDIDATE', 'A group member has no supported policy or node binding.');
    }
    const providerNames = 'sourceProviders' in group ? (group.sourceProviders ?? []) : [];
    for (const provider of providerNames) {
      if (!dependencies.providers.has(provider)) {
        block(group.line, 'NATIVE_MISSING_NODE_PROVIDER', 'A node provider reference is missing.');
        continue;
      }
      const providerKey = `provider:${provider}`;
      if (!nodeSlots.has(providerKey)) nodeSlots.set(providerKey, `native-provider-${fnv1aHex(provider)}`);
      candidates.push({
        kind: 'slot',
        slotId: nodeSlots.get(providerKey)!,
        ...('filter' in group && group.filter
          ? {
              filter: {
                include: group.filter,
                ...('excludeFilter' in group && group.excludeFilter ? { exclude: group.excludeFilter } : {}),
              },
            }
          : {}),
      });
    }
    if (
      ('filter' in group && group.filter && !providerNames.length && !includedNames.length) ||
      ('includeAll' in group && group.includeAll)
    ) {
      // A selector over nodes becomes an unbound slot. It never inherits the profile's node subscription.
      const filter = 'filter' in group ? group.filter : undefined;
      if (filter && (filter.length > 512 || /[\r\n]/.test(filter))) {
        block(group.line, 'NATIVE_NODE_FILTER', 'The node filter cannot be represented safely.');
      } else {
        needsSlot = true;
        candidates.push({ kind: 'slot', slotId: SLOT_ID, ...(filter ? { filter: { include: filter } } : {}) });
      }
    }
    if (!candidates.length) {
      block(group.line, 'NATIVE_GROUP_EMPTY', 'The policy group has no supported members.');
      continue;
    }
    let test: GroupHealthCheck | undefined;
    if (group.test) {
      const {
        url = DEFAULT_HEALTH_CHECK.url,
        intervalSec = DEFAULT_HEALTH_CHECK.intervalSec,
        toleranceMs,
      } = group.test;
      const quanxAliveChecking =
        'quanxAliveChecking' in group.test ? (group.test.quanxAliveChecking as boolean | undefined) : undefined;
      const stashLazy = 'stashLazy' in group.test ? (group.test.stashLazy as boolean | undefined) : undefined;
      if (safeRuleUrl(url) && intervalSec > 0 && intervalSec <= 86400 && (toleranceMs ?? 0) <= 10000) {
        test = {
          url,
          intervalSec,
          ...(toleranceMs === undefined ? {} : { toleranceMs }),
          ...(quanxAliveChecking === undefined ? {} : { quanxAliveChecking }),
          ...(stashLazy === undefined ? {} : { stashLazy }),
        };
      } else {
        block(group.line, 'NATIVE_HEALTH_CHECK', 'The health check settings cannot be represented safely.');
      }
    }
    cards.push({
      id: cardId,
      slug: cardId,
      name: group.name,
      category: 'other',
      stage: 'app',
      origin: 'user',
      group: {
        type: group.type,
        candidates,
        ...(test ? { test } : {}),
        ...('surgeSmart' in group && group.surgeSmart ? { surgeSmart: true } : {}),
        ...(includedIds.length ? { surgeIncludedGroupIds: includedIds } : {}),
        ...(client === 'surge' && 'filter' in group && group.filter ? { surgeFilter: group.filter } : {}),
        ...(includedIds.length && 'usesNodes' in group && group.usesNodes ? { surgeIncludeAll: true } : {}),
      },
      matchers: [],
    });
  }

  let final: PolicyRef | undefined;
  let singboxResolveStrategy: NonNullable<TemplateBody['general']>['singboxResolveStrategy'];
  let singboxResolveBeforeCardId: string | undefined;
  let pendingResolve = false;
  const occurrence = new Map<string, number>();
  let importedMatchers = 0;
  for (const rule of parsed.rules) {
    const { line } = rule;
    if (rule.type === 'SINGBOX_RESOLVE') {
      if (singboxResolveStrategy) block(line, 'NATIVE_MULTIPLE_RESOLVE', 'Multiple resolve actions cannot be mapped.');
      singboxResolveStrategy = rule.value as NonNullable<TemplateBody['general']>['singboxResolveStrategy'];
      pendingResolve = true;
      continue;
    }
    const policy = resolvePolicy(rule.policy);
    if (!policy) {
      block(line, 'NATIVE_RULE_POLICY', 'The rule references an undefined policy.');
      continue;
    }
    if (rule.type === 'FINAL') {
      if (final) block(line, 'NATIVE_MULTIPLE_FINAL', 'The profile declares more than one fallback rule.');
      final = policy;
      continue;
    }
    if (policy.kind === 'slot') {
      block(line, 'NATIVE_DIRECT_NODE_RULE', 'A node-targeted route requires an explicit policy group.');
      continue;
    }
    const matcher = toMatcher(rule, client);
    if (!matcher) {
      block(line, 'NATIVE_UNSUPPORTED_RULE', 'The route matcher cannot be represented safely.');
      continue;
    }
    const fingerprint = fnv1aHex(JSON.stringify([policy, matcher]));
    const slot = (occurrence.get(fingerprint) ?? 0) + 1;
    occurrence.set(fingerprint, slot);
    const cardId = `native-rule-${fingerprint}-${slot}`;
    if (pendingResolve) {
      singboxResolveBeforeCardId = cardId;
      pendingResolve = false;
    }
    const name = policy.kind === 'builtin' ? policy.id : rule.policy;
    cardNativeIds[cardId] = `rule:${fingerprint}:${slot}`;
    cards.push({
      id: cardId,
      slug: cardId,
      name,
      category: 'other',
      stage: 'app',
      origin: 'user',
      hidden: true,
      ruleOnly: true,
      ...(policy.kind === 'card' ? { targetCardId: policy.cardId } : { nativeBuiltinPolicy: policy.id }),
      group: { type: 'select', candidates: [policy] },
      matchers: [matcher],
    });
    importedMatchers++;
  }
  if (!final) block(undefined, 'NATIVE_MISSING_FINAL', 'An explicit fallback policy is required.');

  const body: TemplateBody = {
    slots: [
      ...(needsSlot ? [{ id: SLOT_ID, name: 'Nodes', excludeInfo: false }] : []),
      ...Array.from(nodeSlots.values(), (id, index) => ({ id, name: `Outbound ${index + 1}`, excludeInfo: false })),
    ],
    cards: cards.map(({ id }) => ({ cardId: id, enabled: true })),
    manualCardOrder: true,
    importOrigin: {
      sourceKey: `native:${format}`,
      format,
      name: options?.name?.trim() || `Imported ${client} profile`,
    },
    ...(singboxResolveStrategy
      ? { general: { singboxResolveStrategy, ...(singboxResolveBeforeCardId ? { singboxResolveBeforeCardId } : {}) } }
      : {}),
    groupMode: 'select',
    final: final ?? FINAL,
    output: 'full',
    dns: { mode: 'custom' },
    modules: [],
    ruleOutput: { profiles: { [client]: 'url-rulesets' } },
  };
  if (!validateTemplateGraph(body, new Map(cards.map((card) => [card.id, card]))).ok) {
    block(undefined, 'NATIVE_POLICY_GRAPH', 'The profile has unresolved or cyclic policy references.');
  }
  return {
    name: options?.name?.trim() || `Imported ${client} profile`,
    baseKind: format,
    body,
    cards,
    cardNativeIds,
    report: {
      sourceFormat: format,
      importedCards: cards.length,
      importedRegionGroups: 0,
      importedMatchers,
      skippedCount: 'summary' in parsed ? parsed.summary.disabledRemoteCount : 0,
      unrecognizedCount: items.filter((item) => item.severity === 'block').length,
      native: {
        target: client,
        ruleCount: parsed.rules.length,
        remoteCount: parsed.rules.filter((rule) => rule.kind === 'remote').length,
      },
      items,
    },
  };
}
