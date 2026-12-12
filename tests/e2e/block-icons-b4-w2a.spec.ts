import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const SHOT_DIR = join('.baseline', 'b4-w2a');
const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

/**
 * Deterministic icon packs for the whole spec: no network, no dependency on whether the machine
 * can reach GitHub. The pack indexes are the repository's own offline slices
 * (`tests/fixtures/icon-packs/*.json`, real payload shape and real entry names); the client
 * pipeline (index → region/keyword match → cache proxy → image) is the real one.
 */
const PACK_BASE = 'https://raw.githubusercontent.com/Koolson/Qure/master/IconSet/Color';
const OPENAI_ICON = `${PACK_BASE}/OpenAI.png`;
const YOUTUBE_ICON = `${PACK_BASE}/YouTube.png`;
const HONG_KONG_ICON = `${PACK_BASE}/Hong_Kong.png`;

type SamplePack = { icons: Array<{ name: string; url: string }> };

function readSamplePack(file: string): SamplePack {
  return JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/icon-packs', file), 'utf8')) as SamplePack;
}

const QURE_SAMPLE = readSamplePack('qure-sample.json');
const LIGE_SAMPLE = readSamplePack('lige-sample.json');

/**
 * The offline Qure slice omits two entries the real `QureColor-All.json` ships (the 12 built-in
 * region pools include NL, and the policy-group cards use OpenAI), so the stub adds just those.
 */
const QURE_EXTRAS = [
  { name: 'Netherlands', url: `${PACK_BASE}/Netherlands.png` },
  { name: 'OpenAI', url: OPENAI_ICON },
];

const BUILTIN_REGION_POOL_IDS = ['hk', 'tw', 'jp', 'sg', 'us', 'kr', 'gb', 'de', 'fr', 'nl', 'ca', 'au'] as const;

/** 1×1 transparent PNG: decodes fine, so `data-icon-state="image"` is meaningful. */
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

async function signIn(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

async function stubIconPacks(page: Page, options: { brokenImages?: boolean } = {}) {
  await page.route(
    (url) => url.pathname === '/api/icon-packs/content',
    (route) => {
      const requested = new URL(route.request().url()).searchParams.get('url') ?? '';
      const pack = requested.includes('lige') ? LIGE_SAMPLE : { icons: [...QURE_SAMPLE.icons, ...QURE_EXTRAS] };
      return route.fulfill({
        json: {
          icons: pack.icons,
          count: pack.icons.length,
          status: 'ok',
          updatedAt: '2026-11-29T00:00:00.000Z',
        },
      });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/icon-packs/image',
    (route) =>
      options.brokenImages ? route.abort() : route.fulfill({ status: 200, contentType: 'image/png', body: PNG_BYTES }),
  );
  if (options.brokenImages) {
    // No icon file leaves the machine either: every image attempt fails, like an offline client.
    await page.route(
      (url) => url.hostname === 'raw.githubusercontent.com',
      (route) => route.abort(),
    );
  }
}

async function expectNoHorizontalOverflow(page: Page, stage: string) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    `[${stage}] page must not scroll sideways`,
  ).toBeLessThanOrEqual(0);
}

/** Every block icon tile must be an `<img>` or the neutral placeholder — never text/emoji. */
async function expectIconTile(tile: ReturnType<Page['locator']>) {
  await expect(tile).toBeVisible();
  const state = await tile.evaluate((element) => {
    const img = element.querySelector('img');
    const placeholder = element.querySelector('[data-testid="block-icon-placeholder"]');
    return {
      text: (element.textContent ?? '').trim(),
      hasImg: Boolean(img),
      hasPlaceholder: Boolean(placeholder),
      iconState: element.getAttribute('data-icon-state'),
      iconSource: element.getAttribute('data-icon-source'),
    };
  });
  expect(state.text, 'icon slot must not fall back to a letter or an emoji').toBe('');
  expect(state.hasImg || state.hasPlaceholder, 'icon slot must be an image or the neutral placeholder').toBe(true);
  expect(['image', 'placeholder']).toContain(state.iconState);
  expect(['user', 'match', 'placeholder']).toContain(state.iconSource);
  return state;
}

async function createPoolViaApi(page: Page, name: string): Promise<{ id: string }> {
  const res = await page.request.post('/api/pools', {
    headers: JSON_HEADERS,
    data: { name, kind: 'trait', type: 'select', sources: 'all' },
  });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { pool: { id: string } }).pool;
}

async function createRulesetViaApi(page: Page, name: string): Promise<{ id: string }> {
  const res = await page.request.post('/api/rulesets', {
    headers: JSON_HEADERS,
    data: { name, tokenLinksEnabled: true, publicLinksEnabled: false },
  });
  expect(res.status()).toBe(201);
  const payload = (await res.json()) as { data: { categories: Array<{ id: string; name: string }> } };
  return payload.data.categories.find((category) => category.name === name)!;
}

async function deleteViaApi(page: Page, path: string) {
  await page.request.delete(path, { headers: JSON_HEADERS }).catch(() => undefined);
}

test.describe('B4-W2a block icons: icon packs instead of letters and emoji', () => {
  test.beforeAll(async () => {
    await mkdir(SHOT_DIR, { recursive: true });
  });

  test('rule sets, policy groups and node pools only show pack images or neutral placeholders', async ({ page }) => {
    test.setTimeout(90_000);
    await signIn(page);
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await stubIconPacks(page);

    const pool = await createPoolViaApi(page, 'W2a Hong Kong 图标池');
    const ruleset = await createRulesetViaApi(page, 'W2a YouTube rules');
    try {
      // Rule list: the created rule set matches `YouTube` in the stub pack.
      await page.goto('/admin/rules');
      const rulesetTile = page.getByTestId(`ruleset-row-${ruleset.id}`).getByTestId('block-icon').first();
      const rulesetState = await expectIconTile(rulesetTile);
      expect(rulesetState.iconState).toBe('image');
      expect(rulesetState.iconSource).toBe('match');
      await expect(rulesetTile.getByTestId('block-icon-img')).toHaveAttribute('src', /\/api\/icon-packs\/image\?url=/);
      await page.screenshot({ path: join(SHOT_DIR, 'rules-list-icons.png'), fullPage: true });

      // Policy groups: every card tile is an image or the neutral placeholder.
      await page.goto('/admin/templates/groups');
      await expect(page.getByTestId('cards-page')).toBeVisible();
      const groupTiles = page.locator('[data-testid^="card-item-"] [data-testid="block-icon"]');
      expect(await groupTiles.count()).toBeGreaterThan(0);
      for (let index = 0; index < (await groupTiles.count()); index += 1) {
        await expectIconTile(groupTiles.nth(index));
      }
      // A built-in group's stored icon keyword resolves to the pack entry (`openai` → OpenAI).
      const openaiTile = page.getByTestId('card-item-openai').getByTestId('block-icon').first();
      await expect(openaiTile).toHaveAttribute('data-icon-kind', 'group');
      await expect(openaiTile).toHaveAttribute('data-icon-url', OPENAI_ICON);
      await page.screenshot({ path: join(SHOT_DIR, 'groups-list-icons.png'), fullPage: true });

      // Node pools: the built-in HK pool resolves `Hong_Kong` from its name/region.
      await page.goto('/admin/templates/pools');
      await expect(page.getByTestId('pools-page')).toBeVisible();
      const hkTile = page.getByTestId('pool-card-builtin:hk').getByTestId('block-icon').first();
      const hkState = await expectIconTile(hkTile);
      expect(hkState.iconSource).toBe('match');
      await expect(hkTile).toHaveAttribute('data-icon-url', HONG_KONG_ICON);
      const poolTiles = page.locator('[data-testid^="pool-card-"] [data-testid="block-icon"]');
      for (let index = 0; index < (await poolTiles.count()); index += 1) {
        await expectIconTile(poolTiles.nth(index));
      }

      // Every built-in region pool resolves from its region code, so the list never mixes one
      // flag next to eleven grey placeholders (review follow-up on this very screenshot).
      for (const code of BUILTIN_REGION_POOL_IDS) {
        const regionTile = page.getByTestId(`pool-card-builtin:${code}`).getByTestId('block-icon').first();
        await expect(regionTile, `region pool ${code.toUpperCase()} needs a pack icon`).toHaveAttribute(
          'data-icon-state',
          'image',
        );
        await expect(regionTile).toHaveAttribute('data-icon-source', 'match');
        await expect(regionTile).toHaveAttribute('data-icon-kind', 'pool');
      }
      await page.screenshot({ path: join(SHOT_DIR, 'pools-list-icons.png'), fullPage: true });

      // Publish center rule-set cards use the same tile.
      await page.goto('/admin/subscriptions');
      await expect(page.getByTestId('subscriptions-page')).toBeVisible();
      const publishTile = page.locator('[data-publish-kind="ruleset"] [data-testid="block-icon"]').first();
      await expectIconTile(publishTile);
      await page.screenshot({ path: join(SHOT_DIR, 'publish-center-icons.png'), fullPage: true });
    } finally {
      await deleteViaApi(page, `/api/pools/${pool.id}`);
      await deleteViaApi(page, `/api/rulesets/${ruleset.id}`);
    }
  });

  test('the icon picker writes a chosen pack icon and the list picks it up', async ({ page }) => {
    test.setTimeout(90_000);
    await signIn(page);
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await stubIconPacks(page);

    const pool = await createPoolViaApi(page, 'W2a Hong Kong 选择器');
    try {
      await page.goto(`/admin/templates/pools/${pool.id}`);
      await expect(page.getByTestId('pool-detail-page')).toBeVisible();
      await expect(page.getByTestId('pool-icon-picker')).toBeVisible();
      await expect(page.getByTestId('pool-icon-picker-hint')).toContainText('自动匹配');

      await page.getByTestId('pool-icon-picker-toggle').click();
      await page.getByTestId('pool-icon-picker-search').fill('OpenAI');
      const option = page.getByTestId('pool-icon-picker-option-0');
      await expect(option).toHaveAttribute('data-icon-name', 'OpenAI');
      await option.click();

      const preview = page.getByTestId('pool-icon-picker-preview');
      await expect(preview).toHaveAttribute('data-icon-source', 'user');
      await expect(preview).toHaveAttribute('data-icon-url', OPENAI_ICON);
      await expect(preview.getByTestId('pool-icon-picker-preview-img')).toHaveAttribute(
        'src',
        /\/api\/icon-packs\/image\?url=/,
      );
      await expect(page.getByTestId('pool-icon-picker-hint')).toContainText('已指定图标');
      await page.screenshot({ path: join(SHOT_DIR, 'pool-icon-picker.png'), fullPage: true });

      await page.getByTestId('pool-save-btn').click();
      await expect(page.getByTestId('pool-save-btn')).toBeDisabled();

      // The list card shows the chosen icon, and the API stored it.
      await page.goto('/admin/templates/pools');
      const tile = page.getByTestId(`pool-card-${pool.id}`).getByTestId('block-icon').first();
      await expect(tile).toHaveAttribute('data-icon-source', 'user');
      await expect(tile).toHaveAttribute('data-icon-url', OPENAI_ICON);

      const listRes = await page.request.get('/api/pools');
      expect(listRes.status()).toBe(200);
      const payload = (await listRes.json()) as { pools: Array<{ id: string; icon?: string }> };
      expect(payload.pools.find((item) => item.id === pool.id)?.icon).toBe(OPENAI_ICON);
      await page.screenshot({ path: join(SHOT_DIR, 'pools-list-chosen-icon.png'), fullPage: true });
    } finally {
      await deleteViaApi(page, `/api/pools/${pool.id}`);
    }
  });

  test('an unreachable icon falls back to the neutral placeholder', async ({ page }) => {
    test.setTimeout(90_000);
    await signIn(page);
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await stubIconPacks(page, { brokenImages: true });

    const pool = await createPoolViaApi(page, 'W2a YouTube 故障池');
    try {
      await page.goto('/admin/templates/pools');
      const tile = page.getByTestId(`pool-card-${pool.id}`).getByTestId('block-icon').first();
      // The name matches the pack, so an image is attempted first…
      await expect(tile).toHaveAttribute('data-icon-source', 'match');
      await expect(tile).toHaveAttribute('data-icon-url', YOUTUBE_ICON);
      await tile.scrollIntoViewIfNeeded();
      // …and after both the proxy and the source address fail, the placeholder takes over.
      await expect(tile.locator('[data-testid="block-icon-placeholder"]')).toBeVisible();
      await expect(tile).toHaveAttribute('data-icon-state', 'placeholder');
      const state = await expectIconTile(tile);
      expect(state.hasPlaceholder).toBe(true);
      await page.screenshot({ path: join(SHOT_DIR, 'icon-failure-placeholder.png'), fullPage: true });
    } finally {
      await deleteViaApi(page, `/api/pools/${pool.id}`);
    }
  });

  test('phone width keeps the lists and the icon picker inside the viewport', async ({ page }) => {
    test.setTimeout(90_000);
    await signIn(page);
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    await stubIconPacks(page);

    const pool = await createPoolViaApi(page, 'W2a Hong Kong 手机');
    const ruleset = await createRulesetViaApi(page, 'W2a YouTube mobile');
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/admin/templates/pools');
      await expect(page.getByTestId('pools-page')).toBeVisible();
      await expectNoHorizontalOverflow(page, 'pools list');
      await page.screenshot({ path: join(SHOT_DIR, 'pools-list-mobile.png'), fullPage: true });

      await page.goto('/admin/rules');
      await expect(page.getByTestId(`ruleset-row-${ruleset.id}`).getByTestId('block-icon')).toBeVisible();
      await expectNoHorizontalOverflow(page, 'rules list');

      await page.goto(`/admin/templates/pools/${pool.id}`);
      await expect(page.getByTestId('pool-icon-picker')).toBeVisible();
      await expectNoHorizontalOverflow(page, 'pool detail');
      await page.getByTestId('pool-icon-picker-toggle').click();
      await expect(page.getByTestId('pool-icon-picker-options')).toBeVisible();
      await expectNoHorizontalOverflow(page, 'icon picker open');
      await page.screenshot({ path: join(SHOT_DIR, 'pool-icon-picker-mobile.png'), fullPage: true });
    } finally {
      await deleteViaApi(page, `/api/pools/${pool.id}`);
      await deleteViaApi(page, `/api/rulesets/${ruleset.id}`);
    }
  });
});
