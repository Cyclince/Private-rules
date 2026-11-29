import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackgroundTaskPort } from '../../src/application/ports/background-task';
import type { DatabasePort, DatabaseStatement } from '../../src/application/ports/database';
import { cleanupPullStats, getPullStatsSummary } from '../../src/application/stats/pull-stats';
import { TelegramRepository } from '../../src/application/telegram/repository';
import { createRepositories } from '../../src/data/repositories';
import { pullDayKey } from '../../src/shared/stats/pull-age';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { addRule, createCategory, getBackupData } from '../../src/lib/db';
import { createApp } from '../../src/server/app';
import type { Env, SubscriptionCacheStore } from '../../src/types';
import { FakeTelegramClient } from '../helpers/fake-telegram-client';

class InMemoryCacheStore implements SubscriptionCacheStore {
  readonly entries = new Map<string, { status: number; headers: Array<[string, string]>; body: string }>();
  private keyOf(request: Request | string): string {
    return typeof request === 'string' ? request : request.url;
  }
  async match(request: Request | string): Promise<Response | undefined> {
    const hit = this.entries.get(this.keyOf(request));
    if (!hit) return undefined;
    return new Response(hit.body, { status: hit.status, headers: new Headers(hit.headers) });
  }
  async put(request: Request | string, response: Response): Promise<void> {
    const body = await response.text();
    const headers: Array<[string, string]> = [];
    response.headers.forEach((value, key) => headers.push([key, value]));
    this.entries.set(this.keyOf(request), { status: response.status, headers, body });
  }
  async delete(request: Request | string): Promise<boolean> {
    return this.entries.delete(this.keyOf(request));
  }
}

/** Collects `waitUntil`-style tasks so tests can await the background counter writes. */
class CollectingBackgroundTasks implements BackgroundTaskPort {
  private tasks: Array<Promise<unknown>> = [];
  schedule(task: Promise<unknown>) {
    this.tasks.push(task);
  }
  async settle() {
    const pending = this.tasks;
    this.tasks = [];
    await Promise.allSettled(pending);
  }
}

/** Fails every pull-counter statement; delivery must still work. */
class PullFailingDatabase implements DatabasePort {
  constructor(private readonly inner: DatabasePort) {}
  prepare(sql: string): DatabaseStatement {
    if (/pull_stats|pull_client_kinds/i.test(sql)) {
      throw new Error('pull counters unavailable');
    }
    return this.inner.prepare(sql);
  }
  batch<T = unknown>(statements: DatabaseStatement[]) {
    return this.inner.batch<T>(statements);
  }
  ping() {
    return this.inner.ping();
  }
}

const BOT_TOKEN = '999888:test-bot-token';
const ORIGIN = 'https://rules.example.com';

function buildTelegramInitData(botToken: string, userId: number, authDate: number): string {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: `query-w3b-${userId}-${authDate}`,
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

describe('B4-W3b subscription pull counters', () => {
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let cache: InMemoryCacheStore;
  let background: CollectingBackgroundTasks;
  let env: Env;
  let cookie = '';
  let publicRuleset = { id: '', slug: '' };
  let privateRuleset = { id: '', slug: '' };
  let templateId = '';
  let tokenPublicationId = '';
  let publicPublicationId = '';
  const app = createApp();

  const adminRequest = (path: string, init: RequestInit = {}, overrideEnv: Env = env) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const needsCsrf = !['GET', 'HEAD', 'OPTIONS'].includes(method);
    return app.request(
      path,
      {
        ...init,
        headers: {
          ...(needsCsrf ? { origin: ORIGIN, 'content-type': 'application/json' } : {}),
          cookie,
          ...(init.headers ?? {}),
        },
      },
      overrideEnv,
    );
  };

  const pull = async (
    path: string,
    userAgent: string,
    headers: Record<string, string> = {},
    overrideEnv: Env = env,
  ): Promise<Response> => {
    const response = await app.request(path, { headers: { 'user-agent': userAgent, ...headers } }, overrideEnv);
    if (overrideEnv.BACKGROUND_TASKS === background) await background.settle();
    return response;
  };

  const summary = () => getPullStatsSummary(env, { days: 7, nowMs: Date.now() });

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-w3b-'));
    database = new SqliteDatabaseAdapter(join(directory, 'pull-stats.db'));
    await migrateSqliteDatabase(database);
    cache = new InMemoryCacheStore();
    background = new CollectingBackgroundTasks();
    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html></html>') },
      ADMIN_PASSWORD: 'admin-password',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'pull-secret-token',
      BASE_URL: ORIGIN,
      RUNTIME: 'cloudflare',
      SUBSCRIPTION_CACHE: cache,
      BACKGROUND_TASKS: background,
    };

    const publicCreated = await createCategory(env, {
      name: 'stats-public',
      tokenLinksEnabled: false,
      publicLinksEnabled: true,
    });
    publicRuleset = publicCreated.categories.find((item) => item.name === 'stats-public')!;
    await addRule(env, publicRuleset.id, { value: 'public.example.com', type: 'DOMAIN-SUFFIX' });

    const privateCreated = await createCategory(env, {
      name: 'stats-private',
      tokenLinksEnabled: true,
      publicLinksEnabled: false,
    });
    privateRuleset = privateCreated.categories.find((item) => item.name === 'stats-private')!;
    await addRule(env, privateRuleset.id, { value: 'private.example.com', type: 'DOMAIN-SUFFIX' });

    const login = await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ password: 'admin-password' }),
      },
      env,
    );
    expect(login.status).toBe(200);
    cookie = login.headers.get('set-cookie')!.split(';')[0];

    const quickCreate = await adminRequest('/api/templates/quick-create', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Pull Stats Template',
        complexity: 'simple',
        clients: ['mihomo'],
        clientDisplayNames: ['Clash Verge Rev'],
        clientLabels: { mihomo: 'Clash Verge Rev' },
        groupMode: 'auto',
      }),
    });
    expect(quickCreate.status).toBe(201);
    const quickCreated = (await quickCreate.json()) as {
      template: { id: string };
      publications: Array<{ id: string }>;
    };
    templateId = quickCreated.template.id;
    tokenPublicationId = quickCreated.publications[0].id;

    const publicPublication = await adminRequest('/api/publications', {
      method: 'POST',
      body: JSON.stringify({
        slug: 'pull-public-config',
        templateId,
        clients: ['mihomo'],
        access: 'public',
      }),
    });
    expect(publicPublication.status).toBe(201);
    publicPublicationId = ((await publicPublication.json()) as { publication: { id: string } }).publication.id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('counts successful pulls on every delivery path, including 304, and skips 404/403', async () => {
    const firstPublicRuleset = await pull(`/rules/${publicRuleset.slug}.list`, 'clash-verge/v2.5.1');
    const publicRulesetBody = await firstPublicRuleset.text();
    expect(publicRulesetBody).toContain('public.example.com');
    const etag = firstPublicRuleset.headers.get('etag')!;

    // Cache hit (200) and a cache-hit 304 both count as pulls.
    await pull(`/rules/${publicRuleset.slug}.list`, 'Surge/5.8.0');
    const notModified = await pull(`/rules/${publicRuleset.slug}.list`, 'Surge/5.8.0', { 'if-none-match': etag });
    expect(notModified.status).toBe(304);

    expect((await pull(`/sub/pull-secret-token/${privateRuleset.slug}.list`, 'Stash/2.4.0')).status).toBe(200);
    expect((await pull('/p/pull-public-config/mihomo.yaml', 'Loon/3.2.1')).status).toBe(200);
    const tokenPublication = await adminRequest(`/api/publications/${tokenPublicationId}`);
    expect(tokenPublication.status).toBe(200);
    const tokenPublicationSlug = ((await tokenPublication.json()) as { publication: { slug: string } }).publication
      .slug;
    expect((await pull(`/t/pull-secret-token/${tokenPublicationSlug}/mihomo.yaml`, 'Shadowrocket/2.2.42')).status).toBe(
      200,
    );

    const counted = await summary();
    expect(counted.total).toBe(6);
    expect(counted.totalNotModified).toBe(1);

    const rulesetEntry = counted.lastPull.find((item) => item.type === 'ruleset' && item.id === 'stats-public');
    expect(rulesetEntry).toMatchObject({ windowCount: 3, clientKind: 'surge' });
    expect(counted.top.find((item) => item.id === 'stats-public')?.total).toBe(3);
    expect(counted.top.find((item) => item.id === 'stats-private')).toMatchObject({ total: 1, label: 'stats-private' });
    expect(
      counted.lastPull.find((item) => item.type === 'publication' && item.id === publicPublicationId),
    ).toMatchObject({ windowCount: 1, clientKind: 'loon' });
    expect(
      counted.lastPull.find((item) => item.type === 'publication' && item.id === tokenPublicationId),
    ).toMatchObject({ windowCount: 1, clientKind: 'shadowrocket' });

    const rowsBeforeFailures = await createRepositories(database).pullStats.countRows();

    // Unknown files, blocked public access, wrong tokens and unknown clients are not pulls.
    expect((await pull('/rules/missing.list', 'Surge/5.8.0')).status).toBe(404);
    expect((await pull(`/rules/${privateRuleset.slug}.list`, 'Surge/5.8.0')).status).toBe(404);
    expect((await pull(`/sub/wrong-token/${privateRuleset.slug}.list`, 'Surge/5.8.0')).status).toBe(404);
    expect((await pull('/p/missing-public/mihomo.yaml', 'Surge/5.8.0')).status).toBe(404);
    expect((await pull(`/t/wrong-token/${tokenPublicationSlug}/mihomo.yaml`, 'Surge/5.8.0')).status).toBe(404);
    expect(await createRepositories(database).pullStats.countRows()).toBe(rowsBeforeFailures);
  });

  it('keeps delivery byte-identical and unaffected when counting fails', async () => {
    const failingEnv: Env = {
      ...env,
      DB: new PullFailingDatabase(database),
      SUBSCRIPTION_CACHE: new InMemoryCacheStore(),
      BACKGROUND_TASKS: new CollectingBackgroundTasks(),
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const failing = await app.request(
      `/rules/${publicRuleset.slug}.list`,
      { headers: { 'user-agent': 'Surge/5.8.0 token=pull-secret-token 203.0.113.9' } },
      failingEnv,
    );
    expect(failing.status).toBe(200);
    const failingBody = await failing.text();

    const normal = await app.request(`/rules/${publicRuleset.slug}.list`, {}, env);
    expect(normal.status).toBe(200);
    expect(await normal.text()).toBe(failingBody);
    await background.settle();

    // The failure is logged, but the raw User-Agent, token and IP are not.
    const logged = warn.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(logged).toContain('failed to record subscription pull');
    expect(logged).not.toContain('Surge/5.8.0');
    expect(logged).not.toContain('pull-secret-token');
    expect(logged).not.toContain('203.0.113.9');
  });

  it('stores aggregates only, cleans up counters older than 30 days, and serves the aggregate API', async () => {
    await pull(`/rules/${publicRuleset.slug}.list`, 'Surge/5.8.0 token=pull-secret-token 203.0.113.9');
    await pull(`/rules/${publicRuleset.slug}.list`, 'Mozilla/5.0 (Macintosh) Safari/605.1.15');

    const statsRows = await database.prepare('SELECT * FROM pull_stats').all();
    const kindRows = await database.prepare('SELECT * FROM pull_client_kinds').all();
    const stored = JSON.stringify(statsRows) + JSON.stringify(kindRows);
    expect(stored).not.toContain('Surge/5.8.0');
    expect(stored).not.toContain('Mozilla/5.0');
    expect(stored).not.toContain('pull-secret-token');
    expect(stored).not.toContain('203.0.113.9');

    // Retention: a 31-day-old bucket is removed, the 30-day boundary is kept.
    const repos = createRepositories(database);
    const now = Date.now();
    const day = (offset: number) => pullDayKey(now - offset * 86_400_000);
    await repos.pullStats.record({
      objectType: 'ruleset',
      objectId: 'old',
      day: day(31),
      clientKind: 'other',
      notModified: false,
      at: new Date(now - 31 * 86_400_000).toISOString(),
    });
    await repos.pullStats.record({
      objectType: 'ruleset',
      objectId: 'boundary',
      day: day(30),
      clientKind: 'other',
      notModified: false,
      at: new Date(now - 30 * 86_400_000).toISOString(),
    });
    await cleanupPullStats(env, now);
    const remaining = await database.prepare('SELECT object_id FROM pull_stats').all<{ object_id: string }>();
    const ids = (remaining.results ?? []).map((row) => row.object_id);
    expect(ids).not.toContain('old');
    expect(ids).toContain('boundary');

    // Pull counters are regenerable statistics and never enter a backup.
    const backup = await getBackupData(env);
    expect(JSON.stringify(backup)).not.toContain('pull_stats');
    expect(JSON.stringify(backup)).not.toContain('pull_client_kinds');

    // Aggregate HTTP API: authenticated, aggregate-only, no raw UA / IP / token.
    expect((await app.request('/api/stats/pulls', {}, env)).status).toBe(401);
    const apiResponse = await app.request('/api/stats/pulls?days=7', { headers: { cookie } }, env);
    expect(apiResponse.status).toBe(200);
    const payload = (await apiResponse.json()) as {
      days: string[];
      daily: Array<{ count: number; notModified: number }>;
      total: number;
      top: Array<{ id: string; label: string }>;
      lastPull: Array<{ id: string; clientKind: string }>;
    };
    expect(payload.days).toHaveLength(7);
    expect(payload.total).toBeGreaterThan(0);
    expect(payload.top.some((item) => item.id === 'stats-public' && item.label === 'stats-public')).toBe(true);
    const text = JSON.stringify(payload);
    expect(text).not.toContain('Surge/');
    expect(text).not.toContain('Mozilla/');
    expect(text).not.toContain('pull-secret-token');
    expect(text).not.toContain('203.0.113.9');
    expect(text).not.toContain('203.0.113');

    // Telegram Mini App sessions can read the same aggregate view.
    const telegramEnv: Env = {
      ...env,
      TELEGRAM: {
        enabled: true,
        botToken: BOT_TOKEN,
        webhookSecret: 'tg-webhook-secret',
        webhookUrl: `${ORIGIN}/api/telegram/webhook`,
        miniAppUrl: ORIGIN,
        userId: '2026',
        notificationChatId: '2026',
        updateMaxAgeSeconds: 300,
        sessionTtlSeconds: 1800,
        sessionMaxLifetimeSeconds: 604800,
        rateLimitPerMinute: 30,
        syncNotificationEnabled: false,
        production: false,
      },
      TELEGRAM_CLIENT: new FakeTelegramClient(),
    };
    const exchange = await app.request(
      '/api/telegram/session',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ initData: buildTelegramInitData(BOT_TOKEN, 2026, Math.floor(Date.now() / 1000)) }),
      },
      telegramEnv,
    );
    expect(exchange.status).toBe(201);
    const telegramCookie = exchange.headers.get('set-cookie')!.split(';')[0];
    const telegramRead = await app.request(
      '/api/stats/pulls?days=7',
      { headers: { cookie: telegramCookie } },
      telegramEnv,
    );
    expect(telegramRead.status).toBe(200);
  });

  it('reminds only once per link and client category, and stays off by default', async () => {
    const client = new FakeTelegramClient();
    const repository = new TelegramRepository(database);
    const telegramEnv: Env = {
      ...env,
      TELEGRAM: {
        enabled: true,
        botToken: BOT_TOKEN,
        webhookSecret: 'tg-webhook-secret',
        webhookUrl: `${ORIGIN}/api/telegram/webhook`,
        miniAppUrl: ORIGIN,
        userId: '2001',
        notificationChatId: '2001',
        updateMaxAgeSeconds: 300,
        sessionTtlSeconds: 1800,
        sessionMaxLifetimeSeconds: 604800,
        rateLimitPerMinute: 30,
        syncNotificationEnabled: false,
        production: false,
      },
      TELEGRAM_CLIENT: client,
    };

    expect(await repository.getNotificationPreferences('2001')).toMatchObject({ newClient: false });

    // Default off: a brand-new client category does not notify.
    await pull(`/rules/${publicRuleset.slug}.list`, 'Surge/5.8.0', {}, telegramEnv);
    expect(client.sent).toHaveLength(0);

    await repository.saveNotificationPreferences('2001', { mode: 'immediate', newClient: true });
    expect(await repository.getNotificationPreferences('2001')).toMatchObject({ newClient: true });

    // Already-seen category stays silent even after enabling the reminder.
    await pull(`/rules/${publicRuleset.slug}.list`, 'Surge/5.8.0', {}, telegramEnv);
    expect(client.sent).toHaveLength(0);

    // A genuinely new category notifies exactly once.
    await pull(`/rules/${publicRuleset.slug}.list`, 'clash-verge/v2.5.1', {}, telegramEnv);
    expect(client.sent).toHaveLength(1);
    expect(client.sent[0].text).toContain('stats-public');
    expect(client.sent[0].text).toContain('mihomo / Clash');
    expect(client.sent[0].text).not.toContain('pull-secret-token');
    expect(client.sent[0].text).not.toContain('clash-verge/v2.5.1');

    await pull(`/rules/${publicRuleset.slug}.list`, 'clash-verge/v2.5.1', {}, telegramEnv);
    expect(client.sent).toHaveLength(1);
  });
});
