import { describe, expect, it } from 'vitest';
import type { AppCard } from '../../src/shared/schemas/card';
import {
  buildBuiltinCardOps,
  cardHistoryTarget,
  mergeBuiltinCardOps,
  sameBuiltinCardOps,
} from '../../src/web/components/cards/card-edits';

function builtinCard(overrides: Partial<AppCard> = {}): AppCard {
  return {
    id: 'openai',
    slug: 'openai',
    name: 'OpenAI',
    icon: undefined,
    category: 'ai',
    stage: 'app',
    group: {
      type: 'select',
      candidates: [
        { kind: 'card', cardId: 'proxy-select' },
        { kind: 'builtin', id: 'DIRECT' },
      ],
    },
    matchers: [{ kind: 'catalog', entryId: 'ai-openai' }],
    origin: 'builtin',
    ...overrides,
  };
}

describe('built-in policy group edits (B4-W6b)', () => {
  it('emits no operations when the form was saved without changes', () => {
    const base = builtinCard();
    const ops = buildBuiltinCardOps(base, {
      name: base.name,
      icon: undefined,
      category: base.category,
      stage: base.stage,
      group: base.group,
      matchers: base.matchers,
    });
    expect(ops).toEqual([]);
  });

  it('turns a real edit into absolute "set" operations with human paths', () => {
    const base = builtinCard();
    const ops = buildBuiltinCardOps(base, {
      name: 'OpenAI 专线',
      icon: 'chat',
      category: 'base',
      stage: 'preset',
      group: { type: 'url-test', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [{ kind: 'geosite', name: 'openai' }],
    });
    expect(ops).toEqual([
      { op: 'set', path: 'name', value: 'OpenAI 专线' },
      { op: 'set', path: 'icon', value: 'chat' },
      { op: 'set', path: 'category', value: 'base' },
      { op: 'set', path: 'stage', value: 'preset' },
      { op: 'set', path: 'group.type', value: 'url-test' },
      { op: 'set', path: 'group.candidates', value: [{ kind: 'builtin', id: 'DIRECT' }] },
      { op: 'set', path: 'matchers', value: [{ kind: 'geosite', name: 'openai' }] },
    ]);
  });

  it('only reports the fields that changed', () => {
    const base = builtinCard();
    const ops = buildBuiltinCardOps(base, {
      name: 'OpenAI',
      category: base.category,
      stage: base.stage,
      group: base.group,
      matchers: [{ kind: 'catalog', entryId: 'ai-claude' }],
    });
    expect(ops).toEqual([{ op: 'set', path: 'matchers', value: [{ kind: 'catalog', entryId: 'ai-claude' }] }]);
  });

  it('keeps earlier operations for other fields and replaces the one being saved again', () => {
    const existing = [
      { op: 'set', path: 'name', value: '旧名字' } as const,
      { op: 'set', path: 'stage', value: 'preset' } as const,
    ];
    const merged = mergeBuiltinCardOps(existing, [{ op: 'set', path: 'name', value: '新名字' }]);
    expect(merged).toEqual([
      { op: 'set', path: 'stage', value: 'preset' },
      { op: 'set', path: 'name', value: '新名字' },
    ]);
    expect(sameBuiltinCardOps(merged, existing)).toBe(false);
    expect(sameBuiltinCardOps(existing, [...existing])).toBe(true);
  });

  it('routes built-in history to the built-in edit object and self-made groups to the card row', () => {
    expect(cardHistoryTarget({ id: 'openai', origin: 'builtin' })).toEqual({
      kind: 'builtin-edit',
      objectId: 'card:openai',
    });
    expect(cardHistoryTarget({ id: 'openai' })).toEqual({ kind: 'builtin-edit', objectId: 'card:openai' });
    expect(cardHistoryTarget({ id: 'card_123', origin: 'user' })).toEqual({ kind: 'card', objectId: 'card_123' });
    expect(cardHistoryTarget({ id: 'card_456', origin: 'fork' })).toEqual({ kind: 'card', objectId: 'card_456' });
  });
});
