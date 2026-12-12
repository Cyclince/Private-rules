import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const BASELINE_DIR = join(process.cwd(), '.baseline', 'b4-w1b');
const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

async function expectNoHorizontalOverflow(page: Page, stageLabel: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `[${stageLabel}] horizontal overflow`).toBeLessThanOrEqual(0);
}

/**
 * B4-W1b: the picker now shows each software's own App Store / repository artwork.
 * Rows without official artwork keep the letter badge; icons are static files from `public/`,
 * so they must be lazy, decorative and loaded as real images (not inline data URIs).
 */
test.describe('B4-W1b software picker: real icons with badge fallback', () => {
  test.describe.configure({ mode: 'serial' });

  test('renders lazy 64/128 artwork, falls back to the letter badge, and never scrolls sideways at 390px', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await mkdir(BASELINE_DIR, { recursive: true });
    await signInAdmin(page);
    await page.goto('/admin/templates/new');
    const starterToggle = page.getByTestId('official-starter-toggle');
    await expect(starterToggle).toBeVisible();
    await starterToggle.click();
    await expect(page.getByTestId('app-picker').filter({ visible: true })).toBeVisible();

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByTestId('app-picker-platform-mac').filter({ visible: true }).click();

    // Artwork rows: a real <img> with both variants, lazy and decorative.
    // The wizard's selected chips reuse AppIcon, so scope every lookup to the option card.
    const vergeIcon = page
      .getByTestId('app-option-clash-verge-rev')
      .filter({ visible: true })
      .getByTestId('app-icon-img-clash-verge-rev');
    await expect(vergeIcon).toBeVisible();
    await expect(vergeIcon).toHaveAttribute('src', '/app-icons/clash-verge-rev-128.png');
    await expect(vergeIcon).toHaveAttribute(
      'srcset',
      '/app-icons/clash-verge-rev-64.png 64w, /app-icons/clash-verge-rev-128.png 128w',
    );
    await expect(vergeIcon).toHaveAttribute('loading', 'lazy');
    await expect(vergeIcon).toHaveAttribute('decoding', 'async');
    await expect(vergeIcon).toHaveAttribute('width', '44');
    await expect(vergeIcon).toHaveAttribute('height', '44');
    // Decorative: the card already prints the software name next to the badge.
    await expect(vergeIcon).toHaveAttribute('alt', '');
    // Static files stay out of the JS bundle: never an inline data URI.
    expect(await vergeIcon.getAttribute('src')).not.toMatch(/^data:/);

    // The file is actually served and decoded, not just referenced.
    await expect
      .poll(
        () =>
          vergeIcon.evaluate(
            (element) => (element as HTMLImageElement).complete && (element as HTMLImageElement).naturalWidth > 0,
          ),
        { message: 'clash-verge-rev icon must decode' },
      )
      .toBe(true);

    // App Store artwork is registered for the Apple-family rows too.
    await page.getByTestId('app-picker-platform-iphone').filter({ visible: true }).click();
    await expect(
      page.getByTestId('app-option-shadowrocket').filter({ visible: true }).getByTestId('app-icon-img-shadowrocket'),
    ).toHaveAttribute('src', '/app-icons/shadowrocket-128.png');

    // No official artwork: the letter badge stays, with no <img> at all.
    await page.getByTestId('app-picker-platform-mac').filter({ visible: true }).click();
    const sparkleCard = page.getByTestId('app-option-sparkle').filter({ visible: true });
    await expect(sparkleCard.getByTestId('app-icon-fallback-sparkle')).toBeVisible();
    await expect(sparkleCard.getByTestId('app-icon-img-sparkle')).toHaveCount(0);
    await expect(sparkleCard.getByTestId('app-icon-fallback-sparkle')).toHaveText('S');

    const pickerList = page.getByTestId('app-picker-list').filter({ visible: true });
    const iconCount = await pickerList.locator('[data-testid^="app-icon-img-"]').count();
    const fallbackCount = await pickerList.locator('[data-testid^="app-icon-fallback-"]').count();
    expect(iconCount).toBeGreaterThan(5);
    expect(fallbackCount).toBeGreaterThanOrEqual(1);

    await expectNoHorizontalOverflow(page, 'device-1280');
    await page.screenshot({ path: join(BASELINE_DIR, 'device-desktop-icons.png'), fullPage: true });

    // 390px: the icon set must not introduce horizontal scrolling.
    await page.setViewportSize({ width: 390, height: 844 });
    await expectNoHorizontalOverflow(page, 'device-390');
    await page.screenshot({ path: join(BASELINE_DIR, 'device-mobile-icons.png'), fullPage: true });

    // Grouped view renders the same artwork per family.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByTestId('app-picker-view-family').filter({ visible: true }).click();
    await expect(
      page.getByTestId('app-option-openclash').filter({ visible: true }).getByTestId('app-icon-img-openclash'),
    ).toBeVisible();
    await expect(
      page.getByTestId('app-option-flclash').filter({ visible: true }).getByTestId('app-icon-img-flclash'),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page, 'family-1280');
    await page.screenshot({ path: join(BASELINE_DIR, 'family-desktop-icons.png'), fullPage: true });
  });

  test('states the trademark disclaimer on the About tab', async ({ page }) => {
    await mkdir(BASELINE_DIR, { recursive: true });
    await signInAdmin(page);
    await page.goto('/admin/settings?tab=about');
    const notice = page.getByTestId('about-app-icons-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('图标');
    await expect(notice).toContainText('版权');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: join(BASELINE_DIR, 'settings-about-icons-notice.png'), fullPage: true });
  });
});
