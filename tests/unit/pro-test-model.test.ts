import { describe, expect, it } from 'vitest';
import { analyzeProConfig } from '../../src/web/components/templates/pro/pro-editor-model';
import type { ProStructure } from '../../src/web/components/templates/pro/pro-editor-model';
import {
  parseProTestTarget,
  resolveProTestDns,
  resolveProTestRoute,
  ruleNodeId,
  runProTest,
  type ProTestOptions,
  type ProTestResult,
} from '../../src/web/components/templates/pro/pro-test-model';
import { buildStructureGraph } from '../../src/web/components/templates/pro/structure-model';

/**
 * B4-W9c unit tests for the domain test's pure model (design §5.2).
 *
 * Every supported rule type, logical rules, fake-ip-filter, nameserver-policy, the
 * 「无法离线判断」 branches for GEOIP / GEOSITE / remote and mrs rule sets, MATCH fallback,
 * the destination walk, and the highlight ids shared with the W9b structure diagram.
 * Expected values are written out explicitly — no snapshots.
 */

const DNS_BLOCK = `dns:
  enable: true
  enhanced-mode: fake-ip
  nameserver:
    - 223.5.5.5
    - https://dns.alidns.com/dns-query
  nameserver-policy:
    '+.corp.example':
      - 10.0.0.1
    'corp.example':
      - 10.0.0.2
    'geosite:cn':
      - 119.29.29.29
  fake-ip-filter:
    - '+.lan'
    - '*.internal'
    - 'geosite:private'
  proxy-server-nameserver:
    - 114.114.114.114
  respect-rules: true`;

const PROXIES_BLOCK = `proxies:
  - name: 日本 01
    type: ss
    server: 1.2.3.4
    port: 443
proxy-providers:
  main:
    type: http
    url: https://example.com/subscription
    interval: 3600`;

const GROUPS_BLOCK = `proxy-groups:
  - name: 香港
    type: url-test
    use:
      - main
    filter: "(?i)香港"
  - name: 主选择
    type: select
    proxies:
      - 香港
      - DIRECT
  - name: 手动
    type: select
    proxies:
      - 主选择
      - REJECT
  - name: 空池
    type: select
  - name: 直连别名
    type: select
    proxies:
      - DIRECT
  - name: 订阅池
    type: select
    use:
      - main`;

const RULE_PROVIDERS_BLOCK = `rule-providers:
  inline-domains:
    type: inline
    behavior: domain
    payload:
      - 'ads.example.net'
      - 'keyword:tracker'
  inline-classical:
    type: inline
    behavior: classical
    payload:
      - 'DOMAIN-KEYWORD,pixel'
  remote-domains:
    type: http
    behavior: domain
    url: https://example.com/rules.yaml
  mrs-domains:
    type: http
    behavior: domain
    format: mrs
    url: https://example.com/rules.mrs`;

const BASE = `${DNS_BLOCK}\n${PROXIES_BLOCK}\n${GROUPS_BLOCK}\n${RULE_PROVIDERS_BLOCK}`;

function buildYaml(rules: string[], blocks = { dns: DNS_BLOCK, groups: GROUPS_BLOCK }): string {
  return `${blocks.dns}\n${PROXIES_BLOCK}\n${blocks.groups}\n${RULE_PROVIDERS_BLOCK}\nrules:\n${rules
    .map((rule) => `  - ${rule}`)
    .join('\n')}\n`;
}

function analysisFor(rules: string[], blocks?: { dns: string; groups: string }) {
  const analysis = analyzeProConfig(buildYaml(rules, blocks));
  expect(analysis.syntaxErrors).toEqual([]);
  return analysis;
}

function structureFor(rules: string[], blocks?: { dns: string; groups: string }): ProStructure {
  return analysisFor(rules, blocks).structure;
}

function run(rules: string[], input: string, options: ProTestOptions = {}, blocks?: { dns: string; groups: string }) {
  const result = runProTest(structureFor(rules, blocks), input, options);
  expect(result).not.toBeNull();
  return result as ProTestResult;
}

describe('B4-W9c domain test: input parsing', () => {
  it('recognizes domains, URLs, IPv4, IPv6 and explicit ports', () => {
    expect(parseProTestTarget('  API.OpenAI.com. ')).toMatchObject({
      kind: 'domain',
      host: 'api.openai.com',
      ip: null,
    });
    expect(parseProTestTarget('https://x.example/a/b?c=1')).toMatchObject({
      kind: 'url',
      host: 'x.example',
      url: 'https://x.example/a/b?c=1',
      dstPort: 443,
    });
    expect(parseProTestTarget('example.com:8443')).toMatchObject({ kind: 'domain', dstPort: 8443 });
    expect(parseProTestTarget('1.2.3.4')).toMatchObject({ kind: 'ipv4', ip: '1.2.3.4', host: null });
    expect(parseProTestTarget('[2001:db8::1]:443')).toMatchObject({
      kind: 'ipv6',
      ip: '2001:db8::1',
      ipv6: true,
      dstPort: 443,
    });
    expect(parseProTestTarget('2001:db8::2')).toMatchObject({ kind: 'ipv6', ipv6: true });
    // Empty box → nothing to simulate.
    expect(parseProTestTarget('   ')).toBeNull();
  });
});

describe('B4-W9c domain test: DNS path', () => {
  it('matches the first nameserver-policy key for a domain', () => {
    const policy = run(['MATCH,主选择'], 'a.corp.example');
    // `+.corp.example` comes first in the file, and `strict` order decides the winner.
    expect(policy.dns).toMatchObject({
      present: true,
      enabled: true,
      enhancedMode: 'fake-ip',
      policyKey: '+.corp.example',
      policyServers: ['10.0.0.1'],
      nameserverSource: 'policy',
      defaultServers: ['223.5.5.5', 'https://dns.alidns.com/dns-query'],
      proxyServerNameserver: ['114.114.114.114'],
      respectRules: true,
    });
  });

  it('falls back to the default nameserver when no policy key matches', () => {
    const noPolicyDns = `dns:
  enable: true
  enhanced-mode: redir-host
  nameserver:
    - 223.5.5.5
  fake-ip-filter:
    - '+.lan'`;
    const result = run(['MATCH,主选择'], 'a.example', {}, { dns: noPolicyDns, groups: GROUPS_BLOCK });
    expect(result.dns).toMatchObject({
      nameserverSource: 'default',
      policyKey: null,
      defaultServers: ['223.5.5.5'],
      fakeIpStatus: 'none',
    });
  });

  it('marks data-backed nameserver-policy keys as undecidable, not as "no match"', () => {
    const result = run(['MATCH,主选择'], 'unrelated.example');
    expect(result.dns.nameserverSource).toBe('unknown');
    expect(result.dns.policyUnknownKeys).toEqual(['geosite:cn']);
    expect(result.dns.policyKey).toBeNull();
  });

  it('reports fake-ip, fake-ip-filter hits and filter entries that need data', () => {
    expect(run(['MATCH,主选择'], 'printer.lan').dns).toMatchObject({
      fakeIpStatus: 'filtered',
      fakeIpFilterEntry: '+.lan',
    });
    expect(run(['MATCH,主选择'], 'nas.internal').dns.fakeIpFilterEntry).toBe('*.internal');
    // `geosite:private` cannot be read offline, so "not filtered" is not certain either.
    const unknown = run(['MATCH,主选择'], 'a.example').dns;
    expect(unknown.fakeIpStatus).toBe('unknown');
    expect(unknown.fakeIpFilterUnknownEntry).toBe('geosite:private');

    const cleanDns = `dns:\n  enhanced-mode: fake-ip\n  nameserver:\n    - 223.5.5.5\n  fake-ip-filter:\n    - '+.lan'`;
    const applied = run(['MATCH,主选择'], 'a.example', {}, { dns: cleanDns, groups: GROUPS_BLOCK }).dns;
    expect(applied.fakeIpStatus).toBe('applied');
    expect(applied.fakeIpFilterUnknownEntry).toBeNull();
  });

  it('skips DNS for IP inputs and when the dns section is missing', () => {
    const structure = structureFor(['MATCH,主选择']);
    expect(runProTest(structure, '1.2.3.4')!.dns).toMatchObject({ querySkipped: true, nameserverSource: 'skipped' });

    const noDns = analyzeProConfig(
      'proxy-groups:\n  - name: 仅兜底\n    type: select\n    proxies:\n      - DIRECT\nrules:\n  - MATCH,仅兜底\n',
    );
    expect(noDns.structure.dns.present).toBe(false);
    expect(resolveProTestDns(parseProTestTarget('a.example')!, noDns.structure.dns)).toMatchObject({
      present: false,
      fakeIpStatus: 'none',
      nameserverSource: 'skipped',
    });
  });
});

describe('B4-W9c domain test: rule matching', () => {
  it('stops at the first match and lists the skipped rules with their reasons', () => {
    const result = run(
      [
        'DOMAIN,exact.example.com,主选择',
        'DOMAIN-SUFFIX,example.com,主选择',
        'DOMAIN-KEYWORD,ads,主选择',
        'MATCH,手动',
      ],
      'a.example.com',
    );
    expect(result.match).toMatchObject({ type: 'DOMAIN-SUFFIX', value: 'example.com', target: '主选择' });
    expect(result.certainty).toBe('certain');
    expect(result.steps.map((step) => step.status)).toEqual(['skipped', 'matched']);
    expect(result.skipped.map((step) => step.reason)).toEqual(['value-mismatch']);
    // Nothing after the match is evaluated.
    expect(result.steps).toHaveLength(2);
  });

  it('matches DOMAIN, DOMAIN-SUFFIX, DOMAIN-KEYWORD and DOMAIN-REGEX', () => {
    expect(run(['DOMAIN,exact.example.com,手动', 'MATCH,主选择'], 'exact.example.com').match?.target).toBe('手动');
    expect(run(['DOMAIN-SUFFIX,example.com,手动', 'MATCH,主选择'], 'ads.example.com').match?.target).toBe('手动');
    expect(run(['DOMAIN-KEYWORD,adserver,手动', 'MATCH,主选择'], 'cdn.adserver.net').match?.target).toBe('手动');
    expect(run(['DOMAIN-REGEX,^r[0-9]+\\.example\\.org$,手动', 'MATCH,主选择'], 'r42.example.org').match?.target).toBe(
      '手动',
    );
  });

  it('treats domain rules as type mismatches for IP inputs and matches IP-CIDR instead', () => {
    const result = run(['DOMAIN,example.com,手动', 'IP-CIDR,1.2.3.0/24,主选择', 'MATCH,手动'], '1.2.3.9');
    expect(result.steps[0]).toMatchObject({ status: 'skipped', reason: 'type-mismatch' });
    expect(result.match).toMatchObject({ type: 'IP-CIDR', target: '主选择' });
  });

  it('never guesses a domain-to-IP lookup, but honours no-resolve', () => {
    const noResolve = run(['IP-CIDR,1.2.3.0/24,手动,no-resolve', 'MATCH,主选择'], 'a.example.com');
    expect(noResolve.steps[0]).toMatchObject({ status: 'skipped', reason: 'no-resolve' });
    expect(noResolve.match?.target).toBe('主选择');

    const resolves = run(['IP-CIDR,1.2.3.0/24,手动', 'MATCH,主选择'], 'a.example.com');
    expect(resolves.steps[0]).toMatchObject({ status: 'unknown', reason: 'need-dns' });
    expect(resolves.certainty).toBe('conditional');
    expect(resolves.uncertain).toBe(1);
    expect(resolves.match?.target).toBe('主选择');
  });

  it('asks for source addresses and source ports it cannot know', () => {
    const srcIp = run(['SRC-IP-CIDR,192.168.0.0/16,手动', 'MATCH,主选择'], 'a.example.com');
    expect(srcIp.steps[0]).toMatchObject({ status: 'unknown', reason: 'need-input', missing: 'src-ip' });
    const srcPort = run(['SRC-PORT,1234,手动', 'MATCH,主选择'], 'a.example.com');
    expect(srcPort.steps[0]).toMatchObject({ status: 'unknown', reason: 'need-input', missing: 'src-port' });
  });

  it('uses the destination port from the URL or from the optional field', () => {
    expect(run(['DST-PORT,8443,手动', 'MATCH,主选择'], 'https://a.example:8443/x').match?.target).toBe('手动');
    expect(run(['DST-PORT,8443,手动', 'MATCH,主选择'], 'a.example', { dstPort: 8443 }).match?.target).toBe('手动');
    expect(run(['DST-PORT,8443,手动', 'MATCH,主选择'], 'a.example').steps[0]).toMatchObject({
      status: 'unknown',
      reason: 'need-input',
      missing: 'dst-port',
    });
  });

  it('only judges PROCESS-NAME and NETWORK when the user typed them', () => {
    expect(run(['PROCESS-NAME,Telegram,手动', 'MATCH,主选择'], 'a.example').steps[0]).toMatchObject({
      status: 'unknown',
      missing: 'process',
    });
    expect(
      run(['PROCESS-NAME,Telegram,手动', 'MATCH,主选择'], 'a.example', { processName: 'telegram' }).match?.target,
    ).toBe('手动');
    expect(
      run(['PROCESS-NAME,Telegram,手动', 'MATCH,主选择'], 'a.example', { processName: 'Chrome' }).steps[0].status,
    ).toBe('skipped');

    expect(run(['NETWORK,udp,手动', 'MATCH,主选择'], 'a.example', { network: 'udp' }).match?.target).toBe('手动');
    expect(run(['NETWORK,udp,手动', 'MATCH,主选择'], 'a.example').steps[0]).toMatchObject({
      status: 'unknown',
      missing: 'network',
    });
  });

  it('matches URL-REGEX against the URL (or the https form of a bare domain)', () => {
    expect(run(['URL-REGEX,^https://secure\\.test/,手动', 'MATCH,主选择'], 'https://secure.test/a').match?.target).toBe(
      '手动',
    );
    expect(run(['URL-REGEX,^https://secure\\.test,手动', 'MATCH,主选择'], 'secure.test').match?.target).toBe('手动');
    expect(run(['URL-REGEX,^https://secure\\.test/,手动', 'MATCH,主选择'], 'other.test').steps[0].status).toBe(
      'skipped',
    );
  });
});

describe('B4-W9c domain test: logical rules', () => {
  it('matches AND only when every condition holds', () => {
    const hit = run(['AND,((DOMAIN-SUFFIX,corp.example),(NETWORK,tcp)),手动', 'MATCH,主选择'], 'vpn.corp.example', {
      network: 'tcp',
    });
    expect(hit.match).toMatchObject({ type: 'AND', target: '手动' });
    expect(hit.match?.expression).toBe('AND,(DOMAIN-SUFFIX,corp.example,NETWORK,tcp)');

    const miss = run(['AND,((DOMAIN-SUFFIX,corp.example),(NETWORK,udp)),手动', 'MATCH,主选择'], 'vpn.corp.example', {
      network: 'tcp',
    });
    expect(miss.steps[0]).toMatchObject({ status: 'skipped', reason: 'logic-false' });
  });

  it('matches OR when one condition holds and NOT when the inner condition fails', () => {
    const or = run(['OR,((DOMAIN-SUFFIX,x.example),(DOMAIN-SUFFIX,y.example)),手动', 'MATCH,主选择'], 'www.y.example');
    expect(or.match?.type).toBe('OR');

    const not = run(['NOT,((DOMAIN-SUFFIX,not.example)),手动', 'MATCH,主选择'], 'stay.example');
    expect(not.match?.type).toBe('NOT');

    const notMiss = run(['NOT,((DOMAIN-SUFFIX,stay.example)),手动', 'MATCH,主选择'], 'stay.example');
    expect(notMiss.steps[0]).toMatchObject({ status: 'skipped', reason: 'logic-false' });
  });

  it('keeps the logical rule undecidable when one branch needs data', () => {
    const result = run(['AND,((DOMAIN-SUFFIX,corp.example),(GEOIP,CN)),手动', 'MATCH,主选择'], 'vpn.corp.example');
    expect(result.steps[0]).toMatchObject({ status: 'unknown', reason: 'need-data', target: '手动' });
    expect(result.certainty).toBe('conditional');
  });
});

describe('B4-W9c domain test: what cannot be decided offline', () => {
  it('reports GEOSITE / GEOIP / remote and mrs rule sets as undecidable with a branch', () => {
    const result = run(
      [
        'GEOSITE,cn,手动',
        'GEOIP,CN,手动',
        'RULE-SET,remote-domains,手动',
        'RULE-SET,mrs-domains,手动',
        'DOMAIN-SUFFIX,example.com,主选择',
        'MATCH,主选择',
      ],
      'a.example.com',
    );
    expect(result.steps.slice(0, 4)).toEqual([
      expect.objectContaining({ type: 'GEOSITE', status: 'unknown', reason: 'need-data', target: '手动' }),
      expect.objectContaining({ type: 'GEOIP', status: 'unknown', reason: 'need-data', target: '手动' }),
      expect.objectContaining({
        type: 'RULE-SET',
        provider: 'remote-domains',
        status: 'unknown',
        reason: 'need-data',
        detail: 'remote',
      }),
      expect.objectContaining({ type: 'RULE-SET', status: 'unknown', detail: 'mrs' }),
    ]);
    // The branch destination is still known: 「若命中则去向 手动」.
    expect(result.steps[0].target).toBe('手动');
    expect(result.certainty).toBe('conditional');
    expect(result.uncertain).toBe(4);
    expect(result.match?.target).toBe('主选择');
  });

  it('checks inline rule-provider payloads offline', () => {
    const domain = run(['RULE-SET,inline-domains,手动', 'MATCH,主选择'], 'img.ads.example.net');
    expect(domain.match).toMatchObject({
      type: 'RULE-SET',
      provider: 'inline-domains',
      target: '手动',
      detail: 'ads.example.net',
    });
    expect(run(['RULE-SET,inline-domains,手动', 'MATCH,主选择'], 'the-tracker.example').match).toMatchObject({
      type: 'RULE-SET',
      detail: 'keyword:tracker',
    });
    expect(run(['RULE-SET,inline-classical,手动', 'MATCH,主选择'], 'cdn.pixel.example').match).toMatchObject({
      type: 'RULE-SET',
      detail: 'DOMAIN-KEYWORD,pixel',
    });
    expect(run(['RULE-SET,inline-domains,手动', 'MATCH,主选择'], 'clean.example').steps[0]).toMatchObject({
      status: 'skipped',
      reason: 'value-mismatch',
    });
  });

  it('falls back to MATCH and reports when nothing matches at all', () => {
    const fallback = run(['DOMAIN-SUFFIX,only.example,手动', 'MATCH,主选择'], 'other.example');
    expect(fallback.match).toMatchObject({ type: 'MATCH', target: '主选择' });
    expect(fallback.certainty).toBe('certain');

    const noFallback = run(['DOMAIN-SUFFIX,only.example,手动'], 'other.example');
    expect(noFallback.match).toBeNull();
    expect(noFallback.certainty).toBe('no-match');
    expect(noFallback.route.hops).toEqual([]);
    expect(noFallback.highlight).toEqual({ nodeIds: [], ruleLine: null });
  });

  it('separates "needs data" from "not simulated here" instead of guessing', () => {
    const geosite = run(['GEOSITE,cn,手动', 'MATCH,主选择'], 'a.example');
    expect(geosite.steps[0]).toMatchObject({ status: 'unknown', reason: 'need-data' });
    // USER-AGENT is not one of the inputs this page offers.
    const userAgent = run(['USER-AGENT,Telegram*,手动', 'MATCH,主选择'], 'a.example');
    expect(userAgent.steps[0]).toMatchObject({ status: 'unknown', reason: 'unsupported', target: '手动' });
  });
});

describe('B4-W9c domain test: destination walk', () => {
  it('follows select groups (first candidate) and explains automatic groups', () => {
    const result = run(['DOMAIN-SUFFIX,example.com,手动', 'MATCH,主选择'], 'a.example.com');
    const route = result.route;
    // 手动 (select) → 主选择 (select) → 香港 (url-test, chosen by speed)
    expect(route.hops.map((hop) => hop.name)).toEqual(['手动', '主选择', '香港']);
    expect(route.hops[0]).toMatchObject({ kind: 'group', groupType: 'select', selection: 'first' });
    expect(route.hops[0].candidates).toEqual(['主选择', 'REJECT']);
    // 香港 is a single-region filter group, so the importer turns it into a node pool.
    expect(route.hops[2]).toMatchObject({ kind: 'pool', name: '香港', selection: 'nodes-unknown' });
    expect(route.hops[2].candidates).toEqual([]);
    expect(route.terminal).toBeNull();
    expect(result.highlight.nodeIds).toHaveLength(4);
  });

  it('ends at builtin policies and at subscription providers', () => {
    const direct = run(['DOMAIN-SUFFIX,direct.example,直连别名', 'MATCH,主选择'], 'a.direct.example');
    expect(direct.route.hops.at(-1)).toMatchObject({ kind: 'builtin', name: 'DIRECT' });
    expect(direct.route.terminal).toBe('DIRECT');

    const slot = run(['DOMAIN-SUFFIX,prov.example,订阅池', 'MATCH,主选择'], 'a.prov.example');
    expect(slot.route.hops.at(-1)).toMatchObject({ kind: 'slot', name: 'main', selection: 'nodes-unknown' });
    expect(slot.route.nodesUnknown).toBe(true);
  });

  it('flags empty groups, missing targets and cycles instead of guessing', () => {
    const empty = resolveProTestRoute(structureFor(['MATCH,主选择']), '空池');
    expect(empty).toMatchObject({ empty: true, terminal: null });
    expect(empty.hops[0]).toMatchObject({ name: '空池', selection: 'empty' });

    const missing = resolveProTestRoute(structureFor(['MATCH,主选择']), '不存在的组');
    expect(missing.hops[0]).toMatchObject({ name: '不存在的组', selection: 'missing' });

    const structure = structureFor(['MATCH,主选择']);
    const primary = structure.groups.find((group) => group.name === '主选择');
    const manual = structure.groups.find((group) => group.name === '手动');
    expect(primary && manual).toBeTruthy();
    const looped: ProStructure = {
      ...structure,
      groups: structure.groups.map((group) =>
        group.name === '主选择'
          ? { ...group, candidates: [{ kind: 'card', cardId: manual!.cardId }] }
          : group.name === '手动'
            ? { ...group, candidates: [{ kind: 'card', cardId: primary!.cardId }] }
            : group,
      ),
    };
    const cycle = resolveProTestRoute(looped, '手动');
    expect(cycle.hops.at(-1)?.selection).toBe('cycle');
  });

  it('produces highlight ids that exist in the W9b structure graph', () => {
    const rules = [
      'DOMAIN-SUFFIX,example.com,手动',
      'RULE-SET,inline-domains,主选择',
      'GEOSITE,cn,香港',
      'MATCH,主选择',
    ];
    const analysis = analysisFor(rules);
    const graph = buildStructureGraph(analysis.structure, analysis.issues);

    for (const input of ['a.example.com', 'img.ads.example.net', 'anything.test']) {
      const result = runProTest(analysis.structure, input)!;
      expect(result.highlight.nodeIds.length).toBeGreaterThan(0);
      for (const id of result.highlight.nodeIds) {
        expect(graph.byId.has(id), `highlight id ${id} for ${input}`).toBe(true);
      }
      expect(ruleNodeId(analysis.structure, result.match!)).toBe(result.highlight.nodeIds[0]);
    }
  });
});
