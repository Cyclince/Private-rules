import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

const IMPORT_MOCK_ITEM = {
  id: 'acl4ssr-online-mini',
  kind: 'import',
  name: 'ACL4SSR Online Mini',
  source: 'acl4ssr',
  author: 'ACL4SSR',
  repositoryUrl: 'https://github.com/ACL4SSR/ACL4SSR',
  homepageUrl: 'https://github.com/ACL4SSR/ACL4SSR/blob/master/Clash/config/ACL4SSR_Online_Mini.ini',
  rawUrl: 'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/config/ACL4SSR_Online_Mini.ini',
  format: 'acl4ssr-ini',
  spdx: 'CC-BY-SA-4.0',
  attributionNote: 'Indexed by remote metadata only under upstream CC-BY-SA-4.0.',
  summary: {
    'zh-CN': 'ACL4SSR 精简在线分流配置，保留基础国内外分流与常用策略组。',
    en: 'Compact ACL4SSR online profile with core domestic/international split.',
  },
  tier: 'simple',
  groupMode: 'select',
  order: 10,
  meta: {
    familyId: 'acl4ssr',
    variantId: 'acl4ssr-online-mini',
    assetKind: 'converter',
    sourceClass: 'remote',
    canBrowse: true,
    canPreview: true,
    canCreate: true,
  },
} as const;

const LINK_ONLY_MOCK_ITEM = {
  id: 'mihomo-yamls-general',
  kind: 'link-only',
  name: 'MIHOMO_YAMLS General_Config',
  source: 'mihomo-yamls',
  author: 'HenryChiao',
  repositoryUrl: 'https://github.com/HenryChiao/MIHOMO_YAMLS',
  homepageUrl: 'https://github.com/HenryChiao/MIHOMO_YAMLS/tree/main/THEYAMLS/General_Config',
  browseUrl: 'https://github.com/HenryChiao/MIHOMO_YAMLS/tree/main/THEYAMLS/General_Config',
  spdx: 'AGPL-3.0',
  attributionNote: 'Link-only reference under upstream AGPL-3.0 without a raw import endpoint.',
  summary: {
    'zh-CN': '仅提供上游仓库目录浏览，不支持服务端自动拉取。',
    en: 'Browse-only upstream directory reference without server-side fetch.',
  },
  tier: 'pro',
  groupMode: 'select',
  order: 90,
  meta: {
    familyId: 'mihomo-yamls',
    variantId: 'mihomo-yamls-general',
    assetKind: 'profile',
    sourceClass: 'remote',
    nativeTarget: 'mihomo',
    canBrowse: true,
    canPreview: false,
    canCreate: false,
  },
} as const;

const MOCK_CATALOG_ITEMS = [IMPORT_MOCK_ITEM, LINK_ONLY_MOCK_ITEM] as const;

test.describe('C3a1 Community Template Plaza & Welcome Entry', () => {
  test('keeps native, Geo, mixed and remote sources separate across app deep links', async ({ page }) => {
    await signInAdmin(page);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/admin/templates/new?app=quantumult-x');
    await expect(page.getByTestId('plaza-card-lane-quantumult-x')).toBeVisible();
    await expect(page.getByTestId('plaza-card-daitcl-mihomo-geo')).toHaveCount(0);
    await expect(page.getByTestId('plaza-preview-btn-lane-quantumult-x')).toBeVisible();
    await expect(page.getByTestId('plaza-select-btn-lane-quantumult-x')).toBeDisabled();
    await page.getByTestId('catalog-browser-tab-geo').click();
    await expect(page.getByTestId('catalog-browser-geosite-unsupported')).toBeVisible();
    await page.getByTestId('catalog-browser-goto-remote-btn').click();
    await expect(page).toHaveURL(/app=quantumult-x.*catalog=remote/);
    await expect(page.getByTestId('plaza-card-lane-quantumult-x')).toBeVisible();
    await page.getByTestId('catalog-browser-clear-app-btn').click();
    await page.getByTestId('catalog-browser-tab-geo').click();
    await expect(page.getByTestId('plaza-card-daitcl-mihomo-geo')).toBeVisible();
    await expect(page.getByTestId('plaza-card-cocr-yaml')).toHaveCount(0);
    await page.getByTestId('catalog-browser-geo-mixed-btn').click();
    await expect(page.getByTestId('plaza-card-cocr-yaml')).toBeVisible();
    await expect(page.getByTestId('plaza-card-daitcl-mihomo-geo')).toHaveCount(0);
    await expect(page.getByTestId('plaza-card-yyds-mini-cn')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.goto('/admin/templates/new?app=egern&catalog=converter');
    await expect(page.getByTestId('catalog-browser-rules-only-card')).toBeVisible();
    await expect(page.getByTestId('plaza-select-btn-acl4ssr-online-mini')).toHaveCount(0);
  });

  test('creates a separate native template with its preview hash and no publication', async ({ page }) => {
    await signInAdmin(page);
    const hash = 'a'.repeat(64);
    await page.route('**/api/community-templates/preview', (route) =>
      route.fulfill({
        json: {
          source: { sourceName: 'Lane · Quantumult X', format: 'quantumult-x-conf', contentHash: hash },
          summary: { groupCount: 2, ruleSourceCount: 3, poolCount: 0, groups: [], pools: [] },
          report: { native: { target: 'quantumult-x', ruleCount: 3, remoteCount: 1 }, items: [] },
        },
      }),
    );
    await page.route('**/api/templates/from-community', (route) => {
      expect(route.request().postDataJSON()).toEqual({
        catalogId: 'lane-quantumult-x',
        expectedContentHash: hash,
        name: 'Native review',
      });
      return route.fulfill({ status: 201, json: { template: { id: 'tpl-native-review' } } });
    });
    let publicationWrites = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/publications') publicationWrites++;
    });
    await page.goto('/admin/templates/new?app=quantumult-x');
    await page.getByTestId('plaza-preview-btn-lane-quantumult-x').click();
    await expect(page.getByTestId('native-preview-details')).toBeVisible();
    await page.getByTestId('plaza-select-btn-lane-quantumult-x').click();
    await page.getByTestId('plaza-native-template-name').fill('Native review');
    await page.getByTestId('plaza-create-from-community-btn').click();
    await expect(page).toHaveURL(/\/templates\/tpl-native-review/);
    expect(publicationWrites).toBe(0);
  });

  test('unauthenticated /admin/welcome redirects to login; authenticated /admin/welcome renders welcome page and enters workbench', async ({
    page,
  }) => {
    await page.goto('/admin/welcome');
    await expect(page).toHaveURL(/\/admin\/login/);

    await signInAdmin(page);
    await page.goto('/admin/welcome');
    await expect(page).toHaveURL(/\/admin\/welcome/);
    await expect(page.getByTestId('welcome-page')).toBeVisible();

    await page.getByTestId('welcome-workbench-link').click();
    await expect(page).toHaveURL(/\/admin\/?$/);
    await expect(page.getByTestId('dashboard-page')).toBeVisible();
  });

  test('renders community plaza by default on /admin/templates/new, blocks link-only fetch, previews & creates template', async ({
    page,
  }) => {
    await signInAdmin(page);

    let previewCalls = 0;
    let createCalls = 0;
    let externalFetchDetected = false;

    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('raw.githubusercontent.com') || url.includes('github.com')) {
        externalFetchDetected = true;
      }
    });

    await page.route('**/api/community-templates**', async (route) => {
      const reqUrl = new URL(route.request().url());
      if (reqUrl.pathname.endsWith('/preview')) {
        previewCalls += 1;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            catalogEntry: IMPORT_MOCK_ITEM,
            source: {
              sourceName: 'ACL4SSR Online Mini',
              author: 'ACL4SSR',
              repoUrl: 'https://github.com/ACL4SSR/ACL4SSR',
              license: 'CC-BY-SA-4.0',
              format: 'acl4ssr-ini',
              sourceUrl: IMPORT_MOCK_ITEM.rawUrl,
              fetchedUrl: IMPORT_MOCK_ITEM.rawUrl,
              contentHash: 'abc123',
            },
            summary: {
              name: 'ACL4SSR Online Mini',
              groupCount: 4,
              totalCardCount: 4,
              ruleSourceCount: 8,
              poolCount: 1,
              emojiPrefix: true,
              groups: [{ id: 'g-1', name: '🚀 节点选择', type: 'select', stage: 'proxy', matcherCount: 2 }],
              pools: [{ id: 'p-1', name: '自动选择', kind: 'auto' }],
            },
            report: {
              importedCards: 4,
              importedRegionGroups: 1,
              importedMatchers: 8,
              skippedCount: 0,
              unrecognizedCount: 0,
              items: [],
            },
          }),
        });
        return;
      }

      const source = reqUrl.searchParams.get('source');
      const items = source ? MOCK_CATALOG_ITEMS.filter((item) => item.source === source) : MOCK_CATALOG_ITEMS;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items, total: items.length }),
      });
    });

    await page.route('**/api/templates/from-community', async (route) => {
      createCalls += 1;
      const body = route.request().postDataJSON() as { catalogId?: string };
      expect(body.catalogId).toBe('acl4ssr-online-mini');
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          template: {
            id: 'tpl-community-mock',
            slug: 'acl4ssr-online-mini',
            name: 'ACL4SSR Online Mini',
          },
        }),
      });
    });

    const plazaPublication = {
      id: 'pub-community-mock',
      slug: 'cw-acl4ssr-plaza',
      templateId: 'tpl-community-mock',
      templateName: 'ACL4SSR Online Mini',
      templateSlug: 'acl4ssr-online-mini',
      templateCurrentVersion: 1,
      effectiveVersion: 1,
      clients: ['mihomo'],
      access: 'token',
      effectiveOutput: 'full',
      experimentalFullConfig: false,
      slots: [],
      bindings: [],
      sessionSecretConfigured: true,
      links: [
        {
          client: 'mihomo',
          label: 'mihomo',
          fileName: 'mihomo.yaml',
          supported: true,
          url: `${E2E_ORIGIN}/t/plaza-tok/cw-acl4ssr-plaza/mihomo.yaml`,
        },
      ],
    };

    await page.route('**/api/publications/pub-community-mock', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          publication: plazaPublication,
          ruleTokenConfigured: true,
        }),
      });
    });

    await page.route('**/api/publications**', async (route) => {
      if (new URL(route.request().url()).pathname !== '/api/publications') {
        await route.fallback();
        return;
      }
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            publication: plazaPublication,
            ruleTokenConfigured: true,
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          publications: [],
          total: 0,
          nextCursor: null,
          hasMore: false,
          sessionSecretConfigured: true,
          ruleTokenConfigured: true,
        }),
      });
    });

    await page.goto('/admin/templates/new');
    await expect(page.getByTestId('community-plaza')).toBeVisible();
    await expect(page.getByTestId('official-starter-panel')).toHaveCount(0);
    await expect(page.getByTestId(/^plaza-filter-tier-/)).toHaveCount(0);
    await expect(page.getByTestId('plaza-filter-source-all')).toBeVisible();
    await expect(page.getByTestId('plaza-filter-mode-all')).toBeVisible();

    await expect(page.getByTestId('catalog-browser-native-no-app')).toBeVisible();
    await page.goto('/admin/templates/new?app=clash-verge-rev&catalog=remote');
    // Link-only card only offers upstream browse link, no preview/select buttons
    await expect(page.getByTestId('plaza-card-mihomo-yamls-general')).toBeVisible();
    await expect(page.getByTestId('plaza-browse-only-mihomo-yamls-general')).toBeVisible();
    await expect(page.getByTestId('plaza-preview-btn-mihomo-yamls-general')).toHaveCount(0);
    await expect(page.getByTestId('plaza-select-btn-mihomo-yamls-general')).toHaveCount(0);

    await page.getByTestId('catalog-browser-tab-converter').click();

    // Preview importable entry
    await page.getByTestId('plaza-preview-btn-acl4ssr-online-mini').click();
    await expect(page.getByTestId('plaza-preview-panel')).toBeVisible();
    await expect(page.getByTestId('plaza-preview-group-count')).toHaveText('4');
    await expect(page.getByTestId('plaza-preview-ruleset-count')).toHaveText('8');
    expect(previewCalls).toBe(1);

    // Select entry -> enters wizard Step 2 (bind) -> back-to-plaza flow
    await page.getByTestId('plaza-select-btn-acl4ssr-online-mini').click();
    await expect(page.getByTestId('community-wizard-step-bind')).toBeVisible();
    await expect(page.getByTestId('community-wizard-selected-starter')).toHaveAttribute(
      'data-catalog-id',
      'acl4ssr-online-mini',
    );
    await page.getByTestId('community-wizard-back-to-start-btn').click();
    await expect(page.getByTestId('catalog-browser-converter-grid')).toBeVisible();

    // Re-select -> proceed to Step 3 -> create template & publication -> verify delivery link -> open template editor
    await page.getByTestId('plaza-select-btn-acl4ssr-online-mini').click();
    await page.getByTestId('community-wizard-bind-next-btn').click();
    await expect(page.getByTestId('community-wizard-step-confirm')).toBeVisible();
    await page.getByTestId('community-wizard-create-btn').click();
    await expect(page.getByTestId('community-wizard-created-banner')).toHaveAttribute(
      'data-template-id',
      'tpl-community-mock',
    );
    await expect(page.getByTestId('community-wizard-created-banner')).toHaveAttribute(
      'data-publication-id',
      'pub-community-mock',
    );
    await expect(page.getByTestId('wizard-done-url-mihomo')).toHaveText(
      `${E2E_ORIGIN}/t/plaza-tok/cw-acl4ssr-plaza/mihomo.yaml`,
    );
    await page.getByTestId('community-wizard-open-template-link').click();
    await expect(page).toHaveURL(/\/admin\/templates\/tpl-community-mock/);
    expect(createCalls).toBe(1);
    expect(externalFetchDetected).toBe(false);
  });

  test('switching to official starter hides community plaza from visible body text and allows returning clearly', async ({
    page,
  }) => {
    await signInAdmin(page);

    await page.route('**/api/community-templates**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: MOCK_CATALOG_ITEMS, total: MOCK_CATALOG_ITEMS.length }),
      });
    });

    await page.goto('/admin/templates/new');
    await expect(page.getByTestId('community-plaza')).toBeVisible();
    await expect(page.getByTestId('official-starter-panel')).toHaveCount(0);

    // Switch to official minimal starter -> plaza is hidden and excluded from body.innerText
    await page.getByTestId('official-starter-toggle').click();
    await expect(page.getByTestId('official-starter-panel')).toBeVisible();
    await expect(page.getByTestId('wizard-step-1')).toBeVisible();
    await expect(page.getByTestId('community-plaza')).toBeHidden();

    const visibleText = await page.evaluate(() => document.body.innerText);
    expect(visibleText).not.toContain('ACL4SSR Online Mini');
    expect(visibleText).not.toContain('MIHOMO_YAMLS');

    // Return to Community Plaza clearly
    await page.getByTestId('official-starter-back-btn').click();
    await expect(page.getByTestId('community-plaza')).toBeVisible();
    await expect(page.getByTestId('official-starter-panel')).toHaveCount(0);
  });
});
