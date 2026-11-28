import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { rulesetAccessState, type RulesetAccessState } from '../../src/shared/ruleset-access';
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

async function expectedCounts(page: Page) {
  const res = await page.request.get('/api/rulesets?summary=1', { headers: JSON_HEADERS });
  expect(res.status()).toBe(200);
  const payload = (await res.json()) as {
    data: { categories: Array<{ publicLinksEnabled: boolean; tokenLinksEnabled: boolean }> };
  };
  const counts: Record<'all' | RulesetAccessState, number> = { all: 0, public: 0, private: 0, blocked: 0 };
  for (const category of payload.data.categories) {
    counts.all += 1;
    counts[rulesetAccessState(category)] += 1;
  }
  return counts;
}

test.describe('B4-W5b ruleset three-state access', () => {
  test('desktop filters, quick switch, disabled copy, and screenshot', async ({ page }) => {
    test.setTimeout(90_000);
    await mkdir(BASELINE_DIR, { recursive: true });
    await signInAdmin(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    const stamp = Date.now().toString(36);
    const createdIds: string[] = [];
    try {
      const publicSet = await createRuleset(page, `AccessPublic-${stamp}`, {
        publicLinksEnabled: true,
        tokenLinksEnabled: false,
      });
      const privateSet = await createRuleset(page, `AccessPrivate-${stamp}`, {
        publicLinksEnabled: false,
        tokenLinksEnabled: true,
      });
      const blockedSet = await createRuleset(page, `AccessBlocked-${stamp}`, {
        publicLinksEnabled: false,
        tokenLinksEnabled: false,
      });
      createdIds.push(publicSet.id, privateSet.id, blockedSet.id);

      const counts = await expectedCounts(page);
      await page.goto('/admin/rules');
      await expect(page.getByTestId('rules-page')).toBeVisible();
      await expect(page.getByTestId('ruleset-access-filters')).toBeVisible();

      for (const key of ['all', 'public', 'private', 'blocked'] as const) {
        await expect(page.getByTestId(`ruleset-access-count-${key}`)).toHaveText(String(counts[key]));
      }

      // Status badges and the disabled copy button on blocked cards.
      await expect(page.getByTestId(`ruleset-access-badge-${publicSet.id}`)).toContainText('公开');
      await expect(page.getByTestId(`ruleset-access-badge-${privateSet.id}`)).toContainText('私密');
      await expect(page.getByTestId(`ruleset-access-badge-${blockedSet.id}`)).toContainText('禁止访问');
      await expect(page.getByTestId(`ruleset-copy-link-${blockedSet.id}`)).toBeDisabled();
      await expect(page.getByTestId(`ruleset-access-section-public`)).toBeVisible();

      // Quick switch blocked -> public, badge follows.
      await page.getByTestId(`ruleset-access-switch-${blockedSet.id}`).click();
      const publicSwitch = page.waitForResponse(
        (response) =>
          response.url().endsWith(`/api/rulesets/${blockedSet.id}`) && response.request().method() === 'PATCH',
      );
      await page.getByTestId(`ruleset-access-option-public-${blockedSet.id}`).click();
      expect((await publicSwitch).status()).toBe(200);
      await expect(page.getByTestId(`ruleset-access-badge-${blockedSet.id}`)).toContainText('公开');
      await expect(page.getByTestId(`ruleset-copy-link-${blockedSet.id}`)).toBeEnabled();

      // Filter tabs narrow the sections. The only blocked rule was just made
      // public, so blocking now shows the empty-filter message.
      await page.getByTestId('ruleset-access-filter-blocked').click();
      await expect(page.getByTestId('ruleset-access-empty')).toBeVisible();
      await expect(page.getByTestId('ruleset-access-section-public')).toHaveCount(0);
      await page.getByTestId('ruleset-access-filter-private').click();
      await expect(page.getByTestId('ruleset-access-section-private')).toBeVisible();
      await expect(page.getByTestId('ruleset-access-section-public')).toHaveCount(0);
      await expect(page.getByTestId('ruleset-access-filter-all')).toBeVisible();
      await page.getByTestId('ruleset-access-filter-all').click();

      // Let card stagger animations settle so the baseline shows every card.
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(BASELINE_DIR, 'rules-desktop.png'), fullPage: true });
    } finally {
      for (const id of createdIds) await deleteRuleset(page, id);
    }
  });

  test('mobile uses the segmented control to show one section at a time, and screenshots', async ({ page }) => {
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
      const privateSet = await createRuleset(page, `AccessMobilePrivate-${stamp}`, {
        publicLinksEnabled: false,
        tokenLinksEnabled: true,
      });
      const blockedSet = await createRuleset(page, `AccessMobileBlocked-${stamp}`, {
        publicLinksEnabled: false,
        tokenLinksEnabled: false,
      });
      createdIds.push(publicSet.id, privateSet.id, blockedSet.id);

      await page.goto('/admin/rules');
      await expect(page.getByTestId('ruleset-access-filters')).toBeVisible();
      await expect(page.getByTestId('ruleset-access-section-public')).toBeVisible();
      await expect(page.getByTestId('ruleset-access-section-private')).toBeVisible();
      await expect(page.getByTestId('ruleset-access-section-blocked')).toBeVisible();

      await page.getByTestId('ruleset-access-filter-private').click();
      await expect(page.getByTestId('ruleset-access-section-private')).toBeVisible();
      await expect(page.getByTestId('ruleset-access-section-public')).toHaveCount(0);
      await expect(page.getByTestId('ruleset-access-section-blocked')).toHaveCount(0);

      await page.getByTestId('ruleset-access-filter-blocked').click();
      await expect(page.getByTestId('ruleset-access-section-blocked')).toBeVisible();
      await expect(page.getByTestId('ruleset-access-section-private')).toHaveCount(0);

      // "全部" intentionally shows the three sections in order on phones.
      await page.getByTestId('ruleset-access-filter-all').click();
      await expect(page.getByTestId('ruleset-access-section-public')).toBeVisible();
      await expect(page.getByTestId('ruleset-access-section-private')).toBeVisible();
      await expect(page.getByTestId('ruleset-access-section-blocked')).toBeVisible();

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(1);

      await page.waitForTimeout(600);
      await page.screenshot({ path: join(BASELINE_DIR, 'rules-mobile.png'), fullPage: true });
    } finally {
      for (const id of createdIds) await deleteRuleset(page, id);
    }
  });
});
