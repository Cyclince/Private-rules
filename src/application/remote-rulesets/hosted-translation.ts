import { selectTemplateRuleOutput } from '../../domain/templates/rule-output';
import { buildMetacubexGeositeListUrl } from '../../builtin/catalog-migration';
import { createRepositories } from '../../data/repositories';
import { remoteRulesetUrlHash } from '../../data/repositories/remote-ruleset-cache';
import { translateRemoteRulesetContent } from '../../domain/formatters/remote-ruleset-translator';
import type { AppCard, CatalogEntry, RemoteRuleBehavior, RemoteRuleFormat } from '../../shared/schemas/card';
import type { TemplateBody, TemplateRecord } from '../../shared/schemas/template';
import {
  resolveEquivalentRuleset,
  type EquivalentRulesetFormat,
  type TextRulesetFormat,
} from '../../domain/templates/ruleset-equivalents';
import { emitsRulesForCardInTemplate } from '../../domain/templates/compilers/card-policy';
import { resolveTemplateCards } from '../../domain/templates/model';
import { validateRemoteSourceUrl, type DnsResolver } from '../../infrastructure/http/fetch';
import { rewriteGithubUrl } from '../../lib/github-mirror';
import { SUPPORTED_TEMPLATE_CLIENTS, type TemplateClientId } from '../../shared/clients';
import { isAppError } from '../../shared/errors';
import type { Env } from '../../types';
import { loadCardLookup } from '../cards';
import { loadCatalogIndexMap } from '../catalog';
import { loadResolvedBodyForPublication } from '../publications';
import { collectReferencedSources } from '../templates';
import {
  loadRemoteRulesetSource,
  type RemoteRulesetSourceResult,
  type RemoteSourceCacheStatus,
  type RemoteSourceWarningCode,
} from './source-cache';

const HASH_PATTERN = /^[a-f0-9]{64}$/;
const GEOSITE_NAME_PATTERN = /^[a-z0-9._!@+-]{1,64}$/i;
const GEOSITE_STABLE_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * Internal-only test seams. They are deliberately read from an in-process env field
 * (never from the URL, query, body, or headers) so a hosted request can never select
 * a different fetch implementation or DNS resolver.
 */
export type HostedTranslationOptions = {
  now?: number;
  fetchImpl?: typeof fetch;
  resolveDns?: DnsResolver;
};

const HOSTED_OPTIONS_ENV_KEY = 'HOSTED_REMOTE_RULESET_OPTIONS';

export function hostedTranslationOptionsFromEnv(env: Env): HostedTranslationOptions {
  const raw = (env as Env & { [HOSTED_OPTIONS_ENV_KEY]?: unknown })[HOSTED_OPTIONS_ENV_KEY];
  if (!raw || typeof raw !== 'object') return {};
  const record = raw as Record<string, unknown>;
  return {
    ...(typeof record.now === 'number' ? { now: record.now } : {}),
    ...(typeof record.fetchImpl === 'function' ? { fetchImpl: record.fetchImpl as typeof fetch } : {}),
    ...(typeof record.resolveDns === 'function' ? { resolveDns: record.resolveDns as DnsResolver } : {}),
  };
}

export type HostedSourceAccess = 'public' | 'token';

export type HostedRemoteClientFormat =
  'qx' | 'quantumult-x' | 'loon' | 'surge' | 'shadowrocket' | 'sing-box' | 'mihomo' | 'clash-classical' | 'stash';

const CLIENT_FORMAT_MAP: Readonly<Record<HostedRemoteClientFormat, TemplateClientId>> = {
  qx: 'quantumult-x',
  'quantumult-x': 'quantumult-x',
  loon: 'loon',
  surge: 'surge',
  shadowrocket: 'shadowrocket',
  'sing-box': 'sing-box',
  mihomo: 'mihomo',
  'clash-classical': 'mihomo',
  stash: 'stash',
};

type TextHostedSource = {
  kind: 'text';
  url: string;
  sourceFormat: TextRulesetFormat;
  sourceBehavior: RemoteRuleBehavior;
};

type BinaryHostedSource = {
  kind: 'binary';
  url: string;
  format: 'mrs' | 'srs';
  behavior: RemoteRuleBehavior;
};

type HostedSource = TextHostedSource | BinaryHostedSource;

export type IndexedHostedSource = {
  url: string;
  /** Present when this allowlisted URL can be fetched and translated as text/YAML. */
  sourceFormat?: TextRulesetFormat;
  sourceBehavior: RemoteRuleBehavior;
  /** Present when the matcher points directly at a binary ruleset that needs a text sibling. */
  binaryFormat?: 'mrs' | 'srs';
  /** Same URL registered with two different formats/behaviors is never served. */
  ambiguous: boolean;
};

export type AllowlistedRemoteSources = {
  /** Keyed by `remoteRulesetUrlHash(validateRemoteSourceUrl(url))`. */
  remoteSources: Map<string, IndexedHostedSource>;
  /** Lower-cased GeoSite names referenced by at least one published template. */
  geositeNames: Set<string>;
};

export type HostedRemoteRulesetResult =
  | {
      status: 'ok';
      content: string;
      contentType: string;
      etag: string;
      cacheStatus: RemoteSourceCacheStatus;
      keptCount: number;
      droppedCount: number;
      droppedTypes: string[];
      warnings: RemoteSourceWarningCode[];
    }
  | { status: 'not_found' }
  | { status: 'upstream_error'; errorCode: string };

export type HostedGeositeRulesetResult = HostedRemoteRulesetResult;

export type HostedGeositeFile = {
  file: string;
  name: string;
  client: TemplateClientId;
};

/**
 * Parses the two hosted GeoSite filename families. The name charset is intentionally
 * identical to MetaCubeX GeoSite names; anything else is not a hosted GeoSite file.
 */
export function parseHostedGeositeFileName(file: string): HostedGeositeFile | null {
  const json = /^geosite-([a-z0-9._!@+-]{1,64})-sing-box\.json$/i.exec(file);
  if (json?.[1]) {
    return { file, name: json[1].toLowerCase(), client: 'sing-box' };
  }
  const list = /^geosite-([a-z0-9._!@+-]{1,64})-(surge|loon|qx|shadowrocket)\.list$/i.exec(file);
  if (!list?.[1] || !list[2]) return null;
  const token = list[2].toLowerCase();
  const client: TemplateClientId = token === 'qx' ? 'quantumult-x' : (token as 'surge' | 'loon' | 'shadowrocket');
  return { file, name: list[1].toLowerCase(), client };
}

async function normalizeSourceUrl(rawUrl: string): Promise<string | null> {
  try {
    return validateRemoteSourceUrl(rawUrl);
  } catch {
    return null;
  }
}

function inferMatcherFormat(url: string): EquivalentRulesetFormat {
  const lower = url.toLowerCase();
  if (lower.endsWith('.mrs')) return 'mrs';
  if (lower.endsWith('.srs')) return 'srs';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  return 'text';
}

function asEquivalentFormat(format: RemoteRuleFormat | undefined, url: string): EquivalentRulesetFormat {
  return format ?? inferMatcherFormat(url);
}

async function addHostedSource(index: Map<string, IndexedHostedSource>, source: HostedSource): Promise<void> {
  let hash: string;
  try {
    hash = await remoteRulesetUrlHash(source.url);
  } catch {
    return;
  }
  const next: IndexedHostedSource =
    source.kind === 'text'
      ? {
          url: source.url,
          sourceFormat: source.sourceFormat,
          sourceBehavior: source.sourceBehavior,
          ambiguous: false,
        }
      : {
          url: source.url,
          binaryFormat: source.format,
          sourceBehavior: source.behavior,
          ambiguous: false,
        };
  const existing = index.get(hash);
  if (!existing) {
    index.set(hash, next);
    return;
  }
  if (
    existing.url !== next.url ||
    existing.sourceFormat !== next.sourceFormat ||
    existing.sourceBehavior !== next.sourceBehavior ||
    existing.binaryFormat !== next.binaryFormat
  ) {
    existing.ambiguous = true;
  }
}

function textSource(url: string, sourceFormat: TextRulesetFormat, sourceBehavior: RemoteRuleBehavior): HostedSource {
  return { kind: 'text', url, sourceFormat, sourceBehavior };
}

function binarySource(url: string, format: 'mrs' | 'srs', behavior: RemoteRuleBehavior): HostedSource {
  return { kind: 'binary', url, format, behavior };
}

/**
 * Registers a remote source and every same-repository sibling URL that a supported
 * client would need to translate from. Pure mapping only: no network I/O.
 */
async function indexRemoteUrl(
  index: Map<string, IndexedHostedSource>,
  rawUrl: string,
  behavior: RemoteRuleBehavior,
  declaredFormat: RemoteRuleFormat | undefined,
): Promise<void> {
  const url = await normalizeSourceUrl(rawUrl);
  if (!url) return;

  const format = asEquivalentFormat(declaredFormat, url);
  if (format === 'yaml' || format === 'text') {
    await addHostedSource(index, textSource(url, format, behavior));
  } else {
    await addHostedSource(index, binarySource(url, format, behavior));
  }

  for (const targetClient of SUPPORTED_TEMPLATE_CLIENTS) {
    let resolution: ReturnType<typeof resolveEquivalentRuleset>;
    try {
      resolution = resolveEquivalentRuleset({ url, behavior, format, targetClient });
    } catch {
      continue;
    }

    if (resolution.kind === 'translate') {
      const siblingUrl = await normalizeSourceUrl(resolution.sourceUrl);
      if (siblingUrl) {
        await addHostedSource(index, textSource(siblingUrl, resolution.sourceFormat, resolution.sourceBehavior));
      }
      continue;
    }

    if (resolution.kind === 'direct') {
      const siblingUrl = await normalizeSourceUrl(resolution.url);
      if (!siblingUrl) continue;
      if (resolution.format === 'yaml' || resolution.format === 'text') {
        await addHostedSource(index, textSource(siblingUrl, resolution.format, resolution.behavior));
      } else {
        await addHostedSource(index, binarySource(siblingUrl, resolution.format, resolution.behavior));
      }
    }
  }
}

function collectCardSources(
  body: TemplateBody,
  cards: Map<string, AppCard>,
  catalogIndex: Map<string, CatalogEntry>,
): { remote: Array<{ url: string; behavior: RemoteRuleBehavior; format?: RemoteRuleFormat }> } {
  const remote: Array<{ url: string; behavior: RemoteRuleBehavior; format?: RemoteRuleFormat }> = [];
  const resolvedCards = resolveTemplateCards(body, cards).cards;
  for (const card of resolvedCards) {
    // `hidden` alone must not drop a source: `ruleOnly` segment cards are hidden by design and may
    // be the only reference to a URL that other clients need hosted/translated. A fragment whose
    // target main card is missing or disabled is dropped by the compilers, so it must not keep
    // this URL allowlisted (and therefore fetchable) either.
    if (!emitsRulesForCardInTemplate(card, resolvedCards)) continue;
    for (const matcher of card.effective.matchers) {
      if (matcher.kind === 'remote') {
        remote.push({
          url: matcher.url,
          behavior: matcher.behavior,
          ...(matcher.format ? { format: matcher.format } : {}),
        });
        continue;
      }
      if (matcher.kind === 'catalog') {
        const entry = catalogIndex.get(matcher.entryId);
        if (!entry || entry.geosite?.trim() || entry.geoip?.trim()) continue;
        if (!entry.sourceUrl.trim()) continue;
        remote.push({
          url: entry.sourceUrl,
          behavior: entry.behavior ?? 'classical',
          ...(entry.format ? { format: entry.format } : {}),
        });
      }
    }
  }
  return { remote };
}

/**
 * Cache key suffix describing which template body a publication is compiled from.
 * Two publications of the same template may pin different snapshots, so the body and
 * card-lookup caches must be keyed by the pin, not only by the template ID.
 */
function publicationPinnedKey(publication: { pinnedSnapshotId?: string; pinnedVersion?: number }): string {
  if (publication.pinnedSnapshotId) return `snap:${publication.pinnedSnapshotId}`;
  if (publication.pinnedVersion !== undefined) return `v:${publication.pinnedVersion}`;
  return 'live';
}

/**
 * Reads every published template (optionally only `public` publications) and returns
 * the allowlisted remote-source hashes plus GeoSite names. The returned map is the
 * only source of truth for hosted serving: a hash/name absent here must never trigger
 * an outbound request (design §5.2 second layer / §9 anti-open-proxy).
 */
export async function collectAllowlistedRemoteSources(
  env: Env,
  access: HostedSourceAccess,
): Promise<AllowlistedRemoteSources> {
  const remoteSources = new Map<string, IndexedHostedSource>();
  const geositeNames = new Set<string>();
  const repos = createRepositories(env.DB);
  const publications = await repos.publications.listAll();
  if (publications.length === 0) return { remoteSources, geositeNames };

  const catalogIndex = await loadCatalogIndexMap(env);
  const templates = new Map<string, TemplateRecord | null>();
  const bodies = new Map<string, TemplateBody>();
  const cardMaps = new Map<string, Map<string, AppCard>>();

  for (const publication of publications) {
    if (access === 'public' && publication.access !== 'public') continue;

    let template = templates.get(publication.templateId);
    if (template === undefined) {
      template = await repos.templates.findById(publication.templateId);
      templates.set(publication.templateId, template);
    }
    if (!template) continue;

    // A pinned publication is delivered from its timestamped template snapshot, so the
    // allowlist must resolve the same body (C2b2). A pin whose snapshot was pruned fails
    // closed: the publication contributes nothing instead of falling back to the live
    // template, which would allowlist URLs no subscriber is actually served.
    const bodyKey = `${template.id}|${publicationPinnedKey(publication)}`;
    let body = bodies.get(bodyKey);
    if (!body) {
      try {
        body = (await loadResolvedBodyForPublication(env, template, publication)).resolvedBody;
      } catch {
        continue;
      }
      bodies.set(bodyKey, body);
    }

    let cards = cardMaps.get(bodyKey);
    if (!cards) {
      cards = await loadCardLookup(env, body);
      cardMaps.set(bodyKey, cards);
    }

    const effectiveBodies = new Map<string, TemplateBody>();
    for (const client of publication.clients) {
      const profile = body.ruleOutput?.profiles[client] === 'url-rulesets' ? 'url-rulesets' : 'base';
      if (effectiveBodies.has(profile)) continue;
      if (profile === 'base') {
        effectiveBodies.set(profile, body);
      } else {
        const selected = selectTemplateRuleOutput(body, client);
        if (!selected.items.some((item) => item.severity === 'error')) effectiveBodies.set(profile, selected.body);
      }
    }
    for (const effective of effectiveBodies.values()) {
      // Includes catalog entries and GeoSite sources introduced by enabled modules.
      const referenced = collectReferencedSources(effective, cards, catalogIndex);
      for (const name of referenced.geositeNames) {
        const normalized = name.trim().toLowerCase();
        if (normalized && GEOSITE_NAME_PATTERN.test(normalized)) geositeNames.add(normalized);
      }

      const { remote } = collectCardSources(effective, cards, catalogIndex);
      for (const item of remote) {
        await indexRemoteUrl(remoteSources, item.url, item.behavior, item.format);
      }
    }
  }

  return { remoteSources, geositeNames };
}

async function computeHostedEtag(content: string, contentType: string): Promise<string> {
  const payload = new TextEncoder().encode(`${contentType}\0${content}`);
  const digest = await crypto.subtle.digest('SHA-256', payload);
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `"${hex.slice(0, 32)}"`;
}

function applyMirror(url: string, mirrorUrl: string): string {
  const mirror = mirrorUrl.trim();
  if (!mirror) return url;
  try {
    return rewriteGithubUrl(url, mirror);
  } catch {
    return url;
  }
}

function stableErrorCode(error: unknown): string {
  if (isAppError(error) && error.details && typeof error.details === 'object') {
    const code = (error.details as Record<string, unknown>).sourceErrorCode;
    if (typeof code === 'string' && GEOSITE_STABLE_ERROR_CODE.test(code)) return code;
  }
  return 'UPSTREAM_FAILED';
}

async function loadAndTranslate(args: {
  env: Env;
  sourceUrl: string;
  sourceFormat: TextRulesetFormat;
  sourceBehavior: RemoteRuleBehavior;
  targetClient: TemplateClientId;
  options: HostedTranslationOptions;
}): Promise<HostedRemoteRulesetResult> {
  const { env, sourceUrl, sourceFormat, sourceBehavior, targetClient, options } = args;
  const settings = await createRepositories(env.DB).settings.getAll();
  const fetchUrl = applyMirror(sourceUrl, settings.githubMirrorUrl ?? '');

  let source: RemoteRulesetSourceResult;
  try {
    // The whitelist/identity decision is made on the normalized source URL above.
    // `loadRemoteRulesetSource` hashes the URL it actually fetches, so a mirror rewrite
    // gives that mirror URL its own cache identity; a mirror change therefore cannot
    // reuse another host's cached body or bypass the allowlist.
    source = await loadRemoteRulesetSource(env, { url: fetchUrl, format: sourceFormat }, options);
  } catch (error) {
    return { status: 'upstream_error', errorCode: stableErrorCode(error) };
  }

  const translated = translateRemoteRulesetContent({
    rawContent: source.rawContent,
    sourceFormat,
    sourceBehavior,
    targetClient,
    // QX intentionally stays two-segment for `[filter_remote]`; a source policy is never reused.
  });
  if (translated.status === 'error') {
    return { status: 'upstream_error', errorCode: translated.errorCode ?? 'TRANSLATION_FAILED' };
  }

  const etag = await computeHostedEtag(translated.content, translated.contentType);
  return {
    status: 'ok',
    content: translated.content,
    contentType: translated.contentType,
    etag,
    cacheStatus: source.cacheStatus,
    keptCount: translated.keptCount,
    droppedCount: translated.droppedCount,
    droppedTypes: translated.droppedTypes,
    warnings: source.warnings,
  };
}

/**
 * Resolves a whitelisted binary source to a same-repository text sibling that is also
 * whitelisted. The preferred client is tried first, then QX (which always receives a
 * `.list`/`.yaml` translation source from known repositories).
 */
async function resolveHostedBinarySibling(
  index: Map<string, IndexedHostedSource>,
  indexed: IndexedHostedSource,
  preferredClient: TemplateClientId,
): Promise<TextHostedSource | null> {
  const binaryFormat = indexed.binaryFormat;
  if (!binaryFormat) return null;
  const targets: TemplateClientId[] =
    preferredClient === 'quantumult-x' ? ['quantumult-x'] : [preferredClient, 'quantumult-x'];

  for (const targetClient of targets) {
    let resolution: ReturnType<typeof resolveEquivalentRuleset>;
    try {
      resolution = resolveEquivalentRuleset({
        url: indexed.url,
        behavior: indexed.sourceBehavior,
        format: binaryFormat,
        targetClient,
      });
    } catch {
      continue;
    }

    const candidateUrl =
      resolution.kind === 'translate'
        ? await normalizeSourceUrl(resolution.sourceUrl)
        : resolution.kind === 'direct' && (resolution.format === 'yaml' || resolution.format === 'text')
          ? await normalizeSourceUrl(resolution.url)
          : null;
    if (!candidateUrl) continue;

    let siblingHash: string;
    try {
      siblingHash = await remoteRulesetUrlHash(candidateUrl);
    } catch {
      continue;
    }
    const sibling = index.get(siblingHash);
    if (!sibling || sibling.ambiguous || !sibling.sourceFormat) continue;
    return {
      kind: 'text',
      url: sibling.url,
      sourceFormat: sibling.sourceFormat,
      sourceBehavior: sibling.sourceBehavior,
    };
  }

  return null;
}

/**
 * Serves a translated remote ruleset. The hash must belong to a URL referenced by a
 * published template; otherwise this returns `not_found` before any fetch. Binary
 * matcher URLs are resolved to a same-repository text sibling that is itself
 * allowlisted, never fetched directly.
 */
export async function serveHostedRemoteRuleset(
  env: Env,
  params: { hash: string; clientFormat: string; access: HostedSourceAccess },
  options: HostedTranslationOptions = {},
): Promise<HostedRemoteRulesetResult> {
  const hash = params.hash.trim();
  if (!HASH_PATTERN.test(hash)) return { status: 'not_found' };

  // `CLIENT_FORMAT_MAP` is a plain object, so a bare index would accept inherited members
  // (`toString`, `__proto__`, ...) as client formats and start an outbound fetch for them.
  const clientFormatKey = params.clientFormat.trim().toLowerCase();
  if (!Object.hasOwn(CLIENT_FORMAT_MAP, clientFormatKey)) return { status: 'not_found' };
  const targetClient = CLIENT_FORMAT_MAP[clientFormatKey as HostedRemoteClientFormat];
  if (!targetClient) return { status: 'not_found' };

  const allowlist = await collectAllowlistedRemoteSources(env, params.access);
  const indexed = allowlist.remoteSources.get(hash);
  if (!indexed || indexed.ambiguous) return { status: 'not_found' };

  let source: TextHostedSource;
  if (indexed.sourceFormat) {
    source = {
      kind: 'text',
      url: indexed.url,
      sourceFormat: indexed.sourceFormat,
      sourceBehavior: indexed.sourceBehavior,
    };
  } else {
    const sibling = await resolveHostedBinarySibling(allowlist.remoteSources, indexed, targetClient);
    if (!sibling) return { status: 'not_found' };
    source = sibling;
  }

  return loadAndTranslate({
    env,
    sourceUrl: source.url,
    sourceFormat: source.sourceFormat,
    sourceBehavior: source.sourceBehavior,
    targetClient,
    options,
  });
}

/**
 * On-demand GeoSite hosting (fixes C-03). Only names referenced by a published
 * template are fetched; an unlisted name returns `not_found` without any request.
 */
export async function serveHostedGeositeRuleset(
  env: Env,
  params: { file: string; access: HostedSourceAccess },
  options: HostedTranslationOptions = {},
): Promise<HostedGeositeRulesetResult> {
  const parsed = parseHostedGeositeFileName(params.file);
  if (!parsed) return { status: 'not_found' };

  const allowlist = await collectAllowlistedRemoteSources(env, params.access);
  if (!allowlist.geositeNames.has(parsed.name)) return { status: 'not_found' };

  const sourceUrl = buildMetacubexGeositeListUrl(parsed.name);
  return loadAndTranslate({
    env,
    sourceUrl,
    sourceFormat: 'text',
    sourceBehavior: 'domain',
    targetClient: parsed.client,
    options,
  });
}
