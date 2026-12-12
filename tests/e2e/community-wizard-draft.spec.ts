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
  meta: {
    familyId: 'acl4ssr',
    variantId: 'acl4ssr-online-mini',
    assetKind: 'converter',
    sourceClass: 'remote',
    canBrowse: true,
    canPreview: true,
    canCreate: true,
  },
} as const;

test.describe('C3a2a Community 3-Step Wizard Draft Persistence', () => {
  test('persists starter, name, clients (with Class C notice), subscription across reload, back navigation, and prevents duplicate creation on refresh', async ({
    page,
  }) => {
    await signInAdmin(page);

    let createCalls = 0;
    let createPubCalls = 0;
    let bindSlotCalls = 0;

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

    const mockPublication = {
      id: 'pub-wizard-mock',
      slug: 'cw-acl4ssr-online-mini-00000001',
      templateId: 'tpl-wizard-mock',
      templateName: 'My Persistent ACL',
      templateSlug: 'acl4ssr-online-mini',
      templateCurrentVersion: 1,
      effectiveVersion: 1,
      clients: ['mihomo', 'loon'],
      access: 'token',
      effectiveOutput: 'full',
      experimentalFullConfig: false,
      slots: [{ id: 'slot-1', name: 'Primary', excludeInfo: true }],
      bindings: [
        {
          publicationId: 'pub-wizard-mock',
          slotId: 'slot-1',
          maskedUrl: 'https://sub.example.com/…',
          bound: true,
          needsRebind: false,
        },
      ],
      sessionSecretConfigured: true,
      links: [
        {
          client: 'mihomo',
          label: 'mihomo',
          fileName: 'mihomo.yaml',
          supported: true,
          url: `${E2E_ORIGIN}/t/test-token/cw-acl4ssr-online-mini-00000001/mihomo.yaml`,
        },
        {
          client: 'loon',
          label: 'Loon',
          fileName: 'loon.conf',
          supported: true,
          url: `${E2E_ORIGIN}/t/test-token/cw-acl4ssr-online-mini-00000001/loon.conf`,
        },
      ],
    };

    await page.route('**/api/publications/*/slots/*', async (route) => {
      bindSlotCalls += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          binding: {
            publicationId: 'pub-wizard-mock',
            slotId: 'slot-1',
            maskedUrl: 'https://sub.example.com/…',
            bound: true,
            needsRebind: false,
          },
        }),
      });
    });

    await page.route('**/api/publications/pub-wizard-mock', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ publication: mockPublication, ruleTokenConfigured: true }),
      });
    });

    await page.route('**/api/publications**', async (route) => {
      if (new URL(route.request().url()).pathname !== '/api/publications') {
        await route.fallback();
        return;
      }
      if (route.request().method() === 'POST') {
        createPubCalls += 1;
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            publication: { ...mockPublication, bindings: [] },
            ruleTokenConfigured: true,
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          publications: [],
          total: 0,
          nextCursor: null,
          hasMore: false,
          sessionSecretConfigured: true,
          ruleTokenConfigured: true,
        }),
      });
    });

    await page.goto('/admin/templates/new?app=clash-verge-rev&catalog=converter');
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
    await expect(page.getByTestId('community-wizard-access-section')).toBeVisible();
    // Secret token must not be echoed in summary text
    const subSummary = await page.getByTestId('community-wizard-confirm-subscription').innerText();
    expect(subSummary).not.toContain('my-secret-token');

    // Back to Step 2 -> draft preserved
    await page.getByTestId('community-wizard-confirm-back-btn').click();
    await expect(page.getByTestId('community-wizard-step-bind')).toBeVisible();
    await expect(page.getByTestId('community-wizard-template-name-input')).toHaveValue('My Persistent ACL');

    // Forward to Step 3 and create template + publication + binding
    await page.getByTestId('community-wizard-bind-next-btn').click();
    await page.getByTestId('community-wizard-create-btn').click();
    await expect(page.getByTestId('community-wizard-created-banner')).toHaveAttribute(
      'data-template-id',
      'tpl-wizard-mock',
    );
    expect(createCalls).toBe(1);
    expect(createPubCalls).toBe(1);
    expect(bindSlotCalls).toBe(1);

    // Refresh after creation -> result remains restored via publicationId, no duplicate creation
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
    expect(createPubCalls).toBe(1);
    expect(bindSlotCalls).toBe(1);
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

    await page.route('**/api/publications/*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          publication: {
            id: 'pub-wizard-delayed',
            slug: 'cw-acl4ssr-delayed',
            templateId: 'tpl-wizard-delayed',
            templateName: 'Delayed Template',
            templateSlug: 'acl4ssr-online-mini',
            templateCurrentVersion: 1,
            effectiveVersion: 1,
            clients: ['mihomo'],
            access: 'token',
            effectiveOutput: 'full',
            experimentalFullConfig: false,
            slots: [],
            bindings: [],
            sessionSecretConfigured: true,
            links: [],
          },
          ruleTokenConfigured: true,
        }),
      });
    });

    await page.route('**/api/publications**', async (route) => {
      if (new URL(route.request().url()).pathname !== '/api/publications') {
        await route.fallback();
        return;
      }
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            publication: {
              id: 'pub-wizard-delayed',
              slug: 'cw-acl4ssr-delayed',
              templateId: 'tpl-wizard-delayed',
              templateName: 'Delayed Template',
              templateSlug: 'acl4ssr-online-mini',
              templateCurrentVersion: 1,
              effectiveVersion: 1,
              clients: ['mihomo'],
              access: 'token',
              effectiveOutput: 'full',
              experimentalFullConfig: false,
              slots: [],
              bindings: [],
              sessionSecretConfigured: true,
              links: [],
            },
            ruleTokenConfigured: true,
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          publications: [],
          total: 0,
          nextCursor: null,
          hasMore: false,
          sessionSecretConfigured: true,
          ruleTokenConfigured: true,
        }),
      });
    });

    await page.goto('/admin/templates/new?app=clash-verge-rev&catalog=converter');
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
