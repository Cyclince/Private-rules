import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

/**
 * B4-POLISH1: four small front-end fixes.
 *  1. a private geo-source address must not reveal the SSRF wording,
 *  2. 「节点分布」 labels its snapshot time and offers a refresh when it differs from the
 *     latest subscription fetch (both numbers stay visible — nothing is faked),
 *  3. the structure diagram opens full screen, zooms and closes with Esc,
 *  4. unused node pools are summarized and can be filtered from the list.
 */

const SHOT_DIR = join(process.cwd(), '.baseline', 'b4-polish1');
const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

async function signIn(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

async function resetGeoSettings(page: Page) {
  const res = await page.request.patch('/api/settings', {
    data: {
      geoDataSource: 'metacubex',
      geoGeositeUrl: '',
      geoGeoipUrl: '',
      geoMmdbUrl: '',
      geoAsnUrl: '',
      geoMihomoMrsBase: '',
      geoSingboxSrsBase: '',
      geoAutoUpdate: false,
      geoUpdateIntervalHours: 24,
    },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

test.beforeAll(async () => {
  await mkdir(SHOT_DIR, { recursive: true });
});

test('geo source check: a private address gets a plain-language reason without "SSRF"', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  await resetGeoSettings(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  try {
    await page.goto('/admin/settings');
    await page.getByTestId('settings-geo-mmdb').fill('http://127.0.0.1/Country.mmdb');
    await page.getByTestId('settings-save-btn').click();

    const checks = page.getByTestId('settings-geo-checks');
    await expect(checks).toBeVisible();
    await expect(checks).toContainText('这个地址指向本机或内网，出于安全不会去访问');
    await expect(checks).not.toContainText('SSRF');
    await expect(checks).not.toContainText('安全策略');
    await page.screenshot({ path: join(SHOT_DIR, 'geo-private-address.png'), fullPage: true });
  } finally {
    await resetGeoSettings(page);
  }
});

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
          lastFetchedAt: '2026-11-28T09:00:00',
          lastStatus: 'ok',
          lastNodeCount: 42,
        },
      ],
      links: [],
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
    // Local time without a zone: the card formats it as MM-DD HH:mm, so 09:00 stays 09:00.
    lastFetchedAt: '2026-11-28T09:00:00',
    regions: [
      { code: 'HK', name: '香港', emoji: '🇭🇰', count: 20 },
      { code: 'JP', name: '日本', emoji: '🇯🇵', count: 10 },
    ],
    lastStatus: 'ok',
    groupMode: 'select',
    combineMode: 'merge',
    hasExtraSlots: false,
    subscriptions: [],
    nodeNames: [],
  },
  outputs: [],
  ruleTokenConfigured: true,
};

async function mockOverview(page: Page) {
  await page.route('**/api/rulesets?summary=1', (route) =>
    route.fulfill({ json: { data: { categories: [], settings: {}, lastSyncedAt: undefined }, links: {} } }),
  );
  await page.route('**/api/templates?*', (route) => route.fulfill({ json: TEMPLATES_FIXTURE }));
  await page.route('**/api/publications?*', (route) => route.fulfill({ json: PUBLICATIONS_FIXTURE }));
  await page.route('**/api/templates/tpl-a/simple', (route) => route.fulfill({ json: SIMPLE_VIEW_FIXTURE }));
  await page.route('**/api/publications/pub-a/slots/slot-main/fetch-names', (route) =>
    route.fulfill({ json: { count: 30 } }),
  );
}

test('node distribution: snapshot time is labelled and a different subscription count is not faked away', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signIn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockOverview(page);
  await page.goto('/admin');

  const card = page.getByTestId('overview-card-nodes');
  await expect(card).toBeVisible();
  await expect(page.getByTestId('overview-node-total')).toHaveText('30 个节点');
  await expect(page.getByTestId('overview-node-snapshot')).toHaveText('快照时间：11-28 09:00');
  // Both numbers stay visible: the airport fetch says 42, the snapshot says 30.
  await expect(page.getByTestId('overview-node-mismatch')).toHaveText('机场订阅最近抓到 42 个节点，这里的快照是 30 个');

  const refresh = page.getByTestId('overview-node-refresh');
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect(page.getByTestId('toast-viewport')).toContainText('已重新读取节点快照');
  await expect(page.getByTestId('overview-node-snapshot')).toHaveText('快照时间：11-28 09:00');
  await expect(page.getByTestId('overview-node-total')).toHaveText('30 个节点');
  await page.screenshot({ path: join(SHOT_DIR, 'overview-node-snapshot.png'), fullPage: true });
});

const SAMPLE_MIHOMO = `mixed-port: 7890
proxies:
  - name: 日本 01
    type: ss
    server: 1.2.3.4
    port: 443
proxy-providers:
  main:
    type: http
    url: https://example.com/subscription
    interval: 3600
proxy-groups:
  - name: 香港
    type: url-test
    use:
      - main
    filter: "(?i)香港"
  - name: 主选择
    type: select
    proxies:
      - 香港
      - DIRECT
rules:
  - DOMAIN-SUFFIX,example.com,主选择
  - MATCH,主选择
`;

async function setEditorText(page: Page, text: string) {
  const content = page.getByTestId('pro-editor-source').locator('.cm-content');
  await content.waitFor();
  await content.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText(text);
  await expect.poll(async () => (await content.innerText()).includes(text.split('\n')[0])).toBe(true);
}

test('structure diagram: full screen, zoom buttons/keyboard and Esc to exit', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/admin/templates/pro');
  await expect(page.getByTestId('template-pro-page')).toBeVisible();
  await setEditorText(page, SAMPLE_MIHOMO);

  await page.getByTestId('pro-result-tab-diagram').click();
  await expect(page.getByTestId('pro-structure')).toBeVisible();
  await page.getByTestId('pro-structure-fullscreen-open').click();

  const fullscreen = page.getByTestId('pro-structure-fullscreen');
  await expect(fullscreen).toBeVisible();
  const box = await fullscreen.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(1200);

  // Zoom buttons: 100% → 115% → 100%, then fit the whole four-layer width.
  await expect(page.getByTestId('pro-structure-zoom-value')).toHaveText('100%');
  await page.getByTestId('pro-structure-zoom-in').click();
  await expect(page.getByTestId('pro-structure-zoom-value')).toHaveText('115%');
  await page.getByTestId('pro-structure-zoom-out').click();
  await expect(page.getByTestId('pro-structure-zoom-value')).toHaveText('100%');
  await page.getByTestId('pro-structure-zoom-fit').click();
  await expect(page.getByTestId('pro-structure-zoom-value')).not.toHaveText('100%');

  // Fit width must keep every column fully visible: the rightmost node's bounding box and the
  // collapse toggle drawn just outside it both stay inside the canvas viewport.
  const canvas = page.getByTestId('pro-structure-tree');
  const canvasBox = await canvas.boundingBox();
  expect(canvasBox).not.toBeNull();
  const nodeRightEdge = await page
    .locator('[data-testid="pro-structure-fullscreen"] [data-testid="pro-structure-node"]')
    .evaluateAll((nodes) => Math.max(...nodes.map((node) => node.getBoundingClientRect().right)));
  const toggleRightEdge = await page
    .locator('[data-testid="pro-structure-fullscreen"] [data-testid="pro-structure-toggle"]')
    .evaluateAll((toggles) => Math.max(...toggles.map((toggle) => toggle.getBoundingClientRect().right)));
  expect(nodeRightEdge).toBeLessThanOrEqual(canvasBox!.x + canvasBox!.width);
  expect(toggleRightEdge).toBeLessThanOrEqual(canvasBox!.x + canvasBox!.width);
  await page.screenshot({ path: join(SHOT_DIR, 'structure-fullscreen.png') });

  // The same controls work from the keyboard.
  await page.keyboard.press('=');
  await expect(page.getByTestId('pro-structure-zoom-value')).not.toHaveText('100%');

  // Esc leaves full screen without closing the editor.
  await page.keyboard.press('Escape');
  await expect(fullscreen).toBeHidden();
  await expect(page.getByTestId('pro-structure')).toBeVisible();

  // The explicit close button works too.
  await page.getByTestId('pro-structure-fullscreen-open').click();
  await expect(fullscreen).toBeVisible();
  await page.getByTestId('pro-structure-fullscreen-close').click();
  await expect(fullscreen).toBeHidden();
});

const POOLS_FIXTURE = {
  pools: [
    {
      id: 'builtin:hk',
      poolId: 'builtin:hk',
      slug: 'hk',
      name: '香港节点',
      region: 'HK',
      sources: 'all',
      kind: 'region',
      type: 'url-test',
      hidden: false,
      origin: 'builtin',
      edited: false,
      usedBy: [],
    },
    {
      id: 'pool-used',
      poolId: 'pool-used',
      slug: 'used',
      name: '在用的池',
      sources: 'all',
      kind: 'trait',
      type: 'select',
      hidden: false,
      origin: 'user',
      edited: false,
      usedBy: [{ id: 'tpl-a', name: '家庭配置' }],
    },
    {
      id: 'pool-unused-a',
      poolId: 'pool-unused-a',
      slug: 'unused-a',
      name: '没人用的池 A',
      sources: 'all',
      kind: 'trait',
      type: 'select',
      hidden: false,
      origin: 'user',
      edited: false,
      usedBy: [],
    },
    {
      id: 'pool-unused-b',
      poolId: 'pool-unused-b',
      slug: 'unused-b',
      name: '没人用的池 B',
      sources: 'all',
      kind: 'trait',
      type: 'select',
      hidden: false,
      origin: 'user',
      edited: false,
      usedBy: [],
    },
  ],
};

test('node pools: unused pools are summarized at the top and the summary filters the list', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route('**/api/pools', (route) => route.fulfill({ json: POOLS_FIXTURE }));
  await page.goto('/admin/templates/pools');

  await expect(page.getByTestId('pools-page')).toBeVisible();
  await expect(page.getByTestId(`pool-usage-pool-unused-a`)).toHaveText('暂时没有模板使用');
  const summary = page.getByTestId('pools-unused-summary');
  await expect(summary).toContainText('有 2 个节点池没有被任何模板使用');

  await page.getByTestId('pools-unused-filter').click();
  await expect(page.getByTestId('pools-unused-filter')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('pool-card-pool-unused-a')).toBeVisible();
  await expect(page.getByTestId('pool-card-pool-unused-b')).toBeVisible();
  await expect(page.getByTestId('pool-card-pool-used')).toHaveCount(0);
  await expect(page.getByTestId('pool-card-builtin:hk')).toBeHidden();
  await expect(page.getByTestId('pools-unused-show-all')).toBeVisible();
  await page.screenshot({ path: join(SHOT_DIR, 'pools-unused-filtered.png'), fullPage: true });

  // "显示全部" restores the normal two-section list.
  await page.getByTestId('pools-unused-show-all').click();
  await expect(page.getByTestId('pool-card-pool-used')).toBeVisible();
  await expect(page.getByTestId('pool-card-builtin:hk')).toBeVisible();
  await expect(page.getByTestId('pools-unused-filter')).toHaveAttribute('aria-pressed', 'false');
});
