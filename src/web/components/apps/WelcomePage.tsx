import { Link } from '@tanstack/react-router';
import {
  ArrowRight,
  Check,
  ExternalLink,
  Laptop,
  LayoutDashboard,
  Link2,
  Router,
  ShieldAlert,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import {
  APPS,
  appsByPlatform,
  getApp,
  importLinkForApp,
  type AppDefinition,
  type AppPlatform,
} from '../../../shared/apps';
import { CLIENT_IMPORTS } from '../../../shared/client-import';
import { SUPPORTED_LOCALES, useI18n, type MessageKey } from '../../i18n';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { AppIcon } from './AppIcon';
import { APP_PICKER_RECOMMENDATIONS, guessAppPickerPlatform, searchApps } from './AppPicker';

export const WELCOME_DEVICES = ['phone', 'computer', 'router'] as const;
export type WelcomeDevice = (typeof WELCOME_DEVICES)[number];

export type WelcomeEntryKind = 'subscriptions' | 'templates';

export type WelcomeEntryTarget =
  { to: '/subscriptions'; search: { app?: string } } | { to: '/templates/new'; search: { app?: string } };

const DEVICE_PLATFORMS: Record<WelcomeDevice, readonly AppPlatform[]> = {
  phone: ['ios', 'ipados', 'android', 'harmonyos'],
  computer: ['macos', 'windows', 'linux'],
  router: ['openwrt'],
};

const DEVICE_RECOMMENDATION_KEYS: Record<WelcomeDevice, readonly (keyof typeof APP_PICKER_RECOMMENDATIONS)[]> = {
  phone: ['iphone', 'android'],
  computer: ['mac', 'windows'],
  router: ['linux-router'],
};

const DEVICE_ICONS: Record<WelcomeDevice, typeof Smartphone> = {
  phone: Smartphone,
  computer: Laptop,
  router: Router,
};

/** Maps browser UA to one of the three welcome device groups without storing extra state. */
export function guessWelcomeDevice(userAgent: string, maxTouchPoints = 0): WelcomeDevice {
  const guessed = guessAppPickerPlatform(userAgent, maxTouchPoints);
  if (guessed === 'iphone' || guessed === 'android') return 'phone';
  return 'computer';
}

/** Platforms under a device group that currently have at least one visible (non-planned) app. */
export function welcomePlatformsForDevice(device: WelcomeDevice): AppPlatform[] {
  return DEVICE_PLATFORMS[device].filter((platform) => appsByPlatform(platform).length > 0);
}

/** Common/recommended app IDs for a device group, reused from AppPicker's recommendation table. */
export function welcomeRecommendedIds(device: WelcomeDevice): Set<string> {
  const ids = new Set<string>();
  for (const key of DEVICE_RECOMMENDATION_KEYS[device]) {
    for (const id of APP_PICKER_RECOMMENDATIONS[key]) {
      const app = getApp(id);
      if (app && app.status !== 'planned' && DEVICE_PLATFORMS[device].some((p) => app.platforms.includes(p))) {
        ids.add(id);
      }
    }
  }
  return ids;
}

/** Deduplicated visible apps for a device group (or specific sub-platform), filtered by search query. */
export function welcomeAppsForSelection(
  device: WelcomeDevice,
  platform: AppPlatform | 'all',
  query: string,
): AppDefinition[] {
  const targetPlatforms = platform === 'all' ? DEVICE_PLATFORMS[device] : [platform];
  const matched = APPS.filter(
    (app) => app.status !== 'planned' && targetPlatforms.some((item) => app.platforms.includes(item)),
  );
  return searchApps(matched, query);
}

/** Reuses client-import verification: returns true only when on-device verification is recorded. */
export function isAppImportVerified(app: AppDefinition): boolean {
  if (!app.importClientId) return false;
  if (!CLIENT_IMPORTS[app.importClientId]?.verified) return false;
  return importLinkForApp(app, 'https://example.com', app.name) !== null;
}

/** Quantumult X and Loon full-config outputs remain experimental per NEXT-ITERATION-DESIGN §2.2. */
export function isExperimentalFullConfigApp(app: AppDefinition): boolean {
  return app.templateClientId === 'quantumult-x' || app.templateClientId === 'loon';
}

/** Accepts only catalog-verified, non-planned app IDs; rejects arbitrary strings or URLs. */
export function sanitizeWelcomeAppId(rawAppId: string | null | undefined): string | undefined {
  if (!rawAppId) return undefined;
  const app = getApp(rawAppId);
  if (!app || app.status === 'planned') return undefined;
  return app.id;
}

/** Fixed in-app navigation target: never accepts or forwards arbitrary redirect URLs. */
export function buildWelcomeEntryTarget(kind: WelcomeEntryKind, appId?: string | null): WelcomeEntryTarget {
  const validAppId = sanitizeWelcomeAppId(appId);
  const search = validAppId ? { app: validAppId } : {};
  if (kind === 'templates') {
    const app = validAppId ? getApp(validAppId) : undefined;
    if (app && app.output !== 'both') {
      return { to: '/subscriptions', search };
    }
    return { to: '/templates/new', search };
  }
  return { to: '/subscriptions', search };
}

export function WelcomePage() {
  const { t, locale, setLocale } = useI18n();
  const titleId = useId();
  const searchId = useId();
  const detailId = useId();
  const detailRef = useRef<HTMLDivElement | null>(null);

  const [device, setDevice] = useState<WelcomeDevice>(() =>
    guessWelcomeDevice(
      typeof navigator === 'undefined' ? '' : navigator.userAgent,
      typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints,
    ),
  );
  const [platform, setPlatform] = useState<AppPlatform | 'all'>('all');
  const [query, setQuery] = useState('');
  const [selectedAppId, setSelectedAppId] = useState<string | null>(null);

  const subPlatforms = useMemo(() => welcomePlatformsForDevice(device), [device]);
  const recommendedIds = useMemo(() => welcomeRecommendedIds(device), [device]);
  const visibleApps = useMemo(() => welcomeAppsForSelection(device, platform, query), [device, platform, query]);

  const selectedApp = useMemo(() => {
    if (selectedAppId) {
      const found = visibleApps.find((item) => item.id === selectedAppId);
      if (found) return found;
    }
    const firstRecommended = visibleApps.find((item) => recommendedIds.has(item.id));
    return firstRecommended ?? visibleApps[0] ?? null;
  }, [recommendedIds, selectedAppId, visibleApps]);

  const cycleLocale = () => {
    const index = SUPPORTED_LOCALES.indexOf(locale);
    setLocale(SUPPORTED_LOCALES[(index + 1) % SUPPORTED_LOCALES.length]);
  };

  const handleDeviceChange = (nextDevice: WelcomeDevice) => {
    setDevice(nextDevice);
    setPlatform('all');
    setQuery('');
  };

  const jumpToDetail = () => detailRef.current?.focus();

  const subscriptionsTarget = buildWelcomeEntryTarget('subscriptions', selectedApp?.id);
  const templatesTarget = buildWelcomeEntryTarget('templates', selectedApp?.id);
  const importVerified = selectedApp ? isAppImportVerified(selectedApp) : false;
  const experimentalFullConfig = selectedApp ? isExperimentalFullConfigApp(selectedApp) : false;

  return (
    <div data-testid="welcome-page" className="flex min-h-screen w-full flex-col bg-bg text-text">
      <header className="border-b border-border bg-surface/80 backdrop-blur">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <span className="inline-flex items-center gap-2 text-sm font-semibold text-text">
            <Sparkles className="h-4 w-4 text-primary" />
            {t('app.name')}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={cycleLocale}
              data-testid="welcome-locale-toggle"
              aria-label={t('lang.label')}
              className="inline-flex h-8 cursor-pointer items-center rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 text-xs font-medium text-text hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-primary"
            >
              {t(`lang.${locale}`)}
            </button>
            <Button asChild variant="outline" size="sm">
              <Link to="/" data-testid="welcome-workbench-link">
                <LayoutDashboard className="h-3.5 w-3.5" />
                <span>{t('apps.welcome.enterWorkbench')}</span>
              </Link>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-5 px-4 py-6 sm:px-6">
        <section className="flex flex-col gap-1.5">
          <h1 id={titleId} className="text-xl font-semibold tracking-tight text-text sm:text-2xl">
            {t('apps.welcome.title')}
          </h1>
          <p className="text-sm text-text-muted">{t('apps.welcome.subtitle')}</p>
        </section>

        {/* Device category selector: Phone / Computer / Router */}
        <section aria-label={t('apps.welcome.deviceLabel')} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {WELCOME_DEVICES.map((item) => {
            const Icon = DEVICE_ICONS[item];
            const active = device === item;
            return (
              <button
                key={item}
                type="button"
                aria-pressed={active}
                data-testid={`welcome-device-${item}`}
                onClick={() => handleDeviceChange(item)}
                className={`motion-card flex cursor-pointer items-center gap-3 rounded-[var(--radius-lg)] border p-4 text-left focus-visible:outline-2 focus-visible:outline-primary ${
                  active
                    ? 'border-primary bg-primary/10 shadow-sm'
                    : 'border-border bg-surface hover:bg-surface-muted/60'
                }`}
              >
                <span
                  className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-md)] border ${
                    active
                      ? 'border-primary/40 bg-primary text-primary-foreground'
                      : 'border-border bg-surface-muted text-text'
                  }`}
                >
                  <Icon className="h-5 w-5" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-text">
                    {t(`apps.welcome.device.${item}` as MessageKey)}
                  </span>
                  <span className="block truncate text-xs text-text-muted">
                    {t(`apps.welcome.device.${item}Hint` as MessageKey)}
                  </span>
                </span>
              </button>
            );
          })}
        </section>

        {/* Platform filter + search */}
        <section className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div role="group" aria-label={t('apps.picker.platformLabel')} className="flex flex-wrap gap-2">
            {subPlatforms.length > 1 ? (
              <button
                type="button"
                aria-pressed={platform === 'all'}
                data-testid="welcome-platform-all"
                onClick={() => setPlatform('all')}
                className={`motion-btn inline-flex h-9 cursor-pointer items-center rounded-[var(--radius-sm)] border px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-primary ${
                  platform === 'all'
                    ? 'border-primary bg-primary/15 text-text'
                    : 'border-border bg-surface text-text-muted hover:bg-surface-muted'
                }`}
              >
                {t('apps.welcome.platformAll')}
              </button>
            ) : null}
            {subPlatforms.map((item) => {
              const active = platform === item || (subPlatforms.length === 1 && platform === 'all');
              return (
                <button
                  key={item}
                  type="button"
                  aria-pressed={active}
                  data-testid={`welcome-platform-${item}`}
                  onClick={() => setPlatform(item)}
                  className={`motion-btn inline-flex h-9 cursor-pointer items-center rounded-[var(--radius-sm)] border px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-primary ${
                    active
                      ? 'border-primary bg-primary/15 text-text'
                      : 'border-border bg-surface text-text-muted hover:bg-surface-muted'
                  }`}
                >
                  {t(`apps.platform.${item}` as MessageKey)}
                </button>
              );
            })}
          </div>

          <div className="w-full sm:w-64">
            <label htmlFor={searchId} className="sr-only">
              {t('apps.picker.searchLabel')}
            </label>
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('apps.picker.searchPlaceholder')}
              data-testid="welcome-app-search"
              className="h-9 w-full rounded-[var(--radius-sm)] border border-border bg-surface px-3 text-sm text-text placeholder:text-text-muted focus-visible:outline-2 focus-visible:outline-primary"
            />
          </div>
        </section>

        {/* Sticky narrow-screen quick-action bar so actions stay reachable without scrolling past the list */}
        {selectedApp ? (
          <div
            data-testid="welcome-mobile-selected-bar"
            className="sticky top-2 z-10 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-primary/35 bg-surface/95 px-3 py-2.5 shadow-sm backdrop-blur lg:hidden"
          >
            <div className="flex min-w-0 items-center gap-2">
              <AppIcon app={selectedApp} size="sm" />
              <div className="min-w-0">
                <span className="block truncate text-sm font-semibold text-text">{selectedApp.name}</span>
                <span className="block truncate text-[11px] text-text-muted">
                  {selectedApp.output === 'rules'
                    ? t('apps.welcome.rulesOnlyBadge')
                    : experimentalFullConfig
                      ? t('apps.welcome.experimentalFullConfigBadge')
                      : t('apps.welcome.bothBadge')}
                </span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button asChild size="sm" variant="primary">
                <Link to={subscriptionsTarget.to} search={subscriptionsTarget.search}>
                  <Link2 className="h-3.5 w-3.5" />
                  <span>{t('apps.welcome.getRuleLinks')}</span>
                </Link>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="welcome-jump-detail-btn"
                aria-controls={detailId}
                onClick={jumpToDetail}
              >
                <span>{t('apps.welcome.jumpToDetail')}</span>
              </Button>
            </div>
          </div>
        ) : null}

        <div className="flex flex-col gap-5 lg:grid lg:grid-cols-12 lg:items-start">
          {/* Apps grid */}
          <div className="lg:col-span-7">
            {visibleApps.length === 0 ? (
              <p
                role="status"
                data-testid="welcome-app-empty"
                className="rounded-[var(--radius-md)] border border-border bg-surface px-4 py-6 text-center text-sm text-text-muted"
              >
                {t('apps.welcome.emptySearch')}
              </p>
            ) : (
              <div
                data-testid="welcome-app-grid"
                aria-labelledby={titleId}
                className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
              >
                {visibleApps.map((app) => {
                  const selected = selectedApp?.id === app.id;
                  const isCommon = recommendedIds.has(app.id);
                  const isRulesOnly = app.output === 'rules';
                  const isExperimental = isExperimentalFullConfigApp(app);
                  const platformLine = app.platforms
                    .map((item) => t(`apps.platform.${item}` as MessageKey))
                    .join(' · ');
                  return (
                    <button
                      key={app.id}
                      type="button"
                      aria-pressed={selected}
                      data-testid={`welcome-app-card-${app.id}`}
                      onClick={() => setSelectedAppId(app.id)}
                      className={`motion-card flex cursor-pointer items-center gap-3 rounded-[var(--radius-md)] border p-3 text-left focus-visible:outline-2 focus-visible:outline-primary ${
                        selected ? 'border-primary bg-primary/10' : 'border-border bg-surface hover:bg-surface-muted/60'
                      }`}
                    >
                      <AppIcon app={app} size="md" />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-text">{app.name}</span>
                          {isCommon ? (
                            <Badge variant="primary" className="px-1.5 py-0 text-[10px]">
                              {t('apps.welcome.commonBadge')}
                            </Badge>
                          ) : null}
                          {isRulesOnly ? (
                            <Badge
                              variant="outline"
                              data-testid={`welcome-app-output-${app.id}`}
                              className="px-1.5 py-0 text-[10px]"
                            >
                              {t('apps.welcome.rulesOnlyBadge')}
                            </Badge>
                          ) : isExperimental ? (
                            <Badge
                              variant="warning"
                              data-testid={`welcome-app-experimental-${app.id}`}
                              className="px-1.5 py-0 text-[10px]"
                            >
                              {t('apps.welcome.experimentalFullConfigBadge')}
                            </Badge>
                          ) : null}
                        </div>
                        <p className="mt-0.5 truncate text-xs text-text-muted">{platformLine}</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Selected app actions & import guidance */}
          <div className="lg:sticky lg:top-4 lg:col-span-5">
            {selectedApp ? (
              <Card
                id={detailId}
                ref={detailRef}
                tabIndex={-1}
                data-testid="welcome-app-detail"
                className="focus-visible:outline-2 focus-visible:outline-primary"
              >
                <CardHeader className="gap-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <AppIcon app={selectedApp} size="lg" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <CardTitle data-testid="welcome-detail-name">{selectedApp.name}</CardTitle>
                          <Badge
                            variant={selectedApp.output === 'rules' ? 'outline' : 'default'}
                            data-testid="welcome-detail-output"
                          >
                            {selectedApp.output === 'rules'
                              ? t('apps.welcome.rulesOnlyBadge')
                              : t('apps.welcome.bothBadge')}
                          </Badge>
                          {experimentalFullConfig ? (
                            <Badge variant="warning" data-testid="welcome-detail-experimental">
                              {t('apps.welcome.experimentalFullConfigBadge')}
                            </Badge>
                          ) : null}
                        </div>
                        <CardDescription className="mt-1">
                          {selectedApp.platforms.map((item) => t(`apps.platform.${item}` as MessageKey)).join(' · ')}
                        </CardDescription>
                      </div>
                    </div>
                    {selectedApp.officialUrl ? (
                      <Button asChild variant="outline" size="sm" className="shrink-0">
                        <a
                          href={selectedApp.officialUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid="welcome-detail-official"
                        >
                          <span>{t('apps.welcome.officialSite')}</span>
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </Button>
                    ) : null}
                  </div>
                </CardHeader>

                <CardContent className="flex flex-col gap-4">
                  <div className="flex flex-col gap-2">
                    <h2 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                      {t('apps.welcome.actionsTitle')}
                    </h2>
                    <div className="flex flex-wrap gap-2.5">
                      <Button asChild variant="primary">
                        <Link
                          to={subscriptionsTarget.to}
                          search={subscriptionsTarget.search}
                          data-testid="welcome-action-rules"
                        >
                          <Link2 className="h-4 w-4" />
                          <span>{t('apps.welcome.getRuleLinks')}</span>
                        </Link>
                      </Button>

                      {selectedApp.output === 'both' ? (
                        <Button asChild variant="secondary">
                          <Link
                            to={templatesTarget.to}
                            search={templatesTarget.search}
                            data-testid="welcome-action-template"
                          >
                            <span>{t('apps.welcome.getFullConfig')}</span>
                            <ArrowRight className="h-4 w-4" />
                          </Link>
                        </Button>
                      ) : null}
                    </div>
                    {selectedApp.output === 'rules' ? (
                      <p data-testid="welcome-rules-only-note" className="text-xs text-text-muted">
                        {t('apps.welcome.rulesOnlyNote')}
                      </p>
                    ) : experimentalFullConfig ? (
                      <p data-testid="welcome-experimental-note" className="text-xs text-warning">
                        {t('apps.welcome.experimentalFullConfigNote')}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-col gap-3 border-t border-border pt-4">
                    <div className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border border-border bg-surface-muted/40 p-3">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-text">
                        {importVerified ? (
                          <Check className="h-3.5 w-3.5 text-success" />
                        ) : (
                          <ShieldAlert className="h-3.5 w-3.5 text-text-muted" />
                        )}
                        <span>{t('apps.welcome.importStatusTitle')}</span>
                      </div>
                      <p data-testid="welcome-import-status" className="text-xs leading-relaxed text-text-muted">
                        {importVerified ? t('apps.welcome.importVerified') : t('apps.welcome.importUnverified')}
                      </p>
                    </div>

                    <div className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border border-border bg-surface-muted/40 p-3">
                      <div className="text-xs font-semibold text-text">{t('apps.welcome.manualImportTitle')}</div>
                      <p data-testid="welcome-manual-howto" className="text-xs leading-relaxed text-text-muted">
                        {t(selectedApp.howToKey as MessageKey)}
                      </p>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ) : (
              <p className="text-sm text-text-muted">{t('apps.welcome.selectPrompt')}</p>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
