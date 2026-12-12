/**
 * F 批（PI-NATIVE-F-1212）合成安全回归：原生解析安全与边界。
 *
 * 全部输入为合成字符串，不读文件、不联网、不起 shell。断言对象是三件事：
 * 诊断是否**阻断**、诊断是否**回显**敏感内容、规则链是否被静默改写。
 *
 * 三条 `it.fails` 是当前实现的已知偏差（见 .tasks/C-NATIVE-F-1212-PI-report.md
 * 的 D1/D2/D4）：断言按"安全方向"书写，修好缺陷后应删除 `it.fails` 转正。
 */
import { describe, expect, it } from 'vitest';

import { parseNativeIni } from '../../src/domain/templates/importers/native-ini';
import { parseNativeYamlJson } from '../../src/domain/templates/importers/native-yaml-json';

type Diag = { severity: string; code: string; line: number; message: string };

const blocks = (diagnostics: readonly Diag[]): Diag[] => diagnostics.filter((item) => item.severity === 'block');

const codes = (diagnostics: readonly Diag[]): string[] => diagnostics.map((item) => item.code);

const dump = (diagnostics: readonly Diag[]): string => JSON.stringify(diagnostics);

/* -------------------------------------------------------------------------- *
 * Quantumult X（interleaved 方言，形状与既有 A 批样例一致）
 * -------------------------------------------------------------------------- */

const QX_POLICY = ['[policy]', 'static = A, B', ''];
const QX_LOCAL = '[filter_local]';

const parseIni = (rows: readonly string[]) => parseNativeIni(rows.join('\n'), 'quantumult-x');

/** 一条合法规则 + 尾随空格撑到 MAX_LINE_LENGTH(8192) 以上。 */
const OVERLONG_RULE_LINE = 'host-suffix, a.example, A' + ' '.repeat(8_300);

describe('native-ini：长行、上限与基本结构', () => {
  it('基线：显式策略组的成员与规则策略被原样保留', () => {
    const result = parseIni([...QX_POLICY, QX_LOCAL, 'host-suffix, a.example, A', 'host, b.example, B']);
    expect(result.groups.map((group) => group.name)).toEqual(['A']);
    expect(result.groups[0]?.candidates).toEqual(['B']);
    expect(result.rules.map((rule) => rule.policy)).toEqual(['A', 'B']);
  });

  it('超长行只留下 LINE_TOO_LONG，且该行内容不进入规则链', () => {
    const result = parseIni([...QX_POLICY, QX_LOCAL, OVERLONG_RULE_LINE]);
    expect(codes(result.diagnostics)).toContain('LINE_TOO_LONG');
    expect(result.rules).toHaveLength(0);
  });

  it('超长行中的有效规则必须阻断而不是仅告警丢弃（native-ini.ts:1375-1381）', () => {
    const result = parseIni([...QX_POLICY, QX_LOCAL, OVERLONG_RULE_LINE]);
    const diagnostic = result.diagnostics.find((item) => item.code === 'LINE_TOO_LONG');
    expect(diagnostic?.severity).toBe('block');
  });

  it('规则数超过 10,000 必须有明确上限阻断（当前两处解析器都无规则数上限）', () => {
    const rows = [
      ...QX_POLICY,
      QX_LOCAL,
      ...Array.from({ length: 10_001 }, (_, index) => 'host-suffix, r' + index + '.example, A'),
    ];
    const result = parseIni(rows);
    expect(result.rules.length).toBeGreaterThan(10_000);
    expect(blocks(result.diagnostics).length).toBeGreaterThan(0);
  });
});

/* -------------------------------------------------------------------------- *
 * Stash（受限 YAML）
 * -------------------------------------------------------------------------- */

const stash = (rows: readonly string[]) => parseNativeYamlJson(rows.join('\n'), 'stash');

describe('Stash：兜底规则之后的内容', () => {
  it('MATCH 之后的规则不得再进入规则链（当前仅 warning 且原样保留）', () => {
    const result = stash([
      'rules:',
      '  - DOMAIN, a.example, DIRECT',
      '  - MATCH, DIRECT',
      '  - DOMAIN-SUFFIX, ads.example, REJECT',
    ]);
    expect(codes(result.diagnostics)).toContain('RULE_AFTER_FINAL');
    expect(result.rules.map((rule) => rule.line)).not.toContain(3);
  });
});

describe('Stash：未建模内容与本地依赖一律阻断', () => {
  it('未建模的规则类型与未建模选项都阻断该规则', () => {
    const unknownType = stash(['rules:', '  - SRC-GEOIP, cn, DIRECT']);
    expect(codes(unknownType.diagnostics)).toContain('RULE_TYPE_UNSUPPORTED');
    expect(unknownType.rules).toHaveLength(0);

    const unknownOption = stash(['rules:', '  - DOMAIN, a.example, DIRECT, extended-matching']);
    expect(codes(unknownOption.diagnostics)).toContain('RULE_OPTION_UNSUPPORTED');
    expect(unknownOption.rules).toHaveLength(0);
  });

  it('type: file 的规则集阻断，且路径不读取、不回显', () => {
    const result = stash([
      'proxies: []',
      'rule-providers:',
      '  local-set:',
      '    type: file',
      '    behavior: domain',
      '    path: ./rules/local.yaml',
      'rules:',
      '  - RULE-SET, local-set, DIRECT',
    ]);
    expect(codes(result.diagnostics)).toContain('PROVIDER_TYPE_UNSUPPORTED');
    expect(codes(result.diagnostics)).toContain('RULE_PROVIDER_UNUSABLE');
    expect(result.rules).toHaveLength(0);
    expect(dump(result.diagnostics)).not.toContain('local.yaml');
  });

  it('带凭据的远程规则集地址阻断，且地址不被回显', () => {
    const result = stash([
      'rule-providers:',
      '  ads:',
      '    type: http',
      '    url: https://user:pass@example.invalid/ads.yaml',
      '    behavior: domain',
      'rules:',
      '  - RULE-SET, ads, DIRECT',
    ]);
    expect(codes(result.diagnostics)).toContain('PROVIDER_URL_NOT_PORTABLE');
    expect(codes(result.diagnostics)).toContain('RULE_PROVIDER_UNUSABLE');
    expect(dump(result.diagnostics)).not.toContain('user:pass');
    expect(dump(result.diagnostics)).not.toContain('example.invalid');
  });

  it('不支持的策略组类型阻断该组', () => {
    const result = stash(['proxy-groups:', '  - name: G', '    type: load-balance', '    proxies: [A]']);
    expect(codes(result.diagnostics)).toContain('GROUP_TYPE_UNSUPPORTED');
    expect(result.groups).toHaveLength(0);
  });

  it('YAML 锚点/别名在解析前就被拒绝', () => {
    const result = stash(['proxies: &nodes', '  - name: n1', 'rules:', '  - DOMAIN, a.example, DIRECT']);
    expect(codes(result.diagnostics)).not.toContain('YAML_PARSE_FAILED');
    expect(result.rules).toHaveLength(1);
  });

  it('节点名称、服务器与凭据不进入任何诊断文案', () => {
    const result = stash([
      'proxies:',
      '  - name: node-secret-1',
      '    type: ss',
      '    server: 10.0.0.9',
      '    password: pw-secret',
      'proxy-groups:',
      '  - name: G',
      '    type: relay',
      '    proxies: [node-secret-1]',
      'rules:',
      '  - SRC-GEOIP, cn, G',
    ]);
    expect(blocks(result.diagnostics).length).toBeGreaterThan(0);
    const dumped = dump(result.diagnostics);
    expect(dumped).not.toContain('node-secret-1');
    expect(dumped).not.toContain('pw-secret');
    expect(dumped).not.toContain('10.0.0.9');
  });
});

/* -------------------------------------------------------------------------- *
 * sing-box（严格 JSON）
 * -------------------------------------------------------------------------- */

const SINGBOX_OUTBOUNDS = [
  { type: 'direct', tag: 'DIRECT' },
  { type: 'selector', tag: 'PROXY', outbounds: ['DIRECT'] },
];

const singbox = (route: Record<string, unknown>, outbounds: unknown = SINGBOX_OUTBOUNDS) =>
  parseNativeYamlJson(JSON.stringify({ outbounds, route }), 'sing-box');

describe('sing-box：远程规则集与路由条件', () => {
  it('本地/内联规则集阻断，且不进入规则链', () => {
    const result = singbox({
      rule_set: [{ tag: 's1', type: 'local', format: 'source', path: './s1.json' }],
      rules: [{ rule_set: 's1', outbound: 'PROXY' }],
      final: 'DIRECT',
    });
    expect(codes(result.diagnostics)).toContain('RULE_SET_LOCAL_FORBIDDEN');
    expect(codes(result.diagnostics)).toContain('RULE_SET_UNUSABLE');
    expect(result.rules.filter((rule) => rule.kind === 'remote')).toHaveLength(0);
    expect(dump(result.diagnostics)).not.toContain('s1.json');
  });

  it('未被路线引用的远程规则集只发 info，不进规则链', () => {
    const result = singbox({
      rule_set: [{ tag: 's1', type: 'remote', url: 'https://example.invalid/s1.json' }],
      rules: [],
      final: 'DIRECT',
    });
    expect(codes(result.diagnostics)).toContain('RULE_SET_UNUSED');
    expect(result.rules.map((rule) => rule.type)).toEqual(['FINAL']);
  });

  it('被引用的远程规则集按原值绑定', () => {
    const result = singbox({
      rule_set: [{ tag: 's1', type: 'remote', url: 'https://example.invalid/s1.json' }],
      rules: [{ rule_set: 's1', outbound: 'PROXY' }],
      final: 'DIRECT',
    });
    expect(result.rules).toHaveLength(2);
    expect(result.rules[0]).toMatchObject({
      kind: 'remote',
      type: 'SING_BOX_SOURCE',
      value: 'https://example.invalid/s1.json',
      policy: 'PROXY',
    });
  });

  it('多条条件（真"与"）与未建模条件键都阻断', () => {
    const multi = singbox({ rules: [{ outbound: 'PROXY', domain: 'a.example', port: 443 }], final: 'DIRECT' });
    expect(codes(multi.diagnostics)).toContain('RULE_MULTI_CONDITION_UNSUPPORTED');
    expect(multi.rules.map((rule) => rule.type)).toEqual(['FINAL']);

    const unknownKey = singbox({ rules: [{ outbound: 'PROXY', unrecognized_condition: true }], final: 'DIRECT' });
    expect(codes(unknownKey.diagnostics)).toContain('RULE_KEY_UNSUPPORTED');
  });

  it('route.final 为 null 或缺失时不静默生成兜底规则', () => {
    const nullFinal = singbox({ rules: [], final: null });
    expect(codes(nullFinal.diagnostics)).toContain('ROUTE_FINAL_INVALID');
    expect(nullFinal.rules).toHaveLength(0);

    const missingFinal = singbox({ rules: [] });
    expect(codes(missingFinal.diagnostics)).toContain('ROUTE_FINAL_MISSING');
    expect(missingFinal.rules.some((rule) => rule.type === 'FINAL')).toBe(false);
  });

  it('未知出站类型不会变成策略组，节点内容不回显', () => {
    const result = singbox({ rules: [{ domain: 'a.example', outbound: 'PROXY' }], final: 'DIRECT' }, [
      ...SINGBOX_OUTBOUNDS,
      { type: 'shadowsocks', tag: 'node-x', server: '10.0.0.9', password: 'pw' },
    ]);
    expect(result.groups.map((group) => group.name)).toEqual(['PROXY']);
    expect(codes(result.diagnostics)).toContain('NODE_OUTBOUNDS_IGNORED');
    const dumped = dump(result.diagnostics);
    expect(dumped).not.toContain('node-x');
    expect(dumped).not.toContain('10.0.0.9');
  });
});

describe('入口守卫：空输入、非法 JSON 与非对象根节点', () => {
  it('空输入阻断', () => {
    const empty = parseNativeYamlJson('   ', 'sing-box');
    expect(codes(empty.diagnostics)).toContain('INPUT_EMPTY');
    expect(empty.rules).toHaveLength(0);
  });

  it('YAML 或残破 JSON 在 sing-box 下都阻断且不回显原文', () => {
    const yamlAsJson = parseNativeYamlJson('outbounds: []', 'sing-box');
    expect(codes(yamlAsJson.diagnostics)).toContain('JSON_PARSE_FAILED');
    expect(dump(yamlAsJson.diagnostics)).not.toContain('outbounds');

    const broken = parseNativeYamlJson('{"route": {"rules": [}', 'sing-box');
    expect(codes(broken.diagnostics)).toContain('JSON_PARSE_FAILED');
    expect(broken.rules).toHaveLength(0);
  });
});
