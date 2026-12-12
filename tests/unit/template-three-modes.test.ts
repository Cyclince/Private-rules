import { describe, expect, it } from 'vitest';
import { BUILTIN_CARDS, buildStarterTemplate } from '../../src/builtin';
import { applyOverlay } from '../../src/domain/templates/overlay';
import type { AppCard } from '../../src/shared/schemas/card';
import type { TemplateBody } from '../../src/shared/schemas/template';
import {
  applyTemplateYamlToWorkspace,
  computeOverlayFromBodies,
  parseAndValidateTemplateYaml,
  serializeTemplateBodyToYaml,
} from '../../src/web/components/templates/code-mode-helpers';
import { buildSimpleCardItems, isFragmentRuleId } from '../../src/web/components/templates/simple-mode-helpers';
import { isDraftDifferentFromServer, type TemplateDraftRecord } from '../../src/web/lib/template-drafts';

const cardMap = new Map(BUILTIN_CARDS.map((card) => [card.id, card]));

describe('simple-mode-helpers', () => {
  it('prioritizes embeddedCards / policy names and never uses fragment rule IDs as group names', () => {
    const base = buildStarterTemplate('light').baseBody;
    const embeddedMain: AppCard = {
      id: 'card-media-hub',
      slug: 'card-media-hub',
      name: 'Media Hub',
      category: 'streaming',
      stage: 'app',
      origin: 'user',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [{ kind: 'geosite', name: 'netflix' }],
    };
    const embeddedFragment: AppCard = {
      id: 'card-media-hub-rule-1',
      slug: 'card-media-hub-rule-1',
      name: 'card-media-hub-rule-1',
      category: 'streaming',
      stage: 'app',
      origin: 'user',
      ruleOnly: true,
      targetCardId: 'card-media-hub',
      group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
      matchers: [
        { kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'nflxvideo.net' } }] },
      ],
    };
    const body: TemplateBody = {
      ...base,
      embeddedCards: [embeddedMain, embeddedFragment],
      cards: [
        ...base.cards,
        { cardId: embeddedMain.id, enabled: true },
        { cardId: embeddedFragment.id, enabled: true },
      ],
    };

    const { cards, orphanFragments } = buildSimpleCardItems(body, cardMap, 'Rule fragment');
    expect(orphanFragments).toHaveLength(0);
    const hub = cards.find((c) => c.cardId === 'card-media-hub');
    expect(hub).toBeDefined();
    expect(hub!.label).toBe('Media Hub');
    expect(hub!.fragments).toHaveLength(1);
    expect(hub!.fragments[0]!.label).toBe('DOMAIN-SUFFIX,nflxvideo.net');
    expect(isFragmentRuleId(hub!.fragments[0]!.label)).toBe(false);
    expect(cards.some((c) => isFragmentRuleId(c.label))).toBe(false);
  });

  it('reports dependents when another card or FINAL references a card', () => {
    const base = buildStarterTemplate('light').baseBody;
    const targetCardId = base.cards[0]!.cardId;
    const body: TemplateBody = {
      ...base,
      final: { kind: 'card', cardId: targetCardId },
    };
    const { cards } = buildSimpleCardItems(body, cardMap);
    const target = cards.find((c) => c.cardId === targetCardId);
    expect(target?.dependents).toContain('FINAL');
  });
});

describe('code-mode-helpers', () => {
  it('round-trips YAML through templateBodySchema and computeOverlayFromBodies without altering baseBody', () => {
    const starter = buildStarterTemplate('light');
    const baseBody = starter.baseBody;
    const nextResolved: TemplateBody = {
      ...baseBody,
      cards: baseBody.cards.map((c, idx) => (idx === 0 ? { ...c, enabled: !c.enabled } : c)),
    };

    const yamlText = serializeTemplateBodyToYaml(nextResolved);
    const parsed = parseAndValidateTemplateYaml(yamlText);
    expect(parsed.ok).toBe(true);

    const overlayResult = computeOverlayFromBodies(baseBody, nextResolved);
    expect(overlayResult.ok).toBe(true);
    if (overlayResult.ok) {
      const replayed = applyOverlay(baseBody, overlayResult.overlay);
      expect(replayed.conflicts).toHaveLength(0);
      expect(replayed.resolved.cards[0]?.enabled).toBe(nextResolved.cards[0]?.enabled);
    }
  });

  it('rejects unknown fields with line numbers instead of silently stripping them', () => {
    const baseBody = buildStarterTemplate('light').baseBody;
    const yamlText = `${serializeTemplateBodyToYaml(baseBody)}\nunknownExtraKey: true\n`;
    const result = applyTemplateYamlToWorkspace({
      yamlText,
      baseBody,
      allowBaseBodyUpdate: false,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.length).toBeGreaterThan(0);
      expect(result.issues[0]!.path).toBe('unknownExtraKey');
      expect(result.issues[0]!.line).toBeGreaterThan(1);
    }

    const nestedUnknownBody: TemplateBody = {
      ...baseBody,
      embeddedCards: [
        {
          id: 'nested-test',
          slug: 'nested-test',
          name: 'Nested Test',
          category: 'other',
          stage: 'app',
          origin: 'user',
          group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
          matchers: [{ kind: 'geosite', name: 'cn' }],
        },
      ],
    };
    const nestedYaml = serializeTemplateBodyToYaml(nestedUnknownBody).replace(
      'name: cn',
      'name: cn\n        nestedBogusField: 123',
    );
    const nestedResult = applyTemplateYamlToWorkspace({
      yamlText: nestedYaml,
      baseBody,
      allowBaseBodyUpdate: false,
    });
    expect(nestedResult.ok).toBe(false);
    if (!nestedResult.ok) {
      expect(nestedResult.issues[0]!.path).toBe('embeddedCards.0.matchers.0.nestedBogusField');
      expect(nestedResult.issues[0]!.line).toBeGreaterThan(1);
    }
  });

  it('blocks unexpressible embeddedCards edits on community templates while allowing blank template baseBody updates', () => {
    const base = buildStarterTemplate('light').baseBody;
    const communityBase: TemplateBody = {
      ...base,
      embeddedCards: [
        {
          id: 'upstream-card',
          slug: 'upstream-card',
          name: 'Upstream Original',
          category: 'streaming',
          stage: 'app',
          origin: 'user',
          group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
          matchers: [{ kind: 'geosite', name: 'netflix' }],
        },
      ],
    };
    const edited: TemplateBody = {
      ...communityBase,
      embeddedCards: [
        {
          ...communityBase.embeddedCards![0]!,
          name: 'Modified Upstream',
        },
      ],
    };
    const yamlText = serializeTemplateBodyToYaml(edited);

    const communityResult = applyTemplateYamlToWorkspace({
      yamlText,
      baseBody: communityBase,
      allowBaseBodyUpdate: false,
    });
    expect(communityResult.ok).toBe(false);

    const blankResult = applyTemplateYamlToWorkspace({
      yamlText,
      baseBody: communityBase,
      allowBaseBodyUpdate: true,
    });
    expect(blankResult.ok).toBe(true);
    if (blankResult.ok) {
      expect(blankResult.mode).toBe('baseBody');
    }
  });
});

describe('template-drafts compatibility with invalid code', () => {
  it('treats invalid code drafts as dirty and stays compatible with legacy draft records', () => {
    const baseBody = buildStarterTemplate('light').baseBody;
    const server = {
      name: 'Test',
      slug: 'test',
      description: '',
      baseBody,
      overlay: [],
    };

    const legacyDraft: TemplateDraftRecord = {
      templateId: 'tpl-1',
      baseVersion: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      name: 'Test',
      slug: 'test',
      description: '',
      baseBody,
      overlay: [],
      note: '',
    };
    expect(isDraftDifferentFromServer(legacyDraft, server)).toBe(false);

    const invalidCodeDraft: TemplateDraftRecord = {
      ...legacyDraft,
      codeText: 'invalid: [unclosed',
      codeInvalid: true,
    };
    expect(isDraftDifferentFromServer(invalidCodeDraft, server)).toBe(true);
  });
});
