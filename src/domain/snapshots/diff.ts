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
