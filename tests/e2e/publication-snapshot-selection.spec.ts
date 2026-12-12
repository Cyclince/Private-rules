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

async function openVisualOutputTab(page: Page) {
  const modeSwitch = page.getByTestId('template-mode-switch');
  await expect(modeSwitch).toBeVisible();
  if ((await modeSwitch.getAttribute('data-mode')) !== 'visual') {
    await page.getByTestId('template-mode-visual').click();
    await expect(modeSwitch).toHaveAttribute('data-mode', 'visual');
  }
  await page.getByTestId('template-tab-output').click();
}

async function createTemplateWithSnapshot(page: Page, namePrefix: string, suffix: string) {
  const tplRes = await page.request.post('/api/templates', {
    data: { name: `${namePrefix}-${suffix}`, slug: `${namePrefix.toLowerCase()}-${suffix}`, starterTier: 'light' },
    headers: JSON_HEADERS,
  });
  expect(tplRes.status()).toBe(201);
  const tpl = (await tplRes.json()) as {
    template: { id: string; baseBody: Record<string, unknown> };
  };
  const templateId = tpl.template.id;
  const baseBody = tpl.template.baseBody;

  const patchDirect = await page.request.patch(`/api/templates/${templateId}`, {
    data: {
      baseBody: { ...baseBody, modules: [], final: { kind: 'builtin', id: 'DIRECT' } },
      note: 'snap-direct',
    },
    headers: JSON_HEADERS,
  });
  expect(patchDirect.status()).toBe(200);

  const snapsRes = await page.request.get(`/api/snapshots?kind=template&objectId=${templateId}`);
  expect(snapsRes.status()).toBe(200);
  const { snapshots } = (await snapsRes.json()) as {
    snapshots: Array<{ id: string; createdAt: string; summary: string }>;
  };
  expect(snapshots.length).toBeGreaterThan(0);

  return { templateId, baseBody, snapId: snapshots[0].id };
}

test.describe('AGY-C4-D03: PublicationFormDialog timestamped snapshot selection & legacy pin compatibility', () => {
  test('first-time creation with timestamped snapshot & keeps pin on snapshot fetch error', async ({ page }) => {
    await signInAdmin(page);
    const suffix = Date.now().toString(36);
    const initialBackupRes = await page.request.get('/api/backup?includeSnapshots=true');
    expect(initialBackupRes.status()).toBe(200);
    const initialBackup = (await initialBackupRes.json()) as Record<string, unknown>;

    try {
      const { templateId, baseBody, snapId } = await createTemplateWithSnapshot(page, 'SnapCreate', suffix);

      // Advance live template to REJECT so frozen DIRECT snapshot is distinguishable
      const patchReject = await page.request.patch(`/api/templates/${templateId}`, {
        data: {
          baseBody: { ...baseBody, modules: [], final: { kind: 'builtin', id: 'REJECT' } },
          note: 'snap-reject',
        },
        headers: JSON_HEADERS,
      });
      expect(patchReject.status()).toBe(200);

      await page.goto(`/admin/templates/${templateId}?tab=output`);
      await openVisualOutputTab(page);
      await expect(page.getByTestId('advanced-output-panel')).toBeVisible();

      const pubSlug = `snap-create-${suffix}`;
      await page.getByTestId('publications-create-btn').click();
      await expect(page.getByTestId('publication-form-dialog')).toBeVisible();

      const versionSelect = page.getByTestId('pub-form-version');
      await expect(versionSelect.locator(`option[value="snap:${snapId}"]`)).toBeAttached();
      const optionText = await versionSelect.locator(`option[value="snap:${snapId}"]`).innerText();
      expect(optionText).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
      expect(optionText).not.toMatch(/\bv\d+\b/i);

      await page.getByTestId('pub-form-slug').fill(pubSlug);
      await versionSelect.selectOption(`snap:${snapId}`);
      await page.getByTestId('pub-form-access-public').click();

      const createReqPromise = page.waitForRequest(
        (req) => req.url().endsWith('/api/publications') && req.method() === 'POST',
      );
      const createResPromise = page.waitForResponse(
        (res) => res.url().endsWith('/api/publications') && res.request().method() === 'POST',
      );
      await page.getByTestId('pub-form-submit').click();

      const createBody = (await createReqPromise).postDataJSON() as Record<string, unknown>;
      expect(createBody.pinnedSnapshotId).toBe(snapId);
      expect(createBody).not.toHaveProperty('pinnedVersion');

      const createRes = await createResPromise;
      expect(createRes.status()).toBe(201);
      const createdPubId = ((await createRes.json()) as { publication: { id: string } }).publication.id;
      await expect(page.getByTestId('publication-form-dialog')).toBeHidden();

      expect(await (await page.request.get(`/p/${pubSlug}/mihomo.yaml`)).text()).toContain('MATCH,DIRECT');

      // Snapshot fetch error on edit preserves existing pin selection & submit
      await page.route(`**/api/snapshots?kind=template&objectId=${templateId}**`, (route) =>
        route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'INTERNAL', message: 'boom' } }),
        }),
      );

      await page.getByTestId(`publication-edit-${createdPubId}`).click();
      await expect(page.getByTestId('publication-form-dialog')).toBeVisible();
      await expect(page.getByTestId('pub-form-snapshots-error')).toBeVisible();
      await expect(page.getByTestId('pub-form-version')).toHaveValue(`snap:${snapId}`);

      const renamedSlug = `${pubSlug}-kept`;
      await page.getByTestId('pub-form-slug').fill(renamedSlug);

      const keepPatchReqPromise = page.waitForRequest(
        (req) => req.url().endsWith(`/api/publications/${createdPubId}`) && req.method() === 'PATCH',
      );
      const keepPatchResPromise = page.waitForResponse(
        (res) => res.url().endsWith(`/api/publications/${createdPubId}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('pub-form-submit').click();

      const keepPatchBody = (await keepPatchReqPromise).postDataJSON() as Record<string, unknown>;
      expect(keepPatchBody.pinnedSnapshotId).toBeUndefined();
      expect(keepPatchBody.pinnedVersion).toBeUndefined();
      expect((await keepPatchResPromise).status()).toBe(200);
      await expect(page.getByTestId('publication-form-dialog')).toBeHidden();

      await page.unroute(`**/api/snapshots?kind=template&objectId=${templateId}**`);
      expect(await (await page.request.get(`/p/${renamedSlug}/mihomo.yaml`)).text()).toContain('MATCH,DIRECT');
    } finally {
      await page.request.put('/api/backup', { data: initialBackup, headers: JSON_HEADERS }).catch(() => undefined);
    }
  });

  test('switching template clears old template pin without sending cross-template ID', async ({ page }) => {
    await signInAdmin(page);
    const suffix = Date.now().toString(36);
    const initialBackupRes = await page.request.get('/api/backup?includeSnapshots=true');
    expect(initialBackupRes.status()).toBe(200);
    const initialBackup = (await initialBackupRes.json()) as Record<string, unknown>;

    try {
      const { templateId: templateAId, snapId: snapAId } = await createTemplateWithSnapshot(
        page,
        'SnapSwitchA',
        suffix,
      );
      const tplBRes = await page.request.post('/api/templates', {
        data: { name: `SnapSwitchB-${suffix}`, slug: `snap-switch-b-${suffix}`, starterTier: 'light' },
        headers: JSON_HEADERS,
      });
      expect(tplBRes.status()).toBe(201);
      const templateBId = ((await tplBRes.json()) as { template: { id: string } }).template.id;

      const pubRes = await page.request.post('/api/publications', {
        data: {
          slug: `snap-switch-${suffix}`,
          templateId: templateAId,
          pinnedSnapshotId: snapAId,
          clients: ['mihomo'],
          access: 'public',
        },
        headers: JSON_HEADERS,
      });
      expect(pubRes.status()).toBe(201);
      const pubId = ((await pubRes.json()) as { publication: { id: string } }).publication.id;

      await page.goto(`/admin/templates/${templateAId}?tab=output`);
      await openVisualOutputTab(page);
      await expect(page.getByTestId('advanced-output-panel')).toBeVisible();

      await page.getByTestId(`publication-edit-${pubId}`).click();
      await expect(page.getByTestId('publication-form-dialog')).toBeVisible();
      await expect(page.getByTestId('pub-form-version')).toHaveValue(`snap:${snapAId}`);

      await page.getByTestId('pub-form-template').selectOption(templateBId);
      await expect(page.getByTestId('pub-form-version')).toHaveValue('');

      const switchPatchReqPromise = page.waitForRequest(
        (req) => req.url().endsWith(`/api/publications/${pubId}`) && req.method() === 'PATCH',
      );
      const switchPatchResPromise = page.waitForResponse(
        (res) => res.url().endsWith(`/api/publications/${pubId}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('pub-form-submit').click();

      const switchPatchBody = (await switchPatchReqPromise).postDataJSON() as Record<string, unknown>;
      expect(switchPatchBody.templateId).toBe(templateBId);
      expect(switchPatchBody.pinnedSnapshotId).toBeNull();
      expect(switchPatchBody.pinnedVersion).toBeNull();
      expect((await switchPatchResPromise).status()).toBe(200);
      await expect(page.getByTestId('publication-form-dialog')).toBeHidden();
    } finally {
      await page.request.put('/api/backup', { data: initialBackup, headers: JSON_HEADERS }).catch(() => undefined);
    }
  });

  test('legacy pinnedVersion backup migration, explicit unpin, and pure numeric pin UI compatibility', async ({
    page,
  }) => {
    await signInAdmin(page);
    const suffix = Date.now().toString(36);
    const initialBackupRes = await page.request.get('/api/backup?includeSnapshots=true');
    expect(initialBackupRes.status()).toBe(200);
    const initialBackup = (await initialBackupRes.json()) as Record<string, unknown> & {
      templates: Array<Record<string, unknown>>;
      publications: Array<Record<string, unknown>>;
    };

    try {
      const tplSeedRes = await page.request.post('/api/templates', {
        data: { name: `Seed-${suffix}`, slug: `seed-${suffix}`, starterTier: 'light' },
        headers: JSON_HEADERS,
      });
      expect(tplSeedRes.status()).toBe(201);
      const baseBody = ((await tplSeedRes.json()) as { template: { baseBody: Record<string, unknown> } }).template
        .baseBody;

      const legacyTplId = `tpl-d03-leg-${suffix}`;
      const legacyPubId = `pub-d03-leg-${suffix}`;
      const legacyPubSlug = `snap-d03-leg-${suffix}`;
      const legacyDirectBody = { ...baseBody, modules: [], final: { kind: 'builtin', id: 'DIRECT' } };

      const importLegacyRes = await page.request.put('/api/backup', {
        data: {
          ...initialBackup,
          templates: [
            ...initialBackup.templates,
            {
              id: legacyTplId,
              slug: `legacy-d03-tpl-${suffix}`,
              name: `LegacyD03Tpl-${suffix}`,
              baseKind: 'builtin',
              baseBody: legacyDirectBody,
              overlay: [],
            },
          ],
          publications: [
            ...initialBackup.publications,
            {
              id: legacyPubId,
              slug: legacyPubSlug,
              templateId: legacyTplId,
              pinnedVersion: 1,
              clients: ['mihomo'],
              access: 'public',
            },
          ],
        },
        headers: JSON_HEADERS,
      });
      expect(importLegacyRes.status()).toBe(200);

      const migratedPubRes = await page.request.get(`/api/publications/${legacyPubId}`);
      expect(migratedPubRes.status()).toBe(200);
      const migratedPub = (
        (await migratedPubRes.json()) as {
          publication: { pinnedSnapshotId?: string; pinnedVersion?: number };
        }
      ).publication;
      const expectedMigratedValue = migratedPub.pinnedSnapshotId
        ? `snap:${migratedPub.pinnedSnapshotId}`
        : `legacy:${migratedPub.pinnedVersion}`;

      await page.goto(`/admin/templates/${legacyTplId}?tab=output`);
      await openVisualOutputTab(page);
      await expect(page.getByTestId('advanced-output-panel')).toBeVisible();

      await page.getByTestId(`publication-edit-${legacyPubId}`).click();
      await expect(page.getByTestId('publication-form-dialog')).toBeVisible();
      await expect(page.getByTestId('pub-form-version')).toHaveValue(expectedMigratedValue);
      const migratedLabel = await page
        .getByTestId('pub-form-version')
        .locator(`option[value="${expectedMigratedValue}"]`)
        .innerText();
      expect(migratedLabel).not.toMatch(/\bv\d+\b/i);

      await page.getByTestId('pub-form-version').selectOption('');
      const unpinReqPromise = page.waitForRequest(
        (req) => req.url().endsWith(`/api/publications/${legacyPubId}`) && req.method() === 'PATCH',
      );
      const unpinResPromise = page.waitForResponse(
        (res) => res.url().endsWith(`/api/publications/${legacyPubId}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('pub-form-submit').click();

      const unpinBody = (await unpinReqPromise).postDataJSON() as Record<string, unknown>;
      expect(unpinBody.pinnedSnapshotId).toBeNull();
      expect(unpinBody.pinnedVersion).toBeNull();
      expect((await unpinResPromise).status()).toBe(200);
      await expect(page.getByTestId('publication-form-dialog')).toBeHidden();

      // Verify pure numeric-only legacy pinnedVersion UI compatibility via API mock
      await page.route(`**/api/publications?templateId=${legacyTplId}**`, async (route) => {
        const response = await route.fetch();
        const json = (await response.json()) as {
          publications: Array<Record<string, unknown>>;
          [key: string]: unknown;
        };
        await route.fulfill({
          response,
          json: {
            ...json,
            publications: json.publications.map((pub) =>
              pub.id === legacyPubId ? { ...pub, pinnedSnapshotId: undefined, pinnedVersion: 1 } : pub,
            ),
          },
        });
      });
      await page.goto(`/admin/templates/${legacyTplId}?tab=output`);
      await openVisualOutputTab(page);
      await expect(page.getByTestId('advanced-output-panel')).toBeVisible();
      await page.getByTestId(`publication-edit-${legacyPubId}`).click();
      await expect(page.getByTestId('publication-form-dialog')).toBeVisible();
      await expect(page.getByTestId('pub-form-version')).toHaveValue('legacy:1');
      const legacyLabel = await page.getByTestId('pub-form-version').locator('option[value="legacy:1"]').innerText();
      expect(legacyLabel).not.toMatch(/\bv\d+\b/i);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('publication-form-dialog')).toBeHidden();
      await page.unroute(`**/api/publications?templateId=${legacyTplId}**`);
    } finally {
      await page.request.put('/api/backup', { data: initialBackup, headers: JSON_HEADERS }).catch(() => undefined);
    }
  });

  test('deleted snapshot after selection and offline->online refetch preserves selection with zero POST/PATCH', async ({
    page,
    context,
  }) => {
    await signInAdmin(page);
    const suffix = Date.now().toString(36);
    const initialBackupRes = await page.request.get('/api/backup?includeSnapshots=true');
    expect(initialBackupRes.status()).toBe(200);
    const initialBackup = (await initialBackupRes.json()) as Record<string, unknown>;

    try {
      const { templateId: templateCId, snapId: snapCId } = await createTemplateWithSnapshot(page, 'SnapZero', suffix);

      await page.goto(`/admin/templates/${templateCId}?tab=output`);
      await openVisualOutputTab(page);
      await expect(page.getByTestId('advanced-output-panel')).toBeVisible();

      await page.getByTestId('publications-create-btn').click();
      await expect(page.getByTestId('publication-form-dialog')).toBeVisible();

      const createVersionSelect = page.getByTestId('pub-form-version');
      await expect(createVersionSelect.locator(`option[value="snap:${snapCId}"]`)).toBeAttached();
      await page.getByTestId('pub-form-slug').fill(`zero-submit-${suffix}`);
      await createVersionSelect.selectOption(`snap:${snapCId}`);
      await expect(createVersionSelect).toHaveValue(`snap:${snapCId}`);

      await page.route(`**/api/snapshots?kind=template&objectId=${templateCId}**`, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ snapshots: [] }) }),
      );

      // Transition offline -> online so TanStack Query onlineManager triggers refetchOnReconnect
      await context.setOffline(true);
      const refetchPromise = page.waitForResponse(
        (res) => res.url().includes(`/api/snapshots?kind=template&objectId=${templateCId}`) && res.status() === 200,
      );
      await context.setOffline(false);
      await refetchPromise;

      let mutationCount = 0;
      const onRequest = (req: { url: () => string; method: () => string }) => {
        if (req.url().includes('/api/publications') && (req.method() === 'POST' || req.method() === 'PATCH')) {
          mutationCount += 1;
        }
      };
      page.on('request', onRequest);

      await page.getByTestId('pub-form-submit').click();
      await expect(page.getByTestId('pub-form-snapshot-error')).toBeVisible();
      await expect(createVersionSelect).toHaveValue(`snap:${snapCId}`);
      expect(mutationCount).toBe(0);

      page.off('request', onRequest);
      await page.unroute(`**/api/snapshots?kind=template&objectId=${templateCId}**`);
    } finally {
      await context.setOffline(false).catch(() => undefined);
      await page.request.put('/api/backup', { data: initialBackup, headers: JSON_HEADERS }).catch(() => undefined);
    }
  });
});
