import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { describe, expect, it } from 'vitest';
import type { DatabasePort } from '../../src/application/ports/database';
import { migrateDatabase } from '../../src/data/migrate';
import {
  COMMUNITY_TEMPLATES_MIGRATION_NAME,
  CUSTOM_NODES_MIGRATION_NAME,
  CUSTOM_NODE_BINDINGS_MIGRATION_NAME,
  MIGRATIONS,
} from '../../src/data/migrations';
import { createRepositories } from '../../src/data/repositories';
import {
  REMOTE_RULESET_MAX_ENTRY_BYTES,
  REMOTE_RULESET_STALE_GRACE_MS,
  remoteRulesetUrlHash,
} from '../../src/data/repositories/remote-ruleset-cache';
import { D1DatabaseAdapter } from '../../src/infrastructure/database/d1/adapter';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';

const T0 = '2026-12-02T00:00:00.000Z';
const T1 = '2026-12-02T01:00:00.000Z';
const T2 = '2026-12-02T02:00:00.000Z';
const EXPIRY = '2026-12-02T12:00:00.000Z';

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
  const directory = await mkdtemp(join(tmpdir(), 'private-rules-community-cache-'));
  const database = new SqliteDatabaseAdapter(join(directory, 'cache.db'));
  try {
    await task(database);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
}

async function seedPreCommunity(database: DatabasePort): Promise<void> {
  await database.prepare('CREATE TABLE _schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)').run();
  for (const migration of MIGRATIONS.filter((entry) => entry.name < COMMUNITY_TEMPLATES_MIGRATION_NAME)) {
    const statements = migration.sql
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n')
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean);
    for (const statement of statements) await database.prepare(statement).run();
    await database.prepare('INSERT INTO _schema_migrations VALUES (?, ?)').bind(migration.name, T0).run();
  }
}

async function sourceSeed(database: DatabasePort): Promise<void> {
  await database
    .prepare('INSERT INTO categories (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .bind('cat', 'Fixture', 'fixture', T0, T0)
    .run();
  for (const [id, status] of [
    ['good', 'success'],
    ['bad', 'error'],
  ]) {
    await database
      .prepare(
        `INSERT INTO category_sources (id, category_id, name, url, last_synced_at, last_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, 'cat', id, `https://rules.example/${id}`, T0, status, T0, T0)
      .run();
    await database
      .prepare('INSERT INTO icon_pack_cache (url, payload, last_status, updated_at) VALUES (?, ?, ?, ?)')
      .bind(`https://icons.example/${id}`, '[]', status, T0)
      .run();
  }
}

async function identity(name: string) {
  const url = `https://rules.example/${name}.list`;
  return { url, urlHash: await remoteRulesetUrlHash(url), format: 'text' as const };
}

const success = (id: Awaited<ReturnType<typeof identity>>, rawContent = 'DOMAIN,example.com') => ({
  ...id,
  rawContent,
  fetchedAt: T0,
  expiresAt: EXPIRY,
  etag: 'etag-1',
});

describe.each<Runtime>(['sqlite', 'd1'])('community persistence on %s', (runtime) => {
  it('upgrades an existing database, backfills only known successes and is reentrant', async () => {
    await withDatabase(runtime, async (database) => {
      await seedPreCommunity(database);
      await sourceSeed(database);
      expect(await migrateDatabase(database)).toEqual({
        upgradedFromLegacy: false,
        applied: [COMMUNITY_TEMPLATES_MIGRATION_NAME, CUSTOM_NODES_MIGRATION_NAME, CUSTOM_NODE_BINDINGS_MIGRATION_NAME],
      });
      const repos = createRepositories(database);
      expect((await repos.sources.findById('good'))?.lastSuccessAt).toBe(T0);
      expect((await repos.sources.findById('bad'))?.lastSuccessAt).toBeUndefined();
      expect((await repos.iconPacks.findByUrl('https://icons.example/good'))?.lastSuccessAt).toBe(T0);
      expect((await repos.iconPacks.findByUrl('https://icons.example/bad'))?.lastSuccessAt).toBeNull();

      await repos.sources.recordSyncError('good', T1, 'upstream failed');
      expect(await repos.sources.findById('good')).toMatchObject({
        lastSyncedAt: T1,
        lastSuccessAt: T0,
        lastStatus: 'error',
      });
      await repos.sources.commitStagedRules({
        sourceId: 'good',
        categoryId: 'cat',
        stageId: 'empty-stage',
        syncedAt: T2,
        count: 0,
        originalCount: 0,
      });
      expect(await repos.sources.findById('good')).toMatchObject({
        lastSyncedAt: T2,
        lastSuccessAt: T2,
        lastStatus: 'success',
      });
      await repos.iconPacks.upsertError('https://icons.example/good', 'error', T1);
      expect(await repos.iconPacks.findByUrl('https://icons.example/good')).toMatchObject({
        payload: '[]',
        lastSuccessAt: T0,
        updatedAt: T1,
        lastStatus: 'error',
      });
      await repos.iconPacks.upsertSuccess('https://icons.example/good', '[1]', 1, T2);
      expect(await repos.iconPacks.findByUrl('https://icons.example/good')).toMatchObject({
        payload: '[1]',
        lastSuccessAt: T2,
        lastStatus: 'success',
      });
      await database
        .prepare('DELETE FROM _schema_migrations WHERE name = ?')
        .bind(COMMUNITY_TEMPLATES_MIGRATION_NAME)
        .run();
      expect((await migrateDatabase(database)).applied).toEqual([COMMUNITY_TEMPLATES_MIGRATION_NAME]);
      expect((await repos.sources.findById('good'))?.lastSuccessAt).toBe(T2);
      expect((await migrateDatabase(database)).applied).toEqual([]);
    });
  }, 60_000);

  it('supports atomic cache writes, bounded stale data and eviction without interactive transactions', async () => {
    await withDatabase(runtime, async (database) => {
      await migrateDatabase(database);
      const cache = createRepositories(database).remoteRulesetCache;
      const id = await identity('roundtrip');
      await cache.upsertSuccess(success(id, '域名'));
      const first = await cache.findByUrlHash(id.urlHash);
      expect(first).toMatchObject({ rawContent: '域名', byteSize: 6, lastSuccessAt: T0, etag: 'etag-1' });
      expect(first?.contentHash).toMatch(/^[a-f0-9]{64}$/);
      await cache.recordFailure({ ...id, fetchedAt: T1, errorCode: 'UPSTREAM_FAILED' });
      expect(await cache.findByUrlHash(id.urlHash)).toMatchObject({
        rawContent: '域名',
        byteSize: 6,
        lastSuccessAt: T0,
        lastFetchedAt: T1,
        expiresAt: EXPIRY,
        etag: 'etag-1',
        lastStatus: 'error',
        contentHash: first?.contentHash,
      });
      await cache.upsertSuccess({ ...success(id, 'old response'), fetchedAt: T0 });
      expect((await cache.findByUrlHash(id.urlHash))?.rawContent).toBe('域名');
      await cache.upsertSuccess({ ...success(id, 'new'), fetchedAt: T2 });
      expect(await cache.findByUrlHash(id.urlHash)).toMatchObject({
        rawContent: 'new',
        lastSuccessAt: T2,
        lastErrorCode: null,
      });
      await cache.recordFailure({ ...id, fetchedAt: T1, errorCode: 'LATE_ERROR' });
      expect((await cache.findByUrlHash(id.urlHash))?.lastStatus).toBe('success');

      const onlyFailure = await identity('failure');
      await cache.recordFailure({ ...onlyFailure, fetchedAt: T0, errorCode: 'TIMEOUT' });
      expect(await cache.findByUrlHash(onlyFailure.urlHash)).toMatchObject({
        rawContent: null,
        lastSuccessAt: null,
        byteSize: 0,
      });
      expect(
        await cache.pruneExpired(new Date(Date.parse(EXPIRY) + REMOTE_RULESET_STALE_GRACE_MS - 1).toISOString()),
      ).toBe(1);
      expect(await cache.findByUrlHash(id.urlHash)).not.toBeNull();
      expect(await cache.pruneExpired(new Date(Date.parse(EXPIRY) + REMOTE_RULESET_STALE_GRACE_MS).toISOString())).toBe(
        1,
      );
      expect(await cache.findByUrlHash(id.urlHash)).toBeNull();

      const a = await identity('a');
      const b = await identity('b');
      await cache.upsertSuccess(success(a, 'aaaa'));
      await cache.upsertSuccess({ ...success(b, 'bbbb'), fetchedAt: T1 });
      expect(await cache.enforceMaxEntries(500, 4)).toBe(1);
      expect(await cache.findByUrlHash(a.urlHash)).toBeNull();
      expect(await cache.findByUrlHash(b.urlHash)).not.toBeNull();
      expect(await cache.enforceMaxEntries(0)).toBe(1);
    });
  }, 60_000);

  it('deletes only the requested re-fetchable cache row by URL hash', async () => {
    await withDatabase(runtime, async (database) => {
      await migrateDatabase(database);
      const cache = createRepositories(database).remoteRulesetCache;
      const first = await identity('delete-first');
      const second = await identity('delete-second');
      await cache.upsertSuccess(success(first, 'first body'));
      await cache.upsertSuccess(success(second, 'second body'));

      expect(await cache.deleteByUrlHash(first.urlHash)).toBe(true);
      expect(await cache.findByUrlHash(first.urlHash)).toBeNull();
      expect(await cache.findByUrlHash(second.urlHash)).toMatchObject({ rawContent: 'second body' });
      expect(await cache.deleteByUrlHash(first.urlHash)).toBe(false);
      await expect(cache.deleteByUrlHash('not-a-hash')).rejects.toThrow();
    });
  }, 60_000);

  it('orders an oversized invalidation marker against older and newer cache bodies', async () => {
    await withDatabase(runtime, async (database) => {
      await migrateDatabase(database);
      const cache = createRepositories(database).remoteRulesetCache;
      const id = await identity('oversized-order');
      await cache.upsertSuccess(success(id, 'old body'));

      expect(await cache.invalidateOversized({ ...id, fetchedAt: T1 })).toBe(true);
      expect(await cache.findByUrlHash(id.urlHash)).toMatchObject({
        rawContent: null,
        contentHash: null,
        etag: null,
        lastFetchedAt: T1,
        lastSuccessAt: null,
        expiresAt: null,
        byteSize: 0,
        lastStatus: 'success',
      });

      await cache.upsertSuccess({ ...success(id, 'stale body'), fetchedAt: T0 });
      expect((await cache.findByUrlHash(id.urlHash))?.rawContent).toBeNull();

      await cache.upsertSuccess({ ...success(id, 'new body'), fetchedAt: T2 });
      expect(await cache.findByUrlHash(id.urlHash)).toMatchObject({
        rawContent: 'new body',
        lastFetchedAt: T2,
        lastSuccessAt: T2,
      });
      expect(await cache.invalidateOversized({ ...id, fetchedAt: T1 })).toBe(false);
      expect((await cache.findByUrlHash(id.urlHash))?.rawContent).toBe('new body');
    });
  }, 60_000);
});

describe('cache input bounds and deterministic limits', () => {
  it('rejects invalid identities and over-size UTF-8 content without replacing last-good data', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const cache = createRepositories(database).remoteRulesetCache;
      const id = await identity('bounds');
      await cache.upsertSuccess(success(id));
      await expect(cache.upsertSuccess({ ...success(id), urlHash: '0'.repeat(64) })).rejects.toThrow('hash mismatch');
      await expect(
        cache.upsertSuccess({
          ...success(id),
          rawContent: '域'.repeat(Math.floor(REMOTE_RULESET_MAX_ENTRY_BYTES / 3) + 1),
        }),
      ).rejects.toThrow('byte limit');
      expect((await cache.findByUrlHash(id.urlHash))?.rawContent).toBe('DOMAIN,example.com');
      await expect(cache.upsertSuccess({ ...success(id), expiresAt: '2020-01-01T00:00:00.000Z' })).rejects.toThrow(
        'expiry',
      );
      await expect(
        cache.recordFailure({ ...id, fetchedAt: T1, errorCode: 'upstream body secret=abc' }),
      ).rejects.toThrow();
      for (const invalid of [-1, NaN, Infinity, 501, 1.5])
        await expect(cache.enforceMaxEntries(invalid)).rejects.toThrow();
      for (const invalid of [-1, NaN, Infinity]) await expect(cache.enforceMaxEntries(500, invalid)).rejects.toThrow();
    });
  });

  it('guards even a pre-existing hash collision instead of overwriting another URL', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const id = await identity('collision');
      await database
        .prepare('INSERT INTO remote_ruleset_cache (url_hash, url, format) VALUES (?, ?, ?)')
        .bind(id.urlHash, 'https://other.example/retained', 'text')
        .run();
      const cache = createRepositories(database).remoteRulesetCache;
      await expect(cache.upsertSuccess(success(id))).rejects.toThrow('collision');
      expect((await cache.findByUrlHash(id.urlHash))?.url).toBe('https://other.example/retained');
      await expect(cache.recordFailure({ ...id, fetchedAt: T1, errorCode: 'TIMEOUT' })).rejects.toThrow('collision');
    });
  });

  it('enforces 500 entries with stable tie-breaking and never extends stale grace after failure', async () => {
    await withDatabase('sqlite', async (database) => {
      await migrateDatabase(database);
      const seeds = await Promise.all(Array.from({ length: 501 }, (_, index) => identity(`limit-${index}`)));
      await database.batch(
        seeds.map((id) =>
          database
            .prepare('INSERT INTO remote_ruleset_cache (url_hash, url, format, last_fetched_at) VALUES (?, ?, ?, ?)')
            .bind(id.urlHash, id.url, id.format, T0),
        ),
      );
      const cache = createRepositories(database).remoteRulesetCache;
      expect(await cache.enforceMaxEntries()).toBe(1);
      const hashes = seeds.map((id) => id.urlHash).sort();
      expect(await cache.findByUrlHash(hashes.at(-1)!)).toBeNull();
      expect(await cache.enforceMaxEntries(2)).toBe(498);
      expect(await cache.findByUrlHash(hashes[0])).not.toBeNull();
      expect(await cache.findByUrlHash(hashes[1])).not.toBeNull();
      await cache.enforceMaxEntries(0);
      const stale = await identity('stale');
      await cache.upsertSuccess(success(stale));
      const now = new Date(Date.parse(EXPIRY) + REMOTE_RULESET_STALE_GRACE_MS).toISOString();
      await cache.recordFailure({ ...stale, fetchedAt: now, errorCode: 'TIMEOUT' });
      expect(await cache.pruneExpired(now)).toBe(1);
    });
  });
});
