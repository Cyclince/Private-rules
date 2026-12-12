import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getBackupData, importBackupWithMetadata, importRulesData } from '../../src/application/backup';
import { createCard } from '../../src/application/cards';
import type { DatabasePort } from '../../src/application/ports/database';
import { createPublication, updatePublication } from '../../src/application/publications';
import { addRule, createCategory } from '../../src/application/rulesets';
import {
  listSnapshots,
  pinSnapshot,
  pruneSnapshotsForObject,
  recordSnapshot,
  restoreSnapshot,
} from '../../src/application/snapshots';
import { createTemplate, getTemplateById, updateTemplate } from '../../src/application/templates';
import { SnapshotsRepository } from '../../src/data/repositories/snapshots';
import { PublicationsRepository } from '../../src/data/repositories/publications';
import { createApp } from '../../src/server/app';
import { migrateDatabase } from '../../src/data/migrate';
import { D1DatabaseAdapter } from '../../src/infrastructure/database/d1/adapter';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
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
    query_id: `query-snap-sec-${userId}-${authDate}`,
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

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ORIGIN = 'https://rules.example.com';

function runSnapshotsAndBackupSuite(
  name: string,
  setup: () => Promise<{ database: DatabasePort; close: () => Promise<void> }>,
) {
  describe(`${name}: snapshots & backup`, () => {
    let database: DatabasePort;
    let env: Env;
    let close: () => Promise<void> = async () => {};
    let adminCookie = '';
    const app = createApp();

    beforeAll(async () => {
      const ready = await setup();
      database = ready.database;
      close = ready.close;
      env = {
        DB: database,
        ASSETS: { fetch: async () => new Response('<html></html>') },
        ADMIN_PASSWORD: 'test-password',
        SESSION_SECRET: '0123456789abcdef0123456789abcdef',
        RULE_TOKEN: 'test-rule-token',
        RUNTIME: name === 'sqlite' ? 'node' : 'cloudflare',
      };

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

    it('records snapshots on template save, summarizes changes, supports pin/diff/restore/undo, and enforces auth/CSRF/Telegram read-only', async () => {
      const created = await createTemplate(env, {
        name: 'Snapshot Flow Template',
        slug: `snap-tpl-${name}`,
        starterTier: 'light',
      });
      const templateId = created.template.id;

      // Update template without an explicit note -> auto summary lists changed top-level fields
      await updateTemplate(env, templateId, {
        baseBody: {
          ...created.template.baseBody,
          output: 'minimal',
          dns: { mode: 'redir-host' },
        },
      });

      const listRes = await adminFetch(`/api/snapshots?kind=template&objectId=${templateId}`);
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        snapshots: Array<{ id: string; reason: string; summary: string; pinned: boolean }>;
      };
      expect(listJson.snapshots).toHaveLength(2);
      expect(listJson.snapshots[0].reason).toBe('save');
      expect(listJson.snapshots[0].summary).toContain('修改了');
      expect(listJson.snapshots[0].summary).toContain('dns');
      expect(listJson.snapshots[0].summary).toContain('output');
      expect(listJson.snapshots[1].summary).toBe('初始创建');

      // template_versions was never written and current_version stayed at 1
      expect(
        await database
          .prepare('SELECT COUNT(*) AS c FROM template_versions WHERE template_id = ?')
          .bind(templateId)
          .first<{ c: number }>(),
      ).toEqual({ c: 0 });
      expect((await getTemplateById(env, templateId)).template.currentVersion).toBe(1);

      const initialSnapId = listJson.snapshots[1].id;
      const latestSnapId = listJson.snapshots[0].id;

      // Diff initial snapshot against current and against latest
      const diffCurrentRes = await adminFetch(`/api/snapshots/${initialSnapId}/diff?against=current`);
      expect(diffCurrentRes.status).toBe(200);
      const diffCurrent = (await diffCurrentRes.json()) as {
        hasChanges: boolean;
        changedFields: string[];
        templateDiff?: { dnsChanged: boolean; outputChanged: boolean };
      };
      expect(diffCurrent.hasChanges).toBe(true);
      expect(diffCurrent.changedFields).toEqual(expect.arrayContaining(['dns', 'output']));
      expect(diffCurrent.templateDiff?.dnsChanged).toBe(true);
      expect(diffCurrent.templateDiff?.outputChanged).toBe(true);

      const diffSnapRes = await adminFetch(`/api/snapshots/${initialSnapId}/diff?against=${latestSnapId}`);
      expect(diffSnapRes.status).toBe(200);
      expect(await diffSnapRes.json()).toMatchObject({ hasChanges: true, against: latestSnapId });

      // Pin & unpin
      const pinRes = await adminFetch(`/api/snapshots/${initialSnapId}/pin`, {
        method: 'POST',
        body: JSON.stringify({ pinned: true }),
      });
      expect(pinRes.status).toBe(200);
      expect(await pinRes.json()).toMatchObject({ snapshot: { id: initialSnapId, pinned: true } });

      // Unauthenticated & CSRF rejection checks
      expect((await app.request(`/api/snapshots?kind=template&objectId=${templateId}`, {}, env)).status).toBe(401);
      expect(
        (
          await app.request(
            `/api/snapshots/${initialSnapId}/pin`,
            {
              method: 'POST',
              headers: { cookie: adminCookie, 'content-type': 'application/json', origin: 'https://evil.example' },
              body: JSON.stringify({ pinned: false }),
            },
            env,
          )
        ).status,
      ).toBe(403);

      // Restore initial snapshot -> pre-restore snapshot (redir-host) + restore snapshot (fake-ip)
      const restoreRes = await adminFetch(`/api/snapshots/${initialSnapId}/restore`, { method: 'POST' });
      expect(restoreRes.status).toBe(200);
      const restoredPayload = (await restoreRes.json()) as {
        restored: boolean;
        preRestoreSnapshot: { id: string; reason: string };
        snapshot: { id: string; reason: string };
      };
      expect(restoredPayload.restored).toBe(true);
      expect(restoredPayload.preRestoreSnapshot.reason).toBe('save');
      expect(restoredPayload.snapshot.reason).toBe('restore');
      expect((await getTemplateById(env, templateId)).resolvedBody.dns.mode).toBe('fake-ip');

      // Undo the restore by restoring the pre-restore snapshot -> back to redir-host
      const undo = await restoreSnapshot(env, restoredPayload.preRestoreSnapshot.id);
      expect(undo.snapshot.reason).toBe('restore');
      expect((await getTemplateById(env, templateId)).resolvedBody.dns.mode).toBe('redir-host');

      const afterUndo = await listSnapshots(env, 'template', templateId);
      expect(afterUndo[0].reason).toBe('restore');
    });

    it('exports backup without snapshots by default, supports includeSnapshots=true, imports v1/v2 without new fields, and writes before-restore-backup', async () => {
      // Seed one nodePool and one builtinEdit row directly to verify backup round-trip
      await database
        .prepare(
          `INSERT INTO node_pools (id, slug, name, icon, body, origin, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          'pool_backup_1',
          'pool-backup-1',
          'Backup Pool',
          null,
          JSON.stringify({ name: 'Backup Pool', kind: 'region', region: 'HK', type: 'url-test', sources: 'all' }),
          'user',
          '2026-11-28T00:00:00.000Z',
          '2026-11-28T00:00:00.000Z',
        )
        .run();
      await database
        .prepare(
          `INSERT INTO builtin_edits (kind, key, ops, base_fingerprint, base_body, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind('card', 'telegram', '[]', 'fp-1', JSON.stringify({ name: 'Telegram' }), '2026-11-28T00:00:00.000Z')
        .run();

      // Default GET /api/backup (includeSnapshots=false) omits `snapshots`
      const defaultRes = await adminFetch('/api/backup');
      expect(defaultRes.status).toBe(200);
      const defaultBackup = (await defaultRes.json()) as Record<string, unknown>;
      expect(defaultBackup.version).toBe(2);
      expect('snapshots' in defaultBackup).toBe(false);
      expect(Array.isArray(defaultBackup.nodePools)).toBe(true);
      expect((defaultBackup.nodePools as unknown[]).length).toBe(1);
      expect(Array.isArray(defaultBackup.builtinEdits)).toBe(true);
      expect((defaultBackup.builtinEdits as unknown[]).length).toBe(1);

      // includeSnapshots=true outputs `snapshots`
      const withSnapsRes = await adminFetch('/api/backup?includeSnapshots=true');
      expect(withSnapsRes.status).toBe(200);
      const withSnaps = (await withSnapsRes.json()) as { snapshots?: unknown[] };
      expect(Array.isArray(withSnaps.snapshots)).toBe(true);
      expect(withSnaps.snapshots!.length).toBeGreaterThan(0);

      // Import v1 backup (missing cards/templates/publications/nodePools/builtinEdits/snapshots)
      await importRulesData(env, {
        version: 1,
        settings: { policyName: 'DIRECT' },
        categories: [
          {
            name: 'v1-imported',
            tokenLinksEnabled: true,
            publicLinksEnabled: false,
            rules: [{ value: 'v1.example', type: 'DOMAIN-SUFFIX', enabled: true }],
            sources: [],
          },
        ],
      });
      const beforeRestoreSnaps = await database
        .prepare("SELECT COUNT(*) AS c FROM snapshots WHERE reason = 'before-restore-backup'")
        .first<{ c: number }>();
      expect((beforeRestoreSnaps?.c ?? 0) >= 1).toBe(true);

      // Import v2 backup missing nodePools/builtinEdits/snapshots -> missing fields treated as empty
      await importRulesData(env, {
        version: 2,
        settings: { policyName: 'PROXY' },
        categories: [],
        cards: [],
        templates: [],
        publications: [],
      });
      const exportedAfter = await getBackupData(env, { includeSnapshots: false });
      expect(exportedAfter.nodePools).toEqual([]);
      expect(exportedAfter.builtinEdits).toEqual([]);
      expect('snapshots' in exportedAfter).toBe(false);

      // Round-trip full backup WITH nodePools, builtinEdits, and snapshots
      await importRulesData(env, withSnaps);
      const restoredFull = await getBackupData(env, { includeSnapshots: true });
      expect(restoredFull.nodePools).toHaveLength(1);
      expect(restoredFull.builtinEdits).toHaveLength(1);
      expect(restoredFull.snapshots!.some((item) => item.reason === 'before-restore-backup')).toBe(true);
    });

    it('freezes publication output when pinned to a snapshot, unpins cleanly, protects pinned snapshots from pruning, errors instead of falling back, supports legacy pinnedVersion, and preserves pinned snapshots on includeSnapshots=false backup', async () => {
      // 1. Create a template in beta.4 and record an initial snapshot (final = DIRECT)
      const created = await createTemplate(env, {
        name: `Pin Freeze Tpl ${name}`,
        slug: `pin-freeze-${name}`,
        starterTier: 'light',
      });
      const templateId = created.template.id;
      const directBody = {
        ...created.template.baseBody,
        modules: [],
        final: { kind: 'builtin' as const, id: 'DIRECT' as const },
      };
      await updateTemplate(env, templateId, { baseBody: directBody, note: 'direct-snap' });
      const snapsAfterDirect = await listSnapshots(env, 'template', templateId);
      const pinnedSnapId = snapsAfterDirect[0].id;

      // Also create an old (>30d) snapshot so we can test 30d + >100 protection
      const oldSnap = await recordSnapshot(env, {
        kind: 'template',
        objectId: templateId,
        reason: 'save',
        body: directBody,
        summary: 'old-pinned-snap',
        createdAt: '2026-01-01T00:00:00.000Z',
        pruneNow: '2026-01-01T00:00:00.000Z',
      });

      // 2. Reject invalid pinnedSnapshotId / pinnedVersion on create
      expect(
        (
          await adminFetch('/api/publications', {
            method: 'POST',
            body: JSON.stringify({
              slug: `pin-bad-snap-${name}`,
              templateId,
              pinnedSnapshotId: 'snap_does_not_exist',
              clients: ['mihomo'],
              access: 'public',
            }),
          })
        ).status,
      ).toBe(400);

      // Even though template.currentVersion === 1, pinnedVersion: 1 on a beta.4 template without tv: snapshot MUST fail 400
      expect(
        (
          await adminFetch('/api/publications', {
            method: 'POST',
            body: JSON.stringify({
              slug: `pin-bad-ver-${name}`,
              templateId,
              pinnedVersion: 1,
              clients: ['mihomo'],
              access: 'public',
            }),
          })
        ).status,
      ).toBe(400);

      // Create another template and try cross-template snapshot pinning -> 400
      const otherTpl = await createTemplate(env, {
        name: `Other Tpl ${name}`,
        slug: `other-tpl-${name}`,
        starterTier: 'light',
      });
      const otherSnapId = (await listSnapshots(env, 'template', otherTpl.template.id))[0].id;
      expect(
        (
          await adminFetch('/api/publications', {
            method: 'POST',
            body: JSON.stringify({
              slug: `pin-cross-tpl-${name}`,
              templateId,
              pinnedSnapshotId: otherSnapId,
              clients: ['mihomo'],
              access: 'public',
            }),
          })
        ).status,
      ).toBe(400);

      // 3. Create publication pinned to `oldSnap.id` (which has final=DIRECT)
      const pubSlug = `pin-pub-${name}`;
      const createPubRes = await adminFetch('/api/publications', {
        method: 'POST',
        body: JSON.stringify({
          slug: pubSlug,
          templateId,
          pinnedSnapshotId: oldSnap.id,
          clients: ['mihomo'],
          access: 'public',
        }),
      });
      expect(createPubRes.status).toBe(201);
      const createdPub = (await createPubRes.json()) as {
        publication: { id: string; pinnedSnapshotId?: string; pinnedVersion?: number };
      };
      expect(createdPub.publication.pinnedSnapshotId).toBe(oldSnap.id);
      expect(createdPub.publication.pinnedVersion).toBeUndefined();

      const pubId = createdPub.publication.id;
      const pinnedRes1 = await app.request(`${ORIGIN}/p/${pubSlug}/mihomo.yaml`, {}, env);
      expect(pinnedRes1.status).toBe(200);
      const pinnedYaml1 = await pinnedRes1.text();
      expect(pinnedYaml1).toContain('MATCH,DIRECT');

      // 4. Modify template (final -> REJECT) AND push >100 new snapshots -> pinned output is UNCHANGED and oldSnap is NEVER pruned
      await updateTemplate(env, templateId, {
        baseBody: { ...created.template.baseBody, modules: [], final: { kind: 'builtin', id: 'REJECT' } },
        note: 'switch-to-reject',
      });
      const pinnedRes2 = await app.request(`${ORIGIN}/p/${pubSlug}/mihomo.yaml`, {}, env);
      expect(pinnedRes2.status).toBe(200);
      expect(await pinnedRes2.text()).toBe(pinnedYaml1);

      for (let i = 0; i < 105; i += 1) {
        await recordSnapshot(env, {
          kind: 'template',
          objectId: templateId,
          reason: 'save',
          body: { ...created.template.baseBody, modules: [], final: { kind: 'builtin', id: 'REJECT' } },
          summary: `flood-${i}`,
        });
      }
      const survivingSnaps = await listSnapshots(env, 'template', templateId);
      expect(survivingSnaps.some((s) => s.id === oldSnap.id)).toBe(true);

      // 5. Backup with includeSnapshots=false MUST still include the snapshot referenced by `pubId`, and survive import
      const backupWithoutSnaps = await getBackupData(env, { includeSnapshots: false });
      expect(backupWithoutSnaps.publications.find((p) => p.id === pubId)?.pinnedSnapshotId).toBe(oldSnap.id);
      expect(backupWithoutSnaps.snapshots?.map((s) => s.id)).toEqual([oldSnap.id]);

      await importRulesData(env, backupWithoutSnaps);
      const pinnedAfterImportRes = await app.request(`${ORIGIN}/p/${pubSlug}/mihomo.yaml`, {}, env);
      expect(pinnedAfterImportRes.status).toBe(200);
      expect(await pinnedAfterImportRes.text()).toBe(pinnedYaml1);

      // 6. Legacy `pinnedVersion` API compatibility: maps to `tv:<templateId>:<version>` snapshot and writes only `pinned_snapshot_id`
      const tvSnapId = `tv:${templateId}:1`;
      await database
        .prepare(
          `INSERT INTO snapshots (id, kind, object_id, created_at, reason, summary, body, pinned)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          tvSnapId,
          'template',
          templateId,
          '2026-10-01T00:00:00.000Z',
          'migrate',
          'legacy v1',
          JSON.stringify(directBody),
          0,
        )
        .run();
      const legacyPubRes = await adminFetch('/api/publications', {
        method: 'POST',
        body: JSON.stringify({
          slug: `legacy-ver-pub-${name}`,
          templateId,
          pinnedVersion: 1,
          clients: ['mihomo'],
          access: 'public',
        }),
      });
      expect(legacyPubRes.status).toBe(201);
      const legacyPub = (await legacyPubRes.json()) as { publication: { id: string; pinnedSnapshotId?: string } };
      expect(legacyPub.publication.pinnedSnapshotId).toBe(tvSnapId);
      const rawLegacyRow = await database
        .prepare('SELECT pinned_version, pinned_snapshot_id FROM publications WHERE id = ?')
        .bind(legacyPub.publication.id)
        .first<{ pinned_version: number | null; pinned_snapshot_id: string | null }>();
      expect(rawLegacyRow).toEqual({ pinned_version: null, pinned_snapshot_id: tvSnapId });

      // 7. Unpinning via pinnedSnapshotId: null switches delivery back to live template (MATCH,REJECT)
      const unpinRes = await adminFetch(`/api/publications/${pubId}`, {
        method: 'PATCH',
        body: JSON.stringify({ pinnedSnapshotId: null }),
      });
      expect(unpinRes.status).toBe(200);
      const liveAfterUnpinRes = await app.request(`${ORIGIN}/p/${pubSlug}/mihomo.yaml`, {}, env);
      expect(liveAfterUnpinRes.status).toBe(200);
      expect(await liveAfterUnpinRes.text()).toContain('MATCH,REJECT');

      // 8. DB FK constraint blocks pointing pinned_snapshot_id to a missing snapshot, and missing runtime snapshot read returns 5xx error (NEVER falls back to live template)
      await expect(
        database
          .prepare('UPDATE publications SET pinned_snapshot_id = ? WHERE id = ?')
          .bind('snap_missing_corrupt', pubId)
          .run(),
      ).rejects.toThrow();

      const repinRes = await adminFetch(`/api/publications/${pubId}`, {
        method: 'PATCH',
        body: JSON.stringify({ pinnedSnapshotId: oldSnap.id }),
      });
      expect(repinRes.status).toBe(200);
      const findSpy = vi.spyOn(SnapshotsRepository.prototype, 'findById').mockResolvedValueOnce(null);
      const brokenPinRes = await app.request(`${ORIGIN}/p/${pubSlug}/mihomo.yaml`, {}, env);
      findSpy.mockRestore();
      expect(brokenPinRes.status).toBe(500);
      expect(await brokenPinRes.json()).toMatchObject({ ok: false, code: 'INTERNAL' });

      // Missing legacy pinned_version (when pinned_snapshot_id is NULL) also returns 500 instead of falling back
      await database
        .prepare('UPDATE publications SET pinned_snapshot_id = NULL, pinned_version = 42 WHERE id = ?')
        .bind(pubId)
        .run();
      const brokenLegacyRes = await app.request(`${ORIGIN}/p/${pubSlug}/mihomo.yaml`, {}, env);
      expect(brokenLegacyRes.status).toBe(500);
      expect(await brokenLegacyRes.json()).toMatchObject({ ok: false, code: 'INTERNAL' });
      // Clean up simulated corrupt `pinned_version = 42` so subsequent tests in this describe suite see a valid DB
      await database
        .prepare('UPDATE publications SET pinned_snapshot_id = NULL, pinned_version = NULL WHERE id = ?')
        .bind(pubId)
        .run();
      expect(pinnedSnapId).toBeTruthy();
    });

    it('Group A: blocks Telegram sessions from listing or diffing settings/backup snapshots (both sides) while preserving template/card read-only and admin/API-key access without leaking secrets', async () => {
      const botToken = '777666:snap-sec-bot-token';
      const tgEnv: Env = {
        ...env,
        TELEGRAM: {
          enabled: true,
          botToken,
          webhookSecret: 'tg-wh-sec',
          webhookUrl: `${ORIGIN}/api/telegram/webhook`,
          miniAppUrl: ORIGIN,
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

      // Seed card, template, token-protected publication with node binding, and two settings/backup snapshots
      const card = await createCard(env, {
        name: `SecCard-${name}`,
        slug: `sec-card-${name}`,
        category: 'other',
        stage: 'app',
        group: { type: 'select' },
        matchers: [
          { kind: 'inline', conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'sec.example.test' } }] },
        ],
      });
      const tpl = await createTemplate(env, {
        name: `SecTpl-${name}`,
        slug: `sec-tpl-${name}`,
        starterTier: 'standard',
      });
      const pubCreated = await createPublication(env, {
        slug: `sec-pub-${name}`,
        templateId: tpl.template.id,
        clients: ['mihomo'],
        access: 'token',
      });
      const slotId = pubCreated.publication.slots[0]?.id ?? 'slot-main';
      const secretNodeUrl = `https://secret-sub.example.test/api/v1/client/subscribe?token=SUPER_SECRET_${name}`;
      await adminFetch(`/api/publications/${pubCreated.publication.id}/bindings/${slotId}`, {
        method: 'PUT',
        body: JSON.stringify({ subscriptionUrl: secretNodeUrl }),
      });

      await importRulesData(env, await getBackupData(env, { includeSnapshots: false }));
      const extraBackupSnap = await recordSnapshot(env, {
        kind: 'settings',
        objectId: 'backup',
        reason: 'before-restore-backup',
        summary: '第二次备份前快照',
        body: await getBackupData(env, { includeSnapshots: false }),
      });

      const extraCardSnap = await recordSnapshot(env, {
        kind: 'card',
        objectId: card.id,
        reason: 'save',
        summary: 'card snap',
        body: {
          name: card.name,
          category: card.category,
          stage: card.stage,
          group: card.group,
          matchers: card.matchers,
        },
      });

      const backupSnaps = await listSnapshots(env, 'settings', 'backup');
      expect(backupSnaps.length).toBeGreaterThanOrEqual(2);
      const backupSnap1Id = backupSnaps[0].id;
      const backupSnap2Id = extraBackupSnap.id;
      const tplSnapId = (await listSnapshots(env, 'template', tpl.template.id))[0].id;
      const cardSnapId = extraCardSnap.id;

      // Authenticate as real Telegram Mini App user
      const exchangeRes = await app.request(
        `${ORIGIN}/api/telegram/session`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: ORIGIN },
          body: JSON.stringify({
            initData: buildTelegramInitData(botToken, 2026, Math.floor(Date.now() / 1000)),
          }),
        },
        tgEnv,
      );
      expect(exchangeRes.status).toBe(201);
      const tgCookie = exchangeRes.headers.get('set-cookie')!.split(';')[0];

      // 1. /api/backup and settings/backup list/diff MUST reject Telegram with 403
      expect((await app.request(`${ORIGIN}/api/backup`, { headers: { cookie: tgCookie } }, tgEnv)).status).toBe(403);
      const tgListBackup = await app.request(
        `${ORIGIN}/api/snapshots?kind=settings&objectId=backup`,
        { headers: { cookie: tgCookie } },
        tgEnv,
      );
      expect(tgListBackup.status).toBe(403);
      expect(await tgListBackup.json()).toMatchObject({ ok: false, code: 'FORBIDDEN' });

      const tgDiffCurrent = await app.request(
        `${ORIGIN}/api/snapshots/${backupSnap1Id}/diff?against=current`,
        { headers: { cookie: tgCookie } },
        tgEnv,
      );
      expect(tgDiffCurrent.status).toBe(403);

      const tgDiffBothBackup = await app.request(
        `${ORIGIN}/api/snapshots/${backupSnap1Id}/diff?against=${backupSnap2Id}`,
        { headers: { cookie: tgCookie } },
        tgEnv,
      );
      expect(tgDiffBothBackup.status).toBe(403);

      // Trying to bypass by passing a template/card snapshot as `:id` and a settings snapshot as `against` MUST ALSO be 403
      const tgDiffCrossSide = await app.request(
        `${ORIGIN}/api/snapshots/${tplSnapId}/diff?against=${backupSnap1Id}`,
        { headers: { cookie: tgCookie } },
        tgEnv,
      );
      expect(tgDiffCrossSide.status).toBe(403);

      // 2. Template and card snapshots remain readable (200), writes still blocked (403)
      expect(
        (
          await app.request(
            `${ORIGIN}/api/snapshots?kind=template&objectId=${tpl.template.id}`,
            { headers: { cookie: tgCookie } },
            tgEnv,
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(
            `${ORIGIN}/api/snapshots/${tplSnapId}/diff?against=current`,
            { headers: { cookie: tgCookie } },
            tgEnv,
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(
            `${ORIGIN}/api/snapshots?kind=card&objectId=${card.id}`,
            { headers: { cookie: tgCookie } },
            tgEnv,
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(
            `${ORIGIN}/api/snapshots/${tplSnapId}/pin`,
            {
              method: 'POST',
              headers: { cookie: tgCookie, origin: ORIGIN, 'content-type': 'application/json' },
              body: JSON.stringify({ pinned: true }),
            },
            tgEnv,
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await app.request(
            `${ORIGIN}/api/snapshots/${tplSnapId}/restore`,
            {
              method: 'POST',
              headers: { cookie: tgCookie, origin: ORIGIN, 'content-type': 'application/json' },
            },
            tgEnv,
          )
        ).status,
      ).toBe(403);
      expect(cardSnapId).toBeTruthy();

      // 3. Admin and API key access still work, and neither snapshot nor diff leaks secrets
      const keyRes = await adminFetch('/api/api-keys', {
        method: 'POST',
        body: JSON.stringify({ note: `snap-admin-key-${name}` }),
      });
      expect(keyRes.status).toBe(201);
      const { apiKey } = (await keyRes.json()) as { apiKey: string };
      const apiKeyListRes = await app.request(
        `${ORIGIN}/api/snapshots?kind=settings&objectId=backup`,
        { headers: { authorization: `Bearer ${apiKey}` } },
        tgEnv,
      );
      expect(apiKeyListRes.status).toBe(200);
      const apiKeyDiffRes = await app.request(
        `${ORIGIN}/api/snapshots/${backupSnap1Id}/diff?against=current`,
        { headers: { authorization: `Bearer ${apiKey}` } },
        tgEnv,
      );
      expect(apiKeyDiffRes.status).toBe(200);

      const adminDiffRes = await adminFetch(`/api/snapshots/${backupSnap1Id}/diff?against=current`);
      expect(adminDiffRes.status).toBe(200);
      const serializedList = JSON.stringify(await apiKeyListRes.json());
      const serializedDiff = await adminDiffRes.text();
      for (const secretFragment of [secretNodeUrl, `SUPER_SECRET_${name}`, env.SESSION_SECRET!]) {
        expect(serializedList).not.toContain(secretFragment);
        expect(serializedDiff).not.toContain(secretFragment);
      }
      const rawSnapBody = await database
        .prepare('SELECT body FROM snapshots WHERE id = ?')
        .bind(backupSnap1Id)
        .first<{ body: string }>();
      expect(rawSnapBody?.body ?? '').not.toContain(secretNodeUrl);
      expect(rawSnapBody?.body ?? '').not.toContain(env.SESSION_SECRET!);
    });

    it('Group B: restores full-backup settings snapshot cleanly (rules, cards, templates, pins, nodePools, builtinEdits), diffs against current backup, supports undo without nesting, and purges QX ruleset & publication caches', async () => {
      const cache = new InMemoryCacheStore();
      const cachedEnv: Env = { ...env, SUBSCRIPTION_CACHE: cache };

      // 1. Seed initial state BEFORE backup import: policyName=PROXY, category `qx-cat`, template+pinned publication, card, nodePool
      await adminFetch('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ policyName: 'PROXY', publicLinksEnabled: true }),
      });
      const createdCat = await createCategory(cachedEnv, {
        name: `qx-cat-${name}`,
        slug: `qx-cat-${name}`,
        publicLinksEnabled: true,
        tokenLinksEnabled: false,
      });
      const catSlug = `qx-cat-${name}`;
      const catObj = createdCat.categories.find((c) => c.slug === catSlug)!;
      await addRule(cachedEnv, catObj.id, { value: 'qx-before.example.com', type: 'DOMAIN-SUFFIX' });

      const tplBefore = await createTemplate(cachedEnv, {
        name: `BackupRestoreTpl-${name}`,
        slug: `backup-restore-tpl-${name}`,
        starterTier: 'light',
      });
      await updateTemplate(cachedEnv, tplBefore.template.id, {
        baseBody: { ...tplBefore.template.baseBody, modules: [], final: { kind: 'builtin', id: 'DIRECT' } },
        note: 'snap-before',
      });
      const snapBeforeId = (await listSnapshots(cachedEnv, 'template', tplBefore.template.id))[0].id;
      const pubSlug = `backup-restore-pub-${name}`;
      await createPublication(cachedEnv, {
        slug: pubSlug,
        templateId: tplBefore.template.id,
        pinnedSnapshotId: snapBeforeId,
        clients: ['mihomo'],
        access: 'public',
      });
      await updateTemplate(cachedEnv, tplBefore.template.id, {
        baseBody: { ...tplBefore.template.baseBody, modules: [], final: { kind: 'builtin', id: 'REJECT' } },
        note: 'snap-live-reject',
      });

      // Warm BOTH QX ruleset cache and publication cache BEFORE importing a new backup
      const qxResOld = await app.request(`${ORIGIN}/rules/${catSlug}-qx.list`, {}, cachedEnv);
      expect(qxResOld.status).toBe(200);
      const qxBodyOld = await qxResOld.text();
      const qxEtagOld = qxResOld.headers.get('etag');
      expect(qxBodyOld).toContain('qx-before.example.com');
      expect(qxBodyOld).toContain(',PROXY');

      const pubResOld = await app.request(`${ORIGIN}/p/${pubSlug}/mihomo.yaml`, {}, cachedEnv);
      expect(pubResOld.status).toBe(200);
      const pubBodyOld = await pubResOld.text();
      expect(pubBodyOld).toContain('MATCH,DIRECT');

      // 2. Import a different backup: policyName=DIRECT + replaced category `other-cat` + empty templates/publications
      const importedRes = await adminFetch('/api/backup', {
        method: 'PUT',
        body: JSON.stringify({
          version: 2,
          settings: { policyName: 'DIRECT', publicLinksEnabled: true },
          categories: [
            {
              name: `other-cat-${name}`,
              slug: `other-cat-${name}`,
              publicLinksEnabled: true,
              tokenLinksEnabled: false,
              sources: [],
              rules: [{ value: 'new-only.example.com', type: 'DOMAIN-SUFFIX', options: {}, enabled: true }],
            },
          ],
          cards: [],
          templates: [],
          publications: [],
          nodePools: [],
          builtinEdits: [],
        }),
      });
      expect(importedRes.status).toBe(200);

      // Re-warm QX cache for `other-cat` while `policyName=DIRECT`, and verify before-restore snapshot diff against current
      const otherQxRes = await app.request(`${ORIGIN}/rules/other-cat-${name}-qx.list`, {}, cachedEnv);
      expect(otherQxRes.status).toBe(200);
      expect(await otherQxRes.text()).toContain(',DIRECT');

      const settingsBackupSnaps = await listSnapshots(cachedEnv, 'settings', 'backup');
      expect(settingsBackupSnaps.length).toBeGreaterThanOrEqual(1);
      const undoImportSnapId = settingsBackupSnaps[0].id;

      const diffRes = await adminFetch(`/api/snapshots/${undoImportSnapId}/diff?against=current`);
      expect(diffRes.status).toBe(200);
      const diffPayload = (await diffRes.json()) as {
        hasChanges: boolean;
        changedFields: string[];
      };
      expect(diffPayload.hasChanges).toBe(true);
      expect(diffPayload.changedFields).toEqual(expect.arrayContaining(['settings', 'categories', 'templates']));

      // 3. Restore the `before-restore-backup` snapshot via HTTP POST /api/snapshots/:id/restore
      const restoreBackupRes = await app.request(
        `${ORIGIN}/api/snapshots/${undoImportSnapId}/restore`,
        {
          method: 'POST',
          headers: { cookie: adminCookie, origin: ORIGIN, 'content-type': 'application/json' },
        },
        cachedEnv,
      );
      expect(restoreBackupRes.status, await restoreBackupRes.clone().text()).toBe(200);

      // Verify state actually restored back to PROXY + qx-cat + template + pinned publication (still frozen MATCH,DIRECT!)
      const overviewAfterRestore = (await (await adminFetch('/api/settings')).json()) as {
        settings: { policyName: string };
      };
      expect(overviewAfterRestore.settings.policyName).toBe('PROXY');

      const qxResRestored = await app.request(`${ORIGIN}/rules/${catSlug}-qx.list`, {}, cachedEnv);
      expect(qxResRestored.status).toBe(200);
      const qxBodyRestored = await qxResRestored.text();
      expect(qxBodyRestored).toContain('qx-before.example.com');
      expect(qxBodyRestored).toContain(',PROXY');
      // Previously deleted `other-cat` MUST now 404 (not served stale from cache!)
      expect((await app.request(`${ORIGIN}/rules/other-cat-${name}-qx.list`, {}, cachedEnv)).status).toBe(404);

      const pubResRestored = await app.request(`${ORIGIN}/p/${pubSlug}/mihomo.yaml`, {}, cachedEnv);
      expect(pubResRestored.status).toBe(200);
      expect(await pubResRestored.text()).toBe(pubBodyOld);

      // Now explicitly test QX cache warmup -> restore different policyName -> QX body AND ETag MUST NOT reuse old cached value!
      // Import/snapshot with policyName='REJECT' on `qx-cat`, warm cache on PROXY first (already warmed above!), restore REJECT snapshot:
      const qxCacheBeforeRes = await app.request(`${ORIGIN}/rules/${catSlug}-qx.list`, {}, cachedEnv);
      const qxEtagBefore = qxCacheBeforeRes.headers.get('etag');
      expect(qxEtagBefore).toBeTruthy();

      const preRestoreBackup = await getBackupData(cachedEnv, { includeSnapshots: false });
      const rejectSnap = await recordSnapshot(cachedEnv, {
        kind: 'settings',
        objectId: 'backup',
        reason: 'before-restore-backup',
        summary: '切换策略为 REJECT',
        body: {
          ...preRestoreBackup,
          settings: { ...preRestoreBackup.settings, policyName: 'REJECT' },
        },
      });
      const restoreRejectRes = await app.request(
        `${ORIGIN}/api/snapshots/${rejectSnap.id}/restore`,
        {
          method: 'POST',
          headers: { cookie: adminCookie, origin: ORIGIN, 'content-type': 'application/json' },
        },
        cachedEnv,
      );
      expect(restoreRejectRes.status).toBe(200);
      const restoreRejectJson = (await restoreRejectRes.json()) as {
        preRestoreSnapshot: { id: string; body: Record<string, unknown> };
      };

      const qxCacheAfterRes = await app.request(`${ORIGIN}/rules/${catSlug}-qx.list`, {}, cachedEnv);
      expect(qxCacheAfterRes.status).toBe(200);
      const qxBodyAfter = await qxCacheAfterRes.text();
      expect(qxBodyAfter).toContain(',REJECT');
      expect(qxBodyAfter).not.toContain(',PROXY');
      expect(qxCacheAfterRes.headers.get('etag')).not.toBe(qxEtagBefore);
      expect(qxEtagOld).toBeTruthy();

      // Pre-restore snapshot MUST NOT embed `settings/backup` snapshots inside `.body.snapshots` (no recursive nesting)
      const embeddedSnaps = (restoreRejectJson.preRestoreSnapshot.body.snapshots ?? []) as Array<{ kind: string }>;
      expect(embeddedSnaps.every((s) => s.kind !== 'settings')).toBe(true);

      // 4. Undo the restore (restoring `preRestoreSnapshot.id`) -> returns back to `policyName = 'PROXY'`
      const undoAgainRes = await app.request(
        `${ORIGIN}/api/snapshots/${restoreRejectJson.preRestoreSnapshot.id}/restore`,
        {
          method: 'POST',
          headers: { cookie: adminCookie, origin: ORIGIN, 'content-type': 'application/json' },
        },
        cachedEnv,
      );
      expect(undoAgainRes.status).toBe(200);
      const settingsAfterUndoAgain = (await (await adminFetch('/api/settings')).json()) as {
        settings: { policyName: string };
      };
      expect(settingsAfterUndoAgain.settings.policyName).toBe('PROXY');
    });

    it('Group C: pre-validates backup pins atomically, migrates beta.3 single-version pinnedVersion=1 cleanly, fixes batch order, and preserves pinned+unpinned templates on includeSnapshots=false import into empty DB', async () => {
      // Seed baseline state to verify failed imports leave DB untouched
      const markerSlug = `atomic-marker-${name}`;
      await adminFetch('/api/settings', { method: 'PATCH', body: JSON.stringify({ policyName: 'ATOMIC_KEEP' }) });
      const tplBaseline = await createTemplate(env, {
        name: `Atomic-${name}`,
        slug: markerSlug,
        starterTier: 'light',
      });
      const badCard = await createCard(env, {
        name: `WrongKind-${name}`,
        slug: `wrong-kind-${name}`,
        category: 'other',
        stage: 'app',
        group: { type: 'select' },
        matchers: [
          {
            kind: 'inline',
            conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'wrong.example.test' } }],
          },
        ],
      });

      const baseBackup: Record<string, unknown> = {
        version: 2,
        settings: { policyName: 'SHOULD_NOT_APPLY' },
        categories: [],
        cards: [],
        templates: [
          {
            id: `tpl-a-${name}`,
            slug: `tpl-a-${name}`,
            name: 'Template A',
            baseKind: 'builtin',
            baseBody: tplBaseline.template.baseBody,
            overlay: [],
          },
          {
            id: `tpl-b-${name}`,
            slug: `tpl-b-${name}`,
            name: 'Template B',
            baseKind: 'builtin',
            baseBody: tplBaseline.template.baseBody,
            overlay: [],
          },
        ],
        publications: [],
      };

      // 1. Reject invalid references BEFORE touching DB:
      // (a) missing pinnedSnapshotId
      const missingSnapImport = await adminFetch('/api/backup', {
        method: 'PUT',
        body: JSON.stringify({
          ...baseBackup,
          publications: [
            {
              id: `pub-bad-1-${name}`,
              slug: `pub-bad-1-${name}`,
              templateId: `tpl-a-${name}`,
              pinnedSnapshotId: 'snap_missing_xyz',
              clients: ['mihomo'],
              access: 'public',
            },
          ],
          snapshots: [],
        }),
      });
      expect(missingSnapImport.status).toBe(400);

      // (b) cross-template pinnedSnapshotId
      const crossTplImport = await adminFetch('/api/backup', {
        method: 'PUT',
        body: JSON.stringify({
          ...baseBackup,
          publications: [
            {
              id: `pub-bad-2-${name}`,
              slug: `pub-bad-2-${name}`,
              templateId: `tpl-a-${name}`,
              pinnedSnapshotId: 'snap-belongs-to-b',
              clients: ['mihomo'],
              access: 'public',
            },
          ],
          snapshots: [
            {
              id: 'snap-belongs-to-b',
              kind: 'template',
              objectId: `tpl-b-${name}`,
              createdAt: '2026-10-01T00:00:00.000Z',
              reason: 'save',
              summary: 'b',
              body: tplBaseline.template.baseBody,
              pinned: false,
            },
          ],
        }),
      });
      expect(crossTplImport.status).toBe(400);

      // (c) wrong-kind (card) pinnedSnapshotId
      const wrongKindImport = await adminFetch('/api/backup', {
        method: 'PUT',
        body: JSON.stringify({
          ...baseBackup,
          publications: [
            {
              id: `pub-bad-3-${name}`,
              slug: `pub-bad-3-${name}`,
              templateId: `tpl-a-${name}`,
              pinnedSnapshotId: 'snap-card-wrong-kind',
              clients: ['mihomo'],
              access: 'public',
            },
          ],
          snapshots: [
            {
              id: 'snap-card-wrong-kind',
              kind: 'card',
              objectId: `tpl-a-${name}`,
              createdAt: '2026-10-01T00:00:00.000Z',
              reason: 'save',
              summary: 'card',
              body: badCard,
              pinned: false,
            },
          ],
        }),
      });
      expect(wrongKindImport.status).toBe(400);

      // (d) unrecoverable legacy pinnedVersion > 1 without snapshot
      const unrecoverableLegacyImport = await adminFetch('/api/backup', {
        method: 'PUT',
        body: JSON.stringify({
          ...baseBackup,
          publications: [
            {
              id: `pub-bad-4-${name}`,
              slug: `pub-bad-4-${name}`,
              templateId: `tpl-a-${name}`,
              pinnedVersion: 2,
              clients: ['mihomo'],
              access: 'public',
            },
          ],
        }),
      });
      expect(unrecoverableLegacyImport.status).toBe(400);

      // Confirm DB was untouched by all four failed imports
      const stillSettings = (await (await adminFetch('/api/settings')).json()) as {
        settings: { policyName: string };
      };
      expect(stillSettings.settings.policyName).toBe('ATOMIC_KEEP');
      expect((await getTemplateById(env, tplBaseline.template.id)).template.slug).toBe(markerSlug);

      // 2. Beta.3 single-version backup with pinnedVersion: 1 & no snapshots -> imports 200, migrates to immutable snapshot, delivers frozen output even after later live edits
      const beta3PubSlug = `beta3-pub-${name}`;
      const beta3TplId = `tpl-beta3-${name}`;
      const beta3Body = {
        ...tplBaseline.template.baseBody,
        modules: [],
        final: { kind: 'builtin' as const, id: 'DIRECT' as const },
      };
      const beta3ImportRes = await adminFetch('/api/backup', {
        method: 'PUT',
        body: JSON.stringify({
          version: 2,
          settings: { policyName: 'PROXY' },
          categories: [],
          cards: [],
          templates: [
            {
              id: beta3TplId,
              slug: `tpl-beta3-${name}`,
              name: 'Beta3 Single Version',
              baseKind: 'builtin',
              baseBody: beta3Body,
              overlay: [],
            },
          ],
          publications: [
            {
              id: `pub-beta3-${name}`,
              slug: beta3PubSlug,
              templateId: beta3TplId,
              pinnedVersion: 1,
              clients: ['mihomo'],
              access: 'public',
            },
          ],
        }),
      });
      expect(beta3ImportRes.status, await beta3ImportRes.clone().text()).toBe(200);
      const beta3PubRow = await database
        .prepare('SELECT pinned_version, pinned_snapshot_id FROM publications WHERE id = ?')
        .bind(`pub-beta3-${name}`)
        .first<{ pinned_version: number | null; pinned_snapshot_id: string | null }>();
      expect(beta3PubRow?.pinned_version).toBeNull();
      expect(beta3PubRow?.pinned_snapshot_id).toBeTruthy();

      // Update live template to REJECT -> beta.3 pinned publication MUST keep serving DIRECT!
      await updateTemplate(env, beta3TplId, {
        baseBody: { ...beta3Body, final: { kind: 'builtin', id: 'REJECT' } },
      });
      const beta3Deliver = await app.request(`${ORIGIN}/p/${beta3PubSlug}/mihomo.yaml`, {}, env);
      expect(beta3Deliver.status).toBe(200);
      expect(await beta3Deliver.text()).toContain('MATCH,DIRECT');

      // 3. Export with includeSnapshots=false where Template A has older pin (`MATCH,DIRECT`) + live `MATCH,REJECT`, and Template B has no pin -> restore to wiped empty DB!
      await importRulesData(env, {
        version: 2,
        settings: { policyName: 'PROXY' },
        categories: [],
        cards: [],
        templates: [],
        publications: [],
        snapshots: [],
      });
      const tplA = await createTemplate(env, { name: 'Tpl A', slug: `empty-a-${name}`, starterTier: 'light' });
      const tplB = await createTemplate(env, { name: 'Tpl B', slug: `empty-b-${name}`, starterTier: 'light' });
      const oldBodyA = {
        ...tplA.template.baseBody,
        modules: [],
        final: { kind: 'builtin' as const, id: 'DIRECT' as const },
      };
      await updateTemplate(env, tplA.template.id, { baseBody: oldBodyA, note: 'a-old-direct' });
      const oldSnapAId = (await listSnapshots(env, 'template', tplA.template.id))[0].id;

      const pubASlug = `empty-pub-a-${name}`;
      await createPublication(env, {
        slug: pubASlug,
        templateId: tplA.template.id,
        pinnedSnapshotId: oldSnapAId,
        clients: ['mihomo'],
        access: 'public',
      });
      // Advance Template A live state to REJECT so its live template differs from oldSnapAId
      await updateTemplate(env, tplA.template.id, {
        baseBody: { ...oldBodyA, final: { kind: 'builtin', id: 'REJECT' } },
        note: 'a-live-reject',
      });

      const minimalExport = await getBackupData(env, { includeSnapshots: false });
      expect(minimalExport.snapshots?.map((s) => s.id)).toEqual([oldSnapAId]);

      // Wipe DB completely clean (simulate empty DB)
      await database.batch([
        database.prepare('DELETE FROM publications'),
        database.prepare('DELETE FROM snapshots'),
        database.prepare('DELETE FROM templates'),
      ]);

      await importRulesData(env, minimalExport);

      // Verify Template A's pinned publication works immediately and serves DIRECT
      const emptyARes = await app.request(`${ORIGIN}/p/${pubASlug}/mihomo.yaml`, {}, env);
      expect(emptyARes.status).toBe(200);
      expect(await emptyARes.text()).toContain('MATCH,DIRECT');

      // Verify Template A has BOTH the old pinned snapshot AND an `'import'` snapshot of its current template state (MATCH,REJECT)
      const snapsA = await listSnapshots(env, 'template', tplA.template.id);
      expect(snapsA.some((s) => s.id === oldSnapAId)).toBe(true);
      const importSnapA = snapsA.find((s) => s.reason === 'import');
      expect(importSnapA).toBeTruthy();

      // Verify Template B (unpinned) has an `'import'` snapshot of its current template state
      const snapsB = await listSnapshots(env, 'template', tplB.template.id);
      expect(snapsB.length).toBeGreaterThanOrEqual(1);
      expect(snapsB[0].reason).toBe('import');
    });

    it('Group E: blocks prune vs pin/publication creation races in both interleaved orders, fails 404 when pinning deleted snapshot, and refuses fabricated recordSnapshot', async () => {
      const created = await createTemplate(env, {
        name: `RaceTpl-${name}`,
        slug: `race-tpl-${name}`,
        starterTier: 'light',
      });
      const templateId = created.template.id;
      const candidateBody = {
        ...created.template.baseBody,
        final: { kind: 'builtin' as const, id: 'DIRECT' as const },
      };
      // Insert an old (>30d) unpinned snapshot `targetSnap` and ensure another older/newer same-day snap makes `targetSnap` prunable
      const targetSnap = await recordSnapshot(env, {
        kind: 'template',
        objectId: templateId,
        reason: 'save',
        body: candidateBody,
        summary: 'race-target',
        createdAt: '2026-01-01T08:00:00.000Z',
        pruneNow: '2026-01-01T08:00:00.000Z',
      });
      await recordSnapshot(env, {
        kind: 'template',
        objectId: templateId,
        reason: 'save',
        body: candidateBody,
        summary: 'same-day-newer',
        createdAt: '2026-01-01T12:00:00.000Z',
        pruneNow: '2026-01-01T12:00:00.000Z',
      });

      // Helper barrier to force deterministic interleaving
      const defer = () => {
        let resolve!: () => void;
        const promise = new Promise<void>((r) => {
          resolve = r;
        });
        return { promise, resolve };
      };

      // Order 1: prune plans deleteIds containing `targetSnap.id` -> paused before deleteByIds -> publication pins `targetSnap.id` -> deleteByIds resumes!
      const gate1Enter = defer();
      const gate1Proceed = defer();
      const origDeleteByIds = SnapshotsRepository.prototype.deleteByIds;
      const deleteSpy = vi.spyOn(SnapshotsRepository.prototype, 'deleteByIds').mockImplementationOnce(async function (
        this: SnapshotsRepository,
        ids: readonly string[],
      ) {
        gate1Enter.resolve();
        await gate1Proceed.promise;
        return origDeleteByIds.call(this, ids);
      });

      const prunePromise1 = pruneSnapshotsForObject(env, 'template', templateId, '2026-12-01T00:00:00.000Z');
      await gate1Enter.promise;
      const racePub = await createPublication(env, {
        slug: `race-pub-1-${name}`,
        templateId,
        pinnedSnapshotId: targetSnap.id,
        clients: ['mihomo'],
        access: 'public',
      });
      expect(racePub.publication.pinnedSnapshotId).toBe(targetSnap.id);
      gate1Proceed.resolve();
      await prunePromise1;
      deleteSpy.mockRestore();

      // Protected snapshot MUST STILL EXIST in DB after prune finished
      expect((await listSnapshots(env, 'template', templateId)).some((s) => s.id === targetSnap.id)).toBe(true);

      // Order 2: prune plans deleteIds -> pinned by pinSnapshot BEFORE deleteByIds -> deleteByIds MUST NOT delete pinned row
      const snapForPinRace = await recordSnapshot(env, {
        kind: 'template',
        objectId: templateId,
        reason: 'save',
        body: candidateBody,
        summary: 'pin-race-target',
        createdAt: '2026-01-02T08:00:00.000Z',
        pruneNow: '2026-01-02T08:00:00.000Z',
      });
      await recordSnapshot(env, {
        kind: 'template',
        objectId: templateId,
        reason: 'save',
        body: candidateBody,
        summary: 'pin-race-newer',
        createdAt: '2026-01-02T12:00:00.000Z',
        pruneNow: '2026-01-02T12:00:00.000Z',
      });

      const gate2Enter = defer();
      const gate2Proceed = defer();
      const deleteSpy2 = vi.spyOn(SnapshotsRepository.prototype, 'deleteByIds').mockImplementationOnce(async function (
        this: SnapshotsRepository,
        ids: readonly string[],
      ) {
        gate2Enter.resolve();
        await gate2Proceed.promise;
        return origDeleteByIds.call(this, ids);
      });
      const prunePromise2 = pruneSnapshotsForObject(env, 'template', templateId, '2026-12-01T00:00:00.000Z');
      await gate2Enter.promise;
      await pinSnapshot(env, snapForPinRace.id, true);
      gate2Proceed.resolve();
      await prunePromise2;
      deleteSpy2.mockRestore();
      expect((await listSnapshots(env, 'template', templateId)).some((s) => s.id === snapForPinRace.id)).toBe(true);

      // Reverse race: publication create/update resolves snapshot -> BEFORE DB write, prune deletes that snapshot -> create/update MUST REJECT (no dangling pinned_snapshot_id)
      const reverseTarget = await recordSnapshot(env, {
        kind: 'template',
        objectId: templateId,
        reason: 'save',
        body: candidateBody,
        summary: 'reverse-create-target',
        createdAt: '2026-01-03T08:00:00.000Z',
        pruneNow: '2026-01-03T08:00:00.000Z',
      });
      const gate3Enter = defer();
      const gate3Proceed = defer();
      const origCreate = PublicationsRepository.prototype.create;
      const createSpy = vi.spyOn(PublicationsRepository.prototype, 'create').mockImplementationOnce(async function (
        this: PublicationsRepository,
        row,
      ) {
        gate3Enter.resolve();
        await gate3Proceed.promise;
        return origCreate.call(this, row);
      });

      const createRacePromise = createPublication(env, {
        slug: `race-pub-reverse-create-${name}`,
        templateId,
        pinnedSnapshotId: reverseTarget.id,
        clients: ['mihomo'],
        access: 'public',
      });
      await gate3Enter.promise;
      await database.prepare('DELETE FROM snapshots WHERE id = ?').bind(reverseTarget.id).run();
      gate3Proceed.resolve();
      await expect(createRacePromise).rejects.toThrow();
      createSpy.mockRestore();
      expect(
        await database
          .prepare('SELECT id FROM publications WHERE slug = ?')
          .bind(`race-pub-reverse-create-${name}`)
          .first(),
      ).toBeNull();

      // Reverse race on updatePublication too
      const reverseUpdateTarget = await recordSnapshot(env, {
        kind: 'template',
        objectId: templateId,
        reason: 'save',
        body: candidateBody,
        summary: 'reverse-update-target',
        createdAt: '2026-01-04T08:00:00.000Z',
        pruneNow: '2026-01-04T08:00:00.000Z',
      });
      const gate4Enter = defer();
      const gate4Proceed = defer();
      const origUpdate = PublicationsRepository.prototype.update;
      const updateSpy = vi.spyOn(PublicationsRepository.prototype, 'update').mockImplementationOnce(async function (
        this: PublicationsRepository,
        pubIdArg,
        patchArg,
      ) {
        gate4Enter.resolve();
        await gate4Proceed.promise;
        return origUpdate.call(this, pubIdArg, patchArg);
      });

      const updateRacePromise = updatePublication(env, racePub.publication.id, {
        pinnedSnapshotId: reverseUpdateTarget.id,
      });
      await gate4Enter.promise;
      await database.prepare('DELETE FROM snapshots WHERE id = ?').bind(reverseUpdateTarget.id).run();
      gate4Proceed.resolve();
      await expect(updateRacePromise).rejects.toThrow();
      updateSpy.mockRestore();
      const pubAfterFailedUpdate = await database
        .prepare('SELECT pinned_snapshot_id FROM publications WHERE id = ?')
        .bind(racePub.publication.id)
        .first<{ pinned_snapshot_id: string | null }>();
      expect(pubAfterFailedUpdate?.pinned_snapshot_id).toBe(targetSnap.id);

      // pinSnapshot concurrent delete before setPinned -> MUST fail with NOT_FOUND (not return pinned: true)
      const ghostTarget = await recordSnapshot(env, {
        kind: 'template',
        objectId: templateId,
        reason: 'save',
        body: candidateBody,
        summary: 'pin-ghost',
      });
      const origSetPinned = SnapshotsRepository.prototype.setPinned;
      const pinSpy = vi.spyOn(SnapshotsRepository.prototype, 'setPinned').mockImplementationOnce(async function (
        this: SnapshotsRepository,
        idArg,
        pinnedArg,
      ) {
        await database.prepare('DELETE FROM snapshots WHERE id = ?').bind(idArg).run();
        return origSetPinned.call(this, idArg, pinnedArg);
      });
      await expect(pinSnapshot(env, ghostTarget.id, true)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      pinSpy.mockRestore();

      // recordSnapshot MUST NOT fabricate a result if findById returns null right after insert+prune
      const findSpy = vi.spyOn(SnapshotsRepository.prototype, 'findById').mockResolvedValueOnce(null);
      await expect(
        recordSnapshot(env, {
          kind: 'template',
          objectId: templateId,
          reason: 'save',
          body: candidateBody,
          summary: 'missing-after-prune',
        }),
      ).rejects.toThrow();
      findSpy.mockRestore();
    });

    it('keeps node slot bindings for publications that survive a backup import or its undo, and drops them together with deleted publications', async () => {
      const tpl = await createTemplate(env, {
        name: `Binding Tpl ${name}`,
        slug: `binding-tpl-${name}`,
        starterTier: 'light',
      });

      const seedPublication = async (label: string, secret: string) => {
        const created = await createPublication(env, {
          slug: `binding-${label}-${name}`,
          templateId: tpl.template.id,
          clients: ['mihomo'],
          access: 'token',
        });
        const publicationId = created.publication.id;
        const slotId = created.publication.slots[0]?.id ?? 'slot-main';
        const bindRes = await adminFetch(`/api/publications/${publicationId}/slots/${slotId}`, {
          method: 'PUT',
          body: JSON.stringify({
            subscriptionUrl: `https://binding-${label}.example.test/api/v1/client/subscribe?token=${secret}`,
          }),
        });
        expect(bindRes.status, await bindRes.clone().text()).toBe(200);
        return { publicationId, slotId, secret, host: `binding-${label}.example.test` };
      };

      const kept = await seedPublication('kept', `KEPT_SECRET_${name}`);
      const dropped = await seedPublication('dropped', `DROPPED_SECRET_${name}`);

      const countBindings = async (publicationId: string) => {
        const row = await database
          .prepare('SELECT COUNT(*) AS c FROM node_bindings WHERE publication_id = ?')
          .bind(publicationId)
          .first<{ c: number }>();
        return row?.c ?? 0;
      };
      const readBindings = async (publicationId: string) => {
        const res = await adminFetch(`/api/publications/${publicationId}`);
        expect(res.status, await res.clone().text()).toBe(200);
        const body = (await res.json()) as {
          publication: { bindings: Array<{ slotId: string; maskedUrl: string; needsRebind: boolean }> };
        };
        return body.publication.bindings;
      };

      expect(await countBindings(kept.publicationId)).toBe(1);
      expect(await countBindings(dropped.publicationId)).toBe(1);

      // The backup JSON still carries no bindings and no plaintext subscription URL (design unchanged).
      const backup = await getBackupData(env, { includeSnapshots: false });
      expect(backup.publications?.map((publication) => publication.id)).toEqual(
        expect.arrayContaining([kept.publicationId, dropped.publicationId]),
      );
      const backupJson = JSON.stringify(backup);
      for (const secretFragment of [kept.secret, dropped.secret, 'subscription_url_enc', 'binding-kept.example.test']) {
        expect(backupJson).not.toContain(secretFragment);
      }

      // 1. Import that keeps both publications -> bindings survive (and stay decryptable with the same AAD).
      const { beforeRestoreSnapshotId } = await importBackupWithMetadata(env, backup, {
        beforeRestoreSummary: '绑定保留测试导入前',
      });
      expect(await countBindings(kept.publicationId)).toBe(1);
      expect(await countBindings(dropped.publicationId)).toBe(1);
      const keptAfterImport = await readBindings(kept.publicationId);
      expect(keptAfterImport).toEqual([
        expect.objectContaining({
          slotId: kept.slotId,
          maskedUrl: `https://${kept.host}/***`,
          needsRebind: false,
        }),
      ]);
      // Never carry the plaintext: the stored secret stays encrypted.
      const keptRow = await database
        .prepare('SELECT subscription_url_enc FROM node_bindings WHERE publication_id = ? AND slot_id = ?')
        .bind(kept.publicationId, kept.slotId)
        .first<{ subscription_url_enc: string }>();
      expect(keptRow?.subscription_url_enc ?? '').not.toContain(kept.secret);

      // 2. Undo that import through its `before-restore-backup` snapshot -> bindings still usable.
      const undoResult = await restoreSnapshot(env, beforeRestoreSnapshotId);
      expect(undoResult.restored).toBe(true);
      expect(await countBindings(kept.publicationId)).toBe(1);
      expect(await readBindings(kept.publicationId)).toEqual([
        expect.objectContaining({
          slotId: kept.slotId,
          maskedUrl: `https://${kept.host}/***`,
          needsRebind: false,
        }),
      ]);

      // 3. Import a backup that no longer contains the second publication -> only that binding disappears.
      const backupWithoutDropped = {
        ...backup,
        publications: (backup.publications ?? []).filter((publication) => publication.id !== dropped.publicationId),
      };
      await importRulesData(env, backupWithoutDropped);
      expect(await countBindings(dropped.publicationId)).toBe(0);
      const droppedRow = await database
        .prepare('SELECT id FROM publications WHERE id = ?')
        .bind(dropped.publicationId)
        .first<{ id: string }>();
      expect(droppedRow).toBeFalsy();
      expect(await countBindings(kept.publicationId)).toBe(1);
      expect(await readBindings(kept.publicationId)).toEqual([
        expect.objectContaining({ slotId: kept.slotId, maskedUrl: `https://${kept.host}/***`, needsRebind: false }),
      ]);

      // 4. Binding ciphertext is bound to `publication:<id>:slot:<slotId>` (AAD), so a backup publication
      //    that comes back under a different ID is a new publication: it imports cleanly and starts unbound
      //    instead of carrying an undecryptable blob (only same-ID publications keep their bindings).
      const backupWithoutPublicationIds = {
        ...backup,
        publications: (backup.publications ?? []).map(({ id: _ignoredId, ...rest }) => rest),
      };
      await importRulesData(env, backupWithoutPublicationIds);
      const remappedRow = await database
        .prepare('SELECT id FROM publications WHERE slug = ?')
        .bind(`binding-kept-${name}`)
        .first<{ id: string }>();
      expect(remappedRow?.id).toBeTruthy();
      expect(remappedRow?.id).not.toBe(kept.publicationId);
      expect(await countBindings(kept.publicationId)).toBe(0);
      expect(await countBindings(remappedRow!.id)).toBe(0);
      expect(await readBindings(remappedRow!.id)).toEqual([]);
    });
    it('atomically imports and restores a native template and its source hash', async () => {
      const content = '[Proxy Group]\nA=select,DIRECT\n[Rule]\nDOMAIN,native.example,A\nFINAL,DIRECT';
      const format = 'surge-conf';
      const dryRun = await adminFetch('/api/templates/import', {
        method: 'POST',
        body: JSON.stringify({ content, format, save: false }),
      });
      expect(dryRun.status).toBe(200);
      const { imported } = (await dryRun.json()) as { imported: { report: { native: { contentHash: string } } } };
      const result = await adminFetch('/api/templates/import', {
        method: 'POST',
        body: JSON.stringify({
          content,
          format,
          expectedContentHash: imported.report.native.contentHash,
          name: 'Native D1 and SQLite verification',
        }),
      });
      expect(result.status).toBe(201);
      const { template } = (await result.json()) as { template: { id: string } };
      const snapshots = await listSnapshots(env, 'template', template.id);
      expect(snapshots).toHaveLength(1);
      const backup = await getBackupData(env, { includeSnapshots: true });
      await importBackupWithMetadata(env, backup);
      const restored = await getTemplateById(env, template.id);
      expect(restored.template.baseKind).toBe(format);
      expect(restored.resolvedBody.importOrigin?.contentHash).toBe(imported.report.native.contentHash);
      const removed = await adminFetch(`/api/templates/${template.id}`, { method: 'DELETE' });
      expect(removed.status).toBe(200);
    });
  });
}

runSnapshotsAndBackupSuite('sqlite', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'private-rules-snap-sqlite-'));
  const database = new SqliteDatabaseAdapter(join(dir, 'test.db'));
  await migrateSqliteDatabase(database);
  return {
    database,
    close: async () => {
      database.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
});

runSnapshotsAndBackupSuite('d1', async () => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok") } }',
    d1Databases: ['DB'],
  });
  const database = new D1DatabaseAdapter(await mf.getD1Database('DB'));
  await migrateDatabase(database);
  return {
    database,
    close: async () => {
      await mf.dispose();
    },
  };
});
