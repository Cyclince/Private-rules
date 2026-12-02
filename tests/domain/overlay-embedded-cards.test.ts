import { describe, expect, it } from 'vitest';
import { resolveTemplateCards } from '../../src/domain/templates/model';
import { applyOverlay, rebaseOverlay } from '../../src/domain/templates/overlay';
import { planRulesetReferences } from '../../src/domain/templates/planner';
import { orderTemplateRuleEmissions } from '../../src/domain/templates/rule-order';
import type { AppCard } from '../../src/shared/schemas/card';
import { templateOverlayOpSchema, type TemplateBody, type TemplateOverlayOp } from '../../src/shared/schemas/template';
import { buildInsertUserRulesetOverlay } from '../../src/web/components/templates/community-routing-helpers';

function makeMainCard(id: string, name: string, stage: AppCard['stage'] = 'app'): AppCard {
  return {
    id,
    slug: id,
    name,
    category: 'base',
    stage,
    group: {
      type: 'select',
      candidates: [{ kind: 'builtin', id: 'DIRECT' }],
    },
    matchers: [{ kind: 'geosite', name: 'cn' }],
    origin: 'user',
  };
}

function makeUserRulesetCard(id: string, targetCardId: string, ruleSetId = 'rs-custom'): AppCard {
  return {
    id,
    slug: id,
    name: 'My Custom Rules',
    category: 'other',
    stage: 'app',
    group: {
      type: 'select',
      candidates: [{ kind: 'card', cardId: targetCardId }],
    },
    matchers: [{ kind: 'ruleset', ruleSetId }],
    hidden: true,
    ruleOnly: true,
    targetCardId,
    origin: 'user',
  };
}

function makeBaseBody(): TemplateBody {
  return {
    slots: [{ id: 'slot-main', name: 'Main Slot', excludeInfo: true }],
    pools: [],
    complexity: 'advanced',
    cardLibrary: 'v2',
    emojiPrefix: false,
    cards: [
      { cardId: 'tpl:proxy', enabled: true },
      { cardId: 'tpl:youtube', enabled: true },
    ],
    embeddedCards: [makeMainCard('tpl:proxy', 'Proxy'), makeMainCard('tpl:youtube', 'YouTube')],
    groupMode: 'select',
    final: { kind: 'card', cardId: 'tpl:proxy' },
    output: 'full',
    dns: { mode: 'fake-ip' },
    modules: [],
  };
}

describe('C3b2b overlay embeddedCard on addCard', () => {
  it('replays addCard with embeddedCard into resolved.cards and resolved.embeddedCards without mutating baseBody', () => {
    const baseBody = makeBaseBody();
    const baseSnapshot = structuredClone(baseBody);
    const userCard = makeUserRulesetCard('user-rule-1', 'tpl:proxy', 'rs-mine');

    const op: TemplateOverlayOp = {
      op: 'addCard',
      cardId: 'user-rule-1',
      enabled: true,
      beforeCardId: 'tpl:youtube',
      embeddedCard: userCard,
    };

    const result = applyOverlay(baseBody, [op]);
    expect(result.conflicts).toEqual([]);
    expect(result.appliedCount).toBe(1);
    expect(result.resolved.cards.map((c) => c.cardId)).toEqual(['tpl:proxy', 'user-rule-1', 'tpl:youtube']);
    expect(result.resolved.embeddedCards?.map((c) => c.id)).toEqual(['tpl:proxy', 'tpl:youtube', 'user-rule-1']);
    expect(result.resolved.embeddedCards?.find((c) => c.id === 'user-rule-1')).toEqual(userCard);
    expect(baseBody).toEqual(baseSnapshot);
  });

  it('keeps legacy addCard without embeddedCard fully compatible', () => {
    const baseBody = makeBaseBody();
    const result = applyOverlay(baseBody, [
      { op: 'addCard', cardId: 'github', enabled: true, afterCardId: 'tpl:proxy' },
    ]);
    expect(result.conflicts).toEqual([]);
    expect(result.resolved.cards.map((c) => c.cardId)).toEqual(['tpl:proxy', 'github', 'tpl:youtube']);
    expect(result.resolved.embeddedCards?.map((c) => c.id)).toEqual(['tpl:proxy', 'tpl:youtube']);
  });

  it('rejects mismatched embeddedCard.id in schema and applyOverlay without leaving a half-definition', () => {
    const invalidOp = {
      op: 'addCard' as const,
      cardId: 'user-rule-1',
      enabled: true,
      embeddedCard: makeUserRulesetCard('different-id', 'tpl:proxy'),
    };

    const parsed = templateOverlayOpSchema.safeParse(invalidOp);
    expect(parsed.success).toBe(false);

    const baseBody = makeBaseBody();
    const result = applyOverlay(baseBody, [invalidOp]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]?.reason).toBe('INVALID_REFERENCE');
    expect(result.resolved.cards.some((c) => c.cardId === 'user-rule-1' || c.cardId === 'different-id')).toBe(false);
    expect(result.resolved.embeddedCards?.some((c) => c.id === 'user-rule-1' || c.id === 'different-id')).toBe(false);
  });

  it('rejects duplicate cardId or upstream embeddedCards collision without overwriting upstream definition', () => {
    const baseBody = makeBaseBody();
    const collidingCard = makeUserRulesetCard('tpl:proxy', 'tpl:youtube');

    const dupRef = applyOverlay(baseBody, [{ op: 'addCard', cardId: 'tpl:proxy', embeddedCard: collidingCard }]);
    expect(dupRef.conflicts).toHaveLength(1);
    expect(dupRef.conflicts[0]?.reason).toBe('DUPLICATE_ADD');
    expect(dupRef.resolved.embeddedCards?.find((c) => c.id === 'tpl:proxy')?.name).toBe('Proxy');

    // Upstream embeddedCards contains an unused definition with the same id
    const baseWithOrphan: TemplateBody = {
      ...baseBody,
      embeddedCards: [...(baseBody.embeddedCards ?? []), makeMainCard('tpl:orphan', 'Upstream Orphan')],
    };
    const dupEmbedded = applyOverlay(baseWithOrphan, [
      { op: 'addCard', cardId: 'tpl:orphan', embeddedCard: makeUserRulesetCard('tpl:orphan', 'tpl:proxy') },
    ]);
    expect(dupEmbedded.conflicts).toHaveLength(1);
    expect(dupEmbedded.conflicts[0]?.reason).toBe('DUPLICATE_ADD');
    expect(dupEmbedded.resolved.cards.some((c) => c.cardId === 'tpl:orphan')).toBe(false);
    expect(dupEmbedded.resolved.embeddedCards?.find((c) => c.id === 'tpl:orphan')?.name).toBe('Upstream Orphan');
  });

  it('preserves user embeddedCard and anchor across upstream rebase when upstream adds new cards', () => {
    const prevBase = makeBaseBody();
    const nextBase: TemplateBody = {
      ...prevBase,
      cards: [{ cardId: 'tpl:upstream-new', enabled: true }, ...prevBase.cards],
      embeddedCards: [makeMainCard('tpl:upstream-new', 'Upstream New'), ...(prevBase.embeddedCards ?? [])],
    };
    const userCard = makeUserRulesetCard('user-rule-1', 'tpl:proxy');
    const overlay: TemplateOverlayOp[] = [
      { op: 'addCard', cardId: 'user-rule-1', enabled: true, beforeCardId: 'tpl:youtube', embeddedCard: userCard },
    ];

    const rebased = rebaseOverlay(prevBase, nextBase, overlay);
    expect(rebased.hasConflicts).toBe(false);
    expect(rebased.conflicts).toEqual([]);
    expect(rebased.resolved.cards.map((c) => c.cardId)).toEqual([
      'tpl:upstream-new',
      'tpl:proxy',
      'user-rule-1',
      'tpl:youtube',
    ]);
    expect(rebased.resolved.embeddedCards?.find((c) => c.id === 'user-rule-1')).toEqual(userCard);
  });

  it('reports TARGET_MISSING conflict on rebase when target Main card is deleted without silently dropping user rule', () => {
    const prevBase = makeBaseBody();
    const nextBase: TemplateBody = {
      ...prevBase,
      cards: prevBase.cards.filter((c) => c.cardId !== 'tpl:youtube'),
      embeddedCards: (prevBase.embeddedCards ?? []).filter((c) => c.id !== 'tpl:youtube'),
    };
    const userCard = makeUserRulesetCard('user-rule-1', 'tpl:youtube');
    const overlay: TemplateOverlayOp[] = [
      { op: 'addCard', cardId: 'user-rule-1', enabled: true, afterCardId: 'tpl:proxy', embeddedCard: userCard },
    ];

    const rebased = rebaseOverlay(prevBase, nextBase, overlay);
    expect(rebased.hasConflicts).toBe(true);
    expect(rebased.conflicts[0]?.reason).toBe('TARGET_MISSING');
    expect(rebased.conflicts[0]?.targetId).toBe('tpl:youtube');
    // User rule and its definition must NOT be silently deleted
    expect(rebased.resolved.cards.some((c) => c.cardId === 'user-rule-1')).toBe(true);
    expect(rebased.resolved.embeddedCards?.some((c) => c.id === 'user-rule-1')).toBe(true);
  });

  it('removes both ref and embeddedCard on single-op undo and surfaces conflicts for dependent ops', () => {
    const baseBody = makeBaseBody();
    const userCard = makeUserRulesetCard('user-rule-1', 'tpl:proxy');
    const overlay: TemplateOverlayOp[] = [
      { op: 'addCard', cardId: 'user-rule-1', enabled: true, beforeCardId: 'tpl:youtube', embeddedCard: userCard },
      { op: 'moveCard', cardId: 'user-rule-1', afterCardId: 'tpl:youtube' },
    ];

    // Undo the addCard op (index 0), leaving the dependent moveCard op
    const afterUndoWithDep = applyOverlay(baseBody, overlay.slice(1));
    expect(afterUndoWithDep.conflicts).toHaveLength(1);
    expect(afterUndoWithDep.conflicts[0]?.reason).toBe('TARGET_MISSING');
    expect(afterUndoWithDep.resolved.embeddedCards?.some((c) => c.id === 'user-rule-1')).toBe(false);

    // Clean undo of single addCard removes both card ref and embeddedCard
    const cleanUndo = applyOverlay(baseBody, []);
    expect(cleanUndo.conflicts).toEqual([]);
    expect(cleanUndo.resolved.cards.map((c) => c.cardId)).toEqual(['tpl:proxy', 'tpl:youtube']);
    expect(cleanUndo.resolved.embeddedCards?.some((c) => c.id === 'user-rule-1')).toBe(false);
  });

  it('preserves effective auto-sorted priority [app, ip] when switching to manualCardOrder on top insert and survives upstream rebase', () => {
    // Stored order has [ip, app], while §A.1 auto-order compiles [app, ip]
    const ipCard: AppCard = {
      id: 'tpl:ip',
      slug: 'tpl-ip',
      name: 'IP Rule',
      category: 'base',
      stage: 'ip',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [{ kind: 'geoip', name: 'jp', noResolve: true }],
      origin: 'user',
    };
    const appCard: AppCard = {
      id: 'tpl:app',
      slug: 'tpl-app',
      name: 'App Rule',
      category: 'streaming',
      stage: 'app',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [{ kind: 'geosite', name: 'youtube' }],
      origin: 'user',
    };

    const autoBase: TemplateBody = {
      slots: [{ id: 'slot-main', name: 'Main Slot', excludeInfo: true }],
      pools: [],
      complexity: 'advanced',
      cardLibrary: 'v2',
      emojiPrefix: false,
      cards: [
        { cardId: 'tpl:ip', enabled: true },
        { cardId: 'tpl:app', enabled: true },
      ],
      embeddedCards: [ipCard, appCard],
      groupMode: 'select',
      final: { kind: 'card', cardId: 'tpl:app' },
      output: 'full',
      dns: { mode: 'fake-ip' },
      modules: [],
    };
    const baseSnapshot = structuredClone(autoBase);
    const resolvedBefore = resolveTemplateCards(autoBase, []);

    const { overlay, enabledManualOrder } = buildInsertUserRulesetOverlay({
      latestOverlay: [],
      latestBody: autoBase,
      latestResolvedCards: resolvedBefore.cards,
      cardId: 'user-rule-top',
      rulesetId: 'rs-top',
      rulesetName: 'Top Custom Rule',
      targetCardId: 'tpl:app',
      position: 'top',
    });

    expect(enabledManualOrder).toBe(true);
    const replayed = applyOverlay(autoBase, overlay);
    expect(replayed.conflicts).toEqual([]);
    expect(replayed.resolved.manualCardOrder).toBe(true);
    // User card is truly at top, and app stays ahead of ip (no priority regression)
    expect(replayed.resolved.cards.map((c) => c.cardId)).toEqual(['user-rule-top', 'tpl:app', 'tpl:ip']);
    expect(autoBase).toEqual(baseSnapshot);

    const resolvedAfter = resolveTemplateCards(replayed.resolved, []);
    const emissions = orderTemplateRuleEmissions({
      enabledCards: resolvedAfter.cards,
      body: replayed.resolved,
    });
    expect(emissions.map((e) => e.card.cardId)).toEqual(['user-rule-top', 'tpl:app', 'tpl:ip']);

    // Upstream adds a new card after rebase: user definition and [user, app, ip] priority remain intact
    const nextBase: TemplateBody = {
      ...autoBase,
      cards: [...autoBase.cards, { cardId: 'tpl:upstream-extra', enabled: true }],
      embeddedCards: [...(autoBase.embeddedCards ?? []), makeMainCard('tpl:upstream-extra', 'Upstream Extra')],
    };
    const rebased = rebaseOverlay(autoBase, nextBase, overlay);
    expect(rebased.hasConflicts).toBe(false);
    expect(rebased.resolved.embeddedCards?.some((c) => c.id === 'user-rule-top')).toBe(true);
    const rebasedIds = rebased.resolved.cards.map((c) => c.cardId);
    expect(rebasedIds.indexOf('user-rule-top')).toBeLessThan(rebasedIds.indexOf('tpl:app'));
    expect(rebasedIds.indexOf('tpl:app')).toBeLessThan(rebasedIds.indexOf('tpl:ip'));
  });

  it('plans self-hosted ruleset URLs with /sub/<token>/<file> for token access, /rules/<file> for public, and undefined when token is missing', () => {
    const body = makeBaseBody();
    const userCard = makeUserRulesetCard('user-rs', 'tpl:proxy', 'cat_123');
    const applied = applyOverlay(body, [
      { op: 'addCard', cardId: 'user-rs', enabled: true, beforeCardId: 'tpl:youtube', embeddedCard: userCard },
    ]);
    const resolved = resolveTemplateCards(applied.resolved, []);
    const rulesetSlugs = new Map([['cat_123', 'my-private-rules']]);

    const tokenPlan = planRulesetReferences({
      client: 'mihomo',
      cards: resolved.cards,
      rulesetSlugs,
      baseUrl: 'https://rules.example.com',
      access: 'token',
      token: 'tok/en+1',
    });
    const tokenProvider = tokenPlan.providers.find((p) => p.source.kind === 'ruleset');
    expect(tokenProvider?.source.kind === 'ruleset' ? tokenProvider.source.url : undefined).toBe(
      'https://rules.example.com/sub/tok%2Fen%2B1/my-private-rules_Classical.yaml',
    );

    const missingTokenPlan = planRulesetReferences({
      client: 'mihomo',
      cards: resolved.cards,
      rulesetSlugs,
      baseUrl: 'https://rules.example.com',
      access: 'token',
    });
    const missingTokenProvider = missingTokenPlan.providers.find((p) => p.source.kind === 'ruleset');
    expect(
      missingTokenProvider?.source.kind === 'ruleset' ? missingTokenProvider.source.url : undefined,
    ).toBeUndefined();

    const publicPlan = planRulesetReferences({
      client: 'mihomo',
      cards: resolved.cards,
      rulesetSlugs,
      baseUrl: 'https://rules.example.com',
      access: 'public',
    });
    const publicProvider = publicPlan.providers.find((p) => p.source.kind === 'ruleset');
    expect(publicProvider?.source.kind === 'ruleset' ? publicProvider.source.url : undefined).toBe(
      'https://rules.example.com/rules/my-private-rules_Classical.yaml',
    );
  });
});
