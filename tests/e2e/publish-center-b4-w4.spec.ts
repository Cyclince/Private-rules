import { createHmac } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const SHOT_DIR = join(process.cwd(), '.baseline', 'b4-w4');
const ORIGIN = E2E_ORIGIN;
const JSON_HEADERS = { origin: ORIGIN, 'content-type': 'application/json' };
const BOT_TOKEN = '123456:e2e-test-token';

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

async function signInAdminForCleanup(page: Page) {
  await page.request
    .post('/api/auth/login', {
      data: { password: 'e2e-password' },
      headers: JSON_HEADERS,
    })
    .catch(() => {});
}

function buildSignedInitData(userId: number, suffix: string): string {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: `e2e-b2-${userId}-${Date.now()}-${suffix}`,
    user: JSON.stringify({ id: userId, first_name: 'B2MiniApp', username: `b2_${userId}` }),
  });
  const check = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  params.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
  return params.toString();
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
  await page.getByTestId('template-mode-simple').click();
  await expect(page.getByTestId('template-mode-switch')).toHaveAttribute('data-mode', 'simple');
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

test.describe('B4-W4 / B2 publish center: split by object kind and template publication detail', () => {
  test('splits rulesets and publications by URL kind, enters separate details, handles focus/ruleset/publish aliases, and fits 390px', async ({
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
      // 1. /subscriptions defaults to ruleset category without global app selector
      // ------------------------------------------------------------------
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/admin/subscriptions');
      await expect(page).toHaveURL(/\/admin\/subscriptions\/?$/);
      await expect(page.getByTestId('subscriptions-page')).toContainText('发布中心');
      await expect(page.getByTestId('publish-kind-tab-ruleset')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('subscriptions-app-selector')).toHaveCount(0);
      await expect(page.getByTestId('publish-filter-app-group')).toHaveCount(0);
      await expect(page.getByTestId('publish-grid')).toBeVisible();

      await expect(page.getByTestId(`subscription-card-${privateRuleset.id}`)).toBeVisible();
      await expect(page.getByTestId(`subscription-card-${blockedRuleset.id}`)).toBeVisible();
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toHaveCount(0);
      await page.screenshot({ path: join(SHOT_DIR, 'publish-center-desktop.png'), fullPage: true });

      // ------------------------------------------------------------------
      // 2. Switching to template publications category updates URL `kind=config` and keeps per-category search/status/sort
      // ------------------------------------------------------------------
      await page.getByTestId('publish-search-input').fill(privateName);
      await expect(page.getByTestId(`subscription-card-${privateRuleset.id}`)).toBeVisible();
      await expect(page.getByTestId(`subscription-card-${blockedRuleset.id}`)).toHaveCount(0);

      await page.getByTestId('publish-kind-tab-config').click();
      await expect(page).toHaveURL(/\/admin\/subscriptions\?kind=config/);
      await expect(page.getByTestId('publish-kind-tab-config')).toHaveAttribute('aria-selected', 'true');
      // Config category is NOT filtered by the ruleset search query.
      await expect(page.getByTestId('publish-search-input')).toHaveValue('');
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toBeVisible();
      await expect(page.getByTestId(`publication-card-${disabledPublicationId}`)).toBeVisible();
      await expect(page.getByTestId(`subscription-card-${privateRuleset.id}`)).toHaveCount(0);
      // Summary cards do not spread all client links on the list page.
      await expect(page.getByTestId(`publication-copy-${tokenPublicationId}-mihomo`)).toHaveCount(0);

      // Switching back to ruleset preserves its search query, then clear it.
      await page.getByTestId('publish-kind-tab-ruleset').click();
      await expect(page.getByTestId('publish-search-input')).toHaveValue(privateName);
      await expect(page.getByTestId(`subscription-card-${blockedRuleset.id}`)).toHaveCount(0);
      await page.getByTestId('publish-search-input').fill('');
      await page.getByTestId('publish-kind-tab-config').click();

      // Search & status filter inside config category
      await page.getByTestId('publish-search-input').fill(`w4-paused-${suffix}`);
      await expect(page.getByTestId(`publication-card-${disabledPublicationId}`)).toBeVisible();
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toHaveCount(0);
      await page.getByTestId('publish-search-input').fill('');

      await page.getByTestId('publish-filter-status-disabled').click();
      await expect(page.getByTestId(`publication-card-${disabledPublicationId}`)).toBeVisible();
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toHaveCount(0);
      await page.screenshot({ path: join(SHOT_DIR, 'publish-center-filter-disabled.png'), fullPage: true });

      await page.getByTestId('publish-filter-status-error').click();
      await expect(page.getByTestId('publish-empty')).toBeVisible();
      await page.getByTestId('publish-filter-reset').click();
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toBeVisible();

      // Browser Back / Forward / Reload restore category from URL
      await page.goBack();
      await expect(page).toHaveURL(/\/admin\/subscriptions\?kind=ruleset/);
      await expect(page.getByTestId('publish-kind-tab-ruleset')).toHaveAttribute('aria-selected', 'true');
      await page.goForward();
      await expect(page).toHaveURL(/\/admin\/subscriptions\?kind=config/);
      await expect(page.getByTestId('publish-kind-tab-config')).toHaveAttribute('aria-selected', 'true');
      await page.reload();
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toBeVisible();

      // ------------------------------------------------------------------
      // 3. Ruleset detail: app selection, copy, QR
      // ------------------------------------------------------------------
      await page.getByTestId('publish-kind-tab-ruleset').click();
      await expect(page.getByTestId(`subscription-policy-badge-${privateRuleset.id}`)).toHaveText('私密');
      await expect(page.getByTestId(`subscription-policy-badge-${blockedRuleset.id}`)).toHaveText('禁止访问');
      await page.getByTestId(`subscription-card-${privateRuleset.id}`).click();
      await expect(page).toHaveURL(new RegExp(`/admin/subscriptions/${privateRuleset.id}`));

      await page.getByTestId('app-option-clash-verge-rev').click();
      await expect(page.getByTestId('subscription-app-selector-current')).toHaveText('Clash Verge Rev');
      await page.getByTestId('copy-subscription-link-app').click();
      expect((await copiedTexts(page)).at(-1)).toBe(expectedClashVergeUrl);

      const rulesetQr = page.getByTestId('qr-subscription-link-app');
      await expect(rulesetQr).toBeEnabled();
      await rulesetQr.click();
      await expect(page.getByTestId('qr-code-dialog')).toBeVisible();
      await expect(page.getByTestId('qr-code-url')).toHaveText(expectedClashVergeUrl!);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('qr-code-dialog')).toBeHidden();

      await page.goto(`/admin/subscriptions/${blockedRuleset.id}`);
      await expect(page.getByTestId('subscription-links-disabled')).toBeVisible();

      // ------------------------------------------------------------------
      // 4. Template publication detail: /subscriptions/publications/$id
      // ------------------------------------------------------------------
      await page.goto(`/admin/subscriptions?kind=config`);
      await page.getByTestId(`publication-card-${tokenPublicationId}`).click();
      await expect(page).toHaveURL(new RegExp(`/admin/subscriptions/publications/${tokenPublicationId}`));
      await expect(page.getByTestId('publication-detail-page')).toBeVisible();
      await expect(page.getByTestId('publication-app-link-url')).toHaveText(expectedMihomoUrl!);

      await page.getByTestId('publication-copy-app').click();
      expect((await copiedTexts(page)).at(-1)).toBe(expectedMihomoUrl);

      await page.getByTestId('publication-qr-app').click();
      await expect(page.getByTestId('qr-code-dialog')).toBeVisible();
      await expect(page.getByTestId('qr-code-url')).toHaveText(expectedMihomoUrl!);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('qr-code-dialog')).toBeHidden();

      // Paused publication shows disabled notice and restores link when switched back to token.
      await page.goto(`/admin/subscriptions/publications/${disabledPublicationId}`);
      await expect(page.getByTestId('publication-detail-status')).toContainText('停用');
      await expect(page.getByTestId('publication-links-disabled')).toBeVisible();
      await expect(page.getByTestId('publication-copy-app')).toHaveCount(0);
      await page.getByTestId('publication-access-select').selectOption('token');
      await expect(page.getByTestId('publication-copy-app')).toBeEnabled();
      await expect(page.getByTestId('publication-detail-status')).toContainText('启用');

      // ------------------------------------------------------------------
      // 5. Template output tab -> ?focus= resolves to config category without pulling back manual tab switches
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
      await expect(page).toHaveURL(new RegExp(`/admin/subscriptions\\?.*focus=${tokenPublicationId}`));
      await expect(page.getByTestId('publish-kind-tab-config')).toHaveAttribute('aria-selected', 'true');
      const focusedCard = page.locator(`[data-publish-id="${tokenPublicationId}"]`);
      await expect(focusedCard).toBeVisible();
      await expect(focusedCard).toHaveAttribute('data-highlighted', 'true');

      // Manual switch to ruleset must NOT be pulled back to config by old focus.
      await page.getByTestId('publish-kind-tab-ruleset').click();
      await expect(page).toHaveURL(/\/admin\/subscriptions\?kind=ruleset/);
      await expect(page.getByTestId('publish-kind-tab-ruleset')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId(`subscription-card-${privateRuleset.id}`)).toBeVisible();

      // ?ruleset= highlights a ruleset card on the ruleset category.
      await page.goto(`/admin/subscriptions?ruleset=${privateRuleset.id}`);
      await expect(page.getByTestId(`subscription-card-${privateRuleset.id}`)).toBeVisible();
      await expect(page.locator(`[data-publish-id="${privateRuleset.id}"]`)).toHaveAttribute(
        'data-highlighted',
        'true',
      );

      // ------------------------------------------------------------------
      // 6. /publish alias and invalid ?app= sanitization
      // ------------------------------------------------------------------
      await page.goto('/admin/publish');
      await expect(page).toHaveURL(/\/admin\/subscriptions$/);
      await page.goto(`/admin/publish?focus=${tokenPublicationId}`);
      await expect(page).toHaveURL(new RegExp(`/admin/subscriptions\\?.*focus=${tokenPublicationId}`));
      await expect(page.getByTestId(`publication-card-${tokenPublicationId}`)).toBeVisible();

      await page.goto('/admin/subscriptions?app=not-a-real-app');
      await page.getByTestId('publish-kind-tab-config').click();
      await expect(page).toHaveURL(/\/admin\/subscriptions\?kind=config$/);

      // ------------------------------------------------------------------
      // 7. 390px: both categories stay inside the viewport
      // ------------------------------------------------------------------
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await expect(page.getByTestId('publish-grid')).toBeVisible();
      await expectNoHorizontalOverflow(page, 'publish-center-mobile-config');
      await page.screenshot({ path: join(SHOT_DIR, 'publish-center-mobile.png'), fullPage: true });
      await page.getByTestId('publish-kind-tab-ruleset').click();
      await expect(page.getByTestId(`subscription-card-${privateRuleset.id}`)).toBeVisible();
      await expectNoHorizontalOverflow(page, 'publish-center-mobile-ruleset');
    } finally {
      await signInAdminForCleanup(page);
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

  test('template publication detail: app switching & browser back, 390px, ID isolation, bound public restriction, Telegram read-only, and missing token guard', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await installClipboardSpy(page);
    await signInAdmin(page);

    const suffix = Date.now().toString(36);
    let rulesetId: string | null = null;
    let templateId: string | null = null;
    let publicationId: string | null = null;

    try {
      const ruleset = await createRuleset(page, `B2-Iso-${suffix}`, 'private');
      rulesetId = ruleset.id;

      const tplRes = await page.request.post('/api/templates', {
        data: { name: `B2 模板 ${suffix}`, starterTier: 'light' },
        headers: JSON_HEADERS,
      });
      expect(tplRes.status()).toBe(201);
      templateId = ((await tplRes.json()) as { template: { id: string } }).template.id;

      const pubRes = await page.request.post('/api/publications', {
        data: {
          slug: `b2-detail-${suffix}`,
          templateId,
          clients: ['mihomo', 'shadowrocket'],
          access: 'token',
        },
        headers: JSON_HEADERS,
      });
      expect(pubRes.status()).toBe(201);
      const pubPayload = (await pubRes.json()) as {
        publication: { id: string; links: Array<{ client: string; url: string | null }> };
      };
      publicationId = pubPayload.publication.id;
      const mihomoUrl = pubPayload.publication.links.find((l) => l.client === 'mihomo')?.url;
      const shadowrocketUrl = pubPayload.publication.links.find((l) => l.client === 'shadowrocket')?.url;
      expect(mihomoUrl).toBeTruthy();
      expect(shadowrocketUrl).toBeTruthy();

      // 1. Cross-object ID isolation: ruleset route never renders a publication, and vice versa.
      await page.goto(`/admin/subscriptions/${publicationId}`);
      await expect(page.getByTestId('subscription-not-found')).toBeVisible();
      await page.goto(`/admin/subscriptions/publications/${rulesetId}`);
      await expect(page.getByTestId('publication-not-found')).toBeVisible();

      // 2. App switching on template publication detail + browser Back/Forward/Reload
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/admin/subscriptions?kind=config&app=clash-verge-rev`);
      await page.getByTestId(`publication-card-${publicationId}`).click();
      await expect(page).toHaveURL(
        new RegExp(`/admin/subscriptions/publications/${publicationId}\\?app=clash-verge-rev`),
      );
      await expect(page.getByTestId('publication-app-link-title')).toHaveText('Clash Verge Rev');
      await expect(page.getByTestId('publication-app-link-url')).toHaveText(mihomoUrl!);

      // Switch to Shadowrocket via published client tab
      await page.getByTestId('publication-client-tab-shadowrocket').click();
      await expect(page).toHaveURL(new RegExp(`/admin/subscriptions/publications/${publicationId}\\?app=shadowrocket`));
      await expect(page.getByTestId('publication-app-link-title')).toHaveText('Shadowrocket');
      await expect(page.getByTestId('publication-app-link-url')).toHaveText(shadowrocketUrl!);
      await expect(page.getByTestId('publication-app-howto')).toContainText('Shadowrocket');

      // Reload keeps Shadowrocket from URL
      await page.reload();
      await expect(page.getByTestId('publication-app-link-title')).toHaveText('Shadowrocket');

      // Browser Back restores Clash Verge Rev; Back again restores config list
      await page.goBack();
      await expect(page).toHaveURL(
        new RegExp(`/admin/subscriptions/publications/${publicationId}\\?app=clash-verge-rev`),
      );
      await expect(page.getByTestId('publication-app-link-title')).toHaveText('Clash Verge Rev');
      await page.goBack();
      await expect(page).toHaveURL(/\/admin\/subscriptions\?kind=config&app=clash-verge-rev/);

      // Re-enter detail from the config list; AppSelector only offers apps matching this publication's clients.
      await page.getByTestId(`publication-card-${publicationId}`).click();
      await expect(page).toHaveURL(
        new RegExp(`/admin/subscriptions/publications/${publicationId}\\?app=clash-verge-rev`),
      );
      await page.getByTestId('publication-app-selector-toggle').click();
      await page.getByTestId('app-picker-view-family').click();
      await expect(page.getByTestId('app-option-clash-verge-rev')).toBeVisible();
      await expect(page.getByTestId('app-option-shadowrocket')).toBeVisible();
      await expect(page.getByTestId('app-option-loon')).toHaveCount(0);

      // Explicit URL selection of an unpublished app shows unavailable instead of silently falling back
      for (const unpublished of ['homeproxy', 'loon', 'unknown-app']) {
        await page.goto(`/admin/subscriptions/publications/${publicationId}?app=${unpublished}`);
        await expect(page.getByTestId('publication-app-unavailable')).toBeVisible();
        await expect(page.getByTestId('publication-app-link')).toHaveCount(0);
        await expect(page.getByTestId('publication-copy-app')).toHaveCount(0);
      }

      // 3. 390px mobile layout check on publication detail
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/admin/subscriptions/publications/${publicationId}?app=clash-verge-rev`);
      await expect(page.getByTestId('publication-app-link')).toBeVisible();
      await expectNoHorizontalOverflow(page, 'publication-detail-mobile');

      // 4. Bound node subscription disallows `public` access option
      const bindRes = await page.request.put(`/api/publications/${publicationId}/slots/slot-main`, {
        data: { subscriptionUrl: 'https://example.com/airport-sub' },
        headers: JSON_HEADERS,
      });
      expect(bindRes.status()).toBe(200);
      await page.reload();
      await expect(page.getByTestId('publication-bindings-notice')).toBeVisible();
      const optionValues = await page
        .getByTestId('publication-access-select')
        .locator('option')
        .evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value));
      expect(optionValues).toEqual(['token', 'disabled']);

      // 5. Missing RULE_TOKEN cannot copy / shows disabled state
      await page.route(`**/api/publications/${publicationId}`, async (route) => {
        const response = await route.fetch();
        const json = (await response.json()) as {
          publication: { links: Array<{ client: string; url: string | null }> };
          ruleTokenConfigured: boolean;
        };
        json.ruleTokenConfigured = false;
        json.publication.links = json.publication.links.map((link) => ({ ...link, url: null }));
        await route.fulfill({ response, json });
      });
      await page.reload();
      await expect(page.getByTestId('publication-links-disabled')).toBeVisible();
      await expect(page.getByTestId('publication-copy-app')).toHaveCount(0);
      await page.unroute(`**/api/publications/${publicationId}`);

      // 6. Telegram session renders read-only access state
      await page.request.post('/api/auth/logout', { headers: JSON_HEADERS, data: {} });
      const tgLogin = await page.request.post('/api/telegram/session', {
        data: { initData: buildSignedInitData(2001, 'b2pub') },
        headers: JSON_HEADERS,
      });
      expect(tgLogin.status()).toBe(201);

      await page.goto(`/admin/subscriptions/publications/${publicationId}?app=clash-verge-rev`);
      await expect(page.getByTestId('publication-access-select')).toHaveCount(0);
      await expect(page.getByTestId('publication-access-readonly')).toBeVisible();
      await expect(page.getByTestId('publication-telegram-readonly-notice')).toBeVisible();
    } finally {
      await signInAdminForCleanup(page);
      if (rulesetId) await page.request.delete(`/api/rulesets/${rulesetId}`, { headers: JSON_HEADERS }).catch(() => {});
      if (publicationId) {
        await page.request.delete(`/api/publications/${publicationId}`, { headers: JSON_HEADERS }).catch(() => {});
      }
      if (templateId)
        await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS }).catch(() => {});
    }
  });
});
