import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { refreshIconPacks } from '../../src/application/settings';
import { createRepositories } from '../../src/data/repositories';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { PRESET_ICON_PACK_URLS } from '../../src/lib/icon-packs';
import type { Env } from '../../src/types';

const ORIGINAL_FETCH = globalThis.fetch;
const PACK_BODY = JSON.stringify([{ name: 'AI', url: 'https://icons.example/ai.png' }]);

describe('icon pack refresh status reporting', () => {
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: Env;

  const failingFetch =
    (counter?: { calls: number }): typeof fetch =>
    async () => {
      if (counter) counter.calls += 1;
      return new Response('upstream down', { status: 502 });
    };
  const workingFetch: typeof fetch = async () =>
    new Response(PACK_BODY, { status: 200, headers: { 'content-type': 'application/json' } });
  const storedSuccessAt = async () => (await createRepositories(env.DB).settings.getAll()).iconPackLastUpdatedAt;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-icon-refresh-'));
    database = new SqliteDatabaseAdapter(join(directory, 'icon-refresh.db'));
    await migrateSqliteDatabase(database);
    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html>admin</html>') },
      ADMIN_PASSWORD: 'correct-password',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'private-token',
      RUNTIME: 'node',
    } as Env;
    await createRepositories(env.DB).settings.save({
      iconPackAutoUpdate: true,
      iconPackUpdateIntervalHours: 24,
      iconPackLastUpdatedAt: '',
    });
  });

  afterAll(async () => {
    globalThis.fetch = ORIGINAL_FETCH;
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('reports a total failure without touching the last successful refresh time', async () => {
    globalThis.fetch = failingFetch();
    const outcome = await refreshIconPacks(env, true, Date.parse('2030-01-01T00:00:00.000Z'));

    expect(outcome.skipped).toBe(false);
    expect(outcome.results).toHaveLength(PRESET_ICON_PACK_URLS.length);
    expect(outcome.results.every((result) => !result.ok)).toBe(true);
    expect(outcome.okCount).toBe(0);
    expect(outcome.failedCount).toBe(outcome.results.length);
    expect(outcome.results[0].error).toContain('502');
    expect(outcome.attemptedAt).toBe('2030-01-01T00:00:00.000Z');
    expect(outcome.updatedAt).toBe('');
    expect(await storedSuccessAt()).toBe('');
  });

  it('advances the stored time only when every pack succeeds', async () => {
    globalThis.fetch = workingFetch;
    const outcome = await refreshIconPacks(env, true, Date.parse('2030-01-02T00:00:00.000Z'));

    expect(outcome.results.every((result) => result.ok)).toBe(true);
    expect(outcome.okCount).toBe(PRESET_ICON_PACK_URLS.length);
    expect(outcome.failedCount).toBe(0);
    expect(outcome.updatedAt).toBe('2030-01-02T00:00:00.000Z');
    expect(await storedSuccessAt()).toBe('2030-01-02T00:00:00.000Z');
  });

  it('keeps the successful time when a later attempt fails', async () => {
    globalThis.fetch = failingFetch();
    const outcome = await refreshIconPacks(env, true, Date.parse('2030-01-02T01:00:00.000Z'));

    expect(outcome.failedCount).toBe(PRESET_ICON_PACK_URLS.length);
    // The reported time stays the successful run, never the failed attempt.
    expect(outcome.updatedAt).toBe('2030-01-02T00:00:00.000Z');
    expect(await storedSuccessAt()).toBe('2030-01-02T00:00:00.000Z');
  });

  it('does not retry a just-failed pack on every automatic tick', async () => {
    await createRepositories(env.DB).settings.save({ iconPackLastUpdatedAt: '2029-12-31T00:00:00.000Z' });
    const counter = { calls: 0 };
    globalThis.fetch = failingFetch(counter);

    const deferred = await refreshIconPacks(env, false, Date.parse('2030-01-02T01:01:00.000Z'));
    expect(deferred.skipped).toBe(false);
    expect(deferred.results).toHaveLength(0);
    expect(counter.calls).toBe(0);
    expect(await storedSuccessAt()).toBe('2029-12-31T00:00:00.000Z');

    // Once the configured interval has passed, the automatic run retries the packs again.
    const retried = await refreshIconPacks(env, false, Date.parse('2030-01-03T02:00:00.000Z'));
    expect(counter.calls).toBe(PRESET_ICON_PACK_URLS.length);
    expect(retried.failedCount).toBe(PRESET_ICON_PACK_URLS.length);
    expect(await storedSuccessAt()).toBe('2029-12-31T00:00:00.000Z');
  });

  it('restores the stored success time once the packs recover', async () => {
    globalThis.fetch = workingFetch;
    const outcome = await refreshIconPacks(env, true, Date.parse('2030-01-04T00:00:00.000Z'));

    expect(outcome.failedCount).toBe(0);
    expect(await storedSuccessAt()).toBe('2030-01-04T00:00:00.000Z');
  });
});
