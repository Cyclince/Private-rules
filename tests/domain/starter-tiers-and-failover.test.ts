import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  BUILTIN_CARDS,
  BUILTIN_CATALOG,
  BUILTIN_POLICY_GROUPS,
  BUILTIN_STATIC_POOLS,
  LEGACY_BETA3_CARDS,
  buildStarterTemplate,
  usesLegacyBeta3Cards,
} from '../../src/builtin';
import {
  FALLBACK_GROUP_MODE_NOTICE,
  applyOverlay,
  compileMihomo,
  compileSingbox,
  compileTemplate,
  mapTemplateToSimpleRouting,
  orderTemplateRuleEmissions,
  resolveTemplateCards,
} from '../../src/domain/templates';
import { usesLegacyRuleOrder } from '../../src/domain/templates/rule-order';
import { hasLeadingEmojiPrefix } from '../../src/domain/templates/naming';
import { TUN_MODE_MODULE_ID } from '../../src/domain/templates/modules';
import { TEMPLATE_CLIENT_IDS } from '../../src/shared/clients';
import type { TemplateBody } from '../../src/shared/schemas/template';

const FIXED_GENERATED_AT = '2026-01-01T00:00:00.000Z';
const FIXED_BASE_URL = 'https://rules.example.com';
const SAMPLE_SLOTS = {
  'slot-main': {
    kind: 'http' as const,
    url: 'https://airport.example.com/sub?token=demo',
  },
};

describe('G2 Phase 3 — 3-tier starters, failover switch, emoji toggle, and beta.3 compatibility', () => {
  it('ships exact 9 / 39 / 60 active group counts and excludes 23 pro-ext cards by default', () => {
    const simple = buildStarterTemplate('less');
    const advanced = buildStarterTemplate('recommended');
    const pro = buildStarterTemplate('all');

    expect(simple.baseBody.cards).toHaveLength(9);
    expect(advanced.baseBody.cards).toHaveLength(39);
    expect(pro.baseBody.cards).toHaveLength(60);

    const proIds = new Set(pro.baseBody.cards.map((c) => c.cardId));
    const proExtCards = BUILTIN_POLICY_GROUPS.filter((c) => c.starterTiers?.includes('pro-ext'));
    expect(proExtCards).toHaveLength(23);
    for (const ext of proExtCards) {
      expect(proIds.has(ext.id), `pro-ext card ${ext.id} must NOT be enabled in default pro`).toBe(false);
    }
  });

  it('configures tier pools and default modules cleanly with TUN OFF in all 3 tiers', () => {
    const simple = buildStarterTemplate('less').baseBody;
    const advanced = buildStarterTemplate('recommended').baseBody;
    const pro = buildStarterTemplate('all').baseBody;

    expect((simple.pools ?? []).map((p) => p.id)).toEqual(['pool-all-auto']);
    expect((advanced.pools ?? []).map((p) => p.id)).toEqual([
      'pool-all-auto',
      'region-hk',
      'region-tw',
      'region-jp',
      'region-sg',
      'region-us',
      'region-kr',
    ]);
    expect((pro.pools ?? []).filter((p) => p.kind === 'region')).toHaveLength(12);
    expect((pro.pools ?? []).filter((p) => p.kind === 'trait')).toHaveLength(4);
    expect((pro.pools ?? []).some((p) => p.id === 'pool-stability-fallback')).toBe(true);

    for (const body of [simple, advanced, pro]) {
      const tun = body.modules.find((m) => m.id === TUN_MODE_MODULE_ID);
      expect(tun?.enabled).toBe(false);
    }
    expect(simple.modules.find((m) => m.id === 'dns-leak-guard')?.enabled).toBe(true);
    expect(advanced.modules.find((m) => m.id === 'sniffer')?.enabled).toBe(true);
    expect(advanced.modules.find((m) => m.id === 'disable-quic')?.enabled).toBe(true);
  });

  it('never leaks DIRECT or REJECT into speed-test/fallback/load-balance groups across all tiers and compilers', () => {
    const forbidden = new Set(['DIRECT', 'REJECT', 'REJECT-DROP']);
    const speedTestTypes = new Set(['url-test', 'fallback', 'load-balance']);

    for (const tier of ['less', 'recommended', 'all'] as const) {
      for (const groupMode of ['select', 'fallback'] as const) {
        const tpl = buildStarterTemplate(tier, { groupMode, output: 'full' });

        // Resolved domain check across all groups
        const resolved = resolveTemplateCards(tpl.baseBody, BUILTIN_CARDS);
        for (const card of resolved.cards) {
          if (speedTestTypes.has(card.effectiveGroupType)) {
            for (const cand of card.effective.group.candidates) {
              if (cand.kind === 'builtin') {
                expect(forbidden.has(cand.id), `${tier}/${groupMode} card ${card.cardId} leaked ${cand.id}`).toBe(
                  false,
                );
              }
            }
          }
        }

        // Compiled mihomo YAML check
        const mihomo = compileMihomo({
          body: tpl.baseBody,
          cards: BUILTIN_CARDS,
          catalogIndex: BUILTIN_CATALOG,
          generatedAt: FIXED_GENERATED_AT,
          baseUrl: FIXED_BASE_URL,
          slotBindings: SAMPLE_SLOTS,
        });
        const doc = parseYaml(mihomo.content) as { 'proxy-groups': Array<Record<string, unknown>> };
        for (const group of doc['proxy-groups']) {
          if (speedTestTypes.has(String(group.type))) {
            const members = Array.isArray(group.proxies) ? group.proxies.map(String) : [];
            for (const m of members) {
              expect(forbidden.has(m), `mihomo ${tier}/${groupMode} group ${group.name} leaked ${m}`).toBe(false);
            }
          }
        }

        // Smoke-check all 7 compilers succeed cleanly
        for (const client of TEMPLATE_CLIENT_IDS) {
          const out = compileTemplate(client, {
            body: tpl.baseBody,
            cards: BUILTIN_CARDS,
            catalogIndex: BUILTIN_CATALOG,
            generatedAt: FIXED_GENERATED_AT,
            baseUrl: FIXED_BASE_URL,
            slotBindings: SAMPLE_SLOTS,
          });
          expect(out.content.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('switches major business groups from select to fallback and emits warning notice when groupMode=fallback', () => {
    const fallbackTpl = buildStarterTemplate('recommended', { groupMode: 'fallback', output: 'full' });
    const resolved = resolveTemplateCards(fallbackTpl.baseBody, BUILTIN_CARDS);
    const byId = new Map(resolved.cards.map((c) => [c.cardId, c]));

    // Hubs and direct/reject groups stay select / url-test
    expect(byId.get('proxy-select')?.effectiveGroupType).toBe('select');
    expect(byId.get('auto-select')?.effectiveGroupType).toBe('url-test');
    expect(byId.get('direct-select')?.effectiveGroupType).toBe('select');
    expect(byId.get('reject-select')?.effectiveGroupType).toBe('select');
    expect(byId.get('domestic-direct')?.effectiveGroupType).toBe('select');
    expect(byId.get('ad-block')?.effectiveGroupType).toBe('select');

    // Business proxy groups switch to fallback without DIRECT/REJECT
    expect(byId.get('ai-services')?.effectiveGroupType).toBe('fallback');
    expect(byId.get('openai')?.effectiveGroupType).toBe('fallback');
    expect(byId.get('youtube')?.effectiveGroupType).toBe('fallback');
    expect(byId.get('final-fallback')?.effectiveGroupType).toBe('fallback');

    const cardMap = new Map(BUILTIN_CARDS.map((c) => [c.id, c]));
    const simpleView = mapTemplateToSimpleRouting(fallbackTpl.baseBody, cardMap, new Map(), BUILTIN_STATIC_POOLS);
    expect(simpleView.groupModeNotice).toBe(FALLBACK_GROUP_MODE_NOTICE);
    expect(FALLBACK_GROUP_MODE_NOTICE).toContain('故障转移只检测连通性，判断不了能否解锁流媒体或 AI');
  });

  it('defaults starter templates to no emoji prefix (emojiPrefix=false) and restores emoji prefixes cleanly when switched ON', () => {
    const base = buildStarterTemplate('recommended', { output: 'full' }).baseBody;
    expect(base.emojiPrefix).toBe(false);

    const noEmojiDoc = parseYaml(
      compileMihomo({
        body: base,
        cards: BUILTIN_CARDS,
        catalogIndex: BUILTIN_CATALOG,
        generatedAt: FIXED_GENERATED_AT,
        baseUrl: FIXED_BASE_URL,
        slotBindings: SAMPLE_SLOTS,
      }).content,
    ) as { 'proxy-groups': Array<{ name: string; icon?: string }> };

    const openaiPlain = noEmojiDoc['proxy-groups'].find((g) => g.name === 'ChatGPT');
    const hkPlain = noEmojiDoc['proxy-groups'].find((g) => g.name === '香港节点');
    expect(openaiPlain).toBeDefined();
    expect(hkPlain).toBeDefined();
    expect(hasLeadingEmojiPrefix(openaiPlain!.name)).toBe(false);
    expect(hasLeadingEmojiPrefix(hkPlain!.name)).toBe(false);
    // Icons still come from Qure icon pack even without emoji prefix
    expect(openaiPlain!.icon).toContain('Bot.png');

    const withEmojiDoc = parseYaml(
      compileMihomo({
        body: { ...base, emojiPrefix: true },
        cards: BUILTIN_CARDS,
        catalogIndex: BUILTIN_CATALOG,
        generatedAt: FIXED_GENERATED_AT,
        baseUrl: FIXED_BASE_URL,
        slotBindings: SAMPLE_SLOTS,
      }).content,
    ) as { 'proxy-groups': Array<{ name: string; icon?: string }> };
    expect(withEmojiDoc['proxy-groups'].some((g) => g.name === '🤖 ChatGPT')).toBe(true);
    expect(withEmojiDoc['proxy-groups'].some((g) => g.name === '🇭🇰 香港节点')).toBe(true);
  });

  it('keeps frozen beta.3 saved template compilation stable and preserves legacy card names', () => {
    const beta3SavedBody: TemplateBody = {
      slots: [{ id: 'slot-main', name: '主力订阅', excludeInfo: true, udp: true }],
      regionGroups: [
        {
          id: 'region-hk',
          name: '🇭🇰 香港节点',
          region: 'HK',
          type: 'url-test',
          slotId: 'slot-main',
        },
      ],
      cards: [
        { cardId: 'auto-select', enabled: true },
        { cardId: 'proxy-select', enabled: true },
        { cardId: 'lan-direct', enabled: true },
        { cardId: 'openai', enabled: true },
        { cardId: 'proxy-ip', enabled: true },
        { cardId: 'domestic-direct', enabled: true },
        { cardId: 'final-fallback', enabled: true },
      ],
      groupMode: 'select',
      final: { kind: 'card', cardId: 'final-fallback' },
      output: 'minimal',
      dns: {
        mode: 'fake-ip',
        enable: true,
        ipv6: false,
        defaultNameserver: ['223.5.5.5'],
        nameserver: ['https://dns.alidns.com/dns-query'],
        fallback: ['https://1.1.1.1/dns-query'],
        fakeIpFilter: ['*.lan'],
      },
      general: {
        mixedPort: 7890,
        allowLan: false,
        logLevel: 'info',
        testUrl: 'https://cp.cloudflare.com/generate_204',
        testIntervalSec: 300,
      },
      modules: [],
    };

    expect(usesLegacyBeta3Cards(beta3SavedBody)).toBe(true);

    const compileLegacy = () =>
      compileMihomo({
        body: beta3SavedBody,
        cards: LEGACY_BETA3_CARDS,
        catalogIndex: BUILTIN_CATALOG,
        generatedAt: FIXED_GENERATED_AT,
        baseUrl: FIXED_BASE_URL,
        slotBindings: SAMPLE_SLOTS,
      }).content;

    const first = compileLegacy();
    const second = compileLegacy();
    expect(second).toBe(first);
    expect(first).toContain('🤖 OpenAI / ChatGPT');
    expect(first).toContain('🧭 常用服务 IP');
    expect(first).toContain('MATCH,🐟 漏网之鱼');

    // Sing-box also compiles legacy body identically
    const sb = compileSingbox({
      body: beta3SavedBody,
      cards: LEGACY_BETA3_CARDS,
      catalogIndex: BUILTIN_CATALOG,
      generatedAt: FIXED_GENERATED_AT,
      baseUrl: FIXED_BASE_URL,
      slotBindings: SAMPLE_SLOTS,
    }).content;
    expect(sb).toContain('🤖 OpenAI / ChatGPT');
  });

  it('keeps legacy builtin definitions when custom cards or disabled G2 cards are present, and only alters names on emojiPrefix toggle', () => {
    const legacyWithCustomAndDisabled: TemplateBody = {
      slots: [{ id: 'slot-main', name: '主力订阅', excludeInfo: true, udp: true }],
      pools: [
        {
          id: 'pool-manual',
          name: '手动选择',
          kind: 'manual',
          type: 'select',
          sources: 'all',
          hidden: false,
        },
      ],
      cards: [
        { cardId: 'custom-card', enabled: true },
        { cardId: 'openai', enabled: true },
        { cardId: 'youtube', enabled: false },
        { cardId: 'claude', enabled: false }, // Disabled G2-only card ref must NOT upgrade active cards
        { cardId: 'final-fallback', enabled: true },
      ],
      groupMode: 'select',
      final: { kind: 'card', cardId: 'final-fallback' },
      output: 'minimal',
      dns: { mode: 'fake-ip' },
      modules: [],
    };
    const customCard = {
      id: 'custom-card',
      slug: 'custom-card',
      name: 'My Custom',
      category: 'other' as const,
      stage: 'app' as const,
      group: { type: 'select' as const, candidates: [{ kind: 'builtin' as const, id: 'DIRECT' }] },
      matchers: [
        {
          kind: 'inline' as const,
          conditions: [{ op: 'rule' as const, rule: { type: 'DOMAIN' as const, value: 'custom.example' } }],
        },
      ],
      origin: 'user' as const,
    };

    expect(usesLegacyBeta3Cards(legacyWithCustomAndDisabled)).toBe(true);
    const compiledDefault = compileMihomo({
      body: legacyWithCustomAndDisabled,
      cards: [...LEGACY_BETA3_CARDS, customCard],
      catalogIndex: BUILTIN_CATALOG,
      generatedAt: FIXED_GENERATED_AT,
      baseUrl: FIXED_BASE_URL,
      slotBindings: SAMPLE_SLOTS,
    }).content;
    expect(compiledDefault).toContain('🤖 OpenAI / ChatGPT');
    expect(compiledDefault).not.toContain('name: ChatGPT\n');

    // Toggling emojiPrefix OFF with explicit cardLibrary: 'legacy' strips emojis without switching to G2 ChatGPT
    const emojiOffLegacy: TemplateBody = {
      ...legacyWithCustomAndDisabled,
      cardLibrary: 'legacy',
      emojiPrefix: false,
    };
    expect(usesLegacyBeta3Cards(emojiOffLegacy)).toBe(true);
    const compiledNoEmoji = compileMihomo({
      body: emojiOffLegacy,
      cards: [...LEGACY_BETA3_CARDS, customCard],
      catalogIndex: BUILTIN_CATALOG,
      generatedAt: FIXED_GENERATED_AT,
      baseUrl: FIXED_BASE_URL,
      slotBindings: SAMPLE_SLOTS,
    }).content;
    expect(compiledNoEmoji).toContain('OpenAI / ChatGPT');
    expect(compiledNoEmoji).not.toContain('🤖 OpenAI / ChatGPT');
    expect(compiledNoEmoji).not.toContain('name: ChatGPT\n');
  });

  it('preserves legacy saved baseBody and moveCard overlay rule order while keeping G2 auto-sort and manualCardOrder behavior', () => {
    const legacyManualOrder: TemplateBody = {
      slots: [{ id: 'slot-main', name: '主力订阅', excludeInfo: true, udp: true }],
      cards: [
        { cardId: 'ai-services', enabled: true },
        { cardId: 'openai', enabled: true },
        { cardId: 'youtube', enabled: false },
        { cardId: 'final-fallback', enabled: true },
      ],
      groupMode: 'select',
      final: { kind: 'card', cardId: 'final-fallback' },
      output: 'minimal',
      dns: { mode: 'fake-ip' },
      modules: [],
    };
    const legacyResolved = resolveTemplateCards(legacyManualOrder, LEGACY_BETA3_CARDS);
    const legacyEnabled = legacyResolved.cards.filter((c) => c.enabled);
    expect(usesLegacyRuleOrder(legacyManualOrder, legacyEnabled)).toBe(true);

    const legacyEmissions = orderTemplateRuleEmissions({
      enabledCards: legacyEnabled,
      body: legacyManualOrder,
      catalogIndex: BUILTIN_CATALOG,
    });
    expect(legacyEmissions.map((e) => e.card.cardId)).toEqual(['ai-services', 'openai']);

    const legacyYaml = compileMihomo({
      body: legacyManualOrder,
      cards: LEGACY_BETA3_CARDS,
      catalogIndex: BUILTIN_CATALOG,
      generatedAt: FIXED_GENERATED_AT,
      baseUrl: FIXED_BASE_URL,
      slotBindings: SAMPLE_SLOTS,
    }).content;
    const idxLegacyAi = legacyYaml.indexOf(',✨ AI 服务');
    const idxLegacyOpenai = legacyYaml.indexOf(',🤖 OpenAI / ChatGPT');
    expect(idxLegacyAi).toBeGreaterThan(0);
    expect(idxLegacyAi).toBeLessThan(idxLegacyOpenai);

    // G2 v2 body with same stored order auto-sorts openai (L2) before ai-services (L1) unless manualCardOrder is set
    const v2AutoBody: TemplateBody = { ...legacyManualOrder, cardLibrary: 'v2' };
    const v2Yaml = parseYaml(
      compileMihomo({
        body: v2AutoBody,
        cards: BUILTIN_POLICY_GROUPS,
        catalogIndex: BUILTIN_CATALOG,
        generatedAt: FIXED_GENERATED_AT,
        baseUrl: FIXED_BASE_URL,
        slotBindings: SAMPLE_SLOTS,
      }).content,
    ) as { rules: string[] };
    const v2OpenaiIdx = v2Yaml.rules.findIndex((r) => r.includes('ChatGPT') || r.includes('openai'));
    const v2AiIdx = v2Yaml.rules.findIndex((r) => r.includes('AI 服务') || r.includes('category-ai-!cn'));
    expect(v2OpenaiIdx).toBeGreaterThan(-1);
    expect(v2OpenaiIdx).toBeLessThan(v2AiIdx);

    // Applying moveCard overlay preserves legacy/manual order
    const moved = applyOverlay(v2AutoBody, [
      { op: 'moveCard', cardId: 'ai-services', beforeCardId: 'openai' },
    ]).resolved;
    expect(moved.manualCardOrder).toBe(true);
    const movedYaml = parseYaml(
      compileMihomo({
        body: moved,
        cards: BUILTIN_POLICY_GROUPS,
        catalogIndex: BUILTIN_CATALOG,
        generatedAt: FIXED_GENERATED_AT,
        baseUrl: FIXED_BASE_URL,
        slotBindings: SAMPLE_SLOTS,
      }).content,
    ) as { rules: string[] };
    const movedOpenaiIdx = movedYaml.rules.findIndex((r) => r.includes('ChatGPT') || r.includes('openai'));
    const movedAiIdx = movedYaml.rules.findIndex((r) => r.includes('AI 服务') || r.includes('category-ai-!cn'));
    expect(movedAiIdx).toBeGreaterThan(-1);
    expect(movedAiIdx).toBeLessThan(movedOpenaiIdx);
  });
});
