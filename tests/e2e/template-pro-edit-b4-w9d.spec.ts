import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

/**
 * B4-W9d: the 「积木」 forms rewrite the left-pane YAML in place (design §5.0 双向联动).
 *
 * Every assertion compares the CodeMirror lines before and after an edit: only the lines that
 * belong to the edited node may change; comments, blank lines, anchors and the rest of the file
 * must stay byte-identical. Also covers reference syncing on rename, rule insertion,
 * Cmd/Ctrl+Z undo, the read-only drawer while the YAML is broken, and a phone-width drawer
 * without horizontal scrolling.
 */

const SHOT_DIR = join(process.cwd(), '.baseline', 'b4-w9d');
const ORIGIN = E2E_ORIGIN;
const JSON_HEADERS = { origin: ORIGIN, 'content-type': 'application/json' };

const SAMPLE_MIHOMO = `# personal profile — keep this comment

mixed-port: 7890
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
rule-providers:
  ads:
    type: http
    behavior: domain
    format: mrs
    url: https://example.com/ads.mrs
rules:
  - RULE-SET,ads,主选择
  - DOMAIN-SUFFIX,example.com,主选择
  - MATCH,主选择
dns:
  enable: true
  enhanced-mode: fake-ip
  nameserver:
    - 223.5.5.5
  fake-ip-filter:
    - '+.lan'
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

/** Every visible left-pane line, exactly as written (CodeMirror keeps leading spaces in textContent). */
async function editorLines(page: Page): Promise<string[]> {
  return sourceEditor(page).locator('.cm-line').allTextContents();
}

/** 1-based line numbers that differ between two equally long snapshots. */
function changedLines(before: readonly string[], after: readonly string[]): number[] {
  const changed: number[] = [];
  for (let index = 0; index < Math.max(before.length, after.length); index += 1) {
    if (before[index] !== after[index]) changed.push(index + 1);
  }
  return changed;
}

/** Index of the single line inserted into `after`, or throws. */
function insertedLineIndex(before: readonly string[], after: readonly string[]): number {
  expect(after.length).toBe(before.length + 1);
  let index = 0;
  while (index < before.length && before[index] === after[index]) index += 1;
  expect(after.slice(index + 1)).toEqual(before.slice(index));
  return index;
}

async function openBlockEditor(page: Page, kind: 'group' | 'pool' | 'source', name: string) {
  const row = page.getByTestId(`pro-block-group-${kind}`).locator('li').filter({ hasText: name }).first();
  await row.locator('[data-testid^="pro-block-edit-"]').click();
  await expect(page.getByTestId('pro-edit-drawer')).toBeVisible();
}

test.describe('B4-W9d right-pane forms rewrite the left-pane YAML', () => {
  test.beforeEach(async ({ page }) => {
    await mkdir(SHOT_DIR, { recursive: true });
    await signInAdmin(page);
    // Tall viewport so CodeMirror renders every line of the fixture (virtualised otherwise).
    await page.setViewportSize({ width: 1280, height: 1900 });
  });

  test('edits a group type, renames with reference sync, inserts a rule, undoes it and edits DNS', async ({ page }) => {
    test.setTimeout(150_000);
    await page.goto('/admin/templates/pro');
    await expect(page.getByTestId('template-pro-page')).toBeVisible();
    await setEditorText(page, SAMPLE_MIHOMO);
    await expect(page.getByTestId('pro-block-group-group')).toBeVisible();

    const original = await editorLines(page);
    expect(original[original.indexOf('  - name: 主选择') + 1]).toBe('    type: select');

    // 1. Change one policy-group type: the type line changes, nothing else does.
    await openBlockEditor(page, 'group', '主选择');
    await expect(page.getByTestId('pro-edit-title')).toContainText('策略组');
    await page.getByTestId('pro-edit-type').selectOption('fallback');
    await page.waitForTimeout(400); // let the sheet motion finish before the screenshot
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-group-form.png') });
    await page.getByTestId('pro-edit-save').click();
    await expect(page.getByTestId('pro-edit-drawer')).toBeHidden();
    await expect
      .poll(async () => (await editorLines(page)).join('\n'))
      .toContain('  - name: 主选择\n    type: fallback');

    const afterType = await editorLines(page);
    expect(changedLines(original, afterType)).toEqual([original.indexOf('    type: select') + 1]);
    // The cursor lands on the edited block, and the highlight is a brief flash (class stays).
    await expect(sourceEditor(page).locator('.cm-pro-jump-line')).toHaveCount(1);

    // 2. Rename the group: every reference (3 rules here) follows, and only those lines change.
    await openBlockEditor(page, 'group', '主选择');
    await page.getByTestId('pro-edit-name').fill('Primary');
    await expect(page.getByTestId('pro-edit-rename-hint')).toContainText('3 处引用');
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-rename-hint.png') });
    await page.getByTestId('pro-edit-save').click();
    await expect.poll(async () => (await editorLines(page)).join('\n')).toContain('  - MATCH,Primary');

    const afterRename = await editorLines(page);
    const nameLine = original.indexOf('  - name: 主选择');
    const ruleSetLine = original.indexOf('  - RULE-SET,ads,主选择');
    const domainLine = original.indexOf('  - DOMAIN-SUFFIX,example.com,主选择');
    const matchLine = original.indexOf('  - MATCH,主选择');
    expect(afterRename[nameLine]).toBe('  - name: Primary');
    expect(afterRename[ruleSetLine]).toBe('  - RULE-SET,ads,Primary');
    expect(afterRename[domainLine]).toBe('  - DOMAIN-SUFFIX,example.com,Primary');
    expect(afterRename[matchLine]).toBe('  - MATCH,Primary');
    expect(changedLines(afterType, afterRename)).toEqual(
      [nameLine + 1, ruleSetLine + 1, domainLine + 1, matchLine + 1].sort((a, b) => a - b),
    );
    // Comments and blank lines survive untouched.
    expect(afterRename[0]).toBe('# personal profile — keep this comment');
    expect(afterRename).toContain('    filter: "(?i)香港"');
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-after-rename.png') });

    // 3. Insert a rule: `rules` grows by exactly one line, right before the trailing MATCH.
    await page.getByTestId('pro-edit-rules').click();
    await expect(page.getByTestId('pro-edit-drawer')).toBeVisible();
    await expect(page.getByTestId('pro-edit-rule-row-0')).toContainText('RULE-SET,ads,Primary');
    await page.getByTestId('pro-edit-rule-type').selectOption('GEOIP');
    await page.getByTestId('pro-edit-rule-value').fill('cn');
    await page.getByTestId('pro-edit-rule-target').selectOption('香港');
    await page.getByTestId('pro-edit-rule-insert').click();
    await expect.poll(async () => (await editorLines(page)).length).toBe(afterRename.length + 1);

    const withRule = await editorLines(page);
    const insertedAt = insertedLineIndex(afterRename, withRule);
    expect(insertedAt).toBe(withRule.indexOf('  - MATCH,Primary') - 1);
    expect(withRule[insertedAt]).toBe('  - GEOIP,cn,香港');
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-rule-insert.png') });
    await page.getByTestId('pro-edit-close').click();
    await expect(page.getByTestId('pro-edit-drawer')).toBeHidden();

    // 4. One undo reverts the rewrite (CodeMirror history), back to the pre-insert text.
    await sourceEditor(page).locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+Z');
    await expect.poll(async () => (await editorLines(page)).join('\n')).not.toContain('GEOIP,cn,香港');
    expect(await editorLines(page)).toEqual(afterRename);

    // 5. DNS form: only the `dns:` block changes.
    await page.getByTestId('pro-block-edit-module:dns').click();
    await expect(page.getByTestId('pro-edit-drawer')).toBeVisible();
    await expect(page.getByTestId('pro-edit-title')).toContainText('DNS');
    await page.getByTestId('pro-edit-enhanced-mode').selectOption('redir-host');
    await page.getByTestId('pro-edit-nameserver-add-input').fill('https://dns.example/dns-query');
    await page.getByTestId('pro-edit-nameserver-add').click();
    await page.getByTestId('pro-edit-save').click();
    await expect.poll(async () => (await editorLines(page)).join('\n')).toContain('enhanced-mode: redir-host');

    const afterDns = await editorLines(page);
    const dnsLine = afterRename.indexOf('dns:');
    for (const line of changedLines(afterRename, afterDns)) expect(line).toBeGreaterThan(dnsLine + 1);
    expect(afterDns).toContain('    - https://dns.example/dns-query');
    expect(afterDns[0]).toBe('# personal profile — keep this comment');

    // 6. A proxy provider is a node pool as well; an invalid interval is refused without a write.
    await openBlockEditor(page, 'source', 'main');
    await expect(page.getByTestId('pro-edit-title')).toContainText('节点池');
    const beforeProvider = await editorLines(page);
    await page.getByTestId('pro-edit-interval').fill('0');
    await page.getByTestId('pro-edit-save').click();
    await expect(page.getByTestId('pro-edit-error')).toContainText('1 到 86400');
    await expect(page.getByTestId('pro-edit-drawer')).toBeVisible();
    expect(await editorLines(page)).toEqual(beforeProvider);
    await page.getByTestId('pro-edit-filter').fill('(?i)香港');
    await page.getByTestId('pro-edit-interval').fill('7200');
    await page.getByTestId('pro-edit-save').click();
    await expect.poll(async () => (await editorLines(page)).join('\n')).toContain('    interval: 7200');
    const afterProvider = await editorLines(page);
    expect(afterProvider).toContain('    filter: (?i)香港');
    expect(afterProvider).toHaveLength(beforeProvider.length + 1);

    // 7. A filter-style group is a node pool too: only its filter line changes.
    await openBlockEditor(page, 'pool', '香港');
    await expect(page.getByTestId('pro-edit-title')).toContainText('节点池');
    await page.getByTestId('pro-edit-filter').fill('(?i)hk');
    await page.getByTestId('pro-edit-save').click();
    // The group's filter keeps the double quotes it was written with.
    await expect.poll(async () => (await editorLines(page)).join('\n')).toContain('    filter: "(?i)hk"');
    const afterPool = await editorLines(page);
    expect(changedLines(afterProvider, afterPool)).toEqual([afterProvider.indexOf('    filter: "(?i)香港"') + 1]);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-after-pool-edit.png') });
  });

  test('a drawer opened on broken YAML is read-only and names the broken line', async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto('/admin/templates/pro');
    await expect(page.getByTestId('template-pro-page')).toBeVisible();
    await setEditorText(page, SAMPLE_MIHOMO);
    await expect(page.getByTestId('pro-block-group-group')).toBeVisible();

    await setEditorText(page, BROKEN_INDENT);
    await expect(page.getByTestId('pro-stale-badge')).toBeVisible();
    await expect(page.getByTestId('pro-result-tab-issues')).toBeVisible();

    // The stale 「积木」 list still opens, but the form refuses to write back.
    await page.getByTestId('pro-result-tab-blocks').click();
    await page.getByTestId('pro-edit-rules').click();
    await expect(page.getByTestId('pro-edit-broken')).toContainText('第 3 行');
    await expect(page.getByTestId('pro-edit-rule-insert')).toBeDisabled();
    await expect(page.getByTestId('pro-edit-rule-type')).toBeDisabled();
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-broken-readonly.png') });

    // Same for a policy group form.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('pro-edit-drawer')).toBeHidden();
    await openBlockEditor(page, 'group', '主选择');
    await expect(page.getByTestId('pro-edit-broken')).toContainText('第 3 行');
    await expect(page.getByTestId('pro-edit-name')).toBeDisabled();
    await expect(page.getByTestId('pro-edit-save')).toBeDisabled();
  });

  test('phone width opens the drawer without horizontal scrolling', async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/admin/templates/pro');
    await expect(page.getByTestId('template-pro-page')).toBeVisible();
    await setEditorText(page, SAMPLE_MIHOMO);

    await page.getByTestId('pro-pane-result').click();
    await expect(page.getByTestId('pro-result-pane')).toBeVisible();
    await openBlockEditor(page, 'group', '主选择');
    await expect(page.getByTestId('pro-edit-type')).toBeVisible();
    await expect(page.getByTestId('pro-edit-save')).toBeVisible();
    await expectNoHorizontalOverflow(page, 'pro block editor mobile');
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOT_DIR, 'mobile-group-form.png'), fullPage: true });

    await page.getByTestId('pro-edit-cancel').click();
    await expect(page.getByTestId('pro-edit-drawer')).toBeHidden();
    await expectNoHorizontalOverflow(page, 'pro blocks mobile after cancel');
  });
});
