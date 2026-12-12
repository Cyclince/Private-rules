import { createHmac } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

function buildSignedTelegramInitData(suffix = '') {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: `d1-tg-${Date.now()}${suffix}`,
    user: JSON.stringify({ id: 2001, first_name: 'Admin', username: 'admin' }),
  });
  const check = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('123456:e2e-test-token').digest();
  params.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
  return params.toString();
}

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

  test('D1 reveal/copy/hide flow: masked by default, reveal on demand, copy/hide, clear on publication switch, and hidden in Telegram session', async ({
    browser,
    context,
    page,
  }) => {
    const secretUrl = 'https://sub.example.com/api/v1/client/subscribe?token=d1-secret-token-999';

    const loginRes = await page.request.post('/api/auth/login', {
      data: { password: 'e2e-password' },
      headers: { origin: E2E_ORIGIN },
    });
    expect(loginRes.ok()).toBe(true);

    const createRes = await page.request.post('/api/templates/quick-create', {
      data: {
        name: `E2E D1 Reveal ${Date.now()}`,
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
    const pubAId = created.publications[0]!.id;

    const createPubBRes = await page.request.post('/api/publications', {
      data: {
        slug: `e2e-d1-pub-b-${Date.now()}`,
        templateId,
        clients: ['mihomo'],
        access: 'token',
        inheritSlotBindings: false,
      },
      headers: { origin: E2E_ORIGIN },
    });
    expect(createPubBRes.ok()).toBe(true);
    const createdPubB = (await createPubBRes.json()) as { publication: { id: string } };
    const pubBId = createdPubB.publication.id;

    try {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: E2E_ORIGIN });
      await page.addInitScript(() => {
        window.localStorage.setItem('private-rules:template-advanced-mode', '1');
      });

      await page.goto(`/admin/templates/${templateId}?tab=nodes`);
      await expect(page.getByTestId('node-slots-panel')).toBeVisible();
      await page.getByTestId(`advanced-nodes-pub-${pubAId}`).click();

      // 1. Bind simulated secret URL
      await page.getByTestId('node-slot-url-slot-main').fill(secretUrl);
      await page.getByTestId('node-slot-save-slot-main').click();
      await expect(page.getByTestId('node-slot-status-slot-main')).toContainText('已绑定');

      // 2. Default masked: no plaintext in DOM
      await expect(page.getByTestId('node-slot-masked-slot-main')).toBeVisible();
      await expect(page.getByTestId('node-slot-revealed-slot-main')).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText('d1-secret-token-999');

      // 3. Active reveal -> shows plaintext URL + copy/hide buttons
      await page.getByTestId('node-slot-reveal-slot-main').click();
      await expect(page.getByTestId('node-slot-revealed-slot-main')).toHaveText(secretUrl);

      // 4. Copy -> writes plaintext to clipboard and shows success toast
      await page.getByTestId('node-slot-copy-slot-main').click();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(copied).toBe(secretUrl);
      await expect(page.getByTestId('toast-success').filter({ hasText: '原始订阅地址已复制' })).toBeVisible();

      // 5. Hide -> scrubs plaintext from DOM
      await page.getByTestId('node-slot-hide-slot-main').click();
      await expect(page.getByTestId('node-slot-revealed-slot-main')).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText('d1-secret-token-999');
      await expect(page.getByTestId('node-slot-masked-slot-main')).toBeVisible();

      // 6. Reveal again on Pub A, then switch to Pub B -> no plaintext residue
      await page.getByTestId('node-slot-reveal-slot-main').click();
      await expect(page.getByTestId('node-slot-revealed-slot-main')).toHaveText(secretUrl);
      await page.getByTestId(`advanced-nodes-pub-${pubBId}`).click();
      await expect(page.getByTestId('node-slot-revealed-slot-main')).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText('d1-secret-token-999');

      // Ensure switching back to Pub A also starts masked
      await page.getByTestId(`advanced-nodes-pub-${pubAId}`).click();
      await expect(page.getByTestId('node-slot-masked-slot-main')).toBeVisible();
      await expect(page.getByTestId('node-slot-revealed-slot-main')).toHaveCount(0);

      // 7. Telegram Mini App session cannot see or trigger reveal/copy/hide
      const tgContext = await browser.newContext();
      try {
        const tgPage = await tgContext.newPage();
        const initData = buildSignedTelegramInitData('-d1');
        await tgPage.addInitScript((value) => {
          window.localStorage.setItem('private-rules:template-advanced-mode', '1');
          (window as Window & { Telegram?: unknown }).Telegram = {
            WebApp: {
              initData: value,
              colorScheme: 'dark',
              themeParams: {},
              ready() {},
              expand() {},
            },
          };
        }, initData);

        await tgPage.goto(`/admin/templates/${templateId}?tab=nodes`);
        await expect(tgPage.getByTestId('node-slots-panel')).toBeVisible();
        await tgPage.getByTestId(`advanced-nodes-pub-${pubAId}`).click();
        await expect(tgPage.getByTestId('node-slot-masked-slot-main')).toBeVisible();
        await expect(tgPage.getByTestId('node-slot-reveal-slot-main')).toHaveCount(0);
        await expect(tgPage.getByTestId('node-slot-copy-slot-main')).toHaveCount(0);
        await expect(tgPage.getByTestId('node-slot-hide-slot-main')).toHaveCount(0);
        await expect(tgPage.locator('body')).not.toContainText('d1-secret-token-999');
      } finally {
        await tgContext.close();
      }
    } finally {
      await page.request.delete(`/api/templates/${templateId}`, { headers: { origin: E2E_ORIGIN } }).catch(() => {});
    }
  });
});
