export const SNAPSHOT_RECENT_DAYS = 30;
export const SNAPSHOT_MAX_PER_OBJECT = 100;

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_WINDOW_MS = SNAPSHOT_RECENT_DAYS * DAY_MS;

export type PrunableSnapshot = {
  id: string;
  createdAt: string;
  pinned: boolean | number;
};

export type SnapshotPrunePlan<T extends PrunableSnapshot = PrunableSnapshot> = {
  keep: T[];
  deleteIds: string[];
};

function toTimestampMs(value: Date | string | number): number {
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  return Date.parse(value);
}

function isPinned(value: boolean | number): boolean {
  return value === true || value === 1;
}

/**
 * Pure retention planner for per-object snapshots (spec §1.4):
 * - Protected snapshots (`pinned = true | 1` or referenced by
 *   `publications.pinned_snapshot_id` via `protectedIds`) are never pruned and do
 *   NOT consume the ordinary snapshot quota.
 * - All ordinary snapshots within the recent 30 days (`now - createdAt <= 30d`) are kept.
 * - Older ordinary snapshots keep only the latest snapshot per UTC calendar day (`YYYY-MM-DD`).
 * - Ordinary snapshots are capped at 100 per object (protected snapshots are kept additionally).
 */
export function planSnapshotPrune<T extends PrunableSnapshot>(
  list: readonly T[],
  now: Date | string | number = new Date(),
  protectedIds?: ReadonlySet<string> | readonly string[],
): SnapshotPrunePlan<T> {
  const nowMs = toTimestampMs(now);
  if (!Number.isFinite(nowMs)) {
    throw new Error(`Invalid snapshot prune reference timestamp: ${String(now)}`);
  }

  const cutoffMs = nowMs - RECENT_WINDOW_MS;
  const protectedSet = protectedIds
    ? protectedIds instanceof Set
      ? protectedIds
      : new Set(protectedIds)
    : new Set<string>();

  const indexed = list.map((item, inputIndex) => {
    const parsedMs = Date.parse(item.createdAt);
    const createdMs = Number.isFinite(parsedMs) ? parsedMs : Number.NEGATIVE_INFINITY;
    const dayKey = Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString().slice(0, 10) : 'invalid';
    return {
      item,
      inputIndex,
      createdMs,
      dayKey,
      protected: isPinned(item.pinned) || protectedSet.has(item.id),
    };
  });

  // Sort newest-first; tie-break by input order so DB queries ordered `created_at DESC, rowid DESC` keep the latest insert.
  const newestFirst = [...indexed].sort((a, b) => b.createdMs - a.createdMs || a.inputIndex - b.inputIndex);

  // For each calendar day, the first occurrence in `newestFirst` is the latest snapshot of that day.
  const latestIndexByDay = new Map<string, number>();
  newestFirst.forEach((entry, sortedIndex) => {
    if (!latestIndexByDay.has(entry.dayKey)) {
      latestIndexByDay.set(entry.dayKey, sortedIndex);
    }
  });

  const protectedEntries = newestFirst.filter((entry) => entry.protected);
  const unprotectedSurvivors = newestFirst.filter((entry, sortedIndex) => {
    if (entry.protected) return false;
    if (entry.createdMs >= cutoffMs) return true;
    return latestIndexByDay.get(entry.dayKey) === sortedIndex;
  });

  const keptIds = new Set<string>([
    ...protectedEntries.map((entry) => entry.item.id),
    ...unprotectedSurvivors.slice(0, SNAPSHOT_MAX_PER_OBJECT).map((entry) => entry.item.id),
  ]);

  const keep: T[] = [];
  const deleteIds: string[] = [];
  for (const item of list) {
    if (keptIds.has(item.id)) {
      keep.push(item);
    } else {
      deleteIds.push(item.id);
    }
  }

  return { keep, deleteIds };
}
