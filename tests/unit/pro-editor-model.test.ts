import { describe, expect, it } from 'vitest';
import {
  analyzeProConfig,
  collectSyntaxErrors,
  countBlockingIssues,
  extractTopLevelSections,
  findBlockAtLine,
  sectionAtLine,
  syntaxMessageKey,
} from '../../src/web/components/templates/pro/pro-editor-model';

/**
 * B4-W9a unit tests for the data-shaping helpers behind the two-pane professional editor:
 * YAML error line numbers, top-level section → line mapping, block anchoring and
 * lint issue → line resolution.
 */

const SAMPLE = `mixed-port: 7890
log-level: info
proxies:
  - name: 日本 01
    type: ss
    server: 1.2.3.4
    port: 443
proxy-providers:
  main:
    type: http
    url: https://example.com/subscription
    interval: 3600
proxy-groups:
  - name: 香港
    type: url-test
    use:
      - main
    filter: "(?i)香港"
  - name: 🚀 节点选择
    type: select
    proxies:
      - 香港
      - DIRECT
  - name: 漏网之鱼
    type: select
    proxies:
      - 🚀 节点选择
      - DIRECT
rule-providers:
  ads:
    type: http
    behavior: domain
    format: mrs
    url: https://example.com/ads.mrs
rules:
  - RULE-SET,ads,REJECT
  - MATCH,漏网之鱼
dns:
  enable: true
  enhanced-mode: fake-ip
sniffer:
  enable: true
`;

const CYCLE = `proxy-groups:
  - name: A
    type: select
    proxies:
      - B
  - name: B
    type: select
    proxies:
      - A
rules:
  - MATCH,A
`;

const INDENT_ERROR = `mixed-port: 7890
dns:
  enable: true
   nameserver: [1.1.1.1]
`;

describe('pro editor YAML syntax error localization', () => {
  it('reports 1-based line numbers and a plain-language message key', () => {
    const errors = collectSyntaxErrors(INDENT_ERROR);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].line).toBe(3);
    expect(errors[0].messageKey).toBe('templates.pro.syntax.badIndent');
    expect(errors[0].detail).not.toBe('');
  });

  it('collapses the duplicate reports the YAML parser emits for one broken spot', () => {
    const lines = collectSyntaxErrors(INDENT_ERROR).map((error) => error.line);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it('locates duplicate keys and tab indentation', () => {
    const duplicate = collectSyntaxErrors('a: 1\na: 2\n');
    expect(duplicate[0]).toMatchObject({ line: 2, messageKey: 'templates.pro.syntax.duplicateKey' });

    const tabs = collectSyntaxErrors('proxy-groups:\n  - name: A\n\trules: []\n');
    expect(tabs[0]).toMatchObject({ line: 3, messageKey: 'templates.pro.syntax.tab' });
  });

  it('falls back to the generic explanation for unknown codes', () => {
    expect(syntaxMessageKey('SOMETHING_NEW')).toBe('templates.pro.syntax.generic');
    expect(syntaxMessageKey('BAD_INDENT')).toBe('templates.pro.syntax.badIndent');
  });

  it('treats an empty editor as empty instead of broken', () => {
    const analysis = analyzeProConfig('   \n');
    expect(analysis.empty).toBe(true);
    expect(analysis.ok).toBe(true);
    expect(analysis.syntaxErrors).toEqual([]);
    expect(countBlockingIssues(analysis)).toBe(0);
  });
});

describe('pro editor section → line mapping', () => {
  it('maps every top-level key to its line range', () => {
    const sections = extractTopLevelSections(SAMPLE);
    const byKey = new Map(sections.map((section) => [section.key, section]));
    expect(byKey.get('mixed-port')).toMatchObject({ line: 1, endLine: 1 });
    expect(byKey.get('proxies')?.line).toBe(3);
    expect(byKey.get('proxy-providers')?.line).toBe(8);
    expect(byKey.get('proxy-groups')?.line).toBe(13);
    expect(byKey.get('rules')?.line).toBe(35);
    expect(byKey.get('dns')?.line).toBe(38);
  });

  it('resolves the section that contains a line', () => {
    const sections = extractTopLevelSections(SAMPLE);
    expect(sectionAtLine(sections, 1)?.key).toBe('mixed-port');
    expect(sectionAtLine(sections, 21)?.key).toBe('proxy-groups');
    expect(sectionAtLine(sections, 36)?.key).toBe('rules');
    expect(sectionAtLine(sections, 999)).toBeNull();
  });
});

describe('pro editor block extraction', () => {
  const analysis = analyzeProConfig(SAMPLE);

  it('parses node sources, node pools and policy groups with their lines', () => {
    expect(analysis.ok).toBe(true);
    const source = analysis.blocks.find((block) => block.kind === 'source');
    expect(source).toMatchObject({ name: 'main', line: 9, sectionKey: 'proxy-providers' });

    const pool = analysis.blocks.find((block) => block.kind === 'pool');
    expect(pool).toMatchObject({ name: '香港', line: 14, sectionKey: 'proxy-groups' });
    expect(pool?.tags).toContain('region:HK');

    const group = analysis.blocks.find((block) => block.name === '🚀 节点选择');
    expect(group).toMatchObject({ kind: 'group', line: 19, sectionKey: 'proxy-groups' });
    expect(group?.counts).toContainEqual({ key: 'candidates', value: 2 });
  });

  it('lists rule sets with their RULE-SET reference count', () => {
    const ruleset = analysis.blocks.find((block) => block.kind === 'ruleset');
    expect(ruleset).toMatchObject({ name: 'ads', line: 30, sectionKey: 'rule-providers' });
    expect(ruleset?.tags).toEqual(['behavior:domain', 'format:mrs']);
    expect(ruleset?.counts).toContainEqual({ key: 'references', value: 1 });
  });

  it('lists modules and keeps unmapped sections as preserved blocks', () => {
    const modules = analysis.blocks.filter((block) => block.kind === 'module').map((block) => block.name);
    expect(modules).toContain('IP 规则补 no-resolve');
    expect(modules).toContain('流量嗅探');

    const preserved = analysis.blocks.filter((block) => block.kind === 'preserved');
    // Static `proxies` are kept as-is; mapped sections and the `sniffer` module are not duplicated.
    expect(preserved.map((block) => block.name)).toEqual(['proxies']);
    expect(preserved[0].line).toBe(3);
    // Groups: the two declared groups plus the synthetic REJECT card created from `RULE-SET,ads,REJECT`.
    expect(analysis.counts).toMatchObject({ sources: 1, pools: 1, groups: 3, modules: 3, rulesets: 1, preserved: 1 });
  });

  it('finds the block under the cursor', () => {
    expect(findBlockAtLine(analysis, 21)?.name).toBe('🚀 节点选择');
    expect(findBlockAtLine(analysis, 26)?.name).toBe('漏网之鱼');
    expect(findBlockAtLine(analysis, 14)?.name).toBe('香港');
    expect(findBlockAtLine(analysis, 1)).toBeNull();
  });
});

describe('pro editor lint issue localization', () => {
  it('anchors an empty node pool issue to the proxy-groups line', () => {
    const analysis = analyzeProConfig(SAMPLE);
    const emptyPool = analysis.issues.find((issue) => issue.code === 'empty-group');
    expect(emptyPool).toBeDefined();
    expect(emptyPool?.line).toBe(14);
    expect(emptyPool?.blockId).toBe('pool:region-hk');
  });

  it('anchors a group cycle issue to the first group in the cycle', () => {
    const analysis = analyzeProConfig(CYCLE);
    const cycle = analysis.issues.find((issue) => issue.code === 'group-cycle');
    expect(cycle).toBeDefined();
    expect(cycle?.line).toBe(2);
    expect(cycle?.blockId).toMatch(/^group:/);
  });

  it('keeps the last syntax-error line list for the left pane', () => {
    const analysis = analyzeProConfig(INDENT_ERROR);
    expect(analysis.ok).toBe(false);
    expect(countBlockingIssues(analysis)).toBeGreaterThan(0);
    expect(analysis.issues.every((issue) => issue.source === 'syntax')).toBe(true);
    expect(analysis.issues[0]).toMatchObject({ line: 3, messageKey: 'templates.pro.syntax.badIndent' });
    expect(analysis.blocks).toEqual([]);
  });

  it('reports a non-mapping document instead of throwing', () => {
    const analysis = analyzeProConfig('- just\n- a list\n');
    expect(analysis.ok).toBe(false);
    expect(analysis.syntaxErrors[0]).toMatchObject({
      line: 1,
      code: 'NOT_A_MAPPING',
      messageKey: 'templates.pro.syntax.notMapping',
    });
  });
});
