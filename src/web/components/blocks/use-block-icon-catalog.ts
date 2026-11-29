import { useQueries, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import {
  buildIconPackEntries,
  QURE_ICON_PACK_KEY,
  resolveIconPackOrder,
  type ResolvedIconPack,
} from '../../../domain/templates/icon-packs';
import type { IconPackEntry } from '../../../domain/templates/icons';
import { api, readApiJson } from '../../lib/api';
import { settingsDetailQueryOptions } from '../../lib/query';

/**
 * Enabled icon packs for the block icon components (design revision r3 §1.3).
 *
 * The pack indexes are already cached server-side in `icon_pack_cache`; this hook reads them
 * through the existing `/api/icon-packs/content` route (never straight from GitHub) and keeps
 * them for the session. Qure's built-in fallback list is always available, so a cold cache or an
 * offline machine still resolves the common region / brand icons without waiting for a request.
 */

export type IconPackCatalogEntry = { name: string; url: string };

export type IconPackCatalogPack = {
  key: string;
  label: string;
  kind: ResolvedIconPack['kind'];
  entries: readonly IconPackCatalogEntry[];
};

export type BlockIconCatalog = {
  /** Flat list in pack priority order, tagged with its pack (handed to the matcher as-is). */
  entries: readonly IconPackEntry[];
  /** Per-pack entries for the icon picker (Qure first, then the user's priority). */
  packs: readonly IconPackCatalogPack[];
  loading: boolean;
};

const PACK_QUERY_STALE_MS = 10 * 60_000;

/** Reads a cached pack payload (`{ icons: [...] }`, a bare array, or a name → url map). */
export function readIconPackEntries(payload: unknown): IconPackCatalogEntry[] {
  const candidates: unknown[] = [];
  if (Array.isArray(payload)) candidates.push(...payload);
  else if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    if (Array.isArray(record.icons)) candidates.push(...record.icons);
    else candidates.push(...Object.entries(record).map(([name, url]) => ({ name, url })));
  }
  return candidates.flatMap((value) => {
    if (!value || typeof value !== 'object') return [];
    const icon = value as Record<string, unknown>;
    if (typeof icon.name !== 'string' || typeof icon.url !== 'string') return [];
    if (!/^https?:\/\//i.test(icon.url)) return [];
    const name = icon.name.trim();
    return name ? [{ name, url: icon.url }] : [];
  });
}

function dedupeByName(entries: readonly IconPackCatalogEntry[]): IconPackCatalogEntry[] {
  const seen = new Set<string>();
  const result: IconPackCatalogEntry[] = [];
  for (const entry of entries) {
    const key = entry.name.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  return result;
}

export function buildIconPackCatalog(
  order: readonly ResolvedIconPack[],
  cached: ReadonlyMap<string, readonly IconPackCatalogEntry[]>,
  options: { loading?: boolean } = {},
): BlockIconCatalog {
  // Entries come from the server's `icon_pack_cache` only: the browser never reads GitHub, and
  // an empty cache (offline, first boot) simply leaves every block on its neutral placeholder.
  const packs: IconPackCatalogPack[] = order.map((pack) => ({
    key: pack.key,
    label: pack.label,
    kind: pack.kind,
    entries: dedupeByName(cached.get(pack.key) ?? []),
  }));
  const entries = buildIconPackEntries({
    order,
    cached: new Map(packs.map((pack) => [pack.key, pack.entries])),
    indexMatching: true,
  });
  return { entries, packs, loading: options.loading ?? false };
}

/** Builds the pack list for an empty/offline session: just Qure's shipped entries. */
export function emptyIconPackCatalog(loading = false): BlockIconCatalog {
  return buildIconPackCatalog(
    [{ key: QURE_ICON_PACK_KEY, label: 'Qure', kind: 'builtin', sourceUrl: undefined }],
    new Map(),
    { loading },
  );
}

export function useBlockIconCatalog(): BlockIconCatalog {
  const settingsQuery = useQuery({ ...settingsDetailQueryOptions(), staleTime: 5 * 60_000 });

  const order = useMemo(() => resolveIconPackOrder(settingsQuery.data?.settings ?? {}), [settingsQuery.data]);

  const packQueries = useQueries({
    queries: order.map((pack) => ({
      queryKey: ['icon-pack-content', pack.sourceUrl ?? pack.key] as const,
      queryFn: async () => {
        if (!pack.sourceUrl) return [];
        const response = await api.api['icon-packs'].content.$get({ query: { url: pack.sourceUrl } });
        const payload = await readApiJson<{ icons?: unknown }>(response);
        return readIconPackEntries(payload.icons);
      },
      enabled: Boolean(pack.sourceUrl),
      staleTime: PACK_QUERY_STALE_MS,
      gcTime: PACK_QUERY_STALE_MS,
      retry: false,
    })),
  });

  const cached = useMemo(() => {
    const map = new Map<string, readonly IconPackCatalogEntry[]>();
    order.forEach((pack, index) => {
      const data = packQueries[index]?.data;
      if (data?.length) map.set(pack.key, data);
    });
    return map;
  }, [order, packQueries]);

  const loading = settingsQuery.isLoading || packQueries.some((query) => query.isLoading);

  return useMemo(() => buildIconPackCatalog(order, cached, { loading }), [order, cached, loading]);
}
