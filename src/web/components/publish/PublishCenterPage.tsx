import { useQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Filter, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getApp } from '../../../shared/apps';
import { pullObjectIdForRulesetSlug, pullObjectKey } from '../../../domain/stats/pull-identity';
import { useI18n, type MessageKey } from '../../i18n';
import { buildLastPullMap, pullStatsQueryOptions } from '../../lib/pulls';
import { publicationsListQueryOptions } from '../../lib/query';
import { authMeQueryOptions, rulesetsListQueryOptions } from '../../lib/query-core';
import { primeSharedElements, SHARED_ELEMENT_NAMES, staggerStyle } from '../../lib/shared-element';
import { BlockIcon } from '../blocks/BlockIcon';
import {
  getEnabledRuleCount,
  nextSortDirection,
  PUBLICATION_SORT_STORAGE_KEY,
  readStoredSubscriptionSort,
  resolveAccessPolicy,
  sortSubscriptionCategories,
  writeStoredSubscriptionSort,
  type AccessPolicy,
  type CategorySortKey,
  type SortDirection,
} from '../subscriptions/subscription-helpers';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardHeader } from '../ui/card';
import { EmptyState } from '../ui/empty-state';
import { Input } from '../ui/input';
import { SkeletonSwap } from '../ui/skeleton';
import { LastPullLine } from './LastPullLine';
import { PublicationCard } from './PublicationCard';
import {
  matchesStatusFilter,
  publicationStatus,
  rulesetStatus,
  sortPublications,
  type PublishKind,
  type PublishStatusFilter,
} from './publish-helpers';

const routeApi = getRouteApi('/subscriptions/');

const SORT_OPTIONS: ReadonlyArray<{ key: CategorySortKey; labelKey: MessageKey }> = [
  { key: 'alpha', labelKey: 'subscriptions.sortAlpha' },
  { key: 'count', labelKey: 'subscriptions.sortCount' },
  { key: 'created', labelKey: 'subscriptions.sortCreated' },
  { key: 'modified', labelKey: 'subscriptions.sortModified' },
];

const KIND_TABS: ReadonlyArray<{ value: PublishKind; labelKey: MessageKey }> = [
  { value: 'ruleset', labelKey: 'subscriptions.kindRulesetTab' },
  { value: 'config', labelKey: 'subscriptions.kindConfigTab' },
];

const STATUS_FILTERS: ReadonlyArray<{ value: PublishStatusFilter; labelKey: MessageKey }> = [
  { value: 'all', labelKey: 'subscriptions.filterAll' },
  { value: 'enabled', labelKey: 'subscriptions.filterEnabled' },
  { value: 'disabled', labelKey: 'subscriptions.filterDisabled' },
  { value: 'error', labelKey: 'subscriptions.filterError' },
];

function policyBadgeClass(policy: AccessPolicy): string {
  if (policy === 'token') return 'border-primary/25 bg-primary/15 text-primary';
  if (policy === 'public') return 'border-success/25 bg-success/15 text-success';
  return 'border-border bg-surface-muted text-text-muted';
}

function policyBadgeLabelKey(policy: AccessPolicy): MessageKey {
  if (policy === 'token') return 'subscriptions.policyBadgeToken';
  if (policy === 'public') return 'subscriptions.policyBadgePublic';
  return 'subscriptions.policyBadgeDisabled';
}

export function PublishCenterPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const search = routeApi.useSearch();

  const summaryQuery = useQuery(rulesetsListQueryOptions());
  const publicationsQuery = useQuery(publicationsListQueryOptions({ limit: 100 }));
  const authQuery = useQuery(authMeQueryOptions());
  const pullsQuery = useQuery(pullStatsQueryOptions());
  const lastPulls = useMemo(() => buildLastPullMap(pullsQuery.data), [pullsQuery.data]);

  const rawUrlApp = search.app ? (getApp(search.app) ?? null) : null;
  const validAppId = rawUrlApp && rawUrlApp.status !== 'planned' ? rawUrlApp.id : undefined;

  const activeKind: PublishKind = search.kind ?? 'ruleset';

  const ruleTokenConfigured =
    authQuery.data?.ruleTokenConfigured ??
    publicationsQuery.data?.ruleTokenConfigured ??
    Boolean(summaryQuery.data?.data.meta?.ruleTokenConfigured);

  const [searchByKind, setSearchByKind] = useState<Record<PublishKind, string>>({
    ruleset: '',
    config: '',
  });
  const [statusByKind, setStatusByKind] = useState<Record<PublishKind, PublishStatusFilter>>({
    ruleset: 'all',
    config: 'all',
  });
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const highlightTimer = useRef<number | null>(null);
  const handledFocusRef = useRef<string | null>(null);

  const [sortByKind, setSortByKind] = useState<Record<PublishKind, { key: CategorySortKey; direction: SortDirection }>>(
    () => ({
      ruleset: readStoredSubscriptionSort(),
      config: readStoredSubscriptionSort(PUBLICATION_SORT_STORAGE_KEY),
    }),
  );

  useEffect(() => {
    writeStoredSubscriptionSort(sortByKind.ruleset.key, sortByKind.ruleset.direction);
  }, [sortByKind.ruleset.key, sortByKind.ruleset.direction]);

  useEffect(() => {
    writeStoredSubscriptionSort(sortByKind.config.key, sortByKind.config.direction, PUBLICATION_SORT_STORAGE_KEY);
  }, [sortByKind.config.key, sortByKind.config.direction]);

  const searchText = searchByKind[activeKind];
  const statusFilter = statusByKind[activeKind];
  const { key: sortKey, direction: sortDirection } = sortByKind[activeKind];

  useEffect(
    () => () => {
      if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current);
    },
    [],
  );

  const categories = useMemo(() => {
    const list = summaryQuery.data?.data.categories ?? [];
    return sortSubscriptionCategories(list, sortByKind.ruleset.key, sortByKind.ruleset.direction);
  }, [summaryQuery.data, sortByKind.ruleset.key, sortByKind.ruleset.direction]);

  const publications = useMemo(() => {
    const list = publicationsQuery.data?.publications ?? [];
    return sortPublications(list, sortByKind.config.key, sortByKind.config.direction);
  }, [publicationsQuery.data, sortByKind.config.key, sortByKind.config.direction]);

  // Resolve legacy `?focus=<id>` to its category after data loads, without pulling back after manual switches.
  useEffect(() => {
    const focus = search.focus;
    if (!focus) {
      handledFocusRef.current = null;
      return;
    }
    if (search.kind || handledFocusRef.current === focus) return;
    if (summaryQuery.isLoading || publicationsQuery.isLoading) return;

    handledFocusRef.current = focus;
    if (publications.some((publication) => publication.id === focus)) {
      void navigate({
        to: '/subscriptions',
        search: {
          kind: 'config',
          focus,
          ...(validAppId ? { app: validAppId } : {}),
        },
        replace: true,
      });
    }
  }, [
    search.focus,
    search.kind,
    summaryQuery.isLoading,
    publicationsQuery.isLoading,
    publications,
    validAppId,
    navigate,
  ]);

  // Highlight and scroll to `?focus=<id>` or `?ruleset=<id>` within the active category.
  const focusId = search.focus ?? search.ruleset ?? null;
  useEffect(() => {
    if (!focusId) {
      setHighlightedId(null);
      return;
    }
    if (summaryQuery.isLoading || publicationsQuery.isLoading) return;
    const element = document.querySelector<HTMLElement>(`[data-publish-id="${CSS.escape(focusId)}"]`);
    if (!element) {
      setHighlightedId(null);
      return;
    }
    setHighlightedId(focusId);
    const rect = element.getBoundingClientRect();
    const offscreen = rect.top < 0 || rect.bottom > window.innerHeight;
    if (offscreen) {
      element.scrollIntoView({ block: 'center', behavior: 'auto' });
    }
    if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current);
    highlightTimer.current = window.setTimeout(() => setHighlightedId(null), 3200);
  }, [
    focusId,
    activeKind,
    summaryQuery.isLoading,
    publicationsQuery.isLoading,
    categories.length,
    publications.length,
  ]);

  const handleKindChange = (nextKind: PublishKind) => {
    setHighlightedId(null);
    void navigate({
      to: '/subscriptions',
      search: {
        kind: nextKind,
        ...(validAppId ? { app: validAppId } : {}),
      },
    });
  };

  const handleSortClick = (nextKey: CategorySortKey) => {
    setSortByKind((prev) => ({
      ...prev,
      [activeKind]: {
        key: nextKey,
        direction: nextSortDirection(prev[activeKind].key, prev[activeKind].direction, nextKey),
      },
    }));
  };

  const needle = searchText.trim().toLowerCase();

  const visibleCategories = categories.filter((category) => {
    if (!matchesStatusFilter(rulesetStatus(category, ruleTokenConfigured), statusByKind.ruleset)) return false;
    const rulesetNeedle = searchByKind.ruleset.trim().toLowerCase();
    if (!rulesetNeedle) return true;
    return (
      category.name.toLowerCase().includes(rulesetNeedle) ||
      category.slug.toLowerCase().includes(rulesetNeedle) ||
      (category.description ?? '').toLowerCase().includes(rulesetNeedle)
    );
  });

  const visiblePublications = publications.filter((publication) => {
    if (!matchesStatusFilter(publicationStatus(publication), statusByKind.config)) return false;
    const configNeedle = searchByKind.config.trim().toLowerCase();
    if (!configNeedle) return true;
    return (
      publication.slug.toLowerCase().includes(configNeedle) ||
      publication.templateName.toLowerCase().includes(configNeedle)
    );
  });

  const filtersActive = needle !== '' || statusFilter !== 'all';
  const resetFilters = () => {
    setSearchByKind((prev) => ({ ...prev, [activeKind]: '' }));
    setStatusByKind((prev) => ({ ...prev, [activeKind]: 'all' }));
  };

  const loading = summaryQuery.isLoading || publicationsQuery.isLoading;
  const visibleCount = activeKind === 'ruleset' ? visibleCategories.length : visiblePublications.length;

  return (
    <div className="flex flex-col gap-5" data-testid="subscriptions-page" data-publish-center="true">
      <header className="flex flex-col gap-1.5">
        <div>
          <span className="inline-flex items-center rounded-full border border-primary/25 bg-primary/15 px-3 py-0.5 text-[11px] font-semibold tracking-[0.14em] text-primary">
            {t('subscriptions.eyebrow')}
          </span>
        </div>
        <h2 className="text-2xl font-bold tracking-tight text-text sm:text-3xl">{t('subscriptions.title')}</h2>
        <p className="text-sm text-text-muted">{t('subscriptions.subtitle')}</p>
      </header>

      <Card data-testid="subscriptions-list-card">
        <CardHeader className="flex flex-col gap-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div
              role="tablist"
              aria-label={t('subscriptions.kindTabsLabel')}
              data-testid="publish-kind-tabs"
              className="inline-grid w-full grid-cols-2 gap-1 rounded-full border border-border bg-surface-muted p-1 sm:w-auto"
            >
              {KIND_TABS.map((tab) => {
                const active = activeKind === tab.value;
                return (
                  <button
                    key={tab.value}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`publish-kind-tab-${tab.value}`}
                    onClick={() => handleKindChange(tab.value)}
                    className={`inline-flex cursor-pointer items-center justify-center whitespace-nowrap rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
                      active ? 'bg-surface text-primary shadow-sm' : 'text-text-muted hover:text-text'
                    }`}
                  >
                    {t(tab.labelKey)}
                  </button>
                );
              })}
            </div>

            <div
              role="group"
              aria-label={t('subscriptions.sortLabel')}
              data-testid="subscriptions-sort-toolbar"
              className="grid grid-cols-4 gap-1 rounded-full border border-border bg-surface-muted p-1 sm:inline-flex sm:w-auto"
            >
              {SORT_OPTIONS.map((option) => {
                const active = sortKey === option.key;
                return (
                  <button
                    key={option.key}
                    type="button"
                    data-testid={`subscriptions-sort-${option.key}`}
                    aria-pressed={active}
                    onClick={() => handleSortClick(option.key)}
                    className={`inline-flex cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      active ? 'bg-surface text-primary shadow-sm' : 'text-text-muted hover:text-text'
                    }`}
                  >
                    <span className="truncate">{t(option.labelKey)}</span>
                    {active ? (
                      sortDirection === 'asc' ? (
                        <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                      )
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>

          <div
            data-testid="publish-filters"
            className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-bg/40 p-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 px-1 text-[11px] font-medium text-text-muted">
                <Filter className="h-3.5 w-3.5" />
                <span>{t('subscriptions.filterTitle')}</span>
              </span>
              <div
                role="group"
                aria-label={t('subscriptions.filterStatusLabel')}
                data-testid="publish-filter-status"
                className="flex flex-wrap items-center gap-1 rounded-full border border-border bg-surface-muted p-1"
              >
                {STATUS_FILTERS.map((option) => {
                  const active = option.value === statusFilter;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      data-testid={`publish-filter-status-${option.value}`}
                      aria-pressed={active}
                      onClick={() => setStatusByKind((prev) => ({ ...prev, [activeKind]: option.value }))}
                      className={`inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        active ? 'bg-surface text-primary shadow-sm' : 'text-text-muted hover:text-text'
                      }`}
                    >
                      {t(option.labelKey)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-text-muted" />
              <Input
                type="search"
                value={searchText}
                onChange={(event) => setSearchByKind((prev) => ({ ...prev, [activeKind]: event.target.value }))}
                placeholder={t('subscriptions.searchPlaceholder')}
                aria-label={t('subscriptions.searchPlaceholder')}
                data-testid="publish-search-input"
                className="h-9 pl-8 text-xs"
              />
            </div>
          </div>
        </CardHeader>

        <CardContent>
          <SkeletonSwap
            loading={loading}
            testId="subscriptions-categories-swap"
            skeleton={
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="h-20 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />
                <div className="h-20 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />
                <div className="h-20 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />
                <div className="h-20 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />
              </div>
            }
          >
            {visibleCount === 0 ? (
              <div data-testid="publish-empty">
                {filtersActive ? (
                  <EmptyState
                    title={t('subscriptions.filterEmptyTitle')}
                    description={t('subscriptions.filterEmptyDesc')}
                    action={
                      <Button size="sm" data-testid="publish-filter-reset" onClick={resetFilters}>
                        <ChevronLeft className="h-4 w-4" />
                        <span>{t('subscriptions.filterReset')}</span>
                      </Button>
                    }
                  />
                ) : activeKind === 'ruleset' ? (
                  <EmptyState
                    title={t('subscriptions.emptyTitle')}
                    description={t('subscriptions.emptyDesc')}
                    action={
                      <Button asChild size="sm">
                        <Link to="/rules">{t('subscriptions.goToRules')}</Link>
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState
                    title={t('subscriptions.publicationsEmptyTitle')}
                    description={t('subscriptions.publicationsEmptyDesc')}
                    action={
                      <Button asChild size="sm">
                        <Link to="/templates">{t('subscriptions.goToTemplates')}</Link>
                      </Button>
                    }
                  />
                )}
              </div>
            ) : activeKind === 'ruleset' ? (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="publish-grid">
                {visibleCategories.map((category, index) => {
                  const policy = resolveAccessPolicy(category);
                  const enabledCount = getEnabledRuleCount(category);
                  const highlighted = highlightedId === category.id;
                  return (
                    <div
                      key={category.id}
                      data-publish-id={category.id}
                      data-publish-kind="ruleset"
                      data-highlighted={highlighted ? 'true' : 'false'}
                      style={staggerStyle(index)}
                      className={`motion-card motion-stagger-item flex items-stretch overflow-hidden rounded-[var(--radius-md)] border bg-surface hover:border-primary/50 ${
                        highlighted ? 'border-primary ring-2 ring-primary/40' : 'border-border'
                      }`}
                    >
                      <Link
                        to="/subscriptions/$id"
                        params={{ id: category.id }}
                        search={validAppId ? { app: validAppId } : {}}
                        data-testid={`subscription-card-${category.id}`}
                        onClick={(event) =>
                          primeSharedElements(event, {
                            icon: SHARED_ELEMENT_NAMES.subscriptionIcon,
                            title: SHARED_ELEMENT_NAMES.subscriptionTitle,
                          })
                        }
                        className="group flex min-w-0 flex-1 items-center gap-3.5 p-4 hover:bg-surface-muted/40 focus-visible:outline-2 focus-visible:outline-primary"
                      >
                        <span data-shared-icon className="inline-flex shrink-0">
                          <BlockIcon kind="ruleset" icon={category.icon} name={category.name} size={44} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <Badge variant="primary" data-testid="publish-kind-ruleset">
                              {t('subscriptions.kindRuleset')}
                            </Badge>
                          </div>
                          <div
                            data-shared-title
                            className="mt-1 truncate text-sm font-semibold text-text group-hover:text-primary"
                          >
                            {category.name}
                          </div>
                          <div className="mt-0.5 text-xs text-text-muted">
                            {enabledCount.toLocaleString()} {t('subscriptions.enabledRulesSuffix')}
                          </div>
                          <LastPullLine
                            testId={`subscription-last-pull-${category.id}`}
                            entry={lastPulls.get(
                              pullObjectKey('ruleset', pullObjectIdForRulesetSlug(category.slug || category.name)),
                            )}
                          />
                        </div>
                        <Badge
                          data-testid={`subscription-policy-badge-${category.id}`}
                          className={`shrink-0 ${policyBadgeClass(policy)}`}
                        >
                          {t(policyBadgeLabelKey(policy))}
                        </Badge>
                        <ChevronRight className="h-4 w-4 shrink-0 text-text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                      </Link>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="publish-grid">
                {visiblePublications.map((publication) => (
                  <PublicationCard
                    key={publication.id}
                    publication={publication}
                    appId={validAppId}
                    highlighted={highlightedId === publication.id}
                    lastPull={lastPulls.get(pullObjectKey('publication', publication.id))}
                  />
                ))}
              </div>
            )}
          </SkeletonSwap>
        </CardContent>
      </Card>
    </div>
  );
}
