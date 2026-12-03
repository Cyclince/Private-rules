import { mkdir } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { contrastRatioFromCssColors } from '../../scripts/check-contrast';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const SHOT_DIR = '.baseline/b4-w6a';
const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

type SnapshotRow = { id: string; createdAt: string; reason: string; summary: string };

async function signIn(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBeLessThanOrEqual(0);
}

/** The active sub-nav tab is a filled chip: its text must stay readable in both themes. */
async function expectActiveSubnavContrast(page: Page, theme: 'light' | 'dark') {
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  const styles = await page.getByTestId('subnav-pools').evaluate((element) => {
    const computed = getComputedStyle(element);
    return { color: computed.color, backgroundColor: computed.backgroundColor };
  });
  expect(styles.color, `${theme}: active tab text must differ from its background`).not.toBe(styles.backgroundColor);
  const ratio = contrastRatioFromCssColors(styles.color, styles.backgroundColor);
  expect(ratio, `${theme}: computed colours must be readable`).not.toBeNull();
  expect(ratio ?? 0).toBeGreaterThanOrEqual(4.5);
}

async function poolSnapshots(page: Page, poolId: string): Promise<SnapshotRow[]> {
  const res = await page.request.get(`/api/snapshots?kind=pool&objectId=${encodeURIComponent(poolId)}`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { snapshots: SnapshotRow[] }).snapshots;
}

async function createTemplateReferencingPool(page: Page, poolId: string, name: string) {
  const res = await page.request.post('/api/templates', {
    headers: JSON_HEADERS,
    data: {
      name,
      baseKind: 'blank',
      baseBody: {
        slots: [],
        poolRefs: [poolId],
        cards: [],
        groupMode: 'select',
        final: { kind: 'builtin', id: 'DIRECT' },
        output: 'full',
        dns: { mode: 'fake-ip' },
        modules: [],
      },
    },
  });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { template: { id: string } }).template;
}

/** Save the pool form; when other templates use the pool, confirm the impact panel. */
async function savePoolForm(page: Page) {
  await page.getByTestId('pool-save-btn').click();
  const affected = page.getByTestId('pool-save-affects');
  if (await affected.isVisible().catch(() => false)) {
    await page.getByTestId('pool-save-confirm').click();
  }
  await expect(page.getByTestId('pool-save-btn')).toBeDisabled();
  await expect(page.getByTestId('pool-dirty-badge')).toHaveCount(0);
}

test.describe('B4-W6a node pools, my changes and shared history', () => {
  test.beforeAll(async () => {
    await mkdir(SHOT_DIR, { recursive: true });
  });

  test('custom pool: create, edit, reference-aware delete, history compare/restore; built-in edits; no version badges; mobile', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await signIn(page);
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 900 });

    // Built-in edits may be left over from an earlier run; start from defaults.
    for (const key of ['hk', 'jp']) {
      const reset = await page.request.delete(`/api/builtin-edits/pool/${key}`, { headers: JSON_HEADERS });
      expect([200, 404]).toContain(reset.status());
    }

    const suffix = Date.now().toString(36);
    const poolName = `W6a 自建池 ${suffix}`;
    const templateName = `W6a 引用模板 ${suffix}`;
    let templateId: string | null = null;

    try {
      // ---------------------------------------------------------------
      // 1. Create a custom pool from the list page.
      // ---------------------------------------------------------------
      await page.goto('/admin/templates/pools');
      await expect(page.getByTestId('pools-page')).toBeVisible();
      await expect(page.getByTestId('subnav-pools')).toBeVisible();
      await expect(page.getByTestId('pools-builtin-section')).toBeVisible();
      await expectNoHorizontalOverflow(page);

      // Active sub-nav chip must be clearly readable in both themes.
      await expectActiveSubnavContrast(page, 'light');
      await page.screenshot({ path: `${SHOT_DIR}/subnav-active-light.png` });
      await page.emulateMedia({ colorScheme: 'dark' });
      await expectActiveSubnavContrast(page, 'dark');
      await page.screenshot({ path: `${SHOT_DIR}/subnav-active-dark.png` });
      await page.screenshot({ path: `${SHOT_DIR}/pools-list-dark.png`, fullPage: true });
      await page.emulateMedia({ colorScheme: 'light' });
      await expectActiveSubnavContrast(page, 'light');

      await page.screenshot({ path: `${SHOT_DIR}/pools-list-desktop.png`, fullPage: true });

      await page.getByTestId('pools-new-btn').click();
      await expect(page.getByTestId('pool-create-dialog')).toBeVisible();
      await page.getByTestId('pool-create-name').fill(poolName);
      await page.getByTestId('pool-create-include').fill('低倍率');
      await page.getByTestId('pool-create-submit').click();

      await expect(page).toHaveURL(/\/admin\/templates\/pools\/[^/]+$/);
      await expect(page.getByTestId('pool-detail-page')).toBeVisible();
      await expect(page.getByTestId('pool-detail-title')).toHaveText(poolName);
      const poolId = decodeURIComponent(new URL(page.url()).pathname.split('/').pop()!);

      // ---------------------------------------------------------------
      // 2. Edit the pool and save.
      // ---------------------------------------------------------------
      await page.getByTestId('pool-exclude-input').fill('到期');
      await expect(page.getByTestId('pool-dirty-badge')).toBeVisible();
      await savePoolForm(page);
      expect((await poolSnapshots(page, poolId)).length).toBe(2);

      // ---------------------------------------------------------------
      // 3. Reference it from a template, then try to delete -> pre-check warning & disabled confirm.
      // ---------------------------------------------------------------
      const template = await createTemplateReferencingPool(page, poolId, templateName);
      templateId = template.id;

      await page.reload();
      await expect(page.getByTestId('pool-usage-row')).toContainText(templateName);
      await page.screenshot({ path: `${SHOT_DIR}/pool-detail-desktop.png`, fullPage: true });

      await page.getByTestId('pool-delete-btn').click();
      const warning = page.getByTestId('pool-delete-in-use-warning');
      await expect(warning).toBeVisible();
      await expect(warning).toContainText(templateName);
      await expect(page.getByTestId('delete-confirm-submit')).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('delete-confirm-dialog')).toHaveCount(0);

      // ---------------------------------------------------------------
      // 4. History: two saves -> two new entries -> compare -> restore.
      // ---------------------------------------------------------------
      const before = await poolSnapshots(page, poolId);
      await page.getByTestId('pool-include-input').fill('低倍率A');
      await savePoolForm(page);
      await page.getByTestId('pool-include-input').fill('低倍率B');
      await savePoolForm(page);

      const after = await poolSnapshots(page, poolId);
      expect(after.length).toBe(before.length + 2);
      const olderSave = after[1]; // state after the first of the two saves

      await page.getByTestId('pool-history-btn').click();
      const drawer = page.getByTestId('history-drawer');
      await expect(drawer).toBeVisible();
      await expect(drawer.getByTestId('history-list').locator('li')).toHaveCount(after.length);
      await expect(drawer.getByTestId(`history-entry-${olderSave.id}`)).toBeVisible();

      await page.getByTestId(`history-compare-${olderSave.id}`).click();
      const diffPanel = page.getByTestId(`history-diff-panel-${olderSave.id}`);
      await expect(diffPanel.getByTestId('history-diff-rows')).toBeVisible();
      await expect(diffPanel.getByTestId('history-diff-include')).toBeVisible();
      await page.screenshot({ path: `${SHOT_DIR}/pool-history-diff.png`, fullPage: true });

      await page.getByTestId(`history-restore-${olderSave.id}`).click();
      await expect(page.getByTestId(`history-restore-confirm-${olderSave.id}`)).toBeVisible();
      await page.getByTestId(`history-restore-confirm-btn-${olderSave.id}`).click();
      await expect(page.getByTestId('toast-viewport')).toContainText('还原');

      const afterRestore = await poolSnapshots(page, poolId);
      expect(afterRestore.length).toBeGreaterThan(after.length);
      expect(afterRestore.some((row) => row.reason === 'restore')).toBe(true);
      await expect(drawer.locator(`[data-testid="history-entry-${afterRestore[0].id}"]`)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);

      // ---------------------------------------------------------------
      // 5. Delete after the reference is gone.
      // ---------------------------------------------------------------
      const deleteTemplate = await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS });
      expect(deleteTemplate.status()).toBe(200);
      templateId = null;

      await page.reload();
      await page.getByTestId('pool-delete-btn').click();
      await page.getByTestId('delete-confirm-submit').click();
      await expect(page).toHaveURL(/\/admin\/templates\/pools$/);
      await expect(page.getByTestId(`pool-card-${poolId}`)).toHaveCount(0);

      // ---------------------------------------------------------------
      // 6. Built-in pool: edit -> "已修改" -> per-item undo -> restore defaults.
      // ---------------------------------------------------------------
      await page.goto('/admin/templates/pools');
      await expect(page.getByTestId('pool-card-builtin:hk')).toBeVisible();
      await expect(page.getByTestId('pool-edited-builtin:hk')).toHaveCount(0);

      await page.getByTestId('pool-open-builtin:hk').click();
      await expect(page).toHaveURL(/\/admin\/templates\/pools\/builtin(:|%3A)hk$/);
      await expect(page.getByTestId('builtin-edits-panel')).toBeVisible();
      await expect(page.getByTestId('builtin-edits-empty')).toBeVisible();

      await page.getByTestId('pool-include-input').fill(`W6a-${suffix}`);
      await savePoolForm(page);
      await expect(page.getByTestId('builtin-edits-list').locator('li')).toHaveCount(1);
      await expect(page.getByTestId('builtin-edit-row-0')).toContainText('包含关键词');
      await page.screenshot({ path: `${SHOT_DIR}/builtin-edits-panel.png`, fullPage: true });

      await page.goto('/admin/templates/pools');
      await expect(page.getByTestId('pool-edited-builtin:hk')).toBeVisible();
      await page.screenshot({ path: `${SHOT_DIR}/pools-list-builtin-edited.png`, fullPage: true });

      await page.getByTestId('pool-open-builtin:hk').click();
      await expect(page.getByTestId('builtin-edit-row-0')).toBeVisible();
      await page.getByTestId('builtin-edit-revert-0').click();
      await expect(page.getByTestId('builtin-edits-empty')).toBeVisible();

      // Edit again, then restore defaults from the panel.
      await page.getByTestId('pool-include-input').fill(`W6a-reset-${suffix}`);
      await savePoolForm(page);
      await expect(page.getByTestId('builtin-edit-row-0')).toBeVisible();
      await page.getByTestId('builtin-edits-reset').click();
      await expect(page.getByTestId('builtin-edits-reset-confirm')).toBeVisible();
      await page.getByTestId('builtin-edits-reset-confirm-btn').click();
      await expect(page.getByTestId('builtin-edits-empty')).toBeVisible();

      await page.goto('/admin/templates/pools');
      await expect(page.getByTestId('pool-edited-builtin:hk')).toHaveCount(0);

      // ---------------------------------------------------------------
      // 7. Template detail: the old version badge/panel are gone.
      // ---------------------------------------------------------------
      const badgeTemplate = await createTemplateReferencingPool(page, 'builtin:hk', `W6a 徽标模板 ${suffix}`);
      templateId = badgeTemplate.id;
      await page.goto(`/admin/templates/${badgeTemplate.id}`);
      await expect(page.getByTestId('template-detail-page')).toBeVisible();
      await expect(page.getByTestId('editor-version-badge')).toHaveCount(0);
      const detailText = await page.getByTestId('template-detail-page').innerText();
      expect(detailText).not.toMatch(/\bv[12]\b/);
      await page.screenshot({ path: `${SHOT_DIR}/template-detail-no-version.png`, fullPage: true });
      await page.getByTestId('template-more-menu-btn').click();
      await expect(page.getByTestId('template-menu-history')).toBeVisible();
      await expect(page.getByTestId('template-menu-versions')).toHaveCount(0);
      await page.keyboard.press('Escape');

      // ---------------------------------------------------------------
      // 8. Mobile: no horizontal scrolling on the pool list and detail.
      // ---------------------------------------------------------------
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/admin/templates/pools');
      await expect(page.getByTestId('pools-page')).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `${SHOT_DIR}/pools-list-mobile.png`, fullPage: true });

      await page.getByTestId('pool-open-builtin:hk').click();
      await expect(page.getByTestId('pool-detail-page')).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `${SHOT_DIR}/pool-detail-mobile.png`, fullPage: true });
    } finally {
      if (templateId) {
        await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS }).catch(() => {});
      }
      for (const key of ['hk']) {
        await page.request.delete(`/api/builtin-edits/pool/${key}`, { headers: JSON_HEADERS }).catch(() => undefined);
      }
      const remaining = await page.request.get('/api/pools');
      if (remaining.ok()) {
        const payload = (await remaining.json()) as { pools: Array<{ id: string; name: string }> };
        const stray = payload.pools.find((pool) => pool.name === poolName);
        if (stray) {
          await page.request
            .delete(`/api/pools/${encodeURIComponent(stray.id)}`, { headers: JSON_HEADERS })
            .catch(() => {});
        }
      }
    }
  });
});
