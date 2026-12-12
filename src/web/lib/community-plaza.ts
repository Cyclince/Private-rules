import type { CommunityPreviewResult } from '../../application/templates/community';
import {
  COMMUNITY_CATALOG_SOURCES,
  type CommunityCatalogEntry,
  type CommunityCatalogImportEntry,
  type CommunityCatalogLinkOnlyEntry,
  type CommunityCatalogSource,
} from '../../builtin/community-catalog';
import type { ComplexityTier, TemplateGroupMode } from '../../shared/schemas/template';
import type { Locale } from '../i18n';
import type { CommunityTemplatesFilter } from './query';

export type CommunityPlazaFilter = {
  source: CommunityCatalogSource | 'all';
  tier: ComplexityTier | 'all';
  mode: TemplateGroupMode | 'all';
};

export const DEFAULT_COMMUNITY_PLAZA_FILTER: CommunityPlazaFilter = {
  source: 'all',
  tier: 'all',
  mode: 'all',
};

export const COMMUNITY_SOURCE_OPTIONS: readonly CommunityCatalogSource[] = COMMUNITY_CATALOG_SOURCES;
export const COMMUNITY_TIER_OPTIONS: readonly ComplexityTier[] = ['simple', 'advanced', 'pro'] as const;
export const COMMUNITY_MODE_OPTIONS: readonly TemplateGroupMode[] = ['select', 'fallback'] as const;

export type CommunityPlazaSelection = {
  catalogId: string;
  entry: CommunityCatalogImportEntry;
  preview?: CommunityPreviewResult;
};

/** Converts UI filter state into the query parameters accepted by `GET /api/community-templates`. */
export function toCommunityCatalogQueryFilter(filter: CommunityPlazaFilter): CommunityTemplatesFilter {
  return {
    ...(filter.source !== 'all' ? { source: filter.source } : {}),
    ...(filter.tier !== 'all' ? { tier: filter.tier } : {}),
    ...(filter.mode !== 'all' ? { mode: filter.mode } : {}),
  };
}

/** Returns true when any source/tier/mode filter is narrowed from `all`. */
export function hasActiveCommunityFilters(filter: CommunityPlazaFilter): boolean {
  return filter.source !== 'all' || filter.tier !== 'all' || filter.mode !== 'all';
}

/** Pure filter + deterministic ordering helper for community catalog entries. */
export function filterCommunityCatalogEntries(
  entries: readonly CommunityCatalogEntry[],
  filter: CommunityPlazaFilter,
): CommunityCatalogEntry[] {
  return entries
    .filter((entry) => {
      if (filter.source !== 'all' && entry.source !== filter.source) return false;
      if (filter.tier !== 'all' && entry.tier !== filter.tier) return false;
      if (filter.mode !== 'all' && entry.groupMode !== filter.mode) return false;
      return true;
    })
    .sort((a, b) => a.order - b.order);
}

export function isCommunityEntryLinkOnly(entry: CommunityCatalogEntry): entry is CommunityCatalogLinkOnlyEntry {
  return entry.kind === 'link-only';
}

/** Link-only entries must never trigger server-side preview fetches. */
export function canPreviewCommunityEntry(entry: CommunityCatalogEntry): entry is CommunityCatalogImportEntry {
  return entry.kind === 'import' && entry.meta.canPreview;
}

/** Link-only entries must never be selected as an importable starter. */
export function canSelectCommunityEntry(entry: CommunityCatalogEntry): entry is CommunityCatalogImportEntry {
  return entry.kind === 'import' && entry.meta.canCreate;
}

/** Safe external URL for browsing upstream metadata (never a raw download trigger). */
export function getCommunityBrowseUrl(entry: CommunityCatalogEntry): string {
  return entry.kind === 'link-only' ? entry.browseUrl : entry.homepageUrl;
}

/** Builds a selection record for importable entries while rejecting `link-only` items. */
export function selectCommunityEntry(
  entry: CommunityCatalogEntry,
  preview?: CommunityPreviewResult,
): CommunityPlazaSelection | null {
  if (!canSelectCommunityEntry(entry)) return null;
  return {
    catalogId: entry.id,
    entry,
    ...(preview ? { preview } : {}),
  };
}

/** Builds the minimal `POST /api/templates/from-community` payload from a selection. */
export function buildCreateFromCommunityPayload(selection: CommunityPlazaSelection): {
  catalogId: string;
  expectedContentHash?: string;
} {
  return {
    catalogId: selection.catalogId,
    ...(selection.preview?.report.native ? { expectedContentHash: selection.preview.source.contentHash } : {}),
  };
}

/** Picks the localized summary text provided by the community catalog metadata. */
export function getCommunityEntrySummary(entry: CommunityCatalogEntry, locale: Locale): string {
  return locale === 'en' ? entry.summary.en : entry.summary['zh-CN'];
}
