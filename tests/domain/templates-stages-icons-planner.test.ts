import { describe, expect, it } from 'vitest';
import { BUILTIN_CARDS, BUILTIN_CATALOG, buildStarterTemplate } from '../../src/builtin';
import {
  STAGES,
  checkStageOrdering,
  compileLoon,
  compileMihomo,
  compileQuanx,
  compileShadowrocket,
  compileSingbox,
  compileStash,
  compileSurge,
  findInsertIndexForStage,
  inferCardStage,
  planRulesetReferences,
  recognizeGroupIcon,
  resolveTemplateCards,
  sortCardsByStage,
  type AppCard,
  type ResolvedTemplateCard,
} from '../../src/domain/templates';
import type { TemplateBody } from '../../src/shared/schemas/template';

describe('7-layer stage rule stratification', () => {
  it('defines all 7 stages in strict priority order', () => {
    expect(STAGES).toEqual(['pre-direct', 'app', 'proxy-fallback', 'ip', 'domestic', 'port', 'final']);
  });

  it('computes insertion indices and stable-sorts out-of-order cards', () => {
    const cards = [
      { cardId: 'lan-direct', enabled: true },
      { cardId: 'openai', enabled: true },
      { cardId: 'gfw-proxy', enabled: true },
      { cardId: 'domestic-direct', enabled: true },
      { cardId: 'final-fallback', enabled: true },
    ];

    expect(findInsertIndexForStage(cards, BUILTIN_CARDS, 'pre-direct')).toBe(1);
    expect(findInsertIndexForStage(cards, BUILTIN_CARDS, 'app')).toBe(2);
    expect(findInsertIndexForStage(cards, BUILTIN_CARDS, 'ip')).toBe(3);
    expect(findInsertIndexForStage(cards, BUILTIN_CARDS, 'port')).toBe(4);

    // Move an IP card before an app card and verify violation detection + stable sort
    const outOfOrder = [
      { cardId: 'lan-direct', enabled: true },
      { cardId: 'proxy-ip', enabled: true },
      { cardId: 'openai', enabled: true },
      { cardId: 'youtube', enabled: true },
      { cardId: 'domestic-direct', enabled: true },
    ];
    const violations = checkStageOrdering(outOfOrder, BUILTIN_CARDS);
    expect(violations).toHaveLength(2);
    expect(violations.map((v) => v.cardId)).toEqual(['openai', 'youtube']);

    const sorted = sortCardsByStage(outOfOrder, BUILTIN_CARDS);
    expect(sorted.map((c) => c.cardId)).toEqual(['lan-direct', 'openai', 'youtube', 'proxy-ip', 'domestic-direct']);
    expect(checkStageOrdering(sorted, BUILTIN_CARDS)).toEqual([]);
  });

  it('infers stages for imported cards from matchers and metadata', () => {
    expect(
      inferCardStage({
        slug: 'my-cn',
        name: 'China',
        category: 'domestic',
        matchers: [{ kind: 'geosite', name: 'cn' }],
      }).stage,
    ).toBe('domestic');

    expect(
      inferCardStage({
        slug: 'tg-ip',
        name: 'TG IP',
        category: 'other',
        matchers: [{ kind: 'geoip', name: 'telegram', noResolve: true }],
      }).stage,
    ).toBe('ip');

    expect(
      inferCardStage({
        slug: 'weird-ports',
        name: 'Ports',
        category: 'other',
        matchers: [{ kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DST-PORT', value: '8443' } }] }],
      }).stage,
    ).toBe('port');

    expect(
      inferCardStage({
        slug: 'mystery',
        name: 'Mystery Group',
        category: 'other',
        matchers: [],
      }),
    ).toMatchObject({ stage: 'app', confident: false });
  });

  it('infers stage for stage-less custom cards across all 15 N3 categories', () => {
    expect(
      inferCardStage({
        slug: 'custom-privacy',
        name: 'Custom Privacy',
        category: 'privacy',
        matchers: [],
      }),
    ).toMatchObject({ stage: 'pre-direct', confident: true });

    const appCategories = [
      'ai',
      'streaming',
      'regional-streaming',
      'music',
      'social',
      'gaming',
      'developer',
      'cloud-office',
      'apple',
      'finance',
      'shopping',
    ] as const;

    for (const category of appCategories) {
      expect(
        inferCardStage({
          slug: `custom-${category}`,
          name: `Custom ${category}`,
          category,
          matchers: [],
        }),
      ).toMatchObject({ stage: 'app', confident: true });
    }

    // base / other fall back conservatively when no matcher or keyword hints exist
    expect(
      inferCardStage({
        slug: 'custom-base',
        name: 'Custom Base',
        category: 'base',
        matchers: [],
      }),
    ).toMatchObject({ stage: 'app', confident: false });

    expect(
      inferCardStage({
        slug: 'custom-other',
        name: 'Custom Other',
        category: 'other',
        matchers: [],
      }),
    ).toMatchObject({ stage: 'app', confident: false });

    // domestic keeps existing handling: falls back when empty, infers 'domestic' when matchers exist
    expect(
      inferCardStage({
        slug: 'custom-domestic-empty',
        name: 'Custom Site',
        category: 'domestic',
        matchers: [],
      }),
    ).toMatchObject({ stage: 'app', confident: false });

    expect(
      inferCardStage({
        slug: 'custom-domestic',
        name: 'Custom Domestic',
        category: 'domestic',
        matchers: [
          {
            kind: 'remote',
            url: 'https://rules.example/custom-domestic.txt',
            behavior: 'domain',
            format: 'text',
          },
        ],
      }),
    ).toMatchObject({ stage: 'domestic', confident: true });
  });
});

describe('strategy group icon recognition (§10.9 priority)', () => {
  const samplePack = [
    { name: 'ChatGPT', url: 'https://icons.example/chatgpt.png' },
    { name: 'YouTube', url: 'https://icons.example/youtube.png' },
    { name: 'Hong Kong', url: 'https://icons.example/hk.png' },
    { name: 'Auto', url: 'https://icons.example/auto.png' },
    { name: 'Telegram', url: 'https://icons.example/telegram.png' },
  ];

  it('prioritizes embedded emoji first while still linking semantic pack icons', () => {
    const res = recognizeGroupIcon({ name: '🚀 OpenAI ChatGPT' }, samplePack);
    expect(res.source).toBe('emoji');
    expect(res.emoji).toBe('🚀');
    expect(res.packIcon?.name).toBe('ChatGPT');
  });

  it('falls through service -> region -> role -> matcher in order', () => {
    expect(recognizeGroupIcon({ name: 'YouTube Video' }, samplePack)).toMatchObject({
      source: 'service',
      key: 'youtube',
      packIcon: { name: 'YouTube' },
    });

    expect(recognizeGroupIcon({ name: '香港高速节点' }, samplePack)).toMatchObject({
      source: 'region',
      key: 'hk',
      emoji: '🇭🇰',
      packIcon: { name: 'Hong Kong' },
    });

    expect(recognizeGroupIcon({ name: 'Custom Group', groupType: 'url-test' }, samplePack)).toMatchObject({
      source: 'role',
      key: 'auto',
      packIcon: { name: 'Auto' },
    });

    expect(
      recognizeGroupIcon({ name: 'My Custom Rules', matchers: [{ kind: 'geosite', name: 'telegram' }] }, samplePack),
    ).toMatchObject({
      source: 'matcher',
      key: 'telegram',
      packIcon: { name: 'Telegram' },
    });
  });
});

describe('ruleset reference planner (deduplication & client strategies)', () => {
  function makeResolvedCard(card: AppCard): ResolvedTemplateCard {
    return {
      cardId: card.id,
      enabled: true,
      effective: card,
      effectiveGroupType: card.group.type,
      hasOverrides: false,
    };
  }

  it('deduplicates identical remote rulesets referenced by multiple cards and catalog entries', () => {
    const sharedUrl =
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/rule/Custom_Direct.list';

    const cardA = makeResolvedCard({
      id: 'card-a',
      slug: 'card-a',
      name: 'Card A',
      category: 'domestic',
      stage: 'pre-direct',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [{ kind: 'catalog', entryId: 'domestic-direct-custom', updateIntervalSec: 7200 }],
    });

    const cardB = makeResolvedCard({
      id: 'card-b',
      slug: 'card-b',
      name: 'Card B',
      category: 'domestic',
      stage: 'pre-direct',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [{ kind: 'remote', url: sharedUrl, behavior: 'classical', format: 'text', updateIntervalSec: 1800 }],
    });

    const plan = planRulesetReferences({
      cards: [cardA, cardB],
      client: 'mihomo',
      catalogIndex: BUILTIN_CATALOG,
    });

    expect(plan.providers).toHaveLength(1);
    expect(plan.providers[0].referencedBy).toEqual(['card-a', 'card-b']);
    expect(plan.providers[0].updateIntervalSec).toBe(1800);
    expect(plan.bindings).toHaveLength(2);
    expect(plan.bindings[0].providerIds).toEqual(plan.bindings[1].providerIds);
  });

  it('routes MetaCubeX catalog entries through geosite/geoip planning across all 7 clients with no-resolve and preserves rule order', () => {
    const baseCards: AppCard[] = [
      {
        id: 'card-before',
        slug: 'card-before',
        name: 'Before',
        category: 'other',
        stage: 'app',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [{ kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN', value: 'first.test' } }] }],
      },
      {
        id: 'card-telegram',
        slug: 'card-telegram',
        name: 'Telegram Cat',
        category: 'social',
        stage: 'app',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [{ kind: 'catalog', entryId: 'social-telegram' }],
      },
      {
        id: 'card-steam-cn',
        slug: 'card-steam-cn',
        name: 'Steam CN Cat',
        category: 'gaming',
        stage: 'app',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [{ kind: 'catalog', entryId: 'gaming-steam-cn' }],
      },
      {
        id: 'card-cn-ip',
        slug: 'card-cn-ip',
        name: 'CN IP Cat',
        category: 'domestic',
        stage: 'domestic',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [{ kind: 'catalog', entryId: 'domestic-china-ip' }],
      },
    ];
    const body: TemplateBody = {
      slots: [],
      regionGroups: [],
      cards: baseCards.map((c) => ({ cardId: c.id, enabled: true })),
      groupMode: 'select',
      final: { kind: 'builtin', id: 'DIRECT' },
      output: 'full',
      dns: { mode: 'fake-ip' },
      modules: [],
    };
    const common = {
      body,
      cards: baseCards,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://rules.example.com',
      generatedAt: '2026-01-01T00:00:00.000Z',
      applyModules: false,
    };

    const rawMetacubexListRe =
      /https:\/\/raw\.githubusercontent\.com\/MetaCubeX\/meta-rules-dat\/[^,\s]+\/(?:geosite|geoip)\/[^,\s]+\.list/;

    // 1) Surge: self-hosted geosite RULE-SET + native GEOIP with no-resolve, never raw MetaCubeX .list
    const surgeOut = compileSurge(common).content;
    expect(surgeOut).not.toMatch(rawMetacubexListRe);
    expect(surgeOut).toContain('RULE-SET,https://rules.example.com/rules/geosite-telegram-surge.list,Telegram Cat');
    expect(surgeOut).toContain('GEOIP,TELEGRAM,Telegram Cat,no-resolve');
    expect(surgeOut).toContain('RULE-SET,https://rules.example.com/rules/geosite-steam%40cn-surge.list,Steam CN Cat');
    expect(surgeOut).toContain('GEOIP,CN,CN IP Cat,no-resolve');
    expect(surgeOut.indexOf('DOMAIN,first.test,Before')).toBeLessThan(
      surgeOut.indexOf('RULE-SET,https://rules.example.com/rules/geosite-telegram-surge.list'),
    );
    expect(surgeOut.indexOf('GEOIP,TELEGRAM,Telegram Cat,no-resolve')).toBeLessThan(
      surgeOut.indexOf('RULE-SET,https://rules.example.com/rules/geosite-steam%40cn-surge.list'),
    );

    // 2) Loon: self-hosted geosite + native GEOIP with no-resolve, never raw MetaCubeX .list
    const loonOut = compileLoon({ ...common, experimentalFullConfig: true }).content;
    expect(loonOut).not.toMatch(rawMetacubexListRe);
    expect(loonOut).toContain('https://rules.example.com/rules/geosite-telegram-loon.list');
    expect(loonOut).toContain('GEOIP,TELEGRAM,Telegram Cat,no-resolve');
    expect(loonOut).toContain('https://rules.example.com/rules/geosite-steam%40cn-loon.list');
    expect(loonOut).toContain('GEOIP,CN,CN IP Cat,no-resolve');

    // 3) Quantumult X: self-hosted geosite + native lowercase geoip, never raw MetaCubeX .list
    const qxOut = compileQuanx({ ...common, experimentalFullConfig: true }).content;
    expect(qxOut).not.toMatch(rawMetacubexListRe);
    expect(qxOut).toContain('https://rules.example.com/rules/geosite-telegram-qx.list');
    expect(qxOut).toContain('geoip, telegram, Telegram Cat');
    expect(qxOut).toContain('https://rules.example.com/rules/geosite-steam%40cn-qx.list');
    expect(qxOut).toContain('geoip, cn, CN IP Cat');

    // 4) Shadowrocket: self-hosted geosite RULE-SET + native GEOIP with no-resolve, never raw MetaCubeX .list
    const srOut = compileShadowrocket(common).content;
    expect(srOut).not.toMatch(rawMetacubexListRe);
    expect(srOut).toContain('RULE-SET,https://rules.example.com/rules/geosite-telegram-shadowrocket.list,Telegram Cat');
    expect(srOut).toContain('GEOIP,TELEGRAM,Telegram Cat,no-resolve');
    expect(srOut).toContain(
      'RULE-SET,https://rules.example.com/rules/geosite-steam%40cn-shadowrocket.list,Steam CN Cat',
    );
    expect(srOut).toContain('GEOIP,CN,CN IP Cat,no-resolve');

    // 5) Mihomo: native GEOSITE / mrs + GEOIP/mrs with no-resolve
    const mihomoOut = compileMihomo(common).content;
    expect(mihomoOut).not.toMatch(rawMetacubexListRe);
    expect(mihomoOut).toContain('RULE-SET,geosite-telegram,Telegram Cat');
    expect(mihomoOut).toContain('RULE-SET,geoip-telegram,Telegram Cat,no-resolve');
    expect(mihomoOut).toContain('GEOSITE,steam@cn,Steam CN Cat');
    expect(mihomoOut).toContain('RULE-SET,geoip-cn,CN IP Cat,no-resolve');

    // 6) Stash: native GEOSITE + GEOIP with no-resolve
    const stashOut = compileStash(common).content;
    expect(stashOut).not.toMatch(rawMetacubexListRe);
    expect(stashOut).toContain('GEOSITE,telegram,Telegram Cat');
    expect(stashOut).toContain('GEOIP,TELEGRAM,Telegram Cat,no-resolve');
    expect(stashOut).toContain('GEOSITE,steam@cn,Steam CN Cat');
    expect(stashOut).toContain('GEOIP,CN,CN IP Cat,no-resolve');

    // 7) sing-box: hosted MetaCubeX .srs rule_set for both geosite and geoip
    const singboxJson = JSON.parse(compileSingbox(common).content) as {
      route: { rule_set: Array<{ tag: string; url: string }>; rules: Array<Record<string, unknown>> };
    };
    const ruleSetUrls = singboxJson.route.rule_set.map((r) => r.url);
    expect(ruleSetUrls).toContain(
      'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geosite/telegram.srs',
    );
    expect(ruleSetUrls).toContain(
      'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geoip/telegram.srs',
    );
    expect(ruleSetUrls).toContain(
      'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geosite/steam%40cn.srs',
    );
    expect(ruleSetUrls).toContain('https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geoip/cn.srs');
  });

  it('splits self-hosted rulesets in Domain -> Classical -> IP order and deduplicates repeated geosite on Surge', () => {
    const card1 = makeResolvedCard({
      id: 'custom-rs',
      slug: 'custom-rs',
      name: 'Custom Ruleset',
      category: 'other',
      stage: 'app',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [
        { kind: 'ruleset', ruleSetId: 'my-work' },
        { kind: 'geosite', name: 'openai' },
      ],
    });
    const card2 = makeResolvedCard({
      id: 'dup-geo',
      slug: 'dup-geo',
      name: 'Dup Geo',
      category: 'ai',
      stage: 'app',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [{ kind: 'geosite', name: 'OPENAI' }],
    });

    const plan = planRulesetReferences({
      cards: [card1, card2],
      client: 'surge',
      baseUrl: 'https://rules.example.com',
      rulesetBehaviors: new Map([['my-work', { ipcidr: 5, domain: 10, classical: 3 }]]),
    });

    // Ruleset split strictly follows Domain -> Classical -> IP
    const rsProviders = plan.providers.filter((p) => p.source.kind === 'ruleset');
    expect(rsProviders.map((p) => p.behavior)).toEqual(['domain', 'classical', 'ipcidr']);
    expect(plan.bindings[0].providerIds).toEqual(rsProviders.map((p) => p.id));

    // Surge has no native GEOSITE: both `openai` and `OPENAI` share ONE self-hosted provider
    const geositeProviders = plan.providers.filter((p) => p.source.kind === 'geosite-hosted');
    expect(geositeProviders).toHaveLength(1);
    expect(geositeProviders[0].referencedBy).toEqual(['custom-rs', 'dup-geo']);
  });

  it('marks remote providers preceding inline rules as inlineForPriority on Loon and Quantumult X', () => {
    const heavy = buildStarterTemplate('heavy');
    const heavyWithCustomDirect = {
      ...structuredClone(heavy.baseBody),
      cards: [{ cardId: 'custom-direct', enabled: true }, ...heavy.baseBody.cards],
    };
    const resolved = resolveTemplateCards(heavyWithCustomDirect, BUILTIN_CARDS);

    // `custom-direct` (catalog remote in pro-ext) precedes `non-standard-ports` (inline port rule)
    const loonPlan = planRulesetReferences({
      cards: resolved.cards,
      client: 'loon',
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://rules.example.com',
    });

    const customDirectBinding = loonPlan.bindings.find((b) => b.cardId === 'custom-direct');
    expect(customDirectBinding?.inlinedForPriority).toBe(true);
    expect(loonPlan.warnings.some((w) => w.code === 'REMOTE_INLINED_FOR_LOCAL_FIRST_CLIENT')).toBe(true);

    // Mihomo does NOT need to inline remote lists before inline rules
    const mihomoPlan = planRulesetReferences({
      cards: resolved.cards,
      client: 'mihomo',
      catalogIndex: BUILTIN_CATALOG,
    });
    expect(mihomoPlan.bindings.find((b) => b.cardId === 'custom-direct')?.inlinedForPriority).toBe(false);
  });
});
