import { Hono } from 'hono';
import {
  adoptUpstreamBuiltinEdit,
  applyAndSaveBuiltinEditOps,
  deleteBuiltinEdit,
  getBuiltinEdit,
  revertBuiltinEditOp,
} from '../../application/builtin-edits';
import type { BuiltinEditLocale } from '../../domain/builtin-edits';
import { requireAuth } from '../../lib/auth';
import { json } from '../../lib/response';
import {
  putBuiltinEditBodySchema,
  revertBuiltinEditBodySchema,
  type EditableBuiltinKind,
} from '../../shared/schemas/builtin-edit';
import type { Env } from '../../types';
import { purgeAllPublicationCaches, purgePublicationCacheForTemplate } from '../cache/subscription-cache';
import { rejectTelegramWrite, type AppBindings } from '../helpers';
import { validate } from '../middleware/validate';

function resolveLocaleParam(raw?: string): BuiltinEditLocale {
  if (raw === 'zh-TW' || raw === 'en') return raw;
  return 'zh-CN';
}

async function purgeCachesForBuiltinEditKind(
  env: Env,
  kind: EditableBuiltinKind,
  updatedTemplateIds: readonly string[],
): Promise<void> {
  if (kind === 'pool') {
    for (const templateId of updatedTemplateIds) {
      await purgePublicationCacheForTemplate(env, templateId);
    }
    return;
  }
  await purgeAllPublicationCaches(env);
}

export const builtinEditRoutes = new Hono<AppBindings>()
  .get('/api/builtin-edits/:kind/:key', requireAuth, async (c) => {
    const locale = resolveLocaleParam(c.req.query('locale'));
    const data = await getBuiltinEdit(c.env, c.req.param('kind'), c.req.param('key'), locale);
    return json(data);
  })
  .put(
    '/api/builtin-edits/:kind/:key',
    requireAuth,
    rejectTelegramWrite,
    validate('json', putBuiltinEditBodySchema),
    async (c) => {
      const locale = resolveLocaleParam(c.req.query('locale'));
      const result = await applyAndSaveBuiltinEditOps(
        c.env,
        c.req.param('kind'),
        c.req.param('key'),
        c.req.valid('json').ops,
        { locale },
      );
      await purgeCachesForBuiltinEditKind(c.env, result.kind, result.updatedTemplateIds);
      return json(result);
    },
  )
  .post(
    '/api/builtin-edits/:kind/:key/revert',
    requireAuth,
    rejectTelegramWrite,
    validate('json', revertBuiltinEditBodySchema),
    async (c) => {
      const locale = resolveLocaleParam(c.req.query('locale'));
      const result = await revertBuiltinEditOp(
        c.env,
        c.req.param('kind'),
        c.req.param('key'),
        c.req.valid('json').index,
        locale,
      );
      await purgeCachesForBuiltinEditKind(c.env, result.kind, result.updatedTemplateIds);
      return json(result);
    },
  )
  .post('/api/builtin-edits/:kind/:key/adopt-upstream', requireAuth, rejectTelegramWrite, async (c) => {
    const locale = resolveLocaleParam(c.req.query('locale'));
    const result = await adoptUpstreamBuiltinEdit(c.env, c.req.param('kind'), c.req.param('key'), locale);
    await purgeCachesForBuiltinEditKind(c.env, result.kind, result.updatedTemplateIds);
    return json(result);
  })
  .delete('/api/builtin-edits/:kind/:key', requireAuth, rejectTelegramWrite, async (c) => {
    const result = await deleteBuiltinEdit(c.env, c.req.param('kind'), c.req.param('key'));
    await purgeCachesForBuiltinEditKind(c.env, result.kind, result.updatedTemplateIds);
    return json(result);
  });
