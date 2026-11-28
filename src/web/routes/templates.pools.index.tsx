import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { Layers, Plus, ShieldAlert } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import type { PoolApiItem } from '../../application/pools';
import { SectionSubNav } from '../components/layout/SectionSubNav';
import {
  duplicatePoolNames,
  filterPoolsForList,
  poolKindLabelKey,
  poolTypeLabelKey,
  summarizePoolCard,
  unusedCustomPools,
} from '../components/pools/pool-view';
import { buildPoolFilterChips, poolFilterChipLabel } from '../components/pools/pool-filter-summary';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent } from '../components/ui/card';
import { EmptyState } from '../components/ui/empty-state';
import { loadPageTranslations, useI18n } from '../i18n';
import { isTelegramSession, requireAuthBeforeLoad } from '../lib/auth-guard';
import { formatMonthDayTime } from '../lib/date';
import { authMeQueryOptions, poolsListQueryOptions } from '../lib/query';
import { sharedElementStyle, SHARED_ELEMENT_NAMES, staggerStyle, templateGlyph } from '../lib/shared-element';

const PoolCreateDialog = lazy(() =>
  import('../components/pools/PoolCreateDialog').then((m) => ({ default: m.PoolCreateDialog })),
);

export const Route = createFileRoute('/templates/pools/')({
  beforeLoad: async ({ context, location }) => {
    await Promise.all([requireAuthBeforeLoad(context.queryClient, location.href), loadPageTranslations()]);
  },
  component: PoolsListPage,
});

function PoolsListPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const authQuery = useQuery(authMeQueryOptions());
  const inTelegram = isTelegramSession(authQuery.data);
  const listQuery = useQuery(poolsListQueryOptions());
  const [createOpen, setCreateOpen] = useState(false);
  const [unusedOnly, setUnusedOnly] = useState(false);

  const pools = listQuery.data?.pools ?? [];
  const unusedPools = unusedCustomPools(pools);
  const duplicateNames = duplicatePoolNames(pools);
  // "有 N 个..." row (B4-POLISH1): a display filter only — bulk delete needs a back-end API.
  const groups = filterPoolsForList(pools, unusedOnly);

  const openPool = (pool: PoolApiItem) => {
    void navigate({ to: '/templates/pools/$id', params: { id: pool.id } });
  };

  const renderCard = (pool: PoolApiItem, index: number) => {
    const summary = summarizePoolCard(pool);
    const copiedTime = duplicateNames.has(pool.name.trim()) ? formatMonthDayTime(pool.createdAt) : null;
    // Node pool patterns are regular expressions: the card shows readable keywords only
    // (B4-W6b); the raw expression lives in the detail page's collapsed "advanced" area.
    const filterChips: Array<{ key: string; label: string }> = [];
    if (summary.region)
      filterChips.push({ key: 'region', label: t('pools.regionChip').replace('{code}', summary.region) });
    for (const chip of buildPoolFilterChips(summary.include, summary.exclude)) {
      filterChips.push({ key: chip.key, label: poolFilterChipLabel(chip, t) });
    }
    if (summary.memberCount > 0) {
      filterChips.push({
        key: 'members',
        label: t('pools.membersChip').replace('{count}', String(summary.memberCount)),
      });
    }

    return (
      <Card
        key={pool.id}
        interactive
        data-testid={`pool-card-${pool.id}`}
        style={staggerStyle(index)}
        className="motion-card motion-stagger-item flex flex-col justify-between hover:border-primary/40"
      >
        <CardContent className="flex flex-1 flex-col justify-between gap-3 p-4">
          <div className="flex flex-col gap-2">
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-start gap-2.5">
                <span
                  aria-hidden="true"
                  style={sharedElementStyle(SHARED_ELEMENT_NAMES.templatesIcon)}
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-surface-muted text-base"
                >
                  {templateGlyph(pool.name)}
                </span>
                <div className="min-w-0">
                  <Link
                    to="/templates/pools/$id"
                    params={{ id: pool.id }}
                    style={sharedElementStyle(SHARED_ELEMENT_NAMES.templatesTitle)}
                    className="block truncate text-base font-semibold text-text hover:text-primary"
                    data-testid={`pool-open-${pool.id}`}
                  >
                    {pool.name}
                  </Link>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <Badge variant={pool.origin === 'builtin' ? 'outline' : 'primary'}>
                      {pool.origin === 'builtin' ? t('pools.builtinBadge') : t('pools.customBadge')}
                    </Badge>
                    {pool.edited ? (
                      <Badge variant="warning" data-testid={`pool-edited-${pool.id}`}>
                        {t('pools.editedBadge')}
                      </Badge>
                    ) : null}
                    <Badge variant="outline">{t(poolKindLabelKey(pool.kind))}</Badge>
                  </div>
                  {copiedTime ? (
                    <span className="mt-1 block text-[11px] text-text-muted">
                      {t('templates.copiedAtHint').replace('{time}', copiedTime)}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-1 text-xs">
              <div className="flex items-center gap-2">
                <span className="w-14 shrink-0 text-text-muted">{t('pools.typeLabel')}</span>
                <span className="font-medium text-text" data-testid={`pool-type-${pool.id}`}>
                  {t(poolTypeLabelKey(pool.type))}
                </span>
              </div>
              <div className="flex items-start gap-2">
                <span className="w-14 shrink-0 text-text-muted">{t('pools.sourceLabel')}</span>
                <span className="text-text">
                  {summary.sourceCount === 0
                    ? t('pools.sourceAll')
                    : `${t('pools.sourceCustom')} · ${summary.sourceCount}`}
                </span>
              </div>
              {filterChips.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5" data-testid={`pool-filters-${pool.id}`}>
                  {filterChips.map((chip) => (
                    <Badge
                      key={chip.key}
                      variant="outline"
                      data-testid={`pool-filter-${pool.id}-${chip.key}`}
                      className="text-[11px] font-normal"
                    >
                      {chip.label}
                    </Badge>
                  ))}
                </div>
              ) : (
                <span className="text-[11px] text-text-muted">{t('pools.allNodes')}</span>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-2.5">
            <span className="text-xs text-text-muted" data-testid={`pool-usage-${pool.id}`}>
              {summary.usageCount > 0
                ? t('pools.usageLabel').replace('{count}', String(summary.usageCount))
                : t('pools.usageNone')}
            </span>
            <Button size="sm" variant="outline" data-testid={`pool-open-btn-${pool.id}`} onClick={() => openPool(pool)}>
              <Layers className="h-3.5 w-3.5" />
              <span>{t('common.edit')}</span>
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  };

  return (
    <div className="flex flex-col gap-5" data-testid="pools-page">
      <SectionSubNav section="templates" />

      <div className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-lg)] border border-border bg-surface p-4 shadow-sm sm:p-5">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-tight text-text">{t('pools.title')}</h1>
          <p className="text-sm text-text-muted">{t('pools.subtitle')}</p>
        </div>
        {!inTelegram ? (
          <Button variant="primary" size="md" data-testid="pools-new-btn" onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" />
            <span>{t('pools.newBtn')}</span>
          </Button>
        ) : (
          <div
            data-testid="pools-telegram-readonly"
            className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning bg-surface-muted px-3 py-2 text-xs text-text"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <span>{t('templates.listTelegramReadOnly')}</span>
          </div>
        )}
      </div>

      {!listQuery.isLoading && !listQuery.isError && unusedPools.length > 0 ? (
        <div
          data-testid="pools-unused-summary"
          className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-border bg-surface-muted/50 px-3 py-2"
        >
          <button
            type="button"
            data-testid="pools-unused-filter"
            aria-pressed={unusedOnly}
            onClick={() => setUnusedOnly((current) => !current)}
            className={`cursor-pointer rounded-[var(--radius-sm)] px-1 text-xs font-medium underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-primary ${
              unusedOnly ? 'text-primary' : 'text-text'
            }`}
          >
            {t('pools.unusedSummary').replace('{count}', String(unusedPools.length))}
          </button>
          {unusedOnly ? (
            <button
              type="button"
              data-testid="pools-unused-show-all"
              onClick={() => setUnusedOnly(false)}
              className="ml-auto cursor-pointer rounded-[var(--radius-sm)] border border-border bg-surface px-2 py-0.5 text-[11px] text-text-muted hover:text-text"
            >
              {t('pools.unusedShowAll')}
            </button>
          ) : null}
        </div>
      ) : null}

      {listQuery.isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          <div className="h-48 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
          <div className="h-48 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
          <div className="h-48 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
        </div>
      ) : listQuery.isError ? (
        <EmptyState title={t('common.refresh')} description={t('error.INTERNAL')} />
      ) : (
        <div className="flex flex-col gap-5">
          <section
            className={`flex flex-col gap-3 ${unusedOnly ? 'hidden' : ''}`}
            data-testid="pools-builtin-section"
            aria-hidden={unusedOnly}
          >
            <div className="flex flex-col gap-0.5">
              <h2 className="text-base font-semibold text-text">{t('pools.builtinGroup')}</h2>
              <p className="text-xs text-text-muted">{t('pools.builtinGroupHint')}</p>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {groups.builtin.map((pool, index) => renderCard(pool, index))}
            </div>
          </section>

          <section className="flex flex-col gap-3" data-testid="pools-custom-section">
            <div className="flex flex-col gap-0.5">
              <h2 className="text-base font-semibold text-text">{t('pools.customGroup')}</h2>
              <p className="text-xs text-text-muted">
                {unusedOnly
                  ? t('pools.unusedSummary').replace('{count}', String(unusedPools.length))
                  : t('pools.customGroupHint')}
              </p>
            </div>
            {groups.custom.length === 0 ? (
              <p
                data-testid="pools-custom-empty"
                className="rounded-[var(--radius-lg)] border border-dashed border-border bg-surface px-4 py-6 text-center text-xs text-text-muted"
              >
                {t('pools.customEmpty')}
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {groups.custom.map((pool, index) => renderCard(pool, index))}
              </div>
            )}
          </section>
        </div>
      )}

      {createOpen ? (
        <Suspense fallback={null}>
          <PoolCreateDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            onCreated={async (pool) => {
              setCreateOpen(false);
              await listQuery.refetch();
              void navigate({ to: '/templates/pools/$id', params: { id: pool.id } });
            }}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
