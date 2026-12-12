import { Link } from '@tanstack/react-router';
import { AlertTriangle, ArrowRight, ChevronDown, ChevronRight, Link2, RefreshCw, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { CommunityCatalogEntry } from '../../../builtin/community-catalog';
import { getApp, type AppDefinition, type AppId } from '../../../shared/apps';
import { useI18n, type MessageKey } from '../../i18n';
import { AppIcon } from '../apps/AppIcon';
import { AppPicker } from '../apps/AppPicker';
import { Button } from '../ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { EmptyState } from '../ui/empty-state';

export type CommunityCatalogSection = 'native' | 'geo' | 'remote' | 'converter';

export type CommunityCatalogBrowserProps = {
  entries: readonly CommunityCatalogEntry[];
  appId?: string;
  section?: CommunityCatalogSection;
  onAppChange: (appId: string | undefined) => void;
  onSectionChange: (section: CommunityCatalogSection) => void;
  renderEntry: (entry: CommunityCatalogEntry) => ReactNode;
  loading?: boolean;
};

const SECTIONS: readonly CommunityCatalogSection[] = ['native', 'geo', 'remote', 'converter'];

type GeositeCapability = 'supported' | 'partial' | 'rule-set' | 'unsupported';

function resolveNativeTarget(app: AppDefinition): string | null {
  if (app.templateClientId) return app.templateClientId;
  if (app.id === 'egern' || app.id === 'surfboard') return app.id;
  return null;
}

function getGeositeCapability(app: AppDefinition): GeositeCapability {
  if (app.family === 'mihomo') return 'supported';
  if (app.family === 'clash-compatible') return 'partial';
  if (app.family === 'singbox') return 'rule-set';
  return 'unsupported';
}

function matchesApp(entry: CommunityCatalogEntry, app: AppDefinition | undefined): boolean {
  if (!app) return true;
  const { appIds, nativeTarget } = entry.meta;
  if (appIds && appIds.length > 0) return appIds.includes(app.id as AppId);
  if (nativeTarget) return nativeTarget === resolveNativeTarget(app);
  return true;
}

function isOtherAppDedicated(entry: CommunityCatalogEntry, app: AppDefinition): boolean {
  const { appIds } = entry.meta;
  return Boolean(appIds && appIds.length > 0 && !appIds.includes(app.id as AppId));
}

export function CommunityCatalogBrowser({
  entries,
  appId,
  section = 'native',
  onAppChange,
  onSectionChange,
  renderEntry,
  loading = false,
}: CommunityCatalogBrowserProps) {
  const { t } = useI18n();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [geoMode, setGeoMode] = useState<'geo' | 'mixed'>('geo');
  const [remoteIncludeMixed, setRemoteIncludeMixed] = useState(false);

  const rawApp = appId ? getApp(appId) : undefined;
  const selectedApp = rawApp && rawApp.status !== 'planned' ? rawApp : undefined;
  const isRulesOnly = selectedApp?.output === 'rules';
  const nativeTarget = selectedApp ? resolveNativeTarget(selectedApp) : null;
  const geositeCapability = selectedApp ? getGeositeCapability(selectedApp) : 'supported';

  const dedicatedEntries: CommunityCatalogEntry[] = [];
  const universalEntries: CommunityCatalogEntry[] = [];
  const nativeConverterEntries: CommunityCatalogEntry[] = [];

  if (selectedApp && section === 'native') {
    for (const entry of entries) {
      const { meta } = entry;
      if (isOtherAppDedicated(entry, selectedApp)) continue;
      if (meta.appIds?.includes(selectedApp.id as AppId) && meta.assetKind === 'profile') {
        dedicatedEntries.push(entry);
      } else if (
        (!meta.appIds || meta.appIds.length === 0) &&
        nativeTarget &&
        meta.nativeTarget === nativeTarget &&
        meta.assetKind === 'profile'
      ) {
        universalEntries.push(entry);
      } else if (!isRulesOnly && (meta.assetKind === 'converter' || meta.canCreate)) {
        nativeConverterEntries.push(entry);
      }
    }
  }

  const geoEntries =
    section === 'geo'
      ? entries.filter(
          (entry) =>
            entry.meta.assetKind === 'profile' && entry.meta.sourceClass === geoMode && matchesApp(entry, selectedApp),
        )
      : [];

  const remoteEntries =
    section === 'remote'
      ? entries.filter(
          (entry) =>
            entry.meta.assetKind === 'profile' &&
            (entry.meta.sourceClass === 'remote' || (remoteIncludeMixed && entry.meta.sourceClass === 'mixed')) &&
            matchesApp(entry, selectedApp),
        )
      : [];

  const converterEntries =
    section === 'converter' && !isRulesOnly
      ? entries.filter(
          (entry) =>
            (entry.meta.assetKind === 'converter' || entry.meta.canCreate) &&
            (!selectedApp || !isOtherAppDedicated(entry, selectedApp)),
        )
      : [];

  const renderGrid = (items: readonly CommunityCatalogEntry[], testId: string) => (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid={testId}>
      {items.map((entry) => (
        <div key={entry.id} className="min-w-0">
          {renderEntry(entry)}
        </div>
      ))}
    </div>
  );

  const renderRulesOnlyCard = (app: AppDefinition) => (
    <Card data-testid="catalog-browser-rules-only-card">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <AppIcon app={app} size="md" />
            <div className="min-w-0">
              <CardTitle className="truncate text-base">{app.name}</CardTitle>
              <p className="truncate text-xs text-text-muted">
                {app.platforms.map((p) => t(`apps.platform.${p}` as MessageKey)).join(' · ')}
              </p>
            </div>
          </div>
          <Button asChild size="sm" variant="primary" data-testid="catalog-browser-rules-entry-btn">
            <Link to="/subscriptions" search={{ app: app.id }}>
              <Link2 className="h-3.5 w-3.5" />
              <span>{t('catalogBrowser.goSubscriptionsBtn' as MessageKey)}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 pt-0 text-xs text-text-muted">
        <p>{t('catalogBrowser.rulesOnlyDesc' as MessageKey)}</p>
        <p className="leading-relaxed">{t(app.howToKey as MessageKey)}</p>
      </CardContent>
    </Card>
  );

  return (
    <div className="flex w-full min-w-0 flex-col gap-4" data-testid="community-catalog-browser">
      <nav
        aria-label={t('catalogBrowser.sectionsAria' as MessageKey)}
        data-testid="catalog-browser-sections"
        className="grid grid-cols-2 gap-1.5 rounded-[var(--radius-md)] border border-border bg-surface p-1.5 sm:grid-cols-4"
      >
        {SECTIONS.map((item) => {
          const active = section === item;
          return (
            <button
              key={item}
              type="button"
              aria-pressed={active}
              data-testid={`catalog-browser-tab-${item}`}
              onClick={() => onSectionChange(item)}
              className={`inline-flex min-h-9 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] px-2.5 py-1.5 text-center text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary ${
                active
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-text-muted hover:bg-surface-muted hover:text-text'
              }`}
            >
              <span className="truncate">{t(`catalogBrowser.section.${item}` as MessageKey)}</span>
            </button>
          );
        })}
      </nav>

      <Card data-testid="catalog-browser-app-panel">
        <CardContent className="flex flex-col gap-3 p-3.5 sm:p-4">
          {selectedApp ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2"
              data-testid="catalog-browser-selected-app"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <AppIcon app={selectedApp} size="sm" />
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-text">{selectedApp.name}</div>
                  <p className="truncate text-xs text-text-muted">
                    {selectedApp.platforms.map((p) => t(`apps.platform.${p}` as MessageKey)).join(' · ')}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="catalog-browser-toggle-picker-btn"
                  aria-expanded={pickerOpen}
                  onClick={() => setPickerOpen((prev) => !prev)}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>
                    {t((pickerOpen ? 'catalogBrowser.collapsePickerBtn' : 'catalogBrowser.changeAppBtn') as MessageKey)}
                  </span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="catalog-browser-clear-app-btn"
                  onClick={() => {
                    setPickerOpen(false);
                    onAppChange(undefined);
                  }}
                >
                  <X className="h-3.5 w-3.5" />
                  <span>{t('catalogBrowser.clearAppBtn' as MessageKey)}</span>
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-sm font-medium text-text">{t('catalogBrowser.noAppPrompt' as MessageKey)}</p>
          )}

          {!selectedApp || pickerOpen ? (
            <div className="min-w-0 border-t border-border/70 pt-3" data-testid="catalog-browser-picker-wrap">
              <AppPicker
                mode="single"
                value={selectedApp ? [selectedApp.id] : []}
                onChange={(next) => {
                  const nextId = next[0];
                  onAppChange(nextId || undefined);
                  if (nextId) setPickerOpen(false);
                }}
              />
            </div>
          ) : null}
        </CardContent>
      </Card>

      {selectedApp && isRulesOnly ? renderRulesOnlyCard(selectedApp) : null}

      {loading ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="catalog-browser-loading" aria-hidden="true">
          {[0, 1].map((idx) => (
            <div key={idx} className="h-36 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted/60" />
          ))}
        </div>
      ) : null}

      {!loading && section === 'native' ? (
        !selectedApp ? (
          <EmptyState
            data-testid="catalog-browser-native-no-app"
            title={t('catalogBrowser.nativeNoAppTitle' as MessageKey)}
            description={t('catalogBrowser.nativeNoAppDesc' as MessageKey)}
          />
        ) : (
          <div className="flex flex-col gap-4" data-testid="catalog-browser-native-view">
            {dedicatedEntries.length > 0 ? (
              <section className="flex flex-col gap-2" data-testid="catalog-browser-native-dedicated">
                <h2 className="text-sm font-semibold text-text">
                  {t('catalogBrowser.nativeDedicatedTitle' as MessageKey)}
                </h2>
                {renderGrid(dedicatedEntries, 'catalog-browser-native-dedicated-grid')}
              </section>
            ) : null}

            {universalEntries.length > 0 ? (
              <section className="flex flex-col gap-2" data-testid="catalog-browser-native-universal">
                <h2 className="text-sm font-semibold text-text">
                  {t('catalogBrowser.nativeUniversalTitle' as MessageKey)}
                </h2>
                <p
                  data-testid="catalog-browser-version-check-hint"
                  className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-text"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                  <span>{t('catalogBrowser.versionCheckHint' as MessageKey)}</span>
                </p>
                {renderGrid(universalEntries, 'catalog-browser-native-universal-grid')}
              </section>
            ) : null}

            {!isRulesOnly && nativeConverterEntries.length > 0 ? (
              <details
                className="group rounded-[var(--radius-lg)] border border-border bg-surface p-3.5"
                data-testid="catalog-browser-native-converter-collapse"
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-text focus-visible:outline-2 focus-visible:outline-primary">
                  <span className="truncate">{t('catalogBrowser.nativeConverterCollapseTitle' as MessageKey)}</span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-text-muted group-open:hidden" />
                  <ChevronDown className="hidden h-4 w-4 shrink-0 text-text-muted group-open:block" />
                </summary>
                <div className="mt-3 border-t border-border/70 pt-3">
                  {renderGrid(nativeConverterEntries, 'catalog-browser-native-converter-grid')}
                </div>
              </details>
            ) : null}

            {!isRulesOnly &&
            dedicatedEntries.length === 0 &&
            universalEntries.length === 0 &&
            nativeConverterEntries.length === 0 ? (
              <EmptyState
                data-testid="catalog-browser-native-empty"
                title={t('catalogBrowser.nativeEmptyTitle' as MessageKey)}
              />
            ) : null}
          </div>
        )
      ) : null}

      {!loading && section === 'geo' ? (
        <div className="flex flex-col gap-3" data-testid="catalog-browser-geo-view">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={geoMode === 'geo' ? 'primary' : 'outline'}
              aria-pressed={geoMode === 'geo'}
              data-testid="catalog-browser-geo-only-btn"
              onClick={() => setGeoMode('geo')}
            >
              {t('catalogBrowser.geoOnlyBtn' as MessageKey)}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={geoMode === 'mixed' ? 'primary' : 'outline'}
              aria-pressed={geoMode === 'mixed'}
              data-testid="catalog-browser-geo-mixed-btn"
              onClick={() => setGeoMode('mixed')}
            >
              {t('catalogBrowser.geoMixedOnlyBtn' as MessageKey)}
            </Button>
          </div>

          {selectedApp && geositeCapability !== 'supported' ? (
            <div
              data-testid="catalog-browser-geosite-unsupported"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs text-text"
            >
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <span>
                  {t(
                    (geositeCapability === 'partial'
                      ? 'catalogBrowser.geositePartialNotice'
                      : geositeCapability === 'rule-set'
                        ? 'catalogBrowser.geositeSingboxRuleSetNotice'
                        : 'catalogBrowser.geositeUnsupportedNotice') as MessageKey,
                  )}
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="catalog-browser-goto-remote-btn"
                onClick={() => onSectionChange('remote')}
              >
                <span>{t('catalogBrowser.viewRemoteBtn' as MessageKey)}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          ) : null}

          {geoEntries.length === 0 ? (
            <EmptyState
              data-testid="catalog-browser-geo-empty"
              title={t('catalogBrowser.geoEmptyTitle' as MessageKey)}
            />
          ) : (
            renderGrid(geoEntries, 'catalog-browser-geo-grid')
          )}
        </div>
      ) : null}

      {!loading && section === 'remote' ? (
        <div className="flex flex-col gap-3" data-testid="catalog-browser-remote-view">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-text">
            <input
              type="checkbox"
              data-testid="catalog-browser-remote-mixed-checkbox"
              checked={remoteIncludeMixed}
              onChange={(e) => setRemoteIncludeMixed(e.target.checked)}
              className="h-4 w-4 rounded border-border accent-primary"
            />
            <span>{t('catalogBrowser.remoteIncludeMixedLabel' as MessageKey)}</span>
          </label>

          {remoteEntries.length === 0 ? (
            <EmptyState
              data-testid="catalog-browser-remote-empty"
              title={t('catalogBrowser.remoteEmptyTitle' as MessageKey)}
            />
          ) : (
            renderGrid(remoteEntries, 'catalog-browser-remote-grid')
          )}
        </div>
      ) : null}

      {!loading && section === 'converter' ? (
        <div className="flex flex-col gap-3" data-testid="catalog-browser-converter-view">
          {isRulesOnly ? null : converterEntries.length === 0 ? (
            <EmptyState
              data-testid="catalog-browser-converter-empty"
              title={t('catalogBrowser.converterEmptyTitle' as MessageKey)}
            />
          ) : (
            renderGrid(converterEntries, 'catalog-browser-converter-grid')
          )}
        </div>
      ) : null}
    </div>
  );
}
