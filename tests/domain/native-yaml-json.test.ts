import { describe, expect, it } from 'vitest';

import {
  NATIVE_YAML_JSON_CLIENT_SUPPORT,
  isNativeYamlJsonClientImplemented,
  parseNativeYamlJson,
  type NativeYamlJsonDiagnostic,
  type NativeYamlJsonParseResult,
} from '../../src/domain/templates/importers/native-yaml-json';

/* -------------------------------------------------------------------------- *
 * Helpers
 * -------------------------------------------------------------------------- */

const stash = (lines: readonly string[]): string => lines.join('\n');

const parseStashLines = (lines: readonly string[]): NativeYamlJsonParseResult =>
  parseNativeYamlJson(stash(lines), 'stash');

const parseSingBoxConfig = (config: unknown): NativeYamlJsonParseResult =>
  parseNativeYamlJson(JSON.stringify(config), 'sing-box');

const byCode = (result: NativeYamlJsonParseResult, code: string): NativeYamlJsonDiagnostic[] =>
  result.diagnostics.filter((item) => item.code === code);

const hasCode = (result: NativeYamlJsonParseResult, code: string): boolean => byCode(result, code).length > 0;

const blocks = (result: NativeYamlJsonParseResult): NativeYamlJsonDiagnostic[] =>
  result.diagnostics.filter((item) => item.severity === 'block');

const assertNoEcho = (result: NativeYamlJsonParseResult, secret: string): void => {
  expect(JSON.stringify(result)).not.toContain(secret);
};

/* -------------------------------------------------------------------------- *
 * Shared contract
 * -------------------------------------------------------------------------- */

describe('client support matrix', () => {
  it('implements both native dialects of this batch', () => {
    expect(NATIVE_YAML_JSON_CLIENT_SUPPORT.stash).toBe('implemented');
    expect(NATIVE_YAML_JSON_CLIENT_SUPPORT['sing-box']).toBe('implemented');
    expect(isNativeYamlJsonClientImplemented('stash')).toBe(true);
    expect(isNativeYamlJsonClientImplemented('sing-box')).toBe(true);
  });

  it('blocks empty and oversized input before any structure is read', () => {
    const empty = parseNativeYamlJson('   \n  ', 'stash');
    expect(hasCode(empty, 'INPUT_EMPTY')).toBe(true);
    expect(empty.groups).toHaveLength(0);
    expect(empty.rules).toHaveLength(0);

    const oversized = parseNativeYamlJson('a'.repeat(4_000_001), 'sing-box');
    expect(hasCode(oversized, 'INPUT_TOO_LARGE')).toBe(true);
    expect(oversized.groups).toHaveLength(0);
  });
});

/* -------------------------------------------------------------------------- *
 * Stash (restricted YAML)
 * -------------------------------------------------------------------------- */

const STASH_PROFILE = stash([
  'proxies:',
  '  - name: HK',
  '    type: ss',
  '    server: 203.0.113.7',
  '    port: 443',
  '    password: TOP-SECRET-VALUE',
  '  - name: US',
  '    type: ss',
  '    server: 203.0.113.8',
  '    port: 443',
  'proxy-groups:',
  '  - name: Proxy',
  '    type: select',
  '    proxies:',
  '      - HK',
  '      - US',
  '  - name: Auto',
  '    type: url-test',
  '    proxies:',
  '      - HK',
  '      - US',
  '    url: https://example.invalid/ping',
  '    interval: 300',
  '    tolerance: 50',
  'rules:',
  '  - DOMAIN-SUFFIX,example.com,Proxy',
  '  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
  '  - MATCH,Auto',
]);

describe('parseNativeYamlJson (stash)', () => {
  it('parses groups and rules with order and health-check settings', () => {
    const result = parseNativeYamlJson(STASH_PROFILE, 'stash');

    expect(result.client).toBe('stash');
    expect(blocks(result)).toHaveLength(0);

    expect(result.groups).toEqual([
      {
        name: 'Proxy',
        type: 'select',
        candidates: ['HK', 'US'],
        line: 1,
      },
      {
        name: 'Auto',
        type: 'url-test',
        candidates: ['HK', 'US'],
        line: 2,
        test: {
          url: 'https://example.invalid/ping',
          intervalSec: 300,
          toleranceMs: 50,
        },
      },
    ]);

    expect(result.rules).toEqual([
      {
        kind: 'local',
        line: 1,
        type: 'DOMAIN-SUFFIX',
        value: 'example.com',
        policy: 'Proxy',
      },
      {
        kind: 'local',
        line: 2,
        type: 'IP-CIDR',
        value: '10.0.0.0/8',
        policy: 'DIRECT',
        noResolve: true,
      },
      {
        kind: 'local',
        line: 3,
        type: 'FINAL',
        value: '',
        policy: 'Auto',
      },
    ]);
  });

  it('never echoes node credentials', () => {
    const result = parseNativeYamlJson(STASH_PROFILE, 'stash');
    assertNoEcho(result, 'TOP-SECRET-VALUE');
    expect(hasCode(result, 'NODES_IGNORED')).toBe(true);
  });

  it('maps MATCH to the FINAL fallback and flags a FINAL keyword', () => {
    const match = parseStashLines(['rules:', '  - MATCH,DIRECT']);
    expect(match.rules).toEqual([{ kind: 'local', line: 1, type: 'FINAL', value: '', policy: 'DIRECT' }]);

    const finalKeyword = parseStashLines(['rules:', '  - FINAL,Proxy']);
    expect(hasCode(finalKeyword, 'NON_NATIVE_FINAL_KEYWORD')).toBe(true);
    expect(finalKeyword.rules).toEqual([{ kind: 'local', line: 1, type: 'FINAL', value: '', policy: 'Proxy' }]);
  });

  it('warns about rules placed after the fallback', () => {
    const result = parseStashLines(['rules:', '  - MATCH,DIRECT', '  - DOMAIN,a.example.invalid,DIRECT']);
    expect(hasCode(result, 'RULE_AFTER_FINAL')).toBe(true);
    expect(result.rules.map((rule) => rule.type)).toEqual(['FINAL']);
    expect(result.diagnostics.find(({ code }) => code === 'RULE_AFTER_FINAL')?.severity).toBe('block');
  });

  it('blocks YAML anchors and aliases instead of expanding them', () => {
    const result = parseStashLines(['defaults: &base', '  url: https://example.invalid/ping', 'proxy-groups: *base']);
    expect(hasCode(result, 'PROXY_GROUPS_SHAPE')).toBe(true);
    expect(result.groups).toHaveLength(0);
    expect(result.rules).toHaveLength(0);
  });

  it('blocks malformed and over-deep YAML', () => {
    const malformed = parseStashLines(['proxy-groups: [unclosed']);
    expect(hasCode(malformed, 'YAML_PARSE_FAILED')).toBe(true);
    expect(malformed.groups).toHaveLength(0);

    let nested = '1';
    for (let index = 0; index < 20; index += 1) {
      nested = '{"n":' + nested + '}';
    }
    const deep = parseStashLines(['{"proxies":[],"x":' + nested + '}']);
    expect(hasCode(deep, 'YAML_TOO_DEEP')).toBe(true);
    expect(deep.groups).toHaveLength(0);
  });

  it('keeps remote rule-providers as verbatim bindings', () => {
    const result = parseStashLines([
      'rule-providers:',
      '  remote-list:',
      '    type: http',
      '    behavior: domain',
      '    url: https://example.invalid/rules/list.yaml',
      '    interval: 86400',
      'proxy-groups:',
      '  - name: Proxy',
      '    type: select',
      '    proxies:',
      '      - HK',
      'rules:',
      '  - RULE-SET,remote-list,Proxy',
      '  - MATCH,Proxy',
    ]);

    expect(result.rules[0]).toEqual({
      kind: 'remote',
      line: 1,
      type: 'RULE-SET',
      value: 'https://example.invalid/rules/list.yaml',
      policy: 'Proxy',
      behavior: 'domain',
      intervalSec: 86400,
      format: 'yaml',
    });
    expect(hasCode(result, 'PROVIDER_FORMAT_INFERRED')).toBe(true);
    expect(hasCode(result, 'RULE_PROVIDER_UNUSED')).toBe(false);
  });

  it('reports a provider that no active rule references', () => {
    const result = parseStashLines([
      'rule-providers:',
      '  idle-list:',
      '    type: http',
      '    behavior: domain',
      '    url: https://example.invalid/rules/idle.list',
      'rules:',
      '  - MATCH,DIRECT',
    ]);
    expect(hasCode(result, 'RULE_PROVIDER_UNUSED')).toBe(true);
    expect(result.rules).toHaveLength(1);
    expect(result.rules[0].type).toBe('FINAL');
  });

  it('blocks local file providers without reading them', () => {
    const result = parseStashLines([
      'rule-providers:',
      '  local-list:',
      '    type: file',
      '    behavior: domain',
      '    path: ./rules.yaml',
      'rules:',
      '  - RULE-SET,local-list,Proxy',
    ]);
    expect(hasCode(result, 'PROVIDER_TYPE_UNSUPPORTED')).toBe(true);
    expect(hasCode(result, 'RULE_PROVIDER_UNUSABLE')).toBe(true);
    expect(result.rules).toHaveLength(0);
  });

  it('blocks URLs that only match after stripping credentials, query or hash', () => {
    const credential = parseStashLines([
      'rule-providers:',
      '  secret-list:',
      '    type: http',
      '    behavior: domain',
      '    url: https://user:pw@example.invalid/rules/x.list',
      'rules:',
      '  - MATCH,DIRECT',
    ]);
    expect(hasCode(credential, 'PROVIDER_URL_NOT_PORTABLE')).toBe(true);
    expect(blocks(credential).length).toBeGreaterThan(0);
    assertNoEcho(credential, 'user:pw');

    const query = parseStashLines([
      'rule-providers:',
      '  token-list:',
      '    type: http',
      '    behavior: domain',
      '    url: https://example.invalid/rules/x.list?token=SIGNED-TOKEN',
      'rules:',
      '  - MATCH,DIRECT',
    ]);
    expect(hasCode(query, 'PROVIDER_URL_NOT_PORTABLE')).toBe(true);
    assertNoEcho(query, 'SIGNED-TOKEN');
  });

  it('blocks MRS rule sets that carry classical semantics', () => {
    const result = parseStashLines([
      'rule-providers:',
      '  mrs-classical:',
      '    type: http',
      '    behavior: classical',
      '    format: mrs',
      '    url: https://example.invalid/rules/mixed.mrs',
      'rules:',
      '  - RULE-SET,mrs-classical,Proxy',
    ]);
    expect(hasCode(result, 'PROVIDER_MRS_CLASSICAL')).toBe(true);
    expect(hasCode(result, 'RULE_PROVIDER_UNUSABLE')).toBe(true);
    expect(result.rules).toHaveLength(0);
  });

  it('blocks groups whose members are computed at runtime', () => {
    const dynamic = parseStashLines(['proxy-groups:', '  - name: Auto', '    type: url-test', '    include-all: true']);
    expect(dynamic.groups).toMatchObject([{ name: 'Auto', includeAll: true }]);

    const filtered = parseStashLines([
      'proxy-groups:',
      '  - name: Auto',
      '    type: fallback',
      '    proxies:',
      '      - HK',
      '    filter: "HK|US"',
    ]);
    expect(filtered.groups).toMatchObject([{ name: 'Auto', filter: 'HK|US' }]);
  });

  it('blocks unmodelled group types but keeps the expressible ones', () => {
    const result = parseStashLines([
      'proxy-groups:',
      '  - name: Balanced',
      '    type: load-balance',
      '    proxies:',
      '      - HK',
      '  - name: Manual',
      '    type: select',
      '    proxies:',
      '      - HK',
    ]);
    expect(hasCode(result, 'GROUP_TYPE_UNSUPPORTED')).toBe(true);
    expect(result.groups).toEqual([{ name: 'Manual', type: 'select', candidates: ['HK'], line: 2 }]);
  });

  it('blocks duplicate group names instead of merging them', () => {
    const result = parseStashLines([
      'proxy-groups:',
      '  - name: Proxy',
      '    type: select',
      '    proxies:',
      '      - HK',
      '  - name: Proxy',
      '    type: fallback',
      '    proxies:',
      '      - US',
    ]);
    expect(hasCode(result, 'GROUP_DUPLICATE_NAME')).toBe(true);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].type).toBe('select');
  });

  it('blocks logic rules and keeps the simple atoms around them', () => {
    const result = parseStashLines([
      'rules:',
      '  - AND,((DOMAIN,a.example.invalid),(NETWORK,UDP)),Proxy',
      '  - DOMAIN,b.example.invalid,DIRECT',
      '  - MATCH,Proxy',
    ]);
    expect(hasCode(result, 'LOGIC_RULE_UNSUPPORTED')).toBe(true);
    expect(result.rules.map((rule) => [rule.line, rule.type])).toEqual([
      [2, 'DOMAIN'],
      [3, 'FINAL'],
    ]);
  });

  it('blocks unmodelled rule options instead of dropping them', () => {
    const result = parseStashLines([
      'rules:',
      '  - DOMAIN,a.example.invalid,DIRECT,extended-matching',
      '  - DOMAIN,b.example.invalid,DIRECT',
    ]);
    expect(hasCode(result, 'RULE_OPTION_UNSUPPORTED')).toBe(true);
    expect(result.rules).toHaveLength(1);
    expect(result.rules[0].value).toBe('b.example.invalid');
  });

  it('keeps no-resolve only where it is meaningful', () => {
    const usual = parseStashLines(['rules:', '  - DOMAIN,a.example.invalid,DIRECT,no-resolve']);
    expect(hasCode(usual, 'RULE_NO_RESOLVE_UNUSUAL')).toBe(true);
    expect(usual.rules[0].noResolve).toBe(true);

    const expected = parseStashLines(['rules:', '  - GEOIP,private,DIRECT,no-resolve']);
    expect(hasCode(expected, 'RULE_NO_RESOLVE_UNUSUAL')).toBe(false);
    expect(expected.rules[0].noResolve).toBe(true);
  });

  it('keeps historical Geo datasets with a version warning', () => {
    const result = parseStashLines([
      'rules:',
      '  - GEOSITE,geolocation-!cn,Proxy',
      '  - GEOIP,CN,DIRECT',
      '  - MATCH,Proxy',
    ]);
    expect(hasCode(result, 'GEOSITE_LEGACY_DATASET')).toBe(true);
    expect(hasCode(result, 'GEOIP_LEGACY_DATASET')).toBe(true);
    expect(result.rules.map((rule) => rule.type)).toEqual(['GEOSITE', 'GEOIP', 'FINAL']);
  });

  it('warns when a rule targets an undeclared policy', () => {
    const result = parseStashLines(['rules:', '  - DOMAIN,a.example.invalid,Ghost']);
    expect(hasCode(result, 'RULE_POLICY_UNKNOWN')).toBe(true);
    expect(result.rules[0].policy).toBe('Ghost');
  });
});

/* -------------------------------------------------------------------------- *
 * sing-box (strict JSON)
 * -------------------------------------------------------------------------- */

const SING_BOX_BASE = {
  outbounds: [
    { type: 'direct', tag: 'direct' },
    { type: 'block', tag: 'block' },
    {
      type: 'selector',
      tag: 'Proxy',
      outbounds: ['direct', 'node-a'],
    },
    {
      type: 'shadowsocks',
      tag: 'node-a',
      server: '203.0.113.9',
      password: 'SB-SECRET-VALUE',
    },
  ],
  route: {
    rules: [{ domain_suffix: ['.example.invalid'], outbound: 'Proxy' }],
    final: 'Proxy',
  },
};

describe('parseNativeYamlJson (sing-box)', () => {
  it('parses selector groups, route rules and route.final', () => {
    const result = parseSingBoxConfig(SING_BOX_BASE);

    expect(result.client).toBe('sing-box');
    expect(blocks(result)).toHaveLength(0);
    expect(result.groups).toEqual([
      {
        name: 'Proxy',
        type: 'select',
        candidates: ['direct', 'node-a'],
        line: 3,
      },
    ]);
    expect(result.rules).toEqual([
      {
        kind: 'local',
        line: 1,
        type: 'domain_suffix',
        value: '.example.invalid',
        policy: 'Proxy',
      },
      { kind: 'local', line: 2, type: 'FINAL', value: '', policy: 'Proxy' },
    ]);
    expect(hasCode(result, 'NODE_OUTBOUNDS_IGNORED')).toBe(true);
    expect(hasCode(result, 'BUILTIN_OUTBOUNDS')).toBe(true);
  });

  it('never echoes outbound content or inbounds', () => {
    const result = parseSingBoxConfig({
      ...SING_BOX_BASE,
      inbounds: [{ type: 'mixed', tag: 'in', listen_port: 7890 }],
    });
    assertNoEcho(result, 'SB-SECRET-VALUE');
    assertNoEcho(result, '203.0.113.9');
    expect(hasCode(result, 'INBOUNDS_IGNORED')).toBe(true);
  });

  it('rejects YAML input: sing-box must be strict JSON', () => {
    const result = parseNativeYamlJson('outbounds:\n  - type: direct\n', 'sing-box');
    expect(hasCode(result, 'JSON_PARSE_FAILED')).toBe(true);
    expect(result.groups).toHaveLength(0);
    expect(result.rules).toHaveLength(0);
  });

  it('blocks a non-object root and over-deep structures', () => {
    const notObject = parseNativeYamlJson('[]', 'sing-box');
    expect(hasCode(notObject, 'CONFIG_SHAPE')).toBe(true);

    let deep: Record<string, unknown> = { leaf: true };
    for (let index = 0; index < 20; index += 1) {
      deep = { n: deep };
    }
    const tooDeep = parseSingBoxConfig({
      outbounds: [],
      route: { rules: [] },
      extra: deep,
    });
    expect(hasCode(tooDeep, 'CONFIG_TOO_DEEP')).toBe(true);
    expect(tooDeep.groups).toHaveLength(0);
  });

  it('maps urltest to url-test and keeps duration / tolerance', () => {
    const result = parseSingBoxConfig({
      outbounds: [
        { type: 'direct', tag: 'direct' },
        {
          type: 'urltest',
          tag: 'Auto',
          outbounds: ['direct'],
          url: 'https://example.invalid/ping',
          interval: '5m',
          tolerance: 100,
        },
      ],
      route: { rules: [], final: 'direct' },
    });
    expect(result.groups).toEqual([
      {
        name: 'Auto',
        type: 'url-test',
        candidates: ['direct'],
        line: 2,
        test: {
          url: 'https://example.invalid/ping',
          intervalSec: 300,
          toleranceMs: 100,
        },
      },
    ]);
  });

  it('blocks duplicate outbound tags and dangling group references', () => {
    const duplicate = parseSingBoxConfig({
      outbounds: [
        { type: 'direct', tag: 'dup' },
        { type: 'block', tag: 'dup' },
      ],
      route: { rules: [], final: 'dup' },
    });
    expect(hasCode(duplicate, 'OUTBOUND_DUPLICATE_TAG')).toBe(true);

    const dangling = parseSingBoxConfig({
      outbounds: [{ type: 'selector', tag: 'Proxy', outbounds: ['ghost'] }],
      route: { rules: [], final: 'Proxy' },
    });
    expect(hasCode(dangling, 'OUTBOUND_MISSING_REFERENCE')).toBe(true);
    expect(dangling.groups).toHaveLength(0);
  });

  it('blocks a selector default outside its candidate list', () => {
    const result = parseSingBoxConfig({
      outbounds: [
        { type: 'direct', tag: 'direct' },
        { type: 'selector', tag: 'Proxy', outbounds: ['direct'], default: 'other' },
      ],
      route: { rules: [], final: 'direct' },
    });
    expect(hasCode(result, 'SELECTOR_DEFAULT_INVALID')).toBe(true);
    expect(result.groups).toHaveLength(0);
  });

  it('keeps several conditions in one rule as a real AND and blocks it', () => {
    const result = parseSingBoxConfig({
      outbounds: [
        { type: 'direct', tag: 'direct' },
        { type: 'selector', tag: 'Proxy', outbounds: ['direct'] },
      ],
      route: {
        rules: [
          {
            domain_suffix: ['.example.invalid'],
            port: ['443'],
            outbound: 'Proxy',
          },
        ],
        final: 'direct',
      },
    });
    expect(hasCode(result, 'RULE_MULTI_CONDITION_UNSUPPORTED')).toBe(true);
    expect(result.rules.map((rule) => rule.type)).toEqual(['FINAL']);
  });

  it('blocks logical rules, non-route actions and inverted matches', () => {
    const logical = parseSingBoxConfig({
      outbounds: [{ type: 'direct', tag: 'direct' }],
      route: {
        rules: [
          {
            type: 'logical',
            mode: 'and',
            rules: [{ port: 443 }],
            outbound: 'direct',
          },
        ],
        final: 'direct',
      },
    });
    expect(hasCode(logical, 'LOGIC_RULE_UNSUPPORTED')).toBe(true);

    const reject = parseSingBoxConfig({
      outbounds: [{ type: 'direct', tag: 'direct' }],
      route: {
        rules: [{ domain_suffix: ['.example.invalid'], action: 'reject' }],
        final: 'direct',
      },
    });
    expect(hasCode(reject, 'RULE_ACTION_UNSUPPORTED')).toBe(true);

    const inverted = parseSingBoxConfig({
      outbounds: [{ type: 'direct', tag: 'direct' }],
      route: {
        rules: [
          {
            domain_suffix: ['.example.invalid'],
            invert: true,
            outbound: 'direct',
          },
        ],
        final: 'direct',
      },
    });
    expect(hasCode(inverted, 'RULE_INVERT_UNSUPPORTED')).toBe(true);
  });

  it('keeps .srs rule sets as SING_BOX_BINARY without a mrs / text format', () => {
    const result = parseSingBoxConfig({
      outbounds: [
        { type: 'direct', tag: 'direct' },
        { type: 'selector', tag: 'Proxy', outbounds: ['direct'] },
      ],
      route: {
        rule_set: [
          {
            type: 'remote',
            tag: 'geosite-cn',
            format: 'binary',
            url: 'https://example.invalid/rs/geosite-cn.srs',
            update_interval: '1d',
          },
        ],
        rules: [{ rule_set: ['geosite-cn'], outbound: 'Proxy' }],
        final: 'direct',
      },
    });

    expect(result.rules[0]).toEqual({
      kind: 'remote',
      line: 1,
      type: 'SING_BOX_BINARY',
      value: 'https://example.invalid/rs/geosite-cn.srs',
      policy: 'Proxy',
      intervalSec: 86400,
    });
    expect(result.rules[0]).not.toHaveProperty('format');
    expect(result.rules[0]).not.toHaveProperty('behavior');
  });

  it('keeps .json rule sets as SING_BOX_SOURCE', () => {
    const result = parseSingBoxConfig({
      outbounds: [
        { type: 'direct', tag: 'direct' },
        { type: 'selector', tag: 'Proxy', outbounds: ['direct'] },
      ],
      route: {
        rule_set: [
          {
            type: 'remote',
            tag: 'source-cn',
            url: 'https://example.invalid/rs/source-cn.json',
          },
        ],
        rules: [{ rule_set: ['source-cn'], outbound: 'Proxy' }],
        final: 'direct',
      },
    });
    expect(result.rules[0].type).toBe('SING_BOX_SOURCE');
    expect(result.rules[0].value).toBe('https://example.invalid/rs/source-cn.json');
  });

  it('blocks local rule sets, unverified binary URLs and unknown formats', () => {
    const local = parseSingBoxConfig({
      outbounds: [{ type: 'direct', tag: 'direct' }],
      route: {
        rule_set: [{ type: 'local', tag: 'file-set', path: './rules.json' }],
        rules: [{ rule_set: ['file-set'], outbound: 'direct' }],
        final: 'direct',
      },
    });
    expect(hasCode(local, 'RULE_SET_LOCAL_FORBIDDEN')).toBe(true);
    expect(hasCode(local, 'RULE_SET_UNUSABLE')).toBe(true);

    const mismatch = parseSingBoxConfig({
      outbounds: [{ type: 'direct', tag: 'direct' }],
      route: {
        rule_set: [
          {
            type: 'remote',
            tag: 'binary-set',
            format: 'binary',
            url: 'https://example.invalid/rs/binary-set.json',
          },
        ],
        rules: [{ rule_set: ['binary-set'], outbound: 'direct' }],
        final: 'direct',
      },
    });
    expect(hasCode(mismatch, 'RULE_SET_BINARY_URL_MISMATCH')).toBe(true);

    const unknown = parseSingBoxConfig({
      outbounds: [{ type: 'direct', tag: 'direct' }],
      route: {
        rule_set: [
          {
            type: 'remote',
            tag: 'unknown-set',
            url: 'https://example.invalid/rs/unknown-set.bin',
          },
        ],
        rules: [{ rule_set: ['unknown-set'], outbound: 'direct' }],
        final: 'direct',
      },
    });
    expect(hasCode(unknown, 'RULE_SET_FORMAT_UNKNOWN')).toBe(true);
  });

  it('blocks signed URLs instead of reducing them', () => {
    const result = parseSingBoxConfig({
      outbounds: [{ type: 'direct', tag: 'direct' }],
      route: {
        rule_set: [
          {
            type: 'remote',
            tag: 'signed-set',
            format: 'binary',
            url: 'https://example.invalid/rs/signed.srs?token=SIGNED-TOKEN',
          },
        ],
        rules: [{ rule_set: ['signed-set'], outbound: 'direct' }],
        final: 'direct',
      },
    });
    expect(hasCode(result, 'RULE_SET_URL_NOT_PORTABLE')).toBe(true);
    assertNoEcho(result, 'SIGNED-TOKEN');
  });

  it('keeps duplicate URLs as independent bindings with their own policy', () => {
    const result = parseSingBoxConfig({
      outbounds: [
        { type: 'direct', tag: 'direct' },
        { type: 'block', tag: 'block' },
        { type: 'selector', tag: 'Proxy', outbounds: ['direct'] },
      ],
      route: {
        rule_set: [
          {
            type: 'remote',
            tag: 'set-a',
            format: 'binary',
            url: 'https://example.invalid/rs/shared.srs',
          },
          {
            type: 'remote',
            tag: 'set-b',
            format: 'binary',
            url: 'https://example.invalid/rs/shared.srs',
          },
        ],
        rules: [
          { rule_set: ['set-a'], outbound: 'Proxy' },
          { rule_set: ['set-b'], outbound: 'block' },
        ],
        final: 'direct',
      },
    });

    expect(hasCode(result, 'RULE_SET_DUPLICATE_TAG')).toBe(false);
    expect(result.rules.slice(0, 2)).toEqual([
      {
        kind: 'remote',
        line: 1,
        type: 'SING_BOX_BINARY',
        value: 'https://example.invalid/rs/shared.srs',
        policy: 'Proxy',
      },
      {
        kind: 'remote',
        line: 2,
        type: 'SING_BOX_BINARY',
        value: 'https://example.invalid/rs/shared.srs',
        policy: 'block',
      },
    ]);
  });

  it('reports unused rule sets and never links them into the chain', () => {
    const result = parseSingBoxConfig({
      outbounds: [{ type: 'direct', tag: 'direct' }],
      route: {
        rule_set: [
          {
            type: 'remote',
            tag: 'idle-set',
            format: 'binary',
            url: 'https://example.invalid/rs/idle.srs',
          },
        ],
        rules: [],
        final: 'direct',
      },
    });
    expect(hasCode(result, 'RULE_SET_UNUSED')).toBe(true);
    expect(result.rules.map((rule) => rule.type)).toEqual(['FINAL']);
  });

  it('splits several values behind one OR condition, preserving order', () => {
    const result = parseSingBoxConfig({
      outbounds: [
        { type: 'direct', tag: 'direct' },
        { type: 'selector', tag: 'Proxy', outbounds: ['direct'] },
      ],
      route: {
        rules: [
          {
            domain_suffix: ['.b.example.invalid', '.a.example.invalid'],
            outbound: 'Proxy',
          },
        ],
        final: 'direct',
      },
    });

    expect(result.rules.slice(0, 2).map((rule) => [rule.line, rule.value])).toEqual([
      [1, '.b.example.invalid'],
      [1, '.a.example.invalid'],
    ]);
    expect(hasCode(result, 'RULE_VALUES_SPLIT')).toBe(true);
  });

  it('keeps route.final as the FINAL rule and validates the reference', () => {
    const missing = parseSingBoxConfig({
      outbounds: [{ type: 'direct', tag: 'direct' }],
      route: { rules: [{ domain: ['a.example.invalid'], outbound: 'direct' }] },
    });
    expect(hasCode(missing, 'ROUTE_FINAL_MISSING')).toBe(true);
    expect(missing.rules.map((rule) => rule.type)).toEqual(['domain']);

    const dangling = parseSingBoxConfig({
      outbounds: [{ type: 'direct', tag: 'direct' }],
      route: { rules: [], final: 'ghost' },
    });
    expect(hasCode(dangling, 'OUTBOUND_MISSING_REFERENCE')).toBe(true);
    expect(dangling.rules).toHaveLength(0);
  });

  it('blocks historical local Geo dependencies', () => {
    const result = parseSingBoxConfig({
      outbounds: [
        { type: 'direct', tag: 'direct' },
        { type: 'selector', tag: 'Proxy', outbounds: ['direct'] },
      ],
      route: {
        geoip: { path: './geoip.db' },
        rules: [{ geosite: ['geolocation-!cn'], outbound: 'Proxy' }],
        final: 'direct',
      },
    });
    expect(hasCode(result, 'ROUTE_GEO_DEPENDENCY_UNSUPPORTED')).toBe(true);
    expect(hasCode(result, 'RULE_GEO_DEPENDENCY_UNSUPPORTED')).toBe(true);
    expect(result.rules.map((rule) => rule.type)).toEqual(['FINAL']);
  });

  it('keeps geo conditions with a legacy-dataset warning when no local data is used', () => {
    const result = parseSingBoxConfig({
      outbounds: [
        { type: 'direct', tag: 'direct' },
        { type: 'selector', tag: 'Proxy', outbounds: ['direct'] },
      ],
      route: {
        rules: [{ geosite: ['geolocation-!cn'], outbound: 'Proxy' }],
        final: 'direct',
      },
    });
    expect(hasCode(result, 'GEOSITE_LEGACY_DATASET')).toBe(true);
    expect(result.rules[0]).toEqual({
      kind: 'local',
      line: 1,
      type: 'geosite',
      value: 'geolocation-!cn',
      policy: 'Proxy',
    });
  });
});
