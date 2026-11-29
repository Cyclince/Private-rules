import { describe, expect, it } from 'vitest';
import type { PoolApiItem } from '../../src/application/pools';
import type { SnapshotSummary } from '../../src/shared/schemas/snapshot';
import {
  buildDiffRows,
  buildHistoryEntries,
  formatDiffValue,
  formatSnapshotTimestamp,
  localizeSnapshotSummary,
  snapshotFieldLabelKey,
  snapshotReasonLabelKey,
} from '../../src/web/components/history/history-view';
import {
  builtinPoolKey,
  draftToCreateBody,
  draftToUpdateBody,
  duplicatePoolNames,
  filterPoolsForList,
  poolHistoryTarget,
  poolToDraft,
  poolTypeLabelKey,
  splitPoolsByOrigin,
  summarizePoolCard,
  unusedCustomPools,
  validatePoolDraft,
  type PoolDraft,
} from '../../src/web/components/pools/pool-view';

function pool(overrides: Partial<PoolApiItem> = {}): PoolApiItem {
  const id = overrides.id ?? 'pool-1';
  return {
    id,
    poolId: overrides.poolId ?? id,
    slug: overrides.slug ?? 'pool-1',
    name: '香港和日本',
    sources: 'all',
    kind: 'trait',
    type: 'url-test',
    hidden: true,
    origin: 'user',
    edited: false,
    usedBy: [],
    ...overrides,
  };
}

describe('web node pool view helpers (B4-W6a)', () => {
  it('splits the API list into built-in and custom sections while keeping server order', () => {
    const builtinA = pool({ id: 'builtin:hk', origin: 'builtin' });
    const customA = pool({ id: 'pool-a' });
    const builtinB = pool({ id: 'builtin:jp', origin: 'builtin' });
    const groups = splitPoolsByOrigin([builtinA, customA, builtinB]);
    expect(groups.builtin.map((item) => item.id)).toEqual(['builtin:hk', 'builtin:jp']);
    expect(groups.custom.map((item) => item.id)).toEqual(['pool-a']);
  });

  it('summarizes type, region, filters and usage for a card', () => {
    const summary = summarizePoolCard(
      pool({
        region: 'hk',
        include: '家宽',
        exclude: '到期',
        members: ['a', 'b'],
        sources: ['slot-1', 'slot-2'],
        usedBy: [{ id: 't1', name: '家庭配置' }],
        edited: true,
      }),
    );
    expect(summary).toEqual({
      type: 'url-test',
      region: 'HK',
      include: '家宽',
      exclude: '到期',
      memberCount: 2,
      sourceCount: 2,
      usageCount: 1,
      edited: true,
    });
    expect(poolTypeLabelKey('fallback')).toBe('templateDetail.poolType.fallback');
  });

  it('flags duplicate names so the list can add a created-at hint', () => {
    const names = duplicatePoolNames([
      pool({ name: 'A' }),
      pool({ id: 'pool-2', name: 'A' }),
      pool({ id: 'p3', name: 'B' }),
    ]);
    expect([...names]).toEqual(['A']);
  });

  it('maps built-in ids to their built-in edit history object', () => {
    expect(builtinPoolKey('builtin:hk')).toBe('hk');
    expect(builtinPoolKey('pool-1')).toBeNull();
    expect(poolHistoryTarget(pool({ id: 'builtin:hk', origin: 'builtin' }))).toEqual({
      kind: 'builtin-edit',
      objectId: 'pool:hk',
    });
    expect(poolHistoryTarget(pool({ id: 'pool-1' }))).toEqual({ kind: 'pool', objectId: 'pool-1' });
  });

  it('round-trips an API pool into form state and back into the update body', () => {
    const original = pool({
      name: '低倍率',
      include: '低倍率',
      test: { url: 'https://example.test/204', intervalSec: 600, toleranceMs: 80 },
      hidden: false,
    });
    const draft = poolToDraft(original);
    expect(draft).toMatchObject({
      name: '低倍率',
      sourceMode: 'all',
      include: '低倍率',
      testEnabled: true,
      testIntervalSec: '600',
      visible: true,
    });

    const body = draftToUpdateBody({ ...draft, type: 'fallback', exclude: '到期' }, original);
    expect(body).toEqual({
      name: '低倍率',
      sources: 'all',
      include: '低倍率',
      exclude: '到期',
      region: null,
      type: 'fallback',
      test: { url: 'https://example.test/204', intervalSec: 600, toleranceMs: 80 },
      hidden: false,
    });
  });

  it('writes the icon only when the user changed it (B4-W2a)', () => {
    const original = pool({ name: '图标池' });
    // Unchanged: no icon key in the payload, so built-in "my changes" stays empty.
    expect(draftToUpdateBody(poolToDraft(original), original)).not.toHaveProperty('icon');

    // Picked: the chosen image address is stored.
    const picked = { ...poolToDraft(original), icon: 'https://cdn.example.test/hk.png' };
    expect(draftToUpdateBody(picked, original).icon).toBe('https://cdn.example.test/hk.png');

    // Cleared (back to automatic matching): an explicit null.
    const withIcon = pool({ name: '图标池', icon: 'https://cdn.example.test/hk.png' });
    expect(poolToDraft(withIcon).icon).toBe('https://cdn.example.test/hk.png');
    expect(draftToUpdateBody({ ...poolToDraft(withIcon), icon: '' }, withIcon).icon).toBeNull();
  });

  it('keeps members only for combined pools and validates the form locally', () => {
    const stability = pool({ kind: 'stability', members: ['pool-a', 'pool-b'], type: 'load-balance' });
    const draft: PoolDraft = { ...poolToDraft(stability), members: ['pool-a'] };
    expect(draftToUpdateBody(draft, stability).members).toEqual(['pool-a']);
    expect(draftToUpdateBody(draft, pool()).members).toBeUndefined();

    expect(validatePoolDraft({ ...draft, name: '  ' })).toBe('name');
    expect(validatePoolDraft({ ...draft, testEnabled: true, testUrl: 'ftp://x' })).toBe('testUrl');
    expect(validatePoolDraft({ ...draft, testEnabled: true, testIntervalSec: '0' })).toBe('testInterval');
    expect(validatePoolDraft({ ...draft, sourceMode: 'slots', sourceIds: [] })).toBe('sources');
    expect(validatePoolDraft({ ...draft, region: '' }, 'region')).toBe('region');
    expect(validatePoolDraft({ ...draft, members: [] }, 'stability')).toBe('members');
    expect(validatePoolDraft({ ...draft, name: 'ok' })).toBeNull();
  });

  it('builds a minimal create body for the new-pool dialog', () => {
    expect(draftToCreateBody({ name: ' 新加坡 ', type: 'select', include: ' SG ', exclude: '' })).toEqual({
      name: '新加坡',
      kind: 'trait',
      type: 'select',
      sources: 'all',
      hidden: true,
      include: 'SG',
    });
  });
});

describe('web history view helpers (B4-W6a)', () => {
  function snapshot(overrides: Partial<SnapshotSummary> = {}): SnapshotSummary {
    return {
      id: 'snap-1',
      kind: 'pool',
      objectId: 'pool-1',
      createdAt: new Date(2026, 10, 28, 14, 32).toISOString(),
      reason: 'save',
      summary: '修改了 2 处：include、test',
      pinned: false,
      ...overrides,
    };
  }

  it('labels snapshots with their local time and never a version number', () => {
    expect(formatSnapshotTimestamp(new Date(2026, 10, 28, 14, 32).toISOString())).toBe('2026-11-28 14:32');
    expect(formatSnapshotTimestamp('not-a-date')).toBeNull();
    const entries = buildHistoryEntries([
      snapshot({ id: 'a', pinned: true }),
      snapshot({ id: 'b', summary: '', reason: 'restore' }),
    ]);
    expect(entries.map((entry) => entry.id)).toEqual(['a', 'b']);
    expect(entries[0]).toMatchObject({ timeLabel: '2026-11-28 14:32', pinned: true, reason: 'save' });
    expect(entries[1].reason).toBe('restore');
    expect(JSON.stringify(entries)).not.toMatch(/v\d/i);
  });

  it('maps plain-language field labels and reason labels', () => {
    expect(snapshotFieldLabelKey('include')).toBe('history.field.include');
    expect(snapshotFieldLabelKey('test.intervalSec')).toBe('history.field.testInterval');
    expect(snapshotFieldLabelKey('unknownField')).toBe('history.field.other');
    expect(snapshotReasonLabelKey('before-restore-backup')).toBe('history.reason.beforeRestoreBackup');
    expect(snapshotReasonLabelKey('save')).toBe('history.reason.save');
  });

  it('maps system-written Chinese summaries to dictionary keys', () => {
    expect(localizeSnapshotSummary('初始创建')).toEqual({ kind: 'key', key: 'history.summary.initial' });
    expect(localizeSnapshotSummary('还原前自动保存')).toEqual({
      kind: 'key',
      key: 'history.summary.beforeRestore',
    });
    expect(localizeSnapshotSummary('还原自 2026-11-28 14:32')).toEqual({
      kind: 'restored',
      time: '2026-11-28 14:32',
    });
    expect(localizeSnapshotSummary('修改了 2 处：include、test.intervalSec')).toEqual({
      kind: 'changed',
      count: '2',
      fields: ['include', 'test.intervalSec'],
    });
    expect(localizeSnapshotSummary('节点池「低倍率」已修改')).toEqual({
      kind: 'sync',
      key: 'history.summary.poolChanged',
      name: '低倍率',
    });
    expect(localizeSnapshotSummary('内置节点池「香港节点」已恢复默认')).toEqual({
      kind: 'sync',
      key: 'history.summary.builtinPoolReset',
      name: '香港节点',
    });
    expect(localizeSnapshotSummary('我的自定义说明')).toEqual({ kind: 'raw', text: '我的自定义说明' });
    expect(localizeSnapshotSummary('')).toEqual({ kind: 'raw', text: '' });
  });

  it('formats diff values compactly and builds display rows', () => {
    const labels = { on: '开', off: '关', empty: '—' };
    expect(formatDiffValue('低倍率', labels)).toBe('低倍率');
    expect(formatDiffValue(true, labels)).toBe('开');
    expect(formatDiffValue(['a', 'b'], labels)).toBe('a、b');
    expect(formatDiffValue([{ a: 1 }], labels)).toBe('1 项');
    expect(formatDiffValue(null, labels)).toBe('—');

    const rows = buildDiffRows({
      changes: [
        { field: 'name', kind: 'modified', before: '旧', after: '新' },
        { field: 'include', kind: 'added', after: '低倍率' },
        { field: 'exclude', kind: 'removed', before: '到期' },
      ],
    });
    expect(rows.map((row) => [row.field, row.kind, row.labelKey])).toEqual([
      ['name', 'modified', 'history.field.name'],
      ['include', 'added', 'history.field.include'],
      ['exclude', 'removed', 'history.field.exclude'],
    ]);
  });
});

describe('web node pool list: unused pools summary (B4-POLISH1)', () => {
  const builtin = pool({ id: 'builtin:hk', origin: 'builtin', usedBy: [] });
  const usedCustom = pool({ id: 'pool-used', usedBy: ['tpl-a'] });
  const unusedA = pool({ id: 'pool-unused-a', usedBy: [] });
  const unusedB = pool({ id: 'pool-unused-b', usedBy: [] });

  it('counts only pools of your own that no template references', () => {
    expect(unusedCustomPools([builtin, usedCustom, unusedA, unusedB]).map((item) => item.id)).toEqual([
      'pool-unused-a',
      'pool-unused-b',
    ]);
    // A built-in pool always counts as "shipped by the app", never as an unused custom pool.
    expect(unusedCustomPools([builtin])).toEqual([]);
  });

  it('filters the list to exactly those pools when the summary row is active', () => {
    const pools = [builtin, usedCustom, unusedA, unusedB];
    const filtered = filterPoolsForList(pools, true);
    expect(filtered.builtin).toEqual([]);
    expect(filtered.custom.map((item) => item.id)).toEqual(['pool-unused-a', 'pool-unused-b']);
    expect(filtered.custom).toHaveLength(unusedCustomPools(pools).length);
    // Inactive filter keeps the normal two-section list.
    const all = filterPoolsForList(pools, false);
    expect(all.builtin.map((item) => item.id)).toEqual(['builtin:hk']);
    expect(all.custom.map((item) => item.id)).toEqual(['pool-used', 'pool-unused-a', 'pool-unused-b']);
  });
});
