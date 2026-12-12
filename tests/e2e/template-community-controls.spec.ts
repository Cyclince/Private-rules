import { expect, test, type Page } from '@playwright/test';
import type { SimpleTemplateView } from '../../src/application/templates';
import type { TemplateBody, TemplateOverlay, TemplateRecord } from '../../src/shared/schemas/template';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

const TEMPLATE_ID = 'tpl-community-e2e';

function makeMockTemplate(overrides?: {
  emojiPrefix?: boolean;
  overlay?: TemplateOverlay;
  hasUpdate?: boolean;
  lastSyncStatus?: 'ok' | 'up-to-date' | 'error';
  lastSyncErrorCode?: string;
}): { template: TemplateRecord; resolvedBody: TemplateBody } {
  const emojiPrefix = overrides?.emojiPrefix ?? true;
  const overlay: TemplateOverlay = overrides?.overlay ?? [
    { op: 'setCardEnabled', cardId: 'tpl:games', enabled: false },
    { op: 'setEmojiPrefix', emojiPrefix },
  ];
  const baseBody: TemplateBody = {
    slots: [{ id: 'slot-main', name: '主力订阅', excludeInfo: true, udp: true }],
    pools: [],
    cards: [{ cardId: 'tpl:games', enabled: true }],
    embeddedCards: [
      {
        id: 'tpl:games',
        name: '🎮 游戏平台',
        category: 'gaming',
        stage: 'apps',
        type: 'select',
        origin: 'user',
        group: { candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [],
      },
    ],
    emojiPrefix: true,
    groupMode: 'select',
    complexity: 'advanced',
    final: { kind: 'builtin', id: 'DIRECT' },
    output: 'full',
    dns: { mode: 'fake-ip' },
    modules: [],
  };

  return {
    template: {
      id: TEMPLATE_ID,
      slug: 'aethersailor-std',
      name: 'Aethersailor Standard',
      description: 'Community template',
      baseKind: 'acl4ssr-ini',
      baseSourceUrl:
        'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/cfg/Custom_Clash.ini?token=SECRET_TOKEN',
      upstreamMeta: {
        catalogId: 'aethersailor-standard',
        sourceName: 'Aethersailor · 标准版',
        author: 'Aethersailor',
        repoUrl: 'https://github.com/Aethersailor/Custom_OpenClash_Rules',
        license: 'CC-BY-SA-4.0',
        format: 'acl4ssr-ini',
        sourceUrl:
          'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/cfg/Custom_Clash.ini?token=SECRET_TOKEN',
        lastCheckedAt: '2026-12-01T10:00:00.000Z',
        lastSyncedAt: '2026-12-01T09:00:00.000Z',
        lastSyncStatus: overrides?.lastSyncStatus ?? 'up-to-date',
        ...(overrides?.lastSyncErrorCode ? { lastSyncErrorCode: overrides.lastSyncErrorCode } : {}),
        hasUpdate: overrides?.hasUpdate ?? false,
      },
      baseBody,
      overlay,
      currentVersion: 1,
      createdAt: '2026-12-01T09:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
    },
    resolvedBody: {
      ...baseBody,
      emojiPrefix,
    },
  };
}

function makeSimpleView(): SimpleTemplateView {
  return {
    template: {
      id: TEMPLATE_ID,
      slug: 'aethersailor-std',
      name: 'Aethersailor Standard',
      description: 'Community template',
      currentVersion: 1,
      baseKind: 'acl4ssr-ini',
      complexity: 'advanced',
      updatedAt: '2026-12-01T10:00:00.000Z',
      createdAt: '2026-12-01T09:00:00.000Z',
      createdByWizard: false,
    },
    routing: {
      complexity: 'advanced',
      scenarios: [
        {
          id: 'domestic-direct',
          enabled: true,
          configurableRoute: false,
          route: 'direct',
          custom: false,
          cardIds: ['direct-select'],
        },
      ],
      rulesets: [],
      customItems: [],
      groupMode: 'select',
      hasCustomizations: false,
      availableRegions: [{ code: 'HK', name: '香港', emoji: '🇭🇰' }],
    },
    nodes: {
      hasMainSlot: true,
      bound: false,
      needsRebind: false,
      boundPublicationCount: 0,
      totalPublicationCount: 0,
      nodeCount: null,
      regions: [],
      groupMode: 'select',
      combineMode: 'merge',
      hasExtraSlots: false,
      subscriptions: [],
      nodeNames: [],
    },
    outputs: [],
    ruleTokenConfigured: true,
  };
}

test.describe('C3b1 Template Community Controls', () => {
  test('renders upstream context bar in simple & advanced modes, toggles Emoji via setEmojiPrefix overlay without mutating baseBody', async ({
    page,
  }) => {
    await signInAdmin(page);

    let currentEmoji = true;
    let currentOverlay: TemplateOverlay = [{ op: 'setCardEnabled', cardId: 'tpl:games', enabled: false }];
    let patchPayload: Record<string, unknown> | null = null;
    let cardsPatchCalls = 0;

    await page.route(`**/api/cards**`, async (route) => {
      if (route.request().method() !== 'GET') cardsPatchCalls += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ cards: [], total: 0, nextCursor: null, hasMore: false }),
      });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/simple`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(makeSimpleView()),
      });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}`, async (route) => {
      if (route.request().method() === 'PATCH') {
        patchPayload = route.request().postDataJSON() as Record<string, unknown>;
        currentOverlay = (patchPayload.overlay as TemplateOverlay) ?? currentOverlay;
        const emojiOp = currentOverlay.find(
          (item) => typeof item === 'object' && item !== null && (item as { op?: string }).op === 'setEmojiPrefix',
        ) as { emojiPrefix?: boolean } | undefined;
        if (emojiOp !== undefined && typeof emojiOp.emojiPrefix === 'boolean') {
          currentEmoji = emojiOp.emojiPrefix;
        }
        const updated = makeMockTemplate({ emojiPrefix: currentEmoji, overlay: currentOverlay });
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(updated) });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(makeMockTemplate({ emojiPrefix: currentEmoji, overlay: currentOverlay })),
      });
    });

    await page.goto(`/admin/templates/${TEMPLATE_ID}`);

    await expect(page.getByTestId('template-upstream-bar')).toBeVisible();
    await expect(page.getByTestId('upstream-source-name')).toContainText('Aethersailor · 标准版');
    await expect(page.getByTestId('upstream-author')).toContainText('Aethersailor');
    await expect(page.getByTestId('upstream-license-badge')).toHaveText('CC-BY-SA-4.0');
    await expect(page.getByTestId('upstream-repo-link')).toHaveAttribute(
      'href',
      'https://github.com/Aethersailor/Custom_OpenClash_Rules',
    );
    await expect(page.getByTestId('template-upstream-bar')).not.toContainText('SECRET_TOKEN');

    // Toggle Emoji switch -> sends setEmojiPrefix overlay without baseBody
    const emojiSwitch = page.getByTestId('template-emoji-switch');
    await expect(emojiSwitch).toHaveAttribute('data-state', 'checked');
    await emojiSwitch.click();

    await expect.poll(() => patchPayload !== null).toBe(true);
    expect(patchPayload).not.toHaveProperty('baseBody');
    expect(patchPayload?.overlay).toEqual([
      { op: 'setCardEnabled', cardId: 'tpl:games', enabled: false },
      { op: 'setEmojiPrefix', emojiPrefix: false },
    ]);
    expect(cardsPatchCalls).toBe(0);
    await expect(emojiSwitch).toHaveAttribute('data-state', 'unchecked');

    // Switch to visual editor mode: upstream bar remains visible
    await page.getByTestId('template-mode-visual').click();
    await expect(page.getByTestId('template-editor-page')).toBeVisible();
    await expect(page.getByTestId('template-upstream-bar')).toBeVisible();
    await expect(page.getByTestId('upstream-source-name')).toContainText('Aethersailor · 标准版');
  });

  test('modifications drawer confirms before DELETE, preserves drawer on replay error, and refreshes on success', async ({
    page,
  }) => {
    await signInAdmin(page);

    let overlay: TemplateOverlay = [
      { op: 'setCardEnabled', cardId: 'tpl:games', enabled: false },
      { op: 'setEmojiPrefix', emojiPrefix: false },
    ];
    let shouldFailDelete = true;

    await page.route(`**/api/templates/${TEMPLATE_ID}/simple`, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(makeSimpleView()) });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(makeMockTemplate({ overlay })),
      });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/modifications`, async (route) => {
      const items = overlay.map((op, idx) => {
        const typed = op as { op: string; cardId?: string; emojiPrefix?: boolean };
        if (typed.op === 'setCardEnabled') {
          return {
            opIndex: idx,
            op: 'setCardEnabled',
            kind: 'card',
            targetId: 'tpl:games',
            i18nKey: 'modifications.cardDisabled',
            params: { cardId: 'tpl:games', cardName: '🎮 游戏平台', enabled: false },
          };
        }
        return {
          opIndex: idx,
          op: 'setEmojiPrefix',
          kind: 'routing',
          targetId: 'emojiPrefix',
          i18nKey: 'modifications.emojiPrefixSet',
          params: { emojiPrefix: false },
        };
      });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ templateId: TEMPLATE_ID, total: items.length, modifications: items }),
      });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/modifications/*`, async (route) => {
      if (shouldFailDelete) {
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, code: 'VALIDATION_FAILED', error: '撤销后存在依赖冲突' }),
        });
        return;
      }
      overlay = [{ op: 'setEmojiPrefix', emojiPrefix: false }];
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...makeMockTemplate({ overlay }),
          removedOpIndex: 0,
          remainingCount: overlay.length,
          overlayConflicts: [],
        }),
      });
    });

    await page.goto(`/admin/templates/${TEMPLATE_ID}`);
    await page.getByTestId('template-modifications-btn').click();

    await expect(page.getByTestId('template-modifications-drawer')).toBeVisible();
    await expect(page.getByTestId('modification-item-0')).toContainText('🎮 游戏平台');

    // Attempt undo when server returns replay conflict -> drawer stays open & error displayed
    await page.getByTestId('modification-revert-btn-0').click();
    await expect(page.getByTestId('modification-revert-dialog')).toBeVisible();
    await page.getByTestId('modification-revert-confirm-btn').click();

    await expect(page.getByTestId('template-modifications-drawer')).toBeVisible();
    await expect(page.getByTestId('modification-revert-error')).toBeVisible();
    await expect(page.getByTestId('modification-item-0')).toBeVisible();

    // Now allow undo to succeed
    shouldFailDelete = false;
    await page.getByTestId('modification-revert-btn-0').click();
    await page.getByTestId('modification-revert-confirm-btn').click();

    await expect(page.getByTestId('template-modifications-btn')).toContainText('1');
  });

  test('check-upstream never auto-syncs, disables sync on conflicts, and syncs only after explicit confirmation', async ({
    page,
  }) => {
    await signInAdmin(page);

    let syncCalls = 0;
    let hasConflictResponse = true;
    let synced = false;

    await page.route(`**/api/templates/${TEMPLATE_ID}/simple`, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(makeSimpleView()) });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          makeMockTemplate({
            hasUpdate: !synced,
            lastSyncStatus: synced ? 'ok' : 'up-to-date',
          }),
        ),
      });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/check-upstream`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'update-available',
          hasUpdate: true,
          upstreamMeta: makeMockTemplate({ hasUpdate: true }).template.upstreamMeta,
          diff: {
            addedCards: ['tpl:deepseek'],
            removedCards: ['tpl:old'],
            reorderedCards: false,
            modifiedCards: [],
            addedRegionGroups: [],
            removedRegionGroups: [],
            addedPools: ['pool-sg'],
            removedPools: [],
            addedSlots: [],
            removedSlots: [],
            finalChanged: false,
            dnsChanged: false,
            groupModeChanged: false,
            complexityChanged: false,
            outputChanged: false,
            modulesChanged: false,
          },
          conflicts: hasConflictResponse
            ? [
                {
                  opIndex: 0,
                  op: { op: 'setCardEnabled', cardId: 'tpl:old', enabled: false },
                  reason: 'TARGET_MISSING',
                  targetId: 'tpl:old',
                  message: '策略组 tpl:old 在上游已被移除',
                  suggestedActions: ['drop'],
                },
              ]
            : [],
          hasConflicts: hasConflictResponse,
          resolvedBody: makeMockTemplate().resolvedBody,
          report: { issues: [], summary: { errors: 0, warnings: 0, infos: 0 } },
        }),
      });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/sync-upstream`, async (route) => {
      syncCalls += 1;
      synced = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          applied: true,
          template: makeMockTemplate({ hasUpdate: false, lastSyncStatus: 'ok' }).template,
          resolvedBody: makeMockTemplate().resolvedBody,
          diff: {
            addedCards: ['tpl:deepseek'],
            removedCards: [],
            reorderedCards: false,
            modifiedCards: [],
            addedRegionGroups: [],
            removedRegionGroups: [],
            addedPools: [],
            removedPools: [],
            addedSlots: [],
            removedSlots: [],
            finalChanged: false,
            dnsChanged: false,
            groupModeChanged: false,
            complexityChanged: false,
            outputChanged: false,
            modulesChanged: false,
          },
          conflicts: [],
          upstreamMeta: makeMockTemplate({ hasUpdate: false, lastSyncStatus: 'ok' }).template.upstreamMeta,
        }),
      });
    });

    await page.goto(`/admin/templates/${TEMPLATE_ID}`);

    // 1. Check with conflicts -> confirm dialog opens, sync not called, confirm button disabled
    await page.getByTestId('upstream-check-btn').click();
    await expect(page.getByTestId('upstream-sync-dialog')).toBeVisible();
    await expect(page.getByTestId('upstream-diff-added-cards')).toContainText('tpl:deepseek');
    await expect(page.getByTestId('upstream-conflicts-box')).toBeVisible();
    await expect(page.getByTestId('upstream-sync-confirm-btn')).toBeDisabled();
    expect(syncCalls).toBe(0);

    // Close dialog and re-check without conflicts -> confirm triggers sync-upstream
    await page.getByRole('button', { name: /取消|Cancel/ }).click();
    hasConflictResponse = false;
    await page.getByTestId('upstream-check-btn').click();
    await expect(page.getByTestId('upstream-no-conflicts-box')).toBeVisible();
    await expect(page.getByTestId('upstream-sync-confirm-btn')).toBeEnabled();
    expect(syncCalls).toBe(0);

    await page.getByTestId('upstream-sync-confirm-btn').click();
    await expect.poll(() => syncCalls).toBe(1);
    await expect(page.getByTestId('upstream-sync-dialog')).toBeHidden();
  });

  test('disables write actions in Telegram read-only session', async ({ page }) => {
    await signInAdmin(page);

    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ authenticated: true, authType: 'telegram' }),
      });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/simple`, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(makeSimpleView()) });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}`, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(makeMockTemplate()) });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/modifications`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          templateId: TEMPLATE_ID,
          total: 1,
          modifications: [
            {
              opIndex: 0,
              op: 'setEmojiPrefix',
              kind: 'routing',
              targetId: 'emojiPrefix',
              i18nKey: 'modifications.emojiPrefixSet',
              params: { emojiPrefix: true },
            },
          ],
        }),
      });
    });

    await page.goto(`/admin/templates/${TEMPLATE_ID}`);
    await expect(page.getByTestId('templates-telegram-readonly')).toBeVisible();
    await expect(page.getByTestId('upstream-check-btn')).toBeDisabled();
    await expect(page.getByTestId('template-emoji-switch')).toBeDisabled();

    await page.getByTestId('template-modifications-btn').click();
    await expect(page.getByTestId('template-modifications-drawer')).toBeVisible();
    await expect(page.getByTestId('modification-revert-btn-0')).toHaveCount(0);
  });

  test('fails closed when /modifications snapshot mismatches detail overlay and blocks DELETE', async ({ page }) => {
    await signInAdmin(page);

    let deleteCalls = 0;

    await page.route(`**/api/templates/${TEMPLATE_ID}/simple`, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(makeSimpleView()) });
    });

    // Detail returns overlay[0] = cardId 'tpl:ai'
    await page.route(`**/api/templates/${TEMPLATE_ID}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          makeMockTemplate({ overlay: [{ op: 'setCardEnabled', cardId: 'tpl:ai', enabled: false }] }),
        ),
      });
    });

    // Modifications returns stale targetId 'tpl:games' at opIndex 0
    await page.route(`**/api/templates/${TEMPLATE_ID}/modifications`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          templateId: TEMPLATE_ID,
          total: 1,
          modifications: [
            {
              opIndex: 0,
              op: 'setCardEnabled',
              kind: 'card',
              targetId: 'tpl:games',
              i18nKey: 'modifications.cardDisabled',
              params: { cardId: 'tpl:games', cardName: '🎮 游戏平台', enabled: false },
            },
          ],
        }),
      });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/modifications/*`, async (route) => {
      deleteCalls += 1;
      await route.fulfill({ status: 500 });
    });

    await page.goto(`/admin/templates/${TEMPLATE_ID}`);
    await page.getByTestId('template-modifications-btn').click();

    await expect(page.getByTestId('template-modifications-drawer')).toBeVisible();
    await expect(page.getByTestId('modification-sync-mismatch-alert')).toBeVisible();
    await expect(page.getByTestId('modification-revert-btn-0')).toBeDisabled();
    expect(deleteCalls).toBe(0);
  });

  test('protects unsaved advanced editor draft from Emoji toggle, sync, and modification undo', async ({ page }) => {
    await signInAdmin(page);

    let patchCalls = 0;
    let deleteCalls = 0;
    let syncCalls = 0;

    await page.route(`**/api/templates/${TEMPLATE_ID}/simple`, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(makeSimpleView()) });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}`, async (route) => {
      if (route.request().method() === 'PATCH') {
        patchCalls += 1;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(makeMockTemplate()) });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/modifications`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          templateId: TEMPLATE_ID,
          total: 1,
          modifications: [
            {
              opIndex: 0,
              op: 'setCardEnabled',
              kind: 'card',
              targetId: 'tpl:games',
              i18nKey: 'modifications.cardDisabled',
              params: { cardId: 'tpl:games', cardName: '🎮 游戏平台', enabled: false },
            },
          ],
        }),
      });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/modifications/*`, async (route) => {
      deleteCalls += 1;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/check-upstream`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'update-available',
          hasUpdate: true,
          upstreamMeta: makeMockTemplate({ hasUpdate: true }).template.upstreamMeta,
          diff: {
            addedCards: ['tpl:deepseek'],
            removedCards: [],
            reorderedCards: false,
            modifiedCards: [],
            addedRegionGroups: [],
            removedRegionGroups: [],
            addedPools: [],
            removedPools: [],
            addedSlots: [],
            removedSlots: [],
            finalChanged: false,
            dnsChanged: false,
            groupModeChanged: false,
            complexityChanged: false,
            outputChanged: false,
            modulesChanged: false,
          },
          conflicts: [],
          hasConflicts: false,
          resolvedBody: makeMockTemplate().resolvedBody,
          report: { issues: [], summary: { errors: 0, warnings: 0, infos: 0 } },
        }),
      });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/sync-upstream`, async (route) => {
      syncCalls += 1;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
    });

    await page.goto(`/admin/templates/${TEMPLATE_ID}`);
    await page.getByTestId('template-mode-visual').click();
    await expect(page.getByTestId('template-editor-page')).toBeVisible();

    // Make an unsaved draft edit in Advanced Editor
    await page.getByTestId('editor-meta-toggle').click();
    const nameInput = page.getByTestId('editor-meta-name');
    await nameInput.fill('Unsaved Draft Name');
    await expect(page.getByTestId('editor-dirty-badge')).toBeVisible();

    // Bar disables Emoji toggle and shows unsaved draft notice, while check-upstream stays enabled
    await expect(page.getByTestId('upstream-unsaved-draft-notice')).toBeVisible();
    await expect(page.getByTestId('template-emoji-switch')).toBeDisabled();
    await expect(page.getByTestId('upstream-check-btn')).toBeEnabled();

    // Check updates opens dialog, but confirm sync button is disabled due to dirty draft
    await page.getByTestId('upstream-check-btn').click();
    await expect(page.getByTestId('upstream-sync-dialog')).toBeVisible();
    await expect(page.getByTestId('upstream-sync-confirm-btn')).toBeDisabled();
    await page.getByRole('button', { name: /取消|Cancel/ }).click();

    // Modifications drawer also shows unsaved draft notice and disables undo
    await page.getByTestId('template-modifications-btn').click();
    await expect(page.getByTestId('modification-unsaved-draft-notice')).toBeVisible();
    await expect(page.getByTestId('modification-revert-btn-0')).toBeDisabled();

    expect(patchCalls).toBe(0);
    expect(deleteCalls).toBe(0);
    expect(syncCalls).toBe(0);
    await expect(nameInput).toHaveValue('Unsaved Draft Name');
  });

  test('Emoji toggle fetches fresh server overlay instead of reusing stale cached detail', async ({ page }) => {
    await signInAdmin(page);

    let detailGetCount = 0;
    let patchPayload: Record<string, unknown> | null = null;

    await page.route(`**/api/templates/${TEMPLATE_ID}/simple`, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(makeSimpleView()) });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}`, async (route) => {
      if (route.request().method() === 'PATCH') {
        patchPayload = route.request().postDataJSON() as Record<string, unknown>;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            makeMockTemplate({
              emojiPrefix: false,
              overlay: patchPayload.overlay as TemplateOverlay,
            }),
          ),
        });
        return;
      }

      detailGetCount += 1;
      // First load has 1 op; second fresh fetch simulates another op added on server
      const overlay: TemplateOverlay =
        detailGetCount === 1
          ? [{ op: 'setCardEnabled', cardId: 'tpl:games', enabled: false }]
          : [
              { op: 'setCardEnabled', cardId: 'tpl:games', enabled: false },
              { op: 'setGroupMode', groupMode: 'fallback' },
            ];
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(makeMockTemplate({ emojiPrefix: true, overlay })),
      });
    });

    await page.goto(`/admin/templates/${TEMPLATE_ID}`);
    await expect(page.getByTestId('template-emoji-switch')).toHaveAttribute('data-state', 'checked');

    await page.getByTestId('template-emoji-switch').click();

    await expect.poll(() => patchPayload !== null).toBe(true);
    expect(detailGetCount).toBeGreaterThanOrEqual(2);
    expect(patchPayload?.overlay).toEqual([
      { op: 'setCardEnabled', cardId: 'tpl:games', enabled: false },
      { op: 'setGroupMode', groupMode: 'fallback' },
      { op: 'setEmojiPrefix', emojiPrefix: false },
    ]);
  });

  test('C4 identity conflicts block sync until explicitly selected, send identityResolutions + check expectedUpdatedAt, and preserve choices on 409', async ({
    page,
  }) => {
    await signInAdmin(page);

    const checkUpdatedAt = '2026-12-01T10:05:00.000Z';
    const syncPayloads: Array<Record<string, unknown>> = [];
    let syncAttempt = 0;

    const base = makeMockTemplate();
    const storedCards = [
      ...base.template.baseBody.embeddedCards!,
      {
        id: 'tpl:ai-1',
        name: '🤖 AI 助手 (本地1)',
        category: 'ai' as const,
        stage: 'app' as const,
        type: 'select' as const,
        origin: 'user' as const,
        group: { candidates: [{ kind: 'builtin' as const, id: 'DIRECT' as const }] },
        matchers: [],
      },
      {
        id: 'tpl:ai-2',
        name: '🤖 AI 备用 (本地2)',
        category: 'ai' as const,
        stage: 'app' as const,
        type: 'select' as const,
        origin: 'user' as const,
        group: { candidates: [{ kind: 'builtin' as const, id: 'DIRECT' as const }] },
        matchers: [],
      },
    ];
    const templateWithCandidates = {
      template: {
        ...base.template,
        baseBody: {
          ...base.template.baseBody,
          embeddedCards: storedCards,
        },
      },
      resolvedBody: {
        ...base.resolvedBody,
        embeddedCards: storedCards,
      },
    };

    await page.route(`**/api/templates/${TEMPLATE_ID}/simple`, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(makeSimpleView()) });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(templateWithCandidates),
      });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/check-upstream`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'update-available',
          hasUpdate: true,
          templateUpdatedAt: checkUpdatedAt,
          upstreamMeta: makeMockTemplate({ hasUpdate: true }).template.upstreamMeta,
          diff: {
            addedCards: ['imp-ai-1', 'imp-ai-2'],
            removedCards: [],
            reorderedCards: false,
            modifiedCards: [],
            addedRegionGroups: [],
            removedRegionGroups: [],
            addedPools: [],
            removedPools: [],
            addedSlots: [],
            removedSlots: [],
            finalChanged: false,
            dnsChanged: false,
            groupModeChanged: false,
            complexityChanged: false,
            outputChanged: false,
            modulesChanged: false,
          },
          conflicts: [],
          hasConflicts: true,
          identityConflicts: [
            {
              reason: 'ambiguous-duplicate-name',
              originalName: '🤖 AI 服务',
              importedCardIds: ['imp-ai-1', 'imp-ai-2'],
              candidateCardIds: ['tpl:ai-1', 'tpl:ai-2'],
            },
          ],
          resolvedBody: {
            ...templateWithCandidates.resolvedBody,
            embeddedCards: [
              {
                id: 'imp-ai-1',
                name: '🤖 AI 服务 A',
                category: 'ai',
                stage: 'app',
                type: 'select',
                origin: 'user',
                group: { candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
                matchers: [],
              },
              {
                id: 'imp-ai-2',
                name: '🤖 AI 服务 B',
                category: 'ai',
                stage: 'app',
                type: 'select',
                origin: 'user',
                group: { candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
                matchers: [],
              },
            ],
          },
          report: { issues: [], summary: { errors: 0, warnings: 0, infos: 0 } },
        }),
      });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/sync-upstream`, async (route) => {
      syncAttempt += 1;
      syncPayloads.push((route.request().postDataJSON() as Record<string, unknown>) ?? {});
      if (syncAttempt === 1) {
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            code: 'TEMPLATE_CONFLICT',
            error: '模板已被其他操作更新，请刷新后重试',
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          applied: true,
          template: makeMockTemplate({ hasUpdate: false, lastSyncStatus: 'ok' }).template,
          resolvedBody: makeMockTemplate().resolvedBody,
          diff: {
            addedCards: [],
            removedCards: [],
            reorderedCards: false,
            modifiedCards: [],
            addedRegionGroups: [],
            removedRegionGroups: [],
            addedPools: [],
            removedPools: [],
            addedSlots: [],
            removedSlots: [],
            finalChanged: false,
            dnsChanged: false,
            groupModeChanged: false,
            complexityChanged: false,
            outputChanged: false,
            modulesChanged: false,
          },
          conflicts: [],
          upstreamMeta: makeMockTemplate({ hasUpdate: false, lastSyncStatus: 'ok' }).template.upstreamMeta,
        }),
      });
    });

    await page.goto(`/admin/templates/${TEMPLATE_ID}`);

    // Check upstream -> no silent sync, dialog opens with identity conflicts and confirm disabled
    await page.getByTestId('upstream-check-btn').click();
    await expect(page.getByTestId('upstream-sync-dialog')).toBeVisible();
    await expect(page.getByTestId('upstream-identity-conflicts-box')).toBeVisible();
    await expect(page.getByTestId('upstream-identity-item-imp-ai-1')).toContainText('🤖 AI 服务 A');
    await expect(page.getByTestId('upstream-identity-item-imp-ai-1')).toContainText('imp-ai-1');
    await expect(page.getByTestId('upstream-identity-item-imp-ai-2')).toContainText('🤖 AI 服务 B');
    await expect(page.getByTestId('upstream-identity-item-imp-ai-2')).toContainText('imp-ai-2');

    const select1 = page.getByTestId('upstream-identity-select-imp-ai-1');
    const select2 = page.getByTestId('upstream-identity-select-imp-ai-2');
    await expect(select1).toHaveValue('');
    await expect(select2).toHaveValue('');
    await expect(page.getByTestId('upstream-sync-confirm-btn')).toBeDisabled();
    expect(syncPayloads).toHaveLength(0);

    // Select only first item -> still disabled
    await select1.selectOption('tpl:ai-1');
    await expect(page.getByTestId('upstream-identity-missing-hint')).toBeVisible();
    await expect(page.getByTestId('upstream-sync-confirm-btn')).toBeDisabled();

    // Select duplicate target on second item -> duplicate error shown, still disabled
    await select2.selectOption('tpl:ai-1');
    await expect(page.getByTestId('upstream-identity-duplicate-error')).toBeVisible();
    await expect(page.getByTestId('upstream-sync-confirm-btn')).toBeDisabled();

    // Choose "keep as new group" for second item -> confirm enabled
    await select2.selectOption('__NEW_GROUP__');
    await expect(page.getByTestId('upstream-identity-duplicate-error')).toBeHidden();
    await expect(page.getByTestId('upstream-sync-confirm-btn')).toBeEnabled();

    // Submit -> 409 preserves dialog and user selections
    await page.getByTestId('upstream-sync-confirm-btn').click();
    await expect.poll(() => syncPayloads.length).toBe(1);
    expect(syncPayloads[0]).toEqual({
      expectedUpdatedAt: checkUpdatedAt,
      identityResolutions: [
        { importedCardId: 'imp-ai-1', targetCardId: 'tpl:ai-1' },
        { importedCardId: 'imp-ai-2', targetCardId: null },
      ],
    });
    await expect(page.getByTestId('upstream-sync-dialog')).toBeVisible();
    await expect(page.getByTestId('upstream-sync-error')).toBeVisible();
    await expect(select1).toHaveValue('tpl:ai-1');
    await expect(select2).toHaveValue('__NEW_GROUP__');

    // Retry -> 200 closes dialog
    await page.getByTestId('upstream-sync-confirm-btn').click();
    await expect.poll(() => syncPayloads.length).toBe(2);
    await expect(page.getByTestId('upstream-sync-dialog')).toBeHidden();
  });

  test('C4 simultaneous rename identityConflict + TARGET_MISSING overlay conflict unlocks mapped keep, sends both resolutions, and preserves both on 409', async ({
    page,
  }) => {
    await signInAdmin(page);

    const checkUpdatedAt = '2026-12-01T10:06:00.000Z';
    const syncPayloads: Array<Record<string, unknown>> = [];
    let syncAttempt = 0;

    const base = makeMockTemplate();
    const storedCards = [
      ...base.template.baseBody.embeddedCards!,
      {
        id: 'tpl:ai-old',
        name: '🤖 AI 助手 (旧)',
        category: 'ai' as const,
        stage: 'app' as const,
        type: 'select' as const,
        origin: 'user' as const,
        group: { candidates: [{ kind: 'builtin' as const, id: 'DIRECT' as const }] },
        matchers: [],
      },
    ];
    const templateWithOldCard = {
      template: {
        ...base.template,
        baseBody: {
          ...base.template.baseBody,
          embeddedCards: storedCards,
        },
        overlay: [{ op: 'setCardEnabled' as const, cardId: 'tpl:ai-old', enabled: false }],
      },
      resolvedBody: {
        ...base.resolvedBody,
        embeddedCards: storedCards,
      },
    };

    await page.route(`**/api/templates/${TEMPLATE_ID}/simple`, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(makeSimpleView()) });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(templateWithOldCard),
      });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/check-upstream`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'update-available',
          hasUpdate: true,
          templateUpdatedAt: checkUpdatedAt,
          upstreamMeta: makeMockTemplate({ hasUpdate: true }).template.upstreamMeta,
          diff: {
            addedCards: ['imp-ai-new'],
            removedCards: ['tpl:ai-old'],
            reorderedCards: false,
            modifiedCards: [],
            addedRegionGroups: [],
            removedRegionGroups: [],
            addedPools: [],
            removedPools: [],
            addedSlots: [],
            removedSlots: [],
            finalChanged: false,
            dnsChanged: false,
            groupModeChanged: false,
            complexityChanged: false,
            outputChanged: false,
            modulesChanged: false,
          },
          conflicts: [
            {
              opIndex: 0,
              op: { op: 'setCardEnabled', cardId: 'tpl:ai-old', enabled: false },
              reason: 'TARGET_MISSING',
              targetId: 'tpl:ai-old',
              message: '策略组 tpl:ai-old 在上游未匹配',
              suggestedActions: ['drop'],
            },
          ],
          hasConflicts: true,
          identityConflicts: [
            {
              reason: 'ambiguous-rename',
              originalName: '🤖 AI 助手',
              importedCardIds: ['imp-ai-new'],
              candidateCardIds: ['tpl:ai-old'],
            },
          ],
          resolvedBody: {
            ...templateWithOldCard.resolvedBody,
            embeddedCards: [
              {
                id: 'imp-ai-new',
                name: '🤖 AI 专用',
                category: 'ai',
                stage: 'app',
                type: 'select',
                origin: 'user',
                group: { candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
                matchers: [],
              },
            ],
          },
          report: { issues: [], summary: { errors: 0, warnings: 0, infos: 0 } },
        }),
      });
    });

    await page.route(`**/api/templates/${TEMPLATE_ID}/sync-upstream`, async (route) => {
      syncAttempt += 1;
      syncPayloads.push((route.request().postDataJSON() as Record<string, unknown>) ?? {});
      if (syncAttempt === 1) {
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            code: 'TEMPLATE_CONFLICT',
            error: '模板已被其他操作更新，请刷新后重试',
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          applied: true,
          template: makeMockTemplate({ hasUpdate: false, lastSyncStatus: 'ok' }).template,
          resolvedBody: makeMockTemplate().resolvedBody,
          diff: {
            addedCards: [],
            removedCards: [],
            reorderedCards: false,
            modifiedCards: [],
            addedRegionGroups: [],
            removedRegionGroups: [],
            addedPools: [],
            removedPools: [],
            addedSlots: [],
            removedSlots: [],
            finalChanged: false,
            dnsChanged: false,
            groupModeChanged: false,
            complexityChanged: false,
            outputChanged: false,
            modulesChanged: false,
          },
          conflicts: [],
          upstreamMeta: makeMockTemplate({ hasUpdate: false, lastSyncStatus: 'ok' }).template.upstreamMeta,
        }),
      });
    });

    await page.goto(`/admin/templates/${TEMPLATE_ID}`);

    await page.getByTestId('upstream-check-btn').click();
    await expect(page.getByTestId('upstream-sync-dialog')).toBeVisible();
    await expect(page.getByTestId('upstream-identity-conflicts-box')).toBeVisible();
    await expect(page.getByTestId('upstream-conflicts-box')).toBeVisible();
    await expect(page.getByTestId('upstream-sync-confirm-btn')).toBeDisabled();

    const identitySelect = page.getByTestId('upstream-identity-select-imp-ai-new');
    const overlaySelect = page.getByTestId('upstream-conflict-select-0');
    await expect(identitySelect).toHaveValue('');
    await expect(overlaySelect).toHaveValue('');
    // Before mapping imp-ai-new -> tpl:ai-old, keep is not offered
    await expect(overlaySelect.locator('option[value="keep"]')).toHaveCount(0);

    // Map imp-ai-new -> tpl:ai-old: mapped keep unlocks, but confirm stays disabled until overlay conflict is decided
    await identitySelect.selectOption('tpl:ai-old');
    await expect(overlaySelect.locator('option[value="keep"]')).toHaveCount(1);
    await expect(page.getByTestId('upstream-sync-confirm-btn')).toBeDisabled();

    // Explicitly select mapped keep -> confirm enabled
    await overlaySelect.selectOption('keep');
    await expect(page.getByTestId('upstream-sync-confirm-btn')).toBeEnabled();

    // Submit -> 409 preserves both identity and overlay selections
    await page.getByTestId('upstream-sync-confirm-btn').click();
    await expect.poll(() => syncPayloads.length).toBe(1);
    expect(syncPayloads[0]).toEqual({
      expectedUpdatedAt: checkUpdatedAt,
      identityResolutions: [{ importedCardId: 'imp-ai-new', targetCardId: 'tpl:ai-old' }],
      resolutions: [{ opIndex: 0, action: 'keep' }],
    });
    await expect(page.getByTestId('upstream-sync-dialog')).toBeVisible();
    await expect(page.getByTestId('upstream-sync-error')).toBeVisible();
    await expect(identitySelect).toHaveValue('tpl:ai-old');
    await expect(overlaySelect).toHaveValue('keep');

    // Retry -> 200 closes dialog
    await page.getByTestId('upstream-sync-confirm-btn').click();
    await expect.poll(() => syncPayloads.length).toBe(2);
    await expect(page.getByTestId('upstream-sync-dialog')).toBeHidden();
  });
});
