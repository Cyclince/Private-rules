import { createHmac } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { SUPPORTED_TEMPLATE_CLIENTS, type TemplateClientId } from '../../src/shared/clients';
import type { CompiledConfigResult, CompatibilityItem } from '../../src/domain/templates/compilers/types';

function buildSignedTelegramInitData(suffix = '') {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: `consistency-tg-${Date.now()}${suffix}`,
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

function makeMockPreview(
  client: TemplateClientId,
  options?: {
    items?: CompatibilityItem[];
    rules?: number;
    ruleProviders?: number;
    skippedRules?: number;
    proxyGroups?: number;
  },
): CompiledConfigResult {
  return {
    client,
    output: 'full',
    contentType: 'text/plain; charset=utf-8',
    extension: '.conf',
    content: `# mock compiled output for ${client}`,
    report: {
      client,
      output: 'full',
      items: options?.items ?? [],
      stats: {
        proxyProviders: client === 'mihomo' || client === 'stash' || client === 'surge' ? 1 : 0,
        inlineProxies: client === 'sing-box' ? 4 : 0,
        proxyGroups: options?.proxyGroups ?? 5,
        ruleProviders: options?.ruleProviders ?? 2,
        rules: options?.rules ?? 18,
        skippedRules: options?.skippedRules ?? 0,
        appliedModules: [],
        skippedModules: [],
      },
    },
  };
}

function makeTemplateFixtures(updatedAt: string) {
  const unknownMrsCard = {
    id: 'card-unknown-mrs',
    name: 'Custom Unknown MRS',
    category: 'other',
    stage: 'proxy-service',
    origin: 'user',
    group: {
      type: 'select',
      candidates: [{ kind: 'builtin', id: 'DIRECT' }],
    },
    matchers: [
      {
        kind: 'remote',
        url: 'https://example.com/sub/private-token-in-path/unknown.mrs?custom_secret=val_999',
        behavior: 'domain',
        format: 'mrs',
      },
    ],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };

  const aetherMrsCard = {
    id: 'card-aether-mrs',
    name: 'Aether Direct',
    category: 'domestic',
    stage: 'direct-domestic',
    origin: 'user',
    group: {
      type: 'select',
      candidates: [{ kind: 'builtin', id: 'DIRECT' }],
    },
    matchers: [
      {
        kind: 'remote',
        url: 'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/rule/Custom_Direct_Domain.mrs',
        behavior: 'domain',
        format: 'mrs',
      },
    ],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };

  const body = {
    version: 1,
    complexity: 'advanced',
    groupMode: 'select',
    emojiPrefix: true,
    output: 'full',
    dns: { mode: 'fake-ip' },
    slots: [{ id: 'slot-main', name: 'Main Airport', excludeInfo: true }],
    pools: [],
    regionGroups: [],
    cards: [
      { cardId: 'card-aether-mrs', enabled: true },
      { cardId: 'card-unknown-mrs', enabled: true },
    ],
    embeddedCards: [aetherMrsCard, unknownMrsCard],
    final: { kind: 'builtin', id: 'DIRECT' },
    modules: [],
  };

  return {
    template: {
      id: 'tpl-consistency-1',
      name: 'Consistency Test Template',
      slug: 'consistency-test',
      description: 'Mock template for 7-client consistency',
      baseKind: 'mihomo-yaml',
      baseSourceUrl: null,
      baseBody: body,
      overlay: [],
      upstreamMeta: null,
      complexity: 'advanced',
      version: 1,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt,
    },
    resolvedBody: body,
    simpleView: {
      template: {
        id: 'tpl-consistency-1',
        name: 'Consistency Test Template',
        slug: 'consistency-test',
        description: 'Mock template for 7-client consistency',
        complexity: 'advanced',
        groupMode: 'select',
        emojiPrefix: true,
        output: 'full',
        baseKind: 'mihomo-yaml',
        upstreamMeta: null,
        updatedAt,
      },
      routing: {
        scenarios: [],
        customItems: [],
        hub: { proxyMode: 'auto' },
      },
      nodes: {
        bound: false,
        subscriptions: [],
        nodeNames: [],
        pools: [],
      },
      modules: [],
      outputs: [],
      ruleTokenConfigured: true,
    },
  };
}

type CapturedPreviewRequest = {
  client: TemplateClientId;
  body: unknown;
};

async function setupMockedTemplatePage(
  page: Page,
  options?: {
    readOnly?: boolean;
    getUpdatedAt?: () => string;
    onPreview?: (client: TemplateClientId, payload: unknown) => Promise<{ status: number; body: unknown }>;
    onWriteAttempt?: (method: string, url: string) => void;
  },
) {
  const getUpdatedAt = options?.getUpdatedAt ?? (() => '2026-12-03T01:00:00.000Z');
  const readOnly = options?.readOnly ?? false;

  await page.route('**/api/auth/me', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        authenticated: true,
        authType: readOnly ? 'telegram' : 'session',
        readOnly,
      }),
    });
  });

  await page.route('**/api/settings', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        settings: {
          locale: 'zh-CN',
          theme: 'system',
          experienceMode: 'beginner',
        },
      }),
    });
  });

  await page.route('**/api/cards**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ cards: [], nextCursor: null }),
    });
  });

  await page.route('**/api/templates/tpl-consistency-1/simple', async (route) => {
    const fixtures = makeTemplateFixtures(getUpdatedAt());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(fixtures.simpleView),
    });
  });

  await page.route('**/api/templates/tpl-consistency-1/modifications', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [], conflicts: [] }),
    });
  });

  await page.route('**/api/templates/tpl-consistency-1', async (route) => {
    const method = route.request().method();
    if (method !== 'GET') {
      options?.onWriteAttempt?.(method, route.request().url());
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'FORBIDDEN' }),
      });
      return;
    }
    const fixtures = makeTemplateFixtures(getUpdatedAt());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ template: fixtures.template, resolvedBody: fixtures.resolvedBody }),
    });
  });

  await page.route('**/api/templates/tpl-consistency-1/preview**', async (route) => {
    const url = new URL(route.request().url());
    const client = (url.searchParams.get('client') ?? 'mihomo') as TemplateClientId;
    const payload = route.request().postDataJSON();
    if (options?.onPreview) {
      const result = await options.onPreview(client, payload);
      await route.fulfill({
        status: result.status,
        contentType: 'application/json',
        body: JSON.stringify(result.body),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ preview: makeMockPreview(client) }),
    });
  });
}

test.describe('Template 7-client consistency matrix (AGY-C3b3a)', () => {
  test('on-demand loads all 7 clients with identical captured saved snapshot, shows diffs, retries, and never leaks URL secrets or fake %', async ({
    page,
  }) => {
    const previewRequests: CapturedPreviewRequest[] = [];
    let qxAttempts = 0;

    await setupMockedTemplatePage(page, {
      onPreview: async (client, payload) => {
        previewRequests.push({ client, body: payload });
        if (client === 'quantumult-x') {
          qxAttempts += 1;
          if (qxAttempts === 1) {
            return {
              status: 500,
              body: { ok: false, code: 'INTERNAL', error: 'Simulated compiler failure' },
            };
          }
        }
        if (client === 'loon') {
          return {
            status: 200,
            body: {
              preview: makeMockPreview(client, {
                rules: 9,
                ruleProviders: 1,
                skippedRules: 2,
                items: [
                  {
                    code: 'UNBOUND_NODE_SLOT',
                    severity: 'warning',
                    message: 'Node slot Main Airport is not bound',
                  },
                  {
                    code: 'UNSUPPORTED_BINARY_RULESET',
                    severity: 'warning',
                    message:
                      'Unknown .mrs skipped for https://example.com/sub/private-token-in-path/unknown.mrs?custom_secret=val_999',
                  },
                ],
              }),
            },
          };
        }
        return {
          status: 200,
          body: { preview: makeMockPreview(client) },
        };
      },
    });

    await page.goto('/admin/templates/tpl-consistency-1?tab=output');
    await expect(page.getByTestId('template-consistency-panel')).toBeVisible();
    await expect(page.getByTestId('consistency-empty-state')).toBeVisible();

    // Must not auto-fetch previews before user clicks Compare.
    expect(previewRequests).toEqual([]);

    await page.getByTestId('consistency-compare-btn').click();
    await expect(page.getByTestId('consistency-table')).toBeVisible();

    for (const client of SUPPORTED_TEMPLATE_CLIENTS) {
      await expect(page.getByTestId(`consistency-row-${client}`)).toBeVisible();
    }

    // All 7 requests must carry the exact same captured saved body & overlay: [] (not empty json: {}).
    expect(previewRequests).toHaveLength(7);
    const expectedSnapshotPayload = JSON.stringify({
      body: makeTemplateFixtures('2026-12-03T01:00:00.000Z').resolvedBody,
      overlay: [],
    });
    for (const req of previewRequests) {
      expect(JSON.stringify(req.body)).toBe(expectedSnapshotPayload);
    }

    // No fake percentage anywhere in the table.
    const tableText = await page.getByTestId('consistency-table').innerText();
    expect(tableText).not.toContain('%');

    // Unknown denominator badge must appear when ruleProviders > 0.
    await expect(page.getByTestId('consistency-unverified-mihomo')).toBeVisible();

    // Failed client shows localized error + retry button; retrying uses the same captured snapshot.
    await expect(page.getByTestId('consistency-error-quantumult-x')).toBeVisible();
    await page.getByTestId('consistency-retry-quantumult-x').click();
    await expect(page.getByTestId('consistency-expand-quantumult-x')).toBeVisible();
    expect(previewRequests).toHaveLength(8);
    expect(JSON.stringify(previewRequests[7].body)).toBe(expectedSnapshotPayload);

    // Expand Loon diff to verify separated node vs rule issues and zero path/query secret leakage in DOM.
    await page.getByTestId('consistency-expand-loon').click();
    const loonDiff = page.getByTestId('consistency-diff-loon');
    await expect(loonDiff).toBeVisible();
    await expect(loonDiff).toContainText('UNBOUND_NODE_SLOT');
    await expect(loonDiff).toContainText('UNSUPPORTED_BINARY_RULESET');

    const panelHtml = await page.getByTestId('template-consistency-panel').innerHTML();
    expect(panelHtml).not.toContain('private-token-in-path');
    expect(panelHtml).not.toContain('custom_secret');
    expect(panelHtml).not.toContain('val_999');

    // Unknown .mrs provides replaceable source entry pointing to routing editor.
    await page.getByTestId('consistency-replace-source-loon').click();
    await expect(page).toHaveURL(/tab=routing/);
  });

  test('discards stale v1 results when template updatedAt changes mid-flight', async ({ page }) => {
    let currentUpdatedAt = '2026-12-03T01:00:00.000Z';
    let releaseMihomo!: () => void;
    const mihomoGate = new Promise<void>((resolve) => {
      releaseMihomo = resolve;
    });

    await setupMockedTemplatePage(page, {
      getUpdatedAt: () => currentUpdatedAt,
      onPreview: async (client) => {
        if (client === 'mihomo' && currentUpdatedAt === '2026-12-03T01:00:00.000Z') {
          await mihomoGate;
          return {
            status: 200,
            body: { preview: makeMockPreview('mihomo', { rules: 999 }) },
          };
        }
        return {
          status: 200,
          body: { preview: makeMockPreview(client, { rules: 10 }) },
        };
      },
    });

    await page.goto('/admin/templates/tpl-consistency-1?tab=output');
    await page.getByTestId('consistency-compare-btn').click();
    await expect(page.getByTestId('consistency-table')).toBeVisible();

    // Update template version while v1 mihomo preview is still pending, then switch tabs to trigger refetch.
    currentUpdatedAt = '2026-12-03T02:00:00.000Z';
    await page.getByTestId('template-tab-nodes').click();
    await page.getByTestId('template-tab-output').click();

    // Release delayed v1 response; it must not overwrite the new version's empty state.
    releaseMihomo();
    await page.waitForTimeout(100);
    await expect(page.getByTestId('consistency-empty-state')).toBeVisible();
    await expect(page.getByTestId('template-consistency-panel')).not.toContainText('999');
  });

  test('allows read-only Telegram session to inspect 7-client report without write actions', async ({ page }) => {
    const writeAttempts: string[] = [];

    await setupMockedTemplatePage(page, {
      readOnly: true,
      onWriteAttempt: (method, url) => {
        writeAttempts.push(`${method} ${url}`);
      },
      onPreview: async (client) => ({
        status: 200,
        body: {
          preview: makeMockPreview(client, {
            items:
              client === 'loon'
                ? [{ code: 'UNSUPPORTED_BINARY_RULESET', severity: 'warning', message: 'Unknown .mrs skipped' }]
                : [],
          }),
        },
      }),
    });

    await page.addInitScript((initData) => {
      (window as unknown as { Telegram?: { WebApp?: { initData?: string } } }).Telegram = {
        WebApp: { initData },
      };
    }, buildSignedTelegramInitData('-consistency'));

    await page.goto('/admin/templates/tpl-consistency-1?tab=output');
    await expect(page.getByTestId('templates-telegram-readonly')).toBeVisible();
    await page.getByTestId('consistency-compare-btn').click();

    await expect(page.getByTestId('consistency-row-loon')).toBeVisible();
    await expect(page.getByTestId('consistency-replace-source-loon')).toHaveCount(0);
    await page.getByTestId('consistency-expand-loon').click();
    await expect(page.getByTestId('consistency-diff-replace-loon')).toHaveCount(0);
    expect(writeAttempts).toEqual([]);
  });

  test('cancelling a delayed retry and re-comparing the same version discards the stale retry result', async ({
    page,
  }) => {
    let qxCalls = 0;
    let releaseDelayedRetry!: () => void;
    const delayedRetryGate = new Promise<void>((resolve) => {
      releaseDelayedRetry = resolve;
    });

    await setupMockedTemplatePage(page, {
      onPreview: async (client) => {
        if (client === 'quantumult-x') {
          qxCalls += 1;
          if (qxCalls === 1) {
            return {
              status: 500,
              body: { ok: false, code: 'INTERNAL', error: 'Initial failure' },
            };
          }
          if (qxCalls === 2) {
            await delayedRetryGate;
            return {
              status: 200,
              body: { preview: makeMockPreview('quantumult-x', { rules: 777 }) },
            };
          }
        }
        return {
          status: 200,
          body: { preview: makeMockPreview(client, { rules: 18 }) },
        };
      },
    });

    await page.goto('/admin/templates/tpl-consistency-1?tab=output');
    await page.getByTestId('consistency-compare-btn').click();
    await expect(page.getByTestId('consistency-error-quantumult-x')).toBeVisible();

    // Start retry (blocks on delayedRetryGate), then cancel and re-compare the exact same version.
    await page.getByTestId('consistency-retry-quantumult-x').click();
    await expect(page.getByTestId('consistency-cancel-btn')).toBeVisible();
    await page.getByTestId('consistency-cancel-btn').click();
    await expect(page.getByTestId('consistency-compare-btn')).toBeEnabled();

    await page.getByTestId('consistency-compare-btn').click();
    await expect(page.getByTestId('consistency-expand-quantumult-x')).toBeVisible();

    // Now release the delayed retry response (777); it must not overwrite the re-compared result (18).
    releaseDelayedRetry();
    await page.waitForTimeout(100);
    await expect(page.getByTestId('consistency-row-quantumult-x')).toContainText('18');
    await expect(page.getByTestId('template-consistency-panel')).not.toContainText('777');
  });
});
