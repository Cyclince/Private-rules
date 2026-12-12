import { Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import {
  bindCustomNodesToSlot,
  clearCustomNodesForSlot,
  compilePublicationDelivery,
  resolvePublicationDelivery,
  createPublication,
  deleteNodeSlotBinding,
  deletePublication,
  fetchNodeSlotNames,
  getPublicationById,
  listPublications,
  probeSubscriptionUrl,
  revealNodeSlotBinding,
  updatePublication,
  upsertNodeSlotBinding,
  type PublicationDetail,
} from '../../application/publications';
import { buildPublicationLinks, type PublicationWithLinks } from '../../application/publications/links';

export type { PublicationClientLink, PublicationWithLinks } from '../../application/publications/links';
import { requireAuth } from '../../lib/auth';
import { json } from '../../lib/response';
import { AppError } from '../../shared/errors';
import { TEMPLATE_CLIENTS } from '../../shared/clients';
import {
  outputProfileSchema,
  publicationAccessSchema,
  publicationFormSchema,
  templateClientIdSchema,
} from '../../shared/schemas/publication';
import { purgePublicationCacheForIds, purgePublicationCacheForSlugs } from '../cache/subscription-cache';
import { externalBaseUrl, rejectTelegramWrite, type AppBindings, type AppContext } from '../helpers';
import { persistentRateLimit } from '../middleware/rate-limit';
import { validate } from '../middleware/validate';

function withPublicationLinks(c: AppContext, publication: PublicationDetail): PublicationWithLinks {
  const baseUrl = externalBaseUrl(c);
  const ruleToken = c.get('authType') === 'apiKey' ? undefined : c.env.RULE_TOKEN;
  return {
    ...publication,
    links: buildPublicationLinks(publication, baseUrl, ruleToken),
  };
}

/**
 * Reveals plaintext airport subscription URLs, so it is restricted to the admin
 * cookie session: an API key (automation) or a Telegram Mini App session must
 * never be able to read a bound subscription URL (design §14).
 */
const requireAdminCookieSession: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (c.get('authType') !== 'session') {
    throw new AppError('FORBIDDEN', '机场订阅原文仅允许管理员登录会话查看；API Key 与 Telegram 会话不可查看。');
  }
  await next();
};

const listPublicationsQuerySchema = z.object({
  q: z.string().optional(),
  templateId: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.string().optional(),
});

const updatePublicationBodySchema = z.object({
  slug: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9_-]*$/i, '发布标识仅支持字母、数字、连字符和下划线')
    .optional(),
  templateId: z.string().trim().min(1).optional(),
  pinnedVersion: z.number().int().positive().nullable().optional(),
  pinnedSnapshotId: z.string().trim().min(1).nullable().optional(),
  clients: z.array(templateClientIdSchema).min(1).optional(),
  access: publicationAccessSchema.optional(),
  output: outputProfileSchema.nullable().optional(),
  experimentalFullConfig: z.boolean().optional(),
});

const upsertSlotBindingBodySchema = z.object({
  subscriptionUrl: z.string().trim().min(1, '请输入订阅地址。').max(4096),
  userAgent: z.string().max(256).nullish(),
  /** Opt-in D-02 pre-bind probe: fetch + parse before the URL is encrypted and stored. */
  verify: z.boolean().optional(),
});

/**
 * Custom node binding body. Only stable node ids are accepted: a share link is
 * never part of this API, so no URI can reach the template or the response.
 */
const customNodeBindingBodySchema = z.object({
  nodeIds: z
    .array(z.string().trim().min(1, '自定义节点 ID 不能为空。'))
    .min(1, '请至少选择一个自定义节点。')
    .max(100, '单个节点槽位最多绑定 100 个自定义节点。'),
});

const probeSubscriptionBodySchema = z.object({
  subscriptionUrl: z.string().trim().min(1, '请输入订阅地址。').max(4096),
  userAgent: z.string().max(256).nullish(),
});

export const publicationRoutes = new Hono<AppBindings>()
  .get('/api/publications', requireAuth, validate('query', listPublicationsQuerySchema), async (c) => {
    const query = c.req.valid('query');
    const requestedLimit = query.limit === undefined ? 100 : Number(query.limit);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(Math.trunc(requestedLimit), 200)) : 100;
    const result = await listPublications(c.env, {
      query: query.q || undefined,
      templateId: query.templateId || undefined,
      cursor: query.cursor || undefined,
      limit,
    });
    return json({
      ...result,
      publications: result.publications.map((pub) => withPublicationLinks(c, pub)),
      ruleTokenConfigured: Boolean(c.env.RULE_TOKEN),
    });
  })
  .post('/api/publications', requireAuth, rejectTelegramWrite, validate('json', publicationFormSchema), async (c) => {
    const result = await createPublication(c.env, c.req.valid('json'));
    await purgePublicationCacheForSlugs(c.env, [result.publication.slug]);
    return json(
      {
        ...result,
        publication: withPublicationLinks(c, result.publication),
        ruleTokenConfigured: Boolean(c.env.RULE_TOKEN),
      },
      { status: 201 },
    );
  })
  .get('/api/publications/:id', requireAuth, async (c) => {
    const publication = await getPublicationById(c.env, c.req.param('id'));
    return json({
      publication: withPublicationLinks(c, publication),
      ruleTokenConfigured: Boolean(c.env.RULE_TOKEN),
    });
  })
  .post(
    '/api/publications/:id/rule-references',
    requireAuth,
    validate('json', z.object({ client: z.enum(['loon', 'quantumult-x']) })),
    async (c) => {
      if (c.get('authType') !== 'session') throw new AppError('FORBIDDEN', '规则链接仅供管理员会话查看。');
      const publication = await getPublicationById(c.env, c.req.param('id'));
      const { client } = c.req.valid('json');
      const baseUrl = externalBaseUrl(c);
      c.header('Cache-Control', 'no-store');
      if (publication.access === 'disabled' || (publication.access === 'token' && !c.env.RULE_TOKEN)) {
        throw new AppError('NOT_FOUND', '该发布当前没有可用链接。');
      }
      const delivery = await resolvePublicationDelivery(c.env, {
        slug: publication.slug,
        file: TEMPLATE_CLIENTS[client].fileName,
        access: publication.access,
        ...(publication.access === 'token' ? { token: c.env.RULE_TOKEN } : {}),
        baseUrl,
      });
      if (delivery.status !== 'ready') throw new AppError('NOT_FOUND', delivery.message);
      if (publication.experimentalFullConfig || delivery.resolvedBody.ruleOutput?.profiles[client] !== 'url-rulesets') {
        return json({ references: [], withheldCount: 0 });
      }
      const compiled = await compilePublicationDelivery(c.env, delivery, baseUrl, undefined, true);
      if (compiled.report.items.some((item) => item.severity === 'error')) {
        throw new AppError('CONFLICT', '此输出有兼容或访问问题，请先查看模板输出诊断。');
      }
      const references = compiled.manualRuleReferences ?? [];
      return json({
        references,
        withheldCount: Math.max(0, (compiled.report.ruleOutputSummary?.remoteReferences ?? 0) - references.length),
      });
    },
  )
  .patch(
    '/api/publications/:id',
    requireAuth,
    rejectTelegramWrite,
    validate('json', updatePublicationBodySchema),
    async (c) => {
      const publicationId = c.req.param('id');
      const result = await updatePublication(c.env, publicationId, c.req.valid('json'));
      await Promise.all([
        purgePublicationCacheForIds(c.env, [publicationId]),
        purgePublicationCacheForSlugs(c.env, [result.previousSlug, result.publication.slug]),
      ]);
      return json({
        publication: withPublicationLinks(c, result.publication),
        lint: result.lint,
        ruleTokenConfigured: Boolean(c.env.RULE_TOKEN),
      });
    },
  )
  .delete('/api/publications/:id', requireAuth, rejectTelegramWrite, async (c) => {
    const publicationId = c.req.param('id');
    const result = await deletePublication(c.env, publicationId);
    await Promise.all([
      purgePublicationCacheForIds(c.env, [publicationId]),
      purgePublicationCacheForSlugs(c.env, [result.slug]),
    ]);
    return json(result);
  })
  .put(
    '/api/publications/:id/slots/:slotId',
    requireAuth,
    rejectTelegramWrite,
    async (c, next) => {
      // Never allow sensitive subscription URLs to be passed via query parameters (design §14).
      const url = new URL(c.req.url);
      if (url.searchParams.has('subscriptionUrl') || url.searchParams.has('url')) {
        throw new AppError('VALIDATION_FAILED', '订阅地址禁止通过 URL 参数传递，请使用 JSON 请求体提交。');
      }
      await next();
    },
    validate('json', upsertSlotBindingBodySchema),
    async (c) => {
      const publicationId = c.req.param('id');
      const slotId = c.req.param('slotId');
      const result = await upsertNodeSlotBinding(c.env, publicationId, slotId, c.req.valid('json'));
      await Promise.all([
        purgePublicationCacheForIds(c.env, [publicationId]),
        purgePublicationCacheForSlugs(c.env, [result.publicationSlug]),
      ]);
      return json({ binding: result.binding });
    },
  )
  .delete('/api/publications/:id/slots/:slotId', requireAuth, rejectTelegramWrite, async (c) => {
    const publicationId = c.req.param('id');
    const slotId = c.req.param('slotId');
    const result = await deleteNodeSlotBinding(c.env, publicationId, slotId);
    await Promise.all([
      purgePublicationCacheForIds(c.env, [publicationId]),
      purgePublicationCacheForSlugs(c.env, [result.publicationSlug]),
    ]);
    return json({ deleted: true, publicationId: result.publicationId, slotId: result.slotId });
  })
  // Custom node bindings are metadata-only (ids, never a share link), so the plain
  // `requireAuth` + `rejectTelegramWrite` pair is enough — no admin-cookie gate needed.
  .put(
    '/api/publications/:id/slots/:slotId/custom-nodes',
    requireAuth,
    rejectTelegramWrite,
    validate('json', customNodeBindingBodySchema),
    async (c) => {
      const publicationId = c.req.param('id');
      const slotId = c.req.param('slotId');
      const result = await bindCustomNodesToSlot(c.env, publicationId, slotId, c.req.valid('json'));
      await Promise.all([
        purgePublicationCacheForIds(c.env, [publicationId]),
        purgePublicationCacheForSlugs(c.env, [result.publicationSlug]),
      ]);
      return json({ binding: result.binding });
    },
  )
  .delete('/api/publications/:id/slots/:slotId/custom-nodes', requireAuth, rejectTelegramWrite, async (c) => {
    const publicationId = c.req.param('id');
    const slotId = c.req.param('slotId');
    const result = await clearCustomNodesForSlot(c.env, publicationId, slotId);
    await Promise.all([
      purgePublicationCacheForIds(c.env, [publicationId]),
      purgePublicationCacheForSlugs(c.env, [result.publicationSlug]),
    ]);
    return json({ deleted: true, publicationId: result.publicationId, slotId: result.slotId });
  })
  .post('/api/publications/:id/slots/:slotId/reveal', requireAuth, requireAdminCookieSession, async (c) => {
    // Addresses the binding by publication + slot ID only: no subscription URL (or
    // any other secret) is ever accepted as a request parameter.
    const revealed = await revealNodeSlotBinding(c.env, c.req.param('id'), c.req.param('slotId'));
    return json(revealed, { headers: { 'cache-control': 'no-store' } });
  })
  .post(
    '/api/publications/probe-subscription',
    requireAuth,
    rejectTelegramWrite,
    async (c, next) => {
      // Subscription URLs are secrets: refuse them on the query string (design §14).
      const url = new URL(c.req.url);
      if (url.searchParams.has('subscriptionUrl') || url.searchParams.has('url')) {
        throw new AppError('VALIDATION_FAILED', '订阅地址禁止通过 URL 参数传递，请使用 JSON 请求体提交。');
      }
      await next();
    },
    persistentRateLimit('node-probe-subscription', 10),
    validate('json', probeSubscriptionBodySchema),
    async (c) => {
      const body = c.req.valid('json');
      // Test-fetch only: nothing is persisted and no cache entry is invalidated.
      const result = await probeSubscriptionUrl(c.env, {
        subscriptionUrl: body.subscriptionUrl,
        userAgent: body.userAgent ?? null,
      });
      return json(result);
    },
  )
  .post(
    '/api/publications/:id/slots/:slotId/fetch-names',
    requireAuth,
    rejectTelegramWrite,
    persistentRateLimit('node-fetch-names', 10),
    async (c) => {
      const refreshParam = c.req.query('refresh');
      const forceRefresh = refreshParam === '1' || refreshParam === 'true';
      const result = await fetchNodeSlotNames(c.env, c.req.param('id'), c.req.param('slotId'), {
        forceRefresh,
      });
      return json(result);
    },
  );
