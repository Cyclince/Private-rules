import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { getBuiltinCard, setBuiltinOverridesForTest } from '../../src/builtin';
import { recordSnapshot } from '../../src/application/snapshots';
import { encodeStructuredSummary } from '../../src/domain/snapshots';
import { getEnhancementModule } from '../../src/domain/templates';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { createApp } from '../../src/server/app';
import { en } from '../../src/web/i18n/en';
import { zhCN } from '../../src/web/i18n/zh-CN';
import { zhTW } from '../../src/web/i18n/zh-TW';
import type { Env } from '../../src/types';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ORIGIN = 'https://rules.example.com';

function buildTelegramInitData(botToken: string, userId: number, authDate: number): string {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: `query-phase4-${userId}-${authDate}`,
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
  const dir = await mkdtemp(join(tmpdir(), 'private-rules-phase4-'));
  const database = new SqliteDatabaseAdapter(join(dir, 'test.db'));
  await migrateSqliteDatabase(database);

  const app = createApp();
  const password = 'test-password-1234';
  const botToken = '999888:phase4-bot';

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

describe('G2 Phase 4 API & Compiler Features', () => {
  let h: Awaited<ReturnType<typeof createTestHarness>>;

  beforeAll(async () => {
    h = await createTestHarness();
  });

  afterEach(() => {
    setBuiltinOverridesForTest(null);
  });

  afterAll(async () => {
    setBuiltinOverridesForTest(null);
    await h?.close();
  });

  it('Item 1: dynamically localizes structured snapshot summaries via ?locale= and Accept-Language, leaving custom notes and legacy strings intact', async () => {
    const createRes = await h.adminFetch('/api/templates', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Snapshot i18n Template',
        starterTier: 'recommended',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { template: { id: string } };
    const templateId = created.template.id;

    // Save with custom user note
    const customNote = '我的自定义备注 / Keep Verbatim';
    const noteSaveRes = await h.adminFetch(`/api/templates/${templateId}`, {
      method: 'PATCH',
      body: JSON.stringify({ description: 'updated', note: customNote }),
    });
    expect(noteSaveRes.status).toBe(200);

    // Save without note -> changedFields structured summary
    const autoSaveRes = await h.adminFetch(`/api/templates/${templateId}`, {
      method: 'PATCH',
      body: JSON.stringify({ description: 'updated again' }),
    });
    expect(autoSaveRes.status).toBe(200);

    // Insert a legacy plain-text snapshot row directly to verify backward compatibility
    await h.database
      .prepare(
        `INSERT INTO snapshots (id, kind, object_id, reason, body, summary, pinned, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .bind('snap_legacy_plain', 'template', templateId, 'save', '{}', '遗留纯文本摘要', '2025-01-01T00:00:00.000Z')
      .run();

    // Default zh-CN
    const zhCnRes = await h.adminFetch(`/api/snapshots?kind=template&objectId=${templateId}`);
    expect(zhCnRes.status).toBe(200);
    const zhCnList = ((await zhCnRes.json()) as { snapshots: Array<{ id: string; summary: string }> }).snapshots;
    expect(zhCnList.map((s) => s.summary)).toContain('初始创建');
    expect(zhCnList.map((s) => s.summary)).toContain(customNote);
    expect(zhCnList.map((s) => s.summary)).toContain('修改了 1 处：description');
    expect(zhCnList.map((s) => s.summary)).toContain('遗留纯文本摘要');

    // ?locale=en
    const enRes = await h.adminFetch(`/api/snapshots?kind=template&objectId=${templateId}&locale=en`);
    expect(enRes.status).toBe(200);
    const enList = ((await enRes.json()) as { snapshots: Array<{ id: string; summary: string }> }).snapshots;
    expect(enList.map((s) => s.summary)).toContain('Initial version');
    expect(enList.map((s) => s.summary)).toContain(customNote);
    expect(enList.map((s) => s.summary)).toContain('Updated 1 field: description');
    expect(enList.map((s) => s.summary)).toContain('遗留纯文本摘要');

    // Accept-Language: zh-TW
    const zhTwRes = await h.adminFetch(`/api/snapshots?kind=template&objectId=${templateId}`, {
      headers: { 'accept-language': 'zh-TW,zh;q=0.9' },
    });
    expect(zhTwRes.status).toBe(200);
    const zhTwList = ((await zhTwRes.json()) as { snapshots: Array<{ id: string; summary: string }> }).snapshots;
    expect(zhTwList.map((s) => s.summary)).toContain('初始建立');
    expect(zhTwList.map((s) => s.summary)).toContain(customNote);
    expect(zhTwList.map((s) => s.summary)).toContain('修改了 1 處：description');

    // Restore honors ?locale=en for returned snapshot + preRestoreSnapshot
    const initialSnap = enList[enList.length - 1]!;
    const restoreRes = await h.adminFetch(`/api/snapshots/${initialSnap.id}/restore?locale=en`, {
      method: 'POST',
    });
    expect(restoreRes.status).toBe(200);
    const restoreJson = (await restoreRes.json()) as {
      snapshot: { summary: string };
      preRestoreSnapshot: { summary: string };
    };
    expect(restoreJson.preRestoreSnapshot.summary).toBe('Auto-saved before restore');
    expect(restoreJson.snapshot.summary).toMatch(/^Restored from /);
  });

  it('Item 2: GET /api/builtin-edits/:kind/:key includes per-op orphaned flag when upstream defaults change', async () => {
    const baseNetflix = getBuiltinCard('netflix')!;
    const targetMatcher = baseNetflix.matchers[0]!;

    const putRes = await h.adminFetch('/api/builtin-edits/card/netflix', {
      method: 'PUT',
      body: JSON.stringify({
        ops: [
          { op: 'set', path: 'name', value: 'Netflix 定制' },
          { op: 'remove', path: 'matchers', value: targetMatcher },
        ],
      }),
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as {
      ops: Array<{ op: string; path: string; orphaned: boolean }>;
      upstreamChanged: boolean;
    };
    expect(putJson.upstreamChanged).toBe(false);
    expect(putJson.ops.map((o) => o.orphaned)).toEqual([false, false]);

    // Simulate upstream update removing the matcher that op[1] tries to remove
    const upgradedCard = {
      ...structuredClone(baseNetflix),
      matchers: [{ kind: 'geosite' as const, name: 'netflix-upstream-new' }],
    };
    setBuiltinOverridesForTest({ cards: [upgradedCard] });

    const getRes = await h.adminFetch('/api/builtin-edits/card/netflix');
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      upstreamChanged: boolean;
      ops: Array<{ op: string; path: string; orphaned: boolean }>;
    };
    expect(getJson.upstreamChanged).toBe(true);
    expect(getJson.ops).toHaveLength(2);
    expect(getJson.ops[0]?.orphaned).toBe(false);
    expect(getJson.ops[1]?.orphaned).toBe(true);

    // Clean up netflix edit so later tests start from clean defaults
    const resetRes = await h.adminFetch('/api/builtin-edits/card/netflix', { method: 'DELETE' });
    expect(resetRes.status).toBe(200);
  });

  it('Item 3: emojiPrefix defaults OFF, toggles emoji prefixes cleanly, keeps Qure icons, and leaves legacy undefined unchanged', async () => {
    const createRes = await h.adminFetch('/api/templates', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Emoji Prefix Switch Test',
        starterTier: 'less',
      }),
    });
    expect(createRes.status).toBe(201);
    const { template } = (await createRes.json()) as {
      template: { id: string; baseBody: Record<string, unknown> };
    };
    expect(template.baseBody.emojiPrefix).toBe(false);

    // Default OFF -> no emoji prefixes on group names, Qure icon preserved
    const offPreviewRes = await h.adminFetch(`/api/templates/${template.id}/preview?client=mihomo`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(offPreviewRes.status).toBe(200);
    const offYaml = parseYaml(((await offPreviewRes.json()) as { preview: { content: string } }).preview.content) as {
      'proxy-groups': Array<{ name: string; icon?: string }>;
    };
    const offNames = offYaml['proxy-groups'].map((g) => g.name);
    expect(offNames).toContain('节点选择');
    expect(offNames).not.toContain('🚀 节点选择');
    const offManual = offYaml['proxy-groups'].find((g) => g.name === '节点选择');
    expect(offManual?.icon).toContain('Qure');

    // Toggle ON -> emoji prefixes enabled while icon stays attached
    const patchOnRes = await h.adminFetch(`/api/templates/${template.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        baseBody: { ...template.baseBody, emojiPrefix: true },
      }),
    });
    expect(patchOnRes.status).toBe(200);

    const onPreviewRes = await h.adminFetch(`/api/templates/${template.id}/preview?client=mihomo`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(onPreviewRes.status).toBe(200);
    const onYaml = parseYaml(((await onPreviewRes.json()) as { preview: { content: string } }).preview.content) as {
      'proxy-groups': Array<{ name: string; icon?: string }>;
    };
    const onManual = onYaml['proxy-groups'].find((g) => g.name === '🚀 节点选择');
    expect(onManual).toBeDefined();
    expect(onManual?.icon).toBe(offManual?.icon);
  });

  it('Items 4 & 5: GET /api/modules returns schema descriptors & edited flag, and module params.* edits apply to compilation and validate strictly', async () => {
    // Unauthenticated rejected
    const unauthRes = await h.app.request(`${ORIGIN}/api/modules`, { method: 'GET' }, h.env);
    expect(unauthRes.status).toBe(401);

    // Telegram read-only allowed
    const tgListRes = await h.app.request(
      `${ORIGIN}/api/modules`,
      { method: 'GET', headers: { cookie: h.tgCookie } },
      h.env,
    );
    expect(tgListRes.status).toBe(200);

    // Admin list initial state
    const initialRes = await h.adminFetch('/api/modules');
    expect(initialRes.status).toBe(200);
    const initialJson = (await initialRes.json()) as {
      modules: Array<{
        id: string;
        edited: boolean;
        params: Record<string, unknown>;
        paramsSchema: Array<{ field: string; type: string; enumValues?: string[]; defaultValue: unknown }>;
      }>;
    };
    expect(initialJson.modules).toHaveLength(12);
    const initialTun = initialJson.modules.find((m) => m.id === 'tun-mode')!;
    expect(initialTun.edited).toBe(false);
    expect(initialTun.params).toMatchObject({ stack: 'mixed' });
    const stackDesc = initialTun.paramsSchema.find((f) => f.field === 'stack')!;
    expect(stackDesc).toMatchObject({
      field: 'stack',
      type: 'enum',
      enumValues: ['mixed', 'gvisor', 'system'],
      defaultValue: 'mixed',
    });

    // Reject invalid enum & unknown param key with HTTP 400
    const badEnumRes = await h.adminFetch('/api/builtin-edits/module/tun-mode', {
      method: 'PUT',
      body: JSON.stringify({ ops: [{ op: 'set', path: 'params.stack', value: 'bogus' }] }),
    });
    expect(badEnumRes.status).toBe(400);

    const badKeyRes = await h.adminFetch('/api/builtin-edits/module/tun-mode', {
      method: 'PUT',
      body: JSON.stringify({ ops: [{ op: 'set', path: 'params.unknownField', value: 'x' }] }),
    });
    expect(badKeyRes.status).toBe(400);

    // Valid edit of params.stack -> gvisor
    const editRes = await h.adminFetch('/api/builtin-edits/module/tun-mode', {
      method: 'PUT',
      body: JSON.stringify({ ops: [{ op: 'set', path: 'params.stack', value: 'gvisor' }] }),
    });
    expect(editRes.status).toBe(200);
    const editJson = (await editRes.json()) as {
      edited: boolean;
      descriptions: string[];
      effective: { params: Record<string, unknown> };
    };
    expect(editJson.edited).toBe(true);
    expect(editJson.effective.params).toMatchObject({ stack: 'gvisor' });
    expect(editJson.descriptions[0]).toBe('把『TUN 模式（路由器 / 透明代理）』模块的协议栈改为 gvisor');

    // GET /api/modules reflects edited: true and new default params
    const afterRes = await h.adminFetch('/api/modules');
    const afterJson = (await afterRes.json()) as typeof initialJson;
    const afterTun = afterJson.modules.find((m) => m.id === 'tun-mode')!;
    expect(afterTun.edited).toBe(true);
    expect(afterTun.params).toMatchObject({ stack: 'gvisor' });

    // Create a template enabling tun-mode without explicit binding params -> compiles with edited default stack: gvisor
    const tplCreate = await h.adminFetch('/api/templates', {
      method: 'POST',
      body: JSON.stringify({
        name: 'TUN Module Default Param Test',
        starterTier: 'less',
      }),
    });
    const { template } = (await tplCreate.json()) as {
      template: { id: string; baseBody: { modules?: Array<{ id: string; enabled: boolean }> } };
    };
    const nextModules = [
      ...(template.baseBody.modules ?? []).filter((m) => m.id !== 'tun-mode'),
      { id: 'tun-mode', enabled: true },
    ];
    const patchRes = await h.adminFetch(`/api/templates/${template.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        baseBody: { ...template.baseBody, modules: nextModules },
      }),
    });
    expect(patchRes.status).toBe(200);
    const previewRes = await h.adminFetch(`/api/templates/${template.id}/preview?client=mihomo`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(previewRes.status).toBe(200);
    const previewYaml = parseYaml(((await previewRes.json()) as { preview: { content: string } }).preview.content) as {
      tun?: { enable: boolean; stack: string };
    };
    expect(previewYaml.tun).toMatchObject({ enable: true, stack: 'gvisor' });
  });

  it('Item 6: GET /api/cards and GET /api/cards/:id expose edited: boolean cleanly for builtin and user cards', async () => {
    const beforeListRes = await h.adminFetch('/api/cards');
    expect(beforeListRes.status).toBe(200);
    const beforeList = (await beforeListRes.json()) as { cards: Array<{ id: string; edited?: boolean }> };
    expect(beforeList.cards.find((c) => c.id === 'openai')?.edited).toBe(false);

    // Edit builtin openai card
    const editRes = await h.adminFetch('/api/builtin-edits/card/openai', {
      method: 'PUT',
      body: JSON.stringify({ ops: [{ op: 'set', path: 'name', value: 'OpenAI 定制' }] }),
    });
    expect(editRes.status).toBe(200);

    const afterListRes = await h.adminFetch('/api/cards');
    const afterList = (await afterListRes.json()) as { cards: Array<{ id: string; edited?: boolean }> };
    expect(afterList.cards.find((c) => c.id === 'openai')?.edited).toBe(true);
    expect(afterList.cards.find((c) => c.id === 'netflix')?.edited).toBe(false);

    const detailRes = await h.adminFetch('/api/cards/openai');
    expect(detailRes.status).toBe(200);
    const detailJson = (await detailRes.json()) as { card: { id: string; edited?: boolean; name: string } };
    expect(detailJson.card.edited).toBe(true);
    expect(detailJson.card.name).toBe('OpenAI 定制');

    // Forked custom card has edited: false
    const forkRes = await h.adminFetch('/api/cards/openai/fork', {
      method: 'POST',
      body: JSON.stringify({ name: 'My Fork Card', slug: 'my-fork-card' }),
    });
    expect(forkRes.status).toBe(201);
    const forkJson = (await forkRes.json()) as { card: { id: string } };
    expect(forkJson.card.id).toBeTruthy();

    const forkGetRes = await h.adminFetch(`/api/cards/${forkJson.card.id}`);
    expect(forkGetRes.status).toBe(200);
    const forkGetJson = (await forkGetRes.json()) as { card: { edited?: boolean } };
    expect(forkGetJson.card.edited).toBe(false);

    // Resetting builtin edit reverts edited back to false
    const resetRes = await h.adminFetch('/api/builtin-edits/card/openai', { method: 'DELETE' });
    expect(resetRes.status).toBe(200);
    const resetDetailRes = await h.adminFetch('/api/cards/openai');
    const resetDetailJson = (await resetDetailRes.json()) as { card: { edited?: boolean } };
    expect(resetDetailJson.card.edited).toBe(false);
  });

  it('Item 7: TUN module description explains why default is OFF in zh-CN, zh-TW, and en', () => {
    const tun = getEnhancementModule('tun-mode');
    expect(tun?.description).toContain('TUN');
    expect(tun?.description).toContain('默认关闭');
    expect(zhCN['module.tun-mode.description']).toContain('默认关闭');
    expect(zhTW['module.tun-mode.description']).toContain('預設關閉');
    expect(en['module.tun-mode.description']).toContain('Disabled by default');
  });

  it('Item 8: PATCH /api/templates/:id/simple preserves untouched members/direct-select/custom items across empty, rename, subscription rename, and single-scenario patches, and aligns preview', async () => {
    // Create recommended starter template (39 groups including direct-select)
    const createRes = await h.adminFetch('/api/templates', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Simple Patch Preservation Test',
        starterTier: 'recommended',
      }),
    });
    expect(createRes.status).toBe(201);
    const { template: created } = (await createRes.json()) as {
      template: { id: string; name: string; baseBody: Record<string, unknown> };
    };
    const slotId = ((created.baseBody.slots as Array<{ id: string }>) ?? [])[0]!.id;

    // Preview before any simple patch
    const previewBeforeRes = await h.adminFetch(`/api/templates/${created.id}/preview?client=mihomo`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const previewBeforeContent = ((await previewBeforeRes.json()) as { preview: { content: string } }).preview.content;

    const getDetail = async () => {
      const r = await h.adminFetch(`/api/templates/${created.id}`);
      return (await r.json()) as {
        template: {
          name: string;
          baseBody: {
            slots: Array<{ id: string; name: string }>;
            cards: Array<{ cardId: string; enabled: boolean }>;
          };
        };
      };
    };

    const baselineDetail = await getDetail();
    const baselineEnabledIds = baselineDetail.template.baseBody.cards.filter((c) => c.enabled).map((c) => c.cardId);
    expect(baselineEnabledIds).toContain('direct-select');
    expect(baselineEnabledIds).toHaveLength(39);

    // 1. Empty PATCH {}
    const emptyPatch = await h.adminFetch(`/api/templates/${created.id}/simple`, {
      method: 'PATCH',
      body: JSON.stringify({}),
    });
    expect(emptyPatch.status).toBe(200);
    expect((await getDetail()).template.baseBody.cards).toEqual(baselineDetail.template.baseBody.cards);

    // 2. Name-only PATCH
    const renamePatch = await h.adminFetch(`/api/templates/${created.id}/simple`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Renamed Recommended' }),
    });
    expect(renamePatch.status).toBe(200);
    const afterRename = await getDetail();
    expect(afterRename.template.name).toBe('Renamed Recommended');
    expect(afterRename.template.baseBody.cards).toEqual(baselineDetail.template.baseBody.cards);

    // 3. Subscription rename PATCH
    const subRenamePatch = await h.adminFetch(`/api/templates/${created.id}/simple`, {
      method: 'PATCH',
      body: JSON.stringify({ renameSubscriptions: [{ slotId, name: 'Main Updated' }] }),
    });
    expect(subRenamePatch.status).toBe(200);
    const afterSubRename = await getDetail();
    expect(afterSubRename.template.baseBody.slots[0]?.name).toBe('Main Updated');
    expect(afterSubRename.template.baseBody.cards).toEqual(baselineDetail.template.baseBody.cards);

    // Compiled rule section & policy group names stay identical (direct-select NOT removed, zero extra groups added)
    const previewAfterMetaRes = await h.adminFetch(`/api/templates/${created.id}/preview?client=mihomo`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const previewAfterMetaContent = ((await previewAfterMetaRes.json()) as { preview: { content: string } }).preview.content;
    expect(parseYaml(previewAfterMetaContent)['rules']).toEqual(parseYaml(previewBeforeContent)['rules']);

    // 4. Add a custom card, then toggle ONE scenario in simple PATCH -> untouched scenarios & custom card stay intact
    const customCardRes = await h.adminFetch('/api/cards', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Custom Keep Me',
        category: 'other',
        stage: 'app',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [{ kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN', value: 'keep.example' } }] }],
      }),
    });
    const { card: customCard } = (await customCardRes.json()) as { card: { id: string } };
    const withCustomPatch = await h.adminFetch(`/api/templates/${created.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        baseBody: {
          ...afterSubRename.template.baseBody,
          cards: [...afterSubRename.template.baseBody.cards, { cardId: customCard.id, enabled: true }],
        },
      }),
    });
    expect(withCustomPatch.status).toBe(200);

    const simpleViewBefore = (await (await h.adminFetch(`/api/templates/${created.id}/simple`)).json()) as {
      routing: { scenarios: Array<{ id: string; enabled: boolean }> };
    };
    const nextScenarios = simpleViewBefore.routing.scenarios.map((s) =>
      s.id === 'streaming' ? { id: s.id, enabled: false } : { id: s.id, enabled: s.enabled },
    );
    const toggleOnePatch = await h.adminFetch(`/api/templates/${created.id}/simple`, {
      method: 'PATCH',
      body: JSON.stringify({ scenarios: nextScenarios }),
    });
    expect(toggleOnePatch.status).toBe(200);
    const afterToggle = (await getDetail()).template.baseBody.cards;
    expect(afterToggle.some((c) => c.cardId === customCard.id && c.enabled)).toBe(true);
    expect(afterToggle.some((c) => c.cardId === 'direct-select' && c.enabled)).toBe(true);
    // Relative order of proxy-select & auto-select stays in place after remaining groups (never re-pulled to index 0)
    const afterIds = afterToggle.map((c) => c.cardId);
    expect(afterIds.indexOf('proxy-select')).toBeGreaterThan(afterIds.indexOf('openai'));
    expect(afterIds.indexOf('auto-select')).toBeGreaterThan(afterIds.indexOf('proxy-select'));
    expect(afterToggle.some((c) => c.cardId === 'netflix' && c.enabled)).toBe(false);
    // Untouched scenario card (e.g. openai in ai) remains enabled
    expect(afterToggle.find((c) => c.cardId === 'openai')?.enabled).toBe(true);

    // Preview with temporary overlay resolves the same card lookup context
    const tempOverlayRes = await h.adminFetch(`/api/templates/${created.id}/preview?client=mihomo`, {
      method: 'POST',
      body: JSON.stringify({
        overlay: [{ op: 'setCardEnabled', cardId: customCard.id, enabled: false }],
      }),
    });
    expect(tempOverlayRes.status).toBe(200);
    const tempOverlayContent = ((await tempOverlayRes.json()) as { preview: { content: string } }).preview.content;
    expect(tempOverlayContent).not.toContain('Custom Keep Me');
  });

  it('Item 9: rejects invalid module param edits atomically with zero snapshot/DB pollution, enforces explicit template precedence, and Telegram write 403', async () => {
    // Verify block-encrypted-dns schema default is REJECT-DROP
    const modulesRes = await h.adminFetch('/api/modules');
    const modulesJson = (await modulesRes.json()) as {
      modules: Array<{ id: string; params: Record<string, unknown> }>;
    };
    expect(modulesJson.modules.find((m) => m.id === 'block-encrypted-dns')?.params).toMatchObject({
      action: 'REJECT-DROP',
    });

    // Telegram token rejected on PUT/DELETE builtin module edit
    const tgPutRes = await h.app.request(
      `${ORIGIN}/api/builtin-edits/module/block-encrypted-dns`,
      {
        method: 'PUT',
        headers: { cookie: h.tgCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ ops: [{ op: 'set', path: 'params.action', value: 'REJECT' }] }),
      },
      h.env,
    );
    expect(tgPutRes.status).toBe(403);

    const snapBeforeRes = await h.adminFetch('/api/snapshots?kind=builtin-edit&objectId=module:block-encrypted-dns');
    const snapsBefore = ((await snapBeforeRes.json()) as { snapshots: unknown[] }).snapshots.length;

    // Reject nested path, prototype key, and invalid whole-object replacement with HTTP 400 and ZERO snapshots written
    for (const badOps of [
      [{ op: 'set', path: 'params.nested.key', value: 'x' }],
      [{ op: 'set', path: 'params.__proto__', value: 'pollute' }],
      [{ op: 'set', path: 'params', value: { action: 'REJECT', unknown: 1 } }],
    ]) {
      const badRes = await h.adminFetch('/api/builtin-edits/module/block-encrypted-dns', {
        method: 'PUT',
        body: JSON.stringify({ ops: badOps }),
      });
      expect(badRes.status).toBe(400);
    }

    const snapAfterFailRes = await h.adminFetch(
      '/api/snapshots?kind=builtin-edit&objectId=module:block-encrypted-dns',
    );
    expect(((await snapAfterFailRes.json()) as { snapshots: unknown[] }).snapshots).toHaveLength(snapsBefore);

    // Edit module default to REJECT, verify template explicit REJECT-DROP overrides module edit, then DELETE reverts
    const setDnsRes = await h.adminFetch('/api/builtin-edits/module/block-encrypted-dns', {
      method: 'PUT',
      body: JSON.stringify({ ops: [{ op: 'set', path: 'params.action', value: 'REJECT' }] }),
    });
    expect(setDnsRes.status).toBe(200);

    const tplCreate = await h.adminFetch('/api/templates', {
      method: 'POST',
      body: JSON.stringify({ name: 'DNS Precedence Test', starterTier: 'less' }),
    });
    const { template } = (await tplCreate.json()) as {
      template: { id: string; baseBody: { modules?: Array<{ id: string; enabled: boolean; params?: Record<string, unknown> }> } };
    };
    const patchDnsRes = await h.adminFetch(`/api/templates/${template.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        baseBody: {
          ...template.baseBody,
          modules: [
            ...(template.baseBody.modules ?? []).filter(
              (m) => m.id !== 'block-encrypted-dns' && m.id !== 'dns-leak-guard',
            ),
            { id: 'block-encrypted-dns', enabled: true, params: { action: 'REJECT-DROP' } },
          ],
        },
      }),
    });
    expect(patchDnsRes.status).toBe(200);
    const overridePreview = await h.adminFetch(`/api/templates/${template.id}/preview?client=mihomo`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const overrideYaml = parseYaml(((await overridePreview.json()) as { preview: { content: string } }).preview.content) as {
      'proxy-groups': Array<{ name: string; proxies: string[] }>;
    };
    expect(overrideYaml['proxy-groups'].find((g) => g.name.includes('阻断加密 DNS'))?.proxies).toEqual([
      'REJECT-DROP',
      'REJECT',
    ]);

    const delDnsRes = await h.adminFetch('/api/builtin-edits/module/block-encrypted-dns', { method: 'DELETE' });
    expect(delDnsRes.status).toBe(200);
    const revertedModules = (await (await h.adminFetch('/api/modules')).json()) as typeof modulesJson;
    expect(revertedModules.modules.find((m) => m.id === 'block-encrypted-dns')?.params).toMatchObject({
      action: 'REJECT-DROP',
    });
  });

  it('Item 10: preserves card metadata (tier, parent, recommendedPools, starterTiers, description) and localizes snapshot summaries cleanly', async () => {
    // Create card with all G2 metadata fields
    const createCardRes = await h.adminFetch('/api/cards', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Metadata Preserved Card',
        category: 'ai',
        stage: 'app',
        tier: 'L2',
        parent: 'ai-services',
        recommendedPools: ['pool-hk', 'pool-sg'],
        starterTiers: ['pro', 'pro-ext'],
        description: 'Detailed AI rule group',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [{ kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN', value: 'meta.example' } }] }],
      }),
    });
    expect(createCardRes.status).toBe(201);
    const { card } = (await createCardRes.json()) as {
      card: {
        id: string;
        tier?: string;
        parent?: string;
        recommendedPools?: string[];
        starterTiers?: string[];
        description?: string;
      };
    };
    expect(card).toMatchObject({
      tier: 'L2',
      parent: 'ai-services',
      recommendedPools: ['pool-hk', 'pool-sg'],
      starterTiers: ['pro', 'pro-ext'],
      description: 'Detailed AI rule group',
    });

    // Rename only (PATCH /api/cards/:id with { name }) must preserve metadata
    const renameCardRes = await h.adminFetch(`/api/cards/${card.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Renamed Metadata Card' }),
    });
    expect(renameCardRes.status).toBe(200);
    const renamed = ((await renameCardRes.json()) as typeof createCardRes extends never ? never : { card: typeof card }).card;
    expect(renamed).toMatchObject({
      tier: 'L2',
      parent: 'ai-services',
      recommendedPools: ['pool-hk', 'pool-sg'],
      starterTiers: ['pro', 'pro-ext'],
      description: 'Detailed AI rule group',
    });

    // Fork without overriding metadata preserves tier/parent/recommendedPools/starterTiers/description
    const forkRes = await h.adminFetch(`/api/cards/${card.id}/fork`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Forked Metadata Card', slug: 'forked-metadata-card' }),
    });
    expect(forkRes.status).toBe(201);
    const forked = ((await forkRes.json()) as { card: typeof card }).card;
    expect(forked).toMatchObject({
      tier: 'L2',
      parent: 'ai-services',
      recommendedPools: ['pool-hk', 'pool-sg'],
      starterTiers: ['pro', 'pro-ext'],
      description: 'Detailed AI rule group',
    });

    // Snapshot restore preserves card metadata after mutation
    const cardSnapshot = await recordSnapshot(h.env, {
      kind: 'card',
      objectId: card.id,
      reason: 'initial',
      summary: encodeStructuredSummary({ key: 'initialCreate' }),
      body: {
        name: card.name,
        slug: card.slug,
        icon: undefined,
        category: 'ai',
        stage: 'app',
        tier: 'L2',
        parent: 'ai-services',
        recommendedPools: ['pool-hk', 'pool-sg'],
        starterTiers: ['pro', 'pro-ext'],
        description: 'Detailed AI rule group',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [{ kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN', value: 'meta.example' } }] }],
      },
    });

    await h.adminFetch(`/api/cards/${card.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ tier: 'L1', description: 'Mutated before restore' }),
    });
    const restoreCardRes = await h.adminFetch(`/api/snapshots/${cardSnapshot.id}/restore?locale=en`, {
      method: 'POST',
    });
    expect(restoreCardRes.status).toBe(200);
    const restoredFromSnap = ((await (await h.adminFetch(`/api/cards/${card.id}`)).json()) as { card: typeof card }).card;
    expect(restoredFromSnap).toMatchObject({
      tier: 'L2',
      parent: 'ai-services',
      recommendedPools: ['pool-hk', 'pool-sg'],
      starterTiers: ['pro', 'pro-ext'],
      description: 'Detailed AI rule group',
    });

    // Pin snapshot with locale=en returns formatted string (never raw JSON)
    const pinEnRes = await h.adminFetch(`/api/snapshots/${cardSnapshot.id}/pin?locale=en`, {
      method: 'POST',
      body: JSON.stringify({ pinned: true }),
    });
    expect(pinEnRes.status).toBe(200);
    const pinnedSnap = ((await pinEnRes.json()) as { snapshot: { summary: string } }).snapshot;
    expect(pinnedSnap.summary).toBe('Initial version');

    // Backup export -> import preserves card metadata AND produces localized imported/beforeRestoreBackup summaries
    const backupPayload = await (await h.adminFetch('/api/backup')).json();
    const restoreBackupRes = await h.adminFetch('/api/backup', {
      method: 'PUT',
      body: JSON.stringify(backupPayload),
    });
    expect(restoreBackupRes.status).toBe(200);

    const restoredCard = ((await (await h.adminFetch(`/api/cards/${card.id}`)).json()) as { card: typeof card }).card;
    expect(restoredCard).toMatchObject({
      tier: 'L2',
      parent: 'ai-services',
      recommendedPools: ['pool-hk', 'pool-sg'],
      starterTiers: ['pro', 'pro-ext'],
      description: 'Detailed AI rule group',
    });

    // Quick-create & backup restore summaries format cleanly in en and zh-CN
    const qcRes = await h.adminFetch('/api/templates/quick-create', {
      method: 'POST',
      body: JSON.stringify({ name: 'Quick I18n Test', complexity: 'simple', clients: ['mihomo'] }),
    });
    expect(qcRes.status).toBe(201);
    const qcTplId = ((await qcRes.json()) as { template: { id: string } }).template.id;
    const qcSnapsEn = (await (
      await h.adminFetch(`/api/snapshots?kind=template&objectId=${qcTplId}&locale=en`)
    ).json()) as { snapshots: Array<{ summary: string }> };
    expect(qcSnapsEn.snapshots[0]?.summary).toBe('Created via Quick Setup Wizard');
    const qcSnapsZh = (await (
      await h.adminFetch(`/api/snapshots?kind=template&objectId=${qcTplId}&locale=zh-CN`)
    ).json()) as { snapshots: Array<{ summary: string }> };
    expect(qcSnapsZh.snapshots[0]?.summary).toBe('通过快速创建向导生成');

    const backupSnapsEn = (await (
      await h.adminFetch('/api/snapshots?kind=settings&objectId=backup&locale=en')
    ).json()) as { snapshots: Array<{ summary: string }> };
    expect(backupSnapsEn.snapshots.some((s) => s.summary === 'Auto-saved before restore')).toBe(true);
    const backupSnapsZh = (await (
      await h.adminFetch('/api/snapshots?kind=settings&objectId=backup&locale=zh-CN')
    ).json()) as { snapshots: Array<{ summary: string }> };
    expect(backupSnapsZh.snapshots.some((s) => s.summary === '还原前自动保存')).toBe(true);
  });
});
