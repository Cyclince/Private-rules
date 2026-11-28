import { describe, expect, it } from 'vitest';
import {
  applyDnsDraft,
  applyGroupDraft,
  applyPoolDraft,
  buildRuleLine,
  countGroupReferences,
  deleteRule,
  insertRule,
  moveRule,
  readProEditContext,
  ruleInsertIndex,
  validateDnsDraft,
  validateGroupDraft,
  validatePoolDraft,
  validateRuleDraft,
  type ProEditContext,
} from '../../src/web/components/templates/pro/pro-edit-model';

/**
 * B4-W9d unit tests for the right-pane → left-pane rewrite (design §5.0 双向联动).
 *
 * The fixture deliberately carries comments, blank lines, anchors / aliases (with a `<<` merge
 * key), a custom key order and multi-space inline comments: every edit must leave every line it
 * does not target byte-for-byte identical, so the assertions compare the text line by line.
 */

const SAMPLE = `# personal mihomo profile — keep this comment

mixed-port: 7890        # inline spacing must survive
proxies:
  - name: "日本 01"
    type: ss
    server: 1.2.3.4
    port: 443
  - &shared
    name: 备用
    type: ss
    server: 5.6.7.8
  - <<: *shared
    name: 备用 2
proxy-providers:
  main:
    type: http
    url: https://example.com/subscription
    interval: 3600   # refresh hourly
proxy-groups:
  # first group
  - name: 香港
    type: url-test
    use:
      - main
    filter: "(?i)香港"
  - name: 主选择
    type: select
    proxies:
      - 香港
      - 备用
      - DIRECT

rules:
  - DOMAIN-SUFFIX,example.com,主选择    # keep me
  - MATCH,主选择
dns:
  enable: true
  enhanced-mode: "fake-ip"
  nameserver:
    - 223.5.5.5
  fake-ip-filter:
    - '+.lan'
`;

function lines(text: string): string[] {
  return text.split('\n');
}

/** 1-based line numbers whose content differs (both texts must have the same line count). */
function changedLines(before: string, after: string): number[] {
  const a = lines(before);
  const b = lines(after);
  if (a.length !== b.length) throw new Error(`line count changed: ${a.length} -> ${b.length}`);
  const changed: number[] = [];
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) changed.push(i + 1);
  return changed;
}

/** Index (0-based) of the only line inserted before `afterLine`, checked against `before`. */
function singleInsertAt(before: string, after: string): number {
  const a = lines(before);
  const b = lines(after);
  expect(b.length).toBe(a.length + 1);
  let index = 0;
  while (index < a.length && a[index] === b[index]) index += 1;
  expect(b.slice(index + 1)).toEqual(a.slice(index));
  return index;
}

function lineOf(text: string, needle: string): number {
  return lines(text).findIndex((line) => line.includes(needle)) + 1;
}

/** Replaces one exact block of the fixture, so the expected text spells out the only change. */
function replaceBlock(block: string, next: string): string {
  expect(SAMPLE).toContain(block);
  return SAMPLE.replace(block, next);
}

function context(text = SAMPLE): ProEditContext {
  return readProEditContext(text);
}

function groupIndex(ctx: ProEditContext, name: string): number {
  const found = ctx.groups.find((group) => group.name === name);
  if (!found) throw new Error(`no group ${name}`);
  return found.index;
}

describe('B4-W9d read edit context', () => {
  it('lists groups, pools, DNS and rules from one parse', () => {
    const ctx = context();
    expect(ctx.groups.map((group) => group.name)).toEqual(['香港', '主选择']);
    expect(ctx.groups[0]).toMatchObject({ type: 'url-test', proxies: [], use: ['main'], filter: '(?i)香港' });
    expect(ctx.groups[1].proxies).toEqual(['香港', '备用', 'DIRECT']);
    expect(ctx.pools.map((pool) => `${pool.kind}:${pool.name}`)).toEqual(['provider:main', 'group:香港']);
    expect(ctx.pools[0]).toMatchObject({ interval: '3600' });
    expect(ctx.dns).toMatchObject({ present: true, enhancedMode: 'fake-ip', nameserver: ['223.5.5.5'] });
    expect(ctx.rules.map((rule) => `${rule.type}:${rule.target}`)).toEqual(['DOMAIN-SUFFIX:主选择', 'MATCH:主选择']);
    expect(ctx.providers).toEqual(['main']);
    expect(ctx.targets).toContain('DIRECT');
    expect(ctx.targets).toContain('备用 2');
    expect(countGroupReferences(ctx, '香港')).toBe(1);
    expect(countGroupReferences(ctx, '主选择')).toBe(2);
  });
});

describe('B4-W9d group form rewrites only its own lines', () => {
  it('changes the type line and nothing else', () => {
    const ctx = context();
    const index = groupIndex(ctx, '香港');
    const draft = { name: '香港', type: 'fallback', proxies: [], use: ['main'] };
    expect(validateGroupDraft(ctx, index, draft)).toBeNull();
    const result = applyGroupDraft(SAMPLE, index, draft);
    expect(changedLines(SAMPLE, result.text)).toEqual([lineOf(SAMPLE, 'type: url-test')]);
    expect(result.line).toBe(lineOf(SAMPLE, '- name: 香港'));
    // Anchor, merge key, alias and the multi-space comment are byte-identical.
    expect(result.text).toContain('  - &shared\n');
    expect(result.text).toContain('  - <<: *shared\n');
    expect(result.text).toContain('mixed-port: 7890        # inline spacing must survive');
  });

  it('renames a group, updates every reference and still touches only those lines', () => {
    const ctx = context();
    const index = groupIndex(ctx, '香港');
    const draft = { name: 'HK 香港', type: 'url-test', proxies: [], use: ['main'], interval: '300', tolerance: '50' };
    expect(validateGroupDraft(ctx, index, draft)).toBeNull();
    expect(countGroupReferences(ctx, '香港')).toBe(1);

    const expected = replaceBlock(
      `  - name: 香港
    type: url-test
    use:
      - main
    filter: "(?i)香港"
`,
      `  - name: HK 香港
    type: url-test
    use:
      - main
    filter: "(?i)香港"
    interval: 300
    tolerance: 50
`,
    ).replace('      - 香港\n', '      - HK 香港\n');
    const result = applyGroupDraft(SAMPLE, index, draft);
    expect(result.text).toBe(expected);
    expect(result.line).toBe(lineOf(SAMPLE, '- name: 香港'));
    // Renaming does not reflow anything else: the commenting and the alias survive byte-for-byte.
    expect(result.text).toContain('  - DOMAIN-SUFFIX,example.com,主选择    # keep me');
    expect(result.text).toContain('proxy-groups:\n  # first group\n');
    expect(result.text).toContain('  - <<: *shared\n');
  });

  it('rewrites a rule target on rename without touching the rest of the rule line', () => {
    const ctx = context();
    const index = groupIndex(ctx, '主选择');
    const draft = { name: 'Primary', type: 'select', proxies: ['香港', '备用', 'DIRECT'], use: [] };
    expect(validateGroupDraft(ctx, index, draft)).toBeNull();
    const result = applyGroupDraft(SAMPLE, index, draft);
    expect(result.text).toContain('  - DOMAIN-SUFFIX,example.com,Primary    # keep me');
    expect(result.text).toContain('  - MATCH,Primary\n');
    expect(changedLines(SAMPLE, result.text)).toEqual([
      lineOf(SAMPLE, '- name: 主选择'),
      lineOf(SAMPLE, 'DOMAIN-SUFFIX,example.com,主选择'),
      lineOf(SAMPLE, '- MATCH,主选择'),
    ]);
  });

  it('keeps the quote style and comments of members it does not change', () => {
    const quoted = SAMPLE.replace('      - 备用\n', '      - "备用" # 备用节点\n');
    const ctx = context(quoted);
    const index = groupIndex(ctx, '主选择');
    const result = applyGroupDraft(quoted, index, {
      name: '主选择',
      type: 'select',
      proxies: ['DIRECT', '香港', '备用'],
      use: [],
    });
    // Only the order changed: the quoted member keeps its quotes and its comment verbatim.
    expect(changedLines(quoted, result.text)).toEqual([
      lineOf(quoted, '      - 香港'),
      lineOf(quoted, '      - "备用" # 备用节点'),
      lineOf(quoted, '      - DIRECT'),
    ]);
    expect(result.text).toContain('      - "备用" # 备用节点\n');
  });

  it('reorders members without touching the other keys', () => {
    const ctx = context();
    const index = groupIndex(ctx, '主选择');
    const draft = { name: '主选择', type: 'select', proxies: ['DIRECT', '香港', '备用'], use: [] };
    const result = applyGroupDraft(SAMPLE, index, draft);
    expect(changedLines(SAMPLE, result.text)).toEqual([
      lineOf(SAMPLE, '      - 香港'),
      lineOf(SAMPLE, '      - 备用'),
      lineOf(SAMPLE, '      - DIRECT'),
    ]);
  });
});

describe('B4-W9d pool and DNS forms', () => {
  it('changes a provider filter / interval in place', () => {
    const ctx = context();
    const pool = ctx.pools.find((item) => item.kind === 'provider');
    expect(pool).toBeDefined();
    const draft = { filter: '(?i)香港|HK', excludeFilter: '过期', interval: '7200' };
    expect(validatePoolDraft(ctx, pool!, draft)).toBeNull();

    const expected = replaceBlock(
      `    interval: 3600   # refresh hourly
`,
      `    interval: 7200 # refresh hourly
    filter: (?i)香港|HK
    exclude-filter: 过期
`,
    );
    const result = applyPoolDraft(SAMPLE, pool!, draft);
    expect(result.text).toBe(expected);
    expect(result.line).toBe(lineOf(SAMPLE, '  main:'));
  });

  it('changes the DNS mode, nameserver list and fake-ip-filter only inside `dns:`', () => {
    const ctx = context();
    const draft = {
      enhancedMode: 'redir-host',
      nameserver: ['1.1.1.1', 'https://dns.example/dns-query'],
      fakeIpFilter: ['+.lan', '+.local'],
    };
    expect(validateDnsDraft(ctx, draft)).toBeNull();
    const expected = replaceBlock(
      `  enhanced-mode: "fake-ip"
  nameserver:
    - 223.5.5.5
  fake-ip-filter:
    - '+.lan'
`,
      `  enhanced-mode: "redir-host"
  nameserver:
    - 1.1.1.1
    - https://dns.example/dns-query
  fake-ip-filter:
    - '+.lan'
    - +.local
`,
    );
    const result = applyDnsDraft(SAMPLE, draft);
    expect(result.text).toBe(expected);
    expect(result.line).toBe(lineOf(SAMPLE, 'dns:'));
    expect(result.text).toContain('  enhanced-mode: "redir-host"\n'); // double quotes preserved
  });
});

describe('B4-W9d rule list edits', () => {
  it('inserts one rule before the trailing MATCH and nothing else', () => {
    const ctx = context();
    expect(ruleInsertIndex(ctx.rules)).toBe(1);
    expect(buildRuleLine({ type: 'IP-CIDR', value: '1.2.3.0/24', target: '主选择', noResolve: true })).toBe(
      'IP-CIDR,1.2.3.0/24,主选择,no-resolve',
    );
    expect(validateRuleDraft(ctx, { type: 'GEOIP', value: 'cn', target: '香港', noResolve: false })).toBeNull();
    const result = insertRule(SAMPLE, { type: 'GEOIP', value: 'cn', target: '主选择', noResolve: false });
    const insertAt = singleInsertAt(SAMPLE, result.text);
    expect(insertAt).toBe(lineOf(SAMPLE, '- MATCH,主选择') - 1);
    expect(lines(result.text)[insertAt]).toBe('  - GEOIP,cn,主选择');
    expect(result.line).toBe(insertAt + 1);
  });

  it('deletes exactly the chosen rule line and points at the next rule', () => {
    const result = deleteRule(SAMPLE, 0);
    const after = lines(SAMPLE);
    after.splice(lineOf(SAMPLE, '- DOMAIN-SUFFIX') - 1, 1);
    expect(result.text).toBe(after.join('\n'));
    expect(result.line).toBe(lineOf(SAMPLE, '- MATCH,主选择') - 1);
  });

  it('deletes the last rule and points at the remaining one', () => {
    const result = deleteRule(SAMPLE, 1);
    expect(result.text).not.toContain('MATCH,主选择');
    expect(result.line).toBe(lineOf(SAMPLE, '- DOMAIN-SUFFIX'));
    expect(result.text).toContain('  - DOMAIN-SUFFIX,example.com,主选择    # keep me');
  });

  it('moves a rule by swapping two lines', () => {
    const result = moveRule(SAMPLE, 0, 'down');
    const after = lines(SAMPLE);
    const first = lineOf(SAMPLE, '- DOMAIN-SUFFIX') - 1;
    [after[first], after[first + 1]] = [after[first + 1], after[first]];
    // Both lines belong to the moved rule's span, so they are re-serialised (comment spacing
    // collapses); every other line of the file stays byte-identical.
    after[first + 1] = '  - DOMAIN-SUFFIX,example.com,主选择 # keep me';
    expect(result.text).toBe(after.join('\n'));
    expect(result.line).toBe(first + 2);
    expect(moveRule(SAMPLE, 0, 'up').text).toBe(SAMPLE);
    expect(moveRule(SAMPLE, 1, 'down').text).toBe(SAMPLE);
  });
});

describe('B4-W9d validation blocks invalid drafts', () => {
  it('rejects empty, duplicate and comma-bearing names', () => {
    const ctx = context();
    const index = groupIndex(ctx, '香港');
    const base = { name: '', type: 'select', proxies: ['DIRECT'], use: [] };
    expect(validateGroupDraft(ctx, index, base)?.key).toBe('errNameRequired');
    expect(validateGroupDraft(ctx, index, { ...base, name: '主选择' })?.key).toBe('errNameDuplicate');
    expect(validateGroupDraft(ctx, index, { ...base, name: 'a,b' })?.key).toBe('errNameComma');
    expect(validateGroupDraft(ctx, index, { ...base, name: 'OK', type: 'nope' })?.key).toBe('errGroupType');
    expect(validateGroupDraft(ctx, index, { ...base, name: 'OK', proxies: [], use: [] })?.key).toBe(
      'errMembersRequired',
    );
    expect(validateGroupDraft(ctx, index, { ...base, name: 'OK', proxies: ['OK'] })?.key).toBe('errSelfReference');
    expect(validateGroupDraft(ctx, index, { ...base, name: 'OK', use: ['missing'] })?.key).toBe('errProviderPool');
  });

  it('rejects out-of-range intervals / tolerance and bad URLs', () => {
    const ctx = context();
    const index = groupIndex(ctx, '香港');
    const base = { name: '香港', type: 'url-test', proxies: [], use: ['main'] };
    expect(validateGroupDraft(ctx, index, { ...base, interval: '0' })?.key).toBe('errInterval');
    expect(validateGroupDraft(ctx, index, { ...base, interval: '86401' })?.key).toBe('errInterval');
    expect(validateGroupDraft(ctx, index, { ...base, interval: '300.5' })?.key).toBe('errInterval');
    expect(validateGroupDraft(ctx, index, { ...base, tolerance: '70000' })?.key).toBe('errTolerance');
    expect(validateGroupDraft(ctx, index, { ...base, url: 'ftp://x' })?.key).toBe('errUrl');
    expect(validateGroupDraft(ctx, index, { ...base, interval: '600', tolerance: '0', url: 'https://x' })).toBeNull();
  });

  it('rejects rule drafts that mihomo would not understand', () => {
    const ctx = context();
    expect(validateRuleDraft(ctx, { type: 'NOPE', value: 'x', target: '主选择', noResolve: false })?.key).toBe(
      'errRuleType',
    );
    expect(validateRuleDraft(ctx, { type: 'DOMAIN', value: '', target: '主选择', noResolve: false })?.key).toBe(
      'errRuleValue',
    );
    expect(validateRuleDraft(ctx, { type: 'DOMAIN', value: 'a.com', target: 'Ghost', noResolve: false })?.key).toBe(
      'errRuleTargetMissing',
    );
    expect(validateRuleDraft(ctx, { type: 'RULE-SET', value: 'ghost', target: '主选择', noResolve: false })?.key).toBe(
      'errRuleProvider',
    );
    expect(validateRuleDraft(ctx, { type: 'IP-CIDR', value: '1.2.3.4', target: '主选择', noResolve: false })?.key).toBe(
      'errCidr',
    );
    expect(validateRuleDraft(ctx, { type: 'DOMAIN', value: 'a.com', target: '主选择', noResolve: true })?.key).toBe(
      'errNoResolve',
    );
    expect(validateRuleDraft(ctx, { type: 'DOMAIN', value: 'a.com', target: 'DIRECT', noResolve: false })).toBeNull();
  });

  it('rejects invalid DNS entries', () => {
    const ctx = context();
    expect(validateDnsDraft(ctx, { enhancedMode: '', nameserver: ['1.1.1.1'], fakeIpFilter: [] })?.key).toBe(
      'errEnhancedMode',
    );
    expect(validateDnsDraft(ctx, { enhancedMode: 'fake-ip', nameserver: [], fakeIpFilter: [] })?.key).toBe(
      'errNameserverRequired',
    );
    expect(
      validateDnsDraft(ctx, { enhancedMode: 'fake-ip', nameserver: ['1.1.1.1, 8.8.8.8'], fakeIpFilter: [] })?.key,
    ).toBe('errNameserver');
    expect(
      validateDnsDraft(ctx, { enhancedMode: 'fake-ip', nameserver: ['1.1.1.1'], fakeIpFilter: ['a,b'] })?.key,
    ).toBe('errFakeIpFilter');
  });
});

describe('B4-W9d creating sections and emptying lists', () => {
  const BASE = `mixed-port: 7890
proxy-groups:
  - name: G
    type: select
    proxies:
      - DIRECT
`;
  const SINGLE_RULE = `${BASE}rules:
  - MATCH,G
`;

  it('appends a missing `rules:` section when inserting the first rule', () => {
    const result = insertRule(BASE, { type: 'MATCH', value: '', target: 'G', noResolve: false });
    expect(result.text).toBe(`${BASE}rules:
  - MATCH,G
`);
    // The cursor lands on the inserted rule line itself.
    expect(result.line).toBe(BASE.split('\n').length + 1);
  });

  it('keeps `rules: []` when the last rule is deleted', () => {
    const result = deleteRule(SINGLE_RULE, 0);
    expect(result.text).toBe(`${BASE}rules: []
`);
    expect(result.line).toBe(BASE.split('\n').length);
  });

  it('appends a missing `dns:` section instead of duplicating the key', () => {
    const result = applyDnsDraft('mixed-port: 7890\n', {
      enhancedMode: 'fake-ip',
      nameserver: ['1.1.1.1'],
      fakeIpFilter: [],
    });
    expect(result.text).toBe(`mixed-port: 7890
dns:
  enhanced-mode: fake-ip
  nameserver:
    - 1.1.1.1
`);
    expect(result.line).toBe(2);
  });
});
