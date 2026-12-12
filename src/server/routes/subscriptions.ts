import { Hono } from 'hono';
import { compilePublicationDelivery, resolvePublicationDelivery } from '../../application/publications';
import {
  hostedTranslationOptionsFromEnv,
  parseHostedGeositeFileName,
  serveHostedGeositeRuleset,
  serveHostedRemoteRuleset,
} from '../../application/remote-rulesets';
import { getSubscriptionFile } from '../../application/rulesets';
import { recordPullDelivery } from '../../application/stats/pull-stats';
import { subscriptionFileCandidates } from '../../domain/formatters';
import { pullObjectIdForRulesetSlug, type PullObjectType } from '../../domain/stats/pull-identity';
import { createLogger } from '../../infrastructure/logging/logger';
import { safeFileName, tokenMatches } from '../../lib/auth';
import { json } from '../../lib/response';
import { AppError } from '../../shared/errors';
import { SUPPORTED_TEMPLATE_CLIENTS, TEMPLATE_CLIENTS } from '../../shared/clients';
import {
  computeSubscriptionEtag,
  matchCachedPublication,
  matchCachedSubscription,
  matchesIfNoneMatch,
  storeCachedPublication,
  storeCachedSubscription,
  SUBSCRIPTION_CACHE_CONTROL,
} from '../cache/subscription-cache';
import { externalBaseUrl, type AppBindings, type AppContext } from '../helpers';

const subscriptionLogger = createLogger({ component: 'subscription' });

/**
 * Counts a successful pull (200 or 304) without touching the response: the write
 * runs in the background and any failure is swallowed, so counting can never
 * slow down or change what a client receives (beta.4 W3b).
 */
function trackPull(c: AppContext, objectType: PullObjectType, objectId: string | null, notModified: boolean): void {
  if (!objectId) return;
  const task = recordPullDelivery(c.env, {
    objectType,
    objectId,
    userAgent: c.req.header('user-agent'),
    notModified,
  }).catch(() => undefined);
  if (c.env.BACKGROUND_TASKS) {
    c.env.BACKGROUND_TASKS.schedule(task);
  } else {
    void task;
  }
}

/** Rulesets are identified by the slug in their link, so cache hits need no extra query. */
function rulesetPullId(file: string): string | null {
  const candidate = subscriptionFileCandidates(file)[0];
  return candidate ? pullObjectIdForRulesetSlug(candidate.slug) : null;
}

function notModifiedResponse(etag: string): Response {
  return new Response(null, {
    status: 304,
    headers: {
      etag,
      'cache-control': SUBSCRIPTION_CACHE_CONTROL,
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}

type HostedResponseMeta = {
  etag: string;
  cacheStatus: string;
  keptCount: number;
  droppedCount: number;
  contentType?: string;
};

/** Public hosted outputs never expose the source URL or upstream body on failure. */
function hostedUpstreamError(errorCode: string): Response {
  return json(
    {
      ok: false,
      error: '上游规则集暂时不可用。',
      code: 'UPSTREAM_FAILED',
      details: { sourceErrorCode: errorCode },
    },
    { status: 502 },
  );
}

function hostedHeaders(meta: HostedResponseMeta): Record<string, string> {
  return {
    ...(meta.contentType ? { 'content-type': meta.contentType } : {}),
    'cache-control': SUBSCRIPTION_CACHE_CONTROL,
    etag: meta.etag,
    'x-robots-tag': 'noindex, nofollow',
    'x-cache': meta.cacheStatus,
    'x-rules-kept': String(meta.keptCount),
    'x-rules-dropped': String(meta.droppedCount),
  };
}

function hostedFileResponse(c: AppContext, meta: HostedResponseMeta, content: string): Response {
  if (matchesIfNoneMatch(c.req.header('if-none-match'), meta.etag)) {
    return new Response(null, { status: 304, headers: hostedHeaders({ ...meta, contentType: undefined }) });
  }
  return new Response(content, { status: 200, headers: hostedHeaders(meta) });
}

async function serveHostedRemote(
  c: AppContext,
  hash: string,
  clientFormat: string,
  access: 'public' | 'token',
): Promise<Response> {
  const result = await serveHostedRemoteRuleset(
    c.env,
    { hash, clientFormat, access },
    hostedTranslationOptionsFromEnv(c.env),
  );
  if (result.status === 'not_found') return c.notFound();
  if (result.status === 'upstream_error') return hostedUpstreamError(result.errorCode);
  return hostedFileResponse(c, result, result.content);
}

/**
 * Tries the on-demand GeoSite host (C-03). Returns 404 when the name is not
 * referenced by a published template, so callers keep their normal not-found path.
 */
async function tryHostedGeosite(c: AppContext, file: string, access: 'public' | 'token'): Promise<Response | null> {
  if (!parseHostedGeositeFileName(file)) return null;
  const result = await serveHostedGeositeRuleset(c.env, { file, access }, hostedTranslationOptionsFromEnv(c.env));
  if (result.status === 'not_found') return c.notFound();
  if (result.status === 'upstream_error') return hostedUpstreamError(result.errorCode);
  return hostedFileResponse(c, result, result.content);
}

async function serveSubscription(c: AppContext, file: string, access: 'public' | 'token', token?: string) {
  if (!safeFileName(file)) {
    // GeoSite names may contain characters safeFileName rejects (`@`, `!`, `+`).
    // The hosted parser is stricter than safeFileName, so it is safe to try it here.
    return (await tryHostedGeosite(c, file, access)) ?? c.notFound();
  }

  const ifNoneMatch = c.req.header('if-none-match');
  const pullId = rulesetPullId(file);
  const cached = await matchCachedSubscription(c.env, access, file, token);
  if (cached) {
    const cachedEtag = cached.headers.get('etag');
    if (cachedEtag && matchesIfNoneMatch(ifNoneMatch, cachedEtag)) {
      trackPull(c, 'ruleset', pullId, true);
      return notModifiedResponse(cachedEtag);
    }
    trackPull(c, 'ruleset', pullId, false);
    const headers = new Headers(cached.headers);
    return new Response(cached.body, { status: cached.status, headers });
  }

  const result = await getSubscriptionFile(c.env, file, access);
  if (!result) {
    return (await tryHostedGeosite(c, file, access)) ?? c.notFound();
  }

  if (result.skipped.length > 0) {
    subscriptionLogger.warn('skipped unsupported rules during formatting', {
      rulesetId: result.category.id,
      formatter: result.formatter.id,
      skippedCount: result.skipped.length,
      skippedTypes: [...new Set(result.skipped.map((item) => item.type))],
    });
  }

  const etag = await computeSubscriptionEtag(result.body, result.contentType);
  const response = new Response(result.body, {
    status: 200,
    headers: {
      'content-type': result.contentType,
      'cache-control': SUBSCRIPTION_CACHE_CONTROL,
      etag,
      'x-robots-tag': 'noindex, nofollow',
    },
  });

  await storeCachedSubscription(c.env, access, file, response, token, result.category.slug);

  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    trackPull(c, 'ruleset', pullId, true);
    return notModifiedResponse(etag);
  }
  trackPull(c, 'ruleset', pullId, false);
  return response;
}

async function servePublication(c: AppContext, slug: string, file: string, access: 'public' | 'token', token?: string) {
  if (!safeFileName(slug) || !safeFileName(file)) return c.notFound();

  const baseUrl = externalBaseUrl(c);
  const delivery = await resolvePublicationDelivery(c.env, {
    slug,
    file,
    access,
    token,
    baseUrl,
  });

  if (delivery.status === 'not_found') {
    return c.notFound();
  }
  if (delivery.status === 'unsupported_client') {
    return json(
      {
        ok: false,
        error: delivery.message,
        code: 'NOT_FOUND',
        details: { client: delivery.client, supportedClients: [...SUPPORTED_TEMPLATE_CLIENTS] },
      },
      { status: 404 },
    );
  }

  // Custom-node slots are inlined server-side exactly like airport snapshots, so the
  // snapshot freshness header applies to both kinds of node reference.
  const isBClassWithBindings =
    TEMPLATE_CLIENTS[delivery.client].nodeAccess === 'B' &&
    (delivery.bindingRows.length > 0 || delivery.customBindingRows.length > 0);
  const staleSlotIds = delivery.staleSlotIds ?? [];
  const hasStaleFromDelivery = staleSlotIds.length > 0;

  const ifNoneMatch = c.req.header('if-none-match');
  if (!hasStaleFromDelivery) {
    const cached = await matchCachedPublication(c.env, delivery.cacheIdentity);
    if (cached) {
      const cachedEtag = cached.headers.get('etag');
      if (cachedEtag && matchesIfNoneMatch(ifNoneMatch, cachedEtag)) {
        trackPull(c, 'publication', delivery.publication.id, true);
        return notModifiedResponse(cachedEtag);
      }
      trackPull(c, 'publication', delivery.publication.id, false);
      const headers = new Headers(cached.headers);
      return new Response(cached.body, { status: cached.status, headers });
    }
  }

  const compiled = await compilePublicationDelivery(c.env, delivery, baseUrl);
  const errorItems = compiled.report.items.filter((item) => item.severity === 'error');
  if (errorItems.length > 0) {
    const code = errorItems.every((item) => item.code === 'RULESET_ACCESS_DENIED') ? 'FORBIDDEN' : 'CONFLICT';
    throw new AppError(code, errorItems.map((item) => item.message).join('；'), {
      items: errorItems,
    });
  }
  const reportHasStale = compiled.report.items.some((item) => item.code === 'STALE_NODE_SNAPSHOT');
  const isStale = hasStaleFromDelivery || reportHasStale;

  const etag = await computeSubscriptionEtag(compiled.content, compiled.contentType);
  const headers: Record<string, string> = {
    'content-type': compiled.contentType,
    'cache-control': isStale ? 'no-cache' : SUBSCRIPTION_CACHE_CONTROL,
    etag,
    'x-robots-tag': 'noindex, nofollow',
  };

  if (isStale) {
    headers['x-node-snapshot-status'] = 'stale';
    headers['x-node-snapshot-stale'] = 'true';
    if (staleSlotIds.length > 0) {
      headers['x-node-snapshot-stale-slots'] = staleSlotIds.join(',');
    }
    headers.warning = '110 - "Node snapshot is stale"';
  } else if (isBClassWithBindings) {
    headers['x-node-snapshot-status'] = 'fresh';
  }

  const response = new Response(compiled.content, {
    status: 200,
    headers,
  });

  if (!isStale) {
    await storeCachedPublication(c.env, delivery.cacheIdentity, response);
  }

  if (!isStale && matchesIfNoneMatch(ifNoneMatch, etag)) {
    trackPull(c, 'publication', delivery.publication.id, true);
    return notModifiedResponse(etag);
  }
  trackPull(c, 'publication', delivery.publication.id, false);
  return response;
}

export const subscriptionRoutes = new Hono<AppBindings>()
  .get('/rules/:file', (c) => serveSubscription(c, c.req.param('file'), 'public'))
  .get('/sub/remote/:hash/:clientFormat', (c) =>
    serveHostedRemote(c, c.req.param('hash'), c.req.param('clientFormat'), 'public'),
  )
  .get('/sub/:token/remote/:hash/:clientFormat', (c) => {
    const token = c.req.param('token');
    if (!tokenMatches(c.env, token)) return c.notFound();
    return serveHostedRemote(c, c.req.param('hash'), c.req.param('clientFormat'), 'token');
  })
  .get('/sub/:token/:file', (c) => {
    const token = c.req.param('token');
    if (!tokenMatches(c.env, token)) return c.notFound();
    return serveSubscription(c, c.req.param('file'), 'token', token);
  })
  .get('/p/:slug/:file', (c) => servePublication(c, c.req.param('slug'), c.req.param('file'), 'public'))
  .get('/t/:token/:slug/:file', (c) => {
    const token = c.req.param('token');
    if (!tokenMatches(c.env, token)) return c.notFound();
    return servePublication(c, c.req.param('slug'), c.req.param('file'), 'token', token);
  });
