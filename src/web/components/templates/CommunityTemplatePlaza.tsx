import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Eye,
  FileUp,
  Info,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import type { CommunityPreviewResult } from '../../../application/templates/community';
import type { CommunityCatalogEntry, CommunityCatalogSource } from '../../../builtin/community-catalog';
import type { TemplateGroupMode, TemplateRecord } from '../../../shared/schemas/template';
import { useI18n, type MessageKey } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import { isTelegramSession } from '../../lib/auth-guard';
import {
  buildCreateFromCommunityPayload,
  canPreviewCommunityEntry,
  COMMUNITY_MODE_OPTIONS,
  COMMUNITY_SOURCE_OPTIONS,
  DEFAULT_COMMUNITY_PLAZA_FILTER,
  getCommunityBrowseUrl,
  getCommunityEntrySummary,
  isCommunityEntryLinkOnly,
  selectCommunityEntry,
  toCommunityCatalogQueryFilter,
  type CommunityPlazaFilter,
  type CommunityPlazaSelection,
} from '../../lib/community-plaza';
import { authMeQueryOptions, communityTemplatesListQueryOptions, invalidateTemplates } from '../../lib/query';
import { useToast } from '../../lib/toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Input } from '../ui/input';
import { CommunityCatalogBrowser, type CommunityCatalogSection } from './CommunityCatalogBrowser';
import { CommunityVariantList } from './CommunityVariantList';
import { NativeTemplatePreviewDetails } from './NativeTemplatePreviewDetails';

const TemplateImportWizardDialog = lazy(() =>
  import('./TemplateImportWizardDialog').then((m) => ({ default: m.TemplateImportWizardDialog })),
);

function sourceLabelKey(source: CommunityCatalogSource): MessageKey {
  switch (source) {
    case 'acl4ssr':
      return 'communityPlaza.source.acl4ssr';
    case 'custom-openclash-rules':
      return 'communityPlaza.source.customOpenclashRules';
    case '666os-yyds':
      return 'communityPlaza.source.666osYyds';
    case 'mihomo-yamls':
      return 'communityPlaza.source.mihomoYamls';
    case 'native-community':
      return 'communityPlaza.source.communityNative';
  }
}

function modeLabelKey(mode: TemplateGroupMode): MessageKey {
  return mode === 'fallback' ? 'communityPlaza.mode.fallback' : 'communityPlaza.mode.select';
}

export type CommunityTemplatePlazaProps = {
  onSelect?: (selection: CommunityPlazaSelection) => void;
  appId?: string;
  section?: CommunityCatalogSection;
  onAppChange?: (appId: string | undefined) => void;
  onSectionChange?: (section: CommunityCatalogSection) => void;
};

export function CommunityTemplatePlaza({
  onSelect,
  appId,
  section,
  onAppChange,
  onSectionChange,
}: CommunityTemplatePlazaProps = {}) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const authQuery = useQuery(authMeQueryOptions());
  const inTelegram = isTelegramSession(authQuery.data);

  const [filter, setFilter] = useState<CommunityPlazaFilter>(DEFAULT_COMMUNITY_PLAZA_FILTER);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [previewById, setPreviewById] = useState<Record<string, CommunityPreviewResult>>({});
  const [activePreviewId, setActivePreviewId] = useState<string | null>(null);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [selection, setSelection] = useState<CommunityPlazaSelection | null>(null);
  const [templateName, setTemplateName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);

  const catalogQuery = useQuery(communityTemplatesListQueryOptions(toCommunityCatalogQueryFilter(filter)));

  const previewMutation = useMutation({
    mutationFn: async (entry: CommunityCatalogEntry) => {
      if (!canPreviewCommunityEntry(entry)) {
        throw new Error('Link-only catalog entries cannot be previewed');
      }
      return readApiJson<CommunityPreviewResult>(
        await api.api['community-templates'].preview.$post({
          json: { catalogId: entry.id },
        }),
      );
    },
    onSuccess: (result, entry) => {
      setPreviewById((prev) => ({ ...prev, [entry.id]: result }));
      setActivePreviewId(entry.id);
      setPreviewError(null);
      setPreviewingId(null);
    },
    onError: (error) => {
      setPreviewError(formatApiError(error, locale));
      setPreviewingId(null);
    },
  });

  const createMutation = useMutation({
    mutationFn: async (currentSelection: CommunityPlazaSelection) =>
      readApiJson<{ template: TemplateRecord }>(
        await api.api.templates['from-community'].$post({
          json: {
            ...buildCreateFromCommunityPayload(currentSelection),
            ...(templateName.trim() ? { name: templateName.trim() } : {}),
          },
        }),
      ),
    onSuccess: async (result) => {
      setCreateError(null);
      await invalidateTemplates(queryClient, result.template.id);
      notify({ title: t('communityPlaza.createdToast'), variant: 'success' });
      void navigate({ to: '/templates/$id', params: { id: result.template.id } });
    },
    onError: (error) => {
      setCreateError(formatApiError(error, locale));
    },
  });

  const handlePreviewClick = (entry: CommunityCatalogEntry) => {
    if (inTelegram || previewMutation.isPending || !canPreviewCommunityEntry(entry)) return;
    setPreviewError(null);
    setPreviewingId(entry.id);
    previewMutation.mutate(entry);
  };

  const handleSelectClick = (entry: CommunityCatalogEntry) => {
    const preview = previewById[entry.id];
    if (
      entry.source === 'native-community' &&
      (!preview || preview.report.items.some((item) => item.severity === 'block'))
    )
      return;
    const next = selectCommunityEntry(entry, preview);
    if (!next) return;
    setCreateError(null);
    if (onSelect && entry.source !== 'native-community') {
      onSelect(next);
      return;
    }
    setTemplateName(next.entry.name);
    setSelection(next);
  };

  const handleCreateFromSelection = () => {
    if (!selection || inTelegram || createMutation.isPending) return;
    setCreateError(null);
    createMutation.mutate(selection);
  };

  const entries = catalogQuery.data?.items ?? [];
  const activePreview = activePreviewId ? previewById[activePreviewId] : undefined;

  return (
    <div className="flex flex-col gap-5" data-testid="community-plaza">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-lg)] border border-border bg-surface p-4 shadow-sm sm:p-5">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <h1 className="text-xl font-semibold tracking-tight text-text">{t('communityPlaza.title')}</h1>
          </div>
          <p className="text-sm text-text-muted">{t('communityPlaza.subtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="plaza-open-import-btn"
            disabled={inTelegram}
            onClick={() => setImportDialogOpen(true)}
          >
            <FileUp className="h-4 w-4" />
            <span>{t('communityPlaza.importLocalBtn')}</span>
          </Button>
        </div>
      </div>

      {inTelegram ? (
        <div
          data-testid="plaza-telegram-readonly"
          className="flex items-center gap-2 rounded-[var(--radius-md)] border border-warning/40 bg-warning/10 px-4 py-2.5 text-xs text-text"
        >
          <ShieldAlert className="h-4 w-4 shrink-0 text-warning" />
          <span>{t('communityPlaza.telegramReadOnly')}</span>
        </div>
      ) : null}

      {selection ? (
        <Card data-testid="plaza-selected-summary" data-catalog-id={selection.catalogId}>
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="primary">{t('communityPlaza.selectedBadge')}</Badge>
                  <Badge variant="outline">{selection.entry.spdx}</Badge>
                  {selection.entry.groupMode ? (
                    <Badge variant="default">{t(modeLabelKey(selection.entry.groupMode))}</Badge>
                  ) : null}
                </div>
                <CardTitle className="mt-1">{selection.entry.name}</CardTitle>
                <CardDescription>
                  {t('communityPlaza.authorLabel')}: {selection.entry.author} ·{' '}
                  <a
                    href={getCommunityBrowseUrl(selection.entry)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
                  >
                    <span>{t('communityPlaza.sourceLinkLabel')}</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </CardDescription>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="plaza-selected-back-btn"
                disabled={createMutation.isPending}
                onClick={() => {
                  setSelection(null);
                  setCreateError(null);
                }}
              >
                <ArrowLeft className="h-4 w-4" />
                <span>{t('communityPlaza.backToPlazaBtn')}</span>
              </Button>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <p className="text-sm text-text-muted">{getCommunityEntrySummary(selection.entry, locale)}</p>

            {selection.preview ? (
              <div className="grid grid-cols-3 gap-2 rounded-[var(--radius-md)] border border-border bg-surface-muted p-3 text-center">
                <div>
                  <div className="text-base font-semibold text-text">{selection.preview.summary.groupCount}</div>
                  <div className="text-xs text-text-muted">{t('communityPlaza.previewGroups')}</div>
                </div>
                <div>
                  <div className="text-base font-semibold text-text">{selection.preview.summary.ruleSourceCount}</div>
                  <div className="text-xs text-text-muted">{t('communityPlaza.previewRuleSources')}</div>
                </div>
                <div>
                  <div className="text-base font-semibold text-text">{selection.preview.summary.poolCount}</div>
                  <div className="text-xs text-text-muted">{t('communityPlaza.previewPools')}</div>
                </div>
              </div>
            ) : null}

            <div className="flex items-start gap-2 rounded-[var(--radius-md)] border border-border bg-surface-muted px-3 py-2.5 text-xs text-text-muted">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <span>{t('communityPlaza.nextStepNotice')}</span>
            </div>
            {selection.preview?.report.native ? (
              <label className="flex flex-col gap-1 text-xs font-medium">
                {t('templates.fieldName')}
                <Input
                  value={templateName}
                  onChange={(event) => setTemplateName(event.target.value)}
                  maxLength={120}
                  data-testid="plaza-native-template-name"
                  disabled={createMutation.isPending || inTelegram}
                />
              </label>
            ) : null}

            {createError ? (
              <p role="alert" data-testid="plaza-create-error" className="text-xs text-danger">
                {createError}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                data-testid="plaza-create-from-community-btn"
                disabled={inTelegram || createMutation.isPending}
                onClick={handleCreateFromSelection}
              >
                <CheckCircle2 className="h-4 w-4" />
                <span>{createMutation.isPending ? t('common.loading') : t('communityPlaza.createAndTuneBtn')}</span>
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Filter Bar */}
          <Card>
            <CardContent className="flex flex-col gap-3 p-4">
              {/* Source filter */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs font-medium text-text-muted">{t('communityPlaza.filterSource')}</span>
                <Button
                  type="button"
                  size="sm"
                  data-testid="plaza-filter-source-all"
                  variant={filter.source === 'all' ? 'primary' : 'outline'}
                  onClick={() => setFilter((prev) => ({ ...prev, source: 'all' }))}
                >
                  {t('communityPlaza.filterAll')}
                </Button>
                {COMMUNITY_SOURCE_OPTIONS.map((source) => (
                  <Button
                    key={source}
                    type="button"
                    size="sm"
                    data-testid={`plaza-filter-source-${source}`}
                    variant={filter.source === source ? 'primary' : 'outline'}
                    onClick={() => setFilter((prev) => ({ ...prev, source }))}
                  >
                    {t(sourceLabelKey(source))}
                  </Button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs font-medium text-text-muted">{t('communityPlaza.filterMode')}</span>
                <Button
                  type="button"
                  size="sm"
                  data-testid="plaza-filter-mode-all"
                  variant={filter.mode === 'all' ? 'primary' : 'outline'}
                  onClick={() => setFilter((prev) => ({ ...prev, mode: 'all' }))}
                >
                  {t('communityPlaza.filterAll')}
                </Button>
                {COMMUNITY_MODE_OPTIONS.map((mode) => (
                  <Button
                    key={mode}
                    type="button"
                    size="sm"
                    data-testid={`plaza-filter-mode-${mode}`}
                    variant={filter.mode === mode ? 'primary' : 'outline'}
                    onClick={() => setFilter((prev) => ({ ...prev, mode }))}
                  >
                    {t(modeLabelKey(mode))}
                  </Button>
                ))}
              </div>
            </CardContent>
          </Card>

          {/* Preview Error */}
          {previewError ? (
            <div
              role="alert"
              data-testid="plaza-preview-error"
              className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-danger/40 bg-danger/10 px-4 py-2.5 text-xs text-danger"
            >
              <span>{previewError}</span>
              <button
                type="button"
                className="cursor-pointer rounded p-1 hover:bg-danger/10"
                onClick={() => setPreviewError(null)}
                aria-label={t('common.close')}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}

          {/* Structure Preview Panel */}
          {activePreview ? (
            <Card data-testid="plaza-preview-panel">
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="primary">{t('communityPlaza.previewBadge')}</Badge>
                      {activePreview.source.license ? (
                        <Badge variant="outline">{activePreview.source.license}</Badge>
                      ) : null}
                      <Badge variant="default">{activePreview.source.format}</Badge>
                    </div>
                    <CardTitle className="mt-1">{activePreview.source.sourceName}</CardTitle>
                    <CardDescription>
                      {activePreview.source.author
                        ? `${t('communityPlaza.authorLabel')}: ${activePreview.source.author} · `
                        : ''}
                      {activePreview.source.repoUrl ? (
                        <a
                          href={activePreview.source.repoUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
                        >
                          <span>{t('communityPlaza.sourceLinkLabel')}</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : null}
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-2">
                    {activePreview.catalogEntry ? (
                      <Button
                        type="button"
                        size="sm"
                        data-testid="plaza-preview-select-btn"
                        onClick={() => handleSelectClick(activePreview.catalogEntry!)}
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        <span>{t('communityPlaza.selectBtn')}</span>
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      data-testid="plaza-preview-close-btn"
                      aria-label={t('common.close')}
                      onClick={() => setActivePreviewId(null)}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-[var(--radius-md)] border border-border bg-surface-muted p-2.5 text-center">
                    <div className="text-lg font-semibold text-text" data-testid="plaza-preview-group-count">
                      {activePreview.summary.groupCount}
                    </div>
                    <div className="text-xs text-text-muted">{t('communityPlaza.previewGroups')}</div>
                  </div>
                  <div className="rounded-[var(--radius-md)] border border-border bg-surface-muted p-2.5 text-center">
                    <div className="text-lg font-semibold text-text" data-testid="plaza-preview-ruleset-count">
                      {activePreview.summary.ruleSourceCount}
                    </div>
                    <div className="text-xs text-text-muted">{t('communityPlaza.previewRuleSources')}</div>
                  </div>
                  <div className="rounded-[var(--radius-md)] border border-border bg-surface-muted p-2.5 text-center">
                    <div className="text-lg font-semibold text-text" data-testid="plaza-preview-pool-count">
                      {activePreview.summary.poolCount}
                    </div>
                    <div className="text-xs text-text-muted">{t('communityPlaza.previewPools')}</div>
                  </div>
                </div>

                {activePreview.summary.groups.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <div className="text-xs font-medium text-text">{t('communityPlaza.previewGroupsList')}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {activePreview.summary.groups.map((group) => (
                        <Badge key={group.id} variant="outline">
                          {group.name} ({group.type} · {group.matcherCount})
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : null}

                {activePreview.summary.pools.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <div className="text-xs font-medium text-text">{t('communityPlaza.previewPoolsList')}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {activePreview.summary.pools.map((pool) => (
                        <Badge key={pool.id} variant="default">
                          {pool.name}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : null}

                {activePreview.report.native ? (
                  <NativeTemplatePreviewDetails {...activePreview.report.native} items={activePreview.report.items} />
                ) : (
                  <div className="flex flex-col gap-1.5">
                    <div className="text-xs font-medium text-text">
                      {t('communityPlaza.previewWarnings')} ({activePreview.report.items.length})
                    </div>
                    {activePreview.report.items.length === 0 ? (
                      <p className="rounded-[var(--radius-md)] border border-border bg-surface-muted px-3 py-2 text-xs text-text-muted">
                        {t('communityPlaza.previewNoWarnings')}
                      </p>
                    ) : (
                      <ul className="flex max-h-48 flex-col gap-1.5 overflow-y-auto rounded-[var(--radius-md)] border border-border bg-bg p-2">
                        {activePreview.report.items.map((item, idx) => (
                          <li
                            key={`${item.code}-${idx}`}
                            className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-border/60 bg-surface px-2.5 py-2 text-xs"
                          >
                            {item.severity === 'warning' ? (
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                            ) : (
                              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge variant={item.severity === 'warning' ? 'warning' : 'outline'}>{item.code}</Badge>
                                <span className="font-mono text-[11px] text-text-muted">{item.source}</span>
                              </div>
                              <p className="mt-0.5 text-text">{item.message}</p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          ) : null}

          {/* Catalog List */}
          {catalogQuery.isLoading ? (
            <div className="grid gap-4 md:grid-cols-2" data-testid="plaza-loading" aria-hidden="true">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-44 animate-pulse rounded-[var(--radius-lg)] border border-border bg-surface-muted/60"
                />
              ))}
            </div>
          ) : catalogQuery.isError ? (
            <Card data-testid="plaza-error">
              <CardContent className="flex flex-col items-center gap-3 p-6 text-center">
                <AlertTriangle className="h-6 w-6 text-danger" />
                <p className="text-sm text-text">{formatApiError(catalogQuery.error, locale)}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="plaza-retry-btn"
                  onClick={() => void catalogQuery.refetch()}
                >
                  <RefreshCw className="h-4 w-4" />
                  <span>{t('communityPlaza.retryBtn')}</span>
                </Button>
              </CardContent>
            </Card>
          ) : (
            <CommunityCatalogBrowser
              entries={entries}
              appId={appId}
              section={section}
              onAppChange={(nextApp) => {
                setActivePreviewId(null);
                onAppChange?.(nextApp);
              }}
              onSectionChange={(nextSection) => {
                setActivePreviewId(null);
                onSectionChange?.(nextSection);
              }}
              renderEntry={(entry) => {
                const linkOnly = isCommunityEntryLinkOnly(entry);
                const isPreviewingThis = previewMutation.isPending && previewingId === entry.id;
                const variants =
                  entry.meta.assetKind === 'profile'
                    ? entries
                        .filter(
                          (other) =>
                            other.id !== entry.id &&
                            other.meta.assetKind === 'profile' &&
                            other.meta.familyId === entry.meta.familyId,
                        )
                        .map((other) => ({
                          id: other.id,
                          name: other.name,
                          target: other.meta.nativeTarget,
                          versionRange: other.meta.versionRange,
                          browseUrl: getCommunityBrowseUrl(other),
                          appId: other.meta.appIds?.[0],
                        }))
                    : [];
                return (
                  <Card
                    key={entry.id}
                    data-testid={`plaza-card-${entry.id}`}
                    className="flex h-full flex-col justify-between"
                  >
                    <CardHeader className="pb-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline">{entry.spdx}</Badge>
                          {entry.groupMode ? <Badge variant="default">{t(modeLabelKey(entry.groupMode))}</Badge> : null}
                          {linkOnly ? (
                            <Badge variant="warning">{t('communityPlaza.linkOnlyBadge')}</Badge>
                          ) : (
                            <Badge variant="outline">{entry.format}</Badge>
                          )}
                        </div>
                      </div>
                      <CardTitle className="mt-2 text-base">{entry.name}</CardTitle>
                      <CardDescription>
                        {t('communityPlaza.authorLabel')}: {entry.author} ·{' '}
                        <a
                          href={getCommunityBrowseUrl(entry)}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid={`plaza-source-link-${entry.id}`}
                          className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
                        >
                          <span>{t('communityPlaza.sourceLinkLabel')}</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </CardDescription>
                    </CardHeader>

                    <CardContent className="flex flex-col gap-3 pt-0">
                      <p className="text-sm text-text-muted">{getCommunityEntrySummary(entry, locale)}</p>
                      {entry.meta.ruleFormats?.length || entry.meta.versionRange ? (
                        <p className="text-xs text-text-muted">
                          {[entry.meta.versionRange, ...(entry.meta.ruleFormats ?? [])].filter(Boolean).join(' · ')}
                        </p>
                      ) : null}
                      <CommunityVariantList
                        variants={variants}
                        onSelectApp={(app) => {
                          setActivePreviewId(null);
                          void navigate({
                            to: '/templates/new',
                            search: (previous) => ({ ...previous, app, catalog: 'native' }),
                          });
                        }}
                      />
                      <p className="text-[11px] text-text-muted">{entry.attributionNote}</p>

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                        {linkOnly ? (
                          <Button type="button" size="sm" variant="outline" asChild>
                            <a
                              href={entry.browseUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              data-testid={`plaza-browse-only-${entry.id}`}
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                              <span>{t('communityPlaza.browseUpstreamBtn')}</span>
                            </a>
                          </Button>
                        ) : (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              data-testid={`plaza-preview-btn-${entry.id}`}
                              disabled={inTelegram || previewMutation.isPending}
                              onClick={() => handlePreviewClick(entry)}
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span>{isPreviewingThis ? t('common.loading') : t('communityPlaza.previewBtn')}</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              data-testid={`plaza-select-btn-${entry.id}`}
                              disabled={
                                inTelegram ||
                                !entry.meta.canCreate ||
                                (entry.source === 'native-community' &&
                                  (!previewById[entry.id] ||
                                    previewById[entry.id].report.items.some((item) => item.severity === 'block')))
                              }
                              onClick={() => handleSelectClick(entry)}
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>
                                {t(
                                  entry.source === 'native-community'
                                    ? 'nativePreview.useRoutingStructure'
                                    : 'communityPlaza.selectBtn',
                                )}
                              </span>
                            </Button>
                          </>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                );
              }}
            />
          )}
        </>
      )}

      {importDialogOpen ? (
        <Suspense fallback={null}>
          <TemplateImportWizardDialog
            open={importDialogOpen}
            readOnly={inTelegram}
            onOpenChange={setImportDialogOpen}
            onImported={async (template) => {
              await invalidateTemplates(queryClient, template.id);
              notify({ title: t('templates.importedToast'), variant: 'success' });
              void navigate({ to: '/templates/$id', params: { id: template.id } });
            }}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
