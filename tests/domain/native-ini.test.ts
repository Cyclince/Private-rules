import { describe, expect, it } from 'vitest';
import {
  NATIVE_INI_CLIENT_SUPPORT,
  isNativeIniClientImplemented,
  parseNativeIni,
  type NativeIniDiagnostic,
  type NativeIniRule,
} from '../../src/domain/templates/importers/native-ini';

/** Builds a synthetic profile from explicit lines so source line numbers stay obvious. */
const lines = (...rows: string[]): string => rows.join('\n');

const blocks = (diagnostics: NativeIniDiagnostic[]): NativeIniDiagnostic[] =>
  diagnostics.filter((diagnostic) => diagnostic.severity === 'block');

const byCode = (diagnostics: NativeIniDiagnostic[], code: string): NativeIniDiagnostic[] =>
  diagnostics.filter((diagnostic) => diagnostic.code === code);

const shape = (rules: NativeIniRule[]): string[] =>
  rules.map((rule) => rule.kind + ':' + rule.type + ':' + rule.policy + '@' + rule.line);

/** Quantumult X sample (mirrors A-batch S04): local A->B->A, two remote bindings, final. */
const QX_PROFILE = lines(
  '[policy]',
  'static = A, B, img-url=https://example.invalid/synth/i.png',
  'url-latency-benchmark = B, A',
  '',
  '[filter_local]',
  'host-suffix, a.example, A',
  'host, b.example, B',
  'host-suffix, a.example, A',
  'geoip, cn, direct',
  'final, A',
  '',
  '[filter_remote]',
  'https://example.invalid/synth/r1.list, tag=r1, force-policy=A, enabled=true',
  'https://example.invalid/synth/r2.list, tag=r2, force-policy=B, enabled=true',
);

/** Loon sample (mirrors A-batch S06): Remote Rule counts, Remote Filter does not, plugin ignored. */
const LOON_PROFILE = lines(
  '[Proxy Group]',
  'A = select, B, direct',
  'B = url-test, url = https://example.invalid/synth/204, interval = 300',
  '',
  '[Remote Rule]',
  'https://example.invalid/synth/r1.list, policy=A, tag=r1, enabled=true',
  'https://example.invalid/synth/r2.list, policy=B, tag=r2, enabled=false',
  '',
  '[Rule]',
  'DOMAIN-SUFFIX,a.example,A',
  'DOMAIN-SUFFIX,b.example,B',
  'DOMAIN-SUFFIX,a.example,A',
  'FINAL,A',
  '',
  '[Remote Filter]',
  'https://example.invalid/synth/f1.list, tag=nodes, enabled=true',
  '',
  '[Plugin]',
  'https://example.invalid/synth/p.plugin, enabled=true',
);

describe('native-ini · Quantumult X', () => {
  it('parses [policy] groups and maps static / url-latency-benchmark to the neutral types', () => {
    const result = parseNativeIni(QX_PROFILE, 'quantumult-x');

    expect(result.groups).toEqual([
      { name: 'A', type: 'select', candidates: ['B'], line: 2 },
      { name: 'B', type: 'url-test', candidates: ['A'], line: 3 },
    ]);
    // img-url is presentation only: reported, never carried into the contract.
    expect(byCode(result.diagnostics, 'GROUP_DISPLAY_ONLY_PARAM')).toHaveLength(1);
    expect(blocks(result.diagnostics)).toHaveLength(0);
  });

  it('keeps local rules in file order across A->B->A and puts FINAL after the remote bindings', () => {
    const result = parseNativeIni(QX_PROFILE, 'quantumult-x');

    expect(shape(result.rules)).toEqual([
      'local:host-suffix:A@6',
      'local:host:B@7',
      'local:host-suffix:A@8',
      'local:geoip:direct@9',
      'remote:REMOTE:A@13',
      'remote:REMOTE:B@14',
      'local:FINAL:A@10',
    ]);

    const local = result.rules.filter((rule) => rule.kind === 'local' && rule.type !== 'FINAL');
    expect(local.map((rule) => rule.value + '|' + rule.policy)).toEqual([
      'a.example|A',
      'b.example|B',
      'a.example|A',
      'cn|direct',
    ]);

    const finalRule = result.rules[result.rules.length - 1];
    expect(finalRule).toMatchObject({ kind: 'local', type: 'FINAL', value: '', policy: 'A' });
    expect(byCode(result.diagnostics, 'FINAL_PLACED_LAST')).toHaveLength(1);
  });

  it('keeps the source line on every rule, for local, remote and FINAL alike', () => {
    const result = parseNativeIni(QX_PROFILE, 'quantumult-x');

    for (const rule of result.rules) {
      expect(Number.isInteger(rule.line)).toBe(true);
      expect(rule.line).toBeGreaterThan(0);
    }
    expect(result.rules.map((rule) => rule.line)).toEqual([6, 7, 8, 9, 13, 14, 10]);
  });

  it('reports counts separately (remote sources vs bindings vs disabled vs blocked)', () => {
    const result = parseNativeIni(QX_PROFILE, 'quantumult-x');

    expect(result.summary).toMatchObject({
      detectedDialect: 'quantumult-x',
      groupCount: 2,
      localRuleCount: 5,
      remoteRuleCount: 2,
      remoteSourceCount: 2,
      disabledRemoteCount: 0,
      blockedRemoteCount: 0,
      hasFinal: true,
    });
    expect(result.summary.ignoredSections).toEqual([]);
  });

  it('keeps two bindings of the same URL apart instead of merging or deduping them', () => {
    const profile = lines(
      '[policy]',
      'static = A, direct',
      'static = B, direct',
      '',
      '[filter_local]',
      'host, c.example, A',
      '',
      '[filter_remote]',
      'https://example.invalid/synth/r1.list, tag=r1, force-policy=A, enabled=true',
      'https://example.invalid/synth/r1.list, tag=r1-b, force-policy=B, enabled=true',
      'https://example.invalid/synth/r2.list, tag=r2, force-policy=A, enabled=false',
    );

    const result = parseNativeIni(profile, 'quantumult-x');

    expect(shape(result.rules)).toEqual(['local:host:A@6', 'remote:REMOTE:A@9', 'remote:REMOTE:B@10']);
    expect(result.summary.remoteRuleCount).toBe(2);
    expect(result.summary.remoteSourceCount).toBe(1);
    expect(result.summary.disabledRemoteCount).toBe(1);

    const duplicate = byCode(result.diagnostics, 'REMOTE_DUPLICATE_URL');
    expect(duplicate).toHaveLength(1);
    expect(duplicate[0].message).toContain('r1-b');
    expect(byCode(result.diagnostics, 'UNDEFINED_POLICY_TARGET')).toHaveLength(0);
  });

  it('drops disabled remote items from the effective chain and from remote source counts', () => {
    const profile = lines(
      '[policy]',
      'static = A, direct',
      '',
      '[filter_local]',
      'host, a.example, A',
      '',
      '[filter_remote]',
      'https://example.invalid/synth/r1.list, tag=r1, force-policy=A, enabled=true',
      'https://example.invalid/synth/r2.list, tag=r2, force-policy=A, enabled=false',
    );

    const result = parseNativeIni(profile, 'quantumult-x');

    expect(result.rules.filter((rule) => rule.kind === 'remote')).toHaveLength(1);
    expect(result.summary.remoteSourceCount).toBe(1);
    expect(result.summary.disabledRemoteCount).toBe(1);
    expect(byCode(result.diagnostics, 'REMOTE_DISABLED')).toHaveLength(1);
    expect(blocks(result.diagnostics)).toHaveLength(0);
  });

  it('blocks a remote item without force-policy instead of guessing a default target', () => {
    const profile = lines(
      '[policy]',
      'static = A, direct',
      '',
      '[filter_remote]',
      'https://example.invalid/synth/r3.list, tag=r3, enabled=true',
      '',
      '[filter_local]',
      'final, A',
    );

    const result = parseNativeIni(profile, 'quantumult-x');

    expect(byCode(result.diagnostics, 'REMOTE_MISSING_POLICY')).toHaveLength(1);
    expect(byCode(result.diagnostics, 'REMOTE_MISSING_POLICY')[0].line).toBe(5);
    expect(result.rules.filter((rule) => rule.kind === 'remote')).toHaveLength(0);
    expect(result.summary.blockedRemoteCount).toBe(1);
  });

  it('blocks a remote item carrying an unknown parameter, without echoing the value', () => {
    const profile = lines(
      '[policy]',
      'static = A, direct',
      '',
      '[filter_remote]',
      'https://example.invalid/synth/r1.list, tag=r1, force-policy=A, enabled=true, mystery=REPLACE_ME_PLACEHOLDER',
      'https://example.invalid/synth/r2.list, stray, force-policy=A, enabled=true',
      '',
      '[filter_local]',
      'final, A',
    );

    const result = parseNativeIni(profile, 'quantumult-x');
    const messages = result.diagnostics.map((diagnostic) => diagnostic.message).join('\n');

    const unknown = byCode(result.diagnostics, 'REMOTE_PARAM_UNKNOWN');
    expect(unknown).toHaveLength(2);
    expect(unknown.every((diagnostic) => diagnostic.severity === 'block')).toBe(true);
    expect(unknown.map((diagnostic) => diagnostic.line)).toEqual([5, 6]);
    expect(result.rules.filter((rule) => rule.kind === 'remote')).toHaveLength(0);
    expect(result.summary.blockedRemoteCount).toBe(2);
    expect(messages).not.toContain('REPLACE_ME_PLACEHOLDER');
  });

  it('blocks a remote item whose policy key belongs to the other dialect', () => {
    const profile = lines(
      '[policy]',
      'static = A, direct',
      '',
      '[filter_remote]',
      'https://example.invalid/synth/r1.list, policy=A, enabled=true',
      '',
      '[filter_local]',
      'final, A',
    );

    const result = parseNativeIni(profile, 'quantumult-x');

    expect(byCode(result.diagnostics, 'REMOTE_POLICY_KEY_DIALECT')).toHaveLength(1);
    expect(result.rules.filter((rule) => rule.kind === 'remote')).toHaveLength(0);
    expect(result.summary.blockedRemoteCount).toBe(1);
  });

  it('blocks an undefined policy target when the profile has no node source section', () => {
    const profile = lines('[policy]', 'static = A, direct', '', '[filter_local]', 'host, c.example, C', 'final, A');

    const result = parseNativeIni(profile, 'quantumult-x');

    const undefinedTargets = byCode(result.diagnostics, 'UNDEFINED_POLICY_TARGET');
    expect(undefinedTargets).toHaveLength(1);
    expect(undefinedTargets[0].severity).toBe('block');
    expect(undefinedTargets[0].line).toBe(5);
    expect(undefinedTargets[0].message).not.toContain('目标「C」');
  });

  it('downgrades an unresolved target to a warning when node sections exist, without echoing them', () => {
    const profile = lines(
      '[policy]',
      'static = A, direct',
      '',
      '[server_local]',
      'shadowsocks=203.0.113.10:8388, method=aes-128-gcm, password=REPLACE_ME_PLACEHOLDER',
      '',
      '[filter_local]',
      'host, c.example, C',
      'final, A',
    );

    const result = parseNativeIni(profile, 'quantumult-x');
    const serialized = JSON.stringify(result);

    expect(byCode(result.diagnostics, 'UNDEFINED_POLICY_TARGET')).toHaveLength(0);
    expect(byCode(result.diagnostics, 'UNRESOLVED_POLICY_TARGET')).toHaveLength(1);
    expect(byCode(result.diagnostics, 'NODE_SECTION_SKIPPED')).toHaveLength(1);
    expect(serialized).not.toContain('203.0.113.10');
    expect(serialized).not.toContain('REPLACE_ME_PLACEHOLDER');
    expect(result.summary.ignoredSections).toEqual([{ name: 'server_local', line: 4, entries: 1 }]);
  });

  it('reads no-resolve, tag and update-interval into the rule contract', () => {
    const profile = lines(
      '[policy]',
      'static = A, direct',
      '',
      '[filter_local]',
      'ip-cidr, 10.0.0.0/8, direct, no-resolve',
      '',
      '[filter_remote]',
      'https://example.invalid/synth/r1.list, tag=r1, force-policy=A, enabled=true, update-interval=86400',
      'https://example.invalid/synth/r2.list, tag=r2, force-policy=A, enabled=true, update-interval=1',
    );

    const result = parseNativeIni(profile, 'quantumult-x');
    const local = result.rules[0];
    const remotes = result.rules.filter((rule) => rule.kind === 'remote');

    expect(local).toMatchObject({ type: 'ip-cidr', value: '10.0.0.0/8', policy: 'direct' });
    expect(local.noResolve).toBe(true);
    expect(remotes[0]).toMatchObject({
      value: 'https://example.invalid/synth/r1.list',
      intervalSec: 86400,
      tag: 'r1',
      line: 8,
    });
    expect(remotes[1].intervalSec).toBeUndefined();
    expect(byCode(result.diagnostics, 'REMOTE_INTERVAL_INVALID')).toHaveLength(1);
  });

  it('blocks remote URLs that would need reduction instead of rewriting them into an equivalent', () => {
    const profile = lines(
      '[policy]',
      'static = A, direct',
      '',
      '[filter_local]',
      'final, A',
      '',
      '[filter_remote]',
      'https://node:REPLACE_ME_PLACEHOLDER@example.invalid/synth/r1.list, tag=r1, force-policy=A, enabled=true',
      'https://example.invalid/synth/r2.list?token=REPLACE_ME_TOKEN, tag=r2, force-policy=A, enabled=true',
      'https://example.invalid/synth/r3.list#frag, tag=r3, force-policy=A, enabled=true',
    );

    const result = parseNativeIni(profile, 'quantumult-x');
    const messages = result.diagnostics.map((diagnostic) => diagnostic.message).join('\n');

    expect(byCode(result.diagnostics, 'REMOTE_URL_CREDENTIALS')).toHaveLength(1);
    expect(byCode(result.diagnostics, 'REMOTE_URL_QUERY_REDUCED')).toHaveLength(2);
    expect(result.rules.filter((rule) => rule.kind === 'remote')).toHaveLength(0);
    expect(result.summary.blockedRemoteCount).toBe(3);
    expect(result.summary.remoteSourceCount).toBe(0);
    expect(messages).not.toContain('REPLACE_ME');
    expect(messages).not.toContain('example.invalid');
    expect(messages).not.toContain('node:');
  });

  it('maps group filter and health-check parameters instead of dropping them', () => {
    const profile = lines(
      '[policy]',
      'url-latency-benchmark = P, B, server-tag-regex = ^HK, check-interval = 300, tolerance = 100, img-url = https://example.invalid/synth/p.png',
      'static = S, B',
      '',
      '[filter_local]',
      'final, P',
    );

    const result = parseNativeIni(profile, 'quantumult-x');

    expect(result.groups).toEqual([
      {
        name: 'P',
        type: 'url-test',
        candidates: ['B'],
        line: 2,
        filter: '^HK',
        test: { intervalSec: 300, toleranceMs: 100 },
      },
      { name: 'S', type: 'select', candidates: ['B'], line: 3 },
    ]);
    expect(byCode(result.diagnostics, 'GROUP_DISPLAY_ONLY_PARAM')).toHaveLength(1);
    expect(byCode(result.diagnostics, 'GROUP_PARAM_UNSUPPORTED')).toHaveLength(0);
    expect(blocks(result.diagnostics)).toHaveLength(0);
  });

  it('blocks a documented group parameter it cannot express instead of silently dropping it', () => {
    const profile = lines('[policy]', 'url-latency-benchmark = P, B, max-size = 10', '', '[filter_local]', 'final, P');

    const result = parseNativeIni(profile, 'quantumult-x');

    const unsupported = byCode(result.diagnostics, 'GROUP_PARAM_UNSUPPORTED');
    expect(unsupported).toHaveLength(1);
    expect(unsupported[0].severity).toBe('block');
    expect(unsupported[0].line).toBe(2);
    expect(unsupported[0].message).toContain('max-size');
  });

  it('blocks a group parameter value that is out of range', () => {
    const profile = lines(
      '[policy]',
      'url-latency-benchmark = P, B, check-interval = 0',
      '',
      '[filter_local]',
      'final, P',
    );

    const result = parseNativeIni(profile, 'quantumult-x');

    expect(byCode(result.diagnostics, 'GROUP_PARAM_INVALID')).toHaveLength(1);
    expect(byCode(result.diagnostics, 'GROUP_PARAM_INVALID')[0].severity).toBe('block');
    expect(result.groups[0].test).toBeUndefined();
  });

  it('warns about an unrecognized group parameter instead of blocking silently', () => {
    const profile = lines('[policy]', 'static = A, B, mystery = 1', '', '[filter_local]', 'final, A');

    const result = parseNativeIni(profile, 'quantumult-x');

    const unknown = byCode(result.diagnostics, 'GROUP_PARAM_UNKNOWN');
    expect(unknown).toHaveLength(1);
    expect(unknown[0].severity).toBe('warning');
    expect(unknown[0].message).toContain('mystery');
    expect(blocks(result.diagnostics)).toHaveLength(0);
  });

  it('keeps unknown matcher types with a warning but blocks condition-tree routing actions', () => {
    const profile = lines(
      '[policy]',
      'static = A, direct',
      '',
      '[filter_local]',
      'custom-matcher, a.example, A',
      'and, ((host, a.example)), A',
    );

    const result = parseNativeIni(profile, 'quantumult-x');

    expect(byCode(result.diagnostics, 'UNKNOWN_RULE_TYPE')).toHaveLength(1);
    expect(byCode(result.diagnostics, 'UNSUPPORTED_ROUTING_ACTION')).toHaveLength(1);
    expect(result.rules.map((rule) => rule.type)).toEqual(['custom-matcher', 'and']);
  });

  it('blocks rules that sit after FINAL because the client would never execute them', () => {
    const profile = lines('[policy]', 'static = A, direct', '', '[filter_local]', 'final, A', 'host, a.example, A');

    const result = parseNativeIni(profile, 'quantumult-x');

    const dead = byCode(result.diagnostics, 'RULE_AFTER_FINAL');
    expect(dead).toHaveLength(1);
    expect(dead[0].severity).toBe('block');
    expect(dead[0].line).toBe(6);
    expect(result.rules).toHaveLength(1);
    expect(result.rules[0].type).toBe('FINAL');
  });

  it('blocks a FINAL declared inside [filter_remote]', () => {
    const profile = lines('[policy]', 'static = A, direct', '', '[filter_remote]', 'final, A');

    const result = parseNativeIni(profile, 'quantumult-x');

    expect(byCode(result.diagnostics, 'FINAL_IN_REMOTE_SECTION')).toHaveLength(1);
    expect(result.rules).toHaveLength(0);
  });

  it('merges a repeated section and flags it', () => {
    const profile = lines(
      '[policy]',
      'static = A, direct',
      '',
      '[filter_local]',
      'host, a.example, A',
      '',
      '[filter_local]',
      'host, b.example, A',
    );

    const result = parseNativeIni(profile, 'quantumult-x');

    expect(byCode(result.diagnostics, 'SECTION_DUPLICATE')).toHaveLength(1);
    expect(result.rules.map((rule) => rule.line)).toEqual([5, 8]);
    expect(result.summary.localRuleCount).toBe(2);
    expect(byCode(result.diagnostics, 'NO_RULES')).toHaveLength(0);
  });

  it('blocks rule-bearing sections it cannot interpret', () => {
    const profile = lines(
      '[policy]',
      'static = A, direct',
      '',
      '[filter_local]',
      'host, a.example, A',
      '',
      '[Rule Set]',
      'https://example.invalid/synth/rs.list, policy=A',
    );

    const result = parseNativeIni(profile, 'quantumult-x');

    const unknown = byCode(result.diagnostics, 'UNKNOWN_ROUTING_SECTION');
    expect(unknown).toHaveLength(1);
    expect(unknown[0].severity).toBe('block');
    expect(unknown[0].line).toBe(7);
    expect(result.summary.ignoredSections).toEqual([{ name: 'Rule Set', line: 7, entries: 1 }]);
  });

  it('blocks when no recognizable section exists and never echoes node bodies', () => {
    const profile = lines(
      '[server_local]',
      'shadowsocks=203.0.113.10:8388, method=aes-128-gcm, password=REPLACE_ME_PLACEHOLDER',
    );

    const result = parseNativeIni(profile, 'quantumult-x');

    expect(byCode(result.diagnostics, 'NO_RECOGNIZED_SECTION')).toHaveLength(1);
    expect(result.summary.detectedDialect).toBe('unknown');
    expect(result.groups).toHaveLength(0);
    expect(result.rules).toHaveLength(0);
    expect(JSON.stringify(result)).not.toContain('203.0.113.10');
    expect(JSON.stringify(result)).not.toContain('REPLACE_ME_PLACEHOLDER');
  });

  it('blocks oversized input without returning partial results', () => {
    const result = parseNativeIni('a'.repeat(4_000_001), 'quantumult-x');

    expect(byCode(result.diagnostics, 'INPUT_TOO_LARGE')).toHaveLength(1);
    expect(blocks(result.diagnostics)).toHaveLength(1);
    expect(result.groups).toHaveLength(0);
    expect(result.rules).toHaveLength(0);
  });
});

describe('native-ini · Loon', () => {
  it('reads [Proxy Group] as name = type, members and maps url / interval into the group test', () => {
    const result = parseNativeIni(LOON_PROFILE, 'loon');

    expect(result.groups).toEqual([
      { name: 'A', type: 'select', candidates: ['B', 'direct'], line: 2 },
      {
        name: 'B',
        type: 'url-test',
        candidates: [],
        line: 3,
        test: { url: 'https://example.invalid/synth/204', intervalSec: 300 },
      },
    ]);
    expect(byCode(result.diagnostics, 'GROUP_NO_CANDIDATES')).toHaveLength(1);
    expect(byCode(result.diagnostics, 'GROUP_PARAM_UNSUPPORTED')).toHaveLength(0);
  });

  it('counts [Remote Rule] as routing, [Remote Filter] as node filtering and [Plugin] as not executed', () => {
    const result = parseNativeIni(LOON_PROFILE, 'loon');

    expect(shape(result.rules)).toEqual([
      'local:DOMAIN-SUFFIX:A@10',
      'local:DOMAIN-SUFFIX:B@11',
      'local:DOMAIN-SUFFIX:A@12',
      'remote:REMOTE:A@6',
      'local:FINAL:A@13',
    ]);
    expect(result.summary).toMatchObject({
      detectedDialect: 'loon',
      groupCount: 2,
      localRuleCount: 4,
      remoteRuleCount: 1,
      remoteSourceCount: 1,
      disabledRemoteCount: 1,
      blockedRemoteCount: 0,
      hasFinal: true,
    });
    expect(byCode(result.diagnostics, 'REMOTE_FILTER_NOT_ROUTING')).toHaveLength(1);
    expect(byCode(result.diagnostics, 'PLUGIN_NOT_EXECUTED')[0].severity).toBe('warning');
    expect(byCode(result.diagnostics, 'REMOTE_DISABLED')).toHaveLength(1);
    expect(blocks(result.diagnostics)).toHaveLength(0);
    expect(result.summary.ignoredSections.map((section) => section.name)).toEqual(['Remote Filter', 'Plugin']);
  });

  it('blocks a remote item that uses the other dialect policy key', () => {
    const profile = lines(
      '[Proxy Group]',
      'A = select, direct',
      '',
      '[Remote Rule]',
      'https://example.invalid/synth/r1.list, force-policy=A, enabled=true',
    );

    const result = parseNativeIni(profile, 'loon');

    expect(byCode(result.diagnostics, 'REMOTE_POLICY_KEY_DIALECT')).toHaveLength(1);
    expect(result.rules.filter((rule) => rule.kind === 'remote')).toHaveLength(0);
    expect(result.summary.blockedRemoteCount).toBe(1);
  });

  it('keeps Loon tolerance and blocks Loon timeout as unexpressible', () => {
    const profile = lines(
      '[Proxy Group]',
      'S = url-test, url = https://example.invalid/synth/204, interval = 600, tolerance = 100',
      'T = url-test, url = https://example.invalid/synth/204, timeout = 5',
      '',
      '[Rule]',
      'FINAL,S',
    );

    const result = parseNativeIni(profile, 'loon');

    expect(result.groups[0]).toMatchObject({
      name: 'S',
      test: { url: 'https://example.invalid/synth/204', intervalSec: 600, toleranceMs: 100 },
    });
    const unsupported = byCode(result.diagnostics, 'GROUP_PARAM_UNSUPPORTED');
    expect(unsupported).toHaveLength(1);
    expect(unsupported[0].severity).toBe('block');
    expect(unsupported[0].message).toContain('timeout');
    expect(result.groups[1].test).toMatchObject({ url: 'https://example.invalid/synth/204' });
  });

  it('blocks a group test URL that carries a query string instead of trimming it', () => {
    const profile = lines(
      '[Proxy Group]',
      'S = url-test, url = https://example.invalid/synth/204?token=REPLACE_ME_TOKEN, interval = 600',
      '',
      '[Rule]',
      'FINAL,S',
    );

    const result = parseNativeIni(profile, 'loon');
    const messages = result.diagnostics.map((diagnostic) => diagnostic.message).join('\n');

    expect(byCode(result.diagnostics, 'GROUP_TEST_URL_UNSAFE')).toHaveLength(1);
    expect(result.groups[0].test).toEqual({ intervalSec: 600 });
    expect(messages).not.toContain('REPLACE_ME_TOKEN');
  });
});

describe('native-ini · dialect isolation and client coverage', () => {
  it('blocks a Quantumult X file handed to the Loon parser', () => {
    const result = parseNativeIni(QX_PROFILE, 'loon');

    expect(byCode(result.diagnostics, 'DIALECT_MISMATCH')).toHaveLength(1);
    expect(result.summary.detectedDialect).toBe('unknown');
    expect(result.groups).toHaveLength(0);
    expect(result.rules).toHaveLength(0);
    expect(result.summary.ignoredSections.map((section) => section.name)).toEqual([
      'policy',
      'filter_local',
      'filter_remote',
    ]);
  });

  it('blocks a Loon file handed to the Quantumult X parser', () => {
    const result = parseNativeIni(LOON_PROFILE, 'quantumult-x');

    expect(byCode(result.diagnostics, 'DIALECT_MISMATCH')).toHaveLength(1);
    expect(result.groups).toHaveLength(0);
    expect(result.rules).toHaveLength(0);
  });

  it('exposes an explicit C/D boundary for Surge and Shadowrocket', () => {
    expect(NATIVE_INI_CLIENT_SUPPORT).toEqual({
      'quantumult-x': 'implemented',
      loon: 'implemented',
      surge: 'implemented',
      shadowrocket: 'implemented',
    });
    expect(isNativeIniClientImplemented('loon')).toBe(true);
    expect(isNativeIniClientImplemented('surge')).toBe(true);

    for (const client of ['surge', 'shadowrocket'] as const) {
      const result = parseNativeIni(QX_PROFILE, client);
      expect(byCode(result.diagnostics, 'DIALECT_MISMATCH')).toHaveLength(1);
      expect(blocks(result.diagnostics)).toHaveLength(1);
      expect(result.groups).toHaveLength(0);
      expect(result.rules).toHaveLength(0);
    }
  });
});
