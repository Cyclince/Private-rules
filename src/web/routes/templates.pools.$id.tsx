import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { AlertTriangle, ArrowLeft, History, ShieldAlert, Trash2 } from 'lucide-react';
import { lazy, Suspense, useMemo, useState } from 'react';
import type { PoolApiItem } from '../../application/pools';
import { RegionBlockIcon } from '../components/blocks/RegionBlockIcon';
import { SectionSubNav } from '../components/layout/SectionSubNav';
import { builtinPoolKey, evaluatePoolDeleteGuard, poolHistoryTarget } from '../components/pools/pool-view';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent } from '../components/ui/card';
import { loadPageTranslations, useI18n } from '../i18n';
import { api, ApiClientError, formatApiError, readApiJson } from '../lib/api';
import { isTelegramSession, requireAuthBeforeLoad } from '../lib/auth-guard';
import {
  authMeQueryOptions,
  invalidatePools,
  invalidateTemplates,
  poolDetailQueryOptions,
  poolsListQueryOptions,
  templatesListQueryOptions,
} from '../lib/query';
import { sharedElementStyle, SHARED_ELEMENT_NAMES } from '../lib/shared-element';
import { useToast } from '../lib/toast';

const PoolForm = lazy(() => import('../components/pools/PoolForm').then((m) => ({ default: m.PoolForm })));
const BuiltinEditsPanel = lazy(() =>
  import('../components/builtin-edits/BuiltinEditsPanel').then((m) => ({ default: m.BuiltinEditsPanel })),
);
const HistoryDrawer = lazy(() =>
  import('../components/history/HistoryDrawer').then((m) => ({ default: m.HistoryDrawer })),
);
const DeleteConfirmDialog = lazy(() =>
  import('../components/rulesets/DeleteConfirmDialog').then((m) => ({ default: m.DeleteConfirmDialog })),
);

export const Route = createFileRoute('/templates/pools/$id')({
  beforeLoad: async ({ context, location }) => {
    await Promise.all([requireAuthBeforeLoad(context.queryClient, location.href), loadPageTranslations()]);
  },
  component: PoolDetailPage,
});

type DeleteBlocked = { id: string; name: string };

function PoolDetailPage() {
  const { id } = Route.useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t, locale } = useI18n();
  const { notify } = useToast();

  const authQuery = useQuery(authMeQueryOptions());
  const inTelegram = isTelegramSession(authQuery.data);

  const poolQuery = useQuery(poolDetailQueryOptions(id));
  const poolsQuery = useQuery(poolsListQueryOptions());
  const templatesQuery = useQuery(templatesListQueryOptions({ limit: 200 }));

  const [historyOpen, setHistoryOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [blocked, setBlocked] = useState<DeleteBlocked[] | null>(null);

  const pool = poolQuery.data?.pool;
  const historyTarget = pool ? poolHistoryTarget(pool) : null;

  const slotOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const template of templatesQuery.data?.templates ?? []) {
      for (const slot of template.baseBody.slots ?? []) {
        if (!map.has(slot.id)) map.set(slot.id, `${template.name} · ${slot.name}`);
      }
    }
    return [...map.entries()].map(([slotId, label]) => ({ id: slotId, label }));
  }, [templatesQuery.data]);

  const memberOptions = useMemo(() => {
    const currentIds = new Set<string>();
    if (pool) {
      currentIds.add(pool.id);
      currentIds.add(pool.poolId);
    }
    return (poolsQuery.data?.pools ?? [])
      .filter((candidate) => !currentIds.has(candidate.id) && !currentIds.has(candidate.poolId))
      .map((candidate) => ({ id: candidate.poolId, name: candidate.name }));
  }, [poolsQuery.data, pool]);

  const refreshAfterChange = async (next: PoolApiItem) => {
    await Promise.all([invalidatePools(queryClient, next.id), invalidateTemplates(queryClient)]);
  };

  const deleteMutation = useMutation({
    mutationFn: async () => readApiJson<{ deletedId: string }>(await api.api.pools[':id'].$delete({ param: { id } })),
    onSuccess: async () => {
      setDeleteOpen(false);
      await Promise.all([invalidatePools(queryClient), invalidateTemplates(queryClient)]);
      notify({ title: t('pools.deletedToast'), variant: 'success' });
      void navigate({ to: '/templates/pools' });
    },
    onError: (error) => {
      if (error instanceof ApiClientError && error.status === 409) {
        const details = error.details as { usedBy?: DeleteBlocked[] } | undefined;
        setBlocked(details?.usedBy ?? []);
        setDeleteOpen(false);
        return;
      }
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  if (poolQuery.isLoading) {
    return (
      <div className="flex flex-col gap-4">
        <div className="h-14 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
        <div className="h-10 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />
        <div className="h-80 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
      </div>
    );
  }

  if (poolQuery.isError || !pool) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
          <AlertTriangle className="h-8 w-8 text-warning" />
          <p className="text-sm font-medium text-text">
            {poolQuery.error ? formatApiError(poolQuery.error, locale) : t('pools.notFound')}
          </p>
          <Link
            to="/templates/pools"
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-md)] border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text hover:bg-surface-muted"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t('pools.backToList')}</span>
          </Link>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="pool-detail-page" data-pool-id={pool.id}>
      <SectionSubNav section="templates" />

      <header className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-border bg-surface px-3.5 py-3 shadow-sm">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Link
            to="/templates/pools"
            data-testid="pool-back-btn"
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[var(--radius-md)] border border-border bg-bg px-2.5 text-xs font-medium text-text-muted transition-colors hover:bg-surface-muted hover:text-text"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t('pools.backToList')}</span>
          </Link>
          <span style={sharedElementStyle(SHARED_ELEMENT_NAMES.templatesIcon)} className="inline-flex shrink-0">
            <RegionBlockIcon kind="pool" name={pool.name} icon={pool.icon} region={pool.region} size={32} />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h1 data-testid="pool-detail-title" className="truncate text-base font-semibold text-text sm:text-lg">
                {pool.name}
              </h1>
              <Badge variant={pool.origin === 'builtin' ? 'outline' : 'primary'}>
                {pool.origin === 'builtin' ? t('pools.builtinBadge') : t('pools.customBadge')}
              </Badge>
              {pool.edited ? (
                <Badge variant="warning" data-testid="pool-detail-edited">
                  {t('pools.editedBadge')}
                </Badge>
              ) : null}
            </div>
            <p className="mt-0.5 text-[11px] text-text-muted">{t('pools.detailSubtitle')}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="outline" data-testid="pool-history-btn" onClick={() => setHistoryOpen(true)}>
            <History className="h-3.5 w-3.5" />
            <span>{t('history.openButton')}</span>
          </Button>
          {pool.origin === 'user' && !inTelegram ? (
            <Button size="sm" variant="ghost" data-testid="pool-delete-btn" onClick={() => setDeleteOpen(true)}>
              <Trash2 className="h-3.5 w-3.5 text-danger" />
              <span className="text-danger">{t('pools.deleteBtn')}</span>
            </Button>
          ) : null}
        </div>
      </header>

      {inTelegram ? (
        <div
          role="status"
          data-testid="pools-telegram-readonly"
          className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-warning bg-surface-muted px-3.5 py-2.5 text-xs text-text"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <span>{t('templates.listTelegramReadOnly')}</span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5" data-testid="pool-usage-row">
        <span className="text-xs text-text-muted">
          {pool.usedBy.length > 0
            ? t('pools.usageLabel').replace('{count}', String(pool.usedBy.length))
            : t('pools.usageNone')}
        </span>
        {pool.usedBy.map((usage) => (
          <Link
            key={usage.id}
            to="/templates/$id"
            params={{ id: usage.id }}
            className="rounded-full border border-border bg-surface px-2.5 py-0.5 text-[11px] text-text hover:border-primary/40 hover:text-primary"
          >
            {usage.name}
          </Link>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Suspense fallback={<div className="h-96 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />}>
          <PoolForm
            pool={pool}
            slotOptions={slotOptions}
            memberOptions={memberOptions}
            readOnly={inTelegram}
            onSaved={refreshAfterChange}
          />
        </Suspense>

        {pool.origin === 'builtin' ? (
          <Suspense fallback={<div className="h-48 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />}>
            <BuiltinEditsPanel
              kind="pool"
              editKey={builtinPoolKey(pool.id) ?? ''}
              readOnly={inTelegram}
              onChanged={async () => {
                await Promise.all([invalidatePools(queryClient, pool.id), invalidateTemplates(queryClient)]);
              }}
            />
          </Suspense>
        ) : null}
      </div>

      {historyTarget ? (
        <Suspense fallback={null}>
          <HistoryDrawer
            open={historyOpen}
            onOpenChange={setHistoryOpen}
            kind={historyTarget.kind}
            objectId={historyTarget.objectId}
            readOnly={inTelegram}
            onRestored={async () => {
              await Promise.all([invalidatePools(queryClient, pool.id), invalidateTemplates(queryClient)]);
            }}
          />
        </Suspense>
      ) : null}

      {deleteOpen ? (
        <Suspense fallback={null}>
          {(() => {
            const deleteGuard = evaluatePoolDeleteGuard(pool);
            const hasReferencingTemplates = deleteGuard.referencingTemplates.length > 0;
            return (
              <DeleteConfirmDialog
                open={deleteOpen}
                title={hasReferencingTemplates ? t('pools.deleteBlockedTitle') : t('pools.deleteConfirmTitle')}
                description={
                  hasReferencingTemplates
                    ? t('pools.deleteBlockedBody')
                    : `${pool.name} — ${t('pools.deleteConfirmBody')}`
                }
                itemName={hasReferencingTemplates ? pool.name : undefined}
                confirmDisabled={!deleteGuard.allowed}
                warningContent={
                  hasReferencingTemplates ? (
                    <div
                      role="alert"
                      data-testid="pool-delete-in-use-warning"
                      className="flex flex-col gap-2 rounded-[var(--radius-sm)] border border-warning/50 bg-warning/10 px-3 py-2.5 text-xs text-text"
                    >
                      <div className="flex items-center gap-1.5 font-semibold text-warning">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>{t('pools.deleteBlockedTitle')}</span>
                      </div>
                      <ul className="flex flex-wrap gap-1.5" data-testid="pool-delete-referencing-templates">
                        {deleteGuard.referencingTemplates.map((usage) => (
                          <li key={usage.id}>
                            <Link
                              to="/templates/$id"
                              params={{ id: usage.id }}
                              onClick={() => setDeleteOpen(false)}
                              className="rounded-full border border-border bg-surface px-2.5 py-0.5 text-[11px] text-text hover:border-primary/40 hover:text-primary"
                            >
                              {usage.name}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null
                }
                submitting={deleteMutation.isPending}
                onOpenChange={setDeleteOpen}
                onConfirm={() => {
                  if (!deleteGuard.allowed) return;
                  deleteMutation.mutate();
                }}
              />
            );
          })()}
        </Suspense>
      ) : null}

      {blocked ? (
        <Card data-testid="pool-delete-blocked">
          <CardContent className="flex flex-col gap-2 py-4">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-warning" />
              <span className="text-sm font-semibold text-text">{t('pools.deleteBlockedTitle')}</span>
            </div>
            <p className="text-xs text-text-muted">{t('pools.deleteBlockedBody')}</p>
            <ul className="flex flex-wrap gap-1.5">
              {blocked.map((usage) => (
                <li key={usage.id}>
                  <Link
                    to="/templates/$id"
                    params={{ id: usage.id }}
                    className="rounded-full border border-border bg-surface px-2.5 py-0.5 text-[11px] text-text hover:border-primary/40 hover:text-primary"
                  >
                    {usage.name}
                  </Link>
                </li>
              ))}
            </ul>
            <div>
              <Button
                size="sm"
                variant="ghost"
                data-testid="pool-delete-blocked-close"
                onClick={() => setBlocked(null)}
              >
                {t('common.close')}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
