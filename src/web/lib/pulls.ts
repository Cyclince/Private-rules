import { queryOptions } from '@tanstack/react-query';
import type { PullClientKind } from '../../domain/stats/client-kind';
import type { PullObjectType } from '../../domain/stats/pull-identity';
import { pullObjectKey } from '../../domain/stats/pull-identity';
import { describePullAge } from '../../shared/stats/pull-age';
import type { MessageKey } from '../i18n';
import { api, readApiJson, type ApiClient } from './api';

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
  windowCount: number;
};

export type PullStatsPayload = {
  days: string[];
  daily: PullDailyPoint[];
  total: number;
  totalNotModified: number;
  top: PullTopObject[];
  lastPull: PullLastPull[];
};

export type PullLastPullEntry = { at: string; clientKind: PullClientKind; count: number };

/** Aggregate pull statistics. Read-only; contains no IP, raw UA or token (beta.4 W3b). */
export function pullStatsQueryOptions(client: ApiClient = api) {
  return queryOptions({
    queryKey: ['stats', 'pulls'] as const,
    staleTime: 30_000,
    queryFn: async () => readApiJson<PullStatsPayload>(await client.api.stats.pulls.$get({ query: { days: '7' } })),
  });
}

/** Latest pull per ruleset/publication, keyed by `pullObjectKey`. */
export function buildLastPullMap(data: PullStatsPayload | undefined): Map<string, PullLastPullEntry> {
  const map = new Map<string, PullLastPullEntry>();
  for (const entry of data?.lastPull ?? []) {
    map.set(pullObjectKey(entry.type, entry.id), {
      at: entry.lastPulledAt,
      clientKind: entry.clientKind,
      count: entry.windowCount,
    });
  }
  return map;
}

export function clientKindMessageKey(kind: PullClientKind): MessageKey {
  switch (kind) {
    case 'mihomo':
      return 'pulls.clientMihomo';
    case 'stash':
      return 'pulls.clientStash';
    case 'surge':
      return 'pulls.clientSurge';
    case 'loon':
      return 'pulls.clientLoon';
    case 'quantumultx':
      return 'pulls.clientQuantumultX';
    case 'shadowrocket':
      return 'pulls.clientShadowrocket';
    case 'singbox':
      return 'pulls.clientSingbox';
    case 'browser':
      return 'pulls.clientBrowser';
    default:
      return 'pulls.clientOther';
  }
}

/** Pure relative-age key lookup so the JSX only has to substitute the number. */
export function pullAgeMessage(iso: string, nowMs = Date.now()): { key: MessageKey; count: number } | null {
  const age = describePullAge(iso, nowMs);
  if (!age) return null;
  if (age.unit === 'justNow') return { key: 'pulls.justNow', count: 0 };
  if (age.unit === 'minutes') return { key: 'pulls.minutesAgo', count: age.value };
  if (age.unit === 'hours') return { key: 'pulls.hoursAgo', count: age.value };
  return { key: 'pulls.daysAgo', count: age.value };
}
