import { parseCidrRange } from '../rules/conflicts';
import type { PolicyRef } from '../../shared/schemas/card';

/** One rule line from `rules:` (already parsed once by W9a; the structure diagram reuses it). */
export type ProRuleEntry = {
  /** 1-based line in the `rules:` block. */
  line: number;
  /** Upper-case rule head, e.g. `RULE-SET`, `MATCH`, `DOMAIN-SUFFIX`. */
  type: string;
  /** Second token (rule-set name, domain, IP, …). */
  value: string;
  /** Policy group / builtin policy this rule routes to. */
  target: string;
  /** `rule-providers` key when `type === 'RULE-SET'`. */
  provider?: string;
  /** Raw rule line, shown in the diagram's readable list view. */
  raw: string;
};

/** Parsed group definition with the raw "has members" flag the importer cannot keep. */
export type ProStructureGroup = {
  /** App-card id from the existing importer (synthetic rule targets included). */
  cardId: string;
  name: string;
  /** 1-based line of the group key, or `null` when the importer synthesized it from a rule. */
  line: number | null;
  type: string;
  hidden: boolean;
  /** `true` when the group is declared in `proxy-groups` (not synthesized from a rule). */
  declared: boolean;
  /** `false` when `proxy-groups` declares the group without proxies / use / include-all. */
  hasMembers: boolean;
  /** Candidate references, straight from the importer's parsed card. */
  candidates: PolicyRef[];
  matchers: number;
};

export type ProStructurePool = {
  id: string;
  name: string;
  line: number | null;
  type: string;
  slotId?: string;
};

export type ProStructureSlot = { id: string; name: string; line: number | null };

export type ProStructureRuleProvider = {
  name: string;
  line: number;
  behavior?: string;
  format?: string;
  /** Inline `payload:` entries — the only rule sets that can be checked offline (B4-W9c). */
  payload?: string[];
  /** `true` when the provider is downloaded from a URL (or mrs), so it needs data at runtime. */
  remote?: boolean;
};

/** One `nameserver-policy` key, in file order (first matching key wins in mihomo). */
export type ProDnsPolicyEntry = { key: string; servers: string[] };

/**
 * The DNS block as written in the raw YAML (B4-W9c).
 *
 * The template `DnsProfile` the importer produces drops `nameserver-policy` /
 * `proxy-server-nameserver`, so the domain test reads them straight from the parsed document
 * instead of asking the backend for anything.
 */
export type ProDnsConfig = {
  /** `false` when the config has no `dns:` section at all. */
  present: boolean;
  enabled: boolean;
  /** Raw `enhanced-mode` (`fake-ip`, `redir-host`, anything else). */
  enhancedMode: string | null;
  nameserver: string[];
  nameserverPolicy: ProDnsPolicyEntry[];
  fakeIpFilter: string[];
  proxyServerNameserver: string[];
  respectRules: boolean;
};

/**
 * Compact structure payload derived from the same single parse that already feeds the
 * 「积木」/「问题」 tabs (B4-W9b design §5.1). The lazily loaded diagram turns it into a
 * four-layer graph; nothing here re-reads the YAML text.
 */
export type ProStructure = {
  rules: ProRuleEntry[];
  groups: ProStructureGroup[];
  pools: ProStructurePool[];
  slots: ProStructureSlot[];
  ruleProviders: ProStructureRuleProvider[];
  /** Number of static `proxies` entries (ignored by templates, shown as one node). */
  staticProxyCount: number;
  /** DNS block for the domain test (design §5.2). */
  dns: ProDnsConfig;
};

/**
 * B4-W9c: pure "domain test" simulation for the professional editor (design §5.2).
 *
 * There is no running kernel here, so everything below is a **static** guess that follows
 * mihomo's documented semantics:
 *   DNS path  →  rules in file order  →  policy group / pool / provider
 *
 * What it deliberately does not do:
 *   - GEOIP / GEOSITE / remote rule sets (`url:`, or `format: mrs`) need data we do not have;
 *     those steps are reported as `unknown` with a 「if it matches → X, otherwise continue」
 *     branch instead of pretending to know the answer.
 *   - process name, ports and network type only take part when the user typed them.
 *
 * No React, no network, no backend, no YAML parsing: the input is W9a's parsed structure.
 * It ships inside the lazily loaded 「测试」 tab only.
 */

/* ------------------------------------------------------------------ input */

export type ProTestTargetKind = 'domain' | 'url' | 'ipv4' | 'ipv6';

export type ProTestTarget = {
  raw: string;
  kind: ProTestTargetKind;
  /** Lower-case hostname without a trailing dot (domain / URL inputs). */
  host: string | null;
  /** Literal IP address, when the input itself is one. */
  ip: string | null;
  ipv6: boolean;
  url: string | null;
  dstPort: number | null;
};

export type ProTestOptions = {
  /** Only considered when filled in by the user (design §5.2). */
  processName?: string;
  dstPort?: number;
  /** `tcp` / `udp`; anything else is treated as "not specified". */
  network?: string;
};

const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function isIpv4(value: string): boolean {
  return IPV4_PATTERN.test(value) && value.split('.').every((octet) => Number(octet) <= 255);
}

function isIpv6(value: string): boolean {
  return value.includes(':') && parseCidrRange(`${value}/128`) !== null;
}

function normalizeHost(value: string): string {
  return value
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
}

/** Parses a domain, URL, IPv4 or IPv6 input. `null` for an empty box. */
export function parseProTestTarget(rawInput: string, options: ProTestOptions = {}): ProTestTarget | null {
  const raw = rawInput.trim();
  if (!raw) return null;
  const fallbackPort = options.dstPort && options.dstPort > 0 ? options.dstPort : null;

  const bracketed = /^\[([0-9a-f:]+)\](?::(\d{1,5}))?$/i.exec(raw);
  if (bracketed && isIpv6(bracketed[1])) {
    return {
      raw,
      kind: 'ipv6',
      host: null,
      ip: bracketed[1].toLowerCase(),
      ipv6: true,
      url: null,
      dstPort: bracketed[2] ? Number(bracketed[2]) : fallbackPort,
    };
  }

  if (isIpv4(raw)) {
    return { raw, kind: 'ipv4', host: null, ip: raw, ipv6: false, url: null, dstPort: fallbackPort };
  }
  if (!raw.includes('://') && raw.includes(':') && isIpv6(raw)) {
    return { raw, kind: 'ipv6', host: null, ip: raw.toLowerCase(), ipv6: true, url: null, dstPort: fallbackPort };
  }

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      const host = normalizeHost(parsed.hostname);
      const protocolPort = parsed.protocol === 'https:' ? 443 : parsed.protocol === 'http:' ? 80 : null;
      const dstPort = parsed.port ? Number(parsed.port) : (fallbackPort ?? protocolPort);
      if (isIpv4(host)) {
        return { raw, kind: 'url', host, ip: host, ipv6: false, url: raw, dstPort };
      }
      if (isIpv6(host)) {
        return { raw, kind: 'url', host, ip: host, ipv6: true, url: raw, dstPort };
      }
      return { raw, kind: 'url', host, ip: null, ipv6: false, url: raw, dstPort };
    } catch {
      // Not a usable URL; fall through to plain host parsing.
    }
  }

  const hostPort = /^([^/:]+):(\d{1,5})(\/.*)?$/.exec(raw);
  if (hostPort) {
    const host = normalizeHost(hostPort[1]);
    const dstPort = Number(hostPort[2]);
    if (isIpv4(host)) return { raw, kind: 'ipv4', host, ip: host, ipv6: false, url: null, dstPort };
    return {
      raw,
      kind: hostPort[3] ? 'url' : 'domain',
      host,
      ip: null,
      ipv6: false,
      url: hostPort[3] ? `https://${raw}` : null,
      dstPort,
    };
  }

  if (raw.includes('/')) {
    const host = normalizeHost(raw.slice(0, raw.indexOf('/')));
    return { raw, kind: 'url', host, ip: null, ipv6: false, url: `https://${raw}`, dstPort: fallbackPort ?? 443 };
  }

  return {
    raw,
    kind: 'domain',
    host: normalizeHost(raw),
    ip: null,
    ipv6: false,
    url: null,
    dstPort: fallbackPort,
  };
}

/* -------------------------------------------------------------------- DNS */

export type ProTestDnsSource = 'policy' | 'default' | 'unknown' | 'skipped';

export type ProTestDns = {
  /** `false` when the config has no `dns:` section. */
  present: boolean;
  enabled: boolean;
  enhancedMode: string | null;
  /** `applied` = fake IP is handed out; `filtered` = listed in fake-ip-filter; `unknown` = needs data. */
  fakeIpStatus: 'applied' | 'filtered' | 'unknown' | 'none';
  fakeIpFilterEntry: string | null;
  fakeIpFilterUnknownEntry: string | null;
  nameserverSource: ProTestDnsSource;
  /** Matched `nameserver-policy` key. */
  policyKey: string | null;
  policyServers: string[];
  /** Earlier `nameserver-policy` keys that need data, so the hit above is not guaranteed. */
  policyUnknownKeys: string[];
  defaultServers: string[];
  proxyServerNameserver: string[];
  respectRules: boolean;
  /** `true` when the input is an IP, so mihomo never looks it up. */
  querySkipped: boolean;
};

function stripDomainPattern(entry: string): string {
  return entry
    .trim()
    .toLowerCase()
    .replace(/^(?:\+\.|\*\.)/, '');
}

function domainMatchesEntry(entry: string, host: string): boolean {
  const cleaned = stripDomainPattern(entry);
  if (!cleaned) return false;
  return host === cleaned || host.endsWith(`.${cleaned}`);
}

/** Resolves the DNS path for one target (design §5.2, step 1). */
export function resolveProTestDns(target: ProTestTarget, dns: ProDnsConfig): ProTestDns {
  const base: ProTestDns = {
    present: dns.present,
    enabled: dns.enabled,
    enhancedMode: dns.enhancedMode,
    fakeIpStatus: 'none',
    fakeIpFilterEntry: null,
    fakeIpFilterUnknownEntry: null,
    nameserverSource: 'skipped',
    policyKey: null,
    policyServers: [],
    policyUnknownKeys: [],
    defaultServers: dns.nameserver,
    proxyServerNameserver: dns.proxyServerNameserver,
    respectRules: dns.respectRules,
    querySkipped: false,
  };

  // An IP literal never goes through the resolver.
  if (target.ip) return { ...base, querySkipped: true };
  if (!dns.present || !dns.enabled) return base;

  const host = target.host ?? '';
  let fakeIpStatus: ProTestDns['fakeIpStatus'] = dns.enhancedMode === 'fake-ip' ? 'applied' : 'none';
  let fakeIpFilterEntry: string | null = null;
  let fakeIpFilterUnknownEntry: string | null = null;

  if (fakeIpStatus === 'applied') {
    for (const entry of dns.fakeIpFilter) {
      const lower = entry.trim().toLowerCase();
      if (lower.startsWith('geosite:') || lower.startsWith('rule-set:')) {
        fakeIpFilterUnknownEntry = fakeIpFilterUnknownEntry ?? entry;
        continue;
      }
      if (domainMatchesEntry(entry, host)) {
        fakeIpFilterEntry = entry;
        fakeIpStatus = 'filtered';
        break;
      }
    }
    // An entry we cannot read wins over "not listed": the domain may still be filtered.
    if (fakeIpStatus === 'applied' && fakeIpFilterUnknownEntry) fakeIpStatus = 'unknown';
  }

  let nameserverSource: ProTestDnsSource = dns.nameserver.length > 0 ? 'default' : 'unknown';
  let policyKey: string | null = null;
  let policyServers: string[] = [];
  const policyUnknownKeys: string[] = [];

  for (const entry of dns.nameserverPolicy) {
    const lower = entry.key.trim().toLowerCase();
    if (lower.startsWith('geosite:') || lower.startsWith('rule-set:')) {
      // A data-backed key could match earlier; record it and keep looking for a sure hit.
      if (!policyKey) policyUnknownKeys.push(entry.key);
      continue;
    }
    if (domainMatchesEntry(entry.key, host)) {
      policyKey = entry.key;
      policyServers = entry.servers;
      break;
    }
  }
  if (policyKey) nameserverSource = 'policy';
  else if (policyUnknownKeys.length > 0) nameserverSource = 'unknown';

  return {
    ...base,
    fakeIpStatus,
    fakeIpFilterEntry,
    fakeIpFilterUnknownEntry,
    nameserverSource,
    policyKey,
    policyServers,
    policyUnknownKeys,
    respectRules: dns.respectRules,
  };
}

/* ------------------------------------------------------------------ rules */

export type ProTestMissingInput = 'process' | 'dst-port' | 'network' | 'src-port' | 'src-ip';

export type ProTestStepReason =
  | 'value-mismatch'
  | 'type-mismatch'
  | 'no-resolve'
  | 'need-input'
  | 'need-dns'
  | 'need-data'
  | 'logic-false'
  | 'unsupported';

export type ProTestStepStatus = 'matched' | 'skipped' | 'unknown';

export type ProTestStep = {
  /** Position in `rules:` (0-based). */
  index: number;
  line: number;
  /** Upper-case rule head (`RULE-SET`, `MATCH`, `AND`, …). */
  type: string;
  value: string;
  target: string;
  raw: string;
  provider?: string;
  /** `true` for `no-resolve` rules. */
  noResolve: boolean;
  status: ProTestStepStatus;
  reason?: ProTestStepReason;
  /** Input that would decide a `need-input` step. */
  missing?: ProTestMissingInput;
  /** Inline rule-set entry that matched, or the provider problem that blocked a decision. */
  detail?: string;
  /** Logical expression that matched (`AND,((…),(…))`). */
  expression?: string;
};

type Condition =
  | { op: 'rule'; type: string; value: string; noResolve: boolean }
  | { op: 'and' | 'or'; items: Condition[] }
  | { op: 'not'; item: Condition };

/** Splits on top-level commas only, so `AND,((A,b),(C,d)),X` keeps its shape. */
function splitTopLevel(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (char === '(') depth += 1;
    else if (char === ')') depth = Math.max(0, depth - 1);
    else if (char === ',' && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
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
    for (let i = 0; i < text.length - 1; i += 1) {
      if (text[i] === '(') depth += 1;
      else if (text[i] === ')') depth -= 1;
      if (depth === 0) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll) return text;
    text = text.slice(1, -1).trim();
  }
}

/** Parses a mihomo logical condition (`(DOMAIN,a.com)`, `(AND,((…),(…)))`) — local to this chunk. */
function parseCondition(expression: string): Condition | null {
  const text = unwrapParentheses(expression);
  const parts = splitTopLevel(text);
  if (parts.length < 2) return null;
  const head = parts[0].toUpperCase();

  if (head === 'AND' || head === 'OR') {
    const body = unwrapParentheses(parts.slice(1).join(','));
    const items: Condition[] = [];
    for (const sub of splitTopLevel(body)) {
      const parsed = parseCondition(sub);
      if (!parsed) return null;
      items.push(parsed);
    }
    if (items.length === 0) return null;
    return { op: head === 'AND' ? 'and' : 'or', items };
  }
  if (head === 'NOT') {
    const inner = parseCondition(parts.slice(1).join(','));
    return inner ? { op: 'not', item: inner } : null;
  }
  const noResolve = parts.slice(2).some((option) => option.toLowerCase() === 'no-resolve');
  return { op: 'rule', type: head, value: parts[1] ?? '', noResolve };
}

function formatCondition(condition: Condition): string {
  if (condition.op === 'rule') {
    return `${condition.type},${condition.value}${condition.noResolve ? ',no-resolve' : ''}`;
  }
  if (condition.op === 'not') return `NOT,(${formatCondition(condition.item)})`;
  return `${condition.op.toUpperCase()},(${condition.items.map(formatCondition).join(',')})`;
}

type ProviderMap = ReadonlyMap<string, ProStructureRuleProvider>;

type AtomContext = {
  target: ProTestTarget;
  options: ProTestOptions;
  providers: ProviderMap;
};

type AtomResult =
  | { status: 'matched'; detail?: string }
  | { status: 'not'; noResolve?: boolean; typeMismatch?: boolean }
  | {
      status: 'unknown';
      reason: 'need-input' | 'need-dns' | 'need-data' | 'unsupported';
      missing?: ProTestMissingInput;
      detail?: string;
    };

/** Rule types that need a database we do not have offline (design §5.2 boundary). */
const GEO_DATA_TYPES = new Set(['GEOIP', 'GEOSITE']);

function ipInCidr(ip: string, cidr: string): boolean {
  const point = parseCidrRange(ip.includes('/') ? ip : `${ip}/${ip.includes(':') ? 128 : 32}`);
  const range = parseCidrRange(cidr.includes('/') ? cidr : `${cidr}/${cidr.includes(':') ? 128 : 32}`);
  if (!point || !range || point.ipv6 !== range.ipv6) return false;
  return point.start >= range.start && point.start <= range.end;
}

function portInRange(port: number, spec: string): boolean {
  const [startText, endText = startText] = spec.trim().split('-');
  const start = Number(startText);
  const end = Number(endText);
  if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
  return port >= start && port <= end;
}

function regexTest(pattern: string, value: string): boolean {
  try {
    return new RegExp(pattern.replace(/^\(\?i\)/, ''), 'i').test(value);
  } catch {
    return false;
  }
}

/** Reads one `rule-providers` payload entry as a domain / keyword pattern. */
function matchDomainEntries(entries: readonly string[], host: string | null): AtomResult {
  if (!host) return { status: 'not', typeMismatch: true };
  let unknown: string | null = null;
  for (const entry of entries) {
    const lower = entry.trim().toLowerCase();
    if (!lower) continue;
    if (lower.startsWith('geosite:') || lower.startsWith('rule-set:')) {
      unknown = unknown ?? entry;
      continue;
    }
    if (lower.startsWith('keyword:')) {
      if (host.includes(lower.slice('keyword:'.length))) return { status: 'matched', detail: entry };
      continue;
    }
    if (domainMatchesEntry(lower, host)) return { status: 'matched', detail: entry };
  }
  if (unknown) return { status: 'unknown', reason: 'need-data', detail: unknown };
  return { status: 'not' };
}

function evalRuleSet(name: string, noResolve: boolean, context: AtomContext): AtomResult {
  const provider = context.providers.get(name);
  if (!provider) return { status: 'unknown', reason: 'need-data', detail: 'missing-provider' };
  if ((provider.format ?? '').toLowerCase() === 'mrs') {
    return { status: 'unknown', reason: 'need-data', detail: 'mrs' };
  }
  const payload = provider.payload ?? [];
  if (payload.length === 0)
    return { status: 'unknown', reason: 'need-data', detail: provider.remote ? 'remote' : 'empty' };

  const behavior = (provider.behavior ?? '').toLowerCase();
  if (behavior === 'domain') return matchDomainEntries(payload, context.target.host);

  if (behavior === 'ipcidr') {
    const ip = context.target.ip;
    if (ip) {
      for (const entry of payload) {
        if (ipInCidr(ip, entry.trim())) return { status: 'matched', detail: entry };
      }
      return { status: 'not' };
    }
    if (!context.target.host) return { status: 'not', typeMismatch: true };
    if (noResolve) return { status: 'not', noResolve: true };
    return { status: 'unknown', reason: 'need-dns' };
  }

  // `classical` payloads are ordinary rules (`DOMAIN-SUFFIX,a.com`). When `behavior` is missing,
  // decide per entry: a comma means a rule, otherwise treat it as a domain suffix.
  for (const entry of payload) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    if (behavior !== 'classical' && !trimmed.includes(',')) {
      const result = matchDomainEntries([trimmed], context.target.host);
      if (result.status === 'matched') return result;
      if (result.status === 'unknown') return result;
      continue;
    }
    const parts = splitTopLevel(trimmed);
    const result = evalAtom(parts[0]?.toUpperCase() ?? '', parts[1] ?? '', noResolve, context);
    if (result.status === 'matched') return { status: 'matched', detail: trimmed };
    if (result.status === 'unknown') return result;
  }
  return { status: 'not' };
}

function evalAtom(type: string, value: string, noResolve: boolean, context: AtomContext): AtomResult {
  const { target, options } = context;
  const host = target.host;
  const lowerValue = value.trim().toLowerCase();

  switch (type) {
    case 'DOMAIN':
      if (!host) return { status: 'not', typeMismatch: true };
      return host === lowerValue ? { status: 'matched' } : { status: 'not' };

    case 'DOMAIN-SUFFIX':
      return matchDomainEntries([value], host);

    case 'DOMAIN-KEYWORD':
      if (!host) return { status: 'not', typeMismatch: true };
      return host.includes(lowerValue) ? { status: 'matched' } : { status: 'not' };

    case 'DOMAIN-REGEX':
      if (!host) return { status: 'not', typeMismatch: true };
      return regexTest(value, host) ? { status: 'matched' } : { status: 'not' };

    case 'URL-REGEX': {
      const candidate = target.url ?? (host ? `https://${host}` : null);
      if (!candidate) return { status: 'not', typeMismatch: true };
      return regexTest(value, candidate) ? { status: 'matched' } : { status: 'not' };
    }

    case 'IP-CIDR':
    case 'IP-CIDR6':
      if (target.ip) return ipInCidr(target.ip, value) ? { status: 'matched' } : { status: 'not' };
      if (!host) return { status: 'not', typeMismatch: true };
      // mihomo resolves the domain first — unless the rule opted out with `no-resolve`.
      if (noResolve) return { status: 'not', noResolve: true };
      return { status: 'unknown', reason: 'need-dns' };

    case 'SRC-IP-CIDR':
      return { status: 'unknown', reason: 'need-input', missing: 'src-ip' };

    case 'DST-PORT': {
      const port = options.dstPort && options.dstPort > 0 ? options.dstPort : target.dstPort;
      if (!port) return { status: 'unknown', reason: 'need-input', missing: 'dst-port' };
      return portInRange(port, value) ? { status: 'matched' } : { status: 'not' };
    }

    case 'SRC-PORT':
      return { status: 'unknown', reason: 'need-input', missing: 'src-port' };

    case 'PROCESS-NAME': {
      const processName = options.processName?.trim();
      if (!processName) return { status: 'unknown', reason: 'need-input', missing: 'process' };
      return processName.toLowerCase() === lowerValue ? { status: 'matched' } : { status: 'not' };
    }

    case 'NETWORK': {
      const network = options.network?.trim().toLowerCase();
      if (!network) return { status: 'unknown', reason: 'need-input', missing: 'network' };
      return network === lowerValue ? { status: 'matched' } : { status: 'not' };
    }

    case 'RULE-SET':
      return evalRuleSet(value.trim(), noResolve, context);

    default:
      return { status: 'unknown', reason: GEO_DATA_TYPES.has(type) ? 'need-data' : 'unsupported' };
  }
}

type ConditionResult =
  | { status: 'matched'; expression: string }
  | { status: 'not'; logicFalse?: boolean }
  | Extract<AtomResult, { status: 'unknown' }>;

function evalCondition(condition: Condition, context: AtomContext): ConditionResult {
  if (condition.op === 'rule') {
    const result = evalAtom(condition.type, condition.value, condition.noResolve, context);
    if (result.status === 'matched') return { status: 'matched', expression: formatCondition(condition) };
    return result;
  }

  if (condition.op === 'not') {
    const inner = evalCondition(condition.item, context);
    if (inner.status === 'matched') return { status: 'not', logicFalse: true };
    if (inner.status === 'not') return { status: 'matched', expression: formatCondition(condition) };
    return inner;
  }

  let pendingUnknown: Extract<AtomResult, { status: 'unknown' }> | null = null;
  for (const item of condition.items) {
    const result = evalCondition(item, context);
    if (condition.op === 'and') {
      if (result.status === 'not') return { status: 'not', logicFalse: true };
      if (result.status === 'unknown') pendingUnknown = pendingUnknown ?? result;
      continue;
    }
    if (result.status === 'matched') return { status: 'matched', expression: formatCondition(condition) };
    if (result.status === 'unknown') pendingUnknown = pendingUnknown ?? result;
  }
  if (pendingUnknown) return pendingUnknown;
  if (condition.op === 'and') return { status: 'matched', expression: formatCondition(condition) };
  return { status: 'not', logicFalse: true };
}

/** Trailing rule options (`no-resolve`) that follow the policy and are not the target. */
const RULE_OPTION_TOKENS = new Set(['no-resolve']);

/** Splits one raw rule line into head / value / target and its options. */
function parseRuleLine(entry: ProRuleEntry): { head: string; value: string; target: string; noResolve: boolean } {
  const parts = splitTopLevel(entry.raw);
  const head = (parts[0] ?? '').toUpperCase();
  let end = parts.length;
  while (end > 2 && RULE_OPTION_TOKENS.has((parts[end - 1] ?? '').toLowerCase())) end -= 1;
  const target = end > 1 ? (parts[end - 1] ?? '') : '';
  const noResolve = parts.slice(1).some((option) => option.toLowerCase() === 'no-resolve');
  if (head === 'AND' || head === 'OR' || head === 'NOT') {
    return { head, value: parts.slice(1, end - 1).join(','), target, noResolve };
  }
  return { head, value: parts[1] ?? '', target, noResolve };
}

function evaluateRule(entry: ProRuleEntry, index: number, context: AtomContext): ProTestStep {
  const parsed = parseRuleLine(entry);
  const base = {
    index,
    line: entry.line,
    type: parsed.head,
    value: entry.value || parsed.value,
    target: parsed.target || entry.target,
    raw: entry.raw,
    ...(entry.provider ? { provider: entry.provider } : {}),
    noResolve: parsed.noResolve,
  };

  if (parsed.head === 'MATCH' || parsed.head === 'FINAL') {
    return { ...base, status: 'matched' };
  }

  if (parsed.head === 'AND' || parsed.head === 'OR' || parsed.head === 'NOT') {
    const expression = `${parsed.head},${parsed.value}`;
    const condition = parseCondition(expression);
    if (!condition) return { ...base, status: 'unknown', reason: 'unsupported', detail: 'expression' };
    const result = evalCondition(condition, context);
    if (result.status === 'matched') {
      return { ...base, status: 'matched', expression: result.expression };
    }
    if (result.status === 'not') {
      return { ...base, status: 'skipped', reason: result.logicFalse ? 'logic-false' : 'value-mismatch' };
    }
    return {
      ...base,
      status: 'unknown',
      reason: result.reason,
      ...(result.missing ? { missing: result.missing } : {}),
      ...(result.detail ? { detail: result.detail } : {}),
    };
  }

  const atom = evalAtom(parsed.head, parsed.value, parsed.noResolve, context);
  if (atom.status === 'matched') {
    // Only a rule set has a meaningful "which entry inside it matched" detail.
    const detail = parsed.head === 'RULE-SET' ? atom.detail : undefined;
    return { ...base, status: 'matched', ...(detail ? { detail } : {}) };
  }
  if (atom.status === 'not') {
    const reason: ProTestStepReason = atom.typeMismatch
      ? 'type-mismatch'
      : atom.noResolve
        ? 'no-resolve'
        : 'value-mismatch';
    return { ...base, status: 'skipped', reason };
  }
  return {
    ...base,
    status: 'unknown',
    reason: atom.reason,
    ...(atom.missing ? { missing: atom.missing } : {}),
    ...(atom.detail ? { detail: atom.detail } : {}),
  };
}

/* ------------------------------------------------------------------ route */

export type ProTestHopSelection =
  'first' | 'speed' | 'availability' | 'balance' | 'relay' | 'nodes-unknown' | 'empty' | 'missing' | 'cycle';

export type ProTestHop = {
  /** Structure-graph node id, so the diagram can highlight exactly this path. */
  nodeId: string;
  kind: 'group' | 'pool' | 'slot' | 'builtin';
  name: string;
  groupType: string | null;
  line: number | null;
  /** How the default destination is picked inside this hop. */
  selection: ProTestHopSelection;
  /** Candidate names in file order. */
  candidates: string[];
};

export type ProTestRoute = {
  hops: ProTestHop[];
  /** Final destination name, when the chain has a deterministic end. */
  terminal: string | null;
  /** `true` when the chain ends at a subscription provider (nodes only exist at runtime). */
  nodesUnknown: boolean;
  /** `true` when a group has no candidates (mihomo falls back to COMPATIBLE). */
  empty: boolean;
};

const BUILTIN_POLICIES = new Set(['DIRECT', 'REJECT', 'REJECT-DROP']);

function isBuiltinAliasGroup(group: ProStructureGroup): boolean {
  const first = group.candidates[0];
  return (
    BUILTIN_POLICIES.has(group.name) &&
    group.candidates.length === 1 &&
    first?.kind === 'builtin' &&
    first.id === group.name
  );
}

/**
 * Node id of a rule target, mirroring `structure-model.ts` so the diagram can highlight it:
 * builtin-alias groups collapse into their builtin terminal, unknown targets become placeholders.
 */
export function ruleTargetNodeId(structure: ProStructure, name: string): string {
  const group = structure.groups.find((item) => item.name === name);
  if (group) return isBuiltinAliasGroup(group) ? `builtin:${group.name}` : `group:${group.cardId}`;
  if (BUILTIN_POLICIES.has(name)) return `builtin:${name}`;
  return `group:missing:${name}`;
}

/** Node id that `structure-model.ts` gives the aggregated rule node of a matched rule. */
export function ruleNodeId(structure: ProStructure, step: ProTestStep): string {
  const targetId = ruleTargetNodeId(structure, step.target);
  const key = step.provider ? `set:${step.provider}` : `type:${step.type}`;
  return `rule:${targetId}:${key}`;
}

type RouteLookup = {
  groupByName: Map<string, ProStructureGroup>;
  groupByCardId: Map<string, ProStructureGroup>;
  poolById: Map<string, ProStructurePool>;
  poolByName: Map<string, ProStructurePool>;
  slotById: Map<string, ProStructureSlot>;
  slotByName: Map<string, ProStructureSlot>;
};

function buildRouteLookup(structure: ProStructure): RouteLookup {
  return {
    groupByName: new Map(structure.groups.map((group) => [group.name, group])),
    groupByCardId: new Map(structure.groups.map((group) => [group.cardId, group])),
    poolById: new Map(structure.pools.map((pool) => [pool.id, pool])),
    poolByName: new Map(structure.pools.map((pool) => [pool.name, pool])),
    slotById: new Map(structure.slots.map((slot) => [slot.id, slot])),
    slotByName: new Map(structure.slots.map((slot) => [slot.name, slot])),
  };
}

function hopForGroup(group: ProStructureGroup, selection: ProTestHopSelection): ProTestHop {
  return {
    nodeId: `group:${group.cardId}`,
    kind: 'group',
    name: group.name,
    groupType: group.type,
    line: group.line,
    selection,
    candidates: [],
  };
}

function hopForPool(pool: ProStructurePool): ProTestHop {
  return {
    nodeId: `pool:${pool.id}`,
    kind: 'pool',
    name: pool.name,
    groupType: pool.type,
    line: pool.line,
    selection: 'nodes-unknown',
    candidates: [],
  };
}

function hopForSlot(slot: ProStructureSlot): ProTestHop {
  return {
    nodeId: `slot:${slot.id}`,
    kind: 'slot',
    name: slot.name,
    groupType: null,
    line: slot.line,
    selection: 'nodes-unknown',
    candidates: [],
  };
}

/** Candidate display name for one `PolicyRef` (resolved through the structure payload). */
function candidateName(ref: PolicyRef, lookup: RouteLookup): string | null {
  switch (ref.kind) {
    case 'builtin':
      return ref.id;
    case 'card':
      return lookup.groupByCardId.get(ref.cardId)?.name ?? null;
    case 'region':
      return lookup.poolById.get(ref.regionGroupId)?.name ?? null;
    case 'pool':
      return lookup.poolById.get(ref.poolId)?.name ?? null;
    case 'slot':
      return lookup.slotById.get(ref.slotId)?.name ?? null;
    default:
      return null;
  }
}

function selectionForGroupType(type: string): ProTestHopSelection {
  switch (type) {
    case 'select':
      return 'first';
    case 'url-test':
      return 'speed';
    case 'fallback':
      return 'availability';
    case 'load-balance':
      return 'balance';
    case 'relay':
      return 'relay';
    default:
      return 'first';
  }
}

/** Walks rule target → group(s) → pool / provider (design §5.2, step 3). */
export function resolveProTestRoute(structure: ProStructure, targetName: string): ProTestRoute {
  const lookup = buildRouteLookup(structure);
  const hops: ProTestHop[] = [];
  const visited = new Set<string>();
  let terminal: string | null = null;
  let nodesUnknown = false;
  let empty = false;
  let name: string | null = targetName;

  for (let depth = 0; depth < 16 && name; depth += 1) {
    if (BUILTIN_POLICIES.has(name)) {
      hops.push({
        nodeId: `builtin:${name}`,
        kind: 'builtin',
        name,
        groupType: null,
        line: null,
        selection: 'first',
        candidates: [],
      });
      terminal = name;
      break;
    }

    const pool = lookup.poolByName.get(name);
    if (pool) {
      hops.push(hopForPool(pool));
      terminal = null;
      nodesUnknown = true;
      break;
    }
    const slot = lookup.slotByName.get(name);
    if (slot) {
      hops.push(hopForSlot(slot));
      terminal = null;
      nodesUnknown = true;
      break;
    }

    const group = lookup.groupByName.get(name);
    if (!group || !group.declared) {
      // A rule pointing at a name that no group / pool / provider declares (including
      // synthetic placeholder groups with `declared: false` created by the importer).
      hops.push({
        nodeId: `group:missing:${name}`,
        kind: 'group',
        name,
        groupType: null,
        line: null,
        selection: 'missing',
        candidates: [],
      });
      terminal = null;
      break;
    }

    const nodeId = isBuiltinAliasGroup(group) ? `builtin:${group.name}` : `group:${group.cardId}`;
    if (visited.has(nodeId)) {
      hops.push({ ...hopForGroup(group, 'cycle'), nodeId });
      break;
    }
    visited.add(nodeId);

    const names = group.candidates
      .map((ref) => candidateName(ref, lookup))
      .filter((item): item is string => Boolean(item));
    const type = group.type.toLowerCase();
    // A declared group without proxies / use / include-all is empty: mihomo falls back to
    // COMPATIBLE even though the importer padded it with a default provider slot.
    if (group.declared && !group.hasMembers) {
      hops.push({ ...hopForGroup(group, 'empty'), candidates: [] });
      empty = true;
      break;
    }
    if (names.length === 0) {
      hops.push({ ...hopForGroup(group, 'empty'), candidates: [] });
      empty = true;
      break;
    }

    const selection = selectionForGroupType(type);
    hops.push({ ...hopForGroup(group, selection), candidates: names });

    if (selection !== 'first') {
      // url-test / fallback / load-balance / relay pick at runtime; stop and show the candidates.
      terminal = null;
      break;
    }

    const next = group.candidates[0];
    if (!next) {
      empty = true;
      break;
    }
    if (next.kind === 'slot') {
      const chosenSlot = lookup.slotById.get(next.slotId);
      if (chosenSlot) {
        hops.push(hopForSlot(chosenSlot));
        terminal = null;
        nodesUnknown = true;
        break;
      }
      break;
    }
    if (next.kind === 'region') {
      const chosenPool = lookup.poolById.get(next.regionGroupId);
      if (chosenPool) {
        hops.push(hopForPool(chosenPool));
        terminal = null;
        nodesUnknown = true;
        break;
      }
      break;
    }
    if (next.kind === 'pool') {
      const chosenPool = lookup.poolById.get(next.poolId);
      if (chosenPool) {
        hops.push(hopForPool(chosenPool));
        terminal = null;
        nodesUnknown = true;
        break;
      }
      break;
    }
    const nextName = candidateName(next, lookup);
    if (!nextName) break;
    name = nextName;
  }

  return { hops, terminal, nodesUnknown, empty };
}

/* ------------------------------------------------------------------ result */

export type ProTestCertainty = 'certain' | 'conditional' | 'no-match';

export type ProTestHighlight = {
  /** Structure-graph node ids on the resolved path (rule node included). */
  nodeIds: string[];
  /** Line of the matched rule, for the left pane. */
  ruleLine: number | null;
};

export type ProTestResult = {
  target: ProTestTarget;
  dns: ProTestDns;
  /** Every rule evaluated before (and including) the first match. */
  steps: ProTestStep[];
  /** Skipped rules before the match — the 「前几条为什么跳过」 list. */
  skipped: ProTestStep[];
  match: ProTestStep | null;
  /** Number of undecidable rules (data / missing input / DNS) before the match. */
  uncertain: number;
  certainty: ProTestCertainty;
  route: ProTestRoute;
  highlight: ProTestHighlight;
};

/** Runs the whole simulation for one input (design §5.2). `null` when the input is empty. */
export function runProTest(
  structure: ProStructure,
  rawInput: string,
  options: ProTestOptions = {},
): ProTestResult | null {
  const target = parseProTestTarget(rawInput, options);
  if (!target) return null;

  const providers: ProviderMap = new Map(structure.ruleProviders.map((provider) => [provider.name, provider]));
  const context: AtomContext = { target, options, providers };
  const dns = resolveProTestDns(target, structure.dns);

  const steps: ProTestStep[] = [];
  let match: ProTestStep | null = null;
  for (let index = 0; index < structure.rules.length; index += 1) {
    const entry = structure.rules[index];
    if (!entry) continue;
    const step = evaluateRule(entry, index, context);
    steps.push(step);
    if (step.status === 'matched') {
      match = step;
      break;
    }
  }

  const uncertain = steps.filter((step) => step.status === 'unknown').length;
  const skipped = steps.filter((step) => step.status === 'skipped');
  // Without a match there is no destination to walk: the client decides on its own.
  const route: ProTestRoute = match
    ? resolveProTestRoute(structure, match.target)
    : { hops: [], terminal: null, nodesUnknown: false, empty: false };
  const nodeIds = match ? [ruleNodeId(structure, match), ...route.hops.map((hop) => hop.nodeId)] : [];
  const certainty: ProTestCertainty = match ? (uncertain > 0 ? 'conditional' : 'certain') : 'no-match';

  return {
    target,
    dns,
    steps,
    skipped,
    match,
    uncertain,
    certainty,
    route,
    highlight: { nodeIds: [...new Set(nodeIds)], ruleLine: match?.line ?? null },
  };
}
