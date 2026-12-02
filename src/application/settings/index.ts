import { GEO_SOURCE_OVERRIDE_KEYS, type GeoSourceOverrideKey } from '../../builtin/geo-sources';
import { createRepositories } from '../../data/repositories';
import {
  BUILTIN_ICON_PACK_PRESETS,
  LIGE_ICON_PACK_SOURCE_URL,
  QURE_ICON_PACK_SOURCE_URL,
  listIconPackSourceUrls,
  parseIconPackPayload,
  resolveIconPackOrder,
} from '../../domain/templates';
import { safeFetch, safeFetchText } from '../../infrastructure/http/fetch';
import { redactString } from '../../infrastructure/logging/logger';
import { rewriteGithubUrl } from '../../lib/github-mirror';
import { AppError } from '../../shared/errors';
import type { Env } from '../../types';
import type { RuleSettings } from '../../types/domain-rules';

/**
 * Preset icon packs refreshed into `icon_pack_cache`. Qure is the 1.0.x default; lige is the
 * classified community pack. Extension packs stay user-configured URLs.
 */
export const PRESET_ICON_PACK_URLS = [QURE_ICON_PACK_SOURCE_URL, LIGE_ICON_PACK_SOURCE_URL];

export type CachedPackIcon = { name: string; url: string };
export type IconPackRefreshResult = { url: string; ok: boolean; count: number; error?: string; updatedAt: string };

export type IconPackRefreshOutcome = {
  skipped: boolean;
  results: IconPackRefreshResult[];
  /** Timestamp of the last refresh in which *every* pack succeeded (never a failed attempt). */
  updatedAt?: string;
  /** Moment this run started, so the UI can tell "last attempt" from "last success". */
  attemptedAt: string;
  okCount: number;
  failedCount: number;
};

export async function getSettings(env: Env): Promise<RuleSettings> {
  return createRepositories(env.DB).settings.getAll();
}

export async function saveSettings(env: Env, input: Partial<RuleSettings>): Promise<RuleSettings> {
  return createRepositories(env.DB).settings.save(input);
}

/** Result of the on-save HEAD reachability probe for one configured geo source address. */
export type GeoSourceCheck = {
  key: GeoSourceOverrideKey;
  url: string;
  ok: boolean;
  status?: number;
  error?: string;
};

const GEO_SOURCE_CHECK_TIMEOUT_MS = 8_000;

/**
 * `.mrs` / `.srs` bases point at a folder, so a HEAD would 404; probe one known-good file in it
 * (`cn` exists in both MetaCubeX branches) to answer the real question: can this base be fetched?
 */
function geoProbeUrl(key: GeoSourceOverrideKey, url: string): string {
  if (key === 'geoMihomoMrsBase') return `${url.replace(/\/+$/, '')}/geosite/cn.mrs`;
  if (key === 'geoSingboxSrsBase') return `${url.replace(/\/+$/, '')}/geosite/cn.srs`;
  return url;
}

type GeoCheckOptions = {
  githubMirrorUrl?: string;
  timeoutMs?: number;
  /** Test seam; production always uses the SSRF-safe `safeFetch`. */
  fetchImpl?: typeof fetch;
};

/**
 * One HEAD request per configured geo source address (design r3 §5.5.2), always through the
 * SSRF-safe client so private/internal targets are rejected before any socket is opened.
 * Unreachable addresses only produce warnings; saving is never blocked.
 */
export async function checkGeoSources(
  input: Partial<RuleSettings>,
  options: GeoCheckOptions = {},
): Promise<GeoSourceCheck[]> {
  const targets = GEO_SOURCE_OVERRIDE_KEYS.flatMap((key) => {
    const raw = typeof input[key] === 'string' ? input[key]!.trim() : '';
    if (!raw) return [];
    let url = geoProbeUrl(key, raw);
    const mirror = options.githubMirrorUrl?.trim() ?? '';
    if (mirror) {
      try {
        url = rewriteGithubUrl(raw, mirror);
      } catch {
        url = raw;
      }
    }
    return [{ key, url }];
  });

  return Promise.all(
    targets.map(async ({ key, url }): Promise<GeoSourceCheck> => {
      try {
        const response = await safeFetch(url, {
          method: 'HEAD',
          maxBytes: 1024,
          timeoutMs: options.timeoutMs ?? GEO_SOURCE_CHECK_TIMEOUT_MS,
          fetchImpl: options.fetchImpl,
        });
        return response.ok
          ? { key, url, ok: true, status: response.status }
          : { key, url, ok: false, status: response.status, error: `HTTP ${response.status}` };
      } catch (cause) {
        return {
          key,
          url,
          ok: false,
          error: redactString(cause instanceof Error ? cause.message : '网址检查失败').slice(0, 300),
        };
      }
    }),
  );
}

function readPackIcons(payload: unknown): CachedPackIcon[] {
  return parseIconPackPayload(payload);
}

function safeError(cause: unknown): string {
  return redactString(cause instanceof Error ? cause.message : '图标包更新失败').slice(0, 300);
}

async function refreshOne(env: Env, rawUrl: string, updatedAt: string): Promise<IconPackRefreshResult> {
  const { iconPacks } = createRepositories(env.DB);
  try {
    const response = await safeFetchText(rawUrl, {
      headers: { accept: 'application/json' },
      maxBytes: 5_000_000,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const icons = readPackIcons(JSON.parse(response.text));
    if (!icons.length) throw new Error('没有找到有效图标');
    await iconPacks.upsertSuccess(rawUrl, JSON.stringify(icons), icons.length, updatedAt);
    return { url: rawUrl, ok: true, count: icons.length, updatedAt };
  } catch (cause) {
    const error = safeError(cause);
    await iconPacks.upsertError(rawUrl, error, updatedAt);
    return { url: rawUrl, ok: false, count: 0, error, updatedAt };
  }
}

export async function refreshIconPacks(
  env: Env,
  force = false,
  currentTime = Date.now(),
): Promise<IconPackRefreshOutcome> {
  const settings = await getSettings(env);
  const attemptedAt = new Date(currentTime).toISOString();
  const intervalMs = settings.iconPackUpdateIntervalHours * 3_600_000;
  const lastUpdated = Date.parse(settings.iconPackLastUpdatedAt || '');
  const due = !Number.isFinite(lastUpdated) || currentTime - lastUpdated >= intervalMs;
  if (!force && (!settings.iconPackAutoUpdate || !due)) {
    return {
      skipped: true,
      results: [] as IconPackRefreshResult[],
      updatedAt: settings.iconPackLastUpdatedAt,
      attemptedAt,
      okCount: 0,
      failedCount: 0,
    };
  }
  const { iconPacks } = createRepositories(env.DB);
  // Disabled packs are not refreshed; custom URLs that duplicate a preset fold into it.
  const urls = listIconPackSourceUrls(settings);
  const results: IconPackRefreshResult[] = [];
  let deferredCount = 0;
  for (const url of urls) {
    // A failed run no longer advances the timestamp, so the automatic path decides per pack to avoid
    // hammering a broken (or a freshly refreshed) source on every scheduler tick.
    if (!force) {
      const cached = await iconPacks.findByUrl(url);
      const lastAttempt = Date.parse(cached?.updatedAt ?? '');
      if (cached && Number.isFinite(lastAttempt) && currentTime - lastAttempt < intervalMs) {
        deferredCount += 1;
        continue;
      }
    }
    results.push(await refreshOne(env, url, attemptedAt));
  }
  const failedResults = results.filter((result) => !result.ok);
  const allOk = urls.length > 0 && failedResults.length === 0 && deferredCount === 0;
  // Only a fully successful run moves the "last refreshed" marker, so a failure cannot masquerade
  // as a fresh cache; automatic runs keep retrying until then (with the per-pack backoff above).
  if (allOk) await saveSettings(env, { iconPackLastUpdatedAt: attemptedAt });
  return {
    skipped: false,
    results,
    updatedAt: allOk ? attemptedAt : settings.iconPackLastUpdatedAt,
    attemptedAt,
    okCount: results.length - failedResults.length,
    failedCount: failedResults.length,
  };
}

export async function getCachedIconPack(env: Env, rawUrl: string) {
  const settings = await getSettings(env);
  const allowed = new Set([
    ...BUILTIN_ICON_PACK_PRESETS.map((preset) => preset.sourceUrl),
    ...settings.customIconPackUrls,
    ...resolveIconPackOrder(settings).map((pack) => pack.sourceUrl),
  ]);
  if (!allowed.has(rawUrl)) throw new AppError('VALIDATION_FAILED', '图标包未配置。');
  const { iconPacks } = createRepositories(env.DB);
  let row = await iconPacks.findByUrl(rawUrl);
  if (!row?.payload) {
    await refreshOne(env, rawUrl, new Date().toISOString());
    row = await iconPacks.findByUrl(rawUrl);
  }
  if (!row?.payload) throw new AppError('UPSTREAM_FAILED', row?.lastError || '图标包尚未成功更新。');
  return {
    icons: JSON.parse(row.payload) as CachedPackIcon[],
    count: row.iconCount,
    status: row.lastStatus,
    updatedAt: row.updatedAt,
  };
}
