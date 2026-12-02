import { createFileRoute, redirect } from '@tanstack/react-router';
import { loadPageTranslations } from '../i18n';
import { requireAuthBeforeLoad } from '../lib/auth-guard';

/** Legacy `/welcome` entry: preserved for old bookmarks, redirects to `/` after auth. */
export const Route = createFileRoute('/welcome')({
  beforeLoad: async ({ context, location }) => {
    await Promise.all([requireAuthBeforeLoad(context.queryClient, location.href), loadPageTranslations()]);
    throw redirect({ to: '/' });
  },
  component: WelcomeRedirectFallback,
});

function WelcomeRedirectFallback() {
  return null;
}
