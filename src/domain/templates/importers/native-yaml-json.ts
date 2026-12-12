/**
 * Native YAML / JSON structural parser for Stash (YAML) and sing-box (JSON)
 * profiles (E batch).
 *
 * Scope: lexical + structural parsing only. The contract below is
 * intentionally independent of the shared template schema and of the INI
 * parser (C/D batch): mapping into AppCard/TemplateBody, the IR and the API
 * wiring are a later, Claude-owned step.
 *
 * Invariants baked into this module:
 * - Node definitions, subscriptions, secrets and scripts are never parsed,
 *   never echoed, never executed and never fetched recursively.
 * - YAML aliases use a bounded expansion budget; excessive aliases, deep
 *   nesting and oversized input are blocked.
 * - A remote URL is either preserved verbatim or blocked. Credentials, query
 *   and fragment are never stripped into a look-alike binding.
 * - rule-providers / route.rule_set only enter the rule chain when an active
 *   route references them; rule order and repeated URLs stay independent.
 * - Historical GeoIP / GeoSite datasets and modern SRS rule sets are
 *   different data. Geo rules keep their native matching semantics and carry
 *   an explicit warning instead of being rewritten as an SRS binding.
 * - Anything the contract cannot express blocks that item instead of being
 *   dropped, guessed or split. The single deliberate exception is several
 *   values behind one OR condition key, which keeps its order.
 * - Diagnostics never echo raw lines, node content or URL credentials.
 *
 * Line unit: line is the 1-based index of the entry inside its source array,
 * not a text line. Stash groups and rules count inside proxy-groups / rules;
 * sing-box groups count inside outbounds and rules inside route.rules, with
 * route.final continuing that index. Index 0 means "file level".
 */

import { parse as parseYaml } from 'yaml';
import { splitTopLevelCommas } from './shared';

export type NativeYamlJsonClient = 'stash' | 'sing-box';

/** Group types carried by this batch's contract. Other types are reported. */
export type NativeYamlJsonGroupType = 'select' | 'url-test' | 'fallback';

/** Health-check settings a group can carry unchanged. */
export type NativeYamlJsonGroupTest = {
  url?: string;
  intervalSec?: number;
  toleranceMs?: number;
  stashLazy?: boolean;
};

export type NativeYamlJsonGroup = {
  name: string;
  type: NativeYamlJsonGroupType;
  candidates: string[];
  filter?: string;
  excludeFilter?: string;
  sourceProviders?: string[];
  includeAll?: boolean;
  /** 1-based index of the group inside its source array (see header). */
  line: number;
  test?: NativeYamlJsonGroupTest;
};

export type NativeYamlJsonRemoteBehavior = 'domain' | 'ipcidr' | 'classical';

/** Clash-family rule-set formats. sing-box bindings never use this field. */
export type NativeYamlJsonRemoteFormat = 'text' | 'yaml' | 'mrs';

export type NativeYamlJsonRule = {
  /** 'local' = declared in the profile (includes FINAL); 'remote' = binding. */
  kind: 'local' | 'remote';
  /** 1-based index of the rule inside its source array (see header). */
  line: number;
  /**
   * Source spelling of the match type: Stash rule names in upper case,
   * sing-box condition keys verbatim, FINAL for the fallback, RULE-SET for
   * Stash remote bindings and SING_BOX_SOURCE / SING_BOX_BINARY for sing-box
   * remote rule sets.
   */
  type: string;
  /** '' only for the FINAL fallback; the verbatim remote URL for bindings. */
  value: string;
  policy: string;
  noResolve?: boolean;
  intervalSec?: number;
  behavior?: NativeYamlJsonRemoteBehavior;
  format?: NativeYamlJsonRemoteFormat;
};

export type NativeYamlJsonSeverity = 'info' | 'warning' | 'block';

export type NativeYamlJsonDiagnostic = {
  severity: NativeYamlJsonSeverity;
  /** 1-based array index, 0 = file level. Never carries raw values. */
  line: number;
  code: string;
  message: string;
};

export type NativeYamlJsonParseResult = {
  client: NativeYamlJsonClient;
  groups: NativeYamlJsonGroup[];
  rules: NativeYamlJsonRule[];
  diagnostics: NativeYamlJsonDiagnostic[];
};

/**
 * Which native YAML/JSON dialects this parser implements. Kept explicit so
 * wiring code can refuse a client the batch did not cover.
 */
export const NATIVE_YAML_JSON_CLIENT_SUPPORT: Readonly<Record<NativeYamlJsonClient, 'implemented' | 'planned'>> = {
  stash: 'implemented',
  'sing-box': 'implemented',
};

export function isNativeYamlJsonClientImplemented(client: NativeYamlJsonClient): boolean {
  return NATIVE_YAML_JSON_CLIENT_SUPPORT[client] === 'implemented';
}

/** Input guards (character counts; profiles are ASCII in practice). */
const MAX_INPUT_LENGTH = 4_000_000;
const LARGE_INPUT_LENGTH = 1_000_000;
/** Structure guards: a routing profile never nests deeper than this. */
const MAX_STRUCTURE_DEPTH = 12;
const MAX_ENTRIES = 20_000;
const MAX_DIAGNOSTICS_PER_CODE = 25;

const INTERVAL_RANGE = { minSec: 1, maxSec: 2_592_000 } as const;
const TOLERANCE_RANGE = { minMs: 0, maxMs: 120_000 } as const;

/** Policies a profile can target without declaring a group. */
const BUILTIN_POLICIES: ReadonlySet<string> = new Set([
  'DIRECT',
  'REJECT',
  'REJECT-DROP',
  'REJECT-TINYGIF',
  'PASS',
  'COMPATIBLE',
  'GLOBAL',
]);

type Sink = {
  push: (severity: NativeYamlJsonSeverity, code: string, line: number, message: string) => void;
  list: () => NativeYamlJsonDiagnostic[];
};

function createDiagnosticSink(): Sink {
  const items: NativeYamlJsonDiagnostic[] = [];
  const seen = new Map<string, number>();
  const truncated = new Set<string>();

  return {
    push(severity, code, line, message) {
      const used = seen.get(code) ?? 0;
      if (severity !== 'block' && used >= MAX_DIAGNOSTICS_PER_CODE) {
        seen.set(code, used + 1);
        if (!truncated.has(code)) {
          truncated.add(code);
          items.push({
            severity: 'info',
            code: 'DIAGNOSTICS_TRUNCATED',
            line,
            message: '诊断 ' + code + ' 超过 ' + MAX_DIAGNOSTICS_PER_CODE + ' 条，其余同类项已折叠（仅保留计数）。',
          });
        }
        return;
      }
      seen.set(code, used + 1);
      items.push({ severity, code, line, message });
    },
    list: () => items,
  };
}

function emptyResult(client: NativeYamlJsonClient, sink: Sink): NativeYamlJsonParseResult {
  return { client, groups: [], rules: [], diagnostics: sink.list() };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type UrlInspection = {
  /** Parseable http(s) URL. */
  ok: boolean;
  hasCredentials: boolean;
  hadQueryOrHash: boolean;
};

/**
 * Inspects a remote URL without rewriting it. The caller keeps the source
 * string verbatim, so a URL that would need reduction is blocked: a reduced
 * URL is not an equivalent source.
 */
function inspectRemoteUrl(raw: string): UrlInspection {
  const failed: UrlInspection = {
    ok: false,
    hasCredentials: false,
    hadQueryOrHash: false,
  };
  if (!/^https?:\/\//i.test(raw)) return failed;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return failed;
    }
    if (!parsed.hostname) return failed;
    return {
      ok: true,
      hasCredentials: Boolean(parsed.username) || Boolean(parsed.password),
      hadQueryOrHash: Boolean(parsed.search) || Boolean(parsed.hash),
    };
  } catch {
    return failed;
  }
}

/**
 * Validates a remote URL for a binding and returns it verbatim, or null after
 * pushing a block diagnostic. The URL itself is never echoed.
 */
function readRemoteUrl(raw: unknown, line: number, sink: Sink, codePrefix: string): string | null {
  if (typeof raw !== 'string' || !raw.trim()) {
    sink.push('block', codePrefix + '_MISSING_URL', line, '远程规则集缺少 http(s) 地址，已阻断（不猜测来源）。');
    return null;
  }
  const value = raw.trim();
  const inspection = inspectRemoteUrl(value);
  if (!inspection.ok) {
    sink.push(
      'block',
      codePrefix + '_URL_INVALID',
      line,
      '远程规则集地址不是可解析的 http(s) 地址，已阻断（不回显地址）。',
    );
    return null;
  }
  if (inspection.hasCredentials || inspection.hadQueryOrHash) {
    sink.push(
      'block',
      codePrefix + '_URL_NOT_PORTABLE',
      line,
      '远程规则集地址带凭据或查询/片段，去掉后不再是同一来源，已阻断（不回显地址）。',
    );
    return null;
  }
  return value;
}

const DURATION_UNITS: Readonly<Record<string, number>> = {
  ms: 0.001,
  s: 1,
  m: 60,
  h: 3_600,
  d: 86_400,
  w: 604_800,
};

/** Parses a sing-box style duration (300s, 5m, 1h30m) into whole seconds. */
function parseDurationSeconds(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let index = 0;
  let total = 0;
  while (index < trimmed.length) {
    const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d|w)/.exec(trimmed.slice(index));
    if (!match) return null;
    total += Number(match[1]) * DURATION_UNITS[match[2]];
    index += match[0].length;
  }
  if (!Number.isFinite(total)) return null;
  return Math.round(total);
}

function readIntervalSeconds(raw: unknown, line: number, sink: Sink, code: string): number | null {
  if (raw === undefined) return null;
  let seconds: number | null = null;
  if (typeof raw === 'number') {
    if (Number.isFinite(raw)) seconds = Math.round(raw);
  } else if (typeof raw === 'string') {
    seconds = parseDurationSeconds(raw);
  }
  if (seconds === null) {
    sink.push('warning', code + '_INVALID', line, '间隔参数无法识别，已忽略（不回显取值）。');
    return null;
  }
  if (seconds < INTERVAL_RANGE.minSec || seconds > INTERVAL_RANGE.maxSec) {
    sink.push('warning', code + '_OUT_OF_RANGE', line, '间隔参数超出允许范围，已忽略（不回显取值）。');
    return null;
  }
  return seconds;
}

function readToleranceMs(raw: unknown, line: number, sink: Sink, code: string): number | null {
  if (raw === undefined) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    sink.push('warning', code + '_INVALID', line, '容差参数不是数字，已忽略（不回显取值）。');
    return null;
  }
  const value = Math.round(raw);
  if (value < TOLERANCE_RANGE.minMs || value > TOLERANCE_RANGE.maxMs) {
    sink.push('warning', code + '_OUT_OF_RANGE', line, '容差参数超出允许范围，已忽略（不回显取值）。');
    return null;
  }
  return value;
}

function hasGroupTest(test: NativeYamlJsonGroupTest): boolean {
  return Object.keys(test).length > 0;
}

type StructureReport = { tooDeep: boolean; sharedReference: boolean };

/**
 * Walks the parsed structure once, without recursion, to enforce the depth
 * limit and to detect alias-shared subtrees (the same object reached twice).
 */
function inspectStructure(root: unknown, maxDepth: number): StructureReport {
  const seen = new Set<object>();
  let sharedReference = false;
  const stack: { value: unknown; depth: number }[] = [{ value: root, depth: 1 }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    const value = current.value;
    if (typeof value !== 'object' || value === null) continue;
    if (current.depth > maxDepth) return { tooDeep: true, sharedReference };
    if (seen.has(value)) {
      sharedReference = true;
      continue;
    }
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) {
        stack.push({ value: item, depth: current.depth + 1 });
      }
      continue;
    }
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      stack.push({ value: record[key], depth: current.depth + 1 });
    }
  }
  return { tooDeep: false, sharedReference };
}

/* ------------------------------------------------------------------------- *
 * Stash (restricted YAML)
 * ------------------------------------------------------------------------- */

/** Reads the 1-based line of a YAML error without echoing its message. */
function yamlErrorLine(error: unknown): number {
  if (!isPlainObject(error)) return 0;
  const linePos = error.linePos;
  if (!Array.isArray(linePos) || linePos.length === 0) return 0;
  const first = linePos[0];
  if (!isPlainObject(first)) return 0;
  const line = first.line;
  return typeof line === 'number' && Number.isFinite(line) ? line : 0;
}

const STASH_GROUP_TYPES: ReadonlySet<string> = new Set(['select', 'url-test', 'fallback']);

const STASH_UNSUPPORTED_GROUP_TYPES: ReadonlySet<string> = new Set(['load-balance', 'relay', 'ssid', 'smart']);

/** Group parameters that compute candidates at runtime: not statically expressible. */
const STASH_DYNAMIC_GROUP_KEYS: readonly string[] = [
  'use',
  'use-provider',
  'filter',
  'exclude-filter',
  'exclude-type',
  'include-all',
  'include-all-proxies',
  'include-all-providers',
];

const STASH_GROUP_KEYS: ReadonlySet<string> = new Set([
  'name',
  'type',
  'proxies',
  'url',
  'interval',
  'tolerance',
  'use',
  'filter',
  'exclude-filter',
  'include-all',
  'icon',
  'lazy',
  'hidden',
]);

/**
 * Stash match types whose semantics are exactly (type, value, policy,
 * no-resolve). Anything else blocks: a partially understood atom would change
 * routing silently.
 */
const STASH_LOCAL_RULE_TYPES: ReadonlySet<string> = new Set([
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'DOMAIN-REGEX',
  'DOMAIN-WILDCARD',
  'IP-CIDR',
  'IP-CIDR6',
  'SRC-IP-CIDR',
  'GEOIP',
  'GEOSITE',
  'DST-PORT',
  'SRC-PORT',
  'IN-PORT',
  'NETWORK',
  'PROCESS-NAME',
  'PROCESS-PATH',
  'USER-AGENT',
  'URL-REGEX',
]);

const STASH_LOGIC_RULE_TYPES: ReadonlySet<string> = new Set(['AND', 'OR', 'NOT', 'SUB-RULE']);

/** Types where a trailing no-resolve option is meaningful. */
const NO_RESOLVE_RULE_TYPES: ReadonlySet<string> = new Set(['IP-CIDR', 'IP-CIDR6', 'SRC-IP-CIDR', 'GEOIP']);

const STASH_PROVIDER_BEHAVIORS: ReadonlySet<string> = new Set(['domain', 'ipcidr', 'classical']);

const STASH_PROVIDER_FORMATS: ReadonlySet<string> = new Set(['text', 'yaml', 'mrs']);

const STASH_PROVIDER_KEYS: ReadonlySet<string> = new Set([
  'type',
  'behavior',
  'url',
  'path',
  'interval',
  'format',
  'header',
  'proxy',
  'size-limit',
]);

type StashRuleProvider = {
  /** Url, behavior, format and interval resolved without loss. */
  ok: boolean;
  url: string;
  behavior: NativeYamlJsonRemoteBehavior;
  format?: NativeYamlJsonRemoteFormat;
  intervalSec?: number;
};

function inferProviderFormatFromUrl(url: string): NativeYamlJsonRemoteFormat | null {
  const lower = url.toLowerCase();
  if (lower.endsWith('.mrs')) return 'mrs';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.list') || lower.endsWith('.txt')) return 'text';
  return null;
}

/**
 * Resolves one rule-provider declaration. The provider body is read as a map
 * of scalar options only; header values, proxies and cache paths are never
 * echoed. Local file providers are blocked, never read.
 */
function parseStashRuleProvider(raw: unknown, sink: Sink): StashRuleProvider {
  const blocked: StashRuleProvider = { ok: false, url: '', behavior: 'domain' };
  if (!isPlainObject(raw)) {
    sink.push('block', 'PROVIDER_SHAPE', 0, 'rule-providers 中有一项不是映射对象，已阻断该规则集。');
    return blocked;
  }

  const rawType = raw.type;
  const type = typeof rawType === 'string' ? rawType.trim().toLowerCase() : '';
  if (type !== 'http') {
    sink.push(
      'block',
      'PROVIDER_TYPE_UNSUPPORTED',
      0,
      '规则集仅支持 type: http 的远程来源；file / inline 等本地依赖被阻断，且从不读取本地文件。',
    );
    return blocked;
  }

  const url = readRemoteUrl(raw.url, 0, sink, 'PROVIDER');
  if (!url) return blocked;

  const rawBehavior = raw.behavior;
  const behavior = typeof rawBehavior === 'string' ? rawBehavior.trim().toLowerCase() : '';
  if (!behavior) {
    sink.push('block', 'PROVIDER_BEHAVIOR_MISSING', 0, '规则集缺少 behavior，无法确定规则集语义，已阻断。');
    return blocked;
  }
  if (!STASH_PROVIDER_BEHAVIORS.has(behavior)) {
    sink.push(
      'block',
      'PROVIDER_BEHAVIOR_UNSUPPORTED',
      0,
      '规则集的 behavior 不在 domain / ipcidr / classical 之内，已阻断。',
    );
    return blocked;
  }
  const resolvedBehavior = behavior as NativeYamlJsonRemoteBehavior;

  let format: NativeYamlJsonRemoteFormat | undefined;
  const rawFormat = raw.format;
  if (rawFormat !== undefined) {
    const candidate = typeof rawFormat === 'string' ? rawFormat.trim().toLowerCase() : '';
    if (!STASH_PROVIDER_FORMATS.has(candidate)) {
      sink.push('block', 'PROVIDER_FORMAT_UNSUPPORTED', 0, '规则集的 format 不在 text / yaml / mrs 之内，已阻断。');
      return blocked;
    }
    format = candidate as NativeYamlJsonRemoteFormat;
  } else {
    const inferred = inferProviderFormatFromUrl(url);
    if (inferred) {
      format = inferred;
      sink.push('info', 'PROVIDER_FORMAT_INFERRED', 0, '规则集未声明 format，已按 URL 后缀推断为 ' + inferred + '。');
    } else {
      sink.push(
        'warning',
        'PROVIDER_FORMAT_UNKNOWN',
        0,
        '规则集未声明 format 且 URL 后缀无法识别，format 留空交由下游决定。',
      );
    }
  }

  if (format === 'mrs' && resolvedBehavior === 'classical') {
    sink.push(
      'block',
      'PROVIDER_MRS_CLASSICAL',
      0,
      'MRS 二进制规则集承载不了 classical 语义，已阻断（不做格式伪装）。',
    );
    return blocked;
  }

  const intervalSec = readIntervalSeconds(raw.interval, 0, sink, 'PROVIDER_INTERVAL');

  if (raw.path !== undefined) {
    sink.push(
      'info',
      'PROVIDER_CACHE_PATH_IGNORED',
      0,
      '规则集带本地缓存路径，该路径不读取、不回显，远程地址仍是唯一来源。',
    );
  }

  const extras = Object.keys(raw).filter((key) => !STASH_PROVIDER_KEYS.has(key));
  if (extras.length > 0) {
    sink.push(
      'warning',
      'PROVIDER_EXTRA_KEYS_IGNORED',
      0,
      '规则集含 ' + extras.length + ' 个未建模参数，已忽略（不回显取值）。',
    );
  }

  return {
    ok: true,
    url,
    behavior: resolvedBehavior,
    ...(format ? { format } : {}),
    ...(intervalSec !== null ? { intervalSec } : {}),
  };
}

function parseStashRuleProviders(raw: unknown, sink: Sink): Map<string, StashRuleProvider> {
  const providers = new Map<string, StashRuleProvider>();
  if (raw === undefined) return providers;
  if (!isPlainObject(raw)) {
    sink.push('block', 'RULE_PROVIDERS_SHAPE', 0, 'rule-providers 不是映射对象，规则链中的 RULE-SET 引用无法解析。');
    return providers;
  }
  const entries = Object.entries(raw);
  if (entries.length > MAX_ENTRIES) {
    sink.push('block', 'RULE_PROVIDERS_TOO_MANY', 0, 'rule-providers 条目超过上限，已阻断。');
    return providers;
  }
  for (const [rawName, declaration] of entries) {
    const name = rawName.trim();
    if (!name) continue;
    providers.set(name, parseStashRuleProvider(declaration, sink));
  }
  return providers;
}

/** Proxy-provider keys only: the bodies hold node credentials and stay unread. */
function readProxyProviderNames(raw: unknown): Set<string> {
  const names = new Set<string>();
  if (!isPlainObject(raw)) return names;
  for (const key of Object.keys(raw)) {
    const trimmed = key.trim();
    if (trimmed) names.add(trimmed);
  }
  return names;
}

function parseStashGroups(raw: unknown, sink: Sink): NativeYamlJsonGroup[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    sink.push('block', 'PROXY_GROUPS_SHAPE', 0, 'proxy-groups 不是数组，无法解析分组结构。');
    return [];
  }
  if (raw.length > MAX_ENTRIES) {
    sink.push('block', 'PROXY_GROUPS_TOO_MANY', 0, 'proxy-groups 条目超过上限，已阻断。');
    return [];
  }

  const groups: NativeYamlJsonGroup[] = [];
  const names = new Set<string>();

  raw.forEach((entry, index) => {
    const line = index + 1;
    if (!isPlainObject(entry)) {
      sink.push('block', 'GROUP_SHAPE', line, 'proxy-groups 第 ' + line + ' 项不是映射对象，已阻断该分组。');
      return;
    }

    const rawName = entry.name;
    if (typeof rawName !== 'string' || !rawName.trim()) {
      sink.push('block', 'GROUP_MISSING_NAME', line, 'proxy-groups 第 ' + line + ' 项缺少名称，已阻断该分组。');
      return;
    }
    const name = rawName.trim();
    if (names.has(name)) {
      sink.push(
        'block',
        'GROUP_DUPLICATE_NAME',
        line,
        'proxy-groups 第 ' + line + ' 项名称与前面重复，已阻断该分组（不猜测合并语义）。',
      );
      return;
    }
    names.add(name);

    const rawType = entry.type;
    const type = typeof rawType === 'string' ? rawType.trim().toLowerCase() : '';
    if (!type) {
      sink.push('block', 'GROUP_MISSING_TYPE', line, 'proxy-groups 第 ' + line + ' 项缺少 type，已阻断该分组。');
      return;
    }
    if (!STASH_GROUP_TYPES.has(type)) {
      const known = STASH_UNSUPPORTED_GROUP_TYPES.has(type);
      sink.push(
        'block',
        known ? 'GROUP_TYPE_UNSUPPORTED' : 'GROUP_TYPE_UNKNOWN',
        line,
        'proxy-groups 第 ' + line + ' 项的分组类型不在 select / url-test / fallback 之内，已阻断该分组（不降级猜测）。',
      );
      return;
    }
    const groupType = type as NativeYamlJsonGroupType;

    const dynamicKey = STASH_DYNAMIC_GROUP_KEYS.find(
      (key) => entry[key] !== undefined && !['use', 'filter', 'exclude-filter', 'include-all'].includes(key),
    );
    if (dynamicKey) {
      sink.push(
        'block',
        'GROUP_DYNAMIC_CANDIDATES',
        line,
        'proxy-groups 第 ' + line + ' 项用 ' + dynamicKey + ' 在运行时计算成员，静态契约无法表达，已阻断该分组。',
      );
      return;
    }

    const rawMembers = entry.proxies ?? (entry.use !== undefined || entry['include-all'] === true ? [] : undefined);
    if (!Array.isArray(rawMembers)) {
      sink.push(
        'block',
        'GROUP_MISSING_CANDIDATES',
        line,
        'proxy-groups 第 ' + line + ' 项缺少 proxies 成员列表，已阻断该分组。',
      );
      return;
    }
    const candidates: string[] = [];
    for (const member of rawMembers) {
      if (typeof member !== 'string' || !member.trim()) {
        sink.push(
          'block',
          'GROUP_CANDIDATE_INVALID',
          line,
          'proxy-groups 第 ' + line + ' 项含无法识别的成员条目，已阻断该分组（不回显取值）。',
        );
        return;
      }
      candidates.push(member.trim());
    }
    if (candidates.length === 0 && !Array.isArray(entry.use) && entry['include-all'] !== true) {
      sink.push('block', 'GROUP_NO_CANDIDATES', line, 'proxy-groups 第 ' + line + ' 项没有任何成员，已阻断该分组。');
      return;
    }

    const test: NativeYamlJsonGroupTest = {};
    if (entry.lazy !== undefined) {
      if (typeof entry.lazy !== 'boolean') {
        sink.push('block', 'GROUP_LAZY_INVALID', line, '探测 lazy 参数必须为布尔值。');
        return;
      }
      test.stashLazy = entry.lazy;
    }
    const rawUrl = entry.url;
    if (rawUrl !== undefined) {
      if (typeof rawUrl === 'string' && /^https?:\/\//i.test(rawUrl.trim())) {
        test.url = rawUrl.trim();
      } else {
        sink.push(
          'warning',
          'GROUP_TEST_URL_INVALID',
          line,
          'proxy-groups 第 ' + line + ' 项的健康检查地址不是 http(s) 地址，已忽略（不回显取值）。',
        );
      }
    }
    const intervalSec = readIntervalSeconds(entry.interval, line, sink, 'GROUP_INTERVAL');
    if (intervalSec !== null) test.intervalSec = intervalSec;
    const toleranceMs = readToleranceMs(entry.tolerance, line, sink, 'GROUP_TOLERANCE');
    if (toleranceMs !== null) test.toleranceMs = toleranceMs;

    let effectiveTest: NativeYamlJsonGroupTest | undefined;
    if (hasGroupTest(test)) {
      if (groupType === 'select') {
        sink.push(
          'warning',
          'GROUP_TEST_ON_SELECT',
          line,
          'proxy-groups 第 ' + line + ' 项是 select 分组，健康检查参数不参与路由，已忽略。',
        );
      } else {
        effectiveTest = test;
      }
    }

    const extras = Object.keys(entry).filter((key) => !STASH_GROUP_KEYS.has(key));
    if (extras.length > 0) {
      sink.push(
        'warning',
        'GROUP_EXTRA_KEYS_IGNORED',
        line,
        'proxy-groups 第 ' + line + ' 项含 ' + extras.length + ' 个未建模参数，已忽略（不回显取值）。',
      );
    }

    if (
      entry.use !== undefined &&
      (!Array.isArray(entry.use) || entry.use.some((item) => typeof item !== 'string' || !item.trim()))
    ) {
      sink.push('block', 'GROUP_PROVIDER_SHAPE', line, '节点提供者引用格式无效。');
      return;
    }
    if (
      ['filter', 'exclude-filter'].some(
        (key) => entry[key] !== undefined && (typeof entry[key] !== 'string' || String(entry[key]).length > 512),
      )
    ) {
      sink.push('block', 'GROUP_FILTER_SHAPE', line, '节点筛选表达式无效或过长。');
      return;
    }
    groups.push({
      name,
      type: groupType,
      candidates,
      line,
      ...(typeof entry.filter === 'string' ? { filter: entry.filter } : {}),
      ...(typeof entry['exclude-filter'] === 'string' ? { excludeFilter: entry['exclude-filter'] } : {}),
      ...(Array.isArray(entry.use) ? { sourceProviders: entry.use as string[] } : {}),
      ...(entry['include-all'] === true ? { includeAll: true } : {}),
      ...(effectiveTest ? { test: effectiveTest } : {}),
    });
  });

  return groups;
}

function isKnownPolicy(
  policy: string,
  groupNames: ReadonlySet<string>,
  proxyProviderNames: ReadonlySet<string>,
): boolean {
  if (groupNames.has(policy)) return true;
  if (proxyProviderNames.has(policy)) return true;
  return BUILTIN_POLICIES.has(policy.toUpperCase());
}

type StashRulesOutcome = {
  rules: NativeYamlJsonRule[];
  referencedProviders: Set<string>;
};

function parseStashRules(
  raw: unknown,
  providers: ReadonlyMap<string, StashRuleProvider>,
  groupNames: ReadonlySet<string>,
  proxyProviderNames: ReadonlySet<string>,
  sink: Sink,
): StashRulesOutcome {
  const rules: NativeYamlJsonRule[] = [];
  const referencedProviders = new Set<string>();

  if (raw === undefined) {
    sink.push('warning', 'RULES_MISSING', 0, 'profile 未声明 rules，规则链为空，兜底策略需下游决定。');
    return { rules, referencedProviders };
  }
  if (!Array.isArray(raw)) {
    sink.push('block', 'RULES_SHAPE', 0, 'rules 不是数组，规则顺序无法确定，已阻断规则链。');
    return { rules, referencedProviders };
  }
  if (raw.length > MAX_ENTRIES) {
    sink.push('block', 'RULES_TOO_MANY', 0, 'rules 条目超过上限，已阻断规则链。');
    return { rules, referencedProviders };
  }

  let finalSeen = false;

  raw.forEach((entry, index) => {
    const line = index + 1;
    if (finalSeen) {
      sink.push('block', 'RULE_AFTER_FINAL', line, '第 ' + line + ' 条规则位于兜底规则之后，无法等价交付。');
      return;
    }
    if (typeof entry !== 'string') {
      sink.push('block', 'RULE_SHAPE', line, '第 ' + line + ' 条规则不是字符串，已阻断该规则。');
      return;
    }
    const text = entry.trim();
    if (!text) {
      sink.push('block', 'RULE_EMPTY', line, '第 ' + line + ' 条规则为空，已阻断该规则。');
      return;
    }

    const parts = splitTopLevelCommas(text).map((part) => part.trim());
    const head = (parts[0] ?? '').toUpperCase();
    if (!head) {
      sink.push('block', 'RULE_MALFORMED', line, '第 ' + line + ' 条规则缺少类型，已阻断该规则。');
      return;
    }

    if (head === 'MATCH' || head === 'FINAL') {
      if (head === 'FINAL') {
        sink.push(
          'warning',
          'NON_NATIVE_FINAL_KEYWORD',
          line,
          '第 ' + line + ' 条规则使用 FINAL 关键字，已按 Stash 的 MATCH 兜底语义处理。',
        );
      }
      finalSeen = true;
      const policy = (parts[1] ?? '').trim();
      const extras = parts.slice(2).filter((part) => part.length > 0);
      if (!policy) {
        sink.push(
          'block',
          'RULE_MISSING_POLICY',
          line,
          '第 ' + line + ' 条兜底规则缺少目标策略，已阻断（不猜测默认策略）。',
        );
        return;
      }
      if (extras.length > 0) {
        sink.push(
          'warning',
          'RULE_UNKNOWN_OPTION',
          line,
          '第 ' + line + ' 条兜底规则含未识别附加项，未映射（不回显取值）。',
        );
      }
      if (!isKnownPolicy(policy, groupNames, proxyProviderNames)) {
        sink.push(
          'warning',
          'RULE_POLICY_UNKNOWN',
          line,
          '第 ' + line + ' 条兜底规则指向未声明的策略名，已保留原值（不回显）。',
        );
      }
      rules.push({ kind: 'local', line, type: 'FINAL', value: '', policy });
      return;
    }

    if (STASH_LOGIC_RULE_TYPES.has(head)) {
      sink.push(
        'block',
        'LOGIC_RULE_UNSUPPORTED',
        line,
        '第 ' + line + ' 条是逻辑组合规则，无法映射为单条原子规则，已阻断（不拆分、不丢弃）。',
      );
      return;
    }
    if (!STASH_LOCAL_RULE_TYPES.has(head) && head !== 'RULE-SET') {
      sink.push(
        'block',
        'RULE_TYPE_UNSUPPORTED',
        line,
        '第 ' + line + ' 条规则的类型未建模，已阻断该规则（不猜测语义）。',
      );
      return;
    }

    const value = (parts[1] ?? '').trim();
    const policy = (parts[2] ?? '').trim();
    const options = parts.slice(3).filter((part) => part.length > 0);
    if (!value) {
      sink.push('block', 'RULE_MISSING_VALUE', line, '第 ' + line + ' 条规则缺少匹配值，已阻断该规则。');
      return;
    }
    if (!policy) {
      sink.push('block', 'RULE_MISSING_POLICY', line, '第 ' + line + ' 条规则缺少目标策略，已阻断该规则。');
      return;
    }
    if (!isKnownPolicy(policy, groupNames, proxyProviderNames)) {
      sink.push(
        'warning',
        'RULE_POLICY_UNKNOWN',
        line,
        '第 ' + line + ' 条规则指向未声明的策略名，已保留原值（不回显）。',
      );
    }

    if (head === 'RULE-SET') {
      if (options.some((option) => option.toLowerCase() !== 'no-resolve')) {
        sink.push(
          'block',
          'RULE_MULTIPLE_PROVIDERS_UNSUPPORTED',
          line,
          '第 ' + line + ' 条 RULE-SET 规则附带额外参数（多规则集或附加选项），无法等价表达，已阻断该规则。',
        );
        return;
      }
      referencedProviders.add(value);
      const provider = providers.get(value);
      if (!provider) {
        sink.push(
          'block',
          'RULE_PROVIDER_UNKNOWN',
          line,
          '第 ' + line + ' 条 RULE-SET 规则引用了未声明的规则集，已阻断该规则。',
        );
        return;
      }
      if (!provider.ok) {
        sink.push(
          'block',
          'RULE_PROVIDER_UNUSABLE',
          line,
          '第 ' + line + ' 条 RULE-SET 规则引用的规则集已被阻断，无法建立远程绑定。',
        );
        return;
      }
      rules.push({
        kind: 'remote',
        line,
        type: 'RULE-SET',
        value: provider.url,
        policy,
        behavior: provider.behavior,
        ...(options.some((option) => option.toLowerCase() === 'no-resolve') ? { noResolve: true } : {}),
        ...(provider.intervalSec !== undefined ? { intervalSec: provider.intervalSec } : {}),
        ...(provider.format ? { format: provider.format } : {}),
      });
      return;
    }

    let noResolve = false;
    let unknownOption = false;
    for (const option of options) {
      if (option.toLowerCase() === 'no-resolve') {
        noResolve = true;
        if (!NO_RESOLVE_RULE_TYPES.has(head)) {
          sink.push(
            'warning',
            'RULE_NO_RESOLVE_UNUSUAL',
            line,
            '第 ' + line + ' 条 ' + head + ' 规则带 no-resolve，该类型通常不使用此参数，已原样保留。',
          );
        }
        continue;
      }
      unknownOption = true;
    }
    if (unknownOption) {
      sink.push(
        'block',
        'RULE_OPTION_UNSUPPORTED',
        line,
        '第 ' + line + ' 条规则含未建模选项，丢弃会改变语义，已阻断该规则。',
      );
      return;
    }

    if (head === 'GEOSITE') {
      sink.push(
        'warning',
        'GEOSITE_LEGACY_DATASET',
        line,
        '第 ' + line + ' 条 GEOSITE 规则沿用历史 geosite 数据集语义，与现代 SRS 规则集不是同一份数据，需按版本核对。',
      );
    }
    if (head === 'GEOIP') {
      sink.push(
        'warning',
        'GEOIP_LEGACY_DATASET',
        line,
        '第 ' + line + ' 条 GEOIP 规则沿用历史 GeoIP 数据集语义，与现代 SRS 规则集不是同一份数据，需按版本核对。',
      );
    }

    rules.push({
      kind: 'local',
      line,
      type: head,
      value,
      policy,
      ...(noResolve ? { noResolve: true } : {}),
    });
  });

  return { rules, referencedProviders };
}

const STASH_PROFILE_KEYS: ReadonlySet<string> = new Set([
  'proxies',
  'proxy-groups',
  'proxy-providers',
  'rule-providers',
  'rules',
]);

function parseStash(source: string, sink: Sink): NativeYamlJsonParseResult {
  let parsed: unknown;
  try {
    parsed = parseYaml(source, { maxAliasCount: 50, merge: true, logLevel: 'error' }) as unknown;
  } catch (error) {
    sink.push(
      'block',
      'YAML_PARSE_FAILED',
      yamlErrorLine(error),
      '受限 YAML 解析失败，已阻断（不回显原文；仅支持映射、序列与标量，不支持锚点、别名与多文档）。',
    );
    return emptyResult('stash', sink);
  }

  if (parsed === null || parsed === undefined) {
    sink.push('block', 'PROFILE_EMPTY', 0, 'profile 为空，已阻断。');
    return emptyResult('stash', sink);
  }

  const structure = inspectStructure(parsed, MAX_STRUCTURE_DEPTH);
  if (structure.tooDeep) {
    sink.push(
      'block',
      'YAML_TOO_DEEP',
      0,
      'profile 嵌套层级超过 ' + MAX_STRUCTURE_DEPTH + ' 层，已阻断（防止别名/深嵌套放大）。',
    );
    return emptyResult('stash', sink);
  }
  // Anchors are refused above; a shared subtree here means an alias slipped
  // through the textual scan, so it is still a block, never an expansion.
  if (structure.sharedReference) {
    sink.push('info', 'YAML_ALIAS_RESOLVED', 0, 'YAML 别名已在受限展开预算内读取。');
  }

  if (!isPlainObject(parsed)) {
    sink.push('block', 'PROFILE_SHAPE', 0, 'profile 根节点不是映射对象，无法按 Stash 结构校验。');
    return emptyResult('stash', sink);
  }
  const profile = parsed;

  if (profile.proxies !== undefined && !Array.isArray(profile.proxies)) {
    sink.push('warning', 'PROXIES_SHAPE', 0, 'proxies 不是数组，节点列表结构无法核对；节点内容不解析。');
  }
  const nodeCount = Array.isArray(profile.proxies) ? profile.proxies.length : 0;
  if (nodeCount > 0) {
    sink.push('info', 'NODES_IGNORED', 0, 'proxies 含 ' + nodeCount + ' 个节点，内容不解析、不回显。');
  }

  const proxyProviderNames = readProxyProviderNames(profile['proxy-providers']);
  if (profile['proxy-providers'] !== undefined) {
    sink.push(
      'info',
      'PROXY_PROVIDERS_IGNORED',
      0,
      'proxy-providers 只取名称用于策略引用核对，来源与凭据内容一律不解析、不回显。',
    );
  }

  const providers = parseStashRuleProviders(profile['rule-providers'], sink);
  const groups = parseStashGroups(profile['proxy-groups'], sink);
  const groupNames = new Set(groups.map((group) => group.name));
  const outcome = parseStashRules(profile.rules, providers, groupNames, proxyProviderNames, sink);

  const unused = [...providers.keys()].filter((name) => !outcome.referencedProviders.has(name));
  if (unused.length > 0) {
    sink.push(
      'info',
      'RULE_PROVIDER_UNUSED',
      0,
      'rule-providers 有 ' + unused.length + ' 项未被活跃路由引用，未进入规则链。',
    );
  }

  const extras = Object.keys(profile).filter((key) => !STASH_PROFILE_KEYS.has(key));
  if (extras.length > 0) {
    sink.push(
      'info',
      'PROFILE_KEYS_IGNORED',
      0,
      'profile 含 ' + extras.length + ' 个未建模的顶层键（端口、DNS、TUN 等），本次不解析、不回显。',
    );
  }

  return {
    client: 'stash',
    groups,
    rules: outcome.rules,
    diagnostics: sink.list(),
  };
}

/* ------------------------------------------------------------------------- *
 * sing-box (strict JSON)
 * ------------------------------------------------------------------------- */

const SINGBOX_TOP_KEYS: ReadonlySet<string> = new Set([
  'log',
  'dns',
  'ntp',
  'inbounds',
  'outbounds',
  'route',
  'experimental',
]);

const SINGBOX_GROUP_TYPES: Readonly<Record<string, NativeYamlJsonGroupType>> = {
  selector: 'select',
  urltest: 'url-test',
};

/** Outbound types that are policies, not nodes: only their tag is meaningful. */
const SINGBOX_BUILTIN_OUTBOUND_TYPES: ReadonlySet<string> = new Set(['direct', 'block']);

const SINGBOX_GROUP_KEYS: ReadonlySet<string> = new Set([
  'type',
  'tag',
  'outbounds',
  'default',
  'url',
  'interval',
  'tolerance',
  'idle_timeout',
  'interrupt_exist_connections',
]);

/**
 * Route conditions whose meaning is exactly (key, value, outbound). Anything
 * else - booleans such as ip_is_private, nested conditions, actions - blocks.
 */
const SINGBOX_SIMPLE_RULE_KEYS: ReadonlySet<string> = new Set([
  'domain',
  'domain_suffix',
  'domain_keyword',
  'domain_regex',
  'geosite',
  'ip_cidr',
  'source_ip_cidr',
  'geoip',
  'port',
  'port_range',
  'source_port',
  'source_port_range',
  'network',
  'protocol',
  'process_name',
  'process_path',
  'package_name',
]);

const SINGBOX_RULE_SET_KEYS: ReadonlySet<string> = new Set([
  'tag',
  'type',
  'format',
  'url',
  'path',
  'update_interval',
  'download_detour',
  'http_client',
  'headers',
]);

const SINGBOX_ROUTE_KEYS: ReadonlySet<string> = new Set(['rules', 'rule_set', 'final']);

type RawOutbound = {
  line: number;
  tag: string;
  type: string;
  entry: Record<string, unknown>;
};

function collectOutbounds(raw: unknown, sink: Sink): RawOutbound[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    sink.push('block', 'OUTBOUNDS_SHAPE', 0, 'outbounds 不是数组，无法解析出站结构。');
    return [];
  }
  if (raw.length > MAX_ENTRIES) {
    sink.push('block', 'OUTBOUNDS_TOO_MANY', 0, 'outbounds 条目超过上限，已阻断。');
    return [];
  }

  const items: RawOutbound[] = [];
  const tags = new Set<string>();

  raw.forEach((entry, index) => {
    const line = index + 1;
    if (!isPlainObject(entry)) {
      sink.push('block', 'OUTBOUND_SHAPE', line, 'outbounds 第 ' + line + ' 项不是对象，已阻断该项。');
      return;
    }
    const rawTag = entry.tag;
    if (typeof rawTag !== 'string' || !rawTag.trim()) {
      sink.push(
        'block',
        'OUTBOUND_MISSING_TAG',
        line,
        'outbounds 第 ' + line + ' 项缺少标签，引用无法解析，已阻断该项。',
      );
      return;
    }
    const tag = rawTag.trim();
    if (tags.has(tag)) {
      sink.push(
        'block',
        'OUTBOUND_DUPLICATE_TAG',
        line,
        'outbounds 第 ' + line + ' 项标签与前面重复，已阻断该项（不猜测覆盖顺序）。',
      );
      return;
    }
    tags.add(tag);

    const rawType = entry.type;
    if (typeof rawType !== 'string' || !rawType.trim()) {
      sink.push('block', 'OUTBOUND_MISSING_TYPE', line, 'outbounds 第 ' + line + ' 项缺少 type，已阻断该项。');
      return;
    }
    items.push({
      line,
      tag,
      type: rawType.trim().toLowerCase(),
      entry,
    });
  });

  return items;
}

function parseSingBoxGroups(
  items: readonly RawOutbound[],
  tags: ReadonlySet<string>,
  sink: Sink,
): NativeYamlJsonGroup[] {
  const groups: NativeYamlJsonGroup[] = [];
  let nodeCount = 0;
  let builtinCount = 0;

  for (const item of items) {
    const groupType = SINGBOX_GROUP_TYPES[item.type];
    if (!groupType) {
      if (SINGBOX_BUILTIN_OUTBOUND_TYPES.has(item.type)) builtinCount += 1;
      else nodeCount += 1;
      continue;
    }

    const rawMembers = item.entry.outbounds;
    if (!Array.isArray(rawMembers)) {
      sink.push(
        'block',
        'GROUP_MISSING_CANDIDATES',
        item.line,
        'outbounds 第 ' + item.line + ' 项缺少 outbounds 成员列表，已阻断该分组。',
      );
      continue;
    }

    const candidates: string[] = [];
    let broken = false;
    for (const member of rawMembers) {
      if (typeof member !== 'string' || !member.trim()) {
        sink.push(
          'block',
          'GROUP_CANDIDATE_INVALID',
          item.line,
          'outbounds 第 ' + item.line + ' 项含无法识别的成员条目，已阻断该分组（不回显取值）。',
        );
        broken = true;
        break;
      }
      const memberTag = member.trim();
      if (!tags.has(memberTag)) {
        sink.push(
          'block',
          'OUTBOUND_MISSING_REFERENCE',
          item.line,
          'outbounds 第 ' + item.line + ' 项引用了未声明的出站标签，已阻断该分组。',
        );
        broken = true;
        break;
      }
      candidates.push(memberTag);
    }
    if (broken) continue;
    if (candidates.length === 0) {
      sink.push(
        'block',
        'GROUP_NO_CANDIDATES',
        item.line,
        'outbounds 第 ' + item.line + ' 项没有任何成员，已阻断该分组。',
      );
      continue;
    }

    if (item.type === 'selector') {
      const rawDefault = item.entry.default;
      if (rawDefault !== undefined) {
        if (typeof rawDefault !== 'string' || !candidates.includes(rawDefault.trim())) {
          sink.push(
            'block',
            'SELECTOR_DEFAULT_INVALID',
            item.line,
            'outbounds 第 ' + item.line + ' 项 selector 的 default 不在候选列表内，已阻断该分组。',
          );
          continue;
        }
      }
    }

    const test: NativeYamlJsonGroupTest = {};
    const rawUrl = item.entry.url;
    if (rawUrl !== undefined) {
      if (typeof rawUrl === 'string' && /^https?:\/\//i.test(rawUrl.trim())) {
        test.url = rawUrl.trim();
      } else {
        sink.push(
          'warning',
          'GROUP_TEST_URL_INVALID',
          item.line,
          'outbounds 第 ' + item.line + ' 项的健康检查地址不是 http(s) 地址，已忽略（不回显取值）。',
        );
      }
    }
    const intervalSec = readIntervalSeconds(item.entry.interval, item.line, sink, 'GROUP_INTERVAL');
    if (intervalSec !== null) test.intervalSec = intervalSec;
    const toleranceMs = readToleranceMs(item.entry.tolerance, item.line, sink, 'GROUP_TOLERANCE');
    if (toleranceMs !== null) test.toleranceMs = toleranceMs;

    let effectiveTest: NativeYamlJsonGroupTest | undefined;
    if (hasGroupTest(test)) {
      if (groupType === 'select') {
        sink.push(
          'warning',
          'GROUP_TEST_ON_SELECT',
          item.line,
          'outbounds 第 ' + item.line + ' 项是 selector，健康检查参数不参与路由，已忽略。',
        );
      } else {
        effectiveTest = test;
      }
    }

    const extras = Object.keys(item.entry).filter((key) => !SINGBOX_GROUP_KEYS.has(key));
    if (extras.length > 0) {
      sink.push(
        'warning',
        'GROUP_EXTRA_KEYS_IGNORED',
        item.line,
        'outbounds 第 ' + item.line + ' 项含 ' + extras.length + ' 个未建模参数，已忽略（不回显取值）。',
      );
    }

    groups.push({
      name: item.tag,
      type: groupType,
      candidates,
      line: item.line,
      ...(effectiveTest ? { test: effectiveTest } : {}),
    });
  }

  if (nodeCount > 0) {
    sink.push(
      'info',
      'NODE_OUTBOUNDS_IGNORED',
      0,
      'outbounds 含 ' + nodeCount + ' 个节点出站（订阅/凭据内容），不解析、不回显、不执行。',
    );
  }
  if (builtinCount > 0) {
    sink.push(
      'info',
      'BUILTIN_OUTBOUNDS',
      0,
      'outbounds 含 ' + builtinCount + ' 个内建出站（direct/block），只保留其标签语义。',
    );
  }

  return groups;
}

type SingBoxRuleSet = {
  /** Url and format resolved; the binding can be referenced without loss. */
  ok: boolean;
  url?: string;
  format: 'source' | 'binary';
  intervalSec?: number;
};

function parseSingBoxRuleSets(
  raw: unknown,
  outboundTags: ReadonlySet<string>,
  sink: Sink,
): Map<string, SingBoxRuleSet> {
  const ruleSets = new Map<string, SingBoxRuleSet>();
  if (raw === undefined) return ruleSets;
  if (!Array.isArray(raw)) {
    sink.push('block', 'RULE_SET_SHAPE', 0, 'route.rule_set 不是数组，远程规则集引用无法解析。');
    return ruleSets;
  }
  if (raw.length > MAX_ENTRIES) {
    sink.push('block', 'RULE_SET_TOO_MANY', 0, 'route.rule_set 条目超过上限，已阻断。');
    return ruleSets;
  }

  for (const entry of raw) {
    if (!isPlainObject(entry)) {
      sink.push('block', 'RULE_SET_ENTRY_SHAPE', 0, 'route.rule_set 含非对象条目，已阻断该规则集。');
      continue;
    }
    const rawTag = entry.tag;
    if (typeof rawTag !== 'string' || !rawTag.trim()) {
      sink.push('block', 'RULE_SET_MISSING_TAG', 0, 'route.rule_set 含缺少 tag 的条目，引用无法解析，已阻断该规则集。');
      continue;
    }
    const tag = rawTag.trim();
    if (ruleSets.has(tag)) {
      sink.push(
        'block',
        'RULE_SET_DUPLICATE_TAG',
        0,
        'route.rule_set 中出现重复 tag，已阻断该规则集（不猜测覆盖顺序）。',
      );
      continue;
    }

    const blocked: SingBoxRuleSet = { ok: false, format: 'source' };
    const rawType = entry.type;
    const type = typeof rawType === 'string' ? rawType.trim().toLowerCase() : '';
    if (type !== 'remote') {
      const code =
        type === 'local'
          ? 'RULE_SET_LOCAL_FORBIDDEN'
          : type === 'inline'
            ? 'RULE_SET_INLINE_UNSUPPORTED'
            : 'RULE_SET_TYPE_UNSUPPORTED';
      sink.push(
        'block',
        code,
        0,
        'route.rule_set 仅支持 type: remote 的远程来源；本地文件与内联规则集被阻断，且从不读取本地文件。',
      );
      ruleSets.set(tag, blocked);
      continue;
    }

    const url = readRemoteUrl(entry.url, 0, sink, 'RULE_SET');
    if (!url) {
      ruleSets.set(tag, blocked);
      continue;
    }

    const rawFormat = entry.format;
    let format: 'source' | 'binary' | null;
    if (rawFormat !== undefined) {
      const candidate = typeof rawFormat === 'string' ? rawFormat.trim().toLowerCase() : '';
      if (candidate !== 'source' && candidate !== 'binary') {
        sink.push(
          'block',
          'RULE_SET_FORMAT_UNSUPPORTED',
          0,
          'route.rule_set 的 format 不是 source / binary，已阻断该规则集。',
        );
        ruleSets.set(tag, blocked);
        continue;
      }
      format = candidate;
    } else if (url.toLowerCase().endsWith('.srs')) {
      format = 'binary';
    } else if (url.toLowerCase().endsWith('.json')) {
      format = 'source';
    } else {
      sink.push(
        'block',
        'RULE_SET_FORMAT_UNKNOWN',
        0,
        'route.rule_set 未声明 format 且地址后缀无法识别 source(.json) / binary(.srs)，已阻断该规则集。',
      );
      ruleSets.set(tag, blocked);
      continue;
    }

    if (format === 'binary' && !url.toLowerCase().endsWith('.srs')) {
      sink.push(
        'block',
        'RULE_SET_BINARY_URL_MISMATCH',
        0,
        '规则集声明为 binary，但地址不是已核对的 .srs 源，已阻断（不用 mrs / text 伪装）。',
      );
      ruleSets.set(tag, blocked);
      continue;
    }
    if (format === 'source' && !url.toLowerCase().endsWith('.json')) {
      sink.push(
        'warning',
        'RULE_SET_SOURCE_URL_UNVERIFIED',
        0,
        '规则集声明为 source，但地址后缀不是 .json，格式需人工核对。',
      );
    }

    const intervalSec = readIntervalSeconds(entry.update_interval, 0, sink, 'RULE_SET_INTERVAL');

    const rawDetour = entry.download_detour;
    if (rawDetour !== undefined) {
      if (typeof rawDetour !== 'string' || !outboundTags.has(rawDetour.trim())) {
        sink.push(
          'warning',
          'DOWNLOAD_DETOUR_UNKNOWN',
          0,
          '规则集下载出站未定义，仅影响下载链路、不影响路由，已提示。',
        );
      }
    }

    const extras = Object.keys(entry).filter((key) => !SINGBOX_RULE_SET_KEYS.has(key));
    if (extras.length > 0) {
      sink.push(
        'warning',
        'RULE_SET_EXTRA_KEYS_IGNORED',
        0,
        '规则集含 ' + extras.length + ' 个未建模参数，已忽略（不回显取值）。',
      );
    }

    ruleSets.set(tag, {
      ok: true,
      url,
      format,
      ...(intervalSec !== null ? { intervalSec } : {}),
    });
  }

  return ruleSets;
}

/** Normalizes a rule condition value into an ordered list of strings. */
function readConditionValues(raw: unknown): string[] | null {
  if (typeof raw === 'string') {
    const value = raw.trim();
    return value ? [value] : [];
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) return [String(raw)];
  if (!Array.isArray(raw)) return null;
  const values: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const value = item.trim();
      if (!value) return null;
      values.push(value);
      continue;
    }
    if (typeof item === 'number' && Number.isFinite(item)) {
      values.push(String(item));
      continue;
    }
    return null;
  }
  return values;
}

type SingBoxRouteOutcome = {
  rules: NativeYamlJsonRule[];
  referencedRuleSets: Set<string>;
};

function parseSingBoxRoute(raw: unknown, outboundTags: ReadonlySet<string>, sink: Sink): SingBoxRouteOutcome {
  const rules: NativeYamlJsonRule[] = [];
  const referencedRuleSets = new Set<string>();

  if (raw === undefined) {
    sink.push('warning', 'ROUTE_MISSING', 0, 'route 缺失，只有分组结构，没有可解析的路由规则。');
    return { rules, referencedRuleSets };
  }
  if (!isPlainObject(raw)) {
    sink.push('block', 'ROUTE_SHAPE', 0, 'route 不是对象，路由结构无法校验，已阻断规则链。');
    return { rules, referencedRuleSets };
  }

  // Legacy Geo data lives in local files referenced from route.geoip /
  // route.geosite; those dependencies are unauthorized and never read.
  const geoDependency = raw.geoip !== undefined || raw.geosite !== undefined;
  if (geoDependency) {
    sink.push(
      'block',
      'ROUTE_GEO_DEPENDENCY_UNSUPPORTED',
      0,
      'route.geoip / route.geosite 依赖本地 Geo 数据文件，未获授权且不读取，相关规则与历史 Geo 数据一并阻断。',
    );
  }

  const ruleSets = parseSingBoxRuleSets(raw.rule_set, outboundTags, sink);

  const rawRules = raw.rules;
  if (rawRules !== undefined && !Array.isArray(rawRules)) {
    sink.push('block', 'RULE_LIST_SHAPE', 0, 'route.rules 不是数组，规则顺序无法确定，已阻断规则链。');
    return { rules, referencedRuleSets };
  }
  let entries: unknown[] = Array.isArray(rawRules) ? rawRules : [];
  if (entries.length > MAX_ENTRIES) {
    sink.push('block', 'RULE_LIST_TOO_MANY', 0, 'route.rules 条目超过上限，已阻断规则链。');
    entries = [];
  }

  entries.forEach((entry, index) => {
    const line = index + 1;
    if (!isPlainObject(entry)) {
      sink.push('block', 'RULE_SHAPE', line, 'route.rules 第 ' + line + ' 条不是对象，已阻断该规则。');
      return;
    }

    if (entry.type === 'logical') {
      sink.push(
        'block',
        'LOGIC_RULE_UNSUPPORTED',
        line,
        'route.rules 第 ' + line + ' 条是 logical 组合规则，无法映射为单条原子规则，已阻断（不拆分）。',
      );
      return;
    }

    const rawAction = entry.action;
    const keys = Object.keys(entry);
    if (
      (index === 0 && rawAction === 'sniff' && keys.length === 1) ||
      (index === 1 && rawAction === 'hijack-dns' && entry.protocol === 'dns' && keys.length === 2)
    ) {
      sink.push('info', 'SINGBOX_FULL_CONFIG_PREFIX', line, '该动作由完整配置输出在同一位置生成。');
      return;
    }
    if (
      rawAction === 'resolve' &&
      keys.every((key) => ['action', 'strategy'].includes(key)) &&
      ['prefer_ipv4', 'prefer_ipv6', 'ipv4_only', 'ipv6_only'].includes(String(entry.strategy))
    ) {
      rules.push({ kind: 'local', type: 'SINGBOX_RESOLVE', value: String(entry.strategy), policy: '', line });
      return;
    }
    if (
      entry.ip_is_private === true &&
      keys.length === 2 &&
      typeof entry.outbound === 'string' &&
      outboundTags.has(entry.outbound)
    ) {
      rules.push({ kind: 'local', type: 'GEOIP', value: 'private', policy: entry.outbound, line });
      return;
    }
    if (rawAction !== undefined) {
      if (typeof rawAction !== 'string' || rawAction.trim().toLowerCase() !== 'route') {
        sink.push(
          'block',
          'RULE_ACTION_UNSUPPORTED',
          line,
          'route.rules 第 ' + line + ' 条使用非 route 动作（reject / hijack-dns 等），不在本轮契约内，已阻断该规则。',
        );
        return;
      }
    }

    if (entry.invert === true) {
      sink.push(
        'block',
        'RULE_INVERT_UNSUPPORTED',
        line,
        'route.rules 第 ' + line + ' 条使用 invert 取反，无法等价表达，已阻断该规则。',
      );
      return;
    }

    const conditionKeys = Object.keys(entry).filter((key) => key !== 'outbound' && key !== 'action');
    if (conditionKeys.length === 0) {
      sink.push(
        'block',
        'RULE_MISSING_CONDITION',
        line,
        'route.rules 第 ' + line + ' 条没有任何匹配条件，已阻断该规则。',
      );
      return;
    }
    if (conditionKeys.length > 1) {
      sink.push(
        'block',
        'RULE_MULTI_CONDITION_UNSUPPORTED',
        line,
        'route.rules 第 ' + line + ' 条带多个不同条件，这是真正的"与"关系，不能拆成独立规则，已阻断该规则。',
      );
      return;
    }

    const conditionKeyRaw = conditionKeys[0];
    const conditionKey = conditionKeyRaw.toLowerCase();
    if (!SINGBOX_SIMPLE_RULE_KEYS.has(conditionKey) && conditionKey !== 'rule_set') {
      sink.push(
        'block',
        'RULE_KEY_UNSUPPORTED',
        line,
        'route.rules 第 ' + line + ' 条使用了未建模的条件字段，已阻断该规则（不猜测语义）。',
      );
      return;
    }

    const rawOutbound = entry.outbound;
    if (typeof rawOutbound !== 'string' || !rawOutbound.trim()) {
      sink.push('block', 'RULE_MISSING_OUTBOUND', line, 'route.rules 第 ' + line + ' 条缺少目标出站，已阻断该规则。');
      return;
    }
    const policy = rawOutbound.trim();
    if (!outboundTags.has(policy)) {
      sink.push(
        'block',
        'OUTBOUND_MISSING_REFERENCE',
        line,
        'route.rules 第 ' + line + ' 条指向未声明的出站标签，已阻断该规则。',
      );
      return;
    }

    const values = readConditionValues(entry[conditionKeyRaw]);
    if (!values) {
      sink.push(
        'block',
        'RULE_CONDITION_VALUE_SHAPE',
        line,
        'route.rules 第 ' + line + ' 条的条件取值不是字符串或字符串数组，已阻断该规则。',
      );
      return;
    }
    if (values.length === 0) {
      sink.push('block', 'RULE_CONDITION_EMPTY', line, 'route.rules 第 ' + line + ' 条的条件没有取值，已阻断该规则。');
      return;
    }

    if (conditionKey === 'rule_set') {
      const usable: SingBoxRuleSet[] = [];
      for (const tag of values) {
        referencedRuleSets.add(tag);
        const ruleSet = ruleSets.get(tag);
        if (!ruleSet) {
          sink.push(
            'block',
            'RULE_SET_UNKNOWN_TAG',
            line,
            'route.rules 第 ' + line + ' 条引用了未声明的规则集，已阻断该规则。',
          );
          return;
        }
        if (!ruleSet.ok || !ruleSet.url) {
          sink.push(
            'block',
            'RULE_SET_UNUSABLE',
            line,
            'route.rules 第 ' + line + ' 条引用的规则集已被阻断，无法建立远程绑定。',
          );
          return;
        }
        usable.push(ruleSet);
      }
      if (values.length > 1) {
        sink.push(
          'info',
          'RULE_VALUES_SPLIT',
          line,
          'route.rules 第 ' +
            line +
            ' 条同一条件含 ' +
            values.length +
            ' 个规则集（"或"关系），已按原顺序拆成共用该序号的独立绑定。',
        );
      }
      for (const ruleSet of usable) {
        rules.push({
          kind: 'remote',
          line,
          type: ruleSet.format === 'binary' ? 'SING_BOX_BINARY' : 'SING_BOX_SOURCE',
          value: ruleSet.url ?? '',
          policy,
          ...(ruleSet.intervalSec !== undefined ? { intervalSec: ruleSet.intervalSec } : {}),
        });
      }
      return;
    }

    if (conditionKey === 'geoip' && geoDependency) {
      sink.push(
        'block',
        'RULE_GEO_DEPENDENCY_UNSUPPORTED',
        line,
        'route.rules 第 ' + line + ' 条依赖历史 GeoIP 数据文件，来源未获授权，已阻断该规则。',
      );
      return;
    }
    if (conditionKey === 'geosite' && geoDependency) {
      sink.push(
        'block',
        'RULE_GEO_DEPENDENCY_UNSUPPORTED',
        line,
        'route.rules 第 ' + line + ' 条依赖历史 GeoSite 数据文件，来源未获授权，已阻断该规则。',
      );
      return;
    }

    if (conditionKey === 'geosite') {
      sink.push(
        'warning',
        'GEOSITE_LEGACY_DATASET',
        line,
        'route.rules 第 ' +
          line +
          ' 条 geosite 条件使用历史 geosite 数据集语义，与现代 SRS 规则集不是同一份数据，需按版本核对。',
      );
    }
    if (conditionKey === 'geoip') {
      sink.push(
        'warning',
        'GEOIP_LEGACY_DATASET',
        line,
        'route.rules 第 ' +
          line +
          ' 条 geoip 条件使用历史 GeoIP 数据集语义，与现代 SRS 规则集不是同一份数据，需按版本核对。',
      );
    }

    if (values.length > 1) {
      sink.push(
        'info',
        'RULE_VALUES_SPLIT',
        line,
        'route.rules 第 ' +
          line +
          ' 条同一条件含 ' +
          values.length +
          ' 个取值（"或"关系），已按原顺序拆成共用该序号的独立规则。',
      );
    }
    for (const value of values) {
      rules.push({
        kind: 'local',
        line,
        type: conditionKey,
        value,
        policy,
      });
    }
  });

  const rawFinal = raw.final;
  const finalLine = entries.length + 1;
  if (rawFinal === undefined) {
    sink.push('warning', 'ROUTE_FINAL_MISSING', 0, 'route.final 缺失，兜底路由需由下游决定。');
  } else if (typeof rawFinal !== 'string' || !rawFinal.trim()) {
    sink.push('block', 'ROUTE_FINAL_INVALID', 0, 'route.final 不是有效标签，兜底路由无法表达，已阻断。');
  } else if (!outboundTags.has(rawFinal.trim())) {
    sink.push('block', 'OUTBOUND_MISSING_REFERENCE', finalLine, 'route.final 指向未声明的出站标签，已阻断兜底规则。');
  } else {
    rules.push({
      kind: 'local',
      line: finalLine,
      type: 'FINAL',
      value: '',
      policy: rawFinal.trim(),
    });
  }

  const unusedRuleSets = [...ruleSets.keys()].filter((tag) => !referencedRuleSets.has(tag));
  if (unusedRuleSets.length > 0) {
    sink.push(
      'info',
      'RULE_SET_UNUSED',
      0,
      'route.rule_set 有 ' + unusedRuleSets.length + ' 项未被活跃路由引用，未进入规则链。',
    );
  }

  const extras = Object.keys(raw).filter((key) => !SINGBOX_ROUTE_KEYS.has(key));
  if (extras.length > 0) {
    sink.push(
      'info',
      'ROUTE_KEYS_IGNORED',
      0,
      'route 含 ' + extras.length + ' 个未建模的键（自动探测、默认解析器等），本次不解析、不回显。',
    );
  }

  return { rules, referencedRuleSets };
}

function parseSingBox(source: string, sink: Sink): NativeYamlJsonParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch {
    sink.push(
      'block',
      'JSON_PARSE_FAILED',
      0,
      '严格 JSON 解析失败，已阻断（不回显原文；sing-box 配置必须是纯 JSON，不接受 YAML）。',
    );
    return emptyResult('sing-box', sink);
  }

  if (!isPlainObject(parsed)) {
    sink.push('block', 'CONFIG_SHAPE', 0, 'sing-box 配置根节点不是对象，无法按对象形状校验。');
    return emptyResult('sing-box', sink);
  }

  const structure = inspectStructure(parsed, MAX_STRUCTURE_DEPTH);
  if (structure.tooDeep) {
    sink.push('block', 'CONFIG_TOO_DEEP', 0, '配置嵌套层级超过 ' + MAX_STRUCTURE_DEPTH + ' 层，已阻断。');
    return emptyResult('sing-box', sink);
  }

  const outbounds = collectOutbounds(parsed.outbounds, sink);
  const outboundTags = new Set(outbounds.map((item) => item.tag));
  const groups = parseSingBoxGroups(outbounds, outboundTags, sink);
  const route = parseSingBoxRoute(parsed.route, outboundTags, sink);

  if (parsed.inbounds !== undefined) {
    sink.push('info', 'INBOUNDS_IGNORED', 0, 'inbounds 含监听地址与认证内容，本次不解析、不回显。');
  }

  const extras = Object.keys(parsed).filter((key) => !SINGBOX_TOP_KEYS.has(key));
  if (extras.length > 0) {
    sink.push('info', 'CONFIG_KEYS_IGNORED', 0, '配置含 ' + extras.length + ' 个未建模的顶层键，本次不解析、不回显。');
  }

  return {
    client: 'sing-box',
    groups,
    rules: route.rules,
    diagnostics: sink.list(),
  };
}

/* ------------------------------------------------------------------------- *
 * Entry point
 * ------------------------------------------------------------------------- */

/**
 * Parses a Stash (restricted YAML) or sing-box (strict JSON) profile into the
 * neutral structural contract. Nothing is mapped, rendered or fetched here.
 */
export function parseNativeYamlJson(text: string, client: NativeYamlJsonClient): NativeYamlJsonParseResult {
  const sink = createDiagnosticSink();
  const source = typeof text === 'string' ? text : '';

  if (source.length > MAX_INPUT_LENGTH) {
    sink.push(
      'block',
      'INPUT_TOO_LARGE',
      0,
      '输入超过 ' + MAX_INPUT_LENGTH + ' 字符上限，已阻断且不返回任何分组或规则。',
    );
    return emptyResult(client, sink);
  }
  if (source.length > LARGE_INPUT_LENGTH) {
    sink.push('warning', 'INPUT_LARGE', 0, '输入超过 ' + LARGE_INPUT_LENGTH + ' 字符，解析结果的展开规模需人工确认。');
  }
  if (!source.trim()) {
    sink.push('block', 'INPUT_EMPTY', 0, '输入为空，已阻断。');
    return emptyResult(client, sink);
  }

  try {
    const parsed = client === 'stash' ? parseStash(source, sink) : parseSingBox(source, sink);
    if (parsed.rules.length > 10000)
      parsed.diagnostics.push({
        severity: 'block',
        code: 'NATIVE_RULE_LIMIT',
        line: 0,
        message: '原生配置超过 10,000 条路由规则上限。',
      });
    return parsed;
  } catch {
    sink.push('block', 'INTERNAL_PARSER_ERROR', 0, '解析器内部异常，已中止且不回显原始内容。');
    return emptyResult(client, sink);
  }
}
