import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { describe, expect, it, vi } from 'vitest';
import type { DatabasePort } from '../../src/application/ports/database';
import {
  loadRemoteRulesetSource,
  REMOTE_SOURCE_CACHE_TTL_MS,
  REMOTE_SOURCE_FETCH_TIMEOUT_MS,
  type RemoteRulesetSourceOptions,
  type RemoteSourceFormat,
} from '../../src/application/remote-rulesets/source-cache';
import { migrateDatabase } from '../../src/data/migrate';
import { createRepositories } from '../../src/data/repositories';
import {
  REMOTE_RULESET_MAX_ENTRY_BYTES,
  REMOTE_RULESET_STALE_GRACE_MS,
  remoteRulesetUrlHash,
} from '../../src/data/repositories/remote-ruleset-cache';
import { D1DatabaseAdapter } from '../../src/infrastructure/database/d1/adapter';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { AppError } from '../../src/shared/errors';
import type { Env } from '../../src/types';

const T0 = Date.parse('2026-12-02T00:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const EXPIRY = new Date(T0 + REMOTE_SOURCE_CACHE_TTL_MS).toISOString();
const PUBLIC_DNS = async () => ['93.184.216.34'];

type Runtime = 'sqlite' | 'd1';

async function withDatabase(runtime: Runtime, task: (database: DatabasePort) => Promise<void>): Promise<void> {
  if (runtime === 'd1') {
    const mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: ['DB'],
    });
    try {
      await task(new D1DatabaseAdapter(await mf.getD1Database('DB')));
    } finally {
      await mf.dispose();
    }
    return;
  }
  const directory = await mkdtemp(join(tmpdir(), 'private-rules-remote-source-'));
  const database = new SqliteDatabaseAdapter(join(directory, 'source.db'));
  try {
    await task(database);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
}

function envFor(database: DatabasePort): Env {
  return { DB: database } as unknown as Env;
}

type FetchCall = { url: string; init: RequestInit | undefined };
type FetchStub = typeof fetch & { calls: FetchCall[] };

function stubFetch(handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>): FetchStub {
  const calls: FetchCall[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return handler(url, init);
  }) as FetchStub;
  fn.calls = calls;
  return fn;
}

function headerValue(init: RequestInit | undefined, name: string): string | undefined {
  const headers = init?.headers;
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) return headers.find(([key]) => key.toLowerCase() === name)?.[1];
  return Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
}

function load(
  database: DatabasePort,
  url: string,
  format: RemoteSourceFormat,
  options: RemoteRulesetSourceOptions,
  force = false,
) {
  return loadRemoteRulesetSource(envFor(database), { url, format, force }, options);
}

async function sourceError(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('Expected the remote source load to fail.');
}

describe.each<Runtime>(['sqlite', 'd1'])('remote source cache on %s', (runtime) => {
  it('writes a MISS and serves a fresh HIT without any network request', async () => {
    await withDatabase(runtime, async (database) => {
      await migrateDatabase(database);
      const url = 'https://rules.example/source.list';
      const network = stubFetch(
        () => new Response('DOMAIN-SUFFIX,example.com', { status: 200, headers: { etag: '"v1"' } }),
      );
      const miss = await load(database, url, 'text', {
        now: T0,
        fetchImpl: network,
        resolveDns: PUBLIC_DNS,
      });
      expect(miss).toMatchObject({
        rawContent: 'DOMAIN-SUFFIX,example.com',
        format: 'text',
        etag: '"v1"',
        cacheStatus: 'MISS',
        successAt: new Date(T0).toISOString(),
        expiresAt: EXPIRY,
        warnings: [],
      });
      expect(miss.sourceHash).toMatch(/^[a-f0-9]{64}$/);
      expect(miss.contentHash).toMatch(/^[a-f0-9]{64}$/);
      expect(network.calls).toHaveLength(1);

      const offline = stubFetch(() => {
        throw new Error('network must not be used for a fresh HIT');
      });
      const hit = await load(database, url, 'text', {
        now: T0 + HOUR,
        fetchImpl: offline,
        resolveDns: PUBLIC_DNS,
      });
      expect(hit).toMatchObject({
        rawContent: miss.rawContent,
        sourceHash: miss.sourceHash,
        contentHash: miss.contentHash,
        etag: '"v1"',
        cacheStatus: 'HIT',
        successAt: miss.successAt,
        expiresAt: miss.expiresAt,
        warnings: [],
      });
      expect(offline.calls).toHaveLength(0);

      const row = await createRepositories(database).remoteRulesetCache.findByUrlHash(miss.sourceHash);
      expect(row).toMatchObject({
        rawContent: miss.rawContent,
        contentHash: miss.contentHash,
        etag: '"v1"',
        lastSuccessAt: miss.successAt,
        expiresAt: miss.expiresAt,
        lastStatus: 'success',
      });
    });
  }, 60_000);
});

describe('conditional revalidation and query identity', () => {
  it('uses If-None-Match, extends a 304 TTL, preserves ETag/content hash and accepts a later 200', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const url = 'https://rules.example/conditional.list';
      const first = stubFetch(() => new Response('DOMAIN,old.example', { status: 200, headers: { etag: '"etag-1"' } }));
      const initial = await load(database, url, 'text', {
        now: T0,
        fetchImpl: first,
        resolveDns: PUBLIC_DNS,
      });
      expect(initial.cacheStatus).toBe('MISS');

      const revalidatedAt = T0 + REMOTE_SOURCE_CACHE_TTL_MS + HOUR;
      const conditional = stubFetch((_url, init) => {
        expect(headerValue(init, 'if-none-match')).toBe('"etag-1"');
        return new Response(null, { status: 304, headers: { etag: '"etag-2"' } });
      });
      const revalidated = await load(database, url, 'text', {
        now: revalidatedAt,
        fetchImpl: conditional,
        resolveDns: PUBLIC_DNS,
      });
      expect(revalidated).toMatchObject({
        rawContent: 'DOMAIN,old.example',
        contentHash: initial.contentHash,
        etag: '"etag-2"',
        cacheStatus: 'REVALIDATED',
        successAt: new Date(revalidatedAt).toISOString(),
        expiresAt: new Date(revalidatedAt + REMOTE_SOURCE_CACHE_TTL_MS).toISOString(),
      });

      const secondRevalidatedAt = revalidatedAt + REMOTE_SOURCE_CACHE_TTL_MS + HOUR;
      const noNewEtag = stubFetch((_url, init) => {
        expect(headerValue(init, 'if-none-match')).toBe('"etag-2"');
        return new Response(null, { status: 304 });
      });
      const secondRevalidated = await load(database, url, 'text', {
        now: secondRevalidatedAt,
        fetchImpl: noNewEtag,
        resolveDns: PUBLIC_DNS,
      });
      expect(secondRevalidated).toMatchObject({
        rawContent: 'DOMAIN,old.example',
        contentHash: initial.contentHash,
        etag: '"etag-2"',
        cacheStatus: 'REVALIDATED',
        successAt: new Date(secondRevalidatedAt).toISOString(),
      });

      const updatedAt = secondRevalidatedAt + REMOTE_SOURCE_CACHE_TTL_MS + HOUR;
      const updated = stubFetch((_url, init) => {
        expect(headerValue(init, 'if-none-match')).toBe('"etag-2"');
        return new Response('DOMAIN,new.example', { status: 200, headers: { etag: '"etag-3"' } });
      });
      const refreshed = await load(database, url, 'text', {
        now: updatedAt,
        fetchImpl: updated,
        resolveDns: PUBLIC_DNS,
      });
      expect(refreshed).toMatchObject({
        rawContent: 'DOMAIN,new.example',
        etag: '"etag-3"',
        cacheStatus: 'MISS',
        successAt: new Date(updatedAt).toISOString(),
      });
      expect(refreshed.contentHash).not.toBe(initial.contentHash);
    });
  });

  it('retries a 304 without a cache body once, then fails explicitly if it still has no body', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      let calls = 0;
      const retryFetch = stubFetch(() => {
        calls += 1;
        if (calls === 1) return new Response(null, { status: 304 });
        return new Response('DOMAIN,after-retry.example', { status: 200 });
      });
      const retried = await load(database, 'https://rules.example/retry.list', 'text', {
        now: T0,
        fetchImpl: retryFetch,
        resolveDns: PUBLIC_DNS,
      });
      expect(calls).toBe(2);
      expect(headerValue(retryFetch.calls[0]?.init, 'if-none-match')).toBeUndefined();
      expect(headerValue(retryFetch.calls[1]?.init, 'if-none-match')).toBeUndefined();
      expect(retried).toMatchObject({ cacheStatus: 'MISS', rawContent: 'DOMAIN,after-retry.example' });

      const alwaysNotModified = stubFetch(() => new Response(null, { status: 304 }));
      const error = await sourceError(
        load(database, 'https://rules.example/no-cache-304.list', 'text', {
          now: T0,
          fetchImpl: alwaysNotModified,
          resolveDns: PUBLIC_DNS,
        }),
      );
      expect(error.details).toMatchObject({ sourceErrorCode: 'UPSTREAM_NOT_MODIFIED_WITHOUT_CACHE' });
      expect(alwaysNotModified.calls).toHaveLength(2);
      const row = await createRepositories(database).remoteRulesetCache.findByUrlHash(
        await remoteRulesetUrlHash('https://rules.example/no-cache-304.list'),
      );
      expect(row).toMatchObject({
        rawContent: null,
        lastStatus: 'error',
        lastErrorCode: 'UPSTREAM_NOT_MODIFIED_WITHOUT_CACHE',
      });
    });
  });

  it('does not renew the TTL for a 304 when no If-None-Match was sent', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const url = 'https://rules.example/unsolicited-304.list';
      const seed = stubFetch(() => new Response('DOMAIN,no-validator.example', { status: 200 }));
      const initial = await load(database, url, 'text', {
        now: T0,
        fetchImpl: seed,
        resolveDns: PUBLIC_DNS,
      });
      expect(initial).toMatchObject({ cacheStatus: 'MISS', expiresAt: EXPIRY });
      expect(initial.etag).toBeUndefined();

      const failedAt = T0 + REMOTE_SOURCE_CACHE_TTL_MS + HOUR;
      const unsolicited = stubFetch((_url, init) => {
        expect(headerValue(init, 'if-none-match')).toBeUndefined();
        return new Response(null, { status: 304, headers: { etag: '"unsolicited"' } });
      });
      const stale = await load(database, url, 'text', {
        now: failedAt,
        fetchImpl: unsolicited,
        resolveDns: PUBLIC_DNS,
      });
      expect(stale).toMatchObject({
        rawContent: 'DOMAIN,no-validator.example',
        contentHash: initial.contentHash,
        cacheStatus: 'STALE',
        successAt: initial.successAt,
        expiresAt: initial.expiresAt,
        upstreamErrorCode: 'UPSTREAM_NOT_MODIFIED_WITHOUT_CACHE',
        warnings: ['STALE_FALLBACK'],
      });
      expect(stale.etag).toBeUndefined();
      expect(unsolicited.calls).toHaveLength(1);

      const row = await createRepositories(database).remoteRulesetCache.findByUrlHash(initial.sourceHash);
      expect(row).toMatchObject({
        rawContent: 'DOMAIN,no-validator.example',
        contentHash: initial.contentHash,
        lastSuccessAt: new Date(T0).toISOString(),
        expiresAt: EXPIRY,
        lastFetchedAt: new Date(failedAt).toISOString(),
        lastStatus: 'error',
        lastErrorCode: 'UPSTREAM_NOT_MODIFIED_WITHOUT_CACHE',
      });
    });
  });

  it('keeps query semantics while ignoring fragments for the source hash', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const withFragment = stubFetch(() => new Response('DOMAIN,query.example', { status: 200 }));
      const first = await load(database, 'https://rules.example/q.list?mode=full#section', 'text', {
        now: T0,
        fetchImpl: withFragment,
        resolveDns: PUBLIC_DNS,
      });
      expect(withFragment.calls[0]?.url).toBe('https://rules.example/q.list?mode=full');
      expect(first.cacheStatus).toBe('MISS');

      const offline = stubFetch(() => {
        throw new Error('fragment-free URL must hit the same cache identity');
      });
      const hit = await load(database, 'https://rules.example/q.list?mode=full', 'text', {
        now: T0 + HOUR,
        fetchImpl: offline,
        resolveDns: PUBLIC_DNS,
      });
      expect(hit.sourceHash).toBe(first.sourceHash);
      expect(hit.cacheStatus).toBe('HIT');
      expect(offline.calls).toHaveLength(0);

      const otherQuery = stubFetch(() => new Response('DOMAIN,other-query.example', { status: 200 }));
      const other = await load(database, 'https://rules.example/q.list?mode=basic', 'text', {
        now: T0 + HOUR,
        fetchImpl: otherQuery,
        resolveDns: PUBLIC_DNS,
      });
      expect(other.sourceHash).not.toBe(first.sourceHash);
      expect(other.cacheStatus).toBe('MISS');
      expect(otherQuery.calls).toHaveLength(1);
    });
  });
});

describe('failure handling and bounded stale fallback', () => {
  it.each([
    {
      name: '502',
      format: 'text' as const,
      expectedCode: 'UPSTREAM_HTTP_ERROR',
      response: () => new Response('bad gateway', { status: 502 }),
    },
    {
      name: 'html',
      format: 'text' as const,
      expectedCode: 'UPSTREAM_HTML_ERROR',
      response: () => new Response('<!DOCTYPE html><html><body>Bad gateway</body></html>', { status: 200 }),
    },
    {
      name: 'xml',
      format: 'text' as const,
      expectedCode: 'UPSTREAM_HTML_ERROR',
      response: () => new Response('<?xml version="1.0"?><Error><Code>AccessDenied</Code></Error>', { status: 200 }),
    },
    {
      name: 'empty-comments',
      format: 'text' as const,
      expectedCode: 'UPSTREAM_EMPTY_CONTENT',
      response: () => new Response('  \n# only a comment\n; another\n// third\n', { status: 200 }),
    },
    {
      name: 'binary-nul',
      format: 'text' as const,
      expectedCode: 'UPSTREAM_BINARY_CONTENT',
      response: () => new Response('DOMAIN,a.example\u0000DOMAIN,b.example', { status: 200 }),
    },
    {
      name: 'invalid-yaml',
      format: 'yaml' as const,
      expectedCode: 'UPSTREAM_INVALID_YAML',
      response: () => new Response('payload: not-an-array', { status: 200 }),
    },
  ])('keeps the last good body as STALE after $name', async ({ name, format, expectedCode, response }) => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const url = `https://rules.example/failure/${name}.${format === 'yaml' ? 'yaml' : 'list'}`;
      const oldBody = format === 'yaml' ? 'payload:\n  - DOMAIN,old.example' : 'DOMAIN,old.example';
      const seed = stubFetch(() => new Response(oldBody, { status: 200, headers: { etag: `"${name}-v1"` } }));
      const initial = await load(database, url, format, {
        now: T0,
        fetchImpl: seed,
        resolveDns: PUBLIC_DNS,
      });

      const failedAt = T0 + REMOTE_SOURCE_CACHE_TTL_MS + HOUR;
      const failure = stubFetch(response);
      const stale = await load(database, url, format, {
        now: failedAt,
        fetchImpl: failure,
        resolveDns: PUBLIC_DNS,
      });
      expect(stale).toMatchObject({
        rawContent: oldBody,
        format,
        contentHash: initial.contentHash,
        etag: initial.etag,
        cacheStatus: 'STALE',
        successAt: initial.successAt,
        expiresAt: initial.expiresAt,
        upstreamErrorCode: expectedCode,
        warnings: ['STALE_FALLBACK'],
      });

      const row = await createRepositories(database).remoteRulesetCache.findByUrlHash(stale.sourceHash);
      expect(row).toMatchObject({
        rawContent: oldBody,
        contentHash: initial.contentHash,
        etag: initial.etag,
        lastSuccessAt: new Date(T0).toISOString(),
        expiresAt: EXPIRY,
        lastFetchedAt: new Date(failedAt).toISOString(),
        lastStatus: 'error',
        lastErrorCode: expectedCode,
      });
    });
  });

  it('treats HTTP 206 as an unexpected response instead of caching a partial body', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const url = 'https://rules.example/partial.list';
      const seed = stubFetch(
        () => new Response('DOMAIN,complete.example', { status: 200, headers: { etag: '"partial-v1"' } }),
      );
      const initial = await load(database, url, 'text', {
        now: T0,
        fetchImpl: seed,
        resolveDns: PUBLIC_DNS,
      });
      expect(initial.cacheStatus).toBe('MISS');

      const failedAt = T0 + REMOTE_SOURCE_CACHE_TTL_MS + HOUR;
      const partial = stubFetch(
        () =>
          new Response('DOMAIN,partial.example', {
            status: 206,
            headers: { etag: '"partial-v2"', 'content-range': 'bytes 0-20/100' },
          }),
      );
      const stale = await load(database, url, 'text', {
        now: failedAt,
        fetchImpl: partial,
        resolveDns: PUBLIC_DNS,
      });
      expect(stale).toMatchObject({
        rawContent: 'DOMAIN,complete.example',
        contentHash: initial.contentHash,
        etag: '"partial-v1"',
        cacheStatus: 'STALE',
        successAt: initial.successAt,
        expiresAt: initial.expiresAt,
        upstreamErrorCode: 'UPSTREAM_HTTP_ERROR',
        warnings: ['STALE_FALLBACK'],
      });
      expect(partial.calls).toHaveLength(1);

      const row = await createRepositories(database).remoteRulesetCache.findByUrlHash(initial.sourceHash);
      expect(row).toMatchObject({
        rawContent: 'DOMAIN,complete.example',
        contentHash: initial.contentHash,
        etag: '"partial-v1"',
        lastSuccessAt: new Date(T0).toISOString(),
        expiresAt: EXPIRY,
        lastFetchedAt: new Date(failedAt).toISOString(),
        lastStatus: 'error',
        lastErrorCode: 'UPSTREAM_HTTP_ERROR',
      });

      const noCache = await sourceError(
        load(database, 'https://rules.example/partial-no-cache.list', 'text', {
          now: T0,
          fetchImpl: stubFetch(() => new Response('DOMAIN,partial.example', { status: 206 })),
          resolveDns: PUBLIC_DNS,
        }),
      );
      expect(noCache.details).toMatchObject({ sourceErrorCode: 'UPSTREAM_HTTP_ERROR', httpStatus: 206 });
    });
  });

  it('maps a real timeout to STALE without changing success or expiry time', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const url = 'https://rules.example/failure/timeout.list';
      const seed = stubFetch(() => new Response('DOMAIN,timeout.example', { status: 200 }));
      const initial = await load(database, url, 'text', {
        now: T0,
        fetchImpl: seed,
        resolveDns: PUBLIC_DNS,
      });

      let started!: () => void;
      const fetchStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      const hangingFetch = stubFetch((_url, init) => {
        started();
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      });

      vi.useFakeTimers();
      try {
        const failedAt = T0 + REMOTE_SOURCE_CACHE_TTL_MS + HOUR;
        const pending = load(database, url, 'text', {
          now: failedAt,
          fetchImpl: hangingFetch,
          resolveDns: PUBLIC_DNS,
        });
        await fetchStarted;
        await vi.advanceTimersByTimeAsync(REMOTE_SOURCE_FETCH_TIMEOUT_MS + 1);
        const stale = await pending;
        expect(stale).toMatchObject({
          rawContent: 'DOMAIN,timeout.example',
          contentHash: initial.contentHash,
          cacheStatus: 'STALE',
          successAt: initial.successAt,
          expiresAt: initial.expiresAt,
          upstreamErrorCode: 'UPSTREAM_TIMEOUT',
          warnings: ['STALE_FALLBACK'],
        });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('allows STALE one millisecond before the grace boundary and refuses at exactly 48h', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const url = 'https://rules.example/grace.list';
      const seed = stubFetch(() => new Response('DOMAIN,grace.example', { status: 200, headers: { etag: '"grace"' } }));
      const initial = await load(database, url, 'text', {
        now: T0,
        fetchImpl: seed,
        resolveDns: PUBLIC_DNS,
      });
      expect(initial.expiresAt).toBe(EXPIRY);

      const failure = () => stubFetch(() => new Response('down', { status: 502 }));
      const beforeBoundary = T0 + REMOTE_SOURCE_CACHE_TTL_MS + REMOTE_RULESET_STALE_GRACE_MS - 1;
      const stale = await load(database, url, 'text', {
        now: beforeBoundary,
        fetchImpl: failure(),
        resolveDns: PUBLIC_DNS,
      });
      expect(stale).toMatchObject({
        cacheStatus: 'STALE',
        successAt: initial.successAt,
        expiresAt: initial.expiresAt,
        upstreamErrorCode: 'UPSTREAM_HTTP_ERROR',
      });

      const atBoundary = T0 + REMOTE_SOURCE_CACHE_TTL_MS + REMOTE_RULESET_STALE_GRACE_MS;
      const error = await sourceError(
        load(database, url, 'text', {
          now: atBoundary,
          fetchImpl: failure(),
          resolveDns: PUBLIC_DNS,
        }),
      );
      expect(error.details).toMatchObject({ sourceErrorCode: 'UPSTREAM_HTTP_ERROR' });

      const row = await createRepositories(database).remoteRulesetCache.findByUrlHash(initial.sourceHash);
      expect(row).toMatchObject({
        rawContent: 'DOMAIN,grace.example',
        etag: '"grace"',
        lastSuccessAt: new Date(T0).toISOString(),
        expiresAt: EXPIRY,
        lastFetchedAt: new Date(atBoundary).toISOString(),
        lastStatus: 'error',
      });
    });
  });
});

describe('YAML comment-only payloads', () => {
  it('does not replace last-good data when every payload entry is a comment', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const url = 'https://rules.example/comment-only.yaml';
      const oldBody = 'payload:\n  - DOMAIN,old.example';
      const seed = stubFetch(() => new Response(oldBody, { status: 200, headers: { etag: '"yaml-v1"' } }));
      const initial = await load(database, url, 'yaml', {
        now: T0,
        fetchImpl: seed,
        resolveDns: PUBLIC_DNS,
      });
      expect(initial.cacheStatus).toBe('MISS');

      const failedAt = T0 + REMOTE_SOURCE_CACHE_TTL_MS + HOUR;
      const commentsOnly = stubFetch(
        () => new Response('payload:\n  - "# no rules yet"\n', { status: 200, headers: { etag: '"yaml-v2"' } }),
      );
      const stale = await load(database, url, 'yaml', {
        now: failedAt,
        fetchImpl: commentsOnly,
        resolveDns: PUBLIC_DNS,
      });
      expect(stale).toMatchObject({
        rawContent: oldBody,
        contentHash: initial.contentHash,
        etag: '"yaml-v1"',
        cacheStatus: 'STALE',
        successAt: initial.successAt,
        expiresAt: initial.expiresAt,
        upstreamErrorCode: 'UPSTREAM_EMPTY_CONTENT',
        warnings: ['STALE_FALLBACK'],
      });

      const row = await createRepositories(database).remoteRulesetCache.findByUrlHash(initial.sourceHash);
      expect(row).toMatchObject({
        rawContent: oldBody,
        contentHash: initial.contentHash,
        etag: '"yaml-v1"',
        lastSuccessAt: new Date(T0).toISOString(),
        expiresAt: EXPIRY,
        lastFetchedAt: new Date(failedAt).toISOString(),
        lastStatus: 'error',
        lastErrorCode: 'UPSTREAM_EMPTY_CONTENT',
      });
    });
  });

  it('keeps mixed comment/rule payloads and still rejects invalid entries', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const url = 'https://rules.example/mixed.yaml';
      const mixed = 'payload:\n  - "# keep this comment"\n  - DOMAIN,mixed.example\n';
      const mixedResult = await load(database, url, 'yaml', {
        now: T0,
        fetchImpl: stubFetch(() => new Response(mixed, { status: 200, headers: { etag: '"mixed-v1"' } })),
        resolveDns: PUBLIC_DNS,
      });
      expect(mixedResult).toMatchObject({ rawContent: mixed, cacheStatus: 'MISS', etag: '"mixed-v1"' });

      const failedAt = T0 + REMOTE_SOURCE_CACHE_TTL_MS + HOUR;
      const invalidEntry = stubFetch(() => new Response('payload:\n  - 123\n', { status: 200 }));
      const stale = await load(database, url, 'yaml', {
        now: failedAt,
        fetchImpl: invalidEntry,
        resolveDns: PUBLIC_DNS,
      });
      expect(stale).toMatchObject({
        rawContent: mixed,
        contentHash: mixedResult.contentHash,
        etag: '"mixed-v1"',
        cacheStatus: 'STALE',
        successAt: mixedResult.successAt,
        expiresAt: mixedResult.expiresAt,
        upstreamErrorCode: 'UPSTREAM_INVALID_YAML',
      });
    });
  });
});

describe('SSRF boundaries', () => {
  it('rejects private literals, non-HTTP protocols and userinfo before touching the cache or network', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const network = stubFetch(() => new Response('DOMAIN,private.example', { status: 200 }));
      for (const url of [
        'http://127.0.0.1/rules.list',
        'file:///etc/passwd',
        'data:text/plain,DOMAIN%2Cexample.com',
        'https://user:pass@rules.example/rules.list',
      ]) {
        const error = await sourceError(
          load(database, url, 'text', {
            now: T0,
            fetchImpl: network,
            resolveDns: PUBLIC_DNS,
          }),
        );
        expect(error.details).toMatchObject({ sourceErrorCode: 'INVALID_URL' });
      }
      expect(network.calls).toHaveLength(0);
    });
  });

  it('rejects hostnames resolving to private addresses', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const network = stubFetch(() => new Response('DOMAIN,private.example', { status: 200 }));
      const error = await sourceError(
        load(database, 'https://private.example/rules.list', 'text', {
          now: T0,
          fetchImpl: network,
          resolveDns: async () => ['10.0.0.1'],
        }),
      );
      expect(error.details).toMatchObject({ sourceErrorCode: 'UPSTREAM_BLOCKED_ADDRESS' });
      expect(network.calls).toHaveLength(0);
    });
  });

  it('rejects a public-to-private redirect hop instead of following it', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const network = stubFetch(() => {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data' },
        });
      });
      const error = await sourceError(
        load(database, 'https://rules.example/redirect.list', 'text', {
          now: T0,
          fetchImpl: network,
          resolveDns: PUBLIC_DNS,
        }),
      );
      expect(error.details).toMatchObject({ sourceErrorCode: 'UPSTREAM_BLOCKED_ADDRESS' });
      expect(network.calls).toHaveLength(1);
    });
  });

  it('keeps the approved fake-ip range usable, including literal 198.18/15 URLs', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const literal = stubFetch(() => new Response('DOMAIN,fake-ip-literal.example', { status: 200 }));
      const literalResult = await load(database, 'http://198.18.0.7/rules.list', 'text', {
        now: T0,
        fetchImpl: literal,
        resolveDns: PUBLIC_DNS,
      });
      expect(literalResult.cacheStatus).toBe('MISS');
      expect(literal.calls).toHaveLength(1);

      const resolved = stubFetch(() => new Response('DOMAIN,fake-ip-dns.example', { status: 200 }));
      const resolvedResult = await load(database, 'https://fake-ip.example/rules.list', 'text', {
        now: T0,
        fetchImpl: resolved,
        resolveDns: async () => ['198.18.12.34'],
      });
      expect(resolvedResult.cacheStatus).toBe('MISS');
      expect(resolved.calls).toHaveLength(1);
    });
  });
});

describe('content size limits and BYPASS_SIZE', () => {
  it('rejects a streaming response over 5 MiB and keeps an older body only inside the stale window', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const streaming = () => {
        let sent = 0;
        return new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              sent += 1;
              if (sent > 6) {
                controller.close();
                return;
              }
              controller.enqueue(new Uint8Array(1024 * 1024));
            },
          }),
          { status: 200 },
        );
      };

      const noCacheError = await sourceError(
        load(database, 'https://rules.example/oversize.list', 'text', {
          now: T0,
          fetchImpl: stubFetch(streaming),
          resolveDns: PUBLIC_DNS,
        }),
      );
      expect(noCacheError.details).toMatchObject({ sourceErrorCode: 'UPSTREAM_TOO_LARGE' });

      const url = 'https://rules.example/oversize-with-stale.list';
      const seed = stubFetch(() => new Response('DOMAIN,still-here.example', { status: 200 }));
      const initial = await load(database, url, 'text', {
        now: T0,
        fetchImpl: seed,
        resolveDns: PUBLIC_DNS,
      });
      const stale = await load(database, url, 'text', {
        now: T0 + REMOTE_SOURCE_CACHE_TTL_MS + HOUR,
        fetchImpl: stubFetch(streaming),
        resolveDns: PUBLIC_DNS,
      });
      expect(stale).toMatchObject({
        rawContent: 'DOMAIN,still-here.example',
        contentHash: initial.contentHash,
        cacheStatus: 'STALE',
        successAt: initial.successAt,
        expiresAt: initial.expiresAt,
        upstreamErrorCode: 'UPSTREAM_TOO_LARGE',
      });
    });
  });

  it('counts UTF-8 bytes for BYPASS_SIZE and replaces an older small cache body with a marker', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const url = 'https://rules.example/bypass-size.list';
      const seed = stubFetch(() => new Response('DOMAIN,old-small.example', { status: 200 }));
      const initial = await load(database, url, 'text', {
        now: T0,
        fetchImpl: seed,
        resolveDns: PUBLIC_DNS,
      });

      const large = '域'.repeat(Math.floor(REMOTE_RULESET_MAX_ENTRY_BYTES / 3) + 1_000);
      expect(new TextEncoder().encode(large).byteLength).toBeGreaterThan(REMOTE_RULESET_MAX_ENTRY_BYTES);
      const forcedAt = T0 + HOUR;
      const bypass = await load(
        database,
        url,
        'text',
        {
          now: forcedAt,
          fetchImpl: stubFetch(() => new Response(large, { status: 200, headers: { etag: '"large"' } })),
          resolveDns: PUBLIC_DNS,
        },
        true,
      );
      expect(bypass).toMatchObject({
        rawContent: large,
        etag: '"large"',
        cacheStatus: 'BYPASS_SIZE',
        successAt: new Date(forcedAt).toISOString(),
        expiresAt: null,
        warnings: ['CACHE_BYPASS_SIZE'],
      });
      expect(await createRepositories(database).remoteRulesetCache.findByUrlHash(initial.sourceHash)).toMatchObject({
        rawContent: null,
        contentHash: null,
        etag: null,
        lastFetchedAt: new Date(forcedAt).toISOString(),
        lastSuccessAt: null,
        expiresAt: null,
        byteSize: 0,
      });

      const afterBypass = stubFetch(() => new Response('DOMAIN,new-small.example', { status: 200 }));
      const refreshed = await load(database, url, 'text', {
        now: T0 + 2 * HOUR,
        fetchImpl: afterBypass,
        resolveDns: PUBLIC_DNS,
      });
      expect(refreshed.cacheStatus).toBe('MISS');
      expect(refreshed.rawContent).toBe('DOMAIN,new-small.example');
      expect(afterBypass.calls).toHaveLength(1);
      expect(await createRepositories(database).remoteRulesetCache.findByUrlHash(initial.sourceHash)).toMatchObject({
        rawContent: 'DOMAIN,new-small.example',
        lastFetchedAt: new Date(T0 + 2 * HOUR).toISOString(),
        lastSuccessAt: new Date(T0 + 2 * HOUR).toISOString(),
        lastStatus: 'success',
      });
    });
  });

  it('does not let a late older BYPASS_SIZE response delete a newer small success', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'private-rules-remote-source-order-'));
    const olderInstance = new SqliteDatabaseAdapter(join(directory, 'source.db'));
    const newerInstance = new SqliteDatabaseAdapter(join(directory, 'source.db'));
    try {
      await migrateDatabase(olderInstance);
      const url = 'https://rules.example/bypass-order.list';
      let releaseOversized!: (response: Response) => void;
      const oversizedGate = new Promise<Response>((resolve) => {
        releaseOversized = resolve;
      });
      let oversizedStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        oversizedStarted = resolve;
      });
      const oversizedFetch = stubFetch(() => {
        oversizedStarted();
        return oversizedGate;
      });
      const large = '域'.repeat(Math.floor(REMOTE_RULESET_MAX_ENTRY_BYTES / 3) + 1_000);
      const olderPending = load(olderInstance, url, 'text', {
        now: T0,
        fetchImpl: oversizedFetch,
        resolveDns: PUBLIC_DNS,
      });
      await started;
      expect(oversizedFetch.calls).toHaveLength(1);

      const newerAt = T0 + HOUR;
      const newer = await load(newerInstance, url, 'text', {
        now: newerAt,
        fetchImpl: stubFetch(() => new Response('DOMAIN,newer.example', { status: 200 })),
        resolveDns: PUBLIC_DNS,
      });
      expect(newer).toMatchObject({ cacheStatus: 'MISS', rawContent: 'DOMAIN,newer.example' });

      releaseOversized(new Response(large, { status: 200, headers: { etag: '"large"' } }));
      const bypass = await olderPending;
      expect(bypass).toMatchObject({
        rawContent: large,
        cacheStatus: 'BYPASS_SIZE',
        successAt: new Date(T0).toISOString(),
        expiresAt: null,
        warnings: ['CACHE_BYPASS_SIZE'],
      });

      expect(await createRepositories(newerInstance).remoteRulesetCache.findByUrlHash(newer.sourceHash)).toMatchObject({
        rawContent: 'DOMAIN,newer.example',
        contentHash: newer.contentHash,
        lastFetchedAt: new Date(newerAt).toISOString(),
        lastSuccessAt: new Date(newerAt).toISOString(),
        expiresAt: new Date(newerAt + REMOTE_SOURCE_CACHE_TTL_MS).toISOString(),
        lastStatus: 'success',
      });
    } finally {
      olderInstance.close();
      newerInstance.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('single-flight, retry and concurrency controls', () => {
  it('coalesces concurrent MISSes for the same database and URL into one fetch', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      let release!: (response: Response) => void;
      const gate = new Promise<Response>((resolve) => {
        release = resolve;
      });
      const network = stubFetch(() => gate);
      const url = 'https://rules.example/coalesced.list';
      const pending = Array.from({ length: 4 }, () =>
        load(database, url, 'text', { now: T0, fetchImpl: network, resolveDns: PUBLIC_DNS }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(network.calls).toHaveLength(1);
      release(new Response('DOMAIN,coalesced.example', { status: 200 }));
      const results = await Promise.all(pending);
      expect(network.calls).toHaveLength(1);
      expect(results.every((result) => result.cacheStatus === 'MISS')).toBe(true);
      expect(results.every((result) => result.rawContent === 'DOMAIN,coalesced.example')).toBe(true);
    });
  });

  it('does not share a flight or cache body between different database instances', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'private-rules-remote-source-isolation-'));
    const first = new SqliteDatabaseAdapter(join(directory, 'first.db'));
    const second = new SqliteDatabaseAdapter(join(directory, 'second.db'));
    try {
      await migrateDatabase(first);
      await migrateDatabase(second);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const network = stubFetch(async () => {
        await gate;
        return new Response('DOMAIN,isolated.example', { status: 200 });
      });
      const url = 'https://rules.example/isolated.list';
      const firstPending = load(first, url, 'text', { now: T0, fetchImpl: network, resolveDns: PUBLIC_DNS });
      const secondPending = load(second, url, 'text', { now: T0, fetchImpl: network, resolveDns: PUBLIC_DNS });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(network.calls).toHaveLength(2);
      release();
      const [firstResult, secondResult] = await Promise.all([firstPending, secondPending]);
      expect(firstResult.cacheStatus).toBe('MISS');
      expect(secondResult.cacheStatus).toBe('MISS');
      expect(await createRepositories(first).remoteRulesetCache.findByUrlHash(firstResult.sourceHash)).not.toBeNull();
      expect(await createRepositories(second).remoteRulesetCache.findByUrlHash(secondResult.sourceHash)).not.toBeNull();
    } finally {
      first.close();
      second.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('cleans up a failed flight so the same URL can retry', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      let calls = 0;
      const network = stubFetch(() => {
        calls += 1;
        return calls === 1
          ? new Response('temporary failure', { status: 502 })
          : new Response('DOMAIN,retry.example', { status: 200 });
      });
      const url = 'https://rules.example/retry-after-failure.list';
      const error = await sourceError(
        load(database, url, 'text', { now: T0, fetchImpl: network, resolveDns: PUBLIC_DNS }),
      );
      expect(error.details).toMatchObject({ sourceErrorCode: 'UPSTREAM_HTTP_ERROR' });

      const result = await load(database, url, 'text', { now: T0 + HOUR, fetchImpl: network, resolveDns: PUBLIC_DNS });
      expect(result.cacheStatus).toBe('MISS');
      expect(result.rawContent).toBe('DOMAIN,retry.example');
      expect(calls).toBe(2);
    });
  });

  it('keeps concurrent fetches within the requested limit and caps the limit at 6', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const run = async (concurrency: number, count: number, prefix: string) => {
        const active = { current: 0, max: 0 };
        const network = stubFetch(async () => {
          active.current += 1;
          active.max = Math.max(active.max, active.current);
          await new Promise((resolve) => setTimeout(resolve, 15));
          active.current -= 1;
          return new Response('DOMAIN,limited.example', { status: 200 });
        });
        const results = await Promise.all(
          Array.from({ length: count }, (_, index) =>
            load(database, `https://rules.example/${prefix}/${index}.list`, 'text', {
              now: T0,
              fetchImpl: network,
              resolveDns: PUBLIC_DNS,
              concurrency,
            }),
          ),
        );
        expect(results.every((result) => result.cacheStatus === 'MISS')).toBe(true);
        return active.max;
      };

      expect(await run(2, 8, 'limit-two')).toBeLessThanOrEqual(2);
      expect(await run(99, 8, 'limit-clamped')).toBeLessThanOrEqual(6);
    });
  });

  it('does not poison other waiters when one caller aborts', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const network = stubFetch(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return new Response('DOMAIN,abort-safe.example', { status: 200 });
      });
      const controller = new AbortController();
      const url = 'https://rules.example/abort.list';
      const aborted = load(database, url, 'text', {
        now: T0,
        fetchImpl: network,
        resolveDns: PUBLIC_DNS,
        signal: controller.signal,
      });
      const stillWaiting = load(database, url, 'text', {
        now: T0,
        fetchImpl: network,
        resolveDns: PUBLIC_DNS,
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      controller.abort();
      const abortError = await sourceError(aborted);
      expect(abortError.details).toMatchObject({ sourceErrorCode: 'ABORTED' });
      const result = await stillWaiting;
      expect(result.cacheStatus).toBe('MISS');
      expect(result.rawContent).toBe('DOMAIN,abort-safe.example');
      expect(network.calls).toHaveLength(1);
    });
  });
});
