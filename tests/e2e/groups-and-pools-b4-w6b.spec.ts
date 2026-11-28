import { mkdir } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const SHOT_DIR = '.baseline/b4-w6b';
const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };

const BUILTIN_CARD_ID = 'openai';
const BUILTIN_CARD_NAME = '🤖 OpenAI / ChatGPT';
const BUILTIN_LOW_RATE_POOL = 'builtin:trait-low-rate';

async function signIn(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

async function resetBuiltinCard(page: Page, key = BUILTIN_CARD_ID) {
  const res = await page.request.delete(`/api/builtin-edits/card/${key}`, { headers: JSON_HEADERS });
  expect([200, 404]).toContain(res.status());
}

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBeLessThanOrEqual(0);
}

test.describe('B4-W6b policy groups, pool summaries and history', () => {
  test.beforeAll(async () => {
    await mkdir(SHOT_DIR, { recursive: true });
  });

  test('built-in policy group: edit in place, "my changes" undo, restore defaults, history drawer', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await signIn(page);
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await resetBuiltinCard(page);

    const editedName = `W6b 内置改名 ${Date.now().toString(36)}`;

    try {
      // A built-in group can be edited directly: no copy is required any more.
      await page.goto('/admin/templates/groups');
      await expect(page.getByTestId('cards-page')).toBeVisible();
      const card = page.getByTestId(`card-item-${BUILTIN_CARD_ID}`);
      await expect(card).toBeVisible();
      await expect(page.getByTestId(`card-edit-${BUILTIN_CARD_ID}`)).toBeEnabled();
      await expect(page.getByTestId(`card-delete-${BUILTIN_CARD_ID}`)).toHaveCount(0);
      await expectNoHorizontalOverflow(page);

      await page.getByTestId(`card-edit-${BUILTIN_CARD_ID}`).click();
      await expect(page.getByTestId('card-form-dialog')).toBeVisible();
      // The identifier of a built-in group is locked, the rest is editable.
      await expect(page.getByTestId('card-form-slug')).toBeDisabled();
      await expect(page.getByTestId('card-form-slug-locked')).toBeVisible();
      await page.getByTestId('card-form-name').fill(editedName);
      await page.getByTestId('card-form-submit').click();
      await expect(page.getByTestId('card-form-dialog')).toBeHidden();
      await expect(card).toContainText(editedName);
      await page.screenshot({ path: `${SHOT_DIR}/groups-builtin-edited.png`, fullPage: true });

      // The change is listed as plain-language "my changes" and can be undone item by item.
      await page.getByTestId(`card-view-${BUILTIN_CARD_ID}`).click();
      await expect(page.getByTestId('card-detail-sheet')).toBeVisible();
      await expect(page.getByTestId('builtin-edits-panel')).toBeVisible();
      await expect(page.getByTestId('builtin-edits-list').locator('li')).toHaveCount(1);
      await expect(page.getByTestId('builtin-edit-row-0')).toContainText('名称');
      await expect(page.getByTestId('builtin-edit-row-0')).not.toContainText('overlay');
      await page.screenshot({ path: `${SHOT_DIR}/groups-my-changes.png`, fullPage: true });

      await page.getByTestId('builtin-edit-revert-0').click();
      await expect(page.getByTestId('builtin-edits-empty')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('card-detail-sheet')).toBeHidden();
      await expect(card).toContainText(BUILTIN_CARD_NAME);

      // Edit again, then restore the built-in defaults from the panel.
      await page.getByTestId(`card-edit-${BUILTIN_CARD_ID}`).click();
      await page.getByTestId('card-form-name').fill(`${editedName} 2`);
      await page.getByTestId('card-form-submit').click();
      await expect(page.getByTestId('card-form-dialog')).toBeHidden();
      await page.getByTestId(`card-view-${BUILTIN_CARD_ID}`).click();
      await expect(page.getByTestId('builtin-edit-row-0')).toBeVisible();
      await page.getByTestId('builtin-edits-reset').click();
      await expect(page.getByTestId('builtin-edits-reset-confirm')).toBeVisible();
      await page.getByTestId('builtin-edits-reset-confirm-btn').click();
      await expect(page.getByTestId('builtin-edits-empty')).toBeVisible();

      // The shared history drawer lists the saves of this built-in group.
      await page.getByTestId('card-detail-history-btn').click();
      const drawer = page.getByTestId('history-drawer');
      await expect(drawer).toBeVisible();
      await expect(drawer.getByTestId('history-list').locator('li')).not.toHaveCount(0);
      await page.screenshot({ path: `${SHOT_DIR}/groups-history-drawer.png`, fullPage: true });
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);

      await page.keyboard.press('Escape').catch(() => undefined);
      await page.reload();
      await expect(page.getByTestId(`card-item-${BUILTIN_CARD_ID}`)).toContainText(BUILTIN_CARD_NAME);

      const list = await page.request.get('/api/cards?origin=builtin&limit=200');
      expect(list.status()).toBe(200);
      const payload = (await list.json()) as { cards: Array<{ id: string; name: string }> };
      expect(payload.cards.find((item) => item.id === BUILTIN_CARD_ID)?.name).toBe(BUILTIN_CARD_NAME);
    } finally {
      await resetBuiltinCard(page).catch(() => undefined);
    }
  });

  test('copying a policy group keeps its name and the list adds the copy time', async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page);
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 900 });

    let forkedId: string | null = null;
    try {
      await page.goto('/admin/templates/groups');
      await expect(page.getByTestId('cards-page')).toBeVisible();

      const forkResponsePromise = page.waitForResponse(
        (res) => res.url().includes(`/api/cards/${BUILTIN_CARD_ID}/fork`) && res.request().method() === 'POST',
      );
      await page.getByTestId(`card-fork-${BUILTIN_CARD_ID}`).click();
      const forkResponse = await forkResponsePromise;
      expect(forkResponse.status()).toBe(201);
      const forked = ((await forkResponse.json()) as { card: { id: string; name: string } }).card;
      forkedId = forked.id;

      // No "(副本)" suffix and no version numbers: the copy keeps the original name.
      expect(forked.name).toBe(BUILTIN_CARD_NAME);
      await expect(page.getByTestId(`card-item-${forkedId}`)).toContainText(BUILTIN_CARD_NAME);
      await expect(page.getByTestId(`card-copied-at-${forkedId}`)).toContainText('复制于');
      const listText = await page.getByTestId('cards-list').innerText();
      expect(listText).not.toMatch(/副本|\(copy\)|\bv[12]\b/i);
      await page.screenshot({ path: `${SHOT_DIR}/groups-copied-same-name.png`, fullPage: true });
    } finally {
      if (forkedId) {
        await page.request.delete(`/api/cards/${forkedId}`, { headers: JSON_HEADERS }).catch(() => undefined);
      }
    }
  });

  test('node pool cards show plain keywords and keep the raw rule in the detail fold', async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page);
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.goto('/admin/templates/pools');
    await expect(page.getByTestId('pools-page')).toBeVisible();

    const card = page.getByTestId(`pool-card-${BUILTIN_LOW_RATE_POOL}`);
    await expect(card).toBeVisible();
    const chip = page.getByTestId(`pool-filter-${BUILTIN_LOW_RATE_POOL}-include`);
    await expect(chip).toContainText('按关键词：低倍率');
    await expect(chip).toContainText('等');
    // No regex syntax anywhere on the card.
    const cardText = await card.innerText();
    expect(cardText).not.toContain('(?:');
    expect(cardText).not.toContain('[^');
    expect(cardText).not.toContain('\\');
    await page.screenshot({ path: `${SHOT_DIR}/pools-plain-summary.png`, fullPage: true });

    // The original rule only shows inside the collapsed advanced area of the detail page.
    await page.getByTestId(`pool-open-${BUILTIN_LOW_RATE_POOL}`).click();
    await expect(page.getByTestId('pool-detail-page')).toBeVisible();
    await expect(page.getByTestId('pool-advanced-include')).toBeHidden();
    await page.getByTestId('pool-advanced-filters').locator('summary').click();
    await expect(page.getByTestId('pool-advanced-include')).toBeVisible();
    await expect(page.getByTestId('pool-advanced-include')).toContainText('低倍率');
    await expect(page.getByTestId('pool-advanced-include')).toContainText('[^');
    await page.screenshot({ path: `${SHOT_DIR}/pool-detail-advanced.png`, fullPage: true });
  });

  test('mobile widths: sub-nav and cards do not scroll sideways', async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page);
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    await page.setViewportSize({ width: 390, height: 844 });

    await page.goto('/admin/templates/groups');
    await expect(page.getByTestId('cards-page')).toBeVisible();
    await expect(page.getByTestId('subnav-groups')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: `${SHOT_DIR}/groups-mobile.png`, fullPage: true });

    await page.goto('/admin/templates/pools');
    await expect(page.getByTestId('pools-page')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: `${SHOT_DIR}/pools-mobile.png`, fullPage: true });
  });
});
