import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildMetacubexGeositeListUrl } from '../../src/builtin/catalog-migration';
import { createRepositories, serializeCardBody } from '../../src/data/repositories';
import { remoteRulesetUrlHash } from '../../src/data/repositories/remote-ruleset-cache';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { validateRemoteSourceUrl } from '../../src/infrastructure/http/fetch';
import { addRule, createCategory } from '../../src/lib/db';
import { createApp } from '../../src/server/app';
import type { Matcher } from '../../src/shared/schemas/card';
import type { TemplateBody } from '../../src/shared/schemas/template';
import type { Env } from '../../src/types';

type TestEnv = Env & {
  HOSTED_REMOTE_RULESET_OPTIONS: {
    readonly now: number;
    fetchImpl: typeof fetch;
    resolveDns: (hostname: string) => Promise<string[]>;
  };
};

describe('PI-C2b2 hosted remote rulesets and on-demand GeoSite hosting', () => {
  const app = createApp();
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: TestEnv;
  let clock = 0;
  let fetchCalls = 0;
  let upstream: (url: string) => Response | Promise<Response>;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-hosted-'));
    database = new SqliteDatabaseAdapter(join(directory, 'hosted.db'));
    await migrateSqliteDatabase(database);
    clock = Date.parse('2025-01-01T00:00:00.000Z');
    fetchCalls = 0;
    upstream = () => new Response('not found', { status: 404 });

    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html></html>') },
      ADMIN_PASSWORD: 'test-password',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'hosted-token',
      BASE_URL: 'https://rules.example.com',
      RUNTIME: 'cloudflare',
      HOSTED_REMOTE_RULESET_OPTIONS: {
        get now() {
          return clock;
        },
        fetchImpl: async (input) => {
          fetchCalls += 1;
          return upstream(String(input));
        },
        resolveDns: async () => ['93.184.216.34'],
      },
    };
  });

  afterEach(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  const nowIso = () => new Date(clock).toISOString();

  const seedCard = async (key: string, matchers: Matcher[]): Promise<string> => {
    const cardId = `card-${key}`;
    const timestamp = nowIso();
    await createRepositories(env.DB).cards.create({
      id: cardId,
      slug: cardId,
      name: `Card ${key}`,
      category: 'other',
      body: serializeCardBody({
        stage: 'app',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers,
      }),
      origin: 'user',
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    return cardId;
  };

  const seedPublication = async (key: string, cardId: string, access: 'public' | 'token'): Promise<void> => {
    const timestamp = nowIso();
    const templateId = `tpl-${key}`;
    const body: TemplateBody = {
      slots: [],
      pools: [],
      complexity: 'advanced',
      cardLibrary: 'v2',
      emojiPrefix: false,
      cards: [{ cardId, enabled: true }],
      groupMode: 'select',
      final: { kind: 'builtin', id: 'DIRECT' },
      output: 'full',
      dns: { mode: 'fake-ip' },
      modules: [],
    };
    const repos = createRepositories(env.DB);
    await repos.templates.create({
      id: templateId,
      slug: templateId,
      name: `Template ${key}`,
      description: '',
      baseKind: 'blank',
      baseSourceUrl: null,
      baseBody: JSON.stringify(body),
      overlay: '[]',
      currentVersion: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await repos.publications.create({
      id: `pub-${key}`,
      slug: `pub-${key}`,
      templateId,
      clients: JSON.stringify(['mihomo']),
      access,
      output: 'full',
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  };

  const hashFor = (url: string) => remoteRulesetUrlHash(validateRemoteSourceUrl(url));

  it('refuses unlisted or token-only hashes without making any outbound request', async () => {
    const publicUrl = 'https://example.com/rules/public.yaml';
    const tokenUrl = 'https://example.com/rules/token.list';

    const publicCard = await seedCard('public', [
      { kind: 'remote', url: publicUrl, behavior: 'domain', format: 'yaml' },
    ]);
    await seedPublication('public', publicCard, 'public');
    const tokenCard = await seedCard('token', [{ kind: 'remote', url: tokenUrl, behavior: 'domain', format: 'text' }]);
    await seedPublication('token', tokenCard, 'token');

    upstream = (url) =>
      url.includes('token.list')
        ? new Response('example.org\n+.example.org\n', { status: 200, headers: { etag: '"token-1"' } })
        : new Response('payload:\n  - example.com\n  - "+.example.com"\n', {
            status: 200,
            headers: { etag: '"public-1"' },
          });

    const tokenHash = await hashFor(tokenUrl);
    const unknownHash = 'f'.repeat(64);

    const listedPublic = await app.request(`/sub/remote/${await hashFor(publicUrl)}/loon`, {}, env);
    expect(listedPublic.status).toBe(200);
    expect(fetchCalls).toBe(1);

    fetchCalls = 0;
    const tokenOnPublicRoute = await app.request(`/sub/remote/${tokenHash}/qx`, {}, env);
    expect(tokenOnPublicRoute.status).toBe(404);
    expect(fetchCalls).toBe(0);

    const unknown = await app.request(`/sub/remote/${unknownHash}/qx`, {}, env);
    expect(unknown.status).toBe(404);
    expect(fetchCalls).toBe(0);

    const tokenOk = await app.request(`/sub/${env.RULE_TOKEN}/remote/${tokenHash}/qx`, {}, env);
    expect(tokenOk.status).toBe(200);
    expect(fetchCalls).toBe(1);
    expect(await tokenOk.text()).toContain('host-suffix,example.org');

    const tokenAfterFetch = fetchCalls;
    const wrongToken = await app.request(`/sub/wrong-token/remote/${tokenHash}/qx`, {}, env);
    expect(wrongToken.status).toBe(404);
    expect(fetchCalls).toBe(tokenAfterFetch);
  });

  it('serves one allowlisted source in every supported client format and honours ETag/304', async () => {
    const sourceUrl =
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/rule/Custom_Direct_Domain.yaml';
    const cardId = await seedCard('multi', [{ kind: 'remote', url: sourceUrl, behavior: 'domain', format: 'yaml' }]);
    await seedPublication('multi', cardId, 'public');

    upstream = () =>
      new Response(['payload:', '  - DOMAIN-SUFFIX,example.com', '  - DOMAIN,exact.example.net'].join('\n'), {
        status: 200,
        headers: { etag: '"multi-1"' },
      });

    const hash = await hashFor(sourceUrl);
    const formats = ['qx', 'loon', 'surge', 'shadowrocket', 'sing-box', 'mihomo', 'stash'] as const;
    const bodies = new Map<string, string>();

    for (const format of formats) {
      const response = await app.request(`/sub/remote/${hash}/${format}`, {}, env);
      expect(response.status).toBe(200);
      expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect(response.headers.get('x-rules-kept')).toBe('2');
      expect(response.headers.get('x-rules-dropped')).toBe('0');
      bodies.set(format, await response.text());
    }

    expect(bodies.get('qx')).toContain('host-suffix,example.com');
    expect(bodies.get('loon')).toContain('DOMAIN-SUFFIX,example.com');
    expect(bodies.get('surge')).toContain('DOMAIN-SUFFIX,example.com');
    expect(bodies.get('shadowrocket')).toContain('DOMAIN-SUFFIX,example.com');
    expect(bodies.get('mihomo')).toContain('payload:');
    expect(bodies.get('stash')).toContain('payload:');

    const singbox = JSON.parse(bodies.get('sing-box') ?? '{}') as {
      version?: number;
      rules?: Array<Record<string, unknown>>;
    };
    expect(singbox.version).toBe(2);
    expect(JSON.stringify(singbox)).toContain('domain_suffix');

    const first = await app.request(`/sub/remote/${hash}/loon`, {}, env);
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    const notModified = await app.request(`/sub/remote/${hash}/loon`, { headers: { 'if-none-match': etag! } }, env);
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get('etag')).toBe(etag);
  });

  it('falls back to stale cached content when the upstream later fails', async () => {
    const sourceUrl = 'https://example.com/rules/stale.yaml';
    const cardId = await seedCard('stale', [{ kind: 'remote', url: sourceUrl, behavior: 'domain', format: 'yaml' }]);
    await seedPublication('stale', cardId, 'public');

    upstream = () =>
      new Response(['payload:', '  - DOMAIN-SUFFIX,stale.example.com'].join('\n'), {
        status: 200,
        headers: { etag: '"stale-1"' },
      });

    const hash = await hashFor(sourceUrl);
    const first = await app.request(`/sub/remote/${hash}/loon`, {}, env);
    expect(first.status).toBe(200);
    expect(first.headers.get('x-cache')).toBe('MISS');
    const firstBody = await first.text();

    clock += 13 * 60 * 60 * 1000;
    upstream = () => new Response('upstream exploded', { status: 502 });

    const stale = await app.request(`/sub/remote/${hash}/loon`, {}, env);
    expect(stale.status).toBe(200);
    expect(stale.headers.get('x-cache')).toBe('STALE');
    expect(await stale.text()).toBe(firstBody);
  });

  it('hosts referenced GeoSite names on demand and refuses unlisted names without fetching', async () => {
    const cardId = await seedCard('geosite', [{ kind: 'geosite', name: 'openai' }]);
    await seedPublication('geosite', cardId, 'public');

    const geositeUrl = buildMetacubexGeositeListUrl('openai');
    upstream = (url) =>
      url === geositeUrl
        ? new Response('openai.com\n+.openai.com\n', { status: 200, headers: { etag: '"geo-1"' } })
        : new Response('not found', { status: 404 });

    const loon = await app.request('/rules/geosite-openai-loon.list', {}, env);
    expect(loon.status).toBe(200);
    expect(loon.headers.get('x-cache')).toBe('MISS');
    const loonBody = await loon.text();
    expect(loonBody).toContain('DOMAIN,openai.com');
    expect(loonBody).toContain('DOMAIN-SUFFIX,openai.com');

    const qx = await app.request('/rules/geosite-openai-qx.list', {}, env);
    expect(qx.status).toBe(200);
    expect(await qx.text()).toContain('host-suffix,openai.com');

    const singbox = await app.request('/rules/geosite-openai-sing-box.json', {}, env);
    expect(singbox.status).toBe(200);
    expect(JSON.stringify(await singbox.json())).toContain('domain_suffix');

    const etag = loon.headers.get('etag');
    expect(etag).toBeTruthy();
    const notModified = await app.request(
      '/rules/geosite-openai-loon.list',
      { headers: { 'if-none-match': etag! } },
      env,
    );
    expect(notModified.status).toBe(304);

    const beforeUnlisted = fetchCalls;
    const unlisted = await app.request('/rules/geosite-unlisted-loon.list', {}, env);
    expect(unlisted.status).toBe(404);
    expect(fetchCalls).toBe(beforeUnlisted);
  });

  it('keeps a manually created local ruleset ahead of hosted GeoSite output', async () => {
    const cardId = await seedCard('local-geosite', [{ kind: 'geosite', name: 'openai' }]);
    await seedPublication('local-geosite', cardId, 'public');

    const created = await createCategory(env, {
      name: 'geosite-openai',
      tokenLinksEnabled: false,
      publicLinksEnabled: true,
    });
    const localId = created.categories.find((item) => item.name === 'geosite-openai')!.id;
    await addRule(env, localId, { value: 'local-only.example.com', type: 'DOMAIN-SUFFIX' });

    upstream = () => new Response('openai.com\n+.openai.com\n', { status: 200, headers: { etag: '"geo-local-1"' } });

    const local = await app.request('/rules/geosite-openai-loon.list', {}, env);
    expect(local.status).toBe(200);
    const body = await local.text();
    expect(body).toContain('local-only.example.com');
    expect(body).not.toContain('openai.com');
    expect(fetchCalls).toBe(0);
  });
});
