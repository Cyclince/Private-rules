import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { createRepositories } from '../../src/data/repositories';
import { createApp } from '../../src/server/app';
import type { Env } from '../../src/types';

const PASSWORD = 'correct-password';
const LOCAL_ORIGIN = 'http://localhost';
const BOT_TOKEN = '123456:test-token';

function createTelegramInitData(botToken: string, userId: number, suffix = '') {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: `geo-query-${userId}${suffix}`,
    user: JSON.stringify({ id: userId, first_name: 'MiniApp', username: `user${userId}` }),
  });
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  params.set('hash', createHmac('sha256', secret).update(dataCheckString).digest('hex'));
  return params.toString();
}

describe('geo data source settings (design r3 §5.5.2)', () => {
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: Env;
  let cookie = '';
  const app = createApp();

  const request = (path: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const csrfHeaders =
      cookie && !['GET', 'HEAD', 'OPTIONS'].includes(method)
        ? { origin: LOCAL_ORIGIN, 'content-type': 'application/json' }
        : {};
    return app.request(
      path,
      {
        ...init,
        headers: { ...csrfHeaders, ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) },
      },
      env,
    );
  };

  const signInTelegram = async (suffix = '') => {
    const initData = createTelegramInitData(BOT_TOKEN, 1001, suffix);
    const res = await app.request(
      '/api/telegram/session',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: LOCAL_ORIGIN },
        body: JSON.stringify({ initData }),
      },
      env,
    );
    expect(res.status).toBe(201);
    return res.headers.get('set-cookie')!.split(';')[0];
  };

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-geo-'));
    database = new SqliteDatabaseAdapter(join(directory, 'geo.db'));
    await migrateSqliteDatabase(database);
    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }) },
      ADMIN_PASSWORD: PASSWORD,
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'secret-rule-token',
      RUNTIME: 'node',
      TELEGRAM: {
        enabled: true,
        botToken: BOT_TOKEN,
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
    };
    cookie = '';
    const login = await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: LOCAL_ORIGIN },
        body: JSON.stringify({ password: PASSWORD }),
      },
      env,
    );
    expect(login.status).toBe(200);
    cookie = login.headers.get('set-cookie')!.split(';')[0];
  });

  afterEach(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('defaults to the MetaCubeX preset with every override empty', async () => {
    const res = await request('/api/settings');
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { settings: Record<string, unknown> };
    expect(payload.settings).toMatchObject({
      geoDataSource: 'metacubex',
      geoGeositeUrl: '',
      geoGeoipUrl: '',
      geoMmdbUrl: '',
      geoAsnUrl: '',
      geoMihomoMrsBase: '',
      geoSingboxSrsBase: '',
      geoAutoUpdate: false,
      geoUpdateIntervalHours: 24,
    });
  });

  it('saves an unreachable / private address with a warning and never blocks the save', async () => {
    const res = await request('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        geoDataSource: 'custom',
        geoGeositeUrl: 'http://127.0.0.1/geosite.dat',
        geoMihomoMrsBase: 'https://cdn.example.com/mrs',
        geoAutoUpdate: true,
        geoUpdateIntervalHours: 12,
      }),
    });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      data: { settings: Record<string, unknown> };
      geoChecks: Array<{ key: string; url: string; ok: boolean; error?: string }>;
    };
    expect(payload.data.settings).toMatchObject({
      geoDataSource: 'custom',
      geoGeositeUrl: 'http://127.0.0.1/geosite.dat',
      geoMihomoMrsBase: 'https://cdn.example.com/mrs',
      geoAutoUpdate: true,
      geoUpdateIntervalHours: 12,
    });
    // The private override is rejected by the SSRF guard; the public one needs a real network
    // call which is not exercised here, so only the private entry is asserted.
    const privateCheck = payload.geoChecks.find((check) => check.key === 'geoGeositeUrl');
    expect(privateCheck).toMatchObject({ ok: false });
    expect(privateCheck?.error).toContain('SSRF');
    const stored = await createRepositories(database).settings.getAll();
    expect(stored.geoGeositeUrl).toBe('http://127.0.0.1/geosite.dat');
  }, 20_000);

  it('only checks addresses that actually changed on this save', async () => {
    await request('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ geoGeoipUrl: 'http://192.168.1.5/geoip.dat' }),
    });
    const second = await request('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ geoGeoipUrl: 'http://192.168.1.5/geoip.dat', policyName: 'PROXY' }),
    });
    expect(second.status).toBe(200);
    const payload = (await second.json()) as { geoChecks: unknown[] };
    expect(payload.geoChecks).toEqual([]);
  });

  it('rejects Telegram session writes to the geo section with 403', async () => {
    const tgCookie = await signInTelegram('-geo');
    for (const patch of [
      { geoDataSource: 'loyalsoldier' },
      { geoGeositeUrl: 'https://cdn.example.com/geosite.dat' },
      { geoMihomoMrsBase: 'https://cdn.example.com/mrs' },
      { geoAutoUpdate: true },
    ]) {
      const res = await app.request(
        '/api/settings',
        {
          method: 'PATCH',
          headers: { cookie: tgCookie, origin: LOCAL_ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify(patch),
        },
        env,
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    }
  });

  it('round-trips the geo section through backup export and import', async () => {
    await request('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ geoDataSource: 'loyalsoldier', geoUpdateIntervalHours: 6, geoAutoUpdate: true }),
    });
    const exported = await request('/api/backup');
    expect(exported.status).toBe(200);
    const backup = (await exported.json()) as { settings: Record<string, unknown> };
    expect(backup.settings).toMatchObject({
      geoDataSource: 'loyalsoldier',
      geoAutoUpdate: true,
      geoUpdateIntervalHours: 6,
    });

    await request('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ geoDataSource: 'metacubex', geoAutoUpdate: false, geoUpdateIntervalHours: 24 }),
    });
    const restore = await request('/api/backup', { method: 'PUT', body: JSON.stringify(backup) });
    expect(restore.status).toBe(200);
    const stored = await createRepositories(database).settings.getAll();
    expect(stored.geoDataSource).toBe('loyalsoldier');
    expect(stored.geoAutoUpdate).toBe(true);
    expect(stored.geoUpdateIntervalHours).toBe(6);
  }, 20_000);
});
