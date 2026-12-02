import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { BUILTIN_CATALOG, BUILTIN_POLICY_GROUPS } from '../../src/builtin';
import {
  applyOverlay,
  compileLoon,
  compileMihomo,
  compileQuanx,
  compileShadowrocket,
  compileSingbox,
  compileStash,
  compileSurge,
  lintTemplate,
  orderTemplateRuleEmissions,
  planRulesetReferences,
  probeTemplate,
  resolveInlinePayloadsForProviders,
  resolveTemplateCards,
  type RuleOrderStep,
} from '../../src/domain/templates';
import { sha256Hex } from '../../src/domain/templates/planner';
import type { AppCard } from '../../src/shared/schemas/card';
import type { TemplateBody } from '../../src/shared/schemas/template';

const DEFAULT_SLOT = {
  id: 'slot-main',
  name: '主力订阅',
  excludeInfo: true,
  udp: true,
};

function makeTemplateBody(cardIds: readonly string[], overrides: Partial<TemplateBody> = {}): TemplateBody {
  return {
    slots: [DEFAULT_SLOT],
    pools: [],
    cards: cardIds.map((cardId) => ({ cardId, enabled: true })),
    groupMode: 'select',
    complexity: 'pro',
    final: { kind: 'card', cardId: 'final-fallback' },
    output: 'full',
    dns: { mode: 'fake-ip' },
    modules: [{ id: 'ip-no-resolve', enabled: true }],
    ...overrides,
  };
}

describe('Phase 2: §A.1 rule ordering & L2/L1 shadowing lint', () => {
  it('orders rule emissions in strict §A.1 10-step order and separates app GEOIP rules into Step 6', () => {
    // Deliberately supply cards scrambled within and across layers (e.g. L1 before L2, cn/geolocation-!cn before app)
    const body = makeTemplateBody([
      'proxy-select',
      'auto-select',
      'lan-direct',
      'domestic-direct',
      'non-standard-ports',
      'foreign-domain-fallback',
      'gfw-proxy',
      'ai-services',
      'messaging',
      'foreign-media',
      'openai',
      'claude',
      'telegram',
      'netflix',
      'apple',
      'icloud',
      'pt-tracker',
      'gaming-download',
      'custom-direct',
      'ad-block',
      'final-fallback',
    ]);

    const resolved = resolveTemplateCards(body, BUILTIN_POLICY_GROUPS);
    const ordered = orderTemplateRuleEmissions({
      enabledCards: resolved.cards.filter((c) => c.enabled),
      body: resolved.body,
      catalogIndex: BUILTIN_CATALOG,
    });

    const summary = ordered.map((e) => `${e.step}:${e.card.cardId}:${e.matcher.kind}`);
    const steps = ordered.map((e) => e.step as RuleOrderStep);

    // Monotonic non-decreasing §A.1 steps
    for (let i = 1; i < steps.length; i += 1) {
      expect(steps[i]!).toBeGreaterThanOrEqual(steps[i - 1]!);
    }

    // Step 1: private & custom direct & ad-block stay before Step 2
    expect(summary.indexOf('1:lan-direct:geoip')).toBeLessThan(summary.indexOf('2:pt-tracker:geosite'));
    expect(summary.indexOf('1:custom-direct:catalog')).toBeLessThan(summary.indexOf('2:gaming-download:geosite'));
    expect(summary.indexOf('1:ad-block:geosite')).toBeLessThan(summary.indexOf('2:gaming-download:geosite'));

    // Step 2: domestic games & PT before Step 3 L2 sites
    expect(summary.indexOf('2:gaming-download:geosite')).toBeLessThan(summary.indexOf('3:openai:geosite'));
    expect(summary.indexOf('2:pt-tracker:geosite')).toBeLessThan(summary.indexOf('3:openai:geosite'));

    // Step 3: all L2 before Step 4 L1, and child L2 (icloud) before parent L2 (apple)
    expect(summary.indexOf('3:icloud:geosite')).toBeLessThan(summary.indexOf('3:apple:geosite'));
    expect(summary.indexOf('3:openai:geosite')).toBeLessThan(summary.indexOf('4:ai-services:geosite'));
    expect(summary.indexOf('3:claude:geosite')).toBeLessThan(summary.indexOf('4:ai-services:geosite'));
    expect(summary.indexOf('3:telegram:geosite')).toBeLessThan(summary.indexOf('4:messaging:geosite'));
    expect(summary.indexOf('3:netflix:geosite')).toBeLessThan(summary.indexOf('4:foreign-media:geosite'));
    expect(summary.indexOf('3:apple:geosite')).toBeLessThan(summary.indexOf('4:ai-services:geosite'));

    // Step 4 -> Step 5 (gfw) -> Step 6 (GEOIP from telegram/netflix) -> Step 7 (geolocation-!cn) -> Step 8 (cn) -> Step 9 (ports)
    expect(summary.indexOf('4:foreign-media:geosite')).toBeLessThan(summary.indexOf('5:gfw-proxy:geosite'));
    expect(summary.indexOf('5:gfw-proxy:geosite')).toBeLessThan(summary.indexOf('6:telegram:geoip'));
    expect(summary.indexOf('6:telegram:geoip')).toBeLessThan(summary.indexOf('6:netflix:geoip'));
    expect(summary.indexOf('6:netflix:geoip')).toBeLessThan(summary.indexOf('7:foreign-domain-fallback:geosite'));
    expect(summary.indexOf('7:foreign-domain-fallback:geosite')).toBeLessThan(
      summary.indexOf('8:domestic-direct:geosite'),
    );
    expect(summary.indexOf('8:domestic-direct:geoip')).toBeLessThan(summary.indexOf('9:non-standard-ports:inline'));
  });

  it('auto-sorts L2 before its parent L1 across Mihomo, Stash, Surge, sing-box, Loon, QX, and Shadowrocket', () => {
    const body = makeTemplateBody(
      [
        'proxy-select',
        'auto-select',
        'lan-direct',
        'gaming-download',
        'ai-services', // L1 placed intentionally before its L2 children
        'openai',
        'claude',
        'telegram', // carries geosite:telegram (Step 3) + geoip:telegram (Step 6)
        'gfw-proxy',
        'foreign-domain-fallback',
        'domestic-direct',
        'non-standard-ports',
        'final-fallback',
      ],
      { legacyGeodata: true },
    );

    const commonInput = {
      body,
      cards: BUILTIN_POLICY_GROUPS,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://rules.example.com',
    };

    // 1. Mihomo
    const mihomoDoc = parseYaml(compileMihomo(commonInput).content) as { rules: string[] };
    const mRules = mihomoDoc.rules;
    const idxOpenaiM = mRules.findIndex((r) => r.startsWith('GEOSITE,openai,'));
    const idxClaudeM = mRules.findIndex((r) => r.startsWith('GEOSITE,anthropic,'));
    const idxAiAllM = mRules.findIndex((r) => r.startsWith('GEOSITE,category-ai-!cn,'));
    const idxTgGeoipM = mRules.findIndex((r) => r.startsWith('GEOIP,TELEGRAM,') && r.endsWith(',no-resolve'));
    const idxGfwM = mRules.findIndex((r) => r.startsWith('GEOSITE,gfw,'));
    const idxNotCnM = mRules.findIndex((r) => r.startsWith('GEOSITE,geolocation-!cn,'));
    const idxCnM = mRules.findIndex((r) => r.startsWith('GEOSITE,cn,'));
    expect(idxOpenaiM).toBeGreaterThan(0);
    expect(idxOpenaiM).toBeLessThan(idxAiAllM);
    expect(idxClaudeM).toBeLessThan(idxAiAllM);
    expect(idxAiAllM).toBeLessThan(idxGfwM);
    expect(idxGfwM).toBeLessThan(idxTgGeoipM);
    expect(idxTgGeoipM).toBeLessThan(idxNotCnM);
    expect(idxNotCnM).toBeLessThan(idxCnM);
    expect(mRules.at(-1)).toMatch(/^MATCH,/);

    // 2. Stash
    const stashDoc = parseYaml(compileStash(commonInput).content) as { rules: string[] };
    const stRules = stashDoc.rules;
    expect(stRules.findIndex((r) => r.includes('ChatGPT'))).toBeLessThan(
      stRules.findIndex((r) => r.includes('AI 服务')),
    );
    expect(stRules.findIndex((r) => r.includes('GFW'))).toBeLessThan(
      stRules.findIndex((r) => r.startsWith('GEOIP,TELEGRAM,')),
    );
    expect(stRules.findIndex((r) => r.startsWith('GEOIP,TELEGRAM,'))).toBeLessThan(
      stRules.findIndex((r) => r.includes('国内直连')),
    );

    // 3. Surge (slice [Rule] section so [Proxy Group] order doesn't shadow rule indices)
    const surgeContent = compileSurge(commonInput).content;
    const surgeRuleSection = surgeContent.slice(surgeContent.indexOf('[Rule]'));
    const suLines = surgeRuleSection.split('\n');
    expect(suLines.findIndex((r) => r.includes('ChatGPT'))).toBeLessThan(
      suLines.findIndex((r) => r.includes('AI 服务')),
    );
    expect(suLines.findIndex((r) => r.includes('GFW'))).toBeLessThan(
      suLines.findIndex((r) => r.startsWith('GEOIP,TELEGRAM,')),
    );

    // 4. sing-box
    const sbDoc = JSON.parse(compileSingbox(commonInput).content) as {
      route: { rules: Array<{ rule_set?: string[]; outbound?: string; final?: string }> };
    };
    const sbRules = sbDoc.route.rules;
    const findRuleSetIdx = (prefix: string) =>
      sbRules.findIndex((r) => r.rule_set?.some((tag) => tag.startsWith(prefix)));
    const idxOpenaiSb = findRuleSetIdx('geosite-openai');
    const idxAiAllSb = findRuleSetIdx('geosite-category-ai');
    const idxGfwSb = findRuleSetIdx('geosite-gfw');
    const idxTgGeoipSb = findRuleSetIdx('geoip-telegram');
    const idxNotCnSb = findRuleSetIdx('geosite-geolocation');
    const idxCnSb = findRuleSetIdx('geosite-cn');
    expect(idxOpenaiSb).toBeGreaterThanOrEqual(0);
    expect(idxOpenaiSb).toBeLessThan(idxAiAllSb);
    expect(idxAiAllSb).toBeLessThan(idxGfwSb);
    expect(idxGfwSb).toBeLessThan(idxTgGeoipSb);
    expect(idxTgGeoipSb).toBeLessThan(idxNotCnSb);
    expect(idxNotCnSb).toBeLessThan(idxCnSb);

    // 5. Loon, Quantumult X, Shadowrocket also consume ordered emissions cleanly
    const loonContent = compileLoon(commonInput).content;
    const qxContent = compileQuanx(commonInput).content;
    const srContent = compileShadowrocket(commonInput).content;
    expect(loonContent.indexOf('GEOIP,TELEGRAM,Telegram,no-resolve')).toBeGreaterThan(0);
    expect(qxContent.indexOf('geoip, telegram, Telegram')).toBeGreaterThan(0);
    expect(srContent.indexOf('GEOIP,TELEGRAM,Telegram,no-resolve')).toBeGreaterThan(srContent.indexOf(',AI 服务'));
  });

  it('preserves user manual order without auto-sorting and reports parent shadowing warning', () => {
    const baseBody = makeTemplateBody(
      ['proxy-select', 'auto-select', 'lan-direct', 'openai', 'ai-services', 'domestic-direct', 'final-fallback'],
      { legacyGeodata: true },
    );

    // User manually drags `openai` AFTER `ai-services` via moveCard overlay op
    const { resolved: manualBody } = applyOverlay(baseBody, [
      { op: 'moveCard', cardId: 'openai', afterCardId: 'ai-services' },
    ]);
    expect(manualBody.manualCardOrder).toBe(true);

    // Compiler MUST preserve manual order (`ai-services` before `openai`)
    const mihomoDoc = parseYaml(
      compileMihomo({
        body: manualBody,
        cards: BUILTIN_POLICY_GROUPS,
        catalogIndex: BUILTIN_CATALOG,
      }).content,
    ) as { rules: string[] };
    const idxAiAll = mihomoDoc.rules.findIndex((r) => r.startsWith('GEOSITE,category-ai-!cn,'));
    const idxOpenai = mihomoDoc.rules.findIndex((r) => r.startsWith('GEOSITE,openai,'));
    expect(idxAiAll).toBeGreaterThan(0);
    expect(idxAiAll).toBeLessThan(idxOpenai);

    // Static lint reports the required plain shadowing warning
    const lint = lintTemplate({
      body: manualBody,
      cards: BUILTIN_POLICY_GROUPS,
      catalogIndex: BUILTIN_CATALOG,
    });
    const shadowIssue = lint.issues.find(
      (issue) => issue.code === 'subset-after-superset' && issue.location.cardId === 'openai',
    );
    expect(shadowIssue).toBeDefined();
    expect(shadowIssue?.severity).toBe('warning');
    expect(shadowIssue?.message).toContain('此组被『AI 服务』完全遮蔽');
  });

  it('flags manual L2-after-L1 parent shadowing even when matchers use non-geosite inline/ruleset rules', () => {
    const body = makeTemplateBody(['lan-direct', 'gaming-platforms', 'steam', 'domestic-direct', 'final-fallback'], {
      manualCardOrder: true,
    });
    const lint = lintTemplate({
      body,
      cards: BUILTIN_POLICY_GROUPS,
      catalogIndex: BUILTIN_CATALOG,
    });
    const issue = lint.issues.find((i) => i.code === 'subset-after-superset' && i.location.cardId === 'steam');
    expect(issue).toBeDefined();
    expect(issue?.message).toContain('此组被『游戏平台』完全遮蔽');
  });

  it('plans Loon and QX local-first priority from effective emission order across auto-sort, manual order, multi-matchers, and split rulesets', () => {
    const sampleRuleData = new Map<string, string[]>([
      ['rs-split', ['DOMAIN,split.example', 'IP-CIDR,198.51.100.0/24']],
    ]);
    const rulesetBehaviors = new Map([['rs-split', { domain: 1, classical: 0, ipcidr: 1 }]]);

    // Case A: Reversed stored card order [non-standard-ports, openai] -> §A.1 puts non-standard-ports before openai (so openai is AFTER local inline -> remote!)
    // Wait: step(non-standard-ports) = Step 9 (Special), step(openai) = Step 5 (App)!
    // So under auto-sort, openai is BEFORE non-standard-ports!
    // Conversely, under manualCardOrder: true with [openai, non-standard-ports]:
    //   Loon supports IN-PORT inline -> openai is before inline non-standard-ports -> openai MUST be inlined in Loon!
    //   QX drops NOT(OR(DST-PORT)) (unsupported in QX), so openai is NOT before a supported QX inline rule -> openai stays [filter_remote] in QX!
    const reversedBody = makeTemplateBody(['non-standard-ports', 'openai', 'final-fallback'], {
      cardLibrary: 'v2',
    });

    const loonAuto = compileLoon({
      body: reversedBody,
      cards: BUILTIN_POLICY_GROUPS,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://rules.example.com',
      ruleData: sampleRuleData,
    });
    // Auto-sort places openai (Step 5) before non-standard-ports (Step 9 local IN-PORT), so openai MUST be inlined in Loon
    expect(loonAuto.content).toContain('# [Inlined Remote Rule Required] geosite-openai');
    expect(loonAuto.content).toContain('NOT,((OR,((DEST-PORT,80),(DEST-PORT,443)))),非标端口');
    expect(loonAuto.content).not.toContain('https://rules.example.com/rules/geosite-openai-loon.list, policy=');

    const qxAuto = compileQuanx({
      body: reversedBody,
      cards: BUILTIN_POLICY_GROUPS,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://rules.example.com',
      ruleData: sampleRuleData,
    });
    // QX cannot emit NOT(OR(DST-PORT)), so no local rule follows openai -> geosite-openai stays in [filter_remote]
    expect(qxAuto.content).toContain('https://rules.example.com/rules/geosite-openai-qx.list');
    expect(qxAuto.content).not.toContain('# [Inlined Remote Filter Required] geosite-openai');

    // Case B: Under manualCardOrder: true with [non-standard-ports, openai], openai is AFTER non-standard-ports -> stays remote even in Loon!
    const manualPortsFirstBody = makeTemplateBody(['non-standard-ports', 'openai', 'final-fallback'], {
      cardLibrary: 'v2',
      manualCardOrder: true,
    });
    const loonManualPortsFirst = compileLoon({
      body: manualPortsFirstBody,
      cards: BUILTIN_POLICY_GROUPS,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://rules.example.com',
      ruleData: sampleRuleData,
    });
    expect(loonManualPortsFirst.content).not.toContain('# [Inlined Remote Rule Required] geosite-openai');
    expect(loonManualPortsFirst.content).toContain('[Remote Rule]');
    expect(loonManualPortsFirst.content).toContain('geosite-openai-loon.list');

    // Case C: Multi-matcher card [split-ruleset-before-inline, local-inline, remote-after-inline] + split ruleset providers
    const multiMatcherCard: AppCard = {
      id: 'multi-matcher',
      slug: 'multi-matcher',
      name: 'Multi Matcher',
      category: 'other',
      stage: 'app',
      tier: 'L2',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [
        { kind: 'ruleset', ruleSetId: 'rs-split' },
        { kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN', value: 'mid.local.test' } }] },
        { kind: 'remote', url: 'https://external.example/after.list', behavior: 'classical' },
      ],
      origin: 'user',
    };
    const multiBody = makeTemplateBody(['multi-matcher', 'final-fallback'], { cardLibrary: 'v2' });
    const loonMulti = compileLoon({
      body: multiBody,
      cards: [...BUILTIN_POLICY_GROUPS, multiMatcherCard],
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://rules.example.com',
      rulesetBehaviors,
      ruleData: sampleRuleData,
    });
    // Both split ruleset providers (domain & ipcidr) before mid.local.test are inlined; remote after inline stays in [Remote Rule]!
    expect(loonMulti.content).toContain('# [Inlined Remote Rule Required] ruleset-rs-split-domain');
    expect(loonMulti.content).toContain('# [Inlined Remote Rule Required] ruleset-rs-split-ipcidr');
    expect(loonMulti.content).toContain('DOMAIN,mid.local.test,Multi Matcher');
    expect(loonMulti.content).not.toContain('# [Inlined Remote Rule Required] remote-multi-matcher');
    // Remote rulesets are re-hosted: original URL -> /sub/remote/<sha256(original)>/<client>
    const afterListHash = sha256Hex('https://external.example/after.list');
    expect(loonMulti.content).toContain(`https://rules.example.com/sub/remote/${afterListHash}/loon`);

    const qxMulti = compileQuanx({
      body: multiBody,
      cards: [...BUILTIN_POLICY_GROUPS, multiMatcherCard],
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://rules.example.com',
      rulesetBehaviors,
      ruleData: sampleRuleData,
    });
    expect(qxMulti.content).toContain('# [Inlined Remote Filter Required] ruleset-rs-split-domain');
    expect(qxMulti.content).toContain('# [Inlined Remote Filter Required] ruleset-rs-split-ipcidr');
    expect(qxMulti.content).toContain('host, mid.local.test, Multi Matcher');
    expect(qxMulti.content).not.toContain('# [Inlined Remote Filter Required] remote-multi-matcher');
    expect(qxMulti.content).toContain(`https://rules.example.com/sub/remote/${afterListHash}/qx`);
  });

  it('aligns compile, probeTemplate, and shadowing lint on overlapping domains across auto-sort, manual order, partial/disjoint, and unverified sources', () => {
    const parentCard: AppCard = {
      id: 'review-parent',
      slug: 'review-parent',
      name: 'Review Parent',
      category: 'other',
      stage: 'app',
      tier: 'L1',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [
        { kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'example.test' } }] },
      ],
      origin: 'user',
    };
    const childCard: AppCard = {
      id: 'review-child',
      slug: 'review-child',
      name: 'Review Child',
      category: 'other',
      stage: 'app',
      tier: 'L2',
      parent: 'review-parent',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [{ kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN', value: 'ai.example.test' } }] }],
      origin: 'user',
    };
    const allCards = [...BUILTIN_POLICY_GROUPS, parentCard, childCard];

    // 1. Auto-sorted (stored with parent before child): compiler places child first, probe hits child, NO shadowing warning
    const autoBody = makeTemplateBody(['review-parent', 'review-child', 'final-fallback'], { cardLibrary: 'v2' });
    const autoYaml = parseYaml(
      compileMihomo({ body: autoBody, cards: allCards, catalogIndex: BUILTIN_CATALOG }).content,
    ) as { rules: string[] };
    const idxChildAuto = autoYaml.rules.findIndex((r) => r.startsWith('DOMAIN,ai.example.test,'));
    const idxParentAuto = autoYaml.rules.findIndex((r) => r.startsWith('DOMAIN-SUFFIX,example.test,'));
    expect(idxChildAuto).toBeGreaterThan(-1);
    expect(idxChildAuto).toBeLessThan(idxParentAuto);

    const autoProbe = probeTemplate({
      body: autoBody,
      cards: allCards,
      caches: { catalogIndex: BUILTIN_CATALOG },
      target: 'ai.example.test',
    });
    expect(autoProbe.cardId).toBe('review-child');

    const autoLint = lintTemplate({ body: autoBody, cards: allCards, catalogIndex: BUILTIN_CATALOG });
    expect(autoLint.issues.filter((i) => i.code === 'subset-after-superset')).toHaveLength(0);

    // 2. Manual order (parent before child): compiler keeps parent first, probe hits parent, lint reports full shadowing on review-child
    const manualBody = { ...autoBody, manualCardOrder: true };
    const manualYaml = parseYaml(
      compileMihomo({ body: manualBody, cards: allCards, catalogIndex: BUILTIN_CATALOG }).content,
    ) as { rules: string[] };
    expect(manualYaml.rules.findIndex((r) => r.startsWith('DOMAIN-SUFFIX,example.test,'))).toBeLessThan(
      manualYaml.rules.findIndex((r) => r.startsWith('DOMAIN,ai.example.test,')),
    );

    const manualProbe = probeTemplate({
      body: manualBody,
      cards: allCards,
      caches: { catalogIndex: BUILTIN_CATALOG },
      target: 'ai.example.test',
    });
    expect(manualProbe.cardId).toBe('review-parent');

    const manualLint = lintTemplate({ body: manualBody, cards: allCards, catalogIndex: BUILTIN_CATALOG });
    const fullIssue = manualLint.issues.find(
      (i) => i.code === 'subset-after-superset' && i.location.cardId === 'review-child',
    );
    expect(fullIssue?.severity).toBe('warning');
    expect(fullIssue?.details?.coverageStatus).toBe('full');

    // 3. Partial overlap: child has both overlapped rule and independent rule -> warning with partial message
    const partialChild: AppCard = {
      ...childCard,
      id: 'review-partial-child',
      matchers: [
        {
          kind: 'inline',
          conditions: [
            { op: 'rule', rule: { type: 'DOMAIN', value: 'ai.example.test' } },
            { op: 'rule', rule: { type: 'DOMAIN', value: 'only-child.other' } },
          ],
        },
      ],
    };
    const partialLint = lintTemplate({
      body: makeTemplateBody(['review-parent', 'review-partial-child', 'final-fallback'], {
        cardLibrary: 'v2',
        manualCardOrder: true,
      }),
      cards: [...allCards, partialChild],
      catalogIndex: BUILTIN_CATALOG,
    });
    const partialIssue = partialLint.issues.find(
      (i) => i.code === 'subset-after-superset' && i.location.cardId === 'review-partial-child',
    );
    expect(partialIssue?.severity).toBe('warning');
    expect(partialIssue?.details?.coverageStatus).toBe('partial');
    expect(partialIssue?.message).toContain('部分规则重叠');
    expect(partialIssue?.message).not.toContain('完全遮蔽');

    // 4. Disjoint concrete rules even with parent relationship -> NO shadowing issue emitted
    const disjointChild: AppCard = {
      ...childCard,
      id: 'review-disjoint-child',
      matchers: [{ kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN', value: 'unrelated.other' } }] }],
    };
    const disjointLint = lintTemplate({
      body: makeTemplateBody(['review-parent', 'review-disjoint-child', 'final-fallback'], {
        cardLibrary: 'v2',
        manualCardOrder: true,
      }),
      cards: [...allCards, disjointChild],
      catalogIndex: BUILTIN_CATALOG,
    });
    expect(disjointLint.issues.filter((i) => i.location.cardId === 'review-disjoint-child')).toHaveLength(0);

    // 5. Missing/uncached external ruleset/remote parent -> conditional info hint (unverified), NOT warning claiming full shadowing
    const uncachedParent: AppCard = {
      ...parentCard,
      id: 'review-uncached-parent',
      name: 'Uncached Parent',
      matchers: [{ kind: 'remote', url: 'https://uncached.example/rules.list', behavior: 'classical' }],
    };
    const uncachedChild: AppCard = {
      ...childCard,
      id: 'review-uncached-child',
      parent: 'review-uncached-parent',
    };
    const unverifiedLint = lintTemplate({
      body: makeTemplateBody(['review-uncached-parent', 'review-uncached-child', 'final-fallback'], {
        cardLibrary: 'v2',
        manualCardOrder: true,
      }),
      cards: [...allCards, uncachedParent, uncachedChild],
      catalogIndex: BUILTIN_CATALOG,
    });
    const unverifiedIssue = unverifiedLint.issues.find(
      (i) => i.code === 'subset-after-superset' && i.location.cardId === 'review-uncached-child',
    );
    expect(unverifiedIssue?.severity).toBe('info');
    expect(unverifiedIssue?.details?.coverageStatus).toBe('unverified');
    expect(unverifiedIssue?.message).toContain('无法确认是否完全遮蔽');
  });

  it('keeps pre-G2 same-card remote matchers un-inlined for legacy templates while inlining G2 priority ruleset payloads', () => {
    const makeTestCard = (spec: {
      id: string;
      name: string;
      stage: AppCard['stage'];
      tier?: AppCard['tier'];
      policyId?: 'DIRECT' | 'REJECT';
      matchers: AppCard['matchers'];
    }): AppCard => ({
      id: spec.id,
      slug: spec.id,
      name: spec.name,
      category: 'other',
      stage: spec.stage,
      ...(spec.tier ? { tier: spec.tier } : {}),
      origin: 'user',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: spec.policyId ?? 'DIRECT' }] },
      matchers: spec.matchers,
    });

    // 1. Legacy card with [remote, inline] in the SAME card stays on [Remote Rule]/[filter_remote] (6b83626 compat)
    const legacyMixedCard = makeTestCard({
      id: 'legacy-mixed',
      name: 'Legacy Mixed',
      stage: 'app',
      matchers: [
        { kind: 'remote', url: 'https://source.example/legacy-mixed.list', format: 'text', behavior: 'domain' },
        { kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN', value: 'local-mixed.example' } }] },
      ],
    });
    const legacyCards = [...BUILTIN_POLICY_GROUPS, legacyMixedCard];
    const legacyBody = makeTemplateBody(['legacy-mixed']);
    const legacyResolved = resolveTemplateCards(legacyBody, legacyCards);
    for (const client of ['loon', 'quantumult-x'] as const) {
      const legacyPlan = planRulesetReferences({
        client,
        cards: legacyResolved.cards,
        catalogIndex: BUILTIN_CATALOG,
        baseUrl: 'https://sub.example.com',
        legacyInlinePriorityCompat: true,
      });
      expect(legacyPlan.providers[0]?.inlineForPriority).toBe(false);
    }
    const legacyLoon = compileLoon({
      body: legacyBody,
      cards: legacyCards,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://sub.example.com',
      experimentalFullConfig: true,
    }).content;
    const legacyQx = compileQuanx({
      body: legacyBody,
      cards: legacyCards,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://sub.example.com',
      experimentalFullConfig: true,
    }).content;
    // Legacy compat keeps the rule out of the inline path, but the URL is still re-hosted
    const legacyMixedHash = sha256Hex('https://source.example/legacy-mixed.list');
    expect(legacyLoon).toContain(`https://sub.example.com/sub/remote/${legacyMixedHash}/loon`);
    expect(legacyLoon).not.toContain('[Inlined Remote');
    expect(legacyQx).toContain(`https://sub.example.com/sub/remote/${legacyMixedHash}/qx`);
    expect(legacyQx).not.toContain('[Inlined Remote');

    // 2. G2 auto-sorted & manual templates resolve local rulesetRules by behavior split, flag unsupported rules & missing rulesets
    const broadCard = makeTestCard({
      id: 'broad-card',
      name: 'Broad Policy',
      stage: 'port',
      tier: 'L1',
      policyId: 'REJECT',
      matchers: [
        { kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'priority.example' } }] },
      ],
    });
    const narrowCard = makeTestCard({
      id: 'narrow-card',
      name: 'Narrow Policy',
      stage: 'app',
      tier: 'L2',
      policyId: 'DIRECT',
      matchers: [
        { kind: 'ruleset', ruleSetId: 'rs-prio' },
        {
          kind: 'inline',
          conditions: [{ op: 'rule', rule: { type: 'DOMAIN', value: 'inline-extra.priority.example' } }],
        },
      ],
    });
    const g2Cards = [...BUILTIN_POLICY_GROUPS, broadCard, narrowCard];
    const g2Body = makeTemplateBody(['broad-card', 'narrow-card'], {
      cardLibrary: 'v2',
      emojiPrefix: false,
    });
    const rulesetBehaviors = new Map([['rs-prio', { domain: 1, classical: 1, ipcidr: 1 }]]);
    const rulesetRules = new Map([
      [
        'rs-prio',
        [
          { type: 'DOMAIN', value: 'specific.priority.example' },
          { type: 'IP-CIDR', value: '203.0.113.0/24', options: { noResolve: true } },
          { type: 'SRC-IP-CIDR', value: '10.0.0.0/8' },
        ],
      ],
    ]);
    const rulesetSlugs = new Map([['rs-prio', 'prio-slug']]);

    const resolvedG2 = resolveTemplateCards(g2Body, g2Cards);
    const orderedG2 = orderTemplateRuleEmissions({
      enabledCards: resolvedG2.cards,
      body: resolvedG2.body,
      catalogIndex: BUILTIN_CATALOG,
    });
    const plannedLoon = planRulesetReferences({
      client: 'loon',
      cards: resolvedG2.cards,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://sub.example.com',
      orderedEmissions: orderedG2,
      rulesetBehaviors,
      rulesetSlugs,
    });
    const resolvedPayloads = resolveInlinePayloadsForProviders(plannedLoon.providers, rulesetRules, rulesetBehaviors);
    expect(resolvedPayloads.get('ruleset-rs-prio-domain')).toEqual(['DOMAIN,specific.priority.example']);
    expect(resolvedPayloads.get('ruleset-rs-prio-ipcidr')).toEqual(['IP-CIDR,203.0.113.0/24,no-resolve']);

    const loonRes = compileLoon({
      body: g2Body,
      cards: g2Cards,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://sub.example.com',
      experimentalFullConfig: true,
      rulesetBehaviors,
      rulesetRules,
      rulesetSlugs,
    });
    expect(loonRes.content).not.toContain('[Inlined Remote');
    expect(loonRes.content.indexOf('DOMAIN,specific.priority.example,Narrow Policy')).toBeLessThan(
      loonRes.content.indexOf('DOMAIN-SUFFIX,priority.example,Broad Policy'),
    );
    expect(loonRes.report.stats.skippedRules).toBeGreaterThanOrEqual(1);
    expect(loonRes.report.items.some((i) => i.code === 'UNSUPPORTED_RULE_TYPE')).toBe(true);

    // manualCardOrder with broad-card (inline) BEFORE remote-only card: ruleset stays remote with slug URL
    const manualRemoteOnly = makeTestCard({
      id: 'manual-remote-only',
      name: 'Manual Remote Policy',
      stage: 'app',
      tier: 'L2',
      policyId: 'DIRECT',
      matchers: [{ kind: 'ruleset', ruleSetId: 'rs-prio' }],
    });
    const manualBody = makeTemplateBody(['broad-card', 'manual-remote-only'], {
      cardLibrary: 'v2',
      manualCardOrder: true,
      emojiPrefix: false,
    });
    const manualLoon = compileLoon({
      body: manualBody,
      cards: [...g2Cards, manualRemoteOnly],
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://sub.example.com',
      experimentalFullConfig: true,
      rulesetBehaviors,
      rulesetRules,
      rulesetSlugs,
    }).content;
    expect(manualLoon).toContain('https://sub.example.com/rules/prio-slug_domain-loon.list');

    // Missing ruleset required for G2 priority inline -> explicit error severity item
    const missingRes = compileQuanx({
      body: g2Body,
      cards: g2Cards,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://sub.example.com',
      experimentalFullConfig: true,
      rulesetBehaviors,
      rulesetRules: new Map(),
      missingRulesetIds: new Set(['rs-prio']),
    });
    expect(missingRes.report.items.some((i) => i.code === 'MISSING_RULESET_SOURCE' && i.severity === 'error')).toBe(
      true,
    );
  });

  it('preserves ruleSetId URLs and non-inlined legacy output across all 7 clients for legacy own-ruleset templates, while inlining cached GeoSite/remote payloads or emitting errors on G2 templates', () => {
    const legacyRsCard = {
      id: 'legacy-personal',
      slug: 'legacy-personal',
      name: 'Legacy Personal',
      category: 'base' as const,
      stage: 'app' as const,
      origin: 'user' as const,
      group: { type: 'select' as const, candidates: [{ kind: 'builtin' as const, id: 'DIRECT' as const }] },
      matchers: [{ kind: 'ruleset' as const, ruleSetId: 'cat-legacy-123' }],
    };
    const legacyInlineCard = {
      id: 'legacy-inline',
      slug: 'legacy-inline',
      name: 'Legacy Inline',
      category: 'base' as const,
      stage: 'app' as const,
      origin: 'user' as const,
      group: { type: 'select' as const, candidates: [{ kind: 'builtin' as const, id: 'DIRECT' as const }] },
      matchers: [
        {
          kind: 'inline' as const,
          conditions: [{ op: 'rule' as const, rule: { type: 'DOMAIN' as const, value: 'custom.example' } }],
        },
      ],
    };
    const legacyCards = [...BUILTIN_POLICY_GROUPS, legacyRsCard, legacyInlineCard];
    const legacyBody = makeTemplateBody(['legacy-personal', 'legacy-inline']);
    const legacyInputs = {
      body: legacyBody,
      cards: legacyCards,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://sub.example.com',
      experimentalFullConfig: true,
      rulesetBehaviors: new Map([['cat-legacy-123', { domain: 1, classical: 0, ipcidr: 0 }]]),
      rulesetRules: new Map([['cat-legacy-123', [{ type: 'DOMAIN', value: 'legacy-personal.example' }]]]),
      rulesetSlugs: new Map([['cat-legacy-123', 'legacy-personal-slug']]),
    };

    for (const compiler of [compileMihomo, compileStash, compileSurge, compileShadowrocket, compileSingbox]) {
      const out = compiler(legacyInputs).content;
      expect(out).toContain('cat-legacy-123');
      expect(out).not.toContain('legacy-personal-slug');
    }
    for (const compiler of [compileLoon, compileQuanx]) {
      const out = compiler(legacyInputs).content;
      expect(out).toContain('cat-legacy-123');
      expect(out).not.toContain('legacy-personal-slug');
      expect(out).not.toContain('legacy-personal.example');
      expect(out).toContain('# [Inlined Remote');
    }

    // G2 GeoSite + remote priority providers: missing -> error in full config (warning in safe mode); cached -> inlined; denied -> RULESET_ACCESS_DENIED
    const g2GeoAndRemoteCards = [
      ...BUILTIN_POLICY_GROUPS,
      {
        id: 'g2-remote',
        slug: 'g2-remote',
        name: 'G2 Remote',
        category: 'other' as const,
        stage: 'pre-direct' as const,
        tier: 'L1' as const,
        origin: 'user' as const,
        group: { type: 'select' as const, candidates: [{ kind: 'builtin' as const, id: 'DIRECT' as const }] },
        matchers: [
          {
            kind: 'remote' as const,
            url: 'https://cache.example/early.list',
            behavior: 'classical' as const,
            format: 'text' as const,
          },
        ],
      },
      {
        id: 'g2-inline',
        slug: 'g2-inline',
        name: 'G2 Inline',
        category: 'other' as const,
        stage: 'app' as const,
        tier: 'L2' as const,
        origin: 'user' as const,
        group: { type: 'select' as const, candidates: [{ kind: 'builtin' as const, id: 'DIRECT' as const }] },
        matchers: [
          {
            kind: 'inline' as const,
            conditions: [{ op: 'rule' as const, rule: { type: 'DOMAIN' as const, value: 'later.example' } }],
          },
        ],
      },
    ];
    const g2GeoBody = makeTemplateBody(['lan-direct', 'g2-remote', 'g2-inline'], {
      cardLibrary: 'v2',
      emojiPrefix: false,
    });

    const missingFull = compileLoon({
      body: g2GeoBody,
      cards: g2GeoAndRemoteCards,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://sub.example.com',
      experimentalFullConfig: true,
      rulesetRules: new Map(),
      geositeRules: new Map(),
      remoteRules: new Map(),
    });
    expect(
      missingFull.report.items.filter((i) => i.code === 'INLINE_PAYLOAD_UNAVAILABLE' && i.severity === 'error'),
    ).toHaveLength(2);

    const safeDefault = compileLoon({
      body: g2GeoBody,
      cards: g2GeoAndRemoteCards,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://sub.example.com',
      experimentalFullConfig: false,
      rulesetRules: new Map(),
      geositeRules: new Map(),
      remoteRules: new Map(),
    });
    expect(safeDefault.report.items.some((i) => i.severity === 'error')).toBe(false);

    const cachedFull = compileQuanx({
      body: g2GeoBody,
      cards: g2GeoAndRemoteCards,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://sub.example.com',
      experimentalFullConfig: true,
      rulesetRules: new Map(),
      geositeRules: new Map([['private', [{ type: 'DOMAIN-SUFFIX', value: 'lan.internal' }]]]),
      remoteRules: new Map([
        ['https://cache.example/early.list', [{ type: 'DOMAIN', value: 'cached-remote.example' }]],
      ]),
    });
    expect(cachedFull.report.items.some((i) => i.severity === 'error')).toBe(false);
    expect(cachedFull.content).toContain('host-suffix, lan.internal,');
    expect(cachedFull.content).toContain('host, cached-remote.example,');
    expect(cachedFull.content).not.toContain('# [Inlined Remote');

    const deniedRemote = compileLoon({
      body: g2GeoBody,
      cards: g2GeoAndRemoteCards,
      catalogIndex: BUILTIN_CATALOG,
      baseUrl: 'https://sub.example.com',
      experimentalFullConfig: true,
      rulesetRules: new Map(),
      geositeRules: new Map([['private', [{ type: 'DOMAIN-SUFFIX', value: 'lan.internal' }]]]),
      remoteRules: new Map(),
      deniedRemoteUrls: new Set(['https://cache.example/early.list']),
    });
    expect(deniedRemote.report.items.some((i) => i.code === 'RULESET_ACCESS_DENIED' && i.severity === 'error')).toBe(
      true,
    );
  });

  it('treats native geoip and catalog geoip entries as local rules for Loon/QX priority planning', () => {
    const highPriorityCard: AppCard = {
      id: 'priority-domains',
      slug: 'priority-domains',
      name: 'Priority Domains',
      category: 'other',
      stage: 'app',
      tier: 'L2',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [{ kind: 'ruleset', ruleSetId: 'rs-priority' }],
      origin: 'user',
    };
    const nativeGeoipCard: AppCard = {
      id: 'geoip-direct',
      slug: 'geoip-direct',
      name: 'GeoIP Direct',
      category: 'domestic',
      stage: 'domestic',
      tier: 'L2',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [{ kind: 'geoip', name: 'cn', noResolve: true }],
      origin: 'user',
    };
    const catalogGeoipCard: AppCard = {
      id: 'catalog-geoip-direct',
      slug: 'catalog-geoip-direct',
      name: 'Catalog GeoIP Direct',
      category: 'domestic',
      stage: 'domestic',
      tier: 'L2',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [{ kind: 'catalog', entryId: 'domestic-china-ip' }],
      origin: 'user',
    };

    const cards = [...BUILTIN_POLICY_GROUPS, highPriorityCard, nativeGeoipCard, catalogGeoipCard];
    const rulesetBehaviors = new Map([['rs-priority', { domain: 1 }]]);
    const rulesetRules = new Map([['rs-priority', [{ type: 'DOMAIN', value: 'priority.example' }]]]);

    for (const tailCardId of ['geoip-direct', 'catalog-geoip-direct']) {
      for (const manualCardOrder of [false, true]) {
        const body = makeTemplateBody(['priority-domains', tailCardId, 'final-fallback'], {
          cardLibrary: 'v2',
          manualCardOrder,
        });
        const resolved = resolveTemplateCards(body, cards);
        const orderedEmissions = orderTemplateRuleEmissions({
          enabledCards: resolved.cards.filter((c) => c.enabled),
          body: resolved.body,
          catalogIndex: BUILTIN_CATALOG,
        });
        for (const [client, expectedLocalRule] of [
          ['loon', 'DOMAIN,priority.example,Priority Domains'],
          ['quantumult-x', 'host, priority.example, Priority Domains'],
        ] as const) {
          const plan = planRulesetReferences({
            body: resolved.body,
            cards: resolved.cards,
            catalogIndex: BUILTIN_CATALOG,
            client,
            baseUrl: 'https://sub.example.com',
            rulesetBehaviors,
            orderedEmissions,
          });
          expect(plan.providers[0]?.inlineForPriority).toBe(true);

          const missingRes = (client === 'loon' ? compileLoon : compileQuanx)({
            body,
            cards,
            catalogIndex: BUILTIN_CATALOG,
            baseUrl: 'https://sub.example.com',
            experimentalFullConfig: true,
            rulesetBehaviors,
            rulesetRules: new Map(),
          });
          expect(
            missingRes.report.items.some((i) => i.code === 'INLINE_PAYLOAD_UNAVAILABLE' && i.severity === 'error'),
          ).toBe(true);

          const okRes = (client === 'loon' ? compileLoon : compileQuanx)({
            body,
            cards,
            catalogIndex: BUILTIN_CATALOG,
            baseUrl: 'https://sub.example.com',
            experimentalFullConfig: true,
            rulesetBehaviors,
            rulesetRules,
          });
          expect(okRes.report.items.some((i) => i.severity === 'error')).toBe(false);
          expect(okRes.content.indexOf(expectedLocalRule)).toBeGreaterThanOrEqual(0);
          const geoIdx = okRes.content.toLowerCase().indexOf('geoip, cn,');
          const geoCompactIdx = okRes.content.toLowerCase().indexOf('geoip,cn,');
          const resolvedGeoIdx = geoIdx >= 0 ? geoIdx : geoCompactIdx;
          expect(resolvedGeoIdx).toBeGreaterThan(okRes.content.indexOf(expectedLocalRule));
        }
      }
    }
  });

  it('safely handles unknown and Object.prototype keys in GeoSite and catalog relation lookups', () => {
    const prototypeCards: AppCard[] = [
      {
        id: 'proto-child',
        slug: 'proto-child',
        name: 'Proto Child',
        category: 'other',
        stage: 'app',
        tier: 'L2',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [
          { kind: 'geosite', name: 'constructor' },
          { kind: 'catalog', entryId: 'toString' },
        ],
        origin: 'user',
      },
      {
        id: 'proto-parent',
        slug: 'proto-parent',
        name: 'Proto Parent',
        category: 'other',
        stage: 'app',
        tier: 'L2',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [
          { kind: 'geosite', name: 'valueOf' },
          { kind: 'catalog', entryId: 'hasOwnProperty' },
        ],
        origin: 'user',
      },
    ];
    const body = makeTemplateBody(['proto-child', 'proto-parent', 'final-fallback'], { cardLibrary: 'v2' });
    const cards = [...BUILTIN_POLICY_GROUPS, ...prototypeCards];
    const resolved = resolveTemplateCards(body, cards);

    const emissions = orderTemplateRuleEmissions({
      enabledCards: resolved.cards.filter((c) => c.enabled),
      body: resolved.body,
      catalogIndex: BUILTIN_CATALOG,
    });
    expect(emissions.length).toBeGreaterThan(0);

    const lint = lintTemplate({
      body,
      cards,
      catalogIndex: BUILTIN_CATALOG,
      client: 'mihomo',
    });
    expect(lint.issues.some((issue) => issue.code === 'SHADOWED_RULE')).toBe(false);
  });
});
