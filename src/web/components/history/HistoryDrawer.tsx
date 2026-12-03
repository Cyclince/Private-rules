import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, GitCompare, Pin, PinOff, RotateCcw, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { SnapshotKind, SnapshotSummary } from '../../../shared/schemas/snapshot';
import { useI18n } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import {
  invalidateSnapshots,
  snapshotDiffQueryOptions,
  snapshotsQueryOptions,
  type SnapshotDiffPayload,
} from '../../lib/query';
import { useToast } from '../../lib/toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '../ui/sheet';
import {
  buildDiffRows,
  buildHistoryEntries,
  buildModuleDiffItems,
  formatDiffValue,
  hasVisibleDiff,
  localizeSnapshotSummary,
  snapshotFieldLabelKey,
  snapshotReasonLabelKey,
} from './history-view';

export type HistoryDrawerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: SnapshotKind;
  objectId: string;
  readOnly?: boolean;
  onRestored?: () => void | Promise<void>;
  testId?: string;
};

/**
 * Shared "history" drawer (design r3 §4.2): time-labelled snapshots, compare with the
 * current content, one-click restore (which records its own snapshot) and pin.
 * It is intentionally generic so templates, pools and policy groups can reuse it.
 */
export function HistoryDrawer({
  open,
  onOpenChange,
  kind,
  objectId,
  readOnly = false,
  onRestored,
  testId = 'history-drawer',
}: HistoryDrawerProps) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const [compareId, setCompareId] = useState<string | null>(null);
  const [restoreId, setRestoreId] = useState<string | null>(null);

  const listQuery = useQuery({ ...snapshotsQueryOptions(kind, objectId), enabled: open });
  const diffQuery = useQuery({ ...snapshotDiffQueryOptions(compareId ?? ''), enabled: open && Boolean(compareId) });

  const entries = useMemo(() => buildHistoryEntries(listQuery.data?.snapshots ?? []), [listQuery.data]);
  const valueLabels = { on: t('history.valueOn'), off: t('history.valueOff'), empty: '—' };

  const restoreMutation = useMutation({
    mutationFn: async (snapshotId: string) =>
      readApiJson<{ restored: boolean }>(await api.api.snapshots[':id'].restore.$post({ param: { id: snapshotId } })),
    onSuccess: async () => {
      setRestoreId(null);
      setCompareId(null);
      await invalidateSnapshots(queryClient, kind, objectId);
      await onRestored?.();
      notify({ title: t('history.restoredToast'), variant: 'success' });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const pinMutation = useMutation({
    mutationFn: async ({ snapshotId, pinned }: { snapshotId: string; pinned: boolean }) =>
      readApiJson<{ snapshot: SnapshotSummary }>(
        await api.api.snapshots[':id'].pin.$post({ param: { id: snapshotId }, json: { pinned } }),
      ),
    onSuccess: async (_data, variables) => {
      await invalidateSnapshots(queryClient, kind, objectId);
      notify({
        title: variables.pinned ? t('history.pinnedToast') : t('history.unpinnedToast'),
        variant: 'success',
      });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const renderSummary = (summary: string, reason: SnapshotSummary['reason']) => {
    const localized = localizeSnapshotSummary(summary);
    if (localized.kind === 'key') return t(localized.key);
    if (localized.kind === 'changed') {
      const fields = localized.fields.map((field) => t(snapshotFieldLabelKey(field))).join('、');
      return t('history.summary.changed').replace('{count}', localized.count).replace('{fields}', fields);
    }
    if (localized.kind === 'restored') {
      return t('history.summary.restoredFrom').replace('{time}', localized.time);
    }
    if (localized.kind === 'sync') {
      return t(localized.key).replace('{name}', localized.name);
    }
    return localized.text || t(snapshotReasonLabelKey(reason));
  };

  const renderDiff = (diff: SnapshotDiffPayload) => {
    const rows = buildDiffRows(diff);
    if (!hasVisibleDiff(diff) || rows.length === 0) {
      return <p className="text-xs text-text-muted">{t('history.noChanges')}</p>;
    }
    return (
      <div className="flex flex-col gap-2" data-testid="history-diff-rows">
        <p className="text-[11px] font-medium uppercase tracking-wide text-text-muted">{t('history.compareTitle')}</p>
        <ul className="flex flex-col gap-1.5">
          {rows.map((row) => {
            const kindLabel =
              row.kind === 'added'
                ? t('history.changeAdded')
                : row.kind === 'removed'
                  ? t('history.changeRemoved')
                  : t('history.changeModified');
            const moduleChanges = row.field === 'modules' ? buildModuleDiffItems(row.before, row.after) : [];
            return (
              <li
                key={row.field}
                data-testid={`history-diff-${row.field}`}
                className="rounded-[var(--radius-sm)] border border-border bg-bg px-2.5 py-1.5 text-xs"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-text">{t(row.labelKey)}</span>
                  <Badge variant={row.kind === 'removed' ? 'danger' : row.kind === 'added' ? 'success' : 'outline'}>
                    {kindLabel}
                  </Badge>
                </div>
                {moduleChanges.length > 0 ? (
                  <ul className="mt-1.5 flex flex-col gap-1" data-testid="history-diff-modules-list">
                    {moduleChanges.map((mod, idx) => {
                      const modBadgeVariant =
                        mod.kind === 'enabled' || mod.kind === 'added'
                          ? 'success'
                          : mod.kind === 'disabled' || mod.kind === 'removed'
                            ? 'danger'
                            : 'outline';
                      const modLabelKey =
                        mod.kind === 'enabled'
                          ? 'history.moduleEnabled'
                          : mod.kind === 'disabled'
                            ? 'history.moduleDisabled'
                            : mod.kind === 'added'
                              ? 'history.moduleAdded'
                              : mod.kind === 'removed'
                                ? 'history.moduleRemoved'
                                : 'history.moduleParamsChanged';
                      return (
                        <li
                          key={`${mod.id}:${mod.kind}:${idx}`}
                          data-testid={`history-diff-module-${mod.id}-${mod.kind}`}
                          className="flex flex-wrap items-center gap-1.5 rounded-[var(--radius-sm)] bg-surface-muted/60 px-2 py-1 text-[11px]"
                        >
                          <span className="font-medium text-text">{mod.name}</span>
                          {mod.name !== mod.id ? <span className="font-mono text-text-muted">({mod.id})</span> : null}
                          <Badge variant={modBadgeVariant}>{t(modLabelKey)}</Badge>
                          {mod.kind === 'paramsChanged' ? (
                            <span className="break-all text-text-muted">
                              {mod.beforeParamsSummary ?? valueLabels.empty} →{' '}
                              {mod.afterParamsSummary ?? valueLabels.empty}
                            </span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <div className="mt-1 flex flex-wrap items-baseline gap-1.5 text-text-muted">
                    {row.kind !== 'added' ? (
                      <span>
                        <span className="text-[11px]">{t('history.before')}</span>{' '}
                        <span className="break-all text-text">{formatDiffValue(row.before, valueLabels)}</span>
                      </span>
                    ) : null}
                    {row.kind === 'modified' ? <span aria-hidden="true">→</span> : null}
                    {row.kind !== 'removed' ? (
                      <span>
                        <span className="text-[11px]">{t('history.after')}</span>{' '}
                        <span className="break-all text-text">{formatDiffValue(row.after, valueLabels)}</span>
                      </span>
                    ) : null}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" data-testid={testId} className="max-w-lg overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{t('history.title')}</SheetTitle>
          <p className="text-xs text-text-muted">{t('history.subtitle')}</p>
        </SheetHeader>

        {listQuery.isLoading ? (
          <div className="flex flex-col gap-2" data-testid="history-loading">
            <div className="h-16 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />
            <div className="h-16 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />
            <div className="h-16 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />
          </div>
        ) : entries.length === 0 ? (
          <p data-testid="history-empty" className="text-sm text-text-muted">
            {t('history.empty')}
          </p>
        ) : (
          <ol className="flex flex-col gap-2" data-testid="history-list">
            {entries.map((entry) => {
              const isComparing = compareId === entry.id;
              const isConfirmingRestore = restoreId === entry.id;
              return (
                <li
                  key={entry.id}
                  data-testid={`history-entry-${entry.id}`}
                  className="rounded-[var(--radius-md)] border border-border bg-surface p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          data-testid={`history-time-${entry.id}`}
                          className="text-sm font-semibold tabular-nums text-text"
                        >
                          {entry.timeLabel}
                        </span>
                        {entry.pinned ? (
                          <Badge variant="warning" data-testid={`history-pinned-${entry.id}`}>
                            {t('history.pinnedBadge')}
                          </Badge>
                        ) : null}
                        <Badge variant="outline">{t(snapshotReasonLabelKey(entry.reason))}</Badge>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-xs text-text-muted">
                        {renderSummary(entry.summary, entry.reason)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        data-testid={`history-pin-${entry.id}`}
                        disabled={readOnly || pinMutation.isPending}
                        aria-label={entry.pinned ? t('history.unpinBtn') : t('history.pinBtn')}
                        title={entry.pinned ? t('history.unpinBtn') : t('history.pinBtn')}
                        onClick={() => pinMutation.mutate({ snapshotId: entry.id, pinned: !entry.pinned })}
                      >
                        {entry.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                        <span>{entry.pinned ? t('history.unpinBtn') : t('history.pinBtn')}</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        data-testid={`history-compare-${entry.id}`}
                        onClick={() => setCompareId(isComparing ? null : entry.id)}
                      >
                        <GitCompare className="h-3.5 w-3.5" />
                        <span>{isComparing ? t('history.hideCompareBtn') : t('history.compareBtn')}</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid={`history-restore-${entry.id}`}
                        disabled={readOnly}
                        onClick={() => setRestoreId(isConfirmingRestore ? null : entry.id)}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>{t('history.restoreBtn')}</span>
                      </Button>
                    </div>
                  </div>

                  {isConfirmingRestore ? (
                    <div
                      data-testid={`history-restore-confirm-${entry.id}`}
                      className="mt-2 rounded-[var(--radius-sm)] border border-warning/60 bg-surface-muted px-2.5 py-2"
                    >
                      <p className="text-xs text-text">{t('history.restoreConfirm')}</p>
                      <div className="mt-1.5 flex items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="primary"
                          data-testid={`history-restore-confirm-btn-${entry.id}`}
                          disabled={restoreMutation.isPending}
                          onClick={() => restoreMutation.mutate(entry.id)}
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>{t('history.restoreConfirmBtn')}</span>
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          data-testid={`history-restore-cancel-${entry.id}`}
                          onClick={() => setRestoreId(null)}
                        >
                          <X className="h-3.5 w-3.5" />
                          <span>{t('common.cancel')}</span>
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {isComparing ? (
                    <div className="mt-2 border-t border-border/70 pt-2" data-testid={`history-diff-panel-${entry.id}`}>
                      {diffQuery.isLoading || diffQuery.data?.snapshotId !== entry.id ? (
                        <div className="h-12 animate-pulse rounded-[var(--radius-sm)] bg-surface-muted" />
                      ) : diffQuery.isError || !diffQuery.data ? (
                        <p className="text-xs text-danger">{formatApiError(diffQuery.error, locale)}</p>
                      ) : (
                        renderDiff(diffQuery.data)
                      )}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </SheetContent>
    </Sheet>
  );
}
