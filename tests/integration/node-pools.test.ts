import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getBackupData, importRulesData } from '../../src/application/backup';
import type { DatabasePort } from '../../src/application/ports/database';
import { createPool, updatePool } from '../../src/application/pools';
import { listSnapshots, restoreSnapshot } from '../../src/application/snapshots';
import {
  createTemplate,
  getTemplateById,
  previewTemplateById,
  restoreTemplateVersion,
  updateTemplate,
} from '../../src/application/templates';
import { loadCachedIconPackEntries } from '../../src/application/templates';
import { ALL_AUTO_POOL, BUILTIN_CARDS, BUILTIN_CATALOG, REGION_POOLS } from '../../src/builtin';
import { migrateDatabase, migrateTemplateInlinePools } from '../../src/data/migrate';
import {
  BLOCKS_AND_SNAPSHOTS_MIGRATION_NAME,
  MIGRATIONS,
  SUBSCRIPTION_USAGE_MIGRATION_NAME,
} from '../../src/data/migrations/index';
import { createRepositories } from '../../src/data/repositories';
import { compileMihomo } from '../../src/domain/templates/compilers';
import { migrateTemplateBody } from '../../src/domain/templates/pools';
import { D1DatabaseAdapter } from '../../src/infrastructure/database/d1/adapter';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { createApp } from '../../src/server/app';
import { templateBodySchema, type TemplateBody } from '../../src/shared/schemas/template';
import type { Env } from '../../src/types';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ORIGIN = 'https://rules.example.com';

/** Template body whose single custom pool lives in `poolId` (order mirrors `poolRefs`). */
function snapshotDriftBaseBody(poolId: string): TemplateBody {
  return {
    slots: [{ id: 'slot-main', name: '主力订阅', excludeInfo: true, udp: true }],
    poolRefs: [poolId, 'builtin:all-auto'],
    cards: [
      { cardId: 'auto-select', enabled: true },
      { cardId: 'proxy-select', enabled: true },
      { cardId: 'domestic-direct', enabled: true, overrides: { group: { candidates: [{ kind: 'pool', poolId }] } } },
    ],
    groupMode: 'select',
    final: { kind: 'pool', poolId },
    output: 'full',
    dns: { mode: 'fake-ip' },
    modules: [],
  };
}

function buildTelegramInitData(botToken: string, userId: number, authDate: number): string {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: `query-pools-${userId}-${authDate}`,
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

/** Simulates beta.3 read logic that ignores `poolRefs` and reads ONLY inline `pools`. */
function compileLikeBeta3InlineOnly(
  rawBaseBodyJson: string,
  opts: { templateName: string; generatedAt?: string; iconPack: Awaited<ReturnType<typeof loadCachedIconPackEntries>> },
): string {
  const parsed = JSON.parse(rawBaseBodyJson) as Record<string, unknown>;
  const { poolRefs: _ignoredRefs, poolLocalIds: _ignoredLocalIds, ...legacyShape } = parsed;
  const validated = templateBodySchema.parse(legacyShape);
  const migrated = migrateTemplateBody(validated);
  return compileMihomo({
    body: migrated,
    cards: BUILTIN_CARDS,
    templateName: opts.templateName,
    generatedAt: opts.generatedAt,
    output: 'full',
    catalogIndex: BUILTIN_CATALOG,
    baseUrl: ORIGIN,
    iconPack: opts.iconPack,
  }).content;
}

function makeEnv(db: DatabasePort, runtime: 'node' | 'cloudflare'): Env {
  return {
    DB: db,
    ASSETS: { fetch: async () => new Response('<html></html>') },
    ADMIN_PASSWORD: 'test-password',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef',
    RULE_TOKEN: 'test-rule-token',
    RUNTIME: runtime,
  };
}

function runNodePoolsSuite(
  runtimeName: 'sqlite' | 'd1',
  setupFreshDb: () => Promise<{ database: DatabasePort; close: () => Promise<void> }>,
) {
  describe(`${runtimeName}: node pools (B4-P1b)`, () => {
    it('migrates beta.3 templates step 3 cleanly: deduplicates identical pools, keeps names without suffix, converts builtin matches to builtin:*, preserves byte-identical output, and stays reentrant', async () => {
      const { database, close } = await setupFreshDb();
      try {
        // Seed beta.3 schema (0000..0003) before 0004
        await database
          .prepare('CREATE TABLE IF NOT EXISTS _schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)')
          .run();
        for (const migration of MIGRATIONS.filter(
          (m) => m.name !== BLOCKS_AND_SNAPSHOTS_MIGRATION_NAME && m.name !== SUBSCRIPTION_USAGE_MIGRATION_NAME,
        )) {
          for (const stmt of migration.sql
            .split(/\r?\n/)
            .filter((line) => !line.trim().startsWith('--'))
            .join('\n')
            .split(';')
            .map((s) => s.trim())
            .filter(Boolean)) {
            await database.prepare(stmt).run();
          }
          await database
            .prepare('INSERT INTO _schema_migrations (name, applied_at) VALUES (?, ?)')
            .bind(migration.name, '2026-11-27T00:00:00.000Z')
            .run();
        }

        const builtinHk = structuredClone(REGION_POOLS.find((p) => p.id === 'region-hk')!);
        const sharedCustomPoolA = {
          id: 'custom-hk-a',
          name: '香港专线',
          icon: '🚄',
          sources: 'all' as const,
          include: 'IPLC|IEPL',
          kind: 'trait' as const,
          type: 'url-test' as const,
          hidden: false,
        };
        const sharedCustomPoolB = {
          ...sharedCustomPoolA,
          id: 'custom-hk-b',
        };
        const customizedBuiltinRegion = {
          ...structuredClone(REGION_POOLS.find((p) => p.id === 'region-jp')!),
          hidden: false,
        };

        const tpl1Body: TemplateBody = {
          slots: [{ id: 'slot-main', name: '主力机场', excludeInfo: true, udp: true }],
          pools: [structuredClone(ALL_AUTO_POOL), builtinHk, sharedCustomPoolA],
          complexity: 'advanced',
          cards: [
            { cardId: 'auto-select', enabled: true },
            { cardId: 'proxy-select', enabled: true },
            {
              cardId: 'domestic-direct',
              enabled: true,
              overrides: { group: { candidates: [{ kind: 'pool', poolId: 'custom-hk-a' }] } },
            },
          ],
          groupMode: 'select',
          final: { kind: 'pool', poolId: 'custom-hk-a' },
          output: 'full',
          dns: { mode: 'fake-ip' },
          modules: [],
        };

        const tpl2Body: TemplateBody = {
          slots: [{ id: 'slot-main', name: '主力机场', excludeInfo: true, udp: true }],
          pools: [structuredClone(ALL_AUTO_POOL), sharedCustomPoolB, customizedBuiltinRegion],
          complexity: 'advanced',
          cards: [
            { cardId: 'auto-select', enabled: true },
            { cardId: 'proxy-select', enabled: true },
            {
              cardId: 'domestic-direct',
              enabled: true,
              overrides: { group: { candidates: [{ kind: 'pool', poolId: 'custom-hk-b' }] } },
            },
          ],
          groupMode: 'select',
          final: { kind: 'pool', poolId: 'region-jp' },
          output: 'full',
          dns: { mode: 'fake-ip' },
          modules: [],
        };

        await database
          .prepare(
            `INSERT INTO templates
              (id, slug, name, description, base_kind, base_source_url, base_body, overlay, current_version, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            'tpl_b3_1',
            'b3-tpl-1',
            'Beta3 Template 1',
            '',
            'builtin',
            null,
            JSON.stringify(tpl1Body),
            '[]',
            1,
            '2026-11-20T00:00:00.000Z',
            '2026-11-21T00:00:00.000Z',
            'tpl_b3_2',
            'b3-tpl-2',
            'Beta3 Template 2',
            '',
            'builtin',
            null,
            JSON.stringify(tpl2Body),
            '[]',
            1,
            '2026-11-20T00:00:00.000Z',
            '2026-11-22T00:00:00.000Z',
          )
          .run();

        const env = makeEnv(database, runtimeName === 'sqlite' ? 'node' : 'cloudflare');
        const iconPack = await loadCachedIconPackEntries(env);
        const beforeOut1 = compileMihomo({
          body: tpl1Body,
          cards: BUILTIN_CARDS,
          templateName: 'Beta3 Template 1',
          generatedAt: '2026-11-21T00:00:00.000Z',
          output: 'full',
          catalogIndex: BUILTIN_CATALOG,
          baseUrl: ORIGIN,
          iconPack,
        }).content;
        const beforeOut2 = compileMihomo({
          body: tpl2Body,
          cards: BUILTIN_CARDS,
          templateName: 'Beta3 Template 2',
          generatedAt: '2026-11-22T00:00:00.000Z',
          output: 'full',
          catalogIndex: BUILTIN_CATALOG,
          baseUrl: ORIGIN,
          iconPack,
        }).content;

        // Run 0004 migration (includes Step 3 inline pool migration)
        const migrationRes = await migrateDatabase(database);
        expect(migrationRes.applied).toEqual([BLOCKS_AND_SNAPSHOTS_MIGRATION_NAME, SUBSCRIPTION_USAGE_MIGRATION_NAME]);

        // Verify node_pools rows: ONLY 2 custom pools (sharedCustomPool deduplicated to 1 + customizedBuiltinRegion)
        const poolRows = await database
          .prepare('SELECT id, name, slug FROM node_pools ORDER BY created_at ASC, id ASC')
          .all<{ id: string; name: string; slug: string }>();
        expect(poolRows.results).toHaveLength(2);
        expect(poolRows.results?.map((r) => r.name)).toEqual(['香港专线', '🇯🇵 日本节点']);

        // Verify poolRefs on both templates
        const repos = createRepositories(database);
        const migratedTpl1 = await repos.templates.findById('tpl_b3_1');
        const migratedTpl2 = await repos.templates.findById('tpl_b3_2');
        expect(migratedTpl1?.baseBody.poolRefs?.[0]).toBe('builtin:all-auto');
        expect(migratedTpl1?.baseBody.poolRefs?.[1]).toBe('builtin:hk');
        expect(migratedTpl2?.baseBody.poolRefs?.[0]).toBe('builtin:all-auto');
        // Both templates share the exact same deduplicated node_pools row for 香港专线
        const sharedPoolId = migratedTpl1?.baseBody.poolRefs?.[2];
        expect(sharedPoolId).toBeTruthy();
        expect(migratedTpl2?.baseBody.poolRefs?.[1]).toBe(sharedPoolId);

        // Byte-identical compiled output after migration
        const afterOut1 = (await previewTemplateById(env, 'tpl_b3_1', { client: 'mihomo', baseUrl: ORIGIN })).content;
        const afterOut2 = (await previewTemplateById(env, 'tpl_b3_2', { client: 'mihomo', baseUrl: ORIGIN })).content;
        expect(afterOut1).toBe(beforeOut1);
        expect(afterOut2).toBe(beforeOut2);

        // Migrate snapshots exist (one per template)
        const migrateSnaps = await database
          .prepare("SELECT object_id, reason FROM snapshots WHERE reason = 'migrate' ORDER BY object_id ASC")
          .all<{ object_id: string; reason: string }>();
        expect(migrateSnaps.results).toEqual([
          { object_id: 'tpl_b3_1', reason: 'migrate' },
          { object_id: 'tpl_b3_2', reason: 'migrate' },
        ]);

        // Reentrancy: re-running migrateTemplateInlinePools creates 0 pools and 0 snapshots
        const rerun = await migrateTemplateInlinePools(database);
        expect(rerun).toEqual({ migratedTemplates: 0, createdPools: 0, reusedPools: 0, builtinRefs: 0 });
        expect(await database.prepare('SELECT COUNT(*) AS c FROM node_pools').first<{ c: number }>()).toEqual({ c: 2 });
        expect(await database.prepare('SELECT COUNT(*) AS c FROM snapshots').first<{ c: number }>()).toEqual({ c: 2 });
        expect((await previewTemplateById(env, 'tpl_b3_1', { client: 'mihomo', baseUrl: ORIGIN })).content).toBe(
          beforeOut1,
        );
      } finally {
        await close();
      }
    });

    it('keeps every local id for two identical-content pools that dedupe to one node_pools row during migration and save', async () => {
      const { database, close } = await setupFreshDb();
      try {
        if (runtimeName === 'sqlite') {
          await migrateSqliteDatabase(database as SqliteDatabaseAdapter);
        } else {
          await migrateDatabase(database);
        }

        const sharedContent = {
          name: '香港专线',
          icon: '🚄',
          sources: 'all' as const,
          include: 'IPLC|IEPL',
          kind: 'trait' as const,
          type: 'url-test' as const,
          hidden: false,
        };
        // Two pools with identical content but different template-local ids; `final` references the
        // FIRST local id (`pool-a`), which used to be silently dropped by `poolLocalIds` overwrite.
        const body: TemplateBody = {
          slots: [{ id: 'slot-main', name: '主力机场', excludeInfo: true, udp: true }],
          pools: [
            { id: 'pool-a', ...sharedContent },
            { id: 'pool-b', ...sharedContent },
          ],
          complexity: 'advanced',
          cards: [
            { cardId: 'auto-select', enabled: true },
            { cardId: 'proxy-select', enabled: true },
            {
              cardId: 'domestic-direct',
              enabled: true,
              overrides: { group: { candidates: [{ kind: 'pool', poolId: 'pool-a' }] } },
            },
          ],
          groupMode: 'select',
          final: { kind: 'pool', poolId: 'pool-a' },
          output: 'full',
          dns: { mode: 'fake-ip' },
          modules: [],
        };
        const nowIso = '2026-02-01T00:00:00.000Z';
        await database
          .prepare(
            `INSERT INTO templates
              (id, slug, name, description, base_kind, base_source_url, base_body, overlay, current_version, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            'tpl_dup_localid',
            'dup-localid',
            'Dup LocalId Template',
            '',
            'builtin',
            null,
            JSON.stringify(body),
            '[]',
            1,
            nowIso,
            nowIso,
          )
          .run();

        const env = makeEnv(database, runtimeName === 'sqlite' ? 'node' : 'cloudflare');
        const iconPack = await loadCachedIconPackEntries(env);
        const beforeOut = compileMihomo({
          body,
          cards: BUILTIN_CARDS,
          templateName: 'Dup LocalId Template',
          generatedAt: nowIso,
          output: 'full',
          catalogIndex: BUILTIN_CATALOG,
          baseUrl: ORIGIN,
          iconPack,
        }).content;

        const migrationRes = await migrateTemplateInlinePools(database);
        expect(migrationRes.migratedTemplates).toBe(1);
        expect(migrationRes.createdPools).toBe(1);

        // Nodes with identical content collapse onto a single `node_pools` row.
        const poolRows = await database.prepare('SELECT id FROM node_pools').all<{ id: string }>();
        expect(poolRows.results).toHaveLength(1);
        const rowId = poolRows.results![0].id;

        const repos = createRepositories(database);
        const migrated = await repos.templates.findById('tpl_dup_localid');
        // Both occurrences still reference the one shared row.
        expect(migrated?.baseBody.poolRefs).toEqual([rowId, rowId]);
        // `poolLocalIds` still has a single key for that row...
        expect(Object.keys(migrated!.baseBody.poolLocalIds ?? {})).toEqual([rowId]);
        // ...but both template-local ids survive in the inline pools, so `pool-a` stays resolvable.
        expect(migrated?.baseBody.pools?.map((pool) => pool.id)).toEqual(['pool-a', 'pool-b']);

        const afterOut = (await previewTemplateById(env, 'tpl_dup_localid', { client: 'mihomo', baseUrl: ORIGIN }))
          .content;
        // Migration is content-preserving for the duplicate pools.
        expect(afterOut).toBe(beforeOut);
        expect(afterOut).toContain('香港专线');
        // `final` still points at the pool group, not a silent DIRECT fallback.
        const matchLine = afterOut.split('\n').find((line) => line.includes('MATCH,'));
        expect(matchLine).toBeDefined();
        expect(matchLine).toContain('香港专线');
        expect(matchLine).not.toMatch(/MATCH,\s*DIRECT\b/);
      } finally {
        await close();
      }
    });

    it('preserves duplicate local ids through the normal save path and keeps referencing the first', async () => {
      const { database, close } = await setupFreshDb();
      try {
        if (runtimeName === 'sqlite') {
          await migrateSqliteDatabase(database as SqliteDatabaseAdapter);
        } else {
          await migrateDatabase(database);
        }
        const env = makeEnv(database, runtimeName === 'sqlite' ? 'node' : 'cloudflare');
        const sharedContent = {
          name: '香港专线',
          icon: '🚄',
          sources: 'all' as const,
          include: 'IPLC|IEPL',
          kind: 'trait' as const,
          type: 'url-test' as const,
          hidden: false,
        };
        const created = await createTemplate(env, {
          name: `Dup Save ${runtimeName}`,
          slug: `dup-save-${runtimeName}`,
          baseBody: {
            slots: [{ id: 'slot-main', name: '主力机场', excludeInfo: true, udp: true }],
            pools: [
              { id: 'pool-a', ...sharedContent },
              { id: 'pool-b', ...sharedContent },
            ],
            complexity: 'advanced',
            cards: [
              { cardId: 'auto-select', enabled: true },
              {
                cardId: 'domestic-direct',
                enabled: true,
                overrides: { group: { candidates: [{ kind: 'pool', poolId: 'pool-a' }] } },
              },
            ],
            groupMode: 'select',
            final: { kind: 'pool', poolId: 'pool-a' },
            output: 'full',
            dns: { mode: 'fake-ip' },
            modules: [],
          },
        });

        const fetched = await getTemplateById(env, created.template.id);
        // Both local ids survive the real save path; only the shared row is deduplicated.
        expect(fetched.template.baseBody.pools?.map((pool) => pool.id)).toEqual(['pool-a', 'pool-b']);
        expect(Object.keys(fetched.template.baseBody.poolLocalIds ?? {})).toHaveLength(1);
        expect(await database.prepare('SELECT COUNT(*) AS c FROM node_pools').first<{ c: number }>()).toEqual({ c: 1 });

        const out = (await previewTemplateById(env, created.template.id, { client: 'mihomo', baseUrl: ORIGIN }))
          .content;
        const matchLine = out.split('\n').find((line) => line.includes('MATCH,'));
        expect(matchLine).toBeDefined();
        expect(matchLine).toContain('香港专线');
        expect(matchLine).not.toMatch(/MATCH,\s*DIRECT\b/);
      } finally {
        await close();
      }
    });

    it('restores a template snapshot with the pool content recorded at snapshot time after the referenced pool was edited', async () => {
      const { database, close } = await setupFreshDb();
      try {
        if (runtimeName === 'sqlite') {
          await migrateSqliteDatabase(database as SqliteDatabaseAdapter);
        } else {
          await migrateDatabase(database);
        }
        const env = makeEnv(database, runtimeName === 'sqlite' ? 'node' : 'cloudflare');
        const countPoolRows = async () =>
          (await database.prepare('SELECT COUNT(*) AS c FROM node_pools').first<{ c: number }>())!.c;

        const poolA = await createPool(env, {
          name: '快照专线',
          icon: '🚄',
          sources: 'all',
          include: 'IPLC',
          kind: 'trait',
          type: 'url-test',
          hidden: false,
        });
        const poolB = await createPool(env, {
          name: '当前专线',
          icon: '⚡',
          sources: 'all',
          include: 'IEPL',
          kind: 'trait',
          type: 'url-test',
          hidden: false,
        });

        const created = await createTemplate(env, {
          name: `Snapshot Pool Drift ${runtimeName}`,
          slug: `snapshot-pool-drift-${runtimeName}`,
          baseBody: snapshotDriftBaseBody(poolA.id),
        });
        const initialSnapshotId = (await listSnapshots(env, 'template', created.template.id)).find(
          (item) => item.summary === '初始创建',
        )!.id;
        expect(await countPoolRows()).toBe(2);

        // Regression: restoring a snapshot whose pools still match the current rows reuses them.
        const noopRestore = await restoreSnapshot(env, initialSnapshotId);
        expect(noopRestore.restored).toBe(true);
        expect(await countPoolRows()).toBe(2);
        expect((await getTemplateById(env, created.template.id)).template.baseBody.poolRefs).toEqual([
          poolA.id,
          'builtin:all-auto',
        ]);

        // Switch the template to another pool, then edit the originally snapshotted pool elsewhere.
        await updateTemplate(env, created.template.id, { baseBody: snapshotDriftBaseBody(poolB.id) });
        await updatePool(env, poolA.id, { include: 'IEPL' });
        expect(
          (await getTemplateById(env, created.template.id)).template.baseBody.pools?.find(
            (pool) => pool.id === poolB.id,
          )?.include,
        ).toBe('IEPL');

        const restored = await restoreSnapshot(env, initialSnapshotId);
        expect(restored.restored).toBe(true);

        const afterRestore = await getTemplateById(env, created.template.id);
        const restoredPool = afterRestore.template.baseBody.pools?.find((pool) => pool.name === '快照专线');
        // The restored template resolves to the snapshot content (`IPLC`), not the later edit (`IEPL`).
        expect(restoredPool?.include).toBe('IPLC');
        expect(restoredPool?.id).toBe(poolA.id);

        const restoredRef = afterRestore.template.baseBody.poolRefs?.[0];
        expect(restoredRef).toBeTruthy();
        const restoredRow = await database
          .prepare('SELECT body FROM node_pools WHERE id = ?')
          .bind(restoredRef)
          .first<{ body: string }>();
        expect(restoredRow).not.toBeNull();
        expect((JSON.parse(restoredRow!.body) as { include?: string }).include).toBe('IPLC');

        // Only the restoring template changes: the pool edited after the snapshot keeps its new content.
        expect(restoredRef).not.toBe(poolA.id);
        const editedRow = await database
          .prepare('SELECT body FROM node_pools WHERE id = ?')
          .bind(poolA.id)
          .first<{ body: string }>();
        expect((JSON.parse(editedRow!.body) as { include?: string }).include).toBe('IEPL');

        // Preview resolves every restored ref and still applies the snapshot filter.
        const preview = await previewTemplateById(env, created.template.id, { client: 'mihomo', baseUrl: ORIGIN });
        expect(preview.content).toContain('快照专线');
        expect(preview.content).toContain('IPLC');
        expect(preview.content).not.toContain('IEPL');

        // Restoring the same snapshot again matches the materialised row: no extra pool rows.
        const rowsAfterRestore = await countPoolRows();
        await restoreSnapshot(env, initialSnapshotId);
        expect(await countPoolRows()).toBe(rowsAfterRestore);
        expect((await getTemplateById(env, created.template.id)).template.baseBody.poolRefs).toEqual(
          afterRestore.template.baseBody.poolRefs,
        );
      } finally {
        await close();
      }
    });

    it('restores a template version with the pool content recorded in that version after the referenced pool was edited', async () => {
      const { database, close } = await setupFreshDb();
      try {
        if (runtimeName === 'sqlite') {
          await migrateSqliteDatabase(database as SqliteDatabaseAdapter);
        } else {
          await migrateDatabase(database);
        }
        const env = makeEnv(database, runtimeName === 'sqlite' ? 'node' : 'cloudflare');
        const countPoolRows = async () =>
          (await database.prepare('SELECT COUNT(*) AS c FROM node_pools').first<{ c: number }>())!.c;

        const poolA = await createPool(env, {
          name: '版本专线',
          icon: '🚄',
          sources: 'all',
          include: 'IPLC',
          kind: 'trait',
          type: 'url-test',
          hidden: false,
        });
        const poolB = await createPool(env, {
          name: '当前专线',
          icon: '⚡',
          sources: 'all',
          include: 'IEPL',
          kind: 'trait',
          type: 'url-test',
          hidden: false,
        });

        const created = await createTemplate(env, {
          name: `Version Pool Drift ${runtimeName}`,
          slug: `version-pool-drift-${runtimeName}`,
          baseBody: snapshotDriftBaseBody(poolA.id),
        });
        // `template_versions` is read-only since beta.4, so seed the v1 body directly.
        await database
          .prepare(
            'INSERT INTO template_versions (template_id, version, resolved_body, note, created_at) VALUES (?, ?, ?, ?, ?)',
          )
          .bind(created.template.id, 1, JSON.stringify(created.resolvedBody), 'v1', created.template.updatedAt)
          .run();
        expect(await countPoolRows()).toBe(2);

        // Regression: restoring a version whose pools still match the current rows reuses them.
        await restoreTemplateVersion(env, created.template.id, 1);
        expect(await countPoolRows()).toBe(2);
        expect((await getTemplateById(env, created.template.id)).template.baseBody.poolRefs).toEqual([
          poolA.id,
          'builtin:all-auto',
        ]);

        // Switch the template to another pool, then edit the originally versioned pool elsewhere.
        await updateTemplate(env, created.template.id, { baseBody: snapshotDriftBaseBody(poolB.id) });
        await updatePool(env, poolA.id, { include: 'IEPL' });

        const restoredVersion = await restoreTemplateVersion(env, created.template.id, 1);
        expect(restoredVersion.restoredFrom).toBe(1);

        const afterRestore = await getTemplateById(env, created.template.id);
        const restoredPool = afterRestore.template.baseBody.pools?.find((pool) => pool.name === '版本专线');
        expect(restoredPool?.include).toBe('IPLC');
        expect(restoredPool?.id).toBe(poolA.id);

        const restoredRef = afterRestore.template.baseBody.poolRefs?.[0];
        expect(restoredRef).toBeTruthy();
        expect(restoredRef).not.toBe(poolA.id);
        const restoredRow = await database
          .prepare('SELECT body FROM node_pools WHERE id = ?')
          .bind(restoredRef)
          .first<{ body: string }>();
        expect((JSON.parse(restoredRow!.body) as { include?: string }).include).toBe('IPLC');

        const editedRow = await database
          .prepare('SELECT body FROM node_pools WHERE id = ?')
          .bind(poolA.id)
          .first<{ body: string }>();
        expect((JSON.parse(editedRow!.body) as { include?: string }).include).toBe('IEPL');

        // Every restored ref stays resolvable (`builtin:*` or an existing `node_pools` row).
        for (const ref of afterRestore.template.baseBody.poolRefs ?? []) {
          if (ref.startsWith('builtin:')) continue;
          const row = await database
            .prepare('SELECT name FROM node_pools WHERE id = ?')
            .bind(ref)
            .first<{ name: string }>();
          expect(row?.name).toBeTruthy();
        }

        // Restoring the same version again matches the materialised row: no extra pool rows.
        const rowsAfterRestore = await countPoolRows();
        await restoreTemplateVersion(env, created.template.id, 1);
        expect(await countPoolRows()).toBe(rowsAfterRestore);
      } finally {
        await close();
      }
    });

    describe('API, dual-write, pool edit propagation, snapshot restore, and backup round-trip', () => {
      let database: DatabasePort;
      let env: Env;
      let close: () => Promise<void> = async () => {};
      let adminCookie = '';
      const app = createApp();

      beforeAll(async () => {
        const ready = await setupFreshDb();
        database = ready.database;
        close = ready.close;
        if (runtimeName === 'sqlite') {
          await migrateSqliteDatabase(database as SqliteDatabaseAdapter);
        } else {
          await migrateDatabase(database);
        }
        env = makeEnv(database, runtimeName === 'sqlite' ? 'node' : 'cloudflare');

        const login = await app.request(
          `${ORIGIN}/api/auth/login`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: ORIGIN },
            body: JSON.stringify({ password: 'test-password' }),
          },
          env,
        );
        expect(login.status).toBe(200);
        adminCookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
      });

      afterAll(async () => {
        await close();
      });

      const adminFetch = (path: string, init: RequestInit = {}) => {
        const method = (init.method ?? 'GET').toUpperCase();
        const writeHeaders = ['GET', 'HEAD', 'OPTIONS'].includes(method)
          ? {}
          : { origin: ORIGIN, 'content-type': 'application/json' };
        return app.request(
          `${ORIGIN}${path}`,
          {
            ...init,
            headers: {
              cookie: adminCookie,
              ...writeHeaders,
              ...(init.headers ?? {}),
            },
          },
          env,
        );
      };

      it('supports /api/pools CRUD, dual-write with beta.3 compatibility, shared-pool edit & snapshot restore propagation, and auth/409/400/403 guards', async () => {
        // Unauthenticated request -> 401
        expect((await app.request(`${ORIGIN}/api/pools`, {}, env)).status).toBe(401);

        // Builtin PUT/DELETE -> writes builtin_edits(kind='pool') and resets cleanly
        const putBuiltinRes = await adminFetch('/api/pools/builtin:hk', {
          method: 'PUT',
          body: JSON.stringify({ name: '修改香港' }),
        });
        expect(putBuiltinRes.status).toBe(200);
        const putBuiltinPayload = (await putBuiltinRes.json()) as {
          pool: { id: string; name: string; edited: boolean };
        };
        expect(putBuiltinPayload.pool.id).toBe('builtin:hk');
        expect(putBuiltinPayload.pool.name).toBe('修改香港');
        expect(putBuiltinPayload.pool.edited).toBe(true);

        const delBuiltinRes = await adminFetch('/api/pools/builtin:hk', { method: 'DELETE' });
        expect(delBuiltinRes.status).toBe(200);

        // GET builtin pool
        const getBuiltinRes = await adminFetch('/api/pools/builtin:hk');
        expect(getBuiltinRes.status).toBe(200);
        const builtinPayload = (await getBuiltinRes.json()) as {
          pool: { id: string; origin: string; edited: boolean };
        };
        expect(builtinPayload.pool.id).toBe('builtin:hk');
        expect(builtinPayload.pool.origin).toBe('builtin');
        expect(builtinPayload.pool.edited).toBe(false);

        // Create a user pool via POST /api/pools
        const createPoolRes = await adminFetch('/api/pools', {
          method: 'POST',
          body: JSON.stringify({
            name: '香港优选',
            icon: '🇭🇰',
            kind: 'region',
            region: 'HK',
            type: 'url-test',
            sources: 'all',
            include: 'IEPL',
            hidden: false,
          }),
        });
        expect(createPoolRes.status).toBe(201);
        const createdPool = ((await createPoolRes.json()) as { pool: { id: string; name: string } }).pool;

        // Create two templates referencing the SAME user pool via `poolRefs` (+ builtin:all-auto)
        const baseTemplateBody = {
          slots: [{ id: 'slot-main', name: '主力订阅', excludeInfo: true, udp: true }],
          poolRefs: [createdPool.id, 'builtin:all-auto'],
          cards: [
            { cardId: 'auto-select', enabled: true },
            { cardId: 'proxy-select', enabled: true },
            {
              cardId: 'domestic-direct',
              enabled: true,
              overrides: { group: { candidates: [{ kind: 'pool', poolId: createdPool.id }] } },
            },
          ],
          groupMode: 'select' as const,
          final: { kind: 'pool' as const, poolId: createdPool.id },
          output: 'full' as const,
          dns: { mode: 'fake-ip' as const },
          modules: [],
        };

        const tplA = await createTemplate(env, {
          name: `Pool DualWrite A ${runtimeName}`,
          slug: `pool-dw-a-${runtimeName}`,
          baseBody: baseTemplateBody,
        });
        const tplB = await createTemplate(env, {
          name: `Pool DualWrite B ${runtimeName}`,
          slug: `pool-dw-b-${runtimeName}`,
          baseBody: baseTemplateBody,
        });

        // Verify dual-write: raw DB row has BOTH `poolRefs` AND matching inline `pools`
        const rawRowA = await database
          .prepare('SELECT base_body FROM templates WHERE id = ?')
          .bind(tplA.template.id)
          .first<{ base_body: string }>();
        const rawJsonA = JSON.parse(rawRowA!.base_body) as {
          poolRefs?: string[];
          pools?: Array<{ id: string; name: string }>;
        };
        expect(rawJsonA.poolRefs).toEqual([createdPool.id, 'builtin:all-auto']);
        expect(rawJsonA.pools?.map((p) => p.name)).toEqual(['香港优选', ALL_AUTO_POOL.name]);

        // Verify beta.3 compatibility: reading ONLY inline `pools` produces byte-identical output
        const iconPack = await loadCachedIconPackEntries(env);
        const beta4PreviewA = await previewTemplateById(env, tplA.template.id, { client: 'mihomo', baseUrl: ORIGIN });
        const beta3PreviewA = compileLikeBeta3InlineOnly(rawRowA!.base_body, {
          templateName: tplA.template.name,
          generatedAt: tplA.template.updatedAt,
          iconPack,
        });
        expect(beta3PreviewA).toBe(beta4PreviewA.content);
        expect(beta4PreviewA.content).toContain('香港优选');

        // Verify GET /api/pools lists usedBy for both createdPool and builtin:all-auto
        const listRes = await adminFetch('/api/pools');
        expect(listRes.status).toBe(200);
        const listed = (await listRes.json()) as {
          pools: Array<{ id: string; usedBy: Array<{ id: string; name: string }> }>;
        };
        const listedUserPool = listed.pools.find((p) => p.id === createdPool.id);
        expect(listedUserPool?.usedBy.map((u) => u.id).sort()).toEqual([tplA.template.id, tplB.template.id].sort());

        // Verify DELETE referenced pool -> 409 with usedBy
        const delConflictRes = await adminFetch(`/api/pools/${createdPool.id}`, { method: 'DELETE' });
        expect(delConflictRes.status).toBe(409);
        const conflictJson = (await delConflictRes.json()) as { details?: { usedBy?: Array<{ id: string }> } };
        expect(conflictJson.details?.usedBy?.map((u) => u.id).sort()).toEqual(
          [tplA.template.id, tplB.template.id].sort(),
        );

        // Verify beta.4 read authority: if DB node_pools changes directly, beta.4 read reflects it
        // (and PUT /api/pools/:id syncs inline pools + snapshots cleanly)
        const putRes = await adminFetch(`/api/pools/${createdPool.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: '香港极速专线',
            type: 'fallback',
            include: 'IPLC',
          }),
        });
        expect(putRes.status).toBe(200);
        const putPayload = (await putRes.json()) as {
          pool: { name: string; type: string };
          updatedTemplateIds: string[];
        };
        expect(putPayload.pool.name).toBe('香港极速专线');
        expect(putPayload.pool.type).toBe('fallback');
        expect(putPayload.updatedTemplateIds.sort()).toEqual([tplA.template.id, tplB.template.id].sort());

        // Both templates reflect the pool modification in compiled output & inline `pools` & snapshots
        const afterEditA = await previewTemplateById(env, tplA.template.id, { client: 'mihomo', baseUrl: ORIGIN });
        const afterEditB = await previewTemplateById(env, tplB.template.id, { client: 'mihomo', baseUrl: ORIGIN });
        expect(afterEditA.content).toContain('香港极速专线');
        expect(afterEditA.content).not.toContain('香港优选');
        expect(afterEditB.content).toContain('香港极速专线');

        const snapsA = await database
          .prepare(
            "SELECT summary FROM snapshots WHERE kind = 'template' AND object_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
          )
          .bind(tplA.template.id)
          .first<{ summary: string }>();
        const snapsB = await database
          .prepare(
            "SELECT summary FROM snapshots WHERE kind = 'template' AND object_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
          )
          .bind(tplB.template.id)
          .first<{ summary: string }>();
        expect(snapsA?.summary).toBe('节点池「香港极速专线」已修改');
        expect(snapsB?.summary).toBe('节点池「香港极速专线」已修改');

        // Pool snapshots exist and support diff + restore propagating back to both templates
        const poolSnapsRes = await adminFetch(`/api/snapshots?kind=pool&objectId=${createdPool.id}`);
        expect(poolSnapsRes.status).toBe(200);
        const poolSnaps = ((await poolSnapsRes.json()) as { snapshots: Array<{ id: string; summary: string }> })
          .snapshots;
        expect(poolSnaps.length).toBe(2);
        const initialPoolSnapId = poolSnaps[1].id;

        const diffPoolRes = await adminFetch(`/api/snapshots/${initialPoolSnapId}/diff?against=current`);
        expect(diffPoolRes.status).toBe(200);
        expect(await diffPoolRes.json()).toMatchObject({ hasChanges: true, kind: 'pool', objectId: createdPool.id });

        const restorePoolRes = await adminFetch(`/api/snapshots/${initialPoolSnapId}/restore`, { method: 'POST' });
        expect(restorePoolRes.status).toBe(200);
        const afterRestoreA = await previewTemplateById(env, tplA.template.id, { client: 'mihomo', baseUrl: ORIGIN });
        const afterRestoreB = await previewTemplateById(env, tplB.template.id, { client: 'mihomo', baseUrl: ORIGIN });
        expect(afterRestoreA.content).toContain('香港优选');
        expect(afterRestoreA.content).not.toContain('香港极速专线');
        expect(afterRestoreB.content).toContain('香港优选');

        // Telegram Mini App write -> 403, read -> 200; bad CSRF origin -> 403
        const botToken = '123456:pool-tg-token';
        const tgEnv: Env = {
          ...env,
          TELEGRAM: {
            enabled: true,
            botToken,
            webhookSecret: 'hook-secret',
            webhookUrl: `${ORIGIN}/api/telegram/webhook`,
            miniAppUrl: ORIGIN,
            userId: '1001',
            notificationChatId: '1001',
            updateMaxAgeSeconds: 300,
            sessionTtlSeconds: 1800,
            sessionMaxLifetimeSeconds: 604800,
            rateLimitPerMinute: 30,
            syncNotificationEnabled: false,
            production: false,
          },
        };
        const tgLogin = await app.request(
          `${ORIGIN}/api/telegram/session`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: ORIGIN },
            body: JSON.stringify({ initData: buildTelegramInitData(botToken, 1001, Math.floor(Date.now() / 1000)) }),
          },
          tgEnv,
        );
        expect(tgLogin.status).toBe(201);
        const tgCookie = tgLogin.headers.get('set-cookie')?.split(';')[0] ?? '';

        expect((await app.request(`${ORIGIN}/api/pools`, { headers: { cookie: tgCookie } }, tgEnv)).status).toBe(200);
        expect(
          (
            await app.request(
              `${ORIGIN}/api/pools`,
              {
                method: 'POST',
                headers: { cookie: tgCookie, origin: ORIGIN, 'content-type': 'application/json' },
                body: JSON.stringify({ name: 'TG Pool', kind: 'all', type: 'url-test' }),
              },
              tgEnv,
            )
          ).status,
        ).toBe(403);
        expect(
          (
            await app.request(
              `${ORIGIN}/api/pools/${createdPool.id}`,
              {
                method: 'PUT',
                headers: { cookie: tgCookie, origin: ORIGIN, 'content-type': 'application/json' },
                body: JSON.stringify({ name: 'TG Edit' }),
              },
              tgEnv,
            )
          ).status,
        ).toBe(403);
        expect(
          (
            await app.request(
              `${ORIGIN}/api/pools/${createdPool.id}`,
              {
                method: 'DELETE',
                headers: { cookie: tgCookie, origin: ORIGIN },
              },
              tgEnv,
            )
          ).status,
        ).toBe(403);

        // CSRF bad origin check
        expect(
          (
            await app.request(
              `${ORIGIN}/api/pools`,
              {
                method: 'POST',
                headers: { cookie: adminCookie, origin: 'https://evil.example', 'content-type': 'application/json' },
                body: JSON.stringify({ name: 'Evil', kind: 'all', type: 'url-test' }),
              },
              env,
            )
          ).status,
        ).toBe(403);

        // Create an unreferenced pool and delete it -> 200
        const unusedRes = await adminFetch('/api/pools', {
          method: 'POST',
          body: JSON.stringify({ name: '临时池', kind: 'all', type: 'select' }),
        });
        expect(unusedRes.status).toBe(201);
        const unusedId = ((await unusedRes.json()) as { pool: { id: string } }).pool.id;
        expect((await adminFetch(`/api/pools/${unusedId}`, { method: 'DELETE' })).status).toBe(200);
        expect((await adminFetch(`/api/pools/${unusedId}`)).status).toBe(404);
      });

      it('round-trips nodePools and poolRefs in backup and rejects broken poolRefs before touching DB', async () => {
        const poolRes = await adminFetch('/api/pools', {
          method: 'POST',
          body: JSON.stringify({
            name: '备份测试节点池',
            icon: '🇸🇬',
            kind: 'region',
            region: 'SG',
            type: 'url-test',
            sources: 'all',
            hidden: false,
          }),
        });
        expect(poolRes.status).toBe(201);
        const poolId = ((await poolRes.json()) as { pool: { id: string } }).pool.id;

        const tpl = await createTemplate(env, {
          name: `Backup Pool Template ${runtimeName}`,
          slug: `backup-pool-tpl-${runtimeName}`,
          baseBody: {
            slots: [{ id: 'slot-main', name: '主力订阅', excludeInfo: true, udp: true }],
            poolRefs: [poolId, 'builtin:all-auto'],
            cards: [
              { cardId: 'auto-select', enabled: true },
              {
                cardId: 'proxy-select',
                enabled: true,
                overrides: { group: { candidates: [{ kind: 'pool', poolId }] } },
              },
            ],
            groupMode: 'select',
            final: { kind: 'pool', poolId },
            output: 'full',
            dns: { mode: 'fake-ip' },
            modules: [],
          },
        });
        const beforeCompile = (await previewTemplateById(env, tpl.template.id, { client: 'mihomo', baseUrl: ORIGIN }))
          .content;

        const exported = await getBackupData(env, { includeSnapshots: true });
        expect(exported.nodePools.some((p) => p.id === poolId)).toBe(true);

        // Import into a brand new empty DB
        const fresh = await setupFreshDb();
        try {
          if (runtimeName === 'sqlite') {
            await migrateSqliteDatabase(fresh.database as SqliteDatabaseAdapter);
          } else {
            await migrateDatabase(fresh.database);
          }
          const freshEnv = makeEnv(fresh.database, runtimeName === 'sqlite' ? 'node' : 'cloudflare');

          // Bad reference must be rejected BEFORE any DB mutation
          const badBackup = structuredClone(exported);
          const targetTpl = badBackup.templates.find((t) => t.id === tpl.template.id)!;
          (targetTpl.baseBody as { poolRefs?: string[] }).poolRefs = ['pool_nonexistent'];
          await expect(importRulesData(freshEnv, badBackup)).rejects.toThrow(/不存在/);
          expect(await fresh.database.prepare('SELECT COUNT(*) AS c FROM node_pools').first<{ c: number }>()).toEqual({
            c: 0,
          });
          expect(await fresh.database.prepare('SELECT COUNT(*) AS c FROM templates').first<{ c: number }>()).toEqual({
            c: 0,
          });

          // Unknown builtin ref also rejected atomically
          const badBuiltinBackup = structuredClone(exported);
          (
            badBuiltinBackup.templates.find((t) => t.id === tpl.template.id)!.baseBody as { poolRefs?: string[] }
          ).poolRefs = ['builtin:nonexistent'];
          await expect(importRulesData(freshEnv, badBuiltinBackup)).rejects.toThrow(/不存在/);
          expect(await fresh.database.prepare('SELECT COUNT(*) AS c FROM templates').first<{ c: number }>()).toEqual({
            c: 0,
          });

          // Valid backup restores cleanly and compiles identically
          await importRulesData(freshEnv, exported);
          const restoredTpl = await getTemplateById(freshEnv, tpl.template.id);
          expect(restoredTpl.template.baseBody.poolRefs).toEqual([poolId, 'builtin:all-auto']);
          const afterCompile = (
            await previewTemplateById(freshEnv, tpl.template.id, { client: 'mihomo', baseUrl: ORIGIN })
          ).content;
          expect(afterCompile).toBe(beforeCompile);
        } finally {
          await fresh.close();
        }
      });
    });
  });
}

runNodePoolsSuite('sqlite', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'private-rules-b4-p1b-sqlite-'));
  const database = new SqliteDatabaseAdapter(join(dir, 'test.db'));
  return {
    database,
    close: async () => {
      database.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
});

runNodePoolsSuite('d1', async () => {
  const miniflare = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok") } }',
    d1Databases: ['DB'],
  });
  const binding = await miniflare.getD1Database('DB');
  const database = new D1DatabaseAdapter(binding);
  return {
    database,
    close: async () => miniflare.dispose(),
  };
});
