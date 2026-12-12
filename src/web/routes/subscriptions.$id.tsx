import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeft, Check, ChevronDown, Copy, FileText, Info, Settings, ShieldAlert } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { getApp, ruleLinkForApp } from '../../shared/apps';
import { AppIcon } from '../components/apps/AppIcon';
import { AppSelector } from '../components/apps/AppSelector';
import { useSelectedApp } from '../components/apps/app-selection';
import { BlockIcon } from '../components/blocks/BlockIcon';
import { SubscriptionExample } from '../components/subscriptions/SubscriptionExample';
import {
  accessPolicyToPatch,
  buildSubscriptionFormatGroups,
  formatGroupForLink,
  linkCopyState,
  preferHttpsLink,
  resolveAccessPolicy,
  type AccessPolicy,
  type FormatLinkEntry,
} from '../components/subscriptions/subscription-helpers';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { EmptyState } from '../components/ui/empty-state';
import { QrCodeButton } from '../components/ui/QrCodeButton';
import { loadPageTranslations, useI18n, type MessageKey } from '../i18n';
import { api, formatApiError, readApiJson } from '../lib/api';
import { isTelegramSession, requireAuthBeforeLoad } from '../lib/auth-guard';
import { sharedElementStyle, SHARED_ELEMENT_NAMES } from '../lib/shared-element';
import {
  authMeQueryOptions,
  invalidateRulesets,
  rulesetsListQueryOptions,
  type RulesetSummaryPayload,
} from '../lib/query-core';
import { useToast } from '../lib/toast';

type SubscriptionDetailSearch = {
  app?: string;
};

export const Route = createFileRoute('/subscriptions/$id')({
  validateSearch: (search: Record<string, unknown>): SubscriptionDetailSearch => {
    const rawApp = typeof search.app === 'string' ? search.app.trim() : '';
    const app = rawApp && /^[a-z0-9-]{1,40}$/.test(rawApp) ? rawApp : undefined;
    return app ? { app } : {};
  },
  beforeLoad: async ({ context, location }) => {
    await Promise.all([requireAuthBeforeLoad(context.queryClient, location.href), loadPageTranslations()]);
  },
  component: SubscriptionDetailPage,
});

function formatToneClass(tone: FormatLinkEntry['tone']): string {
  switch (tone) {
    case 'primary':
      return 'bg-primary/15 text-primary';
    case 'accent':
      return 'bg-accent/15 text-accent';
    case 'warning':
      return 'bg-warning/15 text-warning';
    case 'success':
      return 'bg-success/15 text-success';
  }
}

function readonlyPolicyLabelKey(policy: AccessPolicy): MessageKey {
  if (policy === 'token') return 'subscriptions.policyReadonlyToken';
  if (policy === 'public') return 'subscriptions.policyReadonlyPublic';
  return 'subscriptions.policyReadonlyDisabled';
}

function SubscriptionDetailPage() {
  const { id } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const authQuery = useQuery(authMeQueryOptions());
  const summaryQuery = useQuery(rulesetsListQueryOptions());

  const { appId: storedAppId, selectApp: selectStoredApp } = useSelectedApp();
  const rawUrlApp = search.app ? (getApp(search.app) ?? null) : null;
  const urlApp = rawUrlApp && rawUrlApp.status !== 'planned' ? rawUrlApp : null;
  const storedApp = storedAppId ? (getApp(storedAppId) ?? null) : null;
  const validStoredApp = storedApp && storedApp.status !== 'planned' ? storedApp : null;
  const app = urlApp ?? validStoredApp;
  const appId = app?.id ?? null;
  const backSearch = { kind: 'ruleset' as const, ...(urlApp ? { app: urlApp.id } : app ? { app: app.id } : {}) };

  const selectApp = (nextAppId: string | null) => {
    selectStoredApp(nextAppId);
    const nextApp = nextAppId ? (getApp(nextAppId) ?? null) : null;
    const sanitized = nextApp && nextApp.status !== 'planned' ? nextApp.id : undefined;
    void navigate({
      to: '/subscriptions/$id',
      params: { id },
      search: sanitized ? { app: sanitized } : {},
    });
  };
  const isTelegram = isTelegramSession(authQuery.data);
  const canEditPolicy = !isTelegram;

  const categories = summaryQuery.data?.data.categories ?? [];
  const selectedCategory = useMemo(() => categories.find((item) => item.id === id) ?? null, [categories, id]);
  const selectedLinks = useMemo(
    () => (selectedCategory ? (summaryQuery.data?.links[selectedCategory.id] ?? []) : []),
    [summaryQuery.data, selectedCategory],
  );

  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const urlRefs = useRef<Map<string, HTMLElement>>(new Map());

  const updatePolicyMutation = useMutation({
    mutationFn: async (policy: AccessPolicy) => {
      if (!selectedCategory) throw new Error('Category not found');
      return readApiJson<RulesetSummaryPayload>(
        await api.api.rulesets[':id'].$patch({
          param: { id: selectedCategory.id },
          json: accessPolicyToPatch(policy),
        }),
      );
    },
    onSuccess: async () => {
      if (selectedCategory) {
        await invalidateRulesets(queryClient, selectedCategory.id);
      } else {
        await invalidateRulesets(queryClient);
      }
      notify({ title: t('subscriptions.policyUpdated'), variant: 'success' });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const groups = useMemo(() => buildSubscriptionFormatGroups(selectedLinks), [selectedLinks]);

  const toggleGroup = (groupId: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  const handleCopy = async (linkId: string, rawUrl: string) => {
    if (!rawUrl) {
      notify({ title: t('subscriptions.disabledNotice'), variant: 'danger' });
      return;
    }
    const url = preferHttpsLink(rawUrl);
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(url);
      setCopiedId(linkId);
      notify({ title: t('subscriptions.copiedToast'), variant: 'success' });
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === linkId ? null : prev));
      }, 2000);
    } catch {
      const codeEl = urlRefs.current.get(linkId);
      if (codeEl && typeof window !== 'undefined' && typeof document !== 'undefined') {
        const range = document.createRange();
        range.selectNodeContents(codeEl);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      notify({ title: t('subscriptions.copyFailed'), variant: 'danger' });
    }
  };

  if (summaryQuery.isLoading) {
    return (
      <div className="flex flex-col gap-4" data-testid="subscription-detail-page">
        <div className="h-5 w-32 animate-pulse rounded bg-surface-muted" />
        <div className="h-16 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
        <div className="h-24 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
      </div>
    );
  }

  if (!selectedCategory) {
    return (
      <div className="flex flex-col gap-5" data-testid="subscription-detail-page">
        <div>
          <Link
            to="/subscriptions"
            search={backSearch}
            data-testid="subscriptions-back-link"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>{t('subscriptions.backToCenter')}</span>
          </Link>
        </div>
        <div data-testid="subscription-not-found">
          <EmptyState
            title={t('subscriptions.notFoundTitle')}
            description={t('subscriptions.notFoundDesc')}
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

  const accessPolicy = resolveAccessPolicy(selectedCategory);
  const categoryEnabled = selectedCategory.enabled !== false;
  const hasAvailableLinks =
    categoryEnabled && accessPolicy !== 'disabled' && selectedLinks.some((link) => Boolean(link.recommendedUrl));
  const appLink = app ? ruleLinkForApp(app, selectedLinks) : null;
  const { displayUrl: appDisplayUrl, canCopy: canCopyAppLink } = linkCopyState(appLink);
  const howToSteps = app
    ? t(`apps.ruleHowTo.${app.id}` as MessageKey)
        .split('\n')
        .map((step) => step.replace(/^\s*\d+\.\s*/, '').trim())
        .filter(Boolean)
    : [];

  const bannerText =
    accessPolicy === 'token'
      ? t('subscriptions.bannerToken')
      : accessPolicy === 'public'
        ? t('subscriptions.bannerPublic')
        : t('subscriptions.bannerDisabled');

  const scopeText = t('subscriptions.accessPolicyScope').replace('{name}', selectedCategory.name);

  return (
    <div className="flex flex-col gap-5" data-testid="subscription-detail-page">
      <header className="flex flex-col gap-3">
        <div>
          <Link
            to="/subscriptions"
            search={backSearch}
            data-testid="subscriptions-back-link"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>{t('subscriptions.backToCenter')}</span>
          </Link>
        </div>

        <div className="flex items-center gap-3.5">
          <span style={sharedElementStyle(SHARED_ELEMENT_NAMES.subscriptionIcon)} className="inline-flex shrink-0">
            <BlockIcon kind="ruleset" icon={selectedCategory.icon} name={selectedCategory.name} size={56} />
          </span>
          <div className="min-w-0">
            <h2
              data-testid="subscription-detail-title"
              className="truncate text-2xl font-bold tracking-tight text-text sm:text-3xl"
              style={sharedElementStyle(SHARED_ELEMENT_NAMES.subscriptionTitle)}
            >
              {selectedCategory.name} {t('subscriptions.detailTitleSuffix')}
            </h2>
            <p className="mt-0.5 text-sm text-text-muted">{t('subscriptions.choose')}</p>
          </div>
        </div>
      </header>

      <Card data-testid="subscription-access-card">
        <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3.5">
            <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-primary/15 text-primary">
              <Settings className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h3 className="text-base font-semibold tracking-tight text-text">
                {t('subscriptions.accessPolicyTitle')}
              </h3>
              <p className="mt-0.5 text-sm text-text-muted">{scopeText}</p>
            </div>
          </div>

          {canEditPolicy ? (
            <select
              aria-label={t('subscriptions.accessPolicyTitle')}
              data-testid="subscription-access-select"
              value={accessPolicy}
              disabled={updatePolicyMutation.isPending}
              onChange={(event) => updatePolicyMutation.mutate(event.target.value as AccessPolicy)}
              className="h-10 w-full cursor-pointer rounded-[var(--radius-md)] border border-border bg-surface px-3 text-sm font-medium text-text focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50 sm:w-56"
            >
              <option value="token">{t('subscriptions.policyOptionToken')}</option>
              <option value="public">{t('subscriptions.policyOptionPublic')}</option>
              <option value="disabled">{t('subscriptions.policyOptionDisabled')}</option>
            </select>
          ) : (
            <strong
              data-testid="subscription-access-readonly"
              className="inline-flex items-center rounded-[var(--radius-md)] border border-border bg-surface-muted px-3 py-2 text-sm font-semibold text-text"
            >
              {t(readonlyPolicyLabelKey(accessPolicy))}
            </strong>
          )}
        </CardContent>
      </Card>

      <div
        data-testid="subscription-access-banner"
        className={`flex flex-col gap-1 rounded-[var(--radius-md)] border px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between ${
          hasAvailableLinks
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

      {!hasAvailableLinks ? (
        <Card data-testid="subscription-links-disabled" className="border-warning/40 bg-surface-muted/60">
          <CardHeader className="flex flex-row items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-warning" />
            <div className="min-w-0">
              <CardTitle className="text-base">{t('subscriptions.disabledNotice')}</CardTitle>
              <CardDescription className="mt-1">
                {!categoryEnabled
                  ? t('subscriptions.disabledRuleHint')
                  : accessPolicy === 'token' && !authQuery.data?.ruleTokenConfigured
                    ? t('subscriptions.missingTokenHint')
                    : t('subscriptions.bannerHint')}
              </CardDescription>
            </div>
          </CardHeader>
        </Card>
      ) : (
        <div className="flex flex-col gap-4">
          <Card data-testid="subscription-app-card">
            <CardContent className="p-5">
              <AppSelector appId={appId} onChange={selectApp} testId="subscription-app-selector" />
              <p
                data-testid="subscription-app-empty"
                className="mt-3 text-xs leading-relaxed text-text-muted"
                hidden={Boolean(app)}
              >
                {t('subscriptions.appPickHint')}
              </p>
            </CardContent>
          </Card>

          {app && appLink && canCopyAppLink ? (
            <Card data-testid="subscription-app-link" className="border-primary/40">
              <CardHeader className="flex flex-row items-center gap-3 pb-3">
                <AppIcon app={app} size="md" />
                <div className="min-w-0">
                  <CardTitle className="text-base" data-testid="subscription-app-link-title">
                    {app.name}
                  </CardTitle>
                  <CardDescription className="mt-0.5">{t('subscriptions.appLinkHint')}</CardDescription>
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <code
                  ref={(el) => {
                    if (el) urlRefs.current.set('app-link', el);
                    else urlRefs.current.delete('app-link');
                  }}
                  data-testid="subscription-app-link-url"
                  className="block break-all select-all rounded-[var(--radius-sm)] border border-border bg-surface-muted/70 px-2.5 py-1.5 font-mono text-[11px] text-text-muted"
                >
                  {appDisplayUrl}
                </code>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant={copiedId === 'app-link' ? 'secondary' : 'primary'}
                    data-testid="copy-subscription-link-app"
                    onClick={() => void handleCopy('app-link', appLink.recommendedUrl)}
                    className="flex-1 sm:flex-initial"
                  >
                    {copiedId === 'app-link' ? (
                      <Check className="motion-success-icon h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>{copiedId === 'app-link' ? t('common.copied') : t('subscriptions.copyAppLink')}</span>
                  </Button>
                  <QrCodeButton
                    url={appDisplayUrl}
                    title={app.name}
                    size="sm"
                    variant="outline"
                    testId="qr-subscription-link-app"
                    className="shrink-0"
                  />
                </div>

                <div
                  data-testid="subscription-app-howto"
                  className="rounded-[var(--radius-md)] bg-surface-muted/50 p-3.5"
                >
                  <h4 className="text-sm font-semibold text-text">
                    {t('subscriptions.appHowToTitle').replace('{app}', app.name)}
                  </h4>
                  <ol className="mt-2 flex list-decimal flex-col gap-1.5 pl-4 text-xs leading-relaxed text-text-muted">
                    {howToSteps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                </div>
              </CardContent>
            </Card>
          ) : null}

          {app && (!appLink || !canCopyAppLink) ? (
            <Card data-testid="subscription-app-unavailable" className="border-warning/40 bg-surface-muted/60">
              <CardContent className="flex items-start gap-2.5 p-4 text-xs leading-relaxed text-text-muted">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <span>{t('subscriptions.appLinkUnavailable').replace('{app}', app.name)}</span>
              </CardContent>
            </Card>
          ) : null}

          {app && appLink && canCopyAppLink ? (
            <details
              data-testid="subscription-own-config"
              className="rounded-[var(--radius-md)] border border-border bg-surface"
            >
              <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-text">
                {t('subscriptions.ownConfigTitle')}
              </summary>
              <div className="border-t border-border p-4">
                <SubscriptionExample
                  group={formatGroupForLink(appLink)}
                  name={selectedCategory.name}
                  policyName={summaryQuery.data?.data.settings.policyName}
                  testIdPrefix="subscription-own-example"
                />
              </div>
            </details>
          ) : null}

          <details
            data-testid="subscription-other-formats"
            className="rounded-[var(--radius-md)] border border-border bg-surface"
          >
            <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-text">
              {t('subscriptions.otherFormatsTitle')}
            </summary>
            <div className="border-t border-border p-4">
              <p className="text-xs leading-relaxed text-text-muted">{t('subscriptions.otherFormatsHint')}</p>
              <div className="mt-3 flex flex-col gap-3" data-testid="subscription-format-groups">
                {groups.map((group) => {
                  const expanded = expandedGroups.has(group.id);
                  return (
                    <section
                      key={group.id}
                      data-format-group={group.id}
                      data-testid={`subscription-group-${group.id}`}
                      className="overflow-hidden rounded-[var(--radius-lg)] border border-border bg-surface shadow-sm"
                    >
                      <button
                        type="button"
                        aria-expanded={expanded}
                        aria-controls={`subscription-format-${group.id}`}
                        data-testid={`subscription-group-toggle-${group.id}`}
                        onClick={() => toggleGroup(group.id)}
                        className="flex w-full cursor-pointer items-center justify-between gap-3 px-5 py-4 text-left transition-colors hover:bg-surface-muted/50 focus-visible:outline-2 focus-visible:outline-primary"
                      >
                        <span className="flex items-center gap-2.5">
                          <strong className="text-sm font-semibold text-text sm:text-base">{t(group.titleKey)}</strong>
                          <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-text-muted">
                            {group.formats.length}
                          </span>
                        </span>
                        <ChevronDown
                          className={`h-4 w-4 shrink-0 text-text-muted transition-transform duration-150 ${
                            expanded ? 'rotate-180 text-primary' : ''
                          }`}
                        />
                      </button>

                      {expanded ? (
                        <div
                          id={`subscription-format-${group.id}`}
                          data-testid={`subscription-group-content-${group.id}`}
                          className="border-t border-border bg-bg/40 p-4"
                        >
                          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                            {group.formats.map((format) => {
                              const rawUrl = format.link.recommendedUrl;
                              const displayUrl = rawUrl ? preferHttpsLink(rawUrl) : '';
                              const isCopied = copiedId === format.id;
                              const title = format.titleKey ? t(format.titleKey) : format.fallbackTitle;
                              const description = format.descriptionKey
                                ? t(format.descriptionKey)
                                : format.fallbackDescription;

                              return (
                                <article
                                  key={format.id}
                                  data-testid={`subscription-link-${format.id}`}
                                  className="flex flex-col justify-between gap-3 rounded-[var(--radius-md)] border border-border bg-surface p-4 shadow-sm"
                                >
                                  <div className="flex flex-col gap-2">
                                    <div className="flex items-center justify-between gap-2">
                                      <span
                                        className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-sm)] ${formatToneClass(format.tone)}`}
                                      >
                                        <FileText className="h-4 w-4" />
                                      </span>
                                      <code className="rounded-[var(--radius-sm)] bg-surface-muted px-2 py-0.5 font-mono text-xs text-text-muted">
                                        {format.suffix}
                                      </code>
                                    </div>

                                    <div>
                                      <h4 className="text-sm font-semibold text-text">{title}</h4>
                                      <p className="mt-0.5 text-xs leading-relaxed text-text-muted">{description}</p>
                                    </div>

                                    <span className="truncate font-mono text-[11px] text-text-muted">
                                      {format.link.fileName}
                                    </span>

                                    {displayUrl ? (
                                      <code
                                        ref={(el) => {
                                          if (el) urlRefs.current.set(format.id, el);
                                          else urlRefs.current.delete(format.id);
                                        }}
                                        data-testid={`subscription-link-url-${format.id}`}
                                        className="block break-all select-all rounded-[var(--radius-sm)] border border-border bg-surface-muted/70 px-2.5 py-1.5 font-mono text-[11px] text-text-muted"
                                      >
                                        {displayUrl}
                                      </code>
                                    ) : null}
                                  </div>

                                  <div className="flex items-center gap-2">
                                    <Button
                                      size="sm"
                                      variant={isCopied ? 'secondary' : 'primary'}
                                      disabled={!displayUrl}
                                      data-testid={`copy-subscription-link-${format.id}`}
                                      onClick={() => void handleCopy(format.id, rawUrl)}
                                      className="min-w-0 flex-1"
                                    >
                                      {isCopied ? (
                                        <Check className="motion-success-icon h-3.5 w-3.5" />
                                      ) : (
                                        <Copy className="h-3.5 w-3.5" />
                                      )}
                                      <span>{isCopied ? t('common.copied') : t('subscriptions.copyButton')}</span>
                                    </Button>
                                    <QrCodeButton
                                      url={displayUrl}
                                      title={title}
                                      size="sm"
                                      variant="outline"
                                      disabled={!displayUrl}
                                      testId={`qr-subscription-link-${format.id}`}
                                      className="shrink-0"
                                    />
                                  </div>
                                </article>
                              );
                            })}
                          </div>
                          <SubscriptionExample
                            group={group}
                            name={selectedCategory.name}
                            policyName={summaryQuery.data?.data.settings.policyName}
                          />
                        </div>
                      ) : null}
                    </section>
                  );
                })}
              </div>
            </div>
          </details>
        </div>
      )}
    </div>
  );
}
