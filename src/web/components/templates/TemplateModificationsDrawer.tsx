import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Layers, RotateCcw, ShieldAlert } from 'lucide-react';
import { useId, useState } from 'react';
import type { OverlayConflict } from '../../../domain/templates';
import type { TemplateBody, TemplateRecord } from '../../../shared/schemas/template';
import { useI18n } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import {
  invalidatePublications,
  invalidateSnapshots,
  invalidateTemplates,
  templateDetailQueryOptions,
  templateModificationsQueryOptions,
} from '../../lib/query';
import { useToast } from '../../lib/toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet';
import { Skeleton } from '../ui/skeleton';
import {
  areModificationsInSyncWithOverlay,
  createModificationRevertTarget,
  formatModificationItem,
  verifyModificationTarget,
  type ModificationRevertTarget,
} from './template-community-helpers';

export type TemplateModificationsDrawerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templateId: string;
  readOnly?: boolean;
  hasUnsavedChanges?: boolean;
};

type RevertModificationResponse = {
  template: TemplateRecord;
  resolvedBody: TemplateBody;
  removedOpIndex: number;
  remainingCount: number;
  overlayConflicts: OverlayConflict[];
};

/**
 * Side drawer listing all overlay operations ("My modifications (N)") with
 * structured i18n summaries, human-readable target names, and identity-verified
 * single-op revert.
 */
export function TemplateModificationsDrawer({
  open,
  onOpenChange,
  templateId,
  readOnly = false,
  hasUnsavedChanges = false,
}: TemplateModificationsDrawerProps) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const confirmTitleId = useId();

  const modificationsQuery = useQuery({
    ...templateModificationsQueryOptions(templateId),
    enabled: open,
  });
  const detailQuery = useQuery({
    ...templateDetailQueryOptions(templateId),
    enabled: open,
  });

  const [pendingTarget, setPendingTarget] = useState<{
    identity: ModificationRevertTarget;
    title: string;
    targetLabel: string;
  } | null>(null);
  const [revertError, setRevertError] = useState<string | null>(null);

  const revertMutation = useMutation({
    mutationFn: async (identity: ModificationRevertTarget) => {
      const latest = await queryClient.fetchQuery({
        ...templateDetailQueryOptions(templateId),
        staleTime: 0,
      });
      if (!verifyModificationTarget(latest.template.overlay, identity)) {
        throw new Error('STALE_MODIFICATION_INDEX');
      }
      return readApiJson<RevertModificationResponse>(
        await api.api.templates[':id'].modifications[':opIndex'].$delete(
          {
            param: { id: templateId, opIndex: String(identity.opIndex) },
          },
          {
            init: {
              body: JSON.stringify({ expectedUpdatedAt: latest.template.updatedAt }),
            },
          },
        ),
      );
    },
    onSuccess: async (result) => {
      setPendingTarget(null);
      setRevertError(null);
      await Promise.all([
        invalidateTemplates(queryClient, templateId),
        invalidatePublications(queryClient),
        invalidateSnapshots(queryClient, 'template', templateId),
      ]);
      if (result.overlayConflicts.length > 0) {
        notify({
          title: t('templateModifications.revertedWithConflictsToast').replace(
            '{count}',
            String(result.overlayConflicts.length),
          ),
          variant: 'default',
        });
      } else {
        notify({ title: t('templateModifications.revertedToast'), variant: 'success' });
      }
    },
    onError: async (err) => {
      setPendingTarget(null);
      if (err instanceof Error && err.message === 'STALE_MODIFICATION_INDEX') {
        const msg = t('templateModifications.staleMismatchError');
        setRevertError(msg);
        await invalidateTemplates(queryClient, templateId);
        notify({ title: msg, variant: 'danger' });
        return;
      }
      const msg = formatApiError(err, locale);
      setRevertError(msg);
      notify({ title: msg, variant: 'danger' });
    },
  });

  const modifications = modificationsQuery.data?.modifications ?? [];
  const overlay = detailQuery.data?.template.overlay ?? [];
  const overlaySynced =
    !detailQuery.isLoading &&
    !modificationsQuery.isLoading &&
    Boolean(detailQuery.data) &&
    Boolean(modificationsQuery.data) &&
    areModificationsInSyncWithOverlay(modifications, overlay);
  const showSyncMismatch =
    !detailQuery.isLoading &&
    !modificationsQuery.isLoading &&
    Boolean(detailQuery.data) &&
    Boolean(modificationsQuery.data) &&
    !overlaySynced;

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="right" data-testid="template-modifications-drawer" className="flex flex-col gap-4">
          <SheetHeader>
            <SheetTitle className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-primary" />
              <span>{t('templateModifications.title').replace('{count}', String(modifications.length))}</span>
            </SheetTitle>
            <SheetDescription>{t('templateModifications.subtitle')}</SheetDescription>
          </SheetHeader>

          {hasUnsavedChanges ? (
            <div
              role="status"
              data-testid="modification-unsaved-draft-notice"
              className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning/60 bg-warning/10 px-3 py-2.5 text-xs text-text"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
              <span>{t('templateUpstream.unsavedDraftNotice')}</span>
            </div>
          ) : null}

          {showSyncMismatch ? (
            <div
              role="alert"
              data-testid="modification-sync-mismatch-alert"
              className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-danger/60 bg-danger/10 px-3 py-2.5 text-xs text-text"
            >
              <div className="flex items-start gap-2">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
                <span>{t('templateModifications.staleMismatchError')}</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="modification-sync-refresh-btn"
                onClick={() => void invalidateTemplates(queryClient, templateId)}
              >
                {t('common.refresh')}
              </Button>
            </div>
          ) : null}

          {revertError ? (
            <div
              role="alert"
              data-testid="modification-revert-error"
              className="flex items-start gap-2 rounded-[var(--radius-md)] border border-danger/60 bg-danger/10 px-3 py-2.5 text-xs text-text"
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
              <span>{revertError}</span>
            </div>
          ) : null}

          <div className="flex flex-1 flex-col gap-2 overflow-y-auto pr-1">
            {modificationsQuery.isLoading ? (
              <div className="flex flex-col gap-2" data-testid="template-modifications-loading">
                <Skeleton className="h-14" />
                <Skeleton className="h-14" />
                <Skeleton className="h-14" />
              </div>
            ) : modificationsQuery.isError ? (
              <div
                role="alert"
                data-testid="template-modifications-load-error"
                className="flex items-start gap-2 rounded-[var(--radius-md)] border border-danger/60 bg-danger/10 px-3 py-2.5 text-xs text-text"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
                <span>{formatApiError(modificationsQuery.error, locale)}</span>
              </div>
            ) : modifications.length === 0 ? (
              <div
                data-testid="template-modifications-empty"
                className="rounded-[var(--radius-md)] border border-dashed border-border px-4 py-8 text-center text-xs text-text-muted"
              >
                {t('templateModifications.empty')}
              </div>
            ) : (
              modifications.map((item) => {
                const { title, targetLabel } = formatModificationItem(item, t);
                return (
                  <div
                    key={`${item.opIndex}-${item.op}-${item.targetId}`}
                    data-testid={`modification-item-${item.opIndex}`}
                    className="flex items-start justify-between gap-3 rounded-[var(--radius-md)] border border-border bg-bg p-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline">#{item.opIndex + 1}</Badge>
                        <span
                          className="truncate text-xs font-semibold text-text"
                          data-testid="modification-target-name"
                        >
                          {targetLabel}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-text-muted" data-testid="modification-desc">
                        {title}
                      </p>
                    </div>
                    {!readOnly ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid={`modification-revert-btn-${item.opIndex}`}
                        disabled={revertMutation.isPending || hasUnsavedChanges || !overlaySynced}
                        onClick={() => {
                          setRevertError(null);
                          const identity = createModificationRevertTarget(item, overlay);
                          if (!identity) {
                            setRevertError(t('templateModifications.staleMismatchError'));
                            void invalidateTemplates(queryClient, templateId);
                            return;
                          }
                          setPendingTarget({
                            identity,
                            title,
                            targetLabel,
                          });
                        }}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>{t('templateModifications.revertBtn')}</span>
                      </Button>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        </SheetContent>
      </Sheet>

      <Dialog
        open={pendingTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !revertMutation.isPending) setPendingTarget(null);
        }}
      >
        <DialogContent data-testid="modification-revert-dialog" aria-labelledby={confirmTitleId}>
          <DialogHeader>
            <DialogTitle id={confirmTitleId}>{t('templateModifications.revertConfirmTitle')}</DialogTitle>
            <DialogDescription>{t('templateModifications.revertConfirmBody')}</DialogDescription>
          </DialogHeader>
          {pendingTarget ? (
            <div className="rounded-[var(--radius-sm)] border border-border bg-surface-muted px-3 py-2 text-xs text-text">
              <div className="font-semibold">{pendingTarget.targetLabel}</div>
              <div className="mt-0.5 text-text-muted">{pendingTarget.title}</div>
            </div>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={revertMutation.isPending}
              onClick={() => setPendingTarget(null)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              variant="danger"
              data-testid="modification-revert-confirm-btn"
              disabled={readOnly || hasUnsavedChanges || revertMutation.isPending}
              onClick={() => {
                if (pendingTarget && !hasUnsavedChanges) revertMutation.mutate(pendingTarget.identity);
              }}
            >
              {revertMutation.isPending ? t('common.loading') : t('templateModifications.revertConfirmBtn')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
