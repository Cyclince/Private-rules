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
import { COMMUNITY_NATIVE_REFERENCES } from '../../src/builtin/community-native-references';

/** The original 14 curated ids: this order and these IDs must never change. */
const LEGACY_IDS = [
  'acl4ssr-online-mini',
  'acl4ssr-online',
  'acl4ssr-online-full',
  'acl4ssr-backcn',
  'cocr-gfw',
  'cocr-lite',
  'cocr-standard',
  'cocr-full',
  'cocr-fallback',
  'cocr-yaml',
  'yyds-mini-cn',
  'yyds-lite-cn',
  'yyds-pro-cn',
  'mihomo-yamls-general-config',
] as const;

const NATIVE_IDS = COMMUNITY_NATIVE_REFERENCES.map((entry) => entry.id);
const NATIVE_LINK_IDS = COMMUNITY_NATIVE_REFERENCES.filter(isLinkOnlyCommunityEntry).map((entry) => entry.id);

function entryOrThrow(id: string) {
  const entry = getCommunityCatalogEntry(id);
  expect(entry).toBeDefined();
  if (!entry) throw new Error('missing catalog entry ' + id);
  return entry;
}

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
    expect(ids.slice(0, LEGACY_IDS.length)).toEqual([...LEGACY_IDS]);
    expect(ids.length).toBe(LEGACY_IDS.length + COMMUNITY_NATIVE_REFERENCES.length);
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

    expect(importEntries.length).toBe(13 + COMMUNITY_NATIVE_REFERENCES.filter(isImportableCommunityEntry).length);
    expect(linkOnlyEntries.length).toBe(1 + NATIVE_LINK_IDS.length);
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
    expect(linkOnly.map((entry) => entry.id)).toEqual(['mihomo-yamls-general-config', ...NATIVE_LINK_IDS]);

    const reversed = [...COMMUNITY_CATALOG].reverse();
    expect(sortCommunityCatalog(reversed).map((entry) => entry.id)).toEqual(COMMUNITY_CATALOG.map((entry) => entry.id));
    expect(filterCommunityCatalog({ source: 'acl4ssr' }, reversed).map((entry) => entry.id)).toEqual([
      'acl4ssr-online-mini',
      'acl4ssr-online',
      'acl4ssr-online-full',
      'acl4ssr-backcn',
    ]);
  });

  it('derives legacy metadata from the per-id classification without touching legacy data', () => {
    expect(entryOrThrow('acl4ssr-online-mini').meta).toMatchObject({
      familyId: 'acl4ssr',
      variantId: 'acl4ssr-online-mini',
      assetKind: 'converter',
      sourceClass: 'remote',
      sourceFormat: 'acl4ssr-ini',
      canBrowse: true,
      canPreview: true,
      canCreate: true,
    });
    expect(entryOrThrow('acl4ssr-online-mini').meta.nativeTarget).toBeUndefined();

    // BackCN routes through relative provider paths: unknown rule source, relative rule formats.
    expect(entryOrThrow('acl4ssr-backcn').meta.sourceClass).toBe('unknown');
    expect(entryOrThrow('acl4ssr-backcn').meta.ruleFormats).toEqual(['relative']);

    expect(entryOrThrow('cocr-gfw').meta.sourceClass).toBe('geo');
    for (const id of ['cocr-lite', 'cocr-standard', 'cocr-full', 'cocr-fallback']) {
      expect(entryOrThrow(id).meta).toMatchObject({ assetKind: 'converter', sourceClass: 'mixed' });
    }

    expect(entryOrThrow('cocr-yaml').meta).toMatchObject({
      assetKind: 'profile',
      sourceClass: 'mixed',
      nativeTarget: 'mihomo',
      sourceFormat: 'mihomo-yaml',
    });
    for (const id of ['yyds-mini-cn', 'yyds-lite-cn', 'yyds-pro-cn']) {
      expect(entryOrThrow(id).meta).toMatchObject({
        assetKind: 'profile',
        sourceClass: 'remote',
        nativeTarget: 'mihomo',
      });
    }

    const example = entryOrThrow('mihomo-yamls-general-config');
    expect(example.meta).toMatchObject({
      assetKind: 'example',
      sourceClass: 'unknown',
      nativeTarget: 'mihomo',
      canBrowse: true,
      canPreview: false,
      canCreate: false,
    });
    expect(example.meta.sourceFormat).toBeUndefined();

    for (const id of LEGACY_IDS) {
      const entry = entryOrThrow(id);
      expect(entry.meta.variantId).toBe(entry.id);
      expect(entry.meta.familyId).toBe(entry.source);
    }
  });

  it('appends the native reference set as browse-only link entries', () => {
    expect(COMMUNITY_CATALOG_SOURCES).toContain('native-community');
    const nativeEntries = filterCommunityCatalog({ source: 'native-community' });
    expect(nativeEntries.map((entry) => entry.id)).toEqual(NATIVE_IDS);

    for (const entry of nativeEntries) {
      expect(entry.meta.canBrowse).toBe(true);
      expect(entry.meta.variantId).toBe(entry.id);
      expect(entry.meta.canPreview).toBe(entry.kind === 'import');
      if (entry.kind === 'link-only') {
        expect(entry.meta.canCreate).toBe(false);
        expect('rawUrl' in entry).toBe(false);
        expect('format' in entry).toBe(false);
      } else {
        expect(new URL(entry.rawUrl).pathname).toContain(entry.meta.reviewedRevision);
      }
    }
    expect(entryOrThrow('lane-quantumult-x').meta.canCreate).toBe(true);
    expect(entryOrThrow('river-surge-routing').meta.canCreate).toBe(false);

    // The default (unfiltered) catalog keeps every entry, so existing clients still see them.
    expect(filterCommunityCatalog({}).map((entry) => entry.id)).toEqual(COMMUNITY_CATALOG.map((entry) => entry.id));
  });

  it('filters by app via exact appIds first, then same-target entries only', () => {
    expect(filterCommunityCatalog({ app: 'surge' }).map((entry) => entry.id)).toEqual([
      'lane-surge',
      'river-surge-routing',
    ]);
    expect(filterCommunityCatalog({ app: 'egern' }).map((entry) => entry.id)).toEqual(['lane-egern']);
    expect(filterCommunityCatalog({ app: 'surfboard' }).map((entry) => entry.id)).toEqual(['kanwox-surfboard']);

    // No exact appIds on these, so they answer through the shared mihomo target.
    expect(filterCommunityCatalog({ app: 'flclash' }).map((entry) => entry.id)).toEqual([
      'cocr-yaml',
      'yyds-mini-cn',
      'yyds-lite-cn',
      'yyds-pro-cn',
      'mihomo-yamls-general-config',
      'lane-flclash',
      'daitcl-mihomo-geo',
    ]);
    // Scoped to the native set the exact app match still wins, but the app-less mihomo reference stays.
    expect(filterCommunityCatalog({ app: 'flclash', source: 'native-community' }).map((entry) => entry.id)).toEqual([
      'lane-flclash',
      'daitcl-mihomo-geo',
    ]);

    // Legacy converters carry no native target, so they never answer an app filter.
    expect(filterCommunityCatalog({ app: 'surge', assetKind: 'converter' })).toEqual([]);
    expect(filterCommunityCatalog({ app: 'flclash', assetKind: 'converter' })).toEqual([]);

    // Planned apps and rules-only apps without their own format match nothing.
    expect(filterCommunityCatalog({ app: 'hiddify' })).toEqual([]);
    expect(filterCommunityCatalog({ app: 'karing' })).toEqual([]);
    expect(filterCommunityCatalog({ app: 'clashmi' })).toEqual([]);
  });

  it('filters by native target, asset kind, source class, source format, and capability', () => {
    expect(filterCommunityCatalog({ target: 'mihomo' }).map((entry) => entry.id)).toEqual([
      'cocr-yaml',
      'yyds-mini-cn',
      'yyds-lite-cn',
      'yyds-pro-cn',
      'mihomo-yamls-general-config',
      'lane-clash-verge-rev',
      'lane-flclash',
      'daitcl-mihomo-geo',
    ]);

    expect(filterCommunityCatalog({ assetKind: 'converter' }).map((entry) => entry.id)).toEqual([
      'acl4ssr-online-mini',
      'acl4ssr-online',
      'acl4ssr-online-full',
      'acl4ssr-backcn',
      'cocr-gfw',
      'cocr-lite',
      'cocr-standard',
      'cocr-full',
      'cocr-fallback',
    ]);

    expect(filterCommunityCatalog({ sourceClass: 'geo' }).map((entry) => entry.id)).toEqual([
      'cocr-gfw',
      'daitcl-mihomo-geo',
    ]);
    expect(filterCommunityCatalog({ sourceClass: 'unknown' }).map((entry) => entry.id)).toEqual([
      'acl4ssr-backcn',
      'mihomo-yamls-general-config',
    ]);

    expect(filterCommunityCatalog({ format: 'acl4ssr-ini' })).toHaveLength(9);
    expect(filterCommunityCatalog({ format: 'surfboard-conf' }).map((entry) => entry.id)).toEqual(['kanwox-surfboard']);

    expect(filterCommunityCatalog({ capability: 'browse' })).toHaveLength(COMMUNITY_CATALOG.length);
    const importableIds = COMMUNITY_CATALOG.filter(isImportableCommunityEntry).map((entry) => entry.id);
    expect(filterCommunityCatalog({ capability: 'preview' }).map((entry) => entry.id)).toEqual(importableIds);
    expect(filterCommunityCatalog({ capability: 'create' }).map((entry) => entry.id)).toEqual(
      COMMUNITY_CATALOG.filter((entry) => entry.meta.canCreate).map((entry) => entry.id),
    );

    // The legacy contract still answers through its own format/kind fields.
    expect(filterCommunityCatalog({ kind: 'import' }).every(isImportableCommunityEntry)).toBe(true);
    expect(filterCommunityCatalog({ source: 'custom-openclash-rules' }).map((entry) => entry.format)).toEqual([
      'acl4ssr-ini',
      'acl4ssr-ini',
      'acl4ssr-ini',
      'acl4ssr-ini',
      'acl4ssr-ini',
      'mihomo-yaml',
    ]);

    // The new filters compose with the legacy ones.
    expect(filterCommunityCatalog({ kind: 'link-only', target: 'egern' }).map((entry) => entry.id)).toEqual([
      'lane-egern',
    ]);
    expect(filterCommunityCatalog({ kind: 'import', assetKind: 'profile', source: '666os-yyds' })).toHaveLength(3);
  });
});
