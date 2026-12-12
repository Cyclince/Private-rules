import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { createApiKey } from '../../src/lib/auth';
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
    query_id: `query-d2a-${userId}-${authDate}`,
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

/** Fixed synthetic secrets: a leak is unmistakable in any response or DB dump. */
const SS_PASSWORD = 'SS_D2A_SECRET_PASSWORD_9F1';
const VLESS_UUID = '9f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const HY2_PASSWORD = 'HY2_D2A_SECRET_PASSWORD_7C4';
const ROTATED_PASSWORD = 'ROTATED_D2A_SECRET_PASSWORD_3B8';

const SS_URI = `ss://aes-128-gcm:${SS_PASSWORD}@node.example:443`;
const VLESS_URI = `vless://${VLESS_UUID}@node.example:443?encryption=none&security=tls&sni=node.example`;
const HY2_URI = `hy2://${HY2_PASSWORD}@node.example:443?insecure=0`;
const ROTATED_URI = `hy2://${ROTATED_PASSWORD}@node.example:8443?insecure=0`;

/** Every string that must never appear in a summary, an error body or a DB row. */
const SECRETS = [
  SS_PASSWORD,
  VLESS_UUID,
  HY2_PASSWORD,
  ROTATED_PASSWORD,
  SS_URI,
  VLESS_URI,
  HY2_URI,
  ROTATED_URI,
  'node.example',
  'aes-128-gcm',
];

/** Fixed operator-facing validation messages (source: src/application/custom-nodes). */
const MULTI_NODE_MESSAGE = '每次只能提交一个节点链接，请勿提交订阅地址或多行内容。';
const UNSUPPORTED_PROTOCOL_MESSAGE = '暂不支持该协议，自定义节点仅支持 ss、vless、hy2/hysteria2 单节点链接。';
const SCHEME_REQUIRED_MESSAGE = '节点链接必须是以 ss://、vless://、hy2:// 或 hysteria2:// 开头的单节点链接。';
const UNPARSABLE_MESSAGE = '未能从该链接解析出节点，请检查链接是否完整。';
const NOT_FOUND_MESSAGE = '自定义节点不存在。';

type CustomNodeRow = {
  id: string;
  name: string;
  protocol: string;
  enabled: number;
  uri_enc: string;
  created_at: string;
  updated_at: string;
};

describe('D2a custom node library over the real API', () => {
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: Env;
  let adminCookie = '';
  let telegramCookie = '';
  const app = createApp();
  const botToken = '999888:test-bot-token';

  beforeEach(async () => {
    telegramCookie = '';
    directory = await mkdtemp(join(tmpdir(), 'private-rules-d2a-int-'));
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
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  const adminRequest = (path: string, init: RequestInit = {}) => {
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
      env,
    );
  };

  const apiKeyRequest = (apiKey: string, path: string, init: RequestInit = {}) =>
    app.request(
      path,
      {
        ...init,
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          ...(init.headers ?? {}),
        },
      },
      env,
    );

  const telegramRequest = async (path: string, init: RequestInit = {}) => {
    if (!telegramCookie) {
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
      telegramCookie = exchange.headers.get('set-cookie')!.split(';')[0];
    }
    const cookie = telegramCookie;
    const method = (init.method ?? 'GET').toUpperCase();
    const needsCsrf = !['GET', 'HEAD', 'OPTIONS'].includes(method);
    return app.request(
      path,
      {
        ...init,
        headers: {
          ...(needsCsrf ? { origin: 'https://rules.example.com', 'content-type': 'application/json' } : {}),
          cookie,
          ...(init.headers ?? {}),
        },
      },
      env,
    );
  };

  /** Direct SQLite inspection: the table is the ground truth for stored ciphertext. */
  const listRows = () =>
    database.native
      .prepare(
        'SELECT id, name, protocol, enabled, uri_enc, created_at, updated_at FROM custom_nodes ORDER BY created_at, id',
      )
      .all() as unknown as CustomNodeRow[];

  const findRow = (nodeId: string) =>
    (database.native
      .prepare('SELECT id, name, protocol, enabled, uri_enc, created_at, updated_at FROM custom_nodes WHERE id = ?')
      .get(nodeId) as unknown as CustomNodeRow | undefined) ?? null;

  const createNode = (body: Record<string, unknown>) =>
    adminRequest('/api/custom-nodes', { method: 'POST', body: JSON.stringify(body) });

  const expectNoSecret = (text: string, extra: string[] = []) => {
    for (const secret of [...SECRETS, ...extra]) {
      expect(text).not.toContain(secret);
    }
  };

  it('creates one ss, one vless and one hy2 node and keeps every summary free of URI, UUID and password', async () => {
    const seeds = [
      { name: 'd2a ss node', uri: SS_URI, protocol: 'ss' },
      { name: 'd2a vless node', uri: VLESS_URI, protocol: 'vless' },
      { name: 'd2a hy2 node', uri: HY2_URI, protocol: 'hysteria2' },
    ];

    const ids: string[] = [];
    for (const seed of seeds) {
      const res = await createNode({ name: seed.name, uri: seed.uri });
      expect(res.status).toBe(201);
      const text = await res.text();
      const { node } = JSON.parse(text) as { node: Record<string, unknown> };
      // The summary is exactly the documented shape: no uri, server, port, uuid or password.
      expect(Object.keys(node).sort()).toEqual([
        'createdAt',
        'enabled',
        'id',
        'name',
        'protocol',
        'referencedCount',
        'updatedAt',
      ]);
      expect(node.name).toBe(seed.name);
      expect(node.protocol).toBe(seed.protocol);
      expect(node.enabled).toBe(true);
      expect(node.referencedCount).toBe(0);
      expect(typeof node.id).toBe('string');
      expect(typeof node.createdAt).toBe('string');
      expectNoSecret(text);
      ids.push(node.id as string);
    }
    expect(new Set(ids).size).toBe(3);

    // List stays masked and ordered by creation.
    const list = await adminRequest('/api/custom-nodes');
    expect(list.status).toBe(200);
    const listText = await list.text();
    const { nodes } = JSON.parse(listText) as { nodes: Array<{ id: string; name: string; protocol: string }> };
    expect(nodes.map((node) => node.name).sort()).toEqual(seeds.map((seed) => seed.name).sort());
    expect(nodes.map((node) => node.protocol).sort()).toEqual(seeds.map((seed) => seed.protocol).sort());
    expectNoSecret(listText);

    // Detail stays masked too.
    for (const [index, id] of ids.entries()) {
      const detail = await adminRequest(`/api/custom-nodes/${id}`);
      expect(detail.status).toBe(200);
      const detailText = await detail.text();
      expectNoSecret(detailText);
      expect((JSON.parse(detailText) as { node: { name: string } }).node.name).toBe(seeds[index].name);
    }

    // The stored row holds ciphertext only: no scheme, no secret, no uuid, no host, no port.
    const rows = listRows();
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.enabled).toBe(1);
      expect(row.uri_enc.length).toBeGreaterThan(0);
      expect(row.uri_enc).not.toContain('://');
      expectNoSecret(row.uri_enc);
      expectNoSecret(JSON.stringify(row));
    }
    const protocols = rows.map((row) => row.protocol).sort();
    expect(protocols).toEqual(['hysteria2', 'ss', 'vless']);
  });

  it('reveals the exact stored URI to the admin cookie session only (no-store), while API keys may write but cannot reveal', async () => {
    const created = await createNode({ name: 'd2a reveal node', uri: SS_URI });
    expect(created.status).toBe(201);
    const { node } = (await created.json()) as { node: { id: string } };

    // 1) Admin cookie session reads the exact plaintext with an explicit no-store response.
    const reveal = await adminRequest(`/api/custom-nodes/${node.id}/reveal`, { method: 'POST' });
    expect(reveal.status).toBe(200);
    expect(reveal.headers.get('cache-control')).toBe('no-store');
    expect(await reveal.json()).toEqual({ id: node.id, uri: SS_URI });

    const listText = await (await adminRequest('/api/custom-nodes')).text();
    expectNoSecret(listText);
    const detailText = await (await adminRequest(`/api/custom-nodes/${node.id}`)).text();
    expectNoSecret(detailText);

    // 2) Anonymous callers: 401 for both reads of the secret and writes.
    const anonymousReveal = await app.request(
      `/api/custom-nodes/${node.id}/reveal`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://rules.example.com' },
      },
      env,
    );
    expect(anonymousReveal.status).toBe(401);
    expect((JSON.parse(await anonymousReveal.text()) as { code: string }).code).toBe('UNAUTHENTICATED');

    const anonymousCreate = await app.request(
      '/api/custom-nodes',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://rules.example.com' },
        body: JSON.stringify({ name: 'anon', uri: VLESS_URI }),
      },
      env,
    );
    expect(anonymousCreate.status).toBe(401);
    expectNoSecret(await anonymousCreate.text());
    expect(listRows()).toHaveLength(1);

    // 3) An API Key is authenticated and may create, but reveal is admin-cookie only.
    const { apiKey } = await createApiKey(env, 'd2a-bot');
    const apiKeyCreate = await apiKeyRequest(apiKey, '/api/custom-nodes', {
      method: 'POST',
      body: JSON.stringify({ name: 'd2a api key node', uri: VLESS_URI }),
    });
    expect(apiKeyCreate.status).toBe(201);
    expectNoSecret(await apiKeyCreate.text());

    const apiKeyList = await apiKeyRequest(apiKey, '/api/custom-nodes');
    expect(apiKeyList.status).toBe(200);
    expectNoSecret(await apiKeyList.text());

    const apiKeyReveal = await apiKeyRequest(apiKey, `/api/custom-nodes/${node.id}/reveal`, { method: 'POST' });
    expect(apiKeyReveal.status).toBe(403);
    const apiKeyRevealText = await apiKeyReveal.text();
    expect((JSON.parse(apiKeyRevealText) as { code: string }).code).toBe('FORBIDDEN');
    expectNoSecret(apiKeyRevealText);

    // 4) A Telegram Mini App session may read summaries but never write or reveal.
    const tgList = await telegramRequest('/api/custom-nodes');
    expect(tgList.status).toBe(200);
    expectNoSecret(await tgList.text());

    const tgCreate = await telegramRequest('/api/custom-nodes', {
      method: 'POST',
      body: JSON.stringify({ name: 'tg node', uri: HY2_URI }),
    });
    expect(tgCreate.status).toBe(403);
    expect((JSON.parse(await tgCreate.text()) as { code: string }).code).toBe('FORBIDDEN');

    const tgPatch = await telegramRequest(`/api/custom-nodes/${node.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'tg rename' }),
    });
    expect(tgPatch.status).toBe(403);

    const tgDelete = await telegramRequest(`/api/custom-nodes/${node.id}`, { method: 'DELETE' });
    expect(tgDelete.status).toBe(403);

    const tgReveal = await telegramRequest(`/api/custom-nodes/${node.id}/reveal`, { method: 'POST' });
    expect(tgReveal.status).toBe(403);
    const tgRevealText = await tgReveal.text();
    expect((JSON.parse(tgRevealText) as { code: string }).code).toBe('FORBIDDEN');
    expectNoSecret(tgRevealText);

    // Nothing a refused caller did changed the library.
    expect(listRows()).toHaveLength(2);
  });

  it('edits name / enabled / URI in place with a stable id and reveals the rotated URI', async () => {
    const created = await createNode({ name: 'd2a edit node', uri: SS_URI });
    expect(created.status).toBe(201);
    const { node } = (await created.json()) as { node: { id: string; createdAt: string } };
    const before = findRow(node.id);
    expect(before).not.toBeNull();

    const renamed = await adminRequest(`/api/custom-nodes/${node.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'd2a renamed node' }),
    });
    expect(renamed.status).toBe(200);
    const renamedText = await renamed.text();
    expectNoSecret(renamedText);
    const renamedBody = JSON.parse(renamedText) as { node: { id: string; name: string; protocol: string } };
    expect(renamedBody.node.id).toBe(node.id);
    expect(renamedBody.node.name).toBe('d2a renamed node');
    expect(renamedBody.node.protocol).toBe('ss');
    const afterRename = findRow(node.id);
    expect(afterRename!.name).toBe('d2a renamed node');
    // The ciphertext is untouched by a metadata-only edit.
    expect(afterRename!.uri_enc).toBe(before!.uri_enc);

    const disabled = await adminRequest(`/api/custom-nodes/${node.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: false }),
    });
    expect(disabled.status).toBe(200);
    expect((await disabled.json()) as unknown).toMatchObject({
      node: { id: node.id, name: 'd2a renamed node', enabled: false },
    });
    expect(findRow(node.id)!.enabled).toBe(0);
    expect((await (await adminRequest(`/api/custom-nodes/${node.id}`)).json()) as unknown).toMatchObject({
      node: { enabled: false },
    });

    // Rotating the link keeps the id, re-encrypts in place and re-derives the protocol.
    const rotated = await adminRequest(`/api/custom-nodes/${node.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ uri: ROTATED_URI }),
    });
    expect(rotated.status).toBe(200);
    const rotatedText = await rotated.text();
    expectNoSecret(rotatedText);
    const rotatedBody = JSON.parse(rotatedText) as {
      node: { id: string; name: string; protocol: string; enabled: boolean };
    };
    expect(rotatedBody.node.id).toBe(node.id);
    expect(rotatedBody.node.name).toBe('d2a renamed node');
    expect(rotatedBody.node.protocol).toBe('hysteria2');
    expect(rotatedBody.node.enabled).toBe(false);

    const afterRotate = findRow(node.id);
    expect(afterRotate!.protocol).toBe('hysteria2');
    expect(afterRotate!.uri_enc).not.toBe(before!.uri_enc);
    expectNoSecret(afterRotate!.uri_enc);

    // The reveal returns exactly the rotated URI, and the previous URI is gone.
    const reveal = await adminRequest(`/api/custom-nodes/${node.id}/reveal`, { method: 'POST' });
    expect(reveal.status).toBe(200);
    expect(reveal.headers.get('cache-control')).toBe('no-store');
    expect(await reveal.json()).toEqual({ id: node.id, uri: ROTATED_URI });

    // An empty patch, an unknown id and an invalid URI are all rejected without side effects.
    const emptyPatch = await adminRequest(`/api/custom-nodes/${node.id}`, {
      method: 'PATCH',
      body: JSON.stringify({}),
    });
    expect(emptyPatch.status).toBe(400);
    expect((JSON.parse(await emptyPatch.text()) as { code: string }).code).toBe('VALIDATION_FAILED');

    const unknown = await adminRequest('/api/custom-nodes/cnode_does_not_exist', {
      method: 'PATCH',
      body: JSON.stringify({ name: 'ghost' }),
    });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ ok: false, code: 'NOT_FOUND', error: NOT_FOUND_MESSAGE });

    const badUri = await adminRequest(`/api/custom-nodes/${node.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ uri: 'trojan://TROJAN_D2A_SECRET@node.example:443' }),
    });
    expect(badUri.status).toBe(400);
    const badUriText = await badUri.text();
    expect(JSON.parse(badUriText) as unknown).toMatchObject({
      ok: false,
      code: 'VALIDATION_FAILED',
      error: UNSUPPORTED_PROTOCOL_MESSAGE,
    });
    expectNoSecret(badUriText, ['TROJAN_D2A_SECRET']);
    // A refused rotation leaves the stored ciphertext intact.
    expect(findRow(node.id)!.uri_enc).toBe(afterRotate!.uri_enc);
    expect(await (await adminRequest(`/api/custom-nodes/${node.id}/reveal`, { method: 'POST' })).json()).toEqual({
      id: node.id,
      uri: ROTATED_URI,
    });
  });

  it('rejects multi-line, malformed, unsupported and oversized links with fixed messages that never echo the input', async () => {
    const rejected: Array<{ uri: string; error?: string; extraSecrets?: string[] }> = [
      { uri: `${SS_URI}\n${VLESS_URI}`, error: MULTI_NODE_MESSAGE },
      { uri: 'ss://@node.example:443', error: UNPARSABLE_MESSAGE },
      {
        uri: 'trojan://TROJAN_D2A_SECRET@node.example:443',
        error: UNSUPPORTED_PROTOCOL_MESSAGE,
        extraSecrets: ['TROJAN_D2A_SECRET'],
      },
      {
        uri: 'vmess://eyJwcyI6IlZNRVNTX0QyQV9TRUNSRVQifQ==',
        error: UNSUPPORTED_PROTOCOL_MESSAGE,
        extraSecrets: ['EYJwcyI6IlZNRVNTX0QyQV9TRUNSRVQifQ'],
      },
      {
        uri: 'node.example:443?password=NOSCHEME_D2A_SECRET',
        error: SCHEME_REQUIRED_MESSAGE,
        extraSecrets: ['NOSCHEME_D2A_SECRET'],
      },
      { uri: `ss://aes-128-gcm:${'X'.repeat(9000)}@node.example:443`, extraSecrets: ['X'.repeat(200)] },
      { uri: '' },
      { uri: '   ' },
    ];

    for (const { uri, error, extraSecrets } of rejected) {
      const res = await createNode({ name: 'd2a rejected', uri });
      expect(res.status).toBe(400);
      const text = await res.text();
      const body = JSON.parse(text) as { ok: boolean; code: string; error: string };
      expect(body.ok).toBe(false);
      expect(body.code).toBe('VALIDATION_FAILED');
      if (error) expect(body.error).toBe(error);
      expectNoSecret(text, extraSecrets ?? []);
      expect(listRows()).toHaveLength(0);
    }

    // A valid link still works right after a run of rejections.
    const ok = await createNode({ name: 'd2a after rejects', uri: HY2_URI });
    expect(ok.status).toBe(201);
    expect((await ok.json()) as unknown).toMatchObject({ node: { protocol: 'hysteria2' } });
    expect(listRows()).toHaveLength(1);

    // Updating with a rejected URI also leaves the row untouched.
    const { nodes } = (await (await adminRequest('/api/custom-nodes')).json()) as {
      nodes: Array<{ id: string }>;
    };
    const rowBefore = findRow(nodes[0].id)!;
    const patchMulti = await adminRequest(`/api/custom-nodes/${nodes[0].id}`, {
      method: 'PATCH',
      body: JSON.stringify({ uri: `${SS_URI}\r\n${HY2_URI}` }),
    });
    expect(patchMulti.status).toBe(400);
    const patchMultiText = await patchMulti.text();
    expect((JSON.parse(patchMultiText) as { error: string }).error).toBe(MULTI_NODE_MESSAGE);
    expectNoSecret(patchMultiText);
    expect(findRow(nodes[0].id)!.uri_enc).toBe(rowBefore.uri_enc);
  });

  it('fails closed when a ciphertext is moved onto another node row (AAD mismatch) and keeps the source revealable', async () => {
    const first = await createNode({ name: 'd2a aad source', uri: SS_URI });
    expect(first.status).toBe(201);
    const source = (await first.json()) as { node: { id: string } };

    const second = await createNode({ name: 'd2a aad target', uri: HY2_URI });
    expect(second.status).toBe(201);
    const target = (await second.json()) as { node: { id: string } };

    const sourceCiphertext = findRow(source.node.id)!.uri_enc;
    const targetCiphertext = findRow(target.node.id)!.uri_enc;
    expect(sourceCiphertext).not.toBe(targetCiphertext);

    // Move the source ciphertext onto the target row: the AAD is bound to the row id,
    // so decryption must fail even though the ciphertext itself is intact.
    database.native.prepare('UPDATE custom_nodes SET uri_enc = ? WHERE id = ?').run(sourceCiphertext, target.node.id);
    expect(findRow(target.node.id)!.uri_enc).toBe(sourceCiphertext);

    const brokenReveal = await adminRequest(`/api/custom-nodes/${target.node.id}/reveal`, { method: 'POST' });
    expect(brokenReveal.status).toBe(500);
    const brokenText = await brokenReveal.text();
    const brokenBody = JSON.parse(brokenText) as { ok: boolean; code: string };
    expect(brokenBody.ok).toBe(false);
    expect(brokenBody.code).toBe('INTERNAL');
    expectNoSecret(brokenText, [sourceCiphertext, `custom-node:${target.node.id}:uri`]);

    // Masked metadata is unaffected: only the plaintext read fails.
    const targetDetail = await adminRequest(`/api/custom-nodes/${target.node.id}`);
    expect(targetDetail.status).toBe(200);
    expectNoSecret(await targetDetail.text());

    // The source row still reveals its own URI exactly.
    const sourceReveal = await adminRequest(`/api/custom-nodes/${source.node.id}/reveal`, { method: 'POST' });
    expect(sourceReveal.status).toBe(200);
    expect(await sourceReveal.json()).toEqual({ id: source.node.id, uri: SS_URI });
  });

  it('deletes a node and answers 404 afterwards without echoing the stored URI', async () => {
    const created = await createNode({ name: 'd2a delete node', uri: VLESS_URI });
    expect(created.status).toBe(201);
    const { node } = (await created.json()) as { node: { id: string } };

    const deleted = await adminRequest(`/api/custom-nodes/${node.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true, id: node.id });
    expect(listRows()).toHaveLength(0);

    const missingDetail = await adminRequest(`/api/custom-nodes/${node.id}`);
    expect(missingDetail.status).toBe(404);
    const missingDetailText = await missingDetail.text();
    expect(JSON.parse(missingDetailText) as unknown).toMatchObject({
      ok: false,
      code: 'NOT_FOUND',
      error: NOT_FOUND_MESSAGE,
    });
    expectNoSecret(missingDetailText);

    const missingReveal = await adminRequest(`/api/custom-nodes/${node.id}/reveal`, { method: 'POST' });
    expect(missingReveal.status).toBe(404);
    const missingRevealText = await missingReveal.text();
    expect((JSON.parse(missingRevealText) as { code: string }).code).toBe('NOT_FOUND');
    expectNoSecret(missingRevealText);

    const missingPatch = await adminRequest(`/api/custom-nodes/${node.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: false }),
    });
    expect(missingPatch.status).toBe(404);
    expectNoSecret(await missingPatch.text());

    const secondDelete = await adminRequest(`/api/custom-nodes/${node.id}`, { method: 'DELETE' });
    expect(secondDelete.status).toBe(404);
    expectNoSecret(await secondDelete.text());

    expect(await (await adminRequest('/api/custom-nodes')).json()).toEqual({ nodes: [] });
  });
});
