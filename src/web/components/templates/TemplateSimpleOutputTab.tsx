import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, ExternalLink, Plus, Trash2 } from 'lucide-react';
import { lazy, Suspense, useMemo, useState } from 'react';
import type { SimpleTemplateOutputItem, SimpleTemplateView } from '../../../application/templates';
import type { PublicationAccess } from '../../../shared/schemas/publication';
import { useI18n } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import { invalidatePublications, invalidateTemplates } from '../../lib/query';
import { useToast } from '../../lib/toast';
import { AppIcon } from '../apps/AppIcon';
import { appForTemplateClient, templateClientLabel } from '../publish/publish-helpers';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent } from '../ui/card';
import { TemplateRuleConversionsCard } from './TemplateRuleConversionsCard';

const AddClientDialog = lazy(() => import('./AddClientDialog').then((m) => ({ default: m.AddClientDialog })));
const DeleteConfirmDialog = lazy(() =>
  import('../rulesets/DeleteConfirmDialog').then((m) => ({ default: m.DeleteConfirmDialog })),
);

type TemplateSimpleOutputTabProps = {
  view: SimpleTemplateView;
  readOnly: boolean;
  hasUnsavedChanges?: boolean;
};

/**
 * Output tab (design r3 §3): the publish center is the single place that shows links, so this tab
 * keeps only the per-publication settings (access, remove) and a "查看发布" jump per publication.
 */
export function TemplateSimpleOutputTab({ view, readOnly, hasUnsavedChanges = false }: TemplateSimpleOutputTabProps) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const [addOpen, setAddOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<SimpleTemplateOutputItem | null>(null);

  const accessMutation = useMutation({
    mutationFn: async ({ id, access }: { id: string; access: PublicationAccess }) =>
      readApiJson(
        await api.api.publications[':id'].$patch({
          param: { id },
          json: { access },
        }),
      ),
    onSuccess: async () => {
      await Promise.all([invalidateTemplates(queryClient, view.template.id), invalidatePublications(queryClient)]);
      notify({ title: t('templateDetail.outputAccessUpdatedToast'), variant: 'success' });
    },
    onError: (err) => {
      notify({ title: formatApiError(err, locale), variant: 'danger' });
    },
  });

  const removeMutation = useMutation({
    mutationFn: async (id: string) => readApiJson(await api.api.publications[':id'].$delete({ param: { id } })),
    onSuccess: async () => {
      setRemoveTarget(null);
      await Promise.all([invalidateTemplates(queryClient, view.template.id), invalidatePublications(queryClient)]);
      notify({ title: t('templateDetail.outputRemovedToast'), variant: 'success' });
    },
    onError: (err) => {
      notify({ title: formatApiError(err, locale), variant: 'danger' });
    },
  });

  const existingClientIds = useMemo(() => new Set(view.outputs.flatMap((output) => output.clients)), [view.outputs]);

  return (
    <div className="flex flex-col gap-4" data-testid="simple-output-tab">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-text">{t('templateDetail.outputTitle')}</h2>
          <p className="text-xs text-text-muted">{t('templateDetail.outputDesc')}</p>
        </div>
        {!readOnly ? (
          <Button size="sm" data-testid="output-add-client-btn" onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" />
            <span>{t('templateDetail.addSoftwareBtn')}</span>
          </Button>
        ) : null}
      </div>

      {hasUnsavedChanges ? (
        <div
          role="status"
          data-testid="output-unsaved-draft-notice"
          className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning/50 bg-warning/10 px-3.5 py-2.5 text-xs text-text"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <span>{t('templateDetail.outputSavedOnlyNotice')}</span>
        </div>
      ) : null}

      <p
        data-testid="output-links-moved-hint"
        className="rounded-[var(--radius-md)] border border-primary/25 bg-primary/10 px-3.5 py-2.5 text-xs leading-relaxed text-text"
      >
        {t('templateDetail.outputLinksMovedHint')}
      </p>

      {!view.ruleTokenConfigured ? (
        <div className="rounded-[var(--radius-md)] border border-warning/50 bg-warning/10 px-3.5 py-2.5 text-xs text-text">
          {t('wizard.doneNoTokenWarning')}
        </div>
      ) : null}

      {view.outputs.length === 0 ? (
        <div
          data-testid="simple-output-empty"
          className="flex flex-col items-center gap-3 rounded-[var(--radius-md)] border border-dashed border-border px-4 py-8 text-center"
        >
          <p className="text-sm text-text-muted">{t('templateDetail.outputEmpty')}</p>
          {!readOnly ? (
            <Button size="sm" data-testid="output-create-publication-btn" onClick={() => setAddOpen(true)}>
              <Plus className="h-4 w-4" />
              <span>{t('templateDetail.createPublication')}</span>
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="simple-output-list">
          {view.outputs.map((output) => {
            const accessOptions: Array<{ value: PublicationAccess; label: string }> = output.hasBindings
              ? [
                  { value: 'token', label: t('templateDetail.accessPrivate') },
                  { value: 'disabled', label: t('templateDetail.accessDisabled') },
                ]
              : [
                  { value: 'token', label: t('templateDetail.accessPrivate') },
                  { value: 'public', label: t('templateDetail.accessPublic') },
                  { value: 'disabled', label: t('templateDetail.accessDisabled') },
                ];

            return (
              <Card
                key={output.id}
                data-testid={`simple-output-row-${output.id}`}
                data-output-id={output.id}
                className="flex flex-col"
              >
                <CardContent className="flex flex-1 flex-col gap-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="truncate font-mono text-sm font-semibold text-text">{output.slug}</h3>
                      <p className="text-[11px] text-text-muted">
                        {output.access === 'disabled'
                          ? t('templateDetail.outputDisabledHint')
                          : t('templateDetail.outputPublicationsHint')}
                      </p>
                    </div>
                    {output.access === 'disabled' ? (
                      <Badge variant="outline">{t('templateDetail.accessDisabled')}</Badge>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {output.clients.map((client) => {
                      const app = appForTemplateClient(client);
                      return (
                        <span
                          key={client}
                          className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-muted/60 py-0.5 pr-2 pl-0.5 text-[11px] text-text"
                        >
                          <AppIcon app={app ?? { id: client, name: templateClientLabel(client) }} size="sm" />
                          <span>{app?.name ?? templateClientLabel(client)}</span>
                        </span>
                      );
                    })}
                  </div>

                  <div className="mt-auto flex flex-wrap items-center gap-1.5">
                    <Button size="sm" variant="primary" asChild>
                      <Link
                        to="/subscriptions"
                        search={{ focus: output.id }}
                        data-testid={`output-view-publication-${output.id}`}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        <span>{t('templateDetail.viewPublication')}</span>
                      </Link>
                    </Button>

                    <select
                      aria-label={`${output.slug} ${t('templateDetail.accessLabel')}`}
                      data-testid={`output-access-${output.id}`}
                      disabled={readOnly || accessMutation.isPending}
                      value={output.access}
                      onChange={(e) =>
                        accessMutation.mutate({ id: output.id, access: e.target.value as PublicationAccess })
                      }
                      className="h-8 rounded-[var(--radius-sm)] border border-border bg-surface px-2 text-xs text-text focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
                    >
                      {accessOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>

                    {!readOnly ? (
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={t('templateDetail.removeClientBtn')}
                        data-testid={`output-remove-${output.id}`}
                        onClick={() => setRemoveTarget(output)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-danger" />
                      </Button>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <TemplateRuleConversionsCard
        templateId={view.template.id}
        availableClients={Array.from(existingClientIds)}
        hasUnsavedChanges={hasUnsavedChanges}
      />

      {addOpen ? (
        <Suspense fallback={null}>
          <AddClientDialog
            open={addOpen}
            templateId={view.template.id}
            templateSlug={view.template.slug}
            existingClients={existingClientIds}
            hasBoundNodes={view.nodes.bound}
            onOpenChange={setAddOpen}
          />
        </Suspense>
      ) : null}

      {removeTarget ? (
        <Suspense fallback={null}>
          <DeleteConfirmDialog
            open={Boolean(removeTarget)}
            title={t('templateDetail.removeClientConfirmTitle')}
            description={t('templateDetail.removeClientConfirmBody')}
            itemName={removeTarget.slug}
            submitting={removeMutation.isPending}
            onOpenChange={(open) => {
              if (!open) setRemoveTarget(null);
            }}
            onConfirm={async () => {
              if (removeTarget) await removeMutation.mutateAsync(removeTarget.id);
            }}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
