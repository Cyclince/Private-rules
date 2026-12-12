import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, test, type Page } from '@playwright/test';
import { E2E_DATABASE_PATH, E2E_ORIGIN } from '../helpers/e2e-env';

const SHOT_DIR = join(process.cwd(), '.baseline', 'b4-w8');
const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

async function deleteAllTemplates(page: Page) {
  const pubsRes = await page.request.get('/api/publications');
  if (pubsRes.ok()) {
    const pubs = (await pubsRes.json()) as { publications: Array<{ id: string }> };
    for (const pub of pubs.publications) {
      await page.request.delete(`/api/publications/${pub.id}`, { headers: JSON_HEADERS }).catch(() => {});
    }
  }
  const res = await page.request.get('/api/templates');
  if (!res.ok()) return;
  const data = (await res.json()) as { templates: Array<{ id: string }> };
  for (const template of data.templates) {
    await page.request.delete(`/api/templates/${template.id}`, { headers: JSON_HEADERS }).catch(() => {});
  }
}

/** Simulates a fresh install: no stored choice (the row is simply absent, like a new database). */
function clearExperienceMode() {
  const db = new Database(E2E_DATABASE_PATH);
  try {
    db.prepare("DELETE FROM settings WHERE key = 'experienceMode'").run();
  } finally {
    db.close();
  }
}

async function saveExperienceMode(page: Page, mode: 'beginner' | 'expert') {
  const res = await page.request.patch('/api/settings', { data: { experienceMode: mode }, headers: JSON_HEADERS });
  expect(res.status()).toBe(200);
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${label} horizontal overflow`).toBeLessThanOrEqual(0);
}

test.describe('B4-W8 / K3 onboarding removal & experienceMode compatibility', () => {
  test.describe.configure({ mode: 'serial' });

  test('stays on dashboard for fresh install, renders /admin/welcome with app flows & workbench entry, and preserves experienceMode compatibility', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await mkdir(SHOT_DIR, { recursive: true });
    await signInAdmin(page);
    await deleteAllTemplates(page);
    clearExperienceMode();

    // ------------------------------------------------------------------
    // 1. Fresh install: /admin stays on dashboard (no forced /admin/welcome)
    // ------------------------------------------------------------------
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/admin\/?$/);
    await expect(page.getByTestId('dashboard-page')).toBeVisible();
    await expect(page.getByTestId('welcome-page')).toHaveCount(0);

    // Mobile width: no horizontal scrolling
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByTestId('dashboard-page')).toBeVisible();
    await expectNoHorizontalOverflow(page, 'dashboard-mobile');
    await page.setViewportSize({ width: 1280, height: 800 });

    // ------------------------------------------------------------------
    // 2. /admin/welcome renders welcome directory, HomeProxy/QX app handoff, and workbench entry
    // ------------------------------------------------------------------
    await page.getByTestId('dashboard-welcome-link').click();
    await expect(page).toHaveURL(/\/admin\/welcome/);
    await expect(page.getByTestId('welcome-page')).toBeVisible();

    // At phone width the selected app and its actions remain reachable by keyboard.
    const rulesetRes = await page.request.post('/api/rulesets', {
      data: { name: `W8-Ruleset-${Date.now().toString(36)}`, tokenLinksEnabled: true, publicLinksEnabled: false },
      headers: JSON_HEADERS,
    });
    expect(rulesetRes.status()).toBe(201);
    const rulesetData = (await rulesetRes.json()) as { data: { categories: Array<{ id: string }> } };
    const seededRulesetId = rulesetData.data.categories.at(-1)!.id;

    try {
      // Reload /admin/welcome after seeding via API so the SPA starts with a fresh query cache.
      await page.goto('/admin/welcome');
      await expect(page.getByTestId('welcome-page')).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await expectNoHorizontalOverflow(page, 'welcome-mobile');
      await page.getByTestId('welcome-device-router').press('Enter');
      await page.getByTestId('welcome-app-card-homeproxy').press('Enter');
      await expect(page.getByTestId('welcome-mobile-selected-bar')).toContainText('HomeProxy');
      await page.getByTestId('welcome-jump-detail-btn').press('Enter');
      await expect(page.getByTestId('welcome-app-detail')).toBeFocused();
      await expect(page.getByTestId('welcome-detail-output')).toContainText('规则输出');
      await expect(page.getByTestId('welcome-action-template')).toHaveCount(0);
      await page.getByTestId('welcome-action-rules').click();
      await expect(page).toHaveURL(/\/admin\/subscriptions\?app=homeproxy/);
      await expect(page.getByTestId('subscriptions-app-selector')).toHaveCount(0);
      await page.getByTestId(`subscription-card-${seededRulesetId}`).click();
      await expect(page).toHaveURL(new RegExp(`/admin/subscriptions/${seededRulesetId}\\?app=homeproxy`));
      await expect(page.getByTestId('subscription-app-selector-current')).toHaveText('HomeProxy');
    } finally {
      await page.request.delete(`/api/rulesets/${seededRulesetId}`, { headers: JSON_HEADERS }).catch(() => {});
    }

    // Quantumult X: experimental full config -> /admin/templates/new?app=quantumult-x
    await page.goto('/admin/welcome');
    await page.getByTestId('welcome-device-phone').click();
    await page.getByTestId('welcome-app-card-quantumult-x').click();
    await expect(page.getByTestId('welcome-detail-experimental')).toBeVisible();
    await page.getByTestId('welcome-action-template').click();
    await expect(page).toHaveURL(/\/admin\/templates\/new\?app=quantumult-x/);

    // Workbench entry returns to /admin
    await page.goto('/admin/welcome');
    await page.getByTestId('welcome-workbench-link').click();
    await expect(page).toHaveURL(/\/admin\/?$/);
    await expect(page.getByTestId('dashboard-page')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });

    // ------------------------------------------------------------------
    // 3. Legacy experienceMode setting remains readable/writable without breaking pages
    // ------------------------------------------------------------------
    const createdRes = await page.request.post('/api/templates', {
      data: { name: 'B4-W8 密度检查', starterTier: 'light' },
      headers: JSON_HEADERS,
    });
    expect(createdRes.status()).toBe(201);
    const created = (await createdRes.json()) as { template: { id: string } };
    const templateId = created.template.id;

    try {
      await page.goto('/admin/settings');
      await expect(page.getByTestId('settings-experience-group')).toBeVisible();
      await expect(page.getByTestId('settings-experience-beginner')).toHaveAttribute('aria-checked', 'true');
      await page.getByTestId('settings-experience-expert').click();
      await expect(page.getByTestId('settings-experience-expert')).toHaveAttribute('aria-checked', 'true');
      await page.screenshot({ path: join(SHOT_DIR, 'settings-experience-expert.png'), fullPage: true });

      await page.goto(`/admin/templates/${templateId}`);
      await expect(page.getByTestId('template-mode-switch')).toHaveAttribute('data-mode', 'simple');
      await expect(page.getByTestId('template-simple-mode-panel')).toBeVisible();
      await page.getByTestId('template-mode-visual').click();
      await expect(page.getByTestId('template-mode-switch')).toHaveAttribute('data-mode', 'visual');
      await expect(page.getByTestId('template-mindmap-canvas')).toBeVisible();
      await page.getByTestId('editor-step-inspect').click();
      await expect(page.getByTestId('editor-preview-panel')).toBeVisible();

      await page.goto('/admin/settings');
      await page.getByTestId('settings-experience-beginner').click();
      await expect(page.getByTestId('settings-experience-beginner')).toHaveAttribute('aria-checked', 'true');

      await page.goto(`/admin/templates/${templateId}`);
      await expect(page.getByTestId('template-mode-switch')).toHaveAttribute('data-mode', 'simple');
      await expect(page.getByTestId('template-simple-mode-panel')).toBeVisible();
      await page.screenshot({ path: join(SHOT_DIR, 'template-detail-beginner.png'), fullPage: true });
      await page.getByTestId('template-mode-visual').click();
      await expect(page.getByTestId('template-mindmap-canvas')).toBeVisible();
      await page.getByTestId('editor-step-inspect').click();
      await expect(page.getByTestId('editor-lint-panel')).toBeVisible();
    } finally {
      await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS }).catch(() => {});
      await saveExperienceMode(page, 'beginner');
    }
  });
});
