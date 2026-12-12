import { expect, test, type Page } from '@playwright/test';
import type { SimpleTemplateView } from '../../src/application/templates';
import { applyOverlay } from '../../src/domain/templates/overlay';
import type { AppCard } from '../../src/shared/schemas/card';
import {
  templateSchema,
  type TemplateBody,
  type TemplateOverlay,
  type TemplateRecord,
} from '../../src/shared/schemas/template';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

function buildCommunityFixture(): {
  template: TemplateRecord;
  simpleView: SimpleTemplateView;
} {
  const embeddedCards: AppCard[] = [
    {
      id: 'tpl:proxy',
      slug: 'tpl-proxy',
      name: '节点选择',
      rawEmoji: '🚀',
      category: 'base',
      stage: 'app',
      group: {
        type: 'select',
        candidates: [
          { kind: 'pool', poolId: 'pool-jp' },
          { kind: 'builtin', id: 'DIRECT' },
        ],
      },
      matchers: [],
      origin: 'user',
    },
    {
      id: 'tpl:youtube',
      slug: 'tpl-youtube',
      name: 'YouTube',
      rawEmoji: '▶️',
      category: 'streaming',
      stage: 'app',
      group: {
        type: 'select',
        candidates: [
          { kind: 'card', cardId: 'tpl:proxy' },
          { kind: 'builtin', id: 'DIRECT' },
        ],
      },
      matchers: [{ kind: 'geosite', name: 'youtube' }],
      origin: 'user',
    },
    {
      id: 'tpl:direct',
      slug: 'tpl-direct',
      name: '全球直连',
      rawEmoji: '🎯',
      category: 'domestic',
      stage: 'domestic',
      group: {
        type: 'select',
        candidates: [{ kind: 'builtin', id: 'DIRECT' }],
      },
      matchers: [{ kind: 'geosite', name: 'cn' }],
      origin: 'user',
    },
  ];

  const baseBody: TemplateBody = {
    slots: [{ id: 'slot-main', name: '主力订阅', excludeInfo: true }],
    pools: [
      {
        id: 'pool-jp',
        name: '🇯🇵 日本节点',
        kind: 'region',
        region: 'JP',
        sources: 'all',
        type: 'url-test',
        hidden: false,
      },
    ],
    complexity: 'advanced',
    cardLibrary: 'v2',
    emojiPrefix: true,
    cards: [
      { cardId: 'tpl:proxy', enabled: true },
      { cardId: 'tpl:youtube', enabled: true },
      { cardId: 'tpl:direct', enabled: true },
    ],
    embeddedCards,
    groupMode: 'select',
    final: { kind: 'card', cardId: 'tpl:proxy' },
    output: 'full',
    dns: { mode: 'fake-ip' },
    modules: [],
  };

  const now = new Date().toISOString();
  const template = templateSchema.parse({
    id: 'tpl_c3b2b_e2e',
    slug: 'tpl-c3b2b-e2e',
    name: 'C3b2b 社区模板 E2E',
    description: 'E2E fixture for inserting user ruleset',
    baseKind: 'mihomo-yaml',
    baseSourceUrl: 'https://github.com/example/clash-rules/blob/main/config.yaml',
    upstreamMeta: {
      sourceKind: 'custom-url',
      sourceUrl: 'https://raw.githubusercontent.com/example/clash-rules/main/config.yaml',
      sourceName: 'Example Rules',
      format: 'mihomo-yaml',
      contentHash: 'a'.repeat(64),
      fetchedAt: now,
      lastCheckedAt: now,
    },
    baseBody,
    overlay: [],
    currentVersion: 1,
    createdAt: now,
    updatedAt: now,
  });

  const simpleView: SimpleTemplateView = {
    template: {
      id: template.id,
      slug: template.slug,
      name: template.name,
      description: template.description,
      complexity: 'advanced',
      groupMode: 'select',
      combineMode: 'merge',
      output: 'full',
      updatedAt: now,
    },
    routing: {
      scenarios: [],
      rulesets: [],
      customItems: [],
      hasCustomizations: false,
      availableRegions: [{ code: 'JP', name: '日本', poolId: 'pool-jp' }],
      groupMode: 'select',
    },
    nodes: {
      subscriptions: [{ slotId: 'slot-main', name: '主力订阅', bound: true }],
      combineMode: 'merge',
      availableRegions: [{ code: 'JP', name: '日本', poolId: 'pool-jp', enabled: true, matchedCount: 2 }],
      customPools: [],
      nodeNames: ['🇯🇵 日本 01', '🇯🇵 日本 02'],
    },
    modules: [],
    outputs: [],
  };

  return { template, simpleView };
}

function buildRulesetsPayload() {
  const now = new Date().toISOString();
  return {
    data: {
      categories: [
        {
          id: 'rs_private_e2e',
          name: '我的私有分流',
          slug: 'my-private-rules',
          enabled: true,
          ruleCount: 3,
          publicLinksEnabled: false,
          tokenLinksEnabled: true,
          rules: [],
          updatedAt: now,
        },
        {
          id: 'rs_public_e2e',
          name: '我的公开分流',
          slug: 'my-public-rules',
          enabled: true,
          ruleCount: 2,
          publicLinksEnabled: true,
          tokenLinksEnabled: true,
          rules: [],
          updatedAt: now,
        },
      ],
      settings: {},
    },
    links: {},
  };
}

function describeOverlayModifications(overlay: TemplateOverlay, cardNames: Map<string, string>) {
  return overlay.map((op, opIndex) => {
    if (op.op === 'addCard') {
      return {
        opIndex,
        op: 'addCard',
        kind: 'card',
        targetId: op.cardId,
        i18nKey: 'modifications.cardAdded',
        params: {
          cardId: op.cardId,
          cardName: op.embeddedCard?.name ?? cardNames.get(op.cardId) ?? op.cardId,
        },
      };
    }
    if (op.op === 'moveCard') {
      return {
        opIndex,
        op: 'moveCard',
        kind: 'card',
        targetId: op.cardId,
        i18nKey: 'modifications.cardMoved',
        params: {
          cardId: op.cardId,
          cardName: cardNames.get(op.cardId) ?? op.cardId,
        },
      };
    }
    if (op.op === 'setManualCardOrder') {
      return {
        opIndex,
        op: 'setManualCardOrder',
        kind: 'routing',
        targetId: 'manualCardOrder',
        i18nKey: 'modifications.manualCardOrderSet',
        params: { manualCardOrder: op.manualCardOrder },
      };
    }
    return {
      opIndex,
      op: op.op,
      kind: 'other',
      targetId: op.op,
      i18nKey: 'modifications.unknown',
      params: {},
    };
  });
}

test.describe('C3b2b community workbench: insert custom ruleset dialog, light row, undo, retry, readonly', () => {
  test('select ruleset/target/position in visual mode -> same draft -> unified save -> light row & My changes -> undo', async ({
    page,
  }) => {
    await signInAdmin(page);
    const { template, simpleView } = buildCommunityFixture();
    let currentTemplate: TemplateRecord = structuredClone(template);
    const patchBodies: Array<Record<string, unknown>> = [];

    await page.route('**/api/rulesets**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(buildRulesetsPayload()),
      });
    });

    await page.route(`**/api/templates/${template.id}**`, async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname.endsWith('/simple')) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(simpleView) });
        return;
      }
      if (url.pathname.endsWith('/modifications')) {
        const cardNames = new Map((currentTemplate.baseBody.embeddedCards ?? []).map((c) => [c.id, c.name]));
        const modifications = describeOverlayModifications(currentTemplate.overlay, cardNames);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ templateId: template.id, total: modifications.length, modifications }),
        });
        return;
      }
      if (url.pathname.includes('/modifications/') && req.method() === 'DELETE') {
        const idx = Number(url.pathname.split('/').pop());
        const nextOverlay = currentTemplate.overlay.filter((_, i) => i !== idx);
        currentTemplate = {
          ...currentTemplate,
          overlay: nextOverlay,
          currentVersion: currentTemplate.currentVersion + 1,
          updatedAt: new Date().toISOString(),
        };
        const applied = applyOverlay(currentTemplate.baseBody, nextOverlay);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            template: currentTemplate,
            resolvedBody: applied.resolved,
            removedOpIndex: idx,
            remainingCount: nextOverlay.length,
            overlayConflicts: applied.conflicts,
          }),
        });
        return;
      }
      if (req.method() === 'PATCH') {
        const body = JSON.parse(req.postData() ?? '{}') as {
          overlay: TemplateOverlay;
          note?: string;
          expectedUpdatedAt?: string;
        };
        patchBodies.push(body as Record<string, unknown>);
        currentTemplate = {
          ...currentTemplate,
          overlay: body.overlay,
          currentVersion: currentTemplate.currentVersion + 1,
          updatedAt: new Date().toISOString(),
        };
        const applied = applyOverlay(currentTemplate.baseBody, currentTemplate.overlay);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ template: currentTemplate, resolvedBody: applied.resolved }),
        });
        return;
      }
      const applied = applyOverlay(currentTemplate.baseBody, currentTemplate.overlay);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ template: currentTemplate, resolvedBody: applied.resolved }),
      });
    });

    await page.goto(`/admin/templates/${template.id}?mode=visual`);
    await expect(page.getByTestId('community-insert-ruleset-btn')).toBeVisible();

    await page.getByTestId('community-insert-ruleset-btn').click();
    await expect(page.getByTestId('insert-ruleset-dialog')).toBeVisible();

    // Check ruleset metadata & access restriction badge
    await expect(page.getByTestId('insert-ruleset-selected-meta')).toContainText('3');
    await expect(page.getByTestId('insert-ruleset-access-badge')).toBeVisible();

    // Select position "before" -> anchor select appears + manual-order notice shown
    await page.getByTestId('insert-ruleset-pos-before').click();
    await expect(page.getByTestId('insert-ruleset-anchor-select')).toBeVisible();
    await page.getByTestId('insert-ruleset-anchor-select').click();
    await page.getByTestId('insert-ruleset-anchor-option-tpl:youtube').click();
    await expect(page.getByTestId('insert-ruleset-manual-order-notice')).toBeVisible();

    await page.getByTestId('insert-ruleset-submit-btn').click();
    await expect(page.getByTestId('insert-ruleset-dialog')).toBeHidden();

    // Controlled workspace mode: ops staged in shared draft, zero PATCH until unified save
    expect(patchBodies).toHaveLength(0);
    await expect(page.getByTestId('editor-dirty-badge')).toBeVisible();

    // Switch to simple mode -> fragment appears in the same draft before saving
    await page.getByTestId('template-mode-simple').click();
    await expect(page.getByTestId('template-simple-mode-panel')).toBeVisible();
    await expect(page.locator('[data-testid^="simple-mode-fragment-my-rule-"]')).toBeVisible();

    // Unified save-version sends overlay-only PATCH with expectedUpdatedAt
    await page.getByTestId('editor-save-version-btn').click();
    await expect.poll(() => patchBodies.length).toBe(1);
    expect(patchBodies[0].baseBody).toBeUndefined();
    expect(patchBodies[0].expectedUpdatedAt).toBe(template.updatedAt);
    const sentOverlay = patchBodies[0].overlay as TemplateOverlay;
    const addOp = sentOverlay.find((op) => op.op === 'addCard');
    expect(addOp).toBeTruthy();
    if (addOp && addOp.op === 'addCard') {
      expect(addOp.beforeCardId).toBe('tpl:youtube');
      expect(addOp.embeddedCard?.id).toBe(addOp.cardId);
      expect(addOp.embeddedCard?.ruleOnly).toBe(true);
      expect(addOp.embeddedCard?.hidden).toBe(true);
      expect(addOp.embeddedCard?.targetCardId).toBe('tpl:proxy');
      expect(addOp.embeddedCard?.matchers).toEqual([{ kind: 'ruleset', ruleSetId: 'rs_private_e2e' }]);
    }
    expect(sentOverlay.some((op) => op.op === 'setManualCardOrder' && op.manualCardOrder === true)).toBe(true);

    // Light row appears with "我的规则" badge
    const insertedId = addOp!.op === 'addCard' ? addOp!.cardId : '';
    await expect(page.getByTestId(`simple-mode-fragment-${insertedId}`)).toBeVisible();
    await expect(page.getByTestId(`simple-mode-fragment-my-rule-${insertedId}`)).toBeVisible();

    // Open My changes drawer -> locate the actual addCard opIndex -> CAS undo addCard -> light row removed
    const addOpIndex = sentOverlay.findIndex((op) => op.op === 'addCard' && op.cardId === insertedId);
    expect(addOpIndex).toBeGreaterThan(-1);
    await page.getByTestId('template-modifications-btn').click();
    await expect(page.getByTestId('template-modifications-drawer')).toBeVisible();
    await expect(page.getByTestId(`modification-item-${addOpIndex}`)).toContainText('我的私有分流');
    await page.getByTestId(`modification-revert-btn-${addOpIndex}`).click();
    await page.getByTestId('modification-revert-confirm-btn').click();

    await expect(page.getByTestId(`simple-mode-fragment-${insertedId}`)).toHaveCount(0);
  });

  test('preserves draft on save failure, disables save while pending, and retries cleanly without duplicate segment', async ({
    page,
  }) => {
    await signInAdmin(page);
    const { template, simpleView } = buildCommunityFixture();
    let currentTemplate: TemplateRecord = structuredClone(template);
    let patchCount = 0;
    const savedAddCardIds: string[] = [];

    await page.route('**/api/rulesets**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(buildRulesetsPayload()),
      });
    });

    await page.route(`**/api/templates/${template.id}**`, async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname.endsWith('/simple')) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(simpleView) });
        return;
      }
      if (url.pathname.endsWith('/modifications')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ templateId: template.id, total: 0, modifications: [] }),
        });
        return;
      }
      if (req.method() === 'PATCH') {
        patchCount += 1;
        const body = JSON.parse(req.postData() ?? '{}') as { overlay: TemplateOverlay };
        if (patchCount === 1) {
          await new Promise((r) => setTimeout(r, 150));
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Simulated save failure' } }),
          });
          return;
        }
        for (const op of body.overlay) {
          if (op.op === 'addCard') savedAddCardIds.push(op.cardId);
        }
        currentTemplate = {
          ...currentTemplate,
          overlay: body.overlay,
          currentVersion: currentTemplate.currentVersion + 1,
          updatedAt: new Date().toISOString(),
        };
        const applied = applyOverlay(currentTemplate.baseBody, currentTemplate.overlay);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ template: currentTemplate, resolvedBody: applied.resolved }),
        });
        return;
      }
      const applied = applyOverlay(currentTemplate.baseBody, currentTemplate.overlay);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ template: currentTemplate, resolvedBody: applied.resolved }),
      });
    });

    await page.goto(`/admin/templates/${template.id}?mode=visual`);
    await page.getByTestId('community-insert-ruleset-btn').click();
    await expect(page.getByTestId('insert-ruleset-dialog')).toBeVisible();
    await page.getByTestId('insert-ruleset-submit-btn').click();
    await expect(page.getByTestId('insert-ruleset-dialog')).toBeHidden();
    await expect(page.getByTestId('editor-dirty-badge')).toBeVisible();

    await page.getByTestId('editor-save-version-btn').click();
    await expect(page.getByTestId('editor-save-version-btn')).toBeDisabled();
    await expect.poll(() => patchCount).toBe(1);
    await expect(page.getByTestId('editor-dirty-badge')).toBeVisible();

    // Retry unified save: completes without creating a duplicate segment
    await page.getByTestId('editor-save-version-btn').click();
    await expect.poll(() => patchCount).toBe(2);
    await expect(page.getByTestId('editor-dirty-badge')).toHaveCount(0);
    expect(savedAddCardIds).toHaveLength(1);
  });

  test('same draft: adding ruleset into an already-dirty draft merges into single unified save', async ({ page }) => {
    await signInAdmin(page);
    const { template, simpleView } = buildCommunityFixture();
    let currentTemplate: TemplateRecord = structuredClone(template);
    const patchPayloads: Array<{ overlay: TemplateOverlay }> = [];

    await page.route('**/api/rulesets**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(buildRulesetsPayload()),
      });
    });

    await page.route(`**/api/templates/${template.id}**`, async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname.endsWith('/simple')) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(simpleView) });
        return;
      }
      if (url.pathname.endsWith('/modifications')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ templateId: template.id, total: 0, modifications: [] }),
        });
        return;
      }
      if (req.method() === 'PATCH') {
        const body = JSON.parse(req.postData() ?? '{}') as { overlay: TemplateOverlay };
        patchPayloads.push(body);
        currentTemplate = {
          ...currentTemplate,
          overlay: body.overlay,
          currentVersion: currentTemplate.currentVersion + 1,
          updatedAt: new Date().toISOString(),
        };
        const applied = applyOverlay(currentTemplate.baseBody, currentTemplate.overlay);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ template: currentTemplate, resolvedBody: applied.resolved }),
        });
        return;
      }
      const applied = applyOverlay(currentTemplate.baseBody, currentTemplate.overlay);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ template: currentTemplate, resolvedBody: applied.resolved }),
      });
    });

    await page.goto(`/admin/templates/${template.id}`);
    await page.getByTestId('simple-mode-card-switch-tpl:youtube').click();
    await expect(page.getByTestId('editor-dirty-badge')).toBeVisible();
    expect(patchPayloads).toHaveLength(0);

    await page.getByTestId('template-mode-visual').click();
    await page.getByTestId('community-insert-ruleset-btn').click();
    await expect(page.getByTestId('insert-ruleset-dialog')).toBeVisible();
    await page.getByTestId('insert-ruleset-submit-btn').click();
    await expect(page.getByTestId('insert-ruleset-dialog')).toBeHidden();
    expect(patchPayloads).toHaveLength(0);

    await page.getByTestId('editor-save-version-btn').click();
    await expect.poll(() => patchPayloads.length).toBe(1);
    expect(patchPayloads[0].overlay).toContainEqual({
      op: 'setCardEnabled',
      cardId: 'tpl:youtube',
      enabled: false,
    });
    expect(patchPayloads[0].overlay.some((op) => op.op === 'addCard')).toBe(true);
  });

  test('disabled ruleset source fails closed in InsertRulesetDialog', async ({ page }) => {
    await signInAdmin(page);
    const { template, simpleView } = buildCommunityFixture();
    const disabledOnlyPayload = {
      data: {
        categories: [
          {
            id: 'rs_disabled_e2e',
            name: '已停用规则集',
            slug: 'disabled-rules',
            enabled: false,
            ruleCount: 4,
            publicLinksEnabled: false,
            tokenLinksEnabled: true,
            rules: [],
            updatedAt: new Date().toISOString(),
          },
        ],
        settings: {},
      },
      links: {},
    };

    await page.route('**/api/rulesets**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(disabledOnlyPayload),
      });
    });

    await page.route(`**/api/templates/${template.id}**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/simple')) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(simpleView) });
        return;
      }
      const applied = applyOverlay(template.baseBody, template.overlay);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ template, resolvedBody: applied.resolved }),
      });
    });

    await page.goto(`/admin/templates/${template.id}?mode=visual`);
    await page.getByTestId('community-insert-ruleset-btn').click();
    await expect(page.getByTestId('insert-ruleset-dialog')).toBeVisible();
    await expect(page.getByTestId('insert-ruleset-option-rs_disabled_e2e')).toHaveCount(0);
    await expect(page.getByTestId('insert-ruleset-empty-rulesets')).toBeVisible();
    await expect(page.getByTestId('insert-ruleset-submit-btn')).toBeDisabled();
  });

  test('blocks insert button in Telegram read-only mode', async ({ page }) => {
    await signInAdmin(page);
    const { template, simpleView } = buildCommunityFixture();

    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          authenticated: true,
          authType: 'telegram',
          passwordConfigured: true,
          ruleTokenConfigured: true,
          sessionSecretConfigured: true,
          apiKeyConfigured: false,
          d1Ready: true,
          appVersion: '1.1.0-beta.3',
        }),
      });
    });

    await page.route(`**/api/templates/${template.id}**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/simple')) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(simpleView) });
        return;
      }
      const applied = applyOverlay(template.baseBody, template.overlay);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ template, resolvedBody: applied.resolved }),
      });
    });

    await page.goto(`/admin/templates/${template.id}?mode=visual`);
    await expect(page.getByTestId('templates-telegram-readonly')).toBeVisible();
    await expect(page.getByTestId('community-insert-ruleset-btn')).toBeDisabled();
  });
});
