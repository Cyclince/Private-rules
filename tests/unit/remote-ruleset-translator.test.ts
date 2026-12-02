import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { TemplateClientId } from '../../src/shared/clients';
import {
  MAX_REMOTE_RULESET_CONTENT_BYTES,
  MAX_REMOTE_RULESET_CONTENT_LENGTH,
  translateRemoteRulesetContent,
  type TranslateRemoteRulesetInput,
  type TranslateRemoteRulesetResult,
} from '../../src/domain/formatters/remote-ruleset-translator';

const ALL_CLIENTS: TemplateClientId[] = [
  'mihomo',
  'stash',
  'sing-box',
  'surge',
  'loon',
  'shadowrocket',
  'quantumult-x',
];

type TranslateInput = TranslateRemoteRulesetInput;

function translate(input: TranslateInput): TranslateRemoteRulesetResult {
  return translateRemoteRulesetContent(input);
}

function payloadOf(content: string): string[] {
  const parsed = parseYaml(content) as { payload?: unknown };
  expect(Array.isArray(parsed.payload)).toBe(true);
  return parsed.payload as string[];
}

function textLines(content: string): string[] {
  return content.trimEnd().split('\n');
}

function singboxOf(content: string): { version: number; rules: Array<Record<string, unknown>> } {
  return JSON.parse(content) as { version: number; rules: Array<Record<string, unknown>> };
}

function codes(result: TranslateRemoteRulesetResult): string[] {
  return result.diagnostics.map((diagnostic) => diagnostic.code);
}

function matchesClassicalRule(line: string, domain: string): boolean {
  const comma = line.indexOf(',');
  const type = line.slice(0, comma).toUpperCase();
  const value = line.slice(comma + 1);
  const normalized = domain.toLowerCase();
  switch (type) {
    case 'DOMAIN':
      return normalized === value.toLowerCase();
    case 'DOMAIN-SUFFIX':
      return normalized === value.toLowerCase() || normalized.endsWith(`.${value.toLowerCase()}`);
    case 'DOMAIN-REGEX':
      return new RegExp(value, 'i').test(normalized);
    default:
      throw new Error(`match helper does not handle ${type}`);
  }
}

function matchesSingboxRule(rule: Record<string, unknown>, domain: string): boolean {
  const normalized = domain.toLowerCase();
  if (Array.isArray(rule.domain)) {
    return rule.domain.some((value) => normalized === String(value).toLowerCase());
  }
  if (Array.isArray(rule.domain_suffix)) {
    return rule.domain_suffix.some(
      (value) => normalized === String(value).toLowerCase() || normalized.endsWith(`.${String(value).toLowerCase()}`),
    );
  }
  if (Array.isArray(rule.domain_regex)) {
    return rule.domain_regex.some((value) => new RegExp(String(value), 'i').test(normalized));
  }
  throw new Error(`match helper does not handle ${JSON.stringify(rule)}`);
}

describe('translateRemoteRulesetContent metadata', () => {
  it('declares classical YAML for mihomo/Stash and native text/JSON for the other clients', () => {
    const input = {
      rawContent: 'DOMAIN,example.com',
      sourceFormat: 'text' as const,
      sourceBehavior: 'classical' as const,
    };

    const mihomo = translate({ ...input, targetClient: 'mihomo' });
    expect(mihomo.outputFormat).toBe('yaml');
    expect(mihomo.outputBehavior).toBe('classical');
    expect(mihomo.contentType).toBe('text/yaml; charset=utf-8');

    const stash = translate({ ...input, targetClient: 'stash' });
    expect(stash.outputFormat).toBe('yaml');
    expect(stash.outputBehavior).toBe('classical');

    for (const client of ['surge', 'loon', 'shadowrocket', 'quantumult-x'] as const) {
      const result = translate({ ...input, targetClient: client });
      expect(result.outputFormat).toBe('text');
      expect(result.outputBehavior).toBe('native');
      expect(result.contentType).toBe('text/plain; charset=utf-8');
    }

    const singbox = translate({ ...input, targetClient: 'sing-box' });
    expect(singbox.outputFormat).toBe('json');
    expect(singbox.outputBehavior).toBe('native');
    expect(singbox.contentType).toBe('application/json; charset=utf-8');
  });
});

describe('domain behavior', () => {
  it('keeps exact and suffix semantics instead of widening every domain', () => {
    const result = translate({
      rawContent: `payload:
  - 'example.com'
  - '+.example.org'
  - '.example.net'
  - '*.wild.example'
`,
      sourceFormat: 'yaml',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('ok');
    expect(result.keptCount).toBe(4);
    expect(result.droppedCount).toBe(0);
    expect(result.complete).toBe(true);
    expect(payloadOf(result.content)).toEqual([
      'DOMAIN,example.com',
      'DOMAIN-SUFFIX,example.org',
      'DOMAIN-REGEX,^(?:[^.]+\\.)+example\\.net$',
      'DOMAIN-REGEX,^[^.]+\\.wild\\.example$',
    ]);
  });

  it('drops unsupported wildcard expressions instead of widening them', () => {
    const result = translate({
      rawContent: `payload:
  - 'ads*.example.com'
  - 'example.com'
`,
      sourceFormat: 'yaml',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('partial');
    expect(result.keptCount).toBe(1);
    expect(result.droppedCount).toBe(1);
    expect(result.droppedTypes).toEqual(['DOMAIN']);
    expect(result.droppedTypeCounts).toEqual([{ type: 'DOMAIN', count: 1 }]);
    expect(codes(result)).toContain('invalid-wildcard');
    expect(result.content).not.toContain('ads*.example.com');
    expect(payloadOf(result.content)).toEqual(['DOMAIN,example.com']);
  });

  it('handles full:/domain:/regexp: prefixes with their own semantics', () => {
    const result = translate({
      rawContent: `example.com
+.suffix.example
*.wild.example
.domain.example
full:exact.example
domain:named.example
regexp:^re[0-9]+\\.example$
ads*.example
`,
      sourceFormat: 'text',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('partial');
    expect(result.keptCount).toBe(7);
    expect(result.droppedCount).toBe(1);
    expect(payloadOf(result.content)).toEqual([
      'DOMAIN,example.com',
      'DOMAIN-SUFFIX,suffix.example',
      'DOMAIN-REGEX,^[^.]+\\.wild\\.example$',
      'DOMAIN-REGEX,^(?:[^.]+\\.)+domain\\.example$',
      'DOMAIN,exact.example',
      'DOMAIN-SUFFIX,named.example',
      'DOMAIN-REGEX,^re[0-9]+\\.example$',
    ]);
    expect(codes(result)).toContain('invalid-wildcard');
  });

  it('drops regexp prefixes explicitly when the target has no domain regex rule type', () => {
    const result = translate({
      rawContent: 'regexp:^ads\\.example$\nDOMAIN,example.com',
      sourceFormat: 'text',
      sourceBehavior: 'domain',
      targetClient: 'surge',
    });

    expect(result.status).toBe('partial');
    expect(result.keptCount).toBe(1);
    expect(result.droppedCount).toBe(1);
    expect(result.droppedTypes).toEqual(['DOMAIN-REGEX']);
    expect(result.droppedTypeCounts).toEqual([{ type: 'DOMAIN-REGEX', count: 1 }]);
    expect(codes(result)).toContain('unsupported-rule-type');
    expect(textLines(result.content)).toEqual(['DOMAIN,example.com']);
  });
});

describe('domain wildcard scope', () => {
  const wildcardPayload = `payload: ["*.example.com", ".example.com", "+.example.com"]`;
  const expectations = [
    { pattern: '*.example.com', root: false, one: true, two: false },
    { pattern: '.example.com', root: false, one: true, two: true },
    { pattern: '+.example.com', root: true, one: true, two: true },
  ];
  const domains = { root: 'example.com', one: 'a.example.com', two: 'a.b.example.com' };

  function expectTruthTable(
    match: (rule: string | Record<string, unknown>, domain: string) => boolean,
    rules: Array<string | Record<string, unknown>>,
  ): void {
    expect(rules).toHaveLength(expectations.length);
    expectations.forEach((expected, index) => {
      expect(match(rules[index], domains.root)).toBe(expected.root);
      expect(match(rules[index], domains.one)).toBe(expected.one);
      expect(match(rules[index], domains.two)).toBe(expected.two);
    });
  }

  it('keeps root / one-label / any-depth scopes for mihomo-like targets', () => {
    const result = translate({
      rawContent: wildcardPayload,
      sourceFormat: 'yaml',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('ok');
    expect(result.keptCount).toBe(3);
    expect(result.droppedCount).toBe(0);
    expect(result.complete).toBe(true);
    expectTruthTable(matchesClassicalRule, payloadOf(result.content));
  });

  it('keeps the same truth table through sing-box domain_regex/domain_suffix', () => {
    const result = translate({
      rawContent: wildcardPayload,
      sourceFormat: 'yaml',
      sourceBehavior: 'domain',
      targetClient: 'sing-box',
    });

    expect(result.status).toBe('ok');
    expect(result.keptCount).toBe(3);
    expectTruthTable(matchesSingboxRule, singboxOf(result.content).rules);
  });

  it('drops wildcard scopes a target cannot express instead of widening them', () => {
    const result = translate({
      rawContent: wildcardPayload,
      sourceFormat: 'yaml',
      sourceBehavior: 'domain',
      targetClient: 'surge',
    });

    expect(result.status).toBe('partial');
    expect(result.keptCount).toBe(1);
    expect(result.droppedCount).toBe(2);
    expect(result.complete).toBe(false);
    expect(result.droppedTypes).toEqual(['DOMAIN-REGEX']);
    expect(codes(result)).toContain('unsupported-rule-type');
    expect(textLines(result.content)).toEqual(['DOMAIN-SUFFIX,example.com']);
  });

  it('applies the same scopes to bare wildcard domains in classical sources', () => {
    const result = translate({
      rawContent: '*.example.com,DIRECT\n.example.com,Proxy\n+.example.com,REJECT',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('ok');
    expect(result.keptCount).toBe(3);
    expect(codes(result)).toContain('source-policy-stripped');
    expect(result.content).not.toContain('DIRECT');
    expect(result.content).not.toContain('Proxy');
    expectTruthTable(matchesClassicalRule, payloadOf(result.content));
  });
});

describe('ipcidr behavior', () => {
  const rawContent = `payload:
  - '1.2.3.4'
  - '10.0.0.0/8'
  - '2001:db8::/32'
  - '::1'
  - '999.1.1.1'
  - '10.0.0.0/33'
`;

  it('validates IPv4/IPv6 and emits mihomo classical IPv6 syntax', () => {
    const result = translate({
      rawContent,
      sourceFormat: 'yaml',
      sourceBehavior: 'ipcidr',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('partial');
    expect(result.keptCount).toBe(4);
    expect(result.droppedCount).toBe(2);
    expect(result.droppedTypes).toEqual(['IP-CIDR']);
    expect(result.droppedTypeCounts).toEqual([{ type: 'IP-CIDR', count: 2 }]);
    expect(codes(result)).toContain('invalid-cidr');
    expect(payloadOf(result.content)).toEqual([
      'IP-CIDR,1.2.3.4/32',
      'IP-CIDR,10.0.0.0/8',
      'IP-CIDR6,2001:db8::/32',
      'IP-CIDR6,::1/128',
    ]);
  });

  it('uses each target native IPv6 spelling', () => {
    const base = {
      rawContent,
      sourceFormat: 'yaml' as const,
      sourceBehavior: 'ipcidr' as const,
    };

    expect(textLines(translate({ ...base, targetClient: 'surge' }).content)).toEqual([
      'IP-CIDR,1.2.3.4/32',
      'IP-CIDR,10.0.0.0/8',
      'IP-CIDR6,2001:db8::/32',
      'IP-CIDR6,::1/128',
    ]);

    expect(textLines(translate({ ...base, targetClient: 'shadowrocket' }).content)).toEqual([
      'IP-CIDR,1.2.3.4/32',
      'IP-CIDR,10.0.0.0/8',
      'IP-CIDR,2001:db8::/32',
      'IP-CIDR,::1/128',
    ]);

    expect(textLines(translate({ ...base, targetClient: 'quantumult-x' }).content)).toEqual([
      'ip-cidr,1.2.3.4/32',
      'ip-cidr,10.0.0.0/8',
      'ip6-cidr,2001:db8::/32',
      'ip6-cidr,::1/128',
    ]);
  });

  it('emits one independent sing-box rule per source CIDR', () => {
    const result = translate({
      rawContent,
      sourceFormat: 'yaml',
      sourceBehavior: 'ipcidr',
      targetClient: 'sing-box',
    });
    const doc = singboxOf(result.content);

    expect(doc.version).toBe(2);
    expect(doc.rules).toHaveLength(4);
    expect(doc.rules).toEqual([
      { ip_cidr: ['1.2.3.4/32'] },
      { ip_cidr: ['10.0.0.0/8'] },
      { ip_cidr: ['2001:db8::/32'] },
      { ip_cidr: ['::1/128'] },
    ]);
  });
});

describe('declared source behavior', () => {
  it('drops IP/port rules from a domain source and keeps counts consistent', () => {
    const result = translate({
      rawContent: 'payload: ["DOMAIN,example.com", "IP-CIDR,1.2.3.0/24", "DST-PORT,443"]',
      sourceFormat: 'yaml',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('partial');
    expect(result.keptCount).toBe(1);
    expect(result.droppedCount).toBe(2);
    expect(result.parsedCount).toBe(3);
    expect(result.keptCount + result.droppedCount).toBe(result.parsedCount);
    expect(result.complete).toBe(false);
    expect(result.droppedTypes).toEqual(['DST-PORT', 'IP-CIDR']);
    expect(result.droppedTypeCounts).toEqual([
      { type: 'DST-PORT', count: 1 },
      { type: 'IP-CIDR', count: 1 },
    ]);
    expect(codes(result).filter((code) => code === 'behavior-mismatch')).toHaveLength(2);
    expect(payloadOf(result.content)).toEqual(['DOMAIN,example.com']);
  });

  it('drops typed and bare domain rules from an ipcidr source', () => {
    const result = translate({
      rawContent: 'payload: ["DOMAIN,example.com", "example.org", "IP-CIDR,1.2.3.0/24"]',
      sourceFormat: 'yaml',
      sourceBehavior: 'ipcidr',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('partial');
    expect(result.keptCount).toBe(1);
    expect(result.droppedCount).toBe(2);
    expect(result.parsedCount).toBe(3);
    expect(result.complete).toBe(false);
    expect(result.droppedTypes).toEqual(['DOMAIN']);
    expect(result.droppedTypeCounts).toEqual([{ type: 'DOMAIN', count: 2 }]);
    expect(codes(result).filter((code) => code === 'behavior-mismatch')).toHaveLength(2);
    expect(payloadOf(result.content)).toEqual(['IP-CIDR,1.2.3.0/24']);
  });

  it('keeps canonical aliases that belong to the declared behavior', () => {
    const domain = translate({
      rawContent: 'payload: ["HOST,exact.example", "HOST-SUFFIX,suffix.example", "HOST-KEYWORD,ads"]',
      sourceFormat: 'yaml',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });
    expect(domain.status).toBe('ok');
    expect(payloadOf(domain.content)).toEqual([
      'DOMAIN,exact.example',
      'DOMAIN-SUFFIX,suffix.example',
      'DOMAIN-KEYWORD,ads',
    ]);

    const ip = translate({
      rawContent: 'payload: ["IP6-CIDR,2001:db8::/32", "1.2.3.0/24"]',
      sourceFormat: 'yaml',
      sourceBehavior: 'ipcidr',
      targetClient: 'mihomo',
    });
    expect(ip.status).toBe('ok');
    expect(payloadOf(ip.content)).toEqual(['IP-CIDR6,2001:db8::/32', 'IP-CIDR,1.2.3.0/24']);
  });

  it('still allows a classical source to mix behaviors', () => {
    const result = translate({
      rawContent: 'DOMAIN,example.com\nIP-CIDR,1.2.3.0/24\nDST-PORT,443',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('ok');
    expect(result.keptCount).toBe(3);
    expect(result.droppedCount).toBe(0);
    expect(result.complete).toBe(true);
    expect(payloadOf(result.content)).toEqual(['DOMAIN,example.com', 'IP-CIDR,1.2.3.0/24', 'DST-PORT,443']);
  });

  it('applies the same restriction to logical rules under domain/ipcidr sources', () => {
    for (const sourceBehavior of ['domain', 'ipcidr'] as const) {
      const result = translate({
        rawContent: 'AND,((DOMAIN,example.com),(DST-PORT,443)),Proxy',
        sourceFormat: 'text',
        sourceBehavior,
        targetClient: 'mihomo',
      });

      expect(result.status).toBe('error');
      expect(result.errorCode).toBe('no-valid-rules');
      expect(result.droppedTypes).toEqual(['LOGICAL']);
      expect(codes(result)).toContain('behavior-mismatch');
      expect(result.complete).toBe(false);
      expect(result.content).toBe('');
    }
  });
});

describe('classical behavior', () => {
  it('strips source policies, keeps no-resolve and case-sensitive values', () => {
    const result = translate({
      rawContent: `payload:
  - 'DOMAIN-SUFFIX,Case.example,DIRECT'
  - 'DOMAIN-REGEX,^Api\\.Example\\.com$,Proxy'
  - 'IP-CIDR,198.51.100.0/24,DIRECT,no-resolve'
  - 'DST-PORT,443,DIRECT'
  - 'SRC-IP-CIDR,192.0.2.0/24,DIRECT'
  - 'PROCESS-NAME,MyApp.exe,DIRECT'
`,
      sourceFormat: 'yaml',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('ok');
    expect(result.keptCount).toBe(6);
    expect(result.droppedCount).toBe(0);
    expect(result.content).not.toContain('DIRECT');
    expect(result.content).not.toContain('Proxy');
    expect(codes(result)).toContain('source-policy-stripped');
    expect(payloadOf(result.content)).toEqual([
      'DOMAIN-SUFFIX,case.example',
      'DOMAIN-REGEX,^Api\\.Example\\.com$',
      'IP-CIDR,198.51.100.0/24,no-resolve',
      'DST-PORT,443',
      'SRC-IP-CIDR,192.0.2.0/24',
      'PROCESS-NAME,MyApp.exe',
    ]);
  });

  it('keeps regex quantifier commas and source aliases inside logical rules', () => {
    const atomic = translate({
      rawContent: 'DOMAIN-REGEX,^api{1,3}\\.example\\.com$,DIRECT',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });
    expect(payloadOf(atomic.content)).toEqual(['DOMAIN-REGEX,^api{1,3}\\.example\\.com$']);

    const commaRegex = translate({
      rawContent: 'DOMAIN-REGEX,^a,b$,DIRECT',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });
    expect(payloadOf(commaRegex.content)).toEqual(['DOMAIN-REGEX,^a,b$']);

    const logical = translate({
      rawContent: 'AND,((DOMAIN-REGEX,^api{1,3}\\.example\\.com$),(DEST-PORT,443)),Proxy',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });
    expect(payloadOf(logical.content)).toEqual(['AND,((DOMAIN-REGEX,^api{1,3}\\.example\\.com$),(DST-PORT,443))']);
    expect(logical.content).not.toContain('Proxy');
  });

  it('rewrites text aliases per real client capabilities', () => {
    const result = translate({
      rawContent: `\uFEFF# comment
; comment
// comment

DOMAIN-SUFFIX,google.com,DIRECT
HOST,www.google.com
DEST-PORT,8443
SRC-IP,192.168.0.0/16
PROTOCOL,UDP
IP6-CIDR,2001:db8::/32,no-resolve
`,
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'surge',
    });

    expect(result.status).toBe('ok');
    expect(result.keptCount).toBe(6);
    expect(result.content).not.toContain('DIRECT');
    expect(textLines(result.content)).toEqual([
      'DOMAIN-SUFFIX,google.com',
      'DOMAIN,www.google.com',
      'DEST-PORT,8443',
      'SRC-IP,192.168.0.0/16',
      'PROTOCOL,UDP',
      'IP-CIDR6,2001:db8::/32,no-resolve',
    ]);
  });

  it('drops types the target ruleset cannot express and reports them', () => {
    const result = translate({
      rawContent: `DOMAIN,example.com
SRC-IP-CIDR,192.0.2.0/24
PROCESS-NAME,MyApp.exe
`,
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'shadowrocket',
    });

    expect(result.status).toBe('partial');
    expect(result.keptCount).toBe(1);
    expect(result.droppedCount).toBe(2);
    expect(result.droppedTypes).toEqual(['PROCESS-NAME', 'SRC-IP-CIDR']);
    expect(result.droppedTypeCounts).toEqual([
      { type: 'PROCESS-NAME', count: 1 },
      { type: 'SRC-IP-CIDR', count: 1 },
    ]);
    expect(codes(result)).toContain('unsupported-rule-type');
    expect(textLines(result.content)).toEqual(['DOMAIN,example.com']);
  });

  it('supports bare values with a trailing no-resolve/option segment', () => {
    const result = translate({
      rawContent: '1.2.3.4/32,no-resolve\n*.example.com,DIRECT',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('ok');
    expect(codes(result)).toContain('source-policy-stripped');
    expect(payloadOf(result.content)).toEqual([
      'IP-CIDR,1.2.3.4/32,no-resolve',
      'DOMAIN-REGEX,^[^.]+\\.example\\.com$',
    ]);
    expect(result.content).not.toContain('DIRECT');
  });

  it('does not append no-resolve to types that do not accept it', () => {
    const base = {
      rawContent: 'SRC-IP-CIDR,192.0.2.0/24,no-resolve',
      sourceFormat: 'text' as const,
      sourceBehavior: 'classical' as const,
    };

    expect(payloadOf(translate({ ...base, targetClient: 'stash' }).content)).toEqual(['SRC-IP,192.0.2.0/24']);
    expect(payloadOf(translate({ ...base, targetClient: 'mihomo' }).content)).toEqual(['SRC-IP-CIDR,192.0.2.0/24']);
    expect(textLines(translate({ ...base, targetClient: 'surge' }).content)).toEqual(['SRC-IP,192.0.2.0/24']);

    const dropped = translate({ ...base, targetClient: 'loon' });
    expect(dropped.status).toBe('error');
    expect(dropped.errorCode).toBe('no-valid-rules');
    expect(dropped.droppedTypes).toEqual(['SRC-IP-CIDR']);
    expect(dropped.droppedTypeCounts).toEqual([{ type: 'SRC-IP-CIDR', count: 1 }]);
  });
});

describe('free-form source policies', () => {
  it('strips arbitrary policy names from PROCESS-NAME and DOMAIN-REGEX values', () => {
    const result = translate({
      rawContent:
        'PROCESS-NAME,MyApp.exe,MyPolicy\nDOMAIN-REGEX,^api\\.example\\.com$,MyPolicy\nDOMAIN-REGEX,^admin\\.example\\.com$,Auto.Select',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('ok');
    expect(result.keptCount).toBe(3);
    expect(result.complete).toBe(true);
    expect(codes(result)).toContain('source-policy-stripped');
    expect(result.content).not.toContain('MyPolicy');
    expect(result.content).not.toContain('Auto.Select');
    expect(payloadOf(result.content)).toEqual([
      'PROCESS-NAME,MyApp.exe',
      'DOMAIN-REGEX,^api\\.example\\.com$',
      'DOMAIN-REGEX,^admin\\.example\\.com$',
    ]);
  });

  it('strips Chinese/custom policy names from every free-form rule type', () => {
    const result = translate({
      rawContent: `PROCESS-NAME,进程.exe,中文策略
USER-AGENT,SomeApp/1.0,自定义策略
DOMAIN-REGEX,^api\\.example\\.com$,策略A
URL-REGEX,^https?://example\\.com/.*$,策略B
`,
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'stash',
    });

    expect(result.status).toBe('ok');
    expect(result.keptCount).toBe(4);
    expect(result.complete).toBe(true);
    expect(codes(result)).toContain('source-policy-stripped');
    for (const policy of ['中文策略', '自定义策略', '策略A', '策略B']) {
      expect(result.content).not.toContain(policy);
    }
    expect(payloadOf(result.content)).toEqual([
      'PROCESS-NAME,进程.exe',
      'USER-AGENT,SomeApp/1.0',
      'DOMAIN-REGEX,^api\\.example\\.com$',
      'URL-REGEX,^https?://example\\.com/.*$',
    ]);
  });

  it('keeps quantifier/character-class commas while stripping an arbitrary policy', () => {
    const result = translate({
      rawContent: `DOMAIN-REGEX,^api{1,3}\\.example\\.com$,MyPolicy
DOMAIN-REGEX,^[a,b]+\\.example\\.com$,MyPolicy
URL-REGEX,^https?://[a,b]*\\.example\\.com/.*$,自定义策略
`,
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'stash',
    });

    expect(result.status).toBe('ok');
    expect(result.complete).toBe(true);
    expect(payloadOf(result.content)).toEqual([
      'DOMAIN-REGEX,^api{1,3}\\.example\\.com$',
      'DOMAIN-REGEX,^[a,b]+\\.example\\.com$',
      'URL-REGEX,^https?://[a,b]*\\.example\\.com/.*$',
    ]);
  });

  it('keeps no-policy regexes whose commas are protected by quantifiers/classes', () => {
    const result = translate({
      rawContent: 'DOMAIN-REGEX,^api{1,3}\\.example\\.com$\nDOMAIN-REGEX,^[a,b]+\\.example\\.com$',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('ok');
    expect(codes(result)).not.toContain('source-policy-stripped');
    expect(payloadOf(result.content)).toEqual([
      'DOMAIN-REGEX,^api{1,3}\\.example\\.com$',
      'DOMAIN-REGEX,^[a,b]+\\.example\\.com$',
    ]);
  });

  it('rejects genuinely ambiguous bare commas instead of silently joining them', () => {
    const result = translate({
      rawContent: 'DOMAIN-REGEX,^a,b$',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('error');
    expect(result.errorCode).toBe('no-valid-rules');
    expect(result.droppedTypes).toEqual(['DOMAIN-REGEX']);
    expect(codes(result)).toContain('ambiguous-bare-comma');
    expect(result.content).toBe('');
  });

  it('strips a source policy before a trailing no-resolve option', () => {
    const result = translate({
      rawContent: `IP-CIDR,198.51.100.0/24,MyPolicy,no-resolve
DOMAIN-REGEX,^api\\.example\\.com$,MyPolicy,no-resolve
`,
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('ok');
    expect(codes(result)).toContain('source-policy-stripped');
    expect(payloadOf(result.content)).toEqual([
      'IP-CIDR,198.51.100.0/24,no-resolve',
      'DOMAIN-REGEX,^api\\.example\\.com$',
    ]);
  });
});

describe('regex syntax guard', () => {
  it('rejects an unclosed character class instead of reporting success', () => {
    const result = translate({
      rawContent: 'DOMAIN-REGEX,[broken',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('error');
    expect(result.errorCode).toBe('no-valid-rules');
    expect(result.complete).toBe(false);
    expect(result.keptCount).toBe(0);
    expect(result.droppedCount).toBe(1);
    expect(result.droppedTypes).toEqual(['DOMAIN-REGEX']);
    expect(codes(result)).toContain('invalid-regex');
    expect(result.content).toBe('');
    expect(JSON.stringify(result.diagnostics)).not.toContain('broken');
  });

  it('keeps valid entries and marks a mixed invalid regex source partial', () => {
    const result = translate({
      rawContent: `DOMAIN,ok.example
DOMAIN-REGEX,[broken
URL-REGEX,(unclosed
`,
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('partial');
    expect(result.complete).toBe(false);
    expect(result.keptCount).toBe(1);
    expect(result.droppedCount).toBe(2);
    expect(result.droppedTypeCounts).toEqual([
      { type: 'DOMAIN-REGEX', count: 1 },
      { type: 'URL-REGEX', count: 1 },
    ]);
    expect(codes(result).filter((code) => code === 'invalid-regex')).toHaveLength(2);
    expect(payloadOf(result.content)).toEqual(['DOMAIN,ok.example']);
    expect(result.content).not.toContain('broken');
    expect(result.content).not.toContain('unclosed');
    expect(JSON.stringify(result.diagnostics)).not.toContain('broken');
    expect(JSON.stringify(result.diagnostics)).not.toContain('unclosed');
  });

  it('diagnoses unclosed groups, dangling escapes, stray closes and targetless quantifiers', () => {
    const malformed = [
      'DOMAIN-REGEX,(unclosed',
      'DOMAIN-REGEX,abc\\',
      'DOMAIN-REGEX,broken)',
      'DOMAIN-REGEX,*broken',
      'DOMAIN-REGEX,{2}broken',
    ];

    for (const rawContent of malformed) {
      const result = translate({
        rawContent,
        sourceFormat: 'text',
        sourceBehavior: 'classical',
        targetClient: 'mihomo',
      });
      expect(result.status, rawContent).toBe('error');
      expect(result.droppedCount, rawContent).toBe(1);
      expect(codes(result), rawContent).toContain('invalid-regex');
      expect(result.content, rawContent).toBe('');
    }
  });

  it('drops the whole logical rule when one regex condition is malformed', () => {
    const result = translate({
      rawContent: `DOMAIN,keep.example
AND,((DOMAIN-REGEX,*broken),(DEST-PORT,443)),Proxy
`,
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('partial');
    expect(result.complete).toBe(false);
    expect(result.keptCount).toBe(1);
    expect(result.droppedCount).toBe(1);
    expect(result.droppedTypeCounts).toEqual([{ type: 'DOMAIN-REGEX', count: 1 }]);
    expect(codes(result)).toContain('invalid-regex');
    expect(payloadOf(result.content)).toEqual(['DOMAIN,keep.example']);
    expect(result.content).not.toContain('DEST-PORT');
    expect(result.content).not.toContain('broken');
  });

  it('does not reject native syntax outside the JS engine subset', () => {
    const regexes = [
      'DOMAIN-REGEX,(?<=api)\\.example\\.com',
      'DOMAIN-REGEX,(?i)^API\\.example\\.com$',
      'DOMAIN-REGEX,^api{1,3}\\.example\\.com$',
      'DOMAIN-REGEX,^[a-z]+\\.[a-z]{2,}$',
      'URL-REGEX,^https?://[a-z0-9.-]+/path\\?q=(?:a|b)$',
    ];
    const result = translate({
      rawContent: regexes.join('\n'),
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'stash',
    });

    expect(result.status).toBe('ok');
    expect(result.complete).toBe(true);
    expect(result.keptCount).toBe(regexes.length);
    expect(result.droppedCount).toBe(0);
    expect(payloadOf(result.content)).toEqual(regexes);
  });

  it('accepts the wildcard-derived regexes generated by the translator', () => {
    const result = translate({
      rawContent: '*.example.com\n.example.com',
      sourceFormat: 'text',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('ok');
    expect(result.droppedCount).toBe(0);
    expect(payloadOf(result.content)).toEqual([
      'DOMAIN-REGEX,^[^.]+\\.example\\.com$',
      'DOMAIN-REGEX,^(?:[^.]+\\.)+example\\.com$',
    ]);
  });
});

describe('Quantumult X', () => {
  const rawContent = `host,exact.example
host-suffix,suffix.example
host-keyword,ads
ip-cidr,1.2.3.0/24,no-resolve
ip6-cidr,2001:db8::/32,no-resolve
ip-asn,AS13335
geoip,CN
dest-port,443
`;

  it('uses native HOST/IP names and puts the injected policy before no-resolve', () => {
    const result = translate({
      rawContent,
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'quantumult-x',
      policyName: 'My Policy',
    });

    expect(result.status).toBe('partial');
    expect(result.keptCount).toBe(7);
    expect(result.droppedCount).toBe(1);
    expect(result.droppedTypes).toEqual(['DST-PORT']);
    expect(result.droppedTypeCounts).toEqual([{ type: 'DST-PORT', count: 1 }]);
    expect(textLines(result.content)).toEqual([
      'host,exact.example,My Policy',
      'host-suffix,suffix.example,My Policy',
      'host-keyword,ads,My Policy',
      'ip-cidr,1.2.3.0/24,My Policy,no-resolve',
      'ip6-cidr,2001:db8::/32,My Policy,no-resolve',
      'ip-asn,AS13335,My Policy',
      'geoip,CN,My Policy',
    ]);
  });

  it('keeps the project two-part convention when no policy is supplied', () => {
    const result = translate({
      rawContent: 'host,exact.example\nip-cidr,1.2.3.0/24,no-resolve',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'quantumult-x',
    });

    expect(textLines(result.content)).toEqual(['host,exact.example', 'ip-cidr,1.2.3.0/24,no-resolve']);
  });

  it('rejects newline/comma policy injection instead of emitting it', () => {
    for (const policyName of ['Bad,Policy', 'Bad\nPolicy', 'Bad\rPolicy']) {
      const result = translate({
        rawContent: 'host,exact.example',
        sourceFormat: 'text',
        sourceBehavior: 'classical',
        targetClient: 'quantumult-x',
        policyName,
      });
      expect(result.status).toBe('error');
      expect(result.errorCode).toBe('invalid-policy-name');
      expect(result.content).toBe('');
    }
  });

  it('never carries a source policy into the output', () => {
    const result = translate({
      rawContent: 'host,exact.example,DIRECT',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'quantumult-x',
    });

    expect(textLines(result.content)).toEqual(['host,exact.example']);
    expect(result.content).not.toContain('DIRECT');
  });
});

describe('logical rules', () => {
  const rawContent = `AND,((DOMAIN-SUFFIX,corp.example),(DST-PORT,443)),Proxy
NOT,((DOMAIN-SUFFIX,not.example)),DIRECT
`;

  it('preserves logical rules for mihomo/Stash and rewrites nested types', () => {
    const mihomo = translate({
      rawContent,
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });
    expect(mihomo.status).toBe('ok');
    expect(mihomo.content).not.toContain('Proxy');
    expect(mihomo.content).not.toContain('DIRECT');
    expect(payloadOf(mihomo.content)).toEqual([
      'AND,((DOMAIN-SUFFIX,corp.example),(DST-PORT,443))',
      'NOT,((DOMAIN-SUFFIX,not.example))',
    ]);

    const surge = translate({
      rawContent,
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'surge',
    });
    expect(textLines(surge.content)).toEqual([
      'AND,((DOMAIN-SUFFIX,corp.example),(DEST-PORT,443))',
      'NOT,((DOMAIN-SUFFIX,not.example))',
    ]);
  });

  it('drops whole logical rules when the target has no logical rule support', () => {
    const result = translate({
      rawContent,
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'quantumult-x',
    });

    expect(result.status).toBe('error');
    expect(result.errorCode).toBe('no-valid-rules');
    expect(result.droppedTypes).toEqual(['LOGICAL']);
    expect(result.droppedTypeCounts).toEqual([{ type: 'LOGICAL', count: 2 }]);
    expect(codes(result)).toContain('unsupported-logical-rule');
    expect(result.content).toBe('');
  });

  it('converts logical rules to sing-box AST without flattening conditions', () => {
    const result = translate({
      rawContent,
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'sing-box',
    });
    const doc = singboxOf(result.content);

    expect(doc.rules).toEqual([
      {
        type: 'logical',
        mode: 'and',
        rules: [{ domain_suffix: ['corp.example'] }, { port: [443] }],
      },
      { domain_suffix: ['not.example'], invert: true },
    ]);
  });

  it('drops a logical rule when one branch needs geo data rather than deleting the branch', () => {
    const result = translate({
      rawContent: 'AND,((GEOSITE,cn),(DOMAIN,example.com)),Proxy',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'sing-box',
    });

    expect(result.status).toBe('error');
    expect(result.droppedTypes).toEqual(['LOGICAL']);
    expect(result.droppedTypeCounts).toEqual([{ type: 'LOGICAL', count: 1 }]);
    expect(codes(result)).toContain('pending-geo-expansion');
    expect(result.content).toBe('');
  });

  it('drops over-deep logical expressions before expanding them', () => {
    let expression = 'DOMAIN-SUFFIX,deep.example';
    for (let depth = 0; depth < 12; depth += 1) {
      expression = `AND,((${expression}),(DST-PORT,443))`;
    }
    const result = translate({
      rawContent: expression,
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('error');
    expect(result.errorCode).toBe('no-valid-rules');
    expect(codes(result)).toContain('logical-too-deep');
  });
});

describe('sing-box rule-set semantics', () => {
  it('keeps each source rule as an independent OR branch', () => {
    const result = translate({
      rawContent: 'DOMAIN,example.com\nIP-CIDR,203.0.113.0/24',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'sing-box',
    });
    const doc = singboxOf(result.content);

    expect(doc.version).toBe(2);
    expect(doc.rules).toHaveLength(2);
    expect(doc.rules).toEqual([{ domain: ['example.com'] }, { ip_cidr: ['203.0.113.0/24'] }]);
    expect(Object.keys(doc.rules[0])).toEqual(['domain']);
    expect(Object.keys(doc.rules[1])).toEqual(['ip_cidr']);
    expect(result.content).not.toContain('"outbound"');
  });

  it('drops geo rules with an explicit pending diagnostic instead of writing geoip/geosite fields', () => {
    const result = translate({
      rawContent: 'DOMAIN,example.com\nGEOSITE,cn\nGEOIP,cn',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'sing-box',
    });
    const doc = singboxOf(result.content);

    expect(result.status).toBe('partial');
    expect(result.droppedTypes).toEqual(['GEOIP', 'GEOSITE']);
    expect(result.droppedTypeCounts).toEqual([
      { type: 'GEOIP', count: 1 },
      { type: 'GEOSITE', count: 1 },
    ]);
    expect(doc.rules).toEqual([{ domain: ['example.com'] }]);
    expect(result.content).not.toContain('geosite');
    expect(result.content).not.toContain('geoip');
  });
});

describe('invalid and hostile input', () => {
  it('rejects malformed YAML, HTML error pages, empty input and empty payloads', () => {
    const malformed = translate({
      rawContent: 'payload: [unclosed',
      sourceFormat: 'yaml',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });
    expect(malformed.status).toBe('error');
    expect(malformed.errorCode).toBe('yaml-parse-error');
    expect(malformed.content).toBe('');

    const htmlText = translate({
      rawContent: '<!DOCTYPE html><html><body>upstream error</body></html>',
      sourceFormat: 'text',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });
    expect(htmlText.status).toBe('error');
    expect(htmlText.errorCode).toBe('html-error-page');

    const htmlYaml = translate({
      rawContent: '<!DOCTYPE html><html><body>upstream error</body></html>',
      sourceFormat: 'yaml',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });
    expect(htmlYaml.status).toBe('error');
    expect(htmlYaml.errorCode).toBe('yaml-not-mapping');

    const emptyText = translate({
      rawContent: '   \n# only comments\n; another comment',
      sourceFormat: 'text',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });
    expect(emptyText.status).toBe('error');
    expect(emptyText.errorCode).toBe('empty-source');

    const emptyPayload = translate({
      rawContent: 'payload: []',
      sourceFormat: 'yaml',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });
    expect(emptyPayload.status).toBe('error');
    expect(emptyPayload.errorCode).toBe('empty-payload');
  });

  it('rejects non-string payload entries instead of silently parsing them', () => {
    const result = translate({
      rawContent: `payload:
  - 'DOMAIN,example.com'
  - 42
`,
      sourceFormat: 'yaml',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('error');
    expect(result.errorCode).toBe('yaml-payload-non-string');
    expect(result.content).toBe('');
  });

  it('supports inline, quoted and block-scalar payload forms', () => {
    const result = translate({
      rawContent: `payload: ["DOMAIN,inline.example", 'DOMAIN-SUFFIX,quoted.example']
`,
      sourceFormat: 'yaml',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });
    expect(payloadOf(result.content)).toEqual(['DOMAIN,inline.example', 'DOMAIN-SUFFIX,quoted.example']);

    const block = translate({
      rawContent: `payload:
  - |
    DOMAIN-SUFFIX,block.example
    DOMAIN,second.example
`,
      sourceFormat: 'yaml',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });
    expect(payloadOf(block.content)).toEqual(['DOMAIN-SUFFIX,block.example', 'DOMAIN,second.example']);
  });

  it('rejects oversized content before parsing it', () => {
    const result = translate({
      rawContent: 'x'.repeat(MAX_REMOTE_RULESET_CONTENT_LENGTH + 1),
      sourceFormat: 'text',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('error');
    expect(result.errorCode).toBe('content-too-large');
  });

  it('reports unknown rule types and mixed invalid content without claiming complete coverage', () => {
    const mixed = translate({
      rawContent: 'FOO,bar\nDOMAIN,ok.example',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(mixed.status).toBe('partial');
    expect(mixed.keptCount).toBe(1);
    expect(mixed.droppedCount).toBe(1);
    expect(mixed.complete).toBe(false);
    expect(mixed.droppedTypes).toEqual(['FOO']);
    expect(mixed.droppedTypeCounts).toEqual([{ type: 'FOO', count: 1 }]);
    expect(codes(mixed)).toContain('unknown-rule-type');
    expect(payloadOf(mixed.content)).toEqual(['DOMAIN,ok.example']);

    const onlyUnknown = translate({
      rawContent: 'FOO,bar',
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });
    expect(onlyUnknown.status).toBe('error');
    expect(onlyUnknown.errorCode).toBe('no-valid-rules');
    expect(onlyUnknown.droppedTypes).toEqual(['FOO']);
    expect(onlyUnknown.droppedTypeCounts).toEqual([{ type: 'FOO', count: 1 }]);
  });

  it('keeps keptCount + droppedCount equal to parsedCount', () => {
    const result = translate({
      rawContent: `payload:
  - 'DOMAIN,example.com'
  - 'bad wildcard *.x'
  - 'IP-CIDR,999.1.1.1/32'
`,
      sourceFormat: 'yaml',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.parsedCount).toBe(3);
    expect(result.keptCount + result.droppedCount).toBe(result.parsedCount);
    expect(result.status).toBe('partial');
  });
});

describe('UTF-8 byte cap', () => {
  it('rejects multibyte content that exceeds the byte cap while passing the character-length fast check', () => {
    const rawContent = '#' + '域'.repeat(2_000_000);
    expect(rawContent.length).toBeLessThan(MAX_REMOTE_RULESET_CONTENT_BYTES);
    expect(MAX_REMOTE_RULESET_CONTENT_LENGTH).toBe(MAX_REMOTE_RULESET_CONTENT_BYTES);

    const result = translate({
      rawContent,
      sourceFormat: 'text',
      sourceBehavior: 'classical',
      targetClient: 'mihomo',
    });

    expect(result.status).toBe('error');
    expect(result.errorCode).toBe('content-too-large');
    expect(result.content).toBe('');
    expect(result.diagnostics.map((diagnostic) => diagnostic.message).join(' ')).not.toContain('域');
  });

  it('rejects oversized content before comment/empty-source handling', () => {
    const result = translate({
      rawContent: '#'.repeat(MAX_REMOTE_RULESET_CONTENT_BYTES + 1),
      sourceFormat: 'text',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });

    expect(result.errorCode).toBe('content-too-large');
  });

  it('accepts content exactly at the ASCII UTF-8 boundary', () => {
    const result = translate({
      rawContent: '#'.repeat(MAX_REMOTE_RULESET_CONTENT_BYTES),
      sourceFormat: 'text',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });

    expect(result.errorCode).not.toBe('content-too-large');
    expect(result.errorCode).toBe('empty-source');
  });

  it('accepts a multibyte payload whose UTF-8 byte length is exactly the cap', () => {
    const units = Math.floor(MAX_REMOTE_RULESET_CONTENT_BYTES / 3);
    const remainder = MAX_REMOTE_RULESET_CONTENT_BYTES - units * 3;
    const rawContent = '域'.repeat(units) + 'a'.repeat(remainder);
    expect(rawContent.length).toBeLessThan(MAX_REMOTE_RULESET_CONTENT_BYTES);

    const result = translate({
      rawContent,
      sourceFormat: 'text',
      sourceBehavior: 'domain',
      targetClient: 'mihomo',
    });

    expect(result.errorCode).not.toBe('content-too-large');
    expect(result.errorCode).toBe('no-valid-rules');
    expect(codes(result)).toContain('rule-too-long');
  });
});

describe('all seven clients', () => {
  it('produces usable content and honest metadata for each target', () => {
    for (const client of ALL_CLIENTS) {
      const result = translate({
        rawContent: 'DOMAIN,example.com\nIP-CIDR,203.0.113.0/24\nDOMAIN-SUFFIX,example.org',
        sourceFormat: 'text',
        sourceBehavior: 'classical',
        targetClient: client,
      });

      expect(result.status).toBe('ok');
      expect(result.complete).toBe(true);
      expect(result.keptCount).toBe(3);
      expect(result.droppedCount).toBe(0);
      expect(result.content.length).toBeGreaterThan(0);

      if (client === 'mihomo' || client === 'stash') {
        expect(result.outputFormat).toBe('yaml');
        expect(payloadOf(result.content)).toHaveLength(3);
      } else if (client === 'sing-box') {
        expect(result.outputFormat).toBe('json');
        expect(singboxOf(result.content).rules).toHaveLength(3);
      } else {
        expect(result.outputFormat).toBe('text');
        expect(textLines(result.content)).toHaveLength(3);
      }
    }
  });
});
