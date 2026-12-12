import { createFileRoute, lazyRouteComponent } from '@tanstack/react-router';
import { validateTemplateDetailSearch } from '../components/templates/template-detail-search';
import { loadPageTranslations } from '../i18n';
import { requireAuthBeforeLoad } from '../lib/auth-guard';

export const Route = createFileRoute('/templates/$id')({
  validateSearch: validateTemplateDetailSearch,
  beforeLoad: async ({ context, location }) => {
    await Promise.all([requireAuthBeforeLoad(context.queryClient, location.href), loadPageTranslations()]);
  },
  component: lazyRouteComponent(() => import('../components/templates/TemplateWorkspacePage'), 'TemplateWorkspacePage'),
});
