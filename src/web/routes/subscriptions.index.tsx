import { createFileRoute, lazyRouteComponent } from '@tanstack/react-router';
import { loadPageTranslations } from '../i18n';
import { requireAuthBeforeLoad } from '../lib/auth-guard';

type SubscriptionsIndexSearch = {
  kind?: 'ruleset' | 'config';
  focus?: string;
  ruleset?: string;
  app?: string;
};

export const Route = createFileRoute('/subscriptions/')({
  validateSearch: (search: Record<string, unknown>): SubscriptionsIndexSearch => {
    const kind = search.kind === 'ruleset' || search.kind === 'config' ? search.kind : undefined;
    const focus = typeof search.focus === 'string' && search.focus ? search.focus : undefined;
    const ruleset = typeof search.ruleset === 'string' && search.ruleset ? search.ruleset : undefined;
    const rawApp = typeof search.app === 'string' ? search.app.trim() : '';
    const app = rawApp && /^[a-z0-9-]{1,40}$/.test(rawApp) ? rawApp : undefined;
    return {
      ...(kind ? { kind } : {}),
      ...(focus ? { focus } : {}),
      ...(ruleset ? { ruleset } : {}),
      ...(app ? { app } : {}),
    };
  },
  beforeLoad: async ({ context, location }) => {
    await Promise.all([requireAuthBeforeLoad(context.queryClient, location.href), loadPageTranslations()]);
  },
  component: lazyRouteComponent(() => import('../components/publish/PublishCenterPage'), 'PublishCenterPage'),
});
