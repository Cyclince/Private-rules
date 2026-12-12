import { expect, test } from '@playwright/test';
import { parse } from 'yaml';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const headers = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

test('three modes share one draft, preserve invalid YAML across reload, and keep a conflicted save', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const login = await page.request.post('/api/auth/login', { data: { password: 'e2e-password' }, headers });
  expect(login.status()).toBe(200);
  const created = await page.request.post('/api/templates', {
    headers,
    data: {
      name: `SharedDraft-${Date.now().toString(36)}`,
      baseKind: 'blank',
      baseBody: {
        slots: [],
        cards: [{ cardId: 'shared-rule', enabled: true }],
        embeddedCards: [
          {
            id: 'shared-rule',
            slug: 'shared-rule',
            name: 'Shared rule',
            category: 'other',
            stage: 'app',
            group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
            matchers: [
              { kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'example.com' } }] },
            ],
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
  expect(created.status()).toBe(201);
  const initial = await created.json();
  const id = initial.template.id as string;
  try {
    await page.goto(`/admin/templates/${id}`);
    const toggle = page.getByTestId('simple-mode-card-switch-shared-rule');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('editor-dirty-badge')).toBeVisible();

    await page.getByTestId('template-mode-visual').click();
    await expect(page.getByTestId('template-mode-switch')).toHaveAttribute('data-mode', 'visual');
    await page.getByTestId('template-mode-code').click();
    const code = page.getByTestId('template-code-yaml-editor').locator('.cm-content');
    await expect(code).toBeVisible();
    expect(parse(await code.innerText()).cards[0].enabled).toBe(false);
    const savedResponse = page.waitForResponse(
      (response) => response.request().method() === 'PATCH' && response.url().endsWith(`/api/templates/${id}`),
    );
    await page.getByTestId('editor-save-version-btn').click();
    expect((await savedResponse).status()).toBe(200);
    await expect(page.getByTestId('editor-dirty-badge')).toHaveCount(0);
    const saved = await (await page.request.get(`/api/templates/${id}`)).json();
    expect(saved.template.id).toBe(id);
    expect(saved.template.baseBody).toEqual(initial.template.baseBody);
    expect(saved.resolvedBody.cards[0].enabled).toBe(false);

    const validYaml = await code.innerText();
    await code.fill(`${validYaml}\nunknownExtra: true\n`);
    await expect(page.getByTestId('code-mode-issues-panel')).toContainText('unknownExtra');
    await expect(page.getByTestId('editor-save-version-btn')).toBeDisabled();
    await page.getByTestId('template-mode-simple').click();
    await expect(page.getByTestId('template-mode-switch')).toHaveAttribute('data-mode', 'code');
    await expect(page.getByTestId('editor-draft-saved-indicator')).toBeVisible();
    await page.reload();
    await page.getByTestId('editor-restore-draft-btn').click();
    await expect(page.getByTestId('code-mode-issues-panel')).toContainText('unknownExtra');
    await expect(code).toContainText('unknownExtra');
    await page.getByTestId('code-mode-revert-btn').click();
    await page.getByTestId('template-mode-simple').click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');

    const remoteEdit = await page.request.patch(`/api/templates/${id}`, {
      headers,
      data: { name: `${saved.template.name}-remote`, expectedUpdatedAt: saved.template.updatedAt },
    });
    expect(remoteEdit.status()).toBe(200);
    const conflict = page.waitForResponse(
      (response) => response.request().method() === 'PATCH' && response.url().endsWith(`/api/templates/${id}`),
    );
    await page.getByTestId('editor-save-version-btn').click();
    expect((await conflict).status()).toBe(409);
    await expect(page.getByTestId('editor-remote-conflict-banner')).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    const after = await (await page.request.get(`/api/templates/${id}`)).json();
    expect(after.template.name).toBe(`${saved.template.name}-remote`);
    expect(after.resolvedBody.cards[0].enabled).toBe(false);
  } finally {
    await page.request.delete(`/api/templates/${id}`, { headers });
  }
});
