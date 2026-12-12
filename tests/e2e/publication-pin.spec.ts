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

test.describe('B4-P1a-fix2 Group D: PublicationFormDialog preserves snapshot & legacy pins on unrelated edits', () => {
  test('preserves pinnedSnapshotId and legacy pinnedVersion=1 across form edits, and clears only on explicit Follow latest', async ({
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
      // ============================================================
      // Part 1: New publication pinned with `pinnedSnapshotId`
      // ============================================================
      const tplRes = await page.request.post('/api/templates', {
        data: { name: `PinFormTpl-${suffix}`, slug: `pin-form-tpl-${suffix}`, starterTier: 'light' },
        headers: JSON_HEADERS,
      });
      expect(tplRes.status()).toBe(201);
      const tplPayload = (await tplRes.json()) as {
        template: { id: string; baseBody: Record<string, unknown> };
      };
      const templateId = tplPayload.template.id;
      const baseBody = tplPayload.template.baseBody;

      // Capture snapshot with DIRECT (frozen target), then advance template to REJECT
      const directRes = await page.request.patch(`/api/templates/${templateId}`, {
        data: {
          baseBody: { ...baseBody, modules: [], final: { kind: 'builtin', id: 'DIRECT' } },
          note: 'freeze-direct',
        },
        headers: JSON_HEADERS,
      });
      expect(directRes.status()).toBe(200);

      const snapsRes = await page.request.get(`/api/snapshots?kind=template&objectId=${templateId}`);
      expect(snapsRes.status()).toBe(200);
      const { snapshots } = (await snapsRes.json()) as { snapshots: Array<{ id: string }> };
      const frozenSnapId = snapshots[0].id;

      const rejectRes = await page.request.patch(`/api/templates/${templateId}`, {
        data: {
          baseBody: { ...baseBody, modules: [], final: { kind: 'builtin', id: 'REJECT' } },
          note: 'live-reject',
        },
        headers: JSON_HEADERS,
      });
      expect(rejectRes.status()).toBe(200);

      const pubASlug = `pin-snap-a-${suffix}`;
      const pubARes = await page.request.post('/api/publications', {
        data: {
          slug: pubASlug,
          templateId,
          pinnedSnapshotId: frozenSnapId,
          clients: ['mihomo'],
          access: 'public',
        },
        headers: JSON_HEADERS,
      });
      expect(pubARes.status()).toBe(201);
      const pubA = ((await pubARes.json()) as { publication: { id: string } }).publication;

      expect(await (await page.request.get(`/p/${pubASlug}/mihomo.yaml`)).text()).toContain('MATCH,DIRECT');

      await page.goto(`/admin/templates/${templateId}?tab=output`);
      await openVisualOutputTab(page);
      await expect(page.getByTestId('advanced-output-panel')).toBeVisible();

      // Edit ONLY slug and output -> pin MUST remain frozen (MATCH,DIRECT)
      const updatedSlugA = `${pubASlug}-renamed`;
      await page.getByTestId(`publication-edit-${pubA.id}`).click();
      await expect(page.getByTestId('publication-form-dialog')).toBeVisible();
      await expect(page.getByTestId('pub-form-version')).not.toHaveValue('');
      await page.getByTestId('pub-form-slug').fill(updatedSlugA);
      await page.getByTestId('pub-form-output').selectOption('minimal');

      const patchPromiseA = page.waitForResponse(
        (res) => res.url().endsWith(`/api/publications/${pubA.id}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('pub-form-submit').click();
      const patchResA = await patchPromiseA;
      expect(patchResA.status()).toBe(200);
      const patchedPubA = ((await patchResA.json()) as { publication: { pinnedSnapshotId?: string } }).publication;
      expect(patchedPubA.pinnedSnapshotId).toBe(frozenSnapId);
      await expect(page.getByTestId('publication-form-dialog')).toBeHidden();

      const deliverA1 = await page.request.get(`/p/${updatedSlugA}/mihomo.yaml`);
      expect(deliverA1.status()).toBe(200);
      expect(await deliverA1.text()).toContain('MATCH,DIRECT');

      // Explicitly select Follow latest ('') -> clears pin, follows live template (MATCH,REJECT)
      await page.getByTestId(`publication-edit-${pubA.id}`).click();
      await expect(page.getByTestId('publication-form-dialog')).toBeVisible();
      await page.getByTestId('pub-form-version').selectOption('');

      const unpinPromiseA = page.waitForResponse(
        (res) => res.url().endsWith(`/api/publications/${pubA.id}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('pub-form-submit').click();
      const unpinResA = await unpinPromiseA;
      expect(unpinResA.status()).toBe(200);
      const unpinnedPubA = ((await unpinResA.json()) as { publication: { pinnedSnapshotId?: string } }).publication;
      expect(unpinnedPubA.pinnedSnapshotId).toBeUndefined();
      await expect(page.getByTestId('publication-form-dialog')).toBeHidden();

      const deliverA2 = await page.request.get(`/p/${updatedSlugA}/mihomo.yaml`);
      expect(deliverA2.status()).toBe(200);
      expect(await deliverA2.text()).toContain('MATCH,REJECT');

      // ============================================================
      // Part 2: Legacy `pinnedVersion: 1` publication (imported from beta.3 backup -> migrated snapshot pin)
      // ============================================================
      const legacyTplId = `tpl-leg-${suffix}`;
      const legacyPubId = `pub-leg-${suffix}`;
      const legacyPubSlug = `pin-legacy-b-${suffix}`;
      const legacyDirectBody = { ...baseBody, modules: [], final: { kind: 'builtin', id: 'DIRECT' } };

      const importLegacyRes = await page.request.put('/api/backup', {
        data: {
          ...initialBackup,
          templates: [
            ...initialBackup.templates,
            {
              id: legacyTplId,
              slug: `legacy-tpl-${suffix}`,
              name: `LegacyTpl-${suffix}`,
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

      // Modify live legacy template to REJECT -> pinnedVersion=1 publication MUST stay frozen on DIRECT
      const liveUpdateLegacy = await page.request.patch(`/api/templates/${legacyTplId}`, {
        data: {
          baseBody: { ...baseBody, modules: [], final: { kind: 'builtin', id: 'REJECT' } },
          note: 'post-import-reject',
        },
        headers: JSON_HEADERS,
      });
      expect(liveUpdateLegacy.status()).toBe(200);
      expect(await (await page.request.get(`/p/${legacyPubSlug}/mihomo.yaml`)).text()).toContain('MATCH,DIRECT');

      // Open edit dialog on legacy publication -> change ONLY slug -> pin MUST survive
      await page.goto(`/admin/templates/${legacyTplId}?tab=output`);
      await openVisualOutputTab(page);
      await expect(page.getByTestId('advanced-output-panel')).toBeVisible();

      const legacyRenamedSlug = `${legacyPubSlug}-edited`;
      await page.getByTestId(`publication-edit-${legacyPubId}`).click();
      await expect(page.getByTestId('publication-form-dialog')).toBeVisible();
      await expect(page.getByTestId('pub-form-version')).not.toHaveValue('');
      await page.getByTestId('pub-form-slug').fill(legacyRenamedSlug);

      const patchPromiseB = page.waitForResponse(
        (res) => res.url().endsWith(`/api/publications/${legacyPubId}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('pub-form-submit').click();
      const patchResB = await patchPromiseB;
      expect(patchResB.status()).toBe(200);
      await expect(page.getByTestId('publication-form-dialog')).toBeHidden();

      expect(await (await page.request.get(`/p/${legacyRenamedSlug}/mihomo.yaml`)).text()).toContain('MATCH,DIRECT');

      // Explicit unpin via Follow latest -> now delivers MATCH,REJECT
      await page.getByTestId(`publication-edit-${legacyPubId}`).click();
      await expect(page.getByTestId('publication-form-dialog')).toBeVisible();
      await page.getByTestId('pub-form-version').selectOption('');

      const unpinPromiseB = page.waitForResponse(
        (res) => res.url().endsWith(`/api/publications/${legacyPubId}`) && res.request().method() === 'PATCH',
      );
      await page.getByTestId('pub-form-submit').click();
      expect((await unpinPromiseB).status()).toBe(200);
      await expect(page.getByTestId('publication-form-dialog')).toBeHidden();

      expect(await (await page.request.get(`/p/${legacyRenamedSlug}/mihomo.yaml`)).text()).toContain('MATCH,REJECT');
    } finally {
      await page.request
        .put('/api/backup', {
          data: initialBackup,
          headers: JSON_HEADERS,
        })
        .catch(() => undefined);
    }
  });
});
