import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { updateTemplate } from '../../src/application/templates';
import type { DatabasePort, DatabaseStatement } from '../../src/application/ports/database';
import { createRepositories } from '../../src/data/repositories';
import { migrateDatabase } from '../../src/data/migrate';
import { D1DatabaseAdapter } from '../../src/infrastructure/database/d1/adapter';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { createApp } from '../../src/server/app';
import { AppError } from '../../src/shared/errors';
import type { TemplateRecord } from '../../src/shared/schemas/template';
import type { Env } from '../../src/types';

const ORIGIN = 'https://rules.example.com';

describe('G-01a template save & modification revert CAS concurrency (SQLite + D1)', () => {
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: Env;
  let adminCookie = '';
  const app = createApp();

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-g01a-'));
    database = new SqliteDatabaseAdapter(join(directory, 'concurrency.db'));
    await migrateSqliteDatabase(database);
    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html></html>') },
      ADMIN_PASSWORD: 'admin-password',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'pub-secret-token',
      BASE_URL: ORIGIN,
      RUNTIME: 'node',
    };

    const loginRes = await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ password: 'admin-password' }),
      },
      env,
    );
    expect(loginRes.status).toBe(200);
    adminCookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterEach(async () => {
    vi.useRealTimers();
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  async function adminFetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('cookie', adminCookie);
    if (init.method && !['GET', 'HEAD', 'OPTIONS'].includes(init.method.toUpperCase())) {
      headers.set('origin', ORIGIN);
      if (!headers.has('content-type')) {
        headers.set('content-type', 'application/json');
      }
    }
    return app.request(path, { ...init, headers }, env);
  }

  async function createStarterTemplate(name: string): Promise<TemplateRecord> {
    const res = await adminFetch('/api/templates', {
      method: 'POST',
      body: JSON.stringify({ name, starterTier: 'standard' }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { template: TemplateRecord };
    return body.template;
  }

  async function countTemplateSnapshots(templateId: string): Promise<number> {
    const row = await database
      .prepare("SELECT COUNT(*) AS count FROM snapshots WHERE kind = 'template' AND object_id = ?")
      .bind(templateId)
      .first<{ count: number }>();
    return Number(row?.count ?? 0);
  }

  it('allows client A save and rejects stale client B with 409 TEMPLATE_CONFLICT without writing B snapshot', async () => {
    const initial = await createStarterTemplate('CAS Concurrent Save');
    const snapshotCountBefore = await countTemplateSnapshots(initial.id);
    const sharedUpdatedAt = initial.updatedAt;

    // Client A saves with expectedUpdatedAt = sharedUpdatedAt
    const resA = await adminFetch(`/api/templates/${initial.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: 'Client A Name',
        expectedUpdatedAt: sharedUpdatedAt,
        overlay: [{ op: 'setEmojiPrefix', emojiPrefix: true }],
      }),
    });
    expect(resA.status).toBe(200);
    const bodyA = (await resA.json()) as { template: TemplateRecord };
    expect(bodyA.template.name).toBe('Client A Name');
    expect(bodyA.template.updatedAt).not.toBe(sharedUpdatedAt);
    expect(await countTemplateSnapshots(initial.id)).toBe(snapshotCountBefore + 1);

    // Client B attempts to save with the stale sharedUpdatedAt
    const resB = await adminFetch(`/api/templates/${initial.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: 'Client B Overwrite',
        expectedUpdatedAt: sharedUpdatedAt,
        overlay: [{ op: 'setEmojiPrefix', emojiPrefix: false }],
      }),
    });
    expect(resB.status).toBe(409);
    const errB = (await resB.json()) as { ok: false; code: string };
    expect(errB.code).toBe('TEMPLATE_CONFLICT');

    // Template & snapshots remain exclusively at Client A's state
    const getRes = await adminFetch(`/api/templates/${initial.id}`);
    expect(getRes.status).toBe(200);
    const current = ((await getRes.json()) as { template: TemplateRecord }).template;
    expect(current.name).toBe('Client A Name');
    expect(current.updatedAt).toBe(bodyA.template.updatedAt);
    expect(current.overlay).toEqual([{ op: 'setEmojiPrefix', emojiPrefix: true }]);
    expect(await countTemplateSnapshots(initial.id)).toBe(snapshotCountBefore + 1);
  });

  it('produces strictly monotonic ISO updatedAt timestamps even within the same millisecond', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T08:00:00.100Z'));

    const created = await createStarterTemplate('Monotonic Timestamp Test');
    const first = await updateTemplate(env, created.id, {
      name: 'Save 1',
      expectedUpdatedAt: created.updatedAt,
    });
    const second = await updateTemplate(env, created.id, {
      name: 'Save 2',
      expectedUpdatedAt: first.template.updatedAt,
    });

    const createdTs = created.updatedAt ?? '';
    const firstTs = first.template.updatedAt ?? '';
    const secondTs = second.template.updatedAt ?? '';
    const timestamps = [createdTs, firstTs, secondTs];
    for (const ts of timestamps) {
      expect(ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(Number.isNaN(Date.parse(ts))).toBe(false);
    }
    expect(new Set(timestamps).size).toBe(3);
    expect(createdTs < firstTs).toBe(true);
    expect(firstTs < secondTs).toBe(true);
  });

  it('returns 409 TEMPLATE_CONFLICT when GET->DELETE op0 interleaves with another save, without reverting new op0 or writing snapshot', async () => {
    const initial = await createStarterTemplate('CAS Revert Interleave');
    const seeded = await updateTemplate(env, initial.id, {
      expectedUpdatedAt: initial.updatedAt,
      overlay: [
        { op: 'setEmojiPrefix', emojiPrefix: true },
        { op: 'setFinal', final: { kind: 'builtin', id: 'REJECT' } },
      ],
    });
    const staleVersion = seeded.template.updatedAt ?? '';
    expect(staleVersion).toBeTruthy();

    // Interleaving save shifts/replaces op0
    const interleaved = await updateTemplate(env, initial.id, {
      expectedUpdatedAt: staleVersion,
      overlay: [{ op: 'setFinal', final: { kind: 'builtin', id: 'DIRECT' } }],
    });
    const snapCountAfterInterleave = await countTemplateSnapshots(initial.id);

    // Stale DELETE op0 with JSON body
    const deleteRes = await adminFetch(`/api/templates/${initial.id}/modifications/0`, {
      method: 'DELETE',
      body: JSON.stringify({ expectedUpdatedAt: staleVersion }),
    });
    expect(deleteRes.status).toBe(409);
    const deleteErr = (await deleteRes.json()) as { ok: false; code: string };
    expect(deleteErr.code).toBe('TEMPLATE_CONFLICT');

    // Stale DELETE op0 with header
    const deleteHeaderRes = await adminFetch(`/api/templates/${initial.id}/modifications/0`, {
      method: 'DELETE',
      headers: { 'x-expected-updated-at': staleVersion },
    });
    expect(deleteHeaderRes.status).toBe(409);

    // New op0 is untouched and no snapshot was written
    const repos = createRepositories(env.DB);
    const after = await repos.templates.findById(initial.id);
    expect(after?.updatedAt).toBe(interleaved.template.updatedAt);
    expect(after?.overlay).toEqual([{ op: 'setFinal', final: { kind: 'builtin', id: 'DIRECT' } }]);
    expect(await countTemplateSnapshots(initial.id)).toBe(snapCountAfterInterleave);

    // Missing opIndex on current version returns 404 NOT_FOUND and writes no snapshot
    const missingRes = await adminFetch(`/api/templates/${initial.id}/modifications/5`, {
      method: 'DELETE',
      body: JSON.stringify({ expectedUpdatedAt: interleaved.template.updatedAt }),
    });
    expect(missingRes.status).toBe(404);
    expect(await countTemplateSnapshots(initial.id)).toBe(snapCountAfterInterleave);
  });

  it('rolls back template update when snapshot INSERT fails inside atomic batch', async () => {
    const initial = await createStarterTemplate('Atomic Rollback Test');
    const repos = createRepositories(env.DB);
    const snapshotCountBefore = await countTemplateSnapshots(initial.id);
    const existingSnapshot = await database
      .prepare("SELECT id FROM snapshots WHERE kind = 'template' AND object_id = ? LIMIT 1")
      .bind(initial.id)
      .first<{ id: string }>();
    expect(existingSnapshot?.id).toBeTruthy();

    // First statement (UPDATE templates) succeeds; second statement (conditional snapshot INSERT)
    // hits deterministic PRIMARY KEY / UNIQUE constraint on existing snapshot ID, rolling back both.
    const nextUpdatedAt = '2026-12-03T08:00:01.000Z';
    const duplicateIdSnapshotStmt = repos.snapshots.buildConditionalTemplateInsertStatement({
      id: existingSnapshot!.id,
      kind: 'template',
      objectId: initial.id,
      createdAt: nextUpdatedAt,
      reason: 'save',
      summary: 'should-rollback',
      body: '{}',
      pinned: 0,
      expectedTemplateUpdatedAt: nextUpdatedAt,
    });

    await expect(
      repos.templates.saveSnapshotStateWithSnapshot(
        {
          id: initial.id,
          slug: initial.slug,
          name: 'Should Rollback',
          description: 'Changed description that must roll back',
          baseKind: initial.baseKind,
          baseSourceUrl: initial.baseSourceUrl ?? null,
          baseBody: JSON.stringify(initial.baseBody),
          overlay: JSON.stringify([{ op: 'setEmojiPrefix', emojiPrefix: true }]),
          updatedAt: nextUpdatedAt,
          expectedUpdatedAt: initial.updatedAt,
        },
        duplicateIdSnapshotStmt,
      ),
    ).rejects.toThrow(/UNIQUE|PRIMARY KEY|constraint/i);

    const after = await repos.templates.findById(initial.id);
    expect(after?.name).toBe('Atomic Rollback Test');
    expect(after?.slug).toBe(initial.slug);
    expect(after?.description).toBe(initial.description);
    expect(after?.baseKind).toBe(initial.baseKind);
    expect(after?.updatedAt).toBe(initial.updatedAt);
    expect(after?.overlay).toEqual([]);
    expect(await countTemplateSnapshots(initial.id)).toBe(snapshotCountBefore);
  });

  it('keeps legacy PATCH and DELETE calls without expectedUpdatedAt compatible', async () => {
    const initial = await createStarterTemplate('Legacy Compat Test');

    const patchRes = await adminFetch(`/api/templates/${initial.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: 'Legacy Updated',
        overlay: [{ op: 'setEmojiPrefix', emojiPrefix: true }],
      }),
    });
    expect(patchRes.status).toBe(200);

    const deleteRes = await adminFetch(`/api/templates/${initial.id}/modifications/0`, {
      method: 'DELETE',
    });
    expect(deleteRes.status).toBe(200);
    const deleteBody = (await deleteRes.json()) as { template: TemplateRecord; remainingCount: number };
    expect(deleteBody.remainingCount).toBe(0);
    expect(deleteBody.template.overlay).toEqual([]);
  });

  it('rejects concurrent save interleaving between findById and batch via SQL CAS without writing snapshot', async () => {
    const initial = await createStarterTemplate('FindById To Batch Race');
    const initialUpdatedAt = initial.updatedAt ?? '';
    expect(initialUpdatedAt).toBeTruthy();
    const snapshotCountBefore = await countTemplateSnapshots(initial.id);

    let interleavedOnce = false;
    const racedDb: DatabasePort = {
      prepare: (sql) => database.prepare(sql),
      ping: () => database.ping(),
      batch: async <T = unknown>(statements: DatabaseStatement[]) => {
        if (!interleavedOnce) {
          interleavedOnce = true;
          await updateTemplate(env, initial.id, {
            name: 'Interleaved Winner',
            expectedUpdatedAt: initialUpdatedAt,
            overlay: [{ op: 'setEmojiPrefix', emojiPrefix: true }],
          });
        }
        return database.batch<T>(statements);
      },
    };
    const racedEnv: Env = { ...env, DB: racedDb };

    await expect(
      updateTemplate(racedEnv, initial.id, {
        name: 'Raced Loser',
        expectedUpdatedAt: initialUpdatedAt,
        overlay: [{ op: 'setEmojiPrefix', emojiPrefix: false }],
      }),
    ).rejects.toMatchObject({ code: 'TEMPLATE_CONFLICT', status: 409 } satisfies Partial<AppError>);

    expect(interleavedOnce).toBe(true);
    const repos = createRepositories(env.DB);
    const after = await repos.templates.findById(initial.id);
    expect(after?.name).toBe('Interleaved Winner');
    expect(after?.overlay).toEqual([{ op: 'setEmojiPrefix', emojiPrefix: true }]);
    // Only the interleaved winner's snapshot was written
    expect(await countTemplateSnapshots(initial.id)).toBe(snapshotCountBefore + 1);
  });

  it('enforces conditional UPDATE, matching snapshot body, and changes()>0 guard even when EXISTS is true under Cloudflare D1 batch', async () => {
    const mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: ['DB'],
    });
    try {
      const d1Db = new D1DatabaseAdapter(await mf.getD1Database('DB'));
      await migrateDatabase(d1Db);
      const repos = createRepositories(d1Db);
      const d1Env: Env = { ...env, DB: d1Db };

      const { createTemplate } = await import('../../src/application/templates');
      const seeded = await createTemplate(d1Env, { name: 'D1 CAS', starterTier: 'standard' });
      const created = await updateTemplate(d1Env, seeded.template.id, { name: 'D1 Base' });
      const baseUpdatedAt = created.template.updatedAt ?? '';
      expect(baseUpdatedAt).toBeTruthy();

      const countD1Snapshots = async () => {
        const row = await d1Db
          .prepare("SELECT COUNT(*) AS count FROM snapshots WHERE kind = 'template' AND object_id = ?")
          .bind(created.template.id)
          .first<{ count: number }>();
        return Number(row?.count ?? 0);
      };
      const snapshotBefore = await countD1Snapshots();

      // 1. D1 conditional UPDATE success -> snapshotCount + 1 and body matches
      const nextUpdatedAt = '2026-12-03T09:00:00.000Z';
      const expectedSnapshotBody = { ...created.template.baseBody, emojiPrefix: true };
      const successStmt = repos.snapshots.buildConditionalTemplateInsertStatement({
        id: 'snap_d1_success',
        kind: 'template',
        objectId: created.template.id,
        createdAt: nextUpdatedAt,
        reason: 'save',
        summary: 'd1-success',
        body: JSON.stringify(expectedSnapshotBody),
        pinned: 0,
        expectedTemplateUpdatedAt: nextUpdatedAt,
      });

      await repos.templates.saveSnapshotStateWithSnapshot(
        {
          id: created.template.id,
          slug: created.template.slug,
          name: 'D1 Conditional Winner',
          description: created.template.description,
          baseKind: created.template.baseKind,
          baseSourceUrl: created.template.baseSourceUrl ?? null,
          baseBody: JSON.stringify(created.template.baseBody),
          overlay: JSON.stringify([{ op: 'setEmojiPrefix', emojiPrefix: true }]),
          updatedAt: nextUpdatedAt,
          expectedUpdatedAt: baseUpdatedAt,
        },
        successStmt,
      );

      expect(await countD1Snapshots()).toBe(snapshotBefore + 1);
      const insertedSnap = await repos.snapshots.findById('snap_d1_success');
      expect(insertedSnap?.body).toEqual(expectedSnapshotBody);
      const afterSuccess = await repos.templates.findById(created.template.id);
      expect(afterSuccess?.name).toBe('D1 Conditional Winner');
      expect(afterSuccess?.updatedAt).toBe(nextUpdatedAt);

      // 2. D1 same-millisecond race: stale expectedUpdatedAt, while target updatedAt === current DB updatedAt (EXISTS is TRUE -> relies on changes() > 0)
      const staleSameTsStmt = repos.snapshots.buildConditionalTemplateInsertStatement({
        id: 'snap_d1_stale_same_ts',
        kind: 'template',
        objectId: created.template.id,
        createdAt: nextUpdatedAt,
        reason: 'save',
        summary: 'stale-same-ts',
        body: '{}',
        pinned: 0,
        expectedTemplateUpdatedAt: nextUpdatedAt,
      });

      await expect(
        repos.templates.saveSnapshotStateWithSnapshot(
          {
            id: created.template.id,
            slug: created.template.slug,
            name: 'D1 Stale Same-MS Overwrite',
            description: created.template.description,
            baseKind: created.template.baseKind,
            baseSourceUrl: created.template.baseSourceUrl ?? null,
            baseBody: JSON.stringify(created.template.baseBody),
            overlay: JSON.stringify([{ op: 'setEmojiPrefix', emojiPrefix: false }]),
            updatedAt: nextUpdatedAt,
            expectedUpdatedAt: '1999-01-01T00:00:00.000Z',
          },
          staleSameTsStmt,
        ),
      ).rejects.toMatchObject({ code: 'TEMPLATE_CONFLICT', status: 409 } satisfies Partial<AppError>);

      const afterStale = await repos.templates.findById(created.template.id);
      expect(afterStale?.name).toBe('D1 Conditional Winner');
      expect(afterStale?.updatedAt).toBe(nextUpdatedAt);
      expect(await countD1Snapshots()).toBe(snapshotBefore + 1);
      expect(await repos.snapshots.findById('snap_d1_stale_same_ts')).toBeNull();
    } finally {
      await mf.dispose();
    }
  });
});
