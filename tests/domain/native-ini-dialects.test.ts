import { describe, expect, it } from 'vitest';
import { parseNativeIni } from '../../src/domain/templates/importers/native-ini';
import { importNativeRouting } from '../../src/domain/templates/importers/native-routing';
import { compileTemplate } from '../../src/domain/templates/compilers';

const HEADER = '[Proxy Group]\nA=select,DIRECT\nB=select,REJECT\n[Rule]\n';

describe('native INI interleaved rule dialects', () => {
  it.each(['surge', 'shadowrocket'] as const)('preserves interleaved rules in %s', (client) => {
    const result = parseNativeIni(
      `${HEADER}DOMAIN,a.example,A\nRULE-SET,https://rules.example/b.list,B\nDOMAIN,c.example,A\nFINAL,DIRECT`,
      client,
    );
    expect(result.rules.map(({ type, policy }) => [type, policy])).toEqual([
      ['DOMAIN', 'A'],
      ['RULE-SET', 'B'],
      ['DOMAIN', 'A'],
      ['FINAL', 'DIRECT'],
    ]);
    expect(result.diagnostics.filter(({ severity }) => severity === 'block')).toEqual([]);
  });

  it('preserves DOMAIN-SET on its native client and blocks unsupported transfer', () => {
    const text = `${HEADER}DOMAIN-SET,https://rules.example/domains.list,A\nFINAL,DIRECT`;
    const parsed = parseNativeIni(text, 'surge');
    expect(parsed.rules[0].type).toBe('DOMAIN-SET');
    const mapped = importNativeRouting('surge-conf', text);
    expect(mapped.report.items.filter(({ severity }) => severity === 'block')).toEqual([]);
    const input = { body: { ...mapped.body, embeddedCards: mapped.cards }, cards: new Map(), templateName: 'Native' };
    expect(compileTemplate('surge', input).content).toContain('DOMAIN-SET,https://rules.example/domains.list,A');
    expect(compileTemplate('mihomo', input).report.items).toContainEqual(
      expect.objectContaining({ code: 'NATIVE_CLIENT_SEMANTICS', severity: 'error' }),
    );
  });

  it('keeps named sets in their exact reference position and rejects the same Surge-only syntax in Shadowrocket', () => {
    const text = `${HEADER}DOMAIN,a.example,A\nRULE-SET,Inline,B\nDOMAIN,c.example,A\nFINAL,DIRECT\n[Ruleset Inline]\nDOMAIN,b.example`;
    const result = parseNativeIni(text, 'surge');
    expect(result.rules.map(({ value, policy }) => [value, policy])).toEqual([
      ['a.example', 'A'],
      ['b.example', 'B'],
      ['c.example', 'A'],
      ['', 'DIRECT'],
    ]);
    expect(parseNativeIni(text, 'shadowrocket').diagnostics.some(({ code }) => code === 'DIALECT_MISMATCH')).toBe(true);
  });

  it.each(['shadowrocket'] as const)('does not turn smart groups into select in %s', (client) => {
    const result = parseNativeIni('[Proxy Group]\nA=smart,DIRECT\n[Rule]\nFINAL,A', client);
    expect(result.groups).toEqual([]);
    expect(result.diagnostics.some(({ code }) => code === 'GROUP_TYPE_BLOCKED')).toBe(true);
  });

  it('retains Quantumult X native alive-checking without weakening other unknown options', () => {
    const text = '[policy]\nurl-latency-benchmark=A,DIRECT,alive-checking=false\n[filter_local]\nFINAL,A';
    const mapped = importNativeRouting('quantumult-x-conf', text);
    expect(mapped.cards.find(({ name }) => name === 'A')?.group.test?.quanxAliveChecking).toBe(false);
    expect(mapped.report.items.filter(({ severity }) => severity === 'block')).toEqual([]);
  });
});
