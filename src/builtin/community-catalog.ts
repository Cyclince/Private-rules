import { getApp, type AppId } from '../shared/apps';
import {
  COMMUNITY_NATIVE_TARGETS,
  type CommunityAssetKind,
  type CommunityCatalogMetadata,
  type CommunityNativeTarget,
  type CommunitySourceClass,
  type CommunitySourceFormat,
} from '../shared/community-template-catalog';
import type { ComplexityTier, TemplateGroupMode } from '../shared/schemas/template';
import { TEMPLATE_IMPORT_FORMATS } from '../shared/template-import-formats';
import { COMMUNITY_NATIVE_REFERENCES } from './community-native-references';

/** Supported upstream sources in the built-in community catalog (design §3). */
export const COMMUNITY_CATALOG_SOURCES = [
  'acl4ssr',
  'custom-openclash-rules',
  '666os-yyds',
  'mihomo-yamls',
  'native-community',
] as const;
export type CommunityCatalogSource = (typeof COMMUNITY_CATALOG_SOURCES)[number];

/** Usage kinds separating auto-importable raw files from browse-only references. */
export const COMMUNITY_CATALOG_KINDS = ['import', 'link-only'] as const;
export type CommunityCatalogKind = (typeof COMMUNITY_CATALOG_KINDS)[number];

/** Supported upstream configuration formats for importable community entries. */
export const COMMUNITY_CATALOG_IMPORT_FORMATS = TEMPLATE_IMPORT_FORMATS;
export type CommunityCatalogImportFormat = (typeof COMMUNITY_CATALOG_IMPORT_FORMATS)[number];

/** Localizable text map for short original catalog summaries. */
export type CommunityCatalogLocalizedText = Readonly<{
  'zh-CN': string;
  en: string;
}>;

/** Common metadata shared by both importable and link-only community catalog entries. */
export type CommunityCatalogEntryBase = Readonly<{
  id: string;
  name: string;
  source: CommunityCatalogSource;
  author: string;
  repositoryUrl: string;
  homepageUrl: string;
  spdx: string;
  attributionNote: string;
  summary: CommunityCatalogLocalizedText;
  /** Structured taxonomy used by the app/target/asset/capability filters (shared metadata contract). */
  meta: CommunityCatalogMetadata;
  tier?: ComplexityTier;
  groupMode?: TemplateGroupMode;
  order: number;
}>;

/** Importable entry backed by a verified HTTPS raw configuration file URL. */
export type CommunityCatalogImportEntry = CommunityCatalogEntryBase &
  Readonly<{
    kind: 'import';
    rawUrl: string;
    format: CommunityCatalogImportFormat;
  }>;

/** Browse-only entry with no raw import URL; must never be used as an auto-fetch source. */
export type CommunityCatalogLinkOnlyEntry = CommunityCatalogEntryBase &
  Readonly<{
    kind: 'link-only';
    browseUrl: string;
    rawUrl?: never;
    format?: never;
  }>;

/** Serializable discriminated union of community catalog entries (design §3). */
export type CommunityCatalogEntry = CommunityCatalogImportEntry | CommunityCatalogLinkOnlyEntry;

/** Capabilities a catalog entry may expose to the client (browse, then optional preview/create). */
export const COMMUNITY_CATALOG_CAPABILITIES = ['browse', 'preview', 'create'] as const;
export type CommunityCatalogCapability = (typeof COMMUNITY_CATALOG_CAPABILITIES)[number];

/** An entry as authored before metadata existed: identical data minus the required meta field. */
type WithoutMeta<T> = T extends unknown ? Omit<T, 'meta'> : never;
type LegacyCommunityCatalogEntry = WithoutMeta<CommunityCatalogEntry>;

/**
 * Filter accepted by the catalog endpoint. tier/source/kind keep the original behaviour; the
 * remaining fields read the shared meta taxonomy. The app filter matches exact appIds first and
 * only falls back to a same-target entry when the entry names no app at all, so legacy converters
 * (which carry no native target) never surface under an app filter.
 */
export type CommunityCatalogFilter = Readonly<{
  tier?: ComplexityTier;
  source?: CommunityCatalogSource;
  kind?: CommunityCatalogKind;
  app?: AppId;
  target?: CommunityNativeTarget;
  assetKind?: CommunityAssetKind;
  sourceClass?: CommunitySourceClass;
  format?: CommunitySourceFormat;
  capability?: CommunityCatalogCapability;
}>;

const ACL4SSR_REPO = 'https://github.com/ACL4SSR/ACL4SSR';
const ACL4SSR_RAW_BASE = 'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/config';
const ACL4SSR_BLOB_BASE = 'https://github.com/ACL4SSR/ACL4SSR/blob/master/Clash/config';
const ACL4SSR_ATTRIBUTION =
  'Indexed by remote metadata only under upstream CC-BY-SA-4.0; no upstream rule or config files are copied or bundled.';

const COCR_REPO = 'https://github.com/Aethersailor/Custom_OpenClash_Rules';
const COCR_RAW_BASE = 'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/cfg';
const COCR_BLOB_BASE = 'https://github.com/Aethersailor/Custom_OpenClash_Rules/blob/main/cfg';
const COCR_ATTRIBUTION =
  'Indexed by remote metadata only under upstream CC-BY-SA-4.0; no upstream rule or config files are copied or bundled.';

const YYDS_REPO = 'https://github.com/666OS/YYDS';
const YYDS_RAW_BASE = 'https://raw.githubusercontent.com/666OS/YYDS/main/mihomo/config/cn';
const YYDS_BLOB_BASE = 'https://github.com/666OS/YYDS/blob/main/mihomo/config/cn';
const YYDS_ATTRIBUTION =
  'Indexed by remote metadata only under upstream GPL-3.0; no upstream config files are copied or redistributed.';

const MIHOMO_YAMLS_REPO = 'https://github.com/HenryChiao/MIHOMO_YAMLS';
const MIHOMO_YAMLS_BROWSE = 'https://github.com/HenryChiao/MIHOMO_YAMLS/tree/main/THEYAMLS/General_Config';
const MIHOMO_YAMLS_ATTRIBUTION =
  'Link-only reference under upstream AGPL-3.0 without a raw import endpoint; upstream files are not copied or redistributed, and this catalog makes no compliance claim for derivative outputs.';

/**
 * The original curated entries, authored before meta existed: exactly 14 items, in the original
 * order, with their original ids, URLs, licenses, and format/kind values untouched. Their metadata
 * is derived below from a per-id classification table so no legacy datum is retyped.
 */
const LEGACY_COMMUNITY_CATALOG_ENTRIES: readonly LegacyCommunityCatalogEntry[] = [
  {
    id: 'acl4ssr-online-mini',
    kind: 'import',
    name: 'ACL4SSR Online Mini',
    source: 'acl4ssr',
    author: 'ACL4SSR',
    repositoryUrl: ACL4SSR_REPO,
    homepageUrl: `${ACL4SSR_BLOB_BASE}/ACL4SSR_Online_Mini.ini`,
    rawUrl: `${ACL4SSR_RAW_BASE}/ACL4SSR_Online_Mini.ini`,
    format: 'acl4ssr-ini',
    spdx: 'CC-BY-SA-4.0',
    attributionNote: ACL4SSR_ATTRIBUTION,
    summary: {
      'zh-CN': 'ACL4SSR 精简在线分流配置，保留基础国内外分流与常用策略组。',
      en: 'Compact ACL4SSR online profile with core domestic/international split and essential policy groups.',
    },
    tier: 'simple',
    groupMode: 'select',
    order: 10,
  },
  {
    id: 'acl4ssr-online',
    kind: 'import',
    name: 'ACL4SSR Online',
    source: 'acl4ssr',
    author: 'ACL4SSR',
    repositoryUrl: ACL4SSR_REPO,
    homepageUrl: `${ACL4SSR_BLOB_BASE}/ACL4SSR_Online.ini`,
    rawUrl: `${ACL4SSR_RAW_BASE}/ACL4SSR_Online.ini`,
    format: 'acl4ssr-ini',
    spdx: 'CC-BY-SA-4.0',
    attributionNote: ACL4SSR_ATTRIBUTION,
    summary: {
      'zh-CN': 'ACL4SSR 标准在线分流配置，覆盖常见流媒体、AI 与国际服务分组。',
      en: 'Standard ACL4SSR online profile covering common streaming, AI, and global service groups.',
    },
    tier: 'advanced',
    groupMode: 'select',
    order: 20,
  },
  {
    id: 'acl4ssr-online-full',
    kind: 'import',
    name: 'ACL4SSR Online Full',
    source: 'acl4ssr',
    author: 'ACL4SSR',
    repositoryUrl: ACL4SSR_REPO,
    homepageUrl: `${ACL4SSR_BLOB_BASE}/ACL4SSR_Online_Full.ini`,
    rawUrl: `${ACL4SSR_RAW_BASE}/ACL4SSR_Online_Full.ini`,
    format: 'acl4ssr-ini',
    spdx: 'CC-BY-SA-4.0',
    attributionNote: ACL4SSR_ATTRIBUTION,
    summary: {
      'zh-CN': 'ACL4SSR 全分组在线配置，按地区与细粒度应用拆分策略组。',
      en: 'Full ACL4SSR online profile with granular application and regional policy groups.',
    },
    tier: 'pro',
    groupMode: 'select',
    order: 30,
  },
  {
    id: 'acl4ssr-backcn',
    kind: 'import',
    name: 'ACL4SSR BackCN',
    source: 'acl4ssr',
    author: 'ACL4SSR',
    repositoryUrl: ACL4SSR_REPO,
    homepageUrl: `${ACL4SSR_BLOB_BASE}/ACL4SSR_BackCN.ini`,
    rawUrl: `${ACL4SSR_RAW_BASE}/ACL4SSR_BackCN.ini`,
    format: 'acl4ssr-ini',
    spdx: 'CC-BY-SA-4.0',
    attributionNote: ACL4SSR_ATTRIBUTION,
    summary: {
      'zh-CN': '面向海外回国的反向分流配置，将国内站点导向回国节点。',
      en: 'Reverse-routing ACL4SSR profile for overseas users returning to mainland China services.',
    },
    tier: 'advanced',
    groupMode: 'select',
    order: 40,
  },
  {
    id: 'cocr-gfw',
    kind: 'import',
    name: 'Custom Clash GFW',
    source: 'custom-openclash-rules',
    author: 'Aethersailor',
    repositoryUrl: COCR_REPO,
    homepageUrl: `${COCR_BLOB_BASE}/Custom_Clash_GFW.ini`,
    rawUrl: `${COCR_RAW_BASE}/Custom_Clash_GFW.ini`,
    format: 'acl4ssr-ini',
    spdx: 'CC-BY-SA-4.0',
    attributionNote: COCR_ATTRIBUTION,
    summary: {
      'zh-CN': 'Custom OpenClash Rules 轻量 GFW 名单版，仅对命中清单的流量代理。',
      en: 'Lightweight GFW-list profile from Custom OpenClash Rules that proxies matched traffic only.',
    },
    tier: 'simple',
    groupMode: 'select',
    order: 50,
  },
  {
    id: 'cocr-lite',
    kind: 'import',
    name: 'Custom Clash Lite',
    source: 'custom-openclash-rules',
    author: 'Aethersailor',
    repositoryUrl: COCR_REPO,
    homepageUrl: `${COCR_BLOB_BASE}/Custom_Clash_Lite.ini`,
    rawUrl: `${COCR_RAW_BASE}/Custom_Clash_Lite.ini`,
    format: 'acl4ssr-ini',
    spdx: 'CC-BY-SA-4.0',
    attributionNote: COCR_ATTRIBUTION,
    summary: {
      'zh-CN': 'Custom OpenClash Rules 精简版，保留核心应用分流与地区节点分组。',
      en: 'Lite profile from Custom OpenClash Rules with core app routing and regional node groups.',
    },
    tier: 'simple',
    groupMode: 'select',
    order: 60,
  },
  {
    id: 'cocr-standard',
    kind: 'import',
    name: 'Custom Clash Standard',
    source: 'custom-openclash-rules',
    author: 'Aethersailor',
    repositoryUrl: COCR_REPO,
    homepageUrl: `${COCR_BLOB_BASE}/Custom_Clash.ini`,
    rawUrl: `${COCR_RAW_BASE}/Custom_Clash.ini`,
    format: 'acl4ssr-ini',
    spdx: 'CC-BY-SA-4.0',
    attributionNote: COCR_ATTRIBUTION,
    summary: {
      'zh-CN': 'Custom OpenClash Rules 标准版，适合日常多地区节点与主流应用分流。',
      en: 'Standard Custom OpenClash Rules profile balanced for daily multi-region and app routing.',
    },
    tier: 'advanced',
    groupMode: 'select',
    order: 70,
  },
  {
    id: 'cocr-full',
    kind: 'import',
    name: 'Custom Clash Full',
    source: 'custom-openclash-rules',
    author: 'Aethersailor',
    repositoryUrl: COCR_REPO,
    homepageUrl: `${COCR_BLOB_BASE}/Custom_Clash_Full.ini`,
    rawUrl: `${COCR_RAW_BASE}/Custom_Clash_Full.ini`,
    format: 'acl4ssr-ini',
    spdx: 'CC-BY-SA-4.0',
    attributionNote: COCR_ATTRIBUTION,
    summary: {
      'zh-CN': 'Custom OpenClash Rules 完整版，提供细化服务分流与完整地区策略组。',
      en: 'Full Custom OpenClash Rules profile with fine-grained service groups and regional selectors.',
    },
    tier: 'pro',
    groupMode: 'select',
    order: 80,
  },
  {
    id: 'cocr-fallback',
    kind: 'import',
    name: 'Custom Clash Fallback',
    source: 'custom-openclash-rules',
    author: 'Aethersailor',
    repositoryUrl: COCR_REPO,
    homepageUrl: `${COCR_BLOB_BASE}/Custom_Clash_Fallback.ini`,
    rawUrl: `${COCR_RAW_BASE}/Custom_Clash_Fallback.ini`,
    format: 'acl4ssr-ini',
    spdx: 'CC-BY-SA-4.0',
    attributionNote: COCR_ATTRIBUTION,
    summary: {
      'zh-CN': 'Custom OpenClash Rules 故障转移版，优先按可用性顺序自动切换节点。',
      en: 'Fallback-oriented Custom OpenClash Rules profile prioritizing automatic failover ordering.',
    },
    tier: 'advanced',
    groupMode: 'fallback',
    order: 90,
  },
  {
    id: 'cocr-yaml',
    kind: 'import',
    name: 'Custom Clash Mihomo YAML',
    source: 'custom-openclash-rules',
    author: 'Aethersailor',
    repositoryUrl: COCR_REPO,
    homepageUrl: `${COCR_BLOB_BASE}/yaml/Custom_Clash.yaml`,
    rawUrl: `${COCR_RAW_BASE}/yaml/Custom_Clash.yaml`,
    format: 'mihomo-yaml',
    spdx: 'CC-BY-SA-4.0',
    attributionNote: COCR_ATTRIBUTION,
    summary: {
      'zh-CN': 'Custom OpenClash Rules 原生 Mihomo YAML 入口，直接提供完整 YAML 结构。',
      en: 'Native Mihomo YAML profile from Custom OpenClash Rules for direct YAML-based import.',
    },
    tier: 'advanced',
    groupMode: 'select',
    order: 100,
  },
  {
    id: 'yyds-mini-cn',
    kind: 'import',
    name: '666OS YYDS Mini CN',
    source: '666os-yyds',
    author: '666OS',
    repositoryUrl: YYDS_REPO,
    homepageUrl: `${YYDS_BLOB_BASE}/Mini_cn.yaml`,
    rawUrl: `${YYDS_RAW_BASE}/Mini_cn.yaml`,
    format: 'mihomo-yaml',
    spdx: 'GPL-3.0',
    attributionNote: YYDS_ATTRIBUTION,
    summary: {
      'zh-CN': '666OS YYDS 极简中文 Mihomo 配置，聚焦低复杂度日常代理与直连分流。',
      en: 'Minimal Chinese Mihomo configuration from 666OS YYDS focused on simple daily routing.',
    },
    tier: 'simple',
    groupMode: 'select',
    order: 110,
  },
  {
    id: 'yyds-lite-cn',
    kind: 'import',
    name: '666OS YYDS Lite CN',
    source: '666os-yyds',
    author: '666OS',
    repositoryUrl: YYDS_REPO,
    homepageUrl: `${YYDS_BLOB_BASE}/Lite_cn.yaml`,
    rawUrl: `${YYDS_RAW_BASE}/Lite_cn.yaml`,
    format: 'mihomo-yaml',
    spdx: 'GPL-3.0',
    attributionNote: YYDS_ATTRIBUTION,
    summary: {
      'zh-CN': '666OS YYDS 轻便中文 Mihomo 配置，补充常用流媒体与 AI 独立分组。',
      en: 'Lite Chinese Mihomo configuration from 666OS YYDS adding dedicated streaming and AI groups.',
    },
    tier: 'advanced',
    groupMode: 'select',
    order: 120,
  },
  {
    id: 'yyds-pro-cn',
    kind: 'import',
    name: '666OS YYDS Pro CN',
    source: '666os-yyds',
    author: '666OS',
    repositoryUrl: YYDS_REPO,
    homepageUrl: `${YYDS_BLOB_BASE}/Pro_cn.yaml`,
    rawUrl: `${YYDS_RAW_BASE}/Pro_cn.yaml`,
    format: 'mihomo-yaml',
    spdx: 'GPL-3.0',
    attributionNote: YYDS_ATTRIBUTION,
    summary: {
      'zh-CN': '666OS YYDS 专业中文 Mihomo 配置，提供完整细分规则集与多维策略组。',
      en: 'Pro Chinese Mihomo configuration from 666OS YYDS with comprehensive rule sets and groups.',
    },
    tier: 'pro',
    groupMode: 'select',
    order: 130,
  },
  {
    id: 'mihomo-yamls-general-config',
    kind: 'link-only',
    name: 'HenryChiao MIHOMO_YAMLS General_Config',
    source: 'mihomo-yamls',
    author: 'HenryChiao',
    repositoryUrl: MIHOMO_YAMLS_REPO,
    homepageUrl: MIHOMO_YAMLS_BROWSE,
    browseUrl: MIHOMO_YAMLS_BROWSE,
    spdx: 'AGPL-3.0',
    attributionNote: MIHOMO_YAMLS_ATTRIBUTION,
    summary: {
      'zh-CN': 'HenryChiao 维护的 Mihomo 通用配置目录索引，仅提供上游浏览链接供手动查阅。',
      en: 'Directory link to HenryChiao MIHOMO_YAMLS General_Config for manual browsing only.',
    },
    order: 140,
  },
];

/** Per-id taxonomy for the legacy entries: asset kind, rule-source class, and native target. */
type LegacyMetaClassification = Readonly<{
  assetKind: CommunityAssetKind;
  sourceClass: CommunitySourceClass;
  nativeTarget?: CommunityNativeTarget;
  ruleFormats?: CommunityCatalogMetadata['ruleFormats'];
}>;

const LEGACY_META_BY_ID: Readonly<Record<string, LegacyMetaClassification>> = {
  'acl4ssr-online-mini': { assetKind: 'converter', sourceClass: 'remote' },
  'acl4ssr-online': { assetKind: 'converter', sourceClass: 'remote' },
  'acl4ssr-online-full': { assetKind: 'converter', sourceClass: 'remote' },
  // BackCN routes through relative rule-provider paths, hence the relative rule format and an
  // unknown rule-source class.
  'acl4ssr-backcn': { assetKind: 'converter', sourceClass: 'unknown', ruleFormats: ['relative'] },
  'cocr-gfw': { assetKind: 'converter', sourceClass: 'geo' },
  'cocr-lite': { assetKind: 'converter', sourceClass: 'mixed' },
  'cocr-standard': { assetKind: 'converter', sourceClass: 'mixed' },
  'cocr-full': { assetKind: 'converter', sourceClass: 'mixed' },
  'cocr-fallback': { assetKind: 'converter', sourceClass: 'mixed' },
  'cocr-yaml': { assetKind: 'profile', sourceClass: 'mixed', nativeTarget: 'mihomo' },
  'yyds-mini-cn': { assetKind: 'profile', sourceClass: 'remote', nativeTarget: 'mihomo' },
  'yyds-lite-cn': { assetKind: 'profile', sourceClass: 'remote', nativeTarget: 'mihomo' },
  'yyds-pro-cn': { assetKind: 'profile', sourceClass: 'remote', nativeTarget: 'mihomo' },
  'mihomo-yamls-general-config': {
    assetKind: 'example',
    sourceClass: 'unknown',
    nativeTarget: 'mihomo',
  },
};

/**
 * Derives the required meta for a legacy entry: family is the upstream source, variant is the
 * stable catalog id, and the source format is the entry's own pre-existing format. Browse is
 * universal; preview/create stay limited to entries with a verified raw URL, so a link-only entry
 * can never be fetched (zero outbound).
 */
function withLegacyMeta(entry: LegacyCommunityCatalogEntry): CommunityCatalogEntry {
  const classification = LEGACY_META_BY_ID[entry.id];
  if (!classification) {
    throw new Error('community catalog entry ' + entry.id + ' has no metadata classification');
  }
  const base = {
    familyId: entry.source,
    variantId: entry.id,
    assetKind: classification.assetKind,
    sourceClass: classification.sourceClass,
    canBrowse: true,
    canPreview: entry.kind === 'import',
    canCreate: entry.kind === 'import',
    ...(classification.nativeTarget === undefined ? {} : { nativeTarget: classification.nativeTarget }),
    ...(classification.ruleFormats === undefined ? {} : { ruleFormats: classification.ruleFormats }),
  };
  if (entry.kind === 'import') {
    return { ...entry, meta: { ...base, sourceFormat: entry.format } };
  }
  return { ...entry, meta: base };
}

/**
 * Curated community catalog: the legacy entries above plus the parallel native-client reference set,
 * which is link-only by construction (browse only, never previewed or created).
 */
export const COMMUNITY_CATALOG: readonly CommunityCatalogEntry[] = [
  ...LEGACY_COMMUNITY_CATALOG_ENTRIES.map(withLegacyMeta),
  ...COMMUNITY_NATIVE_REFERENCES,
];

/** Type guard verifying an entry is an importable HTTPS raw-config entry. */
export function isImportableCommunityEntry(entry: CommunityCatalogEntry): entry is CommunityCatalogImportEntry {
  return (
    entry.kind === 'import' &&
    typeof entry.rawUrl === 'string' &&
    entry.rawUrl.startsWith('https://') &&
    COMMUNITY_CATALOG_IMPORT_FORMATS.includes(entry.format)
  );
}

/** Type guard verifying an entry is a browse-only reference without raw import metadata. */
export function isLinkOnlyCommunityEntry(entry: CommunityCatalogEntry): entry is CommunityCatalogLinkOnlyEntry {
  return entry.kind === 'link-only' && typeof entry.browseUrl === 'string' && !('rawUrl' in entry);
}

/** Returns a deterministically sorted copy of community catalog entries. */
export function sortCommunityCatalog(entries: readonly CommunityCatalogEntry[]): CommunityCatalogEntry[] {
  return [...entries].sort((a, b) => {
    if (a.order !== b.order) {
      return a.order - b.order;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

const NATIVE_TARGET_IDS: ReadonlySet<string> = new Set<string>(COMMUNITY_NATIVE_TARGETS);

/**
 * Resolves the native targets an app can consume: its own compiler target, plus its own id when
 * the app is itself a native target (Egern, Surfboard). Apps with neither (planned, or rules-only
 * apps without their own format) yield no target and therefore match nothing.
 */
function nativeTargetsForApp(appId: AppId): readonly CommunityNativeTarget[] {
  const app = getApp(appId);
  if (!app) {
    return [];
  }
  const targets = new Set<CommunityNativeTarget>();
  if (app.templateClientId !== null && NATIVE_TARGET_IDS.has(app.templateClientId)) {
    targets.add(app.templateClientId as CommunityNativeTarget);
  }
  if (NATIVE_TARGET_IDS.has(app.id)) {
    targets.add(app.id as CommunityNativeTarget);
  }
  return [...targets];
}

/** Exact appIds win; an app-less entry matches only when it targets one of the app's targets. */
function matchesAppFilter(
  meta: CommunityCatalogMetadata,
  appId: AppId,
  targets: readonly CommunityNativeTarget[],
): boolean {
  if (meta.appIds !== undefined && meta.appIds.length > 0) {
    return meta.appIds.includes(appId);
  }
  return meta.nativeTarget !== undefined && targets.includes(meta.nativeTarget);
}

function hasCapability(meta: CommunityCatalogMetadata, capability: CommunityCatalogCapability): boolean {
  switch (capability) {
    case 'browse':
      return meta.canBrowse;
    case 'preview':
      return meta.canPreview;
    case 'create':
      return meta.canCreate;
  }
}

/**
 * Filters community catalog entries by tier, source, usage kind, app, native target, asset kind,
 * rule-source class, source format, and capability in deterministic order.
 */
export function filterCommunityCatalog(
  filter: CommunityCatalogFilter = {},
  entries: readonly CommunityCatalogEntry[] = COMMUNITY_CATALOG,
): CommunityCatalogEntry[] {
  const appTargets = filter.app === undefined ? undefined : nativeTargetsForApp(filter.app);
  const matched = entries.filter((entry) => {
    if (filter.tier !== undefined && entry.tier !== filter.tier) {
      return false;
    }
    if (filter.source !== undefined && entry.source !== filter.source) {
      return false;
    }
    if (filter.kind !== undefined && entry.kind !== filter.kind) {
      return false;
    }
    const { meta } = entry;
    if (filter.target !== undefined && meta.nativeTarget !== filter.target) {
      return false;
    }
    if (filter.assetKind !== undefined && meta.assetKind !== filter.assetKind) {
      return false;
    }
    if (filter.sourceClass !== undefined && meta.sourceClass !== filter.sourceClass) {
      return false;
    }
    if (filter.format !== undefined && meta.sourceFormat !== filter.format) {
      return false;
    }
    if (filter.capability !== undefined && !hasCapability(meta, filter.capability)) {
      return false;
    }
    if (filter.app !== undefined) {
      if (appTargets === undefined || !matchesAppFilter(meta, filter.app, appTargets)) {
        return false;
      }
    }
    return true;
  });
  return sortCommunityCatalog(matched);
}

/** Looks up a single community catalog entry by its unique ID. */
export function getCommunityCatalogEntry(id: string): CommunityCatalogEntry | undefined {
  return COMMUNITY_CATALOG.find((entry) => entry.id === id);
}
