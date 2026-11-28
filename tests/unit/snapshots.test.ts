import { describe, expect, it } from 'vitest';
import {
  SNAPSHOT_MAX_PER_OBJECT,
  diffSnapshotObjects,
  planSnapshotPrune,
  summarizeChangedFields,
  type PrunableSnapshot,
} from '../../src/domain/snapshots';
import { formatBackupFilename, resolveIncomingCounts } from '../../src/web/components/settings/BackupTab';
import { en } from '../../src/web/i18n/en';
import { zhCN } from '../../src/web/i18n/zh-CN';
import { zhCNApps } from '../../src/web/i18n/zh-CN.apps';
import { zhTW } from '../../src/web/i18n/zh-TW';

const DAY_MS = 24 * 60 * 60 * 1000;

function snap(id: string, createdAt: string, pinned = false): PrunableSnapshot {
  return { id, createdAt, pinned };
}

describe('planSnapshotPrune boundaries', () => {
  const now = new Date('2026-12-01T12:00:00.000Z');
  const nowMs = now.getTime();

  it('keeps snapshots at exactly 30 days and treats 30d + 1ms as older', () => {
    const exactly30dSameDayEarlier = new Date(nowMs - 30 * DAY_MS).toISOString(); // 2026-11-01T12:00:00.000Z
    const olderSameDay = new Date(nowMs - 30 * DAY_MS - 1).toISOString(); // 2026-11-01T11:59:59.999Z
    const olderSameDayEarlier = '2026-11-01T08:00:00.000Z';

    // Also test a boundary day that has ONLY >30d entries: latest one is kept, earlier is pruned
    const day32Late = '2026-10-30T22:00:00.000Z';
    const day32Early = '2026-10-30T09:00:00.000Z';

    const list = [
      snap('exact-30d', exactly30dSameDayEarlier),
      snap('older-1ms', olderSameDay),
      snap('older-same-day-early', olderSameDayEarlier),
      snap('day32-late', day32Late),
      snap('day32-early', day32Early),
    ];

    const plan = planSnapshotPrune(list, now);
    expect(plan.keep.map((x) => x.id)).toEqual(['exact-30d', 'day32-late']);
    expect(plan.deleteIds).toEqual(['older-1ms', 'older-same-day-early', 'day32-early']);
  });

  it('keeps two snapshots at exactly 30d + 0ms even on the same calendar day', () => {
    const at30d = new Date(nowMs - 30 * DAY_MS).toISOString(); // 2026-11-01T12:00:00.000Z
    const within29d = new Date(nowMs - 29 * DAY_MS).toISOString(); // 2026-11-02T12:00:00.000Z
    const at30dPlus2h = new Date(nowMs - 30 * DAY_MS + 2 * 60 * 60 * 1000).toISOString(); // 2026-11-01T14:00:00.000Z

    const plan = planSnapshotPrune(
      [snap('recent-1', within29d), snap('boundary-2', at30dPlus2h), snap('boundary-1', at30d)],
      now,
    );
    expect(plan.keep.map((x) => x.id)).toEqual(['recent-1', 'boundary-2', 'boundary-1']);
    expect(plan.deleteIds).toEqual([]);
  });

  it('keeps only the latest snapshot per calendar day for snapshots older than 30 days', () => {
    const list = [
      snap('d1-1', '2026-10-15T01:00:00.000Z'),
      snap('d1-3', '2026-10-15T23:59:59.000Z'),
      snap('d1-2', '2026-10-15T12:00:00.000Z'),
      snap('d2-1', '2026-10-16T03:00:00.000Z'),
      snap('d2-2', '2026-10-16T04:00:00.000Z'),
    ];
    const plan = planSnapshotPrune(list, now);
    expect(plan.keep.map((x) => x.id)).toEqual(['d1-3', 'd2-2']);
    expect(plan.deleteIds).toEqual(['d1-1', 'd1-2', 'd2-1']);
  });

  it('never prunes pinned snapshots and keeps up to 100 ordinary snapshots additionally', () => {
    const list: PrunableSnapshot[] = [
      snap('old-pinned-1', '2026-09-01T08:00:00.000Z', true),
      snap('old-pinned-2', '2026-09-01T10:00:00.000Z', true),
      snap('old-unpinned', '2026-09-01T09:00:00.000Z', false),
    ];
    for (let i = 0; i < 105; i += 1) {
      list.push(snap(`recent-${i}`, new Date(nowMs - i * 1000).toISOString(), false));
    }

    const plan = planSnapshotPrune(list, now);
    expect(plan.keep.filter((x) => x.pinned).map((x) => x.id)).toEqual(['old-pinned-1', 'old-pinned-2']);
    // Protected snapshots do NOT consume the 100 ordinary quota: 2 pinned + 100 newest unpinned = 102 kept
    expect(plan.keep).toHaveLength(SNAPSHOT_MAX_PER_OBJECT + 2);
    expect(plan.deleteIds).toContain('old-unpinned');
    expect(plan.deleteIds).toContain('recent-104');
    expect(plan.deleteIds).not.toContain('recent-0');
    expect(plan.deleteIds).not.toContain('recent-99');
    expect(plan.deleteIds).toContain('recent-100');
  });

  it('keeps all pinned snapshots even when pinned count exceeds 100 without evicting up to 100 ordinary snapshots', () => {
    const list: PrunableSnapshot[] = [];
    for (let i = 0; i < 102; i += 1) {
      list.push(snap(`pinned-${i}`, new Date(nowMs - i * 1000).toISOString(), true));
    }
    list.push(snap('unpinned-new', new Date(nowMs + 1000).toISOString(), false));

    const plan = planSnapshotPrune(list, now);
    expect(plan.keep).toHaveLength(103);
    expect(plan.deleteIds).toEqual([]);
  });

  it('keeps full 100 ordinary snapshots even with 99 or 100 protected snapshots so pre-restore and new saves survive', () => {
    for (const protectedCount of [99, 100]) {
      const list: PrunableSnapshot[] = [];
      const protectedIds = new Set<string>();
      for (let i = 0; i < protectedCount; i += 1) {
        const snapId = `prot-${i}`;
        const isPinned = i % 2 === 0;
        list.push(snap(snapId, new Date(nowMs - 40 * DAY_MS - i * 1000).toISOString(), isPinned));
        if (!isPinned) protectedIds.add(snapId);
      }
      for (let i = 0; i < 100; i += 1) {
        list.push(snap(`ord-${i}`, new Date(nowMs - i * 1000).toISOString(), false));
      }

      const plan100 = planSnapshotPrune(list, now, protectedIds);
      expect(plan100.keep).toHaveLength(protectedCount + 100);
      expect(plan100.deleteIds).toEqual([]);

      // Adding 101st ordinary snapshot evicts only the oldest ordinary snapshot, never protected or newest 100 ordinary
      const withExtra = [snap('ord-newest', new Date(nowMs + 5000).toISOString(), false), ...list];
      const plan101 = planSnapshotPrune(withExtra, now, protectedIds);
      expect(plan101.keep).toHaveLength(protectedCount + 100);
      expect(plan101.deleteIds).toEqual(['ord-99']);
    }
  });

  it('caps unpinned snapshots at 100 when all are within 30 days', () => {
    const list: PrunableSnapshot[] = [];
    for (let i = 0; i < 105; i += 1) {
      list.push(snap(`s-${i}`, new Date(nowMs - i * 60_000).toISOString(), false));
    }
    const plan = planSnapshotPrune(list, now);
    expect(plan.keep).toHaveLength(100);
    expect(plan.deleteIds).toEqual(['s-100', 's-101', 's-102', 's-103', 's-104']);
  });

  it('never prunes snapshots in protectedIds (pinned by publications) and preserves 100 ordinary snapshots additionally', () => {
    const list: PrunableSnapshot[] = [
      snap('pub-protected-old-1', '2026-08-01T08:00:00.000Z', false),
      snap('pub-protected-old-2', '2026-08-01T09:00:00.000Z', false),
      snap('unprotected-old', '2026-08-01T10:00:00.000Z', false),
    ];
    for (let i = 0; i < 105; i += 1) {
      list.push(snap(`recent-${i}`, new Date(nowMs - i * 1000).toISOString(), false));
    }

    const plan = planSnapshotPrune(list, now, new Set(['pub-protected-old-1', 'pub-protected-old-2']));
    expect(plan.keep.map((x) => x.id)).toContain('pub-protected-old-1');
    expect(plan.keep.map((x) => x.id)).toContain('pub-protected-old-2');
    expect(plan.keep).toHaveLength(SNAPSHOT_MAX_PER_OBJECT + 2);
    // `unprotected-old` is latest of 2026-08-01 so it survived day-dedup, then was evicted by 100 ordinary cap
    expect(plan.deleteIds).toContain('unprotected-old');
    expect(plan.deleteIds).not.toContain('pub-protected-old-1');
    expect(plan.deleteIds).not.toContain('pub-protected-old-2');
  });
});

describe('snapshot diff & backup UI copy', () => {
  it('computes field-level snapshot diffs and plain summaries', () => {
    const diff = diffSnapshotObjects(
      { name: 'Template A', dns: { mode: 'fake-ip' }, legacyGeodata: false },
      { name: 'Template B', dns: { mode: 'redir-host' }, extra: 1 },
    );
    expect(diff.hasChanges).toBe(true);
    expect(diff.changedFields).toEqual(['name', 'dns', 'legacyGeodata', 'extra']);
    expect(diff.addedFields).toEqual(['extra']);
    expect(diff.removedFields).toEqual(['legacyGeodata']);
    expect(diff.summary).toBe('修改了 4 处：name、dns、legacyGeodata、extra');
    expect(summarizeChangedFields([])).toBe('无内容变更');
  });

  it('formats backup export filenames with YYYY-MM-DD-HHmm without version suffix', () => {
    const sample = new Date(2026, 10, 28, 14, 32, 9);
    expect(formatBackupFilename(sample)).toBe('private-rules-backup-2026-11-28-1432.json');
  });

  it('contains zero occurrences of forbidden jargon (v2/V1/V2/副本/Overlay/Rebase) in user-visible zh-CN, zh-TW, and en dictionaries', () => {
    const catalogs = [
      { name: 'zh-CN', entries: { ...zhCN, ...zhCNApps } },
      { name: 'zh-TW', entries: zhTW },
      { name: 'en', entries: en },
    ];
    for (const catalog of catalogs) {
      for (const [key, value] of Object.entries(catalog.entries)) {
        expect(value, `${catalog.name}[${key}] should not contain (v2)`).not.toMatch(/\(v2\)/i);
        expect(value, `${catalog.name}[${key}] should not contain 副本`).not.toContain('副本');
        expect(value, `${catalog.name}[${key}] should not contain V2`).not.toMatch(/\bV2\b/i);
        expect(value, `${catalog.name}[${key}] should not contain Overlay`).not.toMatch(/\bOverlay\b/i);
        expect(value, `${catalog.name}[${key}] should not contain Rebase`).not.toMatch(/\bRebase\b/i);
        // `backup.*` is maintained in a parallel worktree (B4-W10a); scan all other keys for V1.
        if (!key.startsWith('backup.')) {
          expect(value, `${catalog.name}[${key}] should not contain V1`).not.toMatch(/\bV1\b/i);
        }
      }
    }
  });

  it('prefers validate-summary counts and only falls back to counting the parsed backup locally', () => {
    const payload = {
      categories: [
        { rules: [{ value: 'a.example' }, { value: 'b.example' }], sources: [{ url: 'https://s.example' }] },
        { rules: [{ value: 'c.example' }], sources: [] },
      ],
      templates: [{ id: 'tpl-1' }],
      publications: [{ id: 'pub-1' }, { id: 'pub-2' }],
      nodePools: [],
      snapshots: [{ id: 'snap-1' }, { id: 'snap-2' }, { id: 'snap-3' }],
    };

    // The endpoint's numbers always win, including a real 0 (never `||`-style fallthrough).
    expect(
      resolveIncomingCounts(
        { categories: 7, rules: 8, sources: 9, templates: 2, publications: 5, nodePools: 1, snapshots: 4 },
        payload,
      ),
    ).toEqual({ categories: 7, rules: 8, sources: 9, templates: 2, publications: 5, nodePools: 1, snapshots: 4 });
    expect(resolveIncomingCounts({ categories: 0, rules: 0, sources: 0, templates: 0 }, payload)).toEqual({
      categories: 0,
      rules: 0,
      sources: 0,
      templates: 0,
      publications: 2,
      nodePools: 0,
      snapshots: 3,
    });

    // 1.0.x shape: the summary only reports rule sets/rules/sources, everything else is counted here.
    expect(resolveIncomingCounts({ categories: 1, rules: 2, sources: 1 }, payload)).toEqual({
      categories: 1,
      rules: 2,
      sources: 1,
      templates: 1,
      publications: 2,
      nodePools: 0,
      snapshots: 3,
    });

    // Fields absent from both the summary and the payload stay `undefined` so the cell is hidden.
    expect(resolveIncomingCounts({ categories: 1, rules: 0, sources: 0 }, { categories: [] })).toEqual({
      categories: 1,
      rules: 0,
      sources: 0,
      templates: undefined,
      publications: undefined,
      nodePools: undefined,
      snapshots: undefined,
    });
    expect(resolveIncomingCounts({}, null).templates).toBeUndefined();
  });

  it('never shows a backup format version (v1/v2) in backup copy', () => {
    const catalogs = [
      { name: 'zh-CN', entries: { ...zhCN, ...zhCNApps } },
      { name: 'zh-TW', entries: zhTW },
      { name: 'en', entries: en },
    ];
    for (const catalog of catalogs) {
      const backupEntries = Object.entries(catalog.entries).filter(([key]) => key.startsWith('backup.'));
      expect(backupEntries.length).toBeGreaterThan(10);
      for (const [key, value] of backupEntries) {
        expect(value, `${catalog.name}[${key}] should not mention a format version`).not.toMatch(/\(?v[12]\)?/i);
      }
    }
  });
});
