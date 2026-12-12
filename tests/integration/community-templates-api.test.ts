import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setCommunityFetchForTest } from '../../src/application/templates';
import { getBackupData, importBackupWithMetadata, validateBackupPayload } from '../../src/application/backup';
import { createRepositories } from '../../src/data/repositories';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { createApp } from '../../src/server/app';
import type { TemplateRecord } from '../../src/shared/schemas/template';
import type { Env } from '../../src/types';

const SAMPLE_INI_V1 = [
  '[custom]',
  'ruleset=🎯 全球直连,https://example.com/direct.list',
  'ruleset=🤖 AI,https://example.com/ai-v1.list',
  'ruleset=🎮 游戏,https://example.com/game-v1.list',
  'ruleset=🐟 漏网之鱼,[]FINAL',
  'custom_proxy_group=🚀 节点选择`select`[]♻️ 自动选择`[]DIRECT',
  'custom_proxy_group=♻️ 自动选择`url-test`.*`https://www.gstatic.com/generate_204`300,,50',
  'custom_proxy_group=🎯 全球直连`select`[]DIRECT',
  'custom_proxy_group=🤖 AI`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🎮 游戏`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🐟 漏网之鱼`select`[]🚀 节点选择`[]DIRECT',
].join('\n');

const SAMPLE_INI_V2 = [
  '[custom]',
  'ruleset=🎯 全球直连,https://example.com/direct.list',
  'ruleset=🤖 AI,https://example.com/ai-v2.list',
  'ruleset=🎮 游戏,https://example.com/game-v1.list',
  'ruleset=🎬 流媒体,https://example.com/media-v2.list',
  'ruleset=🐟 漏网之鱼,[]FINAL',
  'custom_proxy_group=🚀 节点选择`select`[]♻️ 自动选择`[]DIRECT',
  'custom_proxy_group=♻️ 自动选择`url-test`.*`https://www.gstatic.com/generate_204`300,,50',
  'custom_proxy_group=🎯 全球直连`select`[]DIRECT',
  'custom_proxy_group=🤖 AI`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🎮 游戏`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🎬 流媒体`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🐟 漏网之鱼`select`[]🚀 节点选择`[]DIRECT',
].join('\n');

const SAMPLE_INI_V3_REMOVES_GAME = [
  '[custom]',
  'ruleset=🎯 全球直连,https://example.com/direct.list',
  'ruleset=🤖 AI,https://example.com/ai-v3.list',
  'ruleset=🎬 流媒体,https://example.com/media-v2.list',
  'ruleset=🐟 漏网之鱼,[]FINAL',
  'custom_proxy_group=🚀 节点选择`select`[]♻️ 自动选择`[]DIRECT',
  'custom_proxy_group=♻️ 自动选择`url-test`.*`https://www.gstatic.com/generate_204`300,,50',
  'custom_proxy_group=🎯 全球直连`select`[]DIRECT',
  'custom_proxy_group=🤖 AI`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🎬 流媒体`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🐟 漏网之鱼`select`[]🚀 节点选择`[]DIRECT',
].join('\n');

type Harness = {
  env: Env;
  adapter: SqliteDatabaseAdapter;
  app: ReturnType<typeof createApp>;
  adminRequest: (path: string, init?: RequestInit) => Promise<Response>;
  cleanup: () => Promise<void>;
};

async function createTestHarness(): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), 'private-rules-community-'));
  const adapter = new SqliteDatabaseAdapter(join(dir, 'test.db'));
  await migrateSqliteDatabase(adapter);

  const env: Env = {
    DB: adapter,
    ASSETS: { fetch: async () => new Response('<html></html>') },
    ADMIN_PASSWORD: 'admin-password',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef',
    BASE_URL: 'https://rules.example.com',
    RUNTIME: 'node',
  };

  const app = createApp();
  const login = await app.request(
    '/api/auth/login',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://rules.example.com' },
      body: JSON.stringify({ password: 'admin-password' }),
    },
    env,
  );
  if (login.status !== 200) {
    throw new Error(`Login failed: ${login.status}`);
  }
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

  const adminRequest = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('cookie', cookie);
    const method = (init.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      headers.set('origin', 'https://rules.example.com');
      if (!headers.has('content-type')) {
        headers.set('content-type', 'application/json');
      }
    }
    return app.request(path, { ...init, headers }, env);
  };

  return {
    env,
    adapter,
    app,
    adminRequest,
    cleanup: async () => {
      setCommunityFetchForTest(env, null);
      adapter.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe('Community templates & upstream sync APIs', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it.skipIf(!process.env.NATIVE_SOURCE_AUDIT)(
    'audits pinned community files through preview, atomic create and same-client output',
    async () => {
      const sources = JSON.parse(await readFile(process.env.NATIVE_SOURCE_AUDIT!, 'utf8')) as Array<{
        catalogId: string;
        client: string;
        path: string;
      }>;
      const h = await createTestHarness();
      cleanups.push(h.cleanup);
      for (const source of sources) {
        const content = await readFile(source.path, 'utf8');
        setCommunityFetchForTest(h.env, {
          resolveDns: async () => ['93.184.216.34'],
          fetchImpl: async () => new Response(content),
        });
        const preview = await h.adminRequest('/api/community-templates/preview', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ catalogId: source.catalogId }),
        });
        expect(preview.status, source.catalogId).toBe(200);
        const data = (await preview.json()) as {
          source: { contentHash: string };
          report: { native: { remoteCount: number }; items: Array<{ severity: string; code: string }> };
        };
        expect(
          data.report.items.filter(({ severity }) => severity === 'block'),
          source.catalogId,
        ).toEqual([]);
        const created = await h.adminRequest('/api/templates/from-community', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ catalogId: source.catalogId, expectedContentHash: data.source.contentHash }),
        });
        expect(created.status, source.catalogId).toBe(201);
        const { template } = (await created.json()) as { template: { id: string } };
        const compiled = await h.adminRequest(`/api/templates/${template.id}/preview?client=${source.client}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ output: 'full', experimentalFullConfig: true }),
        });
        expect(compiled.status, source.catalogId).toBe(200);
        const rendered = (await compiled.json()) as {
          preview: {
            content: string;
            report: { items: Array<{ severity: string; code: string }>; ruleConversions: Array<{ mode: string }> };
          };
        };
        expect(rendered.preview.content.length, source.catalogId).toBeGreaterThan(100);
        expect(
          rendered.preview.report.ruleConversions.filter(({ mode }) => mode === 'remote-reference'),
          source.catalogId,
        ).toHaveLength(data.report.native.remoteCount);
        expect(
          rendered.preview.report.items.filter(({ severity }) => severity === 'error'),
          source.catalogId,
        ).toEqual([]);
        expect(
          rendered.preview.report.items.filter(({ code }) =>
            ['UNSUPPORTED_REMOTE_FORMAT', 'URL_PROFILE_INLINE_LIMIT'].includes(code),
          ),
          source.catalogId,
        ).toEqual([]);
      }
      const backup = await getBackupData(h.env, { includeSnapshots: true });
      expect(validateBackupPayload(backup).summary.valid).toBe(true);
      const restored = await createTestHarness();
      cleanups.push(restored.cleanup);
      await importBackupWithMetadata(restored.env, backup);
      const templates = await createRepositories(restored.env.DB).templates.listAll();
      expect(templates).toHaveLength(sources.length);
      expect(templates.every((template) => template.baseBody.importOrigin?.contentHash)).toBe(true);
    },
  );

  it.each([
    {
      client: 'quantumult-x',
      format: 'quantumult-x-conf',
      policy: '[policy]\nstatic=A, DIRECT\nstatic=B, REJECT',
      local: '[filter_local]',
      prefix: 'HOST',
    },
    {
      client: 'loon',
      format: 'loon-conf',
      policy: '[Proxy Group]\nA=select,DIRECT\nB=select,REJECT',
      local: '[Rule]',
      prefix: 'DOMAIN',
    },
  ])(
    'imports $client from a matching preview hash and preserves ordered rule targets',
    async ({ client, format, policy, local, prefix }) => {
      const h = await createTestHarness();
      cleanups.push(h.cleanup);
      const content = `${policy}\n${local}\n${prefix},a.example,A\n${prefix},b.example,B\n${prefix},c.example,A\nFINAL,DIRECT`;
      const headers = { 'content-type': 'application/json' };
      const requestImport = (json: Record<string, unknown>) =>
        h.adminRequest('/api/templates/import', {
          method: 'POST',
          headers,
          body: JSON.stringify({ format, content, ...json }),
        });
      const preview = await requestImport({ save: false });
      expect(preview.status).toBe(200);
      const { imported } = (await preview.json()) as {
        imported: { report: { native: { contentHash: string }; items: Array<{ severity: string }> } };
      };
      expect(imported.report.items.filter(({ severity }) => severity === 'block')).toEqual([]);
      expect(imported.report.native.contentHash).toMatch(/^[a-f0-9]{64}$/);
      const changed = await requestImport({
        save: true,
        content: content.replace('a.example', 'changed.example'),
        expectedContentHash: imported.report.native.contentHash,
      });
      expect(changed.status).toBe(409);
      expect(await createRepositories(h.env.DB).templates.listAll()).toHaveLength(0);
      const saved = await requestImport({ save: true, expectedContentHash: imported.report.native.contentHash });
      expect(saved.status).toBe(201);
      const body = (await saved.json()) as { template: { id: string; baseKind: string } };
      expect(body.template.baseKind).toBe(format);
      const compiled = await h.adminRequest(`/api/templates/${body.template.id}/preview?client=${client}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ output: 'full', experimentalFullConfig: true }),
      });
      expect(compiled.status).toBe(200);
      const { preview: rendered } = (await compiled.json()) as { preview: { content: string } };
      const routes = rendered.content.split('\n').map((line) => line.split(',').map((value) => value.trim()));
      expect(
        routes
          .filter(([, host]) => /^[abc]\.example$/.test(host ?? ''))
          .map(([type, ...rest]) => [type.toUpperCase(), ...rest]),
      ).toEqual([
        [prefix, 'a.example', 'A'],
        [prefix, 'b.example', 'B'],
        [prefix, 'c.example', 'A'],
      ]);
    },
  );

  it('lists only matching native targets and keeps unapproved reference actions offline', async () => {
    const h = await createTestHarness();
    cleanups.push(h.cleanup);
    let outbound = 0;
    setCommunityFetchForTest(h.env, {
      resolveDns: async () => {
        outbound++;
        return [];
      },
      fetchImpl: async () => {
        outbound++;
        throw new Error('Unexpected outbound request');
      },
    });
    const catalog = await h.adminRequest(
      '/api/community-templates?app=quantumult-x&sourceClass=remote&capability=browse',
    );
    expect(catalog.status).toBe(200);
    const { items } = (await catalog.json()) as { items: Array<{ id: string }> };
    expect(items.map(({ id }) => id)).toEqual(['lane-quantumult-x', 'lonecoding-qx-recommended']);
    for (const endpoint of ['/api/community-templates/preview', '/api/templates/from-community']) {
      const response = await h.adminRequest(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ catalogId: 'lane-egern' }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'COMMUNITY_LINK_ONLY' });
    }
    expect(outbound).toBe(0);
  });

  it('lists and filters community catalog, rejects link-only preview, and previews importable entry without DB writes', async () => {
    const h = await createTestHarness();
    cleanups.push(h.cleanup);

    // 1. GET /api/community-templates with filters
    const listRes = await h.adminRequest('/api/community-templates?source=acl4ssr&tier=simple&mode=select');
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { items: Array<{ id: string }>; total: number };
    expect(listJson.items.some((item) => item.id === 'acl4ssr-online-mini')).toBe(true);

    // Empty query parameters are accepted
    const allRes = await h.adminRequest('/api/community-templates?source=&tier=&mode=');
    expect(allRes.status).toBe(200);
    const allJson = (await allRes.json()) as { items: Array<{ id: string }>; total: number };
    expect(allJson.total).toBeGreaterThan(5);

    // 2. POST /api/community-templates/preview rejects link-only entry
    const linkOnlyRes = await h.adminRequest('/api/community-templates/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ catalogId: 'mihomo-yamls-general-config' }),
    });
    expect(linkOnlyRes.status).toBe(400);
    const linkOnlyJson = (await linkOnlyRes.json()) as { ok: false; code: string; details?: { browseUrl?: string } };
    expect(linkOnlyJson.code).toBe('COMMUNITY_LINK_ONLY');
    expect(linkOnlyJson.details?.browseUrl).toContain('github.com');

    // 3. POST /api/community-templates/preview fetches via githubMirrorUrl + safeFetch and does not persist
    await createRepositories(h.env.DB).settings.save({
      githubMirrorUrl: 'https://cdn.jsdelivr.net',
    });

    const fetchedUrls: string[] = [];
    setCommunityFetchForTest(h.env, {
      resolveDns: async () => ['93.184.216.34'],
      fetchImpl: async (input) => {
        fetchedUrls.push(String(input));
        return new Response(SAMPLE_INI_V1, {
          status: 200,
          headers: { etag: '"v1-etag"' },
        });
      },
    });

    const previewRes = await h.adminRequest('/api/community-templates/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ catalogId: 'acl4ssr-online-mini' }),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      source: { fetchedUrl: string; license?: string; etag?: string };
      summary: { groupCount: number; ruleSourceCount: number; poolCount: number };
    };
    expect(fetchedUrls[0]).toContain('cdn.jsdelivr.net/gh/ACL4SSR/ACL4SSR@master');
    expect(previewJson.source.license).toBe('CC-BY-SA-4.0');
    expect(previewJson.source.etag).toBe('"v1-etag"');
    expect(previewJson.summary.groupCount).toBeGreaterThanOrEqual(4);
    expect(previewJson.summary.ruleSourceCount).toBeGreaterThanOrEqual(3);

    const templatesAfterPreview = await createRepositories(h.env.DB).templates.listAll();
    expect(templatesAfterPreview).toHaveLength(0);
  });

  it('returns a distinct, sanitized DNS failure when a community source cannot be resolved', async () => {
    const h = await createTestHarness();
    cleanups.push(h.cleanup);
    let fetchCalled = false;
    setCommunityFetchForTest(h.env, {
      resolveDns: async () => {
        throw new Error('raw resolver details');
      },
      fetchImpl: async () => {
        fetchCalled = true;
        return new Response('unexpected');
      },
    });

    const response = await h.adminRequest('/api/community-templates/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ catalogId: 'acl4ssr-online-mini' }),
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      code: 'UPSTREAM_FAILED',
      error: '无法解析远程来源域名。',
      details: { reasonCode: 'DNS_LOOKUP_FAILED' },
    });
    expect(fetchCalled).toBe(false);
  });

  it('creates template from community, checks upstream (304 / update / error / 206), syncs with rebase, and manages modifications', async () => {
    const h = await createTestHarness();
    cleanups.push(h.cleanup);

    let mode: 'v1' | '304' | 'v2' | 'error' | '206' = 'v1';
    const seenIfNoneMatch: Array<string | null> = [];

    setCommunityFetchForTest(h.env, {
      resolveDns: async () => ['93.184.216.34'],
      fetchImpl: async (_input, init) => {
        const headers = new Headers(init?.headers);
        seenIfNoneMatch.push(headers.get('if-none-match'));
        if (mode === '304') {
          return new Response(null, { status: 304 });
        }
        if (mode === '206') {
          return new Response('partial', { status: 206 });
        }
        if (mode === 'error') {
          return new Response('upstream down', { status: 503 });
        }
        if (mode === 'v2') {
          return new Response(SAMPLE_INI_V2, { status: 200, headers: { etag: '"v2-etag"' } });
        }
        return new Response(SAMPLE_INI_V1, { status: 200, headers: { etag: '"v1-etag"' } });
      },
    });

    // Reject HTTP 206 on preview & from-community
    mode = '206';
    const preview206Res = await h.adminRequest('/api/community-templates/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ catalogId: 'acl4ssr-online-mini' }),
    });
    expect(preview206Res.status).toBe(502);

    // 1. POST /api/templates/from-community
    mode = 'v1';
    const createRes = await h.adminRequest('/api/templates/from-community', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ catalogId: 'acl4ssr-online-mini', name: 'My Community Mini' }),
    });
    expect(createRes.status).toBe(201);
    const createJson = (await createRes.json()) as {
      template: TemplateRecord;
      resolvedBody: TemplateRecord['baseBody'];
    };
    const tpl = createJson.template;
    expect(tpl.baseKind).toBe('acl4ssr-ini');
    expect(tpl.overlay).toEqual([]);
    expect((tpl.baseBody.embeddedCards ?? []).length).toBeGreaterThan(0);
    expect(tpl.upstreamMeta).toMatchObject({
      catalogId: 'acl4ssr-online-mini',
      author: 'ACL4SSR',
      license: 'CC-BY-SA-4.0',
      format: 'acl4ssr-ini',
      etag: '"v1-etag"',
      lastSyncStatus: 'ok',
      hasUpdate: false,
    });
    const initialSyncedAt = tpl.upstreamMeta?.lastSyncedAt;
    expect(initialSyncedAt).toBeTruthy();

    // Global app_cards table must NOT be polluted by community template cards
    const globalCards = await createRepositories(h.env.DB).cards.listAll();
    expect(globalCards).toHaveLength(0);

    // 2. Apply user overlay (disable game group, toggle emojiPrefix, toggle groupMode)
    const gameCardId = tpl.baseBody.embeddedCards!.find((c) => c.name.includes('游戏'))!.id;
    const aiCardId = tpl.baseBody.embeddedCards!.find((c) => c.name.includes('AI'))!.id;
    const userOverlay = [
      { op: 'setCardEnabled', cardId: gameCardId, enabled: false },
      { op: 'setEmojiPrefix', emojiPrefix: false },
      { op: 'setGroupMode', groupMode: 'fallback' },
    ];
    const patchRes = await h.adminRequest(`/api/templates/${tpl.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ overlay: userOverlay }),
    });
    expect(patchRes.status).toBe(200);

    // 3. GET /api/templates/:id/modifications
    const modsRes = await h.adminRequest(`/api/templates/${tpl.id}/modifications`);
    expect(modsRes.status).toBe(200);
    const modsJson = (await modsRes.json()) as {
      total: number;
      modifications: Array<{ opIndex: number; op: string; kind: string; targetId: string; i18nKey: string }>;
    };
    expect(modsJson.total).toBe(3);
    expect(modsJson.modifications[0]).toMatchObject({
      opIndex: 0,
      op: 'setCardEnabled',
      kind: 'card',
      targetId: gameCardId,
      i18nKey: 'modifications.cardDisabled',
    });

    // 4. DELETE /api/templates/:id/modifications/:opIndex (revert groupMode at index 2)
    const delModRes = await h.adminRequest(`/api/templates/${tpl.id}/modifications/2`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
    });
    expect(delModRes.status, await delModRes.clone().text()).toBe(200);
    const delModJson = (await delModRes.json()) as {
      remainingCount: number;
      resolvedBody: TemplateRecord['baseBody'];
    };
    expect(delModJson.remainingCount).toBe(2);
    expect(delModJson.resolvedBody.groupMode).toBe('select');

    // 5. POST /api/templates/:id/check-upstream -> 304 up-to-date
    mode = '304';
    const check304Res = await h.adminRequest(`/api/templates/${tpl.id}/check-upstream`, { method: 'POST' });
    expect(check304Res.status).toBe(200);
    const check304Json = (await check304Res.json()) as {
      status: string;
      hasUpdate: boolean;
      upstreamMeta: { lastSyncStatus: string };
    };
    expect(seenIfNoneMatch.at(-1)).toBe('"v1-etag"');
    expect(check304Json.status).toBe('up-to-date');
    expect(check304Json.hasUpdate).toBe(false);
    expect(check304Json.upstreamMeta.lastSyncStatus).toBe('up-to-date');

    // 6. POST /api/templates/:id/check-upstream -> 206 partial treated as error, preserves lastSyncedAt
    mode = '206';
    const check206Res = await h.adminRequest(`/api/templates/${tpl.id}/check-upstream`, { method: 'POST' });
    expect(check206Res.status).toBe(200);
    const check206Json = (await check206Res.json()) as {
      status: string;
      errorCode: string;
      upstreamMeta: { lastSyncStatus: string; lastSyncErrorCode: string; lastSyncedAt?: string };
    };
    expect(check206Json.status).toBe('error');
    expect(check206Json.errorCode).toBe('UPSTREAM_HTTP_206');
    expect(check206Json.upstreamMeta.lastSyncedAt).toBe(initialSyncedAt);

    // 7. POST /api/templates/:id/check-upstream -> 503 error preserves lastSyncedAt
    mode = 'error';
    const checkErrRes = await h.adminRequest(`/api/templates/${tpl.id}/check-upstream`, { method: 'POST' });
    expect(checkErrRes.status).toBe(200);
    const checkErrJson = (await checkErrRes.json()) as {
      status: string;
      errorCode: string;
      upstreamMeta: { lastSyncStatus: string; lastSyncErrorCode: string; lastSyncedAt?: string };
    };
    expect(checkErrJson.status).toBe('error');
    expect(checkErrJson.errorCode).toBe('UPSTREAM_HTTP_503');
    expect(checkErrJson.upstreamMeta.lastSyncStatus).toBe('error');
    expect(checkErrJson.upstreamMeta.lastSyncErrorCode).toBe('UPSTREAM_HTTP_503');
    expect(checkErrJson.upstreamMeta.lastSyncedAt).toBe(initialSyncedAt);

    // 8. POST /api/templates/:id/check-upstream -> v2 update available (without overwriting template)
    mode = 'v2';
    const checkV2Res = await h.adminRequest(`/api/templates/${tpl.id}/check-upstream`, { method: 'POST' });
    expect(checkV2Res.status).toBe(200);
    const checkV2Json = (await checkV2Res.json()) as {
      status: string;
      hasUpdate: boolean;
      diff: { addedCards: string[]; modifiedCards: string[] };
      conflicts: Array<{ targetId: string }>;
    };
    expect(checkV2Json.status).toBe('update-available');
    expect(checkV2Json.hasUpdate).toBe(true);
    expect(checkV2Json.diff.addedCards.length).toBeGreaterThan(0);
    expect(checkV2Json.diff.modifiedCards).toContain(aiCardId);
    expect(checkV2Json.conflicts).toEqual([]);

    // 9. POST /api/templates/:id/sync-upstream -> rebases, preserves user overlay, adds new upstream card
    const syncRes = await h.adminRequest(`/api/templates/${tpl.id}/sync-upstream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as {
      applied: boolean;
      template: TemplateRecord;
      resolvedBody: TemplateRecord['baseBody'];
      upstreamMeta: { etag?: string; hasUpdate?: boolean; lastSyncStatus?: string };
    };
    expect(syncJson.applied).toBe(true);
    expect(syncJson.upstreamMeta.etag).toBe('"v2-etag"');
    expect(syncJson.upstreamMeta.hasUpdate).toBe(false);
    expect(syncJson.upstreamMeta.lastSyncStatus).toBe('ok');
    expect(syncJson.template.overlay).toHaveLength(2);
    expect(syncJson.resolvedBody.cards.find((c) => c.cardId === gameCardId)?.enabled).toBe(false);
    expect(syncJson.resolvedBody.emojiPrefix).toBe(false);
    expect((syncJson.resolvedBody.embeddedCards ?? []).some((c) => c.name.includes('流媒体'))).toBe(true);
  });

  it('blocks sync-upstream persistence on partial resolutions, unrelated resolutions, and invalid retargets', async () => {
    const h = await createTestHarness();
    cleanups.push(h.cleanup);

    let upstreamText = SAMPLE_INI_V1;
    setCommunityFetchForTest(h.env, {
      resolveDns: async () => ['93.184.216.34'],
      fetchImpl: async () => new Response(upstreamText, { status: 200, headers: { etag: '"etag-1"' } }),
    });

    const createRes = await h.adminRequest('/api/templates/from-community', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ catalogId: 'acl4ssr-online-mini', name: 'Conflict Guard' }),
    });
    expect(createRes.status).toBe(201);
    const { template: tpl } = (await createRes.json()) as { template: TemplateRecord };

    const aiCardId = tpl.baseBody.embeddedCards!.find((c) => c.name.includes('AI'))!.id;
    const gameCardId = tpl.baseBody.embeddedCards!.find((c) => c.name.includes('游戏'))!.id;

    // Two user ops that will conflict when V3 updates AI and removes 游戏:
    // op 0: setCardEnabled on AI (UPSTREAM_MODIFIED)
    // op 1: setCardEnabled on 游戏 (TARGET_MISSING)
    // op 2: setEmojiPrefix (no conflict)
    const patchRes = await h.adminRequest(`/api/templates/${tpl.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        overlay: [
          { op: 'setCardEnabled', cardId: aiCardId, enabled: false },
          { op: 'setCardEnabled', cardId: gameCardId, enabled: false },
          { op: 'setEmojiPrefix', emojiPrefix: false },
        ],
      }),
    });
    expect(patchRes.status).toBe(200);

    upstreamText = SAMPLE_INI_V3_REMOVES_GAME;

    // Case A: Only resolve op 0 (keep AI), leaving op 1 (TARGET_MISSING) unresolved
    const partialRes = await h.adminRequest(`/api/templates/${tpl.id}/sync-upstream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resolutions: [{ opIndex: 0, action: 'keep' }] }),
    });
    expect(partialRes.status).toBe(200);
    const partialJson = (await partialRes.json()) as {
      applied: boolean;
      hasConflicts: boolean;
      conflicts: Array<{ opIndex: number }>;
    };
    expect(partialJson.applied).toBe(false);
    expect(partialJson.hasConflicts).toBe(true);
    expect(partialJson.conflicts.length).toBeGreaterThanOrEqual(1);

    // Case B: Unrelated resolution (op 2) must NOT mask conflicts on op 0 / op 1
    const unrelatedRes = await h.adminRequest(`/api/templates/${tpl.id}/sync-upstream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resolutions: [{ opIndex: 2, action: 'keep' }] }),
    });
    expect(unrelatedRes.status).toBe(200);
    const unrelatedJson = (await unrelatedRes.json()) as {
      applied: boolean;
      hasConflicts: boolean;
      conflicts: Array<{ opIndex: number }>;
    };
    expect(unrelatedJson.applied).toBe(false);
    expect(unrelatedJson.hasConflicts).toBe(true);
    expect(unrelatedJson.conflicts.length).toBe(2);

    // Case C: Invalid retarget (retargeting op 1 to a non-existent cardId)
    const invalidRetargetRes = await h.adminRequest(`/api/templates/${tpl.id}/sync-upstream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        resolutions: [
          { opIndex: 0, action: 'keep' },
          {
            opIndex: 1,
            action: 'retarget',
            replacement: { op: 'setCardEnabled', cardId: 'non-existent-card', enabled: false },
          },
        ],
      }),
    });
    expect(invalidRetargetRes.status).toBe(200);
    const invalidRetargetJson = (await invalidRetargetRes.json()) as { applied: boolean; hasConflicts: boolean };
    expect(invalidRetargetJson.applied).toBe(false);
    expect(invalidRetargetJson.hasConflicts).toBe(true);

    // Verify DB was NOT modified by any of the rejected sync attempts
    const afterRejected = await createRepositories(h.env.DB).templates.findById(tpl.id);
    expect(afterRejected?.overlay).toHaveLength(3);
    expect(afterRejected?.baseBody.embeddedCards?.some((c) => c.id === gameCardId)).toBe(true);
  });

  it('rolls back template state atomically when snapshot INSERT fails inside batch', async () => {
    const h = await createTestHarness();
    cleanups.push(h.cleanup);

    let upstreamText = SAMPLE_INI_V1;
    setCommunityFetchForTest(h.env, {
      resolveDns: async () => ['93.184.216.34'],
      fetchImpl: async () => new Response(upstreamText, { status: 200, headers: { etag: '"etag-v1"' } }),
    });

    const createRes = await h.adminRequest('/api/templates/from-community', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ catalogId: 'acl4ssr-online-mini', name: 'Atomic Test' }),
    });
    expect(createRes.status).toBe(201);
    const { template: before } = (await createRes.json()) as { template: TemplateRecord };

    // Fault injection: make the second statement in batch() (snapshot INSERT) fail
    const originalBatch = h.env.DB.batch.bind(h.env.DB);
    h.env.DB.batch = async (statements) => {
      if (statements.length >= 2) {
        // Replace second statement with an invalid SQL statement to trigger failure mid-batch
        const failingStmt = h.adapter.prepare('INSERT INTO non_existent_table_for_atomic_test VALUES (1)');
        return originalBatch([statements[0], failingStmt]);
      }
      return originalBatch(statements);
    };

    upstreamText = SAMPLE_INI_V2;
    const syncRes = await h.adminRequest(`/api/templates/${before.id}/sync-upstream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(syncRes.status).toBe(500);

    // Restore batch and verify template baseBody, overlay, upstreamMeta, and updatedAt are completely unchanged
    h.env.DB.batch = originalBatch;
    const after = await createRepositories(h.env.DB).templates.findById(before.id);
    expect(after).toEqual(before);
  });

  it('preserves overlay-owned cards/pools, slot & subscriptionPreview updates, and no-op overlay in simple-view PATCH', async () => {
    const h = await createTestHarness();
    cleanups.push(h.cleanup);

    setCommunityFetchForTest(h.env, {
      resolveDns: async () => ['93.184.216.34'],
      fetchImpl: async () => new Response(SAMPLE_INI_V1, { status: 200, headers: { etag: '"etag-v1"' } }),
    });

    const createRes = await h.adminRequest('/api/templates/from-community', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ catalogId: 'acl4ssr-online-mini', name: 'Simple View Separation' }),
    });
    expect(createRes.status).toBe(201);
    const { template: created } = (await createRes.json()) as { template: TemplateRecord };

    // Add an overlay-owned custom card & custom pool
    const customCardRes = await h.adminRequest('/api/cards', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Overlay Owned Card',
        category: 'other',
        stage: 'app',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [
          { kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'internal.local' } }] },
        ],
      }),
    });
    expect(customCardRes.status).toBe(201);
    const customCardJson = (await customCardRes.json()) as { card: { id: string } };
    const customCardId = customCardJson.card.id;

    await h.adminRequest(`/api/templates/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        overlay: [
          { op: 'addCard', cardId: customCardId, enabled: true },
          {
            op: 'addPool',
            pool: {
              id: 'pool-overlay-owned',
              name: 'Overlay Pool',
              sources: 'all',
              kind: 'trait',
              type: 'url-test',
              hidden: true,
            },
          },
        ],
      }),
    });

    // No-op simple-view PATCH keeps original overlay intact
    const noopRes = await h.adminRequest(`/api/templates/${created.id}/simple`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(noopRes.status).toBe(200);
    const afterNoop = await createRepositories(h.env.DB).templates.findById(created.id);
    expect(afterNoop?.overlay).toHaveLength(2);
    expect(afterNoop?.baseBody).toEqual(created.baseBody);

    // Simple-view PATCH adding a subscription slot + previewSummary preserves baseBody, overlay-owned card/pool, and reads back consistently
    const subPatchRes = await h.adminRequest(`/api/templates/${created.id}/simple`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        addSubscriptions: [
          {
            name: '机场 B',
            url: 'https://sub.example.com/airport-b',
            previewSummary: {
              nodeCount: 5,
              regions: { HK: 3, US: 2 },
              sampleNames: ['HK 1', 'HK 2', 'HK 3', 'US 1', 'US 2'],
              status: 'ok',
              checkedAt: '2026-12-03T01:00:00.000Z',
            },
          },
        ],
      }),
    });
    expect(subPatchRes.status, await subPatchRes.clone().text()).toBe(200);

    const afterSub = await createRepositories(h.env.DB).templates.findById(created.id);
    expect(afterSub?.baseBody).toEqual(created.baseBody);
    expect(afterSub?.overlay.some((op) => op.op === 'addCard' && op.cardId === customCardId)).toBe(true);
    expect(afterSub?.overlay.some((op) => op.op === 'addPool' && op.pool.id === 'pool-overlay-owned')).toBe(true);
    expect(afterSub?.overlay.some((op) => op.op === 'addSlot')).toBe(true);
    const previewOp = afterSub?.overlay.find((op) => op.op === 'setSubscriptionPreviews');
    expect(previewOp).toBeDefined();
    if (previewOp && previewOp.op === 'setSubscriptionPreviews') {
      const previews = Object.values(previewOp.subscriptionPreviews ?? {});
      expect(previews).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            nodeCount: 5,
            regions: { HK: 3, US: 2 },
            sampleNames: expect.arrayContaining(['HK 1']),
          }),
        ]),
      );
    }

    const simpleGetRes = await h.adminRequest(`/api/templates/${created.id}/simple`);
    expect(simpleGetRes.status).toBe(200);
    const simpleView = (await simpleGetRes.json()) as {
      template: { createdByWizard: boolean };
      nodes: { subscriptions: Array<{ name: string }>; nodeNames: string[] };
    };
    expect(simpleView.nodes.subscriptions.some((s) => s.name === '机场 B')).toBe(true);
    expect(simpleView.nodes.nodeNames).toContain('HK 1');
    expect(simpleView.template.createdByWizard).toBe(false);
  });

  it('preserves anchored moveCard overlay ops across unrelated simple-view PATCH and upstream card insertion', async () => {
    const h = await createTestHarness();
    cleanups.push(h.cleanup);

    const iniV1 = [
      '[custom]',
      'ruleset=🎯 全球直连,https://example.com/direct.list',
      'ruleset=🤖 AI,https://example.com/ai.list',
      'ruleset=🎮 游戏,https://example.com/game.list',
      'ruleset=🐟 漏网之鱼,[]FINAL',
      'custom_proxy_group=🚀 节点选择`select`[]DIRECT',
      'custom_proxy_group=🎯 全球直连`select`[]DIRECT',
      'custom_proxy_group=🤖 AI`select`[]🚀 节点选择`[]DIRECT',
      'custom_proxy_group=🎮 游戏`select`[]🚀 节点选择`[]DIRECT',
      'custom_proxy_group=🐟 漏网之鱼`select`[]🚀 节点选择`[]DIRECT',
    ].join('\n');

    const iniV2WithLeadingInsert = [
      '[custom]',
      'ruleset=🛡️ 广告拦截,https://example.com/ads.list',
      'ruleset=🎯 全球直连,https://example.com/direct.list',
      'ruleset=🤖 AI,https://example.com/ai.list',
      'ruleset=🎮 游戏,https://example.com/game.list',
      'ruleset=🐟 漏网之鱼,[]FINAL',
      'custom_proxy_group=🚀 节点选择`select`[]DIRECT',
      'custom_proxy_group=🛡️ 广告拦截`select`[]REJECT',
      'custom_proxy_group=🎯 全球直连`select`[]DIRECT',
      'custom_proxy_group=🤖 AI`select`[]🚀 节点选择`[]DIRECT',
      'custom_proxy_group=🎮 游戏`select`[]🚀 节点选择`[]DIRECT',
      'custom_proxy_group=🐟 漏网之鱼`select`[]🚀 节点选择`[]DIRECT',
    ].join('\n');

    let upstreamText = iniV1;
    setCommunityFetchForTest(h.env, {
      resolveDns: async () => ['93.184.216.34'],
      fetchImpl: async () => new Response(upstreamText, { status: 200, headers: { etag: '"anchor-v1"' } }),
    });

    const createRes = await h.adminRequest('/api/templates/from-community', {
      method: 'POST',
      body: JSON.stringify({ catalogId: 'acl4ssr-online-mini', name: 'Anchor Preservation' }),
    });
    expect(createRes.status).toBe(201);
    const { template: created } = (await createRes.json()) as { template: TemplateRecord };

    const directCardId = created.baseBody.embeddedCards!.find((c) => c.name.includes('全球直连'))!.id;
    const gameCardId = created.baseBody.embeddedCards!.find((c) => c.name.includes('游戏'))!.id;

    // 1. Anchor 游戏 right after 全球直连
    const anchorPatchRes = await h.adminRequest(`/api/templates/${created.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        overlay: [{ op: 'moveCard', cardId: gameCardId, afterCardId: directCardId }],
      }),
    });
    expect(anchorPatchRes.status).toBe(200);

    // 2. Perform an unrelated simple-view PATCH (add subscription slot)
    const simplePatchRes = await h.adminRequest(`/api/templates/${created.id}/simple`, {
      method: 'PATCH',
      body: JSON.stringify({
        addSubscriptions: [{ name: '订阅 1', url: 'https://sub.example.com/1' }],
      }),
    });
    expect(simplePatchRes.status, await simplePatchRes.clone().text()).toBe(200);

    const afterSimple = await createRepositories(h.env.DB).templates.findById(created.id);
    expect(afterSimple?.overlay).toEqual(
      expect.arrayContaining([{ op: 'moveCard', cardId: gameCardId, afterCardId: directCardId }]),
    );

    // 3. Upstream inserts 广告拦截 at the beginning; sync-upstream must keep 游戏 anchored after 全球直连
    upstreamText = iniV2WithLeadingInsert;
    const syncRes = await h.adminRequest(`/api/templates/${created.id}/sync-upstream`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as { applied: boolean; resolvedBody: TemplateRecord['baseBody'] };
    expect(syncJson.applied).toBe(true);

    const cardIds = syncJson.resolvedBody.cards.map((c) => c.cardId);
    const directIdx = cardIds.indexOf(directCardId);
    const gameIdx = cardIds.indexOf(gameCardId);
    expect(directIdx).toBeGreaterThanOrEqual(0);
    expect(gameIdx).toBe(directIdx + 1);
  });
});
