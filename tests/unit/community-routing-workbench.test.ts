import { describe, expect, it } from 'vitest';
import { resolveTemplateCards } from '../../src/domain/templates/model';
import { applyOverlay } from '../../src/domain/templates/overlay';
import type { AppCard } from '../../src/shared/schemas/card';
import type { TemplateBody, TemplateOverlay, TemplateRecord } from '../../src/shared/schemas/template';
import { appendOverlayOp } from '../../src/web/lib/overlay-ops';
import {
  buildCardEnabledOverlay,
  buildDefaultCandidateOverlay,
  buildWorkbenchRows,
  filterWorkbenchRows,
  formatRemoteMatcherDisplay,
  getValidCandidatesForCard,
  isCommunityRoutingTemplate,
  isValidPolicyRefInBody,
  orderWorkbenchCards,
  reorderCandidatesForDefault,
  summarizeMatcher,
} from '../../src/web/components/templates/community-routing-helpers';

function makeEmbeddedCard(overrides: Partial<AppCard> & Pick<AppCard, 'id' | 'name'>): AppCard {
  return {
    id: overrides.id,
    slug: overrides.id,
    name: overrides.name,
    category: overrides.category ?? 'streaming',
    stage: overrides.stage ?? 'app',
    group: overrides.group ?? {
      type: 'select',
      candidates: [
        { kind: 'card', cardId: 'tpl:proxy' },
        { kind: 'pool', poolId: 'pool-jp' },
        { kind: 'builtin', id: 'DIRECT' },
      ],
    },
    matchers: overrides.matchers ?? [
      {
        kind: 'remote',
        url: 'https://raw.githubusercontent.com/example/rules/main/service.list',
        behavior: 'classical',
        format: 'text',
      },
    ],
    origin: overrides.origin ?? 'user',
    ...overrides,
  };
}

function makeCommunityBody(overrides: Partial<TemplateBody> = {}): TemplateBody {
  const embeddedCards: AppCard[] = overrides.embeddedCards ?? [
    makeEmbeddedCard({
      id: 'tpl:proxy',
      name: '节点选择',
      rawEmoji: '🚀',
      matchers: [],
      group: {
        type: 'select',
        candidates: [
          { kind: 'pool', poolId: 'pool-jp' },
          { kind: 'builtin', id: 'DIRECT' },
        ],
      },
    }),
    makeEmbeddedCard({
      id: 'tpl:direct',
      name: '全球直连',
      rawEmoji: '🎯',
      stage: 'domestic',
      group: {
        type: 'select',
        candidates: [
          { kind: 'builtin', id: 'DIRECT' },
          { kind: 'card', cardId: 'tpl:proxy' },
        ],
      },
    }),
    makeEmbeddedCard({
      id: 'tpl:youtube',
      name: 'YouTube',
      rawEmoji: '▶️',
      group: {
        type: 'url-test',
        candidates: [
          { kind: 'card', cardId: 'tpl:proxy' },
          { kind: 'pool', poolId: 'pool-jp' },
          { kind: 'pool', poolId: 'pool-us' },
          { kind: 'builtin', id: 'DIRECT' },
        ],
        test: {
          url: 'https://cp.cloudflare.com/generate_204',
          intervalSec: 300,
          toleranceMs: 50,
        },
      },
    }),
    makeEmbeddedCard({
      id: 'tpl:direct-frag-1',
      name: '全球直连（分段）',
      stage: 'pre-direct',
      ruleOnly: true,
      targetCardId: 'tpl:direct',
      matchers: [
        { kind: 'geosite', name: 'private' },
        { kind: 'geoip', name: 'private', noResolve: true },
      ],
    }),
    makeEmbeddedCard({
      id: 'tpl:orphan-frag',
      name: '失效分段',
      stage: 'pre-direct',
      ruleOnly: true,
      targetCardId: 'tpl:nonexistent',
      matchers: [{ kind: 'geosite', name: 'cn' }],
    }),
  ];

  return {
    slots: [{ id: 'slot-1', name: 'Main Airport', excludeInfo: true }],
    pools: [
      {
        id: 'pool-jp',
        name: '🇯🇵 日本节点',
        sources: 'all',
        kind: 'region',
        region: 'JP',
        type: 'url-test',
        include: '日本|JP',
        hidden: true,
      },
      {
        id: 'pool-us',
        name: '🇺🇸 美国节点',
        sources: 'all',
        kind: 'region',
        region: 'US',
        type: 'url-test',
        include: '美国|US',
        hidden: true,
      },
    ],
    cards: embeddedCards.map((c) => ({ cardId: c.id, enabled: true })),
    embeddedCards,
    manualCardOrder: true,
    emojiPrefix: true,
    groupMode: 'select',
    complexity: 'advanced',
    final: { kind: 'card', cardId: 'tpl:proxy' },
    output: 'standard',
    dns: { mode: 'fake-ip' },
    modules: [],
    ...overrides,
  };
}

describe('community routing workbench helpers', () => {
  it('detects community templates by upstreamMeta or embeddedCards only', () => {
    const localBody = makeCommunityBody({ embeddedCards: undefined });
    const localRecord: Pick<TemplateRecord, 'upstreamMeta' | 'baseBody'> = {
      baseBody: localBody,
    };
    expect(isCommunityRoutingTemplate(localRecord, localBody)).toBe(false);

    const embeddedBody = makeCommunityBody();
    expect(isCommunityRoutingTemplate({ baseBody: localBody }, embeddedBody)).toBe(true);

    const upstreamRecord: Pick<TemplateRecord, 'upstreamMeta' | 'baseBody'> = {
      baseBody: localBody,
      upstreamMeta: {
        sourceName: 'Aethersailor',
        format: 'acl4ssr-ini',
        sourceUrl: 'https://example.test/config.ini',
      },
    };
    expect(isCommunityRoutingTemplate(upstreamRecord, localBody)).toBe(true);
  });

  it('links ruleOnly fragment rows to their main card and syncs disabled/missing states', () => {
    const baseBody = makeCommunityBody();
    const overlay: TemplateOverlay = [{ op: 'setCardEnabled', cardId: 'tpl:direct', enabled: false }];
    const resolvedBody = applyOverlay(baseBody, overlay).resolved;
    const resolved = resolveTemplateCards(resolvedBody, []);
    const rows = buildWorkbenchRows(resolved.cards, resolvedBody, overlay);

    const proxyRow = rows.find((r) => r.card.cardId === 'tpl:proxy');
    expect(proxyRow?.kind).toBe('main');
    if (proxyRow?.kind === 'main') {
      expect(proxyRow.isCandidateOnly).toBe(true);
      expect(proxyRow.matcherCount).toBe(0);
    }

    const fragRow = rows.find((r) => r.card.cardId === 'tpl:direct-frag-1');
    expect(fragRow?.kind).toBe('fragment');
    if (fragRow?.kind === 'fragment') {
      expect(fragRow.targetMissing).toBe(false);
      expect(fragRow.targetCard?.effective.name).toBe('🎯 全球直连');
      expect(fragRow.disabledByMain).toBe(true);
      expect(fragRow.effectivelyDisabled).toBe(true);
      expect(fragRow.matcherCount).toBe(2);
    }

    const orphanRow = rows.find((r) => r.card.cardId === 'tpl:orphan-frag');
    expect(orphanRow?.kind).toBe('fragment');
    if (orphanRow?.kind === 'fragment') {
      expect(orphanRow.targetMissing).toBe(true);
      expect(orphanRow.targetCard).toBeUndefined();
      expect(orphanRow.effectivelyDisabled).toBe(true);
    }

    // Fragment pointing to another ruleOnly fragment must also be treated as targetMissing & effectivelyDisabled
    const fragToFragBody = makeCommunityBody({
      embeddedCards: [
        ...baseBody.embeddedCards!,
        makeEmbeddedCard({
          id: 'tpl:frag-to-frag',
          name: '嵌套分段',
          stage: 'pre-direct',
          ruleOnly: true,
          targetCardId: 'tpl:direct-frag-1',
          matchers: [{ kind: 'geosite', name: 'cn' }],
        }),
      ],
    });
    const fragToFragResolved = resolveTemplateCards(fragToFragBody, []);
    const fragToFragRows = buildWorkbenchRows(fragToFragResolved.cards, fragToFragBody, []);
    const nestedFrag = fragToFragRows.find((r) => r.card.cardId === 'tpl:frag-to-frag');
    expect(nestedFrag?.kind).toBe('fragment');
    if (nestedFrag?.kind === 'fragment') {
      expect(nestedFrag.targetMissing).toBe(true);
      expect(nestedFrag.effectivelyDisabled).toBe(true);
    }
    const enabledOnlyNested = filterWorkbenchRows(fragToFragRows, {
      search: '',
      enabledOnly: true,
      modifiedOnly: false,
    });
    expect(enabledOnlyNested.some((r) => r.card.cardId === 'tpl:orphan-frag')).toBe(false);
    expect(enabledOnlyNested.some((r) => r.card.cardId === 'tpl:frag-to-frag')).toBe(false);
  });

  it('reorders default candidate to index 0 while preserving other candidates, group.type, test, and baseBody', () => {
    const baseBody = makeCommunityBody();
    const baseSnapshot = structuredClone(baseBody);
    const initialOverlay: TemplateOverlay = [
      {
        op: 'setCardOverride',
        cardId: 'tpl:youtube',
        overrides: {
          name: '▶️ YouTube 专线',
          group: {
            type: 'fallback',
            test: {
              url: 'https://www.gstatic.com/generate_204',
              intervalSec: 180,
              toleranceMs: 80,
            },
          },
        },
      },
    ];

    const youtubeBase = baseBody.embeddedCards!.find((c) => c.id === 'tpl:youtube')!;
    const reordered = reorderCandidatesForDefault(youtubeBase.group.candidates, 'pool:pool-us');
    expect(reordered).toEqual([
      { kind: 'pool', poolId: 'pool-us' },
      { kind: 'card', cardId: 'tpl:proxy' },
      { kind: 'pool', poolId: 'pool-jp' },
      { kind: 'builtin', id: 'DIRECT' },
    ]);

    const nextOverlay = buildDefaultCandidateOverlay(
      initialOverlay,
      'tpl:youtube',
      youtubeBase.group.candidates,
      'pool:pool-us',
    );
    expect(nextOverlay).not.toBeNull();
    expect(nextOverlay).toHaveLength(1);

    const applied = applyOverlay(baseBody, nextOverlay!).resolved;
    const resolved = resolveTemplateCards(applied, []);
    const youtubeResolved = resolved.cards.find((c) => c.cardId === 'tpl:youtube')!;

    expect(youtubeResolved.effective.name).toBe('▶️ YouTube 专线');
    expect(youtubeResolved.effectiveGroupType).toBe('fallback');
    expect(youtubeResolved.effective.group.type).toBe('fallback');
    expect(youtubeResolved.effective.group.test).toEqual({
      url: 'https://www.gstatic.com/generate_204',
      intervalSec: 180,
      toleranceMs: 80,
    });
    expect(youtubeResolved.effective.group.candidates).toEqual([
      { kind: 'pool', poolId: 'pool-us' },
      { kind: 'card', cardId: 'tpl:proxy' },
      { kind: 'pool', poolId: 'pool-jp' },
      { kind: 'builtin', id: 'DIRECT' },
    ]);
    expect(baseBody).toEqual(baseSnapshot);
  });

  it('compacts repeated setCardEnabled ops without mutating baseBody or existing anchors', () => {
    const overlay0: TemplateOverlay = [
      { op: 'addCard', cardId: 'tpl:custom', enabled: true, beforeCardId: 'tpl:youtube' },
    ];
    const overlay1 = buildCardEnabledOverlay(overlay0, 'tpl:youtube', false);
    const overlay2 = buildCardEnabledOverlay(overlay1, 'tpl:youtube', true);

    expect(overlay2).toEqual([
      { op: 'addCard', cardId: 'tpl:custom', enabled: true, beforeCardId: 'tpl:youtube' },
      { op: 'setCardEnabled', cardId: 'tpl:youtube', enabled: true },
    ]);
  });

  it('filters by search, enabledOnly (including fragments whose main card is disabled), and modifiedOnly', () => {
    const baseBody = makeCommunityBody();
    const overlay: TemplateOverlay = [{ op: 'setCardEnabled', cardId: 'tpl:direct', enabled: false }];
    const resolvedBody = applyOverlay(baseBody, overlay).resolved;
    const resolved = resolveTemplateCards(resolvedBody, []);
    const rows = buildWorkbenchRows(resolved.cards, resolvedBody, overlay);

    const enabledRows = filterWorkbenchRows(rows, { search: '', enabledOnly: true, modifiedOnly: false });
    expect(enabledRows.some((r) => r.card.cardId === 'tpl:direct')).toBe(false);
    expect(enabledRows.some((r) => r.card.cardId === 'tpl:direct-frag-1')).toBe(false);
    expect(enabledRows.some((r) => r.card.cardId === 'tpl:youtube')).toBe(true);

    const modifiedRows = filterWorkbenchRows(rows, { search: '', enabledOnly: false, modifiedOnly: true });
    expect(modifiedRows.map((r) => r.card.cardId)).toEqual(['tpl:direct']);

    const searchDirect = filterWorkbenchRows(rows, { search: '全球直连', enabledOnly: false, modifiedOnly: false });
    expect(searchDirect.map((r) => r.card.cardId)).toEqual(['tpl:direct', 'tpl:direct-frag-1']);
  });

  it('respects manualCardOrder and falls back to rule emission order when manualCardOrder is false', () => {
    const manualBody = makeCommunityBody({ manualCardOrder: true });
    const manualResolved = resolveTemplateCards(manualBody, []);
    expect(orderWorkbenchCards(manualResolved.cards, manualBody).map((c) => c.cardId)).toEqual(
      manualBody.cards.map((c) => c.cardId),
    );

    const autoBody = makeCommunityBody({
      manualCardOrder: false,
      cardLibrary: 'v2',
    });
    const autoResolved = resolveTemplateCards(autoBody, []);
    const orderedIds = orderWorkbenchCards(autoResolved.cards, autoBody).map((c) => c.cardId);
    // pre-direct fragments come before app YouTube, which comes before domestic, and 0-matcher proxy comes after matcher cards
    expect(orderedIds.indexOf('tpl:direct-frag-1')).toBeLessThan(orderedIds.indexOf('tpl:youtube'));
    expect(orderedIds.indexOf('tpl:youtube')).toBeLessThan(orderedIds.indexOf('tpl:direct'));
    expect(orderedIds.indexOf('tpl:direct')).toBeLessThan(orderedIds.indexOf('tpl:proxy'));
  });

  it('strips credentials, query tokens, and arbitrary path tokens from remote matcher URLs', () => {
    const cases = [
      {
        url: 'https://user:secret-pass@private.example.com/org/repo/rules/Apple.list?token=SUPER_SECRET_123&auth=xyz',
        expectedHost: 'private.example.com',
        secrets: ['SUPER_SECRET_123', 'secret-pass', 'user', 'Apple.list', 'org'],
      },
      {
        url: 'https://rules.example.com/sub/private-secret-token',
        expectedHost: 'rules.example.com',
        secrets: ['private-secret-token', '/sub/'],
      },
      {
        url: 'https://cdn.example.net/any/path-secret-token/list.yaml',
        expectedHost: 'cdn.example.net',
        secrets: ['path-secret-token', 'list.yaml'],
      },
    ];

    for (const testCase of cases) {
      const display = formatRemoteMatcherDisplay(testCase.url);
      expect(display.host).toBe(testCase.expectedHost);
      expect(display.pathLabel).toBe('/…');
      expect(display.sanitizedUrl).toBe(`https://${testCase.expectedHost}/…`);

      const summary = summarizeMatcher({
        kind: 'remote',
        url: testCase.url,
        behavior: 'domain',
        format: 'mrs',
      });
      expect(summary.title).toBe(testCase.expectedHost);
      expect(summary.detail).toBe('/…');

      const serialized = JSON.stringify({ display, summary });
      for (const secret of testCase.secrets) {
        expect(serialized).not.toContain(secret);
      }
    }
  });

  it('preserves null-clear barrier and add/remove barriers in appendOverlayOp setCardOverride', () => {
    const baseBody = makeCommunityBody();
    baseBody.cards[2] = {
      cardId: 'tpl:youtube',
      enabled: true,
      overrides: { name: 'old', group: { type: 'url-test' } },
    };

    // 1. Null-clear barrier must NOT be deleted when appending a non-null setCardOverride
    const withClear: TemplateOverlay = [{ op: 'setCardOverride', cardId: 'tpl:youtube', overrides: null }];
    const afterSet = appendOverlayOp(withClear, {
      op: 'setCardOverride',
      cardId: 'tpl:youtube',
      overrides: { name: 'new' },
    });
    expect(afterSet).toEqual([
      { op: 'setCardOverride', cardId: 'tpl:youtube', overrides: null },
      { op: 'setCardOverride', cardId: 'tpl:youtube', overrides: { name: 'new' } },
    ]);
    const replayed = applyOverlay(baseBody, afterSet).resolved;
    expect(replayed.cards[2]?.overrides).toEqual({ name: 'new' });

    // 2. Step-by-step candidate updates after a clear preserve other fields without resurrecting base overrides
    const afterCandidate = buildDefaultCandidateOverlay(
      afterSet,
      'tpl:youtube',
      baseBody.embeddedCards!.find((c) => c.id === 'tpl:youtube')!.group.candidates,
      'pool:pool-us',
    );
    expect(afterCandidate).toHaveLength(2);
    const replayedAfterCandidate = applyOverlay(baseBody, afterCandidate!).resolved;
    expect(replayedAfterCandidate.cards[2]?.overrides).toEqual({
      name: 'new',
      group: {
        candidates: [
          { kind: 'pool', poolId: 'pool-us' },
          { kind: 'card', cardId: 'tpl:proxy' },
          { kind: 'pool', poolId: 'pool-jp' },
          { kind: 'builtin', id: 'DIRECT' },
        ],
      },
    });

    // 3. Do not merge across removeCard / addCard barriers
    const acrossBarrier = appendOverlayOp(
      [
        { op: 'setCardOverride', cardId: 'tpl:youtube', overrides: { name: 'before-remove' } },
        { op: 'removeCard', cardId: 'tpl:youtube' },
        { op: 'addCard', cardId: 'tpl:youtube', enabled: true },
      ],
      { op: 'setCardOverride', cardId: 'tpl:youtube', overrides: { stage: 'ip' } },
    );
    expect(acrossBarrier).toHaveLength(4);
    expect(acrossBarrier[0]).toEqual({
      op: 'setCardOverride',
      cardId: 'tpl:youtube',
      overrides: { name: 'before-remove' },
    });
    expect(acrossBarrier[3]).toEqual({
      op: 'setCardOverride',
      cardId: 'tpl:youtube',
      overrides: { stage: 'ip' },
    });
  });

  it('excludes missing, disabled, and ruleOnly card refs from valid L2 candidates', () => {
    const baseBody = makeCommunityBody({
      embeddedCards: [
        makeEmbeddedCard({ id: 'tpl:proxy', name: '节点选择', matchers: [] }),
        makeEmbeddedCard({ id: 'tpl:disabled', name: '已停用组' }),
        makeEmbeddedCard({ id: 'tpl:frag', name: '分段', ruleOnly: true, targetCardId: 'tpl:proxy' }),
        makeEmbeddedCard({
          id: 'tpl:main',
          name: '主组',
          group: {
            type: 'select',
            candidates: [
              { kind: 'card', cardId: 'tpl:disabled' },
              { kind: 'card', cardId: 'tpl:missing' },
              { kind: 'card', cardId: 'tpl:frag' },
              { kind: 'card', cardId: 'tpl:main' },
              { kind: 'card', cardId: 'tpl:proxy' },
              { kind: 'builtin', id: 'DIRECT' },
            ],
          },
        }),
      ],
    });
    baseBody.cards = [
      { cardId: 'tpl:proxy', enabled: true },
      { cardId: 'tpl:disabled', enabled: false },
      { cardId: 'tpl:frag', enabled: true },
      { cardId: 'tpl:main', enabled: true },
    ];

    expect(isValidPolicyRefInBody({ kind: 'card', cardId: 'tpl:disabled' }, baseBody, 'tpl:main')).toBe(false);
    expect(isValidPolicyRefInBody({ kind: 'card', cardId: 'tpl:missing' }, baseBody, 'tpl:main')).toBe(false);
    expect(isValidPolicyRefInBody({ kind: 'card', cardId: 'tpl:frag' }, baseBody, 'tpl:main')).toBe(false);
    expect(isValidPolicyRefInBody({ kind: 'card', cardId: 'tpl:main' }, baseBody, 'tpl:main')).toBe(false);
    expect(isValidPolicyRefInBody({ kind: 'card', cardId: 'tpl:proxy' }, baseBody, 'tpl:main')).toBe(true);

    const resolved = resolveTemplateCards(baseBody, []);
    const cardById = new Map(resolved.cards.map((c) => [c.cardId, c]));
    const mainResolved = cardById.get('tpl:main')!;
    expect(getValidCandidatesForCard(mainResolved, baseBody, cardById)).toEqual([
      { kind: 'card', cardId: 'tpl:proxy' },
      { kind: 'builtin', id: 'DIRECT' },
    ]);
  });
});
