import { Hono } from 'hono';
import { isAuthenticated } from '../lib/auth';
import { adminApp, type AppBindings } from './helpers';
import { telegramAuditMiddleware } from './middleware/audit';
import { publicSubscriptionCors } from './middleware/cors';
import { csrfProtection } from './middleware/csrf';
import { handleError } from './middleware/errors';
import { apiKeyRoutes } from './routes/api-keys';
import { authRoutes } from './routes/auth';
import { backupRoutes } from './routes/backup';
import { builtinEditRoutes } from './routes/builtin-edits';
import { cardRoutes } from './routes/cards';
import { catalogRoutes } from './routes/catalog';
import { customNodeRoutes } from './routes/custom-nodes';
import { healthRoutes } from './routes/health';
import { legacyAliasRoutes } from './routes/legacy-aliases';
import { linksRoutes } from './routes/links';
import { moduleRoutes } from './routes/modules';
import { poolRoutes } from './routes/pools';
import { publicationRoutes } from './routes/publications';
import { rulesetRoutes } from './routes/rulesets';
import { settingsRoutes } from './routes/settings';
import { snapshotRoutes } from './routes/snapshots';
import { sourceRoutes } from './routes/sources';
import { statsRoutes } from './routes/stats';
import { subscriptionRoutes } from './routes/subscriptions';
import { syncRoutes } from './routes/sync';
import { telegramRoutes } from './routes/telegram';
import { templateRoutes } from './routes/templates';

export function createApp() {
  const app = new Hono<AppBindings>();

  app.onError(handleError);

  // Security & audit middlewares: no `ACAO: *` on `/api/*`; CSRF enforced on Cookie writes.
  app.use('/api/*', csrfProtection);
  app.use('/api/*', telegramAuditMiddleware);

  // Public subscription routes allow cross-origin fetches (`ACAO: *`).
  app.use('/rules/*', publicSubscriptionCors);
  app.use('/sub/*', publicSubscriptionCors);
  app.use('/p/*', publicSubscriptionCors);
  app.use('/t/*', publicSubscriptionCors);

  const routes = app
    .route('/', healthRoutes)
    .route('/', authRoutes)
    .route('/', apiKeyRoutes)
    .route('/', rulesetRoutes)
    .route('/', sourceRoutes)
    .route('/', syncRoutes)
    .route('/', catalogRoutes)
    .route('/', builtinEditRoutes)
    .route('/', moduleRoutes)
    .route('/', cardRoutes)
    .route('/', customNodeRoutes)
    .route('/', poolRoutes)
    .route('/', templateRoutes)
    .route('/', snapshotRoutes)
    .route('/', publicationRoutes)
    .route('/', linksRoutes)
    .route('/', statsRoutes)
    .route('/', settingsRoutes)
    .route('/', backupRoutes)
    .route('/', telegramRoutes)
    .route('/', legacyAliasRoutes)
    .route('/', subscriptionRoutes)
    .get('/', async (c) => {
      if (await isAuthenticated(c)) return c.redirect('/admin');
      return c.redirect('/admin/login');
    })
    .get('/admin', (c) => adminApp(c))
    .get('/admin/*', (c) => adminApp(c))
    .get('/preview', (c) => {
      const url = new URL(c.req.url);
      return c.redirect(`/admin${url.search}`, 302);
    })
    .get('/preview/*', (c) => {
      const url = new URL(c.req.url);
      const rest = url.pathname.replace(/^\/preview/, '');
      return c.redirect(`/admin${rest}${url.search}`, 302);
    })
    .get('/pwa-install', (c) => adminApp(c))
    .get('/pwa-install/', (c) => adminApp(c))
    .all('/api/*', (c) => c.notFound())
    .all('/rules/*', (c) => c.notFound())
    .all('/sub/*', (c) => c.notFound())
    .all('/p/*', (c) => c.notFound())
    .all('/t/*', (c) => c.notFound())
    .get('*', async (c) => c.env.ASSETS.fetch(c.req.raw));

  return routes;
}

export type AppType = ReturnType<typeof createApp>;
