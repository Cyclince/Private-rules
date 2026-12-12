import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  GitCompareArrows,
  Info,
  RefreshCw,
  ShieldAlert,
  Wrench,
  X,
} from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import type { ListCardsResult } from '../../../application/cards';
import type { CompiledConfigResult, CompatibilitySeverity } from '../../../domain/templates/compilers/types';
import { buildTemplateCardMap } from '../../../domain/templates/model';
import { SUPPORTED_TEMPLATE_CLIENTS, TEMPLATE_CLIENTS, type TemplateClientId } from '../../../shared/clients';
import type { ErrorCode } from '../../../shared/errors';
import type { AppCard } from '../../../shared/schemas/card';
import type { TemplateBody, TemplateRecord } from '../../../shared/schemas/template';
import { useI18n, type MessageKey } from '../../i18n';
import { api, readApiJson } from '../../lib/api';
import {
  MAX_PREVIEW_CONCURRENCY,
  extractErrorCode,
  runConcurrentPreviewBatch,
  type ClientConsistencySummary,
  type ClientPreviewOutcome,
  type RemoteSourcePlanTag,
  type TemplateSnapshotVersion,
} from '../../lib/template-consistency';
import { AppIcon } from '../apps/AppIcon';
import { appForTemplateClient } from '../publish/publish-helpers';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { RuleConversionsTable } from './RuleConversionsTable';

type TemplateConsistencyPanelProps = {
  templateId: string;
  updatedAt: string;
  body?: TemplateBody | null;
  readOnly: boolean;
  hasUnsavedChanges?: boolean;
  onNavigateToEdit?: () => void;
};

type CapturedSavedSnapshot = {
  templateId: string;
  updatedAt: string;
  body: TemplateBody;
  cardMap: ReadonlyMap<string, AppCard>;
};

type RowState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'success'; summary: ClientConsistencySummary }
  | { kind: 'error'; errorCode: ErrorCode };

function createInitialRows(): Record<TemplateClientId, RowState> {
  return {
    mihomo: { kind: 'idle' },
    stash: { kind: 'idle' },
    surge: { kind: 'idle' },
    'sing-box': { kind: 'idle' },
    loon: { kind: 'idle' },
    'quantumult-x': { kind: 'idle' },
    shadowrocket: { kind: 'idle' },
  };
}

function formatUpdatedAt(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(locale === 'en' ? 'en-US' : locale === 'zh-TW' ? 'zh-TW' : 'zh-CN', {
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

function severityVariant(severity: CompatibilitySeverity): 'danger' | 'warning' | 'outline' {
  if (severity === 'error') return 'danger';
  if (severity === 'warning') return 'warning';
  return 'outline';
}

function planTagVariant(tag: RemoteSourcePlanTag): 'success' | 'primary' | 'warning' | 'danger' {
  if (tag === 'native') return 'success';
  if (tag === 'sibling') return 'primary';
  if (tag === 'hosted') return 'warning';
  return 'danger';
}

function formatMessage(template: string, params: Record<string, string | number>): string {
  let out = template;
  for (const [key, value] of Object.entries(params)) {
    out = out.replaceAll(`{${key}}`, String(value));
  }
  return out;
}

export function TemplateConsistencyPanel({
  templateId,
  updatedAt,
  readOnly,
  hasUnsavedChanges = false,
  onNavigateToEdit,
}: TemplateConsistencyPanelProps) {
  const { t, tError, locale } = useI18n();

  const [rows, setRows] = useState<Record<TemplateClientId, RowState>>(createInitialRows);
  const [hasStarted, setHasStarted] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [batchErrorCode, setBatchErrorCode] = useState<ErrorCode | null>(null);
  const [expandedClients, setExpandedClients] = useState<ReadonlySet<TemplateClientId>>(() => new Set());
  const [comparedVersion, setComparedVersion] = useState<TemplateSnapshotVersion | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const capturedSnapshotRef = useRef<CapturedSavedSnapshot | null>(null);
  const activeBatchVersionRef = useRef<TemplateSnapshotVersion | null>(null);
  const batchGenerationRef = useRef<number>(0);
  const currentTemplateIdRef = useRef<string>(templateId);
  currentTemplateIdRef.current = templateId;

  useEffect(() => {
    batchGenerationRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    capturedSnapshotRef.current = null;
    activeBatchVersionRef.current = null;
    setRows(createInitialRows());
    setHasStarted(false);
    setIsRunning(false);
    setBatchErrorCode(null);
    setExpandedClients(new Set());
    setComparedVersion(null);
  }, [templateId, updatedAt]);

  useEffect(() => {
    return () => {
      batchGenerationRef.current += 1;
      abortControllerRef.current?.abort();
    };
  }, []);

  const applyOutcome = (outcome: ClientPreviewOutcome) => {
    setRows((prev) => ({
      ...prev,
      [outcome.client]:
        outcome.status === 'success'
          ? { kind: 'success', summary: outcome.summary }
          : { kind: 'error', errorCode: outcome.errorCode },
    }));
  };

  const fetchSnapshotPreview = async (
    snapshot: CapturedSavedSnapshot,
    client: TemplateClientId,
    signal: AbortSignal,
  ): Promise<CompiledConfigResult> => {
    const res = await api.api.templates[':id'].preview.$post(
      {
        param: { id: snapshot.templateId },
        query: { client },
        json: {
          body: snapshot.body,
          overlay: [],
        },
      },
      { init: { signal } },
    );
    const data = await readApiJson<{ preview: CompiledConfigResult }>(res);
    return data.preview;
  };

  const handleCompareAll = async () => {
    const generation = ++batchGenerationRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    capturedSnapshotRef.current = null;
    activeBatchVersionRef.current = null;

    setHasStarted(true);
    setIsRunning(true);
    setBatchErrorCode(null);
    setExpandedClients(new Set());
    setRows(() => {
      const next = createInitialRows();
      for (const client of SUPPORTED_TEMPLATE_CLIENTS) {
        next[client] = { kind: 'loading' };
      }
      return next;
    });

    try {
      const [detailRes, cardsRes] = await Promise.all([
        api.api.templates[':id'].$get({ param: { id: templateId } }, { init: { signal: controller.signal } }),
        api.api.cards.$get({ query: { limit: '200' } }, { init: { signal: controller.signal } }),
      ]);
      const [detail, cardsData] = await Promise.all([
        readApiJson<{ template: TemplateRecord; resolvedBody: TemplateBody }>(detailRes),
        readApiJson<ListCardsResult>(cardsRes),
      ]);

      if (
        controller.signal.aborted ||
        batchGenerationRef.current !== generation ||
        currentTemplateIdRef.current !== detail.template.id
      ) {
        return;
      }

      const savedUpdatedAt = detail.template.updatedAt?.trim();
      if (!savedUpdatedAt) {
        setBatchErrorCode('INTERNAL');
        setRows(createInitialRows());
        setHasStarted(false);
        return;
      }

      const cardMap = buildTemplateCardMap(detail.resolvedBody, cardsData.cards);
      const snapshot: CapturedSavedSnapshot = {
        templateId: detail.template.id,
        updatedAt: savedUpdatedAt,
        body: detail.resolvedBody,
        cardMap,
      };
      const snapshotVersion: TemplateSnapshotVersion = {
        templateId: snapshot.templateId,
        updatedAt: snapshot.updatedAt,
      };

      capturedSnapshotRef.current = snapshot;
      activeBatchVersionRef.current = snapshotVersion;
      setComparedVersion(snapshotVersion);

      await runConcurrentPreviewBatch({
        clients: SUPPORTED_TEMPLATE_CLIENTS,
        version: snapshotVersion,
        getCurrentVersion: () => (batchGenerationRef.current === generation ? activeBatchVersionRef.current : null),
        fetcher: (client, signal) => fetchSnapshotPreview(snapshot, client, signal),
        body: snapshot.body,
        cards: snapshot.cardMap,
        concurrency: MAX_PREVIEW_CONCURRENCY,
        signal: controller.signal,
        onClientResult: (outcome) => {
          if (batchGenerationRef.current !== generation) return;
          applyOutcome(outcome);
        },
      });
    } catch (err) {
      if (controller.signal.aborted || batchGenerationRef.current !== generation) {
        return;
      }
      setBatchErrorCode(extractErrorCode(err));
      setRows(createInitialRows());
      setHasStarted(false);
    } finally {
      if (batchGenerationRef.current === generation && abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setIsRunning(false);
      }
    }
  };

  const handleCancel = () => {
    batchGenerationRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    activeBatchVersionRef.current = null;
    setIsRunning(false);
    setRows((prev) => {
      const next = { ...prev };
      for (const client of SUPPORTED_TEMPLATE_CLIENTS) {
        if (next[client].kind === 'loading') {
          next[client] = { kind: 'idle' };
        }
      }
      return next;
    });
  };

  const handleRetryClient = async (client: TemplateClientId) => {
    if (isRunning) return;
    const snapshot = capturedSnapshotRef.current;
    if (!snapshot || snapshot.templateId !== currentTemplateIdRef.current) {
      await handleCompareAll();
      return;
    }

    const generation = ++batchGenerationRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const snapshotVersion: TemplateSnapshotVersion = {
      templateId: snapshot.templateId,
      updatedAt: snapshot.updatedAt,
    };
    activeBatchVersionRef.current = snapshotVersion;
    setIsRunning(true);
    setRows((prev) => ({ ...prev, [client]: { kind: 'loading' } }));

    try {
      await runConcurrentPreviewBatch({
        clients: [client],
        version: snapshotVersion,
        getCurrentVersion: () => (batchGenerationRef.current === generation ? activeBatchVersionRef.current : null),
        fetcher: (targetClient, signal) => fetchSnapshotPreview(snapshot, targetClient, signal),
        body: snapshot.body,
        cards: snapshot.cardMap,
        concurrency: 1,
        signal: controller.signal,
        onClientResult: (outcome) => {
          if (batchGenerationRef.current !== generation) return;
          applyOutcome(outcome);
        },
      });
    } finally {
      if (batchGenerationRef.current === generation && abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setIsRunning(false);
      }
    }
  };

  const toggleExpand = (client: TemplateClientId) => {
    setExpandedClients((prev) => {
      const next = new Set(prev);
      if (next.has(client)) next.delete(client);
      else next.add(client);
      return next;
    });
  };

  const versionDisplay = formatUpdatedAt((comparedVersion ?? { updatedAt }).updatedAt, locale);

  return (
    <Card data-testid="template-consistency-panel">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <CardTitle className="flex items-center gap-2 text-base">
            <GitCompareArrows className="h-4 w-4 text-primary" />
            <span>{t('consistency.title')}</span>
          </CardTitle>
          <CardDescription>{t('consistency.desc')}</CardDescription>
          <p className="text-[11px] text-text-muted" data-testid="consistency-version-summary">
            {formatMessage(t('consistency.savedVersionLabel'), { updatedAt: versionDisplay })}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {isRunning ? (
            <Button size="sm" variant="outline" data-testid="consistency-cancel-btn" onClick={handleCancel}>
              <X className="h-3.5 w-3.5" />
              <span>{t('consistency.cancelBtn')}</span>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="primary"
            disabled={isRunning}
            data-testid="consistency-compare-btn"
            onClick={() => void handleCompareAll()}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRunning ? 'animate-spin' : ''}`} />
            <span>{hasStarted ? t('consistency.recompareBtn') : t('consistency.compareBtn')}</span>
          </Button>
        </div>
      </CardHeader>

      <CardContent className="flex flex-col gap-3">
        {hasUnsavedChanges ? (
          <div
            role="status"
            data-testid="consistency-dirty-notice"
            className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-text"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <span>{t('consistency.dirtyNotice')}</span>
          </div>
        ) : null}

        {batchErrorCode ? (
          <div
            role="alert"
            data-testid="consistency-batch-error"
            className="rounded-[var(--radius-md)] border border-danger/50 bg-danger/10 px-3 py-2 text-xs text-danger"
          >
            {tError(batchErrorCode)}
          </div>
        ) : null}

        {isRunning ? (
          <p className="text-xs text-text-muted" data-testid="consistency-loading-hint">
            {t('consistency.comparingLabel')}
          </p>
        ) : null}

        {!hasStarted ? (
          <div
            data-testid="consistency-empty-state"
            className="rounded-[var(--radius-md)] border border-dashed border-border px-4 py-6 text-center text-xs text-text-muted"
          >
            {t('consistency.emptyHint')}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-[var(--radius-md)] border border-border">
            <table className="w-full border-collapse text-left text-xs" data-testid="consistency-table">
              <thead className="border-b border-border bg-surface-muted/60 text-[11px] font-semibold text-text-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5">
                    {t('consistency.colClient')}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {t('consistency.colNodeAccess')}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {t('consistency.colStatus')}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {t('consistency.colStats')}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {t('consistency.colDiagnostics')}
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right">
                    {t('consistency.colActions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border bg-surface">
                {SUPPORTED_TEMPLATE_CLIENTS.map((client) => {
                  const meta = TEMPLATE_CLIENTS[client];
                  const app = appForTemplateClient(client);
                  const row = rows[client];
                  const isExpanded = expandedClients.has(client);

                  return (
                    <Fragment key={client}>
                      <tr data-testid={`consistency-row-${client}`} className="align-top hover:bg-surface-muted/20">
                        <td className="px-3 py-2.5 font-medium text-text">
                          <div className="flex items-center gap-2">
                            <AppIcon app={app ?? { id: client, name: meta.label }} size="sm" />
                            <span>{meta.label}</span>
                          </div>
                        </td>

                        <td className="px-3 py-2.5">
                          <Badge variant="outline" className="whitespace-nowrap text-[11px]">
                            {t(`consistency.nodeAccess.${meta.nodeAccess}` as MessageKey)}
                          </Badge>
                        </td>

                        <td className="px-3 py-2.5">
                          {row.kind === 'idle' ? (
                            <Badge variant="outline">{t('consistency.status.idle')}</Badge>
                          ) : row.kind === 'loading' ? (
                            <Badge variant="outline">{t('consistency.status.loading')}</Badge>
                          ) : row.kind === 'error' ? (
                            <Badge variant="danger">{t('consistency.status.failed')}</Badge>
                          ) : (
                            <Badge
                              variant={
                                row.summary.compileStatus === 'error'
                                  ? 'danger'
                                  : row.summary.compileStatus === 'warning'
                                    ? 'warning'
                                    : 'success'
                              }
                            >
                              {t(`consistency.status.${row.summary.compileStatus}` as MessageKey)}
                            </Badge>
                          )}
                        </td>

                        <td className="px-3 py-2.5">
                          {row.kind === 'success' ? (
                            <div className="flex flex-col gap-1">
                              <span className="text-text">
                                {formatMessage(t('consistency.statsSummary'), {
                                  rules: row.summary.stats.rules,
                                  providers: row.summary.stats.ruleProviders,
                                  groups: row.summary.stats.proxyGroups,
                                })}
                              </span>
                              <div className="flex flex-wrap items-center gap-1">
                                {row.summary.stats.skippedRules > 0 ? (
                                  <Badge variant="warning" className="text-[10px]">
                                    {formatMessage(t('consistency.statsSkipped'), {
                                      skipped: row.summary.stats.skippedRules,
                                    })}
                                  </Badge>
                                ) : null}
                                {row.summary.upstreamTotalUnverified ? (
                                  <Badge
                                    variant="outline"
                                    data-testid={`consistency-unverified-${client}`}
                                    className="text-[10px]"
                                  >
                                    {t('consistency.upstreamUnverifiedBadge')}
                                  </Badge>
                                ) : null}
                              </div>
                            </div>
                          ) : (
                            <span className="text-text-muted">—</span>
                          )}
                        </td>

                        <td className="px-3 py-2.5">
                          {row.kind === 'error' ? (
                            <span className="text-danger" data-testid={`consistency-error-${client}`}>
                              {tError(row.errorCode)}
                            </span>
                          ) : row.kind === 'success' ? (
                            <div className="flex flex-col gap-1">
                              <span className="text-text-muted">
                                {formatMessage(t('consistency.diagSummaryCounts'), {
                                  errors: row.summary.diagnostics.errors.length,
                                  warnings: row.summary.diagnostics.warnings.length,
                                  infos: row.summary.diagnostics.infos.length,
                                })}
                              </span>
                              {row.summary.hasUnknownMrsWarning ? (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Badge variant="warning" className="text-[10px]">
                                    .mrs
                                  </Badge>
                                  {!readOnly && onNavigateToEdit ? (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      data-testid={`consistency-replace-source-${client}`}
                                      className="h-6 px-2 text-[11px]"
                                      onClick={onNavigateToEdit}
                                    >
                                      <Wrench className="h-3 w-3" />
                                      <span>{t('consistency.replaceSourceBtn')}</span>
                                    </Button>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          ) : (
                            <span className="text-text-muted">—</span>
                          )}
                        </td>

                        <td className="px-3 py-2.5 text-right">
                          {row.kind === 'error' ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={isRunning}
                              data-testid={`consistency-retry-${client}`}
                              onClick={() => void handleRetryClient(client)}
                            >
                              <RefreshCw className="h-3 w-3" />
                              <span>{t('consistency.retryBtn')}</span>
                            </Button>
                          ) : row.kind === 'success' ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-expanded={isExpanded}
                              data-testid={`consistency-expand-${client}`}
                              onClick={() => toggleExpand(client)}
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                              <span>{isExpanded ? t('consistency.collapseBtn') : t('consistency.expandBtn')}</span>
                            </Button>
                          ) : null}
                        </td>
                      </tr>

                      {row.kind === 'success' && isExpanded ? (
                        <tr data-testid={`consistency-diff-${client}`} className="bg-surface-muted/30">
                          <td colSpan={6} className="px-4 py-3">
                            <div className="flex flex-col gap-3">
                              {row.summary.upstreamTotalUnverified ? (
                                <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-border bg-surface px-3 py-2 text-[11px] text-text-muted">
                                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                                  <span>{t('consistency.upstreamUnverifiedNote')}</span>
                                </div>
                              ) : null}

                              {row.summary.hasUnknownMrsWarning ? (
                                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-warning/50 bg-warning/10 px-3 py-2 text-[11px] text-text">
                                  <div className="flex items-start gap-2">
                                    <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                                    <span>{t('consistency.unknownMrsWarning')}</span>
                                  </div>
                                  {!readOnly && onNavigateToEdit ? (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      data-testid={`consistency-diff-replace-${client}`}
                                      onClick={onNavigateToEdit}
                                    >
                                      <Wrench className="h-3 w-3" />
                                      <span>{t('consistency.replaceSourceBtn')}</span>
                                    </Button>
                                  ) : null}
                                </div>
                              ) : null}

                              <div className="rounded-[var(--radius-sm)] border border-border bg-surface p-2.5">
                                <div className="mb-1.5 text-[11px] font-semibold text-text">
                                  {t('consistency.capabilityTitle')}
                                </div>
                                <div className="flex flex-wrap gap-1.5 text-[11px]">
                                  <Badge variant="outline">
                                    {formatMessage(t('consistency.capGeosite'), {
                                      value: t(
                                        `consistency.capSupport.${row.summary.capability.geosite}` as MessageKey,
                                      ),
                                    })}
                                  </Badge>
                                  <Badge variant="outline">
                                    {formatMessage(t('consistency.capGeoip'), {
                                      value: t(`consistency.capSupport.${row.summary.capability.geoip}` as MessageKey),
                                    })}
                                  </Badge>
                                  <Badge variant="outline">
                                    {formatMessage(t('consistency.capLogical'), {
                                      value: t(
                                        row.summary.capability.logicalRules
                                          ? 'consistency.capBool.yes'
                                          : 'consistency.capBool.no',
                                      ),
                                    })}
                                  </Badge>
                                  <Badge variant="outline">
                                    {formatMessage(t('consistency.capRemoteFormats'), {
                                      value: row.summary.capability.supportedRemoteFormats.join(', ') || '—',
                                    })}
                                  </Badge>
                                </div>
                              </div>

                              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                <div className="rounded-[var(--radius-sm)] border border-border bg-surface p-2.5">
                                  <div className="mb-1.5 text-[11px] font-semibold text-text">
                                    {t('consistency.nodeIssuesTitle')} ({row.summary.diagnostics.nodeIssues.length})
                                  </div>
                                  {row.summary.diagnostics.nodeIssues.length === 0 ? (
                                    <p className="text-[11px] text-text-muted">{t('consistency.nodeIssuesNone')}</p>
                                  ) : (
                                    <ul className="flex flex-col gap-1.5">
                                      {row.summary.diagnostics.nodeIssues.map((item, idx) => (
                                        <li
                                          key={`${item.code}-${idx}`}
                                          className="flex items-start gap-1.5 text-[11px]"
                                        >
                                          <Badge
                                            variant={severityVariant(item.severity)}
                                            className="shrink-0 font-mono text-[10px]"
                                          >
                                            {item.code}
                                          </Badge>
                                          <span className="text-text-muted">{item.message}</span>
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                                </div>

                                <div className="rounded-[var(--radius-sm)] border border-border bg-surface p-2.5">
                                  <div className="mb-1.5 text-[11px] font-semibold text-text">
                                    {t('consistency.ruleIssuesTitle')} ({row.summary.diagnostics.ruleIssues.length})
                                  </div>
                                  {row.summary.diagnostics.ruleIssues.length === 0 ? (
                                    <p className="text-[11px] text-text-muted">{t('consistency.ruleIssuesNone')}</p>
                                  ) : (
                                    <ul className="flex flex-col gap-1.5">
                                      {row.summary.diagnostics.ruleIssues.map((item, idx) => (
                                        <li
                                          key={`${item.code}-${idx}`}
                                          className="flex items-start gap-1.5 text-[11px]"
                                        >
                                          <Badge
                                            variant={severityVariant(item.severity)}
                                            className="shrink-0 font-mono text-[10px]"
                                          >
                                            {item.code}
                                          </Badge>
                                          <span className="text-text-muted">{item.message}</span>
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                                </div>
                              </div>

                              <div className="rounded-[var(--radius-sm)] border border-border bg-surface p-2.5">
                                <div className="mb-1.5 text-[11px] font-semibold text-text">
                                  {t('ruleConversions.cardTitle')}
                                </div>
                                <RuleConversionsTable
                                  entries={row.summary.ruleConversions}
                                  testIdPrefix={`consistency-conversions-${client}`}
                                />
                              </div>

                              <div className="rounded-[var(--radius-sm)] border border-border bg-surface p-2.5">
                                <div className="mb-1.5 text-[11px] font-semibold text-text">
                                  {t('consistency.plannedSourcesTitle')}
                                </div>
                                {row.summary.plannedRemoteSources.length === 0 ? (
                                  <p className="text-[11px] text-text-muted">{t('consistency.plannedSourcesEmpty')}</p>
                                ) : (
                                  <ul className="flex flex-col gap-2">
                                    {row.summary.plannedRemoteSources.map((source, idx) => (
                                      <li
                                        key={`${source.cardId}-${idx}`}
                                        className="flex flex-col gap-1 rounded-[var(--radius-sm)] border border-border/60 bg-surface-muted/30 p-2 text-[11px]"
                                      >
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                          <span className="font-medium text-text">{source.cardName}</span>
                                          <Badge variant={planTagVariant(source.planTag)} className="text-[10px]">
                                            {t(`consistency.planTag.${source.planTag}` as MessageKey)}
                                          </Badge>
                                        </div>
                                        <code className="break-all font-mono text-[10px] text-text-muted">
                                          {source.originalUrl}
                                        </code>
                                        {source.targetUrl && source.targetUrl !== source.originalUrl ? (
                                          <div className="text-[10px] text-text-muted">
                                            <span>{t('consistency.plannedTargetLabel')}</span>
                                            <code className="break-all font-mono">{source.targetUrl}</code>
                                          </div>
                                        ) : null}
                                        {source.fallbackCandidateCount > 0 ? (
                                          <span className="text-[10px] text-text-muted">
                                            {formatMessage(t('consistency.plannedFallbackCandidates'), {
                                              count: source.fallbackCandidateCount,
                                            })}
                                          </span>
                                        ) : null}
                                        {source.note ? (
                                          <p className="text-[10px] text-text-muted">{source.note}</p>
                                        ) : null}
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
