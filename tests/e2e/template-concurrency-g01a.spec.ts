import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

test.describe('G-01a Template CAS Concurrency E2E', () => {
  test('sends expectedUpdatedAt and preserves user input/draft on 409 conflict without auto-overwriting', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await signInAdmin(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    const suffix = Date.now().toString(36);
    const createdRes = await page.request.post('/api/templates', {
      data: {
        name: `CAS E2E ${suffix}`,
        starterTier: 'standard',
      },
      headers: JSON_HEADERS,
    });
    expect(createdRes.status()).toBe(201);
    const createdJson = (await createdRes.json()) as {
      template: { id: string; updatedAt: string };
    };
    const templateId = createdJson.template.id;
    const initialUpdatedAt = createdJson.template.updatedAt;

    try {
      // 1. Visual Editor: open template detail -> switch to visual mode via template-mode-visual -> concurrent update advances server updatedAt -> save sends stale expectedUpdatedAt -> 409 preserves draft/inputs
      await page.goto(`/admin/templates/${templateId}`);
      await expect(page.getByTestId('template-detail-page')).toBeVisible();
      await page.getByTestId('template-mode-visual').click();
      await expect(page.getByTestId('template-editor-page')).toBeVisible();

      await page.getByTestId('editor-meta-toggle').click();
      await page.getByTestId('editor-meta-name').fill(`Unsaved Draft ${suffix}`);
      await page.getByTestId('editor-version-note-input').fill(`Draft Note ${suffix}`);
      await expect(page.getByTestId('editor-dirty-badge')).toBeVisible();

      // Concurrent external save advances server updatedAt
      const concurrentRes = await page.request.patch(`/api/templates/${templateId}`, {
        data: {
          name: `Concurrent Winner ${suffix}`,
          expectedUpdatedAt: initialUpdatedAt,
        },
        headers: JSON_HEADERS,
      });
      expect(concurrentRes.status()).toBe(200);

      let capturedPatchBody: Record<string, unknown> | null = null;
      await page.route(`**/api/templates/${templateId}`, async (route) => {
        if (route.request().method() === 'PATCH') {
          capturedPatchBody = route.request().postDataJSON() as Record<string, unknown>;
        }
        await route.continue();
      });

      const conflictResponsePromise = page.waitForResponse(
        (res) => res.url().includes(`/api/templates/${templateId}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('editor-save-version-btn').click();
      const conflictResponse = await conflictResponsePromise;
      expect(conflictResponse.status()).toBe(409);
      expect(capturedPatchBody?.expectedUpdatedAt).toBe(initialUpdatedAt);

      // User inputs & dirty state are preserved on 409
      await expect(page.getByTestId('editor-meta-name')).toHaveValue(`Unsaved Draft ${suffix}`);
      await expect(page.getByTestId('editor-version-note-input')).toHaveValue(`Draft Note ${suffix}`);
      await expect(page.getByTestId('editor-dirty-badge')).toBeVisible();

      await page.unroute(`**/api/templates/${templateId}`);

      // 2. Reload fresh state (with upstreamMeta surfaced on GET so TemplateUpstreamBar renders) -> Emoji PATCH sends fresh expectedUpdatedAt -> TemplateModificationsDrawer DELETE sends fresh expectedUpdatedAt
      await page.route(`**/api/templates/${templateId}`, async (route) => {
        if (route.request().method() === 'GET') {
          const response = await route.fetch();
          const json = (await response.json()) as {
            template: Record<string, unknown>;
            resolvedBody: Record<string, unknown>;
          };
          await route.fulfill({
            status: response.status(),
            contentType: 'application/json',
            body: JSON.stringify({
              ...json,
              template: {
                ...json.template,
                upstreamMeta: {
                  sourceName: 'G01a CAS Upstream',
                  format: 'acl4ssr-ini',
                  sourceUrl: 'https://community.example.test/g01a.ini',
                  lastSyncStatus: 'up-to-date',
                  hasUpdate: false,
                },
              },
            }),
          });
          return;
        }
        await route.continue();
      });

      await page.goto(`/admin/templates/${templateId}`);
      await expect(page.getByTestId('template-detail-page')).toBeVisible();
      await expect(page.getByTestId('template-upstream-bar')).toBeVisible();

      const freshRes = await page.request.get(`/api/templates/${templateId}`);
      expect(freshRes.status()).toBe(200);
      const freshUpdatedAt = ((await freshRes.json()) as { template: { updatedAt: string } }).template.updatedAt;

      let emojiPatchBody: Record<string, unknown> | null = null;
      await page.route(`**/api/templates/${templateId}`, async (route) => {
        if (route.request().method() === 'PATCH') {
          emojiPatchBody = route.request().postDataJSON() as Record<string, unknown>;
        }
        await route.continue();
      });

      const emojiResPromise = page.waitForResponse(
        (res) => res.url().includes(`/api/templates/${templateId}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('template-emoji-switch').click();
      const emojiRes = await emojiResPromise;
      expect(emojiRes.status()).toBe(200);
      expect(emojiPatchBody?.expectedUpdatedAt).toBe(freshUpdatedAt);
      await page.unroute(`**/api/templates/${templateId}`);

      // Open modifications drawer and revert op0, verifying DELETE sends expectedUpdatedAt
      const afterEmojiRes = await page.request.get(`/api/templates/${templateId}`);
      const afterEmojiUpdatedAt = ((await afterEmojiRes.json()) as { template: { updatedAt: string } }).template
        .updatedAt;

      let deleteBody: Record<string, unknown> | null = null;
      await page.route(`**/api/templates/${templateId}/modifications/*`, async (route) => {
        if (route.request().method() === 'DELETE') {
          deleteBody = route.request().postDataJSON() as Record<string, unknown>;
        }
        await route.continue();
      });

      await page.getByTestId('template-modifications-btn').click();
      await expect(page.getByTestId('modification-revert-btn-0')).toBeVisible();
      await page.getByTestId('modification-revert-btn-0').click();
      const deleteResPromise = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/templates/${templateId}/modifications/0`) && res.request().method() === 'DELETE',
      );
      await page.getByTestId('modification-revert-confirm-btn').click();
      const deleteRes = await deleteResPromise;
      expect(deleteRes.status()).toBe(200);
      expect(deleteBody?.expectedUpdatedAt).toBe(afterEmojiUpdatedAt);
      await page.unroute(`**/api/templates/${templateId}/modifications/*`);
    } finally {
      await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS }).catch(() => undefined);
    }
  });
});
