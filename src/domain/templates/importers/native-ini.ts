/**
 * Native INI lexical/structure parser for Quantumult X / Loon (C batch) and Surge /
 * Shadowrocket (D batch) profiles.
 *
 * Scope: lexical + structural parsing only. The contract below is intentionally
 * independent of the shared template schema — mapping into AppCard/TemplateBody is
 * a later, Claude-owned step.
 *
 * Invariants baked into this module:
 * - Node / subscription sections are never parsed and never echoed back.
 * - A remote URL that would need reduction (userinfo, query, fragment) is blocked rather
 *   than rewritten into a look-alike binding: a reduced URL is not an equivalent source.
 * - Raw remote values never reach diagnostics, results or messages.
 * - Unsupported policy-group parameters and unknown remote parameters block the import
 *   instead of being dropped, so no group silently changes meaning.
 * - Effective rule order is local -> remote -> final in two-section dialects, and plain
 *   file order in single-section dialects (Surge / Shadowrocket), so a FINAL rule can never
 *   shadow a remote binding and a remote reference never jumps ahead of a local rule.
 * - Missing data is reported (block/warning), never guessed.
 */

export type NativeIniClient = 'quantumult-x' | 'loon' | 'surge' | 'shadowrocket';

/** Group types carried by this batch's contract. Other client types are reported, not guessed. */
export type NativeIniGroupType = 'select' | 'url-test' | 'fallback';

/** Health-check settings a policy group can carry unchanged. */
export type NativeIniGroupTest = {
  url?: string;
  intervalSec?: number;
  toleranceMs?: number;
  quanxAliveChecking?: boolean;
};

export type NativeIniGroup = {
  name: string;
  type: NativeIniGroupType;
  /**
   * Surge `smart`: the structure stays a url-test, but runtime quality steering exists on
   * Surge only, so other dialects keep blocking `smart` instead of gaining this flag.
   */
  surgeSmart?: true;
  candidates: string[];
  /**
   * Surge `include-other-group`: referenced group names, kept as group references and never
   * mixed into the explicit member list.
   */
  includedGroups?: string[];
  /** Surge `policy-path` / `include-all-proxies`: members come from a source the user rebinds. */
  usesNodes?: boolean;
  /** 1-based source line of the group definition. */
  line: number;
  /** Node-name filter kept verbatim (e.g. Quantumult X `server-tag-regex`). */
  filter?: string;
  /** Health-check settings the contract can express; other parameters are reported. */
  test?: NativeIniGroupTest;
};

export type NativeIniRule = {
  /** 'local' = declared in the profile (includes FINAL), 'remote' = remote rule binding. */
  kind: 'local' | 'remote';
  /** Source spelling of the rule type; FINAL is normalized to 'FINAL', remote bindings use 'REMOTE'. */
  type: string;
  /** 1-based source line, preserved for every rule: local, remote and FINAL alike. */
  line: number;
  /** Rule value: '' for FINAL, the verbatim remote URL for remote bindings, source token otherwise. */
  value: string;
  policy: string;
  noResolve?: boolean;
  intervalSec?: number;
  tag?: string;
};

export type NativeIniSeverity = 'info' | 'warning' | 'block';

export type NativeIniDiagnostic = {
  severity: NativeIniSeverity;
  code: string;
  /** 1-based source line, 0 = file level. Diagnostics never echo raw rule or URL values. */
  line: number;
  message: string;
};

export type NativeIniIgnoredSection = {
  name: string;
  line: number;
  entries: number;
};

export type NativeIniSummary = {
  detectedDialect: NativeIniClient | 'unknown';
  groupCount: number;
  /** Local rules including the FINAL fallback. */
  localRuleCount: number;
  /** Enabled remote bindings only. */
  remoteRuleCount: number;
  /** Distinct remote URLs among enabled bindings. */
  remoteSourceCount: number;
  disabledRemoteCount: number;
  /** Enabled remote items refused because their URL or parameters cannot be honoured. */
  blockedRemoteCount: number;
  hasFinal: boolean;
  ignoredSections: NativeIniIgnoredSection[];
};

export type NativeIniParseResult = {
  client: NativeIniClient;
  groups: NativeIniGroup[];
  rules: NativeIniRule[];
  diagnostics: NativeIniDiagnostic[];
  summary: NativeIniSummary;
};

/**
 * Which native INI dialects this parser implements. The C batch delivered Quantumult X and
 * Loon; the D batch flips Surge and Shadowrocket without changing this contract.
 */
export const NATIVE_INI_CLIENT_SUPPORT: Readonly<Record<NativeIniClient, 'implemented' | 'planned'>> = {
  'quantumult-x': 'implemented',
  loon: 'implemented',
  surge: 'implemented',
  shadowrocket: 'implemented',
};

export function isNativeIniClientImplemented(client: NativeIniClient): boolean {
  return NATIVE_INI_CLIENT_SUPPORT[client] === 'implemented';
}

/** Input guards (character counts, not bytes; profiles are ASCII in practice). */
const MAX_INPUT_LENGTH = 4_000_000;
const LARGE_INPUT_LENGTH = 1_000_000;
const MAX_LINE_LENGTH = 8_192;
const MAX_DIAGNOSTICS_PER_CODE = 25;

/** Rule types modelled structurally without conversion. */
const KNOWN_RULE_TYPES: ReadonlySet<string> = new Set([
  'host',
  'host-suffix',
  'host-keyword',
  'host-wildcard',
  'host-regex',
  'domain',
  'domain-suffix',
  'domain-keyword',
  'domain-wildcard',
  'domain-regex',
  'domain-set',
  'ip-cidr',
  'ip6-cidr',
  'ip-cidr6',
  'ip-asn',
  'geoip',
  'geosite',
  'user-agent',
  'url-regex',
  'src-ip',
  'dest-port',
  'port',
  'protocol',
  'process-name',
  'network',
  'dscp',
  'rule-set',
  'ip-set',
]);

/** Routing actions that cannot be flattened into one rule: they must block, not degrade. */
const UNSUPPORTED_ROUTING_ACTIONS: ReadonlySet<string> = new Set([
  'and',
  'or',
  'not',
  'sub-rule',
  'script',
  'dns-failed',
]);

/** Rule values that may legitimately contain commas (regex / user-agent payloads). */
const COMMA_VALUE_RULE_TYPES: ReadonlySet<string> = new Set([
  'host-regex',
  'domain-regex',
  'url-regex',
  'user-agent',
  'host-wildcard',
  'domain-wildcard',
]);

/**
 * Which policy-group parameters a dialect documents, and where each one lands in the
 * contract. Anything documented but not expressible blocks, so no group silently changes
 * meaning; anything unknown is reported as a warning for human review.
 */
type GroupOptionPlan = {
  /** Presentation-only parameters (icons and friends): ignored with an info diagnostic. */
  displayOnly: ReadonlySet<string>;
  /** Parameter carrying a node-name filter the contract keeps verbatim. */
  filterKey: string | null;
  /** Parameters carrying the health-check URL. */
  testUrlKeys: ReadonlySet<string>;
  /** Parameters carrying the health-check interval in seconds. */
  intervalKeys: ReadonlySet<string>;
  /** Parameters carrying the latency tolerance in milliseconds. */
  toleranceKeys: ReadonlySet<string>;
  /** Documented, group-affecting parameters this contract cannot express -> block. */
  unsupported: ReadonlyMap<string, string>;
};

const GROUP_INTERVAL_RANGE = { minSec: 1, maxSec: 86_400 } as const;
const GROUP_TOLERANCE_RANGE = { minMs: 0, maxMs: 120_000 } as const;

/** Accepted remote-set refresh cycle (Surge `update-interval`): 1 minute .. 7 days. */
const SET_INTERVAL_RANGE = { minSec: 60, maxSec: 604_800 } as const;

/** Surge group parameters that steer membership from an outside source; values are never echoed. */
const SURGE_GROUP_SOURCE_KEYS: ReadonlySet<string> = new Set([
  'include-other-group',
  'policy-path',
  'include-all-proxies',
  'update-interval',
]);

const TRUTHY_VALUES: ReadonlySet<string> = new Set(['true', '1', 'yes', 'on', 'enable', 'enabled']);
const FALSY_VALUES: ReadonlySet<string> = new Set(['false', '0', 'no', 'off', 'disable', 'disabled']);

type IgnoredCategory = 'nodes' | 'remote-filter' | 'plugin' | 'config';

/** Dialects without documented-but-unexpressible group types reuse this empty plan. */
const NO_BLOCKED_GROUP_TYPES: ReadonlyMap<string, string> = new Map();
const NO_BARE_GROUP_DIRECTIVES: ReadonlySet<string> = new Set();

/** Contract type carried by a remote set reference; the two forms stay distinguishable. */
type SetReferenceType = 'RULE-SET' | 'DOMAIN-SET';

/**
 * Rule-set references a dialect supports inside its rule section.
 *
 * - `heads` maps the rule head token onto the contract type: RULE-SET and DOMAIN-SET keep
 *   their own type, they are never flattened into a generic remote binding.
 * - `inlineHeads` lists the heads that may point at a named inline rule set instead of a
 *   URL (Surge only). Those references are expanded at their own position and inherit the
 *   reference target, so the source form and behaviour survive.
 * - `inlineSectionPrefixes` are normalized section-name prefixes that define such a set.
 */
type SetReferencePlan = {
  heads: Readonly<Record<string, SetReferenceType>>;
  inlineHeads: ReadonlySet<string>;
  inlineSectionPrefixes: readonly string[];
};

type DialectPlan = {
  label: string;
  groupsSection: string;
  localSection: string;
  remoteSection: string;
  /**
   * 'separate' = local rules and remote bindings sit in two sections (Quantumult X, Loon);
   * 'interleaved' = both sit in [Rule] and file order is the effective order (Surge,
   * Shadowrocket), so remote bindings must never be pulled ahead of local rules.
   */
  layout: 'separate' | 'interleaved';
  /** Source type token (lowercased) -> contract group type. */
  groupTypes: Readonly<Record<string, NativeIniGroupType>>;
  /** Documented group types the contract cannot express -> block, never downgrade. */
  blockedGroupTypes: ReadonlyMap<string, string>;
  /** Bare member-position directives (e.g. Surge include-all) that steer membership. */
  bareGroupDirectives: ReadonlySet<string>;
  builtinPolicies: ReadonlySet<string>;
  /** Option key that carries the remote target policy in this dialect. */
  remotePolicyKey: string;
  /** The same option as spelled by the other INI dialect (wrong-dialect detection). */
  alternativePolicyKey: string;
  /** Option key that carries the refresh interval, when the dialect has one. */
  remoteIntervalKey: string | null;
  ignoredSections: Readonly<Record<string, IgnoredCategory>>;
  foreignSections: Readonly<Record<string, string>>;
  /**
   * Dynamic section names that belong to another dialect (e.g. Surge `[ruleset NAME]`),
   * matched by normalized prefix so a Surge-only construct is never read as Shadowrocket.
   */
  foreignSectionPrefixes?: readonly { prefix: string; client: NativeIniClient }[];
  /** Named set references this dialect supports (Surge only); absent elsewhere. */
  setReferences?: SetReferencePlan;
  /** Policy-group parameter handling for this dialect. */
  groupOptions: GroupOptionPlan;
};

const IGNORED_SECTION_DIAGNOSTICS: Record<
  IgnoredCategory,
  { severity: NativeIniSeverity; code: string; describe: (name: string, entries: number) => string }
> = {
  nodes: {
    severity: 'info',
    code: 'NODE_SECTION_SKIPPED',
    describe: (name, entries) =>
      `段 [${name}] 为节点/订阅来源（${entries} 项），只作依赖说明：不解析正文、不回显、不参与分流。`,
  },
  'remote-filter': {
    severity: 'info',
    code: 'REMOTE_FILTER_NOT_ROUTING',
    describe: (name, entries) => `段 [${name}] 为节点筛选（${entries} 项），不计入分流结构，也不计入远程规则来源。`,
  },
  plugin: {
    severity: 'warning',
    code: 'PLUGIN_NOT_EXECUTED',
    describe: (name, entries) => `段 [${name}] 为第三方插件（${entries} 项），不执行、不启用、不计入分流。`,
  },
  config: {
    severity: 'info',
    code: 'CONFIG_SECTION_SKIPPED',
    describe: (name, entries) => `段 [${name}] 为客户端配置依赖（${entries} 项），不计入分流且不回显内容。`,
  },
};

const DIALECT_PLANS: Partial<Record<NativeIniClient, DialectPlan>> = {
  'quantumult-x': {
    label: 'Quantumult X',
    groupsSection: 'policy',
    localSection: 'filter local',
    remoteSection: 'filter remote',
    layout: 'separate',
    groupTypes: {
      static: 'select',
      select: 'select',
      'url-latency-benchmark': 'url-test',
      'url-test': 'url-test',
      available: 'fallback',
      fallback: 'fallback',
    },
    blockedGroupTypes: NO_BLOCKED_GROUP_TYPES,
    bareGroupDirectives: NO_BARE_GROUP_DIRECTIVES,
    builtinPolicies: new Set(['direct', 'reject', 'reject-drop', 'reject-200', 'reject-img', 'reject-tinygif']),
    remotePolicyKey: 'force-policy',
    alternativePolicyKey: 'policy',
    remoteIntervalKey: 'update-interval',
    groupOptions: {
      displayOnly: new Set(['img-url']),
      filterKey: 'server-tag-regex',
      // Quantumult X groups may spell the probe address as `check-url`.
      testUrlKeys: new Set(['check-url']),
      intervalKeys: new Set(['check-interval']),
      toleranceKeys: new Set(['tolerance']),
      unsupported: new Map([
        ['alive-checking', '存活探测开关在规则契约中没有对应字段'],
        ['max-size', '候选数量上限在规则契约中没有对应字段'],
        ['no-alert', '告警开关在规则契约中没有对应字段'],
      ]),
    },
    ignoredSections: {
      'server local': 'nodes',
      'server remote': 'nodes',
      'rewrite local': 'config',
      'rewrite remote': 'config',
      'url rewrite': 'config',
      'task local': 'config',
      'task remote': 'config',
      'http backend': 'config',
      general: 'config',
      dns: 'config',
      mitm: 'config',
    },
    foreignSections: {
      'proxy group': 'loon',
      rule: 'loon',
      'remote rule': 'loon',
      'remote filter': 'loon',
      plugin: 'loon',
      script: 'loon',
    },
  },
  loon: {
    label: 'Loon',
    groupsSection: 'proxy group',
    localSection: 'rule',
    remoteSection: 'remote rule',
    layout: 'separate',
    groupTypes: {
      select: 'select',
      'url-test': 'url-test',
      fallback: 'fallback',
    },
    blockedGroupTypes: NO_BLOCKED_GROUP_TYPES,
    bareGroupDirectives: NO_BARE_GROUP_DIRECTIVES,
    builtinPolicies: new Set(['direct', 'reject', 'reject-drop', 'reject-tinygif', 'proxy']),
    remotePolicyKey: 'policy',
    alternativePolicyKey: 'force-policy',
    remoteIntervalKey: null,
    groupOptions: {
      displayOnly: new Set(['img-url']),
      filterKey: null,
      testUrlKeys: new Set(['url', 'check-url']),
      intervalKeys: new Set(['interval']),
      toleranceKeys: new Set(['tolerance']),
      unsupported: new Map([
        ['timeout', '探测超时在规则契约中没有对应字段'],
        ['alive-checking', '存活探测开关在规则契约中没有对应字段'],
      ]),
    },
    ignoredSections: {
      'remote filter': 'remote-filter',
      plugin: 'plugin',
      script: 'config',
      rewrite: 'config',
      'url rewrite': 'config',
      'header rewrite': 'config',
      mitm: 'config',
      general: 'config',
      dns: 'config',
      host: 'config',
      'ssid setting': 'config',
      node: 'nodes',
      proxy: 'nodes',
      'remote proxy': 'nodes',
    },
    foreignSections: {
      policy: 'quantumult-x',
      'filter local': 'quantumult-x',
      'filter remote': 'quantumult-x',
    },
  },
  /**
   * Surge and Shadowrocket share [Proxy Group] / [Rule], so those public sections cannot tell
   * the two apart. Only the proprietary items separate them: Surge declares inline named rule
   * sets ([ruleset NAME] / [Rule Set NAME]) and keeps `smart` as a flagged url-test,
   * while Shadowrocket has no inline sets at all, so such a section is foreign here.
   */
  surge: {
    label: 'Surge',
    groupsSection: 'proxy group',
    localSection: 'rule',
    remoteSection: 'rule',
    layout: 'interleaved',
    groupTypes: {
      select: 'select',
      'url-test': 'url-test',
      fallback: 'fallback',
      // Surge smart keeps the url-test structure; the Surge-only semantics ride on the group.
      smart: 'url-test',
    },
    blockedGroupTypes: new Map([
      ['load-balance', '负载均衡组按请求分散出口，规则契约无法表达该语义'],
      ['random', '随机组按请求随机出口，规则契约无法表达该语义'],
    ]),
    bareGroupDirectives: new Set(['include-all', 'include-all-proxies', 'include-all-providers']),
    builtinPolicies: new Set(['direct', 'reject', 'reject-drop', 'reject-tinygif', 'reject-no-drop']),
    remotePolicyKey: 'policy',
    alternativePolicyKey: 'force-policy',
    remoteIntervalKey: null,
    setReferences: {
      heads: { 'rule-set': 'RULE-SET', 'domain-set': 'DOMAIN-SET' },
      inlineHeads: new Set(['rule-set']),
      inlineSectionPrefixes: ['ruleset ', 'rule set ', 'ruleset', 'rule set'],
    },
    groupOptions: {
      displayOnly: new Set(['img-url', 'icon-url', 'color', 'hidden']),
      filterKey: 'policy-regex-filter',
      testUrlKeys: new Set(['url', 'check-url']),
      intervalKeys: new Set(['interval']),
      toleranceKeys: new Set(['tolerance']),
      unsupported: new Map([
        ['evaluate-now', '组启动时立即探测在规则契约中没有对应字段'],
        ['include-all', '按全部策略自动收集成员无法在规则契约中表达（本批不解析节点段）'],
        ['include-all-providers', '按订阅自动收集成员无法在规则契约中表达（本批不解析订阅段）'],
        ['exclude-filter', '成员排除规则会改变候选集合，规则契约无法表达'],
        ['timeout', '探测超时在规则契约中没有对应字段'],
      ]),
    },
    // Node / provider / DNS / MITM / script sections stay unparsed and are never echoed:
    // direct DNS, MITM or external code must not be presented as generated routing content.
    ignoredSections: {
      proxy: 'nodes',
      'proxy provider': 'nodes',
      'proxy chain': 'nodes',
      'proxy set': 'nodes',
      general: 'config',
      dns: 'config',
      host: 'config',
      mitm: 'config',
      'url rewrite': 'config',
      'header rewrite': 'config',
      'body rewrite': 'config',
      'map local': 'config',
      script: 'config',
      module: 'config',
      'ssid setting': 'config',
      'trusted networks': 'config',
      replica: 'config',
      panel: 'config',
      schedule: 'config',
      keystore: 'config',
    },
    foreignSections: {
      policy: 'quantumult-x',
      'filter local': 'quantumult-x',
      'filter remote': 'quantumult-x',
      'remote rule': 'loon',
      'remote filter': 'loon',
      plugin: 'loon',
    },
  },
  shadowrocket: {
    label: 'Shadowrocket',
    groupsSection: 'proxy group',
    localSection: 'rule',
    remoteSection: 'rule',
    layout: 'interleaved',
    groupTypes: {
      select: 'select',
      'url-test': 'url-test',
      fallback: 'fallback',
    },
    // Shadowrocket documents no smart group, but a file may carry the Surge spelling: the
    // runtime-steering semantics cannot be expressed and must never fall back to select.
    // Any other unknown type stays a warning (skipped, never guessed).
    blockedGroupTypes: new Map([
      ['smart', '智能选择（smart）按运行时质量自动切换出口，规则契约无法表达该语义，也不能降级为 select'],
    ]),
    bareGroupDirectives: NO_BARE_GROUP_DIRECTIVES,
    builtinPolicies: new Set(['direct', 'proxy', 'reject', 'reject-drop', 'reject-tinygif']),
    remotePolicyKey: 'policy',
    alternativePolicyKey: 'force-policy',
    remoteIntervalKey: null,
    // No inline named rule sets: RULE-SET / DOMAIN-SET must carry a URL, and a Surge
    // [ruleset NAME] section is foreign syntax rather than a Shadowrocket section.
    setReferences: {
      heads: { 'rule-set': 'RULE-SET', 'domain-set': 'DOMAIN-SET' },
      inlineHeads: new Set(),
      inlineSectionPrefixes: [],
    },
    foreignSectionPrefixes: [
      { prefix: 'ruleset ', client: 'surge' },
      { prefix: 'rule set ', client: 'surge' },
      { prefix: 'ruleset', client: 'surge' },
      { prefix: 'rule set', client: 'surge' },
    ],
    groupOptions: {
      displayOnly: new Set(['img-url', 'icon-url', 'color', 'hidden']),
      filterKey: 'policy-regex-filter',
      testUrlKeys: new Set(['url']),
      intervalKeys: new Set(['interval']),
      toleranceKeys: new Set(['tolerance']),
      unsupported: new Map([
        ['evaluate-now', '组启动时立即探测在规则契约中没有对应字段'],
        ['timeout', '探测超时在规则契约中没有对应字段'],
      ]),
    },
    ignoredSections: {
      proxy: 'nodes',
      'proxy provider': 'nodes',
      'remote filter': 'remote-filter',
      general: 'config',
      dns: 'config',
      host: 'config',
      mitm: 'config',
      'url rewrite': 'config',
      'header rewrite': 'config',
      script: 'config',
      module: 'config',
      'ssid setting': 'config',
      'on demand': 'config',
      panel: 'config',
    },
    foreignSections: {
      policy: 'quantumult-x',
      'filter local': 'quantumult-x',
      'filter remote': 'quantumult-x',
      'remote rule': 'loon',
      plugin: 'loon',
    },
  },
};

type Sink = {
  push: (severity: NativeIniSeverity, code: string, line: number, message: string) => void;
  list: () => NativeIniDiagnostic[];
};

function createDiagnosticSink(): Sink {
  const items: NativeIniDiagnostic[] = [];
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
            message: `诊断 ${code} 超过 ${MAX_DIAGNOSTICS_PER_CODE} 条，其余同类项已折叠（仅保留计数）。`,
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

function emptySummary(detectedDialect: NativeIniClient | 'unknown'): NativeIniSummary {
  return {
    detectedDialect,
    groupCount: 0,
    localRuleCount: 0,
    remoteRuleCount: 0,
    remoteSourceCount: 0,
    disabledRemoteCount: 0,
    blockedRemoteCount: 0,
    hasFinal: false,
    ignoredSections: [],
  };
}

function normalizeSectionKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[_\-.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isCommentLine(raw: string): boolean {
  return /^\s*(#|;|\/\/)/.test(raw);
}

type IniTokens = {
  names: string[];
  options: { key: string; value: string }[];
};

/**
 * Splits an INI right-hand side into bare names and 'key = value' options.
 * Once an option starts, following segments are folded into that option's value
 * unless they look like a new 'key =' (keeps regex payloads containing commas intact).
 */
function splitIniTokens(rhs: string): IniTokens {
  const names: string[] = [];
  const options: { key: string; value: string }[] = [];
  const optionStart = /^([A-Za-z][A-Za-z0-9_-]*)\s*=\s*([\s\S]*)$/;
  let currentOption: { key: string; value: string } | null = null;

  for (const segment of rhs.split(',')) {
    const trimmed = segment.trim();
    const match = optionStart.exec(trimmed);
    if (match) {
      currentOption = { key: match[1].toLowerCase(), value: (match[2] ?? '').trim() };
      options.push(currentOption);
      continue;
    }
    if (currentOption) {
      currentOption.value = currentOption.value ? `${currentOption.value},${trimmed}` : trimmed;
      continue;
    }
    if (trimmed) names.push(trimmed);
  }

  return { names, options };
}

type UrlInspection = {
  /** Parseable http(s) URL. */
  ok: boolean;
  /** Reduced URL: identical to the source only when nothing had to be dropped. */
  value: string;
  hasCredentials: boolean;
  hadQueryOrHash: boolean;
};

function inspectRemoteUrl(raw: string): UrlInspection {
  const failed: UrlInspection = {
    ok: false,
    value: '',
    hasCredentials: false,
    hadQueryOrHash: false,
  };
  if (!/^https?:\/\//i.test(raw)) return failed;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return failed;
    if (!parsed.hostname) return failed;
    const hasCredentials = Boolean(parsed.username) || Boolean(parsed.password);
    const hadQueryOrHash = Boolean(parsed.search) || Boolean(parsed.hash);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return { ok: true, value: parsed.toString(), hasCredentials, hadQueryOrHash };
  } catch {
    return failed;
  }
}

function resolvePolicyTarget(
  target: string,
  definedGroups: ReadonlySet<string>,
  builtinPolicies: ReadonlySet<string>,
): boolean {
  if (definedGroups.has(target)) return true;
  return builtinPolicies.has(target.trim().toLowerCase());
}

type RawLine = { text: string; line: number };
type RawSection = { key: string; displayName: string; line: number; lines: RawLine[] };

type LocalRuleParse = { rule: NativeIniRule; isFinal: boolean };

function parseLocalRuleLine(text: string, lineNumber: number, sink: Sink): LocalRuleParse | null {
  const tokens = text.split(',').map((token) => token.trim());
  const rawType = (tokens[0] ?? '').trim();
  if (!rawType) {
    sink.push('block', 'RULE_MALFORMED', lineNumber, `第 ${lineNumber} 行规则缺少类型，无法解析。`);
    return null;
  }

  const normalizedType = rawType.toLowerCase();

  if (normalizedType === 'final' || normalizedType === 'match') {
    if (normalizedType === 'match') {
      sink.push(
        'warning',
        'NON_NATIVE_FINAL_KEYWORD',
        lineNumber,
        `第 ${lineNumber} 行使用 MATCH 关键字，已按 FINAL（兜底）语义处理。`,
      );
    }
    const target = (tokens[1] ?? '').trim();
    if (!target) {
      sink.push(
        'block',
        'RULE_MISSING_POLICY',
        lineNumber,
        `第 ${lineNumber} 行 FINAL 缺少目标策略，已阻断（不猜测默认策略）。`,
      );
      return null;
    }
    for (const extra of tokens.slice(2)) {
      if (!extra) continue;
      sink.push(
        'warning',
        'RULE_UNKNOWN_OPTION',
        lineNumber,
        `第 ${lineNumber} 行 FINAL 含未识别附加项，未映射（不回显取值）。`,
      );
    }
    return {
      isFinal: true,
      rule: { kind: 'local', line: lineNumber, type: 'FINAL', value: '', policy: target },
    };
  }

  let value: string;
  let target: string;
  let extras: string[];

  if (COMMA_VALUE_RULE_TYPES.has(normalizedType) && tokens.length > 3) {
    // Regex / user-agent payloads may contain commas: keep the middle verbatim.
    value = tokens.slice(1, tokens.length - 1).join(',');
    target = (tokens[tokens.length - 1] ?? '').trim();
    extras = [];
  } else {
    value = (tokens[1] ?? '').trim();
    target = (tokens[2] ?? '').trim();
    extras = tokens.slice(3);
  }

  if (!value) {
    sink.push('block', 'RULE_MISSING_VALUE', lineNumber, `第 ${lineNumber} 行规则缺少匹配值，已阻断。`);
    return null;
  }
  if (!target) {
    sink.push(
      'block',
      'RULE_MISSING_POLICY',
      lineNumber,
      `第 ${lineNumber} 行规则缺少目标策略，已阻断（不猜测默认策略）。`,
    );
    return null;
  }

  let noResolve: boolean | undefined;
  for (const extra of extras) {
    const lower = extra.toLowerCase();
    if (!lower) continue;
    if (lower === 'no-resolve') {
      noResolve = true;
      continue;
    }
    sink.push(
      'warning',
      'RULE_UNKNOWN_OPTION',
      lineNumber,
      `第 ${lineNumber} 行规则含未识别附加项，未映射（不回显取值）。`,
    );
  }

  if (!KNOWN_RULE_TYPES.has(normalizedType)) {
    if (UNSUPPORTED_ROUTING_ACTIONS.has(normalizedType)) {
      sink.push(
        'block',
        'UNSUPPORTED_ROUTING_ACTION',
        lineNumber,
        `第 ${lineNumber} 行使用无法线性表达的路由动作「${rawType}」，已阻断（不降级为普通规则）。`,
      );
    } else {
      sink.push(
        'warning',
        'UNKNOWN_RULE_TYPE',
        lineNumber,
        `第 ${lineNumber} 行规则类型「${rawType}」不在已知集合内，已保留原文类型并标记待核（未做语义转换）。`,
      );
    }
  }

  return {
    isFinal: false,
    rule: {
      kind: 'local',
      line: lineNumber,
      type: rawType,
      value,
      policy: target,
      ...(noResolve ? { noResolve: true } : {}),
    },
  };
}

type RemoteRuleParse =
  { kind: 'blocked' } | { kind: 'disabled'; tag?: string } | { kind: 'rule'; rule: NativeIniRule; url: string };

function parseRemoteRuleLine(plan: DialectPlan, text: string, lineNumber: number, sink: Sink): RemoteRuleParse {
  const commaIndex = text.indexOf(',');
  const rawUrl = (commaIndex === -1 ? text : text.slice(0, commaIndex)).trim();
  const rest = commaIndex === -1 ? '' : text.slice(commaIndex + 1);

  if (!rawUrl) {
    sink.push('block', 'REMOTE_MISSING_URL', lineNumber, `第 ${lineNumber} 行远程项缺少 URL，已阻断。`);
    return { kind: 'blocked' };
  }

  const { names, options } = splitIniTokens(rest);
  let policy = '';
  let tag: string | undefined;
  let enabled = true;
  let enabledExplicit = false;
  let intervalSec: number | undefined;
  let unsupportedParam = false;
  // Set when the file spells the target policy with the other dialect's key: the block is
  // already reported there, so the missing-policy check stays quiet instead of doubling up.
  let policyKeyMismatch = false;

  for (const option of options) {
    if (option.key === plan.remotePolicyKey) {
      policy = option.value.trim();
      continue;
    }
    if (option.key === plan.alternativePolicyKey) {
      policyKeyMismatch = true;
      sink.push(
        'block',
        'REMOTE_POLICY_KEY_DIALECT',
        lineNumber,
        `第 ${lineNumber} 行用「${option.key}」指定远程目标策略，与 ${plan.label} 方言不符（本端应为「${plan.remotePolicyKey}」），已阻断且不回显取值。`,
      );
      continue;
    }
    if (option.key === 'tag') {
      tag = option.value.trim() || undefined;
      continue;
    }
    if (option.key === 'enabled') {
      enabledExplicit = true;
      const flag = option.value.trim().toLowerCase();
      if (TRUTHY_VALUES.has(flag)) {
        enabled = true;
      } else if (FALSY_VALUES.has(flag)) {
        enabled = false;
      } else {
        sink.push(
          'warning',
          'REMOTE_ENABLED_INVALID',
          lineNumber,
          `第 ${lineNumber} 行远程项的启停取值无法识别，已按默认启用保留并标记待核（不回显取值）。`,
        );
      }
      continue;
    }
    if (plan.remoteIntervalKey !== null && option.key === plan.remoteIntervalKey) {
      const seconds = Number(option.value.trim());
      if (Number.isInteger(seconds) && seconds >= 60 && seconds <= 604_800) {
        intervalSec = seconds;
      } else {
        sink.push(
          'warning',
          'REMOTE_INTERVAL_INVALID',
          lineNumber,
          `第 ${lineNumber} 行远程项的刷新间隔不可用，已丢弃该值并标记待核（不回显取值）。`,
        );
      }
      continue;
    }
    unsupportedParam = true;
    sink.push(
      'block',
      'REMOTE_PARAM_UNKNOWN',
      lineNumber,
      `第 ${lineNumber} 行远程项含未知参数「${option.key}」，无法判断是否影响分流，已阻断且不回显取值。`,
    );
  }

  if (names.length > 0) {
    unsupportedParam = true;
    sink.push(
      'block',
      'REMOTE_PARAM_UNKNOWN',
      lineNumber,
      `第 ${lineNumber} 行远程项含 ${names.length} 个非「键=值」片段，无法判断是否影响分流，已阻断且不回显。`,
    );
  }

  if (enabledExplicit && !enabled) {
    sink.push(
      'info',
      'REMOTE_DISABLED',
      lineNumber,
      `第 ${lineNumber} 行远程项已禁用：不参与路由、不计入远程来源、不发起请求。`,
    );
    return { kind: 'disabled', ...(tag ? { tag } : {}) };
  }

  const inspected = inspectRemoteUrl(rawUrl);
  if (!inspected.ok) {
    sink.push(
      'block',
      'REMOTE_INVALID_URL',
      lineNumber,
      `第 ${lineNumber} 行远程项不是可用的 http(s) 地址，已阻断（不回显原始值）。`,
    );
    return { kind: 'blocked' };
  }

  // Reducing a URL never yields an equivalent source, so refuse the item instead of
  // rewriting it into a look-alike binding whose identity no longer matches the file.
  let reducedUrl = false;
  if (inspected.hasCredentials) {
    reducedUrl = true;
    sink.push(
      'block',
      'REMOTE_URL_CREDENTIALS',
      lineNumber,
      `第 ${lineNumber} 行远程 URL 内嵌账号凭据，去掉后与原来源不等价：已阻断；凭据不落库、不回显、不进诊断。`,
    );
  }
  if (inspected.hadQueryOrHash) {
    reducedUrl = true;
    sink.push(
      'block',
      'REMOTE_URL_QUERY_REDUCED',
      lineNumber,
      `第 ${lineNumber} 行远程 URL 含查询串或片段（可能承载令牌或版本），去掉后与原来源不等价：已阻断且不回显，请改用不带凭据的可对照地址。`,
    );
  }
  if (reducedUrl) {
    return { kind: 'blocked' };
  }

  if (!policy) {
    if (policyKeyMismatch) return { kind: 'blocked' };
    sink.push(
      'block',
      'REMOTE_MISSING_POLICY',
      lineNumber,
      `第 ${lineNumber} 行远程项未声明目标策略（「${plan.remotePolicyKey}」），已阻断（不猜测默认策略）。`,
    );
    return { kind: 'blocked' };
  }

  // Unknown remote parameters must not be dropped: refuse the item instead of
  // pretending the binding means what the file says.
  if (unsupportedParam) {
    return { kind: 'blocked' };
  }

  return {
    kind: 'rule',
    url: inspected.value,
    rule: {
      kind: 'remote',
      line: lineNumber,
      type: 'REMOTE',
      // Verbatim source URL: no reduction or normalization, so the binding stays comparable.
      value: rawUrl,
      policy,
      ...(tag ? { tag } : {}),
      ...(intervalSec !== undefined ? { intervalSec } : {}),
    },
  };
}

function isFinalLike(text: string): boolean {
  const head = (text.split(',')[0] ?? '').trim().toLowerCase();
  return head === 'final' || head === 'match';
}

/** Normalized name of an inline named rule-set section, or null when it is not one. */
function matchInlineRuleSetSection(plan: DialectPlan, sectionKey: string): string | null {
  for (const prefix of plan.setReferences?.inlineSectionPrefixes ?? []) {
    if (sectionKey.startsWith(prefix)) return sectionKey.slice(prefix.length).trim();
  }
  return null;
}

type InlineRuleSet = { displayName: string; line: number; lines: RawLine[] };

/**
 * Collects `[ruleset NAME]` / `[Rule Set NAME]` definitions before the sections are walked,
 * because a RULE-SET reference may appear above the definition it points at. Nothing is
 * fetched: an inline set is only read out of this file.
 */
function collectInlineRuleSets(sections: RawSection[], plan: DialectPlan, sink: Sink): Map<string, InlineRuleSet> {
  const sets = new Map<string, InlineRuleSet>();

  for (const section of sections) {
    const name = matchInlineRuleSetSection(plan, section.key);
    if (name === null) continue;
    if (!name) {
      sink.push(
        'block',
        'INLINE_RULESET_UNNAMED',
        section.line,
        `第 ${section.line} 行的内嵌规则集段缺少名称，无法与 RULE-SET 引用对应，已阻断（不猜测名称）。`,
      );
      continue;
    }
    if (sets.has(name)) {
      sink.push(
        'block',
        'INLINE_RULESET_DUPLICATE',
        section.line,
        `第 ${section.line} 行重复定义内嵌规则集「${section.displayName}」，保留首次定义并阻断本次（不静默覆盖）。`,
      );
      continue;
    }
    sets.set(name, { displayName: section.displayName, line: section.line, lines: section.lines });
  }

  return sets;
}

type InterleavedRuleLine =
  | { kind: 'skip' }
  | { kind: 'blocked' }
  | { kind: 'local'; rule: NativeIniRule; isFinal: boolean }
  | { kind: 'expanded'; rules: NativeIniRule[] }
  | { kind: 'remote'; rule: NativeIniRule; url: string };

/**
 * Expands a named inline rule set at the reference position.
 *
 * Only expressions this contract already models are expanded, and every expanded rule
 * inherits the reference target. Anything where the source form or behaviour could not be
 * kept — FINAL/MATCH inside the set, inline sub-assertions, nested set references, comma
 * payloads that cannot be told apart from a target, or an ambiguous domain suffix — blocks
 * the whole reference (never a partial expansion) and records the position.
 */
function expandInlineRuleSet(
  plan: DialectPlan,
  set: InlineRuleSet,
  policy: string,
  referenceLine: number,
  sink: Sink,
): NativeIniRule[] | null {
  const rules: NativeIniRule[] = [];
  let failed = false;

  for (const { text, line } of set.lines) {
    if (!text.trim()) continue;

    const tokens = text
      .split(',')
      .map((token) => token.trim())
      .filter((token) => token.length > 0);
    const rawType = tokens[0] ?? '';
    const lowerType = rawType.toLowerCase();
    const value = tokens[1] ?? '';

    const ambiguous = (reason: string): void => {
      failed = true;
      sink.push(
        'block',
        'INLINE_RULESET_AMBIGUOUS',
        line,
        `第 ${line} 行（内嵌规则集「${set.displayName}」）${reason}，无法在不改变行为的前提下展开，已阻断且不回显取值。`,
      );
    };

    if (!rawType || !value) {
      ambiguous('缺少规则类型或匹配值');
      continue;
    }
    if (lowerType === 'final' || lowerType === 'match') {
      ambiguous('含兜底规则，展开后会改变兜底位置');
      continue;
    }
    if (UNSUPPORTED_ROUTING_ACTIONS.has(lowerType)) {
      ambiguous('含内联子断言或条件路由，无法线性展开');
      continue;
    }
    if (plan.setReferences?.heads[lowerType]) {
      ambiguous('含嵌套规则集引用，展开后无法保持来源格式');
      continue;
    }
    if (COMMA_VALUE_RULE_TYPES.has(lowerType) && tokens.length > 2) {
      ambiguous('匹配值本身可含逗号，与继承的目标策略无法区分');
      continue;
    }
    if ((lowerType === 'domain-suffix' || lowerType === 'host-suffix') && /^\.|\.$/.test(value)) {
      ambiguous('域名后缀写法含糊（首尾带点），无法确定匹配范围');
      continue;
    }

    let noResolve = false;
    let badOption = false;
    for (const option of tokens.slice(2)) {
      if (option.toLowerCase() === 'no-resolve') {
        noResolve = true;
        continue;
      }
      badOption = true;
    }
    if (badOption) {
      ambiguous('含未识别的附加项，可能把目标策略写成了匹配值');
      continue;
    }

    // Reuses the C-batch local rule lexer: the inherited target lands where a source target
    // would sit, so the expanded rule keeps the same shape as a directly written one.
    const inherited = `${rawType},${value},${policy}${noResolve ? ',no-resolve' : ''}`;
    const parsed = parseLocalRuleLine(inherited, referenceLine, sink);
    if (!parsed || parsed.isFinal) {
      failed = true;
      continue;
    }
    rules.push(parsed.rule);
  }

  if (failed) {
    sink.push(
      'block',
      'INLINE_RULESET_NOT_EXPANDED',
      referenceLine,
      `第 ${referenceLine} 行引用的内嵌规则集「${set.displayName}」含无法保持行为的条目（位置见上）：已阻断整个引用，不做部分展开。`,
    );
    return null;
  }

  return rules;
}

/**
 * Reads one RULE-SET / DOMAIN-SET reference.
 *
 * - A URL reference stays remote and keeps its own contract type (RULE-SET vs DOMAIN-SET).
 *   It is never fetched and never reduced: credentials or query/fragment block it.
 * - A remote set keeps Surge `update-interval` when it is a whole number of 60..604800
 *   seconds; every other extra token still blocks instead of being dropped.
 * - A named reference may only be expanded inline for dialects that define inline sets
 *   (Surge). Elsewhere it blocks instead of being guessed.
 */
function parseSetReferenceLine(
  plan: DialectPlan,
  head: string,
  setType: SetReferenceType,
  text: string,
  line: number,
  inlineRuleSets: ReadonlyMap<string, InlineRuleSet>,
  referencedInlineSets: Set<string>,
  sink: Sink,
): InterleavedRuleLine {
  const tokens = text.split(',').map((token) => token.trim());
  const reference = tokens[1] ?? '';
  const policy = tokens[2] ?? '';
  const extras = tokens.slice(3).filter((token) => token.length > 0);

  if (!reference) {
    sink.push('block', 'SET_REFERENCE_MISSING', line, `第 ${line} 行 ${setType} 引用缺少来源，已阻断（不猜测来源）。`);
    return { kind: 'blocked' };
  }

  // Surge refreshes a remote set on its own schedule: the known cycle belongs to the rule
  // contract, every other extra token stays unexpressible.
  let intervalSec: number | undefined;
  const unknownExtras: string[] = [];
  let badInterval = false;
  for (const extra of extras) {
    const intervalMatch = /^update-interval\s*=\s*(.*)$/i.exec(extra);
    if (!intervalMatch) {
      unknownExtras.push(extra);
      continue;
    }
    const seconds = Number((intervalMatch[1] ?? '').trim());
    if (
      intervalSec !== undefined ||
      !Number.isInteger(seconds) ||
      seconds < SET_INTERVAL_RANGE.minSec ||
      seconds > SET_INTERVAL_RANGE.maxSec
    ) {
      badInterval = true;
      continue;
    }
    intervalSec = seconds;
  }

  if (badInterval) {
    sink.push(
      'block',
      'SET_REFERENCE_INTERVAL_INVALID',
      line,
      `第 ${line} 行 ${setType} 的 update-interval 重复或不是 ${SET_INTERVAL_RANGE.minSec}..${SET_INTERVAL_RANGE.maxSec} 的整数秒，已阻断（不回显取值）。`,
    );
    return { kind: 'blocked' };
  }

  if (unknownExtras.length > 0) {
    sink.push(
      'block',
      'SET_REFERENCE_EXTRA_TOKEN',
      line,
      `第 ${line} 行 ${setType} 引用带额外附加项（可能是策略路径或未支持的动作），规则契约无法在不改变语义的情况下表达，已阻断且不回显取值。`,
    );
    return { kind: 'blocked' };
  }

  if (!policy) {
    sink.push(
      'block',
      'REMOTE_MISSING_POLICY',
      line,
      `第 ${line} 行 ${setType} 引用缺少目标策略，已阻断（不猜测默认策略）。`,
    );
    return { kind: 'blocked' };
  }

  if (!/^https?:\/\//i.test(reference)) {
    if (intervalSec !== undefined) {
      sink.push(
        'block',
        'SET_REFERENCE_INTERVAL_LOCAL',
        line,
        `第 ${line} 行 ${setType} 引用的是本文件内嵌规则集，没有可用的刷新周期，已阻断（不猜测）。`,
      );
      return { kind: 'blocked' };
    }

    const inlineName = normalizeSectionKey(reference);
    const inlineSet = plan.setReferences?.inlineHeads.has(head) ? inlineRuleSets.get(inlineName) : undefined;

    if (!inlineSet) {
      const supportsInline = (plan.setReferences?.inlineSectionPrefixes.length ?? 0) > 0;
      sink.push(
        'block',
        'SET_REFERENCE_UNRESOLVED',
        line,
        supportsInline
          ? `第 ${line} 行 ${setType} 引用的本地规则集「${reference}」在本文件内没有定义：已阻断（不发起请求、不猜测内容）。`
          : `第 ${line} 行的 ${setType} 使用非 URL 名称「${reference}」，而 ${plan.label} 不支持内嵌命名规则集：已阻断（不发起请求、不猜测内容）。`,
      );
      return { kind: 'blocked' };
    }

    referencedInlineSets.add(inlineName);
    const expanded = expandInlineRuleSet(plan, inlineSet, policy, line, sink);
    if (!expanded) return { kind: 'blocked' };

    sink.push(
      'info',
      'INLINE_RULESET_EXPANDED',
      line,
      `第 ${line} 行的 ${setType} 引用内嵌规则集「${inlineSet.displayName}」，已在同一引用位置展开 ${expanded.length} 条规则并继承目标「${policy}」（不请求外部来源）。`,
    );
    return { kind: 'expanded', rules: expanded };
  }

  const inspected = inspectRemoteUrl(reference);
  if (!inspected.ok) {
    sink.push(
      'block',
      'REMOTE_INVALID_URL',
      line,
      `第 ${line} 行的 ${setType} 不是可用的 http(s) 地址，已阻断（不回显原始值）。`,
    );
    return { kind: 'blocked' };
  }

  let reducedUrl = false;
  if (inspected.hasCredentials) {
    reducedUrl = true;
    sink.push(
      'block',
      'REMOTE_URL_CREDENTIALS',
      line,
      `第 ${line} 行的 ${setType} URL 内嵌账号凭据，去掉后与原来源不等价：已阻断；凭据不落库、不回显、不进诊断。`,
    );
  }
  if (inspected.hadQueryOrHash) {
    reducedUrl = true;
    sink.push(
      'block',
      'REMOTE_URL_QUERY_REDUCED',
      line,
      `第 ${line} 行的 ${setType} URL 含查询串或片段（可能承载令牌或版本），去掉后与原来源不等价：已阻断且不回显，请改用不带凭据的可对照地址。`,
    );
  }
  if (reducedUrl) return { kind: 'blocked' };

  return {
    kind: 'remote',
    url: inspected.value,
    rule: {
      kind: 'remote',
      line,
      type: setType,
      // Verbatim source URL, so the binding stays comparable with the file.
      value: reference,
      policy,
      ...(intervalSec !== undefined ? { intervalSec } : {}),
    },
  };
}

/** Classifies one line of an interleaved [Rule] section (Surge / Shadowrocket). */
function parseInterleavedRuleLine(
  plan: DialectPlan,
  text: string,
  line: number,
  inlineRuleSets: ReadonlyMap<string, InlineRuleSet>,
  referencedInlineSets: Set<string>,
  sink: Sink,
): InterleavedRuleLine {
  const head = (text.split(',')[0] ?? '').trim().toLowerCase();
  const setType = plan.setReferences?.heads[head];

  if (!setType) {
    const parsed = parseLocalRuleLine(text, line, sink);
    if (!parsed) return { kind: 'skip' };
    return { kind: 'local', rule: parsed.rule, isFinal: parsed.isFinal };
  }

  return parseSetReferenceLine(plan, head, setType, text, line, inlineRuleSets, referencedInlineSets, sink);
}

type RemoteBindings = Map<string, { tag?: string; policy: string; line: number }[]>;

function recordRemoteBinding(remoteBindings: RemoteBindings, rule: NativeIniRule, url: string): void {
  const binding = {
    ...(rule.tag ? { tag: rule.tag } : {}),
    policy: rule.policy,
    line: rule.line,
  };
  const existing = remoteBindings.get(url);
  if (existing) {
    existing.push(binding);
    return;
  }
  remoteBindings.set(url, [binding]);
}

function parseProfile(source: string, client: NativeIniClient, plan: DialectPlan, sink: Sink): NativeIniParseResult {
  const rawLines = source.split(/\r\n|\n|\r/);
  const sections: RawSection[] = [];
  let currentSection: RawSection | null = null;

  for (let index = 0; index < rawLines.length; index += 1) {
    const lineNumber = index + 1;
    const raw = rawLines[index] ?? '';

    if (raw.length > MAX_LINE_LENGTH) {
      sink.push('block', 'LINE_TOO_LONG', lineNumber, `第 ${lineNumber} 行超过 ${MAX_LINE_LENGTH} 字符，已忽略该行。`);
      continue;
    }

    const header = /^\s*\[([^\]]*)\]/.exec(raw);
    if (header) {
      const displayName = (header[1] ?? '').trim();
      const key = normalizeSectionKey(displayName);
      if (!key) {
        sink.push('warning', 'SECTION_NAME_EMPTY', lineNumber, `第 ${lineNumber} 行段名为空，已忽略。`);
        continue;
      }
      currentSection = { key, displayName, line: lineNumber, lines: [] };
      sections.push(currentSection);
      continue;
    }

    if (isCommentLine(raw)) continue;

    if (!currentSection) {
      if (raw.trim().length > 0) {
        sink.push(
          'warning',
          'PREAMBLE_CONTENT_IGNORED',
          lineNumber,
          `第 ${lineNumber} 行位于首个段名之前，已忽略且不回显内容。`,
        );
      }
      continue;
    }

    currentSection.lines.push({ text: raw, line: lineNumber });
  }

  const groups: NativeIniGroup[] = [];
  const localRules: NativeIniRule[] = [];
  const finalRules: NativeIniRule[] = [];
  const remoteRules: NativeIniRule[] = [];
  const ignoredSections: NativeIniIgnoredSection[] = [];
  const definedGroupNames = new Set<string>();
  const seenRoutingSections = new Set<string>();
  const remoteBindings: RemoteBindings = new Map();
  // Interleaved dialects keep one chain: local rules and set references stay where the file
  // put them, so a remote-first pass can never reorder a local/remote/local profile.
  const placedRules: NativeIniRule[] = [];
  const referencedInlineSets = new Set<string>();
  // Definitions are read up front: a RULE-SET reference may sit above its [ruleset NAME].
  const inlineRuleSets = collectInlineRuleSets(sections, plan, sink);

  let nodeSourcePresent = false;
  let foreignSectionSeen = false;
  let dialectMismatchReported = false;
  let routingSectionSeen = false;
  let localFinalSeen = false;
  let disabledRemoteCount = 0;
  let blockedRemoteCount = 0;

  for (const section of sections) {
    const contentLines = section.lines.filter((line) => line.text.trim().length > 0);
    const isGroups = section.key === plan.groupsSection;
    const isLocal = section.key === plan.localSection;
    const isRemote = plan.layout === 'separate' && section.key === plan.remoteSection;

    if (!isGroups && !isLocal && !isRemote) {
      // A named inline rule set is consumed by its references, not ignored.
      if (matchInlineRuleSetSection(plan, section.key) !== null) continue;

      ignoredSections.push({
        name: section.displayName,
        line: section.line,
        entries: contentLines.length,
      });

      const ignoredCategory = plan.ignoredSections[section.key];
      if (ignoredCategory) {
        const template = IGNORED_SECTION_DIAGNOSTICS[ignoredCategory];
        sink.push(
          template.severity,
          template.code,
          section.line,
          template.describe(section.displayName, contentLines.length),
        );
        if (ignoredCategory === 'nodes' && contentLines.length > 0) nodeSourcePresent = true;
        continue;
      }

      const foreignClient =
        plan.foreignSections[section.key] ??
        plan.foreignSectionPrefixes?.find((entry) => section.key.startsWith(entry.prefix))?.client;
      if (foreignClient) {
        foreignSectionSeen = true;
        if (!dialectMismatchReported) {
          dialectMismatchReported = true;
          sink.push(
            'block',
            'DIALECT_MISMATCH',
            section.line,
            `第 ${section.line} 行的段 [${section.displayName}] 属于其它客户端方言（${foreignClient}），与 ${plan.label} 不符：已阻断并按忽略段计数，不回显内容。`,
          );
        }
        continue;
      }

      if (/rule|filter|policy|group/.test(section.key)) {
        sink.push(
          'block',
          'UNKNOWN_ROUTING_SECTION',
          section.line,
          `段 [${section.displayName}] 可能承载规则或策略，但不在 ${plan.label} 已知段列表内，无法判断是否影响分流，已阻断并忽略（不回显内容）。`,
        );
      } else {
        sink.push(
          'warning',
          'UNKNOWN_SECTION',
          section.line,
          `段 [${section.displayName}] 未被识别，已忽略（${contentLines.length} 项，不回显内容）。`,
        );
      }
      continue;
    }

    routingSectionSeen = true;
    if (seenRoutingSections.has(section.key)) {
      sink.push(
        'warning',
        'SECTION_DUPLICATE',
        section.line,
        `段 [${section.displayName}] 重复出现，已按文件顺序合并（位置仍可定位）。`,
      );
    }
    seenRoutingSections.add(section.key);

    if (isGroups) {
      if (client === 'quantumult-x') {
        parseQuantumultXGroupSection(plan, contentLines, groups, definedGroupNames, sink);
      } else {
        // Loon, Surge and Shadowrocket all spell groups `组名 = 类型, 成员…`.
        parseNameFirstGroupSection(plan, contentLines, groups, definedGroupNames, sink);
      }
      continue;
    }

    if (plan.layout === 'interleaved') {
      for (const { text, line } of contentLines) {
        if (localFinalSeen) {
          sink.push(
            'block',
            'RULE_AFTER_FINAL',
            line,
            `第 ${line} 行位于兜底规则之后，客户端不会执行它；文件顺序对客户端有影响，已阻断且不纳入生效链。`,
          );
          continue;
        }

        const parsed = parseInterleavedRuleLine(plan, text, line, inlineRuleSets, referencedInlineSets, sink);

        if (parsed.kind === 'skip') continue;
        if (parsed.kind === 'blocked') {
          blockedRemoteCount += 1;
          continue;
        }
        if (parsed.kind === 'expanded') {
          for (const rule of parsed.rules) {
            localRules.push(rule);
            placedRules.push(rule);
          }
          continue;
        }
        if (parsed.kind === 'local') {
          if (parsed.isFinal) {
            localFinalSeen = true;
            finalRules.push(parsed.rule);
          } else {
            localRules.push(parsed.rule);
            placedRules.push(parsed.rule);
          }
          continue;
        }
        remoteRules.push(parsed.rule);
        placedRules.push(parsed.rule);
        recordRemoteBinding(remoteBindings, parsed.rule, parsed.url);
      }
      continue;
    }

    if (isLocal) {
      for (const { text, line } of contentLines) {
        if (localFinalSeen) {
          sink.push(
            'block',
            'RULE_AFTER_FINAL',
            line,
            `第 ${line} 行位于兜底规则之后，客户端不会执行它；文件顺序对客户端有影响，已阻断且不纳入生效链。`,
          );
          continue;
        }
        const parsed = parseLocalRuleLine(text, line, sink);
        if (!parsed) continue;
        if (parsed.isFinal) {
          localFinalSeen = true;
          finalRules.push(parsed.rule);
        } else {
          localRules.push(parsed.rule);
        }
      }
      continue;
    }

    for (const { text, line } of contentLines) {
      if (isFinalLike(text)) {
        sink.push(
          'block',
          'FINAL_IN_REMOTE_SECTION',
          line,
          `第 ${line} 行在远程规则段内声明兜底规则，在 ${plan.label} 中语义无效，已阻断。`,
        );
        continue;
      }
      const parsed = parseRemoteRuleLine(plan, text, line, sink);
      if (parsed.kind === 'disabled') {
        disabledRemoteCount += 1;
        continue;
      }
      if (parsed.kind === 'blocked') {
        blockedRemoteCount += 1;
        continue;
      }
      remoteRules.push(parsed.rule);
      recordRemoteBinding(remoteBindings, parsed.rule, parsed.url);
    }
  }

  if (!routingSectionSeen && !foreignSectionSeen) {
    const expectedSections = [...new Set([plan.groupsSection, plan.localSection, plan.remoteSection])]
      .map((name) => `[${name}]`)
      .join(' / ');
    sink.push(
      'block',
      'NO_RECOGNIZED_SECTION',
      sections[0]?.line ?? 0,
      `未识别到 ${plan.label} 的有效段（应为 ${expectedSections}），无法解析分流结构。`,
    );
  }

  for (const [key, set] of inlineRuleSets) {
    if (referencedInlineSets.has(key)) continue;
    sink.push(
      'warning',
      'INLINE_RULESET_UNUSED',
      set.line,
      `第 ${set.line} 行的内嵌规则集「${set.displayName}」未被任何 RULE-SET 引用，未参与分流（不展开、不回显内容）。`,
    );
  }

  for (const bindings of remoteBindings.values()) {
    if (bindings.length < 2) continue;
    const described = bindings.map((binding) => `${binding.tag ?? '未命名'}→${binding.policy}`).join('、');
    sink.push(
      'warning',
      'REMOTE_DUPLICATE_URL',
      bindings[1]?.line ?? 0,
      `同一远程来源存在 ${bindings.length} 次生效绑定（${described}），分别展开、分别计数，不合并、不去重。`,
    );
  }

  const orderedRules: NativeIniRule[] =
    plan.layout === 'interleaved' ? [...placedRules, ...finalRules] : [...localRules, ...remoteRules, ...finalRules];

  for (const rule of finalRules) {
    sink.push(
      'info',
      'FINAL_PLACED_LAST',
      rule.line,
      `第 ${rule.line} 行兜底规则恒置于生效链末位，不阻断任何本地或远程规则。`,
    );
  }

  if (finalRules.length > 1) {
    sink.push(
      'warning',
      'FINAL_DUPLICATE',
      finalRules[1]?.line ?? 0,
      `文件中存在 ${finalRules.length} 条兜底规则，已按文件顺序全部保留并置于末位，请确认是否为预期。`,
    );
  }

  for (const rule of orderedRules) {
    if (resolvePolicyTarget(rule.policy, definedGroupNames, plan.builtinPolicies)) continue;
    if (nodeSourcePresent) {
      sink.push(
        'warning',
        'UNRESOLVED_POLICY_TARGET',
        rule.line,
        `第 ${rule.line} 行目标未在策略组中定义，需要显式绑定节点。`,
      );
    } else {
      sink.push(
        'block',
        'UNDEFINED_POLICY_TARGET',
        rule.line,
        `第 ${rule.line} 行目标未在策略组中定义，也无内建策略可对应，已阻断。`,
      );
    }
  }

  if (orderedRules.length === 0 && routingSectionSeen) {
    sink.push('block', 'NO_RULES', 0, `${plan.label} 段内没有任何可用规则，无法构成分流结构。`);
  }

  return {
    client,
    groups,
    rules: orderedRules,
    diagnostics: sink.list(),
    summary: {
      detectedDialect: foreignSectionSeen ? 'unknown' : routingSectionSeen ? client : 'unknown',
      groupCount: groups.length,
      localRuleCount: orderedRules.filter((rule) => rule.kind === 'local').length,
      remoteRuleCount: remoteRules.length,
      remoteSourceCount: remoteBindings.size,
      disabledRemoteCount,
      blockedRemoteCount,
      hasFinal: finalRules.length > 0,
      ignoredSections,
    },
  };
}

function parseQuantumultXGroupSection(
  plan: DialectPlan,
  lines: RawLine[],
  groups: NativeIniGroup[],
  definedGroupNames: Set<string>,
  sink: Sink,
): void {
  for (const { text, line } of lines) {
    const match = /^([^=]+?)\s*=\s*([\s\S]*)$/.exec(text.trim());
    if (!match) {
      sink.push(
        'block',
        'GROUP_MALFORMED',
        line,
        `第 ${line} 行策略组不是「类型 = 名称, 成员…」形式，无法解析，已阻断。`,
      );
      continue;
    }

    const rawKind = (match[1] ?? '').trim().toLowerCase();
    const { names, options } = splitIniTokens(match[2] ?? '');
    const name = (names[0] ?? '').trim();

    if (!rawKind) {
      sink.push('block', 'GROUP_MISSING_TYPE', line, `第 ${line} 行策略组缺少类型，已阻断。`);
      continue;
    }
    if (!name) {
      sink.push('block', 'GROUP_MISSING_NAME', line, `第 ${line} 行策略组缺少名称，已阻断。`);
      continue;
    }
    if (definedGroupNames.has(name)) {
      sink.push(
        'warning',
        'GROUP_DUPLICATE_NAME',
        line,
        `第 ${line} 行重复定义策略组「${name}」，保留首次定义并标记待核（不静默覆盖）。`,
      );
      continue;
    }
    definedGroupNames.add(name);

    const candidates = names.slice(1);
    const groupExtras = readGroupOptions(plan, name, line, options, sink);

    const type = plan.groupTypes[rawKind];
    if (!type) {
      sink.push(
        'warning',
        'GROUP_UNSUPPORTED_TYPE',
        line,
        `第 ${line} 行策略组「${name}」使用未支持的类型「${rawKind}」，已跳过该组（不猜测其语义）。`,
      );
      continue;
    }

    if (candidates.length === 0) {
      sink.push('info', 'GROUP_NO_CANDIDATES', line, `第 ${line} 行策略组「${name}」没有显式成员，生成待绑定槽位。`);
    }

    groups.push({ name, type, candidates, line, ...groupExtras });
  }
}

/**
 * Parses a name-first group section (`组名 = 类型, 成员…`): Loon, Surge and Shadowrocket
 * all use this shape, so the differences live in the dialect plan rather than in three
 * copies of the loop.
 *
 * Surge `smart` is kept as a url-test structure with `surgeSmart` because its runtime quality
 * steering exists on Surge only. A documented type this contract still cannot express (load
 * balancing, random) blocks the group instead of being downgraded to `select`, and a bare
 * member-position directive (`include-all` and friends) blocks it too: its membership is
 * decided at runtime and cannot be written down.
 */
function parseNameFirstGroupSection(
  plan: DialectPlan,
  lines: RawLine[],
  groups: NativeIniGroup[],
  definedGroupNames: Set<string>,
  sink: Sink,
): void {
  for (const { text, line } of lines) {
    const match = /^([^=]+?)\s*=\s*([\s\S]*)$/.exec(text.trim());
    if (!match) {
      sink.push(
        'block',
        'GROUP_MALFORMED',
        line,
        `第 ${line} 行策略组不是「组名 = 类型, 成员…」形式，无法解析，已阻断。`,
      );
      continue;
    }

    const name = (match[1] ?? '').trim();
    const { names, options } = splitIniTokens(match[2] ?? '');
    const rawKind = (names[0] ?? '').trim();

    if (!name) {
      sink.push('block', 'GROUP_MISSING_NAME', line, `第 ${line} 行策略组缺少名称，已阻断。`);
      continue;
    }
    if (!rawKind) {
      sink.push(
        'block',
        'GROUP_MISSING_TYPE',
        line,
        `第 ${line} 行策略组「${name}」缺少类型，已阻断（不猜测默认组类型）。`,
      );
      continue;
    }
    if (definedGroupNames.has(name)) {
      sink.push(
        'warning',
        'GROUP_DUPLICATE_NAME',
        line,
        `第 ${line} 行重复定义策略组「${name}」，保留首次定义并标记待核（不静默覆盖）。`,
      );
      continue;
    }
    definedGroupNames.add(name);

    const candidates = names.slice(1);
    // Surge `smart` keeps its url-test structure; the flag marks the Surge-only semantics.
    const surgeSmart = plan === DIALECT_PLANS['surge'] && rawKind.toLowerCase() === 'smart';

    const blockedType = plan.blockedGroupTypes.get(rawKind.toLowerCase());
    if (blockedType) {
      sink.push(
        'block',
        'GROUP_TYPE_BLOCKED',
        line,
        `第 ${line} 行策略组「${name}」使用类型「${rawKind}」：${blockedType}；已阻断该组（不降级为 select、不猜测语义）。`,
      );
      continue;
    }

    const bareDirective = candidates.find((candidate) => plan.bareGroupDirectives.has(candidate.toLowerCase()));
    if (bareDirective) {
      sink.push(
        'block',
        'GROUP_DIRECTIVE_BLOCKED',
        line,
        `第 ${line} 行策略组「${name}」含成员位指令「${bareDirective}」：成员集合由客户端运行时决定，规则契约无法表达；已阻断该组并生成待绑定说明（不猜测成员）。`,
      );
      continue;
    }

    const groupExtras = readGroupOptions(plan, name, line, options, sink);

    const type = plan.groupTypes[rawKind.toLowerCase()];
    if (!type) {
      sink.push(
        'warning',
        'GROUP_UNSUPPORTED_TYPE',
        line,
        `第 ${line} 行策略组「${name}」使用未支持的类型「${rawKind}」，已跳过该组（不猜测其语义）。`,
      );
      continue;
    }

    if (candidates.length === 0) {
      sink.push('info', 'GROUP_NO_CANDIDATES', line, `第 ${line} 行策略组「${name}」没有显式成员，生成待绑定槽位。`);
    }

    groups.push({
      name,
      type,
      candidates,
      line,
      ...groupExtras,
      ...(surgeSmart ? { surgeSmart: true as const } : {}),
    });
  }

  // Forward references are legal, so group references are checked once the section is read.
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index];
    if (!group?.includedGroups) continue;
    const missing = group.includedGroups.filter((reference) => !definedGroupNames.has(reference));
    if (missing.length === 0) continue;
    sink.push(
      'block',
      'GROUP_INCLUDE_UNDEFINED',
      group.line,
      `第 ${group.line} 行策略组「${group.name}」引用的策略组 ${missing.join('、')} 在本文件内没有定义，成员集合不完整，已阻断该组（不猜测成员）。`,
    );
    groups.splice(index, 1);
    definedGroupNames.delete(group.name);
  }
}

/** Extras a policy group can carry into the contract; everything else is diagnosed. */
type NativeIniGroupExtras = Partial<Pick<NativeIniGroup, 'filter' | 'test' | 'includedGroups' | 'usesNodes'>>;

/**
 * Maps a group's parameters onto the contract.
 *
 * - Presentation-only parameters (icons) are ignored with an info diagnostic.
 * - Filter / test parameters are kept so the group keeps its real meaning.
 * - Documented but unexpressible parameters block, and unknown parameters warn:
 *   neither is dropped silently, and no value is echoed back.
 */
function readGroupOptions(
  plan: DialectPlan,
  name: string,
  line: number,
  options: { key: string; value: string }[],
  sink: Sink,
): NativeIniGroupExtras {
  const groupPlan = plan.groupOptions;
  let filter: string | undefined;
  let url: string | undefined;
  let intervalSec: number | undefined;
  let toleranceMs: number | undefined;
  let quanxAliveChecking: boolean | undefined;
  let includedGroups: string[] | undefined;
  let usesNodes: boolean | undefined;
  const seenSurgeSourceParams = new Set<string>();

  for (const option of options) {
    const value = option.value.trim();

    if (groupPlan.displayOnly.has(option.key)) {
      sink.push(
        'info',
        'GROUP_DISPLAY_ONLY_PARAM',
        line,
        `第 ${line} 行策略组「${name}」的参数「${option.key}」只影响展示，不参与选路，已忽略且不回显取值。`,
      );
      continue;
    }

    if (groupPlan.filterKey !== null && option.key === groupPlan.filterKey) {
      if (!value) {
        sink.push(
          'block',
          'GROUP_PARAM_INVALID',
          line,
          `第 ${line} 行策略组「${name}」的参数「${option.key}」为空，无法判断候选范围，已阻断（不猜测）。`,
        );
        continue;
      }
      filter = value;
      continue;
    }

    if (groupPlan.testUrlKeys.has(option.key)) {
      const inspected = inspectRemoteUrl(value);
      if (!inspected.ok || inspected.hasCredentials || inspected.hadQueryOrHash) {
        sink.push(
          'block',
          'GROUP_TEST_URL_UNSAFE',
          line,
          `第 ${line} 行策略组「${name}」的探测地址不可用，或需要去掉凭据/查询串才可用（与原值不等价），已阻断且不回显取值。`,
        );
        continue;
      }
      url = value;
      continue;
    }

    if (groupPlan.intervalKeys.has(option.key)) {
      const seconds = Number(value);
      if (
        Number.isInteger(seconds) &&
        seconds >= GROUP_INTERVAL_RANGE.minSec &&
        seconds <= GROUP_INTERVAL_RANGE.maxSec
      ) {
        intervalSec = seconds;
      } else {
        sink.push(
          'block',
          'GROUP_PARAM_INVALID',
          line,
          `第 ${line} 行策略组「${name}」的参数「${option.key}」超出可用范围，已阻断（不回显取值）。`,
        );
      }
      continue;
    }

    if (groupPlan.toleranceKeys.has(option.key)) {
      const tolerance = Number(value);
      if (
        Number.isInteger(tolerance) &&
        tolerance >= GROUP_TOLERANCE_RANGE.minMs &&
        tolerance <= GROUP_TOLERANCE_RANGE.maxMs
      ) {
        toleranceMs = tolerance;
      } else {
        sink.push(
          'block',
          'GROUP_PARAM_INVALID',
          line,
          `第 ${line} 行策略组「${name}」的参数「${option.key}」超出可用范围，已阻断（不回显取值）。`,
        );
      }
      continue;
    }

    if (plan === DIALECT_PLANS['quantumult-x'] && option.key === 'alive-checking' && /^(true|false)$/i.test(value)) {
      quanxAliveChecking = value.toLowerCase() === 'true';
      continue;
    }

    // Surge groups may take members from other groups, a node subscription or every proxy:
    // only the reference shape is kept and no source value is ever echoed.
    if (plan === DIALECT_PLANS['surge'] && SURGE_GROUP_SOURCE_KEYS.has(option.key)) {
      if (seenSurgeSourceParams.has(option.key)) {
        sink.push(
          'block',
          'GROUP_PARAM_DUPLICATE',
          line,
          `第 ${line} 行策略组「${name}」重复给出参数「${option.key}」，无法确定生效取值，已阻断（不回显取值）。`,
        );
        continue;
      }
      seenSurgeSourceParams.add(option.key);

      if (option.key === 'include-other-group') {
        const members = value
          .replace(/^"([\s\S]*)"$/, '$1')
          .split(';')
          .map((entry) => entry.trim());
        if (members.some((entry) => entry.length === 0)) {
          sink.push(
            'block',
            'GROUP_PARAM_INVALID',
            line,
            `第 ${line} 行策略组「${name}」的参数「include-other-group」含空组名，引用集合不明确，已阻断（不猜测）。`,
          );
          continue;
        }
        includedGroups = members;
        sink.push(
          'info',
          'GROUP_INCLUDED_GROUPS',
          line,
          `第 ${line} 行策略组「${name}」通过 include-other-group 引用策略组 ${members.join('、')}：按组引用保留，不计入显式成员。`,
        );
        continue;
      }

      if (option.key === 'update-interval') {
        sink.push(
          'info',
          'GROUP_SUBSCRIPTION_INTERVAL_REBIND',
          line,
          `第 ${line} 行策略组「${name}」的参数「update-interval」是节点订阅的刷新周期：重新绑定后由你自有的订阅配置决定，不继承原始来源、不回显取值。`,
        );
        continue;
      }

      if (option.key === 'policy-path') {
        if (!value) {
          sink.push(
            'block',
            'GROUP_PARAM_INVALID',
            line,
            `第 ${line} 行策略组「${name}」的参数「policy-path」为空，节点来源不明确，已阻断（不猜测来源）。`,
          );
          continue;
        }
        usesNodes = true;
        sink.push(
          'info',
          'GROUP_NODE_SOURCE_UNBOUND',
          line,
          `第 ${line} 行策略组「${name}」的成员来自节点订阅来源：只保留待绑定标记，不保存原始地址、不继承原始来源，请在绑定后指向你自己的订阅。`,
        );
        continue;
      }

      // include-all-proxies
      if (!TRUTHY_VALUES.has(value.toLowerCase())) {
        sink.push(
          'block',
          'GROUP_PARAM_INVALID',
          line,
          `第 ${line} 行策略组「${name}」的参数「include-all-proxies」取值无法识别，成员集合不明确，已阻断（不回显取值）。`,
        );
        continue;
      }
      usesNodes = true;
      sink.push(
        'info',
        'GROUP_NODE_SOURCE_UNBOUND',
        line,
        `第 ${line} 行策略组「${name}」按全部代理收集成员：只保留待绑定标记，节点集合由绑定后的来源决定。`,
      );
      continue;
    }

    const unsupportedReason = groupPlan.unsupported.get(option.key);
    if (unsupportedReason) {
      sink.push(
        'block',
        'GROUP_PARAM_UNSUPPORTED',
        line,
        `第 ${line} 行策略组「${name}」的参数「${option.key}」会影响分组行为，但${unsupportedReason}：已阻断，不做静默丢弃（不回显取值）。`,
      );
      continue;
    }

    sink.push(
      'warning',
      'GROUP_PARAM_UNKNOWN',
      line,
      `第 ${line} 行策略组「${name}」含未识别参数「${option.key}」，未映射（不回显取值），请人工确认是否影响选路。`,
    );
  }

  return {
    ...(filter !== undefined ? { filter } : {}),
    ...(includedGroups !== undefined ? { includedGroups } : {}),
    ...(usesNodes !== undefined ? { usesNodes: true } : {}),
    ...(url !== undefined || intervalSec !== undefined || toleranceMs !== undefined || quanxAliveChecking !== undefined
      ? {
          test: {
            ...(url !== undefined ? { url } : {}),
            ...(intervalSec !== undefined ? { intervalSec } : {}),
            ...(toleranceMs !== undefined ? { toleranceMs } : {}),
            ...(quanxAliveChecking !== undefined ? { quanxAliveChecking } : {}),
          },
        }
      : {}),
  };
}

/**
 * Parses a native Quantumult X / Loon / Surge / Shadowrocket INI profile into a
 * client-neutral structure.
 *
 * The caller must name the client: Surge and Shadowrocket share [Proxy Group] / [Rule], so
 * the common sections cannot tell that pair apart and no auto-detection is attempted here.
 * Proprietary constructs are identified on their own (a Surge `[ruleset NAME]` inline set
 * is foreign syntax for Shadowrocket).
 *
 * Order contract:
 * - Quantumult X / Loon keep two sections: local (file order) -> remote (file order) ->
 *   final, so FINAL never shadows a remote binding.
 * - Surge / Shadowrocket keep one [Rule] section where file order is the effective order, so
 *   a local A -> REMOTE B -> local A -> FINAL profile is preserved verbatim; remote
 *   references are never pulled ahead of the local rules around them.
 * Rules that sit after a FINAL line are reported with a block diagnostic and kept out of the
 * effective chain in both layouts.
 *
 * Never returns node/subscription content and never fetches a remote or inline source.
 * Remote items whose URL or parameters cannot be honoured are blocked and left out of the
 * effective chain instead of being reduced, and group parameters are mapped (filter/test) or
 * blocked — never dropped silently.
 */
export function parseNativeIni(text: string, client: NativeIniClient): NativeIniParseResult {
  const plan = DIALECT_PLANS[client];
  if (!plan) {
    return {
      client,
      groups: [],
      rules: [],
      diagnostics: [
        {
          severity: 'block',
          code: 'CLIENT_NOT_IMPLEMENTED',
          line: 0,
          message: `客户端「${client}」的原生 INI 方言尚未实现（C/D 批覆盖 Quantumult X、Loon、Surge 与 Shadowrocket）；接线时以 NATIVE_INI_CLIENT_SUPPORT 判定。`,
        },
      ],
      summary: emptySummary('unknown'),
    };
  }

  const sink = createDiagnosticSink();
  const source = typeof text === 'string' ? text : '';

  if (source.length > MAX_INPUT_LENGTH) {
    sink.push('block', 'INPUT_TOO_LARGE', 0, `输入超过 ${MAX_INPUT_LENGTH} 字符上限，已阻断且不返回任何分组或规则。`);
    return {
      client,
      groups: [],
      rules: [],
      diagnostics: sink.list(),
      summary: emptySummary(client),
    };
  }

  if (source.length > LARGE_INPUT_LENGTH) {
    sink.push('warning', 'INPUT_LARGE', 0, `输入超过 ${LARGE_INPUT_LENGTH} 字符，解析结果的展开规模需人工确认。`);
  }

  try {
    const parsed = parseProfile(source, client, plan, sink);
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
    return {
      client,
      groups: [],
      rules: [],
      diagnostics: sink.list(),
      summary: emptySummary(client),
    };
  }
}
