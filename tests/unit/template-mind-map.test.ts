import { describe, expect, it } from 'vitest';
import { BUILTIN_CARDS, buildStarterTemplate } from '../../src/builtin';
import { applyOverlay } from '../../src/domain/templates/overlay';
import type { AppCard } from '../../src/shared/schemas/card';
import type { TemplateBody, TemplateOverlay } from '../../src/shared/schemas/template';
import {
  buildSetCardMatchersOp,
  getClientGeoCapabilityNote,
  isBinaryRemoteMatcher,
  maskSourceUrl,
  validateAndBuildMatcher,
  validateSourceMatcherDraft,
} from '../../src/web/components/templates/matcher-source-helpers';
import {
  buildMindMapGraph,
  buildPriorityMoveOp,
  computeFitTransform,
  layoutMindMap,
  moveNodeLayoutOffset,
} from '../../src/web/components/templates/mind-map-model';

const builtinCardMap = new Map(BUILTIN_CARDS.map((c) => [c.id, c]));

describe('mind-map-model', () => {
  it('wires PolicyRef edges strictly by stable ID even when two groups share the same display name', () => {
    const base = buildStarterTemplate('light').baseBody;
    const groupAlpha: AppCard = {
      id: 'group-alpha',
      slug: 'group-alpha',
      name: 'Duplicate Name',
      category: 'other',
      stage: 'app',
      group: { type: 'select', candidates: [{ kind: 'pool', poolId: 'pool-hk' }] },
      matchers: [{ kind: 'geosite', name: 'google' }],
    };
    const groupBeta: AppCard = {
      id: 'group-beta',
      slug: 'group-beta',
      name: 'Duplicate Name',
      category: 'other',
      stage: 'app',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [{ kind: 'geoip', name: 'cn' }],
    };
    const caller: AppCard = {
      id: 'caller-card',
      slug: 'caller-card',
      name: 'Caller',
      category: 'other',
      stage: 'app',
      group: { type: 'select', candidates: [{ kind: 'card', cardId: 'group-beta' }] },
      matchers: [{ kind: 'geosite', name: 'openai' }],
    };

    const body: TemplateBody = {
      ...base,
      slots: [{ id: 'slot-1', name: 'Main Airport', excludeInfo: true }],
      pools: [
        {
          id: 'pool-hk',
          name: 'HK Pool',
          sources: ['slot-1'],
          kind: 'region',
          region: 'HK',
          type: 'url-test',
          hidden: true,
        },
      ],
      embeddedCards: [groupAlpha, groupBeta, caller],
      cards: [
        { cardId: 'group-alpha', enabled: true },
        { cardId: 'group-beta', enabled: true },
        { cardId: 'caller-card', enabled: true },
      ],
      final: { kind: 'card', cardId: 'group-alpha' },
    };

    const graph = buildMindMapGraph(body, builtinCardMap);

    // Caller must connect to grp:group-beta, NOT grp:group-alpha
    expect(graph.edges.some((e) => e.from === 'grp:caller-card' && e.to === 'grp:group-beta')).toBe(true);
    expect(graph.edges.some((e) => e.from === 'grp:caller-card' && e.to === 'grp:group-alpha')).toBe(false);
    // FINAL connects to grp:group-alpha
    expect(graph.edges.some((e) => e.from === 'final:root' && e.to === 'grp:group-alpha')).toBe(true);
    expect(graph.danglingCount).toBe(0);
  });

  it('attaches ruleOnly fragments to targetCardId without creating a phantom group and links pool members', () => {
    const base = buildStarterTemplate('light').baseBody;
    const targetCard: AppCard = {
      id: 'media-main',
      slug: 'media-main',
      name: 'Media Main',
      category: 'streaming',
      stage: 'app',
      group: { type: 'select', candidates: [{ kind: 'pool', poolId: 'pool-stable' }] },
      matchers: [{ kind: 'geosite', name: 'netflix' }],
    };
    const fragmentCard: AppCard = {
      id: 'media-main-rule-1',
      slug: 'media-main-rule-1',
      name: 'media-main-rule-1',
      category: 'streaming',
      stage: 'app',
      ruleOnly: true,
      targetCardId: 'media-main',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [
        { kind: 'remote', url: 'https://example.com/list?token=SECRET123', behavior: 'domain', format: 'yaml' },
      ],
    };

    const body: TemplateBody = {
      ...base,
      slots: [{ id: 'slot-a', name: 'Slot A', excludeInfo: true }],
      pools: [
        {
          id: 'pool-hk',
          name: 'HK',
          sources: ['slot-a'],
          kind: 'region',
          region: 'HK',
          type: 'url-test',
          hidden: true,
        },
        {
          id: 'pool-stable',
          name: 'Stable',
          sources: 'all',
          kind: 'stability',
          type: 'fallback',
          members: ['pool-hk'],
          hidden: true,
        },
      ],
      embeddedCards: [targetCard, fragmentCard],
      cards: [
        { cardId: 'media-main', enabled: true },
        { cardId: 'media-main-rule-1', enabled: true },
      ],
      final: { kind: 'builtin', id: 'DIRECT' },
    };

    const graph = buildMindMapGraph(body, builtinCardMap);

    // Fragment node lives in source column and links directly to grp:media-main
    const fragNode = graph.nodes.find((n) => n.id === 'frag:media-main-rule-1');
    expect(fragNode?.column).toBe('source');
    expect(fragNode?.subtitle).not.toContain('SECRET123');
    expect(fragNode?.subtitle).toContain('token=***');
    expect(graph.nodes.some((n) => n.id === 'grp:media-main-rule-1')).toBe(false);
    expect(graph.edges.some((e) => e.from === 'frag:media-main-rule-1' && e.to === 'grp:media-main')).toBe(true);
    // Pool member edge
    expect(graph.edges.some((e) => e.from === 'pool:pool-stable' && e.to === 'pool:pool-hk')).toBe(true);
  });

  it('annotates dangling references and group cycles locally', () => {
    const base = buildStarterTemplate('light').baseBody;
    const cardA: AppCard = {
      id: 'cycle-a',
      slug: 'cycle-a',
      name: 'Cycle A',
      category: 'other',
      stage: 'app',
      group: { type: 'select', candidates: [{ kind: 'card', cardId: 'cycle-b' }] },
      matchers: [{ kind: 'geosite', name: 'cn' }],
    };
    const cardB: AppCard = {
      id: 'cycle-b',
      slug: 'cycle-b',
      name: 'Cycle B',
      category: 'other',
      stage: 'app',
      group: {
        type: 'select',
        candidates: [
          { kind: 'card', cardId: 'cycle-a' },
          { kind: 'pool', poolId: 'missing-pool' },
        ],
      },
      matchers: [{ kind: 'geoip', name: 'cn' }],
    };

    const body: TemplateBody = {
      ...base,
      embeddedCards: [cardA, cardB],
      cards: [
        { cardId: 'cycle-a', enabled: true },
        { cardId: 'cycle-b', enabled: true },
      ],
      final: { kind: 'builtin', id: 'DIRECT' },
    };

    const graph = buildMindMapGraph(body, builtinCardMap);
    expect(graph.cycleCount).toBeGreaterThan(0);
    expect(graph.danglingCount).toBeGreaterThan(0);
    expect(graph.nodes.find((n) => n.id === 'grp:cycle-a')?.diagnostics).toContain('cycle');
    expect(graph.nodes.find((n) => n.id === 'grp:cycle-b')?.diagnostics).toContain('dangling');
    expect(graph.nodes.some((n) => n.kind === 'dangling' && n.entityId === 'missing-pool')).toBe(true);
  });

  it('dragging/keyboard layout offsets only move visual coordinates without altering resolvedBody', () => {
    const base = buildStarterTemplate('light').baseBody;
    const snapshotBefore = JSON.stringify(base.cards);
    const graph = buildMindMapGraph(base, builtinCardMap);
    const initialLayout = layoutMindMap(graph, {});

    const targetNodeId = `src:${base.cards[0]!.cardId}`;
    const offsets = moveNodeLayoutOffset({}, targetNodeId, 48, 32);
    const movedLayout = layoutMindMap(graph, offsets);

    const beforePos = initialLayout.nodes.find((n) => n.id === targetNodeId)!;
    const afterPos = movedLayout.nodes.find((n) => n.id === targetNodeId)!;
    expect(afterPos.x).toBe(beforePos.x + 48);
    expect(afterPos.y).toBe(beforePos.y + 32);
    expect(JSON.stringify(base.cards)).toBe(snapshotBefore);

    // Explicit priority move uses anchor-based moveCard op
    const moveOp = buildPriorityMoveOp(base.cards, base.cards[1]!.cardId, 'up');
    expect(moveOp?.op).toBe('moveCard');

    // Fit transform stays bounded
    const fit = computeFitTransform(movedLayout.width, movedLayout.height, 360, 480);
    expect(fit.zoom).toBeGreaterThanOrEqual(0.45);
    expect(fit.zoom).toBeLessThanOrEqual(1.8);
  });
});

describe('matcher-source-helpers', () => {
  it('editing Geo -> URL creates setCardOverride overlay while preserving baseBody and non-remote matchers', async () => {
    const base = buildStarterTemplate('light').baseBody;
    const customCard: AppCard = {
      id: 'custom-geo-card',
      slug: 'custom-geo-card',
      name: 'Custom Geo Card',
      category: 'other',
      stage: 'app',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [
        { kind: 'geosite', name: 'netflix' },
        { kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'nflx.com' } }] },
      ],
    };
    const baseBody: TemplateBody = {
      ...base,
      embeddedCards: [customCard],
      cards: [...base.cards, { cardId: customCard.id, enabled: true }],
    };
    const baseSnapshot = JSON.stringify(baseBody);

    const validated = await validateAndBuildMatcher({
      kind: 'remote',
      url: 'https://rules.example.com/netflix.yaml?token=topsecret#frag',
      format: 'yaml',
      behavior: 'domain',
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const preservedNonRemote = customCard.matchers.filter((m) => m.kind === 'inline');
    const op = buildSetCardMatchersOp(baseBody.cards, customCard.id, [...preservedNonRemote, validated.matcher]);
    const overlay: TemplateOverlay = [op];
    const { resolved, conflicts } = applyOverlay(baseBody, overlay);

    expect(conflicts).toHaveLength(0);
    expect(JSON.stringify(baseBody)).toBe(baseSnapshot);
    const updatedCard = resolved.cards.find((c) => c.cardId === customCard.id);
    expect(updatedCard?.overrides?.matchers).toHaveLength(2);
    expect(updatedCard?.overrides?.matchers?.[0]?.kind).toBe('inline');
    expect(updatedCard?.overrides?.matchers?.[1]).toEqual({
      kind: 'remote',
      url: 'https://rules.example.com/netflix.yaml?token=topsecret',
      format: 'yaml',
      behavior: 'domain',
    });
  });

  it('rejects missing/unknown formats, SSRF URLs, and masks tokens in displayed URLs', async () => {
    const missingFmt = validateSourceMatcherDraft({
      kind: 'remote',
      url: 'https://example.com/rules.list',
      behavior: 'domain',
      format: '',
    });
    expect(missingFmt.ok).toBe(false);

    const unknownFmt = validateSourceMatcherDraft({
      kind: 'remote',
      url: 'https://example.com/rules.srs',
      behavior: 'domain',
      format: 'srs',
    });
    expect(unknownFmt.ok).toBe(false);

    const ssrfUrl = await validateAndBuildMatcher({
      kind: 'remote',
      url: 'http://127.0.0.1/rules.yaml',
      behavior: 'domain',
      format: 'yaml',
    });
    expect(ssrfUrl.ok).toBe(false);

    expect(maskSourceUrl('https://sub.example.com/sub/secret-token/list.yaml?auth=abc&flag=1')).toBe(
      'https://sub.example.com/sub/***/list.yaml?auth=***&flag=***',
    );

    expect(
      isBinaryRemoteMatcher({
        kind: 'remote',
        url: 'https://example.com/cn.mrs',
        behavior: 'domain',
        format: 'mrs',
      }),
    ).toBe(true);
  });

  it('reads client capabilities for Quantumult X and sing-box Geo conversion notes', () => {
    const qx = getClientGeoCapabilityNote('quantumult-x');
    expect(qx.geoip).toBe('native');
    expect(qx.geosite).toBe('none');
    expect(qx.isQxEquivalentGeosite).toBe(true);

    const singbox = getClientGeoCapabilityNote('sing-box');
    expect(singbox.geoip).toBe('ruleset');
    expect(singbox.geosite).toBe('ruleset');
    expect(singbox.isSingboxRuleset).toBe(true);
  });
});
