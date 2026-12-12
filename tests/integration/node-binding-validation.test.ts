import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bindingAad, setNodeProbeFetchForTest } from '../../src/application/publications';
import { createRepositories } from '../../src/data/repositories';
import { encryptNodeSecret } from '../../src/infrastructure/crypto/node-secrets';
import { createApiKey } from '../../src/lib/auth';
import { resolveSessionSecret } from '../../src/lib/runtime-secrets';
import type { DnsResolver } from '../../src/infrastructure/http/fetch';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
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

function buildTelegramInitData(botToken: string, userId: number, authDate: number): string {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: `query-c4-${userId}-${authDate}`,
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

/** Public DNS answers so the injected fetch never touches the real network. */
const RESOLVE_TO_PUBLIC: DnsResolver = async () => ['203.0.114.10'];

const PROBE_URL = 'https://airport.probe.example/api/v1/client/subscribe?token=PROBE_SUB_SECRET_ABC123';

const VALID_SUBSCRIPTION_YAML = [
  'proxies:',
  '  - name: "🇭🇰 香港 01"',
  '    type: ss',
  '    server: hk-probe.internal.test',
  '    port: 8388',
  '    cipher: aes-256-gcm',
  '    password: PROBE_SS_PASSWORD_123',
  '  - name: "🇯🇵 日本 02"',
  '    type: vmess',
  '    server: jp-probe.internal.test',
  '    port: 443',
  '    uuid: 11111111-2222-3333-4444-555555555555',
  '    alterId: 0',
].join('\n');

const HTML_PAGE = [
  '<!DOCTYPE html>',
  '<html><head><title>Login</title></head>',
  '<body>Please sign in to continue.</body></html>',
].join('\n');

describe('C4/D-01 + D-02 node slot subscription hardening', () => {
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: Env;
  let adminCookie = '';
  const app = createApp();
  const botToken = '999888:test-bot-token';

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-c4-int-'));
    database = new SqliteDatabaseAdapter(join(directory, 'integration.db'));
    await migrateSqliteDatabase(database);
    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html></html>') },
      ADMIN_PASSWORD: 'admin-password',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'pub-secret-token',
      BASE_URL: 'https://rules.example.com',
      RUNTIME: 'cloudflare',
      SUBSCRIPTION_CACHE: new InMemoryCacheStore(),
      TELEGRAM_CLIENT: new FakeTelegramClient(),
      TELEGRAM: {
        enabled: true,
        botToken,
        webhookSecret: 'tg-webhook-secret',
        webhookUrl: 'https://rules.example.com/api/telegram/webhook',
        miniAppUrl: 'https://rules.example.com',
        userId: '2026',
        notificationChatId: '2026',
        updateMaxAgeSeconds: 300,
        sessionTtlSeconds: 1800,
        sessionMaxLifetimeSeconds: 604800,
        rateLimitPerMinute: 30,
        syncNotificationEnabled: false,
        production: false,
      },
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
    adminCookie = login.headers.get('set-cookie')!.split(';')[0];
  });

  afterEach(async () => {
    setNodeProbeFetchForTest(env, null);
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  const adminRequest = (path: string, init: RequestInit = {}, overrideEnv: Env = env) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const needsCsrf = !['GET', 'HEAD', 'OPTIONS'].includes(method);
    return app.request(
      path,
      {
        ...init,
        headers: {
          ...(needsCsrf ? { origin: 'https://rules.example.com', 'content-type': 'application/json' } : {}),
          cookie: adminCookie,
          ...(init.headers ?? {}),
        },
      },
      overrideEnv,
    );
  };

  const seedPublication = async (slug: string) => {
    const tplRes = await adminRequest('/api/templates', {
      method: 'POST',
      body: JSON.stringify({ name: `${slug} tpl`, slug: `${slug}-tpl`, starterTier: 'standard' }),
    });
    expect(tplRes.status).toBe(201);
    const { template, resolvedBody } = (await tplRes.json()) as {
      template: { id: string };
      resolvedBody: { slots: Array<{ id: string }> };
    };
    const slotId = resolvedBody.slots[0].id;

    const pubRes = await adminRequest('/api/publications', {
      method: 'POST',
      body: JSON.stringify({ slug, templateId: template.id, clients: ['mihomo'], access: 'token' }),
    });
    expect(pubRes.status).toBe(201);
    const { publication } = (await pubRes.json()) as { publication: { id: string } };
    return { templateId: template.id, slotId, publicationId: publication.id };
  };

  const listBindings = async (publicationId: string) => {
    const repos = createRepositories(env.DB);
    return repos.nodeBindings.listByPublication(publicationId);
  };

  it('rejects private / loopback / metadata / non-HTTP / credentialed / oversized binding URLs with 400 and stores nothing', async () => {
    const { slotId, publicationId } = await seedPublication('c4-strict-pub');

    const rejectedUrls: Array<{ url: string; secrets: string[] }> = [
      { url: 'http://127.0.0.1/api/v1/client/subscribe?token=LOOPBACK_SECRET', secrets: ['LOOPBACK_SECRET'] },
      { url: 'http://localhost:8080/sub?token=LOCALHOST_SECRET', secrets: ['LOCALHOST_SECRET'] },
      { url: 'http://169.254.169.254/latest/meta-data/iam/security-credentials/', secrets: ['meta-data'] },
      { url: 'http://10.10.10.10/sub?token=PRIVATE_TEN_SECRET', secrets: ['PRIVATE_TEN_SECRET'] },
      { url: 'http://192.168.1.10/sub?token=PRIVATE_192_SECRET', secrets: ['PRIVATE_192_SECRET'] },
      { url: 'https://airport.corp.internal/sub?token=DOT_INTERNAL_SECRET', secrets: ['DOT_INTERNAL_SECRET'] },
      { url: 'ftp://airport.example.com/sub?token=FTP_SECRET', secrets: ['FTP_SECRET'] },
      {
        url: 'https://airport-user:airport-pass@airport.example.com/sub?token=CREDENTIAL_SECRET',
        secrets: ['airport-user', 'airport-pass', 'CREDENTIAL_SECRET'],
      },
      {
        url: `https://airport.example.com/api/v1/client/subscribe?token=${'x'.repeat(2100)}`,
        secrets: ['x'.repeat(2100)],
      },
    ];

    for (const { url, secrets } of rejectedUrls) {
      const res = await adminRequest(`/api/publications/${publicationId}/slots/${slotId}`, {
        method: 'PUT',
        body: JSON.stringify({ subscriptionUrl: url }),
      });
      expect(res.status).toBe(400);
      const text = await res.text();
      const body = JSON.parse(text) as { ok: boolean; code: string; error: string };
      expect(body.ok).toBe(false);
      expect(body.code).toBe('VALIDATION_FAILED');
      // The submitted URL (and any query secret / credential) must never come back.
      expect(text).not.toContain(url);
      for (const secret of secrets) {
        expect(text).not.toContain(secret);
      }
      // Nothing persisted for a rejected URL.
      expect(await listBindings(publicationId)).toHaveLength(0);
    }

    // Existing valid bindings keep working unchanged (no regression for real airports).
    const validRes = await adminRequest(`/api/publications/${publicationId}/slots/${slotId}`, {
      method: 'PUT',
      body: JSON.stringify({
        subscriptionUrl: 'https://airport.example.com/api/v1/client/subscribe?token=OK_TOKEN_123',
      }),
    });
    expect(validRes.status).toBe(200);
    const validText = await validRes.text();
    expect(validText).toContain('https://airport.example.com/***');
    expect(validText).not.toContain('OK_TOKEN_123');

    // Fake-ip range 198.18.0.0/15 stays accepted (OpenClash / mihomo deployments).
    const fakeIpRes = await adminRequest(`/api/publications/${publicationId}/slots/${slotId}`, {
      method: 'PUT',
      body: JSON.stringify({ subscriptionUrl: 'http://198.18.0.7/sub?token=FAKE_IP_TOKEN' }),
    });
    expect(fakeIpRes.status).toBe(200);

    const rows = await listBindings(publicationId);
    expect(rows).toHaveLength(1);
    expect(rows[0].subscriptionUrlEnc).not.toContain('FAKE_IP_TOKEN');
  });

  it('keeps bindings offline by default: verify is opt-in, so no probe runs unless requested', async () => {
    const { slotId, publicationId } = await seedPublication('c4-offline-pub');
    setNodeProbeFetchForTest(env, {
      fetchImpl: async () => {
        throw new Error('probe must not run when verify is omitted');
      },
      resolveDns: RESOLVE_TO_PUBLIC,
    });

    const res = await adminRequest(`/api/publications/${publicationId}/slots/${slotId}`, {
      method: 'PUT',
      body: JSON.stringify({ subscriptionUrl: 'https://airport.offline.example/sub?token=OFFLINE_SECRET' }),
    });
    expect(res.status).toBe(200);
    expect(await listBindings(publicationId)).toHaveLength(1);
  });

  it('blocks HTML pages and node-less payloads in the probe route and in verify-before-bind, and reports node counts for a valid subscription', async () => {
    const { slotId, publicationId } = await seedPublication('c4-probe-pub');

    // 1) HTML page -> explicit NO_VALID_NODES result (no throw, no URL echo)
    setNodeProbeFetchForTest(env, {
      fetchImpl: async () =>
        new Response(HTML_PAGE, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
      resolveDns: RESOLVE_TO_PUBLIC,
    });

    const htmlProbe = await adminRequest('/api/publications/probe-subscription', {
      method: 'POST',
      body: JSON.stringify({ subscriptionUrl: PROBE_URL }),
    });
    expect(htmlProbe.status).toBe(200);
    const htmlText = await htmlProbe.text();
    const htmlBody = JSON.parse(htmlText) as {
      ok: boolean;
      code: string;
      nodeCount: number;
      reason: string;
      regions: Record<string, string[]>;
      message: string;
    };
    expect(htmlBody).toMatchObject({
      ok: false,
      code: 'NO_VALID_NODES',
      nodeCount: 0,
      reason: 'html_page',
      regions: {},
    });
    expect(htmlText).not.toContain('PROBE_SUB_SECRET_ABC123');
    expect(htmlText).not.toContain(PROBE_URL);

    const htmlVerify = await adminRequest(`/api/publications/${publicationId}/slots/${slotId}`, {
      method: 'PUT',
      body: JSON.stringify({ subscriptionUrl: PROBE_URL, verify: true }),
    });
    expect(htmlVerify.status).toBe(400);
    const htmlVerifyText = await htmlVerify.text();
    expect((JSON.parse(htmlVerifyText) as { code: string }).code).toBe('VALIDATION_FAILED');
    expect(htmlVerifyText).not.toContain('PROBE_SUB_SECRET_ABC123');
    expect(await listBindings(publicationId)).toHaveLength(0);

    // 2) Parseable payload without proxy nodes -> NO_VALID_NODES / no_nodes
    setNodeProbeFetchForTest(env, {
      fetchImpl: async () => new Response('this is not a subscription payload', { status: 200 }),
      resolveDns: RESOLVE_TO_PUBLIC,
    });

    const emptyProbe = await adminRequest('/api/publications/probe-subscription', {
      method: 'POST',
      body: JSON.stringify({ subscriptionUrl: PROBE_URL }),
    });
    expect(emptyProbe.status).toBe(200);
    const emptyText = await emptyProbe.text();
    expect(JSON.parse(emptyText) as unknown).toMatchObject({
      ok: false,
      code: 'NO_VALID_NODES',
      nodeCount: 0,
      reason: 'no_nodes',
    });
    expect(emptyText).not.toContain('PROBE_SUB_SECRET_ABC123');

    const emptyVerify = await adminRequest(`/api/publications/${publicationId}/slots/${slotId}`, {
      method: 'PUT',
      body: JSON.stringify({ subscriptionUrl: PROBE_URL, verify: true }),
    });
    expect(emptyVerify.status).toBe(400);
    expect(await listBindings(publicationId)).toHaveLength(0);

    // 3) Valid subscription -> node count + region tally, zero credential leakage
    setNodeProbeFetchForTest(env, {
      fetchImpl: async () =>
        new Response(VALID_SUBSCRIPTION_YAML, { status: 200, headers: { 'content-type': 'text/yaml' } }),
      resolveDns: RESOLVE_TO_PUBLIC,
    });

    const okProbe = await adminRequest('/api/publications/probe-subscription', {
      method: 'POST',
      body: JSON.stringify({ subscriptionUrl: PROBE_URL, userAgent: 'clash-verge/2.0' }),
    });
    expect(okProbe.status).toBe(200);
    const okText = await okProbe.text();
    const okBody = JSON.parse(okText) as {
      ok: boolean;
      nodeCount: number;
      regions: Record<string, string[]>;
      sampleNames: string[];
      format: string;
      fetchedAt: string;
    };
    expect(okBody.ok).toBe(true);
    expect(okBody.nodeCount).toBe(2);
    // Region tally is derived from node names only (`toMatchObject` tolerates extra matches).
    expect(okBody.regions).toMatchObject({ HK: ['🇭🇰 香港 01'], JP: ['🇯🇵 日本 02'] });
    expect(okBody.sampleNames).toEqual(['🇭🇰 香港 01', '🇯🇵 日本 02']);
    expect(okBody.format).toBe('clash-yaml');
    expect(typeof okBody.fetchedAt).toBe('string');
    for (const leaked of [
      'hk-probe.internal.test',
      'jp-probe.internal.test',
      'PROBE_SS_PASSWORD_123',
      '11111111-2222-3333-4444-555555555555',
      '8388',
      'PROBE_SUB_SECRET_ABC123',
    ]) {
      expect(okText).not.toContain(leaked);
    }

    // verify-before-bind accepts a good subscription and stores only a masked URL
    const okVerify = await adminRequest(`/api/publications/${publicationId}/slots/${slotId}`, {
      method: 'PUT',
      body: JSON.stringify({ subscriptionUrl: PROBE_URL, verify: true }),
    });
    expect(okVerify.status).toBe(200);
    const okVerifyText = await okVerify.text();
    expect(okVerifyText).toContain('https://airport.probe.example/***');
    expect(okVerifyText).not.toContain('PROBE_SUB_SECRET_ABC123');
    expect(await listBindings(publicationId)).toHaveLength(1);

    // Probe route is read-only: repeated calls never add bindings.
    await adminRequest('/api/publications/probe-subscription', {
      method: 'POST',
      body: JSON.stringify({ subscriptionUrl: PROBE_URL }),
    });
    expect(await listBindings(publicationId)).toHaveLength(1);
  });

  it('rejects subscription URLs passed on the query string for both the probe and bind routes', async () => {
    const { slotId, publicationId } = await seedPublication('c4-query-pub');

    const bindQuery = await adminRequest(
      `/api/publications/${publicationId}/slots/${slotId}?subscriptionUrl=${encodeURIComponent('https://airport.example.com/sub?token=QUERY_SECRET')}`,
      {
        method: 'PUT',
        body: JSON.stringify({ subscriptionUrl: 'https://airport.example.com/sub?token=QUERY_SECRET' }),
      },
    );
    expect(bindQuery.status).toBe(400);
    const bindQueryText = await bindQuery.text();
    expect((JSON.parse(bindQueryText) as { code: string }).code).toBe('VALIDATION_FAILED');
    expect(bindQueryText).not.toContain('QUERY_SECRET');

    const probeQuery = await adminRequest(
      `/api/publications/probe-subscription?url=${encodeURIComponent('https://airport.example.com/sub?token=QUERY_SECRET')}`,
      { method: 'POST', body: JSON.stringify({ subscriptionUrl: 'https://airport.example.com/sub' }) },
    );
    expect(probeQuery.status).toBe(400);
    expect(await listBindings(publicationId)).toHaveLength(0);
  });

  it('blocks the probe and verify-bind writes for read-only Telegram Mini App sessions (403)', async () => {
    const { slotId, publicationId } = await seedPublication('c4-tg-pub');
    setNodeProbeFetchForTest(env, {
      fetchImpl: async () => new Response(VALID_SUBSCRIPTION_YAML, { status: 200 }),
      resolveDns: RESOLVE_TO_PUBLIC,
    });

    const exchange = await app.request(
      '/api/telegram/session',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://rules.example.com' },
        body: JSON.stringify({ initData: buildTelegramInitData(botToken, 2026, Math.floor(Date.now() / 1000)) }),
      },
      env,
    );
    expect(exchange.status).toBe(201);
    const tgCookie = exchange.headers.get('set-cookie')!.split(';')[0];

    const tgRequest = (path: string, init: RequestInit = {}) => {
      const method = (init.method ?? 'GET').toUpperCase();
      const needsCsrf = !['GET', 'HEAD', 'OPTIONS'].includes(method);
      return app.request(
        path,
        {
          ...init,
          headers: {
            ...(needsCsrf ? { origin: 'https://rules.example.com', 'content-type': 'application/json' } : {}),
            cookie: tgCookie,
            ...(init.headers ?? {}),
          },
        },
        env,
      );
    };

    // Reads still work for the Mini App session.
    expect((await tgRequest('/api/publications')).status).toBe(200);
    expect((await tgRequest(`/api/publications/${publicationId}`)).status).toBe(200);

    const tgProbe = await tgRequest('/api/publications/probe-subscription', {
      method: 'POST',
      body: JSON.stringify({ subscriptionUrl: PROBE_URL }),
    });
    expect(tgProbe.status).toBe(403);
    expect((JSON.parse(await tgProbe.text()) as { code: string }).code).toBe('FORBIDDEN');

    const tgVerifyBind = await tgRequest(`/api/publications/${publicationId}/slots/${slotId}`, {
      method: 'PUT',
      body: JSON.stringify({ subscriptionUrl: PROBE_URL, verify: true }),
    });
    expect(tgVerifyBind.status).toBe(403);
    expect(await listBindings(publicationId)).toHaveLength(0);
  });

  it('reveals a bound airport URL to the admin cookie session only, and never in list/detail responses', async () => {
    const { slotId, publicationId } = await seedPublication('c4-reveal-pub');
    const plaintextUrl = 'https://airport.reveal.example/api/v1/client/subscribe?token=REVEAL_SUB_SECRET_9F3';

    const bind = await adminRequest(`/api/publications/${publicationId}/slots/${slotId}`, {
      method: 'PUT',
      body: JSON.stringify({ subscriptionUrl: plaintextUrl, userAgent: 'clash-verge/2.0' }),
    });
    expect(bind.status).toBe(200);
    const bindText = await bind.text();
    expect(bindText).not.toContain('REVEAL_SUB_SECRET_9F3');
    expect(bindText).toContain('https://airport.reveal.example/***');

    // 1) The admin cookie session reads the plaintext, with an explicit no-store response.
    const reveal = await adminRequest(`/api/publications/${publicationId}/slots/${slotId}/reveal`, {
      method: 'POST',
    });
    expect(reveal.status).toBe(200);
    expect(reveal.headers.get('cache-control')).toBe('no-store');
    expect(await reveal.json()).toEqual({
      publicationId,
      slotId,
      subscriptionUrl: plaintextUrl,
      userAgent: 'clash-verge/2.0',
    });

    // 2) Detail and list responses keep masking: plaintext never enters cached views.
    const detail = await adminRequest(`/api/publications/${publicationId}`);
    expect(detail.status).toBe(200);
    const detailText = await detail.text();
    expect(detailText).not.toContain('REVEAL_SUB_SECRET_9F3');
    expect(detailText).toContain('https://airport.reveal.example/***');

    const list = await adminRequest('/api/publications');
    expect(list.status).toBe(200);
    expect(await list.text()).not.toContain('REVEAL_SUB_SECRET_9F3');

    // 3) Anonymous callers never reach the plaintext.
    const anonymous = await app.request(
      `/api/publications/${publicationId}/slots/${slotId}/reveal`,
      { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://rules.example.com' } },
      env,
    );
    expect(anonymous.status).toBe(401);
    expect(await anonymous.text()).not.toContain('REVEAL_SUB_SECRET_9F3');

    // 4) An API Key is authenticated but still refused (403 FORBIDDEN).
    const { apiKey } = await createApiKey(env, 'reveal-bot');
    const apiKeyReveal = await app.request(
      `/api/publications/${publicationId}/slots/${slotId}/reveal`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      },
      env,
    );
    expect(apiKeyReveal.status).toBe(403);
    const apiKeyText = await apiKeyReveal.text();
    expect((JSON.parse(apiKeyText) as { code: string }).code).toBe('FORBIDDEN');
    expect(apiKeyText).not.toContain('REVEAL_SUB_SECRET_9F3');

    // 5) A read-only Telegram Mini App session is authenticated too, and also refused.
    const exchange = await app.request(
      '/api/telegram/session',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://rules.example.com' },
        body: JSON.stringify({
          initData: buildTelegramInitData(botToken, 2026, Math.floor(Date.now() / 1000) - 5),
        }),
      },
      env,
    );
    expect(exchange.status).toBe(201);
    const tgCookie = exchange.headers.get('set-cookie')!.split(';')[0];
    const tgReveal = await app.request(
      `/api/publications/${publicationId}/slots/${slotId}/reveal`,
      {
        method: 'POST',
        headers: {
          cookie: tgCookie,
          'content-type': 'application/json',
          origin: 'https://rules.example.com',
        },
      },
      env,
    );
    expect(tgReveal.status).toBe(403);
    const tgText = await tgReveal.text();
    expect((JSON.parse(tgText) as { code: string }).code).toBe('FORBIDDEN');
    expect(tgText).not.toContain('REVEAL_SUB_SECRET_9F3');

    // 6) An unbound slot reports 404 without echoing anything.
    const empty = await seedPublication('c4-reveal-empty');
    const noBinding = await adminRequest(`/api/publications/${empty.publicationId}/slots/${empty.slotId}/reveal`, {
      method: 'POST',
    });
    expect(noBinding.status).toBe(404);
    expect((JSON.parse(await noBinding.text()) as { code: string }).code).toBe('NOT_FOUND');

    // 7) A row written under a different AAD fails closed: sanitized rebind error, no
    //    ciphertext, no AAD, no plaintext.
    const secret = await resolveSessionSecret(env);
    const foreignPlaintext = 'https://airport.reveal.example/sub?token=FOREIGN_AAD_SECRET';
    const foreignCiphertext = await encryptNodeSecret(
      foreignPlaintext,
      secret,
      bindingAad(empty.publicationId, 'slot-somewhere-else'),
    );
    await createRepositories(env.DB).nodeBindings.upsert(
      {
        publicationId: empty.publicationId,
        slotId: empty.slotId,
        subscriptionUrlEnc: foreignCiphertext,
        userAgent: null,
      },
      new Date().toISOString(),
    );
    const undecryptable = await adminRequest(`/api/publications/${empty.publicationId}/slots/${empty.slotId}/reveal`, {
      method: 'POST',
    });
    expect(undecryptable.status).toBe(400);
    const undecryptableText = await undecryptable.text();
    expect(JSON.parse(undecryptableText) as unknown).toMatchObject({
      ok: false,
      code: 'VALIDATION_FAILED',
      details: { needsRebind: true },
    });
    expect(undecryptableText).not.toContain('FOREIGN_AAD_SECRET');
    expect(undecryptableText).not.toContain(foreignCiphertext);
    expect(undecryptableText).not.toContain(bindingAad(empty.publicationId, empty.slotId));
  });
});
