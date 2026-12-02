import { describe, expect, it } from 'vitest';
import {
  applyOverlay,
  formatCardDisplayName,
  migrateTemplateBody,
  resolveTemplateCards,
  serializeTemplateBodyForStorage,
  validateTemplateGraph,
} from '../../src/domain/templates';
import { appCardBodySchema, appCardSchema, backupCardBodySchema, type AppCard } from '../../src/shared/schemas/card';
import {
  backupTemplateBodySchema,
  templateBodySchema,
  templateOverlayOpSchema,
  type TemplateBody,
} from '../../src/shared/schemas/template';

function makeEmbeddedCard(overrides: Partial<AppCard> & { id: string; name: string }): AppCard {
  return {
    slug: overrides.slug ?? overrides.id,
    category: 'other',
    stage: 'app',
    group: {
      type: 'select',
      candidates: [{ kind: 'builtin', id: 'DIRECT' }],
    },
    matchers: [],
    ...overrides,
  };
}

function makeBaseBody(overrides: Partial<TemplateBody> = {}): TemplateBody {
  return {
    slots: [{ id: 'slot-main', name: 'Main', excludeInfo: true }],
    pools: [
      {
        id: 'pool-all-auto',
        name: 'Auto',
        sources: 'all',
        kind: 'all',
        type: 'url-test',
        hidden: true,
      },
    ],
    cards: [],
    groupMode: 'select',
    final: { kind: 'builtin', id: 'DIRECT' },
    output: 'full',
    dns: { mode: 'fake-ip' },
    modules: [],
    ...overrides,
  };
}

describe('embedded cards schemas, resolution, validation, overlay, and naming', () => {
  it('validates optional AppCard and TemplateBody fields with backward compatibility', () => {
    const legacyCard = appCardSchema.parse({
      id: 'legacy-card',
      slug: 'legacy-card',
      name: 'Legacy Card',
      category: 'ai',
      stage: 'app',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [],
    });
    expect(legacyCard.ruleOnly).toBeUndefined();
    expect(legacyCard.targetCardId).toBeUndefined();
    expect(legacyCard.rawEmoji).toBeUndefined();

    const extendedBody = appCardBodySchema.parse({
      stage: 'pre-direct',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [],
      ruleOnly: true,
      targetCardId: 'tpl:direct-main',
      rawEmoji: '🎯',
    });
    expect(extendedBody.ruleOnly).toBe(true);
    expect(extendedBody.targetCardId).toBe('tpl:direct-main');
    expect(extendedBody.rawEmoji).toBe('🎯');

    const backupBody = backupCardBodySchema.parse({
      ruleOnly: true,
      targetCardId: 'tpl:direct-main',
      rawEmoji: '🎯',
    });
    expect(backupBody.ruleOnly).toBe(true);
    expect(backupBody.targetCardId).toBe('tpl:direct-main');
    expect(backupBody.rawEmoji).toBe('🎯');

    const op = templateOverlayOpSchema.parse({ op: 'setEmojiPrefix', emojiPrefix: true });
    expect(op).toEqual({ op: 'setEmojiPrefix', emojiPrefix: true });

    const tplBody = templateBodySchema.parse(
      makeBaseBody({
        embeddedCards: [
          makeEmbeddedCard({
            id: 'tpl:direct-seg',
            name: '全球直连',
            rawEmoji: '🎯',
            ruleOnly: true,
            targetCardId: 'tpl:direct-main',
          }),
        ],
      }),
    );
    expect(tplBody.embeddedCards).toHaveLength(1);
    expect(tplBody.embeddedCards?.[0].rawEmoji).toBe('🎯');

    const backupTplBody = backupTemplateBodySchema.parse({
      embeddedCards: tplBody.embeddedCards,
    });
    expect(backupTplBody.embeddedCards).toHaveLength(1);
  });

  it('resolves embeddedCards without global registry, isolates templates, and keeps globalCards immutable', () => {
    const globalCard = makeEmbeddedCard({
      id: 'shared-id',
      name: 'Global Version',
      stage: 'app',
      group: { type: 'select', candidates: [{ kind: 'pool', poolId: 'pool-all-auto' }] },
    });
    const globalMap = new Map<string, AppCard>([['shared-id', globalCard]]);
    const globalSnapshot = structuredClone(globalMap);

    const tplA = makeBaseBody({
      embeddedCards: [
        makeEmbeddedCard({
          id: 'tpl:only-a',
          name: 'Only A',
          group: { type: 'select', candidates: [{ kind: 'pool', poolId: 'pool-all-auto' }] },
        }),
        makeEmbeddedCard({
          id: 'shared-id',
          name: 'Embedded A',
          rawEmoji: '🚀',
          group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        }),
        makeEmbeddedCard({
          id: 'tpl:unreferenced',
          name: 'Unreferenced',
        }),
      ],
      cards: [
        { cardId: 'shared-id', enabled: true, overrides: { stage: 'pre-direct' } },
        { cardId: 'tpl:only-a', enabled: false },
      ],
      emojiPrefix: true,
    });

    const tplB = makeBaseBody({
      embeddedCards: [
        makeEmbeddedCard({
          id: 'shared-id',
          name: 'Embedded B',
          group: { type: 'select', candidates: [{ kind: 'builtin', id: 'REJECT' }] },
        }),
      ],
      cards: [{ cardId: 'shared-id', enabled: true }],
    });

    const tplLegacy = makeBaseBody({
      cards: [{ cardId: 'shared-id', enabled: true }],
    });

    // Resolves locally with empty globalCards
    const resolvedOnlyLocal = resolveTemplateCards(
      makeBaseBody({
        embeddedCards: [makeEmbeddedCard({ id: 'tpl:local-1', name: 'Local Group' })],
        cards: [{ cardId: 'tpl:local-1', enabled: true }],
      }),
      [],
    );
    expect(resolvedOnlyLocal.missingCardIds).toEqual([]);
    expect(resolvedOnlyLocal.cards.map((c) => c.cardId)).toEqual(['tpl:local-1']);

    // Embedded wins over global, preserves order, disabled state, overrides, and ignores unreferenced definitions
    const resolvedA = resolveTemplateCards(tplA, globalMap);
    expect(resolvedA.missingCardIds).toEqual([]);
    expect(resolvedA.cards.map((c) => [c.cardId, c.enabled])).toEqual([
      ['shared-id', true],
      ['tpl:only-a', false],
    ]);
    expect(resolvedA.cards[0].effective.name).toBe('🚀 Embedded A');
    expect(resolvedA.cards[0].effective.stage).toBe('pre-direct');

    // Second template with same ID stays isolated
    const resolvedB = resolveTemplateCards(tplB, globalMap);
    expect(resolvedB.cards[0].effective.name).toBe('Embedded B');
    expect(resolvedB.cards[0].effective.group.candidates).toEqual([{ kind: 'builtin', id: 'REJECT' }]);

    // Legacy template without embeddedCards still sees globalCard unchanged
    const resolvedLegacy = resolveTemplateCards(tplLegacy, globalMap);
    expect(resolvedLegacy.cards[0].effective.name).toBe('Global Version');
    expect(globalMap).toEqual(globalSnapshot);
  });

  it('validates embeddedCards and ruleOnly.targetCardId for missing, disabled, cycle, and builtin cases', () => {
    const mainCard = makeEmbeddedCard({
      id: 'tpl:main',
      name: 'Main Group',
      group: { type: 'select', candidates: [{ kind: 'pool', poolId: 'pool-all-auto' }] },
    });

    // Valid ruleOnly pointing to enabled targetCardId + valid ruleOnly pointing to builtin without targetCardId
    const validBody = makeBaseBody({
      embeddedCards: [
        mainCard,
        makeEmbeddedCard({
          id: 'tpl:rule-to-card',
          name: 'Rule Segment',
          ruleOnly: true,
          targetCardId: 'tpl:main',
        }),
        makeEmbeddedCard({
          id: 'tpl:rule-to-builtin',
          name: 'Direct Segment',
          ruleOnly: true,
          group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        }),
      ],
      cards: [
        { cardId: 'tpl:main', enabled: true },
        { cardId: 'tpl:rule-to-card', enabled: true },
        { cardId: 'tpl:rule-to-builtin', enabled: true },
      ],
    });
    expect(validateTemplateGraph(validBody, []).ok).toBe(true);

    // Missing targetCardId
    const missingTarget = makeBaseBody({
      embeddedCards: [
        makeEmbeddedCard({
          id: 'tpl:rule-missing',
          name: 'Rule Missing',
          ruleOnly: true,
          targetCardId: 'tpl:does-not-exist',
        }),
      ],
      cards: [{ cardId: 'tpl:rule-missing', enabled: true }],
    });
    const missingResult = validateTemplateGraph(missingTarget, []);
    expect(missingResult.ok).toBe(false);
    expect(missingResult.missingRefs).toEqual([
      expect.objectContaining({
        kind: 'MISSING_CARD_REF',
        sourceId: 'tpl:rule-missing',
        targetId: 'tpl:does-not-exist',
      }),
    ]);

    // Disabled targetCardId
    const disabledTarget = makeBaseBody({
      embeddedCards: [
        mainCard,
        makeEmbeddedCard({
          id: 'tpl:rule-disabled',
          name: 'Rule Disabled',
          ruleOnly: true,
          targetCardId: 'tpl:main',
        }),
      ],
      cards: [
        { cardId: 'tpl:main', enabled: false },
        { cardId: 'tpl:rule-disabled', enabled: true },
      ],
    });
    const disabledResult = validateTemplateGraph(disabledTarget, []);
    expect(disabledResult.ok).toBe(false);
    expect(disabledResult.disabledRefs).toEqual([
      expect.objectContaining({
        kind: 'DISABLED_CARD_REF',
        sourceId: 'tpl:rule-disabled',
        targetId: 'tpl:main',
      }),
    ]);

    // Cycle via targetCardId
    const cycleBody = makeBaseBody({
      embeddedCards: [
        makeEmbeddedCard({
          id: 'tpl:a',
          name: 'A',
          ruleOnly: true,
          targetCardId: 'tpl:b',
        }),
        makeEmbeddedCard({
          id: 'tpl:b',
          name: 'B',
          ruleOnly: true,
          targetCardId: 'tpl:a',
        }),
      ],
      cards: [
        { cardId: 'tpl:a', enabled: true },
        { cardId: 'tpl:b', enabled: true },
      ],
    });
    const cycleResult = validateTemplateGraph(cycleBody, []);
    expect(cycleResult.ok).toBe(false);
    expect(cycleResult.cycles).toEqual([['tpl:a', 'tpl:b', 'tpl:a']]);
  });

  it('preserves embeddedCards, rawEmoji, ruleOnly across migrate, serialize, and setEmojiPrefix overlay', () => {
    const base = makeBaseBody({
      emojiPrefix: false,
      embeddedCards: [
        makeEmbeddedCard({
          id: 'tpl:direct',
          name: '全球直连',
          rawEmoji: '🎯',
          ruleOnly: true,
          targetCardId: 'tpl:hub',
        }),
        makeEmbeddedCard({
          id: 'tpl:hub',
          name: 'Hub',
        }),
      ],
      cards: [
        { cardId: 'tpl:hub', enabled: true },
        { cardId: 'tpl:direct', enabled: true },
      ],
    });

    const migrated = migrateTemplateBody(base);
    expect(migrated.embeddedCards).toEqual(base.embeddedCards);

    const serialized = serializeTemplateBodyForStorage(base);
    const roundTripped = templateBodySchema.parse(JSON.parse(serialized));
    expect(roundTripped.embeddedCards).toEqual(base.embeddedCards);

    const overlaid = applyOverlay(roundTripped, [{ op: 'setEmojiPrefix', emojiPrefix: true }]);
    expect(overlaid.conflicts).toEqual([]);
    expect(overlaid.appliedCount).toBe(1);
    expect(overlaid.resolved.emojiPrefix).toBe(true);
    expect(overlaid.resolved.embeddedCards).toEqual(base.embeddedCards);
    expect(roundTripped.emojiPrefix).toBe(false);

    const overlaidOff = applyOverlay(overlaid.resolved, [{ op: 'setEmojiPrefix', emojiPrefix: false }]);
    expect(overlaidOff.resolved.emojiPrefix).toBe(false);
  });

  it('formats rawEmoji names once when enabled, strips when disabled, and preserves overrides and builtin naming', () => {
    expect(formatCardDisplayName('tpl:direct', '全球直连', true, { rawEmoji: '🎯' })).toBe('🎯 全球直连');
    expect(formatCardDisplayName('tpl:direct', '🎯 全球直连', true, { rawEmoji: '🎯' })).toBe('🎯 全球直连');
    expect(formatCardDisplayName('tpl:direct', '全球直连', false, { rawEmoji: '🎯' })).toBe('全球直连');
    expect(formatCardDisplayName('tpl:direct', '🎯 全球直连', false, { rawEmoji: '🎯' })).toBe('全球直连');
    expect(formatCardDisplayName('tpl:direct', '全球直连', undefined, { rawEmoji: '🎯' })).toBe('全球直连');

    // Explicit user rename is preserved
    expect(formatCardDisplayName('tpl:direct', '🔥 我的直连', false, { hasNameOverride: true, rawEmoji: '🎯' })).toBe(
      '🔥 我的直连',
    );
    expect(formatCardDisplayName('tpl:direct', '🔥 我的直连', true, { hasNameOverride: true, rawEmoji: '🎯' })).toBe(
      '🔥 我的直连',
    );

    // Legacy builtin naming remains intact
    expect(formatCardDisplayName('openai', 'OpenAI', true)).toBe('🤖 OpenAI');
    expect(formatCardDisplayName('openai', '🤖 OpenAI', false)).toBe('OpenAI');
  });
});
