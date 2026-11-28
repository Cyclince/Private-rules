import { Hono } from 'hono';
import { createPool, deletePool, getPoolById, listPools, updatePool } from '../../application/pools';
import { requireAuth } from '../../lib/auth';
import { json } from '../../lib/response';
import { createNodePoolBodySchema, updateNodePoolBodySchema } from '../../shared/schemas/pool';
import { purgePublicationCacheForTemplate } from '../cache/subscription-cache';
import { rejectTelegramWrite, type AppBindings } from '../helpers';
import { validate } from '../middleware/validate';

export const poolRoutes = new Hono<AppBindings>()
  .get('/api/pools', requireAuth, async (c) => {
    return json(await listPools(c.env));
  })
  .post('/api/pools', requireAuth, rejectTelegramWrite, validate('json', createNodePoolBodySchema), async (c) => {
    const pool = await createPool(c.env, c.req.valid('json'));
    return json({ pool }, { status: 201 });
  })
  .get('/api/pools/:id', requireAuth, async (c) => {
    const pool = await getPoolById(c.env, c.req.param('id'));
    return json({ pool });
  })
  .put('/api/pools/:id', requireAuth, rejectTelegramWrite, validate('json', updateNodePoolBodySchema), async (c) => {
    const result = await updatePool(c.env, c.req.param('id'), c.req.valid('json'));
    for (const templateId of result.updatedTemplateIds) {
      await purgePublicationCacheForTemplate(c.env, templateId);
    }
    return json(result);
  })
  .delete('/api/pools/:id', requireAuth, rejectTelegramWrite, async (c) => {
    const result = await deletePool(c.env, c.req.param('id'));
    if (result.updatedTemplateIds) {
      for (const templateId of result.updatedTemplateIds) {
        await purgePublicationCacheForTemplate(c.env, templateId);
      }
    }
    return json(result);
  });
