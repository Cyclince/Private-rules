import { describe, expect, it } from 'vitest';
import {
  COMMUNITY_CATALOG,
  COMMUNITY_CATALOG_IMPORT_FORMATS,
  COMMUNITY_CATALOG_KINDS,
  COMMUNITY_CATALOG_SOURCES,
  filterCommunityCatalog,
  getCommunityCatalogEntry,
  isImportableCommunityEntry,
  isLinkOnlyCommunityEntry,
  sortCommunityCatalog,
  type CommunityCatalogEntry,
} from '../../src/builtin/community-catalog';

const FORBIDDEN_KEYS = new Set([
  'body',
  'content',
  'rules',
  'templateBody',
  'stars',
  'stargazers',
  'starCount',
  'ruleCount',
]);

describe('community-catalog', () => {
  it('assigns unique non-empty IDs to every entry and supports lookup by ID', () => {
    const ids = COMMUNITY_CATALOG.map((entry) => entry.id);
    expect(ids.length).toBe(14);
    expect(new Set(ids).size).toBe(ids.length);

    for (const id of ids) {
      expect(id.trim().length).toBeGreaterThan(0);
      expect(getCommunityCatalogEntry(id)?.id).toBe(id);
    }
    expect(getCommunityCatalogEntry('non-existent-entry')).toBeUndefined();
  });

  it('keeps all entries serializable with complete metadata and no template body or unverified counts', () => {
    const roundTripped = JSON.parse(JSON.stringify(COMMUNITY_CATALOG)) as CommunityCatalogEntry[];
    expect(roundTripped).toEqual(COMMUNITY_CATALOG);

    for (const entry of COMMUNITY_CATALOG) {
      expect(COMMUNITY_CATALOG_SOURCES).toContain(entry.source);
      expect(COMMUNITY_CATALOG_KINDS).toContain(entry.kind);
      expect(entry.name.trim().length).toBeGreaterThan(0);
      expect(entry.author.trim().length).toBeGreaterThan(0);
      expect(entry.spdx.trim().length).toBeGreaterThan(0);
      expect(entry.attributionNote.trim().length).toBeGreaterThan(0);
      expect(entry.summary['zh-CN'].trim().length).toBeGreaterThan(0);
      expect(entry.summary.en.trim().length).toBeGreaterThan(0);
      expect(new URL(entry.repositoryUrl).protocol).toBe('https:');
      expect(new URL(entry.homepageUrl).protocol).toBe('https:');

      for (const key of Object.keys(entry)) {
        expect(FORBIDDEN_KEYS.has(key)).toBe(false);
      }
    }
  });

  it('strictly separates import entries from link-only entries', () => {
    const importEntries = COMMUNITY_CATALOG.filter(isImportableCommunityEntry);
    const linkOnlyEntries = COMMUNITY_CATALOG.filter(isLinkOnlyCommunityEntry);

    expect(importEntries.length).toBe(13);
    expect(linkOnlyEntries.length).toBe(1);
    expect(importEntries.length + linkOnlyEntries.length).toBe(COMMUNITY_CATALOG.length);

    for (const entry of importEntries) {
      expect(entry.kind).toBe('import');
      expect(new URL(entry.rawUrl).protocol).toBe('https:');
      expect(COMMUNITY_CATALOG_IMPORT_FORMATS).toContain(entry.format);
      expect('browseUrl' in entry).toBe(false);
      expect(isLinkOnlyCommunityEntry(entry)).toBe(false);
    }

    for (const entry of linkOnlyEntries) {
      expect(entry.kind).toBe('link-only');
      expect(new URL(entry.browseUrl).protocol).toBe('https:');
      expect('rawUrl' in entry).toBe(false);
      expect('format' in entry).toBe(false);
      expect(isImportableCommunityEntry(entry)).toBe(false);
    }
  });

  it('includes all curated initial upstream paths and keeps AGPL-3.0 entry link-only', () => {
    const importUrls = COMMUNITY_CATALOG.filter(isImportableCommunityEntry).map((entry) => entry.rawUrl);
    expect(importUrls).toContain(
      'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/config/ACL4SSR_Online_Mini.ini',
    );
    expect(importUrls).toContain(
      'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/config/ACL4SSR_Online.ini',
    );
    expect(importUrls).toContain(
      'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/config/ACL4SSR_Online_Full.ini',
    );
    expect(importUrls).toContain(
      'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/config/ACL4SSR_BackCN.ini',
    );

    expect(importUrls).toContain(
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/cfg/Custom_Clash_GFW.ini',
    );
    expect(importUrls).toContain(
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/cfg/Custom_Clash_Lite.ini',
    );
    expect(importUrls).toContain(
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/cfg/Custom_Clash.ini',
    );
    expect(importUrls).toContain(
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/cfg/Custom_Clash_Full.ini',
    );
    expect(importUrls).toContain(
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/cfg/Custom_Clash_Fallback.ini',
    );
    expect(importUrls).toContain(
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/cfg/yaml/Custom_Clash.yaml',
    );

    expect(importUrls).toContain('https://raw.githubusercontent.com/666OS/YYDS/main/mihomo/config/cn/Mini_cn.yaml');
    expect(importUrls).toContain('https://raw.githubusercontent.com/666OS/YYDS/main/mihomo/config/cn/Lite_cn.yaml');
    expect(importUrls).toContain('https://raw.githubusercontent.com/666OS/YYDS/main/mihomo/config/cn/Pro_cn.yaml');

    const agplEntry = getCommunityCatalogEntry('mihomo-yamls-general-config');
    expect(agplEntry).toBeDefined();
    expect(agplEntry?.kind).toBe('link-only');
    expect(agplEntry?.spdx).toBe('AGPL-3.0');
    expect(agplEntry?.tier).toBeUndefined();
    expect(agplEntry?.groupMode).toBeUndefined();
    if (agplEntry && isLinkOnlyCommunityEntry(agplEntry)) {
      expect(agplEntry.browseUrl).toBe('https://github.com/HenryChiao/MIHOMO_YAMLS/tree/main/THEYAMLS/General_Config');
    }
  });

  it('filters deterministically by tier, source, and usage kind', () => {
    const simpleEntries = filterCommunityCatalog({ tier: 'simple' });
    expect(simpleEntries.map((entry) => entry.id)).toEqual([
      'acl4ssr-online-mini',
      'cocr-gfw',
      'cocr-lite',
      'yyds-mini-cn',
    ]);

    const yydsPro = filterCommunityCatalog({ source: '666os-yyds', tier: 'pro', kind: 'import' });
    expect(yydsPro.map((entry) => entry.id)).toEqual(['yyds-pro-cn']);

    const linkOnly = filterCommunityCatalog({ kind: 'link-only' });
    expect(linkOnly.map((entry) => entry.id)).toEqual(['mihomo-yamls-general-config']);

    const reversed = [...COMMUNITY_CATALOG].reverse();
    expect(sortCommunityCatalog(reversed).map((entry) => entry.id)).toEqual(COMMUNITY_CATALOG.map((entry) => entry.id));
    expect(filterCommunityCatalog({ source: 'acl4ssr' }, reversed).map((entry) => entry.id)).toEqual([
      'acl4ssr-online-mini',
      'acl4ssr-online',
      'acl4ssr-online-full',
      'acl4ssr-backcn',
    ]);
  });
});
