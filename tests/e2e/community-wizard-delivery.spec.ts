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

test.describe('Community 3-Step Wizard Delivery & Idempotency', () => {
  test('delivers selectedClients, custom name, JSON-only slot binding, Class C notice, and server links; clears draft only after success', async ({
    page,
  }) => {
    await signInAdmin(page);

    let capturedTemplateBody: Record<string, unknown> | null = null;
    let capturedPubBody: Record<string, unknown> | null = null;
    let capturedSlotBody: Record<string, unknown> | null = null;
    let capturedSlotQuery = '';

    await page.route('**/api/community-templates**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [IMPORT_MOCK_ITEM], total: 1 }),
      });
    });

    await page.route('**/api/templates/from-community', async (route) => {
      capturedTemplateBody = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          template: {
            id: 'tpl-deliv-1',
            slug: 'acl4ssr-online-mini',
            name: 'Custom Delivery ACL',
          },
        }),
      });
    });

    const serverLinks = [
      {
        client: 'mihomo',
        label: 'mihomo',
        fileName: 'mihomo.yaml',
        supported: true,
        url: `${E2E_ORIGIN}/t/real-tok/cw-acl4ssr-1111/mihomo.yaml`,
      },
      {
        client: 'quantumult-x',
        label: 'Quantumult X',
        fileName: 'qx.conf',
        supported: true,
        url: `${E2E_ORIGIN}/t/real-tok/cw-acl4ssr-1111/qx.conf`,
      },
    ];

    const pubBase = {
      id: 'pub-deliv-1',
      slug: 'cw-acl4ssr-1111',
      templateId: 'tpl-deliv-1',
      templateName: 'Custom Delivery ACL',
      templateSlug: 'acl4ssr-online-mini',
      templateCurrentVersion: 1,
      effectiveVersion: 1,
      clients: ['mihomo', 'quantumult-x'],
      access: 'token',
      effectiveOutput: 'full',
      experimentalFullConfig: false,
      slots: [{ id: 'slot-main', name: 'Primary Slot', excludeInfo: true }],
      bindings: [],
      sessionSecretConfigured: true,
      links: serverLinks,
    };

    await page.route('**/api/publications/pub-deliv-1/slots/slot-main', async (route) => {
      capturedSlotQuery = new URL(route.request().url()).search;
      capturedSlotBody = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          binding: {
            publicationId: 'pub-deliv-1',
            slotId: 'slot-main',
            maskedUrl: 'https://airport.example.com/…',
            bound: true,
            needsRebind: false,
          },
        }),
      });
    });

    await page.route('**/api/publications/pub-deliv-1', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          publication: {
            ...pubBase,
            bindings: [
              {
                publicationId: 'pub-deliv-1',
                slotId: 'slot-main',
                maskedUrl: 'https://airport.example.com/…',
                bound: true,
                needsRebind: false,
              },
            ],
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
        capturedPubBody = route.request().postDataJSON() as Record<string, unknown>;
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ publication: pubBase, ruleTokenConfigured: true }),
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
    await page.getByTestId('community-wizard-template-name-input').fill('Custom Delivery ACL');
    await page.getByTestId('community-wizard-client-quantumult-x').click();
    await page
      .getByTestId('community-wizard-sub-url-input')
      .fill('https://airport.example.com/api/v1/sub?token=super-secret-sub');

    await page.getByTestId('community-wizard-bind-next-btn').click();
    await expect(page.getByTestId('community-wizard-confirm-class-c-notice')).toBeVisible();

    await page.getByTestId('community-wizard-create-btn').click();

    await expect(page.getByTestId('community-wizard-created-banner')).toHaveAttribute(
      'data-publication-id',
      'pub-deliv-1',
    );
    await expect(page.getByTestId('community-wizard-class-c-done-notice')).toBeVisible();
    await expect(page.getByTestId('wizard-done-url-mihomo')).toHaveText(
      `${E2E_ORIGIN}/t/real-tok/cw-acl4ssr-1111/mihomo.yaml`,
    );
    await expect(page.getByTestId('wizard-done-url-quantumult-x')).toHaveText(
      `${E2E_ORIGIN}/t/real-tok/cw-acl4ssr-1111/qx.conf`,
    );
    await expect(page.getByTestId('community-wizard-open-template-link')).toHaveAttribute(
      'href',
      '/admin/templates/tpl-deliv-1',
    );

    // Verify API payloads & security boundaries
    expect(capturedTemplateBody).toMatchObject({
      catalogId: 'acl4ssr-online-mini',
      name: 'Custom Delivery ACL',
    });
    expect(String(capturedTemplateBody?.slug ?? '')).toMatch(/^cwt-acl4ssr-online-mini-[0-9a-f]{8}$/);
    expect(capturedPubBody?.clients).toEqual(['mihomo', 'quantumult-x']);
    expect(capturedPubBody?.access).toBe('token');
    expect(capturedSlotQuery).toBe('');
    expect(capturedSlotBody).toEqual({
      subscriptionUrl: 'https://airport.example.com/api/v1/sub?token=super-secret-sub',
    });

    // Original draft (with secret URL) must be cleared after full success, while URL/result restores on reload
    const draftAfterDone = await page.evaluate(() =>
      window.sessionStorage.getItem('private-rules:community-wizard-draft'),
    );
    expect(draftAfterDone).toBeNull();

    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toContain('super-secret-sub');

    await page.reload();
    await expect(page.getByTestId('wizard-done-url-mihomo')).toHaveText(
      `${E2E_ORIGIN}/t/real-tok/cw-acl4ssr-1111/mihomo.yaml`,
    );
  });

  test('requires explicit public confirmation when RULE_TOKEN is unconfigured and supports skipping subscription', async ({
    page,
  }) => {
    await signInAdmin(page);

    let capturedAccess: unknown = null;
    let slotBindCalls = 0;

    await page.route('**/api/community-templates**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [IMPORT_MOCK_ITEM], total: 1 }),
      });
    });

    await page.route('**/api/templates/from-community', async (route) => {
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          template: { id: 'tpl-pub-1', slug: 'acl4ssr', name: 'Public Skipped ACL' },
        }),
      });
    });

    await page.route('**/api/publications/*/slots/*', async (route) => {
      slotBindCalls += 1;
      await route.fulfill({ status: 200, body: '{}' });
    });

    const publicPub = {
      id: 'pub-public-1',
      slug: 'cw-acl4ssr-pub1',
      templateId: 'tpl-pub-1',
      templateName: 'Public Skipped ACL',
      templateSlug: 'acl4ssr',
      templateCurrentVersion: 1,
      effectiveVersion: 1,
      clients: ['mihomo'],
      access: 'public',
      effectiveOutput: 'full',
      experimentalFullConfig: false,
      slots: [{ id: 'slot-1', name: 'Primary', excludeInfo: true }],
      bindings: [],
      sessionSecretConfigured: true,
      links: [
        {
          client: 'mihomo',
          label: 'mihomo',
          fileName: 'mihomo.yaml',
          supported: true,
          url: `${E2E_ORIGIN}/p/cw-acl4ssr-pub1/mihomo.yaml`,
        },
      ],
    };

    await page.route('**/api/publications/pub-public-1', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ publication: publicPub, ruleTokenConfigured: false }),
      });
    });

    await page.route('**/api/publications**', async (route) => {
      if (new URL(route.request().url()).pathname !== '/api/publications') {
        await route.fallback();
        return;
      }
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        capturedAccess = body.access;
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ publication: publicPub, ruleTokenConfigured: false }),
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
          ruleTokenConfigured: false,
        }),
      });
    });

    await page.goto('/admin/templates/new?app=clash-verge-rev&catalog=converter');
    await page.getByTestId('plaza-select-btn-acl4ssr-online-mini').click();
    await page.getByTestId('community-wizard-skip-sub-checkbox').check();
    await page.getByTestId('community-wizard-bind-next-btn').click();

    await expect(page.getByTestId('community-wizard-rule-token-missing-banner')).toBeVisible();
    await expect(page.getByTestId('community-wizard-access-token')).toBeChecked();
    await expect(page.getByTestId('community-wizard-create-btn')).toBeDisabled();

    // Selecting public requires explicit confirmation before create button enables
    await page.getByTestId('community-wizard-access-public').check();
    await expect(page.getByTestId('community-wizard-create-btn')).toBeDisabled();

    await page.getByTestId('community-wizard-public-confirm-checkbox').check();
    await expect(page.getByTestId('community-wizard-create-btn')).toBeEnabled();

    await page.getByTestId('community-wizard-create-btn').click();

    await expect(page.getByTestId('community-wizard-skipped-sub-notice')).toBeVisible();
    await expect(page.getByTestId('wizard-done-url-mihomo')).toHaveText(`${E2E_ORIGIN}/p/cw-acl4ssr-pub1/mihomo.yaml`);
    expect(capturedAccess).toBe('public');
    expect(slotBindCalls).toBe(0);
  });

  test('preserves draft and publicationId on slot binding failure, survives refresh, and retries without duplicate creation', async ({
    page,
  }) => {
    await signInAdmin(page);

    let templateCalls = 0;
    let pubCreateCalls = 0;
    let slotBindCalls = 0;

    await page.route('**/api/community-templates**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [IMPORT_MOCK_ITEM], total: 1 }),
      });
    });

    await page.route('**/api/templates/from-community', async (route) => {
      templateCalls += 1;
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          template: { id: 'tpl-retry-1', slug: 'acl4ssr', name: 'Retry ACL' },
        }),
      });
    });

    const retryPub = {
      id: 'pub-retry-1',
      slug: 'cw-acl4ssr-retry1',
      templateId: 'tpl-retry-1',
      templateName: 'Retry ACL',
      templateSlug: 'acl4ssr',
      templateCurrentVersion: 1,
      effectiveVersion: 1,
      clients: ['mihomo'],
      access: 'token',
      effectiveOutput: 'full',
      experimentalFullConfig: false,
      slots: [{ id: 'slot-retry', name: 'Primary', excludeInfo: true }],
      bindings: [],
      sessionSecretConfigured: true,
      links: [
        {
          client: 'mihomo',
          label: 'mihomo',
          fileName: 'mihomo.yaml',
          supported: true,
          url: `${E2E_ORIGIN}/t/tok/cw-acl4ssr-retry1/mihomo.yaml`,
        },
      ],
    };

    await page.route('**/api/publications/pub-retry-1/slots/slot-retry', async (route) => {
      slotBindCalls += 1;
      if (slotBindCalls === 1) {
        await route.fulfill({
          status: 502,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'INTERNAL', error: 'Upstream unavailable' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          binding: {
            publicationId: 'pub-retry-1',
            slotId: 'slot-retry',
            maskedUrl: 'https://airport.example.com/…',
            bound: true,
            needsRebind: false,
          },
        }),
      });
    });

    await page.route('**/api/publications/pub-retry-1', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          publication: {
            ...retryPub,
            bindings: [
              {
                publicationId: 'pub-retry-1',
                slotId: 'slot-retry',
                maskedUrl: 'https://airport.example.com/…',
                bound: true,
                needsRebind: false,
              },
            ],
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
        pubCreateCalls += 1;
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ publication: retryPub, ruleTokenConfigured: true }),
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
    await page
      .getByTestId('community-wizard-sub-url-input')
      .fill('https://airport.example.com/api/v1/sub?token=retry-secret');
    await page.getByTestId('community-wizard-bind-next-btn').click();

    await page.getByTestId('community-wizard-create-btn').click();

    // Binding failed -> partial banner + retry button shown; draft MUST NOT be cleared
    await expect(page.getByTestId('community-wizard-partial-banner')).toHaveAttribute(
      'data-publication-id',
      'pub-retry-1',
    );
    await expect(page.getByTestId('community-wizard-retry-btn')).toBeVisible();
    await expect(page.getByTestId('community-wizard-create-error')).toBeVisible();

    const draftDuringFailure = await page.evaluate(() =>
      window.sessionStorage.getItem('private-rules:community-wizard-draft'),
    );
    expect(draftDuringFailure).not.toBeNull();

    // Reload browser -> partial state and retry button must remain
    await page.reload();
    await expect(page.getByTestId('community-wizard-partial-banner')).toHaveAttribute(
      'data-publication-id',
      'pub-retry-1',
    );
    await expect(page.getByTestId('community-wizard-retry-btn')).toBeVisible();

    // Retry -> only calls bindSlot + getPublication; zero duplicate template/publication creation
    await page.getByTestId('community-wizard-retry-btn').click();
    await expect(page.getByTestId('community-wizard-created-banner')).toHaveAttribute(
      'data-publication-id',
      'pub-retry-1',
    );
    await expect(page.getByTestId('wizard-done-url-mihomo')).toHaveText(
      `${E2E_ORIGIN}/t/tok/cw-acl4ssr-retry1/mihomo.yaml`,
    );

    expect(templateCalls).toBe(1);
    expect(pubCreateCalls).toBe(1);
    expect(slotBindCalls).toBe(2);
  });
});
