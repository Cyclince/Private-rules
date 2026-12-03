export type SnapshotDiffFieldKind = 'added' | 'removed' | 'modified';

export type SnapshotFieldChange = {
  field: string;
  kind: SnapshotDiffFieldKind;
  before?: unknown;
  after?: unknown;
};

export type SnapshotObjectDiff = {
  hasChanges: boolean;
  changedFields: string[];
  addedFields: string[];
  removedFields: string[];
  changes: SnapshotFieldChange[];
  summary: string;
};

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Formats a concise, plain summary of changed top-level fields between two
 * snapshot bodies (P1a simple rule; rich plain-language descriptions come in P1c).
 */
export function summarizeChangedFields(changedFields: readonly string[]): string {
  if (changedFields.length === 0) return '无内容变更';
  const preview = changedFields.slice(0, 5).join('、');
  const suffix = changedFields.length > 5 ? ` 等` : '';
  return `修改了 ${changedFields.length} 处：${preview}${suffix}`;
}

/** Computes a deterministic top-level field diff between two snapshot bodies. */
export function diffSnapshotObjects(before: unknown, after: unknown): SnapshotObjectDiff {
  if (!isPlainRecord(before) || !isPlainRecord(after)) {
    const equal = stableJson(before) === stableJson(after);
    if (equal) {
      return {
        hasChanges: false,
        changedFields: [],
        addedFields: [],
        removedFields: [],
        changes: [],
        summary: summarizeChangedFields([]),
      };
    }
    return {
      hasChanges: true,
      changedFields: ['value'],
      addedFields: before === undefined ? ['value'] : [],
      removedFields: after === undefined ? ['value'] : [],
      changes: [
        {
          field: 'value',
          kind: before === undefined ? 'added' : after === undefined ? 'removed' : 'modified',
          before,
          after,
        },
      ],
      summary: summarizeChangedFields(['value']),
    };
  }

  const allKeys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const changedFields: string[] = [];
  const addedFields: string[] = [];
  const removedFields: string[] = [];
  const changes: SnapshotFieldChange[] = [];

  for (const key of allKeys) {
    const prevVal = before[key];
    const nextVal = after[key];
    if (prevVal === undefined && nextVal === undefined) continue;
    if (stableJson(prevVal) === stableJson(nextVal)) continue;

    changedFields.push(key);
    if (prevVal === undefined) {
      addedFields.push(key);
      changes.push({ field: key, kind: 'added', after: nextVal });
    } else if (nextVal === undefined) {
      removedFields.push(key);
      changes.push({ field: key, kind: 'removed', before: prevVal });
    } else {
      changes.push({ field: key, kind: 'modified', before: prevVal, after: nextVal });
    }
  }

  return {
    hasChanges: changes.length > 0,
    changedFields,
    addedFields,
    removedFields,
    changes,
    summary: summarizeChangedFields(changedFields),
  };
}

export type TemplateModuleChangeKind = 'enabled' | 'disabled' | 'added' | 'removed' | 'paramsChanged';

export type TemplateModuleChange = {
  id: string;
  kind: TemplateModuleChangeKind;
  beforeEnabled?: boolean;
  afterEnabled?: boolean;
  beforeParams?: Record<string, unknown>;
  afterParams?: Record<string, unknown>;
};

type NormalizedModuleEntry = {
  id: string;
  enabled: boolean;
  params: Record<string, unknown>;
};

function normalizeModuleEntries(raw: unknown): Map<string, NormalizedModuleEntry> {
  const map = new Map<string, NormalizedModuleEntry>();
  if (!Array.isArray(raw)) return map;
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    if (typeof item.id !== 'string' || !item.id.trim()) continue;
    const modId = item.id.trim();
    map.set(modId, {
      id: modId,
      enabled: Boolean(item.enabled),
      params: isPlainRecord(item.params) ? item.params : {},
    });
  }
  return map;
}

/**
 * Computes per-module changes (enabled, disabled, added, removed, paramsChanged)
 * between two template `modules` arrays so history diffs never collapse into `N 项 → N 项`.
 */
export function diffTemplateModules(before: unknown, after: unknown): TemplateModuleChange[] {
  const beforeMap = normalizeModuleEntries(before);
  const afterMap = normalizeModuleEntries(after);
  const allIds = [...new Set([...beforeMap.keys(), ...afterMap.keys()])];
  const changes: TemplateModuleChange[] = [];

  for (const modId of allIds) {
    const prev = beforeMap.get(modId);
    const next = afterMap.get(modId);
    if (!prev && next) {
      changes.push({
        id: modId,
        kind: next.enabled ? 'enabled' : 'added',
        afterEnabled: next.enabled,
        ...(Object.keys(next.params).length > 0 ? { afterParams: next.params } : {}),
      });
      continue;
    }
    if (prev && !next) {
      changes.push({
        id: modId,
        kind: 'removed',
        beforeEnabled: prev.enabled,
        ...(Object.keys(prev.params).length > 0 ? { beforeParams: prev.params } : {}),
      });
      continue;
    }
    if (!prev || !next) continue;

    if (prev.enabled !== next.enabled) {
      changes.push({
        id: modId,
        kind: next.enabled ? 'enabled' : 'disabled',
        beforeEnabled: prev.enabled,
        afterEnabled: next.enabled,
      });
    }
    if (stableJson(prev.params) !== stableJson(next.params)) {
      changes.push({
        id: modId,
        kind: 'paramsChanged',
        beforeEnabled: prev.enabled,
        afterEnabled: next.enabled,
        beforeParams: prev.params,
        afterParams: next.params,
      });
    }
  }

  return changes;
}
