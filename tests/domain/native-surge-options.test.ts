import { describe, expect, it } from 'vitest';
import {
  parseNativeIni,
  type NativeIniClient,
  type NativeIniDiagnostic,
} from '../../src/domain/templates/importers/native-ini';

/** Builds a synthetic profile from explicit lines so source line numbers stay obvious. */
const lines = (...rows: string[]): string => rows.join('\n');

const blocks = (diagnostics: NativeIniDiagnostic[]): NativeIniDiagnostic[] =>
  diagnostics.filter((diagnostic) => diagnostic.severity === 'block');

const byCode = (diagnostics: NativeIniDiagnostic[], code: string): NativeIniDiagnostic[] =>
  diagnostics.filter((diagnostic) => diagnostic.code === code);

const remoteRules = (result: ReturnType<typeof parseNativeIni>) =>
  result.rules.filter((rule) => rule.kind === 'remote');

/** Dialects that must never gain Surge smart semantics. */
const NON_SURGE_CLIENTS: NativeIniClient[] = ['quantumult-x', 'loon', 'shadowrocket'];

describe('native-ini · Surge smart', () => {
  it('keeps smart as a url-test structure flagged with surgeSmart', () => {
    const result = parseNativeIni(
      lines(
        '[Proxy Group]',
        'Out = smart, include-all-proxies = true',
        '',
        '[Rule]',
        'DOMAIN-SUFFIX,a.example,Out',
        'FINAL,direct',
      ),
      'surge',
    );

    // Structure stays url-test: the runtime quality steering rides on the flag, not on the type.
    expect(result.groups).toEqual([
      { name: 'Out', type: 'url-test', candidates: [], line: 2, usesNodes: true, surgeSmart: true },
    ]);
    expect(byCode(result.diagnostics, 'GROUP_NODE_SOURCE_UNBOUND')).toHaveLength(1);
    expect(blocks(result.diagnostics)).toHaveLength(0);
  });

  it.each(NON_SURGE_CLIENTS)('does not extend smart support to %s', (client) => {
    // Quantumult X writes groups type-first, so the Surge spelling has to sit in the type slot.
    const profile =
      client === 'quantumult-x'
        ? lines('[policy]', 'smart = Out, direct', '', '[filter_local]', 'host, a.example, direct', 'final, direct')
        : lines('[Proxy Group]', 'Out = smart, direct', '', '[Rule]', 'DOMAIN-SUFFIX,a.example,direct', 'FINAL,direct');

    const result = parseNativeIni(profile, client);

    expect(result.groups).toEqual([]);
    expect(JSON.stringify(result.groups)).not.toContain('surgeSmart');
    // Surge-only spelling: Quantumult X / Loon still skip it, Shadowrocket still blocks it.
    const rejection = client === 'shadowrocket' ? 'GROUP_TYPE_BLOCKED' : 'GROUP_UNSUPPORTED_TYPE';
    expect(byCode(result.diagnostics, rejection)).toHaveLength(1);
  });

  it('carries smart, includedGroups and usesNodes on one group without mixing them', () => {
    const result = parseNativeIni(
      lines(
        '[Proxy Group]',
        'Asia = select, direct',
        'All = smart, include-other-group = Asia, policy-path = https://example.invalid/sub',
        '',
        '[Rule]',
        'DOMAIN-SUFFIX,a.example,All',
        'FINAL,direct',
      ),
      'surge',
    );

    // One group can carry all three Surge-only markers; the source values themselves are gone.
    expect(result.groups[1]).toEqual({
      name: 'All',
      type: 'url-test',
      candidates: [],
      line: 3,
      includedGroups: ['Asia'],
      usesNodes: true,
      surgeSmart: true,
    });
    expect(byCode(result.diagnostics, 'GROUP_INCLUDED_GROUPS')).toHaveLength(1);
    expect(byCode(result.diagnostics, 'GROUP_NODE_SOURCE_UNBOUND')).toHaveLength(1);
    expect(result.diagnostics.map((entry) => entry.message).join('\n')).not.toContain('example.invalid');
  });
});

describe('native-ini · Surge group sources', () => {
  it('splits include-other-group into group references instead of explicit members', () => {
    const result = parseNativeIni(
      lines(
        '[Proxy Group]',
        'Asia = select, direct',
        'Sub = select, direct',
        'Pick = select, include-other-group = "Asia;Sub"',
        '',
        '[Rule]',
        'DOMAIN-SUFFIX,a.example,Pick',
        'FINAL,direct',
      ),
      'surge',
    );

    expect(result.groups).toEqual([
      { name: 'Asia', type: 'select', candidates: ['direct'], line: 2 },
      { name: 'Sub', type: 'select', candidates: ['direct'], line: 3 },
      {
        name: 'Pick',
        type: 'select',
        candidates: [],
        line: 4,
        includedGroups: ['Asia', 'Sub'],
      },
    ]);
    expect(byCode(result.diagnostics, 'GROUP_INCLUDED_GROUPS')).toHaveLength(1);
    expect(blocks(result.diagnostics)).toHaveLength(0);
  });

  it('keeps a single include-other-group name as a group reference', () => {
    const result = parseNativeIni(
      lines(
        '[Proxy Group]',
        'Asia = select, direct',
        'Solo = select, include-other-group = Asia',
        '',
        '[Rule]',
        'FINAL,direct',
      ),
      'surge',
    );

    expect(result.groups[1]).toEqual({
      name: 'Solo',
      type: 'select',
      candidates: [],
      line: 3,
      includedGroups: ['Asia'],
    });
  });

  it('keeps only an unbound marker for policy-path and never echoes the source', () => {
    const result = parseNativeIni(
      lines(
        '[Proxy Group]',
        'Out = smart, policy-path = https://secret.invalid/sub?token=abc, update-interval = 3600',
        '',
        '[Rule]',
        'DOMAIN-SUFFIX,a.example,Out',
        'FINAL,direct',
      ),
      'surge',
    );

    expect(result.groups).toEqual([
      { name: 'Out', type: 'url-test', candidates: [], line: 2, usesNodes: true, surgeSmart: true },
    ]);
    expect(JSON.stringify(result.groups)).not.toContain('secret.invalid');
    expect(result.diagnostics.some((entry) => entry.message.includes('secret.invalid'))).toBe(false);
    expect(byCode(result.diagnostics, 'GROUP_NODE_SOURCE_UNBOUND')).toHaveLength(1);
    // The subscription cycle is not inherited: it is re-decided by the user's own binding.
    expect(byCode(result.diagnostics, 'GROUP_SUBSCRIPTION_INTERVAL_REBIND')).toHaveLength(1);
    expect(blocks(result.diagnostics)).toHaveLength(0);
  });

  it('blocks duplicate and malformed source parameters', () => {
    const duplicate = parseNativeIni(
      lines(
        '[Proxy Group]',
        'Asia = select, direct',
        'Pick = select, direct, include-other-group = Asia, include-other-group = Asia',
        '',
        '[Rule]',
        'FINAL,direct',
      ),
      'surge',
    );
    expect(byCode(duplicate.diagnostics, 'GROUP_PARAM_DUPLICATE')).toHaveLength(1);
    expect(duplicate.groups[1]).toEqual({
      name: 'Pick',
      type: 'select',
      candidates: ['direct'],
      line: 3,
      includedGroups: ['Asia'],
    });

    const empty = parseNativeIni(
      lines(
        '[Proxy Group]',
        'Asia = select, direct',
        'Sub = select, direct',
        'Pick = select, direct, include-other-group = "Asia;;Sub"',
        '',
        '[Rule]',
        'FINAL,direct',
      ),
      'surge',
    );
    expect(byCode(empty.diagnostics, 'GROUP_PARAM_INVALID')).toHaveLength(1);
    expect(empty.groups[2]).toEqual({
      name: 'Pick',
      type: 'select',
      candidates: ['direct'],
      line: 4,
    });
  });

  it('blocks a group whose include-other-group points at a group the file never defines', () => {
    const result = parseNativeIni(
      lines(
        '[Proxy Group]',
        'Pick = select, direct, include-other-group = Ghost',
        '',
        '[Rule]',
        'DOMAIN-SUFFIX,a.example,Pick',
        'FINAL,direct',
      ),
      'surge',
    );

    expect(result.groups).toEqual([]);
    expect(byCode(result.diagnostics, 'GROUP_INCLUDE_UNDEFINED')).toHaveLength(1);
    // The blocked group no longer resolves as a rule target either.
    expect(byCode(result.diagnostics, 'UNDEFINED_POLICY_TARGET')).toHaveLength(1);
  });
});

describe('native-ini · Surge remote set cycle', () => {
  it('keeps a known update-interval on the remote rule contract', () => {
    const result = parseNativeIni(
      lines(
        '[Proxy Group]',
        'Out = select, direct',
        '',
        '[Rule]',
        'RULE-SET,https://example.invalid/synth/rules.list,Out,update-interval=86400',
        'DOMAIN-SET,https://example.invalid/synth/domains.list,Out,update-interval=60',
        'FINAL,Out',
      ),
      'surge',
    );

    expect(remoteRules(result)).toEqual([
      {
        kind: 'remote',
        line: 5,
        type: 'RULE-SET',
        value: 'https://example.invalid/synth/rules.list',
        policy: 'Out',
        intervalSec: 86_400,
      },
      {
        kind: 'remote',
        line: 6,
        type: 'DOMAIN-SET',
        value: 'https://example.invalid/synth/domains.list',
        policy: 'Out',
        intervalSec: 60,
      },
    ]);
    expect(blocks(result.diagnostics)).toHaveLength(0);
  });

  it.each([
    'RULE-SET,https://example.invalid/synth/rules.list,Out,update-interval=30',
    'RULE-SET,https://example.invalid/synth/rules.list,Out,update-interval=604801',
    'RULE-SET,https://example.invalid/synth/rules.list,Out,update-interval=86.4',
    'RULE-SET,https://example.invalid/synth/rules.list,Out,update-interval=',
    'RULE-SET,https://example.invalid/synth/rules.list,Out,update-interval=86400,update-interval=86400',
  ])('blocks the invalid cycle in %s', (reference: string) => {
    const result = parseNativeIni(
      lines('[Proxy Group]', 'Out = select, direct', '', '[Rule]', reference, 'FINAL,Out'),
      'surge',
    );

    expect(remoteRules(result)).toEqual([]);
    expect(byCode(result.diagnostics, 'SET_REFERENCE_INTERVAL_INVALID')).toHaveLength(1);
  });

  it('still blocks an extra option next to a valid cycle', () => {
    const result = parseNativeIni(
      lines(
        '[Proxy Group]',
        'Out = select, direct',
        '',
        '[Rule]',
        'RULE-SET,https://example.invalid/synth/rules.list,Out,update-interval=86400,no-resolve',
        'FINAL,Out',
      ),
      'surge',
    );

    expect(remoteRules(result)).toEqual([]);
    expect(byCode(result.diagnostics, 'SET_REFERENCE_EXTRA_TOKEN')).toHaveLength(1);
  });

  it('blocks a cycle on an inline named set, which has no refresh schedule', () => {
    const result = parseNativeIni(
      lines(
        '[Proxy Group]',
        'Out = select, direct',
        '',
        '[Rule]',
        'RULE-SET,Local Set,Out,update-interval=86400',
        'FINAL,Out',
      ),
      'surge',
    );

    expect(remoteRules(result)).toEqual([]);
    expect(byCode(result.diagnostics, 'SET_REFERENCE_INTERVAL_LOCAL')).toHaveLength(1);
  });
});
