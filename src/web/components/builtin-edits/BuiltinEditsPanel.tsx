import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, RotateCcw, Sparkles, Undo2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { BuiltinEditView } from '../../../application/builtin-edits';
import { replayBuiltinEditOpsOnUpstream, type EditableBuiltinObject } from '../../../domain/builtin-edits';
import { useI18n } from '../../i18n';
import { formatApiError, readApiJson } from '../../lib/api';
import { builtinEditQueryOptions, queryKeys } from '../../lib/query';
import { useToast } from '../../lib/toast';
import { snapshotFieldLabelKey } from '../history/history-view';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';

/** Kinds that can be edited in place (design r3 §4.2). Templates are edited on their own page. */
export type BuiltinEditsPanelKind = 'pool' | 'card';

type BuiltinEditsPanelProps = {
  /** Built-in object family: node pools and policy groups both use this panel. */
  kind: BuiltinEditsPanelKind;
  /** Built-in key: pool key (`hk`) or policy-group id (`openai`). */
  editKey: string;
  readOnly?: boolean;
  onChanged?: () => void | Promise<void>;
};

type OrphanedChange = { description: string; reason: string };

/**
 * "My changes" panel for built-in blocks (design r3 §4.2): plain-language change list
 * with per-item undo, restore-default, and the upstream-update flow.
 */
export function BuiltinEditsPanel({ kind, editKey, readOnly = false, onChanged }: BuiltinEditsPanelProps) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const [confirmReset, setConfirmReset] = useState(false);
  const [dismissedAt, setDismissedAt] = useState<string | null>(null);
  const [orphanedNotice, setOrphanedNotice] = useState<OrphanedChange[]>([]);

  const editQuery = useQuery({ ...builtinEditQueryOptions(kind, editKey, locale), enabled: Boolean(editKey) });
  const data: BuiltinEditView | undefined = editQuery.data;

  /** Same as the typed client, but with the `?locale=` the route reads but does not declare. */
  const request = async <T,>(subpath: string, init?: RequestInit): Promise<T> => {
    const url = `/api/builtin-edits/${kind}/${encodeURIComponent(editKey)}${subpath}?locale=${encodeURIComponent(locale)}`;
    return readApiJson<T>(
      await fetch(url, {
        credentials: 'same-origin',
        ...init,
        headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
      }),
    );
  };

  const cacheResult = (result: BuiltinEditView) => {
    queryClient.setQueryData(queryKeys.pools.builtinEdit(kind, editKey, locale), result);
  };

  const finish = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.pools.builtinEdit(kind, editKey, locale) });
    await onChanged?.();
  };

  const revertMutation = useMutation({
    mutationFn: async (index: number) =>
      request<BuiltinEditView>('/revert', { method: 'POST', body: JSON.stringify({ index }) }),
    onSuccess: async (result) => {
      cacheResult(result);
      await finish();
      notify({ title: t('builtinEdits.revertedToast'), variant: 'success' });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const adoptMutation = useMutation({
    mutationFn: async () =>
      request<BuiltinEditView & { orphanedOps: Array<{ description: string; reason: string }> }>('/adopt-upstream', {
        method: 'POST',
      }),
    onSuccess: async (result) => {
      cacheResult(result);
      setDismissedAt(null);
      setOrphanedNotice(result.orphanedOps.map((item) => ({ description: item.description, reason: item.reason })));
      await finish();
      notify({
        title: result.orphanedOps.length
          ? t('builtinEdits.adoptOrphanToast').replace('{count}', String(result.orphanedOps.length))
          : t('builtinEdits.adoptToast'),
        variant: 'success',
      });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const resetMutation = useMutation({
    mutationFn: async () => request<{ reset: boolean }>('', { method: 'DELETE' }),
    onSuccess: async () => {
      setConfirmReset(false);
      await finish();
      notify({ title: t('builtinEdits.resetToast'), variant: 'success' });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  /**
   * Before adopting an upstream update we can tell which of the current edits would no
   * longer apply by replaying them on the new default locally (the same rule the server uses).
   */
  const orphanedByIndex = useMemo(() => {
    const map = new Map<number, string>();
    if (!data?.upstreamChanged || !data.upstreamBase) return map;
    const replay = replayBuiltinEditOpsOnUpstream(kind, data.upstreamBase as EditableBuiltinObject, data.ops);
    for (const item of replay.orphanedOps) map.set(item.index, item.reason);
    return map;
  }, [data, kind]);

  if (!editKey) return null;

  if (editQuery.isLoading) {
    return (
      <div
        data-testid="builtin-edits-panel-loading"
        className="h-24 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted"
      />
    );
  }

  if (editQuery.isError || !data) {
    return (
      <div
        data-testid="builtin-edits-panel-error"
        className="flex items-center gap-2 rounded-[var(--radius-lg)] border border-border bg-surface px-3.5 py-3 text-xs text-danger"
      >
        <AlertTriangle className="h-4 w-4" />
        <span>{formatApiError(editQuery.error, locale)}</span>
      </div>
    );
  }

  const showUpstream = data.upstreamChanged && dismissedAt !== data.updatedAt;
  const upstreamChanges = data.upstreamDiff?.changes ?? [];

  return (
    <section
      data-testid="builtin-edits-panel"
      className="flex flex-col gap-3 rounded-[var(--radius-lg)] border border-border bg-surface p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-text">{t('builtinEdits.title')}</h2>
          <Badge variant="outline" data-testid="builtin-edits-count">
            {data.ops.length > 0
              ? t('builtinEdits.count').replace('{count}', String(data.ops.length))
              : t('builtinEdits.empty')}
          </Badge>
        </div>
        {data.ops.length > 0 && !readOnly ? (
          confirmReset ? (
            <div className="flex items-center gap-1.5" data-testid="builtin-edits-reset-confirm">
              <span className="text-xs text-text">{t('builtinEdits.resetConfirm')}</span>
              <Button
                size="sm"
                variant="danger"
                data-testid="builtin-edits-reset-confirm-btn"
                disabled={resetMutation.isPending}
                onClick={() => resetMutation.mutate()}
              >
                <Check className="h-3.5 w-3.5" />
                <span>{t('builtinEdits.resetConfirmBtn')}</span>
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmReset(false)}>
                <X className="h-3.5 w-3.5" />
                <span>{t('builtinEdits.resetCancel')}</span>
              </Button>
            </div>
          ) : (
            <Button size="sm" variant="outline" data-testid="builtin-edits-reset" onClick={() => setConfirmReset(true)}>
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{t('builtinEdits.resetBtn')}</span>
            </Button>
          )
        ) : null}
      </div>

      {showUpstream ? (
        <div
          data-testid="builtin-edits-upstream"
          className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-warning bg-surface-muted p-3"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <div className="flex flex-col gap-0.5">
              <p className="text-sm font-semibold text-text">{t('builtinEdits.upstreamTitle')}</p>
              <p className="text-xs text-text-muted">{t('builtinEdits.upstreamBody')}</p>
            </div>
          </div>

          {upstreamChanges.length > 0 ? (
            <div data-testid="builtin-edits-upstream-diff" className="flex flex-col gap-1">
              <p className="text-[11px] font-medium text-text-muted">{t('builtinEdits.upstreamChangesTitle')}</p>
              <ul className="flex flex-wrap gap-1.5">
                {upstreamChanges.map((change) => (
                  <li key={change.field}>
                    <Badge variant="outline">{t(snapshotFieldLabelKey(change.field))}</Badge>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {!readOnly ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="primary"
                data-testid="builtin-edits-adopt"
                disabled={adoptMutation.isPending}
                onClick={() => adoptMutation.mutate()}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>{t('builtinEdits.adoptBtn')}</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                data-testid="builtin-edits-dismiss"
                onClick={() => setDismissedAt(data.updatedAt)}
              >
                <span>{t('builtinEdits.dismissBtn')}</span>
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {orphanedNotice.length > 0 ? (
        <div
          data-testid="builtin-edits-orphaned"
          className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border border-border bg-bg p-3"
        >
          <p className="text-xs font-medium text-text">
            {t('builtinEdits.orphanedTitle').replace('{count}', String(orphanedNotice.length))}
          </p>
          <p className="text-[11px] text-text-muted">{t('builtinEdits.orphanedHint')}</p>
          <ul className="flex flex-col gap-1">
            {orphanedNotice.map((item, index) => (
              <li key={`${index}:${item.description}`} className="flex flex-wrap items-center gap-1.5 text-xs">
                <Badge variant="danger">{t('builtinEdits.orphanedBadge')}</Badge>
                <span className="text-text">{item.description || item.reason}</span>
              </li>
            ))}
          </ul>
          <div>
            <Button size="sm" variant="ghost" onClick={() => setOrphanedNotice([])}>
              <span>{t('common.close')}</span>
            </Button>
          </div>
        </div>
      ) : null}

      {data.ops.length === 0 ? (
        <p data-testid="builtin-edits-empty" className="text-xs text-text-muted">
          {t('builtinEdits.empty')}
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5" data-testid="builtin-edits-list">
          {data.ops.map((op, index) => {
            const orphanedReason = orphanedByIndex.get(index);
            const description = data.descriptions[index] ?? `${op.op} ${op.path}`;
            return (
              <li
                key={`${index}:${op.op}:${op.path}`}
                data-testid={`builtin-edit-row-${index}`}
                className="flex flex-wrap items-start justify-between gap-2 rounded-[var(--radius-md)] border border-border bg-bg px-3 py-2"
              >
                <div className="flex min-w-0 items-start gap-2">
                  <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-muted text-[11px] font-semibold text-text-muted">
                    {index + 1}
                  </span>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="break-words text-xs text-text">{description}</span>
                    {orphanedReason ? (
                      <Badge variant="danger" data-testid={`builtin-edit-orphaned-${index}`}>
                        {t('builtinEdits.orphanedBadge')}
                      </Badge>
                    ) : null}
                  </div>
                </div>
                {!readOnly ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid={`builtin-edit-revert-${index}`}
                    disabled={revertMutation.isPending}
                    onClick={() => revertMutation.mutate(index)}
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                    <span>{orphanedReason ? t('builtinEdits.orphanedRemoveBtn') : t('builtinEdits.revertBtn')}</span>
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
