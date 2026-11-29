import { Hono } from 'hono';
import { listModules } from '../../application/builtin-edits';
import { requireAuth } from '../../lib/auth';
import { json } from '../../lib/response';
import type { AppBindings } from '../helpers';

export const moduleRoutes = new Hono<AppBindings>().get('/api/modules', requireAuth, async (c) => {
  const result = await listModules(c.env);
  return json(result);
});
