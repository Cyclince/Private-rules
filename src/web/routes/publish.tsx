import { createFileRoute, redirect } from '@tanstack/react-router';

/**
 * `/publish` is only an alias (beta.4 W4): the canonical publish center stays at `/subscriptions`,
 * so 1.0.x bookmarks and every existing link keep working. Never redirect the other way.
 */
export const Route = createFileRoute('/publish')({
  beforeLoad: ({ search }) => {
    const raw = (search ?? {}) as Record<string, unknown>;
    const nextSearch: Record<string, string> = {};
    for (const key of ['focus', 'ruleset', 'kind', 'app'] as const) {
      const value = raw[key];
      if (typeof value === 'string' && value) {
        if (key === 'kind' && value !== 'ruleset' && value !== 'config') continue;
        if (key === 'app' && !/^[a-z0-9-]{1,40}$/.test(value.trim())) continue;
        nextSearch[key] = key === 'app' ? value.trim() : value;
      }
    }
    throw redirect({
      to: '/subscriptions',
      search: nextSearch,
      replace: true,
    });
  },
  component: () => null,
});
