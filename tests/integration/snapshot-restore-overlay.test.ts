import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listSnapshots, restoreSnapshot } from '../../src/application/snapshots';
import {
  createTemplateFromCommunity,
  setCommunityFetchForTest,
  syncTemplateUpstream,
  updateTemplate,
} from '../../src/application/templates';
import { createRepositories } from '../../src/data/repositories';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { addRule, createCategory } from '../../src/lib/db';
import { createApp } from '../../src/server/app';
import type { TemplateOverlayOp } from '../../src/shared/schemas/template';
import type { Env } from '../../src/types';

const UPSTREAM_YAML_V1 = `
proxy-groups:
  - name: Proxy
    type: select
    proxies:
      - DIRECT
  - name: Streaming
    type: select
    proxies:
      - Proxy
      - DIRECT
rules:
  - DOMAIN-SUFFIX,netflix.com,Streaming
  - MATCH,Proxy
`.trim();

const UPSTREAM_YAML_V2 = `
proxy-groups:
  - name: Proxy
    type: select
    proxies:
      - DIRECT
  - name: Streaming
    type: select
    proxies:
      - Proxy
      - DIRECT
  - name: AI
    type: select
    proxies:
      - Proxy
      - DIRECT
rules:
  - DOMAIN-SUFFIX,openai.com,AI
  - DOMAIN-SUFFIX,netflix.com,Streaming
  - MATCH,Proxy
`.trim();

describe('C4-P2B-P3 integration: G-01c snapshot restore overlay & B-02 bulk import skipConflicts', () => {
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: Env;
  let cookie = '';
  const app = createApp();

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-c4-p2b-p3-'));
    database = new SqliteDatabaseAdapter(join(directory, 'test.db'));
    await migrateSqliteDatabase(database);
    env = {
      DB: database,
      ASSETS: {
        fetch: async () => new Response('<html>admin</html>', { headers: { 'content-type': 'text/html' } }),
      },
      ADMIN_PASSWORD: 'correct-password',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'private-token',
      RUNTIME: 'node',
    };
  });

  afterAll(async () => {
    setCommunityFetchForTest(env, null);
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  const request = (path: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const csrfHeaders =
      cookie && !['GET', 'HEAD', 'OPTIONS'].includes(method)
        ? { origin: 'http://localhost', 'content-type': 'application/json' }
        : {};
    return app.request(
      path,
      { ...init, headers: { ...csrfHeaders, ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) } },
      env,
    );
  };

  it('G-01c: preserves baseBody and overlay on snapshot restore and survives upstream rebase', async () => {
    let upstreamText = UPSTREAM_YAML_V1;
    setCommunityFetchForTest(env, {
      resolveDns: async () => ['93.184.216.34'],
      fetchImpl: async () => new Response(upstreamText, { status: 200 }),
    });

    const created = await createTemplateFromCommunity(env, {
      url: 'https://example.com/community-v1.yaml',
      format: 'mihomo-yaml',
      name: 'Community Overlay Restore Test',
    });
    const templateId = created.template.id;
    const initialBaseBody = structuredClone(created.template.baseBody);

    // Edit 1: add a private embedded card via overlay
    const customCardOp: TemplateOverlayOp = {
      op: 'addCard',
      cardId: 'card-custom-private',
      enabled: true,
      embeddedCard: {
        id: 'card-custom-private',
        slug: 'custom-private',
        name: 'Custom Private Rules',
        category: 'other',
        stage: 'app',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [
          {
            kind: 'inline',
            conditions: [{ op: 'rule', rule: { type: 'DOMAIN', value: 'private.internal.example' } }],
          },
        ],
      },
    };
    const edit1 = await updateTemplate(env, templateId, {
      overlay: [customCardOp],
      expectedUpdatedAt: created.template.updatedAt,
      note: 'Add custom private card',
    });

    // Edit 2: change final to REJECT so we have a newer version to restore away from
    const edit2Op: TemplateOverlayOp = { op: 'setFinal', final: { kind: 'builtin', id: 'REJECT' } };
    await updateTemplate(env, templateId, {
      overlay: [customCardOp, edit2Op],
      expectedUpdatedAt: edit1.template.updatedAt,
      note: 'Change final to REJECT',
    });

    // Find snapshot from Edit 1
    const snapshots = await listSnapshots(env, 'template', templateId);
    const edit1Snapshot = snapshots.find((s) => s.summary === 'Add custom private card');
    expect(edit1Snapshot).toBeDefined();

    // Restore Edit 1 snapshot
    const restored = await restoreSnapshot(env, edit1Snapshot!.id);
    expect(restored.restored).toBe(true);

    const afterRestore = await createRepositories(env.DB).templates.findById(templateId);
    expect(afterRestore).not.toBeNull();
    // baseBody remains the pure upstream v1 baseBody; overlay is non-empty!
    expect(afterRestore!.baseBody).toEqual(initialBaseBody);
    expect(afterRestore!.overlay.length).toBeGreaterThan(0);
    expect(afterRestore!.overlay.some((op) => op.op === 'addCard' && op.cardId === 'card-custom-private')).toBe(true);
    expect(restored.resolvedBody?.final).toEqual(initialBaseBody.final);

    // Now upstream updates to v2 (adds AI group & rule) -> syncTemplateUpstream rebase must keep the restored overlay!
    upstreamText = UPSTREAM_YAML_V2;
    const synced = await syncTemplateUpstream(env, templateId, {
      expectedUpdatedAt: afterRestore!.updatedAt,
    });
    expect(synced.applied).toBe(true);
    if (synced.applied) {
      expect(synced.template.overlay.some((op) => op.op === 'addCard' && op.cardId === 'card-custom-private')).toBe(
        true,
      );
      expect(synced.resolvedBody.cards.some((c) => c.cardId === 'card-custom-private')).toBe(true);
      expect(synced.resolvedBody.embeddedCards?.some((c) => c.id === 'card-custom-private')).toBe(true);
    }
  });

  it('B-02: bulk import API with skipConflicts: true skips conflicting rules and imports remaining valid rules', async () => {
    const login = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'correct-password' }),
    });
    expect(login.status).toBe(200);
    cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';

    const data = await createCategory(env, { name: 'bulk-skip-test' });
    const catId = data.categories.find((c) => c.name === 'bulk-skip-test')!.id;
    await addRule(env, catId, { value: 'example.com' }); // DOMAIN-SUFFIX,example.com

    const importText = [
      'DOMAIN-SUFFIX,example.com', // exact duplicate
      'DOMAIN,sub.example.com', // overlapped by DOMAIN-SUFFIX,example.com
      'DOMAIN,clean.example.org', // valid non-conflicting
    ].join('\n');

    // Default confirm without skipConflicts still returns 409 conflict
    const conflictRes = await request(`/api/rulesets/${catId}/rules/import`, {
      method: 'POST',
      body: JSON.stringify({ text: importText, confirm: true }),
    });
    expect(conflictRes.status).toBe(409);

    // With skipConflicts: true, imports only clean.example.org and skips the 2 conflicts
    const skipRes = await request(`/api/rulesets/${catId}/rules/import`, {
      method: 'POST',
      body: JSON.stringify({ text: importText, confirm: true, skipConflicts: true }),
    });
    expect(skipRes.status).toBe(200);
    const body = (await skipRes.json()) as {
      importedCount: number;
      skippedConflictCount: number;
      skippedConflicts: Array<{ rule: { value: string } }>;
      replaced: number;
    };
    expect(body.importedCount).toBe(1);
    expect(body.skippedConflictCount).toBe(2);
    expect(body.replaced).toBe(0);
    expect(body.skippedConflicts).toHaveLength(2);

    const rulesRes = await request(`/api/rulesets/${catId}/rules?source=manual&limit=50`);
    expect(rulesRes.status).toBe(200);
    const page = (await rulesRes.json()) as { rules: Array<{ value: string }> };
    const values = page.rules.map((r) => r.value);
    expect(values).toContain('example.com');
    expect(values).toContain('clean.example.org');
    expect(values).not.toContain('sub.example.com');
  });
});
