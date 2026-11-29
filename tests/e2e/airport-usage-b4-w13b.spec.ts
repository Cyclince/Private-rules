import { mkdir } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { parseSubscriptionUserInfo } from '../../src/domain/nodes/subscription-usage';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const SHOT_DIR = '.baseline/b4-w13b';
const headers = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

const GiB = 1024 ** 3;
// The fixture header mirrors what an airport returns; the card data below is derived
// from this same header via the real parser, not hand-written numbers.
const EXPIRE_SECONDS = Math.floor((Date.now() + 5 * 24 * 60 * 60 * 1000) / 1000);
const MOCK_SUBSCRIPTION_USERINFO = `upload=${10 * GiB}; download=${72 * GiB}; total=${100 * GiB}; expire=${EXPIRE_SECONDS}`;
const MOCK_USAGE = parseSubscriptionUserInfo(MOCK_SUBSCRIPTION_USERINFO);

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
        modules: [],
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
      clients: ['mihomo'],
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
          lastStatus: 'ok',
          lastNodeCount: 30,
          usage: { ...MOCK_USAGE, observedAt: '2026-11-28T09:00:00Z' },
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
    lastFetchedAt: '2026-11-28T09:00:00Z',
    regions: [{ code: 'HK', name: '香港', emoji: '🇭🇰', count: 30 }],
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

async function mockOverview(page: Page) {
  await page.route('**/api/rulesets?summary=1', (route) =>
    route.fulfill({ json: { data: { categories: [], settings: {}, lastSyncedAt: undefined }, links: {} } }),
  );
  await page.route('**/api/templates?*', (route) => route.fulfill({ json: TEMPLATES_FIXTURE }));
  await page.route('**/api/publications?*', (route) => route.fulfill({ json: PUBLICATIONS_FIXTURE }));
  await page.route('**/api/templates/tpl-a/simple', (route) => route.fulfill({ json: SIMPLE_VIEW_FIXTURE }));
}

test.describe('B4-W13b airport subscription traffic & expiry', () => {
  test.beforeAll(async () => {
    expect(MOCK_USAGE).not.toBeNull();
    await mkdir(SHOT_DIR, { recursive: true });
  });

  test('overview card shows the usage bar and expiry derived from the mocked subscription header', async ({ page }) => {
    await signIn(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockOverview(page);
    await page.goto('/admin');

    const card = page.getByTestId('overview-card-airports');
    await expect(card).toBeVisible();
    const row = page.getByTestId('overview-airport-row-pub-a-slot-main');
    await expect(row).toContainText('主机场');

    const usageBlock = page.getByTestId('overview-airport-usage-pub-a-slot-main');
    await expect(usageBlock).toBeVisible();
    await expect(usageBlock).toContainText('流量 82 GB / 100 GB（82%）');

    const bar = page.getByTestId('overview-airport-usage-bar-pub-a-slot-main');
    await expect(bar).toHaveAttribute('role', 'progressbar');
    await expect(bar).toHaveAttribute('aria-valuenow', '82');

    const expiry = page.getByTestId('overview-airport-expiry-pub-a-slot-main');
    await expect(expiry).toContainText('到期');
    await expect(expiry).toContainText('剩 5 天');

    await page.screenshot({ path: `${SHOT_DIR}/overview-desktop.png`, fullPage: true });
  });

  test('mobile 390px keeps the usage bar and expiry readable without horizontal scrolling', async ({ page }) => {
    await signIn(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 390, height: 844 });
    await mockOverview(page);
    await page.goto('/admin');

    await expect(page.getByTestId('overview-airport-usage-pub-a-slot-main')).toBeVisible();
    await expect(page.getByTestId('overview-airport-usage-bar-pub-a-slot-main')).toHaveAttribute('aria-valuenow', '82');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(0);

    await page.screenshot({ path: `${SHOT_DIR}/overview-mobile.png`, fullPage: true });
  });
});
