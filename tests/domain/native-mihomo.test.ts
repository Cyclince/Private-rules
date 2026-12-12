import { describe, expect, it } from 'vitest';
import { importNativeMihomo } from '../../src/domain/templates/importers/native-mihomo';

const rules = 'rules:\n  - GEOSITE,cn,DIRECT\n  - MATCH,DIRECT';

describe('strict native mihomo routing import', () => {
  it('does not inherit node credentials, management secrets, DNS parameters or raw client patches', () => {
    const source = `proxies:\n  - name: Node\n    type: ss\n    server: node.example\n    password: PRIVATE_TEST_VALUE\nauthentication: [user:PRIVATE_TEST_VALUE]\nsecret: PRIVATE_TEST_VALUE\ndns:\n  enable: true\n  nameserver: [https://dns.example/query?token=PRIVATE_TEST_VALUE]\n${rules}`;
    const result = importNativeMihomo(source);
    expect(JSON.stringify(result)).not.toContain('PRIVATE_TEST_VALUE');
    expect(result.body.clientPatches).toBeUndefined();
    expect(result.body.dns).toEqual({ mode: 'custom' });
    expect(result.body.ruleOutput?.profiles.mihomo).toBe('native-geo');
  });
  it('blocks missing or templated route policies', () => {
    const result = importNativeMihomo('rules:\n  - DOMAIN,a.example,Missing\n  - MATCH,DIRECT');
    expect(
      result.report.items.some(({ code, severity }) => code === 'NATIVE_RULE_POLICY' && severity === 'block'),
    ).toBe(true);
  });
  it('does not manufacture an explicit fallback', () => {
    const result = importNativeMihomo('rules:\n  - DOMAIN,a.example,DIRECT');
    expect(result.report.items.some(({ code }) => code === 'NATIVE_MISSING_FINAL')).toBe(true);
  });
});
