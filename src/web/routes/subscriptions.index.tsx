import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, Filter } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ruleLinkForApp } from '../../shared/apps';
import type { PublicationAccess } from '../../shared/schemas/publication';
import { AppSelector } from '../components/apps/AppSelector';
import { useSelectedApp } from '../components/apps/app-selection';
import { LastPullLine } from '../components/publish/LastPullLine';
import { PublicationCard } from '../components/publish/PublicationCard';
import {
  matchesKindFilter,
  matchesStatusFilter,
  publicationMatchesApp,
  publicationStatus,
  rulesetStatus,
  type PublishKindFilter,
  type PublishStatusFilter,
} from '../components/publish/publish-helpers';
import { BlockIcon } from '../components/blocks/BlockIcon';
import {
  getEnabledRuleCount,
  linkCopyState,
  nextSortDirection,
  readStoredSubscriptionSort,
  resolveAccessPolicy,
  sortSubscriptionCategories,
  writeStoredSubscriptionSort,
  type AccessPolicy,
  type CategorySortKey,
  type SortDirection,
} from '../components/subscriptions/subscription-helpers';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { EmptyState } from '../components/ui/empty-state';
import { QrCodeButton } from '../components/ui/QrCodeButton';
import { SkeletonSwap } from '../components/ui/skeleton';
import { loadPageTranslations, useI18n, type MessageKey } from '../i18n';
import { api, formatApiError, readApiJson } from '../lib/api';
import { buildLastPullMap, pullStatsQueryOptions } from '../lib/pulls';
import { pullObjectIdForRulesetSlug, pullObjectKey } from '../../domain/stats/pull-identity';
import { isTelegramSession, requireAuthBeforeLoad } from '../lib/auth-guard';
import { invalidatePublications, publicationsListQueryOptions } from '../lib/query';
import { authMeQueryOptions, rulesetsListQueryOptions } from '../lib/query-core';
import { primeSharedElements, SHARED_ELEMENT_NAMES, staggerStyle } from '../lib/shared-element';
import { useToast } from '../lib/toast';

type SubscriptionsIndexSearch = {
  focus?: string;
  ruleset?: string;
};

export const Route = createFileRoute('/subscriptions/')({
  validateSearch: (search: Record<string, unknown>): SubscriptionsIndexSearch => {
    const focus = typeof search.focus === 'string' && search.focus ? search.focus : undefined;
    const ruleset = typeof search.ruleset === 'string' && search.ruleset ? search.ruleset : undefined;
    return {
      ...(focus ? { focus } : {}),
      ...(ruleset ? { ruleset } : {}),
    };
  },
  beforeLoad: async ({ context, location }) => {
    await Promise.all([requireAuthBeforeLoad(context.queryClient, location.href), loadPageTranslations()]);
  },
  component: PublishCenterPage,
});

const SORT_OPTIONS: ReadonlyArray<{ key: CategorySortKey; labelKey: MessageKey }> = [
  { key: 'alpha', labelKey: 'subscriptions.sortAlpha' },
  { key: 'count', labelKey: 'subscriptions.sortCount' },
  { key: 'created', labelKey: 'subscriptions.sortCreated' },
  { key: 'modified', labelKey: 'subscriptions.sortModified' },
];

const KIND_FILTERS: ReadonlyArray<{ value: PublishKindFilter; labelKey: MessageKey }> = [
  { value: 'all', labelKey: 'subscriptions.filterAll' },
  { value: 'ruleset', labelKey: 'subscriptions.kindRuleset' },
  { value: 'config', labelKey: 'subscriptions.kindConfig' },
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

/** Chip row shared by the three filters; the pressed chip is the active filter. */
function FilterChips<T extends string>({
  groupLabel,
  testIdPrefix,
  options,
  value,
  onChange,
  extra,
}: {
  groupLabel: string;
  testIdPrefix: string;
  options: ReadonlyArray<{ value: T; labelKey: MessageKey }>;
  value: T;
  onChange: (next: T) => void;
  extra?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div
      role="group"
      aria-label={groupLabel}
      data-testid={testIdPrefix}
      className="flex flex-wrap items-center gap-1 rounded-full border border-border bg-surface-muted p-1"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            data-testid={`${testIdPrefix}-${option.value}`}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={`inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-xs font-medium transition-colors ${
              active ? 'bg-surface text-primary shadow-sm' : 'text-text-muted hover:text-text'
            }`}
          >
            {t(option.labelKey)}
          </button>
        );
      })}
      {extra}
    </div>
  );
}

function PublishCenterPage() {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const search = Route.useSearch();

  const summaryQuery = useQuery(rulesetsListQueryOptions());
  const publicationsQuery = useQuery(publicationsListQueryOptions({ limit: 100 }));
  const authQuery = useQuery(authMeQueryOptions());
  const pullsQuery = useQuery(pullStatsQueryOptions());
  const lastPulls = useMemo(() => buildLastPullMap(pullsQuery.data), [pullsQuery.data]);
  const { appId, app, selectApp } = useSelectedApp();

  // Telegram sessions read only; the access select stays visible but disabled.
  const readOnly = isTelegramSession(authQuery.data);

  const ruleTokenConfigured =
    authQuery.data?.ruleTokenConfigured ??
    publicationsQuery.data?.ruleTokenConfigured ??
    Boolean(summaryQuery.data?.data.meta?.ruleTokenConfigured);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<PublishKindFilter>('all');
  const [statusFilter, setStatusFilter] = useState<PublishStatusFilter>('all');
  const [appFilter, setAppFilter] = useState(false);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const highlightTimer = useRef<number | null>(null);

  const [{ key: sortKey, direction: sortDirection }, setSortState] = useState<{
    key: CategorySortKey;
    direction: SortDirection;
  }>(() => readStoredSubscriptionSort());

  useEffect(() => {
    writeStoredSubscriptionSort(sortKey, sortDirection);
  }, [sortKey, sortDirection]);

  useEffect(
    () => () => {
      if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current);
    },
    [],
  );

  const summaryLinks = summaryQuery.data?.links;

  const categories = useMemo(() => {
    const list = summaryQuery.data?.data.categories ?? [];
    return sortSubscriptionCategories(list, sortKey, sortDirection);
  }, [summaryQuery.data, sortKey, sortDirection]);

  const publications = useMemo(() => {
    const list = publicationsQuery.data?.publications ?? [];
    return [...list].sort((a, b) => a.slug.localeCompare(b.slug, 'zh-CN'));
  }, [publicationsQuery.data]);

  // `?focus=<publicationId>` or `?ruleset=<id>`: scroll to the entry and mark it for a moment.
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
  }, [focusId, summaryQuery.isLoading, publicationsQuery.isLoading, categories.length, publications.length]);

  const accessMutation = useMutation({
    mutationFn: async ({ id, access }: { id: string; access: PublicationAccess }) =>
      readApiJson(await api.api.publications[':id'].$patch({ param: { id }, json: { access } })),
    onSuccess: async () => {
      await invalidatePublications(queryClient);
      notify({ title: t('subscriptions.publicationAccessUpdated'), variant: 'success' });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const handleQuickCopy = async (copyKey: string, rawUrl: string) => {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(rawUrl);
      setCopiedId(copyKey);
      notify({ title: t('subscriptions.copiedToast'), variant: 'success' });
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === copyKey ? null : prev));
      }, 2000);
    } catch {
      notify({ title: t('subscriptions.copyFailed'), variant: 'danger' });
    }
  };

  const handleSortClick = (nextKey: CategorySortKey) => {
    setSortState((prev) => ({
      key: nextKey,
      direction: nextSortDirection(prev.key, prev.direction, nextKey),
    }));
  };

  const appMatches = (publication: Parameters<typeof publicationMatchesApp>[0]) =>
    !app || !appFilter || publicationMatchesApp(publication, app);

  const visibleCategories = categories.filter(
    (category) =>
      matchesKindFilter('ruleset', kindFilter) &&
      matchesStatusFilter(rulesetStatus(category, ruleTokenConfigured), statusFilter),
  );
  const visiblePublications = publications.filter(
    (publication) =>
      matchesKindFilter('config', kindFilter) &&
      matchesStatusFilter(publicationStatus(publication), statusFilter) &&
      appMatches(publication),
  );

  const filtersActive = kindFilter !== 'all' || statusFilter !== 'all' || (Boolean(app) && appFilter);
  const resetFilters = () => {
    setKindFilter('all');
    setStatusFilter('all');
    setAppFilter(false);
  };

  const loading = summaryQuery.isLoading || publicationsQuery.isLoading;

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

      <Card data-testid="subscriptions-app-card">
        <CardContent className="p-5">
          <AppSelector appId={appId} onChange={selectApp} testId="subscriptions-app-selector" />
          <p data-testid="subscriptions-app-hint" className="mt-3 text-xs leading-relaxed text-text-muted">
            {app ? t('subscriptions.appChosenHint').replace('{app}', app.name) : t('subscriptions.appPickHint')}
          </p>
        </CardContent>
      </Card>

      <Card data-testid="subscriptions-list-card">
        <CardHeader className="flex flex-col gap-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <CardTitle className="text-lg">{t('subscriptions.selectRuleTitle')}</CardTitle>
              <CardDescription className="mt-0.5">{t('subscriptions.selectRuleSubtitle')}</CardDescription>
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

          {/* Filters narrow the same flat list; they never split it into grouped tabs (r3 §3). */}
          <div
            data-testid="publish-filters"
            className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-bg/40 p-2 sm:flex-row sm:flex-wrap sm:items-center"
          >
            <span className="inline-flex items-center gap-1 px-1 text-[11px] font-medium text-text-muted">
              <Filter className="h-3.5 w-3.5" />
              <span>{t('subscriptions.filterTitle')}</span>
            </span>
            <FilterChips
              groupLabel={t('subscriptions.filterTypeLabel')}
              testIdPrefix="publish-filter-type"
              options={KIND_FILTERS}
              value={kindFilter}
              onChange={setKindFilter}
            />
            <FilterChips
              groupLabel={t('subscriptions.filterStatusLabel')}
              testIdPrefix="publish-filter-status"
              options={STATUS_FILTERS}
              value={statusFilter}
              onChange={setStatusFilter}
            />
            <div
              role="group"
              aria-label={t('subscriptions.filterAppLabel')}
              data-testid="publish-filter-app-group"
              className="flex items-center gap-1 rounded-full border border-border bg-surface-muted p-1"
            >
              {app ? (
                <button
                  type="button"
                  data-testid="publish-filter-app"
                  aria-pressed={appFilter}
                  onClick={() => setAppFilter((prev) => !prev)}
                  className={`inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    appFilter ? 'bg-surface text-primary shadow-sm' : 'text-text-muted hover:text-text'
                  }`}
                >
                  {t('subscriptions.filterAppOnly').replace('{app}', app.name)}
                </button>
              ) : (
                <span data-testid="publish-filter-app-empty" className="px-2.5 py-1.5 text-xs text-text-muted">
                  {t('subscriptions.filterAppPickFirst')}
                </span>
              )}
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
            {visibleCategories.length === 0 && visiblePublications.length === 0 ? (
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
                ) : (
                  <EmptyState
                    title={t('subscriptions.emptyTitle')}
                    description={t('subscriptions.emptyDesc')}
                    action={
                      <Button asChild size="sm">
                        <Link to="/rules">{t('subscriptions.goToRules')}</Link>
                      </Button>
                    }
                  />
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="publish-grid">
                {visibleCategories.map((category, index) => {
                  const policy = resolveAccessPolicy(category);
                  const enabledCount = getEnabledRuleCount(category);
                  const appLink = app ? ruleLinkForApp(app, summaryLinks?.[category.id] ?? []) : null;
                  const { displayUrl, canCopy } = linkCopyState(appLink);
                  const copied = copiedId === category.id;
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
                      {app ? (
                        <div className="flex w-14 shrink-0 flex-col items-center justify-center gap-1 border-l border-border bg-surface-muted/30 p-1.5 sm:w-24">
                          <Button
                            size="sm"
                            variant={copied ? 'secondary' : 'ghost'}
                            disabled={!canCopy}
                            data-testid={`copy-subscription-quick-${category.id}`}
                            aria-label={canCopy ? t('subscriptions.copyShort') : t('subscriptions.quickCopyDisabled')}
                            title={canCopy ? t('subscriptions.copyShort') : t('subscriptions.quickCopyDisabled')}
                            onClick={() => void handleQuickCopy(category.id, displayUrl)}
                            className="px-2"
                          >
                            {copied ? (
                              <Check className="motion-success-icon h-3.5 w-3.5" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            <span className="hidden text-xs sm:inline">
                              {copied ? t('common.copied') : t('subscriptions.copyShort')}
                            </span>
                          </Button>
                          {/* Phone scan shortcut beside the copy button; icon-only on phones to keep 390px tidy. */}
                          <QrCodeButton
                            url={displayUrl}
                            title={app.name}
                            size="sm"
                            variant="ghost"
                            compact
                            disabled={!canCopy}
                            testId={`qr-subscription-quick-${category.id}`}
                            className="px-2"
                          />
                          {!canCopy ? (
                            <span
                              data-testid={`subscription-quick-disabled-${category.id}`}
                              className="text-center text-[10px] leading-tight text-text-muted"
                            >
                              {t('subscriptions.quickCopyDisabledShort')}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}

                {visiblePublications.map((publication) => (
                  <PublicationCard
                    key={publication.id}
                    publication={publication}
                    readOnly={readOnly}
                    highlighted={highlightedId === publication.id}
                    copiedKey={copiedId}
                    onCopy={(key, url) => void handleQuickCopy(key, url)}
                    accessPending={accessMutation.isPending}
                    lastPull={lastPulls.get(pullObjectKey('publication', publication.id))}
                    onAccessChange={(access) => accessMutation.mutate({ id: publication.id, access })}
                    renderTemplateLink={(item) => (
                      <button
                        type="button"
                        data-testid={`publication-template-${item.id}`}
                        onClick={() =>
                          void navigate({
                            to: '/templates/$id',
                            params: { id: item.templateId },
                            search: { tab: 'output' },
                          })
                        }
                        className="cursor-pointer font-medium text-primary hover:underline"
                      >
                        {item.templateName}
                      </button>
                    )}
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
