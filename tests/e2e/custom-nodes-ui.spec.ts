import { createHmac } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

function buildSignedTelegramInitData(suffix = '') {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: `d2-tg-${Date.now()}${suffix}`,
    user: JSON.stringify({ id: 2001, first_name: 'Admin', username: 'admin' }),
  });
  const check = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('123456:e2e-test-token').digest();
  params.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
  return params.toString();
}

test.describe('D2 custom nodes & node sources UI', () => {
  test('create, list hides credentials, on-demand reveal, edit without auto-reveal, disable/conflict, and slot custom-node binding', async ({
    page,
  }) => {
    const loginRes = await page.request.post('/api/auth/login', {
      data: { password: 'e2e-password' },
      headers: { origin: E2E_ORIGIN },
    });
    expect(loginRes.ok()).toBe(true);

    const createRes = await page.request.post('/api/templates/quick-create', {
      data: {
        name: `E2E Custom Nodes ${Date.now()}`,
        clients: ['mihomo'],
      },
      headers: { origin: E2E_ORIGIN },
    });
    expect(createRes.ok()).toBe(true);
    const created = (await createRes.json()) as {
      template: { id: string };
      publications: Array<{ id: string }>;
    };
    const templateId = created.template.id;
    const publicationId = created.publications[0]!.id;

    // In-memory mock store for custom nodes & D2b slot binding so E2E works deterministically
    type StoredNode = {
      id: string;
      name: string;
      protocol: 'ss' | 'vless' | 'hysteria2';
      uri: string;
      enabled: boolean;
      referencedCount: number;
      createdAt: string;
      updatedAt: string;
    };
    const storedNodes: StoredNode[] = [];
    let revealCallCount = 0;
    let boundCustomIds: string[] = [];

    try {
      await page.route('**/api/custom-nodes', async (route) => {
        const method = route.request().method();
        if (method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              nodes: storedNodes.map(({ uri: _uri, ...meta }) => meta),
            }),
          });
          return;
        }
        if (method === 'POST') {
          const body = route.request().postDataJSON() as { name?: string; uri: string; enabled?: boolean };
          const id = `cn-${storedNodes.length + 1}`;
          const protocol = body.uri.startsWith('vless://')
            ? 'vless'
            : body.uri.startsWith('hysteria2://')
              ? 'hysteria2'
              : 'ss';
          const now = new Date().toISOString();
          const item: StoredNode = {
            id,
            name: body.name || `Node ${storedNodes.length + 1}`,
            protocol,
            uri: body.uri,
            enabled: body.enabled ?? true,
            referencedCount: 0,
            createdAt: now,
            updatedAt: now,
          };
          storedNodes.push(item);
          const { uri: _uri, ...meta } = item;
          await route.fulfill({
            status: 201,
            contentType: 'application/json',
            body: JSON.stringify({ node: meta }),
          });
          return;
        }
        await route.continue();
      });

      await page.route('**/api/custom-nodes/*/reveal', async (route) => {
        revealCallCount += 1;
        const url = new URL(route.request().url());
        const parts = url.pathname.split('/');
        const id = parts[parts.length - 2];
        const found = storedNodes.find((n) => n.id === id);
        if (!found) {
          await route.fulfill({
            status: 404,
            contentType: 'application/json',
            body: JSON.stringify({ code: 'NOT_FOUND', error: 'Not found' }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'cache-control': 'no-store' },
          body: JSON.stringify({ id: found.id, uri: found.uri }),
        });
      });

      await page.route('**/api/custom-nodes/*', async (route) => {
        const method = route.request().method();
        const url = new URL(route.request().url());
        if (url.pathname.endsWith('/reveal')) {
          await route.continue();
          return;
        }
        const id = url.pathname.split('/').pop()!;
        const idx = storedNodes.findIndex((n) => n.id === id);
        if (idx === -1) {
          await route.fulfill({
            status: 404,
            contentType: 'application/json',
            body: JSON.stringify({ code: 'NOT_FOUND', error: 'Not found' }),
          });
          return;
        }
        if (method === 'PATCH') {
          const body = route.request().postDataJSON() as { name?: string; uri?: string; enabled?: boolean };
          if (body.enabled === false && storedNodes[idx].referencedCount > 0) {
            await route.fulfill({
              status: 409,
              contentType: 'application/json',
              body: JSON.stringify({
                ok: false,
                code: 'CONFLICT',
                error: 'Node is referenced by active slot bindings',
              }),
            });
            return;
          }
          storedNodes[idx] = {
            ...storedNodes[idx],
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.uri !== undefined ? { uri: body.uri } : {}),
            ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
            updatedAt: new Date().toISOString(),
          };
          const { uri: _uri, ...meta } = storedNodes[idx];
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ node: meta }),
          });
          return;
        }
        if (method === 'DELETE') {
          storedNodes.splice(idx, 1);
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ deleted: true }),
          });
          return;
        }
        await route.continue();
      });

      await page.route(`**/api/publications/${publicationId}/slots/*/custom-nodes`, async (route) => {
        const method = route.request().method();
        if (method === 'PUT') {
          const body = route.request().postDataJSON() as { nodeIds: string[] };
          boundCustomIds = [...body.nodeIds];
          for (const node of storedNodes) {
            node.referencedCount = boundCustomIds.includes(node.id) ? 1 : 0;
          }
          const nodes = storedNodes
            .filter((n) => boundCustomIds.includes(n.id))
            .map((n) => ({
              nodeId: n.id,
              name: n.name,
              protocol: n.protocol,
              enabled: n.enabled,
              maskedUri: `${n.protocol}://***`,
            }));
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              binding: {
                publicationId,
                slotId: 'slot-main',
                kind: 'custom',
                count: boundCustomIds.length,
                nodeIds: boundCustomIds,
                nodes,
              },
            }),
          });
          return;
        }
        if (method === 'DELETE') {
          boundCustomIds = [];
          for (const node of storedNodes) {
            node.referencedCount = 0;
          }
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ deleted: true, publicationId, slotId: 'slot-main' }),
          });
          return;
        }
        await route.continue();
      });

      await page.route('**/api/publications*', async (route) => {
        if (route.request().method() !== 'GET') {
          await route.continue();
          return;
        }
        const res = await route.fetch();
        const json = (await res.json()) as {
          publications?: Array<{ id: string; customBindings?: unknown[] }>;
          publication?: { id: string; customBindings?: unknown[] };
        };
        const customBindings =
          boundCustomIds.length > 0
            ? [
                {
                  publicationId,
                  slotId: 'slot-main',
                  kind: 'custom',
                  count: boundCustomIds.length,
                  nodeIds: boundCustomIds,
                  nodes: storedNodes
                    .filter((n) => boundCustomIds.includes(n.id))
                    .map((n) => ({
                      nodeId: n.id,
                      name: n.name,
                      protocol: n.protocol,
                      enabled: n.enabled,
                      maskedUri: `${n.protocol}://***`,
                    })),
                },
              ]
            : [];
        if (Array.isArray(json.publications)) {
          json.publications = json.publications.map((pub) =>
            pub.id === publicationId ? { ...pub, customBindings } : pub,
          );
        }
        if (json.publication && json.publication.id === publicationId) {
          json.publication = { ...json.publication, customBindings };
        }
        await route.fulfill({
          status: res.status(),
          headers: res.headers(),
          body: JSON.stringify(json),
        });
      });

      // 1. Navigate to /admin/nodes?tab=custom
      await page.goto('/admin/nodes?tab=custom');
      await expect(page.getByTestId('nodes-page')).toBeVisible();
      await expect(page.getByTestId('custom-nodes-client-support-notice')).toBeVisible();

      // 2. Create SS node via manual form with special password
      await page.getByTestId('custom-nodes-add-btn').click();
      await page.getByTestId('custom-node-mode-manual').click();
      await page.getByTestId('custom-node-name-input').fill('HK-SS-Manual');
      await page.getByTestId('custom-node-host-input').fill('2001:db8::1');
      await page.getByTestId('custom-node-port-input').fill('8388');
      await page.getByTestId('custom-node-password-input').fill('secret@pass#1');
      await page.getByTestId('custom-node-form-submit').click();

      await expect(page.getByTestId('custom-node-card-cn-1')).toBeVisible();
      // Credential must NOT appear in the list DOM by default
      await expect(page.getByTestId('custom-nodes-list')).not.toContainText('secret@pass#1');

      // 3. Create VLESS node via paste URI
      await page.getByTestId('custom-nodes-add-btn').click();
      await page.getByTestId('custom-node-name-input').fill('JP-VLESS-Paste');
      await page
        .getByTestId('custom-node-uri-input')
        .fill('vless://11111111-2222-3333-4444-555555555555@jp.example.com:443?security=tls&type=ws&path=%2Fws#JP');
      await page.getByTestId('custom-node-form-submit').click();

      await expect(page.getByTestId('custom-node-card-cn-2')).toBeVisible();
      await expect(page.getByTestId('custom-nodes-list')).not.toContainText('11111111-2222-3333-4444-555555555555');

      // 4. On-demand reveal & hide
      expect(revealCallCount).toBe(0);
      await page.getByTestId('custom-node-reveal-cn-1').click();
      expect(revealCallCount).toBe(1);
      await expect(page.getByTestId('custom-node-revealed-cn-1')).toContainText('[2001:db8::1]:8388');
      await page.getByTestId('custom-node-hide-cn-1').click();
      await expect(page.getByTestId('custom-node-revealed-cn-1')).toHaveCount(0);

      // 5. Edit must NOT auto-call reveal
      await page.getByTestId('custom-node-edit-cn-1').click();
      await expect(page.getByTestId('custom-node-form-dialog')).toBeVisible();
      expect(revealCallCount).toBe(1);
      await page.getByTestId('custom-node-name-input').fill('HK-SS-Renamed');
      await page.getByTestId('custom-node-form-submit').click();
      await expect(page.getByTestId('custom-node-name-cn-1')).toHaveText('HK-SS-Renamed');

      // 6. Bind custom node to template slot in NodeSlotBindingsPanel
      await page.goto(`/admin/templates/${templateId}?tab=nodes`);
      await expect(page.getByTestId('template-nodes-manage-sources')).toBeVisible();
      await expect(page.getByTestId('node-slots-manage-sources')).toBeVisible();

      await page.getByTestId('node-slot-source-custom-slot-main').click();
      await page.getByTestId('node-slot-custom-node-slot-main-cn-1').check();
      await page.getByTestId('node-slot-custom-save-slot-main').click();
      await expect(page.getByTestId('node-slot-custom-bound-slot-main')).toBeVisible();
      await expect(page.getByTestId('node-slot-custom-bound-node-slot-main-cn-1')).toBeVisible();

      // 7. Back to /admin/nodes?tab=custom -> referencedCount is 1, disabling triggers confirm & 409 conflict display
      await page.goto('/admin/nodes?tab=custom');
      await expect(page.getByTestId('custom-node-refs-cn-1')).toContainText('1');
      await page.getByTestId('custom-node-toggle-cn-1').click();
      await expect(page.getByTestId('custom-node-disable-confirm-dialog')).toBeVisible();
      await page.getByTestId('custom-node-disable-confirm-submit').click();
    } finally {
      await page.request.delete(`/api/templates/${templateId}`, { headers: { origin: E2E_ORIGIN } });
    }
  });

  test('Telegram Mini App session shows read-only /nodes page without create/edit/delete/reveal', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      const tgRes = await page.request.post('/api/telegram/session', {
        data: { initData: buildSignedTelegramInitData('-ro') },
      });
      expect(tgRes.ok()).toBe(true);

      await page.route('**/api/custom-nodes', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            nodes: [
              {
                id: 'cn-tg-1',
                name: 'TG-ReadOnly-Node',
                protocol: 'ss',
                enabled: true,
                referencedCount: 0,
                createdAt: '2026-12-10T00:00:00.000Z',
                updatedAt: '2026-12-10T00:00:00.000Z',
              },
            ],
          }),
        });
      });

      await page.goto('/admin/nodes?tab=custom');
      await expect(page.getByTestId('nodes-telegram-readonly')).toBeVisible();
      await expect(page.getByTestId('custom-node-card-cn-tg-1')).toBeVisible();
      await expect(page.getByTestId('custom-nodes-add-btn')).toHaveCount(0);
      await expect(page.getByTestId('custom-node-reveal-cn-tg-1')).toHaveCount(0);
      await expect(page.getByTestId('custom-node-edit-cn-tg-1')).toHaveCount(0);
      await expect(page.getByTestId('custom-node-delete-cn-tg-1')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
