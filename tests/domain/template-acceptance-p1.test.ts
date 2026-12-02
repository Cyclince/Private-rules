import { describe, expect, it } from 'vitest';
import { BUILTIN_POLICY_GROUP_MAP, buildStarterTemplate } from '../../src/builtin';
import { lintTemplate } from '../../src/domain/templates/lint';
import { probeTemplate } from '../../src/domain/templates/probe';
import { runProTest } from '../../src/domain/templates/route-sim';
import type { AppCard } from '../../src/shared/schemas/card';
import type { TemplateBody } from '../../src/shared/schemas/template';
import { analyzeProConfig } from '../../src/web/components/templates/pro/pro-editor-model';

describe('AGY-C1a5 P1 template acceptance tests', () => {
  describe('C-04: port rule three-valued logic when port is unspecified', () => {
    const cards: AppCard[] = [
      {
        id: 'non-standard-ports',
        slug: 'non-standard-ports',
        name: '非标端口直连',
        icon: 'port',
        category: 'system',
        stage: 'port',
        hidden: false,
        origin: 'builtin',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [
          {
            kind: 'inline',
            conditions: [
              {
                op: 'not',
                item: {
                  op: 'or',
                  items: [
                    { op: 'rule', rule: { type: 'DST-PORT', value: '80' } },
                    { op: 'rule', rule: { type: 'DST-PORT', value: '443' } },
                  ],
                },
              },
            ],
          },
        ],
      },
      {
        id: 'openai',
        slug: 'openai',
        name: 'OpenAI',
        icon: 'ai',
        category: 'ai',
        stage: 'app',
        hidden: false,
        origin: 'builtin',
        group: { type: 'select', candidates: [{ kind: 'slot', slotId: 'slot-main' }] },
        matchers: [
          { kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'openai.com' } }] },
        ],
      },
      {
        id: 'domestic',
        slug: 'domestic',
        name: '国内直连',
        icon: 'cn',
        category: 'domestic',
        stage: 'domestic',
        hidden: false,
        origin: 'builtin',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [
          { kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'baidu.com' } }] },
        ],
      },
      {
        id: 'cloudflare-ip',
        slug: 'cloudflare-ip',
        name: 'Cloudflare IP',
        icon: 'ip',
        category: 'network',
        stage: 'ip',
        hidden: false,
        origin: 'builtin',
        group: { type: 'select', candidates: [{ kind: 'slot', slotId: 'slot-main' }] },
        matchers: [
          {
            kind: 'inline',
            conditions: [{ op: 'rule', rule: { type: 'IP-CIDR', value: '1.1.1.1/32', options: { noResolve: true } } }],
          },
        ],
      },
    ];

    // Place non-standard-ports first with manualCardOrder: true to ensure it is evaluated first.
    const body: TemplateBody = {
      slots: [{ id: 'slot-main', name: '主力订阅', excludeInfo: true }],
      pools: [],
      regionGroups: [],
      cards: [
        { cardId: 'non-standard-ports', enabled: true },
        { cardId: 'openai', enabled: true },
        { cardId: 'domestic', enabled: true },
        { cardId: 'cloudflare-ip', enabled: true },
      ],
      manualCardOrder: true,
      groupMode: 'select',
      complexity: 'simple',
      final: { kind: 'builtin', id: 'DIRECT' },
      output: 'full',
      dns: { mode: 'fake-ip', customIpv4: [] },
      general: { testUrl: 'https://cp.cloudflare.com/generate_204', testIntervalSec: 300, ipv6: false },
      modules: [],
    };

    it('probeTemplate does not false-match NOT(OR(DST-PORT)) when port is omitted', () => {
      const openaiResult = probeTemplate({ target: 'chat.openai.com', body, cards });
      expect(openaiResult.cardId).toBe('openai');
      expect(openaiResult.unresolvedSources.some((item) => item.reason === 'missing-port')).toBe(true);

      const baiduResult = probeTemplate({ target: 'www.baidu.com', body, cards });
      expect(baiduResult.cardId).toBe('domestic');
      expect(baiduResult.unresolvedSources.some((item) => item.reason === 'missing-port')).toBe(true);

      const ipResult = probeTemplate({ target: '1.1.1.1', body, cards });
      expect(ipResult.cardId).toBe('cloudflare-ip');
      expect(ipResult.unresolvedSources.some((item) => item.reason === 'missing-port')).toBe(true);
    });

    it('probeTemplate matches non-standard-ports on port 8080 and skips on port 443', () => {
      const port8080 = probeTemplate({ target: 'chat.openai.com', body, cards, meta: { dstPort: 8080 } });
      expect(port8080.cardId).toBe('non-standard-ports');
      expect(port8080.unresolvedSources.some((item) => item.reason === 'missing-port')).toBe(false);

      const port443 = probeTemplate({ target: 'chat.openai.com', body, cards, meta: { dstPort: 443 } });
      expect(port443.cardId).toBe('openai');
      expect(port443.unresolvedSources.some((item) => item.reason === 'missing-port')).toBe(false);
    });

    it('route-sim handles NOT((OR((DST-PORT,80),(DST-PORT,443)))) with three-valued logic', () => {
      const yaml = [
        'proxy-groups:',
        '  - name: Proxy',
        '    type: select',
        '    proxies:',
        '      - DIRECT',
        'rules:',
        '  - NOT,((OR,((DST-PORT,80),(DST-PORT,443)))),DIRECT',
        '  - DOMAIN-SUFFIX,openai.com,Proxy',
        '  - DOMAIN-SUFFIX,baidu.com,DIRECT',
        '  - IP-CIDR,1.1.1.1/32,Proxy,no-resolve',
        '  - MATCH,Proxy',
      ].join('\n');

      const analysis = analyzeProConfig(yaml);
      expect(analysis.ok).toBe(true);

      const noPortOpenai = runProTest(analysis.structure, 'chat.openai.com');
      expect(noPortOpenai?.match?.target).toBe('Proxy');
      expect(noPortOpenai?.match?.value).toBe('openai.com');
      expect(noPortOpenai?.steps[0]).toMatchObject({ status: 'unknown', reason: 'need-input', missing: 'dst-port' });

      const noPortBaidu = runProTest(analysis.structure, 'www.baidu.com');
      expect(noPortBaidu?.match?.target).toBe('DIRECT');
      expect(noPortBaidu?.match?.value).toBe('baidu.com');

      const noPortIp = runProTest(analysis.structure, '1.1.1.1');
      expect(noPortIp?.match?.target).toBe('Proxy');
      expect(noPortIp?.match?.type).toBe('IP-CIDR');

      const port8080 = runProTest(analysis.structure, 'chat.openai.com', { dstPort: 8080 });
      expect(port8080?.match?.type).toBe('NOT');
      expect(port8080?.match?.target).toBe('DIRECT');

      const port443 = runProTest(analysis.structure, 'chat.openai.com', { dstPort: 443 });
      expect(port443?.steps[0]).toMatchObject({ status: 'skipped', reason: 'logic-false' });
      expect(port443?.match?.value).toBe('openai.com');
    });
  });

  describe('C-05: starter templates have zero stage-order-violation warnings', () => {
    it('reports 0 stage-order-violation issues for less, recommended, and all starter templates', () => {
      for (const tier of ['less', 'recommended', 'all'] as const) {
        const starter = buildStarterTemplate(tier);
        const report = lintTemplate({
          body: starter.baseBody,
          cards: BUILTIN_POLICY_GROUP_MAP,
        });
        const stageViolations = report.issues.filter((issue) => issue.code === 'stage-order-violation');
        expect(stageViolations).toHaveLength(0);
      }
    });

    it('reports stage-order-violation when manualCardOrder is true and stage order is inverted', () => {
      const starter = buildStarterTemplate('less');
      const invertedCards = [...starter.baseBody.cards].reverse();
      const report = lintTemplate({
        body: {
          ...starter.baseBody,
          manualCardOrder: true,
          cards: invertedCards,
        },
        cards: BUILTIN_POLICY_GROUP_MAP,
      });
      const stageViolations = report.issues.filter((issue) => issue.code === 'stage-order-violation');
      expect(stageViolations.length).toBeGreaterThan(0);
    });
  });

  describe('C-07: undeclared policy groups are flagged in issues and marked missing in route-sim', () => {
    it('flags MissingGroup in rules with line number and stops route walk with selection: missing', () => {
      const yaml = [
        'proxy-providers:',
        '  MainSub:',
        '    type: http',
        '    url: https://example.com/sub',
        'proxy-groups:',
        '  - name: TestGroup',
        '    type: select',
        '    use:',
        '      - MainSub',
        '  - name: BrokenGroup',
        '    type: select',
        '    proxies:',
        '      - NonExistentProxy',
        'rules:',
        '  - DOMAIN-SUFFIX,example.com,MissingGroup',
        '  - MATCH,TestGroup',
      ].join('\n');

      const analysis = analyzeProConfig(yaml);
      expect(analysis.ok).toBe(true);

      const ruleMissingIssue = analysis.issues.find(
        (issue) =>
          issue.severity === 'error' && issue.code === 'missing-group-ref' && issue.message.includes('MissingGroup'),
      );
      expect(ruleMissingIssue).toBeDefined();
      expect(ruleMissingIssue?.line).toBe(15);

      const proxyMissingIssue = analysis.issues.find(
        (issue) =>
          issue.severity === 'error' &&
          issue.code === 'missing-group-ref' &&
          issue.message.includes('NonExistentProxy'),
      );
      expect(proxyMissingIssue).toBeDefined();
      expect(proxyMissingIssue?.line).toBe(13);

      const sim = runProTest(analysis.structure, 'api.example.com');
      expect(sim).not.toBeNull();
      expect(sim?.match?.target).toBe('MissingGroup');
      expect(sim?.route.hops).toHaveLength(1);
      expect(sim?.route.hops[0]).toMatchObject({
        name: 'MissingGroup',
        selection: 'missing',
        candidates: [],
      });
      expect(sim?.route.terminal).toBeNull();
    });
  });
});
