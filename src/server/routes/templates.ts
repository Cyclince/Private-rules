import { Hono } from 'hono';
import { z } from 'zod';
import { ALL_STARTER_TEMPLATE_TIERS } from '../../builtin';
import {
  checkTemplateUpstream,
  createTemplate,
  createTemplateFromCommunity,
  deleteTemplate,
  getSimpleTemplateView,
  getTemplateById,
  getTemplateVersion,
  importTemplate,
  lintTemplateById,
  listCommunityCatalog,
  listTemplateModifications,
  listTemplates,
  listTemplateVersions,
  patchSimpleTemplateView,
  previewCommunityTemplate,
  previewSubscription,
  previewTemplateById,
  probeTemplateById,
  quickCreateTemplate,
  rebaseTemplate,
  restoreTemplateVersion,
  revertTemplateModification,
  syncTemplateUpstream,
  updateTemplate,
} from '../../application/templates';
import {
  COMMUNITY_CATALOG_CAPABILITIES,
  COMMUNITY_CATALOG_IMPORT_FORMATS,
  COMMUNITY_CATALOG_KINDS,
  COMMUNITY_CATALOG_SOURCES,
} from '../../builtin/community-catalog';
import { requireAuth } from '../../lib/auth';
import { json } from '../../lib/response';
import { APP_IDS, type AppId } from '../../shared/apps';
import {
  COMMUNITY_ASSET_KINDS,
  COMMUNITY_NATIVE_TARGETS,
  COMMUNITY_SOURCE_CLASSES,
  COMMUNITY_SOURCE_FORMATS,
} from '../../shared/community-template-catalog';
import { AppError } from '../../shared/errors';
import { TEMPLATE_IMPORT_FORMATS } from '../../shared/template-import-formats';
import { outputProfileSchema, templateClientIdSchema } from '../../shared/schemas/publication';
import {
  previewSubscriptionSchema,
  quickCreateTemplateSchema,
  simpleTemplatePatchSchema,
} from '../../shared/schemas/quick-create';
import {
  templateBaseKindSchema,
  templateBodySchema,
  templateCardRefSchema,
  templateGroupModeSchema,
  templateOverlayOpSchema,
  templateOverlaySchema,
} from '../../shared/schemas/template';
import { purgeAllPublicationCaches, purgePublicationCacheForTemplate } from '../cache/subscription-cache';
import { externalBaseUrl, rejectTelegramWrite, type AppBindings } from '../helpers';
import { persistentRateLimit } from '../middleware/rate-limit';
import { validate } from '../middleware/validate';

const starterTierSchema = z.enum(ALL_STARTER_TEMPLATE_TIERS);

const listTemplatesQuerySchema = z.object({
  q: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.string().optional(),
  includeSourceClasses: z.literal('1').optional(),
});

const createTemplateBodySchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9_-]*$/i, '模板标识仅支持字母、数字、连字符和下划线')
    .optional(),
  description: z.string().max(1000).optional(),
  starterTier: starterTierSchema.optional(),
  groupMode: templateGroupModeSchema.optional(),
  output: outputProfileSchema.optional(),
  baseKind: templateBaseKindSchema.optional(),
  baseSourceUrl: z.string().trim().url().optional(),
  baseBody: templateBodySchema.optional(),
  overlay: templateOverlaySchema.optional(),
  note: z.string().max(500).optional(),
});

const updateTemplateBodySchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9_-]*$/i, '模板标识仅支持字母、数字、连字符和下划线')
    .optional(),
  description: z.string().max(1000).optional(),
  baseKind: templateBaseKindSchema.optional(),
  baseSourceUrl: z.string().trim().url().nullish(),
  baseBody: templateBodySchema.optional(),
  overlay: templateOverlaySchema.optional(),
  note: z.string().max(500).optional(),
  expectedUpdatedAt: z.string().trim().min(1).optional(),
});

const revertModificationBodySchema = z.object({
  expectedUpdatedAt: z.string().trim().min(1).optional(),
});

const importTemplateBodySchema = z.object({
  format: z.enum(TEMPLATE_IMPORT_FORMATS),
  content: z
    .string()
    .max(5 * 1024 * 1024)
    .optional(),
  sourceUrl: z.string().trim().url().optional(),
  name: z.string().trim().min(1).max(120).optional(),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9_-]*$/i, '模板标识仅支持字母、数字、连字符和下划线')
    .optional(),
  description: z.string().max(1000).optional(),
  save: z.boolean().optional().default(true),
  routingOnly: z.boolean().optional(),
  expectedContentHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  note: z.string().max(500).optional(),
});

const conflictResolutionSchema = z.discriminatedUnion('action', [
  z.object({ opIndex: z.number().int().nonnegative(), action: z.literal('keep') }),
  z.object({ opIndex: z.number().int().nonnegative(), action: z.literal('drop') }),
  z.object({
    opIndex: z.number().int().nonnegative(),
    action: z.literal('retarget'),
    replacement: templateOverlayOpSchema,
  }),
]);

const rebaseTemplateBodySchema = z.object({
  expectedUpdatedAt: z.string().trim().min(1).optional(),
  expectedContentHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  baseBody: templateBodySchema.optional(),
  format: z.enum(TEMPLATE_IMPORT_FORMATS).optional(),
  content: z
    .string()
    .max(5 * 1024 * 1024)
    .optional(),
  sourceUrl: z.string().trim().url().optional(),
  resolutions: z.array(conflictResolutionSchema).optional(),
  apply: z.boolean().optional().default(true),
  note: z.string().max(500).optional(),
});

const restoreVersionBodySchema = z
  .object({
    note: z.string().max(500).optional(),
  })
  .optional()
  .default({});

const lintTemplateBodySchema = z
  .object({
    body: templateBodySchema.optional(),
    overlay: templateOverlaySchema.optional(),
    previousBody: templateBodySchema.optional(),
    previousCards: z.array(templateCardRefSchema).optional(),
    clients: z.array(templateClientIdSchema).optional(),
    nodeNamesBySlot: z.record(z.string(), z.array(z.string())).optional(),
    nodeNames: z.array(z.string()).optional(),
    sampleTargets: z.array(z.string()).max(100).optional(),
  })
  .optional()
  .default({});

const probeTemplateBodySchema = z.object({
  target: z.string().trim().min(1, '请输入域名、URL 或 IP。').max(1024),
  meta: z
    .object({
      srcIp: z.string().optional(),
      dstPort: z.number().int().min(1).max(65_535).optional(),
      srcPort: z.number().int().min(1).max(65_535).optional(),
      processName: z.string().optional(),
      userAgent: z.string().optional(),
      resolvedIp: z.string().optional(),
    })
    .optional(),
  body: templateBodySchema.optional(),
  overlay: templateOverlaySchema.optional(),
});

const previewTemplateQuerySchema = z.object({
  client: templateClientIdSchema.optional().default('mihomo'),
  output: outputProfileSchema.optional(),
  experimentalFullConfig: z.enum(['1', 'true', '0', 'false']).optional(),
});

const previewTemplateBodySchema = z
  .object({
    output: outputProfileSchema.optional(),
    body: templateBodySchema.optional(),
    overlay: templateOverlaySchema.optional(),
    experimentalFullConfig: z.boolean().optional(),
  })
  .optional()
  .default({});

const optionalQueryEnum = <T extends readonly [string, ...string[]]>(values: T) =>
  z.preprocess((val) => (val === '' ? undefined : val), z.enum(values).optional());

/** APP_IDS is a widened array; the enum helper needs the literal tuple shape. */
const APP_ID_ENUM = APP_IDS as unknown as readonly [AppId, ...AppId[]];

const listCommunityCatalogQuerySchema = z.object({
  source: optionalQueryEnum(COMMUNITY_CATALOG_SOURCES),
  tier: optionalQueryEnum(['simple', 'advanced', 'pro'] as const),
  mode: optionalQueryEnum(['select', 'fallback'] as const),
  kind: optionalQueryEnum(COMMUNITY_CATALOG_KINDS),
  app: optionalQueryEnum(APP_ID_ENUM),
  target: optionalQueryEnum(COMMUNITY_NATIVE_TARGETS),
  assetKind: optionalQueryEnum(COMMUNITY_ASSET_KINDS),
  sourceClass: optionalQueryEnum(COMMUNITY_SOURCE_CLASSES),
  format: optionalQueryEnum(COMMUNITY_SOURCE_FORMATS),
  capability: optionalQueryEnum(COMMUNITY_CATALOG_CAPABILITIES),
});

const previewCommunityBodySchema = z.object({
  catalogId: z.string().trim().min(1).optional(),
  url: z.string().trim().url().optional(),
  format: z.enum(COMMUNITY_CATALOG_IMPORT_FORMATS).optional(),
});

const createFromCommunityBodySchema = z.object({
  expectedContentHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  catalogId: z.string().trim().min(1).optional(),
  url: z.string().trim().url().optional(),
  format: z.enum(COMMUNITY_CATALOG_IMPORT_FORMATS).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9_-]*$/i, '模板标识仅支持字母、数字、连字符和下划线')
    .optional(),
  description: z.string().max(1000).optional(),
  note: z.string().max(500).optional(),
});

/**
 * C4: one explicit decision for an ambiguous upstream group identity. `targetCardId: null` keeps
 * the group as a new one. Which ids are acceptable is decided by the sync itself, against the
 * *current* identity conflicts — the schema only bounds the shape and the payload size.
 */
const cardIdentityResolutionSchema = z.object({
  importedCardId: z.string().trim().min(1).max(120),
  targetCardId: z.string().trim().min(1).max(120).nullable(),
});

const syncUpstreamBodySchema = z
  .object({
    resolutions: z.array(conflictResolutionSchema).optional(),
    identityResolutions: z.array(cardIdentityResolutionSchema).max(100).optional(),
    note: z.string().max(500).optional(),
    expectedUpdatedAt: z.string().trim().min(1).optional(),
  })
  .optional()
  .default({});

function parseNonNegativeIntParam(raw: string, label: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new AppError('VALIDATION_FAILED', `${label}必须为非负整数。`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new AppError('VALIDATION_FAILED', `${label}必须为非负整数。`);
  }
  return value;
}

function parseVersionParam(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new AppError('VALIDATION_FAILED', '模板版本号必须为正整数。');
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new AppError('VALIDATION_FAILED', '模板版本号必须为正整数。');
  }
  return value;
}

const FORBIDDEN_SUBSCRIPTION_QUERY_PARAMS = ['subscriptionUrl', 'url', 'subscriptions'] as const;

async function rejectSubscriptionQueryParams(c: { req: { url: string } }, next: () => Promise<void>): Promise<void> {
  const url = new URL(c.req.url);
  for (const param of FORBIDDEN_SUBSCRIPTION_QUERY_PARAMS) {
    if (url.searchParams.has(param)) {
      throw new AppError('VALIDATION_FAILED', '订阅地址禁止通过 URL 参数传递，请使用 JSON 请求体提交。');
    }
  }
  await next();
}

export const templateRoutes = new Hono<AppBindings>()
  .get('/api/community-templates', requireAuth, validate('query', listCommunityCatalogQuerySchema), (c) => {
    const query = c.req.valid('query');
    return json(
      listCommunityCatalog({
        source: query.source,
        tier: query.tier,
        mode: query.mode,
        kind: query.kind,
        app: query.app,
        target: query.target,
        assetKind: query.assetKind,
        sourceClass: query.sourceClass,
        format: query.format,
        capability: query.capability,
      }),
    );
  })
  .post(
    '/api/community-templates/preview',
    requireAuth,
    rejectTelegramWrite,
    validate('json', previewCommunityBodySchema),
    async (c) => {
      return json(await previewCommunityTemplate(c.env, c.req.valid('json')));
    },
  )
  .get('/api/templates', requireAuth, validate('query', listTemplatesQuerySchema), async (c) => {
    const query = c.req.valid('query');
    const requestedLimit = query.limit === undefined ? 100 : Number(query.limit);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(Math.trunc(requestedLimit), 200)) : 100;
    return json(
      await listTemplates(c.env, {
        query: query.q || undefined,
        cursor: query.cursor || undefined,
        limit,
        includeSourceClasses: query.includeSourceClasses === '1',
      }),
    );
  })
  .post('/api/templates', requireAuth, rejectTelegramWrite, validate('json', createTemplateBodySchema), async (c) => {
    const result = await createTemplate(c.env, c.req.valid('json'));
    return json(result, { status: 201 });
  })
  .post(
    '/api/templates/quick-create',
    requireAuth,
    rejectTelegramWrite,
    rejectSubscriptionQueryParams,
    validate('json', quickCreateTemplateSchema),
    async (c) => {
      const baseUrl = externalBaseUrl(c);
      const ruleToken = c.get('authType') === 'apiKey' ? undefined : c.env.RULE_TOKEN;
      const result = await quickCreateTemplate(c.env, c.req.valid('json'), {
        baseUrl,
        ruleToken,
      });
      await purgeAllPublicationCaches(c.env);
      return json(result, { status: 201 });
    },
  )
  .post(
    '/api/templates/preview-subscription',
    requireAuth,
    rejectTelegramWrite,
    persistentRateLimit('template-preview-sub', 15),
    rejectSubscriptionQueryParams,
    validate('json', previewSubscriptionSchema),
    async (c) => {
      const result = await previewSubscription(c.req.valid('json'));
      return json(result);
    },
  )
  .post(
    '/api/templates/import',
    requireAuth,
    rejectTelegramWrite,
    validate('json', importTemplateBodySchema),
    async (c) => {
      const result = await importTemplate(c.env, c.req.valid('json'));
      if (result.saved) {
        await purgeAllPublicationCaches(c.env);
        return json(result, { status: 201 });
      }
      const { name, report } = result.imported;
      return json(report.native ? { saved: false, imported: { name, report } } : result);
    },
  )
  .post(
    '/api/templates/from-community',
    requireAuth,
    rejectTelegramWrite,
    validate('json', createFromCommunityBodySchema),
    async (c) => {
      const result = await createTemplateFromCommunity(c.env, c.req.valid('json'));
      await purgeAllPublicationCaches(c.env);
      return json(result, { status: 201 });
    },
  )
  .get('/api/templates/:id/simple', requireAuth, async (c) => {
    const ruleToken = c.get('authType') === 'apiKey' ? undefined : c.env.RULE_TOKEN;
    return json(
      await getSimpleTemplateView(c.env, c.req.param('id'), {
        baseUrl: externalBaseUrl(c),
        ruleToken,
      }),
    );
  })
  .patch(
    '/api/templates/:id/simple',
    requireAuth,
    rejectTelegramWrite,
    rejectSubscriptionQueryParams,
    validate('json', simpleTemplatePatchSchema),
    async (c) => {
      const templateId = c.req.param('id');
      const ruleToken = c.get('authType') === 'apiKey' ? undefined : c.env.RULE_TOKEN;
      const result = await patchSimpleTemplateView(c.env, templateId, c.req.valid('json'), {
        baseUrl: externalBaseUrl(c),
        ruleToken,
      });
      await purgePublicationCacheForTemplate(c.env, templateId);
      return json(result);
    },
  )
  .get('/api/templates/:id', requireAuth, async (c) => {
    return json(await getTemplateById(c.env, c.req.param('id')));
  })
  .patch(
    '/api/templates/:id',
    requireAuth,
    rejectTelegramWrite,
    validate('json', updateTemplateBodySchema),
    async (c) => {
      const templateId = c.req.param('id');
      const result = await updateTemplate(c.env, templateId, c.req.valid('json'));
      await purgePublicationCacheForTemplate(c.env, templateId);
      return json(result);
    },
  )
  .delete('/api/templates/:id', requireAuth, rejectTelegramWrite, async (c) => {
    const templateId = c.req.param('id');
    const result = await deleteTemplate(c.env, templateId);
    await purgePublicationCacheForTemplate(c.env, templateId);
    return json(result);
  })
  .post(
    '/api/templates/:id/rebase',
    requireAuth,
    rejectTelegramWrite,
    validate('json', rebaseTemplateBodySchema),
    async (c) => {
      const templateId = c.req.param('id');
      const result = await rebaseTemplate(c.env, templateId, c.req.valid('json'));
      if (result.applied) {
        await purgePublicationCacheForTemplate(c.env, templateId);
      }
      return json(result);
    },
  )
  .post('/api/templates/:id/check-upstream', requireAuth, rejectTelegramWrite, async (c) => {
    return json(await checkTemplateUpstream(c.env, c.req.param('id')));
  })
  .post(
    '/api/templates/:id/sync-upstream',
    requireAuth,
    rejectTelegramWrite,
    validate('json', syncUpstreamBodySchema),
    async (c) => {
      const templateId = c.req.param('id');
      const result = await syncTemplateUpstream(c.env, templateId, c.req.valid('json'));
      if (result.applied) {
        await purgePublicationCacheForTemplate(c.env, templateId);
      }
      return json(result);
    },
  )
  .get('/api/templates/:id/modifications', requireAuth, async (c) => {
    return json(await listTemplateModifications(c.env, c.req.param('id')));
  })
  .delete('/api/templates/:id/modifications/:opIndex', requireAuth, rejectTelegramWrite, async (c) => {
    const templateId = c.req.param('id');
    const opIndex = parseNonNegativeIntParam(c.req.param('opIndex'), '操作下标');
    const headerExpected = c.req.header('x-expected-updated-at')?.trim() || undefined;
    let bodyExpected: string | undefined;
    const rawText = await c.req.text();
    if (rawText.trim().length > 0) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText) as unknown;
      } catch {
        throw new AppError('VALIDATION_FAILED', '请求体 JSON 格式错误。');
      }
      const validated = revertModificationBodySchema.safeParse(parsedJson);
      if (!validated.success) {
        throw new AppError('VALIDATION_FAILED', 'expectedUpdatedAt 格式无效。');
      }
      bodyExpected = validated.data.expectedUpdatedAt;
    }
    if (headerExpected && bodyExpected && headerExpected !== bodyExpected) {
      throw new AppError('VALIDATION_FAILED', '请求头与请求体中的 expectedUpdatedAt 不一致。');
    }
    const expectedUpdatedAt = bodyExpected ?? headerExpected;
    const result = await revertTemplateModification(c.env, templateId, opIndex, expectedUpdatedAt);
    await purgePublicationCacheForTemplate(c.env, templateId);
    return json(result);
  })
  .get('/api/templates/:id/versions', requireAuth, async (c) => {
    const versions = await listTemplateVersions(c.env, c.req.param('id'));
    return json({ versions });
  })
  .get('/api/templates/:id/versions/:v', requireAuth, async (c) => {
    const version = parseVersionParam(c.req.param('v'));
    const record = await getTemplateVersion(c.env, c.req.param('id'), version);
    return json({ version: record });
  })
  .post(
    '/api/templates/:id/versions/:v/restore',
    requireAuth,
    rejectTelegramWrite,
    validate('json', restoreVersionBodySchema),
    async (c) => {
      const templateId = c.req.param('id');
      const version = parseVersionParam(c.req.param('v'));
      const result = await restoreTemplateVersion(c.env, templateId, version, c.req.valid('json').note);
      await purgePublicationCacheForTemplate(c.env, templateId);
      return json(result);
    },
  )
  .post('/api/templates/:id/lint', requireAuth, validate('json', lintTemplateBodySchema), async (c) => {
    return json(await lintTemplateById(c.env, c.req.param('id'), c.req.valid('json')));
  })
  .post('/api/templates/:id/probe', requireAuth, validate('json', probeTemplateBodySchema), async (c) => {
    return json(await probeTemplateById(c.env, c.req.param('id'), c.req.valid('json')));
  })
  .post(
    '/api/templates/:id/preview',
    requireAuth,
    validate('query', previewTemplateQuerySchema),
    validate('json', previewTemplateBodySchema),
    async (c) => {
      const query = c.req.valid('query');
      const body = c.req.valid('json');
      const queryExp =
        query.experimentalFullConfig === '1' || query.experimentalFullConfig === 'true'
          ? true
          : query.experimentalFullConfig === '0' || query.experimentalFullConfig === 'false'
            ? false
            : undefined;
      const compiled = await previewTemplateById(c.env, c.req.param('id'), {
        client: query.client,
        output: body.output ?? query.output,
        body: body.body,
        overlay: body.overlay,
        baseUrl: externalBaseUrl(c),
        experimentalFullConfig: body.experimentalFullConfig ?? queryExp,
      });
      return json({ preview: compiled });
    },
  );
