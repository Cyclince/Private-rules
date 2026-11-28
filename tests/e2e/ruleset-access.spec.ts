import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };
const BASELINE_DIR = join(process.cwd(), '.baseline', 'b4-w5b');

type RulesetFlags = { publicLinksEnabled: boolean; tokenLinksEnabled: boolean };

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

async function createRuleset(page: Page, name: string, flags: RulesetFlags) {
  const res = await page.request.post('/api/rulesets', { data: { name, ...flags }, headers: JSON_HEADERS });
  expect(res.status()).toBe(201);
  const payload = (await res.json()) as { data: { categories: Array<{ id: string; name: string; slug: string }> } };
  const created = payload.data.categories.find((item) => item.name === name);
  expect(created).toBeTruthy();
  return created!;
}

async function deleteRuleset(page: Page, id: string) {
  await page.request.delete(`/api/rulesets/${id}`, { headers: JSON_HEADERS });
}

test.describe('B4-W5b ruleset access markers (1.0.x flat list)', () => {
  test('desktop keeps the chosen sort order with small markers, greyed blocked titles, and screenshot', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await mkdir(BASELINE_DIR, { recursive: true });
    await signInAdmin(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    const stamp = Date.now().toString(36);
    const createdIds: string[] = [];
    try {
      // Names sort Blocked < Private < Public, the opposite of an access-grouped order.
      const publicSet = await createRuleset(page, `AccessC-Public-${stamp}`, {
        publicLinksEnabled: true,
        tokenLinksEnabled: false,
      });
      const privateSet = await createRuleset(page, `AccessB-Private-${stamp}`, {
        publicLinksEnabled: false,
        tokenLinksEnabled: true,
      });
      const blockedSet = await createRuleset(page, `AccessA-Blocked-${stamp}`, {
        publicLinksEnabled: false,
        tokenLinksEnabled: false,
      });
      createdIds.push(publicSet.id, privateSet.id, blockedSet.id);

      await page.goto('/admin/rules');
      await expect(page.getByTestId('rules-page')).toBeVisible();
      // The access-category layout is gone: no filters, sections, search box, or quick-switch menu.
      await expect(page.getByTestId('ruleset-access-filters')).toHaveCount(0);
      await expect(page.locator('[data-testid^="ruleset-access-section-"]')).toHaveCount(0);
      await expect(page.getByTestId('ruleset-access-search')).toHaveCount(0);
      await expect(page.getByTestId(`ruleset-access-switch-${blockedSet.id}`)).toHaveCount(0);

      // One list, in the sort order the user picked.
      const sortButton = page.getByTestId('rules-sort-alpha');
      await sortButton.click();
      if ((await sortButton.getAttribute('aria-pressed')) !== 'true') await sortButton.click();
      const ours = new Set([publicSet.id, privateSet.id, blockedSet.id]);
      const readOrder = async () =>
        (
          await page
            .getByTestId('rulesets-list')
            .locator('[data-testid^="ruleset-row-"]')
            .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid')!.replace('ruleset-row-', '')))
        ).filter((id) => ours.has(id));
      const order = await readOrder();
      const ascending = [blockedSet.id, privateSet.id, publicSet.id];
      expect([ascending, [...ascending].reverse()]).toContainEqual(order);

      // Small markers, as in 1.0.x.
      await expect(page.getByTestId(`ruleset-access-badge-${publicSet.id}`)).toContainText('公开');
      await expect(page.getByTestId(`ruleset-access-badge-${privateSet.id}`)).toContainText('私密');
      await expect(page.getByTestId(`ruleset-access-badge-${blockedSet.id}`)).toContainText('禁止访问');

      // Blocked: greyed title and a disabled copy button; others keep the normal title colour.
      await expect(page.getByTestId(`ruleset-title-${blockedSet.id}`)).toHaveClass(/text-text-muted/);
      await expect(page.getByTestId(`ruleset-title-${publicSet.id}`)).not.toHaveClass(/text-text-muted/);
      await expect(page.getByTestId(`ruleset-title-${privateSet.id}`)).not.toHaveClass(/text-text-muted/);
      await expect(page.getByTestId(`ruleset-copy-link-${blockedSet.id}`)).toBeDisabled();
      await expect(page.getByTestId(`ruleset-copy-link-${publicSet.id}`)).toBeEnabled();

      await page.waitForTimeout(600);
      await page.screenshot({ path: join(BASELINE_DIR, 'rules-desktop.png'), fullPage: true });
    } finally {
      for (const id of createdIds) await deleteRuleset(page, id);
    }
  });

  test('mobile shows the same single list without horizontal overflow, and screenshots', async ({ page }) => {
    test.setTimeout(90_000);
    await mkdir(BASELINE_DIR, { recursive: true });
    await signInAdmin(page);
    await page.setViewportSize({ width: 390, height: 844 });

    const stamp = Date.now().toString(36);
    const createdIds: string[] = [];
    try {
      const publicSet = await createRuleset(page, `AccessMobilePublic-${stamp}`, {
        publicLinksEnabled: true,
        tokenLinksEnabled: false,
      });
      const blockedSet = await createRuleset(page, `AccessMobileBlocked-${stamp}`, {
        publicLinksEnabled: false,
        tokenLinksEnabled: false,
      });
      createdIds.push(publicSet.id, blockedSet.id);

      await page.goto('/admin/rules');
      await expect(page.getByTestId('rulesets-list')).toBeVisible();
      await expect(page.locator('[data-testid^="ruleset-access-section-"]')).toHaveCount(0);
      await expect(page.getByTestId(`ruleset-access-badge-${publicSet.id}`)).toBeVisible();
      await expect(page.getByTestId(`ruleset-title-${blockedSet.id}`)).toHaveClass(/text-text-muted/);

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(1);

      await page.waitForTimeout(600);
      await page.screenshot({ path: join(BASELINE_DIR, 'rules-mobile.png'), fullPage: true });
    } finally {
      for (const id of createdIds) await deleteRuleset(page, id);
    }
  });
});
