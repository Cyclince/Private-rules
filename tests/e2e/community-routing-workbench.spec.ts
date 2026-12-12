import { expect, test, type Page } from '@playwright/test';
import type { SimpleTemplateView } from '../../src/application/templates';
import { applyOverlay } from '../../src/domain/templates/overlay';
import { appCardSchema, type AppCard } from '../../src/shared/schemas/card';
import {
  templateBodySchema,
  templateSchema,
  type TemplateBody,
  type TemplateOverlay,
  type TemplateRecord,
} from '../../src/shared/schemas/template';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

function buildCommunityFixture(): {
  template: TemplateRecord;
  simpleView: SimpleTemplateView;
} {
  const embeddedCards: AppCard[] = [
    {
      id: 'tpl:proxy',
      slug: 'tpl-proxy',
      name: '节点选择',
      rawEmoji: '🚀',
      category: 'base',
      stage: 'app',
      group: {
        type: 'select',
        candidates: [
          { kind: 'pool', poolId: 'pool-jp' },
          { kind: 'builtin', id: 'DIRECT' },
        ],
      },
      matchers: [],
      origin: 'user',
    },
    {
      id: 'tpl:direct',
      slug: 'tpl-direct',
      name: '全球直连',
      rawEmoji: '🎯',
      category: 'domestic',
      stage: 'domestic',
      group: {
        type: 'select',
        candidates: [
          { kind: 'builtin', id: 'DIRECT' },
          { kind: 'card', cardId: 'tpl:proxy' },
        ],
      },
      matchers: [
        {
          kind: 'remote',
          url: 'https://user:secret@rules.example.test/cn/Direct.list?token=PRIVATE_TOKEN_XYZ',
          behavior: 'classical',
          format: 'text',
        },
        {
          kind: 'remote',
          url: 'https://rules.example.com/sub/private-secret-token',
          behavior: 'domain',
          format: 'text',
        },
        {
          kind: 'remote',
          url: 'https://cdn.example.net/any/path-secret-token/list.yaml',
          behavior: 'classical',
          format: 'yaml',
        },
      ],
      origin: 'user',
    },
    {
      id: 'tpl:disabled-cand',
      slug: 'tpl-disabled-cand',
      name: '停用候选组',
      category: 'base',
      stage: 'app',
      group: {
        type: 'select',
        candidates: [{ kind: 'builtin', id: 'DIRECT' }],
      },
      matchers: [{ kind: 'geosite', name: 'cn' }],
      origin: 'user',
    },
    {
      id: 'tpl:youtube',
      slug: 'tpl-youtube',
      name: 'YouTube',
      rawEmoji: '▶️',
      category: 'streaming',
      stage: 'app',
      group: {
        type: 'url-test',
        candidates: [
          { kind: 'card', cardId: 'tpl:proxy' },
          { kind: 'card', cardId: 'tpl:disabled-cand' },
          { kind: 'card', cardId: 'tpl:missing-cand' },
          { kind: 'card', cardId: 'tpl:direct-frag' },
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
      matchers: [{ kind: 'geosite', name: 'youtube' }],
      origin: 'user',
    },
    {
      id: 'tpl:direct-frag',
      slug: 'tpl-direct-frag',
      name: '全球直连（分段）',
      category: 'domestic',
      stage: 'pre-direct',
      ruleOnly: true,
      targetCardId: 'tpl:direct',
      group: {
        type: 'select',
        candidates: [{ kind: 'builtin', id: 'DIRECT' }],
      },
      matchers: [
        {
          kind: 'remote',
          url: 'https://private.example.test/rules/Lan.list?token=FRAGMENT_SECRET',
          behavior: 'classical',
          format: 'text',
        },
      ],
      origin: 'user',
    },
    {
      id: 'tpl:broken-frag',
      slug: 'tpl-broken-frag',
      name: '失效分段',
      category: 'domestic',
      stage: 'pre-direct',
      ruleOnly: true,
      targetCardId: 'tpl:missing-main',
      group: {
        type: 'select',
        candidates: [{ kind: 'builtin', id: 'DIRECT' }],
      },
      matchers: [{ kind: 'geosite', name: 'private' }],
      origin: 'user',
    },
  ].map((rawCard) => appCardSchema.parse(rawCard));

  const baseBody: TemplateBody = templateBodySchema.parse({
    slots: [{ id: 'slot-main', name: '主力机场', excludeInfo: true }],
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
    cards: embeddedCards.map((card) => ({
      cardId: card.id,
      enabled: card.id !== 'tpl:disabled-cand',
    })),
    embeddedCards,
    manualCardOrder: true,
    emojiPrefix: true,
    groupMode: 'select',
    complexity: 'advanced',
    final: { kind: 'card', cardId: 'tpl:proxy' },
    output: 'full',
    dns: { mode: 'fake-ip' },
    modules: [],
  });

  const template: TemplateRecord = templateSchema.parse({
    id: 'tpl-community-c3b2a',
    slug: 'community-c3b2a',
    name: 'Aethersailor 测试模板',
    description: 'Community routing workbench fixture',
    baseKind: 'acl4ssr-ini',
    baseSourceUrl: 'https://example.test/Custom_Clash.ini',
    upstreamMeta: {
      catalogId: 'aethersailor-standard',
      sourceName: 'Aethersailor · 标准版',
      author: 'Aethersailor',
      repoUrl: 'https://github.com/Aethersailor/Custom_OpenClash_Rules',
      license: 'CC-BY-SA-4.0',
      format: 'acl4ssr-ini',
      sourceUrl: 'https://example.test/Custom_Clash.ini',
      lastSyncStatus: 'up-to-date',
    },
    baseBody,
    overlay: [],
    currentVersion: 1,
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
  });

  const simpleView: SimpleTemplateView = {
    template: {
      id: template.id,
      slug: template.slug,
      name: template.name,
      description: template.description,
      currentVersion: template.currentVersion,
      baseKind: template.baseKind,
      complexity: 'advanced',
      updatedAt: template.updatedAt ?? '2026-12-03T00:00:00.000Z',
      createdAt: template.createdAt ?? '2026-12-03T00:00:00.000Z',
      createdByWizard: false,
    },
    routing: {
      complexity: 'advanced',
      scenarios: [
        {
          id: 'domestic-direct',
          enabled: true,
          configurableRoute: false,
          route: 'direct',
          custom: false,
          cardIds: ['direct-select'],
        },
      ],
      customItems: [],
      rulesets: [],
      groupMode: 'select',
      hasCustomizations: false,
      availableRegions: [
        { code: 'JP', name: '日本', emoji: '🇯🇵' },
        { code: 'US', name: '美国', emoji: '🇺🇸' },
      ],
    },
    nodes: {
      hasMainSlot: true,
      bound: false,
      needsRebind: false,
      boundPublicationCount: 0,
      totalPublicationCount: 0,
      nodeCount: null,
      regions: [],
      groupMode: 'select',
      combineMode: 'merge',
      hasExtraSlots: false,
      subscriptions: [
        {
          slotId: 'slot-main',
          name: '主力机场',
          bound: false,
          needsRebind: false,
          boundPublicationCount: 0,
          totalPublicationCount: 0,
          nodeCount: null,
          regions: [],
          nodeNames: [],
        },
      ],
      nodeNames: [],
    },
    outputs: [],
    ruleTokenConfigured: true,
  };

  return { template, simpleView };
}

test.describe('C3b2a Community Routing Workbench (L1/L2 & fragment rows)', () => {
  test('renders L1/L2 controls, fragment light rows, emoji names, redacted URLs, filters, and saves overlay-only PATCH', async ({
    page,
  }) => {
    await signInAdmin(page);
    const fixture = buildCommunityFixture();
    let serverTemplate: TemplateRecord = structuredClone(fixture.template);
    const patchPayloads: Array<Record<string, unknown>> = [];

    await page.route(`**/api/templates/${serverTemplate.id}`, async (route) => {
      if (route.request().method() === 'GET') {
        const resolvedBody = applyOverlay(serverTemplate.baseBody, serverTemplate.overlay).resolved;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ template: serverTemplate, resolvedBody }),
        });
        return;
      }
      if (route.request().method() === 'PATCH') {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        patchPayloads.push(body);
        if (Array.isArray(body.overlay)) {
          serverTemplate = {
            ...serverTemplate,
            overlay: body.overlay as TemplateOverlay,
            currentVersion: serverTemplate.currentVersion + 1,
            updatedAt: new Date().toISOString(),
          };
        }
        const resolvedBody = applyOverlay(serverTemplate.baseBody, serverTemplate.overlay).resolved;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ template: serverTemplate, resolvedBody }),
        });
        return;
      }
      await route.continue();
    });

    await page.route(`**/api/templates/${serverTemplate.id}/simple`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(fixture.simpleView),
      });
    });

    await page.route(`**/api/templates/${serverTemplate.id}/modifications`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          templateId: serverTemplate.id,
          total: serverTemplate.overlay.length,
          modifications: [],
        }),
      });
    });

    await page.goto(`/admin/templates/${serverTemplate.id}`);
    await expect(page.getByTestId('template-simple-mode-panel')).toBeVisible();
    await expect(page.getByTestId('community-routing-workbench')).toHaveCount(0);

    // Emoji-aware names & candidate-only badge
    await expect(page.getByTestId('simple-mode-card-label-tpl:proxy')).toContainText('🚀 节点选择');
    await expect(page.getByTestId('simple-mode-card-candidate-only-tpl:proxy')).toBeVisible();
    await expect(page.getByTestId('simple-mode-card-label-tpl:direct')).toContainText('🎯 全球直连');
    await expect(page.getByTestId('simple-mode-card-label-tpl:youtube')).toContainText('▶️ YouTube');

    // Fragment rows are attached to target main card (no candidate route select)
    const fragRow = page.getByTestId('simple-mode-fragment-tpl:direct-frag');
    await expect(fragRow).toBeVisible();
    await expect(page.getByTestId('simple-mode-card-route-tpl:direct-frag')).toHaveCount(0);

    // Missing target fragment shows clear missing status
    await expect(page.getByTestId('simple-mode-fragment-tpl:broken-frag')).toHaveAttribute(
      'data-target-missing',
      'true',
    );
    await expect(page.getByTestId('simple-mode-fragment-status-tpl:broken-frag')).toBeVisible();

    // Expand fragment row & main card remote matchers -> verify all token/path/userinfo secrets stay out of DOM
    await page.getByTestId('simple-mode-fragment-expand-tpl:direct-frag').click();
    const fragDetails = page.getByTestId('simple-mode-fragment-details-tpl:direct-frag');
    await expect(fragDetails).toContainText('private.example.test');
    await expect(fragDetails).not.toContainText('FRAGMENT_SECRET');
    await expect(fragDetails).not.toContainText('Lan.list');

    await page.getByTestId('simple-mode-card-expand-tpl:direct').click();
    const directDetails = page.getByTestId('simple-mode-card-details-tpl:direct');
    await expect(directDetails).toContainText('rules.example.test');
    await expect(directDetails).toContainText('rules.example.com');
    await expect(directDetails).toContainText('cdn.example.net');
    const domHtml = await page.getByTestId('template-simple-mode-panel').innerHTML();
    for (const secret of [
      'PRIVATE_TOKEN_XYZ',
      'user:secret',
      'private-secret-token',
      'path-secret-token',
      'FRAGMENT_SECRET',
    ]) {
      expect(domHtml).not.toContain(secret);
    }

    // L1: Toggle main card 🎯 全球直连 off -> fragment synchronously shows main-disabled in shared draft (0 PATCHes yet)
    await page.getByTestId('simple-mode-card-switch-tpl:direct').click();
    expect(patchPayloads).toHaveLength(0);
    await expect(page.getByTestId('editor-dirty-badge')).toBeVisible();
    await expect(page.getByTestId('simple-mode-fragment-tpl:direct-frag')).toHaveAttribute(
      'data-disabled-by-main',
      'true',
    );
    await expect(page.getByTestId('simple-mode-fragment-status-tpl:direct-frag')).toBeVisible();

    // L2: Verify disabled/missing/fragment candidates are excluded, and selecting pool-us preserves other candidates
    await page.getByTestId('simple-mode-card-route-tpl:youtube').click();
    await expect(page.getByTestId('simple-mode-card-route-option-tpl:youtube-card:tpl:disabled-cand')).toHaveCount(0);
    await expect(page.getByTestId('simple-mode-card-route-option-tpl:youtube-card:tpl:missing-cand')).toHaveCount(0);
    await expect(page.getByTestId('simple-mode-card-route-option-tpl:youtube-card:tpl:direct-frag')).toHaveCount(0);
    await page.getByTestId('simple-mode-card-route-option-tpl:youtube-pool:pool-us').click();
    expect(patchPayloads).toHaveLength(0);

    // Filters: modified-only & enabled-only (orphan & main-disabled fragments hidden under enabled-only)
    await page.getByTestId('simple-mode-filter-modified').click();
    await expect(page.getByTestId('simple-mode-card-tpl:youtube')).toBeVisible();
    await expect(page.getByTestId('simple-mode-card-tpl:direct')).toBeVisible();
    await expect(page.getByTestId('simple-mode-card-tpl:proxy')).toHaveCount(0);

    await page.getByTestId('simple-mode-filter-enabled').click();
    await expect(page.getByTestId('simple-mode-card-tpl:direct')).toHaveCount(0);
    await expect(page.getByTestId('simple-mode-fragment-tpl:direct-frag')).toHaveCount(0);
    await expect(page.getByTestId('simple-mode-fragment-tpl:broken-frag')).toHaveCount(0);
    await expect(page.getByTestId('simple-mode-card-tpl:youtube')).toBeVisible();

    // Unified save-version sends overlay-only PATCH with expectedUpdatedAt
    await page.getByTestId('editor-save-version-btn').click();
    await expect.poll(() => patchPayloads.length).toBe(1);
    expect(patchPayloads[0]?.baseBody).toBeUndefined();
    expect(patchPayloads[0]?.expectedUpdatedAt).toBe(fixture.template.updatedAt);
    const savedOverlay = patchPayloads[0]?.overlay as TemplateOverlay;
    expect(savedOverlay).toContainEqual({ op: 'setCardEnabled', cardId: 'tpl:direct', enabled: false });
    expect(savedOverlay).toContainEqual({
      op: 'setCardOverride',
      cardId: 'tpl:youtube',
      overrides: {
        group: {
          candidates: [
            { kind: 'pool', poolId: 'pool-us' },
            { kind: 'card', cardId: 'tpl:proxy' },
            { kind: 'card', cardId: 'tpl:disabled-cand' },
            { kind: 'card', cardId: 'tpl:missing-cand' },
            { kind: 'card', cardId: 'tpl:direct-frag' },
            { kind: 'pool', poolId: 'pool-jp' },
            { kind: 'builtin', id: 'DIRECT' },
          ],
        },
      },
    });
  });

  test('preserves draft on PATCH failure, supports draft recovery, and blocks writes in Telegram readonly mode', async ({
    page,
  }) => {
    await signInAdmin(page);
    const fixture = buildCommunityFixture();
    const serverTemplate: TemplateRecord = structuredClone(fixture.template);
    let patchCount = 0;

    await page.route(`**/api/templates/${serverTemplate.id}`, async (route) => {
      if (route.request().method() === 'GET') {
        const resolvedBody = applyOverlay(serverTemplate.baseBody, serverTemplate.overlay).resolved;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ template: serverTemplate, resolvedBody }),
        });
        return;
      }
      if (route.request().method() === 'PATCH') {
        patchCount += 1;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Simulated save failure' } }),
        });
        return;
      }
      await route.continue();
    });

    await page.route(`**/api/templates/${serverTemplate.id}/simple`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(fixture.simpleView),
      });
    });

    await page.goto(`/admin/templates/${serverTemplate.id}`);
    await expect(page.getByTestId('template-simple-mode-panel')).toBeVisible();

    // Stage toggle in shared draft, then trigger a failing save -> draft preserved
    await page.getByTestId('simple-mode-card-switch-tpl:youtube').click();
    await expect(page.getByTestId('simple-mode-card-tpl:youtube')).toHaveAttribute('data-enabled', 'false');
    await page.getByTestId('editor-save-version-btn').click();
    await expect.poll(() => patchCount).toBe(1);
    await expect(page.getByTestId('editor-dirty-badge')).toBeVisible();

    // Stored draft in localStorage shows draft recovery banner
    await page.evaluate((tpl) => {
      window.localStorage.setItem(
        `private-rules-tpl-draft:${tpl.id}`,
        JSON.stringify({
          templateId: tpl.id,
          baseVersion: tpl.currentVersion,
          updatedAt: new Date().toISOString(),
          name: `${tpl.name} (dirty)`,
          slug: tpl.slug,
          description: tpl.description,
          baseBody: tpl.baseBody,
          overlay: tpl.overlay,
          note: '',
        }),
      );
    }, serverTemplate);

    await page.reload();
    await expect(page.getByTestId('editor-draft-recovery-banner')).toBeVisible();

    // Clear draft and verify Telegram readonly blocks writes
    await page.evaluate((id) => {
      window.localStorage.removeItem(`private-rules-tpl-draft:${id}`);
    }, serverTemplate.id);
    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ authenticated: true, authType: 'telegram' }),
      });
    });

    await page.reload();
    await expect(page.getByTestId('templates-telegram-readonly')).toBeVisible();
    await expect(page.getByTestId('simple-mode-card-switch-tpl:youtube')).toBeDisabled();
    await expect(page.getByTestId('simple-mode-card-route-tpl:youtube')).toBeDisabled();
  });

  test('blocks upstream sync while unsaved changes exist and excludes stale/disabled candidates in dropdown', async ({
    page,
  }) => {
    await signInAdmin(page);
    const fixture = buildCommunityFixture();
    const serverTemplate: TemplateRecord = {
      ...structuredClone(fixture.template),
      overlay: [
        {
          op: 'setCardOverride',
          cardId: 'tpl:youtube',
          overrides: {
            group: {
              candidates: [
                { kind: 'pool', poolId: 'pool-jp' },
                { kind: 'card', cardId: 'tpl:proxy' },
                { kind: 'card', cardId: 'tpl:disabled-cand' },
                { kind: 'card', cardId: 'tpl:missing-cand' },
                { kind: 'pool', poolId: 'pool-us' },
                { kind: 'builtin', id: 'DIRECT' },
              ],
            },
          },
        },
      ],
    };

    await page.route(`**/api/templates/${serverTemplate.id}`, async (route) => {
      if (route.request().method() === 'GET') {
        const resolvedBody = applyOverlay(serverTemplate.baseBody, serverTemplate.overlay).resolved;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ template: serverTemplate, resolvedBody }),
        });
        return;
      }
      await route.continue();
    });

    await page.route(`**/api/templates/${serverTemplate.id}/simple`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(fixture.simpleView),
      });
    });

    await page.goto(`/admin/templates/${serverTemplate.id}`);
    await expect(page.getByTestId('template-simple-mode-panel')).toBeVisible();

    // Verify disabled/missing candidates are excluded while valid candidates remain selectable
    await page.getByTestId('simple-mode-card-route-tpl:youtube').click();
    await expect(page.getByTestId('simple-mode-card-route-option-tpl:youtube-card:tpl:disabled-cand')).toHaveCount(0);
    await expect(page.getByTestId('simple-mode-card-route-option-tpl:youtube-card:tpl:missing-cand')).toHaveCount(0);
    await page.getByTestId('simple-mode-card-route-option-tpl:youtube-card:tpl:proxy').click();
    await expect(page.getByTestId('editor-dirty-badge')).toBeVisible();

    // Unsaved draft notice blocks independent server-side emoji/sync mutations in TemplateUpstreamBar
    await expect(page.getByTestId('upstream-unsaved-draft-notice')).toBeVisible();
    await expect(page.getByTestId('template-emoji-switch')).toBeDisabled();
  });
});
