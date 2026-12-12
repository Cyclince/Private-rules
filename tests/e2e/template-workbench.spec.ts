import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const headers = { origin: E2E_ORIGIN, 'content-type': 'application/json' };
async function createTemplate(page: Page) {
  const login = await page.request.post('/api/auth/login', { headers, data: { password: 'e2e-password' } });
  expect(login.status()).toBe(200);
  const response = await page.request.post('/api/templates', {
    headers,
    data: {
      name: `Workbench-${Date.now()}`,
      baseKind: 'blank',
      baseBody: {
        slots: [],
        cards: [{ cardId: 'entry', enabled: true }],
        embeddedCards: [
          {
            id: 'entry',
            slug: 'entry',
            name: 'Main group',
            category: 'other',
            stage: 'app',
            group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
            matchers: [],
          },
        ],
        groupMode: 'select',
        final: { kind: 'builtin', id: 'DIRECT' },
        output: 'full',
        dns: { mode: 'fake-ip' },
        modules: [],
        manualCardOrder: true,
      },
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).template.id as string;
}
async function save(page: Page, id: string) {
  const response = page.waitForResponse(
    (response) => response.request().method() === 'PATCH' && response.url().endsWith(`/api/templates/${id}`),
  );
  await page.getByTestId('editor-save-version-btn').click();
  expect((await response).status()).toBe(200);
}

test('simple quick add and canvas quick edit share one draft with undo and isolated modules', async ({ page }) => {
  const id = await createTemplate(page);
  try {
    await page.goto(`/admin/templates/${id}?mode=simple`);
    await page.getByTestId('workbench-add-group').click();
    await page.getByTestId('workbench-name').fill('Added group');
    await page.getByTestId('workbench-candidate').selectOption('DIRECT');
    await page.getByTestId('workbench-confirm').click();
    await expect(page.getByTestId('workbench-undo')).toBeVisible();
    await page.getByTestId('workbench-undo').click();
    await expect(page.getByTestId('template-simple-mode-panel')).not.toContainText('Added group');
    await page.getByTestId('workbench-add-pool').click();
    await page.getByTestId('workbench-name').fill('Added pool');
    await page.getByTestId('workbench-confirm').click();
    await expect(page.getByTestId('workbench-simple-pools')).toContainText('Added pool');
    await page.getByTestId('workbench-add-module').click();
    await page.getByTestId('workbench-module').selectOption('privacy-tracker-block');
    await page.getByTestId('workbench-confirm').click();
    await page.getByTestId('template-mode-visual').click();
    await expect(page.getByTestId('mindmap-node-grp:entry')).toBeVisible();
    await expect(page.getByTestId('workbench-visual-modules')).toContainText('1');
    await expect(
      page.getByTestId('template-mindmap-canvas').getByText('privacy-tracker-block', { exact: true }),
    ).toHaveCount(0);
    await page.getByTestId('mindmap-node-grp:entry').click();
    await page.getByTestId('workbench-name').fill('Renamed group');
    await page.getByTestId('workbench-confirm').click();
    await expect(page.getByTestId('mindmap-node-grp:entry')).toContainText('Renamed group');
    await save(page, id);
    const detail = await (await page.request.get(`/api/templates/${id}`)).json();
    expect(detail.template.baseBody.embeddedCards[0].name).toBe('Main group');
    expect(detail.resolvedBody.cards[0].overrides.name).toBe('Renamed group');
    expect(detail.resolvedBody.pools).toContainEqual(expect.objectContaining({ name: 'Added pool' }));
    expect(detail.resolvedBody.modules).toContainEqual(
      expect.objectContaining({ id: 'privacy-tracker-block', enabled: true }),
    );
    const node = page.getByTestId('mindmap-node-grp:entry');
    const box = (await node.boundingBox())!;
    await page.mouse.move(box.x + 30, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 80, box.y + 65, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByTestId('workbench-quick-edit')).toHaveCount(0);
    await expect(page.getByTestId('editor-dirty-badge')).toHaveCount(0);
  } finally {
    await page.request.delete(`/api/templates/${id}`, { headers });
  }
});

test('canvas drop and keyboard add use the same form and preserve mobile width', async ({ page }) => {
  const id = await createTemplate(page);
  try {
    await page.goto(`/admin/templates/${id}?mode=visual&editorTab=mindmap`);
    await page.getByTestId('mindmap-palette-toggle').click();
    await page
      .getByTestId('mindmap-palette-add-pool')
      .dragTo(page.getByTestId('mindmap-viewport'), { targetPosition: { x: 36, y: 36 } });
    await expect(page.getByTestId('workbench-quick-edit')).toBeVisible();
    await page.getByTestId('workbench-name').fill('Dropped pool');
    await page.getByTestId('workbench-confirm').click();
    await page.getByTestId('mindmap-palette-add-group').press('Enter');
    await page.getByTestId('workbench-name').fill('Keyboard group');
    await page.getByTestId('workbench-candidate').selectOption('DIRECT');
    await page.getByTestId('workbench-confirm').click();
    await expect(page.getByTestId('template-mindmap-canvas')).toContainText('Keyboard group');
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(0);
  } finally {
    await page.request.delete(`/api/templates/${id}`, { headers });
  }
});

test('quick source insertion preserves private group identity and code field help is responsive', async ({ page }) => {
  const id = await createTemplate(page);
  try {
    await page.goto(`/admin/templates/${id}`);
    await page.getByTestId('workbench-add-source').click();
    await page.getByTestId('workbench-name').fill('Remote source');
    await page.getByTestId('workbench-source-type').selectOption('remote');
    await page.getByTestId('workbench-source-value').fill('https://rules.example/domains.list');
    await page.getByTestId('workbench-target').selectOption('entry');
    await page.getByTestId('workbench-confirm').click();
    await page.getByTestId('template-mode-code').click();
    const line = page
      .getByTestId('template-code-yaml-editor')
      .locator('.cm-line')
      .filter({ hasText: 'url: https://rules.example/domains.list' });
    await line.click();
    await expect(page.getByTestId('code-help-sidebar')).toContainText('matchers.url');
    const editor = (await page.getByTestId('template-code-yaml-editor').boundingBox())!;
    const help = (await page.getByTestId('code-help-sidebar').boundingBox())!;
    expect(editor.width / help.width).toBeGreaterThan(1.7);
    expect(editor.width / help.width).toBeLessThan(2.3);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('code-help-open').click();
    await expect(page.getByTestId('code-help-sheet')).toContainText('matchers.url');
    await page.getByTestId('code-help-sheet').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByTestId('code-help-open')).toBeFocused();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(0);
    await save(page, id);
    const detail = await (await page.request.get(`/api/templates/${id}`)).json();
    expect(detail.resolvedBody.embeddedCards).toContainEqual(
      expect.objectContaining({ name: 'Remote source', ruleOnly: true, targetCardId: 'entry' }),
    );
  } finally {
    await page.request.delete(`/api/templates/${id}`, { headers });
  }
});

test('per-client output profiles are staged in the shared draft and save as versioned settings', async ({ page }) => {
  const id = await createTemplate(page);
  try {
    await page.goto(`/admin/templates/${id}?tab=output`);
    await page.getByTestId('rule-output-profile-loon').selectOption('url-rulesets');
    await page.getByTestId('rule-output-profile-mihomo').selectOption('native-geo');
    expect((await (await page.request.get(`/api/templates/${id}`)).json()).resolvedBody.ruleOutput).toBeUndefined();
    await save(page, id);
    const detail = await (await page.request.get(`/api/templates/${id}`)).json();
    expect(detail.resolvedBody.ruleOutput.profiles).toEqual({ loon: 'url-rulesets', mihomo: 'native-geo' });
    await page.reload();
    await expect(page.getByTestId('rule-output-profile-loon')).toHaveValue('url-rulesets');
  } finally {
    await page.request.delete(`/api/templates/${id}`, { headers });
  }
});

test('rules-only publication exposes ordered references from its pinned output configuration', async ({ page }) => {
  const id = await createTemplate(page);
  let publicationId: string | undefined;
  try {
    const response = await page.request.patch(`/api/templates/${id}`, {
      headers,
      data: {
        overlay: [
          {
            op: 'setCardOverride',
            cardId: 'entry',
            overrides: {
              matchers: [
                { kind: 'remote', url: 'https://rules.example/first.list', format: 'text', behavior: 'classical' },
                { kind: 'remote', url: 'https://rules.example/second.list', format: 'text', behavior: 'classical' },
              ],
            },
          },
          { op: 'setRuleOutput', ruleOutput: { profiles: { 'quantumult-x': 'url-rulesets' } } },
        ],
      },
    });
    expect(response.status()).toBe(200);
    const snapshotResponse = await page.request.get(`/api/snapshots?kind=template&objectId=${id}`);
    expect(snapshotResponse.status()).toBe(200);
    const { snapshots } = await snapshotResponse.json();
    const created = await page.request.post('/api/publications', {
      headers,
      data: {
        templateId: id,
        slug: `manual-${Date.now()}`,
        clients: ['quantumult-x'],
        access: 'token',
        pinnedSnapshotId: snapshots[0].id,
      },
    });
    expect(created.status()).toBe(201);
    publicationId = (await created.json()).publication.id as string;
    const published = await page.request.patch(`/api/templates/${id}`, { headers, data: { overlay: [] } });
    expect(published.status()).toBe(200);
    const list = await page.request.post(`/api/publications/${publicationId}/rule-references`, {
      headers,
      data: { client: 'quantumult-x' },
    });
    expect(list.status()).toBe(200);
    expect(list.headers()['cache-control']).toBe('no-store');
    const result = await list.json();
    const expected = ['first', 'second'].map((name) => {
      const hash = createHash('sha256').update(`https://rules.example/${name}.list`).digest('hex');
      return `${E2E_ORIGIN}/sub/e2e-rule-token/remote/${hash}/qx`;
    });
    expect(result.references.map((reference: { url: string }) => reference.url)).toEqual(expected);
    const anonymous = await page.context().browser()!.newContext();
    try {
      const forbidden = await anonymous.request.post(
        `${E2E_ORIGIN}/api/publications/${publicationId}/rule-references`,
        { headers, data: { client: 'quantumult-x' } },
      );
      expect(forbidden.status()).toBe(401);
    } finally {
      await anonymous.close();
    }
  } finally {
    if (publicationId) await page.request.delete(`/api/publications/${publicationId}`, { headers });
    await page.request.delete(`/api/templates/${id}`, { headers });
  }
});
