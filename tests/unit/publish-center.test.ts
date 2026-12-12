import { describe, expect, it } from 'vitest';
import type { PublicationWithLinks } from '../../src/server/routes/publications';
import { getApp } from '../../src/shared/apps';
import type { RuleCategory } from '../../src/types/domain-rules';
import {
  appForTemplateClient,
  appsForPublicationClients,
  matchesKindFilter,
  matchesStatusFilter,
  publicationMatchesApp,
  publicationStatus,
  resolvePublicationDetailAppSelection,
  rulesetStatus,
  sortPublications,
} from '../../src/web/components/publish/publish-helpers';

function publication(overrides: Partial<PublicationWithLinks> = {}): PublicationWithLinks {
  return {
    id: 'pub-1',
    slug: 'home-mihomo',
    templateId: 'tpl-1',
    templateName: 'Home',
    templateSlug: 'home',
    templateCurrentVersion: 1,
    effectiveVersion: 1,
    effectiveOutput: 'full',
    clients: ['mihomo'],
    access: 'token',
    experimentalFullConfig: false,
    slots: [],
    bindings: [],
    sessionSecretConfigured: true,
    links: [{ client: 'mihomo', label: 'mihomo', fileName: 'mihomo.yaml', supported: true, url: 'https://x/p' }],
    ...overrides,
  } as PublicationWithLinks;
}

function category(overrides: Partial<RuleCategory> = {}): RuleCategory {
  return {
    id: 'cat-1',
    name: 'Alpha',
    slug: 'alpha',
    rules: [],
    updatedAt: '2026-11-27T00:00:00.000Z',
    ...overrides,
  };
}

describe('B4-W4 publish center helpers', () => {
  it('derives enabled / paused / needs-attention for full configurations', () => {
    expect(publicationStatus(publication())).toBe('enabled');
    expect(publicationStatus(publication({ access: 'disabled' }))).toBe('disabled');
    // Switched on but no usable address (missing RULE_TOKEN, or bound nodes blocking public links).
    expect(
      publicationStatus(
        publication({
          links: [{ client: 'mihomo', label: 'mihomo', fileName: 'mihomo.yaml', supported: true, url: null }],
        }),
      ),
    ).toBe('error');
  });

  it('keeps the rules page three access states for rulesets', () => {
    expect(rulesetStatus(category({ tokenLinksEnabled: true, publicLinksEnabled: false }), true)).toBe('enabled');
    expect(rulesetStatus(category({ tokenLinksEnabled: false, publicLinksEnabled: true }), false)).toBe('enabled');
    expect(rulesetStatus(category({ tokenLinksEnabled: false, publicLinksEnabled: false }), true)).toBe('disabled');
    expect(rulesetStatus(category({ enabled: false, publicLinksEnabled: true }), true)).toBe('disabled');
    // Private link without a configured RULE_TOKEN cannot be delivered.
    expect(rulesetStatus(category({ tokenLinksEnabled: true, publicLinksEnabled: false }), false)).toBe('error');
  });

  it('treats filters as filters: "all" matches everything and each value matches itself', () => {
    expect(matchesKindFilter('ruleset', 'all')).toBe(true);
    expect(matchesKindFilter('config', 'all')).toBe(true);
    expect(matchesKindFilter('ruleset', 'ruleset')).toBe(true);
    expect(matchesKindFilter('ruleset', 'config')).toBe(false);
    expect(matchesStatusFilter('error', 'all')).toBe(true);
    expect(matchesStatusFilter('error', 'error')).toBe(true);
    expect(matchesStatusFilter('enabled', 'disabled')).toBe(false);
  });

  it('filters full configurations by the selected software only', () => {
    const clash = getApp('clash-verge-rev');
    const rocket = getApp('shadowrocket');
    const egern = getApp('egern');
    expect(publicationMatchesApp(publication(), clash!)).toBe(true);
    expect(publicationMatchesApp(publication(), rocket!)).toBe(false);
    // Software without a full-config compiler cannot use any publication.
    expect(publicationMatchesApp(publication(), egern!)).toBe(false);
    expect(publicationMatchesApp(publication(), null)).toBe(true);
  });

  it('maps each compiler family to the software we recommend elsewhere in the app', () => {
    expect(appForTemplateClient('mihomo')?.id).toBe('clash-verge-rev');
    expect(appForTemplateClient('shadowrocket')?.id).toBe('shadowrocket');
    expect(appForTemplateClient('quantumult-x')?.id).toBe('quantumult-x');
  });

  it('sorts publications by alpha, client count, createdAt and updatedAt', () => {
    const a = publication({
      id: 'a',
      slug: 'alpha',
      clients: ['mihomo'],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-03T00:00:00.000Z',
    });
    const b = publication({
      id: 'b',
      slug: 'beta',
      clients: ['mihomo', 'shadowrocket'],
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });
    expect(sortPublications([b, a], 'alpha', 'asc').map((p) => p.id)).toEqual(['a', 'b']);
    expect(sortPublications([a, b], 'count', 'desc').map((p) => p.id)).toEqual(['b', 'a']);
    expect(sortPublications([a, b], 'created', 'desc').map((p) => p.id)).toEqual(['b', 'a']);
    expect(sortPublications([a, b], 'modified', 'desc').map((p) => p.id)).toEqual(['a', 'b']);
  });

  it('restricts selectable apps to published clients and surfaces explicit unpublished URL apps as unavailable', () => {
    const published = appsForPublicationClients(['mihomo']);
    expect(published.some((app) => app.id === 'clash-verge-rev')).toBe(true);
    expect(published.some((app) => app.id === 'flclash')).toBe(true);
    expect(published.some((app) => app.id === 'loon')).toBe(false);
    expect(published.some((app) => app.id === 'homeproxy')).toBe(false);

    const pub = publication({ clients: ['mihomo'] });
    // Explicit unpublished URL app must not silently fall back to mihomo.
    expect(resolvePublicationDetailAppSelection(pub, 'loon', 'clash-verge-rev')).toMatchObject({
      activeApp: expect.objectContaining({ id: 'loon' }),
      unavailableAppLabel: 'Loon',
    });
    expect(resolvePublicationDetailAppSelection(pub, 'homeproxy', 'clash-verge-rev')).toMatchObject({
      activeApp: expect.objectContaining({ id: 'homeproxy' }),
      unavailableAppLabel: 'HomeProxy',
    });
    expect(resolvePublicationDetailAppSelection(pub, 'unknown-app', 'clash-verge-rev')).toEqual({
      activeApp: null,
      unavailableAppLabel: 'unknown-app',
    });
    // Without URL ?app=, incompatible stored app falls back to published client default, while compatible stored app wins.
    expect(resolvePublicationDetailAppSelection(pub, undefined, 'loon')).toMatchObject({
      activeApp: expect.objectContaining({ id: 'clash-verge-rev' }),
      unavailableAppLabel: null,
    });
    expect(resolvePublicationDetailAppSelection(pub, undefined, 'flclash')).toMatchObject({
      activeApp: expect.objectContaining({ id: 'flclash' }),
      unavailableAppLabel: null,
    });
  });
});
