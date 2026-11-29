import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { pullObjectIdForRulesetSlug } from '../../src/domain/stats/pull-identity';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const SHOT_DIR = join(process.cwd(), '.baseline', 'b4-w3b');
const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

async function signIn(page: Page) {
  const response = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(response.status()).toBe(200);
}

async function waitForCount(page: Page, slugLower: string, expected: number) {
  await expect
    .poll(
      async () => {
        const response = await page.request.get('/api/stats/pulls?days=7');
        if (!response.ok()) return -1;
        const payload = (await response.json()) as {
          lastPull: Array<{ type: string; id: string; windowCount: number }>;
        };
        return payload.lastPull.find((item) => item.type === 'ruleset' && item.id === slugLower)?.windowCount ?? 0;
      },
      { timeout: 15_000, intervals: [200, 400, 800] },
    )
    .toBe(expected);
}

test.describe('B4-W3b pull activity: real pulls show up in the overview and the publish center', () => {
  test('counts three pulls (including one 304) and shows the same numbers on both pages', async ({ page }) => {
    test.setTimeout(120_000);
    await mkdir(SHOT_DIR, { recursive: true });
    await signIn(page);

    const suffix = Date.now().toString(36);
    const name = `W3B-Pull-${suffix}`;
    const created = await page.request.post('/api/rulesets', {
      data: { name, tokenLinksEnabled: false, publicLinksEnabled: true },
      headers: JSON_HEADERS,
    });
    expect(created.status()).toBe(201);
    const createdPayload = (await created.json()) as {
      data: { categories: Array<{ id: string; name: string; slug: string }> };
    };
    const ruleset = createdPayload.data.categories.find((item) => item.name === name)!;
    expect(ruleset).toBeTruthy();
    const added = await page.request.post(`/api/rulesets/${ruleset.id}/rules`, {
      data: { value: `w3b-${suffix}.example.test`, type: 'DOMAIN-SUFFIX' },
      headers: JSON_HEADERS,
    });
    expect(added.status()).toBe(201);

    const link = `${E2E_ORIGIN}/rules/${encodeURIComponent(ruleset.slug)}.list`;
    const first = await page.request.get(link, { headers: { 'user-agent': 'clash-verge/v2.5.1' } });
    expect(first.status()).toBe(200);
    expect(await first.text()).toContain(`w3b-${suffix}.example.test`);
    const etag = first.headers()['etag'];
    expect(etag).toBeTruthy();

    // Second pull is a normal 200, third is a 304; both still count as pulls.
    expect((await page.request.get(link, { headers: { 'user-agent': 'clash-verge/v2.5.1' } })).status()).toBe(200);
    const notModified = await page.request.get(link, {
      headers: { 'user-agent': 'Surge/5.8.0', 'if-none-match': etag! },
    });
    expect(notModified.status()).toBe(304);

    const slugLower = pullObjectIdForRulesetSlug(ruleset.slug);
    await waitForCount(page, slugLower, 3);

    await page.addInitScript(() => {
      localStorage.setItem('private-rules-locale', 'zh-CN');
      localStorage.removeItem('private-rules-selected-app');
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/admin');

    // Overview 「拉取动态」: the card, its line chart and the exact counter for this link.
    const card = page.getByTestId('overview-card-pulls');
    await expect(card).toBeVisible();
    await expect(card).toContainText('拉取动态');
    await expect(page.getByTestId('overview-pulls-chart')).toBeVisible();
    const row = page.getByTestId(`overview-pull-row-ruleset-${slugLower}`);
    await expect(row).toBeVisible();
    await expect(row).toContainText(name);
    await expect(row).toContainText('3 次');
    await page.screenshot({ path: join(SHOT_DIR, 'overview-desktop.png'), fullPage: true });

    // Publish center: 「最后拉取：x 分钟前（Surge）」 plus the same 7-day count.
    await page.goto('/admin/subscriptions');
    const entry = page.getByTestId(`subscription-card-${ruleset.id}`);
    await expect(entry).toBeVisible();
    const lastPull = page.getByTestId(`subscription-last-pull-${ruleset.id}`);
    await expect(lastPull).toBeVisible();
    await expect(lastPull).toContainText('最后拉取');
    await expect(lastPull).toContainText('Surge');
    await expect(lastPull).toContainText('3 次');
    await page.screenshot({ path: join(SHOT_DIR, 'publish-center-last-pull.png'), fullPage: true });

    // 390px keeps the card readable without horizontal scrolling.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/admin');
    await expect(page.getByTestId('overview-card-pulls')).toBeVisible();
    await expect(page.getByTestId(`overview-pull-row-ruleset-${slugLower}`)).toContainText('3 次');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(0);
    await page.screenshot({ path: join(SHOT_DIR, 'overview-mobile.png'), fullPage: true });
  });
});
