import type { SnapshotReason, SnapshotSummary } from '../../../shared/schemas/snapshot';
import { diffTemplateModules, type SnapshotObjectDiff, type TemplateModuleChangeKind } from '../../../domain/snapshots';
import { ENHANCEMENT_MODULE_METADATA } from '../../../domain/templates/modules/metadata';
import type { MessageKey } from '../../i18n/zh-CN';

/** Snapshot bodies only diff their top-level fields, so this stays a small label table. */
const FIELD_KEYS: Readonly<Record<string, MessageKey>> = {
  name: 'history.field.name',
  icon: 'history.field.icon',
  sources: 'history.field.sources',
  include: 'history.field.include',
  exclude: 'history.field.exclude',
  region: 'history.field.region',
  kind: 'history.field.kind',
  type: 'history.field.type',
  members: 'history.field.members',
  test: 'history.field.test',
  'test.url': 'history.field.testUrl',
  'test.intervalSec': 'history.field.testInterval',
  'test.toleranceMs': 'history.field.testTolerance',
  hidden: 'history.field.hidden',
  ops: 'history.field.ops',
  effective: 'history.field.effective',
  baseBody: 'history.field.defaultBody',
  baseFingerprint: 'history.field.defaultBody',
  key: 'history.field.key',
  pools: 'history.field.pools',
  cards: 'history.field.cards',
  modules: 'history.field.modules',
  dns: 'history.field.dns',
  general: 'history.field.general',
  final: 'history.field.final',
  groupMode: 'history.field.groupMode',
  output: 'history.field.output',
  complexity: 'history.field.complexity',
  slots: 'history.field.slots',
  poolRefs: 'history.field.poolRefs',
  combineMode: 'history.field.combineMode',
  legacyGeodata: 'history.field.legacyGeodata',
  wizardMeta: 'history.field.wizardMeta',
  value: 'history.field.value',
};

const REASON_KEYS: Readonly<Record<SnapshotReason, MessageKey>> = {
  save: 'history.reason.save',
  restore: 'history.reason.restore',
  migrate: 'history.reason.migrate',
  import: 'history.reason.import',
  'before-restore-backup': 'history.reason.beforeRestoreBackup',
};

export function snapshotFieldLabelKey(field: string): MessageKey {
  return FIELD_KEYS[field] ?? 'history.field.other';
}

export function snapshotReasonLabelKey(reason: SnapshotReason): MessageKey {
  return REASON_KEYS[reason] ?? 'history.reason.save';
}

/** `2026-11-28T14:32:09.000Z` -> `2026-11-28 14:32` in the browser's local time. */
export function formatSnapshotTimestamp(iso?: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const EXACT_SUMMARY_KEYS: Readonly<Record<string, MessageKey>> = {
  初始创建: 'history.summary.initial',
  无内容变更: 'history.summary.noChange',
  修改前自动保存: 'history.summary.beforeSave',
  还原前自动保存: 'history.summary.beforeRestore',
  恢复默认前保存: 'history.summary.beforeReset',
  采用新版默认前自动保存: 'history.summary.beforeAdopt',
  已采用新版默认设置: 'history.summary.adopted',
};

export type LocalizedSummary =
  | { kind: 'key'; key: MessageKey }
  | { kind: 'changed'; count: string; fields: string[] }
  | { kind: 'restored'; time: string }
  | { kind: 'sync'; key: MessageKey; name: string }
  | { kind: 'raw'; text: string };

const SYNC_ACTIONS: Readonly<Record<string, { builtin: MessageKey; custom: MessageKey }>> = {
  修改: { builtin: 'history.summary.builtinPoolChanged', custom: 'history.summary.poolChanged' },
  恢复默认: { builtin: 'history.summary.builtinPoolReset', custom: 'history.summary.poolChanged' },
  还原: { builtin: 'history.summary.builtinPoolRestored', custom: 'history.summary.poolRestored' },
  更新到新版默认: { builtin: 'history.summary.builtinPoolAdopted', custom: 'history.summary.poolChanged' },
};

/**
 * The server records short zh-CN summaries with every snapshot. Map the system-generated
 * ones to dictionary keys so the drawer reads naturally in every locale; user notes and
 * anything unrecognized stay verbatim.
 */
export function localizeSnapshotSummary(summary: string): LocalizedSummary {
  const trimmed = summary.trim();
  if (!trimmed) return { kind: 'raw', text: summary };
  const exact = EXACT_SUMMARY_KEYS[trimmed];
  if (exact) return { kind: 'key', key: exact };

  const restored = /^还原自\s+(.+)$/.exec(trimmed);
  if (restored) return { kind: 'restored', time: restored[1] };

  const sync = /^(内置节点池|节点池)「(.+?)」已(修改|恢复默认|还原|更新到新版默认)$/.exec(trimmed);
  if (sync) {
    const action = SYNC_ACTIONS[sync[3].trim()];
    if (action) {
      return { kind: 'sync', key: sync[1] === '内置节点池' ? action.builtin : action.custom, name: sync[2] };
    }
  }

  const changed = /^修改了\s+(\d+)\s+处[：:]\s*(.+)$/.exec(trimmed);
  if (changed) {
    return {
      kind: 'changed',
      count: changed[1],
      fields: changed[2]
        .split('、')
        .map((field) => field.trim())
        .filter(Boolean),
    };
  }
  return { kind: 'raw', text: summary };
}

export type HistoryEntry = {
  id: string;
  timeLabel: string;
  summary: string;
  pinned: boolean;
  reason: SnapshotReason;
};

/**
 * Shapes the snapshot list for the drawer. The API already returns newest first;
 * we keep that order and never expose version numbers in the label.
 */
export function buildHistoryEntries(snapshots: readonly SnapshotSummary[]): HistoryEntry[] {
  return snapshots.map((snapshot) => ({
    id: snapshot.id,
    timeLabel: formatSnapshotTimestamp(snapshot.createdAt) ?? snapshot.createdAt,
    summary: snapshot.summary,
    pinned: snapshot.pinned,
    reason: snapshot.reason,
  }));
}

/** Compact plain value used inside the diff table (never raw JSON on screen). */
export type DiffValueLabels = { on: string; off: string; empty: string };

export function formatDiffValue(
  value: unknown,
  labels: DiffValueLabels = { on: 'on', off: 'off', empty: '—' },
): string {
  if (value === undefined || value === null) return labels.empty;
  if (typeof value === 'string') return value.trim() ? value : labels.empty;
  if (typeof value === 'boolean') return value ? labels.on : labels.off;
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return labels.empty;
    const primitives = value.filter(
      (item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean',
    );
    if (primitives.length === value.length) return primitives.map((item) => String(item)).join('、');
    return `${value.length} 项`;
  }
  if (typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>);
    return entries.length === 0 ? labels.empty : `${entries.length} 项`;
  }
  return String(value);
}

export type DiffRow = {
  field: string;
  labelKey: MessageKey;
  kind: 'added' | 'removed' | 'modified';
  before?: unknown;
  after?: unknown;
};

export function buildDiffRows(diff: Pick<SnapshotObjectDiff, 'changes'>): DiffRow[] {
  return diff.changes.map((change) => ({
    field: change.field,
    labelKey: snapshotFieldLabelKey(change.field),
    kind: change.kind,
    ...(change.before !== undefined ? { before: change.before } : {}),
    ...(change.after !== undefined ? { after: change.after } : {}),
  }));
}

export function hasVisibleDiff(diff: Pick<SnapshotObjectDiff, 'hasChanges'>): boolean {
  return diff.hasChanges;
}

const MODULE_NAME_BY_ID = new Map<string, string>(ENHANCEMENT_MODULE_METADATA.map((item) => [item.id, item.name]));

export type ModuleDiffItem = {
  id: string;
  name: string;
  kind: TemplateModuleChangeKind;
  beforeParamsSummary?: string;
  afterParamsSummary?: string;
};

function formatModuleParamsSummary(params?: Record<string, unknown>): string | undefined {
  if (!params) return undefined;
  const entries = Object.entries(params).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return undefined;
  return entries
    .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(', ');
}

export function buildModuleDiffItems(before: unknown, after: unknown): ModuleDiffItem[] {
  return diffTemplateModules(before, after).map((change) => ({
    id: change.id,
    name: MODULE_NAME_BY_ID.get(change.id) ?? change.id,
    kind: change.kind,
    ...(change.kind === 'paramsChanged'
      ? {
          beforeParamsSummary: formatModuleParamsSummary(change.beforeParams),
          afterParamsSummary: formatModuleParamsSummary(change.afterParams),
        }
      : {}),
  }));
}
