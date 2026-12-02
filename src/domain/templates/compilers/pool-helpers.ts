import type { TemplateClientId } from '../../../shared/clients';
import type { NodeFilter } from '../../../shared/schemas/card';
import type { NodePool, NodeSlot } from '../../../shared/schemas/template';
import { filterNodes } from '../../nodes/filter';
import { detectRegexDialectIssues } from '../../nodes/regex';
import { getRegionDefinition } from '../../nodes/regions';
import type { CompatibilityItem, CompiledNodeSlotBinding, CompileTemplateInput } from './types';
import type { PlannedProvider } from '../planner';

/** Normalizes optional `slotBindings` input (Map or plain Record) into a Map. */
export function toSlotBindingMap(
  bindings?: CompileTemplateInput['slotBindings'],
): Map<string, CompiledNodeSlotBinding> {
  if (!bindings) return new Map();
  if (bindings instanceof Map) return new Map(bindings);
  return new Map(Object.entries(bindings));
}

/** Converts a non-stability `NodePool` into the equivalent `NodeFilter` (or `undefined` for all nodes). */
export function poolToNodeFilter(pool: NodePool): NodeFilter | undefined {
  if (pool.kind === 'stability') {
    return undefined;
  }
  const hasRegion = pool.kind === 'region' && Boolean(pool.region);
  const hasInclude = Boolean(pool.include?.trim());
  const hasExclude = Boolean(pool.exclude?.trim());
  if (!hasRegion && !hasInclude && !hasExclude) {
    return undefined;
  }
  return {
    ...(hasRegion && pool.region ? { regions: [pool.region] } : {}),
    ...(hasInclude && pool.include ? { include: pool.include } : {}),
    ...(hasExclude && pool.exclude ? { exclude: pool.exclude } : {}),
  };
}

/** Builds structured compatibility report location metadata for a `NodePool`. */
export function poolCompatibilityLocation(
  pool: NodePool,
  hasExplicitPools: boolean,
  extra?: { cardId?: string; slotId?: string },
): CompatibilityItem['location'] {
  if (pool.kind === 'region') {
    return {
      ...extra,
      regionGroupId: pool.id,
      ...(hasExplicitPools ? { poolId: pool.id } : {}),
    };
  }
  return {
    ...extra,
    poolId: pool.id,
  };
}

/** Checks whether a user-supplied regex is invalid or structurally incapable of matching nodes. */
export function isRegexObviouslyUnmatchable(pattern: string, client: TemplateClientId): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  const issues = detectRegexDialectIssues(trimmed, client);
  if (issues.some((issue) => issue.code === 'INVALID_REGEX')) {
    return true;
  }
  const stripped = trimmed.replace(/^\(\?[imsx-]+\)/, '');
  if (
    stripped === '(?!)' ||
    stripped === '(?!.*)' ||
    stripped === '(?!.)' ||
    stripped === '^$' ||
    stripped === 'a^' ||
    stripped === '$a' ||
    /^\(\?![^)]*\)$/.test(stripped)
  ) {
    return true;
  }
  return false;
}

/** Extracts known node names from Class-B slot bindings (`inline` / `snapshot`). */
export function extractSlotKnownNodeNames(
  slot: NodeSlot,
  binding: CompiledNodeSlotBinding | undefined,
): { known: boolean; names: string[] } {
  if (!binding || binding.kind === 'http' || binding.kind === 'file') {
    return { known: false, names: [] };
  }
  const rawNames =
    binding.kind === 'inline' ? binding.proxies.map((proxy) => proxy.name) : binding.nodes.map((node) => node.name);
  return {
    known: true,
    names: filterNodes(rawNames, undefined, { excludeInfo: slot.excludeInfo !== false }),
  };
}

export type PoolEmptyProtectionResult = {
  fallbackToAll: boolean;
  reason?: 'unmatchable-regex' | 'empty-known-nodes';
  message?: string;
};

/**
 * Implements §3.3 empty-pool protection during compilation:
 * - Always checks obviously invalid/unmatchable regexes & unknown region codes
 * - When targeted slots are Class-B (`snapshot`/`inline` with known nodes), degrades to
 *   all-nodes reference if 0 nodes match
 * - Does NOT judge Class-A (`http`/`file`/unbound) provider subscriptions by node count
 */
export function evaluatePoolEmptyProtection(options: {
  pool: NodePool;
  client: TemplateClientId;
  slots: readonly NodeSlot[];
  slotById: ReadonlyMap<string, NodeSlot>;
  slotBindings: ReadonlyMap<string, CompiledNodeSlotBinding>;
  allowEmptyNodeFallback?: boolean;
}): PoolEmptyProtectionResult {
  const { pool, client, slots, slotById, slotBindings } = options;
  if (pool.kind === 'stability') {
    return { fallbackToAll: false };
  }

  if (pool.kind === 'region' && (!pool.region || !getRegionDefinition(pool.region))) {
    return {
      fallbackToAll: true,
      reason: 'unmatchable-regex',
      message: `节点池「${pool.name}」地区代码 ${pool.region ?? '(空)'} 未知，已退化为引用全部节点。`,
    };
  }

  if (
    (pool.include && isRegexObviouslyUnmatchable(pool.include, client)) ||
    (pool.exclude && isRegexObviouslyUnmatchable(pool.exclude, client))
  ) {
    return {
      fallbackToAll: true,
      reason: 'unmatchable-regex',
      message: `节点池「${pool.name}」的正则条件无效或明显无法匹配任何节点，已退化为引用全部节点。`,
    };
  }

  if (options.allowEmptyNodeFallback === false) {
    return { fallbackToAll: false };
  }

  const targetSlotIds = pool.sources === 'all' ? slots.map((slot) => slot.id) : pool.sources;
  if (targetSlotIds.length === 0) {
    return { fallbackToAll: false };
  }

  let hasAnyClassASlot = false;
  let hasAnyKnownClassBSlot = false;
  const knownTargetNodeNames: string[] = [];

  for (const slotId of targetSlotIds) {
    const slot = slotById.get(slotId);
    if (!slot) continue;
    const binding = slotBindings.get(slotId);
    const extracted = extractSlotKnownNodeNames(slot, binding);
    if (!extracted.known) {
      hasAnyClassASlot = true;
    } else {
      hasAnyKnownClassBSlot = true;
      knownTargetNodeNames.push(...extracted.names);
    }
  }

  // Class-A provider slots cannot pre-determine node lists; skip node-count judgment.
  if (hasAnyClassASlot || !hasAnyKnownClassBSlot) {
    return { fallbackToAll: false };
  }

  // If the targeted slot(s) have known nodes (> 0) and filtering produces 0 nodes, degrade to all nodes.
  if (knownTargetNodeNames.length > 0) {
    const nodeFilter = poolToNodeFilter(pool);
    if (nodeFilter) {
      const matched = filterNodes(knownTargetNodeNames, nodeFilter, { excludeInfo: false });
      if (matched.length === 0) {
        return {
          fallbackToAll: true,
          reason: 'empty-known-nodes',
          message: `节点池「${pool.name}」在当前节点下匹配 0 个节点，已退化为引用全部节点。`,
        };
      }
    }
  }

  return { fallbackToAll: false };
}

/** Resolves ordered member group names/tags for a `stability` pool. */
export function resolveStabilityPoolMembers(
  pool: NodePool,
  poolGroupNameById: ReadonlyMap<string, string>,
  items: CompatibilityItem[],
  hasExplicitPools: boolean,
): string[] {
  const members: string[] = [];
  for (const memberId of pool.members ?? []) {
    if (memberId === pool.id) {
      items.push({
        code: 'MISSING_POOL_REFERENCE',
        severity: 'warning',
        message: `稳定性节点池「${pool.name}」存在自引用 ${memberId}，已忽略。`,
        location: poolCompatibilityLocation(pool, hasExplicitPools),
      });
      continue;
    }
    const targetName = poolGroupNameById.get(memberId);
    if (!targetName) {
      items.push({
        code: 'MISSING_POOL_REFERENCE',
        severity: 'warning',
        message: `稳定性节点池「${pool.name}」引用的节点池 ${memberId} 不存在，已忽略。`,
        location: poolCompatibilityLocation(pool, hasExplicitPools),
      });
      continue;
    }
    if (!members.includes(targetName)) {
      members.push(targetName);
    }
  }
  return members;
}

export type InlinePayloadConversionResult =
  { kind: 'ignore' } | { kind: 'rule'; line: string } | { kind: 'unsupported'; rawType: string; value: string };

/**
 * Emits priority-inlined local rules (or explicit unavailability/unsupported-rule diagnostics)
 * for local-first clients such as Loon and Quantumult X.
 */
export function emitPriorityInlinedProviderRules(params: {
  clientLabel: string;
  cardId: string;
  policyName: string;
  provider: PlannedProvider;
  payload: readonly string[] | undefined;
  remoteUrl: string | undefined;
  placeholderPrefix: string;
  sanitizeUrl: (url: string) => string;
  convertLine: (rawLine: string) => InlinePayloadConversionResult;
  outLines: string[];
  items: CompatibilityItem[];
  legacyCompat: boolean;
  experimentalFullConfig: boolean;
  hasRulesetContext: boolean;
  missingRulesetIds?: ReadonlySet<string>;
  deniedRulesetIds?: ReadonlySet<string>;
  deniedGeositeNames?: ReadonlySet<string>;
  deniedRemoteUrls?: ReadonlySet<string>;
}): number {
  const {
    clientLabel,
    cardId,
    policyName,
    provider,
    payload,
    remoteUrl,
    placeholderPrefix,
    sanitizeUrl,
    convertLine,
    outLines,
    items,
    legacyCompat,
    experimentalFullConfig,
    hasRulesetContext,
    missingRulesetIds,
    deniedRulesetIds,
    deniedGeositeNames,
    deniedRemoteUrls,
  } = params;

  if (payload && payload.length > 0) {
    let rawRuleCount = 0;
    let emittedCount = 0;
    let skippedCount = 0;
    const startIdx = outLines.length;
    outLines.push(`# Inlined for priority: ${provider.id} -> ${policyName}`);

    for (const rawLine of payload) {
      const converted = convertLine(rawLine);
      if (converted.kind === 'ignore') continue;
      rawRuleCount += 1;
      if (converted.kind === 'rule') {
        outLines.push(converted.line);
        emittedCount += 1;
      } else {
        skippedCount += 1;
        items.push({
          code: 'UNSUPPORTED_RULE_TYPE',
          severity: 'warning',
          message: `${clientLabel} 不支持内联规则集 ${provider.id} 中的规则类型 ${converted.rawType}（值：${converted.value}），已跳过该条规则。`,
          location: { cardId, providerId: provider.id },
        });
      }
    }

    if (rawRuleCount > 0 && emittedCount === 0) {
      outLines.splice(startIdx, 1, `# [Inlined Ruleset Skipped Unsupported Rules] ${provider.id} -> ${policyName}`);
    }
    return skippedCount;
  }

  const urlHint = remoteUrl ? sanitizeUrl(remoteUrl) : '未提供 URL';
  outLines.push(`# ${placeholderPrefix} ${provider.id} (${urlHint}) -> ${policyName}`);

  if (!legacyCompat) {
    if (provider.source.kind === 'ruleset') {
      if (deniedRulesetIds?.has(provider.source.ruleSetId)) {
        items.push({
          code: 'RULESET_ACCESS_DENIED',
          severity: 'error',
          message: `需优先内联的本地规则集 ${provider.source.ruleSetId} 未授权在当前发布访问模式下内联输出，无法生成有效优先规则。`,
          location: { cardId, providerId: provider.id },
        });
        return 0;
      }
      if (missingRulesetIds?.has(provider.source.ruleSetId) || hasRulesetContext) {
        const isMissingSource = Boolean(missingRulesetIds?.has(provider.source.ruleSetId));
        items.push({
          code: isMissingSource ? 'MISSING_RULESET_SOURCE' : 'INLINE_PAYLOAD_UNAVAILABLE',
          severity: 'error',
          message: isMissingSource
            ? `需优先内联的本地规则集 ${provider.source.ruleSetId} 不存在或已停用，无法生成有效优先规则。`
            : `需优先内联的本地规则集 ${provider.source.ruleSetId} 当前没有可用的规则正文（规则列表为空或来源已停用）。`,
          location: { cardId, providerId: provider.id },
        });
        return 0;
      }
    } else if (provider.source.kind === 'geosite-hosted') {
      if (deniedGeositeNames?.has(provider.source.name.toLowerCase())) {
        items.push({
          code: 'RULESET_ACCESS_DENIED',
          severity: 'error',
          message: `需优先内联的 GeoSite 来源 ${provider.source.name} 关联规则集未授权在当前发布访问模式下内联输出。`,
          location: { cardId, providerId: provider.id },
        });
        return 0;
      }
      if (hasRulesetContext && experimentalFullConfig) {
        items.push({
          code: 'INLINE_PAYLOAD_UNAVAILABLE',
          severity: 'error',
          message: `需优先内联的 GeoSite 规则集 ${provider.source.name}（${provider.id}）缺少已缓存的可用规则正文，${clientLabel} 完整配置不会拉取注释中的地址，请先在规则库同步该 GeoSite 来源。`,
          location: { cardId, providerId: provider.id },
        });
        return 0;
      }
    } else if (provider.source.kind === 'remote' || provider.source.kind === 'catalog') {
      // Authorisation is keyed by the original upstream identity: rewriting the emitted URL to a
      // hosted translation / sibling endpoint must never let a deny-listed source through.
      const denialUrl = provider.originalUrl ?? provider.source.url;
      if (denialUrl && deniedRemoteUrls?.has(denialUrl)) {
        items.push({
          code: 'RULESET_ACCESS_DENIED',
          severity: 'error',
          message: `需优先内联的远程规则列表 ${provider.id}（${urlHint}）所属规则集未授权在当前发布访问模式下内联输出。`,
          location: { cardId, providerId: provider.id },
        });
        return 0;
      }
      if (hasRulesetContext && experimentalFullConfig) {
        items.push({
          code: 'INLINE_PAYLOAD_UNAVAILABLE',
          severity: 'error',
          message: `需优先内联的远程/目录规则列表 ${provider.id}（${urlHint}）缺少已缓存的可用规则正文，${clientLabel} 完整配置不会拉取注释中的地址，请先在规则库添加并同步该来源。`,
          location: { cardId, providerId: provider.id },
        });
        return 0;
      }
    }
  }

  if (!remoteUrl) {
    items.push({
      code: 'MISSING_RULESET_URL',
      severity: 'warning',
      message: `需内联的规则集 ${provider.id} 未提供内联规则内容或 baseUrl，已写入占位注释。`,
      location: { cardId, providerId: provider.id },
    });
  } else {
    items.push({
      code: 'INLINE_PAYLOAD_UNAVAILABLE',
      severity: 'warning',
      message: `需内联的规则集 ${provider.id} 暂无可用离线规则正文，已写入占位注释；在客户端拉取远程规则前不保证本地优先顺序。`,
      location: { cardId, providerId: provider.id },
    });
  }
  return 0;
}
