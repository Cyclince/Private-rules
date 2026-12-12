import { expect, test } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const headers = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

test('mind map uses stable references, keeps layout local, and edits Geo sources through the shared draft', async ({
  page,
}, testInfo) => {
  const login = await page.request.post('/api/auth/login', { headers, data: { password: 'e2e-password' } });
  expect(login.status()).toBe(200);
  const group = (id: string) => ({
    id,
    slug: id,
    name: 'Same display name',
    category: 'other',
    stage: 'app',
    group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
    matchers: [{ kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'example.com' } }] }],
  });
  const created = await page.request.post('/api/templates', {
    headers,
    data: {
      name: `Mindmap-${Date.now().toString(36)}`,
      baseKind: 'mihomo-yaml',
      baseBody: {
        slots: [],
        cards: [
          { cardId: 'first-group', enabled: true },
          { cardId: 'second-group', enabled: true },
        ],
        embeddedCards: [group('first-group'), group('second-group')],
        groupMode: 'select',
        final: { kind: 'builtin', id: 'DIRECT' },
        output: 'full',
        dns: { mode: 'fake-ip' },
        modules: [],
        manualCardOrder: true,
      },
    },
  });
  expect(created.status()).toBe(201);
  const initial = await created.json();
  const id = initial.template.id as string;
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/admin/templates/${id}?mode=visual&step=editor&editorTab=mindmap`);
    const canvas = page.getByTestId('template-mindmap-canvas');
    await expect(canvas).toBeVisible();
    await page.getByTestId('mindmap-fit').click();
    const first = page.getByTestId('mindmap-node-src:first-group');
    const second = page.getByTestId('mindmap-node-grp:second-group');
    await expect(first).toContainText('Same display name');
    await expect(second).toContainText('Same display name');
    await first.focus();
    await first.press('Alt+ArrowRight');
    await expect(page.getByTestId('mindmap-reset-layout')).toBeVisible();
    await expect(page.getByTestId('editor-dirty-badge')).toHaveCount(0);
    const unchanged = await (await page.request.get(`/api/templates/${id}`)).json();
    expect(unchanged.resolvedBody.cards).toEqual(initial.resolvedBody.cards);
    const toggle = page.getByTestId('mindmap-toggle-first-group');
    await toggle.press('Space');
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('mindmap-source-drawer')).toHaveCount(0);
    await toggle.press('Space');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await first.press('Enter');
    await page.getByTestId('mindmap-client-select').selectOption('quantumult-x');
    await expect(page.getByTestId('mindmap-qx-geo-hint')).toBeVisible();
    await page.getByTestId('mindmap-add-geo-btn').click();
    await page.getByTestId('mindmap-geo-kind').selectOption('geoip');
    await page.getByTestId('mindmap-geo-name').fill('cn');
    await page.getByTestId('mindmap-save-source-btn').click();
    await page.getByTestId('mindmap-source-drawer').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByTestId('editor-dirty-badge')).toBeVisible();
    const saved = page.waitForResponse(
      (response) => response.request().method() === 'PATCH' && response.url().endsWith(`/api/templates/${id}`),
    );
    await page.getByTestId('editor-save-version-btn').click();
    expect((await saved).status()).toBe(200);
    const result = await (await page.request.get(`/api/templates/${id}`)).json();
    expect(result.template.baseBody).toEqual(initial.template.baseBody);
    expect(result.resolvedBody.cards[0].overrides.matchers).toContainEqual({ kind: 'geoip', name: 'cn' });
    expect(result.resolvedBody.cards.map((card: { cardId: string }) => card.cardId)).toEqual([
      'first-group',
      'second-group',
    ]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('mindmap-fit').click();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(0);
    await page.getByTestId('mindmap-view-list').click();
    await expect(page.getByTestId('mindmap-list-view')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('mind-map-mobile.png'), fullPage: true });
  } finally {
    await page.request.delete(`/api/templates/${id}`, { headers });
  }
});
