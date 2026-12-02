import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { remoteRulesetUrlHash } from '../../src/data/repositories/remote-ruleset-cache';
import { compileTemplate, importMihomoYaml } from '../../src/domain/templates';
import { sha256Hex } from '../../src/domain/templates/planner';
import { validateRemoteSourceUrl } from '../../src/infrastructure/http/fetch';

type ClientId = 'mihomo' | 'stash' | 'sing-box' | 'surge' | 'loon' | 'shadowrocket' | 'quantumult-x';

const CLIENTS: ClientId[] = ['mihomo', 'stash', 'sing-box', 'surge', 'loon', 'shadowrocket', 'quantumult-x'];

/** Clients whose artifact carries policy-group declarations (Loon / QX default to rules-only). */
const GROUP_EMITTING_CLIENTS = new Set<ClientId>(['mihomo', 'stash', 'surge']);

/** Clients with native GEOSITE support (design 10.6); every other client gets a hosted list. */
const NATIVE_GEOSITE_CLIENTS = new Set<ClientId>(['mihomo', 'stash', 'sing-box']);

const BASE_URL = 'https://rules.example.com';
const GENERATED_AT = '2026-12-03T00:00:00Z';
const PUBLICATION_TOKEN = 'test-token';

type Imported = ReturnType<typeof importMihomoYaml>;
type ImportedBody = Imported['body'];
type ImportedCards = Imported['cards'];

type CompileOptions = { access?: 'public' | 'token'; token?: string };

function compile(client: ClientId, body: ImportedBody, cards: ImportedCards, options: CompileOptions = {}) {
  return compileTemplate(client, {
    body,
    cards,
    baseUrl: BASE_URL,
    generatedAt: GENERATED_AT,
    access: options.access ?? 'public',
    ...(options.token ? { token: options.token } : {}),
  });
}

function reportCodes(result: { report: { items: ReadonlyArray<{ code: string }> } }): string[] {
  return result.report.items.map((item) => item.code);
}

function toLines(content: string): string[] {
  return content.split(/\r?\n/);
}

/** Returns the single emitted rule line for DOMAIN (declaration lines are ignored). */
function singleRuleLine(content: string, domain: string): string {
  const hits = toLines(content).filter((line) => line.includes(domain) && !/name\s*:/.test(line));
  if (hits.length !== 1) {
    throw new Error(
      'expected exactly one rule line for ' + domain + ', got ' + hits.length + ': ' + JSON.stringify(hits),
    );
  }
  return hits[0] as string;
}

/** Extracts the policy target from a text rule line (last comma separated field). */
function policyTargetOf(ruleLine: string): string {
  const segments = ruleLine.split(',');
  const tail = segments[segments.length - 1] ?? '';
  return tail.replace(/^[\s"'[\]]+/, '').replace(/[\s"'\]}]+$/, '');
}

/** Lines that declare a policy group (never a rule line) and mention the token. */
function declarationLines(content: string, token: string): string[] {
  return toLines(content).filter((line) => {
    if (!line.includes(token)) return false;
    if (/[abc]\.example/.test(line)) return false;
    return /name\s*:/.test(line) || /^\s*[^=\s][^=]*=\s*\S/.test(line);
  });
}

type SingboxRoute = { a: string; b: string; c: string; tags: string[] };

function singboxRoute(content: string): SingboxRoute {
  const data = JSON.parse(content) as {
    outbounds?: Array<{ tag?: unknown }>;
    route?: { rules?: Array<Record<string, unknown>> };
  };
  const outbounds = Array.isArray(data.outbounds) ? data.outbounds : [];
  const tags = outbounds.map((outbound) => (typeof outbound.tag === 'string' ? outbound.tag : ''));
  const rules = Array.isArray(data.route?.rules) ? (data.route?.rules ?? []) : [];

  const targetFor = (domain: string): string => {
    const matches = rules.filter((rule) => JSON.stringify(rule).includes(domain));
    if (matches.length !== 1) {
      throw new Error('expected exactly one sing-box route rule for ' + domain + ', got ' + matches.length);
    }
    const rule = matches[0] as Record<string, unknown>;
    const direct = rule.outbound;
    const action = rule.action as { outbound?: unknown } | undefined;
    const outbound = typeof direct === 'string' ? direct : action?.outbound;
    if (typeof outbound !== 'string') {
      throw new Error('sing-box rule for ' + domain + ' has no outbound: ' + JSON.stringify(rule));
    }
    return outbound;
  };

  return { a: targetFor('a.example'), b: targetFor('b.example'), c: targetFor('c.example'), tags };
}

// ---------------------------------------------------------------------------
// Fixture 1: original minimal mihomo YAML that exercises the segmented
// ruleOnly card. Main is targeted by rule 1 and again by rule 3, so rule 3
// lands on a hidden ruleOnly "main-rules" fragment that owns no group.
// ---------------------------------------------------------------------------
const ROUTING_YAML = `proxy-groups:
  - name: Main
    type: select
    proxies: [DIRECT]
  - name: Other
    type: select
    proxies: [DIRECT]
rules:
  - DOMAIN,a.example,Main
  - DOMAIN,b.example,Other
  - DOMAIN,c.example,Main
  - MATCH,DIRECT
`;

describe('C2b3 importer: repeated Main target becomes a hidden ruleOnly fragment', () => {
  const imported = importMihomoYaml(ROUTING_YAML);

  it('records the main/other cards and the main-rules fragment', () => {
    expect(imported.body.cards.find((ref) => ref.cardId === 'main')?.enabled).toBe(true);
    expect(imported.body.cards.find((ref) => ref.cardId === 'other')?.enabled).toBe(true);

    const fragment = imported.cards.find((card) => card.targetCardId === 'main');
    expect(fragment).toBeDefined();
    expect(fragment?.id).toBe('main-rules');
    expect(fragment?.ruleOnly).toBe(true);
    expect(fragment?.hidden).toBe(true);
    expect(JSON.stringify(fragment?.matchers)).toContain('c.example');

    const mainCard = imported.cards.find((card) => card.id === 'main');
    expect(JSON.stringify(mainCard?.matchers)).toContain('a.example');
    expect(JSON.stringify(mainCard?.matchers)).not.toContain('c.example');

    const otherCard = imported.cards.find((card) => card.id === 'other');
    expect(JSON.stringify(otherCard?.matchers)).toContain('b.example');
  });
});

describe('C2b3 cross-client compile: a/b/c rule targets and rule order', () => {
  const imported = importMihomoYaml(ROUTING_YAML);

  it.each(CLIENTS)('%s emits a<b<c in order and routes c.example to Main', (client) => {
    const result = compile(client, imported.body, imported.cards);
    expect(result.client).toBe(client);
    expect(result.report.client).toBe(client);
    const content = result.content;

    if (client === 'sing-box') {
      const route = singboxRoute(content);
      expect(route.tags.length).toBeGreaterThan(0);
      for (const tag of route.tags) {
        expect(tag.length).toBeGreaterThan(0);
      }
      expect(new Set(route.tags).size).toBe(route.tags.length);
      expect(route.a).toContain('Main');
      expect(route.a).not.toContain('Other');
      expect(route.c).toBe(route.a);
      expect(route.b).toContain('Other');
      expect(route.b).not.toBe(route.a);

      const indexA = content.indexOf('a.example');
      const indexB = content.indexOf('b.example');
      const indexC = content.indexOf('c.example');
      expect(indexA).toBeGreaterThan(-1);
      expect(indexB).toBeGreaterThan(indexA);
      expect(indexC).toBeGreaterThan(indexB);
    } else {
      const targetA = policyTargetOf(singleRuleLine(content, 'a.example'));
      const targetB = policyTargetOf(singleRuleLine(content, 'b.example'));
      const targetC = policyTargetOf(singleRuleLine(content, 'c.example'));

      expect(targetA).toContain('Main');
      expect(targetA).not.toContain('Other');
      expect(targetC).toBe(targetA);
      expect(targetB).toContain('Other');
      expect(targetB).not.toBe(targetA);

      const indexA = content.indexOf('a.example');
      const indexB = content.indexOf('b.example');
      const indexC = content.indexOf('c.example');
      expect(indexB).toBeGreaterThan(indexA);
      expect(indexC).toBeGreaterThan(indexB);

      if (GROUP_EMITTING_CLIENTS.has(client)) {
        expect(declarationLines(content, targetA)).toHaveLength(1);
        expect(declarationLines(content, targetB)).toHaveLength(1);
      }
    }

    // The ruleOnly fragment must never materialise as its own policy group.
    expect(content).not.toMatch(/main[-_\s]rules/i);
  });

  it.each(CLIENTS)('%s drops c.example when the main card is disabled (no displayName fallback)', (client) => {
    const disabledBody: ImportedBody = {
      ...imported.body,
      cards: imported.body.cards.map((ref) => (ref.cardId === 'main' ? { ...ref, enabled: false } : ref)),
    };

    const result = compile(client, disabledBody, imported.cards);
    expect(result.content).not.toContain('c.example');
    expect(result.content).not.toContain('a.example');
    expect(result.content).toContain('b.example');
    expect(result.content).not.toMatch(/main[-_\s]rules/i);
  });
});

// ---------------------------------------------------------------------------
// SHA-256 consistency: the synchronous planner digest and the async cache
// digest must agree on the normalized remote source URL.
// ---------------------------------------------------------------------------
const SAMPLE_SOURCE_URLS = [
  'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/0123456789abcdef0123456789abcdef01234567/rule/Custom_Direct_Domain.mrs',
  'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/rule/Custom_Direct_Domain.mrs?ref=main&v=2',
  'https://example.com/rules/openai.yaml?tag=%E4%B8%AD%E6%96%87&mode=full',
  '  https://rules.example.com/sub/remote/ab12cd.list?name=%E4%B8%AD%E6%96%87#section  ',
  'https://example.com/rules/规则/列表.yaml',
];

describe('C2b3 sha256Hex agrees with remoteRulesetUrlHash', () => {
  it('matches the published SHA-256 test vectors', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it.each(SAMPLE_SOURCE_URLS)('hashes %s identically in both implementations', async (raw) => {
    const normalized = validateRemoteSourceUrl(raw);
    expect(normalized).not.toContain('#');
    expect(validateRemoteSourceUrl(normalized)).toBe(normalized);

    const digest = sha256Hex(normalized);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    await expect(remoteRulesetUrlHash(normalized)).resolves.toBe(digest);
  });
});

// ---------------------------------------------------------------------------
// Fixture 2: rule-providers with binary .mrs sources plus a GeoSite matcher.
// ---------------------------------------------------------------------------
const KNOWN_MRS_URL =
  'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/rule/Custom_Direct_Domain.mrs';
const UNKNOWN_MRS_URL = 'https://unknown.example/test.mrs';

const PROVIDER_YAML = `proxy-groups:
  - name: Main
    type: select
    proxies: [DIRECT]
rule-providers:
  custom-direct:
    type: http
    behavior: domain
    format: mrs
    url: ${KNOWN_MRS_URL}
    interval: 86400
  unknown-binary:
    type: http
    behavior: domain
    format: mrs
    url: ${UNKNOWN_MRS_URL}
    interval: 86400
rules:
  - RULE-SET,custom-direct,Main
  - RULE-SET,unknown-binary,Main
  - GEOSITE,openai,Main
  - MATCH,DIRECT
`;

type MihomoRuleProvider = {
  behavior?: unknown;
  format?: unknown;
  url?: unknown;
};

type MihomoDocument = {
  'rule-providers'?: Record<string, MihomoRuleProvider>;
  rules?: unknown;
};

/** Parses a mihomo artifact as YAML so assertions hit the real structure, not raw text. */
function parseMihomoDocument(content: string): MihomoDocument {
  const doc = parse(content) as unknown;
  if (!doc || typeof doc !== 'object') {
    throw new Error('mihomo artifact is not a YAML mapping');
  }
  return doc as MihomoDocument;
}

function normalizedRuleParts(rule: unknown): string[] {
  if (typeof rule !== 'string') return [];
  return rule.split(',').map((part) => part.trim().toLowerCase());
}

/**
 * Non-legacy mihomo rewrites `GEOSITE,openai` into a native mrs rule-provider:
 * `rule-providers["geosite-openai"]` points at the MetaCubeX geo/geosite/openai.mrs
 * binary, and the rules reference it as `RULE-SET,geosite-openai,Main` instead of
 * emitting a GEOSITE literal.
 */
function expectNativeGeositeProvider(content: string): void {
  const doc = parseMihomoDocument(content);

  const providers = doc['rule-providers'];
  expect(providers, 'mihomo must declare rule-providers').toBeTypeOf('object');

  const provider = providers?.['geosite-openai'];
  expect(provider, 'mihomo must declare rule-providers["geosite-openai"]').toBeDefined();
  expect(provider?.behavior).toBe('domain');
  expect(provider?.format).toBe('mrs');

  const url = typeof provider?.url === 'string' ? provider.url : '';
  expect(url).toMatch(/^https?:\/\//);
  expect(url).toContain('MetaCubeX');
  expect(url).toContain('/geo/geosite/openai.mrs');
  expect(url.endsWith('openai.mrs')).toBe(true);

  const rules = Array.isArray(doc.rules) ? doc.rules : [];
  const parts = rules.map(normalizedRuleParts);
  expect(parts).toContainEqual(['rule-set', 'geosite-openai', 'main']);
  expect(parts.some((rule) => rule[0] === 'geosite' && rule[1] === 'openai')).toBe(false);
}

describe('C2b3 binary .mrs sources and GeoSite degradation across clients', () => {
  const imported = importMihomoYaml(PROVIDER_YAML);

  it('mihomo keeps both native .mrs providers and a native geosite provider', () => {
    const result = compile('mihomo', imported.body, imported.cards);
    expect(result.content).toContain(KNOWN_MRS_URL);
    expect(result.content).toContain(UNKNOWN_MRS_URL);
    expectNativeGeositeProvider(result.content);
    expect(reportCodes(result)).not.toContain('UNSUPPORTED_BINARY_RULESET');
  });

  it.each(CLIENTS.filter((client) => client !== 'mihomo'))('%s never emits a dead .mrs link', (client) => {
    const result = compile(client, imported.body, imported.cards);
    const content = result.content;
    const codes = reportCodes(result);

    expect(content).not.toContain('.mrs');
    expect(content).not.toContain('unknown.example');
    expect(codes).toContain('UNSUPPORTED_BINARY_RULESET');

    const usesSibling = content.includes('Custom_Direct_Domain');
    const usesHosted = content.includes('/sub/');
    expect(usesSibling || usesHosted).toBe(true);
  });

  it.each(CLIENTS)('%s resolves GEOSITE openai through its native or hosted form', (client) => {
    const result = compile(client, imported.body, imported.cards);
    const content = result.content;

    if (NATIVE_GEOSITE_CLIENTS.has(client)) {
      if (client === 'mihomo') {
        // Non-legacy mihomo rewrites GEOSITE,openai into a native mrs rule-provider.
        expectNativeGeositeProvider(content);
      } else if (client === 'sing-box') {
        // sing-box consumes binary rule-sets natively; a native .srs source is acceptable.
        expect(content).toMatch(/openai/i);
        expect(content).not.toMatch(/GEOSITE\s*,\s*openai/i);
      } else {
        expect(content).toMatch(/GEOSITE\s*,\s*openai/i);
      }
      return;
    }

    expect(content).not.toMatch(/GEOSITE\s*,\s*openai/i);
    const hosted = content.match(/\/rules\/geosite-openai-([a-z0-9-]+)\.list/);
    expect(hosted).not.toBeNull();
    const slug = hosted?.[1] ?? '';
    if (client === 'quantumult-x') {
      expect(['quantumult-x', 'qx']).toContain(slug);
    } else {
      expect(slug).toBe(client);
    }
  });

  it.each(CLIENTS)('%s uses token-scoped hosted URLs when access is token', (client) => {
    const result = compile(client, imported.body, imported.cards, {
      access: 'token',
      token: PUBLICATION_TOKEN,
    });
    const content = result.content;

    if (client === 'mihomo') {
      // mihomo resolves every source natively, so token access hosts nothing for it.
      expect(content).toContain(KNOWN_MRS_URL);
      expect(content).toContain(UNKNOWN_MRS_URL);
      expectNativeGeositeProvider(content);
      expect(reportCodes(result)).not.toContain('UNSUPPORTED_BINARY_RULESET');
      return;
    }

    // A token publication must never fall back to the public hosted path.
    expect(content).not.toContain('/sub/remote/');
    if (content.includes('/sub/')) {
      expect(content).toContain('/sub/test-token/');
    }

    if (!NATIVE_GEOSITE_CLIENTS.has(client)) {
      expect(content).toContain('/sub/test-token/');
      expect(content).toMatch(/geosite-openai-[a-z0-9-]+\.list/);
    }

    expect(content).not.toContain('.mrs');
    expect(content).not.toContain('unknown.example');
  });
});
