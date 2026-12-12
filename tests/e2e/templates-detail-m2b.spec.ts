import { expect, test, type Page } from '@playwright/test';
import { parse as parseYaml } from 'yaml';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const ORIGIN = E2E_ORIGIN;
const JSON_HEADERS = { origin: ORIGIN, 'content-type': 'application/json' };

// "策略组" is a user-facing term since r2 §4.1, so it is no longer forbidden here.
// "发布" is the approved publish-center name since beta.4 W4 (订阅中心 → 发布中心), so the template
// output tab's "查看发布" button is allowed to use it; the other jargon words stay forbidden.
const FORBIDDEN_PLAIN_WORDS = ['槽位', '组件'] as const;
const FORBIDDEN_PLAIN_REGEXES = [/\bfull\b/i, /\bminimal\b/i, /\bfork\b/i, /\boverlay\b/i] as const;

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

async function simpleOutputUrl(page: Page, templateId: string, client: string): Promise<string> {
  // Links now live in the publish center (beta.4 W4), so read the address through the API the
  // template page itself uses instead of scraping the DOM.
  const res = await page.request.get(`/api/templates/${templateId}/simple`);
  expect(res.status()).toBe(200);
  const view = (await res.json()) as {
    outputs: Array<{ links: Array<{ client: string; url: string | null }> }>;
  };
  const url = view.outputs.flatMap((output) => output.links).find((link) => link.client === client)?.url;
  expect(url, `URL for ${client}`).toBeTruthy();
  return url!;
}

async function expectNoForbiddenWords(page: Page, stageLabel: string) {
  const text = await page.evaluate(() => document.body.innerText);
  for (const word of FORBIDDEN_PLAIN_WORDS) {
    expect(text, `[${stageLabel}] must not contain forbidden word "${word}"`).not.toContain(word);
  }
  for (const regex of FORBIDDEN_PLAIN_REGEXES) {
    expect(text, `[${stageLabel}] must not match forbidden pattern ${regex}`).not.toMatch(regex);
  }
}

test.describe('M2b Template Detail 3-Tab Simple Flows, Redirects & Mobile Layout (A6)', () => {
  test('A6: add Shadowrocket without re-entering subscription -> edit AI route keeping URL unchanged with updated compiled output -> replace subscription across all clients', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await signInAdmin(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    const suffix = Date.now().toString(36);
    const initialSubUrl = `https://airport-alpha.example.test/sub?token=ALPHA_${suffix}`;
    const replacedSubUrl = `https://airport-beta.example.test/sub?token=BETA_${suffix}`;

    // Seed an existing wizard-created template with Mihomo + bound subscription
    const qcRes = await page.request.post('/api/templates/quick-create', {
      data: {
        name: `A6 测试模板 ${suffix}`,
        complexity: 'advanced',
        clients: ['mihomo'],
        clientDisplayNames: ['Clash Verge Rev'],
        clientLabels: { mihomo: 'Clash Verge Rev' },
        scenarios: [
          { id: 'domestic-direct', enabled: true },
          { id: 'ad-block', enabled: true },
          { id: 'ai', enabled: true, route: 'proxy' },
          { id: 'telegram', enabled: true, route: 'proxy' },
          { id: 'streaming', enabled: true, route: 'proxy' },
        ],
        rulesets: [],
        groupMode: 'region',
        subscriptionUrl: initialSubUrl,
        detectedRegions: ['HK', 'JP', 'US'],
        previewSummary: {
          nodeCount: 42,
          regions: { HK: 16, JP: 14, US: 12 },
          checkedAt: new Date().toISOString(),
        },
      },
      headers: JSON_HEADERS,
    });
    expect(qcRes.status()).toBe(201);
    const qcJson = (await qcRes.json()) as {
      template: { id: string };
      publications: Array<{ id: string }>;
    };
    const templateId = qcJson.template.id;
    const initialPubId = qcJson.publications[0].id;
    const pubIdsToClean = new Set<string>([initialPubId]);

    try {
      // Ensure workspace starts in simple mode
      await page.goto(`/admin/templates/${templateId}`);
      await expect(page.getByTestId('template-detail-page')).toBeVisible();
      const modeSwitch = page.getByTestId('template-mode-switch');
      await expect(modeSwitch).toHaveAttribute('data-mode', 'simple');

      // Check plain-language rule on Routing tab (simple mode)
      await expect(page.getByTestId('template-simple-mode-panel')).toBeVisible();
      await expectNoForbiddenWords(page, 'detail-routing-normal');

      // Check Nodes tab & verify write-only masked binding
      await page.getByTestId('template-tab-nodes').click();
      await expect(page.getByTestId('advanced-nodes-panel')).toBeVisible();
      await expect(page.getByTestId('node-slot-slot-main')).toBeVisible();
      await expect(page.getByTestId('node-slot-masked-slot-main')).toContainText('airport-alpha.example.test');
      const initialBodyText = await page.evaluate(() => document.body.innerText);
      expect(initialBodyText).not.toContain(`ALPHA_${suffix}`);

      // ------------------------------------------------------------
      // A6.1: Output tab -> Add Shadowrocket -> new link appears without re-entering subscription
      // ------------------------------------------------------------
      await page.getByTestId('template-tab-output').click();
      await expect(page.getByTestId('simple-output-tab')).toBeVisible();
      await expectNoForbiddenWords(page, 'detail-output-normal');

      const originalMihomoUrl = await simpleOutputUrl(page, templateId, 'mihomo');
      expect(originalMihomoUrl).toContain('/mihomo.yaml');

      await page.getByTestId('output-add-client-btn').click();
      await expect(page.getByTestId('add-client-dialog')).toBeVisible();
      await page.getByTestId('app-picker-platform-iphone').click();
      await page.getByTestId('app-option-shadowrocket').click();
      const addPubResPromise = page.waitForResponse(
        (res) => res.url().endsWith('/api/publications') && res.request().method() === 'POST',
      );
      await page.getByTestId('add-client-confirm-btn').click();
      const addPubRes = await addPubResPromise;
      expect(addPubRes.status()).toBe(201);
      const addedPub = (await addPubRes.json()) as { publication: { id: string } };
      pubIdsToClean.add(addedPub.publication.id);

      await expect(page.getByTestId('add-client-dialog')).toBeHidden();
      await expect(page.getByTestId(`simple-output-row-${addedPub.publication.id}`)).toBeVisible();
      const shadowrocketUrl = await simpleOutputUrl(page, templateId, 'shadowrocket');
      expect(shadowrocketUrl).toContain('/shadowrocket.conf');

      // Verify Shadowrocket link works immediately without re-entering subscription URL
      const srInitialRes = await page.request.get(shadowrocketUrl);
      expect(srInitialRes.status()).toBe(200);
      const srInitialText = await srInitialRes.text();
      expect(srInitialText).toContain('[Proxy Group]');
      expect(srInitialText).toContain('[Rule]');

      // Verify initial Mihomo config contains initial subscription URL in proxy-providers
      const mihomoBeforeRes = await page.request.get(originalMihomoUrl);
      expect(mihomoBeforeRes.status()).toBe(200);
      const mihomoBeforeText = await mihomoBeforeRes.text();
      expect(mihomoBeforeText).toContain('airport-alpha.example.test');
      const mihomoBeforeDoc = parseYaml(mihomoBeforeText) as {
        'proxy-groups': Array<{ name: string; proxies?: string[] }>;
      };
      const aiGroupBefore = mihomoBeforeDoc['proxy-groups'].find(
        (g) => g.name === 'ChatGPT' || g.name.includes('OpenAI'),
      );
      expect(aiGroupBefore?.proxies?.[0]).not.toBe('DIRECT');

      // ------------------------------------------------------------
      // A6.2: Visual mode -> change AI service route to DIRECT -> save -> URL unchanged + compiled output changes
      // ------------------------------------------------------------
      await page.getByTestId('template-mode-visual').click();
      await expect(modeSwitch).toHaveAttribute('data-mode', 'visual');
      await page.getByTestId('editor-center-tab-rules').click();
      const builtinToggle = page.getByTestId('visual-source-toggle-builtin');
      if ((await builtinToggle.isVisible()) && (await builtinToggle.getAttribute('aria-expanded')) !== 'true') {
        await builtinToggle.click();
      }
      await expect(page.getByTestId('template-card-row-openai')).toBeVisible();
      await page.getByTestId('expand-card-openai').click();
      const openaiOverridePanel = page.getByTestId('card-override-panel-openai');
      await expect(openaiOverridePanel).toBeVisible();
      await openaiOverridePanel.locator('select').first().selectOption('builtin:DIRECT');

      const saveRouteResPromise = page.waitForResponse(
        (res) => res.url().endsWith(`/api/templates/${templateId}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('editor-save-version-btn').click();
      expect((await saveRouteResPromise).status()).toBe(200);

      // Verify subscription URL did not change
      await page.getByTestId('template-mode-simple').click();
      await expect(modeSwitch).toHaveAttribute('data-mode', 'simple');
      await page.getByTestId('template-tab-output').click();
      await expect(page.getByTestId(`output-view-publication-${initialPubId}`)).toBeVisible();
      expect(await simpleOutputUrl(page, templateId, 'mihomo')).toBe(originalMihomoUrl);

      // Verify compiled Mihomo output reflects the new AI -> DIRECT route
      const mihomoAfterRouteRes = await page.request.get(originalMihomoUrl);
      expect(mihomoAfterRouteRes.status()).toBe(200);
      const mihomoAfterRouteDoc = parseYaml(await mihomoAfterRouteRes.text()) as {
        'proxy-groups': Array<{ name: string; proxies?: string[] }>;
      };
      const aiGroupAfter = mihomoAfterRouteDoc['proxy-groups'].find(
        (g) => g.name === 'ChatGPT' || g.name.includes('OpenAI'),
      );
      expect(aiGroupAfter?.proxies?.[0]).toBe('DIRECT');

      // ------------------------------------------------------------
      // A6.3: Nodes tab -> replace subscription -> raw URL scrubbed + ALL clients fetch valid updated config
      // ------------------------------------------------------------
      await page.getByTestId('template-tab-nodes').click();
      await page.getByTestId('node-slot-replace-slot-main').click();
      await expect(page.getByTestId('node-slot-url-slot-main')).toHaveValue('');
      await page.getByTestId('node-slot-url-slot-main').fill(replacedSubUrl);
      await page.getByTestId('node-slot-save-slot-main').click();
      await expect(page.getByTestId('node-slot-masked-slot-main')).toContainText('airport-beta.example.test');

      // Raw subscription URL must be scrubbed from DOM
      const bodyAfterReplace = await page.evaluate(() => document.body.innerText);
      expect(bodyAfterReplace).not.toContain(`BETA_${suffix}`);
      expect(bodyAfterReplace).not.toContain(replacedSubUrl);

      // Both Mihomo AND Shadowrocket endpoints remain valid and Mihomo now points to the replaced provider URL
      const mihomoAfterSubRes = await page.request.get(originalMihomoUrl);
      expect(mihomoAfterSubRes.status()).toBe(200);
      const mihomoAfterSubText = await mihomoAfterSubRes.text();
      expect(mihomoAfterSubText).toContain('airport-beta.example.test');
      expect(mihomoAfterSubText).not.toContain('airport-alpha.example.test');

      const srAfterSubRes = await page.request.get(shadowrocketUrl);
      expect(srAfterSubRes.status()).toBe(200);
      expect(await srAfterSubRes.text()).toContain('[Proxy Group]');

      // ------------------------------------------------------------
      // 390px mobile layout: zero horizontal overflow across all 3 tabs (normal & advanced) + policy group library
      // ------------------------------------------------------------
      await page.setViewportSize({ width: 390, height: 844 });
      for (const tab of ['routing', 'nodes', 'modules', 'output'] as const) {
        await page.getByTestId(`template-tab-${tab}`).click();
        await expectNoHorizontalOverflow(page);
      }

      // Switch to visual & code modes and check 390px overflow across all 4 tabs
      await page.getByTestId('template-mode-visual').click();
      for (const tab of ['routing', 'nodes', 'modules', 'output'] as const) {
        await page.getByTestId(`template-tab-${tab}`).click();
        await expectNoHorizontalOverflow(page);
      }
      await page.getByTestId('template-mode-code').click();
      await expect(page.getByTestId('template-code-mode-panel')).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await page.getByTestId('template-mode-simple').click();

      // Old route redirects
      await page.goto(`/admin/publications?selected=${initialPubId}`);
      await expect(page).toHaveURL(new RegExp(`/admin/templates/${templateId}\\?tab=output`));

      await page.goto('/admin/publications');
      await expect(page).toHaveURL(/\/admin\/templates$/);

      await page.goto('/admin/cards');
      await expect(page).toHaveURL(/\/admin\/templates\/groups/);
      await expectNoHorizontalOverflow(page);

      await page.goto('/admin/catalog');
      await expect(page).toHaveURL(/\/admin\/templates\/groups/);
      await expectNoHorizontalOverflow(page);
    } finally {
      for (const pubId of pubIdsToClean) {
        await page.request.delete(`/api/publications/${pubId}`, { headers: JSON_HEADERS }).catch(() => {});
      }
      await page.request.delete(`/api/templates/${templateId}`, { headers: JSON_HEADERS }).catch(() => {});
    }
  });
});
