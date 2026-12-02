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
  test('renders L1/L2 controls, fragment light rows, emoji names, redacted URLs, and sends overlay-only PATCH', async ({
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
    await expect(page.getByTestId('community-routing-workbench')).toBeVisible();
    await expect(page.getByTestId('simple-routing-groups')).toHaveCount(0);

    // Emoji-aware names & candidate-only badge
    await expect(page.getByTestId('community-card-name-tpl:proxy')).toContainText('🚀 节点选择');
    await expect(page.getByTestId('community-card-candidate-only-tpl:proxy')).toBeVisible();
    await expect(page.getByTestId('community-card-name-tpl:direct')).toContainText('🎯 全球直连');
    await expect(page.getByTestId('community-card-name-tpl:youtube')).toContainText('▶️ YouTube');

    // Fragment rows are NOT independent policy groups (no toggle/route select)
    const fragRow = page.getByTestId('community-fragment-row-tpl:direct-frag');
    await expect(fragRow).toBeVisible();
    await expect(page.getByTestId('community-fragment-title-tpl:direct-frag')).toContainText('🎯 全球直连');
    await expect(page.getByTestId('community-card-toggle-tpl:direct-frag')).toHaveCount(0);
    await expect(page.getByTestId('community-card-route-tpl:direct-frag')).toHaveCount(0);

    // Missing target fragment shows clear missing status
    await expect(page.getByTestId('community-fragment-row-tpl:broken-frag')).toHaveAttribute(
      'data-target-missing',
      'true',
    );
    await expect(page.getByTestId('community-fragment-status-tpl:broken-frag')).toBeVisible();

    // Expand fragment row & main card remote matchers -> verify all token/path/userinfo secrets stay out of DOM
    await page.getByTestId('community-fragment-expand-tpl:direct-frag').click();
    const fragDetails = page.getByTestId('community-fragment-details-tpl:direct-frag');
    await expect(fragDetails).toContainText('private.example.test');
    await expect(fragDetails).not.toContainText('FRAGMENT_SECRET');
    await expect(fragDetails).not.toContainText('Lan.list');

    await page.getByTestId('community-card-expand-tpl:direct').click();
    const directDetails = page.getByTestId('community-card-details-tpl:direct');
    await expect(directDetails).toContainText('rules.example.test');
    await expect(directDetails).toContainText('rules.example.com');
    await expect(directDetails).toContainText('cdn.example.net');
    const domHtml = await page.getByTestId('community-routing-workbench').innerHTML();
    for (const secret of [
      'PRIVATE_TOKEN_XYZ',
      'user:secret',
      'private-secret-token',
      'path-secret-token',
      'FRAGMENT_SECRET',
    ]) {
      expect(domHtml).not.toContain(secret);
    }

    // L1: Toggle main card 🎯 全球直连 off -> fragment synchronously shows main-disabled
    await page.getByTestId('community-card-toggle-tpl:direct').click();
    await expect.poll(() => patchPayloads.length).toBe(1);
    expect(patchPayloads[0]?.baseBody).toBeUndefined();
    expect(patchPayloads[0]?.overlay).toEqual([{ op: 'setCardEnabled', cardId: 'tpl:direct', enabled: false }]);
    await expect(page.getByTestId('community-fragment-row-tpl:direct-frag')).toHaveAttribute(
      'data-disabled-by-main',
      'true',
    );
    await expect(page.getByTestId('community-fragment-status-tpl:direct-frag')).toBeVisible();

    // L2: Verify disabled/missing/fragment candidates are excluded, and selecting pool-us preserves other candidates
    await page.getByTestId('community-card-route-tpl:youtube').click();
    await expect(page.getByTestId('community-card-route-option-tpl:youtube-card:tpl:disabled-cand')).toHaveCount(0);
    await expect(page.getByTestId('community-card-route-option-tpl:youtube-card:tpl:missing-cand')).toHaveCount(0);
    await expect(page.getByTestId('community-card-route-option-tpl:youtube-card:tpl:direct-frag')).toHaveCount(0);
    await page.getByTestId('community-card-route-option-tpl:youtube-pool:pool-us').click();
    await expect.poll(() => patchPayloads.length).toBe(2);
    expect(patchPayloads[1]?.baseBody).toBeUndefined();
    const secondOverlay = patchPayloads[1]?.overlay as TemplateOverlay;
    expect(secondOverlay).toContainEqual({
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

    // Filters: modified-only & enabled-only (orphan & main-disabled fragments hidden under enabled-only)
    await page.getByTestId('community-routing-filter-modified').click();
    await expect(page.getByTestId('community-card-row-tpl:youtube')).toBeVisible();
    await expect(page.getByTestId('community-card-row-tpl:direct')).toBeVisible();
    await expect(page.getByTestId('community-card-row-tpl:proxy')).toHaveCount(0);

    await page.getByTestId('community-routing-filter-enabled').click();
    await expect(page.getByTestId('community-card-row-tpl:direct')).toHaveCount(0);
    await expect(page.getByTestId('community-fragment-row-tpl:direct-frag')).toHaveCount(0);
    await expect(page.getByTestId('community-fragment-row-tpl:broken-frag')).toHaveCount(0);
    await expect(page.getByTestId('community-card-row-tpl:youtube')).toBeVisible();
  });

  test('shows error banner on PATCH failure and blocks writes in readonly or dirty draft state', async ({ page }) => {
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
    await expect(page.getByTestId('community-routing-workbench')).toBeVisible();

    // Trigger a failing PATCH
    await page.getByTestId('community-card-toggle-tpl:youtube').click();
    await expect.poll(() => patchCount).toBe(1);
    await expect(page.getByTestId('community-routing-save-error')).toBeVisible();
    await expect(page.getByTestId('community-card-row-tpl:youtube')).toHaveAttribute('data-enabled', 'true');

    // Dirty draft in localStorage blocks writes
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
    await expect(page.getByTestId('community-routing-dirty-banner')).toBeVisible();
    await expect(page.getByTestId('community-card-toggle-tpl:youtube')).toBeDisabled();
    await expect(page.getByTestId('community-card-route-tpl:youtube')).toBeDisabled();

    // Clear dirty draft and verify Telegram readonly also blocks writes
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
    await expect(page.getByTestId('community-card-toggle-tpl:youtube')).toBeDisabled();
    await expect(page.getByTestId('community-card-route-tpl:youtube')).toBeDisabled();
  });

  test('blocks PATCH and surfaces clear error when fresh server state disables candidate or removes target card', async ({
    page,
  }) => {
    await signInAdmin(page);
    const fixture = buildCommunityFixture();
    // Make pool-jp the initial default on tpl:youtube so tpl:proxy is selectable in the UI
    let serverTemplate: TemplateRecord = {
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
                { kind: 'pool', poolId: 'pool-us' },
                { kind: 'builtin', id: 'DIRECT' },
              ],
            },
          },
        },
      ],
    };

    let armDisableProxy = false;
    let armRemoveDirect = false;
    let patchCount = 0;

    await page.route(`**/api/templates/${serverTemplate.id}`, async (route) => {
      if (route.request().method() === 'GET') {
        if (armDisableProxy) {
          armDisableProxy = false;
          serverTemplate = {
            ...serverTemplate,
            overlay: [...serverTemplate.overlay, { op: 'setCardEnabled', cardId: 'tpl:proxy', enabled: false }],
          };
        }
        if (armRemoveDirect) {
          armRemoveDirect = false;
          serverTemplate = {
            ...serverTemplate,
            overlay: [...serverTemplate.overlay, { op: 'removeCard', cardId: 'tpl:direct' }],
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
      if (route.request().method() === 'PATCH') {
        patchCount += 1;
        await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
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
    await expect(page.getByTestId('community-routing-workbench')).toBeVisible();

    // 1. User picks tpl:proxy, but fresh server fetch reports tpl:proxy was disabled -> zero PATCH + error banner
    await page.getByTestId('community-card-route-tpl:youtube').click();
    armDisableProxy = true;
    await page.getByTestId('community-card-route-option-tpl:youtube-card:tpl:proxy').click();
    await expect(page.getByTestId('community-routing-save-error')).toBeVisible();
    expect(patchCount).toBe(0);

    // 2. User toggles tpl:direct, but fresh server fetch reports tpl:direct was deleted -> zero PATCH + error banner
    await expect(page.getByTestId('community-card-toggle-tpl:direct')).toBeVisible();
    armRemoveDirect = true;
    await page.getByTestId('community-card-toggle-tpl:direct').click();
    await expect(page.getByTestId('community-routing-save-error')).toBeVisible();
    expect(patchCount).toBe(0);
  });
});
