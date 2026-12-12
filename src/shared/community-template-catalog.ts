import type { AppId } from './apps';
import type { TemplateClientId } from './clients';

export const COMMUNITY_ASSET_KINDS = ['profile', 'converter', 'ruleset', 'override', 'module', 'example'] as const;
export type CommunityAssetKind = (typeof COMMUNITY_ASSET_KINDS)[number];

export const COMMUNITY_SOURCE_CLASSES = ['geo', 'remote', 'mixed', 'local', 'unknown'] as const;
export type CommunitySourceClass = (typeof COMMUNITY_SOURCE_CLASSES)[number];

export const COMMUNITY_NATIVE_TARGETS = [
  'mihomo',
  'stash',
  'surge',
  'sing-box',
  'loon',
  'quantumult-x',
  'shadowrocket',
  'egern',
  'surfboard',
] as const satisfies readonly (TemplateClientId | 'egern' | 'surfboard')[];
export type CommunityNativeTarget = (typeof COMMUNITY_NATIVE_TARGETS)[number];

export const COMMUNITY_SOURCE_FORMATS = [
  'acl4ssr-ini',
  'mihomo-yaml',
  'stash-yaml',
  'surge-conf',
  'sing-box-json',
  'loon-conf',
  'quantumult-x-conf',
  'shadowrocket-conf',
  'egern-yaml',
  'surfboard-conf',
] as const;
export type CommunitySourceFormat = (typeof COMMUNITY_SOURCE_FORMATS)[number];

export type CommunityCatalogMetadata = Readonly<{
  familyId: string;
  variantId: string;
  assetKind: CommunityAssetKind;
  sourceClass: CommunitySourceClass;
  nativeTarget?: CommunityNativeTarget;
  appIds?: readonly AppId[];
  sourceFormat?: CommunitySourceFormat;
  versionRange?: string;
  ruleFormats?: readonly ('GEOSITE' | 'GEOIP' | 'text' | 'yaml' | 'mrs' | 'srs' | 'relative')[];
  reviewedRevision?: string;
  reviewedAt?: string;
  contentHash?: string;
  thirdPartyNotes?: string;
  canBrowse: boolean;
  canPreview: boolean;
  canCreate: boolean;
}>;
