import type { RuleOptions, RuleType } from '../shared/schemas/rule';

export const UPSTREAM_RULE_PREVIEW_LIMIT = 1000;

export type RuleOptimizationMode = 'none' | 'conservative' | 'aggressive';

export type DomainRuleType = RuleType;

export type DomainRule = {
  id: string;
  categoryId?: string;
  value: string;
  type: DomainRuleType;
  displayType?: string;
  options?: RuleOptions;
  enabled: boolean;
  note?: string;
  sortOrder?: number;
  createdAt: string;
  updatedAt: string;
  sourceId?: string;
  sourceName?: string;
  sourceType?: 'url' | 'geosite' | 'geoip';
  sourceEnabled?: boolean;
};

export type RuleConflictReasonCode =
  'duplicate' | 'keyword_overlap' | 'domain_overlap' | 'network_overlap' | 'src_port_overlap' | 'dst_port_overlap';

export type RuleConflict = {
  id: string;
  categoryId: string;
  categoryName: string;
  value: string;
  type: DomainRuleType;
  kind: 'duplicate' | 'conflict';
  reason: string;
  reasonCode?: RuleConflictReasonCode;
};

export type ManualRuleOptimizationRemoval = {
  rule: DomainRule;
  keptRule: DomainRule;
  categoryName: string;
  reason: string;
};

export type ManualRuleOptimizationPreview = {
  scanned: number;
  remaining: number;
  affectedCategories: number;
  removals: ManualRuleOptimizationRemoval[];
};

export type RuleSource = {
  id: string;
  categoryId: string;
  name: string;
  url: string;
  enabled: boolean;
  lastSyncedAt?: string;
  /** Last successful sync; failures only advance lastSyncedAt (attempt time). */
  lastSuccessAt?: string;
  lastStatus?: 'success' | 'error' | 'pending';
  lastCount?: number;
  lastOriginalCount?: number;
  lastError?: string;
  syncIntervalMinutes: number;
  userAgent?: string;
  sourceType?: 'url' | 'geosite' | 'geoip';
  geositeName?: string;
  geoipName?: string;
  ruleOptimization?: RuleOptimizationMode;
  coverageDedup?: boolean;
};

export type GeoSourceSuggestion = {
  name: string;
  sourceType: 'geosite' | 'geoip';
  recommended: boolean;
  description: string;
};

export type RuleCategory = {
  id: string;
  name: string;
  slug: string;
  icon?: string;
  description?: string;
  note?: string;
  enabled?: boolean;
  sortOrder?: number;
  rules: DomainRule[];
  createdAt?: string;
  updatedAt: string;
  publicLinksEnabled?: boolean;
  tokenLinksEnabled?: boolean;
  sources?: RuleSource[];
  lastSyncedAt?: string;
  syncIntervalMinutes?: number;
  ruleCount?: number;
  enabledRuleCount?: number;
  manualRuleCount?: number;
  urlRuleCount?: number;
  geoRuleCount?: number;
  /** Overview grouping: domain-like, IP-like and everything else (design r3 §2). */
  domainRuleCount?: number;
  ipRuleCount?: number;
  otherRuleCount?: number;
};

export type RuleSettings = {
  baseUrl: string;
  policyName: string;
  githubMirrorUrl: string;
  publicLinksEnabled: boolean;
  tokenLinksEnabled: boolean;
  customIconPackUrls: string[];
  customIconPackNames: Record<string, string>;
  /** Pack keys (`qure`, `lige`, custom URLs) in priority order; unknown keys are ignored. */
  iconPackPriority: string[];
  /** Pack keys the user turned off; disabled packs never contribute icons. */
  iconPackDisabled: string[];
  /** Keyword matching across all enabled packs (beta.3 N3b); on by default, only an explicit `false` disables it. */
  iconPackIndexMatching: boolean;
  iconPackAutoUpdate: boolean;
  iconPackUpdateIntervalHours: number;
  iconPackLastUpdatedAt?: string;
  /** Geo data source preset (`metacubex` default, `loyalsoldier`, `custom`), design r3 §5.5.2. */
  geoDataSource: string;
  /** Per-item URL overrides; empty means "use the preset". */
  geoGeositeUrl: string;
  geoGeoipUrl: string;
  geoMmdbUrl: string;
  geoAsnUrl: string;
  geoMihomoMrsBase: string;
  geoSingboxSrsBase: string;
  /** mihomo `geo-auto-update`; `false` keeps the client default (nothing is written). */
  geoAutoUpdate: boolean;
  /** mihomo `geo-update-interval` in hours; only written together with `geoAutoUpdate` when non-default. */
  geoUpdateIntervalHours: number;
  /**
   * Display-density preference from the first-run choice (B4-W8). `beginner` keeps advanced
   * fields collapsed, `expert` expands them. Absent means "never chosen"; existing users with
   * templates are treated as `beginner` without being asked again.
   */
  experienceMode?: 'beginner' | 'expert';
};

export type RulesData = {
  version: 1;
  settings: RuleSettings;
  meta?: {
    d1Ready: boolean;
    adminPasswordConfigured: boolean;
    ruleTokenConfigured: boolean;
    sessionSecretConfigured: boolean;
    apiKeyConfigured: boolean;
  };
  categories: RuleCategory[];
  updatedAt: string;
  lastSyncedAt?: string;
};

export type BackupRuleSource = Partial<RuleSource> & Pick<RuleSource, 'sourceType'>;
export type BackupRuleCategory = Omit<RuleCategory, 'sources'> & { sources?: BackupRuleSource[] };
export type RulesBackupData = Omit<RulesData, 'categories' | 'meta' | 'lastSyncedAt'> & {
  categories: BackupRuleCategory[];
};

export type ClientId =
  | 'general'
  | 'clash'
  | 'mihomo'
  | 'openclash'
  | 'clash-verge'
  | 'stash'
  | 'loon'
  | 'shadowrocket'
  | 'quantumult-x'
  | 'surge'
  | 'surge-mac'
  | 'egern'
  | 'surfboard'
  | 'sing-box'
  | 'v2ray'
  | 'url'
  | 'json'
  | 'yaml-classical'
  | 'yaml-domain'
  | 'yaml-ipcidr';

export type ClientLink = {
  id: ClientId;
  name: string;
  icon: string;
  description: string;
  fileName: string;
  publicUrl: string;
  tokenUrl: string;
  recommendedUrl: string;
  supported: boolean;
};

export type ImportPreview = {
  rules: DomainRule[];
  duplicateValues: string[];
  invalidValues: string[];
  comments: string[];
  conflicts?: Array<{ rule: DomainRule; matches: RuleConflict[] }>;
};
