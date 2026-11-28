import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  BUILTIN_CARDS,
  BUILTIN_POOL_ENTRIES,
  BUILTIN_TEMPLATES,
  getBuiltinCard,
  getBuiltinPoolByKey,
  setBuiltinOverridesForTest,
} from '../../src/builtin';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { createApp } from '../../src/server/app';
import type { Env } from '../../src/types';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ORIGIN = 'https://rules.example.com';

function buildTelegramInitData(botToken: string, userId: number, authDate: number): string {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: `query-builtin-edits-${userId}-${authDate}`,
    user: JSON.stringify({ id: userId, first_name: 'Telegram', username: `tg_${userId}` }),
  });
  const checkString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  params.set('hash', createHmac('sha256', secret).update(checkString).digest('hex'));
  return params.toString();
}

async function createTestHarness() {
  const dir = await mkdtemp(join(tmpdir(), 'private-rules-builtin-edits-'));
  const database = new SqliteDatabaseAdapter(join(dir, 'test.db'));
  await migrateSqliteDatabase(database);

  const app = createApp();
  const password = 'test-password-1234';
  const botToken = '999888:builtin-edits-bot';

  const env: Env = {
    DB: database,
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
    ADMIN_PASSWORD: password,
    SESSION_SECRET: '0123456789abcdef0123456789abcdef',
    RULE_TOKEN: 'test-rule-token',
    TELEGRAM: {
      enabled: true,
      botToken,
      webhookSecret: 'webhook-secret',
      webhookUrl: `${ORIGIN}/api/telegram/webhook`,
      miniAppUrl: ORIGIN,
      userId: '1001',
      notificationChatId: '1001',
      updateMaxAgeSeconds: 300,
      sessionTtlSeconds: 1800,
      sessionMaxLifetimeSeconds: 604800,
      rateLimitPerMinute: 30,
      syncNotificationEnabled: false,
      production: false,
    },
  };

  // Sign in admin cookie session
  const loginRes = await app.request(
    `${ORIGIN}/api/auth/login`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ password }),
    },
    env,
  );
  expect(loginRes.status).toBe(200);
  const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0];

  // Sign in Telegram Mini App session
  const tgLoginRes = await app.request(
    `${ORIGIN}/api/telegram/session`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ initData: buildTelegramInitData(botToken, 1001, Math.floor(Date.now() / 1000)) }),
    },
    env,
  );
  expect(tgLoginRes.status).toBe(201);
  const tgCookie = (tgLoginRes.headers.get('set-cookie') ?? '').split(';')[0];

  const adminFetch = (path: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const writeHeaders: Record<string, string> =
      method === 'GET' || method === 'HEAD' ? {} : { origin: ORIGIN, 'content-type': 'application/json' };
    return app.request(
      `${ORIGIN}${path}`,
      {
        ...init,
        headers: {
          cookie,
          ...writeHeaders,
          ...(init.headers ?? {}),
        },
      },
      env,
    );
  };

  return {
    app,
    env,
    database,
    cookie,
    tgCookie,
    adminFetch,
    close: async () => {
      database.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe('B4-P1c-a builtin edits (pool/card), snapshots, sync, backup, and copy naming', () => {
  let h: Awaited<ReturnType<typeof createTestHarness>>;

  beforeAll(async () => {
    h = await createTestHarness();
  });

  afterAll(async () => {
    setBuiltinOverridesForTest(null);
    await h?.close();
  });

  afterEach(() => {
    setBuiltinOverridesForTest(null);
  });

  it('enforces auth (401), CSRF (403), Telegram read-only (403), unsupported kind (400), and invalid field paths (400)', async () => {
    // 401 unauthenticated
    expect((await h.app.request(`${ORIGIN}/api/builtin-edits/pool/hk`, {}, h.env)).status).toBe(401);

    // 403 missing CSRF origin on cookie write
    const noCsrfRes = await h.app.request(
      `${ORIGIN}/api/builtin-edits/pool/hk`,
      {
        method: 'PUT',
        headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ ops: [] }),
      },
      h.env,
    );
    expect(noCsrfRes.status).toBe(403);

    // 403 Telegram write
    const tgWriteRes = await h.app.request(
      `${ORIGIN}/api/builtin-edits/pool/hk`,
      {
        method: 'PUT',
        headers: {
          cookie: h.tgCookie,
          origin: ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ops: [{ op: 'set', path: 'name', value: 'TG Blocked' }] }),
      },
      h.env,
    );
    expect(tgWriteRes.status).toBe(403);
    const tgRevertRes = await h.app.request(
      `${ORIGIN}/api/builtin-edits/pool/hk/revert`,
      {
        method: 'POST',
        headers: { cookie: h.tgCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ index: 0 }),
      },
      h.env,
    );
    expect(tgRevertRes.status).toBe(403);
    const tgDelRes = await h.app.request(
      `${ORIGIN}/api/builtin-edits/pool/hk`,
      {
        method: 'DELETE',
        headers: { cookie: h.tgCookie, origin: ORIGIN },
      },
      h.env,
    );
    expect(tgDelRes.status).toBe(403);
    const tgAdoptRes = await h.app.request(
      `${ORIGIN}/api/builtin-edits/pool/hk/adopt-upstream`,
      {
        method: 'POST',
        headers: { cookie: h.tgCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: '{}',
      },
      h.env,
    );
    expect(tgAdoptRes.status).toBe(403);

    // Telegram GET is allowed
    const tgGetRes = await h.app.request(
      `${ORIGIN}/api/builtin-edits/pool/hk`,
      { headers: { cookie: h.tgCookie } },
      h.env,
    );
    expect(tgGetRes.status).toBe(200);

    // 400 unsupported kind
    const unsupportedRes = await h.adminFetch('/api/builtin-edits/unknown/foo');
    expect(unsupportedRes.status).toBe(400);
    expect(((await unsupportedRes.json()) as { error: string }).error).toContain('暂不支持');

    // 404 nonexistent key across all 4 supported kinds
    expect((await h.adminFetch('/api/builtin-edits/pool/no-such-pool')).status).toBe(404);
    expect((await h.adminFetch('/api/builtin-edits/card/no-such-card')).status).toBe(404);
    expect((await h.adminFetch('/api/builtin-edits/module/no-such-module')).status).toBe(404);
    expect((await h.adminFetch('/api/builtin-edits/template/no-such-template')).status).toBe(404);

    // 400 op targeting nonexistent field
    const badOpRes = await h.adminFetch('/api/builtin-edits/pool/hk', {
      method: 'PUT',
      body: JSON.stringify({ ops: [{ op: 'set', path: 'nonexistent.field', value: 1 }] }),
    });
    expect(badOpRes.status).toBe(400);
  });

  it('edits builtin pool -> propagates to two templates with snapshots -> reverts individual op -> resets to default -> restores snapshot', async () => {
    const starter = BUILTIN_TEMPLATES.find((t) => t.slug === 'starter-recommended')!;
    const rawHkPool = getBuiltinPoolByKey('hk')!;

    const createTpl = async (name: string, slug: string) => {
      const res = await h.adminFetch('/api/templates', {
        method: 'POST',
        body: JSON.stringify({
          name,
          slug,
          baseKind: 'builtin',
          baseBody: {
            ...starter.baseBody,
            poolRefs: ['builtin:all-auto', 'builtin:hk'],
          },
        }),
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { template: { id: string } }).template.id;
    };

    const tplA = await createTpl('模板甲', 'pool-sync-a');
    const tplB = await createTpl('模板乙', 'pool-sync-b');

    const previewYaml = async (tplId: string) => {
      const res = await h.adminFetch(`/api/templates/${tplId}/preview?client=mihomo`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as { preview: { content: string } };
      return parseYaml(payload.preview.content) as {
        'proxy-groups': Array<{ name: string; interval?: number; filter?: string }>;
      };
    };

    const beforeDoc = await previewYaml(tplA);
    const beforeHkGroup = beforeDoc['proxy-groups'].find((g) => g.name === rawHkPool.name)!;
    expect(beforeHkGroup.interval).toBe(300);

    // Edit builtin:hk with 2 ops via PUT /api/builtin-edits/pool/hk
    const putRes = await h.adminFetch('/api/builtin-edits/pool/hk', {
      method: 'PUT',
      body: JSON.stringify({
        ops: [
          { op: 'set', path: 'name', value: '🇭🇰 香港精选' },
          { op: 'set', path: 'test.intervalSec', value: 600 },
        ],
      }),
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as {
      edited: boolean;
      upstreamChanged: boolean;
      descriptions: string[];
      updatedTemplateIds: string[];
    };
    expect(putJson.edited).toBe(true);
    expect(putJson.upstreamChanged).toBe(false);
    expect(putJson.descriptions).toEqual([
      '把『🇭🇰 香港节点』池的名称改为 🇭🇰 香港精选',
      '把『🇭🇰 香港节点』池的测速间隔改为 600 秒',
    ]);
    expect(putJson.updatedTemplateIds).toContain(tplA);
    expect(putJson.updatedTemplateIds).toContain(tplB);

    // Both templates compile with the updated pool name & interval
    for (const tplId of [tplA, tplB]) {
      const doc = await previewYaml(tplId);
      const group = doc['proxy-groups'].find((g) => g.name === '🇭🇰 香港精选');
      expect(group).toBeDefined();
      expect(group!.interval).toBe(600);
      const snapsRes = await h.adminFetch(`/api/snapshots?kind=template&objectId=${tplId}`);
      const snaps = ((await snapsRes.json()) as { snapshots: Array<{ summary: string }> }).snapshots;
      expect(snaps.length).toBeGreaterThanOrEqual(2);
    }

    // GET /api/pools shows edited: true for builtin:hk
    const poolGetRes = await h.adminFetch('/api/pools/builtin:hk');
    const poolGet = (await poolGetRes.json()) as {
      pool: { name: string; edited: boolean; test: { intervalSec: number } };
    };
    expect(poolGet.pool.name).toBe('🇭🇰 香港精选');
    expect(poolGet.pool.edited).toBe(true);
    expect(poolGet.pool.test.intervalSec).toBe(600);

    // Revert only op 0 (name), keeping op 1 (intervalSec = 600)
    const revertRes = await h.adminFetch('/api/builtin-edits/pool/hk/revert', {
      method: 'POST',
      body: JSON.stringify({ index: 0 }),
    });
    expect(revertRes.status).toBe(200);
    const revertedDoc = await previewYaml(tplA);
    const revertedGroup = revertedDoc['proxy-groups'].find((g) => g.name === rawHkPool.name);
    expect(revertedGroup).toBeDefined();
    expect(revertedGroup!.interval).toBe(600);

    // PUT /api/pools/builtin:hk updates via builtin_edits
    const poolPutRes = await h.adminFetch('/api/pools/builtin:hk', {
      method: 'PUT',
      body: JSON.stringify({ include: 'IEPL' }),
    });
    expect(poolPutRes.status).toBe(200);
    const afterPoolPut = await previewYaml(tplA);
    expect(afterPoolPut['proxy-groups'].find((g) => g.name === rawHkPool.name)?.filter).toContain('IEPL');

    // Reset to default via DELETE /api/builtin-edits/pool/hk
    const delRes = await h.adminFetch('/api/builtin-edits/pool/hk', { method: 'DELETE' });
    expect(delRes.status).toBe(200);

    const resetDoc = await previewYaml(tplA);
    const resetGroup = resetDoc['proxy-groups'].find((g) => g.name === rawHkPool.name)!;
    expect(resetGroup.interval).toBe(300);
    expect(resetGroup.filter).not.toContain('IEPL');

    // Verify builtin-edit snapshots exist and restore works
    const editSnapsRes = await h.adminFetch('/api/snapshots?kind=builtin-edit&objectId=pool%3Ahk');
    expect(editSnapsRes.status).toBe(200);
    const editSnaps = ((await editSnapsRes.json()) as { snapshots: Array<{ id: string; summary: string }> }).snapshots;
    expect(editSnaps.some((s) => s.summary === '恢复默认前保存')).toBe(true);

    // Restore the pre-reset snapshot -> edits come back!
    const preResetSnap = editSnaps.find((s) => s.summary === '恢复默认前保存')!;
    const restoreRes = await h.adminFetch(`/api/snapshots/${preResetSnap.id}/restore`, { method: 'POST', body: '{}' });
    expect(restoreRes.status).toBe(200);
    const restoredDoc = await previewYaml(tplA);
    expect(restoredDoc['proxy-groups'].find((g) => g.name === rawHkPool.name)?.interval).toBe(600);

    // Clean up via DELETE /api/pools/builtin:hk
    expect((await h.adminFetch('/api/pools/builtin:hk', { method: 'DELETE' })).status).toBe(200);
  });

  it('edits builtin card -> updates compiled template output and invalidates cache -> resets to original', async () => {
    const starter = BUILTIN_TEMPLATES.find((t) => t.slug === 'starter-recommended')!;
    const tplRes = await h.adminFetch('/api/templates', {
      method: 'POST',
      body: JSON.stringify({
        name: '卡片改动测试',
        slug: 'card-edit-test',
        baseKind: 'builtin',
        baseBody: starter.baseBody,
      }),
    });
    const tplId = ((await tplRes.json()) as { template: { id: string } }).template.id;

    const previewCard = async () => {
      const res = await h.adminFetch(`/api/templates/${tplId}/preview?client=mihomo`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(200);
      const doc = parseYaml(((await res.json()) as { preview: { content: string } }).preview.content) as {
        'proxy-groups': Array<{ name: string }>;
      };
      return doc['proxy-groups'].map((g) => g.name);
    };

    const rawOpenAi = getBuiltinCard('openai')!;
    expect(await previewCard()).toContain(rawOpenAi.name);

    // Edit builtin openai card name
    const putCardRes = await h.adminFetch('/api/builtin-edits/card/openai', {
      method: 'PUT',
      body: JSON.stringify({
        ops: [{ op: 'set', path: 'name', value: '🤖 OpenAI 专属' }],
      }),
    });
    expect(putCardRes.status).toBe(200);
    expect(await previewCard()).toContain('🤖 OpenAI 专属');

    // GET /api/cards/openai reflects edited name
    const cardGetRes = await h.adminFetch('/api/cards/openai');
    expect(((await cardGetRes.json()) as { card: { name: string } }).card.name).toBe('🤖 OpenAI 专属');

    // Reset to default -> output reverts to original name
    expect((await h.adminFetch('/api/builtin-edits/card/openai', { method: 'DELETE' })).status).toBe(200);
    expect(await previewCard()).toContain(rawOpenAi.name);
    expect(await previewCard()).not.toContain('🤖 OpenAI 专属');
  });

  it('allows duplicate names without "(副本)" suffix when copying cards and templates', async () => {
    const forkRes = await h.adminFetch('/api/cards/openai/fork', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(forkRes.status).toBe(201);
    const forked = ((await forkRes.json()) as { card: { name: string } }).card;
    expect(forked.name).toBe(getBuiltinCard('openai')!.name);
    expect(forked.name).not.toContain('副本');

    // Creating two templates with identical names is allowed
    const starter = BUILTIN_TEMPLATES.find((t) => t.slug === 'starter-less')!;
    const t1 = await h.adminFetch('/api/templates', {
      method: 'POST',
      body: JSON.stringify({ name: '我的同名模板', baseKind: 'builtin', baseBody: starter.baseBody }),
    });
    const t2 = await h.adminFetch('/api/templates', {
      method: 'POST',
      body: JSON.stringify({ name: '我的同名模板', baseKind: 'builtin', baseBody: starter.baseBody }),
    });
    expect(t1.status).toBe(201);
    expect(t2.status).toBe(201);
    expect(((await t1.json()) as { template: { name: string } }).template.name).toBe('我的同名模板');
    expect(((await t2.json()) as { template: { name: string } }).template.name).toBe('我的同名模板');
  });

  it('round-trips builtinEdits in backup and rejects invalid builtin keys atomically without mutating DB', async () => {
    // Apply a builtin edit to pool:hk
    expect(
      (
        await h.adminFetch('/api/builtin-edits/pool/hk', {
          method: 'PUT',
          body: JSON.stringify({ ops: [{ op: 'set', path: 'test.intervalSec', value: 450 }] }),
        })
      ).status,
    ).toBe(200);

    const exportRes = await h.adminFetch('/api/backup');
    expect(exportRes.status).toBe(200);
    const backup = (await exportRes.json()) as {
      builtinEdits?: Array<{ kind: string; key: string }>;
      [k: string]: unknown;
    };
    expect(backup.builtinEdits?.some((e) => e.kind === 'pool' && e.key === 'hk')).toBe(true);

    // Reject backup with non-existent builtin key BEFORE modifying DB
    const badBackup = {
      ...backup,
      settings: { policyName: 'SHOULD_NOT_APPLY' },
      builtinEdits: [
        {
          kind: 'pool',
          key: 'does-not-exist',
          ops: [{ op: 'set', path: 'name', value: 'bad' }],
          baseFingerprint: 'fp',
          baseBody: {},
        },
      ],
    };
    const badImportRes = await h.adminFetch('/api/backup', {
      method: 'PUT',
      body: JSON.stringify(badBackup),
    });
    expect(badImportRes.status).toBe(400);

    // Verify existing builtin edit is untouched in DB
    const stillEdited = await h.adminFetch('/api/builtin-edits/pool/hk');
    expect(
      ((await stillEdited.json()) as { effective: { test: { intervalSec: number } } }).effective.test.intervalSec,
    ).toBe(450);

    // Reset, import valid backup, verify edit is restored
    expect((await h.adminFetch('/api/builtin-edits/pool/hk', { method: 'DELETE' })).status).toBe(200);
    const okImportRes = await h.adminFetch('/api/backup', {
      method: 'PUT',
      body: JSON.stringify(backup),
    });
    expect(okImportRes.status).toBe(200);
    const afterRestore = await h.adminFetch('/api/builtin-edits/pool/hk');
    expect(
      ((await afterRestore.json()) as { effective: { test: { intervalSec: number } } }).effective.test.intervalSec,
    ).toBe(450);

    // Cleanup
    expect((await h.adminFetch('/api/builtin-edits/pool/hk', { method: 'DELETE' })).status).toBe(200);
  });

  it('edits builtin modules and starter templates, reverts single ops, and resets to default', async () => {
    // 1. Built-in module edit affects quick-create default modules & can revert / reset
    const modPutRes = await h.adminFetch('/api/builtin-edits/module/bt-direct', {
      method: 'PUT',
      body: JSON.stringify({
        ops: [
          { op: 'set', path: 'name', value: 'BT 下载直连（定制）' },
          { op: 'set', path: 'tierDefaults.advanced', value: true },
        ],
      }),
    });
    expect(modPutRes.status).toBe(200);
    const modPut = (await modPutRes.json()) as {
      edited: boolean;
      descriptions: string[];
      effective: { tierDefaults: { advanced: boolean } };
    };
    expect(modPut.edited).toBe(true);
    expect(modPut.effective.tierDefaults.advanced).toBe(true);
    expect(modPut.descriptions[0]).toContain('BT 下载直连（定制）');

    const qcRes = await h.adminFetch('/api/templates/quick-create', {
      method: 'POST',
      body: JSON.stringify({
        name: '模块定制测试模板',
        complexity: 'advanced',
        clients: ['mihomo'],
        scenarios: [
          { id: 'ai', route: 'auto', enabled: true },
          { id: 'streaming', route: 'auto', enabled: true },
        ],
        rulesets: [],
        groupMode: 'select',
      }),
    });
    expect(qcRes.status).toBe(201);
    const qcJson = (await qcRes.json()) as {
      template: { baseBody: { modules: Array<{ id: string; enabled: boolean }> } };
    };
    expect(qcJson.template.baseBody.modules.find((m) => m.id === 'bt-direct')?.enabled).toBe(true);

    // Revert only tierDefaults.advanced (op 1), keeping name edit (op 0)
    const modRevert = await h.adminFetch('/api/builtin-edits/module/bt-direct/revert', {
      method: 'POST',
      body: JSON.stringify({ index: 1 }),
    });
    expect(modRevert.status).toBe(200);
    expect(
      ((await modRevert.json()) as { effective: { tierDefaults: { advanced: boolean }; name: string } }).effective,
    ).toMatchObject({
      name: 'BT 下载直连（定制）',
      tierDefaults: { advanced: false },
    });

    expect((await h.adminFetch('/api/builtin-edits/module/bt-direct', { method: 'DELETE' })).status).toBe(200);

    // 2. Built-in starter template edit affects GET /api/templates starters and POST /api/templates
    const tplPutRes = await h.adminFetch('/api/builtin-edits/template/starter-recommended', {
      method: 'PUT',
      body: JSON.stringify({
        ops: [
          { op: 'set', path: 'name', value: '推荐组合 · 自用版' },
          { op: 'set', path: 'baseBody.general.testIntervalSec', value: 480 },
        ],
      }),
    });
    expect(tplPutRes.status).toBe(200);

    const listRes = await h.adminFetch('/api/templates');
    expect(listRes.status).toBe(200);
    const starters = (
      (await listRes.json()) as {
        starters: Array<{ slug: string; name: string; baseBody: { general?: { testIntervalSec?: number } } }>;
      }
    ).starters;
    const editedStarter = starters.find((s) => s.slug === 'starter-recommended')!;
    expect(editedStarter.name).toBe('推荐组合 · 自用版');
    expect(editedStarter.baseBody.general?.testIntervalSec).toBe(480);

    const createFromStarter = await h.adminFetch('/api/templates', {
      method: 'POST',
      body: JSON.stringify({ starterTier: 'recommended' }),
    });
    expect(createFromStarter.status).toBe(201);
    const createdTpl = (
      (await createFromStarter.json()) as {
        template: { name: string; baseBody: { general?: { testIntervalSec?: number } } };
      }
    ).template;
    expect(createdTpl.name).toBe('推荐组合 · 自用版');
    expect(createdTpl.baseBody.general?.testIntervalSec).toBe(480);

    expect((await h.adminFetch('/api/builtin-edits/template/starter-recommended', { method: 'DELETE' })).status).toBe(
      200,
    );
  });

  it('handles upstream upgrades: auto-follows unedited builtins, preserves un-adopted output, and replays with orphaned markers on adopt', async () => {
    const rawNetflix = getBuiltinCard('netflix')!;
    const removedMatcher = rawNetflix.matchers[0];

    // Edit card:netflix with two ops: rename + remove first matcher
    const editRes = await h.adminFetch('/api/builtin-edits/card/netflix', {
      method: 'PUT',
      body: JSON.stringify({
        ops: [
          { op: 'set', path: 'name', value: '🎬 我的 Netflix' },
          { op: 'remove', path: 'matchers', value: removedMatcher },
        ],
      }),
    });
    expect(editRes.status).toBe(200);

    // Edit template:starter-less as well to test template upstreamDiff
    expect(
      (
        await h.adminFetch('/api/builtin-edits/template/starter-less', {
          method: 'PUT',
          body: JSON.stringify({ ops: [{ op: 'set', path: 'name', value: '我的轻量预设' }] }),
        })
      ).status,
    ).toBe(200);

    // Simulate upstream builtin upgrade:
    // - pool:jp (unedited) changes name -> must auto-follow without upstreamChanged prompt
    // - card:netflix removes old matchers[0] and replaces matchers with [{ kind: 'geosite', name: 'netflix-upstream-v2' }]
    // - starter-less updates description & general interval
    const upgradedJpPool = { ...getBuiltinPoolByKey('jp')!, name: '🇯🇵 日本极速（新版）' };
    const upgradedPools = BUILTIN_POOL_ENTRIES.map((entry) =>
      entry.key === 'jp' ? { ...entry, pool: upgradedJpPool } : entry,
    );
    const upgradedCards = BUILTIN_CARDS.map((card) =>
      card.id === 'netflix'
        ? {
            ...card,
            matchers: [{ kind: 'geosite' as const, name: 'netflix-upstream-v2' }],
          }
        : card,
    );
    const upgradedTemplates = BUILTIN_TEMPLATES.map((tpl) =>
      tpl.slug === 'starter-less'
        ? {
            ...tpl,
            description: '新版轻量预设说明',
            baseBody: {
              ...tpl.baseBody,
              groupMode: 'fallback' as const,
              general: { ...tpl.baseBody.general, testIntervalSec: 900 },
            },
          }
        : tpl,
    );
    try {
      setBuiltinOverridesForTest({
        pools: upgradedPools,
        cards: upgradedCards,
        templates: upgradedTemplates,
      });

      // 1. Unedited builtin auto-follows
      const jpPoolEditRes = await h.adminFetch('/api/builtin-edits/pool/jp');
      const jpPoolEdit = (await jpPoolEditRes.json()) as {
        upstreamChanged: boolean;
        effective: { name: string };
      };
      expect(jpPoolEdit.upstreamChanged).toBe(false);
      expect(jpPoolEdit.effective.name).toBe('🇯🇵 日本极速（新版）');

      // 2. Edited card shows upstreamChanged: true + upstreamDiff, while GET /api/cards/netflix stays on saved baseBody
      const netflixEditGet = await h.adminFetch('/api/builtin-edits/card/netflix');
      expect(netflixEditGet.status).toBe(200);
      const netflixEditJson = (await netflixEditGet.json()) as {
        upstreamChanged: boolean;
        upstreamDiff?: { changedFields: string[] };
        effective: { name: string; matchers: Array<{ kind: string; name?: string }> };
      };
      expect(netflixEditJson.upstreamChanged).toBe(true);
      expect(netflixEditJson.upstreamDiff?.changedFields).toContain('matchers');

      const cardBeforeAdopt = (
        (await (await h.adminFetch('/api/cards/netflix')).json()) as {
          card: { name: string; matchers: Array<{ kind: string; name?: string }> };
        }
      ).card;
      expect(cardBeforeAdopt.name).toBe('🎬 我的 Netflix');
      expect(cardBeforeAdopt.matchers.some((m) => m.name === 'netflix-upstream-v2')).toBe(false);

      // Edited template exposes upstreamDiff.templateDiff without forbidden jargon
      const tplEditJson = (await (await h.adminFetch('/api/builtin-edits/template/starter-less')).json()) as {
        upstreamChanged: boolean;
        upstreamDiff?: { templateDiff?: { groupModeChanged: boolean } };
      };
      expect(tplEditJson.upstreamChanged).toBe(true);
      expect(tplEditJson.upstreamDiff?.templateDiff?.groupModeChanged).toBe(true);

      // 3. Adopt upstream on card:netflix -> op 0 (set name) applies, op 1 (remove vanished matcher) is 'orphaned'
      const adoptRes = await h.adminFetch('/api/builtin-edits/card/netflix/adopt-upstream', {
        method: 'POST',
        body: '{}',
      });
      expect(adoptRes.status).toBe(200);
      const adoptJson = (await adoptRes.json()) as {
        adopted: boolean;
        upstreamChanged: boolean;
        appliedOps: Array<{ op: string; path: string }>;
        orphanedOps: Array<{ index: number; status: string; reason: string }>;
        effective: { name: string; matchers: Array<{ kind: string; name?: string }> };
      };
      expect(adoptJson.adopted).toBe(true);
      expect(adoptJson.upstreamChanged).toBe(false);
      expect(adoptJson.appliedOps).toEqual([{ op: 'set', path: 'name', value: '🎬 我的 Netflix' }]);
      expect(adoptJson.orphanedOps).toHaveLength(1);
      expect(adoptJson.orphanedOps[0]?.status).toBe('orphaned');
      expect(adoptJson.orphanedOps[0]?.reason).toBe('此项已不存在');
      expect(adoptJson.effective.name).toBe('🎬 我的 Netflix');
      expect(adoptJson.effective.matchers).toEqual([{ kind: 'geosite', name: 'netflix-upstream-v2' }]);

      // Pre-adopt and post-adopt snapshots are recorded
      const snapRes = await h.adminFetch('/api/snapshots?kind=builtin-edit&objectId=card%3Anetflix');
      const snaps = ((await snapRes.json()) as { snapshots: Array<{ summary: string }> }).snapshots;
      expect(snaps.some((s) => s.summary === '采用新版默认前自动保存')).toBe(true);
      expect(snaps.some((s) => s.summary.includes('🎬 我的 Netflix'))).toBe(true);
    } finally {
      setBuiltinOverridesForTest(null);
      await h.adminFetch('/api/builtin-edits/card/netflix', { method: 'DELETE' });
      await h.adminFetch('/api/builtin-edits/template/starter-less', { method: 'DELETE' });
    }
  });

  it('round-trips all 4 builtinEdits kinds (card/pool/module/template) in backup', async () => {
    expect(
      (
        await h.adminFetch('/api/builtin-edits/pool/hk', {
          method: 'PUT',
          body: JSON.stringify({ ops: [{ op: 'set', path: 'test.intervalSec', value: 450 }] }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.adminFetch('/api/builtin-edits/card/openai', {
          method: 'PUT',
          body: JSON.stringify({ ops: [{ op: 'set', path: 'name', value: 'OpenAI 备份测试' }] }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.adminFetch('/api/builtin-edits/module/bt-direct', {
          method: 'PUT',
          body: JSON.stringify({ ops: [{ op: 'set', path: 'tierDefaults.advanced', value: true }] }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.adminFetch('/api/builtin-edits/template/starter-less', {
          method: 'PUT',
          body: JSON.stringify({ ops: [{ op: 'set', path: 'name', value: '轻量备份测试' }] }),
        })
      ).status,
    ).toBe(200);

    const exportRes = await h.adminFetch('/api/backup');
    expect(exportRes.status).toBe(200);
    const backup = (await exportRes.json()) as { builtinEdits?: Array<{ kind: string; key: string }> };
    expect(backup.builtinEdits?.map((e) => `${e.kind}:${e.key}`).sort()).toEqual([
      'card:openai',
      'module:bt-direct',
      'pool:hk',
      'template:starter-less',
    ]);

    // Reject unknown module key atomically
    const invalidRes = await h.adminFetch('/api/backup', {
      method: 'PUT',
      body: JSON.stringify({
        ...backup,
        builtinEdits: [
          {
            kind: 'module',
            key: 'no-such-module',
            ops: [{ op: 'set', path: 'name', value: 'x' }],
            baseFingerprint: 'fp',
            baseBody: {},
          },
        ],
      }),
    });
    expect(invalidRes.status).toBe(400);

    // Delete all 4 and restore from exported backup
    for (const target of ['pool/hk', 'card/openai', 'module/bt-direct', 'template/starter-less']) {
      expect((await h.adminFetch(`/api/builtin-edits/${target}`, { method: 'DELETE' })).status).toBe(200);
    }
    expect(
      (
        await h.adminFetch('/api/backup', {
          method: 'PUT',
          body: JSON.stringify(backup),
        })
      ).status,
    ).toBe(200);

    expect(
      (
        (await (await h.adminFetch('/api/builtin-edits/module/bt-direct')).json()) as {
          effective: { tierDefaults: { advanced: boolean } };
        }
      ).effective.tierDefaults.advanced,
    ).toBe(true);
    expect(
      (
        (await (await h.adminFetch('/api/builtin-edits/template/starter-less')).json()) as {
          effective: { name: string };
        }
      ).effective.name,
    ).toBe('轻量备份测试');

    for (const target of ['pool/hk', 'card/openai', 'module/bt-direct', 'template/starter-less']) {
      expect((await h.adminFetch(`/api/builtin-edits/${target}`, { method: 'DELETE' })).status).toBe(200);
    }
  });
});
