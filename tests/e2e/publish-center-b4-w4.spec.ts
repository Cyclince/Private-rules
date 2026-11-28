import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const SHOT_DIR = join(process.cwd(), '.baseline', 'b4-w4');
const ORIGIN = E2E_ORIGIN;
const JSON_HEADERS = { origin: ORIGIN, 'content-type': 'application/json' };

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

async function copiedTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as Window & { __copiedTexts?: string[] }).__copiedTexts ?? []);
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${label} horizontal overflow`).toBeLessThanOrEqual(0);
}

async function ensureSimpleMode(page: Page) {
  const toggle = page.getByTestId('template-advanced-toggle');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-checked')) === 'true') await toggle.click();
}

type SeededRuleset = { id: string; name: string };

async function createRuleset(page: Page, name: string, access: 'private' | 'blocked'): Promise<SeededRuleset> {
  const res = await page.request.post('/api/rulesets', {
    data: {
      name,
      tokenLinksEnabled: access === 'private',
      publicLinksEnabled: false,
    },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(201);
  const payload = (await res.json()) as { data: { categories: Array<{ id: string; name: string }> } };
  const created = payload.data.categories.find((category) => category.name === name)!;
  await page.request.post(`/api/rulesets/${created.id}/rules`, {
    data: { value: `${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.example.test`, type: 'DOMAIN-SUFFIX' },
    headers: JSON_HEADERS,
  });
  return created;
}

test.describe('B4-W4 publish center: one page for ruleset links and full configurations', () => {
  test('lists both kinds, filters them flat, keeps the 1.0.7 copy/QR flow, jumps from the template page, and keeps /publish as an alias', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await mkdir(SHOT_DIR, { recursive: true });
    await installClipboardSpy(page);
    await signInAdmin(page);

    const suffix = Date.now().toString(36);
    const privateName = `W4-Private-${suffix}`;
    const blockedName = `W4-Blocked-${suffix}`;
    const rulesets: SeededRuleset[] = [];
    let templateId: string | null = null;
    let tokenPublicationId: string | null = null;
    let disabledPublicationId: string | null = null;

    try {
      rulesets.push(await createRuleset(page, privateName, 'private'));
      rulesets.push(await createRuleset(page, blockedName, 'blocked'));

      // A template plus one publication with links and one that is paused.
      const qcRes = await page.request.post('/api/templates/quick-create', {
        data: {
          name: `W4 模板 ${suffix}`,
          complexity: 'simple',
          clients: ['mihomo'],
          clientDisplayNames: ['Clash Verge Rev'],
          clientLabels: { mihomo: 'Clash Verge Rev' },
          groupMode: 'auto',
        },
        headers: JSON_HEADERS,
      });
      expect(qcRes.status()).toBe(201);
      const qc = (await qcRes.json()) as { template: { id: string }; publications: Array<{ id: string }> };
      templateId = qc.template.id;
      tokenPublicationId = qc.publications[0].id;

      const disabledPubRes = await page.request.post('/api/publications', {
        data: {
          slug: `w4-paused-${suffix}`,
          templateId,
          clients: ['mihomo'],
          access: 'disabled',
        },
        headers: JSON_HEADERS,
      });
      expect(disabledPubRes.status()).toBe(201);
      disabledPublicationId = ((await disabledPubRes.json()) as { publication: { id: string } }).publication.id;

      const summaryRes = await page.request.get('/api/rulesets?summary=1');
      expect(summaryRes.status()).toBe(200);
      const summary = (await summaryRes.json()) as {
        links: Record<string, Array<{ id: string; recommendedUrl: string }>>;
      };
      const privateRuleset = rulesets[0];
      const blockedRuleset = rulesets[1];
      const expectedClashVergeUrl = summary.links[privateRuleset.id]?.find(
        (link) => link.id === 'clash-verge',
      )?.recommendedUrl;
      expect(expectedClashVergeUrl).toBeTruthy();

      const pubsRes = await page.request.get(`/api/publications?templateId=${templateId}`);
      const pubs = (await pubsRes.json()) as {
        publications: Array<{ id: string; links: Array<{ client: string; url: string | null }> }>;
      };
      const expectedMihomoUrl = pubs.publications
        .find((publication) => publication.id === tokenPublicationId)!
        .links.find((link) => link.client === 'mihomo')?.url;
      expect(expectedMihomoUrl).toBeTruthy();

      await page.addInitScript(() => {
        localStorage.setItem('private-rules-locale', 'zh-CN');
        localStorage.removeItem('private-rules-selected-app');
      });

      // ------------------------------------------------------------------
      // 1. The old /subscriptions path is still the publish center
      // ------------------------------------------------------------------
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/admin/subscriptions');
      await expect(page).toHaveURL(/\/admin\/subscriptions\/?$/);
      await expect(page.getByTestId('subscriptions-page')).toContainText('发布中心');
      await expect(page.getByTestId('publish-grid')).toBeVisible();

      // Both kinds are listed flat, side by side, with a small type marker each.
      await expect(page.getByTestId(`subscription-card-${privateRuleset.id}`)).toBeVisible();
      await expect(page.getByTestId(`subscription-card-${blockedRuleset.id}`)).toBeVisible();
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toBeVisible();
      await expect(page.getByTestId(`publication-card-${disabledPublicationId}`)).toBeVisible();
      await expect(page.getByTestId(`subscription-card-${privateRuleset.id}`)).toContainText('规则集');
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toContainText('完整配置');
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toContainText('Clash Verge Rev');
      await expect(page.getByTestId('publish-filter-app-empty')).toBeVisible();
      await page.screenshot({ path: join(SHOT_DIR, 'publish-center-desktop.png'), fullPage: true });

      // ------------------------------------------------------------------
      // 2. Filters (type / status / app) narrow the same flat list
      // ------------------------------------------------------------------
      await page.getByTestId('publish-filter-type-config').click();
      await expect(page.getByTestId('publish-filter-type-config')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toBeVisible();
      await expect(page.getByTestId(`subscription-card-${privateRuleset.id}`)).toHaveCount(0);

      await page.getByTestId('publish-filter-type-ruleset').click();
      await expect(page.getByTestId(`subscription-card-${privateRuleset.id}`)).toBeVisible();
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toHaveCount(0);

      await page.getByTestId('publish-filter-type-all').click();
      await page.getByTestId('publish-filter-status-disabled').click();
      await expect(page.getByTestId(`publication-card-${disabledPublicationId}`)).toBeVisible();
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toHaveCount(0);
      // A blocked ruleset counts as paused as well.
      await expect(page.getByTestId(`subscription-card-${blockedRuleset.id}`)).toBeVisible();
      await expect(page.getByTestId(`subscription-card-${privateRuleset.id}`)).toHaveCount(0);
      await page.screenshot({ path: join(SHOT_DIR, 'publish-center-filter-disabled.png'), fullPage: true });

      await page.getByTestId('publish-filter-status-error').click();
      await expect(page.getByTestId('publish-empty')).toBeVisible();
      await page.getByTestId('publish-filter-reset').click();
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toBeVisible();
      await expect(page.getByTestId(`subscription-card-${privateRuleset.id}`)).toBeVisible();

      // ------------------------------------------------------------------
      // 3. The 1.0.7 flow stays: pick software -> copy -> QR
      // ------------------------------------------------------------------
      await expect(page.getByTestId(`subscription-policy-badge-${privateRuleset.id}`)).toHaveText('私密');
      await expect(page.getByTestId(`subscription-policy-badge-${blockedRuleset.id}`)).toHaveText('禁止访问');
      await page.getByTestId('app-option-clash-verge-rev').click();
      await expect(page.getByTestId('subscriptions-app-hint')).toContainText('已记住 Clash Verge Rev');

      await page.getByTestId(`copy-subscription-quick-${privateRuleset.id}`).click();
      expect((await copiedTexts(page)).at(-1)).toBe(expectedClashVergeUrl);

      const rulesetQr = page.getByTestId(`qr-subscription-quick-${privateRuleset.id}`);
      await expect(rulesetQr).toBeEnabled();
      await rulesetQr.click();
      await expect(page.getByTestId('qr-code-dialog')).toBeVisible();
      await expect(page.getByTestId('qr-code-url')).toHaveText(expectedClashVergeUrl!);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('qr-code-dialog')).toBeHidden();

      // Blocked rulesets cannot be copied, and the row says why.
      await expect(page.getByTestId(`copy-subscription-quick-${blockedRuleset.id}`)).toBeDisabled();
      await expect(page.getByTestId(`subscription-quick-disabled-${blockedRuleset.id}`)).toBeVisible();

      // ------------------------------------------------------------------
      // 4. Full configurations expose their own address, copy and QR
      // ------------------------------------------------------------------
      await expect(page.getByTestId(`publication-copy-${tokenPublicationId}-mihomo`)).toBeEnabled();
      await page.getByTestId(`publication-copy-${tokenPublicationId}-mihomo`).click();
      expect((await copiedTexts(page)).at(-1)).toBe(expectedMihomoUrl);
      await expect(page.getByTestId(`publication-link-url-${tokenPublicationId}-mihomo`)).toHaveText(
        expectedMihomoUrl!,
      );
      await page.getByTestId(`publication-qr-${tokenPublicationId}-mihomo`).click();
      await expect(page.getByTestId('qr-code-dialog')).toBeVisible();
      await expect(page.getByTestId('qr-code-url')).toHaveText(expectedMihomoUrl!);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('qr-code-dialog')).toBeHidden();

      // The paused publication has no address; switching it back on restores one.
      await expect(page.getByTestId(`publication-status-${disabledPublicationId}`)).toContainText('停用');
      await expect(page.getByTestId(`publication-copy-${disabledPublicationId}-mihomo`)).toBeDisabled();
      await page.getByTestId(`publication-access-${disabledPublicationId}`).selectOption('token');
      await expect(page.getByTestId(`publication-copy-${disabledPublicationId}-mihomo`)).toBeEnabled();
      await expect(page.getByTestId(`publication-status-${disabledPublicationId}`)).toContainText('启用');

      // Filtering by app only narrows full configurations (ruleset links work for every app).
      // The picker collapses once a software is remembered, so reopen it first.
      await page.getByTestId('subscriptions-app-selector-toggle').click();
      await page.getByTestId('app-picker-platform-iphone').click();
      await page.getByTestId('app-option-shadowrocket').click();
      await expect(page.getByTestId('publish-filter-app')).toBeVisible();
      await page.getByTestId('publish-filter-app').click();
      await expect(page.getByTestId('publish-filter-app')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toHaveCount(0);
      await expect(page.getByTestId(`subscription-card-${privateRuleset.id}`)).toBeVisible();
      await page.getByTestId('publish-filter-app').click();
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toBeVisible();
      await page.getByTestId('subscriptions-app-selector-toggle').click();
      await page.getByTestId('app-picker-platform-mac').click();
      await page.getByTestId('app-option-clash-verge-rev').click();
      await expect(page.getByTestId('subscriptions-app-hint')).toContainText('已记住 Clash Verge Rev');

      // ------------------------------------------------------------------
      // 5. The template output tab only links into the publish center
      // ------------------------------------------------------------------
      await page.goto(`/admin/templates/${templateId}`);
      await expect(page.getByTestId('template-detail-page')).toBeVisible();
      await ensureSimpleMode(page);
      await page.getByTestId('template-tab-output').click();
      await expect(page.getByTestId('simple-output-tab')).toBeVisible();
      await expect(page.getByTestId('output-links-moved-hint')).toContainText('发布中心');
      await expect(page.getByTestId(`output-view-publication-${tokenPublicationId}`)).toContainText('查看发布');
      await page.screenshot({ path: join(SHOT_DIR, 'template-output-view-publication.png'), fullPage: true });

      await page.getByTestId(`output-view-publication-${tokenPublicationId}`).click();
      await expect(page).toHaveURL(new RegExp(`/admin/subscriptions\\?focus=${tokenPublicationId}`));
      const focusedCard = page.getByTestId(`publication-card-${tokenPublicationId}`);
      await expect(focusedCard).toBeVisible();
      await expect(focusedCard).toHaveAttribute('data-highlighted', 'true');

      // ?ruleset= highlights a ruleset card the same way.
      await page.goto(`/admin/subscriptions?ruleset=${privateRuleset.id}`);
      await expect(page.getByTestId(`subscription-card-${privateRuleset.id}`)).toBeVisible();
      await expect(page.locator(`[data-publish-id="${privateRuleset.id}"]`)).toHaveAttribute(
        'data-highlighted',
        'true',
      );

      // ------------------------------------------------------------------
      // 6. /publish is only an alias; /subscriptions stays canonical
      // ------------------------------------------------------------------
      await page.goto('/admin/publish');
      await expect(page).toHaveURL(/\/admin\/subscriptions$/);
      await page.goto(`/admin/publish?focus=${tokenPublicationId}`);
      await expect(page).toHaveURL(new RegExp(`/admin/subscriptions\\?focus=${tokenPublicationId}`));
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toBeVisible();

      // ------------------------------------------------------------------
      // 7. 390px: filters and both card kinds stay inside the viewport
      // ------------------------------------------------------------------
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await expect(page.getByTestId('publish-grid')).toBeVisible();
      await expectNoHorizontalOverflow(page, 'publish-center-mobile');
      await page.screenshot({ path: join(SHOT_DIR, 'publish-center-mobile.png'), fullPage: true });
      await page.getByTestId('publish-filter-type-config').click();
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toBeVisible();
      await expectNoHorizontalOverflow(page, 'publish-center-mobile-config-filter');
    } finally {
      await signInAdmin(page);
      for (const ruleset of rulesets) {
        await page.request.delete(`/api/rulesets/${ruleset.id}`, { headers: JSON_HEADERS }).catch(() => {});
      }
      if (templateId) {
        const pubsRes = await page.request.get(`/api/publications?templateId=${templateId}`);
        if (pubsRes.ok()) {
          const leftover = (await pubsRes.json()) as { publications: Array<{ id: string }> };
          for (const publication of leftover.publications) {
            await page.request.delete(`/api/publications/${publication.id}`, { headers: JSON_HEADERS }).catch(() => {});
          }
        }
        await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS }).catch(() => {});
      }
    }
  });
});
