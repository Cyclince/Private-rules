import { PublicationRuleReferences } from './PublicationRuleReferences';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeft, Check, Copy, Info, Lock, Settings, ShieldAlert } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { getApp } from '../../../shared/apps';
import type { PublicationAccess } from '../../../shared/schemas/publication';
import { AppIcon } from '../apps/AppIcon';
import { AppSelector } from '../apps/AppSelector';
import { useSelectedApp } from '../apps/app-selection';
import { preferHttpsLink } from '../subscriptions/subscription-helpers';
import { ClientImportButton } from '../templates/ClientImportButton';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { EmptyState } from '../ui/empty-state';
import { QrCodeButton } from '../ui/QrCodeButton';
import { useI18n, type MessageKey } from '../../i18n';
import { api, ApiClientError, formatApiError, readApiJson } from '../../lib/api';
import { isTelegramSession } from '../../lib/auth-guard';
import { buildLastPullMap, pullStatsQueryOptions } from '../../lib/pulls';
import { pullObjectKey } from '../../../domain/stats/pull-identity';
import { authMeQueryOptions, invalidatePublications, publicationDetailQueryOptions } from '../../lib/query';
import { useToast } from '../../lib/toast';
import { LastPullLine } from './LastPullLine';
import {
  appForTemplateClient,
  appsForPublicationClients,
  publicationAccessLabelKey,
  publicationStatus,
  publicationStatusKey,
  resolvePublicationDetailAppSelection,
  templateClientLabel,
} from './publish-helpers';

const routeApi = getRouteApi('/subscriptions/publications/$id');

function statusBadgeVariant(status: ReturnType<typeof publicationStatus>): 'success' | 'outline' | 'warning' {
  if (status === 'disabled') return 'outline';
  if (status === 'error') return 'warning';
  return 'success';
}

export function PublicationDetailPage() {
  const { id } = routeApi.useParams();
  const search = routeApi.useSearch();
  const navigate = useNavigate();
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const authQuery = useQuery(authMeQueryOptions());
  const detailQuery = useQuery(publicationDetailQueryOptions(id));
  const pullsQuery = useQuery(pullStatsQueryOptions());
  const lastPulls = useMemo(() => buildLastPullMap(pullsQuery.data), [pullsQuery.data]);

  const { appId: storedAppId, selectApp: selectStoredApp } = useSelectedApp();
  const rawUrlApp = search.app ? (getApp(search.app) ?? null) : null;
  const urlApp = rawUrlApp && rawUrlApp.status !== 'planned' ? rawUrlApp : null;

  const [copied, setCopied] = useState(false);
  const urlRef = useRef<HTMLElement | null>(null);

  const publication = detailQuery.data?.publication ?? null;
  const ruleTokenConfigured = detailQuery.data?.ruleTokenConfigured ?? false;
  const readOnly = isTelegramSession(authQuery.data);

  const publishedApps = useMemo(
    () => (publication ? appsForPublicationClients(publication.clients) : []),
    [publication],
  );

  const { activeApp, unavailableAppLabel } = useMemo(
    () =>
      publication
        ? resolvePublicationDetailAppSelection(publication, search.app, storedAppId)
        : { activeApp: null, unavailableAppLabel: null },
    [publication, search.app, storedAppId],
  );

  const backSearch = {
    kind: 'config' as const,
    ...(urlApp ? { app: urlApp.id } : activeApp ? { app: activeApp.id } : {}),
  };

  const selectApp = (nextAppId: string | null) => {
    selectStoredApp(nextAppId);
    const nextApp = nextAppId ? (getApp(nextAppId) ?? null) : null;
    const sanitized = nextApp && nextApp.status !== 'planned' ? nextApp.id : undefined;
    void navigate({
      to: '/subscriptions/publications/$id',
      params: { id },
      search: sanitized ? { app: sanitized } : {},
    });
  };

  const accessMutation = useMutation({
    mutationFn: async (access: PublicationAccess) =>
      readApiJson(await api.api.publications[':id'].$patch({ param: { id }, json: { access } })),
    onSuccess: async () => {
      await invalidatePublications(queryClient, id);
      notify({ title: t('subscriptions.publicationAccessUpdated'), variant: 'success' });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const handleCopy = async (rawUrl: string) => {
    if (!rawUrl) return;
    const url = preferHttpsLink(rawUrl);
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(url);
      setCopied(true);
      notify({ title: t('subscriptions.copiedToast'), variant: 'success' });
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      if (urlRef.current && typeof window !== 'undefined' && typeof document !== 'undefined') {
        const range = document.createRange();
        range.selectNodeContents(urlRef.current);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      notify({ title: t('subscriptions.copyFailed'), variant: 'danger' });
    }
  };

  if (detailQuery.isLoading) {
    return (
      <div className="flex flex-col gap-4" data-testid="publication-detail-page">
        <div data-testid="publication-detail-loading" className="flex flex-col gap-4">
          <div className="h-5 w-32 animate-pulse rounded bg-surface-muted" />
          <div className="h-16 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
          <div className="h-24 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
        </div>
      </div>
    );
  }

  if (detailQuery.isError) {
    const err = detailQuery.error;
    const isNotFound =
      err instanceof ApiClientError &&
      (err.status === 404 || err.code === 'PUBLICATION_NOT_FOUND' || err.code === 'NOT_FOUND');
    return (
      <div className="flex flex-col gap-5" data-testid="publication-detail-page">
        <div>
          <Link
            to="/subscriptions"
            search={backSearch}
            data-testid="publication-back-link"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>{t('subscriptions.backToCenter')}</span>
          </Link>
        </div>
        <div data-testid={isNotFound ? 'publication-not-found' : 'publication-load-error'}>
          <EmptyState
            title={
              isNotFound ? t('subscriptions.publicationNotFoundTitle') : t('subscriptions.publicationLoadErrorTitle')
            }
            description={isNotFound ? t('subscriptions.publicationNotFoundDesc') : formatApiError(err, locale)}
            action={
              <Button asChild size="sm">
                <Link to="/subscriptions" search={backSearch}>
                  {t('subscriptions.backToCenter')}
                </Link>
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  if (!publication) {
    return (
      <div className="flex flex-col gap-5" data-testid="publication-detail-page">
        <div>
          <Link
            to="/subscriptions"
            search={backSearch}
            data-testid="publication-back-link"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>{t('subscriptions.backToCenter')}</span>
          </Link>
        </div>
        <div data-testid="publication-not-found">
          <EmptyState
            title={t('subscriptions.publicationNotFoundTitle')}
            description={t('subscriptions.publicationNotFoundDesc')}
            action={
              <Button asChild size="sm">
                <Link to="/subscriptions" search={backSearch}>
                  {t('subscriptions.backToCenter')}
                </Link>
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  const status = publicationStatus(publication);
  const boundSlotCount = publication.bindings.length + (publication.customBindings?.length ?? 0);
  const hasBindings = boundSlotCount > 0;
  const accessOptions: PublicationAccess[] = hasBindings ? ['token', 'disabled'] : ['token', 'public', 'disabled'];
  const missingToken = publication.access === 'token' && !ruleTokenConfigured;
  const hasUsableLinks =
    publication.access !== 'disabled' &&
    !missingToken &&
    publication.links.some((link) => link.supported && Boolean(link.url));

  const matchedLink = activeApp?.templateClientId
    ? (publication.links.find((link) => link.client === activeApp.templateClientId) ?? null)
    : null;
  const displayUrl = matchedLink?.supported && matchedLink.url ? preferHttpsLink(matchedLink.url) : '';

  const bannerText =
    publication.access === 'token'
      ? t('subscriptions.bannerToken')
      : publication.access === 'public'
        ? t('subscriptions.bannerPublic')
        : t('subscriptions.bannerDisabled');

  return (
    <div className="flex flex-col gap-5" data-testid="publication-detail-page">
      <header className="flex flex-col gap-3">
        <div>
          <Link
            to="/subscriptions"
            search={backSearch}
            data-testid="publication-back-link"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>{t('subscriptions.backToCenter')}</span>
          </Link>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="accent" data-testid="publish-kind-config">
              {t('subscriptions.kindConfig')}
            </Badge>
            <Badge variant={statusBadgeVariant(status)} data-testid="publication-detail-status">
              {t(publicationStatusKey(status))}
            </Badge>
            <Badge variant="outline" data-testid="publication-detail-version">
              {publication.pinnedSnapshotId
                ? t('subscriptions.publicationSnapshotPinnedLabel')
                : publication.pinnedVersion
                  ? t('subscriptions.publicationPinnedLabel').replace('{version}', String(publication.pinnedVersion))
                  : t('subscriptions.publicationVersionLabel').replace(
                      '{version}',
                      String(publication.effectiveVersion),
                    )}
            </Badge>
            {hasBindings ? (
              <Badge variant="outline" data-testid="publication-detail-bindings" className="gap-1">
                <Lock className="h-3 w-3" />
                <span>{boundSlotCount}</span>
              </Badge>
            ) : null}
          </div>

          <h2
            data-testid="publication-detail-title"
            className="truncate font-mono text-2xl font-bold tracking-tight text-text sm:text-3xl"
          >
            {publication.slug}
          </h2>
          <p className="text-sm text-text-muted">{t('subscriptions.publicationDetailSubtitle')}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-muted">
            <span>
              {t('subscriptions.publicationSource')}:{' '}
              <Link
                to="/templates/$id"
                params={{ id: publication.templateId }}
                search={{ tab: 'output' }}
                data-testid="publication-source-template"
                className="font-medium text-primary hover:underline"
              >
                {publication.templateName}
              </Link>
            </span>
            <LastPullLine
              testId="publication-detail-last-pull"
              entry={lastPulls.get(pullObjectKey('publication', publication.id))}
            />
          </div>
        </div>
      </header>

      <Card data-testid="publication-access-card">
        <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3.5">
            <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-primary/15 text-primary">
              <Settings className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h3 className="text-base font-semibold tracking-tight text-text">
                {t('subscriptions.publicationAccessTitle')}
              </h3>
              <p className="mt-0.5 text-sm text-text-muted">
                {t('subscriptions.publicationAccessScope').replace('{name}', publication.slug)}
              </p>
              {hasBindings ? (
                <p data-testid="publication-bindings-notice" className="mt-1 text-xs text-text-muted">
                  {t('subscriptions.publicationBindingsNoPublic')}
                </p>
              ) : null}
              {readOnly ? (
                <p data-testid="publication-telegram-readonly-notice" className="mt-1 text-xs text-text-muted">
                  {t('taxonomy.telegramReadOnly')}
                </p>
              ) : null}
            </div>
          </div>

          {!readOnly ? (
            <select
              aria-label={t('subscriptions.publicationAccessTitle')}
              data-testid="publication-access-select"
              value={publication.access}
              disabled={accessMutation.isPending}
              onChange={(event) => accessMutation.mutate(event.target.value as PublicationAccess)}
              className="h-10 w-full cursor-pointer rounded-[var(--radius-md)] border border-border bg-surface px-3 text-sm font-medium text-text focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50 sm:w-56"
            >
              {accessOptions.map((access) => (
                <option key={access} value={access}>
                  {t(publicationAccessLabelKey(access))}
                </option>
              ))}
            </select>
          ) : (
            <strong
              data-testid="publication-access-readonly"
              className="inline-flex items-center rounded-[var(--radius-md)] border border-border bg-surface-muted px-3 py-2 text-sm font-semibold text-text"
            >
              {t(publicationAccessLabelKey(publication.access))}
            </strong>
          )}
        </CardContent>
      </Card>

      <div
        data-testid="publication-access-banner"
        className={`flex flex-col gap-1 rounded-[var(--radius-md)] border px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between ${
          hasUsableLinks
            ? 'border-primary/30 bg-primary/10 text-primary'
            : 'border-border bg-surface-muted text-text-muted'
        }`}
      >
        <span className="inline-flex items-center gap-2 font-medium">
          <Info className="h-4 w-4 shrink-0" />
          <span>{bannerText}</span>
        </span>
        <small className="text-xs text-text-muted">{t('subscriptions.bannerHint')}</small>
      </div>

      {!hasUsableLinks ? (
        <Card data-testid="publication-links-disabled" className="border-warning/40 bg-surface-muted/60">
          <CardHeader className="flex flex-row items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-warning" />
            <div className="min-w-0">
              <CardTitle className="text-base">{t('subscriptions.publicationNoLink')}</CardTitle>
              <CardDescription className="mt-1">
                {missingToken
                  ? t('subscriptions.missingTokenHint')
                  : publication.access === 'disabled'
                    ? t('subscriptions.publicationDisabledHint')
                    : t('subscriptions.bannerHint')}
              </CardDescription>
            </div>
          </CardHeader>
        </Card>
      ) : (
        <div className="flex flex-col gap-4">
          <Card data-testid="publication-app-card">
            <CardContent className="flex flex-col gap-4 p-5">
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-text-muted">
                  {t('subscriptions.publicationClientsTitle')}
                </span>
                <div className="flex flex-wrap gap-2" data-testid="publication-client-tabs">
                  {publication.links.map((link) => {
                    const mappedApp = appForTemplateClient(link.client);
                    const active = activeApp?.templateClientId === link.client;
                    const disabled = !link.supported || !link.url;
                    return (
                      <button
                        key={link.client}
                        type="button"
                        data-testid={`publication-client-tab-${link.client}`}
                        aria-pressed={active}
                        onClick={() => {
                          if (mappedApp) selectApp(mappedApp.id);
                        }}
                        className={`motion-btn inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                          active
                            ? 'border-primary bg-primary/15 text-primary'
                            : 'border-border bg-surface-muted/50 text-text hover:bg-surface-muted'
                        } ${disabled ? 'opacity-60' : ''}`}
                      >
                        <AppIcon
                          app={mappedApp ?? { id: link.client, name: templateClientLabel(link.client) }}
                          size="sm"
                        />
                        <span>{mappedApp?.name ?? link.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <AppSelector
                appId={unavailableAppLabel ? null : (activeApp?.id ?? null)}
                apps={publishedApps}
                onChange={selectApp}
                testId="publication-app-selector"
              />
            </CardContent>
          </Card>

          {!unavailableAppLabel && activeApp && matchedLink && matchedLink.supported && displayUrl ? (
            <Card data-testid="publication-app-link" className="border-primary/40">
              <CardHeader className="flex flex-row items-center gap-3 pb-3">
                <AppIcon app={activeApp} size="md" />
                <div className="min-w-0">
                  <CardTitle className="text-base" data-testid="publication-app-link-title">
                    {activeApp.name}
                  </CardTitle>
                  <CardDescription className="mt-0.5 font-mono text-xs">{matchedLink.fileName}</CardDescription>
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <code
                  ref={(el) => {
                    urlRef.current = el;
                  }}
                  data-testid="publication-app-link-url"
                  className="block break-all select-all rounded-[var(--radius-sm)] border border-border bg-surface-muted/70 px-2.5 py-1.5 font-mono text-[11px] text-text-muted"
                >
                  {displayUrl}
                </code>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant={copied ? 'secondary' : 'primary'}
                    data-testid="publication-copy-app"
                    onClick={() => void handleCopy(matchedLink.url!)}
                    className="flex-1 sm:flex-initial"
                  >
                    {copied ? <Check className="motion-success-icon h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copied ? t('common.copied') : t('subscriptions.copyAppLink')}</span>
                  </Button>
                  <QrCodeButton
                    url={displayUrl}
                    title={`${publication.templateName} ${activeApp.name}`}
                    size="sm"
                    variant="outline"
                    testId="publication-qr-app"
                    className="shrink-0"
                  />
                  <ClientImportButton
                    client={matchedLink.client}
                    url={matchedLink.url}
                    name={publication.templateName}
                    label={t('wizard.doneImportBtn')}
                    testId="publication-import-app"
                  />
                </div>

                {!readOnly &&
                !publication.experimentalFullConfig &&
                (matchedLink.client === 'loon' || matchedLink.client === 'quantumult-x') ? (
                  <PublicationRuleReferences
                    key={`${publication.id}:${matchedLink.client}:${publication.pinnedSnapshotId ?? ''}`}
                    publicationId={publication.id}
                    client={matchedLink.client}
                  />
                ) : null}
                <div
                  data-testid="publication-app-howto"
                  className="rounded-[var(--radius-md)] bg-surface-muted/50 p-3.5"
                >
                  <h4 className="text-sm font-semibold text-text">
                    {t('subscriptions.appHowToTitle').replace('{app}', activeApp.name)}
                  </h4>
                  <p className="mt-2 text-xs leading-relaxed text-text-muted">
                    {t(`apps.howTo.${activeApp.id}` as MessageKey)}
                  </p>
                </div>
              </CardContent>
            </Card>
          ) : unavailableAppLabel || activeApp ? (
            <Card data-testid="publication-app-unavailable" className="border-warning/40 bg-surface-muted/60">
              <CardContent className="flex items-start gap-2.5 p-4 text-xs leading-relaxed text-text-muted">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <span>
                  {t('subscriptions.publicationAppUnavailable').replace(
                    '{app}',
                    unavailableAppLabel ?? activeApp?.name ?? '',
                  )}
                </span>
              </CardContent>
            </Card>
          ) : null}
        </div>
      )}
    </div>
  );
}
