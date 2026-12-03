import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { createApp } from '../../src/server/app';
import type { TemplateBody } from '../../src/shared/schemas/template';
import type { Env } from '../../src/types';

const SAMPLE_NODES = ['🇯🇵 日本 01', '🇯🇵 东京 IEPL', '🇯🇵 大阪 家宽', '🇭🇰 香港 01', '🇭🇰 香港 02', '🇺🇸 美国 01'];

type Harness = {
  env: Env;
  adminRequest: (path: string, init?: RequestInit) => Promise<Response>;
  cleanup: () => Promise<void>;
};

async function createSqliteHarness(): Promise<Harness> {
  const app = createApp();
  const dir = await mkdtemp(join(tmpdir(), 'private-rules-c4-tier-replay-'));
  const adapter = new SqliteDatabaseAdapter(join(dir, 'test.db'));
  await migrateSqliteDatabase(adapter);

  const env: Env = {
    DB: adapter,
    ASSETS: { fetch: async () => new Response('<html></html>') },
    ADMIN_PASSWORD: 'admin-password',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef',
    RULE_TOKEN: 'c4-secret-token',
    BASE_URL: 'https://rules.example.com',
    RUNTIME: 'node',
  };

  const login = await app.request(
    '/api/auth/login',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://rules.example.com' },
      body: JSON.stringify({ password: 'admin-password' }),
    },
    env,
  );
  expect(login.status).toBe(200);
  const adminCookie = login.headers.get('set-cookie')!.split(';')[0];

  const adminRequest = (path: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const needsCsrf = !['GET', 'HEAD', 'OPTIONS'].includes(method);
    return app.request(
      path,
      {
        ...init,
        headers: {
          cookie: adminCookie,
          ...(needsCsrf ? { origin: 'https://rules.example.com' } : {}),
          ...(init.body && !(init.headers && 'content-type' in (init.headers as Record<string, string>))
            ? { 'content-type': 'application/json' }
            : {}),
          ...((init.headers as Record<string, string> | undefined) ?? {}),
        },
      },
      env,
    );
  };

  return {
    env,
    adminRequest,
    cleanup: async () => {
      adapter.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe('C4-T tier upgrade replay after enabling SG region pool', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('upgrades advanced -> pro via PATCH /api/templates/:id/simple after enabling SG pool in overlay, and round-trips cleanly', async () => {
    const harness = await createSqliteHarness();
    cleanups.push(harness.cleanup);

    // 1. Quick-create an advanced template with HK/JP/US preview summary & region groupMode
    const qcRes = await harness.adminRequest('/api/templates/quick-create', {
      method: 'POST',
      body: JSON.stringify({
        name: 'C4 Tier Replay Test',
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
        subscriptionUrl: 'https://airport-c4.example.test/sub?token=C4_TEST',
        detectedRegions: ['HK', 'JP', 'US'],
        previewSummary: {
          nodeCount: SAMPLE_NODES.length,
          regions: { JP: 3, HK: 2, US: 1 },
          status: 'ok',
          checkedAt: '2026-12-03T00:00:00.000Z',
          sampleNames: SAMPLE_NODES,
        },
      }),
    });
    expect(qcRes.status).toBe(201);
    const qcJson = (await qcRes.json()) as { template: { id: string } };
    const templateId = qcJson.template.id;

    // 2. Enable SG region pool via overlay (preserving pure baseBody, matching UI toggle)
    const sgOverlayRes = await harness.adminRequest(`/api/templates/${templateId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        overlay: [
          {
            op: 'addPool',
            pool: {
              id: 'region-sg',
              name: '🇸🇬 新加坡节点',
              icon: '🇸🇬',
              sources: ['slot-main'],
              region: 'SG',
              kind: 'region',
              type: 'url-test',
              test: { url: 'https://www.gstatic.com/generate_204', intervalSec: 300, tolerance: 50 },
              hidden: false,
            },
          },
        ],
      }),
    });
    expect(sgOverlayRes.status, await sgOverlayRes.clone().text()).toBe(200);

    // 3. Upgrade tier from advanced -> pro via PATCH /api/templates/:id/simple
    const upgradeRes = await harness.adminRequest(`/api/templates/${templateId}/simple`, {
      method: 'PATCH',
      body: JSON.stringify({ complexity: 'pro' }),
    });
    expect(upgradeRes.status, await upgradeRes.clone().text()).toBe(200);
    const upgradeJson = (await upgradeRes.json()) as {
      view: {
        template: { complexity: string };
        outputs: Array<{ links: Array<{ client: string; url: string | null }> }>;
      };
    };
    expect(upgradeJson.view.template.complexity).toBe('pro');

    // 4. Verify baseBody remained pure, overlay is non-empty, and resolved pools/candidates match pro expectations
    const tplRes = await harness.adminRequest(`/api/templates/${templateId}`);
    expect(tplRes.status).toBe(200);
    const tplJson = (await tplRes.json()) as {
      template: {
        baseBody: TemplateBody;
        overlay: Array<{ op: string }>;
      };
      resolvedBody: TemplateBody;
    };
    expect(tplJson.template.baseBody.complexity).toBe('advanced');
    expect(tplJson.template.overlay.length).toBeGreaterThan(0);
    expect(tplJson.resolvedBody.complexity).toBe('pro');

    const resolvedPools = tplJson.resolvedBody.pools ?? [];
    const poolIds = resolvedPools.map((p) => p.id);
    expect(poolIds).toEqual(
      expect.arrayContaining([
        'pool-all-auto',
        'region-hk',
        'region-jp',
        'region-us',
        'pool-provider-slot-main',
        'pool-trait-low-rate',
        'pool-trait-residential',
        'pool-trait-dedicated',
        'pool-trait-gaming',
        'pool-stability-fallback',
      ]),
    );
    const jpPool = resolvedPools.find((p) => p.id === 'region-jp');
    expect(jpPool?.sources).toEqual(['slot-main']);
    expect(jpPool?.hidden).toBe(false);

    const proxySelect = tplJson.resolvedBody.cards.find((c) => c.cardId === 'proxy-select');
    const proxyCandidates = proxySelect?.overrides?.group?.candidates ?? [];
    expect(proxyCandidates.some((c) => c.kind === 'pool' && c.poolId === 'pool-stability-fallback')).toBe(true);
    expect(proxyCandidates.some((c) => c.kind === 'pool' && c.poolId === 'pool-trait-low-rate')).toBe(true);

    // 5. Subsequent simple save & GET /api/templates/:id/simple readback stay consistent
    const followUpRes = await harness.adminRequest(`/api/templates/${templateId}/simple`, {
      method: 'PATCH',
      body: JSON.stringify({
        scenarios: [{ id: 'github', enabled: true, route: 'proxy' }],
      }),
    });
    expect(followUpRes.status).toBe(200);

    const simpleGetRes = await harness.adminRequest(`/api/templates/${templateId}/simple`);
    expect(simpleGetRes.status).toBe(200);
    const simpleGetJson = (await simpleGetRes.json()) as {
      template: { complexity: string };
      routing: { complexity: string; scenarios: Array<{ id: string; enabled: boolean }> };
    };
    expect(simpleGetJson.template.complexity).toBe('pro');
    expect(simpleGetJson.routing.complexity).toBe('pro');
    expect(simpleGetJson.routing.scenarios.find((s) => s.id === 'github')?.enabled).toBe(true);

    // 6. Preview compile still emits real node pools in mihomo output
    const previewRes = await harness.adminRequest(`/api/templates/${templateId}/preview?client=mihomo`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as { preview: { content: string } };
    const yaml = parseYaml(previewJson.preview.content) as { 'proxy-groups': Array<{ name: string }> };
    expect(yaml['proxy-groups'].some((g) => g.name.includes('日本节点'))).toBe(true);

    // 7. Add custom pool + disable sniffer module in pro, then downgrade to simple
    const tplBeforeDowngradeRes = await harness.adminRequest(`/api/templates/${templateId}`);
    expect(tplBeforeDowngradeRes.status).toBe(200);
    const tplBeforeDowngrade = (await tplBeforeDowngradeRes.json()) as {
      template: {
        overlay: Array<Record<string, unknown>>;
      };
    };
    const customPoolPatchRes = await harness.adminRequest(`/api/templates/${templateId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        overlay: [
          ...tplBeforeDowngrade.template.overlay,
          {
            op: 'addPool',
            pool: {
              id: 'pool-custom-jp-opt',
              name: '🏷 日本优选',
              icon: '🏷',
              sources: ['slot-main'],
              include: '日本|东京|大阪',
              kind: 'trait',
              type: 'url-test',
              hidden: false,
            },
          },
          {
            op: 'setModule',
            moduleId: 'sniffer',
            enabled: false,
          },
        ],
      }),
    });
    expect(customPoolPatchRes.status, await customPoolPatchRes.clone().text()).toBe(200);

    const downgradeRes = await harness.adminRequest(`/api/templates/${templateId}/simple`, {
      method: 'PATCH',
      body: JSON.stringify({ complexity: 'simple' }),
    });
    expect(downgradeRes.status, await downgradeRes.clone().text()).toBe(200);
    const downgradeJson = (await downgradeRes.json()) as {
      view: { template: { complexity: string }; routing: { complexity: string } };
    };
    expect(downgradeJson.view.template.complexity).toBe('simple');
    expect(downgradeJson.view.routing.complexity).toBe('simple');

    // 8. Read back simple view & full template after downgrade: baseBody stays pure, custom pool & sniffer=false preserved
    const afterDowngradeSimpleRes = await harness.adminRequest(`/api/templates/${templateId}/simple`);
    expect(afterDowngradeSimpleRes.status).toBe(200);
    const afterDowngradeSimple = (await afterDowngradeSimpleRes.json()) as {
      template: { complexity: string };
      routing: { complexity: string };
    };
    expect(afterDowngradeSimple.template.complexity).toBe('simple');
    expect(afterDowngradeSimple.routing.complexity).toBe('simple');

    const afterDowngradeTplRes = await harness.adminRequest(`/api/templates/${templateId}`);
    expect(afterDowngradeTplRes.status).toBe(200);
    const afterDowngradeTpl = (await afterDowngradeTplRes.json()) as {
      template: {
        baseBody: TemplateBody;
        overlay: Array<{ op: string }>;
      };
      resolvedBody: TemplateBody;
    };
    expect(afterDowngradeTpl.template.baseBody.complexity).toBe('advanced');
    expect(afterDowngradeTpl.resolvedBody.complexity).toBe('simple');
    expect(afterDowngradeTpl.resolvedBody.pools?.find((p) => p.id === 'pool-custom-jp-opt')?.hidden).toBe(true);
    expect(afterDowngradeTpl.resolvedBody.modules.find((m) => m.id === 'sniffer')?.enabled).toBe(false);

    const simplePreviewRes = await harness.adminRequest(`/api/templates/${templateId}/preview?client=mihomo`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(simplePreviewRes.status).toBe(200);
    const simplePreviewJson = (await simplePreviewRes.json()) as { preview: { content: string } };
    expect(simplePreviewJson.preview.content).not.toContain('sniffer:');
  });
});
