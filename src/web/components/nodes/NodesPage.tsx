import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  AlertTriangle,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  Server,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { MaskedNodeBinding } from '../../../application/publications';
import { formatByteSize, remainingDays, usagePercent, usedBytes } from '../../../domain/nodes/subscription-usage';
import type { PublicationWithLinks } from '../../../server/routes/publications';
import { useI18n } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import { isTelegramSession } from '../../lib/auth-guard';
import {
  deleteCustomNode,
  revealCustomNode,
  updateCustomNode,
  type CustomNodeSummary,
} from '../../lib/custom-nodes-api';
import {
  authMeQueryOptions,
  customNodesListQueryOptions,
  invalidateCustomNodes,
  publicationsListQueryOptions,
} from '../../lib/query';
import { useToast } from '../../lib/toast';
import type { NodesTab } from '../../routes/nodes';
import { SectionSubNav } from '../layout/SectionSubNav';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent } from '../ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { EmptyState } from '../ui/empty-state';
import { SkeletonSwap } from '../ui/skeleton';
import { Switch } from '../ui/switch';

const CustomNodeFormDialog = lazy(() =>
  import('./CustomNodeFormDialog').then((m) => ({ default: m.CustomNodeFormDialog })),
);
const DeleteConfirmDialog = lazy(() =>
  import('../rulesets/DeleteConfirmDialog').then((m) => ({ default: m.DeleteConfirmDialog })),
);

type AirportBindingRow = {
  key: string;
  publication: PublicationWithLinks;
  binding: MaskedNodeBinding;
  slotName: string;
};

export function NodesPage() {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const search = useSearch({ from: '/nodes' });
  const navigate = useNavigate({ from: '/nodes' });

  const activeTab: NodesTab = search.tab === 'custom' ? 'custom' : 'airports';

  const authQuery = useQuery(authMeQueryOptions());
  const inTelegram = isTelegramSession(authQuery.data);

  const publicationsQuery = useQuery(publicationsListQueryOptions({ limit: 200 }));
  const customNodesQuery = useQuery(customNodesListQueryOptions());

  // Plaintext URLs/URIs are strictly held in component-local state and scrubbed on unmount/tab switch.
  const [revealedAirports, setRevealedAirports] = useState<Record<string, string>>({});
  const [revealingAirportKey, setRevealingAirportKey] = useState<string | null>(null);
  const [airportRevealErrors, setAirportRevealErrors] = useState<Record<string, string>>({});

  const [revealedCustomUris, setRevealedCustomUris] = useState<Record<string, string>>({});
  const [revealingCustomId, setRevealingCustomId] = useState<string | null>(null);
  const [customRevealErrors, setCustomRevealErrors] = useState<Record<string, string>>({});

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<'create' | 'edit'>('create');
  const [editingNode, setEditingNode] = useState<CustomNodeSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CustomNodeSummary | null>(null);
  const [disableTarget, setDisableTarget] = useState<CustomNodeSummary | null>(null);

  const revealSeqRef = useRef(0);
  const isMountedRef = useRef(true);

  const clearAllRevealed = () => {
    revealSeqRef.current += 1;
    setRevealedAirports({});
    setRevealingAirportKey(null);
    setAirportRevealErrors({});
    setRevealedCustomUris({});
    setRevealingCustomId(null);
    setCustomRevealErrors({});
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      revealSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    clearAllRevealed();
  }, [activeTab]);

  const airportRows = useMemo<AirportBindingRow[]>(() => {
    const rows: AirportBindingRow[] = [];
    for (const pub of publicationsQuery.data?.publications ?? []) {
      const slotNameById = new Map(pub.slots.map((slot) => [slot.id, slot.name]));
      for (const binding of pub.bindings) {
        rows.push({
          key: `${pub.id}:${binding.slotId}`,
          publication: pub,
          binding,
          slotName: slotNameById.get(binding.slotId) ?? binding.slotId,
        });
      }
    }
    return rows;
  }, [publicationsQuery.data]);

  const customNodes = customNodesQuery.data?.nodes ?? [];

  const switchTab = (nextTab: NodesTab) => {
    if (nextTab === activeTab) return;
    void navigate({
      search: nextTab === 'airports' ? {} : { tab: nextTab },
      replace: true,
    });
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    switchTab(activeTab === 'airports' ? 'custom' : 'airports');
  };

  const handleRevealAirport = async (row: AirportBindingRow) => {
    if (inTelegram || row.binding.needsRebind || revealingAirportKey) return;
    const seq = ++revealSeqRef.current;
    setRevealingAirportKey(row.key);
    setAirportRevealErrors((prev) => {
      const next = { ...prev };
      delete next[row.key];
      return next;
    });
    try {
      const data = await readApiJson<{
        publicationId: string;
        slotId: string;
        subscriptionUrl: string;
      }>(
        await api.api.publications[':id'].slots[':slotId'].reveal.$post({
          param: { id: row.publication.id, slotId: row.binding.slotId },
        }),
      );
      if (!isMountedRef.current || seq !== revealSeqRef.current) return;
      if (data.publicationId !== row.publication.id || data.slotId !== row.binding.slotId) return;
      setRevealedAirports((prev) => ({ ...prev, [row.key]: data.subscriptionUrl }));
    } catch (error) {
      if (!isMountedRef.current || seq !== revealSeqRef.current) return;
      const message = formatApiError(error, locale);
      setAirportRevealErrors((prev) => ({ ...prev, [row.key]: message }));
      notify({ title: message, variant: 'danger' });
    } finally {
      if (isMountedRef.current && seq === revealSeqRef.current) {
        setRevealingAirportKey(null);
      }
    }
  };

  const handleHideAirport = (key: string) => {
    setRevealedAirports((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleRevealCustomNode = async (node: CustomNodeSummary) => {
    if (inTelegram || revealingCustomId) return;
    const seq = ++revealSeqRef.current;
    setRevealingCustomId(node.id);
    setCustomRevealErrors((prev) => {
      const next = { ...prev };
      delete next[node.id];
      return next;
    });
    try {
      const data = await revealCustomNode(node.id);
      if (!isMountedRef.current || seq !== revealSeqRef.current) return;
      if (data.id !== node.id) return;
      setRevealedCustomUris((prev) => ({ ...prev, [node.id]: data.uri }));
    } catch (error) {
      if (!isMountedRef.current || seq !== revealSeqRef.current) return;
      const message = formatApiError(error, locale);
      setCustomRevealErrors((prev) => ({ ...prev, [node.id]: message }));
      notify({ title: message, variant: 'danger' });
    } finally {
      if (isMountedRef.current && seq === revealSeqRef.current) {
        setRevealingCustomId(null);
      }
    }
  };

  const handleHideCustomNode = (nodeId: string) => {
    setRevealedCustomUris((prev) => {
      const next = { ...prev };
      delete next[nodeId];
      return next;
    });
  };

  const handleCopyText = async (value: string, successMessage: string) => {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(value);
      notify({ title: successMessage, variant: 'success' });
    } catch {
      notify({ title: t('publications.slotRevealCopyFailed'), variant: 'danger' });
    }
  };

  const toggleMutation = useMutation({
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean }) => updateCustomNode(id, { enabled }),
    onSuccess: async (_data, vars) => {
      setDisableTarget(null);
      handleHideCustomNode(vars.id);
      await invalidateCustomNodes(queryClient);
      notify({
        title: vars.enabled ? t('nodes.customEnabledToast') : t('nodes.customDisabledToast'),
        variant: 'success',
      });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => deleteCustomNode(id),
    onSuccess: async (_data, deletedId) => {
      setDeleteTarget(null);
      handleHideCustomNode(deletedId);
      await invalidateCustomNodes(queryClient);
      notify({ title: t('nodes.customDeletedToast'), variant: 'success' });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const handleRequestToggle = (node: CustomNodeSummary, nextEnabled: boolean) => {
    if (inTelegram || toggleMutation.isPending) return;
    if (!nextEnabled && node.referencedCount > 0) {
      setDisableTarget(node);
      return;
    }
    toggleMutation.mutate({ id: node.id, enabled: nextEnabled });
  };

  return (
    <div className="flex flex-col gap-5" data-testid="nodes-page">
      <SectionSubNav section="templates" />

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-lg)] border border-border bg-surface p-4 shadow-sm sm:p-5">
        <div className="flex flex-col gap-1">
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-text">
            <Server className="h-5 w-5 text-primary" />
            <span>{t('nodes.pageTitle')}</span>
          </h1>
          <p className="text-sm text-text-muted">{t('nodes.pageSubtitle')}</p>
        </div>

        {activeTab === 'custom' && !inTelegram ? (
          <Button
            size="md"
            data-testid="custom-nodes-add-btn"
            onClick={() => {
              setFormMode('create');
              setEditingNode(null);
              setFormOpen(true);
            }}
          >
            <Plus className="h-4 w-4" />
            <span>{t('nodes.customAddBtn')}</span>
          </Button>
        ) : null}
      </div>

      {inTelegram ? (
        <div
          role="status"
          data-testid="nodes-telegram-readonly"
          className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-warning bg-surface-muted px-3.5 py-2.5 text-xs text-text"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <span>{t('nodes.telegramReadOnly')}</span>
        </div>
      ) : null}

      {/* Two Tabs */}
      <div
        role="tablist"
        aria-label={t('nodes.pageTitle')}
        className="flex flex-wrap items-center gap-1.5 rounded-[var(--radius-md)] border border-border bg-surface p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'airports'}
          data-testid="nodes-tab-airports"
          onClick={() => switchTab('airports')}
          onKeyDown={handleTabKeyDown}
          className={`motion-press flex-1 cursor-pointer whitespace-nowrap rounded-[var(--radius-sm)] px-3 py-1.5 text-center text-xs font-medium transition-colors ${
            activeTab === 'airports'
              ? 'bg-primary text-primary-foreground shadow-sm'
              : 'text-text-muted hover:bg-surface-muted hover:text-text'
          }`}
        >
          {t('nodes.tabAirports')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'custom'}
          data-testid="nodes-tab-custom"
          onClick={() => switchTab('custom')}
          onKeyDown={handleTabKeyDown}
          className={`motion-press flex-1 cursor-pointer whitespace-nowrap rounded-[var(--radius-sm)] px-3 py-1.5 text-center text-xs font-medium transition-colors ${
            activeTab === 'custom'
              ? 'bg-primary text-primary-foreground shadow-sm'
              : 'text-text-muted hover:bg-surface-muted hover:text-text'
          }`}
        >
          {t('nodes.tabCustom')}
        </button>
      </div>

      {/* Tab 1: Airport Subscriptions */}
      {activeTab === 'airports' ? (
        <SkeletonSwap
          loading={publicationsQuery.isLoading}
          testId="nodes-airports-swap"
          skeleton={
            <div className="flex flex-col gap-3">
              <div className="h-28 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
              <div className="h-28 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
            </div>
          }
        >
          {publicationsQuery.isError ? (
            <Card>
              <CardContent className="flex items-center gap-2 py-8 text-sm text-danger">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{formatApiError(publicationsQuery.error, locale)}</span>
              </CardContent>
            </Card>
          ) : airportRows.length === 0 ? (
            <EmptyState
              data-testid="nodes-airports-empty"
              title={t('nodes.airportsEmptyTitle')}
              description={t('nodes.airportsEmptyDesc')}
              action={
                <Link
                  to="/templates"
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-[var(--radius-md)] bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary-hover"
                >
                  <span>{t('nodes.airportsGoTemplates')}</span>
                </Link>
              }
            />
          ) : (
            <div className="flex flex-col gap-3" data-testid="nodes-airports-list">
              {airportRows.map((row) => {
                const { publication, binding, slotName, key } = row;
                const revealedUrl = revealedAirports[key];
                const revealErr = airportRevealErrors[key];
                const isRevealing = revealingAirportKey === key;
                const percent = usagePercent(binding.usage);
                const used = formatByteSize(usedBytes(binding.usage));
                const total = formatByteSize(binding.usage?.totalBytes ?? null);
                const days = remainingDays(binding.usage?.expireAt ?? null, Date.now());

                return (
                  <Card key={key} data-testid={`airport-binding-card-${key}`}>
                    <CardContent className="flex flex-col gap-3 p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-text">{slotName}</span>
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {t('nodes.airportsSlotLabel')}: {binding.slotId}
                          </Badge>
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {t('nodes.airportsPublicationLabel')}: {publication.slug}
                          </Badge>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {binding.needsRebind ? (
                            <Badge variant="warning">{t('publications.slotNeedsRebind')}</Badge>
                          ) : binding.lastStatus === 'ok' ? (
                            <Badge variant="success">{t('nodes.airportsStatusOk')}</Badge>
                          ) : binding.lastStatus ? (
                            <Badge variant="danger">{t('nodes.airportsStatusError')}</Badge>
                          ) : (
                            <Badge variant="outline">{t('nodes.airportsStatusBound')}</Badge>
                          )}
                          <Badge variant="outline" data-testid={`airport-node-count-${key}`}>
                            {t('nodes.airportsNodeCount')}:{' '}
                            {typeof binding.lastNodeCount === 'number'
                              ? String(binding.lastNodeCount)
                              : t('nodes.unknownCount')}
                          </Badge>
                        </div>
                      </div>

                      <div className="flex flex-col gap-1 rounded-[var(--radius-sm)] border border-border bg-surface-muted/60 p-3">
                        <div className="flex items-center gap-1.5 text-[11px] font-medium text-text-muted">
                          {revealedUrl ? (
                            <Eye className="h-3.5 w-3.5 text-primary" />
                          ) : (
                            <Lock className="h-3.5 w-3.5 text-primary" />
                          )}
                          <span>
                            {revealedUrl ? t('publications.slotRevealedLabel') : t('publications.slotMaskedLabel')}
                          </span>
                        </div>
                        <code
                          data-testid={revealedUrl ? `airport-revealed-${key}` : `airport-masked-${key}`}
                          className="select-all break-all font-mono text-xs font-medium text-text"
                        >
                          {revealedUrl ?? binding.maskedUrl}
                        </code>
                        {percent !== null || days !== null ? (
                          <div className="mt-1 flex flex-wrap gap-3 text-[11px] text-text-muted">
                            {percent !== null ? (
                              <span>
                                {used && total
                                  ? t('dashboard.airportUsage')
                                      .replace('{used}', used)
                                      .replace('{total}', total)
                                      .replace('{percent}', String(percent))
                                  : t('dashboard.airportUsagePercent').replace('{percent}', String(percent))}
                              </span>
                            ) : null}
                            {days !== null ? (
                              <span>
                                {days <= 0
                                  ? t('dashboard.airportExpired').replace('{date}', binding.usage?.expireAt ?? '')
                                  : days <= 1
                                    ? t('dashboard.airportExpireSoon').replace('{date}', binding.usage?.expireAt ?? '')
                                    : t('dashboard.airportExpire')
                                        .replace('{date}', binding.usage?.expireAt ?? '')
                                        .replace('{days}', String(days))}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      {revealErr ? (
                        <div
                          role="alert"
                          data-testid={`airport-reveal-error-${key}`}
                          className="flex items-start gap-1.5 rounded-[var(--radius-sm)] border border-danger/40 bg-danger/10 p-2.5 text-xs text-danger"
                        >
                          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{revealErr}</span>
                        </div>
                      ) : null}

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          {!inTelegram && !binding.needsRebind ? (
                            revealedUrl ? (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  data-testid={`airport-copy-${key}`}
                                  onClick={() =>
                                    void handleCopyText(revealedUrl, t('publications.slotRevealedCopiedToast'))
                                  }
                                >
                                  <Copy className="h-3.5 w-3.5" />
                                  <span>{t('publications.slotCopyUrlBtn')}</span>
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  data-testid={`airport-hide-${key}`}
                                  onClick={() => handleHideAirport(key)}
                                >
                                  <EyeOff className="h-3.5 w-3.5" />
                                  <span>{t('publications.slotHideBtn')}</span>
                                </Button>
                              </>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={isRevealing}
                                data-testid={`airport-reveal-${key}`}
                                onClick={() => void handleRevealAirport(row)}
                              >
                                <Eye className="h-3.5 w-3.5" />
                                <span>
                                  {isRevealing ? t('publications.slotRevealing') : t('publications.slotRevealBtn')}
                                </span>
                              </Button>
                            )
                          ) : null}
                        </div>

                        <Link
                          to="/templates/$id"
                          params={{ id: publication.templateId }}
                          search={{ tab: 'nodes' }}
                          data-testid={`airport-open-template-${key}`}
                          className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-sm)] border border-border bg-surface px-3 text-xs font-medium text-text hover:bg-surface-muted"
                        >
                          <ExternalLink className="h-3.5 w-3.5 text-text-muted" />
                          <span>{t('nodes.airportsOpenTemplateNodes')}</span>
                        </Link>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </SkeletonSwap>
      ) : (
        /* Tab 2: Custom Nodes */
        <div className="flex flex-col gap-3">
          <div
            data-testid="custom-nodes-client-support-notice"
            className="flex items-start gap-2 rounded-[var(--radius-md)] border border-border bg-surface-muted/50 px-3.5 py-2.5 text-xs text-text-muted"
          >
            <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <div className="flex flex-col gap-1">
              <span>{t('nodes.customClientSupportNotice')}</span>
              <span>{t('nodes.customSecretHiddenHint')}</span>
            </div>
          </div>

          <SkeletonSwap
            loading={customNodesQuery.isLoading}
            testId="nodes-custom-swap"
            skeleton={
              <div className="flex flex-col gap-3">
                <div className="h-24 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
                <div className="h-24 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
              </div>
            }
          >
            {customNodesQuery.isError ? (
              <Card>
                <CardContent className="flex items-center gap-2 py-8 text-sm text-danger">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>{formatApiError(customNodesQuery.error, locale)}</span>
                </CardContent>
              </Card>
            ) : customNodes.length === 0 ? (
              <EmptyState
                data-testid="nodes-custom-empty"
                title={t('nodes.customEmptyTitle')}
                description={t('nodes.customEmptyDesc')}
                action={
                  !inTelegram ? (
                    <Button
                      size="md"
                      data-testid="custom-nodes-empty-add-btn"
                      onClick={() => {
                        setFormMode('create');
                        setEditingNode(null);
                        setFormOpen(true);
                      }}
                    >
                      <Plus className="h-4 w-4" />
                      <span>{t('nodes.customAddBtn')}</span>
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <div className="flex flex-col gap-3" data-testid="custom-nodes-list">
                {customNodes.map((node) => {
                  const revealedUri = revealedCustomUris[node.id];
                  const revealErr = customRevealErrors[node.id];
                  const isRevealing = revealingCustomId === node.id;

                  return (
                    <Card key={node.id} data-testid={`custom-node-card-${node.id}`}>
                      <CardContent className="flex flex-col gap-3 p-4">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span
                              className="truncate text-sm font-semibold text-text"
                              data-testid={`custom-node-name-${node.id}`}
                            >
                              {node.name}
                            </span>
                            <Badge variant="outline" className="font-mono text-[10px]">
                              {node.protocol.toUpperCase()}
                            </Badge>
                            <Badge variant={node.enabled ? 'success' : 'outline'}>
                              {node.enabled ? t('common.enabled') : t('common.disabled')}
                            </Badge>
                            <Badge
                              variant={node.referencedCount > 0 ? 'warning' : 'outline'}
                              data-testid={`custom-node-refs-${node.id}`}
                            >
                              {node.referencedCount > 0
                                ? t('nodes.customReferencedCount').replace('{count}', String(node.referencedCount))
                                : t('nodes.customUnreferenced')}
                            </Badge>
                          </div>

                          {!inTelegram ? (
                            <div className="flex items-center gap-2">
                              <Switch
                                checked={node.enabled}
                                disabled={toggleMutation.isPending}
                                aria-label={node.name}
                                data-testid={`custom-node-toggle-${node.id}`}
                                onCheckedChange={(checked) => handleRequestToggle(node, checked)}
                              />
                            </div>
                          ) : null}
                        </div>

                        {revealedUri ? (
                          <div className="flex flex-col gap-1 rounded-[var(--radius-sm)] border border-border bg-surface-muted/60 p-3">
                            <div className="flex items-center gap-1.5 text-[11px] font-medium text-text-muted">
                              <Eye className="h-3.5 w-3.5 text-primary" />
                              <span>{t('publications.slotRevealedLabel')}</span>
                            </div>
                            <code
                              data-testid={`custom-node-revealed-${node.id}`}
                              className="select-all break-all font-mono text-xs font-medium text-text"
                            >
                              {revealedUri}
                            </code>
                          </div>
                        ) : null}

                        {revealErr ? (
                          <div
                            role="alert"
                            data-testid={`custom-node-reveal-error-${node.id}`}
                            className="flex items-start gap-1.5 rounded-[var(--radius-sm)] border border-danger/40 bg-danger/10 p-2.5 text-xs text-danger"
                          >
                            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>{revealErr}</span>
                          </div>
                        ) : null}

                        {!inTelegram ? (
                          <div className="flex flex-wrap items-center gap-2">
                            {revealedUri ? (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  data-testid={`custom-node-copy-${node.id}`}
                                  onClick={() => void handleCopyText(revealedUri, t('nodes.customRevealedCopied'))}
                                >
                                  <Copy className="h-3.5 w-3.5" />
                                  <span>{t('common.copy')}</span>
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  data-testid={`custom-node-hide-${node.id}`}
                                  onClick={() => handleHideCustomNode(node.id)}
                                >
                                  <EyeOff className="h-3.5 w-3.5" />
                                  <span>{t('nodes.customHideBtn')}</span>
                                </Button>
                              </>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={isRevealing}
                                data-testid={`custom-node-reveal-${node.id}`}
                                onClick={() => void handleRevealCustomNode(node)}
                              >
                                <Eye className="h-3.5 w-3.5" />
                                <span>{isRevealing ? t('nodes.customRevealing') : t('nodes.customRevealBtn')}</span>
                              </Button>
                            )}

                            <Button
                              size="sm"
                              variant="outline"
                              data-testid={`custom-node-edit-${node.id}`}
                              onClick={() => {
                                handleHideCustomNode(node.id);
                                setFormMode('edit');
                                setEditingNode(node);
                                setFormOpen(true);
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              <span>{t('common.edit')}</span>
                            </Button>

                            <Button
                              size="sm"
                              variant="danger"
                              data-testid={`custom-node-delete-${node.id}`}
                              onClick={() => setDeleteTarget(node)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>{t('common.delete')}</span>
                            </Button>
                          </div>
                        ) : null}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </SkeletonSwap>
        </div>
      )}

      {/* Create / Edit Dialog */}
      {formOpen ? (
        <Suspense fallback={null}>
          <CustomNodeFormDialog
            open={formOpen}
            mode={formMode}
            node={editingNode}
            inTelegram={inTelegram}
            onOpenChange={(nextOpen) => {
              setFormOpen(nextOpen);
              if (!nextOpen) setEditingNode(null);
            }}
            onSaved={async () => {
              clearAllRevealed();
              await invalidateCustomNodes(queryClient);
            }}
          />
        </Suspense>
      ) : null}

      {/* Disable Referenced Node Confirmation */}
      {disableTarget ? (
        <Dialog
          open={Boolean(disableTarget)}
          onOpenChange={(open) => {
            if (!open) setDisableTarget(null);
          }}
        >
          <DialogContent data-testid="custom-node-disable-confirm-dialog">
            <DialogHeader>
              <DialogTitle>{t('nodes.customDisableConfirmTitle')}</DialogTitle>
              <DialogDescription>
                {t('nodes.customDisableConfirmDesc').replace('{count}', String(disableTarget.referencedCount))}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={toggleMutation.isPending}
                onClick={() => setDisableTarget(null)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                variant="danger"
                data-testid="custom-node-disable-confirm-submit"
                disabled={toggleMutation.isPending}
                onClick={() => toggleMutation.mutate({ id: disableTarget.id, enabled: false })}
              >
                {toggleMutation.isPending ? t('common.loading') : t('nodes.customDisableConfirmBtn')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}

      {/* Delete Confirmation */}
      {deleteTarget ? (
        <Suspense fallback={null}>
          <DeleteConfirmDialog
            open={Boolean(deleteTarget)}
            title={t('nodes.customDeleteConfirmTitle')}
            description={t('nodes.customDeleteConfirmDesc')}
            itemName={deleteTarget.name}
            warningContent={
              deleteTarget.referencedCount > 0 ? (
                <div
                  data-testid="custom-node-delete-referenced-warning"
                  className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-warning/40 bg-warning/10 p-2.5 text-xs text-text"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                  <span>
                    {t('nodes.customDeleteReferencedWarning').replace('{count}', String(deleteTarget.referencedCount))}
                  </span>
                </div>
              ) : undefined
            }
            submitting={deleteMutation.isPending}
            onOpenChange={(open) => {
              if (!open) setDeleteTarget(null);
            }}
            onConfirm={() => {
              if (deleteTarget) deleteMutation.mutate(deleteTarget.id);
            }}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
