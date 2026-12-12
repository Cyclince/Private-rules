import { createRepositories } from '../../data/repositories';
import {
  normalizeRemoteRulesetRuleType,
  translateRemoteRulesetContent,
} from '../../domain/formatters/remote-ruleset-translator';
import type { CompatibilityItem } from '../../domain/templates/compilers/types';
import { planRulesetReferences } from '../../domain/templates/planner';
import type { ProbeRuleEntry } from '../../domain/templates/probe';
import {
  applyEnhancementModules,
  orderTemplateRuleEmissions,
  resolveTemplateCards,
  type CardLookup,
  type EnhancementModule,
} from '../../domain/templates';
import { usesLegacyRuleOrder } from '../../domain/templates/rule-order';
import type { DnsResolver } from '../../infrastructure/http/fetch';
import { rewriteGithubUrl } from '../../lib/github-mirror';
import type { TemplateClientId } from '../../shared/clients';
import { isAppError } from '../../shared/errors';
import type { CatalogEntry, RemoteRuleBehavior } from '../../shared/schemas/card';
import type { TemplateBody } from '../../shared/schemas/template';
import type { Env } from '../../types';
import { hostedTranslationOptionsFromEnv } from './hosted-translation';
import {
  REMOTE_SOURCE_MAX_CONCURRENCY,
  loadRemoteRulesetSource,
  type RemoteRulesetSourceResult,
  type RemoteSourceFormat,
} from './source-cache';

/**
 * Async inline-body preparation for *remote* rulesets (not GeoSite) on the local-first clients.
 *
 * The compilers and the domain planner are synchronous and pure: they can only inline a remote body
 * that was already materialised into typed `remoteRules` entries. Cached bodies normally come from
 * the rule library sync; this module fills the gap for the two local-first rule engines, Loon and
 * Quantumult X, when a remote ruleset is sorted *before* the local rules and therefore has to be
 * inlined to preserve rule priority.
 *
 * Boundaries (design §9 / §20):
 * - Nothing scans the rule library. Only URLs a *planned, inlined* provider actually references are
 *   considered, and only when the caller's cache has no usable body for them.
 * - Access-denied URLs (`ctx.deniedRemoteUrls`) are never fetched: a private local source must not
 *   fall back to the public upstream, and the denial stays an explicit `RULESET_ACCESS_DENIED`.
 * - An unknown bare binary (`.mrs` / `.srs`) is never fetched either; the planner already emits
 *   `UNSUPPORTED_BINARY_RULESET` for it, so no duplicate report item is produced here.
 * - The upstream body goes through `loadRemoteRulesetSource`, so the 12h cache, 5 MiB / 15s caps,
 *   HTTP-200-only rule, redirect guard and stale boundary are the ones already implemented. The
 *   configured GitHub mirror is applied with `rewriteGithubUrl` *before* the fetch, exactly like
 *   the hosted translation path, so the mirror URL is its own cache identity.
 * - Bodies are keyed by the **original referenced URL**, never by an emitted / hosted translation /
 *   sibling URL, because `planner.ts` and `resolveInlinePayloadsForProviders` look the cache up by
 *   `provider.originalUrl ?? provider.source.url`.
 * - The source policy is never reused: the shared translator strips it, and every rule it cannot
 *   express losslessly becomes a structured diagnostic instead of a silent drop.
 */

/**
 * Clients that need a materialised remote body: the local-first rule engines that match their own
 * local rules first and therefore cannot leave a preceding remote ruleset to the client. Native
 * remote-provider clients (mihomo / Stash / Surge / Shadowrocket / sing-box) never fetch here, and an
 * unknown client never does either.
 */
const INLINE_REMOTE_CLIENTS = new Set<TemplateClientId>(['loon', 'quantumult-x']);

/** A remote rule line as emitted by the shared translator for a text target. */
const RULE_LINE_PATTERN = /^([A-Z][A-Z0-9-]*),\s*(\S.*)$/i;

/** Trailing `no-resolve` option the text target appends after the rule value. */
const NO_RESOLVE_SUFFIX = /, ?no-resolve$/i;

export type RemoteInlineDiagnosticCode =
  | 'REMOTE_INLINE_ACCESS_DENIED'
  | 'REMOTE_INLINE_UPSTREAM_UNAVAILABLE'
  | 'REMOTE_INLINE_STALE_SOURCE'
  | 'REMOTE_INLINE_PARTIAL_SOURCE'
  | 'REMOTE_INLINE_UNSUPPORTED_RULE';

export type RemoteInlineDiagnostic = {
  /** Original referenced ruleset URL — the `remoteRules` cache identity. */
  url: string;
  /** Planned provider the diagnostic belongs to, when a provider was resolved. */
  providerId?: string;
  code: RemoteInlineDiagnosticCode;
  severity: 'warning' | 'error';
  message: string;
};

/**
 * Loader seam. Production always goes through {@link loadRemoteRulesetSource}; tests inject a
 * deterministic stub here (an internal service parameter, never an HTTP-controlled value).
 */
export type RemoteInlineSourceLoader = (context: {
  env: Env;
  url: string;
  format: RemoteSourceFormat;
}) => Promise<RemoteRulesetSourceResult>;

/** A remote/catalog ruleset that the planner marked as required *before* the local rules. */
export type RemoteInlineCandidate = {
  /** Original referenced URL (matcher URL or catalog `sourceUrl`). */
  url: string;
  source: TextualSource;
  providerId: string;
};

/**
 * Everything the planner needs to reproduce the compilers' exact provider / binding decisions.
 * These are the same values the caller passes to `compileTemplate`.
 */
export type RemoteInlinePlanInput = {
  client: TemplateClientId;
  body: TemplateBody;
  cards: CardLookup;
  catalogIndex?: ReadonlyMap<string, CatalogEntry> | readonly CatalogEntry[];
  rulesetBehaviors?: ReadonlyMap<string, Partial<Record<RemoteRuleBehavior, number>>>;
  rulesetSlugs?: ReadonlyMap<string, string>;
  baseUrl?: string;
  access?: 'public' | 'token';
  token?: string;
  moduleRegistry?: readonly EnhancementModule[];
  /** Mirrors `CompileTemplateInput.applyModules` (defaults to `true`, like every compiler). */
  applyModules?: boolean;
};

export type RemoteInlinePrepOptions = {
  now?: number;
  fetchImpl?: typeof fetch;
  resolveDns?: DnsResolver;
  /** Clamped to 1..{@link REMOTE_SOURCE_MAX_CONCURRENCY}. */
  concurrency?: number;
  /**
   * GitHub mirror base URL. When omitted the settings row is read; pass `''` to force the raw
   * upstream URL (mirroring off).
   */
  githubMirrorUrl?: string;
  loadSource?: RemoteInlineSourceLoader;
};

export type RemoteInlinePrepareInput = RemoteInlinePlanInput & RemoteInlinePrepOptions;

/**
 * Only Loon / Quantumult X need a materialised remote body. An unknown client is treated as "no
 * inline remote block", never as "fetch for everyone": the caller compiles for exactly one client.
 */
export function needsInlineRemoteBody(client: TemplateClientId | undefined): boolean {
  if (!client) return false;
  return INLINE_REMOTE_CLIENTS.has(client);
}

function clampConcurrency(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) return REMOTE_SOURCE_MAX_CONCURRENCY;
  return Math.max(1, Math.min(REMOTE_SOURCE_MAX_CONCURRENCY, Math.floor(requested)));
}

/**
 * Replays the compiler's planning prelude and returns the remote/catalog providers that must be
 * inlined for local-first priority.
 *
 * The prelude is identical to the one every local-first compiler runs (resolve cards → apply
 * enhancement modules → order emissions → plan), so a remote ruleset sorted *after* every local rule
 * (`inlineForPriority === false`) is never selected and therefore never fetched: the client keeps
 * pulling it as a normal remote rule resource.
 */
function planLocalFirstSources(input: RemoteInlinePlanInput) {
  if (!needsInlineRemoteBody(input.client)) return undefined;

  const initialResolved = resolveTemplateCards(input.body, input.cards);
  let resolved = initialResolved;
  if (input.applyModules !== false) {
    resolved = applyEnhancementModules(initialResolved, {
      client: input.client,
      registry: input.moduleRegistry,
    }).template;
  }

  const enabledCards = resolved.cards.filter((card) => card.enabled);
  const legacyPriorityCompat = usesLegacyRuleOrder(resolved.body, enabledCards);
  // Legacy (beta.3 card-library) order never inlines a non-GeoSite remote body, so there is nothing
  // for this prep to materialise and no request is made.
  if (legacyPriorityCompat && input.body.ruleOutput?.profiles[input.client] !== 'url-rulesets') return undefined;

  const orderedEmissions = orderTemplateRuleEmissions({
    enabledCards,
    body: resolved.body,
    catalogIndex: input.catalogIndex,
  });
  return planRulesetReferences({
    cards: enabledCards,
    client: input.client,
    catalogIndex: input.catalogIndex,
    rulesetBehaviors: input.rulesetBehaviors,
    rulesetSlugs: input.rulesetSlugs,
    baseUrl: input.baseUrl,
    access: input.access,
    token: input.token,
    orderedEmissions,
    legacyInlinePriorityCompat: false,
  });
}

export function selectGeositeInlineNames(input: RemoteInlinePlanInput): ReadonlySet<string> {
  const names = new Set<string>();
  for (const provider of planLocalFirstSources(input)?.providers ?? []) {
    if (provider.inlineForPriority && provider.source.kind === 'geosite-hosted') names.add(provider.source.name);
  }
  return names;
}

export function selectRemoteInlineCandidates(input: RemoteInlinePlanInput): RemoteInlineCandidate[] {
  const plan = planLocalFirstSources(input);
  if (!plan) return [];
  const byUrl = new Map<string, RemoteInlineCandidate>();
  for (const provider of plan.providers) {
    if (!provider.inlineForPriority) continue;
    // GeoSite providers are prepared by `geosite-inline.ts`; `ruleset` providers read the local rule
    // library directly. Only remote / catalog sources need an upstream body here.
    if (provider.source.kind !== 'remote' && provider.source.kind !== 'catalog') continue;
    const url = (provider.originalUrl ?? provider.source.url).trim();
    if (!url || byUrl.has(url)) continue;
    const source =
      provider.translationSource ??
      (provider.format === 'yaml' || provider.format === 'text'
        ? { url: provider.source.url, behavior: provider.behavior, format: provider.format }
        : undefined);
    if (source) byUrl.set(url, { url, source, providerId: provider.id });
  }
  return [...byUrl.values()].sort((a, b) => a.url.localeCompare(b.url));
}

type TextualSource = {
  /** URL the body is fetched from (already resolved to a textual sibling when needed). */
  url: string;
  format: RemoteSourceFormat;
  behavior: RemoteRuleBehavior;
};

/**
 * Converts a translated ruleset body (text target) into typed `remoteRules` entries.
 *
 * The body is translated for the *real* target client, so the entries carry exactly the rule types
 * that client can express — nothing is widened, nothing is re-typed, and the source policy has
 * already been stripped by the translator.
 */
function entriesFromContent(
  candidate: RemoteInlineCandidate,
  client: TemplateClientId,
  rawContent: string,
  source: TextualSource,
  diagnostics: RemoteInlineDiagnostic[],
): ProbeRuleEntry[] | null {
  const translated = translateRemoteRulesetContent({
    rawContent,
    sourceFormat: source.format,
    sourceBehavior: source.behavior,
    targetClient: client,
  });

  if (translated.status === 'error') {
    diagnostics.push({
      url: candidate.url,
      providerId: candidate.providerId,
      code: 'REMOTE_INLINE_UPSTREAM_UNAVAILABLE',
      severity: 'error',
      message:
        '远程规则集 ' +
        candidate.url +
        ' 的上游正文无法解析（' +
        (translated.errorCode ?? 'unknown') +
        '），已跳过内联。',
    });
    return null;
  }

  if (translated.status === 'partial') {
    const dropped = translated.droppedTypeCounts.map((item) => item.type + '×' + item.count).join('、');
    diagnostics.push({
      url: candidate.url,
      providerId: candidate.providerId,
      code: 'REMOTE_INLINE_PARTIAL_SOURCE',
      severity: 'warning',
      message:
        '远程规则集 ' +
        candidate.url +
        ' 的上游正文含 ' +
        translated.droppedCount +
        ' 条无法无损表达的条件（' +
        dropped +
        '），已按可表达部分内联。',
    });
  }

  const entries: ProbeRuleEntry[] = [];
  const seen = new Set<string>();
  let unsupported = 0;

  for (const rawLine of translated.content.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';') || line.startsWith('//')) continue;
    const match = RULE_LINE_PATTERN.exec(line);
    if (!match) {
      unsupported += 1;
      continue;
    }
    const type = normalizeRemoteRulesetRuleType(match[1]!);
    if (!type) {
      unsupported += 1;
      continue;
    }
    let value = (match[2] as string).trim();
    let noResolve = false;
    if (NO_RESOLVE_SUFFIX.test(value)) {
      value = value.replace(NO_RESOLVE_SUFFIX, '').trim();
      noResolve = true;
    }
    if (!value) {
      unsupported += 1;
      continue;
    }
    const dedupeKey = JSON.stringify([type, value, noResolve]);
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    entries.push({
      type,
      value,
      ...(noResolve ? { options: { noResolve: true } } : {}),
    });
  }

  if (unsupported > 0) {
    diagnostics.push({
      url: candidate.url,
      providerId: candidate.providerId,
      code: 'REMOTE_INLINE_UNSUPPORTED_RULE',
      severity: 'warning',
      message: '远程规则集 ' + candidate.url + ' 含 ' + unsupported + ' 条无法内联的规则形态，已跳过这些条目。',
    });
  }

  if (entries.length === 0) {
    diagnostics.push({
      url: candidate.url,
      providerId: candidate.providerId,
      code: 'REMOTE_INLINE_UPSTREAM_UNAVAILABLE',
      severity: 'error',
      message: '远程规则集 ' + candidate.url + ' 的上游正文没有可内联的规则。',
    });
    return null;
  }
  return entries;
}

type LoadedOne = {
  entries: ProbeRuleEntry[] | null;
  diagnostics: RemoteInlineDiagnostic[];
};

async function loadOne(
  env: Env,
  candidate: RemoteInlineCandidate,
  client: TemplateClientId,
  loadSource: RemoteInlineSourceLoader,
  githubMirrorUrl: string,
): Promise<LoadedOne> {
  const diagnostics: RemoteInlineDiagnostic[] = [];
  const { source } = candidate;
  // Mirroring is applied before the fetch, exactly like the hosted translation path: the source
  // cache hashes the URL it is given, so a mirrored body is stored under the mirror identity and the
  // raw GitHub URL keeps its own entry when mirroring is disabled again.
  let url = source.url;
  if (githubMirrorUrl) {
    try {
      url = rewriteGithubUrl(source.url, githubMirrorUrl);
    } catch {
      url = source.url;
    }
  }

  let loaded: RemoteRulesetSourceResult;
  try {
    loaded = await loadSource({ env, url, format: source.format });
  } catch (error) {
    diagnostics.push({
      url: candidate.url,
      providerId: candidate.providerId,
      code: 'REMOTE_INLINE_UPSTREAM_UNAVAILABLE',
      severity: 'error',
      message:
        '远程规则集 ' +
        candidate.url +
        ' 无法从上游载入（' +
        (isAppError(error) ? error.code : 'UPSTREAM_FAILED') +
        '），且没有可用的缓存正文，已跳过内联。',
    });
    return { entries: null, diagnostics };
  }

  if (loaded.warnings.includes('STALE_FALLBACK')) {
    diagnostics.push({
      url: candidate.url,
      providerId: candidate.providerId,
      code: 'REMOTE_INLINE_STALE_SOURCE',
      severity: 'warning',
      message:
        '远程规则集 ' +
        candidate.url +
        ' 使用的是 ' +
        loaded.successAt +
        ' 的缓存正文（上游刷新失败' +
        (loaded.upstreamErrorCode ? '：' + loaded.upstreamErrorCode : '') +
        '），内联内容可能已过期。',
    });
  }

  const entries = entriesFromContent(candidate, client, loaded.rawContent, source, diagnostics);
  return { entries, diagnostics };
}

/**
 * Resolves the GitHub mirror exactly once per prep call. An explicit option wins (an empty string
 * means "mirroring off"), otherwise the settings row is read; a database hiccup must never turn into
 * a silent mirror change, so a failed read falls back to the raw upstream URL.
 */
async function resolveGithubMirrorUrl(env: Env, explicit: string | undefined): Promise<string> {
  if (explicit !== undefined) return explicit.trim();
  try {
    const settings = await createRepositories(env.DB).settings.getAll();
    return (settings.githubMirrorUrl ?? '').trim();
  } catch {
    return '';
  }
}

/** Minimal structural view of the runtime ruleset context this prep mutates. */
export type RemoteInlineContext = {
  remoteRules: Map<string, ProbeRuleEntry[]>;
  deniedRemoteUrls: ReadonlySet<string>;
};

/**
 * Lazily materialises the remote ruleset bodies that must be inlined for local-first priority.
 *
 * Callers pass the same resolved body / cards / catalog index they compile with, so the selection is
 * derived from `planRulesetReferences` rather than from a URL list: a remote ruleset that is sorted
 * after every local rule is never fetched, and a compile without any inlined remote provider never
 * performs a request at all.
 *
 * Only URLs referenced by such a provider are considered, and only when the caller's cache has no
 * usable body for them. Denied URLs are never fetched and stay an explicit access denial.
 */
export async function prepareRemoteInlineRules(
  env: Env,
  ctx: RemoteInlineContext,
  input: RemoteInlinePrepareInput,
): Promise<RemoteInlineDiagnostic[]> {
  if (!needsInlineRemoteBody(input.client)) return [];

  const candidates = selectRemoteInlineCandidates(input);
  if (candidates.length === 0) return [];

  const denied: RemoteInlineCandidate[] = [];
  const missing: RemoteInlineCandidate[] = [];
  for (const candidate of candidates) {
    if (ctx.deniedRemoteUrls.has(candidate.url)) {
      denied.push(candidate);
      continue;
    }
    const cached = ctx.remoteRules.get(candidate.url);
    if (cached && cached.length > 0) continue;
    missing.push(candidate);
  }

  // An access denial is a permission verdict, not an empty source: it must never be turned back into
  // public rules, but it still has to be reported as `error` so a delivery gate answers 403 instead
  // of a 200 that silently lost the rules.
  const diagnostics: RemoteInlineDiagnostic[] = denied.map((candidate) => ({
    url: candidate.url,
    providerId: candidate.providerId,
    code: 'REMOTE_INLINE_ACCESS_DENIED' as const,
    severity: 'error' as const,
    message: '远程规则集 ' + candidate.url + ' 的本地来源未授权在当前访问模式下输出，已跳过该条目，不回退上游正文。',
  }));
  if (missing.length === 0) return diagnostics;

  const githubMirrorUrl = await resolveGithubMirrorUrl(env, input.githubMirrorUrl);
  const seam = input.loadSource ? {} : hostedTranslationOptionsFromEnv(env);
  const loadSource: RemoteInlineSourceLoader =
    input.loadSource ??
    (({ env: targetEnv, url, format }) =>
      loadRemoteRulesetSource(
        targetEnv,
        { url, format },
        {
          ...seam,
          ...(input.now === undefined ? {} : { now: input.now }),
          ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
          ...(input.resolveDns === undefined ? {} : { resolveDns: input.resolveDns }),
          concurrency: clampConcurrency(input.concurrency),
        },
      ));

  const concurrency = clampConcurrency(input.concurrency);
  const results = new Map<string, LoadedOne>();
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, missing.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const candidate = missing[index];
      if (candidate === undefined) return;
      results.set(candidate.url, await loadOne(env, candidate, input.client, loadSource, githubMirrorUrl));
    }
  });
  await Promise.all(workers);

  // Deterministic output order regardless of which fetch finished first.
  for (const candidate of missing) {
    const result = results.get(candidate.url);
    if (!result) continue;
    if (result.entries && result.entries.length > 0) ctx.remoteRules.set(candidate.url, result.entries);
    for (const item of result.diagnostics) diagnostics.push(item);
  }
  return diagnostics;
}

/**
 * Report codes reuse the existing compatibility vocabulary so every client UI keeps rendering the
 * report without a new mapping:
 * - a body that could not be produced is an `INLINE_PAYLOAD_UNAVAILABLE` error, because a full config
 *   that only carries a comment placeholder must never look like a success;
 * - a stale or partial body is an `INLINE_PAYLOAD_UNAVAILABLE` warning that keeps the reason visible;
 * - dropped rules stay `UNSUPPORTED_RULE_TYPE` warnings;
 * - an unknown binary keeps `UNSUPPORTED_BINARY_RULESET` ownership in the planner, so nothing is
 *   emitted here (no duplicate diagnosis);
 * - a denied source keeps the permission vocabulary (`RULESET_ACCESS_DENIED` + `error`).
 */
export type RemoteInlineReportItem = CompatibilityItem;

/** Maps prep diagnostics onto compiler compatibility items. */
export function remoteInlineReportItems(
  diagnostics: readonly RemoteInlineDiagnostic[] | undefined,
): RemoteInlineReportItem[] {
  if (!diagnostics || diagnostics.length === 0) return [];
  const items: RemoteInlineReportItem[] = [];
  for (const item of diagnostics) {
    const location = item.providerId ? { providerId: item.providerId } : undefined;
    if (item.code === 'REMOTE_INLINE_ACCESS_DENIED') {
      items.push({
        code: 'RULESET_ACCESS_DENIED',
        severity: 'error',
        message: item.message,
        ...(location ? { location } : {}),
      });
      continue;
    }
    if (item.code === 'REMOTE_INLINE_UPSTREAM_UNAVAILABLE') {
      items.push({
        code: 'INLINE_PAYLOAD_UNAVAILABLE',
        severity: 'error',
        message: item.message,
        ...(location ? { location } : {}),
      });
      continue;
    }
    if (item.code === 'REMOTE_INLINE_UNSUPPORTED_RULE') {
      items.push({
        code: 'UNSUPPORTED_RULE_TYPE',
        severity: 'warning',
        message: item.message,
        ...(location ? { location } : {}),
      });
      continue;
    }
    items.push({
      code: 'INLINE_PAYLOAD_UNAVAILABLE',
      severity: 'warning',
      message: item.message,
      ...(location ? { location } : {}),
    });
  }
  return items;
}

/** Stable identity for report de-duplication: same code, severity and provider location. */
function reportItemKey(item: CompatibilityItem): string {
  return [item.code, item.severity, item.location?.providerId ?? ''].join('|');
}

/**
 * Appends the prep diagnostics to a compiled report without duplicating a diagnosis the compilers
 * already produced for the same provider (they emit `INLINE_PAYLOAD_UNAVAILABLE` themselves when a
 * body is missing). Mutates and returns `items` so callers can pass `report.items` directly.
 *
 * Severity is never downgraded by an existing entry: when the compilers already reported the same
 * provider as `INLINE_PAYLOAD_UNAVAILABLE` but only as a warning (a placeholder that still let the
 * compile "succeed"), a prep-level `error` upgrades that item in place.
 */
export function mergeRemoteInlineReportItems(
  items: CompatibilityItem[],
  diagnostics: readonly RemoteInlineDiagnostic[] | undefined,
): CompatibilityItem[] {
  const mapped = remoteInlineReportItems(diagnostics);
  if (mapped.length === 0) return items;

  const seen = new Set(items.map(reportItemKey));

  for (const item of mapped) {
    const providerId = item.location?.providerId;
    const existingIdx = providerId
      ? items.findIndex((entry) => entry.code === item.code && entry.location?.providerId === providerId)
      : -1;
    if (existingIdx >= 0) {
      const existing = items[existingIdx];
      if (existing && item.severity === 'error' && existing.severity !== 'error') {
        items[existingIdx] = { ...existing, severity: 'error', message: item.message };
        seen.add(reportItemKey(items[existingIdx] as CompatibilityItem));
      }
      continue;
    }
    const key = reportItemKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  return items;
}
