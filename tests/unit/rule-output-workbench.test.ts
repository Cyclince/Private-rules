import { describe, expect, it } from 'vitest';
import { compileTemplate } from '../../src/domain/templates/compilers';
import { applyOverlay } from '../../src/domain/templates/overlay';
import { selectTemplateRuleOutput } from '../../src/domain/templates/rule-output';
import { selectGeositeInlineNames } from '../../src/application/remote-rulesets/remote-inline';
import { appCardSchema, type AppCard } from '../../src/shared/schemas/card';
import { templateBodySchema } from '../../src/shared/schemas/template';

const card = (id: string, matchers: AppCard['matchers']) =>
  appCardSchema.parse({
    id,
    slug: id,
    name: id,
    category: 'other',
    stage: 'app',
    group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
    matchers,
  });
const inline = card('custom', [
  { kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN', value: 'custom.example' } }] },
]);
const geo = card('geo', [{ kind: 'geosite', name: 'cn' }]);
function sample(order = ['custom', 'geo']) {
  return templateBodySchema.parse({
    slots: [],
    cards: order.map((cardId) => ({ cardId, enabled: true })),
    embeddedCards: [inline, geo],
    groupMode: 'select',
    final: { kind: 'builtin', id: 'DIRECT' },
    output: 'full',
    dns: { mode: 'fake-ip' },
    modules: [],
    manualCardOrder: true,
  });
}
const large = Array.from({ length: 10000 }, (_, index) => ({
  type: 'DOMAIN-SUFFIX' as const,
  value: `domain-${index}.example`,
}));

describe('versioned client rule output', () => {
  for (const client of ['loon', 'quantumult-x'] as const) {
    it(`${client} uses a remote GeoSite reference even when its large body is cached`, () => {
      const body = { ...sample(), ruleOutput: { profiles: { [client]: 'url-rulesets' as const } } };
      const selected = selectTemplateRuleOutput(body, client);
      const result = compileTemplate(client, {
        body: selected.body,
        cards: new Map(),
        templateName: 'test',
        baseUrl: 'https://rules.example',
        geositeRules: new Map([['cn', large]]),
        experimentalFullConfig: true,
        applyModules: false,
      });
      expect(result.content).not.toContain('domain-9999.example');
      expect(result.content.length).toBeLessThan(10000);
      expect(result.content).toContain('https://rules.example/');
      expect(result.report.ruleConversions).toContainEqual(
        expect.objectContaining({ source: 'geosite', mode: 'remote-reference' }),
      );
      expect(result.report.items.filter((item) => item.severity === 'error')).toEqual([]);
      expect(selectGeositeInlineNames({ body, client, cards: new Map() }).size).toBe(0);
    });

    it.each([499, 500, 501])(`${client} validates the %i-rule inline boundary`, (count) => {
      const body = { ...sample(['geo', 'custom']), ruleOutput: { profiles: { [client]: 'url-rulesets' as const } } };
      const result = compileTemplate(client, {
        body,
        cards: new Map(),
        templateName: 'boundary',
        baseUrl: 'https://rules.example',
        geositeRules: new Map([['cn', large.slice(0, count)]]),
        experimentalFullConfig: true,
        applyModules: false,
      });
      expect(result.report.items.some((item) => item.code === 'URL_PROFILE_INLINE_LIMIT')).toBe(count === 501);
      if (count <= 500) expect(result.content).toContain(`domain-${count - 1}.example`);
      else expect(result.content).not.toContain('domain-500.example');
    });

    it(`${client} blocks necessary oversized inline instead of reversing its priority`, () => {
      const body = { ...sample(['geo', 'custom']), ruleOutput: { profiles: { [client]: 'url-rulesets' as const } } };
      const result = compileTemplate(client, {
        body,
        cards: new Map(),
        templateName: 'test',
        baseUrl: 'https://rules.example',
        geositeRules: new Map([['cn', large]]),
        experimentalFullConfig: true,
        applyModules: false,
      });
      expect(result.report.items).toContainEqual(
        expect.objectContaining({
          code: 'URL_PROFILE_INLINE_LIMIT',
          severity: 'error',
          location: { cardId: 'geo', providerId: 'geosite-cn' },
        }),
      );
      expect(result.content).not.toContain('domain-9999.example');
      expect(result.report.ruleConversions).toContainEqual(expect.objectContaining({ mode: 'unavailable' }));
      expect(selectGeositeInlineNames({ body, client, cards: new Map() })).toEqual(new Set(['cn']));
    });
  }

  it('reports repeated GeoSite references at their own actual placement', () => {
    const prior = sample(['geo', 'custom']);
    const tail = card('geo-tail', geo.matchers);
    const body = {
      ...prior,
      embeddedCards: [...(prior.embeddedCards ?? []), tail],
      cards: [...prior.cards, { cardId: tail.id, enabled: true }],
      ruleOutput: { profiles: { loon: 'url-rulesets' as const } },
    };
    const result = compileTemplate('loon', {
      body,
      cards: new Map(),
      templateName: 'test',
      baseUrl: 'https://rules.example',
      geositeRules: new Map([['cn', [large[0]]]]),
      experimentalFullConfig: true,
      applyModules: false,
    });
    expect(
      result.report.ruleConversions
        ?.filter((entry) => entry.source === 'geosite')
        .map((entry) => [entry.cardId, entry.mode]),
    ).toEqual([
      ['geo', 'inline'],
      ['geo-tail', 'remote-reference'],
    ]);
  });

  it('keeps existing output when no client preference is selected', () => {
    const body = sample();
    expect(selectTemplateRuleOutput(body, 'loon').body).toBe(body);
    const settings = { profiles: { mihomo: 'native-geo' as const }, urlCardOrder: ['geo', 'custom'] };
    const modified = applyOverlay(body, [{ op: 'setRuleOutput', ruleOutput: settings }]);
    expect(modified.appliedCount).toBe(1);
    expect(selectTemplateRuleOutput(modified.resolved, 'loon').body.cards).toEqual(body.cards);
    expect(selectTemplateRuleOutput(modified.resolved, 'mihomo').body.legacyGeodata).toBe(true);
    expect(
      applyOverlay(modified.resolved, [{ op: 'setRuleOutput', ruleOutput: null }]).resolved.ruleOutput,
    ).toBeUndefined();
  });

  it('selects a variant order and overrides without changing the saved base or other clients', () => {
    const body = {
      ...sample(['geo', 'custom']),
      ruleOutput: {
        profiles: { loon: 'url-rulesets' as const },
        urlCardOrder: ['custom', 'geo'],
        urlOverrides: [{ cardId: 'geo', overrides: { name: 'URL group' } }],
      },
    };
    const selected = selectTemplateRuleOutput(body, 'loon');
    expect(selected.body.cards.map((entry) => entry.cardId)).toEqual(['custom', 'geo']);
    expect(selected.body.cards[1].overrides?.name).toBe('URL group');
    expect(body.cards.map((entry) => entry.cardId)).toEqual(['geo', 'custom']);
    expect(selectTemplateRuleOutput(body, 'mihomo').body).toBe(body);
    expect(
      selectTemplateRuleOutput({ ...body, ruleOutput: { ...body.ruleOutput, urlCardOrder: ['gone'] } }, 'loon').items,
    ).toContainEqual(expect.objectContaining({ severity: 'error' }));
  });
});
