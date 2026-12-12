import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const BASELINE_DIR = join(process.cwd(), '.baseline', 'b4-w1a');
const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

const FORBIDDEN_PLAIN_REGEXES = [/内核/, /格式/, /语法/, /YAML/, /LIST/, /JSON/] as const;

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

async function expectPlainCopy(page: Page) {
  const text = (await page.getByTestId('app-picker').filter({ visible: true }).innerText()).replace(/\s+/g, ' ');
  for (const regex of FORBIDDEN_PLAIN_REGEXES) {
    expect(text, `picker copy must not match ${regex}`).not.toMatch(regex);
  }
}

/**
 * B4-W1a: the catalog now has five kernel families, richer cards and two views.
 * The picker itself is the shared component used by the wizard and the subscription pages.
 */
test.describe('B4-W1a software picker: device and software-type views', () => {
  test.describe.configure({ mode: 'serial' });

  test('shows family badges per card, groups by family, and never scrolls sideways at 390px', async ({ page }) => {
    test.setTimeout(60_000);
    await mkdir(BASELINE_DIR, { recursive: true });
    await signInAdmin(page);
    await page.goto('/admin/templates/new');
    const starterToggle = page.getByTestId('official-starter-toggle');
    await expect(starterToggle).toBeVisible();
    await starterToggle.click();
    await expect(page.getByTestId('app-picker').filter({ visible: true })).toBeVisible();

    // Device view is the default.
    await expect(page.getByTestId('app-picker-view-device').filter({ visible: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('app-picker-view-family').filter({ visible: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByTestId('app-picker-platform-mac').filter({ visible: true }).click();
    const verge = page.getByTestId('app-option-clash-verge-rev').filter({ visible: true });
    await expect(verge).toBeVisible();
    await expect(page.getByTestId('app-family-clash-verge-rev').filter({ visible: true })).toHaveText('Clash 系列');
    await expect(page.getByTestId('app-license-clash-verge-rev').filter({ visible: true })).toHaveText('开源');

    // Official link: real anchor, opens in a new tab, no referrer.
    const official = page.getByTestId('app-official-clash-verge-rev').filter({ visible: true });
    await expect(official).toHaveAttribute('href', 'https://github.com/clash-verge-rev/clash-verge-rev');
    await expect(official).toHaveAttribute('target', '_blank');
    await expect(official).toHaveAttribute('rel', 'noopener noreferrer');
    // Rows without a verified official URL stay link-free instead of inventing one.
    await page.getByTestId('app-picker-platform-android').filter({ visible: true }).click();
    await expect(page.getByTestId('app-option-surfboard').filter({ visible: true })).toBeVisible();
    await expect(page.getByTestId('app-official-surfboard').filter({ visible: true })).toHaveCount(0);

    await page.getByTestId('app-picker-platform-mac').filter({ visible: true }).click();
    await expectNoHorizontalOverflow(page, 'device-1280');
    await expectPlainCopy(page);
    await page.screenshot({ path: join(BASELINE_DIR, 'device-desktop.png'), fullPage: true });

    // 390px mobile: no horizontal scrolling in the device view.
    await page.setViewportSize({ width: 390, height: 844 });
    await expectNoHorizontalOverflow(page, 'device-390');
    await page.screenshot({ path: join(BASELINE_DIR, 'device-mobile.png'), fullPage: true });

    // Software-type view: platform tabs disappear, five family groups appear.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByTestId('app-picker-view-family').filter({ visible: true }).click();
    await expect(page.getByTestId('app-picker-view-family').filter({ visible: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('app-picker-view-device').filter({ visible: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(page.getByTestId('app-picker-platform-mac').filter({ visible: true })).toHaveCount(0);
    for (const family of ['mihomo', 'clash-compatible', 'singbox', 'apple', 'surge-compatible']) {
      await expect(page.getByTestId(`app-picker-family-${family}`).filter({ visible: true })).toBeVisible();
    }
    // Rows from every platform are listed, and Stash/Surfboard sit in their new families.
    await expect(page.getByTestId('app-option-clash-verge-rev').filter({ visible: true })).toBeVisible();
    await expect(page.getByTestId('app-option-openclash').filter({ visible: true })).toBeVisible();
    await expect(page.getByTestId('app-option-nikki').filter({ visible: true })).toBeVisible();
    await expect(page.getByTestId('app-picker-family-clash-compatible').filter({ visible: true })).toContainText(
      'Stash',
    );
    await expect(page.getByTestId('app-picker-family-surge-compatible').filter({ visible: true })).toContainText(
      'Surfboard',
    );
    await expect(page.getByTestId('app-option-hiddify').filter({ visible: true })).toHaveCount(0);
    await expectNoHorizontalOverflow(page, 'family-1280');
    await expectPlainCopy(page);
    await page.screenshot({ path: join(BASELINE_DIR, 'family-desktop.png'), fullPage: true });

    // 390px mobile: the grouped view must stay inside the viewport too.
    await page.setViewportSize({ width: 390, height: 844 });
    await expectNoHorizontalOverflow(page, 'family-390');
    await page.screenshot({ path: join(BASELINE_DIR, 'family-mobile.png'), fullPage: true });

    // Switching back restores the platform tabs.
    await page.getByTestId('app-picker-view-device').filter({ visible: true }).click();
    await expect(page.getByTestId('app-picker-platform-mac').filter({ visible: true })).toBeVisible();
    await expectNoHorizontalOverflow(page, 'device-390-return');
  });
});
