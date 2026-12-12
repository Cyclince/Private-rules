import { expect, test, type Locator, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

function parseMaxDurationMs(raw: string): number {
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  let maxMs = 0;
  for (const part of parts) {
    if (part.endsWith('ms')) {
      const value = Number.parseFloat(part.slice(0, -2));
      if (Number.isFinite(value)) maxMs = Math.max(maxMs, value);
    } else if (part.endsWith('s')) {
      const value = Number.parseFloat(part.slice(0, -1)) * 1000;
      if (Number.isFinite(value)) maxMs = Math.max(maxMs, value);
    }
  }
  return maxMs;
}

async function expectNearZeroMotion(locator: Locator) {
  await expect(locator).toBeVisible();
  const timing = await locator.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      animationDuration: style.animationDuration,
      transitionDuration: style.transitionDuration,
    };
  });
  expect(parseMaxDurationMs(timing.animationDuration)).toBeLessThanOrEqual(1);
  expect(parseMaxDurationMs(timing.transitionDuration)).toBeLessThanOrEqual(1);
}

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

async function installClipboardSpy(page: Page) {
  await page.addInitScript(() => {
    const win = window as Window & { __copiedTexts?: string[] };
    win.__copiedTexts = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          win.__copiedTexts?.push(text);
        },
        readText: async () => win.__copiedTexts?.at(-1) ?? '',
      },
    });
  });
}

async function assertQrDialogWorks(page: Page, trigger: Locator, expectedUrl: string) {
  await trigger.click();
  const dialog = page.getByTestId('qr-code-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('qr-code-scan-hint')).toHaveText('用手机扫码导入');
  await expect(page.getByTestId('qr-code-url')).toHaveText(expectedUrl);

  const svgEl = page.getByTestId('qr-code-svg').locator('svg');
  await expect(svgEl).toBeVisible();
  const box = await svgEl.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(100);
  expect(box!.height).toBeGreaterThan(100);

  await page.getByTestId('qr-code-copy-btn').click();
  const copied = await page.evaluate(() => (window as Window & { __copiedTexts?: string[] }).__copiedTexts ?? []);
  expect(copied.at(-1)).toBe(expectedUrl);

  await page.getByTestId('qr-code-close-btn').click();
  await expect(dialog).toBeHidden();
}

test.describe('Q1 QR Code Dialog on Subscription Detail, Wizard Done, and Reduced Motion', () => {
  test('subscription detail QR buttons open local SVG dialog, copy link, and close cleanly', async ({ page }) => {
    await installClipboardSpy(page);
    await signInAdmin(page);

    const suffix = Date.now().toString(36);
    const ruleName = `QR-Sub-${suffix}`;
    const createRes = await page.request.post('/api/rulesets', {
      data: { name: ruleName, tokenLinksEnabled: true, publicLinksEnabled: false },
      headers: JSON_HEADERS,
    });
    expect(createRes.status()).toBe(201);
    const createdPayload = (await createRes.json()) as {
      data: { categories: Array<{ id: string; name: string }> };
    };
    const seeded = createdPayload.data.categories.find((c) => c.name === ruleName)!;

    try {
      const summaryRes = await page.request.get('/api/rulesets?summary=1');
      const summary = (await summaryRes.json()) as {
        links: Record<string, Array<{ id: string; recommendedUrl: string }>>;
      };
      const ruleLinks = summary.links[seeded.id] ?? [];
      const expectedClashVergeUrl = ruleLinks.find((link) => link.id === 'clash-verge')!.recommendedUrl;
      const expectedMihomoUrl = ruleLinks.find((link) => link.id === 'mihomo')!.recommendedUrl;

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/admin/subscriptions/${seeded.id}`);
      await page.getByTestId('app-picker-platform-mac').filter({ visible: true }).click();
      await page.getByTestId('app-option-clash-verge-rev').filter({ visible: true }).click();

      await assertQrDialogWorks(page, page.getByTestId('qr-subscription-link-app'), expectedClashVergeUrl);

      const otherFormats = page.getByTestId('subscription-other-formats');
      await otherFormats.locator(':scope > summary').click();
      await page.getByTestId('subscription-group-toggle-yaml').click();
      await assertQrDialogWorks(page, page.getByTestId('qr-subscription-link-mihomo'), expectedMihomoUrl);

      // Escape also closes the dialog
      await page.getByTestId('qr-subscription-link-app').click();
      await expect(page.getByTestId('qr-code-dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('qr-code-dialog')).toBeHidden();
    } finally {
      await page.request.delete(`/api/rulesets/${seeded.id}`, { headers: JSON_HEADERS });
    }
  });

  test('wizard done import cards expose QR buttons and respect prefers-reduced-motion: reduce', async ({ page }) => {
    test.setTimeout(60_000);
    await installClipboardSpy(page);
    await signInAdmin(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1280, height: 800 });

    let createdTemplateId: string | null = null;
    try {
      await page.goto('/admin/templates/new');
      await page.getByTestId('official-starter-toggle').click();
      await expect(page.getByTestId('wizard-step-1')).toBeVisible();
      await page.getByTestId('app-picker-platform-mac').filter({ visible: true }).click();
      const vergeOption = page.getByTestId('app-option-clash-verge-rev').filter({ visible: true });
      if ((await vergeOption.getAttribute('aria-selected')) !== 'true') {
        await vergeOption.click();
      }
      await page.getByTestId('app-picker-platform-iphone').filter({ visible: true }).click();
      const rocketOption = page.getByTestId('app-option-shadowrocket').filter({ visible: true });
      if ((await rocketOption.getAttribute('aria-selected')) !== 'true') {
        await rocketOption.click();
      }
      await page.getByTestId('wizard-next-btn').click();

      await page.getByTestId('wizard-skip-sub').check();
      for (const step of [2, 3, 4, 5, 6]) {
        await expect(page.getByTestId(`wizard-step-${step}`)).toBeVisible();
        await page.getByTestId('wizard-next-btn').click();
      }
      await page.getByTestId('wizard-name-input').fill(`QR-Wizard-${Date.now().toString(36)}`);
      await page.getByTestId('wizard-generate-btn').click();

      await expect(page.getByTestId('wizard-done')).toBeVisible();
      const viewHref = await page.getByTestId('wizard-done-view-btn').getAttribute('href');
      createdTemplateId = viewHref?.split('/').pop() ?? null;

      const mihomoUrl = (await page.getByTestId('wizard-done-url-mihomo').innerText()).trim();
      const rocketUrl = (await page.getByTestId('wizard-done-url-shadowrocket').innerText()).trim();

      await page.getByTestId('wizard-done-qr-mihomo').click();
      const dialog = page.getByTestId('qr-code-dialog');
      await expectNearZeroMotion(dialog);
      await expectNearZeroMotion(page.getByTestId('qr-code-close-btn'));
      await expectNearZeroMotion(page.getByTestId('qr-code-copy-btn'));
      await expect(page.getByTestId('qr-code-scan-hint')).toHaveText('用手机扫码导入');
      await expect(page.getByTestId('qr-code-url')).toHaveText(mihomoUrl);
      await expect(page.getByTestId('qr-code-svg').locator('svg')).toBeVisible();
      await page.getByTestId('qr-code-close-btn').click();
      await expect(dialog).toBeHidden();

      await assertQrDialogWorks(page, page.getByTestId('wizard-done-qr-shadowrocket'), rocketUrl);
    } finally {
      if (createdTemplateId) {
        const pubsRes = await page.request.get('/api/publications');
        if (pubsRes.ok()) {
          const pubsData = (await pubsRes.json()) as {
            publications: Array<{ id: string; templateId?: string }>;
          };
          for (const pub of pubsData.publications) {
            if (pub.templateId === createdTemplateId) {
              await page.request.delete(`/api/publications/${pub.id}`, { headers: JSON_HEADERS }).catch(() => {});
            }
          }
        }
        await page.request.delete(`/api/templates/${createdTemplateId}`, { headers: JSON_HEADERS }).catch(() => {});
      }
    }
  });
});

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

type OutputView = { outputs: Array<{ links: Array<{ client: string; url: string | null }> }> };

test.describe('Q2 QR Code Dialog in Publication Detail and Subscription Detail', () => {
  test('publication detail shows copy and QR buttons per client app and opens the local dialog at 390px', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await installClipboardSpy(page);
    await signInAdmin(page);

    const thirdPartyRequests: string[] = [];
    page.on('request', (req) => {
      const origin = new URL(req.url()).origin;
      if (origin !== E2E_ORIGIN) thirdPartyRequests.push(req.url());
    });

    const suffix = Date.now().toString(36);
    let templateId: string | null = null;
    try {
      const qcRes = await page.request.post('/api/templates/quick-create', {
        data: {
          name: `QR-输出 ${suffix}`,
          complexity: 'simple',
          clients: ['mihomo', 'shadowrocket'],
          clientDisplayNames: ['Clash Verge Rev', 'Shadowrocket'],
          clientLabels: { mihomo: 'Clash Verge Rev', shadowrocket: 'Shadowrocket' },
          groupMode: 'auto',
        },
        headers: JSON_HEADERS,
      });
      expect(qcRes.status()).toBe(201);
      templateId = ((await qcRes.json()) as { template: { id: string } }).template.id;

      const viewRes = await page.request.get(`/api/templates/${templateId}/simple`);
      expect(viewRes.status()).toBe(200);
      const view = (await viewRes.json()) as OutputView;
      const links = view.outputs.flatMap((output) => output.links);
      const mihomoUrl = links.find((link) => link.client === 'mihomo')?.url;
      const rocketUrl = links.find((link) => link.client === 'shadowrocket')?.url;
      expect(mihomoUrl).toBeTruthy();
      expect(rocketUrl).toBeTruthy();

      const pubsRes = await page.request.get(`/api/publications?templateId=${templateId}`);
      expect(pubsRes.status()).toBe(200);
      const pubs = (await pubsRes.json()) as {
        publications: Array<{ id: string; clients: string[] }>;
      };
      // Quick-create makes one publication per compiler family, so each client has its own card.
      const mihomoPublicationId = pubs.publications.find((publication) => publication.clients.includes('mihomo'))!.id;
      const rocketPublicationId = pubs.publications.find((publication) =>
        publication.clients.includes('shadowrocket'),
      )!.id;

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/admin/templates/${templateId}`);
      await expect(page.getByTestId('template-detail-page')).toBeVisible();
      await page.getByTestId('template-tab-output').click();
      await expect(page.getByTestId('simple-output-tab')).toBeVisible();
      await page.getByTestId(`output-view-publication-${mihomoPublicationId}`).click();
      await expect(page).toHaveURL(new RegExp(`/admin/subscriptions\\?focus=${mihomoPublicationId}`));
      await expect(page.getByTestId(`publication-card-${mihomoPublicationId}`)).toBeVisible();

      // Enter the mihomo publication detail page, pick client app, copy and open local QR dialog.
      await page.getByTestId(`publication-card-${mihomoPublicationId}`).click();
      await expect(page).toHaveURL(new RegExp(`/admin/subscriptions/publications/${mihomoPublicationId}`));
      await expect(page.getByTestId('publication-detail-page')).toBeVisible();
      await page.getByTestId('publication-client-tab-mihomo').click();
      await expect(page.getByTestId('publication-app-link-url')).toHaveText(mihomoUrl!);
      await page.getByTestId('publication-copy-app').click();
      const copiedMihomo = await page.evaluate(
        () => (window as Window & { __copiedTexts?: string[] }).__copiedTexts ?? [],
      );
      expect(copiedMihomo.at(-1)).toBe(mihomoUrl!);

      const mihomoQr = page.getByTestId('publication-qr-app');
      await expect(mihomoQr).toBeVisible();
      await expect(mihomoQr).toHaveAttribute('aria-label', '二维码');
      await expect(mihomoQr).toBeEnabled();
      await expectNoHorizontalOverflow(page);

      await assertQrDialogWorks(page, mihomoQr, mihomoUrl!);
      await expectNoHorizontalOverflow(page);

      // Return to publish center and check the shadowrocket publication detail as well.
      await page.getByTestId('publication-back-link').click();
      await expect(page).toHaveURL(/\/admin\/subscriptions(\?|$)/);
      await page.getByTestId(`publication-card-${rocketPublicationId}`).click();
      await expect(page).toHaveURL(new RegExp(`/admin/subscriptions/publications/${rocketPublicationId}`));
      await expect(page.getByTestId('publication-detail-page')).toBeVisible();
      await page.getByTestId('publication-client-tab-shadowrocket').click();
      await expect(page.getByTestId('publication-app-link-url')).toHaveText(rocketUrl!);
      await page.getByTestId('publication-copy-app').click();
      const copiedRocket = await page.evaluate(
        () => (window as Window & { __copiedTexts?: string[] }).__copiedTexts ?? [],
      );
      expect(copiedRocket.at(-1)).toBe(rocketUrl!);

      const rocketQr = page.getByTestId('publication-qr-app');
      await expect(rocketQr).toBeVisible();
      await assertQrDialogWorks(page, rocketQr, rocketUrl!);

      await rocketQr.click();
      await expect(page.getByTestId('qr-code-dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('qr-code-dialog')).toBeHidden();
      await expectNoHorizontalOverflow(page);
      expect(thirdPartyRequests).toEqual([]);
    } finally {
      if (templateId) {
        await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS }).catch(() => {});
      }
    }
  });

  test('subscription detail from publish center shows copy and QR buttons after picking an app via AppSelector', async ({
    page,
  }) => {
    await installClipboardSpy(page);
    await signInAdmin(page);

    const thirdPartyRequests: string[] = [];
    page.on('request', (req) => {
      const origin = new URL(req.url()).origin;
      if (origin !== E2E_ORIGIN) thirdPartyRequests.push(req.url());
    });

    const suffix = Date.now().toString(36);
    const ruleName = `QR-Center-${suffix}`;
    const createRes = await page.request.post('/api/rulesets', {
      data: { name: ruleName, tokenLinksEnabled: true, publicLinksEnabled: true },
      headers: JSON_HEADERS,
    });
    expect(createRes.status()).toBe(201);
    const createdPayload = (await createRes.json()) as {
      data: { categories: Array<{ id: string; name: string }> };
    };
    const seeded = createdPayload.data.categories.find((c) => c.name === ruleName)!;

    try {
      const summaryRes = await page.request.get('/api/rulesets?summary=1');
      const summary = (await summaryRes.json()) as {
        links: Record<string, Array<{ id: string; recommendedUrl: string }>>;
      };
      const expectedRocketUrl = (summary.links[seeded.id] ?? []).find(
        (link) => link.id === 'shadowrocket',
      )?.recommendedUrl;
      expect(expectedRocketUrl).toBeTruthy();

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/admin/subscriptions');
      await expect(page.getByTestId('subscriptions-page')).toBeVisible();
      await expectNoHorizontalOverflow(page);

      // Navigate from publish center card into /admin/subscriptions/:id.
      await page.getByTestId(`subscription-card-${seeded.id}`).click();
      await expect(page).toHaveURL(new RegExp(`/admin/subscriptions/${seeded.id}(\\?|$)`));
      await expect(page.getByTestId('subscription-detail-page')).toBeVisible();

      // No software picked yet -> no app QR button until AppSelector chooses one.
      await expect(page.getByTestId('qr-subscription-link-app')).toHaveCount(0);
      await expectNoHorizontalOverflow(page);

      await page.getByTestId('app-picker-platform-iphone').filter({ visible: true }).click();
      await page.getByTestId('app-option-shadowrocket').filter({ visible: true }).click();

      const detailQr = page.getByTestId('qr-subscription-link-app');
      await expect(detailQr).toBeVisible();
      await expect(detailQr).toHaveAttribute('aria-label', '二维码');
      await expect(page.getByTestId('copy-subscription-link-app')).toBeVisible();
      await page.getByTestId('copy-subscription-link-app').click();
      const copied = await page.evaluate(() => (window as Window & { __copiedTexts?: string[] }).__copiedTexts ?? []);
      expect(copied.at(-1)).toBe(expectedRocketUrl!);
      await expectNoHorizontalOverflow(page);

      await assertQrDialogWorks(page, detailQr, expectedRocketUrl!);
      await expectNoHorizontalOverflow(page);

      // The desktop width keeps the label and stays inside the action column.
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(detailQr).toHaveText('二维码');
      await expectNoHorizontalOverflow(page);
      expect(thirdPartyRequests).toEqual([]);
    } finally {
      await page.request.delete(`/api/rulesets/${seeded.id}`, { headers: JSON_HEADERS }).catch(() => {});
    }
  });
});
