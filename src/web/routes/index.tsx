import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ArrowRight, Smartphone, Sparkles } from 'lucide-react';
import { lazy, Suspense } from 'react';
import dashboardBannerUrl from '../assets/miku-dashboard-banner.webp';
import { loadPageTranslations, useI18n } from '../i18n';
import { requireAuthBeforeLoad } from '../lib/auth-guard';
import { healthQueryOptions } from '../lib/query-core';

type DashboardRange = '24h' | '7d' | '30d';
type DashboardSearch = {
  range?: DashboardRange;
  /** Legacy 1.0.x view switch; the redirect table is loaded on demand. */
  view?: string;
  category?: string;
  source?: string;
};

const VALID_RANGES = new Set<DashboardRange>(['24h', '7d', '30d']);

/**
 * The card grid is its own chunk: the overview is the first screen, but its
 * chart/card code is only fetched after the shell paints. That keeps the
 * first-screen budget flat while the grid still owns all dashboard queries.
 */
const OverviewGrid = lazy(() =>
  import('../components/overview/OverviewGrid').then((module) => ({ default: module.OverviewGrid })),
);

export const Route = createFileRoute('/')({
  validateSearch: (search: Record<string, unknown>): DashboardSearch => {
    const raw = typeof search.range === 'string' ? (search.range as DashboardRange) : undefined;
    const rawView = typeof search.view === 'string' ? search.view : undefined;
    const category = typeof search.category === 'string' && search.category ? search.category : undefined;
    const source = typeof search.source === 'string' && search.source ? search.source : undefined;
    return {
      ...(raw && VALID_RANGES.has(raw) ? { range: raw } : {}),
      ...(rawView ? { view: rawView } : {}),
      ...(category ? { category } : {}),
      ...(source ? { source } : {}),
    };
  },
  beforeLoad: async ({ context, location, search }) => {
    await Promise.all([requireAuthBeforeLoad(context.queryClient, location.href), loadPageTranslations()]);
    if (search.view) {
      const { legacyDashboardRedirect } = await import('../lib/legacy-redirects');
      const target = legacyDashboardRedirect(search.view, search.category);
      if (target) throw target;
    }
  },
  component: DashboardPage,
});

function OverviewGridFallback() {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="overview-grid-loading" aria-hidden="true">
      {[0, 1, 2, 3, 4, 5].map((index) => (
        <div
          key={index}
          className="h-48 animate-pulse rounded-[var(--radius-lg)] border border-border bg-surface-muted/60"
        />
      ))}
    </div>
  );
}

function DashboardPage() {
  const { t } = useI18n();
  const healthQuery = useQuery(healthQueryOptions());

  return (
    <div className="flex flex-col gap-5" data-testid="dashboard-page">
      <section className="overflow-hidden rounded-[var(--radius-lg)] border border-border bg-surface text-text shadow-sm">
        <div className="relative h-40 w-full overflow-hidden border-b border-border bg-[#0b1418] sm:h-44">
          <img
            src={dashboardBannerUrl}
            alt={t('dashboard.title')}
            decoding="async"
            className="h-full w-full object-cover object-[85%_25%] opacity-95"
          />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0b1418]/92 via-[#0b1418]/65 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#0b1418]/75 to-transparent" />
          <div className="absolute bottom-4 left-5 right-5 flex max-w-xl flex-col gap-1">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#39c5bb]" />
              <span className="text-xs font-medium text-[#39c5bb]">
                Private Rules · {healthQuery.data?.version ?? '1.1.0'}
              </span>
            </div>
            <h2 className="text-xl font-semibold tracking-tight text-[#e8f4f4]">{t('dashboard.title')}</h2>
            <p className="text-sm text-[#b7d3d9]">{t('dashboard.overviewSubtitle')}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
          <p className="text-xs text-text-muted">{t('dashboard.welcomeEntryHint')}</p>
          <Link
            to="/welcome"
            data-testid="dashboard-welcome-link"
            className="motion-btn inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-border bg-surface-muted px-3 py-1.5 text-xs font-medium text-text hover:bg-surface focus-visible:outline-2 focus-visible:outline-primary"
          >
            <Smartphone className="h-3.5 w-3.5 text-primary" />
            <span>{t('dashboard.welcomeEntryBtn')}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </section>
      <Suspense fallback={<OverviewGridFallback />}>
        <OverviewGrid />
      </Suspense>
    </div>
  );
}
