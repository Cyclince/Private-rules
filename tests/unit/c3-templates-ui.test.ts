import { describe, expect, it } from 'vitest';
import type { CompiledConfigResult } from '../../src/domain/templates/compilers/types';
import type { AppCard } from '../../src/shared/schemas/card';
import type { TemplateBody, TemplateRecord } from '../../src/shared/schemas/template';
import {
  buildTemplateEmbeddedGroupCards,
  groupTemplateCardsBySource,
} from '../../src/web/components/templates/card-source-groups';
import {
  createClientRequestSequencer,
  normalizeRuleConversions,
  summarizeClientConsistency,
} from '../../src/web/lib/template-consistency';
import { buildModuleDirectoryGroups, buildTemplateModuleSummaries } from '../../src/web/lib/template-modules-view';

function makeCard(id: string, name: string, extra?: Partial<AppCard>): AppCard {
  return {
    id,
    name,
    category: 'other',
    stage: 'proxy-service',
    origin: 'user',
    group: {
      type: 'select',
      candidates: [{ kind: 'builtin', id: 'DIRECT' }],
    },
    matchers: [{ kind: 'geosite', name: 'openai' }],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...extra,
  };
}

function makeBody(cards: TemplateBody['cards'], embeddedCards: AppCard[] = []): TemplateBody {
  return {
    version: 1,
    complexity: 'advanced',
    groupMode: 'select',
    emojiPrefix: true,
    output: 'full',
    dns: { mode: 'fake-ip' },
    slots: [],
    pools: [],
    regionGroups: [],
    cards,
    embeddedCards,
    final: { kind: 'builtin', id: 'DIRECT' },
    modules: [],
  };
}

function makeTemplate(
  id: string,
  name: string,
  body: TemplateBody,
  overlay: TemplateRecord['overlay'] = [],
): TemplateRecord {
  return {
    id,
    name,
    slug: id,
    description: '',
    baseKind: 'builtin',
    baseBody: body,
    overlay,
    currentVersion: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

describe('C3 template UI helpers', () => {
  it('groups cards by source, collapses builtin when external exists, nests ruleOnly fragments, and never mutates body', () => {
    const extMain = makeCard('ext-ai', 'AI 服务', { origin: 'user' });
    const extFragment = makeCard('card-ext123-rule-1', 'card-ext123-rule-1', {
      ruleOnly: true,
      targetCardId: 'ext-ai',
      matchers: [{ kind: 'geosite', name: 'anthropic' }],
    });
    const extSecond = makeCard('ext-media', '流媒体', { origin: 'user' });
    const userCard = makeCard('user-custom', '自建分组', { origin: 'user' });
    const builtinCard = makeCard('builtin-direct', '国内直连', { origin: 'builtin' });

    const originalOrder = [
      { cardId: 'builtin-direct', enabled: true },
      { cardId: 'ext-ai', enabled: true },
      { cardId: 'card-ext123-rule-1', enabled: true },
      { cardId: 'user-custom', enabled: true },
      { cardId: 'ext-media', enabled: false },
    ];
    const body = makeBody(originalOrder, [extMain, extFragment, extSecond]);
    const bodySnapshot = JSON.stringify(body);
    const cardMap = new Map<string, AppCard>([
      [userCard.id, userCard],
      [builtinCard.id, builtinCard],
    ]);

    const grouped = groupTemplateCardsBySource({
      body,
      cardMap,
      externalSourceLabel: 'ACL4SSR_Online',
      fragmentFallbackLabel: '附加规则',
    });

    // Body must remain completely untouched
    expect(JSON.stringify(body)).toBe(bodySnapshot);
    expect(body.cards.map((c) => c.cardId)).toEqual(originalOrder.map((c) => c.cardId));

    expect(grouped.hasExternalCards).toBe(true);
    expect(grouped.sections.map((s) => s.source)).toEqual(['embedded', 'user', 'builtin']);

    const embeddedSection = grouped.sections[0];
    expect(embeddedSection.externalLabel).toBe('ACL4SSR_Online');
    expect(embeddedSection.defaultCollapsed).toBe(false);
    expect(embeddedSection.items.map((i) => i.cardId)).toEqual(['ext-ai', 'ext-media']);
    expect(embeddedSection.items[0].fragments).toHaveLength(1);
    expect(embeddedSection.items[0].fragments[0].label).toBe('geosite:anthropic');
    expect(embeddedSection.items[0].fragments[0].label).not.toContain('card-ext123-rule-1');

    const userSection = grouped.sections[1];
    expect(userSection.defaultCollapsed).toBe(false);
    expect(userSection.items.map((i) => i.cardId)).toEqual(['user-custom']);

    const builtinSection = grouped.sections[2];
    expect(builtinSection.defaultCollapsed).toBe(true);
    expect(builtinSection.items.map((i) => i.cardId)).toEqual(['builtin-direct']);
  });

  it('preserves same-name cards with distinct IDs across templates without merging', () => {
    const ext1 = makeCard('ext-a-1', 'Proxy', { origin: 'user' });
    const ext2 = makeCard('ext-a-2', 'Proxy', { origin: 'user' });
    const tpl1 = makeTemplate('tpl-1', 'Template One', makeBody([], [ext1]));
    const tpl2 = makeTemplate('tpl-2', 'Template Two', makeBody([], [ext2]));

    const items = buildTemplateEmbeddedGroupCards([tpl1, tpl2]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ templateId: 'tpl-1', cardId: 'ext-a-1', name: 'Proxy' });
    expect(items[1]).toMatchObject({ templateId: 'tpl-2', cardId: 'ext-a-2', name: 'Proxy' });

    const bodySameName = makeBody(
      [
        { cardId: 'ext-a-1', enabled: true },
        { cardId: 'ext-a-2', enabled: true },
      ],
      [ext1, ext2],
    );
    const grouped = groupTemplateCardsBySource({ body: bodySameName, cardMap: new Map() });
    expect(grouped.sections[0].items.map((i) => i.cardId)).toEqual(['ext-a-1', 'ext-a-2']);
  });

  it('safely falls back for legacy reports missing ruleConversions or optional fields and redacts URLs', () => {
    expect(normalizeRuleConversions(undefined)).toEqual([]);
    expect(normalizeRuleConversions(null)).toEqual([]);

    const normalized = normalizeRuleConversions([
      {
        cardId: 'card-1',
        matcherIndex: 0,
        source: 'url-ruleset',
        mode: 'remote-reference',
        action: 'Proxy https://secret.example.com/sub/token123?auth=abc',
        diagnosticCodes: ['UNSUPPORTED_REMOTE_FORMAT'],
      },
      {
        cardId: 'card-2',
        matcherIndex: 1,
        source: 'geosite',
        mode: 'native',
      },
    ]);

    expect(normalized).toHaveLength(2);
    expect(normalized[0].action).toBe('Proxy https://secret.example.com/...');
    expect(normalized[0].action).not.toContain('token123');
    expect(normalized[0].action).not.toContain('auth=abc');
    expect(normalized[1].targetFormat).toBeUndefined();
    expect(normalized[1].diagnosticCodes).toBeUndefined();

    const legacyPreview: CompiledConfigResult = {
      client: 'mihomo',
      output: 'full',
      contentType: 'text/yaml',
      extension: '.yaml',
      content: 'rules: []',
      report: {
        client: 'mihomo',
        output: 'full',
        items: [],
        stats: {
          proxyProviders: 0,
          inlineProxies: 0,
          proxyGroups: 1,
          ruleProviders: 0,
          rules: 1,
          skippedRules: 0,
          appliedModules: [],
          skippedModules: [],
        },
      },
    };
    const summary = summarizeClientConsistency(legacyPreview);
    expect(summary.ruleConversions).toEqual([]);
  });

  it('ignores out-of-order late responses when switching clients rapidly', () => {
    const seq = createClientRequestSequencer();
    const first = seq.next('mihomo');
    const second = seq.next('sing-box');

    expect(seq.isLatest(first.seq, first.client)).toBe(false);
    expect(seq.isLatest(second.seq, second.client)).toBe(true);
  });

  it('resolves module directory and per-template module summaries from baseBody + overlay', () => {
    const body = makeBody([]);
    body.modules = [{ id: 'sniffer', enabled: true }];
    const tpl = makeTemplate('tpl-mod', 'Mod Template', body, [
      { op: 'setModule', moduleId: 'dns-leak-guard', enabled: true, params: { strict: true } },
      { op: 'setModule', moduleId: 'sniffer', enabled: false },
    ]);

    const groups = buildModuleDirectoryGroups([tpl]);
    const dnsGroup = groups.find((g) => g.group.id === 'dns-privacy');
    const leakGuard = dnsGroup?.modules.find((m) => m.meta.id === 'dns-leak-guard');
    expect(leakGuard?.enabledTemplates).toHaveLength(1);
    expect(leakGuard?.enabledTemplates[0].templateId).toBe('tpl-mod');
    expect(leakGuard?.meta.supportedClients).toContain('mihomo');

    const summaries = buildTemplateModuleSummaries([tpl]);
    expect(summaries[0].enabledModules.map((m) => m.meta.id)).toEqual(['dns-leak-guard']);
  });
});
