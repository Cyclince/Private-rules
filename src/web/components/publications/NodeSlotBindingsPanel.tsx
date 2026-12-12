import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  RefreshCw,
  Server,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MaskedNodeBinding, PublicationCustomNodeBinding } from '../../../application/publications';
import type { ProbeSubscriptionUrlResult } from '../../../application/publications/nodes';
import type { PublicationWithLinks } from '../../../server/routes/publications';
import type { NodeSlot } from '../../../shared/schemas/template';
import { formatByteSize, remainingDays, usagePercent, usedBytes } from '../../../domain/nodes/subscription-usage';
import { useI18n } from '../../i18n';
import { ApiClientError, api, formatApiError, readApiJson } from '../../lib/api';
import { deleteSlotCustomNodes, putSlotCustomNodes, type NodeSlotSourceKind } from '../../lib/custom-nodes-api';
import { customNodesListQueryOptions, invalidateCustomNodes } from '../../lib/query';
import { authMeQueryOptions } from '../../lib/query-core';
import { useToast } from '../../lib/toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

type NodeSlotBindingsPanelProps = {
  publication: PublicationWithLinks;
  readOnly: boolean;
  hideHeader?: boolean;
  onChanged: () => Promise<void>;
};

function NodeSlotCard({
  publication,
  slot,
  airportBinding,
  customBinding,
  readOnly,
  onChanged,
}: {
  publication: PublicationWithLinks;
  slot: NodeSlot;
  airportBinding?: MaskedNodeBinding;
  customBinding?: PublicationCustomNodeBinding;
  readOnly: boolean;
  onChanged: () => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const authMeQuery = useQuery(authMeQueryOptions());
  const binding = airportBinding;
  const initialSourceKind: NodeSlotSourceKind = customBinding && !airportBinding ? 'custom' : 'airport';
  const boundCustomNodeIds = useMemo(() => customBinding?.nodeIds ?? [], [customBinding?.nodeIds]);

  const [replacing, setReplacing] = useState(false);
  const [sourceKind, setSourceKind] = useState<NodeSlotSourceKind>(initialSourceKind);
  const [selectedCustomNodeIds, setSelectedCustomNodeIds] = useState<string[]>(boundCustomNodeIds);
  const [customError, setCustomError] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [uaInput, setUaInput] = useState(airportBinding?.userAgent ?? '');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [verifyBeforeSave, setVerifyBeforeSave] = useState(false);
  const [probeSummary, setProbeSummary] = useState<{
    nodeCount: number;
    regions: Array<[string, number]>;
    format: string;
  } | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [fetchedNames, setFetchedNames] = useState<string[] | null>(null);

  // Plaintext URL is kept strictly in component-local state (never React Query, storage, URL, logs, or QR).
  const [revealed, setRevealed] = useState<{ subscriptionUrl: string; userAgent?: string } | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [revealError, setRevealError] = useState<string | null>(null);
  const [revealNeedsRebind, setRevealNeedsRebind] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const revealedCodeRef = useRef<HTMLElement | null>(null);
  const revealRequestIdRef = useRef(0);
  const isMountedRef = useRef(true);

  const isPublic = publication.access === 'public';
  const isTelegramSession = authMeQuery.data?.authType === 'telegram';
  const revealBlocked = readOnly || isTelegramSession;
  const bindDisabled = readOnly || isPublic;

  const clearRevealedState = () => {
    revealRequestIdRef.current += 1;
    setRevealed(null);
    setRevealing(false);
    setRevealError(null);
    setRevealNeedsRebind(false);
    setCopyError(null);
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      revealRequestIdRef.current += 1;
    };
  }, []);

  const hasAnyBinding = Boolean(airportBinding || customBinding);
  const showForm = !hasAnyBinding || replacing;
  const customNodesQuery = useQuery({
    ...customNodesListQueryOptions(),
    enabled: showForm || Boolean(customBinding),
  });
  const allCustomNodes = customNodesQuery.data?.nodes ?? [];
  const enabledCustomNodes = useMemo(() => allCustomNodes.filter((n) => n.enabled), [allCustomNodes]);

  useEffect(() => {
    revealRequestIdRef.current += 1;
    setRevealed(null);
    setRevealing(false);
    setRevealError(null);
    setRevealNeedsRebind(false);
    setCopyError(null);
    setReplacing(false);
    setSourceKind(customBinding && !airportBinding ? 'custom' : 'airport');
    setSelectedCustomNodeIds(boundCustomNodeIds);
    setCustomError(null);
    setUrlInput('');
    setUaInput(airportBinding?.userAgent ?? '');
    setUrlError(null);
    setProbeSummary(null);
    setProbeError(null);
    setFetchedNames(null);
  }, [publication.id, slot.id]);

  useEffect(() => {
    if (!replacing) {
      setSelectedCustomNodeIds(boundCustomNodeIds);
    }
  }, [boundCustomNodeIds, replacing]);

  const validateUrlInput = (): string | null => {
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setUrlError(t('publications.slotUrlRequired'));
      return null;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setUrlError(t('publications.slotUrlRequired'));
        return null;
      }
    } catch {
      setUrlError(t('publications.slotUrlRequired'));
      return null;
    }
    setUrlError(null);
    return trimmed;
  };

  const upsertMutation = useMutation({
    mutationFn: async (payload: { subscriptionUrl: string; userAgent?: string | null; verify?: boolean }) =>
      readApiJson<{ binding: MaskedNodeBinding }>(
        await api.api.publications[':id'].slots[':slotId'].$put({
          param: { id: publication.id, slotId: slot.id },
          json: payload,
        }),
      ),
    onSuccess: async () => {
      // Immediately scrub plaintext subscription URL from client state / DOM
      clearRevealedState();
      setUrlInput('');
      setUrlError(null);
      setProbeSummary(null);
      setProbeError(null);
      setReplacing(false);
      await onChanged();
      notify({ title: t('publications.slotBoundToast'), variant: 'success' });
    },
    onError: (error) => {
      const message = formatApiError(error, locale);
      setUrlError(message);
      notify({ title: message, variant: 'danger' });
    },
  });

  const probeMutation = useMutation({
    mutationFn: async (payload: { subscriptionUrl: string; userAgent?: string | null }) =>
      readApiJson<ProbeSubscriptionUrlResult>(
        await api.api.publications['probe-subscription'].$post({
          json: payload,
        }),
      ),
    onSuccess: (data) => {
      if (!data.ok) {
        setProbeSummary(null);
        const fallback =
          data.reason === 'html_page' ? t('publications.slotProbeHtmlError') : t('publications.slotProbeNoNodesError');
        setProbeError(locale === 'en' ? fallback : data.message || fallback);
        return;
      }
      setProbeError(null);
      const regions = Object.entries(data.regions)
        .filter(([, names]) => Array.isArray(names) && names.length > 0)
        .map(([region, names]): [string, number] => [region, names.length]);
      setProbeSummary({
        nodeCount: data.nodeCount,
        regions,
        format: data.format,
      });
    },
    onError: (error) => {
      setProbeSummary(null);
      setProbeError(formatApiError(error, locale));
    },
  });

  const removeMutation = useMutation({
    mutationFn: async () =>
      readApiJson(
        await api.api.publications[':id'].slots[':slotId'].$delete({
          param: { id: publication.id, slotId: slot.id },
        }),
      ),
    onSuccess: async () => {
      clearRevealedState();
      setUrlInput('');
      setUaInput('');
      setReplacing(false);
      setFetchedNames(null);
      await Promise.all([onChanged(), invalidateCustomNodes(queryClient)]);
      notify({ title: t('publications.slotRemovedToast'), variant: 'success' });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const removeCustomMutation = useMutation({
    mutationFn: async () => deleteSlotCustomNodes(publication.id, slot.id),
    onSuccess: async () => {
      setCustomError(null);
      setReplacing(false);
      await Promise.all([onChanged(), invalidateCustomNodes(queryClient)]);
      notify({ title: t('publications.slotRemovedToast'), variant: 'success' });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const putCustomNodesMutation = useMutation({
    mutationFn: async (nodeIds: string[]) => putSlotCustomNodes(publication.id, slot.id, nodeIds),
    onSuccess: async () => {
      clearRevealedState();
      setCustomError(null);
      setReplacing(false);
      await Promise.all([onChanged(), invalidateCustomNodes(queryClient)]);
      notify({ title: t('publications.slotBoundToast'), variant: 'success' });
    },
    onError: (error) => {
      const message = formatApiError(error, locale);
      setCustomError(message);
      notify({ title: message, variant: 'danger' });
    },
  });

  const fetchNamesMutation = useMutation({
    mutationFn: async () =>
      readApiJson<{ slotId: string; nodeNames: string[]; count: number; fetchedAt: string }>(
        await api.api.publications[':id'].slots[':slotId']['fetch-names'].$post({
          param: { id: publication.id, slotId: slot.id },
        }),
      ),
    onSuccess: async (data) => {
      setFetchedNames(data.nodeNames);
      await onChanged();
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const handleSave = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = validateUrlInput();
    if (!trimmed) return;
    upsertMutation.mutate({
      subscriptionUrl: trimmed,
      userAgent: uaInput.trim() || null,
      verify: verifyBeforeSave,
    });
  };

  const handleProbe = () => {
    setProbeSummary(null);
    setProbeError(null);
    const trimmed = validateUrlInput();
    if (!trimmed) return;
    probeMutation.mutate({
      subscriptionUrl: trimmed,
      userAgent: uaInput.trim() || null,
    });
  };

  const handleReveal = async () => {
    if (revealBlocked || revealing || binding?.needsRebind) return;
    const requestId = ++revealRequestIdRef.current;
    const targetPublicationId = publication.id;
    const targetSlotId = slot.id;
    setRevealing(true);
    setRevealError(null);
    setRevealNeedsRebind(false);
    setCopyError(null);

    try {
      const data = await readApiJson<{
        publicationId: string;
        slotId: string;
        subscriptionUrl: string;
        userAgent?: string;
      }>(
        await api.api.publications[':id'].slots[':slotId'].reveal.$post({
          param: { id: targetPublicationId, slotId: targetSlotId },
        }),
      );

      if (!isMountedRef.current || requestId !== revealRequestIdRef.current) return;
      if (data.publicationId !== targetPublicationId || data.slotId !== targetSlotId) return;

      setRevealed({
        subscriptionUrl: data.subscriptionUrl,
        ...(data.userAgent ? { userAgent: data.userAgent } : {}),
      });
    } catch (error) {
      if (!isMountedRef.current || requestId !== revealRequestIdRef.current) return;
      const isNeedsRebind =
        error instanceof ApiClientError &&
        Boolean((error.details as { needsRebind?: unknown } | undefined)?.needsRebind);
      if (isNeedsRebind) {
        setRevealNeedsRebind(true);
        setRevealError(t('publications.slotRevealNeedsRebind'));
      } else {
        const message = formatApiError(error, locale);
        setRevealError(message);
        notify({ title: message, variant: 'danger' });
      }
    } finally {
      if (isMountedRef.current && requestId === revealRequestIdRef.current) {
        setRevealing(false);
      }
    }
  };

  const selectRevealedText = () => {
    const el = revealedCodeRef.current;
    if (!el || typeof window === 'undefined') return;
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
  };

  const handleCopyRevealed = async () => {
    if (!revealed?.subscriptionUrl) return;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(revealed.subscriptionUrl);
      if (!isMountedRef.current) return;
      setCopyError(null);
      notify({ title: t('publications.slotRevealedCopiedToast'), variant: 'success' });
    } catch {
      if (!isMountedRef.current) return;
      selectRevealedText();
      const message = t('publications.slotRevealCopyFailed');
      setCopyError(message);
      notify({ title: message, variant: 'danger' });
    }
  };

  const openRebindForm = (preferredKind?: NodeSlotSourceKind) => {
    clearRevealedState();
    setSourceKind(preferredKind ?? (customBinding && !airportBinding ? 'custom' : 'airport'));
    setSelectedCustomNodeIds(boundCustomNodeIds);
    setCustomError(null);
    setUrlInput('');
    setUaInput(airportBinding?.userAgent ?? '');
    setReplacing(true);
  };

  const toggleCustomNodeSelection = (nodeId: string) => {
    setCustomError(null);
    setSelectedCustomNodeIds((prev) =>
      prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId],
    );
  };

  const handleSaveCustomNodes = (event: React.FormEvent) => {
    event.preventDefault();
    if (bindDisabled || putCustomNodesMutation.isPending) return;
    const enabledIds = new Set(enabledCustomNodes.map((n) => n.id));
    const validSelected = selectedCustomNodeIds.filter((id) => enabledIds.has(id));
    if (validSelected.length === 0) {
      setCustomError(t('publications.slotCustomRequired'));
      return;
    }
    setCustomError(null);
    putCustomNodesMutation.mutate(validSelected);
  };

  const hasUnavailableSelectedIds = selectedCustomNodeIds.some(
    (id) => !enabledCustomNodes.some((node) => node.id === id),
  );

  return (
    <div
      data-testid={`node-slot-${slot.id}`}
      className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-border bg-surface p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Server className="h-4 w-4 shrink-0 text-primary" />
          <span className="truncate text-sm font-semibold text-text">{slot.name}</span>
          <Badge variant="outline" className="font-mono text-[10px]">
            {slot.id}
          </Badge>
        </div>
        <div className="flex items-center gap-1.5">
          {hasAnyBinding ? (
            airportBinding?.needsRebind ? (
              <Badge variant="warning" data-testid={`node-slot-rebind-${slot.id}`}>
                {t('publications.slotNeedsRebind')}
              </Badge>
            ) : (
              <Badge variant="success" data-testid={`node-slot-status-${slot.id}`}>
                {t('publications.slotBound')}
              </Badge>
            )
          ) : (
            <Badge variant="outline" data-testid={`node-slot-status-${slot.id}`}>
              {t('publications.slotUnbound')}
            </Badge>
          )}
        </div>
      </div>

      {customBinding && !replacing ? (
        <div className="flex flex-col gap-2.5" data-testid={`node-slot-custom-bound-${slot.id}`}>
          <div className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border border-border bg-surface-muted/60 p-3">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-text-muted">
              <Server className="h-3.5 w-3.5 text-primary" />
              <span>{t('publications.slotSourceCustom')}</span>
              <Badge variant="outline" className="text-[10px]">
                {t('publications.slotCustomBoundSummary').replace('{count}', String(customBinding.count))}
              </Badge>
            </div>
            {customBinding.nodes.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {customBinding.nodes.map((node) => (
                  <Badge
                    key={node.nodeId}
                    variant={node.enabled ? 'outline' : 'warning'}
                    className="text-[11px]"
                    data-testid={`node-slot-custom-bound-node-${slot.id}-${node.nodeId}`}
                  >
                    {node.name} ({node.protocol.toUpperCase()})
                  </Badge>
                ))}
              </div>
            ) : customBinding.nodeIds.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {customBinding.nodeIds.map((nodeId) => (
                  <Badge key={nodeId} variant="outline" className="font-mono text-[11px]">
                    {nodeId}
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={bindDisabled}
              data-testid={airportBinding ? `node-slot-custom-replace-${slot.id}` : `node-slot-replace-${slot.id}`}
              onClick={() => openRebindForm('custom')}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>{t('publications.slotReplaceBtn')}</span>
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={readOnly || removeCustomMutation.isPending}
              data-testid={airportBinding ? `node-slot-custom-remove-${slot.id}` : `node-slot-remove-${slot.id}`}
              onClick={() => removeCustomMutation.mutate()}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{t('publications.slotRemoveBtn')}</span>
            </Button>
          </div>
        </div>
      ) : null}

      {binding && airportBinding && !replacing ? (
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-col gap-1 rounded-[var(--radius-sm)] border border-border bg-surface-muted/60 p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-text-muted">
              {revealed ? <Eye className="h-3.5 w-3.5 text-primary" /> : <Lock className="h-3.5 w-3.5 text-primary" />}
              <span>{revealed ? t('publications.slotRevealedLabel') : t('publications.slotMaskedLabel')}</span>
            </div>
            {revealed ? (
              <>
                <code
                  ref={revealedCodeRef}
                  data-testid={`node-slot-revealed-${slot.id}`}
                  className="select-all break-all font-mono text-xs font-medium text-text"
                >
                  {revealed.subscriptionUrl}
                </code>
                <p className="text-[11px] text-text-muted">{t('publications.slotRevealedHint')}</p>
                {copyError ? (
                  <p className="text-xs text-danger" role="alert" data-testid={`node-slot-copy-error-${slot.id}`}>
                    {copyError}
                  </p>
                ) : null}
              </>
            ) : (
              <>
                <code
                  data-testid={`node-slot-masked-${slot.id}`}
                  className="break-all font-mono text-xs font-medium text-text"
                >
                  {binding.maskedUrl}
                </code>
                <p className="text-[11px] text-text-muted">{t('publications.slotWriteOnlyHint')}</p>
              </>
            )}
            {binding.userAgent ? (
              <div className="mt-1 font-mono text-[11px] text-text-muted">User-Agent: {binding.userAgent}</div>
            ) : null}
            {typeof binding.lastNodeCount === 'number' ? (
              <div className="text-[11px] text-text-muted">
                {t('publications.slotFetchedNodes')}: {binding.lastNodeCount}
              </div>
            ) : null}
            {(() => {
              const percent = usagePercent(binding.usage);
              const used = formatByteSize(usedBytes(binding.usage));
              const total = formatByteSize(binding.usage?.totalBytes ?? null);
              const days = remainingDays(binding.usage?.expireAt ?? null, Date.now());
              if (percent === null && days === null) return null;
              return (
                <div className="flex flex-col gap-0.5" data-testid={`node-slot-usage-${slot.id}`}>
                  {percent !== null ? (
                    <div className="text-[11px] text-text-muted">
                      {used && total
                        ? t('dashboard.airportUsage')
                            .replace('{used}', used)
                            .replace('{total}', total)
                            .replace('{percent}', String(percent))
                        : t('dashboard.airportUsagePercent').replace('{percent}', String(percent))}
                    </div>
                  ) : null}
                  {days !== null ? (
                    <div className="text-[11px] text-text-muted">
                      {days <= 0
                        ? t('dashboard.airportExpired').replace('{date}', binding.usage?.expireAt ?? '')
                        : days <= 1
                          ? t('dashboard.airportExpireSoon').replace('{date}', binding.usage?.expireAt ?? '')
                          : t('dashboard.airportExpire')
                              .replace('{date}', binding.usage?.expireAt ?? '')
                              .replace('{days}', String(days))}
                    </div>
                  ) : null}
                </div>
              );
            })()}
          </div>

          {binding.needsRebind || revealNeedsRebind ? (
            <div
              data-testid={`node-slot-rebind-guide-${slot.id}`}
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-warning/40 bg-warning/10 p-2.5 text-xs text-text"
            >
              <div className="flex items-start gap-1.5">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                <span>{t('publications.slotRevealNeedsRebind')}</span>
              </div>
              {!bindDisabled ? (
                <Button
                  size="sm"
                  variant="outline"
                  data-testid={`node-slot-rebind-btn-${slot.id}`}
                  onClick={() => openRebindForm('airport')}
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>{t('publications.slotRebindBtn')}</span>
                </Button>
              ) : null}
            </div>
          ) : revealError ? (
            <div
              data-testid={`node-slot-reveal-error-${slot.id}`}
              role="alert"
              className="flex items-start gap-1.5 rounded-[var(--radius-sm)] border border-danger/40 bg-danger/10 p-2.5 text-xs text-danger"
            >
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{revealError}</span>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            {!revealBlocked && !binding.needsRebind && !revealNeedsRebind ? (
              revealed ? (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid={`node-slot-copy-${slot.id}`}
                    onClick={() => void handleCopyRevealed()}
                  >
                    <Copy className="h-3.5 w-3.5" />
                    <span>{t('publications.slotCopyUrlBtn')}</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid={`node-slot-hide-${slot.id}`}
                    onClick={clearRevealedState}
                  >
                    <EyeOff className="h-3.5 w-3.5" />
                    <span>{t('publications.slotHideBtn')}</span>
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={revealing}
                  data-testid={`node-slot-reveal-${slot.id}`}
                  onClick={() => void handleReveal()}
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>{revealing ? t('publications.slotRevealing') : t('publications.slotRevealBtn')}</span>
                </Button>
              )
            ) : null}
            <Button
              size="sm"
              variant="outline"
              disabled={bindDisabled}
              data-testid={`node-slot-replace-${slot.id}`}
              onClick={() => openRebindForm('airport')}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>{t('publications.slotReplaceBtn')}</span>
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={readOnly || fetchNamesMutation.isPending}
              data-testid={`node-slot-fetch-names-${slot.id}`}
              onClick={() => fetchNamesMutation.mutate()}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${fetchNamesMutation.isPending ? 'animate-spin' : ''}`} />
              <span>
                {fetchNamesMutation.isPending
                  ? t('publications.slotFetchingNames')
                  : t('publications.slotFetchNamesBtn')}
              </span>
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={readOnly || removeMutation.isPending}
              data-testid={`node-slot-remove-${slot.id}`}
              onClick={() => removeMutation.mutate()}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{t('publications.slotRemoveBtn')}</span>
            </Button>
          </div>

          {fetchedNames && fetchedNames.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 rounded-[var(--radius-sm)] border border-border bg-surface-muted/40 p-2.5">
              {fetchedNames.slice(0, 30).map((nodeName, idx) => (
                <Badge key={`${nodeName}-${idx}`} variant="outline" className="text-[11px]">
                  {nodeName}
                </Badge>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {showForm ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-text">{t('publications.slotSourceKindLabel')}</span>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant={sourceKind === 'airport' ? 'primary' : 'outline'}
                disabled={bindDisabled}
                data-testid={`node-slot-source-airport-${slot.id}`}
                onClick={() => {
                  setSourceKind('airport');
                  setCustomError(null);
                }}
              >
                {t('publications.slotSourceAirport')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={sourceKind === 'custom' ? 'primary' : 'outline'}
                disabled={bindDisabled}
                data-testid={`node-slot-source-custom-${slot.id}`}
                onClick={() => {
                  setSourceKind('custom');
                  setUrlError(null);
                  setProbeError(null);
                }}
              >
                {t('publications.slotSourceCustom')}
              </Button>
            </div>
          </div>

          {sourceKind === 'custom' ? (
            <form onSubmit={handleSaveCustomNodes} className="flex flex-col gap-2.5" noValidate>
              <p className="text-xs text-text-muted">{t('publications.slotCustomSelectHint')}</p>

              {customNodesQuery.isLoading ? (
                <div className="h-20 animate-pulse rounded-[var(--radius-sm)] bg-surface-muted" />
              ) : customNodesQuery.isError ? (
                <p className="text-xs text-danger" role="alert">
                  {formatApiError(customNodesQuery.error, locale)}
                </p>
              ) : enabledCustomNodes.length === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-dashed border-border p-3 text-xs text-text-muted">
                  <span>{t('publications.slotCustomEmpty')}</span>
                  <Link
                    to="/nodes"
                    search={{ tab: 'custom' }}
                    className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                  >
                    <span>{t('publications.slotCustomGoManage')}</span>
                    <ExternalLink className="h-3 w-3" />
                  </Link>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border border-border bg-surface-muted/40 p-2.5">
                  {enabledCustomNodes.map((node) => {
                    const checked = selectedCustomNodeIds.includes(node.id);
                    return (
                      <label
                        key={node.id}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-xs hover:bg-surface"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={bindDisabled || putCustomNodesMutation.isPending}
                            data-testid={`node-slot-custom-node-${slot.id}-${node.id}`}
                            onChange={() => toggleCustomNodeSelection(node.id)}
                            className="h-3.5 w-3.5 rounded border-border accent-primary"
                          />
                          <span className="truncate font-medium text-text">{node.name}</span>
                        </span>
                        <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
                          {node.protocol.toUpperCase()}
                        </Badge>
                      </label>
                    );
                  })}
                </div>
              )}

              {hasUnavailableSelectedIds ? (
                <p className="text-[11px] text-warning">{t('publications.slotCustomDisabledWarning')}</p>
              ) : null}

              {customError ? (
                <p className="text-xs text-danger" role="alert" data-testid={`node-slot-custom-error-${slot.id}`}>
                  {customError}
                </p>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="submit"
                  size="sm"
                  disabled={bindDisabled || putCustomNodesMutation.isPending || enabledCustomNodes.length === 0}
                  data-testid={`node-slot-custom-save-${slot.id}`}
                >
                  <Server className="h-3.5 w-3.5" />
                  <span>
                    {putCustomNodesMutation.isPending ? t('common.loading') : t('publications.slotCustomSaveBtn')}
                  </span>
                </Button>
                {replacing ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setCustomError(null);
                      setReplacing(false);
                    }}
                  >
                    {t('publications.slotCancelReplace')}
                  </Button>
                ) : null}
              </div>
            </form>
          ) : (
            <form onSubmit={handleSave} className="flex flex-col gap-2.5" noValidate>
              <div className="flex flex-col gap-1">
                <label htmlFor={`slot-url-${slot.id}`} className="text-xs font-medium text-text">
                  {t('publications.slotUrlLabel')}
                </label>
                <Input
                  id={`slot-url-${slot.id}`}
                  type="password"
                  autoComplete="new-password"
                  data-testid={`node-slot-url-${slot.id}`}
                  disabled={bindDisabled || upsertMutation.isPending || probeMutation.isPending}
                  value={urlInput}
                  onChange={(event) => {
                    setUrlInput(event.target.value);
                    if (urlError) setUrlError(null);
                    if (probeSummary) setProbeSummary(null);
                    if (probeError) setProbeError(null);
                  }}
                  placeholder={t('publications.slotUrlPlaceholder')}
                />
                {urlError ? (
                  <p className="text-xs text-danger" role="alert">
                    {urlError}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor={`slot-ua-${slot.id}`} className="text-xs font-medium text-text-muted">
                  {t('publications.slotUaLabel')}
                </label>
                <Input
                  id={`slot-ua-${slot.id}`}
                  data-testid={`node-slot-ua-${slot.id}`}
                  disabled={bindDisabled || upsertMutation.isPending || probeMutation.isPending}
                  value={uaInput}
                  onChange={(event) => {
                    setUaInput(event.target.value);
                    if (probeSummary) setProbeSummary(null);
                    if (probeError) setProbeError(null);
                  }}
                  placeholder={t('publications.slotUaPlaceholder')}
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-text-muted">
                <input
                  type="checkbox"
                  checked={verifyBeforeSave}
                  disabled={bindDisabled || upsertMutation.isPending || probeMutation.isPending}
                  data-testid={`node-slot-verify-${slot.id}`}
                  onChange={(event) => setVerifyBeforeSave(event.target.checked)}
                  className="h-3.5 w-3.5 rounded border-border accent-primary"
                />
                <span>{t('publications.slotVerifyBeforeSave')}</span>
              </label>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bindDisabled || probeMutation.isPending || upsertMutation.isPending}
                  data-testid="slot-probe-btn"
                  onClick={handleProbe}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${probeMutation.isPending ? 'animate-spin' : ''}`} />
                  <span>
                    {probeMutation.isPending ? t('publications.slotProbing') : t('publications.slotProbeBtn')}
                  </span>
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={bindDisabled || upsertMutation.isPending || probeMutation.isPending}
                  data-testid={`node-slot-save-${slot.id}`}
                >
                  <Lock className="h-3.5 w-3.5" />
                  <span>{upsertMutation.isPending ? t('common.loading') : t('publications.slotBindBtn')}</span>
                </Button>
                {replacing ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setUrlInput('');
                      setUrlError(null);
                      setProbeSummary(null);
                      setProbeError(null);
                      setReplacing(false);
                    }}
                  >
                    {t('publications.slotCancelReplace')}
                  </Button>
                ) : null}
              </div>

              {probeSummary ? (
                <div
                  data-testid="slot-probe-success"
                  className="flex flex-col gap-1 rounded-[var(--radius-sm)] border border-success/40 bg-success/10 p-2.5 text-xs text-text"
                >
                  <div className="flex items-center gap-1.5 font-medium text-success">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span>{t('publications.slotProbeSuccess').replace('{count}', String(probeSummary.nodeCount))}</span>
                  </div>
                  {probeSummary.regions.length > 0 ? (
                    <div className="text-[11px] text-text-muted">
                      {t('publications.slotProbeRegions').replace(
                        '{regions}',
                        probeSummary.regions.map(([region, count]) => `${region} (${count})`).join(' · '),
                      )}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {probeError ? (
                <div
                  data-testid="slot-probe-error"
                  role="alert"
                  className="flex items-start gap-1.5 rounded-[var(--radius-sm)] border border-danger/40 bg-danger/10 p-2.5 text-xs text-danger"
                >
                  <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{probeError}</span>
                </div>
              ) : null}
            </form>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function NodeSlotBindingsPanel({
  publication,
  readOnly,
  hideHeader = false,
  onChanged,
}: NodeSlotBindingsPanelProps) {
  const { t } = useI18n();
  const airportBindingBySlot = new Map(publication.bindings.map((b) => [b.slotId, b]));
  const customBindingBySlot = new Map((publication.customBindings ?? []).map((b) => [b.slotId, b]));

  return (
    <div data-testid="node-slots-panel" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        {!hideHeader ? (
          <div>
            <h3 className="text-sm font-semibold text-text">{t('publications.nodesTitle')}</h3>
            <p className="text-xs text-text-muted">{t('publications.nodesDesc')}</p>
          </div>
        ) : (
          <div />
        )}
        <Link
          to="/nodes"
          data-testid="node-slots-manage-sources"
          className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 text-xs font-medium text-text hover:bg-surface-muted"
        >
          <ExternalLink className="h-3.5 w-3.5 text-text-muted" />
          <span>{t('publications.manageNodeSources')}</span>
        </Link>
      </div>

      {publication.access === 'public' ? (
        <div
          data-testid="node-binding-public-blocked"
          className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-warning/50 bg-surface-muted p-3 text-xs text-text-muted"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <span>{t('publications.nodesPublicBlocked')}</span>
        </div>
      ) : null}

      {publication.slots.length === 0 ? (
        <div className="rounded-[var(--radius-md)] border border-border bg-surface-muted/40 p-4 text-xs text-text-muted">
          {t('publications.nodesEmpty')}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {publication.slots.map((slot) => (
            <NodeSlotCard
              key={`${publication.id}:${slot.id}`}
              publication={publication}
              slot={slot}
              airportBinding={airportBindingBySlot.get(slot.id)}
              customBinding={customBindingBySlot.get(slot.id)}
              readOnly={readOnly}
              onChanged={onChanged}
            />
          ))}
        </div>
      )}
    </div>
  );
}
