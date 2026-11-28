import { Hono } from 'hono';
import { z } from 'zod';
import { getBackupData, importRulesData, validateBackupPayload } from '../../application/backup';
import { listRulesetSlugs } from '../../application/rulesets';
import { requireAuth } from '../../lib/auth';
import { json } from '../../lib/response';
import { AppError } from '../../shared/errors';
import { purgeAllPublicationCaches, purgeSubscriptionCacheForSlugs } from '../cache/subscription-cache';
import { withLinks, type AppBindings, type AppContext } from '../helpers';
import { validate } from '../middleware/validate';

const backupExportQuerySchema = z.object({
  includeSnapshots: z.enum(['1', 'true', '0', 'false']).optional(),
});

function assertBackupAccessAllowed(c: AppContext) {
  if (c.get('authType') === 'telegram') {
    throw new AppError('FORBIDDEN', 'Telegram 会话不允许访问备份导出、校验或导入接口。');
  }
}

export async function handleBackupExport(c: AppContext) {
  assertBackupAccessAllowed(c);
  const raw = c.req.query('includeSnapshots');
  const includeSnapshots = raw === '1' || raw === 'true';
  return json(await getBackupData(c.env, { includeSnapshots }));
}

export async function handleBackupValidate(c: AppContext) {
  assertBackupAccessAllowed(c);
  const payload = await c.req.json().catch(() => null);
  return json(validateBackupPayload(payload).summary);
}

export async function handleBackupImport(c: AppContext) {
  assertBackupAccessAllowed(c);
  const payload = await c.req.json().catch(() => null);
  const oldSlugs = await listRulesetSlugs(c.env);
  const data = await importRulesData(c.env, payload);
  const newSlugs = data.categories.map((category) => category.slug);
  await purgeSubscriptionCacheForSlugs(c.env, [...oldSlugs, ...newSlugs]);
  await purgeAllPublicationCaches(c.env);
  return json(withLinks(c, data));
}

export const backupRoutes = new Hono<AppBindings>()
  .get('/api/backup', requireAuth, validate('query', backupExportQuerySchema), handleBackupExport)
  .post('/api/backup/validate', requireAuth, handleBackupValidate)
  .put('/api/backup', requireAuth, handleBackupImport);
