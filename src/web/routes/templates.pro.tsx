import { createFileRoute, redirect } from '@tanstack/react-router';
import { lazy, Suspense } from 'react';
import { loadPageTranslations } from '../i18n';
import { requireAuthBeforeLoad } from '../lib/auth-guard';

// B4-W9a: the two-pane professional editor is lazy so CodeMirror, the mihomo importer and
// the linters never reach the entry shell (design §5.0; own 160 kB gzip budget).
const TemplateProEditor = lazy(() =>
  import('../components/templates/pro/TemplateProEditor').then((m) => ({ default: m.TemplateProEditor })),
);

type ProEditorSearch = {
  templateId?: string;
};

export const Route = createFileRoute('/templates/pro')({
  validateSearch: (search: Record<string, unknown>): ProEditorSearch => {
    const templateId = typeof search.templateId === 'string' && search.templateId ? search.templateId : undefined;
    return templateId ? { templateId } : {};
  },
  beforeLoad: async ({ context, location, search }) => {
    if (search.templateId) {
      throw redirect({
        to: '/templates/$id',
        params: { id: search.templateId },
        search: { mode: 'code' },
        replace: true,
      });
    }
    await Promise.all([requireAuthBeforeLoad(context.queryClient, location.href), loadPageTranslations()]);
  },
  component: TemplatesProPage,
});

function TemplatesProPage() {
  const { templateId } = Route.useSearch();
  return (
    <Suspense
      fallback={
        <div className="flex flex-col gap-3" data-testid="template-pro-skeleton">
          <div className="h-24 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div className="h-[520px] animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
            <div className="h-[520px] animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
          </div>
        </div>
      }
    >
      <TemplateProEditor initialTemplateId={templateId} />
    </Suspense>
  );
}
