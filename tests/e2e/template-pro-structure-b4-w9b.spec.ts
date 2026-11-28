import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

/**
 * B4-W9b: structure diagram tab of the professional editor (design §5.1).
 * Four layers, issue markers, node drawer → 「在编辑器中打开」, flow view and the
 * phone / screen-reader list view.
 */

const SHOT_DIR = join(process.cwd(), '.baseline', 'b4-w9b');
const ORIGIN = E2E_ORIGIN;
const JSON_HEADERS = { origin: ORIGIN, 'content-type': 'application/json' };

const SAMPLE_MIHOMO = `mixed-port: 7890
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
  - name: 主选择
    type: select
    proxies:
      - 香港
      - DIRECT
  - name: 空池
    type: select
  - name: 无人指向
    type: select
    proxies:
      - 香港
  - name: 测速混用
    type: url-test
    proxies:
      - 香港
      - DIRECT
  - name: A组
    type: select
    proxies:
      - B组
  - name: B组
    type: select
    proxies:
      - A组
rules:
  - DOMAIN-SUFFIX,example.com,主选择
  - MATCH,主选择
`;

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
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

async function openDiagram(page: Page) {
  await page.getByTestId('pro-result-tab-diagram').click();
  await expect(page.getByTestId('pro-structure')).toBeVisible();
  await expect(page.getByTestId('pro-structure-tree')).toBeVisible();
}

test.describe('B4-W9b pro editor structure diagram', () => {
  test.beforeEach(async ({ page }) => {
    await mkdir(SHOT_DIR, { recursive: true });
    await signInAdmin(page);
  });

  test('draws the four layers, marks empty pools / unreachable groups / cycles, opens a node drawer and jumps to the editor, then switches to the flow view', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/admin/templates/pro');
    await expect(page.getByTestId('template-pro-page')).toBeVisible();
    await setEditorText(page, SAMPLE_MIHOMO);

    await openDiagram(page);

    // 1. Four layer headers + nodes with full text alternatives.
    await expect(page.locator('[data-testid^="pro-structure-layer-"]')).toHaveCount(4);
    await expect(page.locator('[data-testid="pro-structure-node"][data-node-name="主选择"]')).toBeVisible();
    await expect(page.locator('[data-testid="pro-structure-node"]').first().locator('title')).toHaveCount(1);

    // 1b. Per-node collapse / expand (A组 ↔ B组 is a cycle, so B组 only has one parent).
    const aGroupToggle = page.locator('[data-testid="pro-structure-toggle"][data-node-name="A组"]');
    await aGroupToggle.click();
    await expect(page.locator('[data-testid="pro-structure-node"][data-node-name="B组"]')).toHaveCount(0);
    await aGroupToggle.click();
    await expect(page.locator('[data-testid="pro-structure-node"][data-node-name="B组"]')).toBeVisible();

    // 2. Problems are marked on the graph, from the same checks as the 「问题」 tab.
    await expect(page.getByTestId('pro-structure-marker-empty').first()).toBeVisible();
    await expect(page.getByTestId('pro-structure-marker-unreachable').first()).toBeVisible();
    await expect(page.getByTestId('pro-structure-marker-test-builtin').first()).toBeVisible();
    await expect(page.getByTestId('pro-structure-marker-cycle').first()).toBeVisible();
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-tree.png') });

    // 3. Click a node → drawer with details; 「在编辑器中打开」 jumps the left pane.
    const emptyPool = page.locator('[data-testid="pro-structure-node"][data-node-name="空池"]');
    await emptyPool.click();
    await expect(page.getByTestId('pro-structure-drawer')).toBeVisible();
    await expect(page.getByTestId('pro-structure-drawer-title')).toHaveText('空池');
    await expect(page.getByTestId('pro-structure-drawer-issues')).toContainText('空节点池');
    await expect(page.getByTestId('pro-structure-drawer-outgoing')).toBeVisible();
    // Let the sheet's motion finish so the screenshot shows an opaque drawer.
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-drawer.png') });

    await page.getByTestId('pro-structure-open-in-editor').click();
    await expect(page.getByTestId('pro-structure-drawer')).toBeHidden();
    await expect(sourceEditor(page).locator('.cm-pro-jump-line')).toHaveCount(1);

    // 4. Collapse / expand keeps the graph usable.
    await page.getByTestId('pro-structure-collapse-all').click();
    await expect(page.getByTestId('pro-structure-expand-all')).toBeVisible();
    await page.getByTestId('pro-structure-expand-all').click();

    // 5. Flow view: sankey ribbons whose width carries the rule counts.
    await page.getByTestId('pro-structure-view-flow').click();
    await expect(page.getByTestId('pro-structure-view-flow')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('pro-structure-view-tree')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('pro-structure-flow')).toBeVisible();
    const flowEdges = page.getByTestId('pro-structure-flow-edge');
    await expect(flowEdges.first()).toBeVisible();
    expect(await flowEdges.count()).toBeGreaterThan(0);
    const weights = await flowEdges.evaluateAll((nodes) =>
      nodes.map((node) => Number(node.getAttribute('data-edge-weight'))),
    );
    expect(weights.every((weight) => Number.isFinite(weight) && weight >= 1)).toBe(true);
    // The view switch animates colours; wait for it before the screenshot.
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-flow.png') });

    // 6. The legend explains the rule-set entry-count rule (offline = 1).
    await expect(page.getByTestId('pro-structure-legend')).toContainText('规则集条目数无法离线获知时按 1 条计');
    await expect(page.getByTestId('pro-structure-scroll-hint')).toBeVisible();

    // 7. Light theme stays readable (all diagram colours come from the theme tokens).
    await page.evaluate(() => window.localStorage.setItem('private-rules-theme', 'light'));
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.getByTestId('template-pro-page')).toBeVisible();
    await setEditorText(page, SAMPLE_MIHOMO);
    await openDiagram(page);
    await expect(page.getByTestId('pro-structure-marker-empty').first()).toBeVisible();
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-tree-light.png') });
  });

  test('phone width uses the readable list view without horizontal scrolling', async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/admin/templates/pro');
    await expect(page.getByTestId('template-pro-page')).toBeVisible();
    await setEditorText(page, SAMPLE_MIHOMO);

    await page.getByTestId('pro-pane-result').click();
    await expect(page.getByTestId('pro-result-pane')).toBeVisible();
    await page.getByTestId('pro-result-tab-diagram').click();
    await expect(page.getByTestId('pro-structure')).toBeVisible();

    // List view is the default at phone width; the SVG canvas is not rendered at all.
    await expect(page.getByTestId('pro-structure-list')).toBeVisible();
    await expect(page.getByTestId('pro-structure-tree')).toHaveCount(0);
    await expect(page.getByTestId('pro-structure-list-node').first()).toBeVisible();
    await expect(page.getByTestId('pro-structure-marker-empty').first()).toBeVisible();
    await expectNoHorizontalOverflow(page, 'pro structure mobile list');
    await page.screenshot({ path: join(SHOT_DIR, 'mobile-list.png'), fullPage: true });

    // A list row opens the same drawer.
    await page.locator('[data-testid="pro-structure-list-node"][data-node-name="空池"]').click();
    await expect(page.getByTestId('pro-structure-drawer-title')).toHaveText('空池');
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOT_DIR, 'mobile-drawer.png') });
  });
});
