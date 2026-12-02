import { describe, expect, it } from 'vitest';
import {
  importMihomoYaml,
  importSubconverterIni,
  resolveTemplateCards,
  validateTemplateGraph,
} from '../../src/domain/templates';
import { splitLeadingEmoji } from '../../src/domain/templates/importers/shared';
import { appCardSchema, templateBodySchema } from '../../src/shared/schemas';

const SYNTHETIC_COMMUNITY_INI = `[custom]
enable_rule_generator=true
overwrite_original_rules=true

; Non-contiguous direct group + builtin DIRECT + region & service rules
ruleset=🎯 全球直连,[]DOMAIN-SUFFIX,lan.example
ruleset=🤖 OpenAI,[]GEOSITE,openai
ruleset=🎯 全球直连,[]GEOIP,CN,no-resolve
ruleset=DIRECT,[]DOMAIN,direct-only.example
ruleset=🎬 流媒体,[]GEOSITE,netflix
ruleset=🎯 全球直连,[]IP-CIDR,10.0.0.0/8,no-resolve
ruleset=🐟 漏网之鱼,[]FINAL

custom_proxy_group=🚀 节点选择\`select\`[]♻️ 自动选择\`[]🇭🇰 香港节点\`[]🇯🇵 日本节点\`[]DIRECT\`https://www.gstatic.com/generate_204
custom_proxy_group=♻️ 自动选择\`url-test\`.*\`https://www.gstatic.com/generate_204\`300,,50
custom_proxy_group=🇭🇰 香港节点\`url-test\`(港|HK|Hong Kong)\`https://www.gstatic.com/generate_204\`300,,50
custom_proxy_group=🇯🇵 日本节点\`url-test\`((?<!尼|-)日|JP|Tokyo)\`https://www.gstatic.com/generate_204\`300,,50
custom_proxy_group=🤖 OpenAI\`select\`[]🇯🇵 日本节点\`[]🚀 节点选择
custom_proxy_group=🎬 流媒体\`select\`[]🇭🇰 香港节点\`[]🚀 节点选择
custom_proxy_group=🎯 全球直连\`select\`[]DIRECT\`[]🚀 节点选择
custom_proxy_group=🐟 漏网之鱼\`select\`[]🚀 节点选择\`[]DIRECT
`;

const SYNTHETIC_COMMUNITY_YAML = `proxy-providers:
  SubMain:
    type: http
    url: "https://sub.example.invalid/api/v1/client/subscribe?token=secret"
    interval: 3600

proxy-groups:
  - name: "🚀 节点选择"
    type: select
    proxies:
      - "🇭🇰 香港节点"
      - "🇯🇵 日本节点"
      - DIRECT
  - name: "🇭🇰 香港节点"
    type: url-test
    use:
      - SubMain
    filter: "(?i)港|HK|Hong Kong"
    exclude-filter: "倍|实验"
    url: "https://cp.cloudflare.com/generate_204"
    interval: 300
    tolerance: 50
  - name: "🇯🇵 日本节点"
    type: fallback
    include-all: true
    filter: "((?<!尼|-)日|JP|Japan)"
    url: "https://cp.cloudflare.com/generate_204"
    interval: 300
  - name: "🎯 全球直连"
    type: select
    proxies:
      - DIRECT
      - "🚀 节点选择"
  - name: "🤖 AI 服务"
    type: select
    proxies:
      - "🇯🇵 日本节点"
      - "🚀 节点选择"

rules:
  - DOMAIN-SUFFIX,lan.example,🎯 全球直连
  - GEOSITE,openai,🤖 AI 服务
  - GEOIP,CN,🎯 全球直连,no-resolve
  - DOMAIN,builtin-direct.example,DIRECT
  - MATCH,🚀 节点选择
`;

describe('community template importer upgrades (C1a4)', () => {
  describe('splitLeadingEmoji', () => {
    it('splits flags, single regional indicators, variation selectors, ZWJ sequences, and preserves emoji-only names', () => {
      expect(splitLeadingEmoji('🇭🇰 香港节点')).toEqual({ cleanName: '香港节点', rawEmoji: '🇭🇰' });
      expect(splitLeadingEmoji('🇬 谷歌')).toEqual({ cleanName: '谷歌', rawEmoji: '🇬' });
      expect(splitLeadingEmoji('♻️ 自动选择')).toEqual({ cleanName: '自动选择', rawEmoji: '♻️' });
      expect(splitLeadingEmoji('Ⓜ️ 微软服务')).toEqual({ cleanName: '微软服务', rawEmoji: 'Ⓜ️' });
      expect(splitLeadingEmoji('🧑‍💻 开发者')).toEqual({ cleanName: '开发者', rawEmoji: '🧑‍💻' });
      expect(splitLeadingEmoji('🚀节点选择')).toEqual({ cleanName: '节点选择', rawEmoji: '🚀' });
      expect(splitLeadingEmoji('节点选择')).toEqual({ cleanName: '节点选择' });
      expect(splitLeadingEmoji('🚀')).toEqual({ cleanName: '🚀' });
    });
  });

  it('emits ruleOnly + targetCardId for non-contiguous INI groups and ruleOnly + hidden for builtin targets', () => {
    const result = importSubconverterIni(SYNTHETIC_COMMUNITY_INI, { name: 'Synthetic Community INI' });

    expect(() => templateBodySchema.parse(result.body)).not.toThrow();
    for (const card of result.cards) {
      expect(() => appCardSchema.parse(card)).not.toThrow();
    }

    const directCards = result.cards.filter((c) => c.name === '全球直连');
    // 1 main declared card + 2 non-contiguous split ruleOnly cards
    expect(directCards).toHaveLength(3);

    const mainDirect = directCards.find((c) => !c.ruleOnly);
    const splitDirects = directCards.filter((c) => c.ruleOnly);
    expect(mainDirect).toBeDefined();
    expect(mainDirect?.hidden).toBeFalsy();
    expect(mainDirect?.rawEmoji).toBe('🎯');

    expect(splitDirects).toHaveLength(2);
    for (const splitCard of splitDirects) {
      expect(splitCard.ruleOnly).toBe(true);
      expect(splitCard.hidden).toBe(true);
      expect(splitCard.targetCardId).toBe(mainDirect!.id);
      expect(splitCard.group.candidates).toEqual([{ kind: 'card', cardId: mainDirect!.id }]);
    }

    // Builtin DIRECT ruleset card also marks ruleOnly + hidden without requiring targetCardId
    const builtinDirectRuleCard = result.cards.find(
      (c) =>
        c.ruleOnly === true &&
        c.group.candidates.length === 1 &&
        c.group.candidates[0].kind === 'builtin' &&
        c.group.candidates[0].id === 'DIRECT',
    );
    expect(builtinDirectRuleCard).toBeDefined();
    expect(builtinDirectRuleCard?.hidden).toBe(true);
    expect(builtinDirectRuleCard?.targetCardId).toBeUndefined();
  });

  it('normalizes cross-engine incompatible region regexes (lookbehind) to built-in pools in both INI and YAML', () => {
    const iniResult = importSubconverterIni(SYNTHETIC_COMMUNITY_INI);
    const yamlResult = importMihomoYaml(SYNTHETIC_COMMUNITY_YAML);

    for (const result of [iniResult, yamlResult]) {
      const jpPool = result.body.pools?.find((p) => p.region === 'JP');
      const hkPool = result.body.pools?.find((p) => p.region === 'HK');

      expect(jpPool).toBeDefined();
      expect(jpPool?.include).toBeUndefined();
      expect(
        result.report.items.some(
          (item) => item.code === 'REGION_REGEX_NORMALIZED_TO_BUILTIN' && item.severity === 'info',
        ),
      ).toBe(true);

      // Compatible HK regex is preserved
      expect(hkPool).toBeDefined();
      expect(hkPool?.include).toBeTruthy();
    }
  });

  it('outputs standard beta.4 body.pools and pool PolicyRefs instead of legacy regionGroups', () => {
    const iniResult = importSubconverterIni(SYNTHETIC_COMMUNITY_INI);
    const yamlResult = importMihomoYaml(SYNTHETIC_COMMUNITY_YAML);

    for (const result of [iniResult, yamlResult]) {
      expect(() => templateBodySchema.parse(result.body)).not.toThrow();
      expect(result.body.regionGroups).toBeUndefined();
      expect(result.body.pools?.map((p) => p.region)).toEqual(['HK', 'JP']);

      for (const pool of result.body.pools ?? []) {
        expect(pool.kind).toBe('region');
        expect(pool.hidden).toBe(true);
        expect(pool.sources.length).toBeGreaterThan(0);
      }

      const proxyHub = result.cards.find((c) => c.name === '节点选择');
      expect(proxyHub).toBeDefined();
      const poolRefs = proxyHub!.group.candidates.filter((ref) => ref.kind === 'pool');
      expect(poolRefs).toHaveLength(2);
      expect(poolRefs.map((ref) => (ref.kind === 'pool' ? ref.poolId : ''))).toEqual(
        result.body.pools?.map((p) => p.id),
      );
    }
  });

  it('strips leading emoji into rawEmoji, initializes emojiPrefix, and toggles display names via resolveTemplateCards', () => {
    const iniResult = importSubconverterIni(SYNTHETIC_COMMUNITY_INI);
    expect(iniResult.body.emojiPrefix).toBe(true);

    const openAiCard = iniResult.cards.find((c) => c.name === 'OpenAI');
    expect(openAiCard).toBeDefined();
    expect(openAiCard?.rawEmoji).toBe('🤖');

    // emojiPrefix: true restores original rawEmoji
    const resolvedWithEmoji = resolveTemplateCards(iniResult.body, []);
    const openAiWithEmoji = resolvedWithEmoji.cards.find((c) => c.cardId === openAiCard!.id);
    expect(openAiWithEmoji?.effective.name).toBe('🤖 OpenAI');

    // emojiPrefix: false outputs clean name without emoji
    const resolvedWithoutEmoji = resolveTemplateCards({ ...iniResult.body, emojiPrefix: false }, []);
    const openAiWithoutEmoji = resolvedWithoutEmoji.cards.find((c) => c.cardId === openAiCard!.id);
    expect(openAiWithoutEmoji?.effective.name).toBe('OpenAI');

    // Fewer than 50% groups with emoji -> emojiPrefix: false
    const plainYaml = `proxy-groups:
  - name: "Proxy"
    type: select
    proxies:
      - DIRECT
  - name: "Stream"
    type: select
    proxies:
      - Proxy
  - name: "🎯 Direct"
    type: select
    proxies:
      - DIRECT
rules:
  - MATCH,Proxy
`;
    const plainResult = importMihomoYaml(plainYaml);
    expect(plainResult.body.emojiPrefix).toBe(false);
  });

  it('embeds all imported cards in body.embeddedCards so resolveTemplateCards and validateTemplateGraph pass without global cards', () => {
    const iniResult = importSubconverterIni(SYNTHETIC_COMMUNITY_INI);
    const yamlResult = importMihomoYaml(SYNTHETIC_COMMUNITY_YAML);

    for (const result of [iniResult, yamlResult]) {
      expect(result.body.embeddedCards).toBeDefined();
      expect(result.body.embeddedCards).toHaveLength(result.cards.length);

      const resolved = resolveTemplateCards(result.body, []);
      expect(resolved.missingCardIds).toEqual([]);
      expect(resolved.cards).toHaveLength(result.cards.length);

      const validation = validateTemplateGraph(result.body, []);
      expect(validation.ok).toBe(true);
      expect(validation.missingRefs).toEqual([]);
      expect(validation.cycles).toEqual([]);
      expect(validation.disabledRefs).toEqual([]);
    }
  });
});
