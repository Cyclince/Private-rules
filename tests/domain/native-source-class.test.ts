import { describe, expect, it } from 'vitest';
import { classifyTemplateRuleSources } from '../../src/domain/templates/source-class';
import { appCardSchema, type Matcher } from '../../src/shared/schemas/card';
import { templateBodySchema } from '../../src/shared/schemas/template';

const remote: Matcher = { kind: 'remote', url: 'https://rules.example/geosite.srs', behavior: 'classical' };
function classify(matchers: Matcher[], enabled = true) {
  const card = appCardSchema.parse({
    id: 'one',
    slug: 'one',
    name: 'One',
    category: 'other',
    stage: 'app',
    group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
    matchers,
  });
  const body = templateBodySchema.parse({
    slots: [],
    cards: [{ cardId: card.id, enabled }],
    embeddedCards: [card],
    groupMode: 'select',
    final: { kind: 'builtin', id: 'DIRECT' },
    output: 'full',
    dns: { mode: 'fake-ip' },
    modules: [],
  });
  return classifyTemplateRuleSources(body, new Map(), () => ({ kind: 'unknown' }));
}

describe('effective native source classification', () => {
  it('does not classify SRS names or CN/private fallbacks as a Geo database template', () => {
    expect(classify([remote, { kind: 'geoip', name: 'cn' }, { kind: 'geoip', name: 'private' }])).toBe('remote');
  });
  it('distinguishes Geo and mixed routes and ignores disabled cards', () => {
    expect(classify([{ kind: 'geosite', name: 'cn' }])).toBe('geo');
    expect(classify([{ kind: 'geosite', name: 'cn' }, remote])).toBe('mixed');
    expect(classify([{ kind: 'geosite', name: 'cn' }], false)).toBe('local');
  });
  it('does not guess unresolved catalog or ambiguous single-country GeoIP sources', () => {
    expect(classify([{ kind: 'catalog', entryId: 'missing' }])).toBe('unknown');
    expect(classify([{ kind: 'geoip', name: 'us' }, remote])).toBe('unknown');
  });
});
