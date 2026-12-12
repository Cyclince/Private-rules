import { expect, test, type Page } from '@playwright/test';
import { parse as parseYaml } from 'yaml';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const ORIGIN = E2E_ORIGIN;
const JSON_HEADERS = { origin: ORIGIN, 'content-type': 'application/json' };

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

type SimpleViewPayload = {
  outputs: Array<{ id: string; links: Array<{ client: string; url: string | null }> }>;
  nodes: { subscriptions: Array<{ slotId: string; bound: boolean }>; nodeNames: string[] };
  template: { complexity: string };
};

async function readSimpleView(page: Page, templateId: string): Promise<SimpleViewPayload> {
  const res = await page.request.get(`/api/templates/${templateId}/simple`);
  expect(res.status()).toBe(200);
  return (await res.json()) as SimpleViewPayload;
}

function mihomoUrl(view: SimpleViewPayload): string {
  const url = view.outputs.flatMap((output) => output.links).find((link) => link.client === 'mihomo')?.url;
  expect(url, 'mihomo subscription url').toBeTruthy();
  return url!;
}

async function fetchMihomo(page: Page, url: string): Promise<string> {
  const res = await page.request.get(url);
  expect(res.status()).toBe(200);
  return res.text();
}

const SAMPLE_NODES = ['🇯🇵 日本 01', '🇯🇵 东京 IEPL', '🇯🇵 大阪 家宽', '🇭🇰 香港 01', '🇭🇰 香港 02', '🇺🇸 美国 01'];

test.describe('R4b template detail: tiers, node pools, preview, modules', () => {
  test('simple 3 destinations, advanced region pool, pro custom pool with live preview, module switch in output', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await signInAdmin(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    const suffix = Date.now().toString(36);
    const subUrl = `https://airport-r4b.example.test/sub?token=R4B_${suffix}`;

    const qcRes = await page.request.post('/api/templates/quick-create', {
      data: {
        name: `R4b 三档模板 ${suffix}`,
        complexity: 'advanced',
        clients: ['mihomo'],
        clientDisplayNames: ['Clash Verge Rev'],
        clientLabels: { mihomo: 'Clash Verge Rev' },
        scenarios: [
          { id: 'domestic-direct', enabled: true },
          { id: 'ad-block', enabled: true },
          { id: 'ai', enabled: true, route: 'region:US' },
          { id: 'telegram', enabled: true, route: 'proxy' },
          { id: 'streaming', enabled: true, route: 'proxy' },
        ],
        rulesets: [],
        groupMode: 'region',
        subscriptionUrl: subUrl,
        detectedRegions: ['HK', 'JP', 'US'],
        previewSummary: {
          nodeCount: SAMPLE_NODES.length,
          regions: { JP: 3, HK: 2, US: 1 },
          status: 'ok',
          checkedAt: new Date().toISOString(),
          sampleNames: SAMPLE_NODES,
        },
      },
      headers: JSON_HEADERS,
    });
    expect(qcRes.status()).toBe(201);
    const templateId = ((await qcRes.json()) as { template: { id: string } }).template.id;

    try {
      await page.goto(`/admin/templates/${templateId}`);
      await expect(page.getByTestId('template-detail-page')).toBeVisible();
      const modeSwitch = page.getByTestId('template-mode-switch');
      await expect(modeSwitch).toHaveAttribute('data-mode', 'simple');
      await expect(page.getByTestId('template-simple-mode-panel')).toBeVisible();

      // Legacy complexity field remains readable via API
      let view = await readSimpleView(page, templateId);
      expect(view.template.complexity).toBe('advanced');

      // Switch to visual mode -> groups tab: verify existing JP region group and add SG region group
      await page.getByTestId('template-mode-visual').click();
      await expect(modeSwitch).toHaveAttribute('data-mode', 'visual');
      await page.getByTestId('editor-center-tab-groups').click();
      const groupsTab = page.getByTestId('editor-groups-tab');
      await expect(groupsTab).toBeVisible();
      await expect(groupsTab).toContainText('region-jp');

      await groupsTab.locator('select').nth(-2).selectOption('SG');
      await groupsTab.getByRole('button', { name: /添加地区组|Add region/i }).click();
      await expect(groupsTab).toContainText('region-sg');

      const saveGroupsPromise = page.waitForResponse(
        (res) => res.url().endsWith(`/api/templates/${templateId}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('editor-save-version-btn').click();
      expect((await saveGroupsPromise).status()).toBe(200);

      view = await readSimpleView(page, templateId);
      expect(view.nodes.nodeNames.length).toBeGreaterThan(0);
      let mihomo = await fetchMihomo(page, mihomoUrl(view));
      expect(mihomo).toContain('日本节点');
      expect(mihomo).toContain('新加坡节点');
      const yamlWithRegion = parseYaml(mihomo) as { 'proxy-groups': Array<{ name: string }> };
      expect(yamlWithRegion['proxy-groups'].some((group) => group.name.includes('日本节点'))).toBe(true);

      // Modules tab: switching off traffic sniffing + saving removes the section from the output
      expect(mihomo).toContain('sniffer:');
      await page.getByTestId('template-tab-modules').click();
      await expect(page.getByTestId('simple-modules-tab')).toBeVisible();
      const snifferSwitch = page.getByTestId('simple-module-switch-sniffer');
      await expect(snifferSwitch).toHaveAttribute('aria-checked', 'true');
      await snifferSwitch.click();
      await expect(snifferSwitch).toHaveAttribute('aria-checked', 'false');

      const saveModulesPromise = page.waitForResponse(
        (res) => res.url().endsWith(`/api/templates/${templateId}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('editor-save-version-btn').click();
      expect((await saveModulesPromise).status()).toBe(200);

      view = await readSimpleView(page, templateId);
      mihomo = await fetchMihomo(page, mihomoUrl(view));
      expect(mihomo).not.toContain('sniffer:');

      // Switch back to simple mode cleanly
      await page.getByTestId('template-mode-simple').click();
      await expect(modeSwitch).toHaveAttribute('data-mode', 'simple');
      await expect(page.getByTestId('template-simple-mode-panel')).toBeVisible();

      // 390px: every tab stays inside the viewport in simple mode
      await page.setViewportSize({ width: 390, height: 844 });
      for (const tab of ['routing', 'nodes', 'modules', 'output'] as const) {
        await page.getByTestId(`template-tab-${tab}`).click();
        await expectNoHorizontalOverflow(page);
      }
    } finally {
      await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS }).catch(() => {});
    }
  });

  test('adding a second airport keeps every software link unchanged', async ({ page }) => {
    test.setTimeout(120_000);
    await signInAdmin(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    const suffix = Date.now().toString(36);
    const qcRes = await page.request.post('/api/templates/quick-create', {
      data: {
        name: `R4b 多机场 ${suffix}`,
        complexity: 'advanced',
        clients: ['mihomo', 'shadowrocket'],
        clientDisplayNames: ['Clash Verge Rev', 'Shadowrocket'],
        clientLabels: { mihomo: 'Clash Verge Rev', shadowrocket: 'Shadowrocket' },
        scenarios: [
          { id: 'domestic-direct', enabled: true },
          { id: 'ad-block', enabled: true },
        ],
        rulesets: [],
        groupMode: 'region',
        subscriptionUrl: `https://airport-one.example.test/sub?token=ONE_${suffix}`,
        detectedRegions: ['HK'],
        previewSummary: {
          nodeCount: 2,
          regions: { HK: 2 },
          status: 'ok',
          checkedAt: new Date().toISOString(),
          sampleNames: ['🇭🇰 香港 01', '🇭🇰 香港 02'],
        },
      },
      headers: JSON_HEADERS,
    });
    expect(qcRes.status()).toBe(201);
    const templateId = ((await qcRes.json()) as { template: { id: string } }).template.id;

    try {
      const before = await readSimpleView(page, templateId);
      const linksBefore = before.outputs.flatMap((output) =>
        output.links.map((link) => `${link.client}:${link.url ?? ''}`),
      );
      expect(linksBefore).toHaveLength(2);
      expect(linksBefore.every((item) => !item.endsWith(':'))).toBe(true);

      await page.goto(`/admin/templates/${templateId}?tab=nodes`);
      await expect(page.getByTestId('advanced-nodes-panel')).toBeVisible();
      const groupsTab = page.getByTestId('editor-groups-tab');
      await groupsTab.getByPlaceholder('slot-backup').fill('slot-backup');
      await groupsTab.locator('input').nth(1).fill(`机场二 ${suffix}`);
      await groupsTab.getByRole('button', { name: /添加.*槽位|Add.*slot/i }).click();

      const saveSlotPromise = page.waitForResponse(
        (res) => res.url().endsWith(`/api/templates/${templateId}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('advanced-nodes-save-btn').click();
      expect((await saveSlotPromise).status()).toBe(200);

      await expect(page.getByTestId('node-slot-slot-backup')).toBeVisible();
      await page
        .getByTestId('node-slot-url-slot-backup')
        .fill(`https://airport-two.example.test/sub?token=TWO_${suffix}`);
      await page.getByTestId('node-slot-save-slot-backup').click();
      await expect(page.getByTestId('node-slot-masked-slot-backup')).toContainText('airport-two.example.test');

      const after = await readSimpleView(page, templateId);
      expect(after.nodes.subscriptions).toHaveLength(2);
      const linksAfter = after.outputs.flatMap((output) =>
        output.links.map((link) => `${link.client}:${link.url ?? ''}`),
      );
      expect(linksAfter).toEqual(linksBefore);

      // Every software still serves a valid configuration
      for (const link of after.outputs.flatMap((output) => output.links)) {
        const res = await page.request.get(link.url!);
        expect(res.status()).toBe(200);
      }

      await page.setViewportSize({ width: 390, height: 844 });
      await expectNoHorizontalOverflow(page);
    } finally {
      await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS }).catch(() => {});
    }
  });
});
