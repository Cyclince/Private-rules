import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ExternalLink, GitBranch, Layers, RefreshCw, ShieldAlert } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import type { CheckUpstreamResult, SyncUpstreamResult } from '../../../application/templates/community';
import type { CardIdentityConflictReason } from '../../../domain/templates';
import type { TemplateRecord } from '../../../shared/schemas/template';
import { useI18n, type MessageKey } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import {
  invalidatePublications,
  invalidateSnapshots,
  invalidateTemplates,
  templateDetailQueryOptions,
} from '../../lib/query';
import { useToast } from '../../lib/toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Switch } from '../ui/switch';
import {
  IDENTITY_NEW_GROUP_SENTINEL,
  buildEmojiPrefixOverlay,
  buildSyncUpstreamPayload,
  canConfirmUpstreamSync,
  getAvailableOverlayActions,
  getIdentityMappedTargetIds,
  resolveCandidateCardDisplay,
  resolveImportedCardDisplay,
  resolveUpstreamErrorDisplay,
  safeExternalRepoUrl,
  summarizeRebaseDiff,
  validateIdentitySelections,
  validateOverlayResolutions,
  type IdentitySelectionState,
  type OverlaySelectionState,
} from './template-community-helpers';

type TemplateUpstreamBarProps = {
  templateId: string;
  readOnly: boolean;
  hasUnsavedChanges?: boolean;
  onOpenModifications: () => void;
};

function formatDateTime(iso: string | undefined, locale: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(locale === 'en' ? 'en-US' : locale === 'zh-TW' ? 'zh-TW' : 'zh-CN', {
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

function renderStatusBadge(meta: NonNullable<TemplateRecord['upstreamMeta']>, t: (key: MessageKey) => string) {
  if (meta.lastSyncStatus === 'error') {
    return (
      <Badge variant="danger" data-testid="upstream-status-badge">
        {t('templateUpstream.status.error')}
      </Badge>
    );
  }
  if (meta.hasUpdate) {
    return (
      <Badge variant="warning" data-testid="upstream-status-badge">
        {t('templateUpstream.status.updateAvailable')}
      </Badge>
    );
  }
  if (meta.lastSyncStatus === 'up-to-date' || meta.lastSyncStatus === 'ok') {
    return (
      <Badge variant="success" data-testid="upstream-status-badge">
        {t('templateUpstream.status.upToDate')}
      </Badge>
    );
  }
  return null;
}

const IDENTITY_REASON_KEYS: Record<CardIdentityConflictReason, MessageKey> = {
  'ambiguous-native-id': 'templateUpstream.identityReason.ambiguous-native-id',
  'ambiguous-duplicate-name': 'templateUpstream.identityReason.ambiguous-duplicate-name',
  'ambiguous-rename': 'templateUpstream.identityReason.ambiguous-rename',
};

/**
 * Context bar rendered below the template detail header in both simple and
 * advanced editor modes. Displays upstream attribution/sync status (when
 * `upstreamMeta` is present), the `setEmojiPrefix` overlay toggle, and the
 * "My modifications (N)" drawer trigger.
 */
export function TemplateUpstreamBar({
  templateId,
  readOnly,
  hasUnsavedChanges = false,
  onOpenModifications,
}: TemplateUpstreamBarProps) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const syncDialogTitleId = useId();

  const detailQuery = useQuery(templateDetailQueryOptions(templateId));
  const template = detailQuery.data?.template;
  const resolvedBody = detailQuery.data?.resolvedBody;
  const upstreamMeta = template?.upstreamMeta;

  const [pendingUpdate, setPendingUpdate] = useState<Extract<
    CheckUpstreamResult,
    { status: 'update-available' }
  > | null>(null);
  const [identitySelections, setIdentitySelections] = useState<IdentitySelectionState>({});
  const [overlaySelections, setOverlaySelections] = useState<OverlaySelectionState>({});
  const [syncBaselineUpdatedAt, setSyncBaselineUpdatedAt] = useState<string | null>(null);
  const [checkErrorCode, setCheckErrorCode] = useState<string | null>(null);

  const emojiEnabled = Boolean(resolvedBody?.emojiPrefix);
  const modificationCount = template?.overlay.length ?? 0;
  const safeRepoUrl = useMemo(() => safeExternalRepoUrl(upstreamMeta?.repoUrl), [upstreamMeta?.repoUrl]);

  const emojiMutation = useMutation({
    mutationFn: async (nextEmojiPrefix: boolean) => {
      const latest = await queryClient.fetchQuery({
        ...templateDetailQueryOptions(templateId),
        staleTime: 0,
      });
      const nextOverlay = buildEmojiPrefixOverlay(latest.template.overlay, nextEmojiPrefix);
      return readApiJson<{ template: TemplateRecord }>(
        await api.api.templates[':id'].$patch({
          param: { id: templateId },
          json: {
            overlay: nextOverlay,
            note: '切换 Emoji 前缀',
            expectedUpdatedAt: latest.template.updatedAt,
          },
        }),
      );
    },
    onSuccess: async () => {
      await Promise.all([invalidateTemplates(queryClient, templateId), invalidatePublications(queryClient)]);
      notify({ title: t('templateUpstream.emojiSavedToast'), variant: 'success' });
    },
    onError: (err) => {
      notify({ title: formatApiError(err, locale), variant: 'danger' });
    },
  });

  const checkMutation = useMutation({
    mutationFn: async () => {
      const preCheckUpdatedAt = template?.updatedAt ?? null;
      const result = await readApiJson<CheckUpstreamResult>(
        await api.api.templates[':id']['check-upstream'].$post({ param: { id: templateId } }),
      );
      return { result, preCheckUpdatedAt };
    },
    onSuccess: async ({ result, preCheckUpdatedAt }) => {
      await invalidateTemplates(queryClient, templateId);
      if (result.status === 'up-to-date') {
        setCheckErrorCode(null);
        setPendingUpdate(null);
        setIdentitySelections({});
        setOverlaySelections({});
        setSyncBaselineUpdatedAt(null);
        notify({ title: t('templateUpstream.upToDateToast'), variant: 'success' });
        return;
      }
      if (result.status === 'error') {
        setCheckErrorCode(result.errorCode);
        setPendingUpdate(null);
        setIdentitySelections({});
        setOverlaySelections({});
        setSyncBaselineUpdatedAt(null);
        const errDisplay = resolveUpstreamErrorDisplay(result.errorCode);
        const msg = errDisplay.status ? t(errDisplay.key).replace('{status}', errDisplay.status) : t(errDisplay.key);
        notify({ title: msg, variant: 'danger' });
        return;
      }
      const checkedUpdatedAt =
        typeof result.templateUpdatedAt === 'string' && result.templateUpdatedAt.trim().length > 0
          ? result.templateUpdatedAt
          : preCheckUpdatedAt;
      setCheckErrorCode(null);
      setSyncBaselineUpdatedAt(checkedUpdatedAt);
      setIdentitySelections({});
      setOverlaySelections({});
      setPendingUpdate(result);
    },
    onError: (err) => {
      notify({ title: formatApiError(err, locale), variant: 'danger' });
    },
  });

  const syncMutation = useMutation({
    mutationFn: async () => {
      const expectedUpdatedAt = syncBaselineUpdatedAt ?? template?.updatedAt ?? undefined;
      const payload = buildSyncUpstreamPayload({
        expectedUpdatedAt,
        identityConflicts: pendingUpdate?.identityConflicts,
        identitySelections,
        conflicts: pendingUpdate?.conflicts,
        overlaySelections,
      });
      return readApiJson<SyncUpstreamResult>(
        await api.api.templates[':id']['sync-upstream'].$post({
          param: { id: templateId },
          json: payload,
        }),
      );
    },
    onSuccess: async (result) => {
      if (!result.applied) {
        setPendingUpdate((prev) =>
          prev
            ? {
                ...prev,
                diff: result.diff,
                conflicts: result.conflicts,
                hasConflicts: true,
                resolvedBody: result.resolvedBody,
                ...(result.identityConflicts !== undefined ? { identityConflicts: result.identityConflicts } : {}),
              }
            : prev,
        );
        notify({ title: t('templateUpstream.syncBlockedByConflicts'), variant: 'danger' });
        return;
      }
      setPendingUpdate(null);
      setIdentitySelections({});
      setOverlaySelections({});
      setSyncBaselineUpdatedAt(null);
      setCheckErrorCode(null);
      await Promise.all([
        invalidateTemplates(queryClient, templateId),
        invalidatePublications(queryClient),
        invalidateSnapshots(queryClient, 'template', templateId),
      ]);
      notify({ title: t('templateUpstream.syncSuccessToast'), variant: 'success' });
    },
    onError: (err) => {
      notify({ title: formatApiError(err, locale), variant: 'danger' });
    },
  });

  const handleToggleEmoji = (checked: boolean) => {
    if (readOnly || hasUnsavedChanges || emojiMutation.isPending || !detailQuery.data) return;
    emojiMutation.mutate(checked);
  };

  const activeErrorCode =
    checkErrorCode ?? (upstreamMeta?.lastSyncStatus === 'error' ? upstreamMeta.lastSyncErrorCode : undefined);
  const errorDisplay = activeErrorCode ? resolveUpstreamErrorDisplay(activeErrorCode) : null;
  const errorMessage = errorDisplay
    ? errorDisplay.status
      ? t(errorDisplay.key).replace('{status}', errorDisplay.status)
      : t(errorDisplay.key)
    : null;

  const checkedAtText = formatDateTime(upstreamMeta?.lastCheckedAt, locale);
  const syncedAtText = formatDateTime(upstreamMeta?.lastSyncedAt, locale);
  const diffSummary = pendingUpdate ? summarizeRebaseDiff(pendingUpdate.diff) : null;
  const identityConflicts = pendingUpdate?.identityConflicts ?? [];
  const identityValidation = useMemo(
    () => validateIdentitySelections(pendingUpdate?.identityConflicts, identitySelections),
    [pendingUpdate?.identityConflicts, identitySelections],
  );
  const mappedTargetIds = useMemo(
    () => getIdentityMappedTargetIds(pendingUpdate?.identityConflicts, identitySelections),
    [pendingUpdate?.identityConflicts, identitySelections],
  );
  const overlayValidation = useMemo(
    () => validateOverlayResolutions(pendingUpdate?.conflicts, overlaySelections, mappedTargetIds),
    [pendingUpdate?.conflicts, overlaySelections, mappedTargetIds],
  );
  const canConfirmSync = canConfirmUpstreamSync({
    readOnly,
    hasUnsavedChanges,
    isPending: syncMutation.isPending,
    pendingUpdate,
    identityValidation,
    overlayValidation,
  });

  const closeSyncDialog = () => {
    setPendingUpdate(null);
    setIdentitySelections({});
    setOverlaySelections({});
    syncMutation.reset();
  };

  if (detailQuery.isLoading && !detailQuery.data) {
    return (
      <div
        data-testid="template-upstream-bar-loading"
        className="h-11 animate-pulse rounded-[var(--radius-md)] border border-border bg-surface-muted"
      />
    );
  }

  return (
    <div
      data-testid="template-upstream-bar"
      className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-border bg-surface px-3.5 py-2.5 text-xs"
    >
      {/* Left: Upstream metadata (only when upstreamMeta exists) */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {upstreamMeta ? (
          <>
            <span className="inline-flex items-center gap-1.5 font-medium text-text" data-testid="upstream-source-name">
              <GitBranch className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span className="truncate">{upstreamMeta.sourceName}</span>
            </span>

            {upstreamMeta.author ? (
              <span className="text-text-muted" data-testid="upstream-author">
                · {upstreamMeta.author}
              </span>
            ) : null}

            {upstreamMeta.license ? (
              <Badge variant="outline" data-testid="upstream-license-badge">
                {upstreamMeta.license}
              </Badge>
            ) : null}

            {safeRepoUrl ? (
              <a
                href={safeRepoUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="upstream-repo-link"
                className="inline-flex items-center gap-1 text-primary hover:underline"
              >
                <span>{t('templateUpstream.repoLink')}</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            ) : null}

            {renderStatusBadge(upstreamMeta, t)}

            {checkedAtText ? (
              <span className="text-text-muted" data-testid="upstream-last-checked">
                {t('templateUpstream.lastChecked').replace('{time}', checkedAtText)}
              </span>
            ) : null}

            {syncedAtText ? (
              <span className="text-text-muted" data-testid="upstream-last-synced">
                {t('templateUpstream.lastSynced').replace('{time}', syncedAtText)}
              </span>
            ) : null}

            {errorMessage ? (
              <span
                role="status"
                data-testid="upstream-error-text"
                className="inline-flex items-center gap-1 text-danger"
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{errorMessage}</span>
              </span>
            ) : null}
          </>
        ) : (
          <span className="text-text-muted" data-testid="template-local-badge">
            {t('templateUpstream.localTemplate')}
          </span>
        )}
      </div>

      {/* Right: Check upstream + Emoji toggle + My modifications (N) */}
      <div className="flex flex-wrap items-center gap-2.5">
        {upstreamMeta ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="upstream-check-btn"
            disabled={readOnly || checkMutation.isPending || syncMutation.isPending}
            onClick={() => checkMutation.mutate()}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkMutation.isPending ? 'animate-spin' : ''}`} />
            <span>{checkMutation.isPending ? t('templateUpstream.checkingBtn') : t('templateUpstream.checkBtn')}</span>
          </Button>
        ) : null}

        <label className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] border border-border bg-bg px-2.5 py-1 text-xs font-medium text-text">
          <span>{t('templateUpstream.emojiToggle')}</span>
          <Switch
            checked={emojiEnabled}
            disabled={readOnly || hasUnsavedChanges || emojiMutation.isPending || !detailQuery.data}
            data-testid="template-emoji-switch"
            aria-label={t('templateUpstream.emojiToggle')}
            onCheckedChange={handleToggleEmoji}
          />
        </label>

        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="template-modifications-btn"
          onClick={onOpenModifications}
        >
          <Layers className="h-3.5 w-3.5 text-primary" />
          <span>{t('templateUpstream.modificationsBtn').replace('{count}', String(modificationCount))}</span>
        </Button>
      </div>

      {hasUnsavedChanges ? (
        <div
          role="status"
          data-testid="upstream-unsaved-draft-notice"
          className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] border border-warning/60 bg-warning/10 px-2.5 py-1.5 text-xs text-text"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" />
          <span>{t('templateUpstream.unsavedDraftNotice')}</span>
        </div>
      ) : null}

      {/* Upstream Update Confirmation Dialog */}
      <Dialog
        open={pendingUpdate !== null}
        onOpenChange={(open) => {
          if (!open && !syncMutation.isPending) closeSyncDialog();
        }}
      >
        <DialogContent data-testid="upstream-sync-dialog" aria-labelledby={syncDialogTitleId} className="max-w-xl">
          <DialogHeader>
            <DialogTitle id={syncDialogTitleId}>{t('templateUpstream.syncDialogTitle')}</DialogTitle>
            <DialogDescription>
              {t('templateUpstream.syncDialogDesc').replace(
                '{source}',
                upstreamMeta?.sourceName ?? template?.name ?? '',
              )}
            </DialogDescription>
          </DialogHeader>

          {pendingUpdate && diffSummary ? (
            <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto pr-1 text-xs">
              {/* Structured Diff Summary */}
              <div
                data-testid="upstream-diff-summary"
                className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-surface-muted p-3"
              >
                <p className="font-semibold text-text">{t('templateUpstream.diffSectionTitle')}</p>

                {diffSummary.totalChanges === 0 ? (
                  <p className="text-text-muted">{t('templateUpstream.diffNoStructuralChanges')}</p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {diffSummary.addedCards.length > 0 ? (
                      <div data-testid="upstream-diff-added-cards">
                        <span className="font-medium text-success">
                          {t('templateUpstream.diffAddedCards').replace(
                            '{count}',
                            String(diffSummary.addedCards.length),
                          )}
                          :{' '}
                        </span>
                        <span className="text-text">{diffSummary.addedCards.join(', ')}</span>
                      </div>
                    ) : null}
                    {diffSummary.removedCards.length > 0 ? (
                      <div data-testid="upstream-diff-removed-cards">
                        <span className="font-medium text-danger">
                          {t('templateUpstream.diffRemovedCards').replace(
                            '{count}',
                            String(diffSummary.removedCards.length),
                          )}
                          :{' '}
                        </span>
                        <span className="text-text">{diffSummary.removedCards.join(', ')}</span>
                      </div>
                    ) : null}
                    {diffSummary.modifiedCards.length > 0 ? (
                      <div data-testid="upstream-diff-modified-cards">
                        <span className="font-medium text-primary">
                          {t('templateUpstream.diffModifiedCards').replace(
                            '{count}',
                            String(diffSummary.modifiedCards.length),
                          )}
                          :{' '}
                        </span>
                        <span className="text-text">{diffSummary.modifiedCards.join(', ')}</span>
                      </div>
                    ) : null}
                    {diffSummary.addedPools.length > 0 ? (
                      <div data-testid="upstream-diff-added-pools">
                        <span className="font-medium text-success">
                          {t('templateUpstream.diffAddedPools').replace(
                            '{count}',
                            String(diffSummary.addedPools.length),
                          )}
                          :{' '}
                        </span>
                        <span className="text-text">{diffSummary.addedPools.join(', ')}</span>
                      </div>
                    ) : null}
                    {diffSummary.removedPools.length > 0 ? (
                      <div data-testid="upstream-diff-removed-pools">
                        <span className="font-medium text-danger">
                          {t('templateUpstream.diffRemovedPools').replace(
                            '{count}',
                            String(diffSummary.removedPools.length),
                          )}
                          :{' '}
                        </span>
                        <span className="text-text">{diffSummary.removedPools.join(', ')}</span>
                      </div>
                    ) : null}
                    {diffSummary.addedSlots.length > 0 ? (
                      <div data-testid="upstream-diff-added-slots">
                        <span className="font-medium text-success">
                          {t('templateUpstream.diffAddedSlots').replace(
                            '{count}',
                            String(diffSummary.addedSlots.length),
                          )}
                          :{' '}
                        </span>
                        <span className="text-text">{diffSummary.addedSlots.join(', ')}</span>
                      </div>
                    ) : null}
                    {diffSummary.removedSlots.length > 0 ? (
                      <div data-testid="upstream-diff-removed-slots">
                        <span className="font-medium text-danger">
                          {t('templateUpstream.diffRemovedSlots').replace(
                            '{count}',
                            String(diffSummary.removedSlots.length),
                          )}
                          :{' '}
                        </span>
                        <span className="text-text">{diffSummary.removedSlots.join(', ')}</span>
                      </div>
                    ) : null}
                    {diffSummary.reorderedCards ? (
                      <p className="text-text-muted">{t('templateUpstream.diffReorderedCards')}</p>
                    ) : null}
                    {diffSummary.settingChanges.length > 0 ? (
                      <p className="text-text-muted">
                        {t('templateUpstream.diffSettingsChanged').replace(
                          '{fields}',
                          diffSummary.settingChanges.join(', '),
                        )}
                      </p>
                    ) : null}
                  </div>
                )}
              </div>

              {/* Policy Group Identity Ambiguities (C4) */}
              {identityConflicts.length > 0 ? (
                <div
                  data-testid="upstream-identity-conflicts-box"
                  className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border border-warning/60 bg-warning/10 p-3"
                >
                  <div className="flex items-center gap-1.5 font-semibold text-text">
                    <ShieldAlert className="h-4 w-4 shrink-0 text-warning" />
                    <span>
                      {t('templateUpstream.identitySectionTitle').replace('{count}', String(identityConflicts.length))}
                    </span>
                  </div>
                  <p className="text-text-muted">{t('templateUpstream.identitySectionGuidance')}</p>

                  <div className="flex flex-col gap-2">
                    {identityConflicts.map((conflict, idx) => (
                      <div
                        key={`${conflict.reason}-${conflict.originalName}-${idx}`}
                        className="flex flex-col gap-2 rounded-[var(--radius-sm)] border border-border bg-surface p-2.5"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="warning">{t(IDENTITY_REASON_KEYS[conflict.reason])}</Badge>
                          <span className="font-medium text-text">{conflict.originalName}</span>
                        </div>

                        <div className="flex flex-col gap-2">
                          {conflict.importedCardIds.map((importedCardId) => {
                            const importedDisplay = resolveImportedCardDisplay(
                              importedCardId,
                              conflict.originalName,
                              pendingUpdate.resolvedBody.embeddedCards,
                            );
                            const currentChoice = identitySelections[importedCardId];
                            const selectValue =
                              currentChoice === undefined
                                ? ''
                                : currentChoice === null
                                  ? IDENTITY_NEW_GROUP_SENTINEL
                                  : currentChoice;

                            return (
                              <div
                                key={importedCardId}
                                data-testid={`upstream-identity-item-${importedCardId}`}
                                className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border border-border/70 bg-surface-muted p-2 sm:flex-row sm:items-center sm:justify-between"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="truncate font-medium text-text">{importedDisplay.displayName}</div>
                                  <div className="truncate font-mono text-[11px] text-text-muted">
                                    {t('templateUpstream.identityInternalIdHint').replace(
                                      '{id}',
                                      importedDisplay.cardId,
                                    )}
                                  </div>
                                </div>
                                <select
                                  data-testid={`upstream-identity-select-${importedCardId}`}
                                  aria-label={importedDisplay.displayName}
                                  value={selectValue}
                                  disabled={readOnly || syncMutation.isPending}
                                  onChange={(event) => {
                                    const raw = event.target.value;
                                    setIdentitySelections((prev) => {
                                      const next = { ...prev };
                                      if (raw === '') {
                                        delete next[importedCardId];
                                      } else if (raw === IDENTITY_NEW_GROUP_SENTINEL) {
                                        next[importedCardId] = null;
                                      } else {
                                        next[importedCardId] = raw;
                                      }
                                      return next;
                                    });
                                  }}
                                  className="h-8 rounded-[var(--radius-sm)] border border-border bg-surface px-2 text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary/40 sm:w-60"
                                >
                                  <option value="">{t('templateUpstream.identityPlaceholder')}</option>
                                  <option value={IDENTITY_NEW_GROUP_SENTINEL}>
                                    {t('templateUpstream.identityNewGroupOption')}
                                  </option>
                                  {conflict.candidateCardIds.map((candidateId) => {
                                    const candidateDisplay = resolveCandidateCardDisplay(
                                      candidateId,
                                      template?.baseBody.embeddedCards,
                                    );
                                    return (
                                      <option key={candidateId} value={candidateId}>
                                        {candidateDisplay.displayName} ({candidateDisplay.cardId})
                                      </option>
                                    );
                                  })}
                                </select>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>

                  {identityValidation.duplicateTargetIds.length > 0 ? (
                    <div
                      role="alert"
                      data-testid="upstream-identity-duplicate-error"
                      className="rounded-[var(--radius-sm)] border border-danger/50 bg-danger/10 px-2.5 py-1.5 text-danger"
                    >
                      {t('templateUpstream.identityDuplicateError')}
                    </div>
                  ) : null}

                  {identityValidation.missingImportedIds.length > 0 ? (
                    <div data-testid="upstream-identity-missing-hint" className="text-text-muted">
                      {t('templateUpstream.identityMissingHint').replace(
                        '{count}',
                        String(identityValidation.missingImportedIds.length),
                      )}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* Overlay Replay Impact / Conflicts */}
              {pendingUpdate.conflicts.length > 0 ? (
                <div
                  role="alert"
                  data-testid="upstream-conflicts-box"
                  className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-danger/60 bg-danger/10 p-3"
                >
                  <div className="flex items-center gap-1.5 font-semibold text-danger">
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                    <span>
                      {t('templateUpstream.conflictsTitle').replace('{count}', String(pendingUpdate.conflicts.length))}
                    </span>
                  </div>
                  <p className="text-text">{t('templateUpstream.conflictsGuidance')}</p>
                  <ul className="flex flex-col gap-1.5">
                    {pendingUpdate.conflicts.map((conflict) => {
                      const actions = getAvailableOverlayActions(conflict, mappedTargetIds);
                      const currentChoice = overlaySelections[conflict.opIndex];
                      const selectValue =
                        currentChoice === 'keep' && actions.canKeep
                          ? 'keep'
                          : currentChoice === 'drop' && actions.canDrop
                            ? 'drop'
                            : '';
                      return (
                        <li
                          key={`${conflict.opIndex}-${conflict.targetId}-${conflict.reason}`}
                          data-testid={`upstream-conflict-item-${conflict.opIndex}`}
                          className="flex flex-col gap-2 rounded-[var(--radius-sm)] border border-danger/30 bg-surface px-2.5 py-2 text-text sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0 flex-1">
                            <span className="font-medium">{conflict.targetId}</span>
                            <span className="text-text-muted"> ({conflict.reason}) — </span>
                            <span>{conflict.message}</span>
                            {actions.hasRetargetOnly ? (
                              <p className="mt-1 text-[11px] text-text-muted">
                                {t('templateUpstream.overlayRetargetHint')}
                              </p>
                            ) : null}
                          </div>
                          {actions.canKeep || actions.canDrop ? (
                            <select
                              data-testid={`upstream-conflict-select-${conflict.opIndex}`}
                              aria-label={conflict.targetId}
                              value={selectValue}
                              disabled={readOnly || syncMutation.isPending}
                              onChange={(event) => {
                                const raw = event.target.value;
                                setOverlaySelections((prev) => {
                                  const next = { ...prev };
                                  if (raw === 'keep' || raw === 'drop') {
                                    next[conflict.opIndex] = raw;
                                  } else {
                                    delete next[conflict.opIndex];
                                  }
                                  return next;
                                });
                              }}
                              className="h-8 shrink-0 rounded-[var(--radius-sm)] border border-border bg-surface px-2 text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary/40 sm:w-52"
                            >
                              <option value="">{t('templateUpstream.overlayActionPlaceholder')}</option>
                              {actions.canKeep ? (
                                <option value="keep">
                                  {actions.keepViaIdentityMap
                                    ? t('templateUpstream.overlayActionKeepMapped')
                                    : t('templateUpstream.overlayActionKeep')}
                                </option>
                              ) : null}
                              {actions.canDrop ? (
                                <option value="drop">{t('templateUpstream.overlayActionDrop')}</option>
                              ) : null}
                            </select>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                  {overlayValidation.missingOpIndices.length > 0 ? (
                    <div data-testid="upstream-overlay-missing-hint" className="text-text">
                      {t('templateUpstream.overlayMissingHint').replace(
                        '{count}',
                        String(overlayValidation.missingOpIndices.length),
                      )}
                    </div>
                  ) : null}
                </div>
              ) : identityConflicts.length === 0 ? (
                <div
                  data-testid="upstream-no-conflicts-box"
                  className="flex items-center gap-2 rounded-[var(--radius-md)] border border-success/40 bg-success/10 p-3 text-text"
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />
                  <span>{t('templateUpstream.noConflictsNotice').replace('{count}', String(modificationCount))}</span>
                </div>
              ) : null}

              {syncMutation.isError ? (
                <div
                  role="alert"
                  data-testid="upstream-sync-error"
                  className="rounded-[var(--radius-sm)] border border-danger/50 bg-danger/10 px-3 py-2 text-danger"
                >
                  {formatApiError(syncMutation.error, locale)}
                </div>
              ) : null}
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" disabled={syncMutation.isPending} onClick={closeSyncDialog}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              variant="primary"
              data-testid="upstream-sync-confirm-btn"
              disabled={!canConfirmSync}
              onClick={() => {
                if (canConfirmSync) syncMutation.mutate();
              }}
            >
              {syncMutation.isPending ? t('templateUpstream.syncingBtn') : t('templateUpstream.syncConfirmBtn')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
