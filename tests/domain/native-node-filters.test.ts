import { describe, expect, it } from 'vitest';
import { isSafeNativeNodeFilter } from '../../src/domain/templates/importers/native-node-dependencies';
import { importNativeRouting } from '../../src/domain/templates/importers/native-routing';

describe('native node filter complexity', () => {
  it.each(['(a+)+$', '(a|aa)+$', '(.*)*$', String.raw`(a)\1+`, '('.repeat(17) + 'a' + ')'.repeat(17)])(
    'rejects unsafe pattern %s without running it',
    (pattern) => {
      expect(isSafeNativeNodeFilter(pattern)).toBe(false);
    },
  );
  it.each(['(?i)^(?!.*(?:expired|traffic)).*(?:US|USA)(?:[0-9]+)?$', '^Hong Kong.*$', '^(?:HK|US)$'])(
    'retains bounded client filters %s',
    (pattern) => {
      expect(isSafeNativeNodeFilter(pattern)).toBe(true);
    },
  );
  it('blocks importing an unsafe node filter', () => {
    const result = importNativeRouting(
      'quantumult-x-conf',
      '[policy]\nstatic=A,server-tag-regex=(a+)+$\n[filter_local]\nFINAL,A',
    );
    expect(
      result.report.items.some(({ code, severity }) => code === 'NATIVE_REGEX_COMPLEXITY' && severity === 'block'),
    ).toBe(true);
  });
});
