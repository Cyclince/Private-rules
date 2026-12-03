import { expect, test, type Locator, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

async function expectNoOverlap(a: Locator, b: Locator) {
  const boxA = await a.boundingBox();
  const boxB = await b.boundingBox();
  expect(boxA).not.toBeNull();
  expect(boxB).not.toBeNull();
  if (!boxA || !boxB) return;
  const horizontalSeparated = boxA.x + boxA.width <= boxB.x + 1 || boxB.x + boxB.width <= boxA.x + 1;
  const verticalSeparated = boxA.y + boxA.height <= boxB.y + 1 || boxB.y + boxB.height <= boxA.y + 1;
  expect(horizontalSeparated || verticalSeparated).toBe(true);
}

test.describe('C4-P1B4-P2A Acceptance Sweep (B-04, C-06, C-08, C-09, G-02)', () => {
  test('B-04: deleting a ruleset navigates back to /admin/rules and supports undo restore', async ({ page }) => {
    test.setTimeout(90_000);
    await signInAdmin(page);
    const suffix = Date.now().toString(36);
    const name = `UndoRuleset_${suffix}`;

    const createRes = await page.request.post('/api/rulesets', {
      data: { name, tokenLinksEnabled: true, publicLinksEnabled: false },
      headers: JSON_HEADERS,
    });
    expect(createRes.status()).toBe(201);
    const createdJson = (await createRes.json()) as {
      data: { categories: Array<{ id: string; name: string }> };
    };
    const ruleset = createdJson.data.categories.find((c) => c.name === name);
    expect(ruleset).toBeTruthy();
    const rulesetId = ruleset!.id;

    const addRuleRes = await page.request.post(`/api/rulesets/${rulesetId}/rules`, {
      data: { value: `undo-${suffix}.example.com`, type: 'DOMAIN-SUFFIX', enabled: true },
      headers: JSON_HEADERS,
    });
    expect(addRuleRes.status()).toBe(201);

    try {
      await page.goto(`/admin/rules/${rulesetId}`);
      await expect(page.getByTestId('rule-detail-page')).toBeVisible();

      await page.getByTestId('delete-ruleset-btn').click();
      await expect(page.getByTestId('delete-confirm-dialog')).toBeVisible();
      await page.getByTestId('delete-confirm-submit').click();

      // Must navigate back to /admin/rules immediately (not stay on deleted detail page)
      await expect(page).toHaveURL(/\/admin\/rules$/);
      const rulesetLink = page.getByTestId(`ruleset-item-${rulesetId}`);
      await expect(rulesetLink).toHaveCount(0);

      // Click Undo delete action in toast
      const undoBtn = page.getByTestId('toast-action-btn');
      await expect(undoBtn).toBeVisible();
      await undoBtn.click();

      // Ruleset & its rule are restored
      await expect(rulesetLink).toBeVisible();
      const restoredRulesRes = await page.request.get(`/api/rulesets/${rulesetId}/rules`);
      expect(restoredRulesRes.status()).toBe(200);
      const restoredRules = (await restoredRulesRes.json()) as { rules: Array<{ value: string }> };
      expect(restoredRules.rules.some((r) => r.value === `undo-${suffix}.example.com`)).toBe(true);
    } finally {
      await page.request.delete(`/api/rulesets/${rulesetId}`, { headers: JSON_HEADERS }).catch(() => undefined);
    }
  });

  test('C-06 + C-09 + G-02: module diff details, no toolbar overlap, and double-click save creates only 1 snapshot', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signInAdmin(page);
    await page.setViewportSize({ width: 1024, height: 800 });

    const suffix = Date.now().toString(36);
    const createRes = await page.request.post('/api/templates', {
      data: { name: `P2A Editor ${suffix}`, starterTier: 'standard' },
      headers: JSON_HEADERS,
    });
    expect(createRes.status()).toBe(201);
    const templateId = ((await createRes.json()) as { template: { id: string } }).template.id;

    try {
      await page.goto(`/admin/templates/${templateId}`);
      await expect(page.getByTestId('template-detail-page')).toBeVisible();
      const advToggle = page.getByTestId('template-advanced-toggle');
      if ((await advToggle.getAttribute('aria-checked')) !== 'true') {
        await advToggle.click();
      }
      await expect(page.getByTestId('template-editor-page')).toBeVisible();

      // C-09: groupMode and output controls must not overlap at 1024px or 1280px
      await expectNoOverlap(page.getByTestId('editor-group-mode-control'), page.getByTestId('editor-output-control'));
      await expectNoOverlap(page.getByTestId('editor-group-mode-fallback'), page.getByTestId('editor-output-full'));
      await page.setViewportSize({ width: 1280, height: 800 });
      await expectNoOverlap(page.getByTestId('editor-group-mode-control'), page.getByTestId('editor-output-control'));

      // Toggle a module for C-06
      await page.getByTestId('editor-center-tab-modules').click();
      await expect(page.getByTestId('editor-modules-tab')).toBeVisible();
      await page.getByTestId('editor-module-switch-privacy-tracker-block').click();

      // G-02: rapid same-frame double-click on Save Version emits only 1 PATCH & 1 snapshot
      const snapsBeforeRes = await page.request.get(`/api/snapshots?kind=template&objectId=${templateId}`);
      expect(snapsBeforeRes.status()).toBe(200);
      const snapsBefore = ((await snapsBeforeRes.json()) as { snapshots: Array<{ id: string }> }).snapshots;

      let patchCount = 0;
      await page.route(`**/api/templates/${templateId}`, async (route) => {
        if (route.request().method() === 'PATCH') {
          patchCount += 1;
        }
        await route.continue();
      });

      const patchPromise = page.waitForResponse(
        (res) => res.url().endsWith(`/api/templates/${templateId}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('editor-save-version-btn').evaluate((el) => {
        (el as HTMLButtonElement).click();
        (el as HTMLButtonElement).click();
      });
      const patchRes = await patchPromise;
      expect(patchRes.status()).toBe(200);
      await page.waitForTimeout(300);
      expect(patchCount).toBe(1);
      await page.unroute(`**/api/templates/${templateId}`);

      const snapsAfterRes = await page.request.get(`/api/snapshots?kind=template&objectId=${templateId}`);
      expect(snapsAfterRes.status()).toBe(200);
      const snapsAfter = ((await snapsAfterRes.json()) as { snapshots: Array<{ id: string }> }).snapshots;
      expect(snapsAfter.length).toBe(snapsBefore.length + 1);

      // C-06: compare earlier snapshot in HistoryDrawer -> shows module diff details instead of "12 项 → 12 项"
      await page.getByTestId('template-more-menu-btn').click();
      await page.getByTestId('template-menu-history').click();
      await expect(page.getByTestId('history-drawer')).toBeVisible();
      const initialSnapId = snapsBefore[0]?.id;
      expect(initialSnapId).toBeTruthy();
      await page.getByTestId(`history-compare-${initialSnapId}`).click();
      await expect(page.getByTestId('history-diff-modules')).toBeVisible();
      await expect(page.getByTestId('history-diff-modules-list')).toBeVisible();
      await expect(page.getByTestId('history-diff-modules')).not.toContainText('12 项');
    } finally {
      await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS }).catch(() => undefined);
    }
  });

  test('C-08: deleting a referenced pool warns and blocks in the first confirmation dialog', async ({ page }) => {
    test.setTimeout(90_000);
    await signInAdmin(page);
    const suffix = Date.now().toString(36);

    const poolRes = await page.request.post('/api/pools', {
      data: {
        name: `ReferencedPool_${suffix}`,
        kind: 'trait',
        type: 'url-test',
        include: 'HK|香港',
      },
      headers: JSON_HEADERS,
    });
    expect(poolRes.status()).toBe(201);
    const poolId = ((await poolRes.json()) as { pool: { id: string } }).pool.id;

    const tplRes = await page.request.post('/api/templates', {
      data: { name: `PoolRefTemplate_${suffix}`, starterTier: 'standard' },
      headers: JSON_HEADERS,
    });
    expect(tplRes.status()).toBe(201);
    const tplJson = (await tplRes.json()) as {
      template: { id: string; baseBody: Record<string, unknown>; updatedAt: string };
    };
    const templateId = tplJson.template.id;

    const existingRefs = Array.isArray(tplJson.template.baseBody.poolRefs)
      ? (tplJson.template.baseBody.poolRefs as string[])
      : [];
    const patchTplRes = await page.request.patch(`/api/templates/${templateId}`, {
      data: {
        baseBody: {
          ...tplJson.template.baseBody,
          poolRefs: [...existingRefs, poolId],
        },
        expectedUpdatedAt: tplJson.template.updatedAt,
      },
      headers: JSON_HEADERS,
    });
    expect(patchTplRes.status()).toBe(200);

    try {
      await page.goto(`/admin/templates/pools/${poolId}`);
      await expect(page.getByTestId('pool-detail-page')).toBeVisible();

      await page.getByTestId('pool-delete-btn').click();
      await expect(page.getByTestId('delete-confirm-dialog')).toBeVisible();
      await expect(page.getByTestId('pool-delete-in-use-warning')).toBeVisible();
      await expect(page.getByTestId('pool-delete-referencing-templates')).toContainText(`PoolRefTemplate_${suffix}`);
      await expect(page.getByTestId('delete-confirm-submit')).toBeDisabled();
    } finally {
      await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS }).catch(() => undefined);
      await page.request.delete(`/api/pools/${poolId}`, { headers: JSON_HEADERS }).catch(() => undefined);
    }
  });
});
