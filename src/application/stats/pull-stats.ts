import { createRepositories, type Repositories } from '../../data/repositories';
import { classifyPullClientKind, type PullClientKind } from '../../domain/stats/client-kind';
import { pullObjectKey, type PullObjectType } from '../../domain/stats/pull-identity';
import { createLogger } from '../../infrastructure/logging/logger';
import {
  dispatchNewClientKindAlert,
  isSubscriptionAlertChannelEnabled,
} from '../../integrations/telegram/services/subscription-alerts';
import { pullDayKey, pullDayKeys } from '../../shared/stats/pull-age';
import type { Env } from '../../types';

const pullLogger = createLogger({ component: 'pull-stats' });

/** Daily counters older than this many days are removed. */
export const PULL_STATS_RETENTION_DAYS = 30;

/** Opportunistic cleanup throttle (the schedulers also call `cleanupPullStats`). */
const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;
let lastCleanupAt = 0;

export const PULL_STATS_WINDOW_DAYS = 7;
export const PULL_STATS_MAX_WINDOW_DAYS = PULL_STATS_RETENTION_DAYS;
export const PULL_STATS_TOP_LIMIT = 5;

export type PullDailyPoint = { day: string; count: number; notModified: number };

export type PullTopObject = {
  type: PullObjectType;
  id: string;
  label: string;
  total: number;
  daily: number[];
  lastPulledAt: string;
  lastClientKind: PullClientKind;
};

export type PullLastPull = {
  type: PullObjectType;
  id: string;
  lastPulledAt: string;
  clientKind: PullClientKind;
  /** Pulls inside the requested window (0 when only older pulls are retained). */
  windowCount: number;
};

export type PullStatsSummary = {
  days: string[];
  daily: PullDailyPoint[];
  total: number;
  totalNotModified: number;
  top: PullTopObject[];
  lastPull: PullLastPull[];
};

export type RecordPullInput = {
  objectType: PullObjectType;
  /** Publication id, or the normalized ruleset slug used by its link. */
  objectId: string;
  userAgent?: string | null;
  notModified: boolean;
  nowMs?: number;
};

async function resolveObjectLabel(repos: Repositories, objectType: PullObjectType, objectId: string): Promise<string> {
  try {
    if (objectType === 'publication') {
      const publication = await repos.publications.findById(objectId);
      return publication?.slug ?? objectId;
    }
    const ruleset = await repos.rulesets.findBySlug(objectId);
    return ruleset?.name ?? objectId;
  } catch {
    return objectId;
  }
}

async function maybeCleanup(env: Env, repos: Repositories, nowMs: number): Promise<void> {
  if (nowMs - lastCleanupAt < CLEANUP_INTERVAL_MS) return;
  lastCleanupAt = nowMs;
  await repos.pullStats.deleteOlderThan(pullDayKey(nowMs - PULL_STATS_RETENTION_DAYS * 86_400_000));
}

/**
 * Records one successful subscription pull (200 or 304). Never throws and never
 * receives the raw User-Agent beyond the local classification call, so a
 * counting failure cannot break or slow down the delivery it is attached to.
 */
export async function recordPullDelivery(env: Env, input: RecordPullInput): Promise<void> {
  try {
    const nowMs = input.nowMs ?? Date.now();
    const clientKind = classifyPullClientKind(input.userAgent);
    const at = new Date(nowMs).toISOString();
    const repos = createRepositories(env.DB);
    const isNewClientKind = await repos.pullStats.record({
      objectType: input.objectType,
      objectId: input.objectId,
      day: pullDayKey(nowMs),
      clientKind,
      notModified: input.notModified,
      at,
    });
    if (isNewClientKind && isSubscriptionAlertChannelEnabled(env)) {
      await dispatchNewClientKindAlert(env, {
        objectType: input.objectType,
        objectId: input.objectId,
        label: await resolveObjectLabel(repos, input.objectType, input.objectId),
        clientKind,
        occurredAt: at,
      });
    }
    await maybeCleanup(env, repos, nowMs);
  } catch (error) {
    pullLogger.warn('failed to record subscription pull', {
      objectType: input.objectType,
      objectId: input.objectId,
      reason: error instanceof Error ? error.message : 'unknown',
    });
  }
}

/** Latest pull per object, keyed by `pullObjectKey`, for `/links` and the publish center. */
export async function getPullLastPullMap(env: Env): Promise<Map<string, PullLastPull>> {
  const repos = createRepositories(env.DB);
  const rows = await repos.pullStats.listLastPulls();
  return new Map(
    rows.map((row) => [
      pullObjectKey(row.objectType, row.objectId),
      {
        type: row.objectType,
        id: row.objectId,
        lastPulledAt: row.lastPulledAt,
        clientKind: row.clientKind,
        windowCount: 0,
      } satisfies PullLastPull,
    ]),
  );
}

/** Deletes daily counters outside the retention window. Safe to call from schedulers. */
export async function cleanupPullStats(env: Env, nowMs = Date.now()): Promise<number> {
  try {
    lastCleanupAt = nowMs;
    const repos = createRepositories(env.DB);
    return await repos.pullStats.deleteOlderThan(pullDayKey(nowMs - PULL_STATS_RETENTION_DAYS * 86_400_000));
  } catch (error) {
    pullLogger.warn('failed to clean up pull counters', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return 0;
  }
}

/** Read-only aggregated view: daily totals, the busiest links, and the latest pull per object. */
export async function getPullStatsSummary(
  env: Env,
  options: { days?: number; nowMs?: number } = {},
): Promise<PullStatsSummary> {
  const nowMs = options.nowMs ?? Date.now();
  const windowDays = Math.min(
    PULL_STATS_MAX_WINDOW_DAYS,
    Math.max(1, Math.floor(options.days ?? PULL_STATS_WINDOW_DAYS)),
  );
  const days = pullDayKeys(nowMs, windowDays);
  const repos = createRepositories(env.DB);
  const [rows, lastPulls] = await Promise.all([repos.pullStats.listSince(days[0]), repos.pullStats.listLastPulls()]);

  const dailyIndex = new Map(days.map((day, index) => [day, index]));
  const daily = days.map((day) => ({ day, count: 0, notModified: 0 }));
  const objects = new Map<
    string,
    {
      type: PullObjectType;
      id: string;
      total: number;
      daily: number[];
      lastPulledAt: string;
      lastClientKind: PullClientKind;
    }
  >();

  for (const row of rows) {
    const index = dailyIndex.get(row.day);
    if (index === undefined) continue;
    const point = daily[index];
    point.count += row.pullCount;
    point.notModified += row.notModifiedCount;

    const key = pullObjectKey(row.objectType, row.objectId);
    let entry = objects.get(key);
    if (!entry) {
      entry = {
        type: row.objectType,
        id: row.objectId,
        total: 0,
        daily: days.map(() => 0),
        lastPulledAt: row.lastPulledAt,
        lastClientKind: row.clientKind,
      };
      objects.set(key, entry);
    }
    entry.total += row.pullCount;
    entry.daily[index] += row.pullCount;
    if (row.lastPulledAt > entry.lastPulledAt) {
      entry.lastPulledAt = row.lastPulledAt;
      entry.lastClientKind = row.clientKind;
    }
  }

  const ranked = [...objects.values()].sort(
    (a, b) => b.total - a.total || b.lastPulledAt.localeCompare(a.lastPulledAt),
  );
  const top = await Promise.all(
    ranked.slice(0, PULL_STATS_TOP_LIMIT).map(async (entry) => ({
      type: entry.type,
      id: entry.id,
      label: await resolveObjectLabel(repos, entry.type, entry.id),
      total: entry.total,
      daily: entry.daily,
      lastPulledAt: entry.lastPulledAt,
      lastClientKind: entry.lastClientKind,
    })),
  );

  return {
    days,
    daily,
    total: daily.reduce((sum, point) => sum + point.count, 0),
    totalNotModified: daily.reduce((sum, point) => sum + point.notModified, 0),
    top,
    lastPull: lastPulls.map((row) => ({
      type: row.objectType,
      id: row.objectId,
      lastPulledAt: row.lastPulledAt,
      clientKind: row.clientKind,
      windowCount: objects.get(pullObjectKey(row.objectType, row.objectId))?.total ?? 0,
    })),
  };
}
