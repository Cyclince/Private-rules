import type {
  AppCard,
  BuiltinPolicyId,
  CatalogCategory,
  Condition,
  GroupHealthCheck,
  GroupType,
  InlineRule,
  Matcher,
  RemoteRuleBehavior,
  RemoteRuleFormat,
  Stage,
} from '../../../shared/schemas/card';
import type { TemplateClientId } from '../../../shared/clients';
// Runtime constants only: importing `schemas/rule` would pull zod into the browser bundle
// (the professional editor at /templates/pro uses the importer on the client).
import { RULE_TYPE_VALUES, type RuleType } from '../../../shared/schemas/rule-types';
import type { NodePool } from '../../../shared/schemas/template';
import {
  detectNodeRegions,
  detectRegexDialectIssues,
  findRegionByQuery,
  type RegexDialectWarning,
  type RegexDialectWarningCode,
} from '../../nodes';
import { resolvePoolIcon } from '../pools';
import { inferCardStage } from '../stages';
import type { ImportCompatibilityItem } from './types';

const RULE_TYPE_SET = new Set<string>(RULE_TYPE_VALUES);
const BUILTIN_POLICY_MAP = new Map<string, BuiltinPolicyId>([
  ['DIRECT', 'DIRECT'],
  ['REJECT', 'REJECT'],
  ['REJECT-DROP', 'REJECT-DROP'],
]);

const GROUP_TYPE_SET = new Set<GroupType>(['select', 'url-test', 'fallback', 'load-balance']);

/** Deterministic FNV-1a 32-bit hex digest for stable CJK/symbol IDs without randomness. */
export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Converts an arbitrary group/slot name into a deterministic, URL-safe slug. */
export function makeDeterministicSlug(rawName: string, prefix = 'group'): string {
  const ascii = rawName
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  if (ascii.length >= 2) {
    return ascii;
  }
  return `${prefix}-${fnv1aHex(rawName.trim())}`;
}

export function allocateUniqueId(baseSlug: string, used: Set<string>): string {
  let candidate = baseSlug;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${baseSlug}-${counter}`;
    counter += 1;
  }
  used.add(candidate);
  return candidate;
}

export function parseBuiltinPolicy(name: string): BuiltinPolicyId | null {
  return BUILTIN_POLICY_MAP.get(name.trim().toUpperCase()) ?? null;
}

export function parseGroupType(raw: string): GroupType | null {
  const normalized = raw.trim().toLowerCase() as GroupType;
  return GROUP_TYPE_SET.has(normalized) ? normalized : null;
}

export function inferRemoteFormatFromUrl(url: string): RemoteRuleFormat {
  const lower = url.toLowerCase();
  if (lower.endsWith('.mrs')) return 'mrs';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  return 'text';
}

export function inferRemoteBehaviorFromUrl(url: string): RemoteRuleBehavior {
  const lower = url.toLowerCase();
  if (/ipcidr|geoip|chinaip|ip\.list|ip\.yaml/.test(lower)) return 'ipcidr';
  if (/domain\.list|domain\.yaml|geosite/.test(lower)) return 'domain';
  return 'classical';
}

/**
 * Normalizes a rule type token (`IP-CIDR6` -> `IP-CIDR`) and validates it
 * against the 14 canonical rule types.
 */
export function normalizeRuleType(rawType: string): RuleType | null {
  const upper = rawType.trim().toUpperCase();
  const normalized = upper === 'IP-CIDR6' ? 'IP-CIDR' : upper;
  return RULE_TYPE_SET.has(normalized) ? (normalized as RuleType) : null;
}

export function parseInlineRuleParts(rawType: string, rawValue: string, noResolve: boolean): InlineRule | null {
  const type = normalizeRuleType(rawType);
  if (!type) return null;
  const value = rawValue.trim();
  if (!value) return null;
  return {
    type,
    value,
    ...(noResolve ? { options: { noResolve: true } } : {}),
  };
}

/** Splits a comma-separated expression respecting nested parentheses. */
export function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(input.slice(start).trim());
  return parts;
}

/** Parses a mihomo logical condition expression such as `(DOMAIN-SUFFIX,a.com)` or `(AND,((...),(...)))`. */
export function parseConditionExpr(expr: string): Condition | null {
  let trimmed = expr.trim();
  while (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    // Only unwrap if the outer parentheses match each other
    let depth = 0;
    let wrapsEntire = true;
    for (let i = 0; i < trimmed.length - 1; i += 1) {
      if (trimmed[i] === '(') depth += 1;
      else if (trimmed[i] === ')') depth -= 1;
      if (depth === 0) {
        wrapsEntire = false;
        break;
      }
    }
    if (!wrapsEntire) break;
    trimmed = trimmed.slice(1, -1).trim();
  }

  const parts = splitTopLevelCommas(trimmed);
  if (parts.length < 2) return null;
  const head = parts[0].toUpperCase();

  if (head === 'AND' || head === 'OR') {
    const bodyExpr = parts.slice(1).join(',').trim();
    const unwrapped = bodyExpr.startsWith('(') && bodyExpr.endsWith(')') ? bodyExpr.slice(1, -1) : bodyExpr;
    const subExprs = splitTopLevelCommas(unwrapped);
    const items: Condition[] = [];
    for (const sub of subExprs) {
      const parsed = parseConditionExpr(sub);
      if (!parsed) return null;
      items.push(parsed);
    }
    if (items.length === 0) return null;
    return { op: head === 'AND' ? 'and' : 'or', items };
  }

  if (head === 'NOT') {
    const bodyExpr = parts.slice(1).join(',').trim();
    const inner = parseConditionExpr(bodyExpr);
    if (!inner) return null;
    return { op: 'not', item: inner };
  }

  // Atomic rule: TYPE,VALUE[,no-resolve]
  const hasNoResolve = parts.slice(2).some((opt) => opt.toLowerCase() === 'no-resolve');
  const rule = parseInlineRuleParts(parts[0], parts[1], hasNoResolve);
  if (!rule) return null;
  return { op: 'rule', rule };
}

/**
 * Attempts to recognize a single built-in region ISO code for a node-filter-only
 * proxy group (design §10.5 & §10.11).
 */
export function detectSingleRegionForGroup(name: string, includeRegex?: string): string | null {
  const exact = findRegionByQuery(name);
  if (exact) return exact.code;

  const fromName = detectNodeRegions(name);
  if (fromName.length === 1) return fromName[0];
  if (fromName.length > 1) return null;

  if (includeRegex) {
    // Strip negative lookahead groups like `(?!.*(流量|到期))` before inspecting positive tokens
    const positiveOnly = includeRegex.replace(/\(\?![^)]*\)/g, ' ');
    const fromRegex = detectNodeRegions(positiveOnly);
    if (fromRegex.length === 1) return fromRegex[0];
  }
  return null;
}

/** Infers a `CatalogCategory` from group name and matchers for imported cards. */
export function inferCardCategory(name: string, matchers: readonly Matcher[]): CatalogCategory {
  const matcherHints = matchers
    .map((m) => {
      if (m.kind === 'geosite' || m.kind === 'geoip') return m.name;
      if (m.kind === 'remote') return m.url;
      if (m.kind === 'catalog') return m.entryId;
      return '';
    })
    .join(' ');
  const text = `${name} ${matcherHints}`.toLowerCase();

  if (/\b(openai|chatgpt|claude|anthropic|gemini|copilot|ai)\b|人工智能/.test(text)) return 'ai';
  if (
    /\b(youtube|netflix|disney|bilibili|spotify|tiktok|media|streaming|hbo|bahamut)\b|油管|奈飞|媒体|流媒体|哔哩/.test(
      text,
    )
  ) {
    return 'streaming';
  }
  if (/\b(telegram|twitter|discord|facebook|instagram|whatsapp|social)\b|电报|推特|社交/.test(text)) return 'social';
  if (/\b(steam|epic|game|gaming|playstation|xbox|nintendo|blizzard)\b|游戏/.test(text)) return 'gaming';
  if (/\b(adblock|adguard|banad|ads|privacy|hijacking|reject)\b|广告|拦截|隐私|净化/.test(text)) {
    return 'advertising';
  }
  if (/\b(china|cn|domestic|direct|lan|local|private)\b|国内|大陆|直连|局域网/.test(text)) return 'domestic';
  if (
    /\b(google|apple|microsoft|github|onedrive|gfw|proxy|auto|select|dns|tunnel)\b|谷歌|苹果|微软|代理|节点/.test(text)
  ) {
    return 'infrastructure';
  }
  return 'other';
}

/**
 * Infers the 7-layer stage for an imported card, prioritizing explicit domestic
 * geo matchers (`GEOSITE,cn` / `GEOIP,cn`) over generic "直连" group names.
 */
export function inferImportedCardStage(card: Pick<AppCard, 'slug' | 'name' | 'category' | 'matchers'>): Stage {
  if (
    card.matchers.length > 0 &&
    card.matchers.every(
      (m) => (m.kind === 'geosite' || m.kind === 'geoip') && /^(cn|china|geolocation-cn)$/i.test(m.name),
    )
  ) {
    return 'domestic';
  }
  return inferCardStage(card).stage;
}

const EMOJI_BASE_PATTERN =
  '(?:[\\u{1F1E6}-\\u{1F1FF}]{2}|[\\u{1F1E6}-\\u{1F1FF}]|[0-9#*]\\uFE0F?\\u20E3|[\\u{1F300}-\\u{1FAFF}]|[\\u2600-\\u27BF]|[\\u2300-\\u23FF]|[\\u2B00-\\u2BFF]|[\\u2194-\\u21AA]|[\\u25AA-\\u25FE]|\\u24C2|\\u2139|\\u3030|\\u303D|\\u3297|\\u3299|𝕏)';
const EMOJI_MODIFIER_PATTERN = '(?:\\uFE0F|[\\u{1F3FB}-\\u{1F3FF}])*';
const LEADING_EMOJI_SPLIT_RE = new RegExp(
  `^(${EMOJI_BASE_PATTERN}${EMOJI_MODIFIER_PATTERN}(?:\\u200D${EMOJI_BASE_PATTERN}${EMOJI_MODIFIER_PATTERN})*)\\s*(.*)$`,
  'u',
);

/**
 * Splits a leading emoji sequence (flags, regional indicators, variation selectors,
 * ZWJ sequences, common symbols) from a group name when non-empty text remains.
 */
export function splitLeadingEmoji(rawName: string): { cleanName: string; rawEmoji?: string } {
  const trimmed = rawName.trim();
  if (!trimmed) {
    return { cleanName: trimmed };
  }
  const match = LEADING_EMOJI_SPLIT_RE.exec(trimmed);
  if (!match) {
    return { cleanName: trimmed };
  }
  const rawEmoji = match[1];
  const rest = match[2].trim();
  if (!rest) {
    return { cleanName: trimmed };
  }
  return { cleanName: rest, rawEmoji };
}

const INCOMPATIBLE_REGION_REGEX_CODES = new Set<RegexDialectWarningCode>([
  'LOOKBEHIND_UNSUPPORTED',
  'LOOKAHEAD_UNSUPPORTED',
  'INVALID_REGEX',
]);

const REGION_REGEX_CHECK_CLIENTS: readonly TemplateClientId[] = ['quantumult-x', 'shadowrocket', 'mihomo', 'sing-box'];

/**
 * Checks a region node-filter regex across target client dialects for
 * lookaround or syntax incompatibilities that break RE2/non-lookbehind clients.
 */
export function findIncompatibleRegionRegexIssues(pattern: string): RegexDialectWarning[] {
  const issues: RegexDialectWarning[] = [];
  const seenCodes = new Set<string>();
  for (const client of REGION_REGEX_CHECK_CLIENTS) {
    for (const issue of detectRegexDialectIssues(pattern, client)) {
      if (INCOMPATIBLE_REGION_REGEX_CODES.has(issue.code) && !seenCodes.has(issue.code)) {
        seenCodes.add(issue.code);
        issues.push(issue);
      }
    }
  }
  return issues;
}

/**
 * Builds a standard beta.4 region `NodePool`, omitting cross-client incompatible
 * regexes (e.g. PCRE lookbehind) so compilers fall back to the safe built-in dictionary.
 */
export function createRegionPoolFromImport(params: {
  id: string;
  rawName: string;
  regionCode: string;
  type: GroupType;
  slotId: string;
  includeFilter?: string;
  excludeFilter?: string;
  test?: GroupHealthCheck;
  source: string;
  items: ImportCompatibilityItem[];
}): NodePool {
  const { cleanName, rawEmoji } = splitLeadingEmoji(params.rawName);
  let normalizedToBuiltin = false;
  let safeInclude: string | undefined;
  let safeExclude: string | undefined;

  if (params.includeFilter) {
    const includeIssues = findIncompatibleRegionRegexIssues(params.includeFilter);
    if (includeIssues.length > 0) {
      normalizedToBuiltin = true;
      params.items.push({
        severity: 'info',
        code: 'REGION_REGEX_NORMALIZED_TO_BUILTIN',
        source: params.source,
        raw: params.includeFilter,
        message: `地区节点池「${cleanName}」(${params.regionCode}) 的源正则包含跨端不兼容语法（${includeIssues.map((i) => i.code).join(', ')}），已改用内置跨引擎安全地区正则。`,
      });
    } else {
      safeInclude = params.includeFilter;
    }
  }

  if (params.excludeFilter) {
    const excludeIssues = findIncompatibleRegionRegexIssues(params.excludeFilter);
    if (excludeIssues.length > 0) {
      if (!normalizedToBuiltin) {
        params.items.push({
          severity: 'info',
          code: 'REGION_REGEX_NORMALIZED_TO_BUILTIN',
          source: params.source,
          raw: params.excludeFilter,
          message: `地区节点池「${cleanName}」(${params.regionCode}) 的排除正则包含跨端不兼容语法（${excludeIssues.map((i) => i.code).join(', ')}），已省略该排除正则。`,
        });
      }
    } else {
      safeExclude = params.excludeFilter;
    }
  }

  const icon =
    rawEmoji ??
    resolvePoolIcon({
      name: cleanName,
      region: params.regionCode,
      type: params.type,
      kind: 'region',
    });

  return {
    id: params.id,
    name: cleanName,
    icon,
    sources: [params.slotId],
    ...(safeInclude ? { include: safeInclude } : {}),
    ...(safeExclude ? { exclude: safeExclude } : {}),
    region: params.regionCode,
    kind: 'region',
    type: params.type,
    ...(params.test ? { test: params.test } : {}),
    hidden: true,
  };
}

/**
 * Returns `true` when at least half (and at least one) of the declared strategy
 * groups carry a `rawEmoji` prefix, initializing `body.emojiPrefix`.
 */
export function shouldEnableEmojiPrefix(declaredCards: readonly Pick<AppCard, 'rawEmoji'>[]): boolean {
  if (declaredCards.length === 0) return false;
  let emojiCount = 0;
  for (const card of declaredCards) {
    if (card.rawEmoji) emojiCount += 1;
  }
  return emojiCount > 0 && emojiCount * 2 >= declaredCards.length;
}
