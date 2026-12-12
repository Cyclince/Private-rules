import { createFileRoute, lazyRouteComponent } from '@tanstack/react-router';
import { loadPageTranslations } from '../i18n';
import { requireAuthBeforeLoad } from '../lib/auth-guard';

type PublicationDetailSearch = {
  app?: string;
};

export const Route = createFileRoute('/subscriptions/publications/$id')({
  validateSearch: (search: Record<string, unknown>): PublicationDetailSearch => {
    const rawApp = typeof search.app === 'string' ? search.app.trim() : '';
    const app = rawApp && /^[a-z0-9-]{1,40}$/.test(rawApp) ? rawApp : undefined;
    return app ? { app } : {};
  },
  beforeLoad: async ({ context, location }) => {
    await Promise.all([requireAuthBeforeLoad(context.queryClient, location.href), loadPageTranslations()]);
  },
  component: lazyRouteComponent(() => import('../components/publish/PublicationDetailPage'), 'PublicationDetailPage'),
});
