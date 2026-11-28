import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

/** Seeds real rulesets through the public API so the rules page is tall enough to scroll. */
async function seedRulesets(page: Page, rulesetCount: number, rulesPerRuleset: number): Promise<string[]> {
  const ids: string[] = [];
  const stamp = Date.now().toString(36);
  for (let index = 0; index < rulesetCount; index += 1) {
    const name = `SearchStability-${stamp}-${String(index).padStart(2, '0')}`;
    const createRes = await page.request.post('/api/rulesets', { data: { name }, headers: JSON_HEADERS });
    expect(createRes.status()).toBe(201);
    const payload = (await createRes.json()) as { data: { categories: Array<{ id: string; name: string }> } };
    const created = payload.data.categories.find((item) => item.name === name);
    expect(created).toBeTruthy();
    ids.push(created!.id);

    const lines = Array.from(
      { length: rulesPerRuleset },
      (_, ruleIndex) => `DOMAIN-SUFFIX,stable-${index}-${ruleIndex}.stable-search.test`,
    ).join('\n');
    const importRes = await page.request.post(`/api/rulesets/${created!.id}/rules/import`, {
      data: { text: lines, confirm: true, replaceConflicts: true },
      headers: JSON_HEADERS,
    });
    expect(importRes.status()).toBe(200);
  }
  return ids;
}

async function deleteRulesets(page: Page, ids: string[]) {
  for (const id of ids) {
    await page.request.delete(`/api/rulesets/${id}`, { headers: JSON_HEADERS });
  }
}

type SearchBoxState = { scrollY: number; inputY: number; focused: boolean };

async function readSearchBoxState(page: Page): Promise<SearchBoxState> {
  return page.evaluate(() => {
    const element = document.querySelector<HTMLInputElement>('[data-testid="all-rules-search-input"]');
    if (!element) throw new Error('search input not found');
    const rect = element.getBoundingClientRect();
    return {
      scrollY: window.scrollY,
      inputY: Math.round(rect.top * 100) / 100,
      focused: document.activeElement === element,
    };
  });
}

const VIEWPORTS = [
  { label: 'desktop 1280x800', width: 1280, height: 800 },
  { label: 'mobile 390x844', width: 390, height: 844 },
];

const QUERY = 'stable';

for (const viewport of VIEWPORTS) {
  test(`${viewport.label}: typing in the all-rules search keeps the page scroll and the input still`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signInAdmin(page);
    const rulesetIds = await seedRulesets(page, 24, 6);

    try {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/admin/rules');

      const input = page.getByTestId('all-rules-search-input');
      await expect(input).toBeVisible();
      await expect(page.getByTestId('rulesets-list')).toBeVisible();
      // Let lazy chunks, fonts and card stagger animations settle before measuring.
      await page.waitForTimeout(600);

      await input.scrollIntoViewIfNeeded();
      await input.click();
      let idle = await readSearchBoxState(page);
      if (idle.scrollY === 0) {
        await page.evaluate(() => window.scrollBy(0, 120));
        idle = await readSearchBoxState(page);
      }
      expect(idle.scrollY, 'precondition: page must be scrolled away from the top').toBeGreaterThan(0);
      expect(idle.inputY, 'precondition: search input must be inside the viewport').toBeGreaterThan(0);
      expect(idle.inputY).toBeLessThan(viewport.height);
      expect(idle.focused).toBe(true);

      // One character at a time, each interval well past the 260ms debounce that syncs ?q= into the URL.
      let typed = '';
      for (const char of QUERY) {
        await input.pressSequentially(char, { delay: 340 });
        typed += char;
        // Give the debounce, the router navigation and the search request time to finish.
        await page.waitForTimeout(420);

        const state = await readSearchBoxState(page);
        expect(state.scrollY, `window.scrollY must not jump after typing "${typed}"`).toBeGreaterThan(0);
        expect(
          Math.abs(state.inputY - idle.inputY),
          `search input must stay put after typing "${typed}" (y ${state.inputY} vs ${idle.inputY})`,
        ).toBeLessThanOrEqual(4);
        expect(state.focused, `search input must keep focus after typing "${typed}"`).toBe(true);
      }

      // Search semantics are unchanged: ?q= is synced and matching rules are rendered.
      await expect(page).toHaveURL(new RegExp(`[?&]q=${QUERY}`));
      await expect(page.getByTestId('all-rules-group-manual')).toContainText('stable-0-0.stable-search.test');
    } finally {
      await deleteRulesets(page, rulesetIds);
    }
  });
}
