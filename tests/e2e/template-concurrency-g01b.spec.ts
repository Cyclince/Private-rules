import { expect, test, type Page } from '@playwright/test';
import type { CheckUpstreamResult } from '../../src/application/templates/community';
import type { TemplateBody, TemplateUpstreamMeta } from '../../src/shared/schemas/template';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

function buildMockCheckUpdateAvailablePayload(params: {
  templateUpdatedAt: string;
  upstreamMeta: TemplateUpstreamMeta;
  resolvedBody: TemplateBody;
}): Extract<CheckUpstreamResult, { status: 'update-available' }> {
  return {
    status: 'update-available',
    hasUpdate: true,
    templateUpdatedAt: params.templateUpdatedAt,
    upstreamMeta: { ...params.upstreamMeta, hasUpdate: true },
    diff: {
      addedCards: ['NewGroup'],
      removedCards: [],
      reorderedCards: false,
      modifiedCards: [],
      addedRegionGroups: [],
      removedRegionGroups: [],
      addedPools: [],
      removedPools: [],
      addedSlots: [],
      removedSlots: [],
      finalChanged: false,
      dnsChanged: false,
      groupModeChanged: false,
      complexityChanged: false,
      outputChanged: false,
      modulesChanged: false,
    },
    conflicts: [],
    hasConflicts: false,
    resolvedBody: params.resolvedBody,
    report: {
      sourceFormat: 'acl4ssr-ini',
      importedCards: 1,
      importedRegionGroups: 0,
      importedMatchers: 1,
      skippedCount: 0,
      unrecognizedCount: 0,
      items: [],
    },
  };
}

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

test.describe('G-01b Simple Save, Tier Switch & Upstream Sync CAS E2E', () => {
  test('sends expectedUpdatedAt on simple/tier/sync, preserves draft on 409 without mutating global settings', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await signInAdmin(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    const suffix = Date.now().toString(36);
    const settingsBeforeRes = await page.request.get('/api/settings');
    expect(settingsBeforeRes.status()).toBe(200);
    const settingsBefore = await settingsBeforeRes.json();

    const qcRes = await page.request.post('/api/templates', {
      data: {
        name: `G01b Simple CAS ${suffix}`,
        baseKind: 'blank',
        baseBody: {
          slots: [],
          cards: [{ cardId: 'telegram', enabled: false }],
          embeddedCards: [
            {
              id: 'telegram',
              slug: 'telegram',
              name: 'Telegram',
              category: 'other',
              stage: 'app',
              group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
              matchers: [
                {
                  kind: 'inline',
                  conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'telegram.example' } }],
                },
              ],
            },
          ],
          groupMode: 'select',
          final: { kind: 'builtin', id: 'DIRECT' },
          output: 'full',
          dns: { mode: 'fake-ip' },
          modules: [],
        },
      },
      headers: JSON_HEADERS,
    });
    expect(qcRes.status()).toBe(201);
    const createdJson = (await qcRes.json()) as {
      template: { id: string; updatedAt: string };
    };
    const templateId = createdJson.template.id;
    const initialUpdatedAt = createdJson.template.updatedAt;

    try {
      // 1. Simple Mode: toggle card -> external concurrent save -> save sends stale expectedUpdatedAt -> 409 preserves toggle & dirty state
      await page.goto(`/admin/templates/${templateId}`);
      await expect(page.getByTestId('template-detail-page')).toBeVisible();
      await expect(page.getByTestId('template-simple-mode-panel')).toBeVisible();

      const telegramToggle = page.getByTestId('simple-mode-card-switch-telegram');
      await expect(telegramToggle).toHaveAttribute('aria-checked', 'false');
      await telegramToggle.click();
      await expect(telegramToggle).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByTestId('editor-dirty-badge')).toBeVisible();
      await expect(page.getByTestId('editor-save-version-btn')).toBeEnabled();

      // Concurrent external save advances server updatedAt
      const concurrentRes = await page.request.patch(`/api/templates/${templateId}`, {
        data: {
          name: `G01b Concurrent Winner ${suffix}`,
          expectedUpdatedAt: initialUpdatedAt,
        },
        headers: JSON_HEADERS,
      });
      expect(concurrentRes.status()).toBe(200);

      let capturedSimpleBody: Record<string, unknown> | null = null;
      await page.route(`**/api/templates/${templateId}`, async (route) => {
        if (route.request().method() === 'PATCH') {
          capturedSimpleBody = route.request().postDataJSON() as Record<string, unknown>;
        }
        await route.continue();
      });

      const conflictResPromise = page.waitForResponse(
        (res) => res.url().endsWith(`/api/templates/${templateId}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('editor-save-version-btn').click();
      const conflictRes = await conflictResPromise;
      expect(conflictRes.status()).toBe(409);
      expect(capturedSimpleBody?.expectedUpdatedAt).toBe(initialUpdatedAt);

      // User selection & dirty state are preserved on 409
      await expect(telegramToggle).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByTestId('editor-dirty-badge')).toBeVisible();
      await expect(page.getByTestId('editor-remote-conflict-banner')).toBeVisible();
      await page.unroute(`**/api/templates/${templateId}`);

      // 2. Reload fresh state -> switch to Visual mode, edit groupMode, save sends fresh expectedUpdatedAt
      await page.goto(`/admin/templates/${templateId}`);
      await expect(page.getByTestId('template-mode-switch')).toHaveAttribute('data-mode', 'simple');

      const freshDetailRes = await page.request.get(`/api/templates/${templateId}`);
      expect(freshDetailRes.status()).toBe(200);
      const freshUpdatedAt = ((await freshDetailRes.json()) as { template: { updatedAt: string } }).template.updatedAt;

      await page.getByTestId('template-mode-visual').click();
      await expect(page.getByTestId('template-mode-switch')).toHaveAttribute('data-mode', 'visual');
      await page.getByTestId('editor-center-tab-rules').click();
      await page.getByTestId('editor-group-mode-fallback').click();

      let capturedVisualBody: Record<string, unknown> | null = null;
      await page.route(`**/api/templates/${templateId}`, async (route) => {
        if (route.request().method() === 'PATCH') {
          capturedVisualBody = route.request().postDataJSON() as Record<string, unknown>;
        }
        await route.continue();
      });

      const visualSavePromise = page.waitForResponse(
        (res) => res.url().endsWith(`/api/templates/${templateId}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('editor-save-version-btn').click();
      const visualSaveRes = await visualSavePromise;
      expect(visualSaveRes.status()).toBe(200);
      expect(capturedVisualBody?.expectedUpdatedAt).toBe(freshUpdatedAt);
      await expect(page.getByTestId('editor-dirty-badge')).toHaveCount(0);
      await page.unroute(`**/api/templates/${templateId}`);

      // 3. Upstream sync confirmation sends baselineUpdatedAt and keeps dialog open on 409
      const afterTierDetailRes = await page.request.get(`/api/templates/${templateId}`);
      expect(afterTierDetailRes.status()).toBe(200);
      const afterTierDetail = (await afterTierDetailRes.json()) as {
        template: Record<string, unknown> & { updatedAt: string };
        resolvedBody: TemplateBody;
      };

      const mockedUpstreamMeta: TemplateUpstreamMeta = {
        sourceName: 'E2E Upstream Source',
        format: 'acl4ssr-ini',
        sourceUrl: 'https://community.example.test/e2e.ini',
        lastSyncStatus: 'ok',
        hasUpdate: false,
      };

      await page.route(`**/api/templates/${templateId}`, async (route) => {
        if (route.request().method() === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ...afterTierDetail,
              template: {
                ...afterTierDetail.template,
                upstreamMeta: mockedUpstreamMeta,
              },
            }),
          });
          return;
        }
        await route.continue();
      });

      await page.route(`**/api/templates/${templateId}/check-upstream`, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            buildMockCheckUpdateAvailablePayload({
              templateUpdatedAt: afterTierDetail.template.updatedAt,
              upstreamMeta: mockedUpstreamMeta,
              resolvedBody: afterTierDetail.resolvedBody,
            }),
          ),
        });
      });

      let capturedSyncBody: Record<string, unknown> | null = null;
      await page.route(`**/api/templates/${templateId}/sync-upstream`, async (route) => {
        capturedSyncBody = route.request().postDataJSON() as Record<string, unknown>;
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            code: 'TEMPLATE_CONFLICT',
            error: '模板已被其他操作更新，请刷新后重试。',
          }),
        });
      });

      await page.goto(`/admin/templates/${templateId}`);
      await expect(page.getByTestId('upstream-check-btn')).toBeVisible();
      await page.getByTestId('upstream-check-btn').click();
      await expect(page.getByTestId('upstream-sync-dialog')).toBeVisible();

      const syncResPromise = page.waitForResponse(
        (res) => res.url().includes(`/api/templates/${templateId}/sync-upstream`) && res.request().method() === 'POST',
      );
      await page.getByTestId('upstream-sync-confirm-btn').click();
      const syncRes = await syncResPromise;
      expect(syncRes.status()).toBe(409);
      expect(capturedSyncBody?.expectedUpdatedAt).toBe(afterTierDetail.template.updatedAt);
      // Dialog remains open on 409 without auto-retrying or discarding state
      await expect(page.getByTestId('upstream-sync-dialog')).toBeVisible();

      await page.unroute(`**/api/templates/${templateId}/sync-upstream`);
      await page.unroute(`**/api/templates/${templateId}/check-upstream`);
      await page.unroute(`**/api/templates/${templateId}`);

      // Global settings / default profile remain untouched
      const settingsAfterRes = await page.request.get('/api/settings');
      expect(settingsAfterRes.status()).toBe(200);
      expect(await settingsAfterRes.json()).toEqual(settingsBefore);
    } finally {
      await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS }).catch(() => undefined);
    }
  });

  test('binds sync baseline to check-time version rather than post-check refetched cache when another save happens between check and refetch', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await signInAdmin(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    const suffix = Date.now().toString(36);
    const qcRes = await page.request.post('/api/templates/quick-create', {
      data: {
        name: `G01b Check-Refetch Race ${suffix}`,
        complexity: 'advanced',
        clients: ['mihomo'],
        scenarios: [
          { id: 'domestic-direct', enabled: true },
          { id: 'ad-block', enabled: true },
        ],
        rulesets: [],
      },
      headers: JSON_HEADERS,
    });
    expect(qcRes.status()).toBe(201);
    const createdJson = (await qcRes.json()) as {
      template: { id: string; updatedAt: string };
    };
    const templateId = createdJson.template.id;
    const checkTimeUpdatedAt = createdJson.template.updatedAt;

    try {
      const detailRes = await page.request.get(`/api/templates/${templateId}`);
      expect(detailRes.status()).toBe(200);
      const initialDetail = (await detailRes.json()) as {
        template: Record<string, unknown> & { updatedAt: string; overlay: unknown[] };
        resolvedBody: TemplateBody;
      };

      const mockedUpstreamMeta: TemplateUpstreamMeta = {
        sourceName: 'Race Upstream',
        format: 'acl4ssr-ini',
        sourceUrl: 'https://community.example.test/race.ini',
        lastSyncStatus: 'ok',
        hasUpdate: false,
      };

      let checkCompleted = false;
      const postCheckUpdatedAt = '2026-12-03T09:59:59.999Z';
      const postCheckOverlay = [{ op: 'setEmojiPrefix', emojiPrefix: true }];

      await page.route(`**/api/templates/${templateId}`, async (route) => {
        if (route.request().method() === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ...initialDetail,
              template: {
                ...initialDetail.template,
                updatedAt: checkCompleted ? postCheckUpdatedAt : checkTimeUpdatedAt,
                overlay: checkCompleted ? postCheckOverlay : initialDetail.template.overlay,
                upstreamMeta: mockedUpstreamMeta,
              },
            }),
          });
          return;
        }
        await route.continue();
      });

      await page.route(`**/api/templates/${templateId}/check-upstream`, async (route) => {
        checkCompleted = true;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            buildMockCheckUpdateAvailablePayload({
              templateUpdatedAt: checkTimeUpdatedAt,
              upstreamMeta: mockedUpstreamMeta,
              resolvedBody: initialDetail.resolvedBody,
            }),
          ),
        });
      });

      let capturedSyncBody: Record<string, unknown> | null = null;
      await page.route(`**/api/templates/${templateId}/sync-upstream`, async (route) => {
        capturedSyncBody = route.request().postDataJSON() as Record<string, unknown>;
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            code: 'TEMPLATE_CONFLICT',
            error: '模板已被其他操作更新，请刷新后重试。',
          }),
        });
      });

      await page.goto(`/admin/templates/${templateId}`);
      await expect(page.getByTestId('upstream-check-btn')).toBeVisible();

      const refetchAfterCheckPromise = page.waitForResponse(
        (res) =>
          res.url().endsWith(`/api/templates/${templateId}`) && res.request().method() === 'GET' && checkCompleted,
      );
      await page.getByTestId('upstream-check-btn').click();
      await refetchAfterCheckPromise;
      await expect(page.getByTestId('upstream-sync-dialog')).toBeVisible();

      const syncResPromise = page.waitForResponse(
        (res) => res.url().includes(`/api/templates/${templateId}/sync-upstream`) && res.request().method() === 'POST',
      );
      await page.getByTestId('upstream-sync-confirm-btn').click();
      const syncRes = await syncResPromise;
      expect(syncRes.status()).toBe(409);

      // Must send the check-time version (T1), NOT the post-check refetched cache version (T2)
      expect(capturedSyncBody?.expectedUpdatedAt).toBe(checkTimeUpdatedAt);
      expect(capturedSyncBody?.expectedUpdatedAt).not.toBe(postCheckUpdatedAt);
      await expect(page.getByTestId('upstream-sync-dialog')).toBeVisible();

      // Verify actual server template overlay was not overwritten
      const serverAfterRes = await page.request.get(`/api/templates/${templateId}`);
      expect(serverAfterRes.status()).toBe(200);
      const serverAfter = (await serverAfterRes.json()) as { template: { updatedAt: string; overlay: unknown[] } };
      expect(serverAfter.template.updatedAt).toBe(checkTimeUpdatedAt);
      expect(serverAfter.template.overlay).toEqual(initialDetail.template.overlay);

      await page.unroute(`**/api/templates/${templateId}/sync-upstream`);
      await page.unroute(`**/api/templates/${templateId}/check-upstream`);
      await page.unroute(`**/api/templates/${templateId}`);
    } finally {
      await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS }).catch(() => undefined);
    }
  });
});
