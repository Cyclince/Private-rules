import { createFileRoute, lazyRouteComponent } from '@tanstack/react-router';
import { loadPageTranslations } from '../i18n';
import { requireAuthBeforeLoad } from '../lib/auth-guard';

export type NodesTab = 'airports' | 'custom';

export type NodesSearch = {
  tab?: NodesTab;
};

export function validateNodesSearch(search: Record<string, unknown>): NodesSearch {
  const rawTab = typeof search.tab === 'string' ? search.tab : undefined;
  if (rawTab === 'airports' || rawTab === 'custom') {
    return { tab: rawTab };
  }
  return {};
}

export const Route = createFileRoute('/nodes')({
  validateSearch: validateNodesSearch,
  beforeLoad: async ({ context, location }) => {
    await Promise.all([requireAuthBeforeLoad(context.queryClient, location.href), loadPageTranslations()]);
  },
  component: lazyRouteComponent(() => import('../components/nodes/NodesPage'), 'NodesPage'),
});
