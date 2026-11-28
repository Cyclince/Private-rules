import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

/**
 * B4-W9a: two-pane professional editor (design §5.0, first step).
 * Left = raw mihomo YAML (single source of truth), right = parsed blocks + problems.
 */

const SHOT_DIR = join(process.cwd(), '.baseline', 'b4-w9a');
const ORIGIN = E2E_ORIGIN;
const JSON_HEADERS = { origin: ORIGIN, 'content-type': 'application/json' };

const SAMPLE_MIHOMO = `mixed-port: 7890
log-level: info
proxies:
  - name: 日本 01
    type: ss
    server: 1.2.3.4
    port: 443
proxy-providers:
  main:
    type: http
    url: https://example.com/subscription
    interval: 3600
proxy-groups:
  - name: 香港
    type: url-test
    use:
      - main
    filter: "(?i)香港"
  - name: 🚀 节点选择
    type: select
    proxies:
      - 香港
      - DIRECT
  - name: 漏网之鱼
    type: select
    proxies:
      - 🚀 节点选择
      - DIRECT
rules:
  - MATCH,漏网之鱼
`;

const BROKEN_INDENT = `mixed-port: 7890
dns:
  enable: true
   nameserver: [1.1.1.1]
`;

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

async function createTemplate(page: Page, name: string): Promise<string> {
  const res = await page.request.post('/api/templates', { data: { name }, headers: JSON_HEADERS });
  expect(res.status()).toBe(201);
  const payload = (await res.json()) as { template?: { id: string } };
  const id = payload.template?.id;
  expect(id).toBeTruthy();
  return id!;
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${label} horizontal overflow`).toBeLessThanOrEqual(0);
}

function sourceEditor(page: Page) {
  return page.getByTestId('pro-editor-source');
}

/** Replaces the whole CodeMirror document (select-all + literal insert, no auto-indent). */
async function setEditorText(page: Page, text: string) {
  const content = sourceEditor(page).locator('.cm-content');
  await content.waitFor();
  await content.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText(text);
  await expect.poll(async () => (await content.innerText()).includes(text.split('\n')[0])).toBe(true);
}

test.describe('B4-W9a two-pane pro template editor', () => {
  test.beforeEach(async ({ page }) => {
    await mkdir(SHOT_DIR, { recursive: true });
    await signInAdmin(page);
  });

  test('parses pasted YAML, keeps a stale result on syntax errors, jumps to problem lines, loads a template and saves a new one', async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const sourceTemplateId = await createTemplate(page, '载入来源模板');

    await page.goto('/admin/templates/pro');
    await expect(page.getByTestId('template-pro-page')).toBeVisible();

    // 1. Paste a minimal mihomo config → node pools and policy groups appear in the right pane.
    await setEditorText(page, SAMPLE_MIHOMO);
    await expect(page.getByTestId('pro-result-tab-blocks')).toBeVisible();
    await expect(page.getByTestId('pro-block-group-pool')).toBeVisible();
    await expect(page.getByTestId('pro-block-group-group')).toBeVisible();
    await expect(page.getByTestId('pro-block-group-source')).toBeVisible();
    await expect(page.getByTestId('pro-block-group-pool')).toContainText('香港');
    await expect(page.getByTestId('pro-block-group-group')).toContainText('🚀 节点选择');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-blocks.png') });

    // 2. Cursor → block highlight (left hand side drives the right pane).
    const content = sourceEditor(page).locator('.cm-content');
    await content.click();
    await page.keyboard.press('ControlOrMeta+Home');
    for (let i = 0; i < 19; i += 1) await page.keyboard.press('ArrowDown');
    const highlighted = page.locator('[data-testid^="pro-block-group:"][data-highlighted="true"]');
    await expect(highlighted).toHaveCount(1);
    await expect(highlighted).toContainText('🚀 节点选择');

    // 3. Load the generated mihomo config of an existing template.
    await page.getByTestId('pro-template-select').selectOption(sourceTemplateId);
    await page.getByTestId('pro-load-template-btn').click();
    await expect.poll(async () => sourceEditor(page).locator('.cm-content').innerText()).toContain('proxy-groups');

    // 4. Break the indentation → 「问题」 shows the line, the result is marked stale, saving is blocked.
    await setEditorText(page, BROKEN_INDENT);
    await expect(page.getByTestId('pro-result-tab-issues')).toBeVisible();
    await expect(page.getByTestId('pro-stale-badge')).toBeVisible();
    await expect(page.getByTestId('pro-stale-badge')).toHaveText('已过期');
    await expect(page.getByTestId('pro-save-btn')).toBeDisabled();
    await expect(page.getByTestId('pro-save-disabled-hint')).toBeVisible();
    const issue = page.getByTestId('pro-issue-item').first();
    await expect(issue).toContainText('第 3 行');
    await expect(issue).toContainText('缩进');
    await expect(sourceEditor(page).locator('.cm-pro-issue-line')).toHaveCount(1);
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-issues.png') });

    // 5. Clicking the problem jumps the left pane to that line and highlights it.
    await issue.click();
    await expect(sourceEditor(page).locator('.cm-pro-jump-line')).toHaveCount(1);

    // 6. Fix the config and save it as a new template (existing import endpoint).
    await setEditorText(page, SAMPLE_MIHOMO);
    await expect(page.getByTestId('pro-save-btn')).toBeEnabled();
    // The URL slug is left blank on purpose: the existing import endpoint derives a unique one,
    // so re-running this spec against a warm e2e database never hits a slug conflict.
    await page.getByTestId('pro-name-input').fill('双栏导入的模板');
    await page.getByTestId('pro-slug-input').fill('');
    await page.getByTestId('pro-save-btn').click();
    await expect(page).toHaveURL(/\/admin\/templates\/tpl-/);
    await expect(page.getByTestId('template-detail-page')).toBeVisible();
    await expect(page.getByTestId('toast-viewport')).toContainText('已保存为新模板');
  });

  test('works at phone width: panes switch by tabs and nothing scrolls sideways', async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/admin/templates/pro');
    await expect(page.getByTestId('template-pro-page')).toBeVisible();
    await expectNoHorizontalOverflow(page, 'pro editor mobile');

    await setEditorText(page, SAMPLE_MIHOMO);
    // Only the raw-config pane is visible until the 解析结果 tab is chosen.
    await expect(page.getByTestId('pro-pane-source')).toBeVisible();
    await expect(page.getByTestId('pro-result-pane')).toBeHidden();

    await page.getByTestId('pro-pane-result').click();
    await expect(page.getByTestId('pro-result-pane')).toBeVisible();
    await expect(page.getByTestId('pro-result-tab-blocks')).toBeVisible();
    await expect(page.getByTestId('pro-block-group-group')).toContainText('🚀 节点选择');
    await expectNoHorizontalOverflow(page, 'pro editor mobile result pane');
    await page.screenshot({ path: join(SHOT_DIR, 'mobile-result.png'), fullPage: true });
  });

  test('the templates list has a 专业编辑 entry that opens the pro editor', async ({ page }) => {
    await page.goto('/admin/templates');
    await expect(page.getByTestId('templates-page')).toBeVisible();
    await page.getByTestId('templates-pro-btn').click();
    await expect(page).toHaveURL(/\/admin\/templates\/pro$/);
    await expect(page.getByTestId('template-pro-page')).toBeVisible();
  });
});
