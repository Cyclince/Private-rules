import { createFileRoute } from '@tanstack/react-router';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { Button } from '../components/ui/button';
import { loadPageTranslations, useI18n } from '../i18n';
import { requireAuthBeforeLoad } from '../lib/auth-guard';

const CommunityTemplateWizard = lazy(() =>
  import('../components/templates/CommunityTemplateWizard').then((m) => ({ default: m.CommunityTemplateWizard })),
);

const QuickCreateWizard = lazy(() =>
  import('../components/templates/QuickCreateWizard').then((m) => ({ default: m.QuickCreateWizard })),
);

type TemplatesNewSearch = {
  publicationId?: string;
};

export const Route = createFileRoute('/templates/new')({
  validateSearch: (search: Record<string, unknown>): TemplatesNewSearch => {
    const publicationId =
      typeof search.publicationId === 'string' && search.publicationId.trim() ? search.publicationId.trim() : undefined;
    return publicationId ? { publicationId } : {};
  },
  beforeLoad: async ({ context, location }) => {
    await Promise.all([requireAuthBeforeLoad(context.queryClient, location.href), loadPageTranslations()]);
  },
  component: NewTemplateWizardPage,
});

function NewTemplateWizardPage() {
  const { t } = useI18n();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const [officialOpen, setOfficialOpen] = useState(false);

  return (
    <div
      className={`mx-auto flex w-full flex-col gap-6 py-4 ${officialOpen ? 'max-w-3xl' : 'max-w-5xl'}`}
      data-testid="templates-new-page"
    >
      {/* Keep plaza state mounted while hidden so `display: none` excludes its text from body.innerText. */}
      <div hidden={officialOpen}>
        <Suspense
          fallback={
            <div className="flex flex-col gap-4">
              <div className="h-20 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
              <div className="h-72 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
            </div>
          }
        >
          <CommunityTemplateWizard
            initialPublicationId={search.publicationId}
            onPublicationIdChange={(publicationId) => {
              void navigate({
                search: publicationId ? { publicationId } : {},
                replace: true,
              });
            }}
          />
        </Suspense>
      </div>

      {officialOpen ? (
        <section data-testid="official-starter-panel" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-border bg-surface px-4 py-3 shadow-sm sm:px-5">
            <span className="text-sm font-medium text-text">{t('communityPlaza.officialStarterTitle')}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="official-starter-back-btn"
              onClick={() => setOfficialOpen(false)}
            >
              <ArrowLeft className="h-4 w-4" />
              <span>{t('communityPlaza.backToCommunityPlazaBtn')}</span>
            </Button>
          </div>
          <Suspense
            fallback={
              <div className="flex flex-col gap-4">
                <div className="h-16 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
                <div className="h-72 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
              </div>
            }
          >
            <QuickCreateWizard />
          </Suspense>
        </section>
      ) : (
        <section
          data-testid="official-starter-section"
          className="rounded-[var(--radius-lg)] border border-border bg-surface shadow-sm"
        >
          <button
            type="button"
            data-testid="official-starter-toggle"
            aria-expanded={false}
            onClick={() => setOfficialOpen(true)}
            className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-muted/60 sm:px-5"
          >
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-medium text-text">{t('communityPlaza.officialStarterTitle')}</span>
              <span className="text-xs text-text-muted">{t('communityPlaza.officialStarterDesc')}</span>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-text-muted" />
          </button>
        </section>
      )}
    </div>
  );
}
