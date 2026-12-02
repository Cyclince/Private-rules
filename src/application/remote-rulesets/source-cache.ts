import { parseDocument } from 'yaml';
import { createRepositories } from '../../data/repositories';
import {
  REMOTE_RULESET_MAX_ENTRY_BYTES,
  REMOTE_RULESET_STALE_GRACE_MS,
  remoteRulesetUrlHash,
  type RemoteRulesetCacheRepository,
  type RemoteRulesetCacheRow,
} from '../../data/repositories/remote-ruleset-cache';
import { safeFetchText, validateRemoteSourceUrl, type DnsResolver } from '../../infrastructure/http/fetch';
import { AppError, isAppError } from '../../shared/errors';
import type { Env } from '../../types';
import type { DatabasePort } from '../ports/database';

/** Design §9: text/yaml sources are fetched at most once per 12 hours unless forced. */
export const REMOTE_SOURCE_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
/** Design §9: hard upstream body cap. safeFetch enforces it while streaming UTF-8 bytes. */
export const REMOTE_SOURCE_MAX_CONTENT_BYTES = 5 * 1024 * 1024;
export const REMOTE_SOURCE_FETCH_TIMEOUT_MS = 15_000;
export const REMOTE_SOURCE_MAX_REDIRECTS = 3;
export const REMOTE_SOURCE_DEFAULT_CONCURRENCY = 2;
export const REMOTE_SOURCE_MAX_CONCURRENCY = 6;
const YAML_ALIAS_LIMIT = 50;

export type RemoteSourceFormat = 'yaml' | 'text';
export type RemoteSourceCacheStatus = 'HIT' | 'MISS' | 'REVALIDATED' | 'STALE' | 'BYPASS_SIZE';

export type RemoteSourceErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_URL'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_HTTP_ERROR'
  | 'UPSTREAM_HTML_ERROR'
  | 'UPSTREAM_EMPTY_CONTENT'
  | 'UPSTREAM_INVALID_YAML'
  | 'UPSTREAM_INVALID_TEXT'
  | 'UPSTREAM_BINARY_CONTENT'
  | 'UPSTREAM_TOO_LARGE'
  | 'UPSTREAM_REDIRECT_REJECTED'
  | 'UPSTREAM_DNS_FAILED'
  | 'UPSTREAM_BLOCKED_ADDRESS'
  | 'UPSTREAM_NOT_MODIFIED_WITHOUT_CACHE'
  | 'UPSTREAM_FAILED'
  | 'CACHE_IDENTITY_MISMATCH'
  | 'ABORTED'
  | 'INTERNAL';

export type RemoteSourceWarningCode = 'STALE_FALLBACK' | 'CACHE_BYPASS_SIZE' | 'CACHE_FAILURE_RECORD_FAILED';

export type RemoteRulesetSourceInput = {
  url: string;
  format: RemoteSourceFormat;
  force?: boolean;
};

/**
 * Internal-only seams. They must never be populated from an HTTP request body or query.
 * `now` keeps tests deterministic; `fetchImpl`/`resolveDns` are the only network stubs.
 */
export type RemoteRulesetSourceOptions = {
  now?: number;
  fetchImpl?: typeof fetch;
  resolveDns?: DnsResolver;
  /** Caller cancellation is local to that caller and never aborts a shared in-flight fetch. */
  signal?: AbortSignal;
  /** Internal throttle hint; clamped to 1..6. Production uses the default of 2. */
  concurrency?: number;
};

export type RemoteRulesetSourceResult = {
  rawContent: string;
  format: RemoteSourceFormat;
  /** SHA-256 of the normalized URL (fragment removed, query preserved). */
  sourceHash: string;
  contentHash: string;
  etag?: string;
  cacheStatus: RemoteSourceCacheStatus;
  successAt: string;
  /** Null for BYPASS_SIZE because the body was intentionally not written to D1/SQLite. */
  expiresAt: string | null;
  warnings: RemoteSourceWarningCode[];
  /** Present when STALE content was served after a failed revalidation. */
  upstreamErrorCode?: RemoteSourceErrorCode;
};

type ContentValidationFailure = {
  ok: false;
  code:
    | 'UPSTREAM_HTML_ERROR'
    | 'UPSTREAM_EMPTY_CONTENT'
    | 'UPSTREAM_INVALID_YAML'
    | 'UPSTREAM_INVALID_TEXT'
    | 'UPSTREAM_BINARY_CONTENT';
};

type FetchFailure = { code: RemoteSourceErrorCode; details?: Record<string, unknown> };

const HASH_PATTERN = /^[a-f0-9]{64}$/;
const HEADER_VALUE_PATTERN = /^[\x20-\x7e]+$/;

function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  return crypto.subtle
    .digest('SHA-256', bytes)
    .then((digest) => Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(''));
}

function sourceError(code: RemoteSourceErrorCode, message: string, details: Record<string, unknown> = {}): AppError {
  const group =
    code === 'INVALID_INPUT' || code === 'INVALID_URL' || code === 'UPSTREAM_BLOCKED_ADDRESS'
      ? 'VALIDATION_FAILED'
      : code === 'CACHE_IDENTITY_MISMATCH' || code === 'INTERNAL'
        ? 'INTERNAL'
        : 'UPSTREAM_FAILED';
  return new AppError(group, message, { sourceErrorCode: code, ...details });
}

function errorMessage(code: RemoteSourceErrorCode): string {
  switch (code) {
    case 'INVALID_INPUT':
    case 'INVALID_URL':
      return '远程规则源 URL 或格式无效。';
    case 'UPSTREAM_TIMEOUT':
      return '远程规则源请求超时。';
    case 'UPSTREAM_HTTP_ERROR':
      return '远程规则源返回了非成功状态。';
    case 'UPSTREAM_HTML_ERROR':
      return '远程规则源返回了 HTML/XML 错误页。';
    case 'UPSTREAM_EMPTY_CONTENT':
      return '远程规则源内容为空或仅包含注释。';
    case 'UPSTREAM_INVALID_YAML':
      return '远程 YAML 规则源格式无效。';
    case 'UPSTREAM_INVALID_TEXT':
      return '远程规则源不是可用的文本规则集。';
    case 'UPSTREAM_BINARY_CONTENT':
      return '远程规则源包含二进制内容。';
    case 'UPSTREAM_TOO_LARGE':
      return '远程规则源超过大小限制。';
    case 'UPSTREAM_REDIRECT_REJECTED':
      return '远程规则源重定向被拒绝或次数超限。';
    case 'UPSTREAM_DNS_FAILED':
      return '无法解析远程规则源域名。';
    case 'UPSTREAM_BLOCKED_ADDRESS':
      return '远程规则源地址被 SSRF 安全策略拒绝。';
    case 'UPSTREAM_NOT_MODIFIED_WITHOUT_CACHE':
      return '上游返回 304，但没有可复用的缓存正文。';
    case 'CACHE_IDENTITY_MISMATCH':
      return '规则集缓存身份校验失败。';
    case 'ABORTED':
      return '远程规则源请求已取消。';
    case 'INTERNAL':
      return '远程规则源处理失败。';
    default:
      return '远程规则源请求失败。';
  }
}

function classifyFetchError(error: unknown): FetchFailure {
  if (isAppError(error)) {
    if (/超时/.test(error.message)) return { code: 'UPSTREAM_TIMEOUT' };
    if (/大小限制/.test(error.message)) return { code: 'UPSTREAM_TOO_LARGE' };
    if (/SSRF/.test(error.message)) return { code: 'UPSTREAM_BLOCKED_ADDRESS' };
    if (/解析/.test(error.message)) return { code: 'UPSTREAM_DNS_FAILED' };
    if (/重定向/.test(error.message)) return { code: 'UPSTREAM_REDIRECT_REJECTED' };
  }
  return { code: 'UPSTREAM_FAILED' };
}

function safeHeaderValue(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  return HEADER_VALUE_PATTERN.test(trimmed) ? trimmed : undefined;
}

function hasUsableBody(row: RemoteRulesetCacheRow | null): row is RemoteRulesetCacheRow & { rawContent: string } {
  return Boolean(row && typeof row.rawContent === 'string' && row.rawContent.length > 0);
}

function isFresh(row: RemoteRulesetCacheRow | null, nowMs: number): boolean {
  if (!hasUsableBody(row) || !row.lastSuccessAt || !row.expiresAt || !HASH_PATTERN.test(row.contentHash ?? '')) {
    return false;
  }
  const expiresAtMs = Date.parse(row.expiresAt);
  return Number.isFinite(expiresAtMs) && nowMs < expiresAtMs;
}

function looksLikeMarkup(content: string): boolean {
  const head = content.trimStart().slice(0, 512);
  return /^<\s*(?:!--|\?[a-z]+|![a-z]+|[a-z][\w:-]*)/i.test(head);
}

function stripBom(content: string): string {
  return content.replace(/^\uFEFF/, '');
}

function isCommentOnlyRule(text: string): boolean {
  const trimmed = stripBom(text).trim();
  return !trimmed || trimmed.startsWith('#') || trimmed.startsWith(';') || trimmed.startsWith('//');
}

function validateTextContent(rawContent: string): ContentValidationFailure | { ok: true } {
  const content = stripBom(rawContent);
  if (!content.trim()) return { ok: false, code: 'UPSTREAM_EMPTY_CONTENT' };
  if (content.includes('\u0000')) return { ok: false, code: 'UPSTREAM_BINARY_CONTENT' };
  if (looksLikeMarkup(content)) return { ok: false, code: 'UPSTREAM_HTML_ERROR' };
  const hasRuleLine = content.split(/\r?\n/).some((line) => {
    const text = line.replace(/^\uFEFF/, '').trim();
    return Boolean(text) && !text.startsWith('#') && !text.startsWith(';') && !text.startsWith('//');
  });
  return hasRuleLine ? { ok: true } : { ok: false, code: 'UPSTREAM_EMPTY_CONTENT' };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateYamlContent(rawContent: string): ContentValidationFailure | { ok: true } {
  const content = stripBom(rawContent).trim();
  if (!content) return { ok: false, code: 'UPSTREAM_EMPTY_CONTENT' };
  if (content.includes('\u0000')) return { ok: false, code: 'UPSTREAM_BINARY_CONTENT' };
  if (looksLikeMarkup(content)) return { ok: false, code: 'UPSTREAM_HTML_ERROR' };

  let document: ReturnType<typeof parseDocument>;
  try {
    document = parseDocument(content, { uniqueKeys: true, prettyErrors: false });
  } catch {
    return { ok: false, code: 'UPSTREAM_INVALID_YAML' };
  }
  if (document.errors.length > 0) return { ok: false, code: 'UPSTREAM_INVALID_YAML' };

  let root: unknown;
  try {
    root = document.toJS({ maxAliasCount: YAML_ALIAS_LIMIT });
  } catch {
    return { ok: false, code: 'UPSTREAM_INVALID_YAML' };
  }
  if (!isPlainRecord(root) || !Object.prototype.hasOwnProperty.call(root, 'payload')) {
    return { ok: false, code: 'UPSTREAM_INVALID_YAML' };
  }
  const payload = root.payload;
  if (!Array.isArray(payload) || payload.length === 0) {
    return { ok: false, code: 'UPSTREAM_INVALID_YAML' };
  }
  const items: unknown[] = payload;
  if (items.some((item) => typeof item !== 'string' || item.trim().length === 0)) {
    return { ok: false, code: 'UPSTREAM_INVALID_YAML' };
  }
  // A payload made only of comments/blank markers is not a rule set; do not replace last-good data.
  if (items.every((item) => typeof item === 'string' && isCommentOnlyRule(item))) {
    return { ok: false, code: 'UPSTREAM_EMPTY_CONTENT' };
  }
  return { ok: true };
}

function validateRemoteContent(
  rawContent: string,
  format: RemoteSourceFormat,
): ContentValidationFailure | { ok: true } {
  return format === 'yaml' ? validateYamlContent(rawContent) : validateTextContent(rawContent);
}

class FetchLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async acquire(): Promise<() => void> {
    if (this.active < this.limit) {
      this.active += 1;
      return this.release;
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.active += 1;
        resolve(this.release);
      });
    });
  }

  private release = (): void => {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  };
}

const limiters = new Map<number, FetchLimiter>();

function limiterFor(requested?: number): FetchLimiter {
  const safe = Number.isSafeInteger(requested) ? (requested as number) : REMOTE_SOURCE_DEFAULT_CONCURRENCY;
  const clamped = Math.min(REMOTE_SOURCE_MAX_CONCURRENCY, Math.max(1, safe));
  let limiter = limiters.get(clamped);
  if (!limiter) {
    limiter = new FetchLimiter(clamped);
    limiters.set(clamped, limiter);
  }
  return limiter;
}

/** Keyed by the database object, so two D1/SQLite instances can never share a request or body. */
const flightsByDatabase = new WeakMap<DatabasePort, Map<string, Promise<RemoteRulesetSourceResult>>>();

function singleFlight(
  database: DatabasePort,
  key: string,
  task: () => Promise<RemoteRulesetSourceResult>,
): Promise<RemoteRulesetSourceResult> {
  let flights = flightsByDatabase.get(database);
  if (!flights) {
    flights = new Map();
    flightsByDatabase.set(database, flights);
  }
  const existing = flights.get(key);
  if (existing) return existing;
  const flight: Promise<RemoteRulesetSourceResult> = task().finally(() => {
    if (flights?.get(key) === flight) flights.delete(key);
  });
  flights.set(key, flight);
  return flight;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw sourceError('ABORTED', errorMessage('ABORTED'));
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(sourceError('ABORTED', errorMessage('ABORTED')));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      cleanup();
      reject(sourceError('ABORTED', errorMessage('ABORTED')));
    };
    const cleanup = (): void => signal.removeEventListener('abort', onAbort);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

export async function loadRemoteRulesetSource(
  env: Env,
  input: RemoteRulesetSourceInput,
  options: RemoteRulesetSourceOptions = {},
): Promise<RemoteRulesetSourceResult> {
  throwIfAborted(options.signal);
  if (input?.format !== 'yaml' && input?.format !== 'text') {
    throw sourceError('INVALID_INPUT', errorMessage('INVALID_INPUT'));
  }
  if (typeof input.url !== 'string') throw sourceError('INVALID_INPUT', errorMessage('INVALID_INPUT'));

  let normalizedUrl: string;
  try {
    normalizedUrl = validateRemoteSourceUrl(input.url);
  } catch {
    throw sourceError('INVALID_URL', errorMessage('INVALID_URL'));
  }

  const nowMs = options.now ?? Date.now();
  if (!Number.isFinite(nowMs)) throw sourceError('INTERNAL', errorMessage('INTERNAL'));
  const nowIso = new Date(nowMs).toISOString();
  const format = input.format;
  const sourceHash = await remoteRulesetUrlHash(normalizedUrl);
  const cache = createRepositories(env.DB).remoteRulesetCache as RemoteRulesetCacheRepository;
  const row = await cache.findByUrlHash(sourceHash);
  if (row && row.url !== normalizedUrl) {
    throw sourceError('CACHE_IDENTITY_MISMATCH', errorMessage('CACHE_IDENTITY_MISMATCH'));
  }
  const oldRow = row?.format === format ? row : null;

  throwIfAborted(options.signal);
  if (input.force !== true && isFresh(oldRow, nowMs)) {
    const rawContent = oldRow?.rawContent ?? '';
    return {
      rawContent,
      format,
      sourceHash,
      contentHash: oldRow?.contentHash ?? (await sha256Hex(rawContent)),
      etag: oldRow?.etag ?? undefined,
      cacheStatus: 'HIT',
      successAt: oldRow?.lastSuccessAt ?? nowIso,
      expiresAt: oldRow?.expiresAt ?? null,
      warnings: [],
    };
  }

  const flight = singleFlight(env.DB, `${sourceHash}:${format}`, () =>
    fetchAndStore({
      cache,
      normalizedUrl,
      sourceHash,
      format,
      nowMs,
      nowIso,
      oldRow,
      options,
    }),
  );
  return raceWithAbort(flight, options.signal);
}

type FetchContext = {
  cache: RemoteRulesetCacheRepository;
  normalizedUrl: string;
  sourceHash: string;
  format: RemoteSourceFormat;
  nowMs: number;
  nowIso: string;
  oldRow: RemoteRulesetCacheRow | null;
  options: RemoteRulesetSourceOptions;
};

async function fetchAndStore(context: FetchContext): Promise<RemoteRulesetSourceResult> {
  const { cache, normalizedUrl, sourceHash, format, nowMs, nowIso, oldRow, options } = context;

  const fetchOnce = async (etag: string | undefined) => {
    const headers: Record<string, string> = {
      accept: 'application/yaml, text/yaml, text/plain, */*',
    };
    const safeEtag = safeHeaderValue(etag);
    if (safeEtag) headers['if-none-match'] = safeEtag;
    const release = await limiterFor(options.concurrency).acquire();
    try {
      return await safeFetchText(normalizedUrl, {
        method: 'GET',
        headers,
        timeoutMs: REMOTE_SOURCE_FETCH_TIMEOUT_MS,
        maxBytes: REMOTE_SOURCE_MAX_CONTENT_BYTES,
        maxRedirects: REMOTE_SOURCE_MAX_REDIRECTS,
        fetchImpl: options.fetchImpl,
        resolveDns: options.resolveDns,
      });
    } finally {
      release();
    }
  };

  const fail = async (
    code: RemoteSourceErrorCode,
    details: Record<string, unknown> = {},
  ): Promise<RemoteRulesetSourceResult> => {
    let recordFailed = false;
    try {
      await cache.recordFailure({
        urlHash: sourceHash,
        url: normalizedUrl,
        format,
        fetchedAt: nowIso,
        errorCode: code,
      });
    } catch {
      recordFailed = true;
    }
    const warnings: RemoteSourceWarningCode[] = recordFailed ? ['CACHE_FAILURE_RECORD_FAILED'] : [];
    const stale = await staleFallback(context, code, warnings);
    if (stale) return stale;
    throw sourceError(code, errorMessage(code), {
      sourceHash,
      ...details,
      ...(recordFailed ? { cacheWriteFailed: true } : {}),
    });
  };

  let response: Awaited<ReturnType<typeof safeFetchText>>;
  const conditionalEtag = hasUsableBody(oldRow) ? safeHeaderValue(oldRow.etag) : undefined;
  let sentIfNoneMatch = false;
  try {
    sentIfNoneMatch = Boolean(conditionalEtag);
    response = await fetchOnce(conditionalEtag);
    // A 304 is only useful with a previous body. Retry exactly once without the conditional header.
    if (response.status === 304 && !hasUsableBody(oldRow)) {
      sentIfNoneMatch = false;
      response = await fetchOnce(undefined);
    }
  } catch (error) {
    const failure = classifyFetchError(error);
    return fail(failure.code, failure.details);
  }

  const responseEtag = safeHeaderValue(response.headers.get('etag'));

  if (response.status === 304) {
    if (!hasUsableBody(oldRow)) {
      return fail('UPSTREAM_NOT_MODIFIED_WITHOUT_CACHE', { retriedWithoutConditionalHeader: true });
    }
    // Renewing old bytes is only valid when the request actually carried a usable validator.
    if (!sentIfNoneMatch) {
      return fail('UPSTREAM_NOT_MODIFIED_WITHOUT_CACHE', { unsolicitedNotModified: true });
    }
    const rawContent = oldRow.rawContent;
    const contentHash = await sha256Hex(rawContent);
    const etag = responseEtag ?? oldRow.etag ?? undefined;
    const expiresAt = new Date(nowMs + REMOTE_SOURCE_CACHE_TTL_MS).toISOString();
    await cache.upsertSuccess({
      urlHash: sourceHash,
      url: normalizedUrl,
      format,
      rawContent,
      etag,
      fetchedAt: nowIso,
      expiresAt,
    });
    return {
      rawContent,
      format,
      sourceHash,
      contentHash,
      ...(etag ? { etag } : {}),
      cacheStatus: 'REVALIDATED',
      successAt: nowIso,
      expiresAt,
      warnings: [],
    };
  }

  if (response.status !== 200) {
    // 206/2xx partial or otherwise non-200 bodies must never replace a complete cached rule set.
    return fail('UPSTREAM_HTTP_ERROR', { httpStatus: response.status });
  }

  const rawContent = response.text;
  const byteSize = new TextEncoder().encode(rawContent).byteLength;
  if (byteSize > REMOTE_SOURCE_MAX_CONTENT_BYTES) {
    return fail('UPSTREAM_TOO_LARGE', { byteSize, limitBytes: REMOTE_SOURCE_MAX_CONTENT_BYTES });
  }
  const validation = validateRemoteContent(rawContent, format);
  if (!validation.ok) return fail(validation.code, { byteSize });

  const contentHash = await sha256Hex(rawContent);
  if (byteSize > REMOTE_RULESET_MAX_ENTRY_BYTES) {
    // Valid but too large for one D1 row. Replace any older body with a timestamp marker so a
    // later call can never mistake that body for a fresh copy, while a genuinely newer success
    // (possibly written by another instance) is preserved. The marker also prevents an older
    // in-flight request from writing its stale body after this oversized response.
    await cache.invalidateOversized({
      urlHash: sourceHash,
      url: normalizedUrl,
      format,
      fetchedAt: nowIso,
    });
    return {
      rawContent,
      format,
      sourceHash,
      contentHash,
      ...(responseEtag ? { etag: responseEtag } : {}),
      cacheStatus: 'BYPASS_SIZE',
      successAt: nowIso,
      expiresAt: null,
      warnings: ['CACHE_BYPASS_SIZE'],
    };
  }

  const expiresAt = new Date(nowMs + REMOTE_SOURCE_CACHE_TTL_MS).toISOString();
  await cache.upsertSuccess({
    urlHash: sourceHash,
    url: normalizedUrl,
    format,
    rawContent,
    etag: responseEtag,
    fetchedAt: nowIso,
    expiresAt,
  });
  return {
    rawContent,
    format,
    sourceHash,
    contentHash,
    ...(responseEtag ? { etag: responseEtag } : {}),
    cacheStatus: 'MISS',
    successAt: nowIso,
    expiresAt,
    warnings: [],
  };
}

/**
 * Serves the last successful body only inside the repository's 48h grace window.
 * The boundary is strict: at exactly `expiresAt + 48h` the row is no longer stale-usable,
 * matching `RemoteRulesetCacheRepository.pruneExpired`.
 */
async function staleFallback(
  context: FetchContext,
  upstreamErrorCode: RemoteSourceErrorCode,
  warnings: RemoteSourceWarningCode[],
): Promise<RemoteRulesetSourceResult | null> {
  const { oldRow, sourceHash, format, nowMs } = context;
  if (!hasUsableBody(oldRow) || !oldRow.lastSuccessAt || !oldRow.expiresAt) return null;
  const expiresAtMs = Date.parse(oldRow.expiresAt);
  const successAtMs = Date.parse(oldRow.lastSuccessAt);
  if (!Number.isFinite(expiresAtMs) || !Number.isFinite(successAtMs)) return null;
  if (nowMs >= expiresAtMs + REMOTE_RULESET_STALE_GRACE_MS) return null;

  const rawContent = oldRow.rawContent;
  return {
    rawContent,
    format,
    sourceHash,
    contentHash: await sha256Hex(rawContent),
    ...(oldRow.etag ? { etag: oldRow.etag } : {}),
    cacheStatus: 'STALE',
    // Never advance these on a failed retry.
    successAt: oldRow.lastSuccessAt,
    expiresAt: oldRow.expiresAt,
    warnings: [...warnings, 'STALE_FALLBACK'],
    upstreamErrorCode,
  };
}
