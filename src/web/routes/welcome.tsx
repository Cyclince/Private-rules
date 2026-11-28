import { createFileRoute, redirect } from '@tanstack/react-router';
import { lazy, Suspense } from 'react';
import { loadPageTranslations } from '../i18n';
import { isTelegramSession, requireAuthBeforeLoad } from '../lib/auth-guard';
import { loadFirstRunState } from '../lib/first-run';

const FirstRunChoice = lazy(() =>
  import('../components/onboarding/FirstRunChoice').then((m) => ({ default: m.FirstRunChoice })),
);

export const Route = createFileRoute('/welcome')({
  beforeLoad: async ({ context, location }) => {
    const [me] = await Promise.all([requireAuthBeforeLoad(context.queryClient, location.href), loadPageTranslations()]);
    // Telegram sessions cannot save the preference, so the choice page is never forced on them.
    if (isTelegramSession(me)) throw redirect({ to: '/' });
    // Deep links or refreshes after the choice was made fall back to the dashboard.
    const firstRun = await loadFirstRunState(context.queryClient);
    if (!firstRun.showChoice) throw redirect({ to: '/' });
  },
  component: WelcomePage,
});

function WelcomePage() {
  return (
    <Suspense fallback={<div aria-hidden="true" className="min-h-screen w-full bg-bg" />}>
      <FirstRunChoice />
    </Suspense>
  );
}
