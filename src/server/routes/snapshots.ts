import { Hono } from 'hono';
import { z } from 'zod';
import { diffSnapshot, listSnapshots, pinSnapshot, restoreSnapshot } from '../../application/snapshots';
import { resolveSnapshotLocaleFromRequest } from '../../domain/snapshots';
import { requireAuth } from '../../lib/auth';
import { json } from '../../lib/response';
import { AppError } from '../../shared/errors';
import { snapshotKindSchema } from '../../shared/schemas/snapshot';
import {
  purgeAllPublicationCaches,
  purgeAllSubscriptionCaches,
  purgePublicationCacheForTemplate,
} from '../cache/subscription-cache';
import { rejectTelegramWrite, type AppBindings } from '../helpers';
import { validate } from '../middleware/validate';

const listSnapshotsQuerySchema = z.object({
  kind: snapshotKindSchema,
  objectId: z.string().trim().min(1, '请提供对象 ID。'),
});

const pinSnapshotBodySchema = z.object({
  pinned: z.boolean(),
});

const diffSnapshotQuerySchema = z.object({
  against: z.string().trim().min(1).optional().default('current'),
});

export const snapshotRoutes = new Hono<AppBindings>()
  .get('/api/snapshots', requireAuth, validate('query', listSnapshotsQuerySchema), async (c) => {
    const query = c.req.valid('query');
    if (c.get('authType') === 'telegram' && query.kind === 'settings') {
      throw new AppError('FORBIDDEN', 'Telegram 会话不允许读取设置或完整备份历史。');
    }
    const locale = resolveSnapshotLocaleFromRequest(c.req.query('locale'), c.req.header('accept-language'));
    const snapshots = await listSnapshots(c.env, query.kind, query.objectId, locale);
    return json({ snapshots });
  })
  .post('/api/snapshots/:id/restore', requireAuth, rejectTelegramWrite, async (c) => {
    const locale = resolveSnapshotLocaleFromRequest(c.req.query('locale'), c.req.header('accept-language'));
    const result = await restoreSnapshot(c.env, c.req.param('id'), locale);
    if (result.kind === 'template') {
      await purgePublicationCacheForTemplate(c.env, result.objectId);
    } else if (result.kind === 'pool') {
      if (result.updatedTemplateIds && result.updatedTemplateIds.length > 0) {
        for (const templateId of result.updatedTemplateIds) {
          await purgePublicationCacheForTemplate(c.env, templateId);
        }
      } else {
        await purgeAllPublicationCaches(c.env);
      }
    } else if (result.kind === 'card') {
      await purgeAllPublicationCaches(c.env);
    } else if (result.kind === 'builtin-edit') {
      if (result.builtinEditKind === 'card') {
        await purgeAllPublicationCaches(c.env);
      } else if (result.updatedTemplateIds && result.updatedTemplateIds.length > 0) {
        for (const templateId of result.updatedTemplateIds) {
          await purgePublicationCacheForTemplate(c.env, templateId);
        }
      }
    } else {
      await purgeAllSubscriptionCaches(c.env);
    }
    return json(result);
  })
  .post(
    '/api/snapshots/:id/pin',
    requireAuth,
    rejectTelegramWrite,
    validate('json', pinSnapshotBodySchema),
    async (c) => {
      const locale = resolveSnapshotLocaleFromRequest(c.req.query('locale'), c.req.header('accept-language'));
      const snapshot = await pinSnapshot(c.env, c.req.param('id'), c.req.valid('json').pinned, locale);
      return json({ snapshot });
    },
  )
  .get('/api/snapshots/:id/diff', requireAuth, validate('query', diffSnapshotQuerySchema), async (c) => {
    const query = c.req.valid('query');
    const diff = await diffSnapshot(c.env, c.req.param('id'), query.against, {
      rejectSettings: c.get('authType') === 'telegram',
    });
    return json(diff);
  });
