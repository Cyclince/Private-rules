import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Filter,
  Layers,
  Link2Off,
  Plus,
  Search,
  ShieldAlert,
  Split,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { buildTemplateCardMap, resolveTemplateCards } from '../../../domain/templates/model';
import type { PolicyRef } from '../../../shared/schemas/card';
import type { TemplateBody, TemplateRecord } from '../../../shared/schemas/template';
import { useI18n, type MessageKey } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import {
  cardsListQueryOptions,
  invalidatePublications,
  invalidateTemplates,
  rulesetsListQueryOptions,
  templateDetailQueryOptions,
} from '../../lib/query';
import { isDraftDifferentFromServer, loadTemplateDraft } from '../../lib/template-drafts';
import { useToast } from '../../lib/toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent } from '../ui/card';
import { Input } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Switch } from '../ui/switch';
import { InsertRulesetDialog } from './InsertRulesetDialog';
import {
  buildCardEnabledOverlay,
  buildDefaultCandidateOverlay,
  buildWorkbenchRows,
  filterWorkbenchRows,
  getValidCandidatesForCard,
  serializePolicyRefKey,
  summarizeMatcher,
  type MatcherSummary,
  type WorkbenchFragmentRow,
  type WorkbenchMainRow,
} from './community-routing-helpers';

type CommunityRoutingWorkbenchProps = {
  templateId: string;
  readOnly: boolean;
  hasUnsavedChanges?: boolean;
};

function formatPolicyRefLabel(
  ref: PolicyRef,
  resolvedBody: TemplateBody,
  cardNameById: ReadonlyMap<string, string>,
  t: (key: MessageKey) => string,
): string {
  switch (ref.kind) {
    case 'builtin':
      if (ref.id === 'DIRECT') return `${t('wizard.route.direct')} (DIRECT)`;
      if (ref.id === 'REJECT') return `${t('wizard.route.reject')} (REJECT)`;
      return 'REJECT-DROP';
    case 'card':
      return cardNameById.get(ref.cardId) ?? ref.cardId;
    case 'pool': {
      const pool = (resolvedBody.pools ?? []).find((p) => p.id === ref.poolId);
      if (pool) return pool.name;
      const legacy = (resolvedBody.regionGroups ?? []).find((g) => g.id === ref.poolId);
      return legacy?.name ?? ref.poolId;
    }
    case 'region': {
      const region = (resolvedBody.regionGroups ?? []).find((g) => g.id === ref.regionGroupId);
      if (region) return region.name;
      const pool = (resolvedBody.pools ?? []).find((p) => p.id === ref.regionGroupId);
      return pool?.name ?? ref.regionGroupId;
    }
    case 'slot': {
      const slot = resolvedBody.slots.find((s) => s.id === ref.slotId);
      return slot?.name ?? ref.slotId;
    }
  }
}

function renderMatcherRow(
  summary: MatcherSummary,
  index: number,
  t: (key: MessageKey) => string,
  rulesetNameById?: ReadonlyMap<string, string>,
) {
  const titleText =
    summary.kind === 'inline'
      ? t('communityRouting.matcherInlineCount').replace('{count}', String(summary.inlineCount ?? 0))
      : summary.kind === 'ruleset'
        ? (rulesetNameById?.get(summary.title) ?? summary.title)
        : summary.title;

  return (
    <li
      key={`${summary.kind}:${index}`}
      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-border/70 bg-bg px-2.5 py-1.5 text-xs"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
          {summary.badge}
        </Badge>
        <span className="truncate font-medium text-text">{titleText}</span>
        {summary.detail ? <span className="truncate text-text-muted">{summary.detail}</span> : null}
      </div>
    </li>
  );
}

/**
 * Community template routing workbench (L1 enable/disable + L2 default candidate
 * selection + ruleOnly fragment light rows). Mutates `overlay` only; never alters
 * `baseBody` or global `app_cards`.
 */
export function CommunityRoutingWorkbench({
  templateId,
  readOnly,
  hasUnsavedChanges = false,
}: CommunityRoutingWorkbenchProps) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const detailQuery = useQuery(templateDetailQueryOptions(templateId));
  const cardsQuery = useQuery(cardsListQueryOptions({ limit: 200 }));

  const [search, setSearch] = useState('');
  const [enabledOnly, setEnabledOnly] = useState(false);
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [hasStoredDraft, setHasStoredDraft] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [insertDialogOpen, setInsertDialogOpen] = useState(false);

  const serverTemplate = detailQuery.data?.template;
  const resolvedBody = detailQuery.data?.resolvedBody;
  const globalCards = useMemo(() => cardsQuery.data?.cards ?? [], [cardsQuery.data?.cards]);

  useEffect(() => {
    if (!serverTemplate) {
      setHasStoredDraft(false);
      return;
    }
    let cancelled = false;
    void loadTemplateDraft(serverTemplate.id)
      .then((draft) => {
        if (cancelled) return;
        setHasStoredDraft(Boolean(draft && isDraftDifferentFromServer(draft, serverTemplate)));
      })
      .catch(() => {
        if (!cancelled) setHasStoredDraft(false);
      });
    return () => {
      cancelled = true;
    };
  }, [serverTemplate]);

  const resolvedTemplate = useMemo(() => {
    if (!resolvedBody) return null;
    return resolveTemplateCards(resolvedBody, globalCards);
  }, [globalCards, resolvedBody]);

  const hasRulesetMatcher = useMemo(
    () =>
      Boolean(resolvedTemplate?.cards.some((c) => c.effective.matchers.some((matcher) => matcher.kind === 'ruleset'))),
    [resolvedTemplate],
  );
  const rulesetsQuery = useQuery({
    ...rulesetsListQueryOptions(),
    enabled: hasRulesetMatcher || insertDialogOpen,
  });
  const rulesetNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const cat of rulesetsQuery.data?.data.categories ?? []) {
      map.set(cat.id, cat.name);
    }
    return map;
  }, [rulesetsQuery.data?.data.categories]);

  const cardNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const card of resolvedTemplate?.cards ?? []) {
      map.set(card.cardId, card.effective.name);
    }
    return map;
  }, [resolvedTemplate]);

  const allRows = useMemo(() => {
    if (!resolvedTemplate || !resolvedBody || !serverTemplate) return [];
    return buildWorkbenchRows(resolvedTemplate.cards, resolvedBody, serverTemplate.overlay);
  }, [resolvedBody, resolvedTemplate, serverTemplate]);

  const filteredRows = useMemo(
    () => filterWorkbenchRows(allRows, { search, enabledOnly, modifiedOnly }),
    [allRows, enabledOnly, modifiedOnly, search],
  );

  const toggleMutation = useMutation({
    mutationFn: async (input: { cardId: string; enabled: boolean; cardName: string }) => {
      const latest = await queryClient.fetchQuery({
        ...templateDetailQueryOptions(templateId),
        staleTime: 0,
      });
      const latestResolved = resolveTemplateCards(latest.resolvedBody, globalCards);
      const latestCard = latestResolved.cards.find((c) => c.cardId === input.cardId);
      if (!latestCard || latestCard.effective.ruleOnly) {
        throw new Error('STALE_CARD');
      }
      const nextOverlay = buildCardEnabledOverlay(latest.template.overlay, input.cardId, input.enabled);
      return readApiJson<{ template: TemplateRecord }>(
        await api.api.templates[':id'].$patch({
          param: { id: templateId },
          json: {
            overlay: nextOverlay,
            note: input.enabled ? `启用 ${input.cardName}` : `停用 ${input.cardName}`,
            expectedUpdatedAt: latest.template.updatedAt,
          },
        }),
      );
    },
    onSuccess: async () => {
      setSaveError(null);
      await Promise.all([invalidateTemplates(queryClient, templateId), invalidatePublications(queryClient)]);
      notify({ title: t('communityRouting.savedToast'), variant: 'success' });
    },
    onError: (err, variables) => {
      if (err instanceof Error && err.message === 'STALE_CARD') {
        const message = t('communityRouting.staleCardError');
        setSaveError(message);
        void invalidateTemplates(queryClient, templateId);
        notify({ title: message, variant: 'danger' });
        return;
      }
      const detail = formatApiError(err, locale);
      const actionLabel = variables.enabled
        ? t('communityRouting.actionEnable').replace('{name}', variables.cardName)
        : t('communityRouting.actionDisable').replace('{name}', variables.cardName);
      const message = `${actionLabel}: ${detail}`;
      setSaveError(message);
      notify({ title: message, variant: 'danger' });
    },
  });

  const defaultCandidateMutation = useMutation({
    mutationFn: async (input: { cardId: string; selectedKey: string; cardName: string }) => {
      const latest = await queryClient.fetchQuery({
        ...templateDetailQueryOptions(templateId),
        staleTime: 0,
      });
      const latestResolved = resolveTemplateCards(latest.resolvedBody, globalCards);
      const latestCardById = new Map(latestResolved.cards.map((c) => [c.cardId, c]));
      const latestCard = latestCardById.get(input.cardId);
      if (!latestCard || latestCard.effective.ruleOnly) {
        throw new Error('STALE_CANDIDATE');
      }
      const validLatestCandidates = getValidCandidatesForCard(latestCard, latest.resolvedBody, latestCardById);
      if (!validLatestCandidates.some((c) => serializePolicyRefKey(c) === input.selectedKey)) {
        throw new Error('STALE_CANDIDATE');
      }

      const latestCardMap = buildTemplateCardMap(latest.resolvedBody, globalCards);
      const latestBaseCard = latestCardMap.get(input.cardId);
      const latestRef = latest.resolvedBody.cards.find((c) => c.cardId === input.cardId);
      const rawCandidates =
        latestRef?.overrides?.group?.candidates ??
        latestBaseCard?.group.candidates ??
        latestCard.effective.group.candidates;

      const nextOverlay = buildDefaultCandidateOverlay(
        latest.template.overlay,
        input.cardId,
        rawCandidates,
        input.selectedKey,
      );
      if (!nextOverlay) {
        return null;
      }

      return readApiJson<{ template: TemplateRecord }>(
        await api.api.templates[':id'].$patch({
          param: { id: templateId },
          json: {
            overlay: nextOverlay,
            note: `调整 ${input.cardName} 默认去向`,
            expectedUpdatedAt: latest.template.updatedAt,
          },
        }),
      );
    },
    onSuccess: async (result) => {
      if (!result) return;
      setSaveError(null);
      await Promise.all([invalidateTemplates(queryClient, templateId), invalidatePublications(queryClient)]);
      notify({ title: t('communityRouting.savedToast'), variant: 'success' });
    },
    onError: (err, variables) => {
      if (err instanceof Error && err.message === 'STALE_CANDIDATE') {
        const message = t('communityRouting.staleCandidateError');
        setSaveError(message);
        void invalidateTemplates(queryClient, templateId);
        notify({ title: message, variant: 'danger' });
        return;
      }
      const detail = formatApiError(err, locale);
      const actionLabel = t('communityRouting.actionDefaultRoute').replace('{name}', variables.cardName);
      const message = `${actionLabel}: ${detail}`;
      setSaveError(message);
      notify({ title: message, variant: 'danger' });
    },
  });

  const isPending = toggleMutation.isPending || defaultCandidateMutation.isPending;
  const dirtyBlocked = hasUnsavedChanges || hasStoredDraft;
  const writeBlocked = readOnly || dirtyBlocked || isPending;

  const toggleExpand = (cardId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  };

  if (detailQuery.isLoading && !detailQuery.data) {
    return (
      <div className="flex flex-col gap-3" data-testid="community-routing-loading">
        <div className="h-12 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />
        <div className="h-64 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
      </div>
    );
  }

  if (detailQuery.isError || !resolvedBody || !serverTemplate) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2.5 py-6 text-sm text-danger">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{detailQuery.error ? formatApiError(detailQuery.error, locale) : t('templates.editorNotFound')}</span>
        </CardContent>
      </Card>
    );
  }

  const renderMainRow = (row: WorkbenchMainRow) => {
    const { card, matcherCount, isCandidateOnly, validCandidates, defaultCandidateKey, modified } = row;
    const expanded = expandedIds.has(card.cardId);

    return (
      <div
        key={card.cardId}
        data-testid={`community-card-row-${card.cardId}`}
        data-enabled={card.enabled ? 'true' : 'false'}
        className={`rounded-[var(--radius-md)] border border-border bg-surface transition-colors ${
          !card.enabled ? 'opacity-70' : ''
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-expanded={expanded}
              aria-label={expanded ? t('communityRouting.collapseSources') : t('communityRouting.expandSources')}
              data-testid={`community-card-expand-${card.cardId}`}
              className="h-7 w-7 shrink-0"
              onClick={() => toggleExpand(card.cardId)}
            >
              {expanded ? (
                <ChevronDown className="h-4 w-4 text-text-muted" />
              ) : (
                <ChevronRight className="h-4 w-4 text-text-muted" />
              )}
            </Button>

            <span data-testid={`community-card-name-${card.cardId}`} className="truncate text-sm font-medium text-text">
              {card.effective.name}
            </span>

            {isCandidateOnly ? (
              <Badge variant="outline" data-testid={`community-card-candidate-only-${card.cardId}`}>
                {t('communityRouting.candidateOnly')}
              </Badge>
            ) : (
              <Badge variant="default" data-testid={`community-card-rule-count-${card.cardId}`}>
                {t('communityRouting.ruleSourceCount').replace('{count}', String(matcherCount))}
              </Badge>
            )}

            {modified ? (
              <Badge variant="outline" data-testid={`community-card-modified-${card.cardId}`}>
                {t('communityRouting.modifiedBadge')}
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {validCandidates.length > 1 ? (
              <Select
                value={defaultCandidateKey ?? undefined}
                disabled={writeBlocked}
                onValueChange={(value) => {
                  if (writeBlocked || value === defaultCandidateKey) return;
                  defaultCandidateMutation.mutate({
                    cardId: card.cardId,
                    selectedKey: value,
                    cardName: card.effective.name,
                  });
                }}
              >
                <SelectTrigger
                  aria-label={t('communityRouting.defaultRouteAria').replace('{name}', card.effective.name)}
                  data-testid={`community-card-route-${card.cardId}`}
                  className="h-8 min-w-[140px] max-w-[220px] text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {validCandidates.map((candidate) => {
                    const key = serializePolicyRefKey(candidate);
                    return (
                      <SelectItem
                        key={key}
                        value={key}
                        data-testid={`community-card-route-option-${card.cardId}-${key}`}
                      >
                        {formatPolicyRefLabel(candidate, resolvedBody, cardNameById, t)}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            ) : validCandidates[0] ? (
              <Badge variant="outline" data-testid={`community-card-route-fixed-${card.cardId}`}>
                {formatPolicyRefLabel(validCandidates[0], resolvedBody, cardNameById, t)}
              </Badge>
            ) : null}

            <Switch
              checked={card.enabled}
              disabled={writeBlocked}
              aria-label={t('communityRouting.toggleCardAria').replace('{name}', card.effective.name)}
              data-testid={`community-card-toggle-${card.cardId}`}
              onCheckedChange={(checked) => {
                if (writeBlocked) return;
                toggleMutation.mutate({
                  cardId: card.cardId,
                  enabled: checked,
                  cardName: card.effective.name,
                });
              }}
            />
          </div>
        </div>

        {expanded ? (
          <div
            data-testid={`community-card-details-${card.cardId}`}
            className="border-t border-border/70 bg-surface-muted/40 px-4 py-2.5"
          >
            {isCandidateOnly ? (
              <p className="text-xs text-text-muted">{t('communityRouting.candidateOnlyDesc')}</p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {card.effective.matchers.map((matcher, idx) => renderMatcherRow(summarizeMatcher(matcher), idx, t))}
              </ul>
            )}
          </div>
        ) : null}
      </div>
    );
  };

  const renderFragmentRow = (row: WorkbenchFragmentRow) => {
    const {
      card,
      targetCardId,
      targetCard,
      targetMissing,
      disabledByMain,
      effectivelyDisabled,
      matcherCount,
      isUserRule,
    } = row;
    const expanded = expandedIds.has(card.cardId);

    const titleText = isUserRule
      ? targetMissing
        ? t('communityRouting.userRuleMissingTarget').replace('{name}', card.effective.name)
        : t('communityRouting.userRuleFragmentTitle')
            .replace('{name}', card.effective.name)
            .replace('{target}', targetCard!.effective.name)
      : targetMissing
        ? targetCardId
          ? t('communityRouting.fragmentMissingTargetWithId')
              .replace('{target}', targetCardId)
              .replace('{count}', String(matcherCount))
          : t('communityRouting.fragmentMissingTarget').replace('{count}', String(matcherCount))
        : t('communityRouting.fragmentTitle')
            .replace('{target}', targetCard!.effective.name)
            .replace('{count}', String(matcherCount));

    return (
      <div
        key={card.cardId}
        data-testid={`community-fragment-row-${card.cardId}`}
        data-target-missing={targetMissing ? 'true' : 'false'}
        data-disabled-by-main={disabledByMain ? 'true' : 'false'}
        data-effectively-disabled={effectivelyDisabled ? 'true' : 'false'}
        className={`rounded-[var(--radius-md)] border border-dashed border-border bg-surface-muted/50 transition-colors ${
          effectivelyDisabled ? 'opacity-60' : ''
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-expanded={expanded}
              aria-label={expanded ? t('communityRouting.collapseSources') : t('communityRouting.expandSources')}
              data-testid={`community-fragment-expand-${card.cardId}`}
              className="h-6 w-6 shrink-0"
              onClick={() => toggleExpand(card.cardId)}
            >
              {expanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-text-muted" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-text-muted" />
              )}
            </Button>

            {targetMissing ? (
              <Link2Off className="h-3.5 w-3.5 shrink-0 text-danger" />
            ) : (
              <Split className="h-3.5 w-3.5 shrink-0 text-text-muted" />
            )}

            <span data-testid={`community-fragment-title-${card.cardId}`} className="truncate font-medium text-text">
              {titleText}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {isUserRule ? (
              <Badge variant="default" data-testid={`community-fragment-my-rule-${card.cardId}`}>
                {t('communityRouting.myRuleBadge')}
              </Badge>
            ) : null}
            {targetMissing ? (
              <Badge variant="danger" data-testid={`community-fragment-status-${card.cardId}`}>
                {t('communityRouting.fragmentStatusMissing')}
              </Badge>
            ) : disabledByMain ? (
              <Badge variant="outline" data-testid={`community-fragment-status-${card.cardId}`}>
                {t('communityRouting.fragmentStatusMainDisabled')}
              </Badge>
            ) : !card.enabled ? (
              <Badge variant="outline" data-testid={`community-fragment-status-${card.cardId}`}>
                {t('common.disabled')}
              </Badge>
            ) : null}
          </div>
        </div>

        {expanded ? (
          <div
            data-testid={`community-fragment-details-${card.cardId}`}
            className="border-t border-border/70 bg-bg/60 px-4 py-2"
          >
            <ul className="flex flex-col gap-1.5">
              {card.effective.matchers.map((matcher, idx) =>
                renderMatcherRow(summarizeMatcher(matcher), idx, t, rulesetNameById),
              )}
            </ul>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div data-testid="community-routing-workbench" className="flex flex-col gap-3">
      {dirtyBlocked ? (
        <div
          role="status"
          data-testid="community-routing-dirty-banner"
          className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning bg-surface-muted px-3.5 py-2.5 text-xs text-text"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <span>{t('communityRouting.dirtyWriteBlocked')}</span>
        </div>
      ) : null}

      {saveError ? (
        <div
          role="alert"
          data-testid="community-routing-save-error"
          className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-danger bg-surface-muted px-3.5 py-2.5 text-xs text-danger"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{saveError}</span>
          </div>
          <Button type="button" size="sm" variant="ghost" onClick={() => setSaveError(null)}>
            {t('common.close')}
          </Button>
        </div>
      ) : null}

      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border bg-surface px-3.5 py-2.5">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('communityRouting.searchPlaceholder')}
            data-testid="community-routing-search"
            className="h-8 pl-8 text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={enabledOnly ? 'primary' : 'outline'}
            aria-pressed={enabledOnly}
            data-testid="community-routing-filter-enabled"
            onClick={() => setEnabledOnly((v) => !v)}
          >
            <Filter className="h-3.5 w-3.5" />
            <span>{t('communityRouting.filterEnabled')}</span>
          </Button>

          <Button
            type="button"
            size="sm"
            variant={modifiedOnly ? 'primary' : 'outline'}
            aria-pressed={modifiedOnly}
            data-testid="community-routing-filter-modified"
            onClick={() => setModifiedOnly((v) => !v)}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>{t('communityRouting.filterModified')}</span>
          </Button>

          <span className="text-xs text-text-muted" data-testid="community-routing-count">
            {t('communityRouting.countSummary')
              .replace('{shown}', String(filteredRows.length))
              .replace('{total}', String(allRows.length))}
          </span>

          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={writeBlocked}
            data-testid="community-insert-ruleset-btn"
            onClick={() => setInsertDialogOpen(true)}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('communityRouting.insertRulesetBtn')}</span>
          </Button>
        </div>
      </div>

      {/* Priority-ordered routing list */}
      {filteredRows.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-xs text-text-muted" data-testid="community-routing-empty">
            {t('communityRouting.emptyFiltered')}
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col gap-2" data-testid="community-routing-list">
          {filteredRows.map((row) => (row.kind === 'fragment' ? renderFragmentRow(row) : renderMainRow(row)))}
        </div>
      )}

      {resolvedTemplate ? (
        <InsertRulesetDialog
          open={insertDialogOpen}
          onOpenChange={setInsertDialogOpen}
          templateId={templateId}
          resolvedBody={resolvedBody}
          resolvedCards={resolvedTemplate.cards}
          globalCards={globalCards}
          readOnly={readOnly}
          dirtyBlocked={dirtyBlocked}
        />
      ) : null}
    </div>
  );
}
