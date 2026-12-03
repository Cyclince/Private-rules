import { describe, expect, it } from 'vitest';
import { BUILTIN_CARDS, BUILTIN_STATIC_POOLS, buildStarterTemplate } from '../../src/builtin';
import {
  applyOverlay,
  applySimpleTemplatePatch,
  areTemplateBodiesSemanticallyEqual,
  buildQuickCreateTemplateBody,
  computeOverlayFromBodies,
  getDefaultWizardScenarios,
  importSubconverterIni,
  isUpstreamTrackedTemplate,
  mapTemplateToSimpleRouting,
  rebaseOverlay,
  type SimpleRulesetRef,
} from '../../src/domain/templates';
import type { AppCard } from '../../src/shared/schemas/card';
import type { TemplateBody } from '../../src/shared/schemas/template';

function buildCardMap(extraCards: readonly AppCard[] = []): Map<string, AppCard> {
  const map = new Map<string, AppCard>();
  for (const card of BUILTIN_CARDS) map.set(card.id, card);
  for (const card of extraCards) map.set(card.id, card);
  return map;
}

describe('B3 domain simple-view mapping and patching', () => {
  const rulesetDirect: SimpleRulesetRef = { id: 'rs-emby', name: 'Emby_Direct', slug: 'emby-direct' };
  const rulesetReject: SimpleRulesetRef = { id: 'rs-ads', name: 'Custom_Ads', slug: 'custom-ads' };
  const rulesetMap = new Map<string, SimpleRulesetRef>([
    [rulesetDirect.id, rulesetDirect],
    [rulesetReject.id, rulesetReject],
  ]);

  it('round-trips a wizard-created template including scenarios, My Rules order, and groupMode', () => {
    const standardStarter = buildStarterTemplate('standard');
    const built = buildQuickCreateTemplateBody({
      standardBaseBody: standardStarter.baseBody,
      builtinCards: BUILTIN_CARDS,
      builtinPools: BUILTIN_STATIC_POOLS,
      complexity: 'advanced',
      scenarios: getDefaultWizardScenarios(),
      rulesets: [
        {
          rulesetId: rulesetDirect.id,
          name: rulesetDirect.name,
          slug: rulesetDirect.slug,
          route: 'direct',
          cardId: 'card-rs-emby',
          cardSlug: 'ruleset-emby-direct',
        },
        {
          rulesetId: rulesetReject.id,
          name: rulesetReject.name,
          slug: rulesetReject.slug,
          route: 'reject',
          cardId: 'card-rs-ads',
          cardSlug: 'ruleset-custom-ads',
        },
      ],
      groupMode: 'region',
      hasSubscription: true,
      detectedRegions: ['HK', 'JP', 'US'],
    });

    const cardMap = buildCardMap(built.generatedCards);
    const simple = mapTemplateToSimpleRouting(built.body, cardMap, rulesetMap, BUILTIN_STATIC_POOLS);

    expect(simple.hasCustomizations).toBe(false);
    expect(simple.customItems).toEqual([]);
    expect(simple.groupMode).toBe('region');
    expect(simple.availableRegions.map((r) => r.code)).toEqual(['HK', 'JP', 'US']);

    const ai = simple.scenarios.find((s) => s.id === 'ai');
    expect(ai).toMatchObject({ id: 'ai', enabled: true, route: 'auto', custom: false });

    const github = simple.scenarios.find((s) => s.id === 'github');
    expect(github).toMatchObject({ id: 'github', enabled: false, custom: false });

    expect(simple.rulesets.map((r) => ({ id: r.rulesetId, route: r.route }))).toEqual([
      { id: 'rs-emby', route: 'direct' },
      { id: 'rs-ads', route: 'reject' },
    ]);
  });

  it('maps beta.1 starter templates (standard and minimal) and patches scenarios cleanly', () => {
    const standard = buildStarterTemplate('standard');
    const cardMap = buildCardMap();
    const mappedStd = mapTemplateToSimpleRouting(standard.baseBody, cardMap, new Map(), BUILTIN_STATIC_POOLS);

    expect(mappedStd.scenarios.find((s) => s.id === 'domestic-direct')?.enabled).toBe(true);
    expect(mappedStd.scenarios.find((s) => s.id === 'ai')?.enabled).toBe(true);

    const patched = applySimpleTemplatePatch({
      currentBody: standard.baseBody,
      cardMap,
      builtinCards: BUILTIN_CARDS,
      builtinPools: BUILTIN_STATIC_POOLS,
      rulesetMap,
      patch: {
        scenarios: mappedStd.scenarios.map((s) =>
          s.id === 'ai'
            ? { id: s.id, enabled: true, route: 'region:US' }
            : s.id === 'github'
              ? { id: s.id, enabled: true, route: 'proxy' }
              : { id: s.id, enabled: s.enabled, ...(s.configurableRoute ? { route: s.route } : {}) },
        ),
        rulesets: [
          {
            rulesetId: rulesetDirect.id,
            name: rulesetDirect.name,
            slug: rulesetDirect.slug,
            route: 'direct',
            cardId: 'card-new-emby',
            cardSlug: 'ruleset-emby-direct',
          },
        ],
        groupMode: 'select',
      },
      hasSubscription: true,
      detectedRegions: ['HK', 'US'],
    });

    const nextCardMap = buildCardMap(patched.generatedCards);
    const remapped = mapTemplateToSimpleRouting(patched.body, nextCardMap, rulesetMap, BUILTIN_STATIC_POOLS);

    expect(remapped.scenarios.find((s) => s.id === 'ai')?.route).toBe('region:US');
    expect(remapped.scenarios.find((s) => s.id === 'github')).toMatchObject({ enabled: true, route: 'proxy' });
    expect(remapped.rulesets.map((r) => r.rulesetId)).toEqual(['rs-emby']);
    expect(remapped.groupMode).toBe('select');

    // My Rules card must precede common scenario cards like domestic-direct
    const embyIdx = patched.body.cards.findIndex((c) => c.cardId === 'card-new-emby');
    const openaiIdx = patched.body.cards.findIndex((c) => c.cardId === 'openai');
    expect(embyIdx).toBeGreaterThanOrEqual(0);
    expect(embyIdx).toBeLessThan(openaiIdx);

    // Minimal starter also maps without throwing
    const minimal = buildStarterTemplate('minimal');
    const mappedMin = mapTemplateToSimpleRouting(minimal.baseBody, cardMap, new Map(), BUILTIN_STATIC_POOLS);
    expect(mappedMin.scenarios.find((s) => s.id === 'ai')?.enabled).toBe(true);
    expect(mappedMin.scenarios.find((s) => s.id === 'streaming')?.enabled).toBe(false);
  });

  it('marks customized scenarios & non-standard cards as custom and preserves all custom parts verbatim after PATCH', () => {
    const standard = buildStarterTemplate('standard');
    const customCard: AppCard = {
      id: 'custom-corp-vpn',
      slug: 'custom-corp-vpn',
      name: '公司内网专线',
      category: 'other',
      stage: 'app',
      origin: 'user',
      group: {
        type: 'url-test',
        candidates: [{ kind: 'builtin', id: 'DIRECT' }],
        test: { url: 'http://corp.internal/ping', interval: 120, tolerance: 30 },
      },
      matchers: [{ kind: 'inline', conditions: [{ type: 'DOMAIN-SUFFIX', value: 'corp.internal' }] }],
    };

    const body: TemplateBody = structuredClone(standard.baseBody);
    // 1) Customize AI scenario: rename openai card + disable ai-services -> partial/overridden scenario
    body.cards = body.cards.map((ref) => {
      if (ref.cardId === 'openai') {
        return {
          ...ref,
          overrides: {
            name: '定制 OpenAI 组',
            group: {
              type: 'fallback',
              candidates: [{ kind: 'card', cardId: 'custom-corp-vpn' }],
            },
          },
        };
      }
      if (ref.cardId === 'ai-services') {
        return { ...ref, enabled: false };
      }
      return ref;
    });
    // 2) Insert custom card
    body.cards.unshift({ cardId: customCard.id, enabled: true });
    // 3) Add custom DNS, general, modules, clientPatches, extra slot
    body.dns = { ...body.dns, respectRules: true, nameserver: ['https://1.1.1.1/dns-query'] };
    body.general = { ...body.general, mixedPort: 8899 };
    body.modules = [{ id: 'mod-custom', name: 'Custom Module', enabled: true, config: { foo: 'bar' } }];
    body.clientPatches = { mihomo: 'tproxy-port: 7894\n' };
    body.slots = [...body.slots, { id: 'slot-backup', name: '备用机场', required: false }];

    const cardMap = buildCardMap([customCard]);
    const simple = mapTemplateToSimpleRouting(body, cardMap, rulesetMap, BUILTIN_STATIC_POOLS);

    expect(simple.hasCustomizations).toBe(true);
    expect(simple.scenarios.find((s) => s.id === 'ai')?.custom).toBe(true);
    expect(simple.customItems).toEqual([
      expect.objectContaining({ id: 'custom-corp-vpn', name: '公司内网专线', kind: 'card' }),
    ]);

    // Attempt to patch BOTH a normal scenario (telegram -> direct) AND the custom scenario (ai -> disabled)
    const patched = applySimpleTemplatePatch({
      currentBody: body,
      cardMap,
      builtinCards: BUILTIN_CARDS,
      builtinPools: BUILTIN_STATIC_POOLS,
      rulesetMap,
      patch: {
        scenarios: [
          { id: 'ai', enabled: false, route: 'direct' }, // MUST be ignored because ai is custom!
          { id: 'telegram', enabled: true, route: 'direct' }, // Normal scenario -> applied!
        ],
        rulesets: [
          {
            rulesetId: rulesetReject.id,
            name: rulesetReject.name,
            slug: rulesetReject.slug,
            route: 'reject',
            cardId: 'card-rs-ads',
            cardSlug: 'ruleset-custom-ads',
          },
          {
            rulesetId: rulesetDirect.id,
            name: rulesetDirect.name,
            slug: rulesetDirect.slug,
            route: 'direct',
            cardId: 'card-rs-emby',
            cardSlug: 'ruleset-emby-direct',
          },
        ],
      },
      hasSubscription: true,
    });

    // Verify custom scenario cards stayed 100% untouched
    const patchedOpenai = patched.body.cards.find((c) => c.cardId === 'openai');
    expect(patchedOpenai).toEqual({
      cardId: 'openai',
      enabled: true,
      overrides: {
        name: '定制 OpenAI 组',
        group: {
          type: 'fallback',
          candidates: [{ kind: 'card', cardId: 'custom-corp-vpn' }],
        },
      },
    });
    expect(patched.body.cards.find((c) => c.cardId === 'ai-services')?.enabled).toBe(false);

    // Verify custom card, DNS, general, modules, clientPatches, extra slot preserved verbatim
    expect(patched.body.cards.some((c) => c.cardId === 'custom-corp-vpn' && c.enabled)).toBe(true);
    expect(patched.body.dns.respectRules).toBe(true);
    expect(patched.body.dns.nameserver).toEqual(['https://1.1.1.1/dns-query']);
    expect(patched.body.general.mixedPort).toBe(8899);
    expect(patched.body.modules).toEqual(body.modules);
    expect(patched.body.clientPatches).toEqual(body.clientPatches);
    expect(patched.body.slots).toEqual(body.slots);

    // Verify normal scenario (telegram) and reordered My Rules were applied
    const nextCardMap = buildCardMap([customCard, ...patched.generatedCards]);
    const remapped = mapTemplateToSimpleRouting(patched.body, nextCardMap, rulesetMap, BUILTIN_STATIC_POOLS);
    expect(remapped.scenarios.find((s) => s.id === 'telegram')?.route).toBe('direct');
    expect(remapped.rulesets.map((r) => r.rulesetId)).toEqual(['rs-ads', 'rs-emby']);
  });

  it('patches multi-slot subscriptions, combineMode, and deleting the last slot while keeping custom config intact', () => {
    const standard = buildStarterTemplate('standard');
    const body: TemplateBody = structuredClone(standard.baseBody);
    body.slots = [
      { id: 'slot-main', name: '主力机场', excludeInfo: true, udp: true },
      { id: 'slot-2', name: '备用机场', excludeInfo: true, udp: true },
    ];
    body.combineMode = 'merge';

    const cardMap = buildCardMap();
    // Multi-airport slots alone should NOT trigger hasCustomizations
    expect(mapTemplateToSimpleRouting(body, cardMap, rulesetMap, BUILTIN_STATIC_POOLS).hasCustomizations).toBe(false);

    // Add custom DNS + clientPatches and verify they are preserved across slot & combineMode mutations
    body.dns = { ...body.dns, respectRules: true };
    body.clientPatches = { mihomo: 'allow-lan: false\n' };

    // Switch combineMode to perProvider and delete all slots
    const patched = applySimpleTemplatePatch({
      currentBody: body,
      cardMap,
      builtinCards: BUILTIN_CARDS,
      builtinPools: BUILTIN_STATIC_POOLS,
      rulesetMap,
      patch: {
        combineMode: 'perProvider',
        slots: [],
      },
      hasSubscription: false,
    });

    expect(patched.body.combineMode).toBe('perProvider');
    expect(patched.body.slots).toEqual([]);
    // Custom DNS and clientPatches remain verbatim
    expect(patched.body.dns.respectRules).toBe(true);
    expect(patched.body.clientPatches).toEqual({ mihomo: 'allow-lan: false\n' });
    // No dangling slotId left on regionGroups or hub cards
    expect((patched.body.regionGroups ?? []).every((rg) => rg.slotId === undefined)).toBe(true);
  });

  it('switches tiers across simple <-> advanced <-> pro while preserving custom cards, rulesets, modules, and edited pools', () => {
    const standardStarter = buildStarterTemplate('recommended');
    const customCard: AppCard = {
      id: 'custom-work-vpn',
      slug: 'custom-work-vpn',
      name: '公司内网',
      category: 'other',
      stage: 'app',
      origin: 'user',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [{ kind: 'inline', conditions: [{ type: 'DOMAIN-SUFFIX', value: 'work.internal' }] }],
    };

    const built = buildQuickCreateTemplateBody({
      standardBaseBody: standardStarter.baseBody,
      builtinCards: BUILTIN_CARDS,
      builtinPools: BUILTIN_STATIC_POOLS,
      complexity: 'simple',
      scenarios: getDefaultWizardScenarios(),
      rulesets: [
        {
          rulesetId: rulesetDirect.id,
          name: rulesetDirect.name,
          slug: rulesetDirect.slug,
          route: 'direct',
          cardId: 'card-rs-emby',
          cardSlug: 'ruleset-emby-direct',
        },
      ],
      groupMode: 'auto',
      hasSubscription: true,
    });

    const cardMap = buildCardMap([customCard, ...built.generatedCards]);
    const simpleView = mapTemplateToSimpleRouting(built.body, cardMap, rulesetMap, BUILTIN_STATIC_POOLS);
    expect(simpleView.complexity).toBe('simple');
    expect(simpleView.hasCustomizations).toBe(false);

    // 1) Upgrade simple -> advanced
    const toAdv = applySimpleTemplatePatch({
      currentBody: built.body,
      cardMap,
      builtinCards: BUILTIN_CARDS,
      builtinPools: BUILTIN_STATIC_POOLS,
      rulesetMap,
      patch: { complexity: 'advanced' },
      hasSubscription: true,
      detectedRegions: ['HK', 'JP'],
    });
    expect(toAdv.body.complexity).toBe('advanced');
    expect(toAdv.body.cards.some((c) => c.cardId === 'openai' && c.enabled)).toBe(true);
    expect(toAdv.body.cards.some((c) => c.cardId === 'card-rs-emby' && c.enabled)).toBe(true);

    // 2) Upgrade advanced -> pro, then add user customization + edited region pool + extra DNS & clientPatch
    const toPro = applySimpleTemplatePatch({
      currentBody: toAdv.body,
      cardMap,
      builtinCards: BUILTIN_CARDS,
      builtinPools: BUILTIN_STATIC_POOLS,
      rulesetMap,
      patch: { complexity: 'pro' },
      hasSubscription: true,
      detectedRegions: ['HK', 'JP'],
    });
    expect(toPro.body.complexity).toBe('pro');
    expect((toPro.body.pools ?? []).some((p) => p.id === 'pool-stability-fallback')).toBe(true);
    expect((toPro.body.pools ?? []).some((p) => p.id === 'pool-trait-low-rate')).toBe(true);

    const proWithCustoms: TemplateBody = structuredClone(toPro.body);
    proWithCustoms.cards.push({ cardId: customCard.id, enabled: true });
    proWithCustoms.dns = { ...proWithCustoms.dns, respectRules: true };
    proWithCustoms.clientPatches = { mihomo: 'allow-lan: true\n' };
    proWithCustoms.pools = (proWithCustoms.pools ?? []).map((p) =>
      p.id === 'region-hk' ? { ...p, include: 'IPLC' } : p,
    );

    // 3) Downgrade pro -> simple: hides extra cards & custom-edited pools without losing customizations
    const backToSimple = applySimpleTemplatePatch({
      currentBody: proWithCustoms,
      cardMap,
      builtinCards: BUILTIN_CARDS,
      builtinPools: BUILTIN_STATIC_POOLS,
      rulesetMap,
      patch: { complexity: 'simple' },
      hasSubscription: true,
    });
    expect(backToSimple.body.complexity).toBe('simple');
    expect(backToSimple.body.cards.some((c) => c.cardId === customCard.id && c.enabled)).toBe(true);
    expect(backToSimple.body.cards.some((c) => c.cardId === 'card-rs-emby' && c.enabled)).toBe(true);
    expect(backToSimple.body.cards.find((c) => c.cardId === 'openai')).toMatchObject({
      enabled: false,
      overrides: { hidden: true },
    });
    const preservedHk = (backToSimple.body.pools ?? []).find((p) => p.id === 'region-hk');
    expect(preservedHk?.include).toBe('IPLC');
    expect(preservedHk?.hidden).toBe(true);
    expect(backToSimple.body.dns.respectRules).toBe(true);
    expect(backToSimple.body.clientPatches).toEqual({ mihomo: 'allow-lan: true\n' });

    const remappedSimple = mapTemplateToSimpleRouting(backToSimple.body, cardMap, rulesetMap, BUILTIN_STATIC_POOLS);
    expect(remappedSimple.complexity).toBe('simple');
    expect(remappedSimple.rulesets.map((r) => r.rulesetId)).toEqual(['rs-emby']);

    // 4) Upgrade back simple -> pro recovers uncustomized cards and preserves edited pool
    const backToPro = applySimpleTemplatePatch({
      currentBody: backToSimple.body,
      cardMap,
      builtinCards: BUILTIN_CARDS,
      builtinPools: BUILTIN_STATIC_POOLS,
      rulesetMap,
      patch: { complexity: 'pro' },
      hasSubscription: true,
    });
    expect(backToPro.body.complexity).toBe('pro');
    expect(backToPro.body.cards.find((c) => c.cardId === 'openai')?.enabled).toBe(true);
    expect((backToPro.body.pools ?? []).find((p) => p.id === 'region-hk')?.include).toBe('IPLC');
    expect(backToPro.body.cards.some((c) => c.cardId === customCard.id && c.enabled)).toBe(true);
  });

  it('keeps baseBody pure and accumulates replayable overlay ops via computeOverlayFromBodies', () => {
    const sampleIni = [
      '[custom]',
      'ruleset=🎯 全球直连,https://example.com/direct.list',
      'ruleset=🚀 节点选择,https://example.com/proxy.list',
      'ruleset=🤖 AI,https://example.com/ai.list',
      'ruleset=🐟 漏网之鱼,[]FINAL',
      'custom_proxy_group=🚀 节点选择`select`[]♻️ 自动选择`[]DIRECT',
      'custom_proxy_group=♻️ 自动选择`url-test`.*`https://www.gstatic.com/generate_204`300,,50',
      'custom_proxy_group=🎯 全球直连`select`[]DIRECT',
      'custom_proxy_group=🤖 AI`select`[]🚀 节点选择`[]DIRECT',
      'custom_proxy_group=🐟 漏网之鱼`select`[]🚀 节点选择`[]DIRECT',
    ].join('\n');

    const imported = importSubconverterIni(sampleIni, { name: 'Sample Community' });
    const baseBody = structuredClone(imported.body);
    const aiRef = baseBody.cards.find((c) => c.cardId.includes('ai'));
    expect(aiRef).toBeDefined();

    expect(
      isUpstreamTrackedTemplate({ baseKind: 'acl4ssr-ini', baseSourceUrl: undefined, upstreamMeta: undefined }),
    ).toBe(true);
    expect(isUpstreamTrackedTemplate({ baseKind: 'blank', baseSourceUrl: undefined, upstreamMeta: undefined })).toBe(
      false,
    );

    // Simulate user edits on top of imported baseBody
    const targetBody: TemplateBody = structuredClone(baseBody);
    targetBody.groupMode = 'fallback';
    targetBody.emojiPrefix = false;
    targetBody.cards = targetBody.cards.map((ref) =>
      ref.cardId === aiRef!.cardId
        ? {
            ...ref,
            enabled: false,
            overrides: {
              group: { candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
            },
          }
        : ref,
    );
    targetBody.cards.unshift({ cardId: 'user-custom-card', enabled: true });

    const ops = computeOverlayFromBodies(baseBody, targetBody);
    expect(ops.some((op) => op.op === 'setGroupMode' && op.groupMode === 'fallback')).toBe(true);
    expect(ops.some((op) => op.op === 'setEmojiPrefix' && op.emojiPrefix === false)).toBe(true);
    expect(ops.some((op) => op.op === 'setCardEnabled' && op.cardId === aiRef!.cardId && op.enabled === false)).toBe(
      true,
    );
    expect(ops.some((op) => op.op === 'setCardOverride' && op.cardId === aiRef!.cardId)).toBe(true);
    expect(ops.some((op) => op.op === 'addCard' && op.cardId === 'user-custom-card')).toBe(true);

    // Base body must remain completely unmodified
    expect(baseBody.groupMode).toBe('select');
    expect(baseBody.cards.some((c) => c.cardId === 'user-custom-card')).toBe(false);

    // Replaying ops onto baseBody reproduces targetBody
    const replayed = applyOverlay(baseBody, ops);
    expect(replayed.conflicts).toEqual([]);
    expect(replayed.resolved.groupMode).toBe('fallback');
    expect(replayed.resolved.emojiPrefix).toBe(false);
    expect(replayed.resolved.cards[0]?.cardId).toBe('user-custom-card');
    expect(replayed.resolved.cards.find((c) => c.cardId === aiRef!.cardId)).toMatchObject({
      enabled: false,
      overrides: { group: { candidates: [{ kind: 'builtin', id: 'DIRECT' }] } },
    });
  });

  it('rebaseOverlay updates embeddedCards, preserves new upstream cards, and detects embeddedCard conflicts', () => {
    const v1Ini = [
      '[custom]',
      'ruleset=🤖 AI,https://example.com/ai-v1.list',
      'ruleset=🎮 游戏,https://example.com/game.list',
      'ruleset=🐟 漏网之鱼,[]FINAL',
      'custom_proxy_group=🚀 节点选择`select`[]DIRECT',
      'custom_proxy_group=🤖 AI`select`[]🚀 节点选择`[]DIRECT',
      'custom_proxy_group=🎮 游戏`select`[]🚀 节点选择`[]DIRECT',
      'custom_proxy_group=🐟 漏网之鱼`select`[]🚀 节点选择`[]DIRECT',
    ].join('\n');

    const v2Ini = [
      '[custom]',
      'ruleset=🤖 AI,https://example.com/ai-v2.list',
      'ruleset=🎬 流媒体,https://example.com/media.list',
      'ruleset=🐟 漏网之鱼,[]FINAL',
      'custom_proxy_group=🚀 节点选择`select`[]DIRECT',
      'custom_proxy_group=🤖 AI`select`[]🚀 节点选择`[]DIRECT',
      'custom_proxy_group=🎬 流媒体`select`[]🚀 节点选择`[]DIRECT',
      'custom_proxy_group=🐟 漏网之鱼`select`[]🚀 节点选择`[]DIRECT',
    ].join('\n');

    const baseV1 = importSubconverterIni(v1Ini, { name: 'Community' }).body;
    const baseV2 = importSubconverterIni(v2Ini, { name: 'Community' }).body;

    const aiCardId = baseV1.cards.find((c) => c.cardId.includes('ai'))!.cardId;
    const gameCardId = baseV1.cards.find(
      (c) =>
        c.cardId.includes('game') || baseV1.embeddedCards?.some((e) => e.id === c.cardId && e.name.includes('游戏')),
    )!.cardId;

    const overlay = [
      { op: 'setCardEnabled' as const, cardId: aiCardId, enabled: false },
      { op: 'setCardEnabled' as const, cardId: gameCardId, enabled: false },
    ];

    const rebased = rebaseOverlay(baseV1, baseV2, overlay);
    expect(rebased.hasConflicts).toBe(true);
    expect(rebased.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'UPSTREAM_MODIFIED', targetId: aiCardId }),
        expect.objectContaining({ reason: 'TARGET_MISSING', targetId: gameCardId }),
      ]),
    );
    expect(rebased.diff.modifiedCards).toContain(aiCardId);
    expect(rebased.diff.removedCards).toContain(gameCardId);
    expect(rebased.diff.addedCards.length).toBeGreaterThan(0);
    // New upstream embedded card must be present in resolved.embeddedCards
    expect((rebased.resolved.embeddedCards ?? []).some((c) => c.name.includes('流媒体'))).toBe(true);
  });

  it('clears removed override subfields and preserves wizardMeta & manualCardOrder on replay', () => {
    const sampleIni = [
      '[custom]',
      'ruleset=🤖 AI,https://example.com/ai.list',
      'ruleset=🐟 漏网之鱼,[]FINAL',
      'custom_proxy_group=🚀 节点选择`select`[]DIRECT',
      'custom_proxy_group=🤖 AI`select`[]🚀 节点选择`[]DIRECT',
      'custom_proxy_group=🐟 漏网之鱼`select`[]🚀 节点选择`[]DIRECT',
    ].join('\n');

    const baseBody = importSubconverterIni(sampleIni, { name: 'Override Test' }).body;
    const aiCardId = baseBody.cards.find((c) => c.cardId.includes('ai'))!.cardId;
    baseBody.cards = baseBody.cards.map((ref) =>
      ref.cardId === aiCardId
        ? {
            ...ref,
            overrides: {
              name: 'Old',
              group: { candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
            },
          }
        : ref,
    );

    const targetBody: TemplateBody = structuredClone(baseBody);
    targetBody.cards = targetBody.cards.map((ref) =>
      ref.cardId === aiCardId
        ? {
            ...ref,
            overrides: { name: 'New' },
          }
        : ref,
    );
    targetBody.manualCardOrder = true;
    targetBody.wizardMeta = {
      createdByWizard: true,
      complexity: 'advanced',
      groupMode: 'select',
      scenarios: [],
      rulesets: [],
      subscriptionPreviews: {
        'slot-main': {
          nodeCount: 3,
          regions: { HK: 2, JP: 1 },
          sampleNames: ['HK 01', 'HK 02', 'JP 01'],
          status: 'ok',
          checkedAt: '2026-12-03T00:00:00.000Z',
        },
      },
    };

    const ops = computeOverlayFromBodies(baseBody, targetBody);
    const replayed = applyOverlay(baseBody, ops);
    expect(replayed.conflicts).toEqual([]);
    const replayedAi = replayed.resolved.cards.find((c) => c.cardId === aiCardId);
    expect(replayedAi?.overrides).toEqual({ name: 'New' });
    expect(replayedAi?.overrides?.group).toBeUndefined();
    expect(replayed.resolved.manualCardOrder).toBe(true);
    expect(replayed.resolved.wizardMeta?.subscriptionPreviews?.['slot-main']?.nodeCount).toBe(3);
    expect(areTemplateBodiesSemanticallyEqual(replayed.resolved, targetBody)).toBe(true);
  });

  it('replays advanced -> pro upgrade after enabling SG pool via overlay without pool/regionGroup diffs', () => {
    const standardStarter = buildStarterTemplate('recommended');
    const cardMap = buildCardMap();
    const built = buildQuickCreateTemplateBody({
      standardBaseBody: standardStarter.baseBody,
      builtinCards: BUILTIN_CARDS,
      builtinPools: BUILTIN_STATIC_POOLS,
      complexity: 'advanced',
      scenarios: getDefaultWizardScenarios(),
      rulesets: [],
      groupMode: 'region',
      hasSubscription: true,
      detectedRegions: ['HK', 'JP', 'US'],
      previewSummary: {
        nodeCount: 6,
        regions: { JP: 3, HK: 2, US: 1 },
        status: 'ok',
        checkedAt: '2026-12-03T00:00:00.000Z',
        sampleNames: ['🇯🇵 日本 01', '🇯🇵 东京 IEPL', '🇯🇵 大阪 家宽', '🇭🇰 香港 01', '🇭🇰 香港 02', '🇺🇸 美国 01'],
      },
    });

    // Simulate prepareTemplatePoolsForSave stripping legacy regionGroups on baseBody
    const baseBody: TemplateBody = structuredClone(built.body);
    delete baseBody.regionGroups;

    // Simulate enabling SG region pool via overlay (keeping baseBody pure)
    const initialOverlay = [
      {
        op: 'addPool' as const,
        pool: {
          id: 'region-sg',
          name: '🇸🇬 新加坡节点',
          icon: '🇸🇬',
          sources: ['slot-main'],
          region: 'SG',
          kind: 'region' as const,
          type: 'url-test' as const,
          test: { url: 'https://www.gstatic.com/generate_204', interval: 300, tolerance: 50 },
          hidden: false,
        },
      },
    ];
    const previousResolved = applyOverlay(baseBody, initialOverlay).resolved;
    expect(previousResolved.pools?.some((p) => p.id === 'region-sg')).toBe(true);

    // Upgrade to pro
    const patched = applySimpleTemplatePatch({
      currentBody: previousResolved,
      cardMap,
      builtinCards: BUILTIN_CARDS,
      builtinPools: BUILTIN_STATIC_POOLS,
      rulesetMap: new Map(),
      patch: { complexity: 'pro' },
      hasSubscription: true,
      detectedRegions: ['JP', 'HK', 'US'],
    });

    expect(patched.body.regionGroups).toBeUndefined();
    const deltaOps = computeOverlayFromBodies(previousResolved, patched.body);
    const nextOverlay = [...initialOverlay, ...deltaOps];
    const replayed = applyOverlay(baseBody, nextOverlay);

    expect(replayed.conflicts).toEqual([]);
    expect(areTemplateBodiesSemanticallyEqual(replayed.resolved, patched.body)).toBe(true);
    expect(replayed.resolved.complexity).toBe('pro');
    expect(replayed.resolved.regionGroups).toBeUndefined();
    expect(replayed.resolved.pools?.map((p) => p.id)).toEqual(
      expect.arrayContaining([
        'pool-all-auto',
        'region-hk',
        'region-jp',
        'region-us',
        'pool-provider-slot-main',
        'pool-trait-low-rate',
        'pool-trait-residential',
        'pool-trait-dedicated',
        'pool-trait-gaming',
        'pool-stability-fallback',
      ]),
    );
    expect(replayed.resolved.pools?.some((p) => p.id === 'region-sg')).toBe(false);

    // Pro -> add custom pool & disable sniffer -> downgrade to simple without INVALID_REFERENCE conflicts
    const proWithCustom = structuredClone(replayed.resolved);
    proWithCustom.pools = [
      ...(proWithCustom.pools ?? []),
      {
        id: 'pool-custom-jp-opt',
        name: '🏷 日本优选',
        icon: '🏷',
        sources: ['slot-main'],
        include: '日本|东京|大阪',
        kind: 'trait' as const,
        type: 'url-test' as const,
        hidden: false,
      },
    ];
    proWithCustom.modules = proWithCustom.modules.map((m) => (m.id === 'sniffer' ? { ...m, enabled: false } : m));
    const proOverlay = [...nextOverlay, ...computeOverlayFromBodies(replayed.resolved, proWithCustom)];

    const downgraded = applySimpleTemplatePatch({
      currentBody: proWithCustom,
      cardMap,
      builtinCards: BUILTIN_CARDS,
      builtinPools: BUILTIN_STATIC_POOLS,
      rulesetMap: new Map(),
      patch: { complexity: 'simple' },
      hasSubscription: true,
      detectedRegions: ['JP', 'HK', 'US'],
    });

    const downgradeDelta = computeOverlayFromBodies(proWithCustom, downgraded.body);
    const firstRemovePoolIdx = downgradeDelta.findIndex((op) => op.op === 'removePool');
    const lastSetCardOverrideIdx = downgradeDelta.reduce(
      (last, op, idx) => (op.op === 'setCardOverride' ? idx : last),
      -1,
    );
    if (firstRemovePoolIdx !== -1 && lastSetCardOverrideIdx !== -1) {
      expect(lastSetCardOverrideIdx).toBeLessThan(firstRemovePoolIdx);
    }

    const downgradedReplay = applyOverlay(baseBody, [...proOverlay, ...downgradeDelta]);
    expect(downgradedReplay.conflicts).toEqual([]);
    expect(areTemplateBodiesSemanticallyEqual(downgradedReplay.resolved, downgraded.body)).toBe(true);
    expect(downgradedReplay.resolved.complexity).toBe('simple');
    expect(downgradedReplay.resolved.pools?.find((p) => p.id === 'pool-custom-jp-opt')?.hidden).toBe(true);
    expect(downgradedReplay.resolved.modules.find((m) => m.id === 'sniffer')?.enabled).toBe(false);
  });
});
