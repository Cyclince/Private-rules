import { expect, test } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

test.describe('D-02 node slot probe & validation feedback UI', () => {
  test('probe HTML/0-node error, valid probe summary without credential leaks, and 400 private-IP error on save', async ({
    page,
  }) => {
    const loginRes = await page.request.post('/api/auth/login', {
      data: { password: 'e2e-password' },
      headers: { origin: E2E_ORIGIN },
    });
    expect(loginRes.ok()).toBe(true);

    const createRes = await page.request.post('/api/templates/quick-create', {
      data: {
        name: `E2E Node Probe ${Date.now()}`,
        clients: ['mihomo'],
      },
      headers: { origin: E2E_ORIGIN },
    });
    expect(createRes.ok()).toBe(true);
    const created = (await createRes.json()) as {
      template: { id: string };
      publications: Array<{ id: string }>;
    };
    const templateId = created.template.id;
    const publicationId = created.publications[0]!.id;

    try {
      await page.addInitScript(() => {
        window.localStorage.setItem('private-rules:template-advanced-mode', '1');
      });

      await page.route('**/api/publications/probe-subscription', async (route) => {
        const body = route.request().postDataJSON() as { subscriptionUrl?: string };
        if (body.subscriptionUrl?.includes('html-login')) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: false,
              code: 'NO_VALID_NODES',
              nodeCount: 0,
              regions: {},
              sampleNames: [],
              reason: 'html_page',
              message: '该链接返回的是网页 HTML 页面而不是节点订阅内容，请填写机场提供的订阅地址。',
            }),
          });
          return;
        }

        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            nodeCount: 5,
            regions: {
              香港: ['HK-01', 'HK-02'],
              日本: ['JP-01', 'JP-02', 'JP-03'],
            },
            sampleNames: ['HK-01', 'JP-01'],
            format: 'clash-yaml',
            fetchedAt: '2026-12-03T00:00:00.000Z',
          }),
        });
      });

      await page.route(`**/api/publications/${publicationId}/slots/*`, async (route) => {
        if (route.request().method() !== 'PUT') {
          await route.continue();
          return;
        }
        const body = route.request().postDataJSON() as { subscriptionUrl?: string };
        if (body.subscriptionUrl?.includes('127.0.0.1')) {
          await route.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({
              code: 'VALIDATION_FAILED',
              error: '订阅地址禁止指向本机、内网或保留 IP 地址。',
            }),
          });
          return;
        }
        await route.continue();
      });

      await page.goto(`/admin/templates/${templateId}?tab=nodes`);
      await expect(page.getByTestId('node-slots-panel')).toBeVisible();

      const urlInput = page.getByTestId('node-slot-url-slot-main');
      const probeBtn = page.getByTestId('slot-probe-btn');
      const saveBtn = page.getByTestId('node-slot-save-slot-main');

      // 1. HTML / 0-node URL -> shows clear probe error and never reports success
      await urlInput.fill('https://portal.example.com/html-login?token=secret-abc');
      await probeBtn.click();

      const probeError = page.getByTestId('slot-probe-error');
      await expect(probeError).toBeVisible();
      await expect(probeError).toContainText('HTML');
      await expect(page.getByTestId('slot-probe-success')).toHaveCount(0);
      await expect(page.getByText('节点槽位已加密绑定')).toHaveCount(0);

      // 2. Valid subscription URL -> shows node count & region distribution with zero plaintext credentials
      await urlInput.fill('https://sub.example.com/api/v1/client/subscribe?token=top-secret-xyz');
      await probeBtn.click();

      const probeSuccess = page.getByTestId('slot-probe-success');
      await expect(probeSuccess).toBeVisible();
      await expect(probeSuccess).toContainText('5');
      await expect(probeSuccess).toContainText('香港 (2)');
      await expect(probeSuccess).toContainText('日本 (3)');
      await expect(probeSuccess).not.toContainText('top-secret-xyz');
      await expect(probeSuccess).not.toContainText('sub.example.com');
      await expect(page.getByTestId('slot-probe-error')).toHaveCount(0);

      // 3. Private-network URL save returning 400 -> form displays specific rejection reason
      await urlInput.fill('http://127.0.0.1:8080/sub');
      await saveBtn.click();

      const formAlert = page.getByTestId('node-slot-slot-main').getByRole('alert').first();
      await expect(formAlert).toBeVisible();
      await expect(formAlert).toContainText('订阅地址禁止指向本机、内网或保留 IP 地址');
      await expect(page.getByTestId('node-slot-status-slot-main')).toContainText('未绑定');
    } finally {
      await page.request.delete(`/api/templates/${templateId}`, { headers: { origin: E2E_ORIGIN } }).catch(() => {});
    }
  });
});
