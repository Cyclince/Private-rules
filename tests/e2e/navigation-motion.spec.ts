import { expect, test, type Locator } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

function parseDurationMs(raw: string): number {
  const value = raw.trim();
  if (value.endsWith('ms')) return Number.parseFloat(value.slice(0, -2)) || 0;
  if (value.endsWith('s')) return (Number.parseFloat(value.slice(0, -1)) || 0) * 1000;
  return 0;
}

async function expectFirstFrameVisible(locator: Locator) {
  await expect(locator).toBeVisible();
  const opacity = await locator.evaluate((el) => Number.parseFloat(getComputedStyle(el).opacity));
  expect(opacity).toBeGreaterThanOrEqual(0.9);
}

test.describe('B3 navigation motion responsiveness & first-frame visibility', () => {
  test('route and tab switches are visible on first frame, stagger delays are capped, and rapid consecutive navigation settles on the final target', async ({
    page,
    request,
  }) => {
    const loginRes = await request.post('/api/auth/login', {
      data: { password: 'e2e-password' },
      headers: JSON_HEADERS,
    });
    expect(loginRes.status()).toBe(200);

    const name = `NavMotion-${Date.now().toString(36)}`;
    const createRes = await request.post('/api/rulesets', {
      data: { name, tokenLinksEnabled: true, publicLinksEnabled: false },
      headers: JSON_HEADERS,
    });
    expect(createRes.status()).toBe(201);
    const createdBody = (await createRes.json()) as { data: { categories: Array<{ id: string; name: string }> } };
    const ruleset = createdBody.data.categories.find((item) => item.name === name)!;

    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/admin/login');
      await page.getByTestId('login-password-input').fill('e2e-password');
      await page.getByTestId('login-submit').click();
      await expect(page).toHaveURL(/\/admin\/?$/);

      const sidebar = page.getByTestId('desktop-sidebar');
      const pageWrapper = page.locator('[data-testid="app-main"] > .motion-page');

      // 1. Section -> Rules list: first frame visible, stagger delay capped
      await sidebar.getByRole('link', { name: '规则' }).click();
      await expect(page).toHaveURL(/\/admin\/rules$/);
      await expectFirstFrameVisible(pageWrapper);

      const staggerRow = page.getByTestId(`ruleset-row-${ruleset.id}`);
      await expectFirstFrameVisible(staggerRow);
      const staggerDelay = parseDurationMs(await staggerRow.evaluate((el) => getComputedStyle(el).animationDelay));
      expect(staggerDelay).toBeLessThanOrEqual(60);

      // 2. Detail forward navigation: first frame visible and interactive without VT overlay blocking
      await staggerRow.getByTestId(`ruleset-item-${ruleset.id}`).click();
      await expect(page).toHaveURL(new RegExp(`/admin/rules/${ruleset.id}$`));
      await expectFirstFrameVisible(pageWrapper);
      await expectFirstFrameVisible(page.getByTestId('rule-detail-title'));

      // 3. Rapid consecutive sidebar clicks: last target wins and is immediately interactive
      await sidebar.getByRole('link', { name: '发布' }).click();
      await sidebar.getByRole('link', { name: '规则' }).click();
      await sidebar.getByRole('link', { name: '设置' }).click();

      await expect(page).toHaveURL(/\/admin\/settings$/);
      await expectFirstFrameVisible(page.getByTestId('settings-page'));

      // Tab switch is immediately visible and keyboard-operable
      const aboutTab = page.getByTestId('settings-tab-about');
      await aboutTab.focus();
      await expect(aboutTab).toBeFocused();
      await aboutTab.click();
      await expectFirstFrameVisible(page.locator('.motion-tab-panel'));
    } finally {
      await request.delete(`/api/rulesets/${ruleset.id}`, { headers: JSON_HEADERS });
    }
  });
});
