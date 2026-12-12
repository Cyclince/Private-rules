import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { previewTemplateById } from '../../src/application/templates';
import { buildMetacubexGeositeListUrl } from '../../src/builtin/catalog-migration';
import { createRepositories, serializeCardBody } from '../../src/data/repositories';
import { remoteRulesetUrlHash } from '../../src/data/repositories/remote-ruleset-cache';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { validateRemoteSourceUrl } from '../../src/infrastructure/http/fetch';
import { addRule, createCategory } from '../../src/lib/db';
import { createApp } from '../../src/server/app';
import { TEMPLATE_CLIENTS, type TemplateClientId } from '../../src/shared/clients';
import type { AppCard, Matcher } from '../../src/shared/schemas/card';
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

  const seedPublication = async (
    key: string,
    cardId: string,
    access: 'public' | 'token',
    clients: TemplateClientId[] = ['mihomo'],
    ruleOutput?: TemplateBody['ruleOutput'],
  ): Promise<void> => {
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
      ...(ruleOutput ? { ruleOutput } : {}),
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
      clients: JSON.stringify(clients),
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

  it('hosts only effective sources of an active client variant with the publication access mode', async () => {
    const original = 'https://provider.example/original.list';
    const compatible = 'https://provider.example/compatible.list';
    const cardId = await seedCard('variant', [{ kind: 'remote', url: original, behavior: 'domain', format: 'text' }]);
    await seedPublication('variant', cardId, 'token', ['quantumult-x'], {
      profiles: { 'quantumult-x': 'url-rulesets' },
      urlOverrides: [
        { cardId, overrides: { matchers: [{ kind: 'remote', url: compatible, behavior: 'domain', format: 'text' }] } },
      ],
    });
    upstream = (url) => {
      expect(url).toBe(compatible);
      return new Response('DOMAIN-SUFFIX,variant.example', { status: 200 });
    };
    const hash = await hashFor(compatible);
    expect((await app.request(`/sub/remote/${hash}/qx`, {}, env)).status).toBe(404);
    expect((await app.request(`/sub/${env.RULE_TOKEN}/remote/${await hashFor(original)}/qx`, {}, env)).status).toBe(
      404,
    );
    expect(fetchCalls).toBe(0);
    const response = await app.request(`/sub/${env.RULE_TOKEN}/remote/${hash}/qx`, {}, env);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('host-suffix,variant.example');
    expect(fetchCalls).toBe(1);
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

  const priorityUrl = 'https://example.com/rules/priority.yaml';
  const priorityMatcher: Matcher = { kind: 'remote', url: priorityUrl, behavior: 'classical', format: 'yaml' };
  const localMatcher: Matcher = {
    kind: 'inline',
    conditions: [{ op: 'rule', rule: { type: 'DOMAIN', value: 'later.example.com' } }],
  };
  const localFirstClients = ['loon', 'quantumult-x'] as const;
  const pull = (key: string, client: (typeof localFirstClients)[number]) =>
    app.request(`/p/pub-${key}/${TEMPLATE_CLIENTS[client].fileName}`, {}, env);

  it('inlines YAML before the later local rule in both client subscriptions and shares the source cache', async () => {
    const cardId = await seedCard('priority', [priorityMatcher, localMatcher]);
    await seedPublication('priority', cardId, 'public', [...localFirstClients]);
    upstream = (url) => {
      expect(url).toBe(priorityUrl);
      return new Response(
        'payload:\n  - DOMAIN-SUFFIX,inline.example.com,UpstreamPolicy\n  - IP-CIDR6,2001:db8::/32,no-resolve\n  - DST-PORT,8443\n',
      );
    };

    const loon = await pull('priority', 'loon');
    expect(loon.status).toBe(200);
    const loonBody = await loon.text();
    expect(loonBody).toMatch(
      /^DOMAIN-SUFFIX,inline\.example\.com,Card priority[\s\S]*^DOMAIN,later\.example\.com,Card priority/m,
    );
    expect(loonBody).toContain('IP-CIDR6,2001:db8::/32,Card priority,no-resolve');
    expect(loonBody).toContain('DEST-PORT,8443,Card priority');
    expect(loonBody).not.toContain('UpstreamPolicy');
    expect(fetchCalls).toBe(1);

    const qx = await pull('priority', 'quantumult-x');
    expect(qx.status).toBe(200);
    const qxBody = await qx.text();
    expect(qxBody).toMatch(
      /^host-suffix, inline\.example\.com, Card priority[\s\S]*^host, later\.example\.com, Card priority/m,
    );
    expect(qxBody).toContain('ip6-cidr, 2001:db8::/32, Card priority');
    expect(qxBody).not.toContain('UpstreamPolicy');
    expect(fetchCalls).toBe(1);
  });

  it('prepares a cold remote source for the saved-template preview', async () => {
    const cardId = await seedCard('preview-priority', [priorityMatcher, localMatcher]);
    await seedPublication('preview-priority', cardId, 'public', [...localFirstClients]);
    upstream = () => new Response('payload:\n  - DOMAIN,inline-preview.example.com\n');

    const preview = await previewTemplateById(env, 'tpl-preview-priority', {
      client: 'quantumult-x',
      baseUrl: env.BASE_URL,
    });
    expect(preview.content).toMatch(/^host, inline-preview\.example\.com,[\s\S]*^host, later\.example\.com,/m);
    expect(fetchCalls).toBe(1);
  });

  it('keeps a later remote provider on a hosted link without fetching during compilation', async () => {
    const cardId = await seedCard('deferred', [localMatcher, priorityMatcher]);
    await seedPublication('deferred', cardId, 'public', [...localFirstClients]);
    const hash = await hashFor(priorityUrl);

    for (const [client, format] of [
      ['loon', 'loon'],
      ['quantumult-x', 'qx'],
    ] as const) {
      const response = await pull('deferred', client);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain(`/sub/remote/${hash}/${format}`);
    }
    expect(fetchCalls).toBe(0);
  });

  it('blocks upstream fallback for an unsynced private local source', async () => {
    const cardId = await seedCard('denied', [priorityMatcher, localMatcher]);
    await seedPublication('denied', cardId, 'public', [...localFirstClients]);
    const created = await createCategory(env, { name: 'Private matching source', publicLinksEnabled: false });
    const category = created.categories.find((item) => item.name === 'Private matching source')!;
    await createRepositories(env.DB).sources.create({
      id: 'unsynced-private-remote',
      categoryId: category.id,
      name: 'Private remote',
      url: priorityUrl,
      sourceType: 'url',
      enabled: 1,
      lastSyncedAt: null,
      lastStatus: null,
      lastCount: null,
      lastOriginalCount: null,
      lastError: null,
      geositeName: null,
      geoipName: null,
      syncIntervalMinutes: 60,
      userAgent: '',
      ruleOptimization: 'none',
      coverageDedup: 1,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    });

    for (const client of localFirstClients) {
      const response = await pull('denied', client);
      expect(response.status).toBe(403);
    }
    expect(fetchCalls).toBe(0);
  });

  it('blocks an enabled unsupported binary source without an outbound request', async () => {
    const cardId = await seedCard('binary', [
      { kind: 'remote', url: 'https://example.com/rules/unknown.mrs', behavior: 'domain', format: 'mrs' },
      localMatcher,
    ]);
    await seedPublication('binary', cardId, 'public', [...localFirstClients]);

    for (const client of localFirstClients) {
      const response = await pull('binary', client);
      expect(response.status).toBe(409);
      const result = (await response.json()) as { details?: { items?: Array<{ code: string }> } };
      expect(result.details?.items?.some((item) => item.code === 'UNSUPPORTED_BINARY_RULESET')).toBe(true);
    }
    expect(fetchCalls).toBe(0);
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

  it('serves a pinned snapshot publication from its snapshot and fails closed once the pin is invalidated', async () => {
    const snapshotUrl = 'https://example.com/rules/pinned-a.yaml';
    const liveUrl = 'https://example.com/rules/pinned-b.yaml';
    const pinnedTemplateId = 'tpl-pinned';
    const pinnedGroup = (): AppCard['group'] => ({ type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] });
    const makePinnedBody = (matchers: Matcher[]): TemplateBody => ({
      slots: [],
      pools: [],
      complexity: 'advanced',
      cardLibrary: 'v2',
      emojiPrefix: false,
      cards: [{ cardId: 'card-pinned-main', enabled: true }],
      embeddedCards: [
        {
          id: 'card-pinned-main',
          slug: 'card-pinned-main',
          name: 'Pinned main',
          category: 'other',
          stage: 'app',
          group: pinnedGroup(),
          matchers,
        },
      ],
      groupMode: 'select',
      final: { kind: 'builtin', id: 'DIRECT' },
      output: 'full',
      dns: { mode: 'fake-ip' },
      modules: [],
    });
    const snapshotBody = makePinnedBody([
      { kind: 'remote', url: snapshotUrl, behavior: 'domain', format: 'yaml' },
      { kind: 'geosite', name: 'openai' },
    ]);
    const liveBody = makePinnedBody([
      { kind: 'remote', url: liveUrl, behavior: 'domain', format: 'yaml' },
      { kind: 'geosite', name: 'anthropic' },
    ]);

    const repos = createRepositories(env.DB);
    const timestamp = nowIso();
    await repos.templates.create({
      id: pinnedTemplateId,
      slug: pinnedTemplateId,
      name: 'Pinned template',
      description: '',
      baseKind: 'blank',
      baseSourceUrl: null,
      baseBody: JSON.stringify(snapshotBody),
      overlay: '[]',
      currentVersion: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await repos.snapshots.insert({
      id: 'snap-pinned-a',
      kind: 'template',
      objectId: pinnedTemplateId,
      createdAt: timestamp,
      reason: 'save',
      summary: '',
      body: JSON.stringify(snapshotBody),
      pinned: 0,
    });
    await repos.publications.create({
      id: 'pub-pinned-public',
      slug: 'pub-pinned-public',
      templateId: pinnedTemplateId,
      pinnedSnapshotId: 'snap-pinned-a',
      clients: JSON.stringify(['mihomo']),
      access: 'public',
      output: 'full',
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    const geositeUrl = buildMetacubexGeositeListUrl('openai');
    upstream = (url) => {
      if (url === geositeUrl) return new Response('openai.com\n+.openai.com\n', { status: 200 });
      if (url.includes('pinned-a.yaml')) return new Response('payload:\n  - pinned-a.example.com\n', { status: 200 });
      if (url.includes('pinned-b.yaml')) return new Response('payload:\n  - pinned-b.example.com\n', { status: 200 });
      return new Response('not found', { status: 404 });
    };

    const snapshotHash = await hashFor(snapshotUrl);
    const liveHash = await hashFor(liveUrl);

    const pinned = await app.request('/sub/remote/' + snapshotHash + '/loon', {}, env);
    expect(pinned.status).toBe(200);
    expect(fetchCalls).toBe(1);
    expect(await pinned.text()).toContain('pinned-a.example.com');

    // The live template body moves to a different remote URL + GeoSite afterwards.
    await database
      .prepare('UPDATE templates SET base_body = ? WHERE id = ?')
      .bind(JSON.stringify(liveBody), pinnedTemplateId)
      .run();

    const pinnedAfterEdit = await app.request('/sub/remote/' + snapshotHash + '/loon', {}, env);
    expect(pinnedAfterEdit.status).toBe(200);
    expect(await pinnedAfterEdit.text()).toContain('pinned-a.example.com');

    const liveOnPublicRoute = await app.request('/sub/remote/' + liveHash + '/loon', {}, env);
    expect(liveOnPublicRoute.status).toBe(404);

    const pinnedGeosite = await app.request('/rules/geosite-openai-loon.list', {}, env);
    expect(pinnedGeosite.status).toBe(200);
    expect(await pinnedGeosite.text()).toContain('openai.com');

    const beforeLiveGeosite = fetchCalls;
    const liveGeosite = await app.request('/rules/geosite-anthropic-loon.list', {}, env);
    expect(liveGeosite.status).toBe(404);
    expect(fetchCalls).toBe(beforeLiveGeosite);

    // Same template, different pins: the hosted allowlist must resolve each pin from its own
    // snapshot body instead of reusing the first publication body cached for the template id.
    await repos.snapshots.insert({
      id: 'snap-pinned-b',
      kind: 'template',
      objectId: pinnedTemplateId,
      createdAt: nowIso(),
      reason: 'save',
      summary: '',
      body: JSON.stringify(liveBody),
      pinned: 0,
    });
    await repos.publications.create({
      id: 'pub-pinned-token',
      slug: 'pub-pinned-token',
      templateId: pinnedTemplateId,
      pinnedSnapshotId: 'snap-pinned-b',
      clients: JSON.stringify(['mihomo']),
      access: 'token',
      output: 'full',
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    const tokenPinnedLive = await app.request('/sub/' + env.RULE_TOKEN + '/remote/' + liveHash + '/loon', {}, env);
    expect(tokenPinnedLive.status).toBe(200);
    expect(await tokenPinnedLive.text()).toContain('pinned-b.example.com');

    const tokenPinnedSnapshot = await app.request(
      '/sub/' + env.RULE_TOKEN + '/remote/' + snapshotHash + '/loon',
      {},
      env,
    );
    expect(tokenPinnedSnapshot.status).toBe(200);
    expect(await tokenPinnedSnapshot.text()).toContain('pinned-a.example.com');

    const publicStillSnapshot = await app.request('/sub/remote/' + snapshotHash + '/loon', {}, env);
    expect(publicStillSnapshot.status).toBe(200);
    const tokenOnlyUrlOnPublicRoute = await app.request('/sub/remote/' + liveHash + '/loon', {}, env);
    expect(tokenOnlyUrlOnPublicRoute.status).toBe(404);

    // Simulates a pruned pin: the pinned snapshot no longer resolves as a template snapshot.
    await database.prepare('UPDATE snapshots SET kind = ? WHERE id = ?').bind('pruned', 'snap-pinned-a').run();

    const beforeInvalidated = fetchCalls;
    const invalidatedRemote = await app.request('/sub/remote/' + snapshotHash + '/loon', {}, env);
    expect(invalidatedRemote.status).toBe(404);
    const invalidatedGeosite = await app.request('/rules/geosite-openai-loon.list', {}, env);
    expect(invalidatedGeosite.status).toBe(404);
    expect(fetchCalls).toBe(beforeInvalidated);

    // An invalidated pin contributes nothing at all: it never falls back to the live body.
    const noLiveFallback = await app.request('/sub/remote/' + liveHash + '/loon', {}, env);
    expect(noLiveFallback.status).toBe(404);
    expect(fetchCalls).toBe(beforeInvalidated);
  });

  it('registers a rule-only fragment source only while its target main card is active', async () => {
    const enabledFragmentUrl = 'https://example.com/rules/fragment-enabled.list';
    const disabledFragmentUrl = 'https://example.com/rules/fragment-disabled.list';
    const orphanFragmentUrl = 'https://example.com/rules/fragment-orphan.list';

    const fragGroup = (): AppCard['group'] => ({ type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] });
    type FragmentFlags = { hidden?: boolean; ruleOnly?: boolean; targetCardId?: string };
    const fragCard = (id: string, matchers: Matcher[], flags: FragmentFlags = {}): AppCard => ({
      id,
      slug: id,
      name: id,
      category: 'other',
      stage: 'app',
      group: fragGroup(),
      matchers,
      ...(flags.hidden === undefined ? {} : { hidden: flags.hidden }),
      ...(flags.ruleOnly === undefined ? {} : { ruleOnly: flags.ruleOnly }),
      ...(flags.targetCardId === undefined ? {} : { targetCardId: flags.targetCardId }),
    });
    const makeFragmentBody = (embeddedCards: AppCard[], cards: TemplateBody['cards']): TemplateBody => ({
      slots: [],
      pools: [],
      complexity: 'advanced',
      cardLibrary: 'v2',
      emojiPrefix: false,
      cards,
      embeddedCards,
      groupMode: 'select',
      final: { kind: 'builtin', id: 'DIRECT' },
      output: 'full',
      dns: { mode: 'fake-ip' },
      modules: [],
    });
    const seedFragmentPublication = async (key: string, body: TemplateBody): Promise<void> => {
      const repos = createRepositories(env.DB);
      const timestamp = nowIso();
      await repos.templates.create({
        id: 'tpl-' + key,
        slug: 'tpl-' + key,
        name: 'Template ' + key,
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
        id: 'pub-' + key,
        slug: 'pub-' + key,
        templateId: 'tpl-' + key,
        clients: JSON.stringify(['mihomo']),
        access: 'public',
        output: 'full',
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    };

    await seedFragmentPublication(
      'frag-ok',
      makeFragmentBody(
        [
          fragCard('frag-main', []),
          fragCard(
            'frag-live',
            [
              { kind: 'remote', url: enabledFragmentUrl, behavior: 'domain', format: 'text' },
              { kind: 'geosite', name: 'fragenabled' },
            ],
            { hidden: true, ruleOnly: true, targetCardId: 'frag-main' },
          ),
        ],
        [
          { cardId: 'frag-main', enabled: true },
          { cardId: 'frag-live', enabled: true },
        ],
      ),
    );
    await seedFragmentPublication(
      'frag-off',
      makeFragmentBody(
        [
          fragCard('frag-main-off', []),
          fragCard(
            'frag-off',
            [
              { kind: 'remote', url: disabledFragmentUrl, behavior: 'domain', format: 'text' },
              { kind: 'geosite', name: 'fragdisabled' },
            ],
            { hidden: true, ruleOnly: true, targetCardId: 'frag-main-off' },
          ),
        ],
        [
          { cardId: 'frag-main-off', enabled: false },
          { cardId: 'frag-off', enabled: true },
        ],
      ),
    );
    await seedFragmentPublication(
      'frag-orphan',
      makeFragmentBody(
        [
          fragCard(
            'frag-orphan',
            [
              { kind: 'remote', url: orphanFragmentUrl, behavior: 'domain', format: 'text' },
              { kind: 'geosite', name: 'fragorphan' },
            ],
            { hidden: true, ruleOnly: true, targetCardId: 'frag-absent-main' },
          ),
        ],
        [{ cardId: 'frag-orphan', enabled: true }],
      ),
    );

    const enabledGeositeUrl = buildMetacubexGeositeListUrl('fragenabled');
    upstream = (url) =>
      url.includes('fragment-enabled.list') || url === enabledGeositeUrl
        ? new Response('fragenabled.com\n+.fragenabled.com\n', { status: 200 })
        : new Response('not found', { status: 404 });

    const enabledHash = await hashFor(enabledFragmentUrl);
    const enabledFragment = await app.request('/sub/remote/' + enabledHash + '/loon', {}, env);
    expect(enabledFragment.status).toBe(200);
    expect(fetchCalls).toBe(1);
    expect(await enabledFragment.text()).toContain('fragenabled.com');

    const enabledGeosite = await app.request('/rules/geosite-fragenabled-loon.list', {}, env);
    expect(enabledGeosite.status).toBe(200);
    expect(await enabledGeosite.text()).toContain('fragenabled.com');

    // Disabled target and missing target: the fragment emits no rules, so nothing is registered.
    const beforeInactiveFragments = fetchCalls;
    const disabledHash = await hashFor(disabledFragmentUrl);
    const disabledFragment = await app.request('/sub/remote/' + disabledHash + '/loon', {}, env);
    expect(disabledFragment.status).toBe(404);
    const disabledGeosite = await app.request('/rules/geosite-fragdisabled-loon.list', {}, env);
    expect(disabledGeosite.status).toBe(404);

    const orphanHash = await hashFor(orphanFragmentUrl);
    const orphanFragment = await app.request('/sub/remote/' + orphanHash + '/loon', {}, env);
    expect(orphanFragment.status).toBe(404);
    const orphanGeosite = await app.request('/rules/geosite-fragorphan-loon.list', {}, env);
    expect(orphanGeosite.status).toBe(404);
    expect(fetchCalls).toBe(beforeInactiveFragments);
  });

  it('refuses inherited object members as client formats without making any outbound request', async () => {
    const sourceUrl = 'https://example.com/rules/format-probe.yaml';
    const cardId = await seedCard('format-probe', [
      { kind: 'remote', url: sourceUrl, behavior: 'domain', format: 'yaml' },
    ]);
    await seedPublication('format-probe', cardId, 'public');

    upstream = () => new Response('payload:\n  - probe.example.com\n', { status: 200 });

    const hash = await hashFor(sourceUrl);
    for (const clientFormat of ['__proto__', 'toString', 'constructor', 'hasOwnProperty', 'unknown-format']) {
      const beforeProbe = fetchCalls;
      const probed = await app.request('/sub/remote/' + hash + '/' + clientFormat, {}, env);
      expect(probed.status).toBe(404);
      expect(fetchCalls).toBe(beforeProbe);
    }

    const supported = await app.request('/sub/remote/' + hash + '/loon', {}, env);
    expect(supported.status).toBe(200);
    expect(fetchCalls).toBe(1);
    expect(await supported.text()).toContain('probe.example.com');
  });
});
