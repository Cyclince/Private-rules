import { describe, expect, it } from 'vitest';
import { COMMUNITY_CATALOG } from '../../src/builtin/community-catalog';
import {
  buildCreateFromCommunityPayload,
  canPreviewCommunityEntry,
  canSelectCommunityEntry,
  DEFAULT_COMMUNITY_PLAZA_FILTER,
  filterCommunityCatalogEntries,
  getCommunityBrowseUrl,
  getCommunityEntrySummary,
  hasActiveCommunityFilters,
  isCommunityEntryLinkOnly,
  selectCommunityEntry,
  toCommunityCatalogQueryFilter,
} from '../../src/web/lib/community-plaza';

describe('C3a1 community-plaza helpers', () => {
  it('filters catalog entries by source, tier, and mode in deterministic order', () => {
    const all = filterCommunityCatalogEntries(COMMUNITY_CATALOG, DEFAULT_COMMUNITY_PLAZA_FILTER);
    expect(all.length).toBe(COMMUNITY_CATALOG.length);
    for (let i = 1; i < all.length; i += 1) {
      expect(all[i]!.order).toBeGreaterThanOrEqual(all[i - 1]!.order);
    }

    const aclSimple = filterCommunityCatalogEntries(COMMUNITY_CATALOG, {
      source: 'acl4ssr',
      tier: 'simple',
      mode: 'select',
    });
    expect(aclSimple.length).toBeGreaterThan(0);
    expect(aclSimple.every((e) => e.source === 'acl4ssr' && e.tier === 'simple' && e.groupMode === 'select')).toBe(
      true,
    );

    const fallbackOnly = filterCommunityCatalogEntries(COMMUNITY_CATALOG, {
      source: 'all',
      tier: 'all',
      mode: 'fallback',
    });
    expect(fallbackOnly.every((e) => e.groupMode === 'fallback')).toBe(true);
  });

  it('converts UI filter state to minimal API query params', () => {
    expect(toCommunityCatalogQueryFilter(DEFAULT_COMMUNITY_PLAZA_FILTER)).toEqual({});
    expect(hasActiveCommunityFilters(DEFAULT_COMMUNITY_PLAZA_FILTER)).toBe(false);

    const narrowed = { source: 'acl4ssr' as const, tier: 'all' as const, mode: 'select' as const };
    expect(toCommunityCatalogQueryFilter(narrowed)).toEqual({ source: 'acl4ssr', mode: 'select' });
    expect(hasActiveCommunityFilters(narrowed)).toBe(true);
  });

  it('blocks link-only entries from preview and selection while preserving browse URL', () => {
    const linkOnlyEntry = COMMUNITY_CATALOG.find((e) => e.kind === 'link-only');
    expect(linkOnlyEntry).toBeDefined();
    if (!linkOnlyEntry) return;

    expect(isCommunityEntryLinkOnly(linkOnlyEntry)).toBe(true);
    expect(canPreviewCommunityEntry(linkOnlyEntry)).toBe(false);
    expect(canSelectCommunityEntry(linkOnlyEntry)).toBe(false);
    expect(selectCommunityEntry(linkOnlyEntry)).toBeNull();
    expect(getCommunityBrowseUrl(linkOnlyEntry)).toBe(linkOnlyEntry.browseUrl);
  });

  it('selects importable entries with catalogId preserved for C3a2 handoff', () => {
    const importEntry = COMMUNITY_CATALOG.find((e) => e.kind === 'import');
    expect(importEntry).toBeDefined();
    if (!importEntry) return;

    expect(isCommunityEntryLinkOnly(importEntry)).toBe(false);
    expect(canPreviewCommunityEntry(importEntry)).toBe(true);
    expect(canSelectCommunityEntry(importEntry)).toBe(true);
    expect(getCommunityBrowseUrl(importEntry)).toBe(importEntry.homepageUrl);

    const selection = selectCommunityEntry(importEntry);
    expect(selection).not.toBeNull();
    expect(selection?.catalogId).toBe(importEntry.id);
    if (selection) {
      expect(buildCreateFromCommunityPayload(selection)).toEqual({ catalogId: importEntry.id });
    }
  });

  it('returns localized summary text without fabricating extra fields', () => {
    const entry = COMMUNITY_CATALOG[0]!;
    expect(getCommunityEntrySummary(entry, 'zh-CN')).toBe(entry.summary['zh-CN']);
    expect(getCommunityEntrySummary(entry, 'zh-TW')).toBe(entry.summary['zh-CN']);
    expect(getCommunityEntrySummary(entry, 'en')).toBe(entry.summary.en);
  });
});
