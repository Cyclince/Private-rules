import { isMap, isScalar, isSeq, LineCounter, parseDocument } from 'yaml';
import { importMihomoYaml } from '../../../../domain/templates/importers/mihomo-yaml';
import { lintTemplate, type LintCode, type LintIssue, type LintSeverity } from '../../../../domain/templates/lint';
import { ENHANCEMENT_MODULE_METADATA } from '../../../../domain/templates/modules/metadata';
import type { AppCard } from '../../../../shared/schemas/card';
import type { TemplateBody } from '../../../../shared/schemas/template';

import type {
  ProDnsConfig,
  ProDnsPolicyEntry,
  ProRuleEntry,
  ProStructure,
  ProStructureGroup,
  ProStructurePool,
  ProStructureRuleProvider,
  ProStructureSlot,
} from '../../../../domain/templates/route-sim';

export type {
  ProDnsConfig,
  ProDnsPolicyEntry,
  ProRuleEntry,
  ProStructure,
  ProStructureGroup,
  ProStructurePool,
  ProStructureRuleProvider,
  ProStructureSlot,
};

export const EMPTY_DNS_CONFIG: ProDnsConfig = {
  present: false,
  enabled: true,
  enhancedMode: null,
  nameserver: [],
  nameserverPolicy: [],
  fakeIpFilter: [],
  proxyServerNameserver: [],
  respectRules: false,
};

export const EMPTY_STRUCTURE: ProStructure = {
  rules: [],
  groups: [],
  pools: [],
  slots: [],
  ruleProviders: [],
  staticProxyCount: 0,
  dns: EMPTY_DNS_CONFIG,
};

/**
 * B4-W9a: pure data-shaping helpers for the two-pane professional editor (design §5.0).
 *
 * The left pane is the single source of truth (raw mihomo YAML). Everything here is a
 * pure function of that text: YAML structure + line numbers, the existing mihomo importer
 * (read-only reuse) and the existing linters. No React, no network, no backend access.
 */

export type ProSection = {
  /** Top-level YAML key, e.g. `proxy-groups`. */
  key: string;
  /** 1-based line of the key. */
  line: number;
  /** 1-based last line of the section body (== `line` for scalars). */
  endLine: number;
};

export type ProSyntaxError = {
  /** 1-based line. */
  line: number;
  column: number;
  /** Raw `yaml` error code, e.g. `BAD_INDENT`. */
  code: string;
  /** i18n message key (see `syntaxMessageKey`) for a plain-language explanation. */
  messageKey: string;
  /** Original library message, kept for the tooltip / debugging. */
  detail: string;
};

export type ProBlockKind = 'source' | 'pool' | 'group' | 'module' | 'ruleset' | 'preserved';

export type ProBlockCount = { key: 'candidates' | 'matchers' | 'references'; value: number };

export type ProBlockItem = {
  id: string;
  kind: ProBlockKind;
  name: string;
  /** 1-based line to jump to. */
  line: number;
  /** Top-level section this block lives in, used for cursor → block highlighting. */
  sectionKey: string;
  /** Technical tokens rendered as monospace badges (`select`, `region:hk`, `behavior:domain`). */
  tags: string[];
  counts: ProBlockCount[];
  /** `true` when the block is only passed through untouched (client patch / preserved section). */
  passthrough?: boolean;
  /** Internal id from the importer (card / region group / slot), used to anchor lint issues. */
  refId?: string;
};

export type ProIssue = {
  id: string;
  severity: LintSeverity;
  source: 'syntax' | 'lint';
  /** Existing lint code, when `source === 'lint'`. */
  code?: LintCode;
  /** i18n key when `source === 'syntax'`. */
  messageKey?: string;
  /** Plain-language message. Lint messages come from the existing Chinese linters. */
  message: string;
  /** 1-based line to jump to, or `null` when the issue cannot be located. */
  line: number | null;
  /** Block id to highlight in the 「积木」 tab. */
  blockId?: string;
};

export type ProCounts = {
  sources: number;
  pools: number;
  groups: number;
  modules: number;
  rulesets: number;
  preserved: number;
};

export type ProAnalysis = {
  /** `false` when the YAML itself cannot be parsed. */
  ok: boolean;
  /** `true` when the editor has no content yet. */
  empty: boolean;
  syntaxErrors: ProSyntaxError[];
  sections: ProSection[];
  blocks: ProBlockItem[];
  issues: ProIssue[];
  counts: ProCounts;
  /** Four-layer structure source for the lazily loaded diagram (design §5.1). */
  structure: ProStructure;
};

const EMPTY_COUNTS: ProCounts = { sources: 0, pools: 0, groups: 0, modules: 0, rulesets: 0, preserved: 0 };

/** Top-level keys the importer maps into the intermediate template body. */
const MAPPED_TOP_LEVEL_KEYS = new Set([
  'proxy-groups',
  'proxy-providers',
  'rule-providers',
  'rules',
  'dns',
  'allow-lan',
  'mixed-port',
  'log-level',
  'ipv6',
]);

const SYNTAX_MESSAGE_KEYS: Readonly<Record<string, string>> = {
  BAD_INDENT: 'templates.pro.syntax.badIndent',
  BLOCK_AS_IMPLICIT_KEY: 'templates.pro.syntax.badIndent',
  MULTILINE_IMPLICIT_KEY: 'templates.pro.syntax.badIndent',
  TAB_AS_INDENT: 'templates.pro.syntax.tab',
  DUPLICATE_KEY: 'templates.pro.syntax.duplicateKey',
  MISSING_CHAR: 'templates.pro.syntax.missingChar',
  UNEXPECTED_TOKEN: 'templates.pro.syntax.missingChar',
  BAD_SCALAR_START: 'templates.pro.syntax.missingChar',
  IMPOSSIBLE: 'templates.pro.syntax.missingChar',
  BLOCK_AS_IMPLICIT_KEY_WITH_TAG: 'templates.pro.syntax.badIndent',
};

/** Maps a raw `yaml` error code to the plain-language i18n key. */
export function syntaxMessageKey(code: string): string {
  return SYNTAX_MESSAGE_KEYS[code] ?? 'templates.pro.syntax.generic';
}

function lineOf(lineCounter: LineCounter, offset: number | undefined | null): number {
  if (typeof offset !== 'number') return 1;
  return lineCounter.linePos(offset).line;
}

/** `yaml` nodes expose `range` as `[start, end, nodeStart]`; read it without narrowing casts. */
function nodeStart(node: unknown): number | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const range = (node as { range?: readonly number[] }).range;
  const start = range?.[0];
  return typeof start === 'number' ? start : undefined;
}

function nodeEnd(node: unknown): number | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const range = (node as { range?: readonly number[] }).range;
  const end = range?.[1];
  return typeof end === 'number' ? end : undefined;
}

/** Reads a YAML scalar's string value (`undefined` for maps, sequences and non-strings). */
function scalarString(node: unknown): string | undefined {
  if (!isScalar(node)) return undefined;
  const value: unknown = node.value;
  return typeof value === 'string' ? value : undefined;
}

/** Collects YAML syntax errors with 1-based line/column numbers. */
export function collectSyntaxErrors(text: string): ProSyntaxError[] {
  if (!text.trim()) return [];
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false });
  const seen = new Set<string>();
  const errors: ProSyntaxError[] = [];
  for (const error of doc.errors) {
    const rawPos: unknown = error.pos;
    const offset = Array.isArray(rawPos) ? Number(rawPos[0]) : Number(rawPos);
    const pos = error.linePos?.[0] ?? lineCounter.linePos(offset);
    // The YAML parser often reports the same broken spot twice (e.g. BLOCK_AS_IMPLICIT_KEY +
    // MULTILINE_IMPLICIT_KEY); keep one plain-language entry per line.
    const dedupeKey = `${pos.line}:${syntaxMessageKey(error.code)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    errors.push({
      line: pos.line,
      column: pos.col,
      code: error.code,
      messageKey: syntaxMessageKey(error.code),
      detail: error.message.split('\n')[0] ?? error.message,
    });
  }
  return errors;
}

type TopLevelEntry = { key: string; line: number; endLine: number };

function readTopLevelEntries(text: string): TopLevelEntry[] {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false });
  if (!isMap(doc.contents)) return [];
  const entries: TopLevelEntry[] = [];
  for (const pair of doc.contents.items) {
    const key = scalarString(pair.key);
    if (!key) continue;
    const line = lineOf(lineCounter, nodeStart(pair.key));
    const endLine = Math.max(line, lineOf(lineCounter, nodeEnd(pair.value)));
    entries.push({ key, line, endLine });
  }
  return entries;
}

/** Top-level section → line mapping (design §5.0 左栏). */
export function extractTopLevelSections(text: string): ProSection[] {
  return readTopLevelEntries(text).map((entry) => ({ key: entry.key, line: entry.line, endLine: entry.endLine }));
}

/** Section covering `line` (1-based), or `null` when the line sits outside every section. */
export function sectionAtLine(sections: readonly ProSection[], line: number): ProSection | null {
  let found: ProSection | null = null;
  for (const section of sections) {
    if (section.line <= line && line <= section.endLine) {
      if (!found || section.line > found.line) found = section;
    }
  }
  return found;
}

type NameLine = { name: string; line: number; endLine: number };

function readNamedEntries(node: unknown, lineCounter: LineCounter, mode: 'sequence' | 'mapping'): NameLine[] {
  const entries: NameLine[] = [];
  if (mode === 'sequence') {
    if (!isSeq(node)) return entries;
    for (const item of node.items) {
      if (!isMap(item)) continue;
      const nameNode = item.get('name', true);
      const name = scalarString(nameNode);
      if (!name) continue;
      const startLine = lineOf(lineCounter, nodeStart(nameNode) ?? nodeStart(item));
      const endLine = lineOf(lineCounter, nodeEnd(item));
      entries.push({ name, line: startLine, endLine: Math.max(startLine, endLine) });
    }
    return entries;
  }
  if (!isMap(node)) return entries;
  for (const pair of node.items) {
    const name = scalarString(pair.key);
    if (!name) continue;
    const startLine = lineOf(lineCounter, nodeStart(pair.key));
    const endLine = Math.max(startLine, lineOf(lineCounter, nodeEnd(pair.value)));
    entries.push({ name, line: startLine, endLine });
  }
  return entries;
}

const BUILTIN_PRO_POLICIES = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE']);

type GroupProxyRef = { groupName: string; proxyName: string; line: number };

type RawDocumentIndex = {
  lineCounter: LineCounter;
  doc: ReturnType<typeof parseDocument>;
  groupLines: NameLine[];
  groupHasMembers: Map<string, boolean>;
  groupProxyRefs: GroupProxyRef[];
  providerLines: NameLine[];
  ruleProviderLines: NameLine[];
  ruleProviderMeta: Map<string, { behavior?: string; format?: string; payload?: string[]; remote?: boolean }>;
  ruleLines: number[];
  proxyNames: string[];
  hasSniffer: boolean;
  hasTun: boolean;
  dns: ProDnsConfig;
};

/** Reads a scalar-or-sequence of scalars, the way mihomo writes DNS lists and payloads. */
function scalarStringList(node: unknown): string[] {
  if (isSeq(node)) {
    return node.items.map((item) => scalarString(item)?.trim() ?? '').filter(Boolean);
  }
  const single = scalarString(node)?.trim();
  return single ? [single] : [];
}

/**
 * B4-W9c: reads the parts of `dns:` the domain test needs.
 * Kept independent of the importer's `DnsProfile`, which does not carry `nameserver-policy`
 * or `proxy-server-nameserver`.
 */
function readDnsConfig(root: unknown): ProDnsConfig {
  if (!isMap(root)) return EMPTY_DNS_CONFIG;
  const dnsNode = root.get('dns', true);
  if (!isMap(dnsNode)) return EMPTY_DNS_CONFIG;
  const nameserverPolicy: ProDnsPolicyEntry[] = [];
  const policyNode = dnsNode.get('nameserver-policy', true);
  if (isMap(policyNode)) {
    for (const pair of policyNode.items) {
      const key = scalarString(pair.key)?.trim();
      if (!key) continue;
      nameserverPolicy.push({ key, servers: scalarStringList(pair.value) });
    }
  }
  const enableNode = dnsNode.get('enable', true);
  return {
    present: true,
    enabled: !(isScalar(enableNode) && enableNode.value === false),
    enhancedMode: scalarString(dnsNode.get('enhanced-mode', true))?.trim() ?? null,
    nameserver: scalarStringList(dnsNode.get('nameserver', true)),
    nameserverPolicy,
    fakeIpFilter: scalarStringList(dnsNode.get('fake-ip-filter', true)),
    proxyServerNameserver: scalarStringList(dnsNode.get('proxy-server-nameserver', true)),
    respectRules: (() => {
      const node = dnsNode.get('respect-rules', true);
      return isScalar(node) && node.value === true;
    })(),
  };
}

function indexRawDocument(text: string): RawDocumentIndex {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false });
  const root = isMap(doc.contents) ? doc.contents : null;
  const ruleSeq = root?.get('rules');
  const ruleLines: number[] = [];
  if (isSeq(ruleSeq)) {
    for (const item of ruleSeq.items) ruleLines.push(lineOf(lineCounter, nodeStart(item)));
  }
  const proxies = root?.get('proxies');
  const proxyNames: string[] = [];
  if (isSeq(proxies)) {
    for (const item of proxies.items) {
      if (!isMap(item)) continue;
      const name = scalarString(item.get('name', true))?.trim();
      if (name) proxyNames.push(name);
    }
  }

  const providerLines = readNamedEntries(root?.get('proxy-providers'), lineCounter, 'mapping');
  const providerNames = new Set(providerLines.map((entry) => entry.name));

  // B4-W9b: keep the raw "has members" flag per declared group. The importer pads empty
  // groups with a default slot, so the parsed cards alone cannot reveal the empty-pool
  // case that makes mihomo fall back to COMPATIBLE. A `use` entry only counts when the
  // provider is actually declared; `include-all` needs at least one provider to draw from.
  const groupHasMembers = new Map<string, boolean>();
  const groupProxyRefs: GroupProxyRef[] = [];
  const rawGroups = root?.get('proxy-groups');
  if (isSeq(rawGroups)) {
    for (const item of rawGroups.items) {
      if (!isMap(item)) continue;
      const name = scalarString(item.get('name', true))?.trim();
      if (!name) continue;
      const proxiesNode = item.get('proxies', true);
      const useNode = item.get('use', true);
      const hasProxies = isSeq(proxiesNode) && proxiesNode.items.length > 0;
      if (isSeq(proxiesNode)) {
        for (const proxyItem of proxiesNode.items) {
          const proxyName = scalarString(proxyItem)?.trim();
          if (proxyName) {
            groupProxyRefs.push({
              groupName: name,
              proxyName,
              line: lineOf(lineCounter, nodeStart(proxyItem)),
            });
          }
        }
      }
      const usedProviders = isSeq(useNode)
        ? useNode.items.map((entry) => scalarString(entry)?.trim() ?? '').filter(Boolean)
        : [];
      const hasUse = usedProviders.some((provider) => providerNames.has(provider));
      const includeAll = Boolean(item.get('include-all') ?? item.get('include-all-proxies'));
      // `include-all` draws from declared providers and static `proxies`; with neither it is empty.
      const includeAllHasSource = includeAll && (providerNames.size > 0 || proxyNames.length > 0);
      groupHasMembers.set(name, hasProxies || hasUse || includeAllHasSource);
    }
  }

  const ruleProviderMeta = new Map<
    string,
    { behavior?: string; format?: string; payload?: string[]; remote?: boolean }
  >();
  const rawRuleProviders = root?.get('rule-providers');
  if (isMap(rawRuleProviders)) {
    for (const pair of rawRuleProviders.items) {
      const name = scalarString(pair.key);
      if (!name || !isMap(pair.value)) continue;
      const behavior = scalarString(pair.value.get('behavior', true));
      const format = scalarString(pair.value.get('format', true));
      // B4-W9c: inline payloads are the only rule sets the domain test can read offline.
      const payload = scalarStringList(pair.value.get('payload', true));
      const url = scalarString(pair.value.get('url', true))?.trim();
      ruleProviderMeta.set(name, {
        ...(behavior ? { behavior } : {}),
        ...(format ? { format } : {}),
        ...(payload.length > 0 ? { payload } : {}),
        ...(url ? { remote: true } : {}),
      });
    }
  }

  return {
    lineCounter,
    doc,
    groupLines: readNamedEntries(root?.get('proxy-groups'), lineCounter, 'sequence'),
    groupHasMembers,
    groupProxyRefs,
    providerLines,
    ruleProviderLines: readNamedEntries(root?.get('rule-providers'), lineCounter, 'mapping'),
    ruleProviderMeta,
    ruleLines,
    proxyNames,
    hasSniffer: Boolean(root?.get('sniffer')),
    hasTun: Boolean(root?.get('tun')),
    dns: readDnsConfig(root),
  };
}

function moduleName(moduleId: string): string {
  const meta = ENHANCEMENT_MODULE_METADATA.find((item) => item.id === moduleId);
  return meta ? meta.name : moduleId;
}

function countRulesetReferences(lines: readonly string[], providerName: string): number {
  let total = 0;
  for (const line of lines) {
    if (!line) continue;
    const parts = line.split(',').map((part) => part.trim());
    if (parts[0]?.toUpperCase() === 'RULE-SET' && parts[1] === providerName) total += 1;
  }
  return total;
}

function readRuleTexts(index: RawDocumentIndex): string[] {
  const root = isMap(index.doc.contents) ? index.doc.contents : null;
  const seq = root?.get('rules');
  if (!isSeq(seq)) return [];
  return seq.items.map((item) => scalarString(item) ?? '');
}

function providerTag(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? `${fallback}:${value.trim()}` : '';
}

function buildPreservedBlocks(entries: readonly TopLevelEntry[], index: RawDocumentIndex): ProBlockItem[] {
  const blocks: ProBlockItem[] = [];
  for (const entry of entries) {
    if (MAPPED_TOP_LEVEL_KEYS.has(entry.key)) continue;
    // `sniffer` / `tun` are listed under 「模块」 instead of being counted twice here.
    if (entry.key === 'sniffer' || entry.key === 'tun') continue;
    const isStaticProxies = entry.key === 'proxies';
    blocks.push({
      id: `preserved:${entry.key}`,
      kind: 'preserved',
      name: entry.key,
      line: entry.line,
      sectionKey: entry.key,
      tags: isStaticProxies ? ['static-proxies', `n:${index.proxyNames.length}`] : ['passthrough'],
      counts: [],
      passthrough: true,
    });
  }
  return blocks;
}

function findLine(entries: readonly NameLine[], name: string): number | null {
  const exact = entries.find((entry) => entry.name === name);
  return exact ? exact.line : null;
}

type LintAnchors = {
  groupLineByName: Map<string, number>;
  cardIdToName: Map<string, string>;
  regionIdToName: Map<string, string>;
  slotIdToLine: Map<string, number>;
  finalLine: number | null;
  rulesLine: number | null;
};

function resolveIssueLine(issue: LintIssue, anchors: LintAnchors): { line: number | null; blockId?: string } {
  const location = issue.location;
  if (location.cardId) {
    const name = anchors.cardIdToName.get(location.cardId);
    const line = name ? anchors.groupLineByName.get(name) : undefined;
    if (line) return { line, blockId: `group:${location.cardId}` };
  }
  if (location.regionGroupId) {
    const name = anchors.regionIdToName.get(location.regionGroupId);
    const line = name ? anchors.groupLineByName.get(name) : undefined;
    if (line) return { line, blockId: `pool:${location.regionGroupId}` };
  }
  if (location.poolId && anchors.regionIdToName.has(location.poolId)) {
    const name = anchors.regionIdToName.get(location.poolId)!;
    const line = anchors.groupLineByName.get(name);
    if (line) return { line, blockId: `pool:${location.poolId}` };
  }
  if (location.slotId && anchors.slotIdToLine.has(location.slotId)) {
    return { line: anchors.slotIdToLine.get(location.slotId)!, blockId: `source:${location.slotId}` };
  }
  if (location.field === 'final' && anchors.finalLine) {
    return { line: anchors.finalLine };
  }
  if (anchors.rulesLine) return { line: anchors.rulesLine };
  return { line: null };
}

function rawGroupDisplayName(name: string, rawEmoji: string | undefined, groupLines: readonly NameLine[]): string {
  if (rawEmoji) {
    const withSpace = `${rawEmoji} ${name}`;
    if (findLine(groupLines, withSpace) !== null) return withSpace;
    const withoutSpace = `${rawEmoji}${name}`;
    if (findLine(groupLines, withoutSpace) !== null) return withoutSpace;
  }
  if (findLine(groupLines, name) !== null) return name;
  const suffixMatch = groupLines.find((entry) => entry.name.endsWith(name) && entry.name.trim() !== name);
  return suffixMatch ? suffixMatch.name : rawEmoji ? `${rawEmoji} ${name}` : name;
}

type NormalizedProPool = {
  id: string;
  name: string;
  type: string;
  region?: string;
  slotId?: string;
};

function readImportedPools(body: TemplateBody, groupLines: readonly NameLine[]): NormalizedProPool[] {
  if (body.pools && body.pools.length > 0) {
    return body.pools.map((pool) => ({
      id: pool.id,
      name: rawGroupDisplayName(pool.name, undefined, groupLines),
      type: pool.type,
      region: pool.region,
      slotId: Array.isArray(pool.sources) && pool.sources.length === 1 ? pool.sources[0] : undefined,
    }));
  }
  return (body.regionGroups ?? []).map((pool) => ({
    id: pool.id,
    name: rawGroupDisplayName(pool.name, undefined, groupLines),
    type: pool.type,
    region: pool.region,
    slotId: pool.slotId,
  }));
}

function buildBlocks(
  body: TemplateBody,
  cards: readonly AppCard[],
  index: RawDocumentIndex,
  entries: readonly TopLevelEntry[],
  ruleTexts: readonly string[],
): ProBlockItem[] {
  const blocks: ProBlockItem[] = [];
  const groupLine = (name: string) => findLine(index.groupLines, name);

  // 1. Node sources (`proxy-providers` → sanitized slots)
  for (const slot of body.slots ?? []) {
    const line = findLine(index.providerLines, slot.name) ?? index.providerLines[0]?.line ?? 1;
    blocks.push({
      id: `source:${slot.id}`,
      kind: 'source',
      name: slot.name,
      line,
      sectionKey: 'proxy-providers',
      tags: [
        slot.excludeInfo ? 'exclude-info' : 'keep-info',
        ...(slot.healthCheck ? ['health-check'] : []),
        ...(slot.udp ? ['udp'] : []),
      ],
      counts: [],
      refId: slot.id,
    });
  }

  // 2. Node pools (beta.4 `pools`, falling back to legacy `regionGroups`)
  for (const pool of readImportedPools(body, index.groupLines)) {
    blocks.push({
      id: `pool:${pool.id}`,
      kind: 'pool',
      name: pool.name,
      line: groupLine(pool.name) ?? 1,
      sectionKey: 'proxy-groups',
      tags: [
        `type:${pool.type}`,
        ...(pool.region ? [`region:${pool.region}`] : []),
        ...(pool.slotId ? [`slot:${pool.slotId}`] : []),
      ],
      counts: [],
      refId: pool.id,
    });
  }

  // 3. Policy groups (importer cards). Cards synthesized from `rules` targets have no
  //    `proxy-groups` entry, so they are anchored to the first rule that points at them.
  const ruleTargetLine = (name: string): number | null => {
    for (let i = 0; i < ruleTexts.length; i += 1) {
      const parts = ruleTexts[i].split(',').map((part) => part.trim());
      if (parts.length < 2) continue;
      const target = parts[parts.length - 1];
      if (target === name && index.ruleLines[i] !== undefined) return index.ruleLines[i];
    }
    return null;
  };
  for (const card of cards) {
    const displayName = rawGroupDisplayName(card.name, card.rawEmoji, index.groupLines);
    const ownLine = groupLine(displayName) ?? groupLine(card.name);
    const anchoredRuleLine = ownLine === null ? (ruleTargetLine(displayName) ?? ruleTargetLine(card.name)) : null;
    blocks.push({
      id: `group:${card.id}`,
      kind: 'group',
      name: displayName,
      line: ownLine ?? anchoredRuleLine ?? 1,
      sectionKey: ownLine !== null ? 'proxy-groups' : anchoredRuleLine !== null ? 'rules' : 'proxy-groups',
      tags: [
        `type:${card.group.type}`,
        ...(card.hidden ? ['hidden'] : []),
        ...(card.stage ? [`stage:${card.stage}`] : []),
      ],
      counts: [
        { key: 'candidates', value: card.group.candidates.length },
        { key: 'matchers', value: card.matchers.length },
      ],
      refId: card.id,
    });
  }

  // 4. Modules: recognized bindings plus sections that are only passed through untouched
  const rulesLine = entries.find((entry) => entry.key === 'rules')?.line ?? null;
  for (const binding of body.modules ?? []) {
    blocks.push({
      id: `module:${binding.id}`,
      kind: 'module',
      name: moduleName(binding.id),
      line: rulesLine ?? 1,
      sectionKey: 'rules',
      tags: [`module:${binding.id}`, binding.enabled ? 'enabled' : 'disabled'],
      counts: [],
      refId: binding.id,
    });
  }
  if (index.hasTun) {
    const tunLine = entries.find((entry) => entry.key === 'tun')?.line ?? 1;
    blocks.push({
      id: 'module:tun-mode',
      kind: 'module',
      name: moduleName('tun-mode'),
      line: tunLine,
      sectionKey: 'tun',
      tags: ['module:tun-mode', 'passthrough'],
      counts: [],
      passthrough: true,
      refId: 'tun-mode',
    });
  }
  // The `dns` section is parsed into `body.dns`, so it is surfaced here (design §5.0 example:
  // the cursor on `dns` highlights the DNS module in the right pane).
  const dnsEntry = entries.find((entry) => entry.key === 'dns');
  if (dnsEntry && body.dns) {
    blocks.push({
      id: 'module:dns',
      kind: 'module',
      name: moduleName('dns-leak'),
      line: dnsEntry.line,
      sectionKey: 'dns',
      tags: ['section:dns', `mode:${body.dns.mode}`],
      counts: [],
      refId: 'dns',
    });
  }
  if (index.hasSniffer) {
    const snifferLine = entries.find((entry) => entry.key === 'sniffer')?.line ?? 1;
    blocks.push({
      id: 'module:sniffer',
      kind: 'module',
      name: moduleName('sniffer'),
      line: snifferLine,
      sectionKey: 'sniffer',
      tags: ['module:sniffer', 'passthrough'],
      counts: [],
      passthrough: true,
      refId: 'sniffer',
    });
  }

  // 5. Rule providers (`rule-providers`) with their RULE-SET reference counts
  const ruleProviderMap = isMap(index.doc.contents) ? (index.doc.contents.get('rule-providers') as unknown) : null;
  const providerNodes = new Map<string, unknown>();
  if (isMap(ruleProviderMap)) {
    for (const pair of ruleProviderMap.items) {
      const name = scalarString(pair.key);
      if (name) providerNodes.set(name, pair.value);
    }
  }
  for (const entry of index.ruleProviderLines) {
    const value = providerNodes.get(entry.name);
    const node = isMap(value) ? value : null;
    const behavior = scalarString(node?.get('behavior', true)) ?? '';
    const format = scalarString(node?.get('format', true)) ?? '';
    blocks.push({
      id: `ruleset:${entry.name}`,
      kind: 'ruleset',
      name: entry.name,
      line: entry.line,
      sectionKey: 'rule-providers',
      tags: [providerTag(behavior, 'behavior'), providerTag(format, 'format')].filter(Boolean),
      counts: [{ key: 'references', value: countRulesetReferences(ruleTexts, entry.name) }],
      refId: entry.name,
    });
  }

  // 6. Sections the importer keeps verbatim
  blocks.push(...buildPreservedBlocks(entries, index));

  return blocks;
}

/** Trailing rule options that must not be read as the policy target. */
const RULE_OPTION_TOKENS = new Set(['no-resolve']);

function buildStructure(
  body: TemplateBody,
  cards: readonly AppCard[],
  blocks: readonly ProBlockItem[],
  index: RawDocumentIndex,
  ruleTexts: readonly string[],
): ProStructure {
  // Lines come from the blocks the 「积木」 tab already built, so nothing is re-parsed here.
  const lineById = new Map(blocks.map((block) => [block.id, block.line]));

  const rules: ProRuleEntry[] = ruleTexts.map((raw, idx) => {
    const parts = raw.split(',').map((part) => part.trim());
    const type = (parts[0] ?? '').toUpperCase();
    // mihomo writes rule options (`no-resolve`) *after* the policy, so they must not be mistaken
    // for the target (B4-W9c: the domain test follows the same rule).
    let end = parts.length;
    while (end > 2 && RULE_OPTION_TOKENS.has((parts[end - 1] ?? '').toLowerCase())) end -= 1;
    const target = end > 1 ? (parts[end - 1] ?? '') : '';
    const value = parts.length > 1 ? (parts[1] ?? '') : '';
    const provider = type === 'RULE-SET' ? parts[1] : undefined;
    return {
      line: index.ruleLines[idx] ?? 1,
      type,
      value,
      target,
      ...(provider ? { provider } : {}),
      raw,
    };
  });

  // A group block anchored to `proxy-groups` was declared; one anchored to `rules` was
  // synthesized by the importer because a rule pointed at it.
  const declaredGroupIds = new Set(
    blocks
      .filter((block) => block.kind === 'group' && block.sectionKey === 'proxy-groups')
      .map((block) => block.id.slice('group:'.length)),
  );

  const groups: ProStructureGroup[] = cards.map((card) => {
    const displayName = rawGroupDisplayName(card.name, card.rawEmoji, index.groupLines);
    return {
      cardId: card.id,
      name: displayName,
      line: lineById.get(`group:${card.id}`) ?? null,
      type: card.group.type,
      hidden: Boolean(card.hidden),
      declared: declaredGroupIds.has(card.id),
      hasMembers: declaredGroupIds.has(card.id)
        ? (index.groupHasMembers.get(displayName) ?? index.groupHasMembers.get(card.name) ?? true)
        : true,
      candidates: card.group.candidates,
      matchers: card.matchers.length,
    };
  });

  const pools: ProStructurePool[] = readImportedPools(body, index.groupLines).map((pool) => ({
    id: pool.id,
    name: pool.name,
    line: lineById.get(`pool:${pool.id}`) ?? null,
    type: pool.type,
    ...(pool.slotId ? { slotId: pool.slotId } : {}),
  }));

  const slots: ProStructureSlot[] = body.slots.map((slot) => ({
    id: slot.id,
    name: slot.name,
    line: lineById.get(`source:${slot.id}`) ?? null,
  }));

  const ruleProviders: ProStructureRuleProvider[] = index.ruleProviderLines.map((entry) => {
    const meta = index.ruleProviderMeta.get(entry.name);
    return {
      name: entry.name,
      line: entry.line,
      ...(meta?.behavior ? { behavior: meta.behavior } : {}),
      ...(meta?.format ? { format: meta.format } : {}),
      ...(meta?.payload ? { payload: meta.payload } : {}),
      ...(meta?.remote ? { remote: true } : {}),
    };
  });

  return {
    rules,
    groups,
    pools,
    slots,
    ruleProviders,
    staticProxyCount: index.proxyNames.length,
    dns: index.dns,
  };
}

function emptyAnalysis(syntaxErrors: ProSyntaxError[], sections: ProSection[]): ProAnalysis {
  return {
    ok: syntaxErrors.length === 0,
    empty: false,
    syntaxErrors,
    sections,
    blocks: [],
    issues: syntaxErrors.map((error, idx) => ({
      id: `syntax:${error.line}:${error.column}:${idx}`,
      severity: 'error' as const,
      source: 'syntax' as const,
      messageKey: error.messageKey,
      message: error.detail,
      line: error.line,
    })),
    counts: EMPTY_COUNTS,
    structure: EMPTY_STRUCTURE,
  };
}

/** Full analysis of the left-pane YAML: blocks for the 「积木」 tab and issues for the 「问题」 tab. */
export function analyzeProConfig(text: string): ProAnalysis {
  if (!text.trim()) {
    return {
      ok: true,
      empty: true,
      syntaxErrors: [],
      sections: [],
      blocks: [],
      issues: [],
      counts: EMPTY_COUNTS,
      structure: EMPTY_STRUCTURE,
    };
  }

  const syntaxErrors = collectSyntaxErrors(text);
  const sections = extractTopLevelSections(text);
  if (syntaxErrors.length > 0) {
    return emptyAnalysis(syntaxErrors, sections);
  }

  let imported: ReturnType<typeof importMihomoYaml>;
  try {
    imported = importMihomoYaml(text);
  } catch {
    const fallback: ProSyntaxError = {
      line: 1,
      column: 1,
      code: 'NOT_A_MAPPING',
      messageKey: 'templates.pro.syntax.notMapping',
      detail: 'top-level document must be a YAML mapping',
    };
    return emptyAnalysis([fallback], sections);
  }

  const index = indexRawDocument(text);
  const entries = readTopLevelEntries(text);
  const ruleTexts = readRuleTexts(index);
  const blocks = buildBlocks(imported.body, imported.cards, index, entries, ruleTexts);

  const groupLineByName = new Map<string, number>();
  for (const entry of index.groupLines) {
    if (!groupLineByName.has(entry.name)) groupLineByName.set(entry.name, entry.line);
  }
  const slotIdToLine = new Map<string, number>();
  for (const slot of imported.body.slots ?? []) {
    const line = findLine(index.providerLines, slot.name);
    if (line) slotIdToLine.set(slot.id, line);
  }
  const normalizedPools = readImportedPools(imported.body, index.groupLines);
  const anchors: LintAnchors = {
    groupLineByName,
    cardIdToName: new Map(
      imported.cards.map((card) => [card.id, rawGroupDisplayName(card.name, card.rawEmoji, index.groupLines)]),
    ),
    regionIdToName: new Map(normalizedPools.map((pool) => [pool.id, pool.name])),
    slotIdToLine,
    finalLine: index.ruleLines.length > 0 ? index.ruleLines[index.ruleLines.length - 1] : null,
    rulesLine: entries.find((entry) => entry.key === 'rules')?.line ?? null,
  };

  const report = lintTemplate({
    body: imported.body,
    cards: imported.cards,
    // Static `proxies` names give the empty-group checker a real preview to filter.
    ...(index.proxyNames.length > 0 ? { nodeNames: index.proxyNames } : {}),
  });

  const structure = buildStructure(imported.body, imported.cards, blocks, index, ruleTexts);

  const issues: ProIssue[] = report.issues.map((issue, idx) => {
    const { line, blockId } = resolveIssueLine(issue, anchors);
    return {
      id: `lint:${issue.code}:${idx}`,
      severity: issue.severity,
      source: 'lint' as const,
      code: issue.code,
      message: issue.message,
      line,
      ...(blockId ? { blockId } : {}),
    };
  });

  // C-07: importMihomoYaml synthesizes `declared: false` placeholder cards for undeclared
  // rule targets, hiding them from `checkMissingGroupRefs`. Surface them explicitly here.
  const poolNames = new Set(structure.pools.map((pool) => pool.name));
  const undeclaredGroupNames = new Set(
    structure.groups
      .filter((group) => !group.declared && !BUILTIN_PRO_POLICIES.has(group.name) && !poolNames.has(group.name))
      .map((group) => group.name),
  );
  const declaredGroupNames = new Set([
    ...index.groupLines.map((entry) => entry.name),
    ...structure.groups.filter((group) => group.declared).map((group) => group.name),
  ]);
  const staticProxyNames = new Set(index.proxyNames);

  for (const rule of structure.rules) {
    if (rule.target && undeclaredGroupNames.has(rule.target)) {
      issues.push({
        id: `lint:missing-group-ref:rule:${rule.line}:${rule.target}`,
        severity: 'error',
        source: 'lint',
        code: 'missing-group-ref',
        message: `规则引用了未定义的策略组「${rule.target}」，mihomo 将拒绝加载此配置。`,
        line: rule.line,
      });
    }
  }

  for (const ref of index.groupProxyRefs) {
    if (
      !BUILTIN_PRO_POLICIES.has(ref.proxyName) &&
      !declaredGroupNames.has(ref.proxyName) &&
      !poolNames.has(ref.proxyName) &&
      !staticProxyNames.has(ref.proxyName)
    ) {
      issues.push({
        id: `lint:missing-group-ref:proxy:${ref.line}:${ref.proxyName}`,
        severity: 'error',
        source: 'lint',
        code: 'missing-group-ref',
        message: `策略组「${ref.groupName}」引用了未定义的策略组或节点「${ref.proxyName}」，mihomo 将拒绝加载此配置。`,
        line: ref.line,
      });
    }
  }

  const counts: ProCounts = {
    sources: blocks.filter((block) => block.kind === 'source').length,
    pools: blocks.filter((block) => block.kind === 'pool').length,
    groups: blocks.filter((block) => block.kind === 'group').length,
    modules: blocks.filter((block) => block.kind === 'module').length,
    rulesets: blocks.filter((block) => block.kind === 'ruleset').length,
    preserved: blocks.filter((block) => block.kind === 'preserved').length,
  };

  return {
    ok: true,
    empty: false,
    syntaxErrors: [],
    sections,
    blocks,
    issues,
    counts,
    structure,
  };
}

/** The block the cursor belongs to: the deepest block at or above the cursor inside its section. */
export function findBlockAtLine(analysis: Pick<ProAnalysis, 'sections' | 'blocks'>, line: number): ProBlockItem | null {
  const section = sectionAtLine(analysis.sections, line);
  if (!section) return null;
  let active: ProBlockItem | null = null;
  for (const block of analysis.blocks) {
    if (block.line < section.line || block.line > section.endLine) continue;
    if (block.line > line) continue;
    if (!active || block.line >= active.line) active = block;
  }
  return active;
}

/** Number of issues that block saving (YAML syntax errors always do). */
export function countBlockingIssues(analysis: ProAnalysis): number {
  return analysis.syntaxErrors.length;
}
