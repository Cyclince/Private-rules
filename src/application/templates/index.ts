import { selectGeositeInlineNames } from '../remote-rulesets/remote-inline';
import { selectTemplateRuleOutput } from '../../domain/templates/rule-output';
import { resolveGeoSources, usesLegacyBeta3Cards, type StarterTemplateTier } from '../../builtin';
import { getCommunityCatalogEntry } from '../../builtin/community-catalog';
import { importNativeRouting } from '../../domain/templates/importers/native-routing';
import { importNativeMihomo } from '../../domain/templates/importers/native-mihomo';
import { classifyTemplateRuleSources } from '../../domain/templates/source-class';
import { isNativeIniImportFormat } from '../../shared/template-import-formats';
import type { CommunitySourceClass } from '../../shared/community-template-catalog';
import {
  loadEffectiveBuiltinModules,
  loadEffectiveBuiltinTemplates,
  resolveEffectiveStarterTemplate,
} from '../builtin-edits';
import {
  createRepositories,
  TEMPLATE_VERSION_RETENTION,
  type RuleSetRow,
  type TemplateVersionRecord,
  type TemplateVersionSummary,
} from '../../data/repositories';
import { summarizeRulesetBehaviors } from '../../domain/formatters';
import { id, slugify } from '../../domain/rules/slug';
import { diffSnapshotObjects, summarizeChangedFields } from '../../domain/snapshots';
import {
  FALLBACK_GROUP_MODE_NOTICE,
  alignImportedCardIdentities,
  applyEnhancementModules,
  applyOverlay,
  buildDefaultIconPack,
  buildIconPackEntries,
  buildImportOrigin,
  compileTemplate,
  computeImportSourceKey,
  importMihomoYaml,
  importSubconverterIni,
  lintTemplate,
  probeTemplate,
  rebaseOverlay,
  parseIconPackPayload,
  resolveIconPackOrder,
  resolveOverlayConflicts,
  resolveTemplateCards,
  resolveTemplateSourceKey,
  stampCardSourceIdentity,
  validateModuleCombination,
  type CardIdentityConflict,
  type CompiledConfigResult,
  type ConflictResolution,
  type EnhancementModule,
  type IconPackEntry,
  type ImportedTemplateResult,
  type ImportSourceFormat,
  type LintReport,
  type LintTemplateInput,
  type OverlayConflict,
  type ProbeRequestMeta,
  type ProbeResult,
  type ProbeRuleEntry,
  type RebaseDiff,
} from '../../domain/templates';
import { emitsRulesForCardInTemplate } from '../../domain/templates/compilers/card-policy';
import { reconcileRuleConversions } from '../../domain/templates/compilers/rule-conversions';
import { migrateTemplateBody, prepareTemplateBodyForStorage } from '../../domain/templates/pools';
import { safeFetchText } from '../../infrastructure/http/fetch';
import { rewriteGithubUrl } from '../../lib/github-mirror';
import {
  SUPPORTED_TEMPLATE_CLIENTS,
  TEMPLATE_CLIENTS,
  type OutputProfile,
  type TemplateClientId,
} from '../../shared/clients';
import { AppError } from '../../shared/errors';
import type { AppCard, CatalogEntry, RemoteRuleBehavior } from '../../shared/schemas/card';
import type {
  TemplateBaseKind,
  TemplateBody,
  TemplateGroupMode,
  TemplateOverlay,
  TemplateRecord,
} from '../../shared/schemas/template';
import type { Env } from '../../types';
import type { DomainRule, RuleSource } from '../../types/domain-rules';
import { loadCardLookup } from '../cards';
import { loadCatalogIndexMap } from '../catalog';
import { prepareTemplatePoolsForSave } from '../pools';
import {
  loadMissingGeositeInlineRules,
  mergeGeositeInlineReportItems,
  mergeRemoteInlineReportItems,
  needsInlineGeositeBody,
  prepareRemoteInlineRules,
  type GeositeInlineDiagnostic,
} from '../remote-rulesets';
import {
  isRulesetAuthorizedForAccess,
  loadAuthorizedRulesetRules,
  now,
  type AuthorizedRulesetLoadResult,
  type RulesetContentAccess,
} from '../rulesets';
import { recordSnapshot } from '../snapshots';
import { serializeSnapshotBody, serializeSnapshotSummary } from '../snapshots/record';
import {
  assertTemplateExpectedUpdatedAt,
  nextMonotonicTimestamp,
  persistTemplateStateWithAtomicSnapshot,
} from './save';

export const SUPPORTED_COMPILER_CLIENTS = new Set<TemplateClientId>(SUPPORTED_TEMPLATE_CLIENTS);

export type ListTemplatesOptions = {
  query?: string;
  cursor?: string;
  limit?: number;
  includeSourceClasses?: boolean;
};

export type ListTemplatesResult = {
  templates: TemplateRecord[];
  sourceClasses?: Record<string, { current: CommunitySourceClass; imported?: CommunitySourceClass }>;
  starters: readonly TemplateRecord[];
  total: number;
  nextCursor: string | null;
  hasMore: boolean;
};

export type CreateTemplateInput = {
  name?: string;
  slug?: string;
  description?: string;
  starterTier?: StarterTemplateTier;
  groupMode?: TemplateGroupMode;
  output?: OutputProfile;
  baseKind?: TemplateBaseKind;
  baseSourceUrl?: string;
  baseBody?: TemplateBody;
  overlay?: TemplateOverlay;
  note?: string;
};

export type UpdateTemplateInput = {
  name?: string;
  slug?: string;
  description?: string;
  baseKind?: TemplateBaseKind;
  baseSourceUrl?: string | null;
  baseBody?: TemplateBody;
  overlay?: TemplateOverlay;
  note?: string;
  expectedUpdatedAt?: string;
};

export type ImportTemplateInput = {
  format: ImportSourceFormat;
  content?: string;
  sourceUrl?: string;
  name?: string;
  slug?: string;
  description?: string;
  save?: boolean;
  expectedContentHash?: string;
  routingOnly?: boolean;
  note?: string;
};

export type RebaseTemplateInput = {
  baseBody?: TemplateBody;
  format?: ImportSourceFormat;
  content?: string;
  sourceUrl?: string;
  resolutions?: ConflictResolution[];
  apply?: boolean;
  note?: string;
  expectedUpdatedAt?: string;
  expectedContentHash?: string;
};

export type TemplateRulesetRuntimeContext = {
  rulesetRules: Map<string, ProbeRuleEntry[]>;
  rulesetBehaviors: Map<string, Partial<Record<RemoteRuleBehavior, number>>>;
  rulesetUpdatedAt: Map<string, string>;
  rulesetSlugs: Map<string, string>;
  missingRulesetIds: Set<string>;
  deniedRulesetIds: Set<string>;
  geositeRules: Map<string, ProbeRuleEntry[]>;
  remoteRules: Map<string, ProbeRuleEntry[]>;
  deniedGeositeNames: Set<string>;
  deniedRemoteUrls: Set<string>;
  /** Every GeoSite name the resolved body references, lowercased and sorted. */
  referencedGeositeNames?: string[];
  /** Referenced names that have a local source record but no usable local rules. */
  localEmptyGeositeNames?: Set<string>;
  /**
   * Referenced names whose local body is *authoritatively* empty: the local ruleset or GeoSite
   * source is disabled, the user disabled every rule of it, or a finished local sync already
   * produced a zero-rule body. These names are terminal for the inline prep — the public upstream
   * body must never resurrect rules the local library deliberately dropped (C2b4a-E).
   */
  localAuthoritativeEmptyGeositeNames?: Set<string>;
};

export function buildRulesetCompileInputs(ctx: TemplateRulesetRuntimeContext) {
  return {
    rulesetBehaviors: ctx.rulesetBehaviors,
    rulesetRules: ctx.rulesetRules,
    geositeRules: ctx.geositeRules,
    remoteRules: ctx.remoteRules,
    rulesetSlugs: ctx.rulesetSlugs,
    missingRulesetIds: ctx.missingRulesetIds,
    deniedRulesetIds: ctx.deniedRulesetIds,
    deniedGeositeNames: ctx.deniedGeositeNames,
    deniedRemoteUrls: ctx.deniedRemoteUrls,
    authoritativeEmptyGeositeNames: ctx.localAuthoritativeEmptyGeositeNames,
  };
}

/**
 * Resolves the effective `TemplateBody` across preview, lint, probe, and delivery
 * without mutating `cardLibrary` so implicit, explicit `'legacy'`, and explicit `'v2'`
 * contexts evaluate identically everywhere.
 */
function resolveEffectiveTemplateBody(
  template: TemplateRecord,
  resolvedBody: TemplateBody,
  options?: { body?: TemplateBody; overlay?: TemplateOverlay },
): TemplateBody {
  if (options?.body) {
    return options.overlay ? applyOverlay(options.body, options.overlay).resolved : options.body;
  }
  if (options?.overlay) {
    return applyOverlay(template.baseBody, options.overlay).resolved;
  }
  return resolvedBody;
}

const DEFAULT_BLANK_BODY: TemplateBody = {
  slots: [{ id: 'slot-main', name: '主力订阅', excludeInfo: true, udp: true }],
  pools: [],
  complexity: 'advanced',
  cardLibrary: 'v2',
  emojiPrefix: false,
  cards: [],
  groupMode: 'select',
  final: { kind: 'builtin', id: 'DIRECT' },
  output: 'full',
  dns: { mode: 'fake-ip' },
  modules: [{ id: 'ip-no-resolve', enabled: true }],
};

function decodeOffsetCursor(raw?: string): number {
  if (!raw) return 0;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new AppError('VALIDATION_FAILED', '分页游标无效。');
  }
  return parsed;
}

async function resolveUniqueTemplateSlug(
  env: Env,
  preferred: string,
  explicit: boolean,
  excludeTemplateId?: string,
): Promise<string> {
  const base = slugify(preferred).toLowerCase();
  const existing = await createRepositories(env.DB).templates.findBySlug(base);
  if (!existing || existing.id === excludeTemplateId) return base;
  if (explicit) {
    throw new AppError('CONFLICT', `模板标识 ${base} 已存在。`);
  }
  const all = await createRepositories(env.DB).templates.listAll();
  const taken = new Set(all.filter((item) => item.id !== excludeTemplateId).map((item) => item.slug.toLowerCase()));
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

function assertValidModuleCombination(body: TemplateBody, moduleRegistry?: readonly EnhancementModule[]): void {
  const validation = validateModuleCombination(body.modules, moduleRegistry);
  if (!validation.ok) {
    const summary = validation.errors.map((err) => err.message).join('；');
    throw new AppError('VALIDATION_FAILED', summary || '增强模块配置存在冲突。', {
      moduleErrors: validation.errors,
    });
  }
}

export type ReferencedTemplateSources = {
  rulesetIds: string[];
  geositeNames: string[];
  remoteUrls: string[];
};

function toCatalogEntryMap(
  catalog?: ReadonlyMap<string, CatalogEntry> | readonly CatalogEntry[],
): Map<string, CatalogEntry> {
  if (!catalog) return new Map();
  if ('entries' in catalog && 'get' in catalog) return new Map(catalog);
  return new Map(catalog.map((entry) => [entry.id, entry]));
}

/**
 * Collects every `ruleset` ID, GeoSite name, and remote URL referenced by enabled cards of `body`
 * (including cards synthesized by enabled enhancement modules).
 */
export function collectReferencedSources(
  body: TemplateBody,
  cards: Map<string, AppCard>,
  catalogIndex?: ReadonlyMap<string, CatalogEntry> | readonly CatalogEntry[],
  options?: {
    client?: TemplateClientId;
    moduleRegistry?: readonly EnhancementModule[];
  },
): ReferencedTemplateSources {
  const baseResolved = resolveTemplateCards(body, cards);
  const resolved =
    body.modules && body.modules.some((mod) => mod.enabled)
      ? applyEnhancementModules(baseResolved, {
          client: options?.client ?? 'loon',
          registry: options?.moduleRegistry,
        }).template
      : baseResolved;
  const catalogMap = toCatalogEntryMap(catalogIndex);
  const rulesetIds = new Set<string>();
  const geositeNames = new Set<string>();
  const remoteUrls = new Set<string>();
  const resolvedCards = resolved.cards;
  for (const card of resolvedCards) {
    // `hidden` alone must not drop a reference: `ruleOnly` segment cards are hidden by design and
    // may be the only reference to a ruleset / GeoSite / remote URL. The fragment's target main
    // card must still exist and be enabled, otherwise the compilers emit none of those rules.
    if (!emitsRulesForCardInTemplate(card, resolvedCards)) continue;
    for (const matcher of card.effective.matchers) {
      if (matcher.kind === 'ruleset') {
        rulesetIds.add(matcher.ruleSetId);
      } else if (matcher.kind === 'geosite') {
        const name = matcher.name.trim().toLowerCase();
        if (name) geositeNames.add(name);
      } else if (matcher.kind === 'remote') {
        const url = matcher.url.trim();
        if (url) remoteUrls.add(url);
      } else if (matcher.kind === 'catalog') {
        const entry = catalogMap.get(matcher.entryId);
        if (!entry) continue;
        if (entry.geosite) {
          geositeNames.add(entry.geosite.trim().toLowerCase());
        } else if (!entry.geoip && entry.sourceUrl.trim()) {
          remoteUrls.add(entry.sourceUrl.trim());
        }
      }
    }
  }
  return {
    rulesetIds: [...rulesetIds].sort(),
    geositeNames: [...geositeNames].sort(),
    remoteUrls: [...remoteUrls].sort(),
  };
}

/**
 * Collects every `ruleset` ID referenced by the enabled cards of `body`.
 */
export function collectReferencedRulesetIds(body: TemplateBody, cards: Map<string, AppCard>): string[] {
  return collectReferencedSources(body, cards).rulesetIds;
}

function toProbeRuleEntries(activeRules: readonly DomainRule[]): ProbeRuleEntry[] {
  return activeRules.map((rule) => ({
    type: rule.type,
    value: rule.value,
    ...(rule.options ? { options: rule.options } : {}),
  }));
}

/**
 * Matches a synced remote URL source against a template matcher/catalog URL,
 * treating the raw URL and its GitHub mirror alias as equivalent when mirroring is active.
 */
export function doesRemoteSourceMatchUrl(
  source: { sourceType?: string; url: string },
  remoteUrl: string,
  githubMirrorUrl: string,
): boolean {
  if (source.sourceType !== 'url') return false;
  const normalizedTarget = remoteUrl.trim();
  const mirroredTarget = githubMirrorUrl ? rewriteGithubUrl(normalizedTarget, githubMirrorUrl) : normalizedTarget;
  const sourceUrl = source.url.trim();
  if (sourceUrl === normalizedTarget || sourceUrl === mirroredTarget) return true;
  if (!githubMirrorUrl) return false;
  const mirroredSource = rewriteGithubUrl(sourceUrl, githubMirrorUrl);
  return mirroredSource === normalizedTarget || mirroredSource === mirroredTarget;
}

/**
 * Loads authorized rules, behavior breakdowns, slugs, and cached GeoSite/remote rules
 * ONLY for sources referenced by `body` (no external network requests).
 */
export async function loadTemplateRulesetContext(
  env: Env,
  body: TemplateBody,
  cards: Map<string, AppCard>,
  options?: {
    access?: RulesetContentAccess;
    catalogIndex?: ReadonlyMap<string, CatalogEntry> | readonly CatalogEntry[];
    client?: TemplateClientId;
    moduleRegistry?: readonly EnhancementModule[];
  },
): Promise<TemplateRulesetRuntimeContext> {
  const access: RulesetContentAccess = options?.access ?? 'admin';
  const repos = createRepositories(env.DB);
  const catalogIndex = options?.catalogIndex ?? (await loadCatalogIndexMap(env));
  const refs = collectReferencedSources(body, cards, catalogIndex, {
    client: options?.client,
    moduleRegistry: options?.moduleRegistry,
  });

  const rulesetRules = new Map<string, ProbeRuleEntry[]>();
  const rulesetBehaviors = new Map<string, Partial<Record<RemoteRuleBehavior, number>>>();
  const rulesetUpdatedAt = new Map<string, string>();
  const rulesetSlugs = new Map<string, string>();
  const missingRulesetIds = new Set<string>();
  const deniedRulesetIds = new Set<string>();
  const geositeRules = new Map<string, ProbeRuleEntry[]>();
  const remoteRules = new Map<string, ProbeRuleEntry[]>();
  const deniedGeositeNames = new Set<string>();
  const deniedRemoteUrls = new Set<string>();
  const localEmptyGeositeNames = new Set<string>();
  const localAuthoritativeEmptyGeositeNames = new Set<string>();

  for (const ruleSetId of refs.rulesetIds) {
    const row = (await repos.rulesets.findById(ruleSetId)) ?? (await repos.rulesets.findBySlug(ruleSetId));
    if (!row) {
      missingRulesetIds.add(ruleSetId);
      continue;
    }
    const loaded = await loadAuthorizedRulesetRules(repos, row, access);
    if (loaded.status === 'disabled') {
      missingRulesetIds.add(ruleSetId);
      continue;
    }
    if (loaded.status === 'denied') {
      deniedRulesetIds.add(ruleSetId);
      continue;
    }

    rulesetUpdatedAt.set(ruleSetId, row.updatedAt);
    rulesetSlugs.set(ruleSetId, row.slug);
    rulesetRules.set(ruleSetId, toProbeRuleEntries(loaded.activeRules));
    rulesetBehaviors.set(ruleSetId, summarizeRulesetBehaviors(loaded.activeRules));
  }

  if (refs.geositeNames.length > 0 || refs.remoteUrls.length > 0) {
    const [allRulesets, allSources, settings] = await Promise.all([
      repos.rulesets.listAll(),
      repos.sources.listAll(),
      refs.remoteUrls.length > 0 ? repos.settings.getAll() : Promise.resolve(null),
    ]);
    const rulesetById = new Map(allRulesets.map((row) => [row.id, row]));
    const rulesetBySlugLower = new Map(allRulesets.map((row) => [row.slug.toLowerCase(), row]));
    const categoryRulesCache = new Map<string, DomainRule[]>();
    const githubMirrorUrl = settings?.githubMirrorUrl || '';

    const loadCategoryRules = async (categoryId: string): Promise<DomainRule[]> => {
      const cached = categoryRulesCache.get(categoryId);
      if (cached) return cached;
      const list = await repos.rules.listByCategory(categoryId);
      categoryRulesCache.set(categoryId, list);
      return list;
    };

    const resolveAuthorizedSourceEntries = async (
      matchingSources: typeof allSources,
    ): Promise<{ entries?: ProbeRuleEntry[]; hasDeniedSource: boolean }> => {
      const ordered = [...matchingSources].sort((a, b) => (b.lastSyncedAt ?? '').localeCompare(a.lastSyncedAt ?? ''));
      let hasDeniedSource = false;
      for (const source of ordered) {
        if (!source.enabled) continue;
        const catRow = rulesetById.get(source.categoryId);
        if (!catRow || catRow.enabled === 0) continue;
        if (!isRulesetAuthorizedForAccess(catRow, access)) {
          // An unauthorized source blocks the name even when it currently carries zero rules: the
          // public upstream body must never be used to work around a private/denied local source.
          hasDeniedSource = true;
          continue;
        }
        const rulesInCat = await loadCategoryRules(catRow.id);
        const active = rulesInCat.filter((rule) => rule.enabled && rule.sourceId === source.id);
        if (active.length > 0) {
          return { entries: toProbeRuleEntries(active), hasDeniedSource };
        }
      }
      return { hasDeniedSource };
    };

    /**
     * Whether the local library already holds an *authoritative* verdict for a GeoSite name: rows
     * exist and were disabled by the user (ruleset or source disabled, or every rule of the source
     * disabled), or a finished local sync stored a zero-rule body. A name that was never synced is
     * not authoritative and keeps the upstream fallback for the local-first clients.
     */
    const isLocallyAuthoritativeEmpty = async (
      matchingSources: readonly RuleSource[],
      fallbackRow: RuleSetRow | undefined,
      fallbackLoad: AuthorizedRulesetLoadResult | undefined,
    ): Promise<boolean> => {
      for (const source of matchingSources) {
        const catRow = rulesetById.get(source.categoryId);
        if (!catRow) continue;
        // Disabled by the operator: the local library owns the name and must not be bypassed.
        if (!source.enabled || catRow.enabled === 0) return true;
        // Denied rows are reported separately as an access denial, never as "empty".
        if (!isRulesetAuthorizedForAccess(catRow, access)) continue;
        const rulesInCat = await loadCategoryRules(catRow.id);
        // Rule rows for this source exist but none of them is usable (all disabled).
        if (rulesInCat.some((rule) => rule.sourceId === source.id)) return true;
        // A finished sync that produced no rules is the local authoritative body.
        if (source.lastStatus === 'success') return true;
      }

      if (!fallbackRow) return false;
      if (fallbackRow.enabled === 0) return true;
      if (!isRulesetAuthorizedForAccess(fallbackRow, access)) return false;
      if (fallbackLoad?.status !== 'ok') return false;
      // The same-name local ruleset exists but carries no active body: either its rule rows were
      // all disabled/removed, or every source it owns is disabled or empty.
      if (fallbackLoad.categoryRules.length > 0) return true;
      return fallbackLoad.sources.length > 0;
    };

    for (const geoName of refs.geositeNames) {
      const matchingSources = allSources.filter(
        (source) => source.sourceType === 'geosite' && source.geositeName?.trim().toLowerCase() === geoName,
      );
      const fromSources = await resolveAuthorizedSourceEntries(matchingSources);
      if (fromSources.entries) {
        geositeRules.set(geoName, fromSources.entries);
        continue;
      }

      const fallbackRow = rulesetBySlugLower.get(`geosite-${geoName}`);
      let fallbackLoad: AuthorizedRulesetLoadResult | undefined;
      if (fallbackRow) {
        const loaded = await loadAuthorizedRulesetRules(repos, fallbackRow, access);
        fallbackLoad = loaded;
        if (loaded.status === 'ok' && loaded.activeRules.length > 0) {
          geositeRules.set(geoName, toProbeRuleEntries(loaded.activeRules));
          continue;
        }
        if (loaded.status === 'denied') {
          deniedGeositeNames.add(geoName);
          continue;
        }
      }

      if (fromSources.hasDeniedSource) {
        deniedGeositeNames.add(geoName);
        continue;
      }

      // A local record the operator disabled, or one the local sync already resolved to zero
      // rules, is authoritative: the public upstream body must not re-enable it (C2b4a-E). Only a
      // name the local library never synced may fall back to the upstream MetaCubeX body.
      const authoritativeEmpty = await isLocallyAuthoritativeEmpty(matchingSources, fallbackRow, fallbackLoad);
      if (authoritativeEmpty) {
        localAuthoritativeEmptyGeositeNames.add(geoName);
        continue;
      }

      // No usable local body and no local verdict either. Remember it so the inline preparation
      // can state why it had to fall back to the upstream MetaCubeX body.
      if (matchingSources.length > 0 || fallbackRow) localEmptyGeositeNames.add(geoName);
    }

    for (const remoteUrl of refs.remoteUrls) {
      const matchingSources = allSources.filter((source) =>
        doesRemoteSourceMatchUrl(source, remoteUrl, githubMirrorUrl),
      );
      const fromSources = await resolveAuthorizedSourceEntries(matchingSources);
      if (fromSources.entries) {
        remoteRules.set(remoteUrl, fromSources.entries);
      } else if (fromSources.hasDeniedSource) {
        deniedRemoteUrls.add(remoteUrl);
      }
    }
  }

  return {
    rulesetRules,
    rulesetBehaviors,
    rulesetUpdatedAt,
    rulesetSlugs,
    missingRulesetIds,
    deniedRulesetIds,
    geositeRules,
    remoteRules,
    deniedGeositeNames,
    deniedRemoteUrls,
    referencedGeositeNames: [...refs.geositeNames],
    localEmptyGeositeNames,
    localAuthoritativeEmptyGeositeNames,
  };
}

/**
 * Lazily materialises the GeoSite bodies that a resolved template references but the local rule
 * library has not synced yet, so the synchronous compilers can inline real domain rules for the two
 * local-first rule engines that cannot express `GEOSITE`: Loon and Quantumult X.
 *
 * Contract:
 * - Only names referenced by the resolved body are considered; nothing scans the ruleset list.
 * - Existing local bodies always win and are never overwritten.
 * - Denied names never reach the upstream fallback: a denied local source must not be silently
 *   replaced with the public body, even when it currently carries zero rules. A denied name is still
 *   reported as an `error` so the delivery gate answers 403 instead of a 200 that lost the rules.
 * - Locally authoritative empty/disabled names never reach the upstream fallback either: when the
 *   ruleset or source is disabled, every rule of it was disabled, or the local sync already
 *   produced a zero-rule body, the local verdict wins and nothing is fetched (C2b4a-E).
 * - Extra fetching is scoped to Loon / Quantumult X. Clients with native `GEOSITE` (mihomo / Stash /
 *   sing-box) and clients that do not consume an inline block (Surge / Shadowrocket) never trigger a
 *   fetch, and an unknown client never does either.
 * - Diagnostics are returned for the compiled report; a body that cannot be produced stays absent so
 *   the compilers keep emitting their explicit unavailability diagnosis instead of a bare comment.
 */
export async function prepareGeositeInlineRules(
  env: Env,
  ctx: TemplateRulesetRuntimeContext,
  options: { client?: TemplateClientId; githubMirrorUrl?: string; requiredNames?: ReadonlySet<string> } = {},
): Promise<GeositeInlineDiagnostic[]> {
  if (!needsInlineGeositeBody(options.client)) return [];

  // A denied local source is a permission verdict, not an empty source: it is kept out of the
  // upstream fetch list (a denial must never be turned back into public rules) but it still has to
  // be reported as `error`, otherwise the delivery gate cannot tell a forbidden body from a normal
  // 200 that silently lost the rules (C2b4a-P).
  const denied: string[] = [];
  const missing = (ctx.referencedGeositeNames ?? []).filter((name) => {
    if (ctx.deniedGeositeNames.has(name)) {
      denied.push(name);
      return false;
    }
    if (options.requiredNames && !options.requiredNames.has(name)) return false;
    const cached = ctx.geositeRules.get(name);
    return !cached || cached.length === 0;
  });
  const diagnostics: GeositeInlineDiagnostic[] = denied.map((name) => ({
    name,
    code: 'GEOSITE_INLINE_ACCESS_DENIED',
    severity: 'error',
    message: 'GeoSite ' + name + ' 的本地来源未授权在当前发布访问模式下输出，已跳过该条目，不回退上游 MetaCubeX 正文。',
  }));
  if (missing.length === 0) return diagnostics;

  const prepared = await loadMissingGeositeInlineRules(env, missing, {
    ...(ctx.localEmptyGeositeNames ? { localEmptyNames: ctx.localEmptyGeositeNames } : {}),
    ...(ctx.localAuthoritativeEmptyGeositeNames
      ? { authoritativeEmptyNames: ctx.localAuthoritativeEmptyGeositeNames }
      : {}),
    ...(options.githubMirrorUrl === undefined ? {} : { githubMirrorUrl: options.githubMirrorUrl }),
  });
  for (const [name, entries] of prepared.rules) {
    if (entries.length > 0) ctx.geositeRules.set(name, entries);
  }
  return [...diagnostics, ...prepared.diagnostics];
}

/**
 * Reads cached icon pack entries before compilation (never fetches on the request path).
 *
 * Packs are resolved in the configured priority order with disabled packs dropped (built-in
 * Qure / lige first, extension URLs after). Index matching is on by default and tags every
 * entry with its pack key so `recognizeGroupIcon` matches keywords across packs in priority
 * order; turning it off restores the 1.0.x precedence (extension packs, cached Qure, then the
 * built-in Qure fallback). The GitHub mirror URL applies to every icon URL.
 */
export async function loadCachedIconPackEntries(env: Env): Promise<IconPackEntry[]> {
  const repos = createRepositories(env.DB);
  const settings = await repos.settings.getAll();
  const order = resolveIconPackOrder(settings);
  const cached = new Map<string, IconPackEntry[]>();
  for (const pack of order) {
    if (!pack.sourceUrl) continue;
    const row = await repos.iconPacks.findByUrl(pack.sourceUrl);
    if (!row?.payload) continue;
    try {
      const entries = parseIconPackPayload(JSON.parse(row.payload));
      if (entries.length > 0) cached.set(pack.key, entries);
    } catch {
      // Ignore malformed cache rows; the built-in fallback below still applies.
    }
  }

  return buildIconPackEntries({
    order,
    cached,
    // Built-in QureColor fallback keeps icons working before the first cache refresh.
    defaultQureEntries: buildDefaultIconPack(),
    githubMirrorUrl: settings.githubMirrorUrl,
    indexMatching: settings.iconPackIndexMatching,
  });
}

export async function listTemplates(env: Env, options: ListTemplatesOptions = {}): Promise<ListTemplatesResult> {
  let list = await createRepositories(env.DB).templates.listAll();
  const query = options.query?.trim().toLowerCase();
  if (query) {
    list = list.filter(
      (item) =>
        item.id.toLowerCase().includes(query) ||
        item.slug.toLowerCase().includes(query) ||
        item.name.toLowerCase().includes(query) ||
        item.description.toLowerCase().includes(query),
    );
  }
  const total = list.length;
  const offset = decodeOffsetCursor(options.cursor);
  const limit = Math.max(1, Math.min(Math.trunc(options.limit ?? 100), 200));
  const slice = list.slice(offset, offset + limit);
  const nextOffset = offset + slice.length;
  const hasMore = nextOffset < total;

  const { starters } = await loadEffectiveBuiltinTemplates(env);
  const sourceClasses =
    options.includeSourceClasses && slice.length ? await summarizeTemplateSources(env, slice) : undefined;

  return {
    templates: slice,
    ...(sourceClasses ? { sourceClasses } : {}),
    starters,
    total,
    nextCursor: hasMore ? String(nextOffset) : null,
    hasMore,
  };
}

async function summarizeTemplateSources(
  env: Env,
  templates: readonly TemplateRecord[],
): Promise<NonNullable<ListTemplatesResult['sourceClasses']>> {
  const bodies = templates.map(({ baseBody, overlay }) => applyOverlay(baseBody, overlay).resolved);
  const legacyAt = bodies.findIndex(usesLegacyBeta3Cards);
  const [cards, legacyCards, catalog] = await Promise.all([
    loadCardLookup(env),
    legacyAt >= 0 ? loadCardLookup(env, bodies[legacyAt]) : undefined,
    loadCatalogIndexMap(env),
  ]);
  return Object.fromEntries(
    templates.map((template, index) => {
      const body = bodies[index];
      const current = classifyTemplateRuleSources(
        body,
        (usesLegacyBeta3Cards(body) && legacyCards) || cards,
        (matcher) => {
          if (matcher.kind === 'ruleset') return { kind: 'unknown' };
          const entry = catalog.get(matcher.entryId);
          if (!entry) return { kind: 'unknown' };
          if (entry.geosite) return { kind: 'geosite' };
          if (entry.geoip) return { kind: 'geoip', name: entry.geoip };
          return { kind: 'remote' };
        },
      );
      const sourceId = template.upstreamMeta?.catalogId;
      const imported =
        template.baseBody.importOrigin?.sourceClass ??
        (sourceId ? getCommunityCatalogEntry(sourceId)?.meta.sourceClass : undefined);
      return [template.id, { current, ...(imported === undefined ? {} : { imported }) }];
    }),
  );
}

export async function getTemplateById(
  env: Env,
  templateId: string,
): Promise<{
  template: TemplateRecord;
  resolvedBody: TemplateBody;
  overlayConflicts: OverlayConflict[];
  groupModeNotice?: string;
}> {
  const template = await createRepositories(env.DB).templates.findById(templateId);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');
  const applied = applyOverlay(template.baseBody, template.overlay);
  return {
    template,
    resolvedBody: applied.resolved,
    overlayConflicts: applied.conflicts,
    ...(applied.resolved.groupMode === 'fallback' ? { groupModeNotice: FALLBACK_GROUP_MODE_NOTICE } : {}),
  };
}

export async function createTemplate(
  env: Env,
  input: CreateTemplateInput,
): Promise<{
  template: TemplateRecord;
  resolvedBody: TemplateBody;
  version: number;
  overlayConflicts: OverlayConflict[];
  lint: LintReport;
  groupModeNotice?: string;
}> {
  const [starter, { modules: effectiveModules }] = await Promise.all([
    input.starterTier
      ? resolveEffectiveStarterTemplate(env, input.starterTier, {
          groupMode: input.groupMode,
          output: input.output,
        })
      : Promise.resolve(undefined),
    loadEffectiveBuiltinModules(env),
  ]);

  const name = input.name?.trim() || starter?.name || '';
  if (!name) throw new AppError('VALIDATION_FAILED', '模板名称不能为空。');

  const description = input.description ?? starter?.description ?? '';
  const baseKind: TemplateBaseKind = input.baseKind ?? (starter ? 'builtin' : 'blank');
  const rawBaseBody: TemplateBody = structuredClone(input.baseBody ?? starter?.baseBody ?? DEFAULT_BLANK_BODY);
  if (rawBaseBody.cardLibrary === undefined && rawBaseBody.emojiPrefix !== undefined) {
    rawBaseBody.cardLibrary = 'v2';
  }
  if (input.groupMode) rawBaseBody.groupMode = input.groupMode;
  if (input.output) rawBaseBody.output = input.output;
  const timestamp = now();
  const slug = await resolveUniqueTemplateSlug(env, input.slug || starter?.slug || name, Boolean(input.slug));
  const baseBody = await prepareTemplatePoolsForSave(env, rawBaseBody, {
    hints: {
      starterTier: input.starterTier,
      slug,
    },
    timestamp,
  });
  const overlay: TemplateOverlay = input.overlay ?? [];

  const applied = applyOverlay(baseBody, overlay);
  assertValidModuleCombination(applied.resolved, effectiveModules);
  const resolvedBody = prepareTemplateBodyForStorage(applied.resolved, {
    starterTier: input.starterTier,
    slug,
  });

  const templateId = id('tpl');

  const repos = createRepositories(env.DB);
  await repos.templates.create({
    id: templateId,
    slug,
    name,
    description,
    baseKind,
    baseSourceUrl: input.baseSourceUrl ?? null,
    baseBody: JSON.stringify(baseBody),
    overlay: JSON.stringify(overlay),
    currentVersion: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  await recordSnapshot(env, {
    kind: 'template',
    objectId: templateId,
    reason: 'save',
    body: resolvedBody,
    summary: input.note?.trim() || { key: 'initialCreate' },
    createdAt: timestamp,
  });

  const template = await repos.templates.findById(templateId);
  if (!template) throw new AppError('INTERNAL', '创建模板失败。');

  const [cards, catalogIndex] = await Promise.all([loadCardLookup(env, resolvedBody), loadCatalogIndexMap(env)]);
  const lint = lintTemplate({ body: resolvedBody, cards, catalogIndex });

  return {
    template,
    resolvedBody,
    version: 1,
    overlayConflicts: applied.conflicts,
    lint,
    ...(resolvedBody.groupMode === 'fallback' ? { groupModeNotice: FALLBACK_GROUP_MODE_NOTICE } : {}),
  };
}

export async function updateTemplate(
  env: Env,
  templateId: string,
  patch: UpdateTemplateInput,
): Promise<{
  template: TemplateRecord;
  resolvedBody: TemplateBody;
  version: number;
  overlayConflicts: OverlayConflict[];
  lint: LintReport;
  groupModeNotice?: string;
}> {
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');
  const persistedUpdatedAt = assertTemplateExpectedUpdatedAt(existing, patch.expectedUpdatedAt);

  const nextSlug =
    patch.slug !== undefined && patch.slug.trim() !== existing.slug
      ? await resolveUniqueTemplateSlug(env, patch.slug, true, existing.id)
      : existing.slug;
  const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
  const nextDescription = patch.description !== undefined ? patch.description : existing.description;
  const nextBaseKind = patch.baseKind ?? existing.baseKind;
  const nextBaseSourceUrl =
    patch.baseSourceUrl === undefined ? (existing.baseSourceUrl ?? null) : patch.baseSourceUrl?.trim() || null;
  const timestamp = nextMonotonicTimestamp(persistedUpdatedAt);
  let nextBaseBody = patch.baseBody
    ? await prepareTemplatePoolsForSave(env, patch.baseBody, {
        existingBody: existing.baseBody,
        hints: { slug: nextSlug },
        timestamp,
      })
    : existing.baseBody;
  if (patch.baseBody && patch.baseBody.manualCardOrder === undefined) {
    const existingSet = new Set(existing.baseBody.cards.map((c) => c.cardId));
    const nextCommon = nextBaseBody.cards.map((c) => c.cardId).filter((id) => existingSet.has(id));
    const nextCommonSet = new Set(nextCommon);
    const existingCommon = existing.baseBody.cards.map((c) => c.cardId).filter((id) => nextCommonSet.has(id));
    const reordered =
      existingCommon.length === nextCommon.length && existingCommon.some((id, idx) => id !== nextCommon[idx]);
    if (reordered || existing.baseBody.manualCardOrder) {
      nextBaseBody = { ...nextBaseBody, manualCardOrder: true };
    }
  }
  const nextOverlay = patch.overlay ?? existing.overlay;

  const applied = applyOverlay(nextBaseBody, nextOverlay);
  const { modules: effectiveModules } = await loadEffectiveBuiltinModules(env);
  assertValidModuleCombination(applied.resolved, effectiveModules);
  const nextResolvedBody = prepareTemplateBodyForStorage(applied.resolved, { slug: nextSlug });

  const previousResolvedBody = applyOverlay(existing.baseBody, existing.overlay).resolved;
  const changedFields = diffSnapshotObjects(previousResolvedBody, nextResolvedBody).changedFields;
  if (nextName !== existing.name) changedFields.unshift('name');
  if (nextDescription !== existing.description) changedFields.unshift('description');
  if (nextSlug !== existing.slug) changedFields.unshift('slug');

  await persistTemplateStateWithAtomicSnapshot(env, {
    id: existing.id,
    slug: nextSlug,
    name: nextName,
    description: nextDescription,
    baseKind: nextBaseKind,
    baseSourceUrl: nextBaseSourceUrl,
    baseBody: JSON.stringify(nextBaseBody),
    overlay: JSON.stringify(nextOverlay),
    updatedAt: timestamp,
    expectedUpdatedAt: persistedUpdatedAt,
    snapshotBody: nextResolvedBody,
    snapshotSummary: patch.note?.trim() || { key: 'changedFields', fields: changedFields },
  });

  const template = await repos.templates.findById(existing.id);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

  const [cards, catalogIndex] = await Promise.all([loadCardLookup(env, nextResolvedBody), loadCatalogIndexMap(env)]);
  const lint = lintTemplate({
    body: nextResolvedBody,
    cards,
    previousBody: previousResolvedBody,
    catalogIndex,
  });

  return {
    template,
    resolvedBody: nextResolvedBody,
    version: template.currentVersion,
    overlayConflicts: applied.conflicts,
    lint,
    ...(nextResolvedBody.groupMode === 'fallback' ? { groupModeNotice: FALLBACK_GROUP_MODE_NOTICE } : {}),
  };
}

export async function deleteTemplate(env: Env, templateId: string): Promise<{ deletedId: string }> {
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

  const refs = await repos.publications.listByTemplateId(existing.id);
  if (refs.length > 0) {
    throw new AppError('CONFLICT', '该模板仍被发布引用，请先删除或修改相关发布。', {
      publicationIds: refs.map((item) => item.id),
    });
  }
  await repos.templates.deleteById(existing.id);
  return { deletedId: existing.id };
}

async function runImporter(
  format: ImportSourceFormat,
  content: string | undefined,
  sourceUrl: string | undefined,
  name?: string,
  routingOnly = false,
): Promise<ImportedTemplateResult> {
  const native = isNativeIniImportFormat(format) || (routingOnly && format === 'mihomo-yaml');
  if (native && sourceUrl) {
    const url = new URL(sourceUrl);
    if (url.username || url.password || url.search || url.hash) {
      throw new AppError('VALIDATION_FAILED', '原生配置来源地址不能包含凭据或查询参数。');
    }
  }
  let rawText = content;
  if (rawText === undefined || rawText.trim().length === 0) {
    if (!sourceUrl?.trim()) {
      throw new AppError('VALIDATION_FAILED', '请提供导入内容或上游地址。');
    }
    const fetched = await safeFetchText(sourceUrl.trim(), {
      headers: { accept: 'text/plain, text/yaml, application/x-yaml, */*' },
    });
    if (!fetched.ok) {
      throw new AppError('UPSTREAM_FAILED', `拉取上游模板失败（HTTP ${fetched.status}）。`);
    }
    rawText = fetched.text;
  }

  if (!native) {
    if (
      format === 'acl4ssr-ini' &&
      /^\s*\[(?:policy|proxy group|filter_local|filter_remote|remote rule)\]/im.test(rawText)
    ) {
      throw new AppError('VALIDATION_FAILED', '检测到客户端原生配置，请显式选择其客户端格式。');
    }
    return format === 'acl4ssr-ini' ? importSubconverterIni(rawText, { name }) : importMihomoYaml(rawText, { name });
  }
  const imported =
    format === 'mihomo-yaml'
      ? importNativeMihomo(rawText, { name })
      : isNativeIniImportFormat(format)
        ? importNativeRouting(format, rawText, { name })
        : importSubconverterIni(rawText, { name });
  if (imported.report.native) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawText));
    imported.report.native.contentHash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
  }
  return imported;
}

function assertNativeImportIsSupported(imported: ImportedTemplateResult): void {
  const items = imported.report.items.filter((item) => item.severity === 'block');
  if (items.length > 0) throw new AppError('VALIDATION_FAILED', '原生配置有未解决的路由问题。', { items });
}

export async function importTemplate(
  env: Env,
  input: ImportTemplateInput,
): Promise<
  | { saved: false; imported: ImportedTemplateResult }
  | {
      saved: true;
      template: TemplateRecord;
      resolvedBody: TemplateBody;
      cards: AppCard[];
      report: ImportedTemplateResult['report'];
    }
> {
  const imported = await runImporter(input.format, input.content, input.sourceUrl, input.name, input.routingOnly);
  if (input.save === false) {
    return { saved: false, imported };
  }
  if (imported.report.native) {
    assertNativeImportIsSupported(imported);
    if (!input.expectedContentHash || input.expectedContentHash !== imported.report.native.contentHash) {
      throw new AppError('CONFLICT', '原生配置与已预览的内容版本不一致，请重新预览。');
    }
  }

  const repos = createRepositories(env.DB);
  const timestamp = now();
  const templateId = id('tpl');
  const templateName = input.name?.trim() || imported.name;
  const slug = await resolveUniqueTemplateSlug(env, input.slug || templateName, Boolean(input.slug));

  // C4: external policy groups are private to the template. They land in
  // `baseBody.embeddedCards` (which resolution reads ahead of the global library) instead of
  // being written into `app_cards`, so two templates may carry same-name groups independently.
  const sourceKey = computeImportSourceKey({ sourceUrl: input.sourceUrl }) ?? `tpl:${templateId}`;
  const importedCards = stampCardSourceIdentity(imported.cards, {
    sourceKey,
    nativeIds: imported.cardNativeIds,
  });
  // Provenance keeps the *external* template name (never the raw URL) so the display stays
  // independent of user renames; the identity key stays separate from the source version.
  const importOrigin = buildImportOrigin({
    sourceKey,
    name: imported.name?.trim() || templateName,
    format: input.format,
  });

  const bodyWithEmbedded: TemplateBody = {
    ...imported.body,
    embeddedCards: importedCards,
    ...(importOrigin
      ? {
          importOrigin: {
            ...importOrigin,
            ...(imported.report.native?.contentHash ? { contentHash: imported.report.native.contentHash } : {}),
          },
        }
      : {}),
  };

  const storedImportedBody = await prepareTemplatePoolsForSave(env, bodyWithEmbedded, {
    hints: { slug },
    timestamp,
  });

  const snapshot = repos.snapshots.buildInsertStatement({
    id: id('snap'),
    kind: 'template',
    objectId: templateId,
    reason: 'import',
    createdAt: timestamp,
    pinned: 0,
    body: serializeSnapshotBody(storedImportedBody),
    summary: serializeSnapshotSummary(
      input.note?.trim() || {
        key: 'i18n',
        zhCN: `导入 ${input.format}`,
        zhTW: `匯入 ${input.format}`,
        en: `Imported (${input.format})`,
      },
    ),
  });
  await repos.templates.createWithSnapshot(
    {
      id: templateId,
      slug,
      name: templateName,
      description: input.description ?? `导入自 ${input.format}`,
      baseKind: imported.baseKind,
      baseSourceUrl: input.sourceUrl?.trim() || null,
      baseBody: JSON.stringify(storedImportedBody),
      overlay: '[]',
      currentVersion: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    snapshot,
  );

  const template = await repos.templates.findById(templateId);
  if (!template) throw new AppError('INTERNAL', '导入模板失败。');

  return {
    saved: true,
    template,
    resolvedBody: storedImportedBody,
    cards: importedCards,
    report: imported.report,
  };
}

export async function rebaseTemplate(
  env: Env,
  templateId: string,
  input: RebaseTemplateInput,
): Promise<
  | {
      applied: false;
      resolvedBody: TemplateBody;
      diff: RebaseDiff;
      conflicts: OverlayConflict[];
      hasConflicts: boolean;
      identityConflicts?: CardIdentityConflict[];
      contentHash?: string;
    }
  | {
      applied: true;
      template: TemplateRecord;
      resolvedBody: TemplateBody;
      version: number;
      diff: RebaseDiff;
      conflicts: OverlayConflict[];
      identityConflicts?: CardIdentityConflict[];
    }
> {
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

  const nativeRebase =
    Boolean(existing.baseBody.importOrigin?.contentHash) ||
    (existing.baseKind !== 'blank' && existing.baseKind !== 'builtin' && isNativeIniImportFormat(existing.baseKind));
  const expectedUpdatedAt = nativeRebase
    ? assertTemplateExpectedUpdatedAt(existing, input.expectedUpdatedAt)
    : undefined;
  if (nativeRebase && input.format && input.format !== existing.baseKind)
    throw new AppError('VALIDATION_FAILED', '另一客户端的原生文件需要新建独立模板。');
  if (nativeRebase && input.sourceUrl && input.sourceUrl.trim() !== existing.baseSourceUrl)
    throw new AppError('VALIDATION_FAILED', '新上游地址需要审核更新或新建独立模板。');
  let newBaseBody = input.baseBody;
  let newBaseSourceUrl = input.sourceUrl?.trim() || existing.baseSourceUrl || null;
  // C4: ambiguities found while re-aligning an external source's groups must block the rebase
  // instead of silently repointing overlay references.
  let identityConflicts: CardIdentityConflict[] = [];
  let contentHash: string | undefined;
  if (!newBaseBody) {
    const format: ImportSourceFormat | undefined =
      input.format ??
      (existing.baseKind !== 'blank' && existing.baseKind !== 'builtin' ? existing.baseKind : undefined);
    if (!format) {
      throw new AppError('VALIDATION_FAILED', '请提供新的 baseBody 或指定导入格式（acl4ssr-ini / mihomo-yaml）。');
    }
    const imported = await runImporter(
      format,
      input.content,
      newBaseSourceUrl ?? undefined,
      existing.name,
      nativeRebase,
    );
    assertNativeImportIsSupported(imported);
    contentHash = imported.report.native?.contentHash;
    if (contentHash && input.apply !== false && input.expectedContentHash !== contentHash)
      throw new AppError('CONFLICT', '原生上游内容与预览不同，请重新预览。');
    const sourceKey = resolveTemplateSourceKey(existing);
    const stampedCards = stampCardSourceIdentity(imported.cards, {
      sourceKey,
      nativeIds: imported.cardNativeIds,
    });
    const aligned = alignImportedCardIdentities({
      previousBody: existing.baseBody,
      nextBody: {
        ...imported.body,
        embeddedCards: stampedCards,
        ...(contentHash
          ? {
              importOrigin: {
                ...existing.baseBody.importOrigin,
                sourceKey,
                format,
                name: existing.baseBody.importOrigin?.name ?? existing.name,
                contentHash,
              },
            }
          : {}),
      },
      sourceKey,
    });
    newBaseBody = aligned.body;
    identityConflicts = aligned.alignment.conflicts;
    if (input.sourceUrl?.trim()) newBaseSourceUrl = input.sourceUrl.trim();
  }

  const normalizedBaseBody = migrateTemplateBody(newBaseBody, { slug: existing.slug });
  const rebaseResult = rebaseOverlay(existing.baseBody, normalizedBaseBody, existing.overlay);
  let nextOverlay = existing.overlay;
  let finalResolved = rebaseResult.resolved;
  let finalConflicts = rebaseResult.conflicts;

  if (input.resolutions && input.resolutions.length > 0) {
    nextOverlay = resolveOverlayConflicts(existing.overlay, input.resolutions);
    const appliedAfterResolve = applyOverlay(normalizedBaseBody, nextOverlay);
    finalResolved = appliedAfterResolve.resolved;
    finalConflicts = appliedAfterResolve.conflicts;
  }

  if (
    identityConflicts.length > 0 ||
    input.apply === false ||
    (finalConflicts.length > 0 && (!input.resolutions || input.resolutions.length === 0))
  ) {
    return {
      applied: false,
      resolvedBody: finalResolved,
      diff: rebaseResult.diff,
      conflicts: finalConflicts,
      hasConflicts: finalConflicts.length > 0 || identityConflicts.length > 0,
      ...(contentHash ? { contentHash } : {}),
      ...(identityConflicts.length > 0 ? { identityConflicts } : {}),
    };
  }

  assertValidModuleCombination(finalResolved);
  const previousResolved = applyOverlay(existing.baseBody, existing.overlay).resolved;
  const timestamp = nativeRebase ? nextMonotonicTimestamp(existing.updatedAt) : now();
  const storedBaseBody = await prepareTemplatePoolsForSave(env, normalizedBaseBody, {
    existingBody: existing.baseBody,
    hints: { slug: existing.slug },
    timestamp,
  });
  const storedResolvedBody = prepareTemplateBodyForStorage(applyOverlay(storedBaseBody, nextOverlay).resolved, {
    slug: existing.slug,
  });
  const changedFields = diffSnapshotObjects(previousResolved, storedResolvedBody).changedFields;

  const state = {
    id: existing.id,
    slug: existing.slug,
    name: existing.name,
    description: existing.description,
    baseKind: existing.baseKind,
    baseSourceUrl: newBaseSourceUrl,
    baseBody: JSON.stringify(storedBaseBody),
    overlay: JSON.stringify(nextOverlay),
    updatedAt: timestamp,
  };
  const summary = input.note?.trim() || { key: 'changedFields' as const, fields: changedFields };
  if (expectedUpdatedAt) {
    await persistTemplateStateWithAtomicSnapshot(env, {
      ...state,
      expectedUpdatedAt,
      snapshotBody: storedResolvedBody,
      snapshotSummary: summary,
    });
  } else {
    await repos.templates.saveSnapshotState(state);
    await recordSnapshot(env, {
      kind: 'template',
      objectId: existing.id,
      reason: 'save',
      body: storedResolvedBody,
      summary,
      createdAt: timestamp,
    });
  }

  const template = await repos.templates.findById(existing.id);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

  return {
    applied: true,
    template,
    resolvedBody: storedResolvedBody,
    version: template.currentVersion,
    diff: rebaseResult.diff,
    conflicts: finalConflicts,
    identityConflicts: [],
  };
}

export async function listTemplateVersions(env: Env, templateId: string): Promise<TemplateVersionSummary[]> {
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');
  return repos.templates.listVersions(templateId, TEMPLATE_VERSION_RETENTION);
}

export async function getTemplateVersion(
  env: Env,
  templateId: string,
  version: number,
): Promise<TemplateVersionRecord> {
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');
  const record = await repos.templates.findVersion(templateId, version);
  if (!record) throw new AppError('NOT_FOUND', `模板版本 v${version} 不存在。`);
  return record;
}

export async function restoreTemplateVersion(
  env: Env,
  templateId: string,
  version: number,
  note?: string,
): Promise<{
  template: TemplateRecord;
  resolvedBody: TemplateBody;
  version: number;
  restoredFrom: number;
}> {
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');
  const target = await repos.templates.findVersion(templateId, version);
  if (!target) throw new AppError('NOT_FOUND', `模板版本 v${version} 不存在。`);

  const currentResolved = applyOverlay(existing.baseBody, existing.overlay).resolved;
  const preRestoreTimestamp = now();
  await recordSnapshot(env, {
    kind: 'template',
    objectId: existing.id,
    reason: 'save',
    body: currentResolved,
    summary: { key: 'beforeRestore' },
    createdAt: preRestoreTimestamp,
  });

  const timestamp = now();
  const restoredBody = await prepareTemplatePoolsForSave(env, target.resolvedBody, {
    existingBody: existing.baseBody,
    hints: { slug: existing.slug },
    timestamp,
    preserveSnapshotPoolContent: true,
  });

  await repos.templates.saveSnapshotState({
    id: existing.id,
    slug: existing.slug,
    name: existing.name,
    description: existing.description,
    baseKind: existing.baseKind,
    baseSourceUrl: existing.baseSourceUrl ?? null,
    baseBody: JSON.stringify(restoredBody),
    overlay: '[]',
    updatedAt: timestamp,
  });

  await recordSnapshot(env, {
    kind: 'template',
    objectId: existing.id,
    reason: 'restore',
    body: restoredBody,
    summary: note?.trim() || { key: 'restoredFrom', timestamp: target.createdAt },
    createdAt: timestamp,
  });

  const template = await repos.templates.findById(existing.id);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

  return {
    template,
    resolvedBody: restoredBody,
    version: template.currentVersion,
    restoredFrom: version,
  };
}

export async function lintTemplateById(
  env: Env,
  templateId: string,
  input: {
    body?: TemplateBody;
    overlay?: TemplateOverlay;
    previousBody?: TemplateBody;
    previousCards?: LintTemplateInput['previousCards'];
    clients?: TemplateClientId[];
    nodeNamesBySlot?: Record<string, string[]>;
    nodeNames?: string[];
    sampleTargets?: string[];
  } = {},
): Promise<{ report: LintReport }> {
  const { template, resolvedBody } = await getTemplateById(env, templateId);
  const effectiveBody = resolveEffectiveTemplateBody(template, resolvedBody, input);

  const [cards, catalogIndex, { modules: effectiveModules }] = await Promise.all([
    loadCardLookup(env, effectiveBody),
    loadCatalogIndexMap(env),
    loadEffectiveBuiltinModules(env),
  ]);
  const rulesetCtx = await loadTemplateRulesetContext(env, effectiveBody, cards, {
    access: 'admin',
    catalogIndex,
    moduleRegistry: effectiveModules,
  });

  const report = lintTemplate({
    body: effectiveBody,
    cards,
    previousBody: input.previousBody,
    previousCards: input.previousCards,
    clients: input.clients,
    nodeNamesBySlot: input.nodeNamesBySlot,
    nodeNames: input.nodeNames,
    caches: {
      rulesetRules: rulesetCtx.rulesetRules,
      geositeRules: rulesetCtx.geositeRules,
      remoteRules: rulesetCtx.remoteRules,
      catalogIndex,
    },
    catalogIndex,
    sampleTargets: input.sampleTargets,
  });

  return { report };
}

export async function probeTemplateById(
  env: Env,
  templateId: string,
  input: {
    target: string;
    meta?: ProbeRequestMeta;
    body?: TemplateBody;
    overlay?: TemplateOverlay;
  },
): Promise<{ result: ProbeResult }> {
  const { template, resolvedBody } = await getTemplateById(env, templateId);
  const effectiveBody = resolveEffectiveTemplateBody(template, resolvedBody, input);

  const [cards, catalogIndex, { modules: effectiveModules }] = await Promise.all([
    loadCardLookup(env, effectiveBody),
    loadCatalogIndexMap(env),
    loadEffectiveBuiltinModules(env),
  ]);
  const rulesetCtx = await loadTemplateRulesetContext(env, effectiveBody, cards, {
    access: 'admin',
    catalogIndex,
    moduleRegistry: effectiveModules,
  });

  const result = probeTemplate({
    target: input.target,
    body: effectiveBody,
    cards,
    meta: input.meta,
    caches: {
      rulesetRules: rulesetCtx.rulesetRules,
      geositeRules: rulesetCtx.geositeRules,
      remoteRules: rulesetCtx.remoteRules,
      catalogIndex,
    },
  });

  return { result };
}

export async function previewTemplateById(
  env: Env,
  templateId: string,
  options: {
    client: TemplateClientId;
    output?: OutputProfile;
    body?: TemplateBody;
    overlay?: TemplateOverlay;
    baseUrl?: string;
    experimentalFullConfig?: boolean;
  },
): Promise<CompiledConfigResult> {
  if (!SUPPORTED_COMPILER_CLIENTS.has(options.client)) {
    const supportedLabels = SUPPORTED_TEMPLATE_CLIENTS.map((id) => TEMPLATE_CLIENTS[id].label).join(' / ');
    throw new AppError(
      'NOT_FOUND',
      `客户端 ${TEMPLATE_CLIENTS[options.client].label} 尚未支持编译预览，当前仅支持 ${supportedLabels}。`,
      { client: options.client, supportedClients: [...SUPPORTED_COMPILER_CLIENTS] },
    );
  }

  const { template, resolvedBody } = await getTemplateById(env, templateId);
  const selected = selectTemplateRuleOutput(
    resolveEffectiveTemplateBody(template, resolvedBody, options),
    options.client,
  );
  const effectiveBody = selected.body;

  const [cards, catalogIndex, iconPack, settings, { modules: effectiveModules }] = await Promise.all([
    loadCardLookup(env, effectiveBody),
    loadCatalogIndexMap(env),
    loadCachedIconPackEntries(env),
    createRepositories(env.DB).settings.getAll(),
    loadEffectiveBuiltinModules(env),
  ]);
  const rulesetCtx = await loadTemplateRulesetContext(env, effectiveBody, cards, {
    access: 'admin',
    catalogIndex,
    client: options.client,
    moduleRegistry: effectiveModules,
  });
  // Same prep path as publication delivery: the inline GeoSite bodies are resolved before the
  // synchronous compile so they land in front of the following cards' rules.
  const geositeDiagnostics = await prepareGeositeInlineRules(env, rulesetCtx, {
    client: options.client,
    ...(selected.profile === 'url-rulesets'
      ? {
          requiredNames: selectGeositeInlineNames({
            body: effectiveBody,
            client: options.client,
            cards,
            catalogIndex,
            moduleRegistry: effectiveModules,
          }),
        }
      : {}),
    githubMirrorUrl: settings.githubMirrorUrl || '',
  });
  // Non-GeoSite remote rulesets follow the same rule: on the local-first clients a remote ruleset
  // that is ordered *before* the local rules has to be inlined, and the synchronous compile can only
  // inline a body that already exists. The selection replays the planner, so a remote ruleset sorted
  // after every local rule is never fetched.
  const remoteDiagnostics = await prepareRemoteInlineRules(env, rulesetCtx, {
    client: options.client,
    body: effectiveBody,
    cards,
    catalogIndex,
    rulesetBehaviors: rulesetCtx.rulesetBehaviors,
    rulesetSlugs: rulesetCtx.rulesetSlugs,
    baseUrl: options.baseUrl,
    moduleRegistry: effectiveModules,
    githubMirrorUrl: settings.githubMirrorUrl || '',
  });

  const compiled = compileTemplate(options.client, {
    body: effectiveBody,
    cards,
    templateName: template.name,
    generatedAt: template.updatedAt,
    output: options.output ?? effectiveBody.output,
    catalogIndex,
    ...buildRulesetCompileInputs(rulesetCtx),
    baseUrl: options.baseUrl,
    iconPack,
    githubMirrorUrl: settings.githubMirrorUrl || undefined,
    geoSources: resolveGeoSources(settings),
    experimentalFullConfig: options.experimentalFullConfig,
    moduleRegistry: effectiveModules,
  });
  compiled.report.items.push(...selected.items);
  mergeGeositeInlineReportItems(compiled.report.items, geositeDiagnostics);
  mergeRemoteInlineReportItems(compiled.report.items, remoteDiagnostics);
  // Source preparation runs after the synchronous compile: reconcile so a denied / missing / empty
  // source is never reported to the output page as a successful conversion.
  reconcileRuleConversions(compiled.report);
  return compiled;
}

export {
  previewSubscription,
  quickCreateTemplate,
  type PreviewSubscriptionBatchItemResult,
  type PreviewSubscriptionBatchResult,
  type PreviewSubscriptionOptions,
  type PreviewSubscriptionRegionStat,
  type PreviewSubscriptionResult,
  type QuickCreatePublicationLink,
  type QuickCreateSubscriptionSummary,
  type QuickCreateTemplateOptions,
  type QuickCreateTemplateResult,
  type QuickCreateTemplateServiceInput,
} from './quick-create';
export {
  getSimpleTemplateView,
  patchSimpleTemplateView,
  type SimpleTemplateNodeRegionStat,
  type SimpleTemplateNodesView,
  type SimpleTemplateOutputItem,
  type SimpleTemplateOutputLink,
  type SimpleTemplateSubscriptionItem,
  type SimpleTemplateView,
  type SimpleTemplateViewOptions,
} from './simple-view';
export {
  checkTemplateUpstream,
  createTemplateFromCommunity,
  listCommunityCatalog,
  listTemplateModifications,
  previewCommunityTemplate,
  revertTemplateModification,
  setCommunityFetchForTest,
  syncTemplateUpstream,
  type CheckUpstreamResult,
  type CommunityFetchOverrides,
  type CommunityPreviewResult,
  type CreateTemplateFromCommunityInput,
  type ListCommunityCatalogInput,
  type ModificationKind,
  type PreviewCommunityTemplateInput,
  type SyncUpstreamInput,
  type SyncUpstreamResult,
  type TemplateModificationItem,
} from './community';
