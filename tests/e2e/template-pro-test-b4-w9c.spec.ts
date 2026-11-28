import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

/**
 * B4-W9c: the 「测试」 tab of the professional editor (design §5.2).
 * Domain → DNS path → first matching rule → destination, the jump back to the left pane,
 * the same path highlighted in the W9b structure diagram, the 「无法离线判断」 branch for
 * GEOSITE / rule sets, and a phone width without horizontal scrolling.
 */

const SHOT_DIR = join(process.cwd(), '.baseline', 'b4-w9c');
const ORIGIN = E2E_ORIGIN;
const JSON_HEADERS = { origin: ORIGIN, 'content-type': 'application/json' };

const SAMPLE_MIHOMO = `dns:
  enable: true
  enhanced-mode: fake-ip
  nameserver:
    - 223.5.5.5
  nameserver-policy:
    '+.corp.example':
      - 10.0.0.1
  fake-ip-filter:
    - '+.lan'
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
  - DOMAIN-SUFFIX,example.com,主选择
  - GEOSITE,cn,主选择
  - RULE-SET,ads,主选择
  - IP-CIDR,1.2.3.0/24,主选择,no-resolve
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

test.describe('B4-W9c pro editor domain test', () => {
  test.beforeEach(async ({ page }) => {
    await mkdir(SHOT_DIR, { recursive: true });
    await signInAdmin(page);
  });

  test('shows the DNS path, the first matching rule and the destination, jumps to the line and highlights the path in the structure diagram', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/admin/templates/pro');
    await expect(page.getByTestId('template-pro-page')).toBeVisible();
    await setEditorText(page, SAMPLE_MIHOMO);

    await page.getByTestId('pro-result-tab-test').click();
    await expect(page.getByTestId('pro-domain-test')).toBeVisible();

    // 0. Capability boundary is stated on screen (design §5.2).
    await expect(page.getByTestId('pro-test-boundary')).toContainText('GEOIP、GEOSITE');
    await expect(page.getByTestId('pro-test-boundary')).toContainText('进程名、端口、网络类型要手动填写');

    // 1. A domain that hits DOMAIN-SUFFIX: default nameserver, first match, then the destination.
    await page.getByTestId('pro-test-input').fill('www.example.com');
    await expect(page.getByTestId('pro-test-dns')).toContainText('没有命中 nameserver-policy');
    await expect(page.getByTestId('pro-test-dns')).toContainText('223.5.5.5');
    await expect(page.getByTestId('pro-test-dns')).toContainText('fake-ip');
    await expect(page.getByTestId('pro-test-match')).toContainText('DOMAIN-SUFFIX,example.com,主选择');
    await expect(page.getByTestId('pro-test-certainty')).toContainText('推演结果确定');
    await expect(page.locator('[data-testid="pro-test-hop"][data-hop-name="主选择"]')).toBeVisible();
    await expect(page.locator('[data-testid="pro-test-hop"][data-hop-name="香港"]')).toBeVisible();
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-domain-test.png') });

    // 2. Clicking the matched rule jumps the left pane to its line (W9a jump, reused).
    await page.getByTestId('pro-test-match').click();
    await expect(sourceEditor(page).locator('.cm-pro-jump-line')).toHaveCount(1);

    // 3. nameserver-policy wins for a matching suffix.
    await page.getByTestId('pro-test-input').fill('api.corp.example');
    await expect(page.getByTestId('pro-test-dns')).toContainText('+.corp.example');
    await expect(page.getByTestId('pro-test-dns')).toContainText('10.0.0.1');

    // 4. fake-ip-filter hits are reported too.
    await page.getByTestId('pro-test-input').fill('printer.lan');
    await expect(page.getByTestId('pro-test-dns')).toContainText('fake-ip-filter');
    await expect(page.getByTestId('pro-test-dns')).toContainText('+.lan');

    // 5. GEOSITE / remote rule sets cannot be decided offline: they show a branch, not a guess.
    await page.getByTestId('pro-test-input').fill('nothing-matches.test');
    const unknownSteps = page.locator('[data-testid="pro-test-step"][data-step-status="unknown"]');
    await expect(unknownSteps).toHaveCount(2);
    await expect(unknownSteps.first()).toContainText('GEOSITE,cn,主选择');
    await expect(unknownSteps.first()).toContainText('若命中：走 主选择');
    await expect(unknownSteps.first()).toContainText('若不命中：继续往下');
    await expect(page.getByTestId('pro-test-uncertain')).toContainText('2');
    await expect(page.getByTestId('pro-test-certainty')).toHaveAttribute('data-certainty', 'conditional');
    await expect(page.getByTestId('pro-test-certainty')).toContainText('结果不完全确定');
    // The no-resolve IP rule is skipped instead of triggering a lookup.
    await expect(page.locator('[data-testid="pro-test-step"][data-step-status="skipped"]').last()).toContainText(
      'no-resolve',
    );
    await expect(page.getByTestId('pro-test-match')).toContainText('MATCH,主选择');
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-unknown-branch.png') });

    // 6. The same path is highlighted in the structure diagram (design §5.2 step 3).
    await page.getByTestId('pro-result-tab-diagram').click();
    await expect(page.getByTestId('pro-structure')).toBeVisible();
    await expect(page.getByTestId('pro-structure-test-path')).toBeVisible();
    expect(await page.locator('[data-testid="pro-structure-node"][data-test-path="true"]').count()).toBeGreaterThan(0);
    await page.screenshot({ path: join(SHOT_DIR, 'desktop-structure-highlight.png') });

    // 7. Clearing the highlight removes it without touching the config.
    await page.getByTestId('pro-structure-clear-test-path').click();
    await expect(page.getByTestId('pro-structure-test-path')).toHaveCount(0);
    await expect(page.getByTestId('pro-structure-node')).not.toHaveCount(0);

    // 8. Both themes keep the step cards readable (all colours come from the theme tokens).
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((value) => window.localStorage.setItem('private-rules-theme', value), theme);
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.getByTestId('template-pro-page')).toBeVisible();
      await setEditorText(page, SAMPLE_MIHOMO);
      await page.getByTestId('pro-result-tab-test').click();
      await page.getByTestId('pro-test-input').fill('www.example.com');
      await expect(page.getByTestId('pro-test-match')).toContainText('DOMAIN-SUFFIX');
      await page.screenshot({ path: join(SHOT_DIR, `desktop-domain-test-${theme}.png`) });
    }
  });

  test('phone width stacks the three step cards without horizontal scrolling', async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/admin/templates/pro');
    await expect(page.getByTestId('template-pro-page')).toBeVisible();
    await setEditorText(page, SAMPLE_MIHOMO);

    await page.getByTestId('pro-pane-result').click();
    await expect(page.getByTestId('pro-result-pane')).toBeVisible();
    await page.getByTestId('pro-result-tab-test').click();
    await expect(page.getByTestId('pro-domain-test')).toBeVisible();

    await page.getByTestId('pro-test-input').fill('www.example.com');
    await expect(page.getByTestId('pro-test-match')).toContainText('DOMAIN-SUFFIX');
    await expect(page.getByTestId('pro-test-route')).toBeVisible();
    await expectNoHorizontalOverflow(page, 'pro domain test mobile');
    await page.screenshot({ path: join(SHOT_DIR, 'mobile-domain-test.png'), fullPage: true });

    // Optional inputs stay usable at phone width.
    await page.getByTestId('pro-test-process').fill('Telegram');
    await page.getByTestId('pro-test-network').selectOption('udp');
    await expect(page.getByTestId('pro-test-boundary')).toBeVisible();
    await expectNoHorizontalOverflow(page, 'pro domain test mobile with inputs');
  });
});
