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

const IMPORT_MOCK_ITEM = {
  id: 'acl4ssr-online-mini',
  kind: 'import',
  name: 'ACL4SSR Online Mini',
  source: 'acl4ssr',
  author: 'ACL4SSR',
  repositoryUrl: 'https://github.com/ACL4SSR/ACL4SSR',
  homepageUrl: 'https://github.com/ACL4SSR/ACL4SSR/blob/master/Clash/config/ACL4SSR_Online_Mini.ini',
  rawUrl: 'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/config/ACL4SSR_Online_Mini.ini',
  format: 'acl4ssr-ini',
  spdx: 'CC-BY-SA-4.0',
  attributionNote: 'Indexed by remote metadata only under upstream CC-BY-SA-4.0.',
  summary: {
    'zh-CN': 'ACL4SSR 精简在线分流配置，保留基础国内外分流与常用策略组。',
    en: 'Compact ACL4SSR online profile with core domestic/international split.',
  },
  tier: 'simple',
  groupMode: 'select',
  order: 10,
} as const;

test.describe('C3a2a Community 3-Step Wizard Draft Persistence', () => {
  test('persists starter, name, clients (with Class C notice), subscription across reload, back navigation, and prevents duplicate creation on refresh', async ({
    page,
  }) => {
    await signInAdmin(page);

    let createCalls = 0;

    await page.route('**/api/community-templates**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [IMPORT_MOCK_ITEM], total: 1 }),
      });
    });

    await page.route('**/api/templates/from-community', async (route) => {
      createCalls += 1;
      const body = route.request().postDataJSON() as { catalogId?: string; name?: string };
      expect(body.catalogId).toBe('acl4ssr-online-mini');
      expect(body.name).toBe('My Persistent ACL');
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          template: {
            id: 'tpl-wizard-mock',
            slug: 'acl4ssr-online-mini',
            name: body.name ?? 'ACL4SSR Online Mini',
          },
        }),
      });
    });

    await page.goto('/admin/templates/new');
    await expect(page.getByTestId('community-wizard')).toBeVisible();
    await expect(page.getByTestId('community-wizard-step-start')).toBeVisible();

    // Step 1 -> Step 2
    await page.getByTestId('plaza-select-btn-acl4ssr-online-mini').click();
    await expect(page.getByTestId('community-wizard-step-bind')).toBeVisible();

    // Rename template, toggle Class C client (Loon), fill subscription
    await page.getByTestId('community-wizard-template-name-input').fill('My Persistent ACL');
    await page.getByTestId('community-wizard-client-loon').click();
    await expect(page.getByTestId('community-wizard-class-c-notice')).toBeVisible();

    await page.getByTestId('community-wizard-sub-name-input').fill('Main Airport');
    await page
      .getByTestId('community-wizard-sub-url-input')
      .fill('https://sub.example.com/api/v1/client/subscribe?token=my-secret-token');

    // Reload browser -> all draft fields must restore on Step 2
    await page.reload();
    await expect(page.getByTestId('community-wizard-step-bind')).toBeVisible();
    await expect(page.getByTestId('community-wizard-template-name-input')).toHaveValue('My Persistent ACL');
    await expect(page.getByTestId('community-wizard-client-loon')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('community-wizard-class-c-notice')).toBeVisible();
    await expect(page.getByTestId('community-wizard-sub-name-input')).toHaveValue('Main Airport');
    await expect(page.getByTestId('community-wizard-sub-url-input')).toHaveValue(
      'https://sub.example.com/api/v1/client/subscribe?token=my-secret-token',
    );

    // Advance to Step 3 (Confirm)
    await page.getByTestId('community-wizard-bind-next-btn').click();
    await expect(page.getByTestId('community-wizard-step-confirm')).toBeVisible();
    await expect(page.getByTestId('community-wizard-confirm-name')).toHaveText('My Persistent ACL');
    await expect(page.getByTestId('community-wizard-c3a2b-notice')).toBeVisible();
    // Secret token must not be echoed in summary text
    const subSummary = await page.getByTestId('community-wizard-confirm-subscription').innerText();
    expect(subSummary).not.toContain('my-secret-token');

    // Back to Step 2 -> draft preserved
    await page.getByTestId('community-wizard-confirm-back-btn').click();
    await expect(page.getByTestId('community-wizard-step-bind')).toBeVisible();
    await expect(page.getByTestId('community-wizard-template-name-input')).toHaveValue('My Persistent ACL');

    // Forward to Step 3 and create template
    await page.getByTestId('community-wizard-bind-next-btn').click();
    await page.getByTestId('community-wizard-create-btn').click();
    await expect(page.getByTestId('community-wizard-created-banner')).toHaveAttribute(
      'data-template-id',
      'tpl-wizard-mock',
    );
    expect(createCalls).toBe(1);

    // Refresh after creation -> templateId remains recorded, no duplicate creation button
    await page.reload();
    await expect(page.getByTestId('community-wizard-step-confirm')).toBeVisible();
    await expect(page.getByTestId('community-wizard-created-banner')).toHaveAttribute(
      'data-template-id',
      'tpl-wizard-mock',
    );
    await expect(page.getByTestId('community-wizard-create-btn')).toHaveCount(0);
    await expect(page.getByTestId('community-wizard-open-template-link')).toHaveAttribute(
      'href',
      '/admin/templates/tpl-wizard-mock',
    );
    expect(createCalls).toBe(1);
  });

  test('locks step navigation and starter switching while creation request is pending', async ({ page }) => {
    await signInAdmin(page);

    await page.route('**/api/community-templates**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [IMPORT_MOCK_ITEM], total: 1 }),
      });
    });

    await page.route('**/api/templates/from-community', async (route) => {
      const body = route.request().postDataJSON() as { catalogId?: string; name?: string };
      expect(body.catalogId).toBe('acl4ssr-online-mini');
      expect(body.name).toBe('Delayed Template');
      await new Promise((resolve) => setTimeout(resolve, 250));
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          template: {
            id: 'tpl-wizard-delayed',
            slug: 'acl4ssr-online-mini',
            name: body.name ?? 'ACL4SSR Online Mini',
          },
        }),
      });
    });

    await page.goto('/admin/templates/new');
    await page.getByTestId('plaza-select-btn-acl4ssr-online-mini').click();
    await page.getByTestId('community-wizard-template-name-input').fill('Delayed Template');
    await page.getByTestId('community-wizard-bind-next-btn').click();

    await page.getByTestId('community-wizard-create-btn').click();
    await expect(page.getByTestId('community-wizard-step-tab-start')).toBeDisabled();
    await expect(page.getByTestId('community-wizard-step-tab-bind')).toBeDisabled();
    await expect(page.getByTestId('community-wizard-confirm-back-btn')).toBeDisabled();

    await expect(page.getByTestId('community-wizard-created-banner')).toHaveAttribute(
      'data-template-id',
      'tpl-wizard-delayed',
    );
  });
});
