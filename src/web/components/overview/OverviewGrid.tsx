import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Link2,
  Plus,
  RefreshCw,
  Sparkles,
  Server,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { getApp } from '../../../shared/apps';
import type { RuleCategory } from '../../../types/domain-rules';
import { useI18n, type MessageKey } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import { authMeQueryOptions, invalidateRulesets, rulesetsListQueryOptions } from '../../lib/query-core';
import {
  dashboardOverviewQueryOptions,
  summarizeNodeSnapshot,
  type DashboardAirportSubscription,
  type DashboardSummary,
  type DashboardTemplateCard,
} from '../../lib/dashboard';
import {
  buildOverviewIssues,
  buildOverviewLinks,
  ruleKindSegments,
  sortRegionBars,
  templateClientAppId,
} from '../../lib/overview-view';
import { invalidatePublications, invalidateTemplates, templateSimpleQueryOptions } from '../../lib/query';
import { formatMonthDayTime } from '../../lib/date';
import { formatByteSize, remainingDays, usagePercent, usedBytes } from '../../../domain/nodes/subscription-usage';
import { staggerStyle } from '../../lib/shared-element';
import { useToast } from '../../lib/toast';
import { AppIcon } from '../apps/AppIcon';
import { Badge } from '../ui/badge';
import { Card } from '../ui/card';
import { QrCodeButton } from '../ui/QrCodeButton';
import { pullStatsQueryOptions } from '../../lib/pulls';
import { BarRows, ChartLegend, LineChart, StackedBar } from './OverviewCharts';

const OUTLINE_BUTTON =
  'motion-btn motion-btn-lift inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-border bg-transparent px-2.5 text-xs font-medium text-text hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-primary';
const SYNC_ALL_BUTTON =
  'motion-btn motion-btn-lift inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-[var(--radius-sm)] border border-border bg-transparent px-4 text-sm font-medium text-text hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-primary';

const RULE_COLORS = {
  domain: 'var(--primary)',
  ip: 'var(--accent)',
  other: 'var(--text-muted)',
} as const;

function formatDateOnly(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  return new Date(time).toLocaleDateString();
}

function formatTime(iso: string | undefined): string | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  return new Date(time).toLocaleString();
}

function statusKey(status: string | undefined): MessageKey {
  if (status === 'ok' || status === 'success') return 'dashboard.airportStatusOk';
  if (status === 'error') return 'dashboard.airportStatusError';
  return 'dashboard.airportStatusPending';
}

function statusVariant(status: string | undefined): 'success' | 'danger' | 'default' {
  if (status === 'ok' || status === 'success') return 'success';
  if (status === 'error') return 'danger';
  return 'default';
}

type OverviewCardProps = {
  title: string;
  description?: string;
  icon?: ReactNode;
  testId: string;
  index: number;
  action?: React.ReactNode;
  children: React.ReactNode;
};

/** One grid cell: same surface, border and motion language as the rest of the app. */
function OverviewCard({ title, description, icon, testId, index, action, children }: OverviewCardProps) {
  return (
    <Card
      data-testid={testId}
      style={staggerStyle(index)}
      className="motion-card motion-stagger-item flex h-full flex-col gap-3 p-5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-base font-semibold tracking-tight text-text">
            {icon}
            <span className="truncate">{title}</span>
          </h3>
          {description ? <p className="mt-1 text-xs text-text-muted">{description}</p> : null}
        </div>
        {action}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3">{children}</div>
    </Card>
  );
}

function MyLinksCard({ summary, index }: { summary: DashboardSummary | undefined; index: number }) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const summaryQuery = useQuery(rulesetsListQueryOptions());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const categories = summaryQuery.data?.data.categories ?? [];
  const links = buildOverviewLinks(categories, summaryQuery.data?.links ?? {}, summary?.recentPublications ?? []);

  const handleCopy = async (id: string, url: string) => {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) throw new Error('Clipboard');
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      notify({ title: t('dashboard.myLinksCopied'), variant: 'success' });
      window.setTimeout(() => setCopiedId((current) => (current === id ? null : current)), 2000);
    } catch {
      notify({ title: t('dashboard.myLinksCopyFailed'), variant: 'danger' });
    }
  };

  return (
    <OverviewCard
      testId="overview-card-my-links"
      index={index}
      title={t('dashboard.myLinksTitle')}
      description={t('dashboard.myLinksDesc')}
      icon={<Link2 className="h-4 w-4 text-primary" />}
    >
      {links.length === 0 ? (
        <p className="text-sm text-text-muted" data-testid="overview-my-links-empty">
          {t('dashboard.myLinksEmpty')}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border" data-testid="overview-my-links">
          {links.map((item) => {
            const app = item.appId ? getApp(item.appId) : undefined;
            return (
              <li
                key={item.id}
                data-testid={`overview-link-row-${item.id}`}
                className="flex items-center gap-2 py-2 first:pt-0 last:pb-0"
              >
                {app ? (
                  <AppIcon app={app} size="sm" />
                ) : (
                  <span
                    aria-hidden="true"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-md)] border border-border bg-surface-muted text-text-muted"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <Link
                    to={item.kind === 'ruleset' ? '/rules/$id' : '/templates/$id'}
                    params={{ id: item.href.id }}
                    search={item.kind === 'publication' ? { tab: 'output' } : {}}
                    className="block truncate text-sm font-medium text-text hover:text-primary"
                  >
                    {item.title}
                  </Link>
                  <p className="truncate text-xs text-text-muted">
                    {t(item.kind === 'ruleset' ? 'dashboard.myLinksRuleset' : 'dashboard.myLinksPublication')} ·{' '}
                    {item.subtitle}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    className={OUTLINE_BUTTON}
                    data-testid={`overview-link-copy-${item.id}`}
                    aria-label={`${t('dashboard.myLinksCopy')} ${item.title}`}
                    onClick={() => void handleCopy(item.id, item.url)}
                  >
                    {copiedId === item.id ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    <span className="hidden sm:inline">{t('dashboard.myLinksCopy')}</span>
                  </button>
                  <QrCodeButton url={item.url} title={item.title} compact testId={`overview-link-qr-${item.id}`} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {summaryQuery.isError ? (
        <p role="alert" className="text-xs text-danger">
          {formatApiError(summaryQuery.error, locale)}
        </p>
      ) : null}
    </OverviewCard>
  );
}

function AirportsCard({
  summary,
  index,
  isTelegram,
}: {
  summary: DashboardSummary | undefined;
  index: number;
  isTelegram: boolean;
}) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const subscriptions = summary?.airportSubscriptions ?? [];

  const syncMutation = useMutation({
    mutationFn: async (item: DashboardAirportSubscription) => {
      setPendingKey(`${item.publicationId}:${item.slotId}`);
      return readApiJson<{ count: number }>(
        await api.api.publications[':id'].slots[':slotId']['fetch-names'].$post({
          param: { id: item.publicationId, slotId: item.slotId },
        }),
      );
    },
    onSuccess: async () => {
      await Promise.all([invalidatePublications(queryClient), invalidateTemplates(queryClient)]);
      notify({ title: t('dashboard.airportSynced'), variant: 'success' });
    },
    onError: (error) => notify({ title: formatApiError(error, locale), variant: 'danger' }),
    onSettled: () => setPendingKey(null),
  });

  return (
    <OverviewCard
      testId="overview-card-airports"
      index={index}
      title={t('dashboard.airportsTitle')}
      description={t('dashboard.airportsDesc')}
      icon={<Server className="h-4 w-4 text-primary" />}
    >
      {subscriptions.length === 0 ? (
        <p className="text-sm text-text-muted" data-testid="overview-airports-empty">
          {t('dashboard.airportsEmpty')}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {subscriptions.slice(0, 4).map((item) => {
            const key = `${item.publicationId}:${item.slotId}`;
            const syncing = pendingKey === key;
            const fetched = formatTime(item.lastFetchedAt);
            const percent = usagePercent(item.usage);
            const used = formatByteSize(usedBytes(item.usage));
            const total = formatByteSize(item.usage?.totalBytes ?? null);
            const expireDate = formatDateOnly(item.usage?.expireAt);
            const daysLeft = remainingDays(item.usage?.expireAt ?? null, Date.now());
            const usageTone =
              percent === null
                ? 'bg-primary'
                : percent >= 95
                  ? 'bg-danger'
                  : percent >= 80
                    ? 'bg-warning'
                    : 'bg-primary';
            return (
              <li
                key={key}
                data-testid={`overview-airport-row-${item.publicationId}-${item.slotId}`}
                className="flex flex-wrap items-center gap-2 py-2 first:pt-0 last:pb-0"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-text">{item.label}</p>
                  <p className="text-xs text-text-muted">
                    {item.nodeCount === null
                      ? t('dashboard.airportNodesUnknown')
                      : t('dashboard.airportNodes').replace('{count}', String(item.nodeCount))}
                    {' · '}
                    {fetched
                      ? t('dashboard.airportLastFetched').replace('{time}', fetched)
                      : t('dashboard.airportNeverFetched')}
                  </p>
                  {percent !== null || daysLeft !== null ? (
                    <div
                      className="mt-1 flex flex-col gap-1"
                      data-testid={`overview-airport-usage-${item.publicationId}-${item.slotId}`}
                    >
                      {percent !== null ? (
                        <>
                          <p className="text-[11px] text-text-muted">
                            {used && total
                              ? t('dashboard.airportUsage')
                                  .replace('{used}', used)
                                  .replace('{total}', total)
                                  .replace('{percent}', String(percent))
                              : t('dashboard.airportUsagePercent').replace('{percent}', String(percent))}
                          </p>
                          <div
                            className="h-1.5 w-full overflow-hidden rounded-full bg-surface-muted"
                            role="progressbar"
                            aria-label={t('dashboard.airportUsageLabel')}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={Math.max(0, Math.min(100, percent))}
                            data-testid={`overview-airport-usage-bar-${item.publicationId}-${item.slotId}`}
                          >
                            <div
                              className={`h-full rounded-full ${usageTone}`}
                              style={{ width: `${Math.max(0, Math.min(100, percent))}%` }}
                            />
                          </div>
                        </>
                      ) : null}
                      {daysLeft !== null && expireDate ? (
                        <p
                          className="text-[11px] text-text-muted"
                          data-testid={`overview-airport-expiry-${item.publicationId}-${item.slotId}`}
                        >
                          {daysLeft <= 0
                            ? t('dashboard.airportExpired').replace('{date}', expireDate)
                            : daysLeft <= 1
                              ? t('dashboard.airportExpireSoon').replace('{date}', expireDate)
                              : t('dashboard.airportExpire')
                                  .replace('{date}', expireDate)
                                  .replace('{days}', String(daysLeft))}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                <Badge variant={item.needsRebind ? 'danger' : statusVariant(item.lastStatus)}>
                  {t(item.needsRebind ? 'dashboard.airportNeedsRebind' : statusKey(item.lastStatus))}
                </Badge>
                <button
                  type="button"
                  className={OUTLINE_BUTTON}
                  data-testid={`overview-airport-sync-${item.publicationId}-${item.slotId}`}
                  disabled={isTelegram || syncMutation.isPending}
                  onClick={() => syncMutation.mutate(item)}
                >
                  <RefreshCw className={syncing ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
                  <span>{t(syncing ? 'dashboard.airportSyncing' : 'dashboard.airportSync')}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {isTelegram ? <p className="text-xs text-text-muted">{t('dashboard.airportTelegramReadonly')}</p> : null}
    </OverviewCard>
  );
}

function NodesCard({
  summary,
  index,
  isTelegram,
}: {
  summary: DashboardSummary | undefined;
  index: number;
  isTelegram: boolean;
}) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const templateId = summary?.nodeTemplateId ?? null;
  const templateName = summary?.templates.find((template) => template.id === templateId)?.name;
  const nodesQuery = useQuery({ ...templateSimpleQueryOptions(templateId ?? ''), enabled: Boolean(templateId) });
  const regions = sortRegionBars(nodesQuery.data?.nodes.regions ?? []);
  const total = regions.reduce((sum, region) => sum + region.count, 0);

  // B4-POLISH1: the chart comes from the template's cached node snapshot, while 「机场订阅健康」
  // shows the node count of the latest subscription fetch. Label the snapshot so the two numbers
  // cannot be mistaken for each other, and never force them to agree.
  const snapshot = summarizeNodeSnapshot({
    nodes: nodesQuery.data?.nodes,
    subscriptions: summary?.airportSubscriptions ?? [],
    templateId,
  });
  const snapshotTime = formatMonthDayTime(snapshot.snapshotAt);
  const relatedSubscriptions = (summary?.airportSubscriptions ?? []).filter((item) => item.templateId === templateId);

  // Reuse the airport-sync endpoint that already refreshes these snapshots; with no bound
  // subscription there is nothing to fetch, so just read the cached view again.
  const refreshSnapshot = useMutation({
    mutationFn: async () => {
      if (!templateId) return;
      const targets = relatedSubscriptions.filter((item) => !item.needsRebind);
      if (targets.length === 0) {
        await nodesQuery.refetch();
        return;
      }
      let lastError: unknown = null;
      for (const item of targets) {
        try {
          await readApiJson(
            await api.api.publications[':id'].slots[':slotId']['fetch-names'].$post({
              param: { id: item.publicationId, slotId: item.slotId },
            }),
          );
        } catch (error) {
          lastError = error;
        }
      }
      if (lastError) throw lastError;
    },
    onSuccess: async () => {
      await Promise.all([invalidatePublications(queryClient), invalidateTemplates(queryClient)]);
      notify({ title: t('dashboard.nodesRefreshed'), variant: 'success' });
    },
    onError: (error) => notify({ title: formatApiError(error, locale), variant: 'danger' }),
  });

  return (
    <OverviewCard
      testId="overview-card-nodes"
      index={index}
      title={t('dashboard.nodesTitle')}
      description={templateName ? t('dashboard.nodesSource').replace('{name}', templateName) : t('dashboard.nodesDesc')}
      icon={<Sparkles className="h-4 w-4 text-primary" />}
      action={
        templateId ? (
          <Link
            to="/templates/$id"
            params={{ id: templateId }}
            search={{ tab: 'nodes' }}
            className="shrink-0 text-xs text-primary"
            data-testid="overview-nodes-open"
          >
            {t('dashboard.nodesOpen')}
          </Link>
        ) : null
      }
    >
      <BarRows
        testId="overview-node-bars"
        rows={regions.map((region) => ({
          id: `region-${region.code}`,
          label: region.name,
          emoji: region.emoji,
          value: region.count,
          color: 'var(--primary)',
        }))}
        unitLabel={(value) => t('dashboard.airportNodes').replace('{count}', String(value))}
        emptyLabel={t('dashboard.nodesEmpty')}
        onRowClick={
          templateId
            ? () => navigate({ to: '/templates/$id', params: { id: templateId }, search: { tab: 'nodes' } })
            : undefined
        }
      />
      {regions.length > 0 ? (
        <p className="text-xs text-text-muted" data-testid="overview-node-total">
          {t('dashboard.airportNodes').replace('{count}', String(total))}
        </p>
      ) : null}
      {templateId ? (
        <div className="flex flex-col gap-1" data-testid="overview-node-snapshot-block">
          <p className="text-xs text-text-muted" data-testid="overview-node-snapshot">
            {snapshotTime
              ? t('dashboard.nodesSnapshotAt').replace('{time}', snapshotTime)
              : t('dashboard.nodesSnapshotMissing')}
          </p>
          {snapshot.mismatch ? (
            <p className="text-xs text-warning" data-testid="overview-node-mismatch">
              {t('dashboard.nodesMismatch')
                .replace('{airport}', String(snapshot.fetchedTotal))
                .replace('{snapshot}', String(snapshot.snapshotTotal))}
            </p>
          ) : null}
          {snapshot.mismatch ? (
            <button
              type="button"
              className={OUTLINE_BUTTON}
              data-testid="overview-node-refresh"
              disabled={refreshSnapshot.isPending || isTelegram}
              onClick={() => refreshSnapshot.mutate()}
            >
              <RefreshCw className={refreshSnapshot.isPending ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
              <span>{t(refreshSnapshot.isPending ? 'dashboard.nodesRefreshing' : 'dashboard.nodesRefresh')}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </OverviewCard>
  );
}

function RulesCard({ index }: { index: number }) {
  const { t } = useI18n();
  const summaryQuery = useQuery(rulesetsListQueryOptions());
  const categories = summaryQuery.data?.data.categories ?? [];
  const totalRules = categories.reduce((sum, category) => sum + (category.ruleCount ?? 0), 0);
  const allSources = categories.flatMap((category) => category.sources ?? []);
  const errorSources = allSources.filter((source) => source.lastStatus === 'error');
  const visible = categories.slice(0, 6);
  const legend = [
    { key: 'domain', label: t('dashboard.rulesBreakdownDomain'), color: RULE_COLORS.domain },
    { key: 'ip', label: t('dashboard.rulesBreakdownIp'), color: RULE_COLORS.ip },
    { key: 'other', label: t('dashboard.rulesBreakdownOther'), color: RULE_COLORS.other },
  ];

  return (
    <OverviewCard
      testId="dashboard-rules-panel"
      index={index}
      title={t('dashboard.rulesModule')}
      description={t('dashboard.subtitle')}
      icon={<Sparkles className="h-4 w-4 text-primary" />}
    >
      {summaryQuery.isError ? (
        <p role="alert" className="text-sm text-danger">
          {t('dashboard.loadFailed')}
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-3 gap-3" data-testid="overview-rules-stats">
            <div data-testid="stat-card-rulesets">
              <dt className="text-xs text-text-muted">{t('dashboard.rulesCount')}</dt>
              <dd className="mt-1 text-2xl font-semibold" data-testid="stat-rulesets-count">
                {summaryQuery.isLoading ? '…' : categories.length}
              </dd>
            </div>
            <div data-testid="stat-card-rules">
              <dt className="text-xs text-text-muted">{t('dashboard.ruleEntries')}</dt>
              <dd className="mt-1 text-2xl font-semibold" data-testid="stat-rules-count">
                {summaryQuery.isLoading ? '…' : totalRules}
              </dd>
            </div>
            <div data-testid="stat-card-sources">
              <dt className="text-xs text-text-muted">{t('dashboard.statSources')}</dt>
              <dd className="mt-1 text-2xl font-semibold" data-testid="stat-sources-count">
                {summaryQuery.isLoading ? '…' : allSources.length}
              </dd>
              <span className={errorSources.length ? 'text-xs text-danger' : 'text-xs text-text-muted'}>
                {t('dashboard.sourceErrors').replace('{count}', String(errorSources.length))}
              </span>
            </div>
          </dl>
          <ChartLegend items={legend} />
          {categories.length === 0 ? (
            <p className="text-sm text-text-muted" data-testid="overview-rules-empty">
              {t('dashboard.rulesEmpty')}
            </p>
          ) : (
            <div className="flex flex-col gap-2" data-testid="dashboard-ruleset-snapshot">
              {visible.map((category) => {
                const counts = ruleKindSegments(category);
                const summaryText = `${t('dashboard.rulesBreakdownDomain')} ${counts.domain} · ${t('dashboard.rulesBreakdownIp')} ${counts.ip} · ${t('dashboard.rulesBreakdownOther')} ${counts.other}`;
                return (
                  <Link
                    key={category.id}
                    to="/rules/$id"
                    params={{ id: category.id }}
                    data-testid={`overview-rules-row-${category.id}`}
                    aria-label={t('dashboard.rulesAria')
                      .replace('{name}', category.name)
                      .replace('{summary}', summaryText)}
                    className="flex flex-col gap-1 rounded-[var(--radius-sm)] px-1 py-1 text-sm text-text hover:bg-surface-muted"
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate font-medium">{category.name}</span>
                      <span className="shrink-0 text-xs text-text-muted">
                        {(category.ruleCount ?? 0).toLocaleString()} ·{' '}
                        {t('dashboard.rulesSources').replace('{count}', String(category.sources?.length ?? 0))}
                      </span>
                    </span>
                    <StackedBar
                      segments={[
                        {
                          key: 'domain',
                          label: t('dashboard.rulesBreakdownDomain'),
                          value: counts.domain,
                          color: RULE_COLORS.domain,
                        },
                        { key: 'ip', label: t('dashboard.rulesBreakdownIp'), value: counts.ip, color: RULE_COLORS.ip },
                        {
                          key: 'other',
                          label: t('dashboard.rulesBreakdownOther'),
                          value: counts.other,
                          color: RULE_COLORS.other,
                        },
                      ]}
                      ariaLabel={summaryText}
                    />
                    <span data-testid={`overview-rules-kind-${category.id}`} className="text-xs text-text-muted">
                      {summaryText}
                    </span>
                  </Link>
                );
              })}
              {categories.length > visible.length ? (
                <p className="text-xs text-text-muted">
                  {t('dashboard.rulesMore').replace('{count}', String(categories.length - visible.length))}
                </p>
              ) : null}
            </div>
          )}
        </>
      )}
      <div className="mt-auto flex flex-wrap gap-2 pt-1">
        <Link
          className="motion-btn motion-btn-lift inline-flex h-9 items-center justify-center gap-2 rounded-[var(--radius-sm)] bg-primary px-3 text-sm font-medium text-primary-foreground"
          to="/rules"
          search={{}}
          data-testid="dashboard-manage-rulesets"
        >
          {t('dashboard.newRule')}
        </Link>
        <Link
          className="motion-btn motion-btn-lift inline-flex h-9 items-center justify-center gap-2 rounded-[var(--radius-sm)] border border-border bg-surface px-3 text-sm font-medium text-text hover:bg-surface-muted"
          to="/subscriptions"
          data-testid="dashboard-copy-subscription"
        >
          {t('dashboard.copySubscription')}
        </Link>
      </div>
    </OverviewCard>
  );
}

function tierKey(tier: DashboardTemplateCard['tier']): MessageKey {
  return tier === 'simple'
    ? 'wizard.tier.simple.title'
    : tier === 'pro'
      ? 'wizard.tier.pro.title'
      : 'wizard.tier.advanced.title';
}

function TemplatesCard({ summary, index }: { summary: DashboardSummary | undefined; index: number }) {
  const { t } = useI18n();
  const templates = summary?.templates ?? [];
  const airports = summary?.airports;
  const visible = templates.slice(0, 4);

  return (
    <OverviewCard
      testId="dashboard-templates-panel"
      index={index}
      title={t('dashboard.templatesModule')}
      description={t('dashboard.templatesIntro')}
      icon={<Plus className="h-4 w-4 text-primary" />}
    >
      {templates.length === 0 ? (
        <p className="text-sm text-text-muted" data-testid="dashboard-templates-empty">
          {t('dashboard.templatesIntro')}
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3">
            <div>
              <dt className="text-xs text-text-muted">{t('dashboard.templateCount')}</dt>
              <dd className="mt-1 text-2xl font-semibold" data-testid="dashboard-template-count">
                {templates.length}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-text-muted">{t('dashboard.outputCount')}</dt>
              <dd className="mt-1 text-2xl font-semibold" data-testid="dashboard-output-count">
                {summary?.outputCount ?? 0}
              </dd>
            </div>
          </dl>
          {airports ? (
            <div className="text-sm text-text-muted" data-testid="dashboard-airport-status">
              <span>{t('dashboard.airportStatus')}：</span>
              {(['ok', 'bound', 'error', 'empty'] as const)
                .filter((status) => airports[status] > 0)
                .map((status) => (
                  <span key={status} className={status === 'error' ? 'mr-3 text-danger' : 'mr-3'}>
                    {t(`dashboard.airport.${status}`).replace('{count}', String(airports[status]))}
                  </span>
                ))}
            </div>
          ) : null}
          <ul className="flex flex-col divide-y divide-border" data-testid="overview-template-list">
            {visible.map((template) => (
              <li key={template.id} data-testid={`overview-template-row-${template.id}`}>
                <Link
                  to="/templates/$id"
                  params={{ id: template.id }}
                  className="flex items-center gap-2 py-2 text-sm text-text hover:text-primary"
                >
                  <Badge variant="outline">{t(tierKey(template.tier))}</Badge>
                  <span className="min-w-0 flex-1 truncate font-medium">{template.name}</span>
                  <span className="shrink-0 text-xs text-text-muted">
                    {t('dashboard.templatesModules').replace('{count}', String(template.moduleCount))}
                  </span>
                  {template.clients.length > 0 ? (
                    <span className="flex shrink-0 items-center gap-1">
                      {template.clients.slice(0, 4).map((client) => {
                        const appId = templateClientAppId(client);
                        const app = appId ? getApp(appId) : undefined;
                        return app ? (
                          <AppIcon key={client} app={app} size="sm" className="h-6 w-6" />
                        ) : (
                          <span
                            key={client}
                            aria-hidden="true"
                            className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-border bg-surface-muted text-[10px] text-text-muted"
                          >
                            {client.slice(0, 2)}
                          </span>
                        );
                      })}
                    </span>
                  ) : (
                    <span className="shrink-0 text-xs text-text-muted">{t('dashboard.templatesNoOutput')}</span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
          {templates.length > visible.length ? (
            <p className="text-xs text-text-muted">
              {t('dashboard.templatesMore').replace('{count}', String(templates.length - visible.length))}
            </p>
          ) : null}
        </>
      )}
      <div className="mt-auto flex flex-wrap gap-2 pt-1">
        <Link
          className="motion-btn motion-btn-lift inline-flex h-9 items-center justify-center gap-2 rounded-[var(--radius-sm)] bg-primary px-3 text-sm font-medium text-primary-foreground"
          to="/templates/new"
          data-testid="dashboard-new-template"
        >
          {t('dashboard.newTemplate')}
        </Link>
        {templates.length > 0 ? (
          <Link
            className="motion-btn motion-btn-lift inline-flex h-9 items-center justify-center gap-2 rounded-[var(--radius-sm)] border border-border bg-surface px-3 text-sm font-medium text-text hover:bg-surface-muted"
            to="/templates"
            data-testid="dashboard-copy-template-link"
          >
            {t('dashboard.copyLinks')}
          </Link>
        ) : null}
      </div>
    </OverviewCard>
  );
}

function PullsCard({ index }: { index: number }) {
  const { t } = useI18n();
  const query = useQuery(pullStatsQueryOptions());
  const data = query.data;
  const total = data?.total ?? 0;
  const labels = (data?.days ?? []).map((day) => day.slice(5));
  const ariaLabel = t('dashboard.pullsTotal').replace('{count}', String(total));

  return (
    <OverviewCard
      testId="overview-card-pulls"
      index={index}
      title={t('dashboard.pullsTitle')}
      description={t('dashboard.pullsDesc')}
      icon={<Activity className="h-4 w-4 text-primary" />}
    >
      {query.isLoading ? (
        <p className="text-sm text-text-muted">…</p>
      ) : total === 0 ? (
        <p className="text-sm text-text-muted" data-testid="overview-pulls-empty">
          {t('dashboard.pullsEmpty')}
        </p>
      ) : (
        <>
          <p className="text-sm font-medium text-text" data-testid="overview-pulls-total">
            {ariaLabel}
            {data && data.totalNotModified > 0
              ? ` · ${t('dashboard.pullsNotModified').replace('{count}', String(data.totalNotModified))}`
              : ''}
          </p>
          <LineChart
            values={(data?.daily ?? []).map((point) => point.count)}
            labels={labels}
            ariaLabel={ariaLabel}
            testId="overview-pulls-chart"
          />
          <div className="flex flex-col gap-1" data-testid="overview-pulls-top">
            <p className="text-xs text-text-muted">{t('dashboard.pullsTopTitle')}</p>
            <ul className="flex flex-col gap-1">
              {(data?.top ?? []).map((item) => (
                <li
                  key={`${item.type}:${item.id}`}
                  data-testid={`overview-pull-row-${item.type}-${item.id}`}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <span className="min-w-0 truncate text-text">{item.label}</span>
                  <span className="shrink-0 tabular-nums text-text-muted">
                    {t('dashboard.pullsCount').replace('{count}', String(item.total))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </OverviewCard>
  );
}

function IssuesCard({
  summary,
  categories,
  index,
}: {
  summary: DashboardSummary | undefined;
  categories: readonly RuleCategory[];
  index: number;
}) {
  const { t } = useI18n();
  const issues = buildOverviewIssues({
    categories,
    templates: summary?.templates ?? [],
    airportSubscriptions: summary?.airportSubscriptions ?? [],
  });

  return (
    <OverviewCard
      testId="overview-card-issues"
      index={index}
      title={t('dashboard.issuesTitle')}
      description={t('dashboard.issuesDesc')}
      icon={<AlertTriangle className="h-4 w-4 text-danger" />}
    >
      <details
        open={issues.length > 0}
        className="rounded-[var(--radius-md)] border border-border"
        data-testid="dashboard-recent-errors"
      >
        <summary className="cursor-pointer px-3 py-2 text-sm font-semibold text-text">
          {issues.length > 0 ? (
            <span className="text-danger">{t('dashboard.issueCount').replace('{count}', String(issues.length))}</span>
          ) : (
            <span className="inline-flex items-center gap-2 font-normal text-text-muted">
              <CheckCircle2 className="h-4 w-4 text-success" />
              {t('dashboard.syncHealthy')}
            </span>
          )}
        </summary>
        <div className="border-t border-border p-3">
          {issues.length === 0 ? (
            <p className="text-xs text-text-muted">{t('dashboard.syncHealthyHint')}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {issues.map((issue, issueIndex) => (
                <li
                  key={issue.id}
                  data-testid={
                    issue.kind === 'source'
                      ? `dashboard-error-${issue.id.replace(/^source:/, '')}`
                      : `overview-issue-${issue.kind}-${issueIndex}`
                  }
                  className="rounded-[var(--radius-sm)] border border-danger/30 p-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-xs text-text">
                      <AlertTriangle className="mr-1 inline h-3.5 w-3.5 text-danger" />
                      {t(
                        issue.kind === 'source'
                          ? 'dashboard.issueSource'
                          : issue.kind === 'airport'
                            ? 'dashboard.issueAirport'
                            : issue.kind === 'rebind'
                              ? 'dashboard.issueRebind'
                              : 'dashboard.issueTemplate',
                      )}
                      ：{issue.name}
                    </span>
                    {issue.rulesetId ? (
                      <Link to="/rules/$id" params={{ id: issue.rulesetId }} className="shrink-0 text-xs text-primary">
                        {t('dashboard.issueFix')}
                      </Link>
                    ) : issue.templateId ? (
                      <Link
                        to="/templates/$id"
                        params={{ id: issue.templateId }}
                        search={{ tab: 'nodes' }}
                        className="shrink-0 text-xs text-primary"
                      >
                        {t('dashboard.issueFix')}
                      </Link>
                    ) : null}
                  </div>
                  {issue.detail ? <p className="mt-1 break-words text-xs text-danger">{issue.detail}</p> : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>
    </OverviewCard>
  );
}

function QuickStartCard({ index }: { index: number }) {
  const { t } = useI18n();
  const steps: Array<{ title: MessageKey; description: MessageKey; to: '/templates/new' | '/templates' }> = [
    { title: 'dashboard.quickStartStep1', description: 'dashboard.quickStartStep1Desc', to: '/templates/new' },
    { title: 'dashboard.quickStartStep2', description: 'dashboard.quickStartStep2Desc', to: '/templates/new' },
    { title: 'dashboard.quickStartStep3', description: 'dashboard.quickStartStep3Desc', to: '/templates' },
  ];
  return (
    <OverviewCard
      testId="overview-card-quick-start"
      index={index}
      title={t('dashboard.quickStartTitle')}
      description={t('dashboard.quickStartDesc')}
      icon={<Sparkles className="h-4 w-4 text-primary" />}
    >
      <ol className="flex flex-col gap-2" data-testid="overview-quick-start">
        {steps.map((step, stepIndex) => (
          <li key={step.title}>
            <Link
              to={step.to}
              data-testid={`overview-quickstart-step-${stepIndex + 1}`}
              className="motion-card flex items-center gap-3 rounded-[var(--radius-md)] border border-border bg-surface-muted/40 px-3 py-2 hover:border-primary/40"
            >
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                {stepIndex + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-text">{t(step.title)}</span>
                <span className="block text-xs text-text-muted">{t(step.description)}</span>
              </span>
              <ArrowRight className="h-4 w-4 shrink-0 text-text-muted" />
            </Link>
          </li>
        ))}
      </ol>
      <Link
        to="/templates/new"
        data-testid="overview-quickstart-cta"
        className="motion-btn motion-btn-lift mt-auto inline-flex h-10 items-center justify-center gap-2 rounded-[var(--radius-sm)] bg-primary px-4 text-sm font-medium text-primary-foreground"
      >
        {t('dashboard.quickStartCta')}
        <ArrowRight className="h-4 w-4" />
      </Link>
    </OverviewCard>
  );
}

export function OverviewGrid() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const summaryQuery = useQuery(rulesetsListQueryOptions());
  const overviewQuery = useQuery(dashboardOverviewQueryOptions(queryClient));
  const authQuery = useQuery(authMeQueryOptions());
  const { notify } = useToast();
  const [syncing, setSyncing] = useState(false);
  const categories = summaryQuery.data?.data.categories ?? [];
  const summary = overviewQuery.data;
  const isTelegram = authQuery.data?.authType === 'telegram';
  const lastSyncedAt = summaryQuery.data?.data.lastSyncedAt;
  const fetchedAt = formatTime(lastSyncedAt);
  const showQuickStart =
    !summaryQuery.isLoading &&
    !overviewQuery.isLoading &&
    categories.length === 0 &&
    (summary?.templateCount ?? 0) === 0;

  const handleSyncAll = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const result = await readApiJson<{ results: Array<{ ok: boolean }> }>(await api.api.sync.$post());
      const failed = result.results.some((item) => !item.ok);
      await Promise.all([invalidateRulesets(queryClient), invalidateTemplates(queryClient)]);
      notify({
        title: t(failed ? 'dashboard.syncPartial' : 'dashboard.syncDone'),
        variant: failed ? 'danger' : 'success',
      });
    } catch (error) {
      notify({ title: formatApiError(error, undefined), variant: 'danger' });
    } finally {
      setSyncing(false);
    }
  };

  let cardIndex = 0;
  const nextIndex = () => cardIndex++;

  return (
    <div className="flex flex-col gap-4">
      {summaryQuery.isError || overviewQuery.isError ? (
        <p
          role="alert"
          className="rounded-[var(--radius-md)] border border-danger/30 bg-danger/10 px-4 py-2 text-sm text-danger"
        >
          {t('dashboard.loadFailed')}
        </p>
      ) : null}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="overview-grid">
        {showQuickStart ? <QuickStartCard index={nextIndex()} /> : null}
        <MyLinksCard summary={summary} index={nextIndex()} />
        <AirportsCard summary={summary} index={nextIndex()} isTelegram={isTelegram} />
        <NodesCard summary={summary} index={nextIndex()} isTelegram={isTelegram} />
        <RulesCard index={nextIndex()} />
        <TemplatesCard summary={summary} index={nextIndex()} />
        <PullsCard index={nextIndex()} />
        <IssuesCard summary={summary} categories={categories} index={nextIndex()} />
      </div>
      <section
        className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-border bg-surface px-5 py-4"
        data-testid="stat-card-sync"
      >
        <p className="text-sm text-text-muted">
          {t('dashboard.syncSummary').replace('{time}', fetchedAt ?? t('dashboard.neverSynced'))}
        </p>
        <button
          type="button"
          className={SYNC_ALL_BUTTON}
          data-testid="dashboard-sync-all"
          disabled={syncing || isTelegram}
          onClick={() => void handleSyncAll()}
        >
          <RefreshCw className={syncing ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
          {t(syncing ? 'dashboard.syncing' : 'dashboard.syncAll')}
        </button>
      </section>
    </div>
  );
}
