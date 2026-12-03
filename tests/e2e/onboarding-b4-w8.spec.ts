import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const SHOT_DIR = join(process.cwd(), '.baseline', 'b4-w8');
const DB_PATH = join(process.cwd(), 'data', 'e2e.db');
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
  const db = new Database(DB_PATH);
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

  test('stays on dashboard for fresh install, redirects /admin/welcome to /admin, and preserves experienceMode compatibility', async ({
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
    // 2. Legacy /admin/welcome redirects back to /admin
    // ------------------------------------------------------------------
    await page.goto('/admin/welcome');
    await expect(page).toHaveURL(/\/admin\/?$/);
    await expect(page.getByTestId('dashboard-page')).toBeVisible();
    await expect(page.getByTestId('welcome-page')).toHaveCount(0);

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
      await expect(page.getByTestId('template-advanced-toggle')).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByTestId('editor-preview-panel')).toBeVisible();

      await page.goto('/admin/settings');
      await page.getByTestId('settings-experience-beginner').click();
      await expect(page.getByTestId('settings-experience-beginner')).toHaveAttribute('aria-checked', 'true');

      await page.goto(`/admin/templates/${templateId}`);
      await expect(page.getByTestId('template-advanced-toggle')).toHaveAttribute('aria-checked', 'false');
      await expect(page.getByTestId('simple-routing-tab')).toBeVisible();
      await page.screenshot({ path: join(SHOT_DIR, 'template-detail-beginner.png'), fullPage: true });
    } finally {
      await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS }).catch(() => {});
      await saveExperienceMode(page, 'beginner');
    }
  });
});
