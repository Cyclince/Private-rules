import { isMap, isScalar, isSeq, LineCounter, parseDocument, type YAMLMap } from 'yaml';

/**
 * B4-W9d: right-pane forms rewrite the left-pane YAML in place (design §5.0 双向联动).
 *
 * Every edit goes through the `yaml` Document API — nodes are mutated where they live, never
 * rebuilt from `toJS()` — and the result is spliced back **line by line**: the mutated document
 * is re-rendered, re-parsed, and only the line spans that belong to the edited node(s) replace
 * the corresponding lines of the original text. Everything outside those spans stays
 * byte-for-byte identical, so comments, blank lines, key order, quote styles and
 * anchors / aliases in untouched parts survive even where `yaml`'s serialiser would normalise
 * them (for example several spaces before an inline `#` comment).
 *
 * Pure functions only: no React, no network, no backend access.
 */

export type ProEditPath = readonly (string | number)[];

/** A successful in-place rewrite: the new left-pane text plus the line to put the cursor on. */
export type ProEditResult = { text: string; line: number };

/** A plain-language validation problem; `key` is an i18n key under `templates.pro.edit.`. */
export type ProEditError = { key: string; field?: string; params?: Record<string, string | number> };

export const PRO_GROUP_TYPES = ['select', 'url-test', 'fallback', 'load-balance', 'relay'] as const;
export type ProGroupType = (typeof PRO_GROUP_TYPES)[number];

/** Policies every mihomo config understands without declaring a group. */
export const PRO_BUILTIN_POLICIES = ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE'] as const;

/** Rule heads the insert form offers; mihomo ignores heads it does not know. */
export const PRO_RULE_TYPES = [
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'DOMAIN-REGEX',
  'GEOSITE',
  'GEOIP',
  'IP-CIDR',
  'IP-CIDR6',
  'IP-ASN',
  'SRC-IP-CIDR',
  'SRC-GEOIP',
  'PROCESS-NAME',
  'RULE-SET',
  'MATCH',
] as const;

/** Rule heads where mihomo accepts the `no-resolve` switch. */
export const PRO_NO_RESOLVE_RULE_TYPES = ['IP-CIDR', 'IP-CIDR6', 'GEOIP', 'IP-ASN', 'SRC-IP-CIDR', 'SRC-GEOIP'];

export const PRO_DNS_MODES = ['fake-ip', 'redir-host'] as const;

const RULE_OPTION_TOKENS = new Set(['no-resolve']);
const MAX_INTERVAL = 86400;
const MAX_TOLERANCE = 65535;

/** One `proxy-groups` entry, as the 「积木」 form shows it. */
export type ProEditableGroup = {
  /** Index inside `proxy-groups` — stable while the form is open. */
  index: number;
  /** 1-based line of the entry. */
  line: number;
  name: string;
  type: string;
  proxies: string[];
  use: string[];
  url: string;
  interval: string;
  tolerance: string;
  filter: string;
  excludeFilter: string;
};

/** A node pool: a `proxy-providers` entry, or a filter-style policy group. */
export type ProEditablePool = {
  kind: 'provider' | 'group';
  /** Index inside `proxy-providers` (map order) or `proxy-groups` (sequence order). */
  index: number;
  /** Provider name (map key) or group name. */
  name: string;
  line: number;
  filter: string;
  excludeFilter: string;
  interval: string;
};

export type ProEditableDns = {
  present: boolean;
  line: number | null;
  enhancedMode: string;
  nameserver: string[];
  fakeIpFilter: string[];
};

export type ProEditableRule = {
  index: number;
  line: number;
  raw: string;
  /** Upper-case rule head, e.g. `RULE-SET`. */
  type: string;
  value: string;
  target: string;
  noResolve: boolean;
};

export type ProEditContext = {
  groups: ProEditableGroup[];
  pools: ProEditablePool[];
  dns: ProEditableDns;
  rules: ProEditableRule[];
  /** Policies a rule may point at: declared groups, static proxies and built-in policies. */
  targets: string[];
  /** Entries a group member may name (same namespace as `targets`). */
  members: string[];
  /** `proxy-providers` names, the only values a group's `use` list may reference. */
  providers: string[];
  /** `rule-providers` names, the only values a `RULE-SET` rule may reference. */
  ruleProviders: string[];
};

export const EMPTY_EDIT_CONTEXT: ProEditContext = {
  groups: [],
  pools: [],
  dns: { present: false, line: null, enhancedMode: '', nameserver: [], fakeIpFilter: [] },
  rules: [],
  targets: [],
  members: [],
  providers: [],
  ruleProviders: [],
};

type ParsedDoc = ReturnType<typeof parseDocument>;
type Span = { start: number; end: number };

/** A line-span replacement: `oldStart..oldEnd` (inclusive) becomes `nextStart..nextEnd`. */
type ProPatch = { oldStart: number; oldEnd: number; nextStart: number; nextEnd: number };

function docRoot(doc: ParsedDoc): YAMLMap | null {
  return isMap(doc.contents) ? doc.contents : null;
}

function scalarText(node: unknown): string | undefined {
  if (!isScalar(node)) return undefined;
  const value: unknown = node.value;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

function stringList(node: unknown): string[] {
  if (isSeq(node)) {
    return node.items.map((item) => scalarText(item)?.trim() ?? '').filter((item) => item.length > 0);
  }
  const single = scalarText(node)?.trim();
  return single ? [single] : [];
}

function nodeRange(node: unknown): readonly number[] | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const range = (node as { range?: readonly number[] }).range;
  return Array.isArray(range) && range.length >= 2 ? range : undefined;
}

function spanOfNode(lineCounter: LineCounter, node: unknown): Span | null {
  const range = nodeRange(node);
  if (!range) return null;
  const start = lineCounter.linePos(range[0]).line;
  const end = lineCounter.linePos(Math.max(range[0], range[1] - 1)).line;
  return { start, end: Math.max(start, end) };
}

function spanOfPath(doc: ParsedDoc, lineCounter: LineCounter, path: ProEditPath): Span | null {
  return spanOfNode(lineCounter, doc.getIn(path, true));
}

/**
 * The line that *introduces* an entry: a mapping value's range starts at its first key, so the
 * `main:` / `dns:` line would otherwise be skipped when focusing the cursor.
 */
function entryLine(doc: ParsedDoc, lineCounter: LineCounter, path: ProEditPath): number | null {
  if (path.length === 0) return null;
  const key = path[path.length - 1];
  const parent = path.length === 1 ? doc.contents : doc.getIn(path.slice(0, -1), true);
  if (typeof key === 'string' && isMap(parent)) {
    const pair = parent.items.find((item) => scalarText(item.key) === key);
    if (pair) return spanOfNode(lineCounter, pair.key)?.start ?? null;
  }
  return spanOfPath(doc, lineCounter, path)?.start ?? null;
}

function mapValue(map: YAMLMap | null, key: string): unknown {
  return map?.get(key, true);
}

function parseDocumentWithLines(text: string): { doc: ParsedDoc; lineCounter: LineCounter } {
  const lineCounter = new LineCounter();
  return { doc: parseDocument(text, { lineCounter, prettyErrors: false }), lineCounter };
}

/**
 * Reads a rule line the way mihomo does: `TYPE,VALUE,TARGET[,no-resolve]`, with `MATCH,TARGET`
 * as the two-token form. `targetIndex` points at the policy token so a rename can rewrite just
 * that token and keep the rest of the line verbatim.
 */
export function parseRuleLine(raw: string): Omit<ProEditableRule, 'index' | 'line'> & { targetIndex: number } {
  const parts = raw.split(',');
  const type = (parts[0] ?? '').trim().toUpperCase();
  let end = parts.length;
  while (end > 2 && RULE_OPTION_TOKENS.has((parts[end - 1] ?? '').trim().toLowerCase())) end -= 1;
  const targetIndex = end > 1 ? end - 1 : -1;
  const value = parts.length > 1 && type !== 'MATCH' ? (parts[1] ?? '').trim() : '';
  return {
    raw,
    type,
    value,
    target: targetIndex >= 0 ? (parts[targetIndex] ?? '').trim() : '',
    targetIndex,
    noResolve: parts.slice(1).some((part) => part.trim().toLowerCase() === 'no-resolve'),
  };
}

/** Rewrites the policy token of a rule line, keeping the surrounding token spacing. */
function replaceRuleTarget(raw: string, name: string): string {
  const { targetIndex } = parseRuleLine(raw);
  if (targetIndex < 0) return raw;
  const parts = raw.split(',');
  const token = parts[targetIndex] ?? '';
  const lead = token.match(/^\s*/)?.[0] ?? '';
  const tail = token.match(/\s*$/)?.[0] ?? '';
  parts[targetIndex] = `${lead}${name}${tail}`;
  return parts.join(',');
}

/** Everything the edit forms need, read from one parse of the left-pane text. */
export function readProEditContext(text: string): ProEditContext {
  if (!text.trim()) return EMPTY_EDIT_CONTEXT;
  const { doc, lineCounter } = parseDocumentWithLines(text);
  const root = docRoot(doc);
  if (!root) return EMPTY_EDIT_CONTEXT;

  const groups: ProEditableGroup[] = [];
  const pools: ProEditablePool[] = [];
  const groupNames: string[] = [];
  const groupsNode = mapValue(root, 'proxy-groups');
  if (isSeq(groupsNode)) {
    groupsNode.items.forEach((item, index) => {
      if (!isMap(item)) return;
      const name = scalarText(item.get('name', true))?.trim();
      if (!name) return;
      const span = spanOfNode(lineCounter, item);
      const filter = scalarText(item.get('filter', true))?.trim() ?? '';
      const excludeFilter = scalarText(item.get('exclude-filter', true))?.trim() ?? '';
      const interval = scalarText(item.get('interval', true))?.trim() ?? '';
      groups.push({
        index,
        line: span?.start ?? 1,
        name,
        type: scalarText(item.get('type', true))?.trim() ?? '',
        proxies: stringList(item.get('proxies', true)),
        use: stringList(item.get('use', true)),
        url: scalarText(item.get('url', true))?.trim() ?? '',
        interval,
        tolerance: scalarText(item.get('tolerance', true))?.trim() ?? '',
        filter,
        excludeFilter,
      });
      groupNames.push(name);
      // A filter-style group is what templates call a node pool (design §5.1 节点池).
      if (filter || excludeFilter) {
        pools.push({
          kind: 'group',
          index,
          name,
          line: span?.start ?? 1,
          filter,
          excludeFilter,
          interval,
        });
      }
    });
  }

  const proxyNames: string[] = [];
  const proxiesNode = mapValue(root, 'proxies');
  if (isSeq(proxiesNode)) {
    for (const item of proxiesNode.items) {
      if (!isMap(item)) continue;
      const name = scalarText(item.get('name', true))?.trim();
      if (name) proxyNames.push(name);
    }
  }

  const providers: string[] = [];
  const providersNode = mapValue(root, 'proxy-providers');
  if (isMap(providersNode)) {
    providersNode.items.forEach((pair, index) => {
      const name = scalarText(pair.key)?.trim();
      if (!name) return;
      providers.push(name);
      const value = isMap(pair.value) ? pair.value : null;
      const span = spanOfNode(lineCounter, pair.key) ?? spanOfNode(lineCounter, pair.value);
      pools.push({
        kind: 'provider',
        index,
        name,
        line: span?.start ?? 1,
        filter: scalarText(mapValue(value, 'filter'))?.trim() ?? '',
        excludeFilter: scalarText(mapValue(value, 'exclude-filter'))?.trim() ?? '',
        interval: scalarText(mapValue(value, 'interval'))?.trim() ?? '',
      });
    });
  }

  const ruleProviders: string[] = [];
  const ruleProvidersNode = mapValue(root, 'rule-providers');
  if (isMap(ruleProvidersNode)) {
    for (const pair of ruleProvidersNode.items) {
      const name = scalarText(pair.key)?.trim();
      if (name) ruleProviders.push(name);
    }
  }

  const rules: ProEditableRule[] = [];
  const rulesNode = mapValue(root, 'rules');
  if (isSeq(rulesNode)) {
    rulesNode.items.forEach((item, index) => {
      const raw = scalarText(item);
      if (raw === undefined) return;
      const parsed = parseRuleLine(raw);
      rules.push({
        index,
        line: spanOfNode(lineCounter, item)?.start ?? 1,
        raw,
        type: parsed.type,
        value: parsed.value,
        target: parsed.target,
        noResolve: parsed.noResolve,
      });
    });
  }

  const dnsNode = mapValue(root, 'dns');
  const dnsLine = spanOfNode(lineCounter, dnsNode);
  const dns: ProEditableDns = isMap(dnsNode)
    ? {
        present: true,
        line: dnsLine?.start ?? null,
        enhancedMode: scalarText(dnsNode.get('enhanced-mode', true))?.trim() ?? '',
        nameserver: stringList(dnsNode.get('nameserver', true)),
        fakeIpFilter: stringList(dnsNode.get('fake-ip-filter', true)),
      }
    : EMPTY_EDIT_CONTEXT.dns;

  // Static proxies are concrete candidates; provider nodes live inside the subscription and
  // cannot be listed, so `targets` only carries names the file itself declares.
  const targets = [...PRO_BUILTIN_POLICIES, ...groupNames, ...proxyNames];

  return {
    groups,
    // File order, whatever section each pool came from.
    pools: pools.sort((a, b) => a.line - b.line),
    dns,
    rules,
    targets,
    members: targets,
    providers,
    ruleProviders,
  };
}

/** Number of other places that point at `groupName` (group members and rule targets). */
export function countGroupReferences(context: ProEditContext, groupName: string): number {
  let total = 0;
  for (const group of context.groups) {
    if (group.name === groupName) continue;
    for (const member of group.proxies) if (member === groupName) total += 1;
  }
  for (const rule of context.rules) if (rule.target === groupName) total += 1;
  return total;
}

// ---------------------------------------------------------------------------
// Drafts
// ---------------------------------------------------------------------------

export type ProGroupDraft = {
  name: string;
  type: string;
  proxies: string[];
  use: string[];
  /** Only sent for url-test / fallback / load-balance; `undefined` leaves the key alone. */
  url?: string;
  interval?: string;
  tolerance?: string;
};

export type ProPoolDraft = { filter: string; excludeFilter: string; interval: string };

export type ProDnsDraft = { enhancedMode: string; nameserver: string[]; fakeIpFilter: string[] };

export type ProRuleDraft = { type: string; value: string; target: string; noResolve: boolean };

const CIDR_V4 = /^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/;

function integerInRange(raw: string, min: number, max: number): boolean {
  if (!/^\d+$/.test(raw)) return false;
  const value = Number(raw);
  return value >= min && value <= max;
}

function noComma(raw: string): boolean {
  return !raw.includes(',');
}

/** Validation for the policy-group form. Returns `null` when the draft can be written back. */
export function validateGroupDraft(context: ProEditContext, index: number, draft: ProGroupDraft): ProEditError | null {
  const current = context.groups[index];
  if (!current) return { key: 'errGroupMissing' };
  const name = draft.name.trim();
  if (!name) return { key: 'errNameRequired', field: 'name' };
  if (!noComma(name)) return { key: 'errNameComma', field: 'name' };
  if (context.groups.some((group) => group.index !== index && group.name === name)) {
    return { key: 'errNameDuplicate', field: 'name', params: { name } };
  }
  if (!(PRO_GROUP_TYPES as readonly string[]).includes(draft.type)) {
    return { key: 'errGroupType', field: 'type' };
  }
  if (draft.proxies.length === 0 && draft.use.length === 0) {
    return { key: 'errMembersRequired', field: 'proxies' };
  }
  for (const provider of draft.use) {
    if (!context.providers.includes(provider)) {
      return { key: 'errProviderPool', field: 'use', params: { name: provider } };
    }
  }
  // Subscription nodes only exist inside providers, so unknown member names are allowed for
  // configs that declare at least one provider; otherwise every member must be declared.
  const allowUnknown = context.providers.length > 0;
  for (const member of draft.proxies) {
    if (!member.trim()) return { key: 'errMemberRequired', field: 'proxies' };
    if (!noComma(member)) return { key: 'errNameComma', field: 'proxies', params: { name: member } };
    if (member === name) return { key: 'errSelfReference', field: 'proxies' };
    if (!allowUnknown && !context.members.includes(member)) {
      return { key: 'errMemberUnknown', field: 'proxies', params: { name: member } };
    }
  }
  if (draft.url !== undefined) {
    const url = draft.url.trim();
    if (url && !/^https?:\/\//i.test(url)) return { key: 'errUrl', field: 'url' };
  }
  if (draft.interval !== undefined && draft.interval.trim()) {
    if (!integerInRange(draft.interval.trim(), 1, MAX_INTERVAL)) return { key: 'errInterval', field: 'interval' };
  }
  if (draft.tolerance !== undefined && draft.tolerance.trim()) {
    if (!integerInRange(draft.tolerance.trim(), 0, MAX_TOLERANCE)) return { key: 'errTolerance', field: 'tolerance' };
  }
  return null;
}

export function validatePoolDraft(
  context: ProEditContext,
  pool: ProEditablePool,
  draft: ProPoolDraft,
): ProEditError | null {
  const known = context.pools.some((item) => item.kind === pool.kind && item.name === pool.name);
  if (!known) return { key: 'errProviderMissing' };
  if (draft.interval.trim() && !integerInRange(draft.interval.trim(), 1, MAX_INTERVAL)) {
    return { key: 'errInterval', field: 'interval' };
  }
  if (!noComma(draft.filter) || !noComma(draft.excludeFilter)) {
    return { key: 'errFilterComma', field: 'filter' };
  }
  return null;
}

export function validateDnsDraft(context: ProEditContext, draft: ProDnsDraft): ProEditError | null {
  if (!context.dns.present) return { key: 'errDnsMissing' };
  const mode = draft.enhancedMode.trim();
  if (!mode) return { key: 'errEnhancedMode', field: 'enhancedMode' };
  if (draft.nameserver.length === 0) return { key: 'errNameserverRequired', field: 'nameserver' };
  for (const server of draft.nameserver) {
    const value = server.trim();
    // A comma would silently split into extra YAML tokens, a space breaks the plain scalar.
    if (!value || /[,\s]/.test(value)) return { key: 'errNameserver', field: 'nameserver', params: { name: server } };
  }
  for (const entry of draft.fakeIpFilter) {
    const value = entry.trim();
    if (!value || !noComma(value)) return { key: 'errFakeIpFilter', field: 'fakeIpFilter', params: { name: entry } };
  }
  return null;
}

export function validateRuleDraft(context: ProEditContext, draft: ProRuleDraft): ProEditError | null {
  const type = draft.type.trim().toUpperCase();
  if (!type) return { key: 'errRuleType', field: 'type' };
  if (!(PRO_RULE_TYPES as readonly string[]).includes(type)) return { key: 'errRuleType', field: 'type' };
  const value = draft.value.trim();
  if (type !== 'MATCH') {
    if (!value) return { key: 'errRuleValue', field: 'value' };
    if (!noComma(value)) return { key: 'errRuleValueComma', field: 'value' };
    if (type === 'RULE-SET' && !context.ruleProviders.includes(value)) {
      return { key: 'errRuleProvider', field: 'value', params: { name: value } };
    }
    if ((type === 'IP-CIDR' || type === 'IP-CIDR6') && !CIDR_V4.test(value) && !value.includes(':')) {
      return { key: 'errCidr', field: 'value' };
    }
  }
  const target = draft.target.trim();
  if (!target) return { key: 'errRuleTarget', field: 'target' };
  if (!context.targets.includes(target)) {
    return { key: 'errRuleTargetMissing', field: 'target', params: { name: target } };
  }
  if (draft.noResolve && !PRO_NO_RESOLVE_RULE_TYPES.includes(type)) {
    return { key: 'errNoResolve', field: 'noResolve' };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Document editing
// ---------------------------------------------------------------------------

/** Sets a scalar in place so the node keeps its quotes, comments and anchor. */
function setScalar(map: YAMLMap, key: string, value: string | number): void {
  const existing = map.get(key, true);
  if (isScalar(existing)) {
    existing.value = value;
    return;
  }
  map.set(key, value);
}

function setScalarList(map: YAMLMap, key: string, values: readonly string[], doc: ParsedDoc): void {
  if (values.length === 0) {
    map.delete(key);
    return;
  }
  const existing = map.get(key, true);
  if (isSeq(existing)) {
    // Reuse the existing nodes for values that stay: their quotes (and comments) survive a
    // reorder, and only genuinely new members are rendered from scratch.
    const pool = existing.items.filter((item) => isScalar(item));
    const used = new Set<number>();
    existing.items = values.map((value) => {
      const match = pool.findIndex((node, index) => !used.has(index) && scalarText(node) === value);
      if (match < 0) return doc.createNode(value);
      used.add(match);
      return pool[match];
    });
    return;
  }
  map.set(key, doc.createNode([...values]));
}

function replacePatch(
  original: string,
  oldDoc: ParsedDoc,
  oldLc: LineCounter,
  newDoc: ParsedDoc,
  newLc: LineCounter,
  path: ProEditPath,
): ProPatch | null {
  const after = spanOfPath(newDoc, newLc, path);
  if (!after) return null;
  const before = spanOfPath(oldDoc, oldLc, path);
  if (!before) {
    // The node did not exist before: the rendered text appended it at the end of the file, so the
    // replacement has to carry its key line too.
    const created = spanWithKey(newDoc, newLc, path) ?? after;
    const oldLines = original.split('\n').length;
    const insertAt = original.endsWith('\n') ? oldLines : oldLines + 1;
    return { oldStart: insertAt, oldEnd: insertAt - 1, nextStart: created.start, nextEnd: created.end };
  }
  return { oldStart: before.start, oldEnd: before.end, nextStart: after.start, nextEnd: after.end };
}

/**
 * Like `spanOfPath`, but including the mapping key that introduces the node. A block value's
 * range starts at its first child, so re-creating a node (`rules:`, `dns:`) needs the key line
 * as well, or the spliced text would keep the old key and add a second one.
 */
function spanWithKey(doc: ParsedDoc, lineCounter: LineCounter, path: ProEditPath): Span | null {
  const span = spanOfPath(doc, lineCounter, path);
  if (!span) return null;
  const start = entryLine(doc, lineCounter, path);
  return { start: start === null ? span.start : Math.min(start, span.start), end: span.end };
}

/** Copies only the patched line spans of `rendered` over `original`. */
function spliceEdit(original: string, rendered: string, patches: readonly ProPatch[]): string {
  const out = original.split('\n');
  const nextLines = rendered.split('\n');
  for (const patch of [...patches].sort((a, b) => b.oldStart - a.oldStart)) {
    const removeCount = Math.max(0, patch.oldEnd - patch.oldStart + 1);
    const insert = patch.nextEnd >= patch.nextStart ? nextLines.slice(patch.nextStart - 1, patch.nextEnd) : [];
    out.splice(patch.oldStart - 1, removeCount, ...insert);
  }
  return out.join('\n');
}

function finishEdit(
  original: string,
  rendered: string,
  patches: readonly ProPatch[],
  focus: ProEditPath,
): ProEditResult {
  const text = spliceEdit(original, rendered, patches);
  const { doc, lineCounter } = parseDocumentWithLines(text);
  return { text, line: entryLine(doc, lineCounter, focus) ?? 1 };
}

/** A character-range rewrite inside one line; used for references so the rest of the line stays put. */
type ProCharEdit = { start: number; end: number; text: string };

function applyCharEdits(original: string, edits: readonly ProCharEdit[]): string {
  let out = original;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

/** Re-applies the scalar's own quoting style to a rewritten value. */
function requote(node: unknown, value: string): string {
  if (!isScalar(node)) return value;
  if (node.type === 'QUOTE_DOUBLE') return `"${value.replaceAll('"', '\\"')}"`;
  if (node.type === 'QUOTE_SINGLE') return `'${value.replaceAll("'", "''")}'`;
  return value;
}

/** Rewrites a policy group (and every reference, when renamed) in place. */
export function applyGroupDraft(text: string, index: number, draft: ProGroupDraft): ProEditResult {
  const old = parseDocumentWithLines(text);
  const groups = mapValue(docRoot(old.doc), 'proxy-groups');
  const item = isSeq(groups) ? groups.items[index] : undefined;
  if (!isMap(item)) return { text, line: 1 };

  const oldName = scalarText(item.get('name', true))?.trim() ?? '';
  const name = draft.name.trim();
  const refEdits: ProCharEdit[] = [];

  if (name && name !== oldName && oldName) {
    const root = docRoot(old.doc);
    const groupSeq = mapValue(root, 'proxy-groups');
    if (isSeq(groupSeq)) {
      for (const other of groupSeq.items) {
        if (!isMap(other)) continue;
        const proxies = other.get('proxies', true);
        if (!isSeq(proxies)) continue;
        for (const member of proxies.items) {
          if (scalarText(member)?.trim() !== oldName) continue;
          const range = nodeRange(member);
          if (isScalar(member)) member.value = name;
          if (range) refEdits.push({ start: range[0], end: range[1], text: requote(member, name) });
        }
      }
    }
    // Rules carry the policy inside one CSV scalar: rewrite the token, keep the comment spacing.
    const rules = mapValue(root, 'rules');
    if (isSeq(rules)) {
      for (const rule of rules.items) {
        const raw = scalarText(rule);
        if (raw === undefined || parseRuleLine(raw).target !== oldName) continue;
        const range = nodeRange(rule);
        if (isScalar(rule)) rule.value = replaceRuleTarget(raw, name);
        if (range) refEdits.push({ start: range[0], end: range[1], text: requote(rule, replaceRuleTarget(raw, name)) });
      }
    }
  }

  setScalar(item, 'name', name || oldName);
  setScalar(item, 'type', draft.type.trim());
  const draftProxies = draft.proxies.map((member) => member.trim());
  const draftUse = draft.use.map((provider) => provider.trim());
  if (!sameList(stringList(item.get('proxies', true)), draftProxies)) {
    setScalarList(item, 'proxies', draftProxies, old.doc);
  }
  if (!sameList(stringList(item.get('use', true)), draftUse)) {
    setScalarList(item, 'use', draftUse, old.doc);
  }
  if (draft.url !== undefined) {
    if (draft.url.trim()) setScalar(item, 'url', draft.url.trim());
    else item.delete('url');
  }
  // Numbers stay numbers: a quoted "300" would be rejected by mihomo.
  for (const key of ['interval', 'tolerance'] as const) {
    const value = draft[key];
    if (value === undefined) continue;
    if (value.trim()) setScalar(item, key, Number(value.trim()));
    else item.delete(key);
  }

  const rendered = String(old.doc);
  const next = parseDocumentWithLines(rendered);
  const primary = replacePatch(text, old.doc, old.lineCounter, next.doc, next.lineCounter, ['proxy-groups', index]);
  const withRefs = applyCharEdits(text, refEdits);
  return finishEdit(withRefs, rendered, primary ? [primary] : [], ['proxy-groups', index]);
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** Rewrites a node pool entry (provider or filter group) in place. */
export function applyPoolDraft(
  text: string,
  pool: Pick<ProEditablePool, 'kind' | 'index' | 'name'>,
  draft: ProPoolDraft,
): ProEditResult {
  const old = parseDocumentWithLines(text);
  const path: ProEditPath = pool.kind === 'provider' ? ['proxy-providers', pool.name] : ['proxy-groups', pool.index];
  const node = old.doc.getIn(path, true);
  if (!isMap(node)) return { text, line: 1 };

  for (const [key, value] of [
    ['filter', draft.filter],
    ['exclude-filter', draft.excludeFilter],
  ] as const) {
    if (value.trim()) setScalar(node, key, value.trim());
    else node.delete(key);
  }
  if (draft.interval.trim()) setScalar(node, 'interval', Number(draft.interval.trim()));
  else node.delete('interval');

  const rendered = String(old.doc);
  const next = parseDocumentWithLines(rendered);
  const patch = replacePatch(text, old.doc, old.lineCounter, next.doc, next.lineCounter, path);
  return finishEdit(text, rendered, patch ? [patch] : [], path);
}

/** Rewrites the `dns` block in place. */
export function applyDnsDraft(text: string, draft: ProDnsDraft): ProEditResult {
  const old = parseDocumentWithLines(text);
  const root = docRoot(old.doc);
  const existing = mapValue(root, 'dns');
  const dns = isMap(existing) ? existing : null;
  if (!root || !dns) {
    // No `dns:` section: append one with the same field order mihomo documents use.
    root?.set(
      'dns',
      old.doc.createNode({
        'enhanced-mode': draft.enhancedMode.trim(),
        ...(draft.nameserver.length > 0 ? { nameserver: [...draft.nameserver] } : {}),
        ...(draft.fakeIpFilter.length > 0 ? { 'fake-ip-filter': [...draft.fakeIpFilter] } : {}),
      }),
    );
  } else {
    setScalar(dns, 'enhanced-mode', draft.enhancedMode.trim());
    setScalarList(
      dns,
      'nameserver',
      draft.nameserver.map((entry) => entry.trim()),
      old.doc,
    );
    setScalarList(
      dns,
      'fake-ip-filter',
      draft.fakeIpFilter.map((entry) => entry.trim()),
      old.doc,
    );
  }

  const rendered = String(old.doc);
  const next = parseDocumentWithLines(rendered);
  const patch = replacePatch(text, old.doc, old.lineCounter, next.doc, next.lineCounter, ['dns']);
  return finishEdit(text, rendered, patch ? [patch] : [], ['dns']);
}

/** Builds the rule line the insert form writes. */
export function buildRuleLine(draft: ProRuleDraft): string {
  const type = draft.type.trim().toUpperCase();
  const parts = [type];
  if (type !== 'MATCH') parts.push(draft.value.trim());
  parts.push(draft.target.trim());
  if (draft.noResolve && PRO_NO_RESOLVE_RULE_TYPES.includes(type)) parts.push('no-resolve');
  return parts.join(',');
}

/** Insert before a trailing `MATCH` (mihomo needs it last), otherwise append. */
export function ruleInsertIndex(rules: readonly ProEditableRule[]): number {
  const last = rules[rules.length - 1];
  return last && last.type === 'MATCH' ? rules.length - 1 : rules.length;
}

/** Inserts one rule, keeping every other line of the file untouched. */
export function insertRule(text: string, draft: ProRuleDraft): ProEditResult {
  const old = parseDocumentWithLines(text);
  const root = docRoot(old.doc);
  if (!root) return { text, line: 1 };
  const context = readProEditContext(text);
  const insertIndex = ruleInsertIndex(context.rules);
  const line = buildRuleLine(draft);
  const rules = mapValue(root, 'rules');
  let insertedInPlace = false;
  if (isSeq(rules)) {
    rules.items.splice(insertIndex, 0, old.doc.createNode(line));
    insertedInPlace = true;
  } else {
    root.set('rules', old.doc.createNode([line]));
  }

  const rendered = String(old.doc);
  const next = parseDocumentWithLines(rendered);
  const after = spanOfPath(next.doc, next.lineCounter, ['rules', insertIndex]);
  if (!after) return finishEdit(text, rendered, [], ['rules']);

  if (!insertedInPlace) {
    const patch = replacePatch(text, old.doc, old.lineCounter, next.doc, next.lineCounter, ['rules']);
    return finishEdit(text, rendered, patch ? [patch] : [], ['rules', insertIndex]);
  }

  // Pure insertion: the new rule's own lines go in front of the rule that used to sit there.
  const previous = context.rules[insertIndex];
  const lastRule = context.rules[context.rules.length - 1];
  const oldStart = previous
    ? previous.line
    : lastRule
      ? lastRule.line + 1
      : (spanOfPath(old.doc, old.lineCounter, ['rules'])?.start ?? 1) + 1;
  const patch: ProPatch = { oldStart, oldEnd: oldStart - 1, nextStart: after.start, nextEnd: after.end };
  return finishEdit(text, rendered, [patch], ['rules', insertIndex]);
}

/** Removes one rule line. */
export function deleteRule(text: string, index: number): ProEditResult {
  const old = parseDocumentWithLines(text);
  const rules = mapValue(docRoot(old.doc), 'rules');
  if (!isSeq(rules) || !rules.items[index]) return { text, line: 1 };
  // Read the span before mutating: a node keeps its parse-time range, but `getIn` after the
  // splice would resolve a different item at the same index.
  const removed = spanOfPath(old.doc, old.lineCounter, ['rules', index]);
  rules.items.splice(index, 1);

  const rendered = String(old.doc);
  const next = parseDocumentWithLines(rendered);
  const remaining = next.doc.getIn(['rules'], true);
  if (!isSeq(remaining) || remaining.items.length === 0) {
    // The list became empty: keep `rules:` as an empty flow sequence. Both spans carry the key
    // line, because the rendered value (`rules: []`) sits on it.
    const before = spanWithKey(old.doc, old.lineCounter, ['rules']);
    const after = spanWithKey(next.doc, next.lineCounter, ['rules']);
    const patch =
      before && after
        ? { oldStart: before.start, oldEnd: before.end, nextStart: after.start, nextEnd: after.end }
        : null;
    return finishEdit(text, rendered, patch ? [patch] : [], ['rules']);
  }
  const patch: ProPatch | null = removed
    ? { oldStart: removed.start, oldEnd: removed.end, nextStart: 1, nextEnd: 0 }
    : null;
  const focusIndex = Math.min(index, remaining.items.length - 1);
  return finishEdit(text, rendered, patch ? [patch] : [], ['rules', focusIndex]);
}

/** Swaps one rule with its neighbour. */
export function moveRule(text: string, index: number, direction: 'up' | 'down'): ProEditResult {
  const old = parseDocumentWithLines(text);
  const rules = mapValue(docRoot(old.doc), 'rules');
  const target = direction === 'up' ? index - 1 : index + 1;
  if (!isSeq(rules) || !rules.items[index] || target < 0 || target >= rules.items.length) {
    return { text, line: 1 };
  }
  const firstIndex = Math.min(index, target);
  const lastIndex = Math.max(index, target);
  // Spans are read before the swap; the node objects move, so `getIn` afterwards would point
  // at the neighbour that took the index.
  const beforeFirst = spanOfPath(old.doc, old.lineCounter, ['rules', firstIndex]);
  const beforeLast = spanOfPath(old.doc, old.lineCounter, ['rules', lastIndex]);
  const [moved] = rules.items.splice(index, 1);
  rules.items.splice(target, 0, moved);

  const rendered = String(old.doc);
  const next = parseDocumentWithLines(rendered);
  const afterFirst = spanOfPath(next.doc, next.lineCounter, ['rules', firstIndex]);
  const afterLast = spanOfPath(next.doc, next.lineCounter, ['rules', lastIndex]);
  const patch =
    beforeFirst && beforeLast && afterFirst && afterLast
      ? {
          oldStart: beforeFirst.start,
          oldEnd: beforeLast.end,
          nextStart: afterFirst.start,
          nextEnd: afterLast.end,
        }
      : null;
  return finishEdit(text, rendered, patch ? [patch] : [], ['rules', target]);
}
