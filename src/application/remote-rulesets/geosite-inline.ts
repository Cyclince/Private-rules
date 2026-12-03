import { buildMetacubexGeositeListUrl } from '../../builtin/catalog-migration';
import { createRepositories } from '../../data/repositories';
import { translateRemoteRulesetContent } from '../../domain/formatters/remote-ruleset-translator';
import type { CompatibilityItem } from '../../domain/templates/compilers/types';
import type { ProbeRuleEntry } from '../../domain/templates/probe';
import type { DnsResolver } from '../../infrastructure/http/fetch';
import { rewriteGithubUrl } from '../../lib/github-mirror';
import type { TemplateClientId } from '../../shared/clients';
import { isAppError } from '../../shared/errors';
import type { Env } from '../../types';
import { hostedTranslationOptionsFromEnv } from './hosted-translation';
import { REMOTE_SOURCE_MAX_CONCURRENCY, loadRemoteRulesetSource, type RemoteRulesetSourceResult } from './source-cache';

/**
 * Async GeoSite inline-body preparation (application compile-prep layer).
 *
 * The compilers and the domain planner are synchronous and pure: they can only inline a GeoSite
 * body that was already resolved into typed `geositeRules` entries. This module fills that gap for
 * the two local-first clients, Loon / Quantumult X, whose local rule engines cannot express
 * `GEOSITE` and therefore need the body inlined *before* the rules of the following cards.
 *
 * Boundaries (design §9 / §20):
 * - Only names the caller actually resolved from a pinned publication are loaded; nothing scans the
 *   ruleset directory.
 * - The upstream body goes through `loadRemoteRulesetSource`, so the 12h cache, 5 MiB / 15s caps,
 *   HTTP-200-only rule, redirect guard and stale boundary are the ones already implemented.
 *   No HTTP loop back into our own subscription endpoints, no raw proxy.
 * - The configured GitHub mirror is applied with `rewriteGithubUrl` before the fetch, exactly like
 *   the hosted translation path, so the mirror URL is its own cache identity and the raw URL stays
 *   cacheable when mirroring is turned off.
 * - Anything the translator cannot express losslessly becomes a structured diagnostic instead of a
 *   silent drop, and a body that cannot be produced at all stays absent so the compilers keep
 *   emitting their explicit `INLINE_PAYLOAD_UNAVAILABLE` / placeholder diagnosis.
 */

/** Same shape hosted translation accepts; keeps an upstream path from being smuggled in by name. */
const GEOSITE_NAME_PATTERN = /^[a-z0-9._!@+-]{1,64}$/i;

/**
 * Clients that need a materialised GeoSite body: the local-first rule engines that match their own
 * local rules first and cannot express `GEOSITE` at all. Surge / Shadowrocket are deliberately
 * excluded — they do not consume an inline GeoSite block on this path, so preparing a body for them
 * would only add fetches nobody reads.
 */
const INLINE_GEOSITE_CLIENTS = new Set<TemplateClientId>(['loon', 'quantumult-x']);

export type GeositeInlineDiagnosticCode =
  | 'GEOSITE_INLINE_UNSAFE_NAME'
  | 'GEOSITE_INLINE_UPSTREAM_UNAVAILABLE'
  | 'GEOSITE_INLINE_STALE_SOURCE'
  | 'GEOSITE_INLINE_PARTIAL_SOURCE'
  | 'GEOSITE_INLINE_UNSUPPORTED_RULE'
  | 'GEOSITE_INLINE_LOCAL_EMPTY_AUTHORITATIVE'
  | 'GEOSITE_INLINE_LOCAL_EMPTY_FALLBACK'
  | 'GEOSITE_INLINE_ACCESS_DENIED';

export type GeositeInlineDiagnostic = {
  /** Lower-cased GeoSite name the diagnostic belongs to. */
  name: string;
  code: GeositeInlineDiagnosticCode;
  severity: 'warning' | 'error';
  message: string;
};

export type GeositeInlinePrepResult = {
  /** Typed entries ready for `geositeRules`; names that could not be produced stay absent. */
  rules: Map<string, ProbeRuleEntry[]>;
  diagnostics: GeositeInlineDiagnostic[];
};

/**
 * Loader seam. Production always goes through {@link loadRemoteRulesetSource}; tests inject a
 * deterministic stub here (an internal service parameter, never an HTTP-controlled value).
 */
export type GeositeInlineSourceLoader = (context: {
  env: Env;
  name: string;
  url: string;
}) => Promise<RemoteRulesetSourceResult>;

export type GeositeInlinePrepOptions = {
  now?: number;
  fetchImpl?: typeof fetch;
  resolveDns?: DnsResolver;
  /** Clamped to 1..{@link REMOTE_SOURCE_MAX_CONCURRENCY}. */
  concurrency?: number;
  /** Names that already have a local GeoSite source record but no usable rules. */
  localEmptyNames?: ReadonlySet<string>;
  /**
   * Names whose local body is *authoritatively* empty: the local ruleset/source is disabled, the
   * user disabled every rule, or a finished local sync already produced a zero-rule body. These
   * names are terminal — the upstream MetaCubeX body must not resurrect rules the local library
   * deliberately dropped (C2b4a-E), so they are never fetched and stay without an inline body.
   */
  authoritativeEmptyNames?: ReadonlySet<string>;
  /**
   * GitHub mirror base URL. When omitted the settings row is read; pass `''` to force the raw
   * upstream URL (mirroring off).
   */
  githubMirrorUrl?: string;
  loadSource?: GeositeInlineSourceLoader;
};

/**
 * Only Loon / Quantumult X need a materialised body. An unknown client is treated as "no inline
 * GeoSite block", never as "fetch for everyone": the caller compiles for exactly one client.
 */
export function needsInlineGeositeBody(client: TemplateClientId | undefined): boolean {
  if (!client) return false;
  return INLINE_GEOSITE_CLIENTS.has(client);
}

function clampConcurrency(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) return REMOTE_SOURCE_MAX_CONCURRENCY;
  return Math.max(1, Math.min(REMOTE_SOURCE_MAX_CONCURRENCY, Math.floor(requested)));
}

function normalizeNames(names: readonly string[]): { valid: string[]; unsafe: string[] } {
  const valid = new Set<string>();
  const unsafe = new Set<string>();
  for (const raw of names) {
    const name = raw.trim().toLowerCase();
    if (!name) continue;
    if (!GEOSITE_NAME_PATTERN.test(name)) {
      unsafe.add(name.slice(0, 64));
      continue;
    }
    valid.add(name);
  }
  return { valid: [...valid].sort(), unsafe: [...unsafe].sort() };
}

/** sing-box JSON keys produced by the translator for the domain rule types we accept. */
const SINGBOX_KEY_TO_RULE_TYPE: Readonly<Record<string, ProbeRuleEntry['type']>> = {
  domain: 'DOMAIN',
  domain_suffix: 'DOMAIN-SUFFIX',
  domain_keyword: 'DOMAIN-KEYWORD',
  domain_regex: 'DOMAIN-REGEX',
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Converts an upstream GeoSite `.list` body into typed `geositeRules` entries.
 *
 * The body is parsed by the shared remote-ruleset translator (the only place that knows the
 * `+.` / `*.` / `.` scope rules and the regex guards) and projected through its structured
 * sing-box output, which is the one unambiguous machine-readable shape it exposes. Nothing here
 * widens a domain scope: exact domains stay `DOMAIN`, `+.x` stays `DOMAIN-SUFFIX`, and
 * `.x` / `*.x` stay anchored `DOMAIN-REGEX`.
 */
function entriesFromContent(
  name: string,
  rawContent: string,
  diagnostics: GeositeInlineDiagnostic[],
): ProbeRuleEntry[] | null {
  const translated = translateRemoteRulesetContent({
    rawContent,
    sourceFormat: 'text',
    sourceBehavior: 'domain',
    targetClient: 'sing-box',
  });

  if (translated.status === 'error') {
    diagnostics.push({
      name,
      code: 'GEOSITE_INLINE_UPSTREAM_UNAVAILABLE',
      severity: 'error',
      message: 'GeoSite ' + name + ' 的上游正文无法解析（' + (translated.errorCode ?? 'unknown') + '），已跳过内联。',
    });
    return null;
  }

  if (translated.status === 'partial') {
    const dropped = translated.droppedTypeCounts.map((item) => item.type + '×' + item.count).join('、');
    diagnostics.push({
      name,
      code: 'GEOSITE_INLINE_PARTIAL_SOURCE',
      severity: 'warning',
      message:
        'GeoSite ' +
        name +
        ' 的上游正文含 ' +
        translated.droppedCount +
        ' 条无法无损表达的条件（' +
        dropped +
        '），已按可表达部分内联。',
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(translated.content);
  } catch {
    diagnostics.push({
      name,
      code: 'GEOSITE_INLINE_UPSTREAM_UNAVAILABLE',
      severity: 'error',
      message: 'GeoSite ' + name + ' 的转译结果无法读取，已跳过内联。',
    });
    return null;
  }

  const rules = isPlainRecord(parsed) ? parsed.rules : undefined;
  if (!Array.isArray(rules)) {
    diagnostics.push({
      name,
      code: 'GEOSITE_INLINE_UPSTREAM_UNAVAILABLE',
      severity: 'error',
      message: 'GeoSite ' + name + ' 的转译结果缺少规则数组，已跳过内联。',
    });
    return null;
  }

  const entries: ProbeRuleEntry[] = [];
  const seen = new Set<string>();
  for (const item of rules) {
    if (!isPlainRecord(item)) continue;
    const keys = Object.keys(item).filter((key) => key !== 'invert');
    const key = keys[0];
    const ruleType = key === undefined ? undefined : SINGBOX_KEY_TO_RULE_TYPE[key];
    const values = key === undefined ? undefined : item[key];
    if (ruleType === undefined || !Array.isArray(values)) {
      diagnostics.push({
        name,
        code: 'GEOSITE_INLINE_UNSUPPORTED_RULE',
        severity: 'warning',
        message: 'GeoSite ' + name + ' 含无法内联的规则形态（' + (keys.join('+') || 'empty') + '），已跳过该条。',
      });
      continue;
    }
    for (const value of values) {
      if (typeof value !== 'string' || !value) continue;
      const dedupeKey = ruleType + '|' + value;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      entries.push({ type: ruleType, value });
    }
  }

  if (entries.length === 0) {
    diagnostics.push({
      name,
      code: 'GEOSITE_INLINE_UPSTREAM_UNAVAILABLE',
      severity: 'error',
      message: 'GeoSite ' + name + ' 的上游正文没有可内联的域名规则。',
    });
    return null;
  }
  return entries;
}

type LoadedOne = { name: string; entries: ProbeRuleEntry[] | null; diagnostics: GeositeInlineDiagnostic[] };

async function loadOne(
  env: Env,
  name: string,
  loadSource: GeositeInlineSourceLoader,
  githubMirrorUrl: string,
): Promise<LoadedOne> {
  const diagnostics: GeositeInlineDiagnostic[] = [];
  // Mirroring is applied before the fetch, exactly like the hosted translation path: the source
  // cache hashes the URL it is given, so a mirrored body is stored under the mirror identity and
  // the raw GitHub URL keeps its own entry when the mirror is disabled again.
  const rawUrl = buildMetacubexGeositeListUrl(name);
  const url = githubMirrorUrl ? rewriteGithubUrl(rawUrl, githubMirrorUrl) : rawUrl;

  let source: RemoteRulesetSourceResult;
  try {
    source = await loadSource({ env, name, url });
  } catch (error) {
    const code = isAppError(error) ? error.code : 'UPSTREAM_FAILED';
    diagnostics.push({
      name,
      code: 'GEOSITE_INLINE_UPSTREAM_UNAVAILABLE',
      severity: 'error',
      message: 'GeoSite ' + name + ' 无法从上游载入（' + code + '），且没有可用的缓存正文，已跳过内联。',
    });
    return { name, entries: null, diagnostics };
  }

  // A stale success keeps its warning; a failed retry never advances the success timestamp (that
  // boundary lives in the source cache).
  if (source.warnings.includes('STALE_FALLBACK')) {
    diagnostics.push({
      name,
      code: 'GEOSITE_INLINE_STALE_SOURCE',
      severity: 'warning',
      message:
        'GeoSite ' +
        name +
        ' 使用的是 ' +
        source.successAt +
        ' 的缓存正文（上游刷新失败' +
        (source.upstreamErrorCode ? '：' + source.upstreamErrorCode : '') +
        '），内联内容可能已过期。',
    });
  }

  const entries = entriesFromContent(name, source.rawContent, diagnostics);
  return { name, entries, diagnostics };
}

/**
 * Resolves the GitHub mirror exactly once per prep call. An explicit option wins (an empty string
 * means "mirroring off"), otherwise the settings row is read; a database hiccup must never turn
 * into a silent mirror change, so a failed read falls back to the raw upstream URL.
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

/**
 * Lazily loads the missing GeoSite bodies for the referenced names.
 *
 * Callers must pass only names that are (a) actually referenced by the resolved/pinned publication
 * and (b) not denied by the publication access policy — a denied local source must never fall back
 * to the public upstream, so it is filtered out before this function is reached.
 */
export async function loadMissingGeositeInlineRules(
  env: Env,
  names: readonly string[],
  options: GeositeInlinePrepOptions = {},
): Promise<GeositeInlinePrepResult> {
  const rules = new Map<string, ProbeRuleEntry[]>();
  const diagnostics: GeositeInlineDiagnostic[] = [];
  if (names.length === 0) return { rules, diagnostics };

  const { valid, unsafe } = normalizeNames(names);
  for (const name of unsafe) {
    diagnostics.push({
      name,
      code: 'GEOSITE_INLINE_UNSAFE_NAME',
      severity: 'error',
      message: 'GeoSite 名称 ' + name + ' 不符合上游列表命名规则，已拒绝载入。',
    });
  }
  if (valid.length === 0) return { rules, diagnostics };

  const githubMirrorUrl = await resolveGithubMirrorUrl(env, options.githubMirrorUrl);
  const seam = options.loadSource ? {} : hostedTranslationOptionsFromEnv(env);
  const loadSource: GeositeInlineSourceLoader =
    options.loadSource ??
    (({ env: targetEnv, url }) =>
      loadRemoteRulesetSource(
        targetEnv,
        { url, format: 'text' },
        {
          ...seam,
          ...(options.now === undefined ? {} : { now: options.now }),
          ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
          ...(options.resolveDns === undefined ? {} : { resolveDns: options.resolveDns }),
          concurrency: clampConcurrency(options.concurrency),
        },
      ));

  const concurrency = clampConcurrency(options.concurrency);
  const results = new Map<string, LoadedOne>();
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, valid.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const name = valid[index];
      if (name === undefined) return;
      if (options.authoritativeEmptyNames?.has(name) === true) {
        // Local verdict wins: the ruleset/source is disabled, the user disabled every rule, or the
        // finished local sync produced zero rules. Fetching the upstream body here would silently
        // re-enable rules the operator removed (C2b4a-E), so the name stays without a body and the
        // compilers keep their explicit placeholder diagnosis.
        results.set(name, {
          name,
          entries: null,
          diagnostics: [
            {
              name,
              code: 'GEOSITE_INLINE_LOCAL_EMPTY_AUTHORITATIVE',
              severity: 'warning',
              message:
                'GeoSite ' +
                name +
                ' 的本地来源已被停用或同步为空（规则为空或全部禁用），已按本地结果跳过内联，不回退上游 MetaCubeX 正文。',
            },
          ],
        });
        continue;
      }
      const localEmpty = options.localEmptyNames?.has(name) === true;
      const result = await loadOne(env, name, loadSource, githubMirrorUrl);
      if (localEmpty && result.entries) {
        result.diagnostics.unshift({
          name,
          code: 'GEOSITE_INLINE_LOCAL_EMPTY_FALLBACK',
          severity: 'warning',
          message: 'GeoSite ' + name + ' 的本地来源没有可用规则，已改用上游 MetaCubeX 正文内联。',
        });
      }
      results.set(name, result);
    }
  });
  await Promise.all(workers);

  // Deterministic output order regardless of which fetch finished first.
  for (const name of valid) {
    const result = results.get(name);
    if (!result) continue;
    if (result.entries) rules.set(name, result.entries);
    for (const item of result.diagnostics) diagnostics.push(item);
  }
  return { rules, diagnostics };
}

/**
 * Report codes reuse the existing compatibility vocabulary so every client UI keeps rendering the
 * report without a new mapping:
 * - a body that could not be produced is an `INLINE_PAYLOAD_UNAVAILABLE` error, because a full
 *   config that only carries a comment placeholder must never look like a success;
 * - a stale or partial body is a `PARTIAL_GEOSITE_SUPPORT` warning that keeps the reason and the
 *   cache timestamp visible;
 * - a denied local source keeps the permission vocabulary (`RULESET_ACCESS_DENIED` + `error`), so a
 *   public delivery is a real 403 instead of a 200 that silently lost the rules.
 */
export type GeositeInlineReportCode = 'INLINE_PAYLOAD_UNAVAILABLE' | 'PARTIAL_GEOSITE_SUPPORT';

export type GeositeInlineReportItem = CompatibilityItem;

/**
 * Maps prep diagnostics onto compiler compatibility items so a stale, partial or missing inline
 * body is visible in the compiled report instead of being silently swallowed by the caller.
 */
export function geositeInlineReportItems(
  diagnostics: readonly GeositeInlineDiagnostic[] | undefined,
): GeositeInlineReportItem[] {
  if (!diagnostics || diagnostics.length === 0) return [];
  const items: GeositeInlineReportItem[] = [];
  for (const item of diagnostics) {
    const location = { providerId: 'geosite-hosted:' + item.name };
    if (item.code === 'GEOSITE_INLINE_UPSTREAM_UNAVAILABLE' || item.code === 'GEOSITE_INLINE_UNSAFE_NAME') {
      items.push({
        code: 'INLINE_PAYLOAD_UNAVAILABLE',
        severity: 'error',
        message: item.message,
        location,
      });
      continue;
    }
    if (item.code === 'GEOSITE_INLINE_ACCESS_DENIED') {
      // A denial is a permission verdict, never an empty source: keep the report code the delivery
      // gate turns into 403/FORBIDDEN instead of an ordinary 409 conflict.
      items.push({
        code: 'RULESET_ACCESS_DENIED',
        severity: 'error',
        message: item.message,
        location,
      });
      continue;
    }
    if (item.code === 'GEOSITE_INLINE_STALE_SOURCE') {
      items.push({
        code: 'PARTIAL_GEOSITE_SUPPORT',
        severity: 'warning',
        message: item.message,
        location,
      });
      continue;
    }
    if (
      item.code === 'GEOSITE_INLINE_PARTIAL_SOURCE' ||
      item.code === 'GEOSITE_INLINE_LOCAL_EMPTY_AUTHORITATIVE' ||
      item.code === 'GEOSITE_INLINE_LOCAL_EMPTY_FALLBACK' ||
      item.code === 'GEOSITE_INLINE_UNSUPPORTED_RULE'
    ) {
      items.push({
        code: 'PARTIAL_GEOSITE_SUPPORT',
        severity: 'warning',
        message: item.message,
        location,
      });
    }
  }
  return items;
}

const GEOSITE_PROVIDER_PREFIXES = ['geosite-hosted:', 'geosite-'] as const;

/** Recovers the GeoSite name from either the planner or the prep provider id. */
function geositeNameFromProviderId(providerId: string | undefined): string | null {
  if (!providerId) return null;
  for (const prefix of GEOSITE_PROVIDER_PREFIXES) {
    if (!providerId.startsWith(prefix)) continue;
    const name = providerId.slice(prefix.length).trim().toLowerCase();
    if (name) return name;
  }
  return null;
}

/**
 * Appends the prep diagnostics to a compiled report without duplicating a diagnosis the compilers
 * already produced for the same GeoSite (they emit `INLINE_PAYLOAD_UNAVAILABLE` themselves when a
 * body is missing). Mutates and returns `items` so callers can pass `report.items` directly.
 *
 * Severity is never downgraded by an existing entry: when the compilers already reported the same
 * GeoSite as `INLINE_PAYLOAD_UNAVAILABLE` but only as a warning (a placeholder that still let the
 * compile "succeed"), a prep-level `error` upgrades that item in place. Otherwise a full config
 * that ships an HTTP-200 body with nothing but a comment would keep looking like a success.
 */
export function mergeGeositeInlineReportItems(
  items: CompatibilityItem[],
  diagnostics: readonly GeositeInlineDiagnostic[] | undefined,
): CompatibilityItem[] {
  const mapped = geositeInlineReportItems(diagnostics);
  if (mapped.length === 0) return items;

  const seen = new Set(items.map(reportItemKey));

  for (const item of mapped) {
    const name = geositeNameFromProviderId(item.location?.providerId);
    if (item.code === 'INLINE_PAYLOAD_UNAVAILABLE' && name) {
      const existingIdx = items.findIndex(
        (existing) =>
          existing.code === 'INLINE_PAYLOAD_UNAVAILABLE' &&
          geositeNameFromProviderId(existing.location?.providerId) === name,
      );
      if (existingIdx >= 0) {
        const existing = items[existingIdx];
        if (existing && existing.severity !== 'error') {
          // Keep the provider location, replace the placeholder message with the real cause.
          items[existingIdx] = { ...existing, severity: 'error', message: item.message };
          seen.add(reportItemKey(items[existingIdx] as CompatibilityItem));
        }
        continue;
      }
    }
    const key = reportItemKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  return items;
}

/** Stable identity for report de-duplication: same code, severity and provider location. */
function reportItemKey(item: CompatibilityItem): string {
  return [item.code, item.severity, item.location?.providerId ?? ''].join('|');
}
