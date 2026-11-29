import { describe, expect, it } from 'vitest';
import {
  collectDashboardPages,
  inferOverviewTier,
  summarizeDashboardTemplates,
  summarizeNodeSnapshot,
  type DashboardAirportSubscription,
  type DashboardPublication,
  type DashboardTemplate,
} from '../../src/web/lib/dashboard';
import {
  buildOverviewIssues,
  buildOverviewLinks,
  ruleKindSegments,
  sortRegionBars,
  templateClientAppId,
} from '../../src/web/lib/overview-view';
import { ruleKindGroup, summarizeRuleKindCounts } from '../../src/shared/rule-groups';
import type { ClientLink, RuleCategory } from '../../src/types/domain-rules';

function template(id: string, extra: Partial<DashboardTemplate> = {}): DashboardTemplate {
  return { id, baseBody: {}, ...extra };
}

function publication(templateId: string, extra: Partial<DashboardPublication> = {}): DashboardPublication {
  return { templateId, clients: ['mihomo', 'surge'], bindings: [{ slotId: 'slot-main' }], ...extra };
}

describe('dashboard summary from existing lists', () => {
  it('counts every client output and prioritizes failures over healthy siblings', () => {
    const templates = ['ok', 'mixed', 'pending', 'empty'].map((id) => template(id));
    const output = (templateId: string, lastStatus?: string, needsRebind = false) => ({
      templateId,
      clients: ['mihomo', 'surge'],
      bindings: [{ needsRebind, lastStatus }],
    });
    const summary = summarizeDashboardTemplates(templates, [
      output('ok', 'ok'),
      output('mixed', 'ok'),
      output('mixed', 'error'),
      output('pending'),
    ]);
    expect(summary).toMatchObject({
      templateCount: 4,
      outputCount: 8,
      publicationCount: 4,
      airports: { ok: 1, error: 1, bound: 1, empty: 1 },
    });
  });

  it('does not invent healthy status for a saved-but-unchecked subscription or an old preview without a binding', () => {
    expect(
      summarizeDashboardTemplates(
        [template('a', { baseBody: { wizardMeta: { previewSummary: { status: 'ok' } } } })],
        [],
      ),
    ).toMatchObject({ airports: { empty: 1, ok: 0 } });
    expect(summarizeDashboardTemplates([], [])).toEqual({
      templates: [],
      recentPublications: [],
      airportSubscriptions: [],
      templateCount: 0,
      outputCount: 0,
      publicationCount: 0,
      airports: { ok: 0, bound: 0, error: 0, empty: 0 },
      nodeTemplateId: null,
    });
    expect(
      summarizeDashboardTemplates([template('a')], [publication('a', { bindings: [{ needsRebind: true }] })]),
    ).toMatchObject({ airports: { error: 1, ok: 0 } });
  });

  it('builds card data: tiers, module counts, client icons, airport rows and the node template', () => {
    const summary = summarizeDashboardTemplates(
      [
        template('t1', {
          name: '主配置',
          updatedAt: '2026-02-01T00:00:00Z',
          baseBody: {
            complexity: 'pro',
            modules: [{}, {}, {}],
            slots: [{ id: 'slot-main', name: '香港机场' }],
          },
        }),
        template('t2', {
          name: '备用',
          updatedAt: '2026-03-01T00:00:00Z',
          baseBody: { wizardMeta: { groupMode: 'region' } },
        }),
      ],
      [
        publication('t1', {
          id: 'p1',
          slug: 'main',
          templateName: '主配置',
          updatedAt: '2026-02-02T00:00:00Z',
          clients: ['mihomo', 'surge'],
          links: [
            { client: 'mihomo', label: 'mihomo', url: 'https://example.test/t/p1/mihomo.yaml' },
            { client: 'surge', label: 'Surge', url: null },
          ],
          bindings: [
            { slotId: 'slot-main', lastStatus: 'ok', lastFetchedAt: '2026-02-02T00:00:00Z', lastNodeCount: 42 },
          ],
        }),
        publication('t2', {
          id: 'p2',
          slug: 'backup',
          templateName: '备用',
          updatedAt: '2026-02-03T00:00:00Z',
          clients: ['sing-box'],
          links: [{ client: 'sing-box', label: 'sing-box', url: 'https://example.test/t/p2/singbox.json' }],
          bindings: [],
        }),
      ],
    );

    expect(summary.templates[0]).toMatchObject({ id: 't2', tier: 'advanced', moduleCount: 0, clients: ['sing-box'] });
    expect(summary.templates[1]).toMatchObject({ id: 't1', tier: 'pro', moduleCount: 3, clients: ['mihomo', 'surge'] });
    expect(summary.recentPublications).toHaveLength(2);
    expect(summary.recentPublications[0]).toMatchObject({
      id: 'p2',
      primaryUrl: 'https://example.test/t/p2/singbox.json',
    });
    expect(summary.airportSubscriptions).toEqual([
      {
        publicationId: 'p1',
        slotId: 'slot-main',
        templateId: 't1',
        label: '主配置 · 香港机场',
        nodeCount: 42,
        lastStatus: 'ok',
        lastFetchedAt: '2026-02-02T00:00:00Z',
        needsRebind: false,
      },
    ]);
    expect(summary.nodeTemplateId).toBe('t1');
  });

  it('passes the cached traffic / expiry observation through to the airport row', () => {
    const usage = {
      uploadBytes: 10,
      downloadBytes: 90,
      totalBytes: 200,
      expireAt: '2027-01-01T00:00:00.000Z',
      observedAt: '2026-11-28T00:00:00.000Z',
    };
    const summary = summarizeDashboardTemplates(
      [template('t1', { name: '主配置', baseBody: { slots: [{ id: 'slot-main', name: '主机场' }] } })],
      [
        publication('t1', {
          id: 'p1',
          bindings: [{ slotId: 'slot-main', lastStatus: 'ok', lastNodeCount: 10, usage }],
        }),
      ],
    );
    expect(summary.airportSubscriptions[0].usage).toEqual(usage);
  });

  it('infers the tier badge without pulling the domain pool module into the dashboard chunk', () => {
    expect(inferOverviewTier({ complexity: 'simple' })).toBe('simple');
    expect(inferOverviewTier({ wizardMeta: { combineMode: 'perProvider' } })).toBe('pro');
    expect(inferOverviewTier({ wizardMeta: { groupMode: 'region' } })).toBe('advanced');
    expect(inferOverviewTier({ wizardMeta: { scenarios: [{ id: 'streaming', enabled: true }] } })).toBe('advanced');
    expect(inferOverviewTier({ wizardMeta: {} })).toBe('simple');
    expect(inferOverviewTier({})).toBe('advanced');
  });

  it('collects all existing cursor pages without exposing truncated global counts', async () => {
    const cursors: Array<string | undefined> = [];
    const items = await collectDashboardPages(async (cursor) => {
      cursors.push(cursor);
      return cursor
        ? { items: [3], hasMore: false, nextCursor: null }
        : { items: [1, 2], hasMore: true, nextCursor: 'next' };
    });
    expect(items).toEqual([1, 2, 3]);
    expect(cursors).toEqual([undefined, 'next']);
  });

  it('fails instead of looping forever on a broken cursor', async () => {
    await expect(collectDashboardPages(async () => ({ items: [], hasMore: true, nextCursor: 'same' }))).rejects.toThrow(
      'Invalid dashboard pagination cursor',
    );
  });
});

function ruleLink(client: string, url: string): ClientLink {
  return {
    id: client as ClientLink['id'],
    name: client,
    icon: 'XX',
    description: '',
    fileName: 'file',
    publicUrl: url,
    tokenUrl: url,
    recommendedUrl: url,
    supported: true,
  };
}

function category(id: string, extra: Partial<RuleCategory> = {}): RuleCategory {
  return { id, name: id.toUpperCase(), slug: id, rules: [], updatedAt: '2026-01-01T00:00:00Z', ...extra };
}

describe('overview card helpers', () => {
  it('groups rule types into domain / IP / other and keeps unknown types in the total', () => {
    expect(ruleKindGroup('DOMAIN-SUFFIX')).toBe('domain');
    expect(ruleKindGroup('GEOSITE')).toBe('domain');
    expect(ruleKindGroup('ip-cidr')).toBe('ip');
    expect(ruleKindGroup('GEOIP')).toBe('ip');
    expect(ruleKindGroup('PROCESS-NAME')).toBe('other');
    expect(
      summarizeRuleKindCounts([
        ['DOMAIN', 3],
        ['IP-CIDR', 2],
        ['PROCESS-NAME', 1],
        ['BRAND-NEW-TYPE', 4],
      ]),
    ).toEqual({ domain: 3, ip: 2, other: 5 });
  });

  it('falls back to "other" when a payload only has the legacy rule count', () => {
    expect(ruleKindSegments({ ruleCount: 12 })).toEqual({ domain: 0, ip: 0, other: 12 });
    expect(ruleKindSegments({ ruleCount: 12, domainRuleCount: 6, ipRuleCount: 4, otherRuleCount: 2 })).toEqual({
      domain: 6,
      ip: 4,
      other: 2,
    });
    expect(ruleKindSegments({})).toEqual({ domain: 0, ip: 0, other: 0 });
  });

  it('merges rule-set and template links, prefers a capable client, caps at five and sorts newest first', () => {
    const categories = [
      category('a', { updatedAt: '2026-01-03T00:00:00Z' }),
      category('b', { updatedAt: '2026-01-01T00:00:00Z' }),
      category('c', { updatedAt: '2026-01-02T00:00:00Z' }),
    ];
    const links = {
      a: [ruleLink('general', 'https://example.test/a.list'), ruleLink('mihomo', 'https://example.test/a.yaml')],
      b: [ruleLink('surge', 'https://example.test/b.conf')],
      c: [ruleLink('general', '')],
    };
    const recent = summarizeDashboardTemplates(
      [],
      Array.from({ length: 3 }, (_, index) => ({
        id: `p${index}`,
        slug: `p${index}`,
        templateId: 'tpl',
        templateName: `Template ${index}`,
        updatedAt: `2026-02-0${index + 1}T00:00:00Z`,
        clients: ['mihomo'],
        links: [{ client: 'mihomo', label: 'mihomo', url: `https://example.test/p${index}` }],
        bindings: [],
      })),
    ).recentPublications;

    const items = buildOverviewLinks(categories, links, recent);
    expect(items).toHaveLength(5);
    expect(items[0]).toMatchObject({ kind: 'publication', url: 'https://example.test/p2' });
    expect(items.find((item) => item.href.id === 'a')).toMatchObject({
      kind: 'ruleset',
      url: 'https://example.test/a.yaml',
      appId: 'clash-verge-rev',
    });
    // A category without any recommended URL is skipped instead of rendered as a dead link.
    expect(items.some((item) => item.href.id === 'c')).toBe(false);
    expect(templateClientAppId('sing-box')).toBe('sing-box');
    expect(templateClientAppId('unknown-client')).toBeNull();
  });

  it('collects only provable problems and points each one at its fix location', () => {
    const issues = buildOverviewIssues({
      categories: [
        category('rules', {
          sources: [
            {
              id: 's1',
              categoryId: 'rules',
              name: 'Broken source',
              url: 'https://example.test/broken',
              enabled: true,
              lastStatus: 'error',
              lastError: 'HTTP 404',
            },
            {
              id: 's2',
              categoryId: 'rules',
              name: 'Healthy source',
              url: 'https://example.test/ok',
              enabled: true,
              lastStatus: 'success',
            },
          ],
        }),
      ],
      templates: [
        { id: 'tpl', name: '主配置', previewError: true },
        { id: 'tpl-ok', name: '正常', previewError: false },
      ],
      airportSubscriptions: [
        {
          publicationId: 'p1',
          slotId: 'slot-main',
          templateId: 'tpl',
          label: '主配置 · 香港机场',
          nodeCount: 10,
          lastStatus: 'error',
          needsRebind: false,
        },
        {
          publicationId: 'p2',
          slotId: 'slot-main',
          templateId: 'tpl',
          label: '主配置 · 备用',
          nodeCount: null,
          needsRebind: true,
        },
      ],
    });

    expect(issues.map((issue) => issue.kind)).toEqual(['source', 'airport', 'rebind', 'template']);
    expect(issues[0]).toMatchObject({ rulesetId: 'rules', detail: 'HTTP 404' });
    expect(issues[1]).toMatchObject({ templateId: 'tpl' });
    expect(issues[3]).toMatchObject({ templateId: 'tpl', name: '主配置' });
  });

  it('sorts and limits region bars deterministically', () => {
    expect(
      sortRegionBars(
        [
          { code: 'JP', name: '日本', emoji: '🇯🇵', count: 4 },
          { code: 'HK', name: '香港', emoji: '🇭🇰', count: 9 },
          { code: 'SG', name: '新加坡', emoji: '🇸🇬', count: 4 },
          { code: 'US', name: '美国', emoji: '🇺🇸', count: 0 },
        ],
        3,
      ).map((region) => region.code),
    ).toEqual(['HK', 'JP', 'SG']);
  });
});

describe('node distribution snapshot metadata (B4-POLISH1)', () => {
  const nodes = {
    nodeCount: 30,
    lastFetchedAt: '2026-11-28T09:00:00',
    regions: [{ count: 20 }, { count: 10 }],
  };

  function subscription(extra: Partial<DashboardAirportSubscription> = {}): DashboardAirportSubscription {
    return {
      publicationId: 'pub-a',
      slotId: 'slot-main',
      templateId: 'tpl-a',
      label: '家庭配置 · 主机场',
      nodeCount: 42,
      needsRebind: false,
      ...extra,
    };
  }

  it('labels the snapshot time and reports a real mismatch instead of faking agreement', () => {
    expect(summarizeNodeSnapshot({ nodes, subscriptions: [subscription()], templateId: 'tpl-a' })).toEqual({
      snapshotAt: '2026-11-28T09:00:00',
      snapshotTotal: 30,
      fetchedTotal: 42,
      mismatch: true,
    });
  });

  it('is not a mismatch when both sources report the same total', () => {
    expect(
      summarizeNodeSnapshot({
        nodes: { ...nodes, nodeCount: 30 },
        subscriptions: [subscription({ nodeCount: 12 }), subscription({ slotId: 'slot-second', nodeCount: 18 })],
        templateId: 'tpl-a',
      }),
    ).toMatchObject({ snapshotTotal: 30, fetchedTotal: 30, mismatch: false });
  });

  it('leaves the comparison unknown when a node count is missing', () => {
    expect(
      summarizeNodeSnapshot({ nodes, subscriptions: [subscription({ nodeCount: null })], templateId: 'tpl-a' }),
    ).toMatchObject({ snapshotTotal: 30, fetchedTotal: null, mismatch: false });
    expect(summarizeNodeSnapshot({ nodes: undefined, subscriptions: [subscription()], templateId: 'tpl-a' })).toEqual({
      snapshotTotal: null,
      fetchedTotal: 42,
      mismatch: false,
    });
  });

  it('ignores subscriptions of other templates', () => {
    expect(
      summarizeNodeSnapshot({
        nodes,
        subscriptions: [subscription({ templateId: 'tpl-other', nodeCount: 999 })],
        templateId: 'tpl-a',
      }),
    ).toMatchObject({ snapshotTotal: 30, fetchedTotal: null, mismatch: false });
  });
});
