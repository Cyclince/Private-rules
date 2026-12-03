import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkTemplateUpstream,
  createTemplateFromCommunity,
  patchSimpleTemplateView,
  setCommunityFetchForTest,
  syncTemplateUpstream,
  updateTemplate,
} from '../../src/application/templates';
import type { DatabasePort, DatabaseStatement } from '../../src/application/ports/database';
import { createRepositories } from '../../src/data/repositories';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { createApp } from '../../src/server/app';
import { AppError } from '../../src/shared/errors';
import type { TemplateRecord } from '../../src/shared/schemas/template';
import type { Env } from '../../src/types';

const ORIGIN = 'https://rules.example.com';

const UPSTREAM_INI_V1 = [
  '[custom]',
  'custom_proxy_group=🚀 节点选择`select`[]⚡ 自动选择`[]DIRECT`.*',
  'custom_proxy_group=⚡ 自动选择`url-test`.*`http://www.gstatic.com/generate_204`300,,50',
  'ruleset=🎯 全球直连,[]GEOIP,CN',
  'ruleset=🚀 节点选择,[]FINAL',
].join('\n');

const UPSTREAM_INI_V2 = [
  '[custom]',
  'custom_proxy_group=🚀 节点选择`select`[]⚡ 自动选择`[]DIRECT`.*',
  'custom_proxy_group=⚡ 自动选择`url-test`.*`http://www.gstatic.com/generate_204`300,,50',
  'custom_proxy_group=🎬 流媒体`select`[]🚀 节点选择`[]DIRECT',
  'ruleset=🎯 全球直连,[]GEOIP,CN',
  'ruleset=🚀 节点选择,[]FINAL',
].join('\n');

const UPSTREAM_INI_V3 = [
  '[custom]',
  'custom_proxy_group=🚀 节点选择`select`[]⚡ 自动选择`[]DIRECT`.*',
  'custom_proxy_group=⚡ 自动选择`url-test`.*`http://www.gstatic.com/generate_204`300,,50',
  'custom_proxy_group=🎬 流媒体`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🤖 OpenAI`select`[]🚀 节点选择`[]DIRECT',
  'ruleset=🎯 全球直连,[]GEOIP,CN',
  'ruleset=🚀 节点选择,[]FINAL',
].join('\n');

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('G-01b simple save & upstream sync/check CAS concurrency (SQLite)', () => {
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: Env;
  let adminCookie = '';
  const app = createApp();

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-g01b-'));
    database = new SqliteDatabaseAdapter(join(directory, 'concurrency-g01b.db'));
    await migrateSqliteDatabase(database);
    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html></html>') },
      ADMIN_PASSWORD: 'admin-password',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'pub-secret-token',
      BASE_URL: ORIGIN,
      RUNTIME: 'node',
    };

    const loginRes = await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ password: 'admin-password' }),
      },
      env,
    );
    expect(loginRes.status).toBe(200);
    adminCookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterEach(async () => {
    setCommunityFetchForTest(env, null);
    vi.useRealTimers();
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  async function adminFetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('cookie', adminCookie);
    if (init.method && !['GET', 'HEAD', 'OPTIONS'].includes(init.method.toUpperCase())) {
      headers.set('origin', ORIGIN);
      if (!headers.has('content-type')) {
        headers.set('content-type', 'application/json');
      }
    }
    return app.request(path, { ...init, headers }, env);
  }

  async function createQuickTemplate(name: string): Promise<TemplateRecord> {
    const res = await adminFetch('/api/templates/quick-create', {
      method: 'POST',
      body: JSON.stringify({
        name,
        complexity: 'advanced',
        clients: ['mihomo'],
        scenarios: [
          { id: 'domestic-direct', enabled: true },
          { id: 'ad-block', enabled: true },
          { id: 'telegram', enabled: false, route: 'proxy' },
        ],
        rulesets: [],
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { template: TemplateRecord };
    return body.template;
  }

  async function countTemplateSnapshots(templateId: string): Promise<number> {
    const row = await database
      .prepare("SELECT COUNT(*) AS count FROM snapshots WHERE kind = 'template' AND object_id = ?")
      .bind(templateId)
      .first<{ count: number }>();
    return Number(row?.count ?? 0);
  }

  it('allows simple save A and rejects stale simple save B with 409 without writing B snapshot', async () => {
    const initial = await createQuickTemplate('Simple CAS Test');
    const snapshotCountBefore = await countTemplateSnapshots(initial.id);
    const sharedUpdatedAt = initial.updatedAt;

    const resA = await adminFetch(`/api/templates/${initial.id}/simple`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: 'Simple Winner A',
        complexity: 'pro',
        expectedUpdatedAt: sharedUpdatedAt,
      }),
    });
    expect(resA.status).toBe(200);
    const bodyA = (await resA.json()) as {
      view: { template: { name: string; complexity: string; updatedAt: string } };
    };
    expect(bodyA.view.template.name).toBe('Simple Winner A');
    expect(bodyA.view.template.complexity).toBe('pro');
    expect(bodyA.view.template.updatedAt).not.toBe(sharedUpdatedAt);
    expect(await countTemplateSnapshots(initial.id)).toBe(snapshotCountBefore + 1);

    const resB = await adminFetch(`/api/templates/${initial.id}/simple`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: 'Simple Stale B',
        complexity: 'simple',
        expectedUpdatedAt: sharedUpdatedAt,
      }),
    });
    expect(resB.status).toBe(409);
    const errB = (await resB.json()) as { ok: false; code: string };
    expect(errB.code).toBe('TEMPLATE_CONFLICT');

    const repos = createRepositories(env.DB);
    const after = await repos.templates.findById(initial.id);
    expect(after?.name).toBe('Simple Winner A');
    expect(after?.baseBody.complexity).toBe('pro');
    expect(after?.updatedAt).toBe(bodyA.view.template.updatedAt);
    expect(await countTemplateSnapshots(initial.id)).toBe(snapshotCountBefore + 1);
  });

  it('produces strictly monotonic ISO updatedAt timestamps in patchSimpleTemplateView within the same millisecond', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T08:00:00.100Z'));

    const created = await createQuickTemplate('Simple Monotonic');
    const first = await patchSimpleTemplateView(env, created.id, {
      name: 'Simple Save 1',
      expectedUpdatedAt: created.updatedAt,
    });
    const second = await patchSimpleTemplateView(env, created.id, {
      name: 'Simple Save 2',
      expectedUpdatedAt: first.view.template.updatedAt,
    });

    const timestamps = [created.updatedAt, first.view.template.updatedAt, second.view.template.updatedAt];
    for (const ts of timestamps) {
      expect(ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(Number.isNaN(Date.parse(ts))).toBe(false);
    }
    expect(new Set(timestamps).size).toBe(3);
    expect(timestamps[0] < timestamps[1]).toBe(true);
    expect(timestamps[1] < timestamps[2]).toBe(true);
  });

  it('rejects syncTemplateUpstream with 409 when template is edited during deferred fetch, preserving user overlay and metadata', async () => {
    setCommunityFetchForTest(env, {
      fetchImpl: async () => new Response(UPSTREAM_INI_V1, { status: 200, headers: { etag: '"v1"' } }),
      resolveDns: async () => ['93.184.216.34'],
    });
    const created = await createTemplateFromCommunity(env, {
      url: 'https://community.example.test/sub.ini',
      format: 'acl4ssr-ini',
      name: 'Sync Race Template',
    });
    const initialUpdatedAt = created.template.updatedAt;
    const snapshotCountBefore = await countTemplateSnapshots(created.template.id);

    const deferred = createDeferred<Response>();
    setCommunityFetchForTest(env, {
      fetchImpl: async () => deferred.promise,
      resolveDns: async () => ['93.184.216.34'],
    });

    const syncPromise = syncTemplateUpstream(env, created.template.id, {
      expectedUpdatedAt: initialUpdatedAt,
    });

    // Wait a microtask so syncTemplateUpstream has loaded `existing` and entered deferred fetch
    await Promise.resolve();
    await Promise.resolve();

    // User A edits template while sync fetch is in-flight
    const userEdit = await updateTemplate(env, created.template.id, {
      expectedUpdatedAt: initialUpdatedAt,
      overlay: [{ op: 'setEmojiPrefix', emojiPrefix: true }],
      note: 'User A edit during sync fetch',
    });
    expect(userEdit.template.updatedAt).not.toBe(initialUpdatedAt);
    expect(await countTemplateSnapshots(created.template.id)).toBe(snapshotCountBefore + 1);

    // Upstream fetch resolves with clean v2 INI (rebase would succeed)
    deferred.resolve(new Response(UPSTREAM_INI_V2, { status: 200, headers: { etag: '"v2"' } }));

    await expect(syncPromise).rejects.toMatchObject({
      code: 'TEMPLATE_CONFLICT',
      status: 409,
    } satisfies Partial<AppError>);

    // Verify A's overlay, updatedAt, baseBody, and upstreamMeta are untouched and no sync snapshot was added
    const repos = createRepositories(env.DB);
    const after = await repos.templates.findById(created.template.id);
    expect(after?.updatedAt).toBe(userEdit.template.updatedAt);
    expect(after?.overlay).toEqual([{ op: 'setEmojiPrefix', emojiPrefix: true }]);
    expect(after?.upstreamMeta?.etag).toBe('"v1"');
    expect(after?.upstreamMeta?.contentHash).toBe(created.template.upstreamMeta?.contentHash);
    expect(await countTemplateSnapshots(created.template.id)).toBe(snapshotCountBefore + 1);
  });

  it('prevents checkTemplateUpstream from overwriting newer upstreamMeta when sync or generic save completes during deferred check fetch', async () => {
    setCommunityFetchForTest(env, {
      fetchImpl: async () => new Response(UPSTREAM_INI_V1, { status: 200, headers: { etag: '"v1"' } }),
      resolveDns: async () => ['93.184.216.34'],
    });
    const created = await createTemplateFromCommunity(env, {
      url: 'https://community.example.test/check-race.ini',
      format: 'acl4ssr-ini',
      name: 'Check Race Template',
    });
    const initialUpdatedAt = created.template.updatedAt;
    const snapshotCountBefore = await countTemplateSnapshots(created.template.id);

    const checkDeferred = createDeferred<Response>();
    setCommunityFetchForTest(env, {
      fetchImpl: async () => checkDeferred.promise,
      resolveDns: async () => ['93.184.216.34'],
    });

    const checkPromise = checkTemplateUpstream(env, created.template.id);
    await Promise.resolve();
    await Promise.resolve();

    // Concurrent sync completes with v3 while check fetch is still pending
    const synced = await syncTemplateUpstream(
      env,
      created.template.id,
      { expectedUpdatedAt: initialUpdatedAt },
      {
        fetchImpl: async () => new Response(UPSTREAM_INI_V3, { status: 200, headers: { etag: '"v3"' } }),
        resolveDns: async () => ['93.184.216.34'],
      },
    );
    expect(synced.applied).toBe(true);
    if (!synced.applied) throw new Error('expected sync to apply');
    expect(synced.upstreamMeta.etag).toBe('"v3"');
    expect(await countTemplateSnapshots(created.template.id)).toBe(snapshotCountBefore + 1);

    // Deferred check resolves with stale v2 (or 304)
    checkDeferred.resolve(new Response(UPSTREAM_INI_V2, { status: 200, headers: { etag: '"v2"' } }));

    await expect(checkPromise).rejects.toMatchObject({
      code: 'TEMPLATE_CONFLICT',
      status: 409,
    } satisfies Partial<AppError>);

    // Newer metadata from sync is preserved and no extra snapshot was written
    const repos = createRepositories(env.DB);
    const after = await repos.templates.findById(created.template.id);
    expect(after?.updatedAt).toBe(synced.template.updatedAt);
    expect(after?.upstreamMeta?.etag).toBe('"v3"');
    expect(after?.upstreamMeta?.contentHash).toBe(synced.upstreamMeta.contentHash);
    expect(after?.upstreamMeta?.hasUpdate).toBe(false);
    expect(await countTemplateSnapshots(created.template.id)).toBe(snapshotCountBefore + 1);
  });

  it('rolls back template state completely when snapshot INSERT fails inside patchSimpleTemplateView batch', async () => {
    const initial = await createQuickTemplate('Simple Snapshot Rollback');
    const snapshotCountBefore = await countTemplateSnapshots(initial.id);
    const existingSnapshot = await database
      .prepare("SELECT id FROM snapshots WHERE kind = 'template' AND object_id = ? LIMIT 1")
      .bind(initial.id)
      .first<{ id: string }>();
    expect(existingSnapshot?.id).toBeTruthy();

    // Proxy DB that forces the conditional snapshot INSERT to hit a deterministic PK collision
    const failingBatchDb: DatabasePort = {
      prepare: (sql) => database.prepare(sql),
      ping: () => database.ping(),
      batch: async <T = unknown>(statements: DatabaseStatement[]) => {
        const replaced = statements.map((stmt, index) => {
          if (index === 1) {
            return database
              .prepare(
                `INSERT INTO snapshots (id, kind, object_id, created_at, reason, summary, body, pinned)
                 VALUES (?, 'template', ?, ?, 'save', 'force-pk-collision', '{}', 0)`,
              )
              .bind(existingSnapshot!.id, initial.id, initial.updatedAt);
          }
          return stmt;
        });
        return database.batch<T>(replaced);
      },
    };

    const failingEnv: Env = { ...env, DB: failingBatchDb };

    await expect(
      patchSimpleTemplateView(failingEnv, initial.id, {
        name: 'Must Rollback Simple Name',
        complexity: 'pro',
        expectedUpdatedAt: initial.updatedAt,
      }),
    ).rejects.toThrow(/UNIQUE|PRIMARY KEY|constraint/i);

    const repos = createRepositories(env.DB);
    const after = await repos.templates.findById(initial.id);
    expect(after?.name).toBe('Simple Snapshot Rollback');
    expect(after?.baseBody.complexity).toBe('advanced');
    expect(after?.updatedAt).toBe(initial.updatedAt);
    expect(await countTemplateSnapshots(initial.id)).toBe(snapshotCountBefore);
  });

  it('keeps legacy simple PATCH and upstream sync calls without expectedUpdatedAt compatible', async () => {
    const simpleTpl = await createQuickTemplate('Legacy Simple Compat');
    const simpleRes = await adminFetch(`/api/templates/${simpleTpl.id}/simple`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Legacy Simple Updated' }),
    });
    expect(simpleRes.status).toBe(200);

    setCommunityFetchForTest(env, {
      fetchImpl: async () => new Response(UPSTREAM_INI_V1, { status: 200, headers: { etag: '"v1"' } }),
      resolveDns: async () => ['93.184.216.34'],
    });
    const comm = await createTemplateFromCommunity(env, {
      url: 'https://community.example.test/legacy-sync.ini',
      format: 'acl4ssr-ini',
      name: 'Legacy Sync Compat',
    });

    setCommunityFetchForTest(env, {
      fetchImpl: async () => new Response(UPSTREAM_INI_V2, { status: 200, headers: { etag: '"v2"' } }),
      resolveDns: async () => ['93.184.216.34'],
    });
    const syncRes = await adminFetch(`/api/templates/${comm.template.id}/sync-upstream`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as { applied: boolean; upstreamMeta: { etag?: string } };
    expect(syncBody.applied).toBe(true);
    expect(syncBody.upstreamMeta.etag).toBe('"v2"');
  });

  it('returns check-time templateUpdatedAt on update-available so post-check edits reject sync with 409 without overwriting overlay', async () => {
    setCommunityFetchForTest(env, {
      fetchImpl: async () => new Response(UPSTREAM_INI_V1, { status: 200, headers: { etag: '"v1"' } }),
      resolveDns: async () => ['93.184.216.34'],
    });
    const created = await createTemplateFromCommunity(env, {
      url: 'https://community.example.test/check-baseline.ini',
      format: 'acl4ssr-ini',
      name: 'Check Baseline Template',
    });
    const checkUpdatedAt = created.template.updatedAt;

    setCommunityFetchForTest(env, {
      fetchImpl: async () => new Response(UPSTREAM_INI_V2, { status: 200, headers: { etag: '"v2"' } }),
      resolveDns: async () => ['93.184.216.34'],
    });
    const checked = await checkTemplateUpstream(env, created.template.id);
    expect(checked.status).toBe('update-available');
    if (checked.status !== 'update-available') throw new Error('expected update-available');
    expect(checked.templateUpdatedAt).toBe(checkUpdatedAt);

    // Another tab edits the template after check completed
    const edited = await updateTemplate(env, created.template.id, {
      expectedUpdatedAt: checkUpdatedAt,
      overlay: [{ op: 'setEmojiPrefix', emojiPrefix: true }],
      note: 'Post-check user edit',
    });
    expect(edited.template.updatedAt).not.toBe(checkUpdatedAt);

    // Confirming sync using the check-time baseline must fail with 409 and preserve the new overlay
    await expect(
      syncTemplateUpstream(env, created.template.id, {
        expectedUpdatedAt: checked.templateUpdatedAt,
      }),
    ).rejects.toMatchObject({
      code: 'TEMPLATE_CONFLICT',
      status: 409,
    } satisfies Partial<AppError>);

    const repos = createRepositories(env.DB);
    const after = await repos.templates.findById(created.template.id);
    expect(after?.updatedAt).toBe(edited.template.updatedAt);
    expect(after?.overlay).toEqual([{ op: 'setEmojiPrefix', emojiPrefix: true }]);
  });
});
