import type { ResolvedGeoSources } from '../../../builtin/geo-sources';
import type { OutputProfile, TemplateClientId } from '../../../shared/clients';
import type { CatalogEntry, RemoteRuleBehavior } from '../../../shared/schemas/card';
import type { RuleType } from '../../../shared/schemas/rule';
import type { TemplateBody } from '../../../shared/schemas/template';
import type { NodeParseReport, ParsedNode } from '../../nodes/parse';
import type { IconPackEntry } from '../icons';
import type { CardLookup } from '../model';
import type { EnhancementModule } from '../modules';
import type { RuleConversionEntry } from './rule-conversions';

export type CompatibilitySeverity = 'info' | 'warning' | 'error';

export type CompatibilityItemCode =
  | 'UNSUPPORTED_RULE_TYPE'
  | 'UNSUPPORTED_GROUP_TYPE'
  | 'UNSUPPORTED_LOGICAL_RULE'
  | 'UNSUPPORTED_REMOTE_FORMAT'
  | 'URL_PROFILE_INLINE_LIMIT'
  | 'UNSUPPORTED_PROVIDER_OPTION'
  | 'UNSUPPORTED_DNS_OPTION'
  | 'UNSUPPORTED_CLIENT_FEATURE'
  | 'NATIVE_CLIENT_SEMANTICS'
  | 'MRS_CLASSICAL_DOWNGRADED'
  | 'GEOSITE_CONVERTED_TO_SELF_HOSTED'
  | 'PARTIAL_GEOSITE_SUPPORT'
  | 'MODULE_SKIPPED'
  | 'MODULE_NOTE'
  | 'MINIMAL_OMITTED_SECTIONS'
  | 'UNBOUND_NODE_SLOT'
  | 'STALE_NODE_SNAPSHOT'
  | 'SKIPPED_UNSUPPORTED_NODES'
  | 'MISSING_RULESET_URL'
  | 'MISSING_RULESET_SOURCE'
  | 'RULESET_ACCESS_DENIED'
  | 'INLINE_PAYLOAD_UNAVAILABLE'
  | 'CATALOG_ENTRY_MISSING'
  | 'MISSING_CARD_REFERENCE'
  | 'MISSING_REGION_REFERENCE'
  | 'MISSING_POOL_REFERENCE'
  | 'MISSING_SLOT_REFERENCE'
  | 'EMPTY_POOL_FALLBACK_ALL'
  | 'GROUP_NAME_SANITIZED'
  | 'GROUP_FALLBACK_DIRECT'
  | 'PROXY_SERVER_NAMESERVER_INFERRED'
  | 'REGEX_DIALECT_WARNING'
  | 'REGEX_DEGRADED_TWO_STAGE'
  | 'REMOTE_INLINED_FOR_LOCAL_FIRST_CLIENT'
  | 'UNSUPPORTED_BINARY_RULESET'
  | 'HOSTED_TRANSLATION_UNAVAILABLE'
  | 'RULES_ONLY_SAFE_DEFAULT'
  | 'EXPERIMENTAL_FULL_CONFIG_UNVERIFIED'
  | 'INVALID_CLIENT_PATCH';

export type CompatibilityItem = {
  code: CompatibilityItemCode;
  severity: CompatibilitySeverity;
  message: string;
  location?: {
    cardId?: string;
    regionGroupId?: string;
    poolId?: string;
    slotId?: string;
    providerId?: string;
    moduleId?: string;
  };
};

export type CompatibilityReport = {
  client: TemplateClientId;
  output: OutputProfile;
  items: CompatibilityItem[];
  /**
   * Optional per-source rule conversion details for the template output page (A3).
   * Derived from this compiler's real plan + diagnostics; omitted sources are never invented.
   */
  ruleConversions?: RuleConversionEntry[];
  ruleOutputSummary?: {
    profile: 'native-geo' | 'url-rulesets';
    bytes: number;
    remoteReferences: number;
    expandedRules?: number;
  };
  stats: {
    proxyProviders: number;
    inlineProxies: number;
    proxyGroups: number;
    ruleProviders: number;
    rules: number;
    skippedRules: number;
    appliedModules: string[];
    skippedModules: string[];
  };
};

/** Raw inline proxy node object (e.g. from a parsed node snapshot). */
export type InlineProxyNode = Record<string, unknown> & {
  name: string;
  type: string;
  server?: string;
  port?: number;
};

/** Runtime binding supplied for a declared `NodeSlot` during compilation (design §11). */
export type CompiledNodeSlotBinding =
  | {
      kind: 'http';
      url: string;
      userAgent?: string;
      intervalSec?: number;
      proxy?: string;
      path?: string;
    }
  | {
      kind: 'file';
      path: string;
    }
  | {
      kind: 'inline';
      proxies: readonly InlineProxyNode[];
    }
  | {
      kind: 'snapshot';
      nodes: readonly ParsedNode[];
      report?: NodeParseReport;
      stale?: boolean;
      staleReason?: string;
      fetchedAt?: string;
      expiresAt?: string;
    };

export type RulesetSourceRuleEntry = {
  type: RuleType;
  value: string;
  options?: {
    noResolve?: boolean;
  };
};

export type CompileTemplateInput = {
  includeManualRuleReferences?: boolean;
  /** Resolved or raw template body. */
  body: TemplateBody;
  /** App card lookup table (builtin + user cards). */
  cards: CardLookup;
  /** Optional template display name written to config header comment. */
  templateName?: string;
  /** Optional deterministic timestamp written to `# UPDATED:` header (pure; never calls Date.now()). */
  generatedAt?: string;
  /** Override `body.output` (`full` | `minimal`, design §10.13). */
  output?: OutputProfile;
  /** Optional catalog index for resolving `catalog` matchers. */
  catalogIndex?: ReadonlyMap<string, CatalogEntry> | readonly CatalogEntry[];
  /** Optional per-ruleset behavior breakdown (`domain` / `classical` / `ipcidr` counts). */
  rulesetBehaviors?: ReadonlyMap<string, Partial<Record<RemoteRuleBehavior, number>>>;
  /** Optional local DB ruleset rules keyed by ruleset ID/slug (used for priority inlining). */
  rulesetRules?: ReadonlyMap<string, readonly RulesetSourceRuleEntry[]>;
  /** Optional cached GeoSite rules keyed by lowercase GeoSite name (used for priority inlining). */
  geositeRules?: ReadonlyMap<string, readonly RulesetSourceRuleEntry[]>;
  /** Optional cached remote/catalog source rules keyed by normalized source URL (used for priority inlining). */
  remoteRules?: ReadonlyMap<string, readonly RulesetSourceRuleEntry[]>;
  /** Optional map of ruleset ID -> slug used when emitting self-hosted ruleset URLs. */
  rulesetSlugs?: ReadonlyMap<string, string>;
  /** Optional set of referenced ruleset IDs missing or disabled in storage. */
  missingRulesetIds?: ReadonlySet<string>;
  /** Optional set of referenced ruleset IDs denied by publication access policy. */
  deniedRulesetIds?: ReadonlySet<string>;
  /** Optional set of referenced GeoSite names whose cached source is denied by publication access policy. */
  deniedGeositeNames?: ReadonlySet<string>;
  /**
   * Optional set of referenced GeoSite names whose local body is *authoritatively* empty: the local
   * ruleset / source is disabled, every rule of it was disabled by the user, or the local sync
   * produced a zero-rule body. Compilers must not emit any remote reference (nor an inline
   * placeholder pointing at the upstream body) for these names — the client would otherwise
   * re-introduce rules the local library deliberately dropped (C2b4a-E).
   */
  authoritativeEmptyGeositeNames?: ReadonlySet<string>;
  /** Optional set of referenced remote/catalog URLs whose cached source is denied by publication access policy. */
  deniedRemoteUrls?: ReadonlySet<string>;
  /** Optional inline rule payloads keyed by planned provider ID (e.g. for `type: inline` rule-providers). */
  inlineRulePayloads?: ReadonlyMap<string, readonly string[]> | Readonly<Record<string, readonly string[]>>;
  /** Optional base URL for self-hosted rulesets / converted GeoSite endpoints. */
  baseUrl?: string;
  /** Publication access mode used to choose public vs token hosted translation URLs. */
  access?: 'public' | 'token';
  /** Publication subscriber token used only for token-hosted translation URLs. */
  token?: string;
  /** Optional node slot bindings keyed by `slot.id`. */
  slotBindings?: ReadonlyMap<string, CompiledNodeSlotBinding> | Readonly<Record<string, CompiledNodeSlotBinding>>;
  /** Optional external icon pack entries for resolving `icon` URLs on proxy groups. */
  iconPack?: readonly IconPackEntry[];
  /** Optional GitHub mirror base URL from settings for rewriting upstream `.mrs` & icon URLs. */
  githubMirrorUrl?: string;
  /** Optional resolved geo data sources (settings r3 §5.5.2); defaults to the built-in MetaCubeX preset. */
  geoSources?: ResolvedGeoSources;
  /** Whether to apply enabled enhancement modules during compilation (defaults to `true`). */
  applyModules?: boolean;
  /** Optional custom enhancement module registry. */
  moduleRegistry?: readonly EnhancementModule[];
  /**
   * Experimental full-config toggle for clients whose full profile may overwrite
   * existing user node subscriptions (Loon / Quantumult X, design §20).
   * Defaults to `false` (rules-only safe resource mode).
   */
  experimentalFullConfig?: boolean;
};

export type ManualRuleReference = { url: string; policy: string; updateIntervalSec: number };

export type CompiledConfigResult = {
  manualRuleReferences?: ManualRuleReference[];
  client: TemplateClientId;
  output: OutputProfile;
  /** MIME content type for HTTP subscription delivery. */
  contentType: string;
  /** Suggested file extension (e.g. `.yaml`). */
  extension: string;
  /** Serialized target configuration text. */
  content: string;
  /** Structured compatibility report generated during compilation. */
  report: CompatibilityReport;
};
