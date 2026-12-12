import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { createCategory } from '../../src/lib/db';
import { createApp } from '../../src/server/app';
import type { Env } from '../../src/types';
import { FakeTelegramClient } from '../helpers/fake-telegram-client';
import { notifyScheduledSync } from '../../src/integrations/telegram/services/notifications';
import { dispatchSubscriptionAlerts } from '../../src/integrations/telegram/services/subscription-alerts';
import { ensureTelegramRegistration } from '../../src/integrations/telegram/registration';
import { TelegramRepository } from '../../src/application/telegram/repository';
import {
  cleanupTelegramMessages,
  TELEGRAM_EPHEMERAL_TTL_SECONDS,
} from '../../src/integrations/telegram/services/message-cleanup';
import { quickCreateTemplate } from '../../src/application/templates/quick-create';
import { createRepositories } from '../../src/data/repositories';
import { bindingAad } from '../../src/application/publications';
import { encryptNodeSecret } from '../../src/infrastructure/crypto/node-secrets';
import { resolveSessionSecret } from '../../src/lib/runtime-secrets';

function initData(token: string, userId: number, authDate: number, suffix = '') {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: `query-${userId}${suffix}`,
    user: JSON.stringify({ id: userId, first_name: 'Test', username: `user${userId}` }),
  });
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  params.set('hash', createHmac('sha256', secret).update(dataCheckString).digest('hex'));
  return params.toString();
}

describe('private Telegram webhook, commands, and Mini App sessions', () => {
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: Env;
  let fake: FakeTelegramClient;
  let categoryId: string;
  let templateId: string;
  let publicationId: string;
  let slotId: string;
  const airportUrl = 'https://airport.example.test/sub?token=AIRPORT_SECRET';
  const tasks: Promise<unknown>[] = [];
  const app = createApp();
  const botToken = '123456:test-token';

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-telegram-'));
    database = new SqliteDatabaseAdapter(join(directory, 'telegram.db'));
    await migrateSqliteDatabase(database);
    fake = new FakeTelegramClient();
    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html>admin</html>') },
      ADMIN_PASSWORD: 'password',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'rule-token',
      BASE_URL: 'https://rules.example.com',
      RUNTIME: 'node',
      TELEGRAM_CLIENT: fake,
      TELEGRAM: {
        enabled: true,
        botToken,
        webhookSecret: 'webhook-secret',
        webhookUrl: 'https://rules.example.com/api/telegram/webhook',
        miniAppUrl: 'https://rules.example.com',
        userId: '1001',
        notificationChatId: '1001',
        updateMaxAgeSeconds: 300,
        sessionTtlSeconds: 1800,
        sessionMaxLifetimeSeconds: 604800,
        rateLimitPerMinute: 30,
        syncNotificationEnabled: true,
        production: false,
      },
      BACKGROUND_TASKS: {
        schedule(task) {
          tasks.push(task);
        },
      },
    };
    const created = await createCategory(env, { name: 'AI', tokenLinksEnabled: true, publicLinksEnabled: false });
    categoryId = created.categories.find((item) => item.name === 'AI')!.id;
    const quick = await quickCreateTemplate(
      env,
      { name: 'Bot 模板', complexity: 'simple', clients: ['mihomo'], groupMode: 'auto', scenarios: [], rulesets: [] },
      { baseUrl: 'https://rules.example.com', ruleToken: 'rule-token' },
    );
    templateId = quick.template.id;
    publicationId = quick.publications[0].id;
    slotId = quick.template.baseBody.slots[0]?.id ?? 'node-1';
    const secret = await resolveSessionSecret(env);
    const encrypted = await encryptNodeSecret(airportUrl, secret, bindingAad(publicationId, slotId));
    const repos = createRepositories(env.DB);
    await repos.nodeBindings.upsert(
      { publicationId, slotId, subscriptionUrlEnc: encrypted, userAgent: null },
      new Date().toISOString(),
    );
    await repos.nodeBindings.recordFetchMetadata(publicationId, slotId, {
      lastFetchedAt: new Date().toISOString(),
      lastStatus: 'ok',
      lastNodeCount: 12,
    });
  });

  afterAll(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  const drainTasks = async () => {
    while (tasks.length > 0) {
      await Promise.all(tasks.splice(0));
    }
  };
  let updateSeq = 7000;

  const sendCommand = async (text: string, chatId = 1001, userId = 1001) => {
    const response = await webhook(
      JSON.stringify({
        update_id: updateSeq++,
        message: {
          message_id: updateSeq,
          date: Math.floor(Date.now() / 1000),
          text,
          chat: { id: chatId },
          from: { id: userId, first_name: 'Admin' },
        },
      }),
    );
    await drainTasks();
    return response;
  };

  const clickButton = async (data: string, chatId = 1001, userId = 1001) => {
    const response = await webhook(
      JSON.stringify({
        update_id: updateSeq++,
        callback_query: {
          id: `callback-${updateSeq}`,
          data,
          from: { id: userId, first_name: 'Admin' },
          message: { message_id: updateSeq, date: Math.floor(Date.now() / 1000), chat: { id: chatId } },
        },
      }),
    );
    await drainTasks();
    return response;
  };

  const lastKeyboard = () => fake.edited.at(-1)?.replyMarkup?.inlineKeyboard.flat() ?? [];

  const webhook = (body: string, secret = 'webhook-secret', contentType = 'application/json') =>
    app.request(
      '/api/telegram/webhook',
      {
        method: 'POST',
        headers: { 'content-type': contentType, 'x-telegram-bot-api-secret-token': secret },
        body,
      },
      env,
    );

  it('registers commands, Mini App, and webhook automatically', async () => {
    await ensureTelegramRegistration(env.TELEGRAM!, fake);
    expect(fake.commands.map((item) => item.command)).toEqual([
      'start',
      'links',
      'airports',
      'route',
      'rules',
      'templates',
      'sources',
      'sync',
      'status',
      'settings',
      'help',
    ]);
    expect(fake.menuButton?.text).toBe('面板');
    expect(fake.menuButton?.webAppUrl).toBe('https://rules.example.com/admin/subscriptions');
    expect(fake.webhook).toEqual({
      url: 'https://rules.example.com/api/telegram/webhook',
      secretToken: 'webhook-secret',
      allowedUpdates: ['message', 'callback_query'],
    });
    await ensureTelegramRegistration(env.TELEGRAM!, fake);
  });

  it('rejects missing/wrong secrets, invalid content and malformed JSON', async () => {
    expect((await webhook('{}', '')).status).toBe(401);
    expect((await webhook('{}', 'wrong')).status).toBe(401);
    expect((await webhook('{}', 'webhook-secret', 'text/plain')).status).toBe(415);
    expect((await webhook('{')).status).toBe(400);
  });

  it('ignores expired and unknown updates without calling Telegram', async () => {
    const sent = fake.sent.length;
    const expired = await webhook(
      JSON.stringify({
        update_id: 4998,
        message: {
          message_id: 1,
          date: Math.floor(Date.now() / 1000) - 301,
          text: '/start',
          chat: { id: 1001 },
          from: { id: 1001, first_name: 'Viewer' },
        },
      }),
    );
    expect(await expired.json()).toMatchObject({ ok: true, ignored: 'expired' });
    expect((await webhook(JSON.stringify({ update_id: 4999 }))).status).toBe(200);
    await Promise.all(tasks.splice(0));
    expect(fake.sent).toHaveLength(sent);
  });

  it('accepts /start once, schedules background handling, and deduplicates update_id', async () => {
    const update = {
      update_id: 5001,
      message: {
        message_id: 1,
        date: Math.floor(Date.now() / 1000),
        text: '/start',
        chat: { id: 1001 },
        from: { id: 1001, first_name: 'Viewer' },
      },
    };
    expect((await webhook(JSON.stringify(update))).status).toBe(200);
    await Promise.all(tasks.splice(0));
    expect(fake.photos.at(-1)).toMatchObject({
      photo: 'https://rules.example.com/tgbot-hero.png',
    });
    expect(fake.photos.at(-1)?.caption).toContain('Private Rules Bot');
    const homeRows = fake.photos.at(-1)?.replyMarkup?.inlineKeyboard ?? [];
    expect(homeRows.map((row) => row.map((button) => button.text))).toEqual([
      ['🔗 发布中心', '✈️ 机场订阅'],
      ['🔄 同步信息', '🔍 搜索规则'],
      ['📱 打开面板'],
    ]);
    expect(fake.photos.at(-1)?.caption).toContain('所有规则');
    expect(fake.photos.at(-1)?.caption).toContain('启用规则');
    expect(fake.photos.at(-1)?.caption).toContain('GeoSite');
    const sent = fake.sent.length;
    const duplicate = await webhook(JSON.stringify(update));
    expect(await duplicate.json()).toMatchObject({ ok: true, duplicate: true });
    await Promise.all(tasks.splice(0));
    expect(fake.sent).toHaveLength(sent);
  });

  it('allows the configured user to open the sync menu', async () => {
    const callback = {
      update_id: 5002,
      callback_query: {
        id: 'callback-1',
        data: 'sync:m',
        from: { id: 1001, first_name: 'Admin' },
        message: { message_id: 2, date: Math.floor(Date.now() / 1000), chat: { id: 1001 } },
      },
    };
    await webhook(JSON.stringify(callback));
    await Promise.all(tasks.splice(0));
    expect(fake.answered.some((item) => item.callbackQueryId === 'callback-1')).toBe(true);
    expect(fake.edited.at(-1)?.text).toContain('同步信息');
    expect(fake.edited.at(-1)?.text).toContain('可直接在 Bot 中执行手动同步');
    expect(
      fake.edited
        .at(-1)
        ?.replyMarkup?.inlineKeyboard.flat()
        .map((button) => button.text),
    ).toContain('立即同步全部');
  });

  it('accepts fresh callback clicks from an old keyboard message', async () => {
    const editedBefore = fake.edited.length;
    const response = await webhook(
      JSON.stringify({
        update_id: 50020,
        callback_query: {
          id: 'callback-old-keyboard',
          data: 'cat:l:0',
          from: { id: 1001, first_name: 'Admin' },
          message: { message_id: 20, date: Math.floor(Date.now() / 1000) - 86_400, chat: { id: 1001 } },
        },
      }),
    );
    expect(await response.json()).not.toMatchObject({ ignored: 'expired' });
    await Promise.all(tasks.splice(0));
    expect(fake.edited).toHaveLength(editedBefore + 1);
    expect(fake.edited.at(-1)?.text).toContain('规则分类');
  });

  it('edits the photo home message caption instead of creating a new message', async () => {
    const sentBefore = fake.sent.length;
    const captionsBefore = fake.editedCaptions.length;
    await webhook(
      JSON.stringify({
        update_id: 500201,
        callback_query: {
          id: 'callback-photo-home',
          data: 'cat:l:0',
          from: { id: 1001, first_name: 'Admin' },
          message: {
            message_id: 1,
            date: Math.floor(Date.now() / 1000),
            caption: 'Private Rules Bot',
            photo: [{}],
            chat: { id: 1001 },
          },
        },
      }),
    );
    await Promise.all(tasks.splice(0));
    expect(fake.editedCaptions).toHaveLength(captionsBefore + 1);
    expect(fake.editedCaptions.at(-1)).toMatchObject({ messageId: 1, caption: expect.stringContaining('规则分类') });
    expect(fake.sent).toHaveLength(sentBefore);
  });

  it('deletes queued command and result messages after the retention period', async () => {
    const repository = new TelegramRepository(database);
    const timestamp = Date.now();
    await repository.enqueueMessageDeletion('1001', 9001, TELEGRAM_EPHEMERAL_TTL_SECONDS, timestamp);
    expect(await cleanupTelegramMessages(env, timestamp + (TELEGRAM_EPHEMERAL_TTL_SECONDS - 1) * 1000)).toEqual({
      deleted: 0,
      failed: 0,
    });
    const cleanup = await cleanupTelegramMessages(env, timestamp + TELEGRAM_EPHEMERAL_TTL_SECONDS * 1000);
    expect(cleanup.failed).toBe(0);
    expect(cleanup.deleted).toBeGreaterThanOrEqual(1);
    expect(fake.deleted).toContainEqual({ chatId: '1001', messageId: 9001 });
  });

  it('edits the existing message when returning home and reports manual sync completion', async () => {
    const editedBefore = fake.edited.length;
    await webhook(
      JSON.stringify({
        update_id: 50021,
        callback_query: {
          id: 'callback-home',
          data: 'home',
          from: { id: 1001, first_name: 'Admin' },
          message: { message_id: 21, date: Math.floor(Date.now() / 1000), chat: { id: 1001 } },
        },
      }),
    );
    await Promise.all(tasks.splice(0));
    expect(fake.edited).toHaveLength(editedBefore + 1);
    expect(fake.edited.at(-1)?.messageId).toBe(21);
    expect(fake.edited.at(-1)?.text).toContain('Private Rules Bot');

    await webhook(
      JSON.stringify({
        update_id: 50022,
        callback_query: {
          id: 'callback-sync-all',
          data: 'sync:a',
          from: { id: 1001, first_name: 'Admin' },
          message: { message_id: 22, date: Math.floor(Date.now() / 1000), chat: { id: 1001 } },
        },
      }),
    );
    await drainTasks();
    expect(fake.edited.at(-1)?.text).toContain('立即同步全部来源');
    const confirm = fake.edited
      .at(-1)
      ?.replyMarkup?.inlineKeyboard.flat()
      .find((button) => 'callbackData' in button && button.callbackData.startsWith('cf:sy:'));
    expect(confirm).toBeTruthy();
    await clickButton('callbackData' in confirm! ? confirm.callbackData : '');
    expect(fake.sent.some((item) => item.text.includes('同步任务已启动'))).toBe(true);
    expect(fake.sent.at(-1)?.text).toContain('同步完成');
    expect(fake.sent.at(-1)?.text).toContain('没有需要同步的来源');
  });

  it('uses Telegram copy buttons for subscription URLs', async () => {
    await webhook(
      JSON.stringify({
        update_id: 50023,
        callback_query: {
          id: 'callback-subscription',
          data: `sub:v:${categoryId}`,
          from: { id: 1001, first_name: 'Admin' },
          message: { message_id: 23, date: Math.floor(Date.now() / 1000), chat: { id: 1001 } },
        },
      }),
    );
    await Promise.all(tasks.splice(0));
    const buttons = fake.edited.at(-1)?.replyMarkup?.inlineKeyboard.flat() ?? [];
    expect(buttons.some((button) => 'copyText' in button && button.copyText.startsWith('https://'))).toBe(true);
    expect(buttons.some((button) => 'url' in button)).toBe(false);
  });

  it('handles every documented command with persistent search/cancel behavior', async () => {
    const cases = [
      ['/help', '仅限已绑定用户'],
      ['/status', '服务状态'],
      ['/categories', '规则分类'],
      ['/rules', '请输入域名'],
      ['/cancel', '已取消'],
      ['/subscriptions', '发布中心'],
      ['/sources', '上游来源'],
      ['/panel', '打开私有规则面板'],
    ] as const;
    let updateId = 5100;
    for (const [command, expected] of cases) {
      await webhook(
        JSON.stringify({
          update_id: updateId++,
          message: {
            message_id: updateId,
            date: Math.floor(Date.now() / 1000),
            text: command,
            chat: { id: 1001 },
            from: { id: 1001, first_name: 'Admin' },
          },
        }),
      );
      await Promise.all(tasks.splice(0));
      expect(fake.sent.at(-1)?.text).toContain(expected);
    }
    for (const command of ['/addsource', '/addrule']) {
      await webhook(
        JSON.stringify({
          update_id: updateId++,
          message: {
            message_id: updateId,
            date: Math.floor(Date.now() / 1000),
            text: command,
            chat: { id: 1001 },
            from: { id: 1001, first_name: 'Admin' },
          },
        }),
      );
      await Promise.all(tasks.splice(0));
      expect(fake.sent.at(-1)?.text).toContain('未知命令');
    }
  });

  it('rejects invalid callback data and always answers callback queries', async () => {
    await webhook(
      JSON.stringify({
        update_id: 5200,
        callback_query: {
          id: 'callback-invalid',
          data: '{"secret":"value"}',
          from: { id: 1001, first_name: 'Viewer' },
          message: { message_id: 22, date: Math.floor(Date.now() / 1000), chat: { id: 1001 } },
        },
      }),
    );
    await Promise.all(tasks.splice(0));
    expect(fake.answered.filter((item) => item.callbackQueryId === 'callback-invalid').length).toBeGreaterThan(0);
    expect(fake.answered.at(-1)).toMatchObject({ showAlert: true });
  });

  it('sends sanitized scheduled sync notifications through the injected client', async () => {
    env.TELEGRAM!.notificationChatId = '1002';
    await new TelegramRepository(database).saveNotificationPreferences('1002', { mode: 'immediate' });
    await notifyScheduledSync(
      env,
      [
        {
          sourceId: 'source',
          categoryId: 'category',
          name: 'Remote',
          ok: false,
          count: 0,
          error: 'HTTP 403',
          syncedAt: '2026-08-11T01:00:02.500Z',
        },
        {
          sourceId: 'source-ok',
          categoryId: 'category',
          name: 'GeoSite',
          ok: true,
          count: 12,
          syncedAt: '2026-08-11T01:00:02.500Z',
        },
      ],
      { startedAt: Date.parse('2026-08-11T01:00:00Z'), completedAt: Date.parse('2026-08-11T01:00:02.500Z') },
    );
    expect(fake.sent.at(-1)).toMatchObject({ chatId: '1002' });
    expect(fake.sent.at(-1)?.text).toContain('HTTP 403');
    expect(fake.sent.at(-1)?.text).toContain('累计耗时：2.5 秒');
    expect(fake.sent.at(-1)?.text).toContain('来源统计：2 个（✅ 1 / ❌ 1）');
    expect(fake.sent.at(-1)?.text).toContain('规则结果：12 条');
    env.TELEGRAM!.notificationChatId = '';
  });

  it('separates delivery mode from mute state and checks the live Bot service', async () => {
    const login = await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'password' }),
      },
      env,
    );
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    const saved = await app.request(
      '/api/telegram/notifications',
      {
        method: 'PUT',
        headers: { cookie, origin: 'https://rules.example.com', 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'digest', muted: true, digestTime: '09:00' }),
      },
      env,
    );
    expect(await saved.json()).toMatchObject({ preferences: { mode: 'digest', muted: true } });
    await new TelegramRepository(database).saveNotificationPreferences('1001', { mode: 'immediate', muted: true });
    await notifyScheduledSync(env, [
      {
        sourceId: 'silent',
        categoryId: 'category',
        name: 'Silent source',
        ok: true,
        count: 3,
        syncedAt: new Date().toISOString(),
      },
    ]);
    expect(fake.sent.filter((item) => item.chatId === '1001').at(-1)).toMatchObject({
      chatId: '1001',
      disableNotification: true,
    });
    const checked = await app.request('/api/service-status', { headers: { cookie } }, env);
    expect(await checked.json()).toMatchObject({
      services: { telegram: { status: 'online', username: 'private_rules_bot' } },
    });
    expect(fake.getMeCalls).toBeGreaterThan(0);
  });

  it('flushes a queued daily digest even when no source is due in that scheduler run', async () => {
    const repository = new TelegramRepository(database);
    await repository.saveNotificationPreferences('1003', { mode: 'digest', digestTime: '00:00' });
    await repository.enqueueNotification('1003', '✅ Remote：12 条', false);
    await notifyScheduledSync(env, []);
    expect(fake.sent.at(-1)).toMatchObject({ chatId: '1003' });
    expect(fake.sent.at(-1)?.text).toContain('同步摘要');
    expect(await repository.pendingNotifications('1003')).toHaveLength(0);
  });

  it('rejects every other user and rejects group chats', async () => {
    for (const [updateId, userId, chatId] of [
      [5003, 9999, 9999],
      [5004, 1001, -100123],
    ]) {
      await webhook(
        JSON.stringify({
          update_id: updateId,
          message: {
            message_id: updateId,
            date: Math.floor(Date.now() / 1000),
            text: '/help',
            chat: { id: chatId },
            from: { id: userId, first_name: 'Nope' },
          },
        }),
      );
      await Promise.all(tasks.splice(0));
      expect(fake.sent.at(-1)?.text).toContain(`Telegram User ID：<code>${userId}</code>`);
      if (userId !== 1001) expect(fake.sent.at(-1)?.text).not.toContain('1001');
    }
  });

  it('validates initData, creates/revokes a private session, and rejects replay', async () => {
    const valid = initData(botToken, 1001, Math.floor(Date.now() / 1000));
    const login = await app.request(
      '/api/telegram/session',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ initData: valid }),
      },
      env,
    );
    expect(login.status).toBe(201);
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookie).toContain('private_rules_telegram_session=');
    const me = await app.request('/api/telegram/session/me', { headers: { cookie } }, env);
    expect(await me.json()).toMatchObject({ telegramUserId: '1001' });
    expect(
      (
        await app.request(
          '/api/sync',
          {
            method: 'POST',
            headers: { cookie, origin: 'https://rules.example.com', 'content-type': 'application/json' },
          },
          env,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          '/api/telegram/session/logout',
          {
            method: 'POST',
            headers: { cookie, origin: 'https://rules.example.com', 'content-type': 'application/json' },
          },
          env,
        )
      ).status,
    ).toBe(200);
    expect((await app.request('/api/telegram/session/me', { headers: { cookie } }, env)).status).toBe(401);
    expect(
      (
        await app.request(
          '/api/telegram/session',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ initData: valid }),
          },
          env,
        )
      ).status,
    ).toBe(401);
  });

  it('rejects bad signatures, expired auth_date, and missing users', async () => {
    const valid = initData(botToken, 1001, Math.floor(Date.now() / 1000), '-bad');
    const invalid = new URLSearchParams(valid);
    invalid.set('hash', '0'.repeat(64));
    for (const value of [
      invalid.toString(),
      initData(botToken, 1001, Math.floor(Date.now() / 1000) - 1000, '-expired'),
      new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), hash: '0'.repeat(64) }).toString(),
    ]) {
      const response = await app.request(
        '/api/telegram/session',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ initData: value }),
        },
        env,
      );
      expect(response.status).toBe(401);
    }
  });

  it('slides Mini App session expiration only below half TTL, caps at 7 days, and never resurrects expired or revoked sessions', async () => {
    const repository = new TelegramRepository(database);
    const readSessionRow = async (sessionId: string) =>
      database
        .prepare('SELECT id, created_at, expires_at, last_used_at, revoked_at FROM telegram_sessions WHERE id = ?')
        .bind(sessionId)
        .first<{
          id: string;
          created_at: string;
          expires_at: string;
          last_used_at: string | null;
          revoked_at: string | null;
        }>();
    const parseMaxAge = (setCookieHeader: string | null) => {
      const match = setCookieHeader?.match(/(?:^|;\s*)Max-Age=(\d+)/i);
      return match ? Number(match[1]) : null;
    };

    const login = await app.request(
      '/api/telegram/session',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ initData: initData(botToken, 1001, Math.floor(Date.now() / 1000), '-slide-1') }),
      },
      env,
    );
    expect(login.status).toBe(201);
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookie).toContain('private_rules_telegram_session=');

    const latestRow = await database
      .prepare(
        'SELECT id, created_at, expires_at, last_used_at FROM telegram_sessions ORDER BY created_at DESC LIMIT 1',
      )
      .first<{ id: string; created_at: string; expires_at: string; last_used_at: string | null }>();
    expect(latestRow).not.toBeNull();
    const sessionId = latestRow!.id;

    // 1. Remaining > half TTL: no DB write and no Set-Cookie.
    const freshMe = await app.request('/api/telegram/session/me', { headers: { cookie } }, env);
    expect(freshMe.status).toBe(200);
    expect(freshMe.headers.get('set-cookie')).toBeNull();
    const afterFresh = await readSessionRow(sessionId);
    expect(afterFresh?.expires_at).toBe(latestRow!.expires_at);
    expect(afterFresh?.last_used_at).toBeNull();

    // 2. Remaining < half TTL: expires_at extends by sessionTtlSeconds and response carries refreshed Set-Cookie.
    const lowExpiresAt = new Date(Date.now() + 600 * 1000).toISOString();
    await database
      .prepare('UPDATE telegram_sessions SET expires_at = ? WHERE id = ?')
      .bind(lowExpiresAt, sessionId)
      .run();
    const beforeExtendMs = Date.now();
    const extendedMe = await app.request('/api/telegram/session/me', { headers: { cookie } }, env);
    expect(extendedMe.status).toBe(200);
    const extendedSetCookie = extendedMe.headers.get('set-cookie');
    expect(extendedSetCookie).toContain(cookie);
    expect(extendedSetCookie).toContain('HttpOnly');
    expect(extendedSetCookie).toContain('Secure');
    expect(extendedSetCookie).toContain('SameSite=Lax');
    expect(extendedSetCookie).toContain('Path=/');
    const extendedMaxAge = parseMaxAge(extendedSetCookie);
    expect(extendedMaxAge).not.toBeNull();
    expect(extendedMaxAge!).toBeGreaterThanOrEqual(1795);
    expect(extendedMaxAge!).toBeLessThanOrEqual(1800);

    const afterExtend = await readSessionRow(sessionId);
    expect(afterExtend?.last_used_at).not.toBeNull();
    expect(Date.parse(afterExtend!.expires_at)).toBeGreaterThanOrEqual(beforeExtendMs + 1795 * 1000);
    expect(Date.parse(afterExtend!.expires_at)).toBeLessThanOrEqual(Date.now() + 1805 * 1000);
    expect(await extendedMe.json()).toMatchObject({ telegramUserId: '1001', expiresAt: afterExtend!.expires_at });

    // Also verify requireAuth routes propagate the sliding Set-Cookie when remaining < half TTL.
    await database
      .prepare('UPDATE telegram_sessions SET expires_at = ? WHERE id = ?')
      .bind(new Date(Date.now() + 500 * 1000).toISOString(), sessionId)
      .run();
    const authedRoute = await app.request('/api/rulesets', { headers: { cookie } }, env);
    expect(authedRoute.status).toBe(200);
    expect(authedRoute.headers.get('set-cookie')).toContain(cookie);

    // 3. Near 7-day absolute cap: extends only up to created_at + sessionMaxLifetimeSeconds, and Max-Age reflects actual remaining seconds.
    const nearCapCreatedAt = new Date(Date.now() - (604800 - 300) * 1000).toISOString();
    const expectedCapIso = new Date(Date.parse(nearCapCreatedAt) + 604800 * 1000).toISOString();
    const nearCapExpiresAt = new Date(Date.now() + 120 * 1000).toISOString();
    await database
      .prepare('UPDATE telegram_sessions SET created_at = ?, expires_at = ? WHERE id = ?')
      .bind(nearCapCreatedAt, nearCapExpiresAt, sessionId)
      .run();

    const cappedMe = await app.request('/api/telegram/session/me', { headers: { cookie } }, env);
    expect(cappedMe.status).toBe(200);
    const cappedSetCookie = cappedMe.headers.get('set-cookie');
    expect(cappedSetCookie).toContain(cookie);
    const cappedMaxAge = parseMaxAge(cappedSetCookie);
    expect(cappedMaxAge).not.toBeNull();
    expect(cappedMaxAge!).toBeGreaterThanOrEqual(290);
    expect(cappedMaxAge!).toBeLessThanOrEqual(300);
    const afterCap = await readSessionRow(sessionId);
    expect(afterCap?.expires_at).toBe(expectedCapIso);

    // Already at 7-day cap: subsequent requests do not re-issue Set-Cookie or extend past the cap.
    const alreadyCappedMe = await app.request('/api/telegram/session/me', { headers: { cookie } }, env);
    expect(alreadyCappedMe.status).toBe(200);
    expect(alreadyCappedMe.headers.get('set-cookie')).toBeNull();
    expect((await readSessionRow(sessionId))?.expires_at).toBe(expectedCapIso);

    // 4. Expired session: returns 401, no Set-Cookie, and is never resurrected even via extendSession directly.
    const pastExpiresAt = new Date(Date.now() - 60 * 1000).toISOString();
    await database
      .prepare('UPDATE telegram_sessions SET expires_at = ? WHERE id = ?')
      .bind(pastExpiresAt, sessionId)
      .run();
    const expiredMe = await app.request('/api/telegram/session/me', { headers: { cookie } }, env);
    expect(expiredMe.status).toBe(401);
    expect(expiredMe.headers.get('set-cookie')).toBeNull();
    expect(await repository.extendSession(sessionId, 1800, 604800)).toBeNull();
    expect((await readSessionRow(sessionId))?.expires_at).toBe(pastExpiresAt);

    // 5. Revoked session: returns 401 and does not renew even when remaining < half TTL.
    const login2 = await app.request(
      '/api/telegram/session',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ initData: initData(botToken, 1001, Math.floor(Date.now() / 1000), '-slide-2') }),
      },
      env,
    );
    expect(login2.status).toBe(201);
    const cookie2 = login2.headers.get('set-cookie')?.split(';')[0] ?? '';
    const session2Row = await database
      .prepare('SELECT id FROM telegram_sessions WHERE id <> ? ORDER BY created_at DESC LIMIT 1')
      .bind(sessionId)
      .first<{ id: string }>();
    const session2Id = session2Row!.id;
    const revocableExpiresAt = new Date(Date.now() + 600 * 1000).toISOString();
    await database
      .prepare('UPDATE telegram_sessions SET expires_at = ? WHERE id = ?')
      .bind(revocableExpiresAt, session2Id)
      .run();

    const logout2 = await app.request(
      '/api/telegram/session/logout',
      {
        method: 'POST',
        headers: { cookie: cookie2, origin: 'https://rules.example.com', 'content-type': 'application/json' },
      },
      env,
    );
    expect(logout2.status).toBe(200);

    const revokedMe = await app.request('/api/telegram/session/me', { headers: { cookie: cookie2 } }, env);
    expect(revokedMe.status).toBe(401);
    expect(revokedMe.headers.get('set-cookie')).toBeNull();
    expect(await repository.extendSession(session2Id, 1800, 604800)).toBeNull();
    const afterRevoke = await readSessionRow(session2Id);
    expect(afterRevoke?.revoked_at).not.toBeNull();
    expect(afterRevoke?.expires_at).toBe(revocableExpiresAt);
  });

  it('shows the publish center in private chat and sends token links only behind copy/QR actions', async () => {
    await sendCommand('/links');
    const text = fake.sent.at(-1)?.text ?? '';
    expect(text).toContain('发布中心');
    expect(text).toContain('规则集 · AI');
    expect(text).toContain('完整配置 · Bot 模板');
    // B4-W3b: every entry carries the aggregate last-pull line; nothing was pulled yet here.
    expect(text).toContain('还没拉取过');
    expect(text).not.toContain('https://');
    expect(text).not.toContain('airport.example.test');
    const buttons = fake.sent.at(-1)?.replyMarkup?.inlineKeyboard.flat() ?? [];
    const copy = buttons.find(
      (button) => 'callbackData' in button && button.callbackData === `ln:c:c:${publicationId}:mihomo`,
    );
    expect(copy).toBeTruthy();
    expect(
      buttons.some((button) => 'callbackData' in button && button.callbackData === `ln:q:c:${publicationId}:mihomo`),
    ).toBe(true);

    await clickButton(`ln:c:c:${publicationId}:mihomo`);
    const copied = fake.sent.at(-1)?.text ?? '';
    expect(copied).toContain('<pre><code>https://rules.example.com/t/rule-token/');
    expect(copied).not.toContain('airport.example.test');
    expect(copied).not.toContain('AIRPORT_SECRET');

    const uploadsBefore = fake.photoUploads.length;
    await clickButton(`ln:q:c:${publicationId}:mihomo`);
    expect(fake.photoUploads).toHaveLength(uploadsBefore + 1);
    const png = fake.photoUploads.at(-1)!.photo;
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(fake.photoUploads.at(-1)?.caption).not.toContain('airport.example.test');
  });

  it('refuses /links in groups with a plain "请私聊使用" and never leaks a URL', async () => {
    await sendCommand('/links', -100123, 1001);
    const text = fake.sent.at(-1)?.text ?? '';
    expect(text).toContain('请私聊使用');
    expect(text).not.toContain('https://');
    expect(text).not.toContain('rule-token');
    expect(fake.sent.at(-1)?.replyMarkup).toBeUndefined();
  });

  it('rejects unbound users for the private-only publish center', async () => {
    await sendCommand('/links', 9999, 9999);
    const text = fake.sent.at(-1)?.text ?? '';
    expect(text).toContain('Telegram User ID：<code>9999</code>');
    expect(text).not.toContain('https://');
  });

  it('lists airport subscriptions with node counts, traffic, expiry, and requires a one-shot confirmation before syncing', async () => {
    const GB = 1024 ** 3;
    const observedAt = new Date().toISOString();
    await createRepositories(env.DB).subscriptionUsage.record({
      publicationId,
      slotId,
      uploadBytes: 10 * GB,
      downloadBytes: 30 * GB,
      totalBytes: 100 * GB,
      expireAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
      periodKey: `test:${observedAt}`,
      observedAt,
    });

    await sendCommand('/airports');
    const text = fake.sent.at(-1)?.text ?? '';
    expect(text).toContain('机场订阅');
    expect(text).toContain('节点：12');
    expect(text).toContain('流量：40%（40 GB / 100 GB）');
    expect(text).toContain('到期：');
    expect(text).toContain('剩 3 天');
    expect(text).toContain('正常');
    expect(text).not.toContain('AIRPORT_SECRET');
    expect(text).not.toContain('airport.example.test');
    expect(
      fake.sent
        .at(-1)
        ?.replyMarkup?.inlineKeyboard.flat()
        .map((button) => button.text),
    ).toContain('立即同步');

    await clickButton(`ap:s:${publicationId}:${slotId}`);
    expect(fake.edited.at(-1)?.text).toContain('立即同步这条机场订阅');
    const confirm = fake.edited
      .at(-1)
      ?.replyMarkup?.inlineKeyboard.flat()
      .find((button) => 'callbackData' in button && button.callbackData.startsWith('cf:ap:'));
    expect(confirm).toBeTruthy();

    await clickButton('cf:ap:forged-nonce');
    expect(fake.answered.at(-1)).toMatchObject({ showAlert: true });

    const repository = new TelegramRepository(database);
    const nonce = await repository.createConfirmation({
      telegramUserId: '1001',
      chatId: '1001',
      action: 'sync-airport',
      targetId: `${publicationId}:${slotId}`,
    });
    await database
      .prepare('UPDATE telegram_confirmations SET expires_at = ? WHERE nonce = ?')
      .bind(new Date(Date.now() - 1000).toISOString(), nonce)
      .run();
    expect(await repository.consumeConfirmation(nonce, '1001', '1001', 'sync-airport')).toBeNull();
    const replayNonce = await repository.createConfirmation({
      telegramUserId: '1001',
      chatId: '1001',
      action: 'sync-airport',
      targetId: `${publicationId}:${slotId}`,
    });
    expect(await repository.consumeConfirmation(replayNonce, '1001', '1001', 'sync-airport')).toBe(
      `${publicationId}:${slotId}`,
    );
    expect(await repository.consumeConfirmation(replayNonce, '1001', '1001', 'sync-airport')).toBeNull();
    expect(await repository.consumeConfirmation(replayNonce, '9999', '1001', 'sync-airport')).toBeNull();
  });

  it('switches the three-state ruleset access only after confirmation and writes an audit log', async () => {
    await clickButton(`ra:c:${categoryId}`);
    expect(fake.edited.at(-1)?.text).toContain('切换访问状态');
    await clickButton(`ra:s:${categoryId}:public`);
    const confirmationText = fake.edited.at(-1)?.text ?? '';
    expect(confirmationText).toContain('确认切换访问状态');
    expect(confirmationText).toContain('公开');
    const confirm = lastKeyboard().find(
      (button) => 'callbackData' in button && button.callbackData.startsWith('cf:ra:'),
    );
    expect(confirm).toBeTruthy();
    const nonce = 'callbackData' in confirm! ? confirm.callbackData.split(':').at(-1)! : '';

    await clickButton(`cf:ra:${nonce}`);
    expect(fake.edited.at(-1)?.text).toContain('访问状态：<b>公开</b>');
    const row = await database
      .prepare('SELECT public_links_enabled, token_links_enabled FROM categories WHERE id = ?')
      .bind(categoryId)
      .first<{ public_links_enabled: number; token_links_enabled: number }>();
    expect(row).toEqual({ public_links_enabled: 1, token_links_enabled: 0 });
    const logs = await new TelegramRepository(database).listAuditLogs(20);
    expect(
      logs.some((log) => log.action === 'ruleset-access' && log.result === 'success' && log.target_id === categoryId),
    ).toBe(true);

    const answeredBefore = fake.answered.length;
    await clickButton(`cf:ra:${nonce}`);
    expect(fake.answered.length).toBeGreaterThan(answeredBefore);
    expect(fake.answered.at(-1)).toMatchObject({ showAlert: true, text: expect.stringContaining('已过期') });
    const afterReplay = await database
      .prepare('SELECT public_links_enabled, token_links_enabled FROM categories WHERE id = ?')
      .bind(categoryId)
      .first<{ public_links_enabled: number; token_links_enabled: number }>();
    expect(afterReplay).toEqual({ public_links_enabled: 1, token_links_enabled: 0 });

    // Restore the default private flags for the remaining tests.
    await clickButton(`ra:s:${categoryId}:private`);
    const privateConfirm = lastKeyboard().find(
      (button) => 'callbackData' in button && button.callbackData.startsWith('cf:ra:'),
    );
    await clickButton('callbackData' in privateConfirm! ? privateConfirm.callbackData : '');
  });

  it('answers /route from the bound default template and flags data-dependent rules', async () => {
    const template = await createRepositories(env.DB).templates.findById(templateId);
    await database
      .prepare('UPDATE templates SET base_body = ?, updated_at = ? WHERE id = ?')
      .bind(JSON.stringify({ ...template!.baseBody, legacyGeodata: true }), new Date().toISOString(), templateId)
      .run();
    await new TelegramRepository(database).saveUserPreferences('1001', { defaultTemplateId: templateId });
    await sendCommand('/route netflix.com');
    const text = fake.sent.at(-1)?.text ?? '';
    expect(text).toContain('路由结论');
    expect(text).toContain('Bot 模板');
    expect(text).toContain('→');
    expect(text).toContain('需在客户端确认');
    expect(text).toMatch(/GEOSITE|GeoSite/);
    expect(text).not.toContain('airport.example.test');
    expect(
      fake.sent
        .at(-1)
        ?.replyMarkup?.inlineKeyboard.flat()
        .map((button) => button.text),
    ).toContain('在面板中查看详情');
  });

  it('lists template tiers and sends only an output summary on 试算', async () => {
    await sendCommand('/templates');
    const text = fake.sent.at(-1)?.text ?? '';
    expect(text).toContain('配置模板');
    expect(text).toContain('档位：简易');
    expect(text).toContain('输出客户端：mihomo');
    await clickButton(`tpl:x:${templateId}`);
    const summary = fake.sent.at(-1)?.text ?? '';
    expect(summary).toContain('试算');
    expect(summary).toContain('规则：');
    expect(summary).not.toContain('airport.example.test');
    expect(summary).not.toContain('rule-token');
    expect(summary).not.toContain('proxies:');
  });

  it('saves notification, digest, mute, default app and default template from /settings', async () => {
    await sendCommand('/settings');
    const text = fake.sent.at(-1)?.text ?? '';
    expect(text).toContain('通知方式');
    expect(text).toContain('默认应用');
    expect(text).toContain('默认模板');
    await clickButton('st:a:0');
    expect(fake.edited.at(-1)?.text).toContain('选择默认应用');
    await clickButton('st:sa:clash-verge-rev');
    expect(fake.edited.at(-1)?.text).toContain('Clash Verge Rev');
    await sendCommand('/links');
    expect(fake.sent.at(-1)?.text).toContain('应用：<b>Clash Verge Rev</b>');
    await clickButton('st:tp:0');
    expect(fake.edited.at(-1)?.text).toContain('选择默认模板');
    await clickButton(`st:st:${templateId}`);
    expect(fake.edited.at(-1)?.text).toContain('Bot 模板');
    await clickButton('st:d');
    expect(fake.edited.at(-1)?.text).toContain('09:00');
    await sendCommand('21:30');
    expect(fake.sent.at(-1)?.text).toContain('21:30');
    const repository = new TelegramRepository(database);
    const before = (await repository.getNotificationPreferences('1001')).muted;
    await clickButton('st:u');
    expect((await repository.getNotificationPreferences('1001')).muted).toBe(!before);
  });

  it('toggles the airport traffic, expiry, and sync switches from /settings', async () => {
    const repository = new TelegramRepository(database);
    await sendCommand('/settings');
    const text = fake.sent.at(-1)?.text ?? '';
    expect(text).toContain('机场流量提醒（80% / 95%）：开');
    expect(text).toContain('机场到期提醒（7 天 / 1 天）：开');
    expect(text).toContain('机场同步异常提醒：开');

    await clickButton('st:tf');
    expect(fake.edited.at(-1)?.text).toContain('机场流量提醒（80% / 95%）：关');
    expect((await repository.getNotificationPreferences('1001')).subscriptionTraffic).toBe(false);

    await clickButton('st:te');
    expect((await repository.getNotificationPreferences('1001')).subscriptionExpiry).toBe(false);

    await clickButton('st:ty');
    expect((await repository.getNotificationPreferences('1001')).subscriptionSync).toBe(false);

    await repository.saveNotificationPreferences('1001', {
      subscriptionTraffic: true,
      subscriptionExpiry: true,
      subscriptionSync: true,
    });
    const restored = await repository.getNotificationPreferences('1001');
    expect(restored.subscriptionTraffic).toBe(true);
    expect(restored.subscriptionExpiry).toBe(true);
    expect(restored.subscriptionSync).toBe(true);
  });

  it('honours the airport alert switches and digest mode instead of always sending immediately', async () => {
    const repository = new TelegramRepository(database);
    await repository.saveNotificationPreferences('1005', {
      mode: 'immediate',
      subscriptionTraffic: false,
      subscriptionExpiry: true,
      subscriptionSync: true,
    });
    env.TELEGRAM!.notificationChatId = '1005';
    const before = fake.sent.length;
    await dispatchSubscriptionAlerts(env, {
      publicationId,
      slotId,
      label: '主机场',
      usage: {
        uploadBytes: 1,
        downloadBytes: 85,
        totalBytes: 100,
        expireAt: new Date(Date.now() + 6 * 24 * 60 * 60 * 1000).toISOString(),
      },
      alerts: ['traffic80', 'expire7'],
      observedAt: new Date().toISOString(),
    });
    const sent = fake.sent.slice(before).filter((item) => item.chatId === '1005');
    expect(sent).toHaveLength(1);
    expect(sent[0].text).not.toContain('流量已用');
    expect(sent[0].text).toContain('到期');

    // Off means nothing is delivered at all
    await repository.saveNotificationPreferences('1003', { mode: 'off' });
    env.TELEGRAM!.notificationChatId = '1003';
    const beforeOff = fake.sent.length;
    await dispatchSubscriptionAlerts(env, {
      publicationId,
      slotId,
      label: '主机场',
      usage: null,
      alerts: ['sync_failed'],
      reason: 'HTTP 502',
      observedAt: new Date().toISOString(),
    });
    expect(fake.sent.slice(beforeOff).filter((item) => item.chatId === '1003')).toHaveLength(0);

    // Digest mode queues a v2 airport event that the daily digest renders
    await repository.saveNotificationPreferences('1004', { mode: 'digest', digestTime: '00:00' });
    env.TELEGRAM!.notificationChatId = '1004';
    await dispatchSubscriptionAlerts(env, {
      publicationId,
      slotId,
      label: '主机场',
      usage: { uploadBytes: 0, downloadBytes: 82, totalBytes: 100, expireAt: null },
      alerts: ['traffic80'],
      observedAt: new Date().toISOString(),
    });
    expect(await repository.pendingNotifications('1004')).toHaveLength(1);
    await notifyScheduledSync(env, []);
    const digestText = fake.sent.filter((item) => item.chatId === '1004').at(-1)?.text ?? '';
    expect(digestText).toContain('通知摘要');
    expect(digestText).toContain('机场订阅');
    expect(digestText).toContain('流量已用 82%');
    expect(await repository.pendingNotifications('1004')).toHaveLength(0);
    env.TELEGRAM!.notificationChatId = '1001';
  });

  it('keeps old aliases but points to the new command names', async () => {
    await sendCommand('/categories');
    expect(fake.sent.at(-1)?.text).toContain('分类已并入 /rules');
    await sendCommand('/subscriptions');
    expect(fake.sent.at(-1)?.text).toContain('订阅中心已改名为 /links');
    await sendCommand('/panel');
    expect(fake.sent.at(-1)?.text).toContain('打开私有规则面板');
  });

  it('renders the menu while a slow answerCallbackQuery is still pending', async () => {
    const waitFor = async (predicate: () => boolean, timeoutMs = 3000) => {
      const started = Date.now();
      while (!predicate()) {
        if (Date.now() - started > timeoutMs) throw new Error('等待超时');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    const editedBefore = fake.edited.length;
    // The ack path must be reached, so the per-minute callback budget is raised for this
    // tap (earlier cases in this file already spent part of the default 30/min window).
    const limit = env.TELEGRAM!.rateLimitPerMinute;
    env.TELEGRAM!.rateLimitPerMinute = 1000;
    fake.holdAnswers();
    try {
      const response = await webhook(
        JSON.stringify({
          update_id: updateSeq++,
          callback_query: {
            id: 'callback-slow-ack',
            data: 'home',
            from: { id: 1001, first_name: 'Admin' },
            message: { message_id: 6501, date: Math.floor(Date.now() / 1000), chat: { id: 1001 } },
          },
        }),
      );
      expect(response.status).toBe(200);
      // The webhook returns before the scheduled handler finishes, so wait for the menu:
      // it must render even though the ack promise is still open.
      await waitFor(() => fake.edited.length > editedBefore);
      expect(fake.answersInFlight).toBe(1);
      expect(fake.answered.at(-1)).toMatchObject({ callbackQueryId: 'callback-slow-ack' });
      expect(fake.edited.at(-1)?.text).toContain('Private Rules Bot');
    } finally {
      fake.releaseAnswers();
      env.TELEGRAM!.rateLimitPerMinute = limit;
    }
    // Releasing the ack lets the handler settle: nothing is left running in the background.
    await drainTasks();
    expect(fake.answersInFlight).toBe(0);
  });

  it('answers unauthorized callbacks with a single alert and runs no business operation', async () => {
    const editedBefore = fake.edited.length;
    const answeredBefore = fake.answered.length;
    const sentBefore = fake.sent.length;
    await clickButton('home', 1001, 4242);
    expect(fake.answered.length - answeredBefore).toBe(1);
    expect(fake.answered.at(-1)).toMatchObject({ showAlert: true, text: '你没有使用此 Bot 的权限。' });
    expect(fake.edited).toHaveLength(editedBefore);
    expect(fake.sent).toHaveLength(sentBefore);
  });

  it('answers a throttled callback exactly once and renders no menu', async () => {
    const limit = env.TELEGRAM!.rateLimitPerMinute;
    await clickButton('home'); // consume one slot of the current window
    const editedBefore = fake.edited.length;
    const answeredBefore = fake.answered.length;
    env.TELEGRAM!.rateLimitPerMinute = 1;
    try {
      await clickButton('home');
    } finally {
      env.TELEGRAM!.rateLimitPerMinute = limit;
    }
    // Exactly one answer: the alert is the only ack, never an empty ack plus an alert.
    expect(fake.answered.length - answeredBefore).toBe(1);
    expect(fake.answered.at(-1)).toMatchObject({ showAlert: true, text: '操作过于频繁' });
    expect(fake.edited).toHaveLength(editedBefore);
  });
});
