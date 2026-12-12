import { mkdir } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const SHOT_DIR = '.baseline/b4-w3a';
const headers = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

type ClientLinkFixture = {
  id: string;
  name: string;
  icon: string;
  description: string;
  fileName: string;
  publicUrl: string;
  tokenUrl: string;
  recommendedUrl: string;
  supported: boolean;
};

function clientLink(id: string, url: string, name = id): ClientLinkFixture {
  return {
    id,
    name,
    icon: id.slice(0, 2).toUpperCase(),
    description: '',
    fileName: `${id}.yaml`,
    publicUrl: url,
    tokenUrl: url,
    recommendedUrl: url,
    supported: true,
  };
}

const SUMMARY_FIXTURE = {
  data: {
    categories: [
      {
        id: 'rules-a',
        name: '日常分流',
        slug: 'daily',
        rules: [],
        ruleCount: 12,
        domainRuleCount: 6,
        ipRuleCount: 4,
        otherRuleCount: 2,
        enabled: true,
        updatedAt: '2026-11-28T10:00:00Z',
        sources: [
          {
            id: 'src-ok',
            categoryId: 'rules-a',
            name: '正常来源',
            url: 'https://example.test/a.yaml',
            enabled: true,
            lastStatus: 'success',
            lastSyncedAt: '2026-11-28T09:00:00Z',
          },
        ],
      },
      {
        id: 'rules-b',
        name: '流媒体',
        slug: 'videos',
        rules: [],
        ruleCount: 5,
        domainRuleCount: 5,
        ipRuleCount: 0,
        otherRuleCount: 0,
        enabled: true,
        updatedAt: '2026-11-27T10:00:00Z',
        sources: [],
      },
    ],
    settings: {},
    lastSyncedAt: '2026-11-28T09:30:00Z',
  },
  links: {
    'rules-a': [clientLink('mihomo', 'https://example.test/sub/daily-mihomo.yaml', 'Mihomo')],
    'rules-b': [clientLink('general', 'https://example.test/sub/videos.list', 'General')],
  },
};

const TEMPLATES_FIXTURE = {
  templates: [
    {
      id: 'tpl-a',
      slug: 'home',
      name: '家庭配置',
      description: '',
      baseKind: 'blank',
      baseBody: {
        slots: [{ id: 'slot-main', name: '主机场' }],
        cards: [],
        groupMode: 'select',
        complexity: 'advanced',
        modules: [{ cardId: 'sniffer' }, { cardId: 'dns-leak-guard' }],
        final: { type: 'policy', value: 'DIRECT' },
        output: { dnsMode: 'fake-ip', ipv6: false, bypassPrivate: true },
        dns: {},
      },
      overlay: [],
      currentVersion: 1,
      createdAt: '2026-11-20T00:00:00Z',
      updatedAt: '2026-11-28T08:00:00Z',
    },
  ],
  starters: [],
  total: 1,
  hasMore: false,
  nextCursor: null,
};

const PUBLICATIONS_FIXTURE = {
  publications: [
    {
      id: 'pub-a',
      slug: 'home-a',
      templateId: 'tpl-a',
      templateName: '家庭配置',
      templateSlug: 'home',
      currentVersion: 1,
      effectiveVersion: 1,
      clients: ['mihomo', 'sing-box'],
      access: 'token',
      output: { dnsMode: 'fake-ip', ipv6: false, bypassPrivate: true },
      experimentalFullConfig: false,
      pinnedVersion: null,
      pinnedSnapshotId: null,
      updatedAt: '2026-11-28T11:00:00Z',
      bindings: [
        {
          publicationId: 'pub-a',
          slotId: 'slot-main',
          maskedUrl: 'https://airport.example.test/****',
          bound: true,
          needsRebind: false,
          lastFetchedAt: '2026-11-28T09:00:00Z',
          lastStatus: 'error',
          lastNodeCount: 42,
        },
      ],
      links: [
        {
          client: 'mihomo',
          label: 'mihomo',
          fileName: 'mihomo.yaml',
          supported: true,
          url: 'https://example.test/t/token/home-a/mihomo.yaml',
        },
        { client: 'sing-box', label: 'sing-box', fileName: 'singbox.json', supported: true, url: null },
      ],
      slots: [{ id: 'slot-main', name: '主机场' }],
      sessionSecretConfigured: true,
    },
  ],
  total: 1,
  hasMore: false,
  nextCursor: null,
  sessionSecretConfigured: true,
  ruleTokenConfigured: true,
};

const SIMPLE_VIEW_FIXTURE = {
  template: {
    id: 'tpl-a',
    slug: 'home',
    name: '家庭配置',
    description: '',
    currentVersion: 1,
    baseKind: 'blank',
    complexity: 'advanced',
    updatedAt: '2026-11-28T08:00:00Z',
    createdAt: '2026-11-20T00:00:00Z',
    createdByWizard: false,
  },
  routing: {},
  nodes: {
    hasMainSlot: true,
    bound: true,
    needsRebind: false,
    boundPublicationCount: 1,
    totalPublicationCount: 1,
    nodeCount: 30,
    regions: [
      { code: 'HK', name: '香港', emoji: '🇭🇰', count: 20 },
      { code: 'JP', name: '日本', emoji: '🇯🇵', count: 10 },
    ],
    groupMode: 'select',
    combineMode: 'merge',
    hasExtraSlots: false,
    subscriptions: [],
    nodeNames: [],
  },
  outputs: [],
  ruleTokenConfigured: true,
};

async function signIn(page: Page) {
  const response = await page.request.post('/api/auth/login', {
    headers,
    data: { password: 'e2e-password' },
  });
  expect(response.status()).toBe(200);
}

async function mockOverviewData(page: Page) {
  await page.route('**/api/rulesets?summary=1', (route) => route.fulfill({ json: SUMMARY_FIXTURE }));
  await page.route('**/api/templates?*', (route) => route.fulfill({ json: TEMPLATES_FIXTURE }));
  await page.route('**/api/publications?*', (route) => route.fulfill({ json: PUBLICATIONS_FIXTURE }));
  await page.route('**/api/templates/tpl-a/simple', (route) => route.fulfill({ json: SIMPLE_VIEW_FIXTURE }));
}

async function mockEmptyOverview(page: Page) {
  await page.route('**/api/rulesets?summary=1', (route) =>
    route.fulfill({
      json: { data: { categories: [], settings: {}, lastSyncedAt: undefined }, links: {} },
    }),
  );
  await page.route('**/api/templates?*', (route) =>
    route.fulfill({ json: { templates: [], starters: [], total: 0, hasMore: false, nextCursor: null } }),
  );
  await page.route('**/api/publications?*', (route) =>
    route.fulfill({
      json: { publications: [], total: 0, hasMore: false, nextCursor: null, ruleTokenConfigured: true },
    }),
  );
}

async function gridColumns(page: Page): Promise<number> {
  return page
    .getByTestId('overview-grid')
    .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean).length);
}

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBeLessThanOrEqual(0);
}

test.describe('B4-W3a overview card grid', () => {
  test.beforeAll(async () => {
    await mkdir(SHOT_DIR, { recursive: true });
  });

  test('desktop 3 columns: every card shows fixed expected numbers, links navigate, screenshot saved', async ({
    page,
  }) => {
    await signIn(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockOverviewData(page);
    await page.goto('/admin');

    const grid = page.getByTestId('overview-grid');
    await expect(grid).toBeVisible();
    await expect(page.getByTestId('overview-card-my-links')).toBeVisible();
    await expect(page.getByTestId('overview-card-airports')).toBeVisible();
    await expect(page.getByTestId('overview-card-nodes')).toBeVisible();
    await expect(page.getByTestId('dashboard-rules-panel')).toBeVisible();
    await expect(page.getByTestId('dashboard-templates-panel')).toBeVisible();
    await expect(page.getByTestId('overview-card-issues')).toBeVisible();
    await expect(page.getByTestId('overview-card-quick-start')).toHaveCount(0);
    expect(await gridColumns(page)).toBe(3);

    // Rule scale: aggregate totals and the domain / IP / other breakdown.
    await expect(page.getByTestId('stat-rulesets-count')).toHaveText('2');
    await expect(page.getByTestId('stat-rules-count')).toHaveText('17');
    await expect(page.getByTestId('stat-sources-count')).toHaveText('1');
    await expect(page.getByTestId('overview-rules-row-rules-a')).toContainText('12 · 1 个来源');
    await expect(page.getByTestId('overview-rules-kind-rules-a')).toHaveText('域名 6 · IP 4 · 其他 2');
    await expect(page.getByTestId('overview-rules-kind-rules-b')).toHaveText('域名 5 · IP 0 · 其他 0');

    // My links: one publication plus two rule-set links, newest first.
    await expect(page.getByTestId('overview-my-links').locator('li')).toHaveCount(3);
    await expect(page.getByTestId('overview-my-links')).toContainText('家庭配置');
    await expect(page.getByTestId('overview-my-links')).toContainText('日常分流');
    await expect(page.getByTestId('overview-my-links')).toContainText('流媒体');

    // Airport health: node count and last sync state from the existing binding row.
    const airportRow = page.getByTestId('overview-airport-row-pub-a-slot-main');
    await expect(airportRow).toContainText('42 个节点');
    await expect(airportRow).toContainText('同步失败');
    await expect(page.getByTestId('overview-airport-sync-pub-a-slot-main')).toBeEnabled();

    // Node distribution: SVG bars with adjacent numbers.
    await expect(page.getByTestId('overview-bar-region-HK')).toContainText('香港');
    await expect(page.getByTestId('overview-bar-region-HK')).toContainText('20 个节点');
    await expect(page.getByTestId('overview-bar-region-JP')).toContainText('10 个节点');
    await expect(page.getByTestId('overview-node-total')).toHaveText('30 个节点');

    // Old templates still show their modules and output clients without a tier badge.
    await expect(page.getByTestId('dashboard-template-count')).toHaveText('1');
    await expect(page.getByTestId('dashboard-output-count')).toHaveText('2');
    await expect(page.getByTestId('overview-template-row-tpl-a')).not.toContainText('进阶');
    await expect(page.getByTestId('overview-template-row-tpl-a')).toContainText('2 个模块');
    await expect(page.getByTestId('overview-template-row-tpl-a').getByTestId('app-icon-clash-verge-rev')).toBeVisible();
    await expect(page.getByTestId('overview-template-row-tpl-a').getByTestId('app-icon-sing-box')).toBeVisible();

    // Needs attention: the failed airport sync is the only provable problem here.
    await expect(page.getByTestId('dashboard-recent-errors')).toHaveJSProperty('open', true);
    await expect(page.getByTestId('overview-issue-airport-0')).toContainText('机场订阅同步失败');
    await expect(page.getByTestId('overview-issue-airport-0')).toContainText('家庭配置 · 主机场');

    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: `${SHOT_DIR}/desktop.png`, fullPage: true });

    // Clicking a rule-set row opens that rule set.
    await page.getByTestId('overview-rules-row-rules-a').click();
    await expect(page).toHaveURL(/\/admin\/rules\/rules-a$/);

    // Clicking a region jumps to the template Nodes tab.
    await page.goto('/admin');
    await expect(page.getByTestId('overview-bar-region-HK')).toBeVisible();
    await page.getByTestId('overview-bar-region-HK').click();
    await expect(page).toHaveURL(/\/admin\/templates\/tpl-a\?.*tab=nodes/);
  });

  test('mobile 390px: single column without horizontal scrolling, screenshot saved', async ({ page }) => {
    await signIn(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 390, height: 844 });
    await mockOverviewData(page);
    await page.goto('/admin');

    await expect(page.getByTestId('overview-grid')).toBeVisible();
    await expect(page.getByTestId('overview-card-my-links')).toBeVisible();
    expect(await gridColumns(page)).toBe(1);
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: `${SHOT_DIR}/mobile.png`, fullPage: true });

    // Tablet width keeps the middle two-column step of the 3 / 2 / 1 grid.
    await page.setViewportSize({ width: 900, height: 900 });
    expect(await gridColumns(page)).toBe(2);
    await expectNoHorizontalOverflow(page);
  });

  test('empty library: quick start guide appears and jumps to the wizard', async ({ page }) => {
    await signIn(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockEmptyOverview(page);
    await page.goto('/admin');

    const quickStart = page.getByTestId('overview-card-quick-start');
    await expect(quickStart).toBeVisible();
    await expect(quickStart).toContainText('添加机场订阅');
    await expect(quickStart).toContainText('选应用');
    await expect(quickStart).toContainText('拿到链接');
    await expect(page.getByTestId('overview-quickstart-step-1')).toBeVisible();
    await expect(page.getByTestId('overview-quickstart-step-2')).toBeVisible();
    await expect(page.getByTestId('overview-quickstart-step-3')).toBeVisible();
    await expect(page.getByTestId('overview-my-links-empty')).toBeVisible();
    await expect(page.getByTestId('overview-airports-empty')).toBeVisible();
    await expect(page.getByTestId('dashboard-templates-empty')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: `${SHOT_DIR}/empty.png`, fullPage: true });

    await page.getByTestId('overview-quickstart-step-1').click();
    await expect(page).toHaveURL(/\/admin\/templates\/new$/);
  });
});
