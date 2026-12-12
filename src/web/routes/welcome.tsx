import { createFileRoute, lazyRouteComponent } from '@tanstack/react-router';
import { loadPageTranslations } from '../i18n';
import { requireAuthBeforeLoad } from '../lib/auth-guard';

/**
 * Welcome & client directory entry (`/welcome`): keeps the route module free of catalog/picker
 * imports so `src/shared/apps.ts` stays in the lazy route chunk rather than the entry bundle.
 */
export const Route = createFileRoute('/welcome')({
  beforeLoad: async ({ context, location }) => {
    await Promise.all([requireAuthBeforeLoad(context.queryClient, location.href), loadPageTranslations()]);
  },
  component: lazyRouteComponent(() => import('../components/apps/WelcomePage'), 'WelcomePage'),
});
