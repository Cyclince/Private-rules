import { parseDocument } from 'yaml';
import type { TemplateClientId } from '../../shared/clients';
import type { Condition, InlineRule, RemoteRuleBehavior } from '../../shared/schemas/card';
import type { RuleType } from '../../shared/schemas/rule-types';
import { parseCidrRange } from '../rules/conflicts';
import { CLIENT_CAPABILITIES } from '../templates/capabilities';

/** Hard input cap (design §9: 5 MB), measured in UTF-8 bytes. */
export const MAX_REMOTE_RULESET_CONTENT_BYTES = 5 * 1024 * 1024;
/**
 * @deprecated Use {@link MAX_REMOTE_RULESET_CONTENT_BYTES}. Kept as an alias for callers that
 * imported the old name; the value is now a byte cap, not a UTF-16 code-unit cap.
 */
export const MAX_REMOTE_RULESET_CONTENT_LENGTH = MAX_REMOTE_RULESET_CONTENT_BYTES;

const MAX_RULESET_ENTRIES = 100_000;
const MAX_RULE_LINE_LENGTH = 8_192;
const MAX_LOGICAL_DEPTH = 10;
const MAX_RAW_PAREN_DEPTH = 64;
const MAX_YAML_ALIAS_COUNT = 50;

const DOMAIN_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,}$/i;
const IP_LIKE_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,3})?$/;
const PORT_PATTERN = /^(\d{1,5})(?:-(\d{1,5}))?$/;
const FREE_FORM_VALUE_TYPES = new Set<RuleType>(['DOMAIN-REGEX', 'URL-REGEX', 'USER-AGENT', 'PROCESS-NAME']);
const REGEX_FREE_FORM_TYPES = new Set<RuleType>(['DOMAIN-REGEX', 'URL-REGEX']);
const DOMAIN_BEHAVIOR_TYPES = new Set<RuleType>(['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-REGEX']);
const IPCIDR_BEHAVIOR_TYPES = new Set<RuleType>(['IP-CIDR']);

const INPUT_TYPE_ALIASES: Readonly<Record<string, RuleType | 'terminal' | 'ruleset'>> = {
  DOMAIN: 'DOMAIN',
  'DOMAIN-SUFFIX': 'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD': 'DOMAIN-KEYWORD',
  'DOMAIN-REGEX': 'DOMAIN-REGEX',
  'IP-CIDR': 'IP-CIDR',
  'IP-CIDR6': 'IP-CIDR',
  'IP6-CIDR': 'IP-CIDR',
  'SRC-IP-CIDR': 'SRC-IP-CIDR',
  'SRC-IP': 'SRC-IP-CIDR',
  'IP-ASN': 'IP-ASN',
  'DST-PORT': 'DST-PORT',
  'DEST-PORT': 'DST-PORT',
  'SRC-PORT': 'SRC-PORT',
  GEOSITE: 'GEOSITE',
  GEOIP: 'GEOIP',
  'PROCESS-NAME': 'PROCESS-NAME',
  'USER-AGENT': 'USER-AGENT',
  'URL-REGEX': 'URL-REGEX',
  NETWORK: 'NETWORK',
  PROTOCOL: 'NETWORK',
  HOST: 'DOMAIN',
  'HOST-SUFFIX': 'DOMAIN-SUFFIX',
  'HOST-KEYWORD': 'DOMAIN-KEYWORD',
  MATCH: 'terminal',
  FINAL: 'terminal',
  'RULE-SET': 'ruleset',
  'SUB-RULE': 'ruleset',
  'DOMAIN-SET': 'ruleset',
};

export function normalizeRemoteRulesetRuleType(type: string): RuleType | undefined {
  const key = type.toUpperCase();
  const normalized = Object.hasOwn(INPUT_TYPE_ALIASES, key) ? INPUT_TYPE_ALIASES[key] : undefined;
  return normalized === 'terminal' || normalized === 'ruleset' ? undefined : normalized;
}

export type RemoteRulesetSourceFormat = 'yaml' | 'text';
export type RemoteRulesetOutputFormat = 'yaml' | 'text' | 'json';
/**
 * How the caller must declare the output when wiring it into a provider:
 * - `classical`: typed payload lines (`DOMAIN,...`, `IP-CIDR,...`) in a mihomo/Stash YAML.
 * - `native`: the target's own ruleset language (Surge/Loon/Shadowrocket/QX text, sing-box JSON).
 */
export type RemoteRulesetOutputBehavior = RemoteRuleBehavior | 'native';

export type TranslateRemoteRulesetInput = {
  rawContent: string;
  sourceFormat: RemoteRulesetSourceFormat;
  sourceBehavior: RemoteRuleBehavior;
  targetClient: TemplateClientId;
  /** Quantumult X only: policy written before `no-resolve`. Never carried over from the source. */
  policyName?: string;
};

export type RemoteRulesetDiagnostic = {
  /** Stable machine-readable code; callers should not parse `message`. */
  code: string;
  message: string;
  /** 1-based source line, or payload index for YAML. */
  line?: number;
  /** Rule type when the diagnostic came from a single rule. */
  type?: string;
};

export type RemoteRulesetDroppedType = {
  type: string;
  count: number;
};

export type TranslateRemoteRulesetResult = {
  /**
   * `ok`: every parsed source entry was kept.
   * `partial`: some entries were translated and some were explicitly dropped.
   * `error`: nothing usable could be produced (invalid input, empty input, or all rules dropped).
   */
  status: 'ok' | 'partial' | 'error';
  /** Present for `error`; stable code for callers. */
  errorCode?: string;
  content: string;
  contentType: string;
  outputFormat: RemoteRulesetOutputFormat;
  outputBehavior: RemoteRulesetOutputBehavior;
  keptCount: number;
  droppedCount: number;
  /** Unique dropped rule type names, sorted for stable output. */
  droppedTypes: string[];
  /** Per-type drop counts; `droppedTypes` is the unique-name view of this list. */
  droppedTypeCounts: RemoteRulesetDroppedType[];
  /** Number of non-comment source entries seen (kept + dropped). */
  parsedCount: number;
  /** True only when the source was parsed and no entry was dropped. */
  complete: boolean;
  diagnostics: RemoteRulesetDiagnostic[];
};

type NormalizedRule = {
  type: RuleType;
  value: string;
  noResolve: boolean;
};

type ParsedEntry =
  { kind: 'rule'; rule: NormalizedRule; line: number } | { kind: 'logical'; condition: Condition; line: number };

type DroppedSource = {
  type: string;
  code: string;
  message: string;
  line: number;
};

type ParsedSource = {
  entries: ParsedEntry[];
  dropped: DroppedSource[];
  strippedPolicyCount: number;
};

type ParseFailure = {
  ok: false;
  code: string;
  message: string;
  line?: number;
};

type ParseSuccess = ParseFailure | { ok: true; parsed: ParsedSource };

type LineSuccess = { ok: true; entry: ParsedEntry; strippedPolicy: boolean } | { ok: false; drop: DroppedSource };

type AtomicSuccess = { ok: true; rule: NormalizedRule } | { ok: false; code: string; message: string };

type MappingFailure = { ok: false; code: string; message: string };

type TextMapping = { ok: true; text: string } | MappingFailure;

type TextParts = { ok: true; type: string; value: string; noResolve: boolean } | MappingFailure;

type SingboxMapping = { ok: true; value: Record<string, unknown> } | MappingFailure;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function outputFormatFor(client: TemplateClientId): RemoteRulesetOutputFormat {
  if (client === 'mihomo' || client === 'stash') return 'yaml';
  if (client === 'sing-box') return 'json';
  return 'text';
}

function outputBehaviorFor(client: TemplateClientId): RemoteRulesetOutputBehavior {
  return client === 'mihomo' || client === 'stash' ? 'classical' : 'native';
}

function contentTypeFor(format: RemoteRulesetOutputFormat): string {
  if (format === 'yaml') return 'text/yaml; charset=utf-8';
  if (format === 'json') return 'application/json; charset=utf-8';
  return 'text/plain; charset=utf-8';
}

function isTemplateClientId(value: unknown): value is TemplateClientId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CLIENT_CAPABILITIES, value);
}

function hasClientCapability(client: TemplateClientId) {
  return Object.prototype.hasOwnProperty.call(CLIENT_CAPABILITIES, client);
}

function targetLabel(client: TemplateClientId): string {
  return client;
}

function sortedDroppedTypes(dropped: ReadonlyMap<string, number>): RemoteRulesetDroppedType[] {
  return [...dropped.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((left, right) => left.type.localeCompare(right.type));
}

function sortedDroppedTypeNames(dropped: ReadonlyMap<string, number>): string[] {
  return [...dropped.keys()].sort((left, right) => left.localeCompare(right));
}

function droppedCountOf(dropped: ReadonlyMap<string, number>): number {
  let total = 0;
  for (const count of dropped.values()) total += count;
  return total;
}

function buildResult(args: {
  target: TemplateClientId;
  status: 'ok' | 'partial' | 'error';
  errorCode?: string;
  content: string;
  keptCount: number;
  parsedCount: number;
  dropped: ReadonlyMap<string, number>;
  diagnostics: RemoteRulesetDiagnostic[];
}): TranslateRemoteRulesetResult {
  const format = outputFormatFor(args.target);
  return {
    status: args.status,
    ...(args.errorCode ? { errorCode: args.errorCode } : {}),
    content: args.content,
    contentType: contentTypeFor(format),
    outputFormat: format,
    outputBehavior: outputBehaviorFor(args.target),
    keptCount: args.keptCount,
    droppedCount: droppedCountOf(args.dropped),
    droppedTypes: sortedDroppedTypeNames(args.dropped),
    droppedTypeCounts: sortedDroppedTypes(args.dropped),
    parsedCount: args.parsedCount,
    complete: args.status === 'ok',
    diagnostics: args.diagnostics,
  };
}

function errorResult(
  target: TemplateClientId | undefined,
  code: string,
  message: string,
  extra: {
    line?: number;
    diagnostics?: RemoteRulesetDiagnostic[];
    dropped?: ReadonlyMap<string, number>;
    parsedCount?: number;
  } = {},
): TranslateRemoteRulesetResult {
  const diagnostics = [...(extra.diagnostics ?? [])];
  diagnostics.push({ code, message, ...(extra.line === undefined ? {} : { line: extra.line }) });
  const dropped = extra.dropped ?? new Map<string, number>();
  if (target && isTemplateClientId(target) && hasClientCapability(target)) {
    return buildResult({
      target,
      status: 'error',
      errorCode: code,
      content: '',
      keptCount: 0,
      parsedCount: extra.parsedCount ?? 0,
      dropped,
      diagnostics,
    });
  }
  return {
    status: 'error',
    errorCode: code,
    content: '',
    contentType: 'text/plain; charset=utf-8',
    outputFormat: 'text',
    outputBehavior: 'native',
    keptCount: 0,
    droppedCount: droppedCountOf(dropped),
    droppedTypes: sortedDroppedTypeNames(dropped),
    droppedTypeCounts: sortedDroppedTypes(dropped),
    parsedCount: extra.parsedCount ?? 0,
    complete: false,
    diagnostics,
  };
}

function lineTypeLabel(line: string): string {
  const head = line.split(',')[0]?.trim().toUpperCase() ?? '';
  return /^[A-Z0-9_-]{1,40}$/.test(head) ? head : 'UNKNOWN';
}

function stripWildcardPrefix(value: string): string {
  return value.replace(/^(?:\+\.|\*\.|\.)/, '');
}

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Builds an anchored, escaped regex for a wildcard domain whose scope cannot be expressed by
 * `DOMAIN-SUFFIX` (which matches the root domain as well as every subdomain).
 */
function wildcardDomainRegex(base: string, scope: 'one-label' | 'any-subdomain'): string {
  const literal = escapeRegexLiteral(base);
  if (scope === 'one-label') return `^[^.]+\\.${literal}$`;
  return `^(?:[^.]+\\.)+${literal}$`;
}

function behaviorMismatchDrop(type: string, sourceBehavior: RemoteRuleBehavior, lineNumber: number): LineSuccess {
  return {
    ok: false,
    drop: {
      type,
      code: 'behavior-mismatch',
      message: `源声明为 ${sourceBehavior} 行为，不能接纳 ${type} 规则。`,
      line: lineNumber,
    },
  };
}

function typeMismatchesBehavior(type: RuleType, sourceBehavior: RemoteRuleBehavior): boolean {
  if (sourceBehavior === 'classical') return false;
  if (sourceBehavior === 'domain') return !DOMAIN_BEHAVIOR_TYPES.has(type);
  return !IPCIDR_BEHAVIOR_TYPES.has(type);
}

function looksLikeBareIp(value: string): boolean {
  return IP_LIKE_PATTERN.test(value) || value.includes(':');
}

function normalizeDomain(value: string): string | null {
  const candidate = value.trim().replace(/\.$/, '').toLowerCase();
  if (!candidate || /[*?]/.test(candidate)) return null;
  if (!DOMAIN_PATTERN.test(candidate)) return null;
  return candidate;
}

function normalizeCidr(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (trimmed.split('/').length > 2) return null;
  if (trimmed.includes('/')) {
    return parseCidrRange(trimmed) ? trimmed : null;
  }
  const suffix = trimmed.includes(':') ? '/128' : '/32';
  const candidate = `${trimmed}${suffix}`;
  return parseCidrRange(candidate) ? candidate : null;
}

function normalizePort(value: string): string | null {
  const match = PORT_PATTERN.exec(value.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2] ?? match[1]);
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
  if (start < 1 || end > 65535 || start > end) return null;
  return start === end ? `${start}` : `${start}-${end}`;
}

function isNoResolveToken(value: string): boolean {
  return value.toLowerCase() === 'no-resolve';
}

function looksLikeRegexFragment(value: string): boolean {
  // A `.` alone is common in policy names (`Auto.Select`), so only stronger regex markers make
  // the trailing field look like part of the value.
  return /[\\^$*+?()[\]{}|]/.test(value);
}

/**
 * Malformations rejected by every regex engine we target. Kept intentionally small so the guard
 * never rejects engine-specific but valid syntax (lookbehind, inline flags, etc.).
 */
type RegexSyntaxIssue =
  | 'unclosed-character-class'
  | 'unclosed-group'
  | 'unmatched-group-close'
  | 'dangling-escape'
  | 'quantifier-without-target';

const REGEX_SYNTAX_MESSAGES: Readonly<Record<RegexSyntaxIssue, string>> = {
  'unclosed-character-class': '正则表达式的字符类未闭合，已丢弃。',
  'unclosed-group': '正则表达式的分组括号未闭合，已丢弃。',
  'unmatched-group-close': '正则表达式存在多余的右括号，已丢弃。',
  'dangling-escape': '正则表达式以未完成的转义结尾，已丢弃。',
  'quantifier-without-target': '正则表达式存在缺少目标的量词，已丢弃。',
};

function isAsciiDigit(char: string | undefined): boolean {
  return char !== undefined && char >= '0' && char <= '9';
}

/** Returns the index after a `{m}` / `{m,}` / `{m,n}` quantifier, or `-1` when `{` is literal. */
function quantifierEnd(pattern: string, start: number): number {
  let cursor = start + 1;
  const digitsStart = cursor;
  while (isAsciiDigit(pattern[cursor])) cursor += 1;
  if (cursor === digitsStart) return -1;
  if (pattern[cursor] === ',') {
    cursor += 1;
    while (isAsciiDigit(pattern[cursor])) cursor += 1;
  }
  return pattern[cursor] === '}' ? cursor + 1 : -1;
}

/**
 * Conservative structural check for *obviously* malformed patterns.
 *
 * It only reports shapes rejected across the supported engines (an unterminated character class or
 * group, a stray `)`, a trailing escape, or a quantifier with no target). It does not compile the
 * pattern: mihomo domain rules use regexp2 (.NET-style syntax), so valid constructs such as
 * lookbehind and inline flags must not be rejected just because the JS engine disagrees. This is
 * therefore not a full regexp2/ICU/RE2 validator; constructs it cannot classify (for example
 * `\Q...\E` quoting or `(?#...)` comments) are left to the target engine.
 */
function findRegexSyntaxIssue(pattern: string): RegexSyntaxIssue | null {
  let inClass = false;
  let parenDepth = 0;
  let canQuantify = false;
  let lastWasQuantifier = false;
  let escaped = false;
  let groupOpenJustSeen = false;

  const markAtom = (): void => {
    canQuantify = true;
    lastWasQuantifier = false;
    groupOpenJustSeen = false;
  };

  const markQuantifier = (): void => {
    canQuantify = false;
    lastWasQuantifier = true;
    groupOpenJustSeen = false;
  };

  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];

    if (escaped) {
      escaped = false;
      if (!inClass) markAtom();
      continue;
    }
    if (char === '\\') {
      if (index === pattern.length - 1) return 'dangling-escape';
      escaped = true;
      groupOpenJustSeen = false;
      continue;
    }
    if (inClass) {
      if (char === ']') {
        inClass = false;
        markAtom();
      }
      continue;
    }
    if (char === '[') {
      inClass = true;
      canQuantify = false;
      lastWasQuantifier = false;
      groupOpenJustSeen = false;
      continue;
    }
    if (char === '(') {
      parenDepth += 1;
      canQuantify = false;
      lastWasQuantifier = false;
      groupOpenJustSeen = true;
      continue;
    }
    if (char === ')') {
      if (parenDepth === 0) return 'unmatched-group-close';
      parenDepth -= 1;
      markAtom();
      continue;
    }
    if (char === '|') {
      canQuantify = false;
      lastWasQuantifier = false;
      groupOpenJustSeen = false;
      continue;
    }
    if (char === '*' || char === '+') {
      if (!canQuantify) return 'quantifier-without-target';
      markQuantifier();
      continue;
    }
    if (char === '?') {
      // `?` right after `(` opens group syntax (`(?:`, `(?i)`, `(?<=`, `(?<name>`), not a quantifier.
      if (groupOpenJustSeen || lastWasQuantifier) {
        canQuantify = false;
        lastWasQuantifier = false;
        groupOpenJustSeen = false;
        continue;
      }
      if (!canQuantify) return 'quantifier-without-target';
      markQuantifier();
      continue;
    }
    if (char === '{') {
      const end = quantifierEnd(pattern, index);
      if (end !== -1) {
        if (!canQuantify) return 'quantifier-without-target';
        index = end - 1;
        markQuantifier();
        continue;
      }
      markAtom();
      continue;
    }
    markAtom();
  }

  if (inClass) return 'unclosed-character-class';
  if (parenDepth > 0) return 'unclosed-group';
  return null;
}

type FreeFormValue = {
  value: string;
  noResolve: boolean;
  strippedPolicy: boolean;
  drop?: { code: string; message: string };
};

/**
 * Splits a free-form value (`DOMAIN-REGEX`, `URL-REGEX`, `USER-AGENT`, `PROCESS-NAME`) from its
 * source policy and options. The source policy is the last top-level field, regardless of its
 * name. For regex types, if the last field itself looks like a regex fragment, it cannot be
 * distinguished from a policy and the rule is rejected as ambiguous instead of being silently
 * joined and reported as lossless.
 */
function freeFormValue(type: RuleType, parts: readonly string[]): FreeFormValue {
  const tail = parts.slice(1);
  let noResolve = false;
  if (tail.length > 0 && isNoResolveToken(tail[tail.length - 1])) {
    tail.pop();
    noResolve = true;
  }

  let strippedPolicy = false;
  if (tail.length >= 2) {
    const last = tail[tail.length - 1];
    if (REGEX_FREE_FORM_TYPES.has(type) && looksLikeRegexFragment(last)) {
      return {
        value: '',
        noResolve,
        strippedPolicy,
        drop: {
          code: 'ambiguous-bare-comma',
          message: '自由格式正则值包含未转义的裸逗号，无法区分规则值与源策略，已拒绝。',
        },
      };
    }
    tail.pop();
    strippedPolicy = true;
  }

  return { value: tail.join(','), noResolve, strippedPolicy };
}

function normalizeAtomic(rawType: RuleType, rawValue: string, noResolve: boolean): AtomicSuccess {
  const value = rawValue.trim();
  if (!value) return { ok: false, code: 'invalid-rule', message: '规则值不能为空。' };

  switch (rawType) {
    case 'DOMAIN': {
      if (/^(?:\+\.|\*\.|\.)/.test(value) || /[*?]/.test(value)) {
        return { ok: false, code: 'invalid-wildcard', message: '精确域名规则不能包含通配符。' };
      }
      const domain = normalizeDomain(value);
      if (!domain) return { ok: false, code: 'invalid-domain', message: '域名格式不正确。' };
      return { ok: true, rule: { type: rawType, value: domain, noResolve } };
    }
    case 'DOMAIN-SUFFIX': {
      const stripped = stripWildcardPrefix(value);
      if (/[*?]/.test(stripped)) {
        return { ok: false, code: 'invalid-wildcard', message: '无法无损转换的通配域名表达式。' };
      }
      const domain = normalizeDomain(stripped);
      if (!domain) return { ok: false, code: 'invalid-domain', message: '域名后缀格式不正确。' };
      return { ok: true, rule: { type: rawType, value: domain, noResolve } };
    }
    case 'DOMAIN-KEYWORD': {
      if (/[\s,]/.test(value)) return { ok: false, code: 'invalid-rule', message: '域名关键词格式不正确。' };
      return { ok: true, rule: { type: rawType, value: value.toLowerCase(), noResolve } };
    }
    case 'DOMAIN-REGEX':
    case 'URL-REGEX':
    case 'PROCESS-NAME':
    case 'USER-AGENT': {
      if (REGEX_FREE_FORM_TYPES.has(rawType)) {
        const issue = findRegexSyntaxIssue(value);
        if (issue) return { ok: false, code: 'invalid-regex', message: REGEX_SYNTAX_MESSAGES[issue] };
      }
      return { ok: true, rule: { type: rawType, value, noResolve } };
    }
    case 'IP-CIDR':
    case 'SRC-IP-CIDR': {
      const cidr = normalizeCidr(value);
      if (!cidr) return { ok: false, code: 'invalid-cidr', message: 'IP 地址或 CIDR 格式不正确。' };
      return { ok: true, rule: { type: rawType, value: cidr, noResolve } };
    }
    case 'DST-PORT':
    case 'SRC-PORT': {
      const port = normalizePort(value);
      if (!port) return { ok: false, code: 'invalid-port', message: '端口必须是 1-65535 或有效端口区间。' };
      return { ok: true, rule: { type: rawType, value: port, noResolve } };
    }
    case 'IP-ASN': {
      if (!/^(?:AS)?\d+$/i.test(value)) return { ok: false, code: 'invalid-asn', message: 'ASN 格式不正确。' };
      const asn = /^AS/i.test(value) ? `AS${value.slice(2)}` : value;
      return { ok: true, rule: { type: rawType, value: asn, noResolve } };
    }
    case 'NETWORK': {
      if (!/^(?:tcp|udp)$/i.test(value)) {
        return { ok: false, code: 'invalid-network', message: '网络协议只能是 UDP 或 TCP。' };
      }
      return { ok: true, rule: { type: rawType, value: value.toUpperCase(), noResolve } };
    }
    case 'GEOSITE':
    case 'GEOIP': {
      if (/[\s,]/.test(value)) return { ok: false, code: 'invalid-rule', message: '地理规则名称格式不正确。' };
      return { ok: true, rule: { type: rawType, value, noResolve } };
    }
    default: {
      return { ok: false, code: 'unsupported-rule-type', message: '不支持的规则类型。' };
    }
  }
}

function maxParenthesisDepth(value: string): number {
  let depth = 0;
  let max = 0;
  for (const char of value) {
    if (char === '(') {
      depth += 1;
      max = Math.max(max, depth);
    } else if (char === ')') {
      depth = Math.max(0, depth - 1);
    }
  }
  return max;
}

/**
 * Splits a rule line on top-level commas. Parentheses, braces, brackets and backslash
 * escapes are respected so regex quantifiers such as `{1,3}` and character classes
 * such as `[a,b]` are not mistaken for policy/option separators.
 */
function splitRuleParts(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let escaped = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      continue;
    }
    if (char === '(' || char === '{' || char === '[') depth += 1;
    else if (char === ')' || char === '}' || char === ']') depth = Math.max(0, depth - 1);
    else if (char === ',' && depth === 0) {
      parts.push(input.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(input.slice(start).trim());
  return parts;
}

function unwrapParentheses(input: string): string {
  let text = input.trim();
  for (;;) {
    if (!text.startsWith('(') || !text.endsWith(')')) return text;
    let depth = 0;
    let wrapsAll = true;
    for (let index = 0; index < text.length - 1; index += 1) {
      const char = text[index];
      if (char === '(') depth += 1;
      else if (char === ')') depth -= 1;
      if (depth === 0) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll) return text;
    text = text.slice(1, -1).trim();
  }
}

type LogicalParseResult =
  { ok: true; condition: Condition } | { ok: false; code: string; message: string; type?: string };

function parseLogicalCondition(expression: string, depth: number): LogicalParseResult {
  if (depth > MAX_LOGICAL_DEPTH) {
    return {
      ok: false,
      code: 'logical-too-deep',
      message: `逻辑规则嵌套超过 ${MAX_LOGICAL_DEPTH} 层。`,
    };
  }

  const text = unwrapParentheses(expression);
  const parts = splitRuleParts(text);
  if (parts.length < 2) {
    return { ok: false, code: 'logical-parse-error', message: '逻辑规则无法解析。' };
  }

  const head = parts[0].toUpperCase();
  if (head === 'AND' || head === 'OR') {
    const body = unwrapParentheses(parts.slice(1).join(','));
    const subExpressions = splitRuleParts(body);
    if (subExpressions.length === 0 || subExpressions.some((item) => !item)) {
      return { ok: false, code: 'logical-parse-error', message: '逻辑规则的子条件不完整。' };
    }
    const items: Condition[] = [];
    for (const sub of subExpressions) {
      const parsed = parseLogicalCondition(sub, depth + 1);
      if (!parsed.ok) return parsed;
      items.push(parsed.condition);
    }
    return { ok: true, condition: { op: head === 'AND' ? 'and' : 'or', items } };
  }

  if (head === 'NOT') {
    const inner = parseLogicalCondition(parts.slice(1).join(','), depth + 1);
    if (!inner.ok) return inner;
    return { ok: true, condition: { op: 'not', item: inner.condition } };
  }

  const inputType = INPUT_TYPE_ALIASES[head];
  if (!inputType) {
    return {
      ok: false,
      code: 'logical-parse-error',
      message: `逻辑规则包含未知条件类型 ${head}。`,
      type: head,
    };
  }
  if (inputType === 'terminal' || inputType === 'ruleset') {
    return {
      ok: false,
      code: 'unsupported-logical-rule',
      message: '逻辑规则不能包含终结规则或规则集引用。',
      type: head,
    };
  }

  const freeForm = FREE_FORM_VALUE_TYPES.has(inputType) && parts.length > 2;
  const parsedValue = freeForm
    ? freeFormValue(inputType, parts)
    : {
        value: parts[1]?.trim() ?? '',
        noResolve: parts.slice(2).some((option) => option.toLowerCase() === 'no-resolve'),
        strippedPolicy: false,
      };
  if (parsedValue.drop) {
    return { ok: false, code: parsedValue.drop.code, message: parsedValue.drop.message, type: inputType };
  }
  if (!parsedValue.value) {
    return { ok: false, code: 'invalid-rule', message: '逻辑规则条件值不能为空。', type: inputType };
  }
  const normalized = normalizeAtomic(inputType, parsedValue.value, parsedValue.noResolve);
  if (!normalized.ok) {
    return { ok: false, code: normalized.code, message: normalized.message, type: inputType };
  }
  const rule: InlineRule = {
    type: normalized.rule.type,
    value: normalized.rule.value,
    ...(normalized.rule.noResolve ? { options: { noResolve: true } } : {}),
  };
  return { ok: true, condition: { op: 'rule', rule } };
}

function parseLogicalLine(line: string, lineNumber: number): LineSuccess {
  const parts = splitRuleParts(line);
  if (maxParenthesisDepth(line) > MAX_RAW_PAREN_DEPTH) {
    return {
      ok: false,
      drop: {
        type: 'LOGICAL',
        code: 'logical-too-deep',
        message: '逻辑规则嵌套过深，已丢弃。',
        line: lineNumber,
      },
    };
  }

  let parsed = parseLogicalCondition(line, 0);
  let strippedPolicy = false;
  if (!parsed.ok && parts.length >= 3) {
    const candidate = parts.slice(0, -1).join(',');
    parsed = parseLogicalCondition(candidate, 0);
    if (parsed.ok) strippedPolicy = true;
  }
  if (!parsed.ok) {
    return {
      ok: false,
      drop: {
        type: parsed.type ?? 'LOGICAL',
        code: parsed.code,
        message: parsed.message,
        line: lineNumber,
      },
    };
  }
  return {
    ok: true,
    entry: { kind: 'logical', condition: parsed.condition, line: lineNumber },
    strippedPolicy,
  };
}

function parseBareDomain(value: string, lineNumber: number, noResolve: boolean): LineSuccess {
  const plusPrefix = /^\+\./.test(value);
  const starPrefix = /^\*\./.test(value);
  const dotPrefix = !plusPrefix && !starPrefix && /^\./.test(value);

  if (!plusPrefix && !starPrefix && !dotPrefix && /[*?]/.test(value)) {
    return {
      ok: false,
      drop: {
        type: 'DOMAIN',
        code: 'invalid-wildcard',
        message: '无法无损转换的通配域名表达式，已丢弃。',
        line: lineNumber,
      },
    };
  }

  if (!plusPrefix && !starPrefix && !dotPrefix) {
    const exact = normalizeDomain(value);
    if (!exact) {
      return {
        ok: false,
        drop: { type: 'DOMAIN', code: 'invalid-domain', message: '域名格式不正确。', line: lineNumber },
      };
    }
    return {
      ok: true,
      entry: { kind: 'rule', rule: { type: 'DOMAIN', value: exact, noResolve }, line: lineNumber },
      strippedPolicy: false,
    };
  }

  const base = normalizeDomain(value.slice(plusPrefix ? 2 : starPrefix ? 2 : 1));
  if (!base) {
    return {
      ok: false,
      drop: { type: 'DOMAIN', code: 'invalid-domain', message: '域名格式不正确。', line: lineNumber },
    };
  }

  // `+.example.com` is exactly `DOMAIN-SUFFIX` (root + every subdomain).
  // `.example.com` and `*.example.com` exclude the root domain, so widening them to
  // `DOMAIN-SUFFIX` would be lossy; emit an anchored regex for targets that support it.
  if (plusPrefix) {
    return {
      ok: true,
      entry: { kind: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: base, noResolve }, line: lineNumber },
      strippedPolicy: false,
    };
  }

  const scope = starPrefix ? 'one-label' : 'any-subdomain';
  return {
    ok: true,
    entry: {
      kind: 'rule',
      rule: { type: 'DOMAIN-REGEX', value: wildcardDomainRegex(base, scope), noResolve },
      line: lineNumber,
    },
    strippedPolicy: false,
  };
}

function parseBareIp(value: string, lineNumber: number, noResolve: boolean): LineSuccess {
  const result = normalizeAtomic('IP-CIDR', value, noResolve);
  if (!result.ok) {
    return {
      ok: false,
      drop: { type: 'IP-CIDR', code: result.code, message: result.message, line: lineNumber },
    };
  }
  return { ok: true, entry: { kind: 'rule', rule: result.rule, line: lineNumber }, strippedPolicy: false };
}

function parseBareRule(
  value: string,
  sourceBehavior: RemoteRuleBehavior,
  lineNumber: number,
  noResolve: boolean,
): LineSuccess {
  if (sourceBehavior === 'domain') {
    if (looksLikeBareIp(value)) return behaviorMismatchDrop('IP-CIDR', sourceBehavior, lineNumber);
    return parseBareDomain(value, lineNumber, noResolve);
  }
  if (sourceBehavior === 'ipcidr') {
    if (!looksLikeBareIp(value)) return behaviorMismatchDrop('DOMAIN', sourceBehavior, lineNumber);
    return parseBareIp(value, lineNumber, noResolve);
  }

  if (looksLikeBareIp(value)) return parseBareIp(value, lineNumber, noResolve);
  return parseBareDomain(value, lineNumber, noResolve);
}

function parseRuleLine(rawLine: string, sourceBehavior: RemoteRuleBehavior, lineNumber: number): LineSuccess {
  const line = rawLine.trim();
  if (!line) {
    return {
      ok: false,
      drop: { type: 'UNKNOWN', code: 'invalid-rule', message: '空规则行。', line: lineNumber },
    };
  }
  if (line.length > MAX_RULE_LINE_LENGTH) {
    return {
      ok: false,
      drop: {
        type: lineTypeLabel(line),
        code: 'rule-too-long',
        message: `单条规则超过 ${MAX_RULE_LINE_LENGTH} 字符，已丢弃。`,
        line: lineNumber,
      },
    };
  }

  const parts = splitRuleParts(line);
  const head = parts[0]?.trim().toUpperCase() ?? '';

  if (head === 'AND' || head === 'OR' || head === 'NOT') {
    if (sourceBehavior !== 'classical') {
      return behaviorMismatchDrop('LOGICAL', sourceBehavior, lineNumber);
    }
    return parseLogicalLine(line, lineNumber);
  }

  const inputType = INPUT_TYPE_ALIASES[head];
  if (inputType) {
    if (inputType === 'terminal') {
      return {
        ok: false,
        drop: {
          type: head,
          code: 'unsupported-terminal-rule',
          message: '远端规则集输出只保留匹配条件，不能携带 MATCH/FINAL 终结规则。',
          line: lineNumber,
        },
      };
    }
    if (inputType === 'ruleset') {
      return {
        ok: false,
        drop: {
          type: head,
          code: 'unsupported-rule-set-reference',
          message: '规则集引用需要另行展开，本卡不下载或递归解析。',
          line: lineNumber,
        },
      };
    }
    if (typeMismatchesBehavior(inputType, sourceBehavior)) {
      return behaviorMismatchDrop(inputType, sourceBehavior, lineNumber);
    }

    const freeForm = FREE_FORM_VALUE_TYPES.has(inputType) && parts.length > 2;
    const parsedValue = freeForm
      ? freeFormValue(inputType, parts)
      : {
          value: parts[1]?.trim() ?? '',
          noResolve: parts.slice(2).some((option) => option.toLowerCase() === 'no-resolve'),
          strippedPolicy: parts.slice(2).some((option) => option && option.toLowerCase() !== 'no-resolve'),
        };
    if (parsedValue.drop) {
      return {
        ok: false,
        drop: { type: inputType, code: parsedValue.drop.code, message: parsedValue.drop.message, line: lineNumber },
      };
    }
    if (!parsedValue.value) {
      return {
        ok: false,
        drop: { type: inputType, code: 'invalid-rule', message: '规则值不能为空。', line: lineNumber },
      };
    }
    const normalized = normalizeAtomic(inputType, parsedValue.value, parsedValue.noResolve);
    if (!normalized.ok) {
      return {
        ok: false,
        drop: { type: inputType, code: normalized.code, message: normalized.message, line: lineNumber },
      };
    }
    return {
      ok: true,
      entry: { kind: 'rule', rule: normalized.rule, line: lineNumber },
      strippedPolicy: parsedValue.strippedPolicy,
    };
  }

  const prefix = /^(full|domain|regexp):(.*)$/i.exec(line);
  if (prefix) {
    if (sourceBehavior === 'ipcidr') {
      return behaviorMismatchDrop('DOMAIN', sourceBehavior, lineNumber);
    }
    const kind = prefix[1].toLowerCase();
    const value = prefix[2].trim();
    const type: RuleType = kind === 'full' ? 'DOMAIN' : kind === 'domain' ? 'DOMAIN-SUFFIX' : 'DOMAIN-REGEX';
    const normalized = normalizeAtomic(type, value, false);
    if (!normalized.ok) {
      return {
        ok: false,
        drop: { type, code: normalized.code, message: normalized.message, line: lineNumber },
      };
    }
    return { ok: true, entry: { kind: 'rule', rule: normalized.rule, line: lineNumber }, strippedPolicy: false };
  }

  if (line.includes(',')) {
    const typeToken = parts[0]?.trim().toUpperCase() ?? '';
    if (/^[A-Z0-9_-]{1,40}$/.test(typeToken)) {
      return {
        ok: false,
        drop: {
          type: typeToken,
          code: 'unknown-rule-type',
          message: '无法识别的规则类型，已丢弃。',
          line: lineNumber,
        },
      };
    }

    const bareValue = parts[0]?.trim() ?? '';
    const options = parts.slice(1);
    const noResolve = options.some((option) => option.toLowerCase() === 'no-resolve');
    const strippedPolicy = options.some((option) => option && option.toLowerCase() !== 'no-resolve');
    const parsed = parseBareRule(bareValue, sourceBehavior, lineNumber, noResolve);
    if (parsed.ok) return { ...parsed, strippedPolicy };
    return parsed;
  }

  return parseBareRule(line, sourceBehavior, lineNumber, false);
}

function looksLikeHtml(value: string): boolean {
  const head = value
    .replace(/^\uFEFF/, '')
    .trimStart()
    .slice(0, 512)
    .toLowerCase();
  return /^</.test(head) && /<(!doctype|html|head|body|\?xml)/.test(head);
}

function consumeTextLines(
  lines: ReadonlyArray<{ text: string; line: number }>,
  sourceBehavior: RemoteRuleBehavior,
): ParseSuccess {
  const entries: ParsedEntry[] = [];
  const dropped: DroppedSource[] = [];
  let strippedPolicyCount = 0;

  for (const item of lines) {
    if (entries.length + dropped.length >= MAX_RULESET_ENTRIES) {
      return {
        ok: false,
        code: 'too-many-entries',
        message: `规则数超过 ${MAX_RULESET_ENTRIES} 条上限。`,
        line: item.line,
      };
    }
    const parsed = parseRuleLine(item.text, sourceBehavior, item.line);
    if (parsed.ok) {
      entries.push(parsed.entry);
      if (parsed.strippedPolicy) strippedPolicyCount += 1;
    } else {
      dropped.push(parsed.drop);
    }
  }

  return { ok: true, parsed: { entries, dropped, strippedPolicyCount } };
}

function parseTextContent(rawContent: string, sourceBehavior: RemoteRuleBehavior): ParseSuccess {
  const content = rawContent.replace(/^\uFEFF/, '');
  if (looksLikeHtml(content)) {
    return { ok: false, code: 'html-error-page', message: '内容看起来是 HTML/XML 错误页，不是规则集。' };
  }

  const lines: Array<{ text: string; line: number }> = [];
  const sourceLines = content.split(/\r?\n/);
  for (let index = 0; index < sourceLines.length; index += 1) {
    const text = sourceLines[index].replace(/^\uFEFF/, '').trim();
    if (!text) continue;
    if (text.startsWith('#') || text.startsWith(';') || text.startsWith('//')) continue;
    lines.push({ text, line: index + 1 });
  }
  if (lines.length === 0) {
    return { ok: false, code: 'empty-source', message: '规则集没有可解析的规则行。' };
  }
  return consumeTextLines(lines, sourceBehavior);
}

function parseYamlContent(rawContent: string, sourceBehavior: RemoteRuleBehavior): ParseSuccess {
  const content = rawContent.replace(/^\uFEFF/, '').trim();
  if (!content) {
    return { ok: false, code: 'empty-source', message: '规则集内容为空。' };
  }

  let document: ReturnType<typeof parseDocument>;
  try {
    document = parseDocument(content, { uniqueKeys: true, prettyErrors: false });
  } catch {
    return { ok: false, code: 'yaml-parse-error', message: 'YAML 解析失败。' };
  }

  if (document.errors.length > 0) {
    const line = document.errors[0]?.linePos?.[0]?.line;
    return {
      ok: false,
      code: 'yaml-parse-error',
      message: 'YAML 解析失败。',
      ...(line === undefined ? {} : { line }),
    };
  }

  let root: unknown;
  try {
    root = document.toJS({ maxAliasCount: MAX_YAML_ALIAS_COUNT });
  } catch {
    return {
      ok: false,
      code: 'yaml-too-complex',
      message: 'YAML 别名展开或结构过于复杂，已拒绝解析。',
    };
  }

  if (!isRecord(root)) {
    return { ok: false, code: 'yaml-not-mapping', message: 'YAML 顶层必须是包含 payload 的映射。' };
  }
  if (!Object.prototype.hasOwnProperty.call(root, 'payload')) {
    return { ok: false, code: 'yaml-missing-payload', message: 'YAML 缺少 payload 数组。' };
  }
  const payload = root.payload;
  if (!Array.isArray(payload)) {
    return { ok: false, code: 'yaml-payload-not-array', message: 'payload 必须是数组。' };
  }
  if (payload.length === 0) {
    return { ok: false, code: 'empty-payload', message: 'payload 数组为空。' };
  }
  if (payload.length > MAX_RULESET_ENTRIES) {
    return {
      ok: false,
      code: 'too-many-entries',
      message: `payload 超过 ${MAX_RULESET_ENTRIES} 条上限。`,
    };
  }

  const lines: Array<{ text: string; line: number }> = [];
  for (let index = 0; index < payload.length; index += 1) {
    const item = payload[index];
    if (typeof item !== 'string') {
      return {
        ok: false,
        code: 'yaml-payload-non-string',
        message: 'payload 数组只能包含字符串规则。',
        line: index + 1,
      };
    }
    const pieces = item.split(/\r?\n/);
    const multiline = pieces.length > 1;
    for (const piece of pieces) {
      const text = piece.replace(/^\uFEFF/, '').trim();
      if (!text) continue;
      if (multiline && (text.startsWith('#') || text.startsWith(';') || text.startsWith('//'))) continue;
      lines.push({ text, line: index + 1 });
    }
  }
  if (lines.length === 0) {
    return { ok: false, code: 'empty-payload', message: 'payload 数组没有有效规则。' };
  }
  return consumeTextLines(lines, sourceBehavior);
}

function parseSource(input: TranslateRemoteRulesetInput): ParseSuccess {
  if (input.sourceFormat === 'yaml') return parseYamlContent(input.rawContent, input.sourceBehavior);
  return parseTextContent(input.rawContent, input.sourceBehavior);
}

function emittedRuleType(rule: NormalizedRule, target: TemplateClientId): string {
  const capabilities = CLIENT_CAPABILITIES[target];
  if (rule.type === 'IP-CIDR' && rule.value.includes(':')) return capabilities.ipV6RuleType;
  return capabilities.ruleTypeAliases[rule.type] ?? rule.type;
}

function unsupportedRule(type: RuleType, target: TemplateClientId): MappingFailure {
  if (type === 'GEOSITE' || type === 'GEOIP') {
    return {
      ok: false,
      code: 'pending-geo-expansion',
      message: `${type} 需要地理数据；本卡不下载地理数据，${targetLabel(target)} 的规则集也无法在本文件内无损展开。`,
    };
  }
  if (type === 'PROCESS-NAME') {
    return {
      ok: false,
      code: 'unsupported-rule-type',
      message: `${targetLabel(target)} 的规则集无法无损表达 PROCESS-NAME。`,
    };
  }
  return {
    ok: false,
    code: 'unsupported-rule-type',
    message: `${targetLabel(target)} 不支持规则类型 ${type}。`,
  };
}

function mapRuleForTextTargetParts(rule: NormalizedRule, target: TemplateClientId): TextParts {
  const capabilities = CLIENT_CAPABILITIES[target];
  if (!capabilities.supportedRuleTypes.has(rule.type)) return unsupportedRule(rule.type, target);
  return {
    ok: true,
    type: emittedRuleType(rule, target),
    value: rule.value,
    noResolve: rule.noResolve && capabilities.noResolveRuleTypes.has(rule.type),
  };
}

function textFromParts(parts: { type: string; value: string; noResolve: boolean }): string {
  return `${parts.type},${parts.value}${parts.noResolve ? ',no-resolve' : ''}`;
}

function mapRuleForTextTarget(rule: NormalizedRule, target: TemplateClientId): TextMapping {
  const parts = mapRuleForTextTargetParts(rule, target);
  if (!parts.ok) return parts;
  return { ok: true, text: textFromParts(parts) };
}

function conditionToText(condition: Condition, target: TemplateClientId): TextMapping {
  if (condition.op === 'rule') {
    return mapRuleForTextTarget(
      {
        type: condition.rule.type,
        value: condition.rule.value,
        noResolve: Boolean(condition.rule.options?.noResolve),
      },
      target,
    );
  }

  if (condition.op === 'not') {
    const inner = conditionToText(condition.item, target);
    if (!inner.ok) return inner;
    return { ok: true, text: `NOT,((${inner.text}))` };
  }

  const children: string[] = [];
  for (const item of condition.items) {
    const child = conditionToText(item, target);
    if (!child.ok) return child;
    children.push(child.text);
  }
  if (children.length === 0) {
    return { ok: false, code: 'logical-parse-error', message: '逻辑规则没有子条件。' };
  }
  if (children.length === 1) return { ok: true, text: children[0] };
  const keyword = condition.op === 'and' ? 'AND' : 'OR';
  return { ok: true, text: `${keyword},(${children.map((child) => `(${child})`).join(',')})` };
}

function translateLogicalToText(condition: Condition, target: TemplateClientId): TextMapping {
  if (!CLIENT_CAPABILITIES[target].logicalRules) {
    return {
      ok: false,
      code: 'unsupported-logical-rule',
      message: `${targetLabel(target)} 的规则集不支持逻辑规则，已整条丢弃。`,
    };
  }
  return conditionToText(condition, target);
}

function mapRuleToSingbox(rule: NormalizedRule): SingboxMapping {
  const capabilities = CLIENT_CAPABILITIES['sing-box'];
  if (!capabilities.supportedRuleTypes.has(rule.type)) return unsupportedRule(rule.type, 'sing-box');

  switch (rule.type) {
    case 'DOMAIN':
      return { ok: true, value: { domain: [rule.value] } };
    case 'DOMAIN-SUFFIX':
      return { ok: true, value: { domain_suffix: [rule.value] } };
    case 'DOMAIN-KEYWORD':
      return { ok: true, value: { domain_keyword: [rule.value] } };
    case 'DOMAIN-REGEX':
      return { ok: true, value: { domain_regex: [rule.value] } };
    case 'IP-CIDR':
      return { ok: true, value: { ip_cidr: [rule.value] } };
    case 'SRC-IP-CIDR':
      return { ok: true, value: { source_ip_cidr: [rule.value] } };
    case 'PROCESS-NAME':
      return { ok: true, value: { process_name: [rule.value] } };
    case 'NETWORK':
      return { ok: true, value: { network: [rule.value.toLowerCase()] } };
    case 'DST-PORT': {
      const [startText, endText] = rule.value.split('-');
      const start = Number(startText);
      return endText
        ? { ok: true, value: { port_range: [`${start}:${Number(endText)}`] } }
        : { ok: true, value: { port: [start] } };
    }
    case 'SRC-PORT': {
      const [startText, endText] = rule.value.split('-');
      const start = Number(startText);
      return endText
        ? { ok: true, value: { source_port_range: [`${start}:${Number(endText)}`] } }
        : { ok: true, value: { source_port: [start] } };
    }
    case 'GEOSITE':
    case 'GEOIP':
      return unsupportedRule(rule.type, 'sing-box');
    default:
      return unsupportedRule(rule.type, 'sing-box');
  }
}

function conditionToSingbox(condition: Condition): SingboxMapping {
  if (condition.op === 'rule') {
    return mapRuleToSingbox({
      type: condition.rule.type,
      value: condition.rule.value,
      noResolve: Boolean(condition.rule.options?.noResolve),
    });
  }

  if (condition.op === 'not') {
    const inner = conditionToSingbox(condition.item);
    if (!inner.ok) return inner;
    if (inner.value.invert === true) {
      const { invert: _invert, ...rest } = inner.value;
      return { ok: true, value: rest };
    }
    return { ok: true, value: { ...inner.value, invert: true } };
  }

  const children: Array<Record<string, unknown>> = [];
  for (const item of condition.items) {
    const child = conditionToSingbox(item);
    if (!child.ok) return child;
    children.push(child.value);
  }
  if (children.length === 0) {
    return { ok: false, code: 'logical-parse-error', message: '逻辑规则没有子条件。' };
  }
  if (children.length === 1) return { ok: true, value: children[0] };
  return { ok: true, value: { type: 'logical', mode: condition.op === 'and' ? 'and' : 'or', rules: children } };
}

function quoteYamlScalar(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function buildYaml(keptLines: readonly string[]): string {
  if (keptLines.length === 0) return 'payload: []\n';
  return `${['payload:', ...keptLines.map((line) => `  - ${quoteYamlScalar(line)}`)].join('\n')}\n`;
}

function buildText(keptLines: readonly string[]): string {
  return keptLines.length === 0 ? '' : `${keptLines.join('\n')}\n`;
}

function buildSingbox(rules: ReadonlyArray<Record<string, unknown>>): string {
  return `${JSON.stringify({ version: 2, rules }, null, 2)}\n`;
}

function sanitizedPolicyName(policyName: string | undefined, target: TemplateClientId): string | undefined | null {
  if (target !== 'quantumult-x' || policyName === undefined) return undefined;
  const trimmed = policyName.trim();
  if (!trimmed) return undefined;
  // Newlines and commas would break out of the policy field; control characters are never valid.
  // eslint-disable-next-line no-control-regex
  if (/[\r\n\u2028\u2029,\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

function recordDrop(
  dropped: Map<string, number>,
  diagnostics: RemoteRulesetDiagnostic[],
  type: string,
  code: string,
  message: string,
  line?: number,
): void {
  dropped.set(type, (dropped.get(type) ?? 0) + 1);
  diagnostics.push({ code, message, type, ...(line === undefined ? {} : { line }) });
}

/**
 * Counts UTF-8 bytes without depending on `Buffer` (Workers-compatible) and without allocating a
 * second copy of the input. Iterates code points so surrogate pairs are counted as one 4-byte
 * scalar; bails out as soon as the cap is exceeded.
 */
function utf8ByteLengthExceeds(value: string, limit: number): boolean {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const codePoint = value.codePointAt(index) ?? 0;
    if (codePoint > 0xffff) index += 1;
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes > limit) return true;
  }
  return false;
}

function translateInternal(input: TranslateRemoteRulesetInput): TranslateRemoteRulesetResult {
  const target = input.targetClient;
  if (!isTemplateClientId(target)) {
    return errorResult(undefined, 'invalid-target-client', '未知目标客户端。');
  }
  if (input.sourceFormat !== 'yaml' && input.sourceFormat !== 'text') {
    return errorResult(target, 'invalid-source-format', '源格式只能是 yaml 或 text。');
  }
  if (input.sourceBehavior !== 'domain' && input.sourceBehavior !== 'ipcidr' && input.sourceBehavior !== 'classical') {
    return errorResult(target, 'invalid-source-behavior', '源行为只能是 domain、ipcidr 或 classical。');
  }
  if (typeof input.rawContent !== 'string') {
    return errorResult(target, 'invalid-content', '规则集内容必须是字符串。');
  }
  if (input.rawContent.length > MAX_REMOTE_RULESET_CONTENT_BYTES) {
    return errorResult(
      target,
      'content-too-large',
      `规则集内容超过 ${MAX_REMOTE_RULESET_CONTENT_BYTES} 字节（UTF-8）上限。`,
    );
  }
  if (utf8ByteLengthExceeds(input.rawContent, MAX_REMOTE_RULESET_CONTENT_BYTES)) {
    return errorResult(
      target,
      'content-too-large',
      `规则集内容超过 ${MAX_REMOTE_RULESET_CONTENT_BYTES} 字节（UTF-8）上限。`,
    );
  }

  const policyName = sanitizedPolicyName(input.policyName, target);
  if (policyName === null) {
    return errorResult(target, 'invalid-policy-name', 'policyName 不能包含换行、逗号或控制字符。');
  }

  const parsed = parseSource(input);
  if (!parsed.ok) {
    return errorResult(target, parsed.code, parsed.message, { line: parsed.line });
  }

  const dropped = new Map<string, number>();
  const diagnostics: RemoteRulesetDiagnostic[] = [];
  for (const item of parsed.parsed.dropped) {
    recordDrop(dropped, diagnostics, item.type, item.code, item.message, item.line);
  }
  if (parsed.parsed.strippedPolicyCount > 0) {
    diagnostics.push({
      code: 'source-policy-stripped',
      message: `已移除 ${parsed.parsed.strippedPolicyCount} 条源规则中的策略字段；远端规则集只输出匹配条件。`,
    });
  }

  const keptLines: string[] = [];
  const singboxRules: Array<Record<string, unknown>> = [];
  let keptCount = 0;

  for (const entry of parsed.parsed.entries) {
    if (entry.kind === 'logical') {
      if (target === 'sing-box') {
        const mapped = conditionToSingbox(entry.condition);
        if (!mapped.ok) {
          recordDrop(
            dropped,
            diagnostics,
            'LOGICAL',
            mapped.code,
            `逻辑规则无法无损转译：${mapped.message}`,
            entry.line,
          );
          continue;
        }
        singboxRules.push(mapped.value);
      } else {
        const mapped = translateLogicalToText(entry.condition, target);
        if (!mapped.ok) {
          recordDrop(
            dropped,
            diagnostics,
            'LOGICAL',
            mapped.code,
            `逻辑规则无法无损转译：${mapped.message}`,
            entry.line,
          );
          continue;
        }
        keptLines.push(mapped.text);
      }
      keptCount += 1;
      continue;
    }

    if (target === 'sing-box') {
      const mapped = mapRuleToSingbox(entry.rule);
      if (!mapped.ok) {
        recordDrop(dropped, diagnostics, entry.rule.type, mapped.code, mapped.message, entry.line);
        continue;
      }
      singboxRules.push(mapped.value);
      keptCount += 1;
      continue;
    }

    const mapped = mapRuleForTextTargetParts(entry.rule, target);
    if (!mapped.ok) {
      recordDrop(dropped, diagnostics, entry.rule.type, mapped.code, mapped.message, entry.line);
      continue;
    }
    if (target === 'quantumult-x' && policyName) {
      keptLines.push(`${mapped.type},${mapped.value},${policyName}${mapped.noResolve ? ',no-resolve' : ''}`);
    } else {
      keptLines.push(textFromParts(mapped));
    }
    keptCount += 1;
  }

  const parsedCount = parsed.parsed.entries.length + parsed.parsed.dropped.length;
  if (keptCount === 0) {
    diagnostics.push({
      code: 'no-valid-rules',
      message: `没有任何规则能在 ${targetLabel(target)} 规则集中无损表达。`,
    });
    return buildResult({
      target,
      status: 'error',
      errorCode: 'no-valid-rules',
      content: '',
      keptCount: 0,
      parsedCount,
      dropped,
      diagnostics,
    });
  }

  const status: 'ok' | 'partial' = droppedCountOf(dropped) > 0 ? 'partial' : 'ok';
  const content =
    target === 'sing-box'
      ? buildSingbox(singboxRules)
      : outputFormatFor(target) === 'yaml'
        ? buildYaml(keptLines)
        : buildText(keptLines);

  return buildResult({
    target,
    status,
    content,
    keptCount,
    parsedCount,
    dropped,
    diagnostics,
  });
}

/**
 * Pure translator for remote ruleset bodies (design §5.2 second layer).
 *
 * It never fetches the source URL, never resolves geo data, never carries a source policy,
 * and returns explicit `outputFormat` / `outputBehavior` metadata so a caller cannot declare
 * a classical mihomo payload as `behavior: domain`.
 */
export function translateRemoteRulesetContent(input: TranslateRemoteRulesetInput): TranslateRemoteRulesetResult {
  try {
    return translateInternal(input);
  } catch {
    return errorResult(input?.targetClient, 'translation-failed', '规则集转译失败。');
  }
}
