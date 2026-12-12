import { Hono } from 'hono';
import type { MiddlewareHandler } from 'hono';
import {
  createCustomNode,
  createCustomNodeBodySchema,
  deleteCustomNode,
  getCustomNodeById,
  listCustomNodes,
  revealCustomNode,
  updateCustomNode,
  updateCustomNodeBodySchema,
} from '../../application/custom-nodes';
import { requireAuth } from '../../lib/auth';
import { json } from '../../lib/response';
import { AppError } from '../../shared/errors';
import { purgePublicationCacheForIds } from '../cache/subscription-cache';
import { rejectTelegramWrite, type AppBindings } from '../helpers';
import { validate } from '../middleware/validate';

/**
 * Reveals the plaintext share link, so it is restricted to the admin cookie
 * session: an API key (automation) or a Telegram Mini App session must never be
 * able to read a stored node URI.
 */
const requireAdminCookieSession: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (c.get('authType') !== 'session') {
    throw new AppError('FORBIDDEN', '自定义节点原文仅允许管理员登录会话查看；API Key 与 Telegram 会话不可查看。');
  }
  await next();
};

export const customNodeRoutes = new Hono<AppBindings>()
  .get('/api/custom-nodes', requireAuth, async (c) => {
    const nodes = await listCustomNodes(c.env);
    return json({ nodes });
  })
  .post(
    '/api/custom-nodes',
    requireAuth,
    rejectTelegramWrite,
    validate('json', createCustomNodeBodySchema),
    async (c) => {
      const node = await createCustomNode(c.env, c.req.valid('json'));
      return json({ node }, { status: 201 });
    },
  )
  .get('/api/custom-nodes/:id', requireAuth, async (c) => {
    const node = await getCustomNodeById(c.env, c.req.param('id'));
    return json({ node });
  })
  .patch(
    '/api/custom-nodes/:id',
    requireAuth,
    rejectTelegramWrite,
    validate('json', updateCustomNodeBodySchema),
    async (c) => {
      const { node, affectedPublicationIds } = await updateCustomNode(c.env, c.req.param('id'), c.req.valid('json'));
      // A bound node is part of a publication output: drop its cached deliveries.
      await purgePublicationCacheForIds(c.env, affectedPublicationIds);
      return json({ node });
    },
  )
  .delete('/api/custom-nodes/:id', requireAuth, rejectTelegramWrite, async (c) => {
    const result = await deleteCustomNode(c.env, c.req.param('id'));
    return json(result);
  })
  .post('/api/custom-nodes/:id/reveal', requireAuth, requireAdminCookieSession, async (c) => {
    const result = await revealCustomNode(c.env, c.req.param('id'));
    return json(result);
  });
