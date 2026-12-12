import { getNormalizedBodyPools } from '../../../domain/templates/pools';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Filter,
  Layers,
  Link2Off,
  Puzzle,
  Search,
  ShieldAlert,
  Split,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { resolveTemplateCards } from '../../../domain/templates/model';
import type { PolicyRef } from '../../../shared/schemas/card';
import type { TemplateBody } from '../../../shared/schemas/template';
import type { QuickObjectSelection } from './TemplateQuickEditDialog';
import { useI18n, type MessageKey } from '../../i18n';
import { checkModuleToggleConflict } from '../../lib/module-checks';
import { rulesetsListQueryOptions } from '../../lib/query';
import { BlockIcon } from '../blocks/BlockIcon';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Input } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Switch } from '../ui/switch';
import { groupTemplateCardsBySource, type CardSourceSection } from './card-source-groups';
import {
  collectModifiedCardIds,
  getValidCandidatesForCard,
  isUserRulesetFragment,
  reorderCandidatesForDefault,
  serializePolicyRefKey,
  summarizeMatcher,
  type MatcherSummary,
} from './community-routing-helpers';
import { buildSimpleModuleItems } from './simple-mode-helpers';
import type { TemplateWorkspace } from './useTemplateWorkspace';

type TemplateSimpleModePanelProps = {
  workspace: TemplateWorkspace;
  readOnly: boolean;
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
      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-border/70 bg-surface px-2.5 py-1.5 text-xs"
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
 * Simple mode view (C1): operates on the shared `workspace` draft via standard
 * `overlay` ops (`setCardEnabled`, `setModule`), preserving upstream `baseBody`
 * and never displaying fragment rule IDs as group names.
 */
export function TemplateSimpleModePanel({
  workspace,
  readOnly,
  onOpenQuickEdit,
}: TemplateSimpleModePanelProps & { onOpenQuickEdit: (selection: QuickObjectSelection) => void }) {
  const { t } = useI18n();
  const [moduleBlockedReason, setModuleBlockedReason] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [enabledOnly, setEnabledOnly] = useState(false);
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const resolvedBody = workspace.resolvedBody;
  const externalSourceLabel =
    workspace.serverTemplate?.upstreamMeta?.sourceName?.trim() || workspace.serverTemplate?.name;

  const resolvedCards = useMemo(
    () => (resolvedBody ? resolveTemplateCards(resolvedBody, workspace.cards).cards : []),
    [resolvedBody, workspace.cards],
  );
  const resolvedCardById = useMemo(() => new Map(resolvedCards.map((card) => [card.cardId, card])), [resolvedCards]);
  const cardNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const card of resolvedCards) {
      map.set(card.cardId, card.effective.name);
    }
    return map;
  }, [resolvedCards]);
  const modifiedIds = useMemo(
    () => (resolvedBody ? collectModifiedCardIds(workspace.overlay, resolvedCards) : new Set<string>()),
    [resolvedBody, resolvedCards, workspace.overlay],
  );

  const hasRulesetMatcher = useMemo(
    () => resolvedCards.some((c) => c.effective.matchers.some((matcher) => matcher.kind === 'ruleset')),
    [resolvedCards],
  );
  const rulesetsQuery = useQuery({
    ...rulesetsListQueryOptions(),
    enabled: hasRulesetMatcher,
  });
  const rulesetNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const cat of rulesetsQuery.data?.data.categories ?? []) {
      map.set(cat.id, cat.name);
    }
    return map;
  }, [rulesetsQuery.data?.data.categories]);

  const { sections, orphanFragments } = useMemo(() => {
    if (!resolvedBody) return { sections: [], orphanFragments: [] };
    return groupTemplateCardsBySource({
      body: resolvedBody,
      cardMap: workspace.cardMap,
      externalSourceLabel,
      fragmentFallbackLabel: t('templateDetail.simpleFragmentFallback'),
    });
  }, [externalSourceLabel, resolvedBody, t, workspace.cardMap]);

  const [collapsedSources, setCollapsedSources] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setCollapsedSources((prev) => {
      const next: Record<string, boolean> = {};
      for (const sec of sections) {
        next[sec.sourceKey] = sec.sourceKey in prev ? prev[sec.sourceKey] : sec.defaultCollapsed;
      }
      return next;
    });
  }, [sections]);

  const toggleSourceSection = (sourceKey: string, defaultCollapsed: boolean) => {
    setCollapsedSources((prev) => ({
      ...prev,
      [sourceKey]: !(prev[sourceKey] ?? defaultCollapsed),
    }));
  };

  const toggleExpand = (cardId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  };

  const sourceSectionTitle = (sec: CardSourceSection): string => {
    if (sec.source === 'embedded') {
      return sec.externalLabel
        ? t('templateDetail.sourceExternalNamed').replace('{name}', sec.externalLabel)
        : t('templateDetail.sourceExternal');
    }
    if (sec.source === 'user') return t('templateDetail.sourceUser');
    return t('templateDetail.sourceBuiltin');
  };

  const normalizedQuery = search.trim().toLowerCase();
  const hasActiveFilter = Boolean(normalizedQuery || enabledOnly || modifiedOnly);

  const filteredSections = useMemo(() => {
    return sections
      .map((section) => {
        const items = section.items
          .map((item) => {
            const displayName = resolvedCardById.get(item.cardId)?.effective.name ?? item.label;
            const filteredFragments = item.fragments.filter((frag) => {
              if (enabledOnly && (!item.enabled || !frag.enabled)) return false;
              if (modifiedOnly && !modifiedIds.has(frag.cardId) && !modifiedIds.has(item.cardId)) return false;
              if (normalizedQuery) {
                const selfMatch =
                  frag.label.toLowerCase().includes(normalizedQuery) ||
                  frag.cardId.toLowerCase().includes(normalizedQuery);
                const parentMatch =
                  displayName.toLowerCase().includes(normalizedQuery) ||
                  item.cardId.toLowerCase().includes(normalizedQuery);
                if (!selfMatch && !parentMatch) return false;
              }
              return true;
            });

            if (enabledOnly && !item.enabled) return null;
            if (modifiedOnly && !modifiedIds.has(item.cardId) && filteredFragments.length === 0) return null;
            if (normalizedQuery) {
              const selfMatch =
                displayName.toLowerCase().includes(normalizedQuery) ||
                item.cardId.toLowerCase().includes(normalizedQuery);
              if (!selfMatch && filteredFragments.length === 0) return null;
            }
            return { ...item, fragments: filteredFragments };
          })
          .filter((item): item is NonNullable<typeof item> => item !== null);
        return { ...section, items };
      })
      .filter((section) => section.items.length > 0);
  }, [enabledOnly, modifiedIds, modifiedOnly, normalizedQuery, resolvedCardById, sections]);

  const filteredOrphanFragments = useMemo(() => {
    return orphanFragments.filter((frag) => {
      if (enabledOnly) return false;
      if (modifiedOnly && !modifiedIds.has(frag.cardId)) return false;
      if (normalizedQuery) {
        return (
          frag.label.toLowerCase().includes(normalizedQuery) ||
          frag.cardId.toLowerCase().includes(normalizedQuery) ||
          frag.targetCardId.toLowerCase().includes(normalizedQuery)
        );
      }
      return true;
    });
  }, [enabledOnly, modifiedIds, modifiedOnly, normalizedQuery, orphanFragments]);

  const moduleItems = useMemo(() => {
    if (!resolvedBody) return [];
    return buildSimpleModuleItems(resolvedBody);
  }, [resolvedBody]);

  if (!resolvedBody) return null;

  const effectiveReadOnly = readOnly || workspace.isSaving || workspace.hasInvalidCode;

  const handleToggleCard = (cardId: string, enabled: boolean) => {
    if (effectiveReadOnly) return;
    workspace.applyOp({ op: 'setCardEnabled', cardId, enabled });
  };

  const handleDefaultCandidateChange = (cardId: string, selectedKey: string) => {
    if (effectiveReadOnly) return;
    const resolvedCard = resolvedCardById.get(cardId);
    if (!resolvedCard) return;
    const embedded = (resolvedBody.embeddedCards ?? []).find((c) => c.id === cardId);
    const baseCard = embedded ?? workspace.cardMap.get(cardId);
    const ref = resolvedBody.cards.find((c) => c.cardId === cardId);
    const rawCandidates =
      ref?.overrides?.group?.candidates ?? baseCard?.group.candidates ?? resolvedCard.effective.group.candidates;
    const nextCandidates = reorderCandidatesForDefault(rawCandidates, selectedKey);
    if (!nextCandidates) return;
    workspace.applyOp({
      op: 'setCardOverride',
      cardId,
      overrides: {
        group: {
          candidates: nextCandidates,
        },
      },
    });
  };

  const handleToggleModule = (moduleId: string, nextEnabled: boolean) => {
    if (effectiveReadOnly) return;
    const check = checkModuleToggleConflict(resolvedBody.modules, moduleId, nextEnabled);
    if (!check.allowed) {
      setModuleBlockedReason(check.reason ?? t('templates.editorModuleConflictFallback'));
      return;
    }
    setModuleBlockedReason(null);
    workspace.applyOp({ op: 'setModule', moduleId, enabled: nextEnabled });
  };

  return (
    <div data-testid="template-simple-mode-panel" className="flex flex-col gap-4">
      {!effectiveReadOnly ? (
        <div className="flex flex-wrap gap-2" data-testid="workbench-simple-add">
          {(['source', 'group', 'pool', 'module'] as const).map((kind) => (
            <Button
              type="button"
              variant="outline"
              size="sm"
              key={kind}
              onClick={() => onOpenQuickEdit({ kind })}
              data-testid={`workbench-add-${kind}`}
            >
              {t('workbench.add')} {t(`workbench.${kind}`)}
            </Button>
          ))}
        </div>
      ) : null}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Layers className="h-4 w-4 text-primary" />
            <span>{t('templateDetail.simpleCardsTitle')}</span>
          </CardTitle>
          <CardDescription>{t('templateDetail.simpleCardsDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {sections.length > 0 || orphanFragments.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border/80 bg-surface-muted/30 px-3 py-2">
              <div className="relative min-w-[180px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('communityRouting.searchPlaceholder')}
                  data-testid="simple-mode-search"
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={enabledOnly ? 'primary' : 'outline'}
                  aria-pressed={enabledOnly}
                  data-testid="simple-mode-filter-enabled"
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
                  data-testid="simple-mode-filter-modified"
                  onClick={() => setModifiedOnly((v) => !v)}
                >
                  <Layers className="h-3.5 w-3.5" />
                  <span>{t('communityRouting.filterModified')}</span>
                </Button>
              </div>
            </div>
          ) : null}

          {sections.length === 0 && orphanFragments.length === 0 ? (
            <p className="py-6 text-center text-sm text-text-muted">{t('templateDetail.simpleCardsEmpty')}</p>
          ) : filteredSections.length === 0 && filteredOrphanFragments.length === 0 ? (
            <p data-testid="simple-mode-filtered-empty" className="py-6 text-center text-sm text-text-muted">
              {hasActiveFilter ? t('communityRouting.emptyFiltered') : t('templateDetail.simpleCardsEmpty')}
            </p>
          ) : (
            <div className="flex flex-col gap-3" data-testid="simple-mode-source-sections">
              {filteredSections.map((section) => {
                const isCollapsed = collapsedSources[section.sourceKey] ?? section.defaultCollapsed;
                return (
                  <section
                    key={section.sourceKey}
                    data-testid={`simple-source-section-${section.sourceKey}`}
                    className="rounded-[var(--radius-md)] border border-border/80 bg-surface-muted/20"
                  >
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      data-testid={`simple-source-toggle-${section.sourceKey}`}
                      onClick={() => toggleSourceSection(section.sourceKey, section.defaultCollapsed)}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold text-text hover:bg-surface-muted/50"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        {isCollapsed ? (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                        )}
                        <span className="truncate">{sourceSectionTitle(section)}</span>
                      </div>
                      <Badge variant="outline" className="shrink-0 text-[10px]">
                        {section.items.length}
                      </Badge>
                    </button>

                    {!isCollapsed ? (
                      <div className="grid grid-cols-1 gap-2.5 border-t border-border/60 p-2.5 md:grid-cols-2">
                        {section.items.map((item) => {
                          const resolvedCard = resolvedCardById.get(item.cardId);
                          const displayName = resolvedCard?.effective.name ?? item.label;
                          const validCandidates = resolvedCard
                            ? getValidCandidatesForCard(resolvedCard, resolvedBody, resolvedCardById)
                            : [];
                          const defaultCandidateKey = validCandidates[0]
                            ? serializePolicyRefKey(validCandidates[0])
                            : null;
                          const matchers = resolvedCard?.effective.matchers ?? item.def?.matchers ?? [];
                          const expanded = expandedIds.has(item.cardId);
                          const isModified = modifiedIds.has(item.cardId);

                          return (
                            <div
                              key={item.cardId}
                              data-testid={`simple-mode-card-${item.cardId}`}
                              data-enabled={item.enabled ? 'true' : 'false'}
                              className={`flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-bg p-3 ${
                                !item.enabled ? 'opacity-75' : ''
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex min-w-0 flex-1 items-start gap-1.5">
                                  <Button
                                    type="button"
                                    size="icon"
                                    variant="ghost"
                                    aria-expanded={expanded}
                                    aria-label={
                                      expanded
                                        ? t('communityRouting.collapseSources')
                                        : t('communityRouting.expandSources')
                                    }
                                    data-testid={`simple-mode-card-expand-${item.cardId}`}
                                    className="mt-0.5 h-6 w-6 shrink-0"
                                    onClick={() => toggleExpand(item.cardId)}
                                  >
                                    {expanded ? (
                                      <ChevronDown className="h-3.5 w-3.5 text-text-muted" />
                                    ) : (
                                      <ChevronRight className="h-3.5 w-3.5 text-text-muted" />
                                    )}
                                  </Button>

                                  <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <BlockIcon
                                        kind="group"
                                        name={displayName}
                                        icon={item.icon}
                                        size={22}
                                        className="rounded-[var(--radius-sm)]"
                                      />
                                      <span
                                        className="truncate text-sm font-medium text-text"
                                        data-testid={`simple-mode-card-label-${item.cardId}`}
                                      >
                                        {displayName}
                                      </span>
                                      {item.matcherCount === 0 ? (
                                        <Badge
                                          variant="outline"
                                          className="text-[10px]"
                                          data-testid={`simple-mode-card-candidate-only-${item.cardId}`}
                                        >
                                          {t('communityRouting.candidateOnly')}
                                        </Badge>
                                      ) : null}
                                      {item.isEmbedded ? (
                                        <Badge variant="outline" className="text-[10px]">
                                          {t('templateDetail.simpleEmbeddedBadge')}
                                        </Badge>
                                      ) : null}
                                      {isModified ? (
                                        <Badge
                                          variant="outline"
                                          className="text-[10px]"
                                          data-testid={`simple-mode-card-modified-${item.cardId}`}
                                        >
                                          {t('communityRouting.modifiedBadge')}
                                        </Badge>
                                      ) : null}
                                    </div>
                                    <p className="mt-1 text-[11px] text-text-muted">
                                      {t('templateDetail.simpleMatchersCount').replace(
                                        '{count}',
                                        String(item.matcherCount),
                                      )}
                                      {item.stage ? ` · ${item.stage}` : ''}
                                    </p>
                                  </div>
                                </div>

                                <div className="flex shrink-0 items-center gap-2">
                                  {validCandidates.length > 1 ? (
                                    <Select
                                      value={defaultCandidateKey ?? undefined}
                                      disabled={effectiveReadOnly}
                                      onValueChange={(value) => {
                                        if (effectiveReadOnly || value === defaultCandidateKey) return;
                                        handleDefaultCandidateChange(item.cardId, value);
                                      }}
                                    >
                                      <SelectTrigger
                                        aria-label={t('communityRouting.defaultRouteAria').replace(
                                          '{name}',
                                          displayName,
                                        )}
                                        data-testid={`simple-mode-card-route-${item.cardId}`}
                                        className="h-7 min-w-[115px] max-w-[175px] text-xs"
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
                                              data-testid={`simple-mode-card-route-option-${item.cardId}-${key}`}
                                            >
                                              {formatPolicyRefLabel(candidate, resolvedBody, cardNameById, t)}
                                            </SelectItem>
                                          );
                                        })}
                                      </SelectContent>
                                    </Select>
                                  ) : validCandidates[0] ? (
                                    <Badge
                                      variant="outline"
                                      className="max-w-[140px] truncate text-[10px]"
                                      data-testid={`simple-mode-card-route-fixed-${item.cardId}`}
                                    >
                                      {formatPolicyRefLabel(validCandidates[0], resolvedBody, cardNameById, t)}
                                    </Badge>
                                  ) : null}

                                  <Switch
                                    checked={item.enabled}
                                    disabled={effectiveReadOnly}
                                    aria-label={displayName}
                                    data-testid={`simple-mode-card-switch-${item.cardId}`}
                                    onCheckedChange={(checked) => handleToggleCard(item.cardId, checked)}
                                  />
                                </div>
                              </div>

                              {expanded ? (
                                <div
                                  data-testid={`simple-mode-card-details-${item.cardId}`}
                                  className="rounded-[var(--radius-sm)] border border-border/70 bg-surface-muted/40 px-2.5 py-2"
                                >
                                  {matchers.length === 0 ? (
                                    <p className="text-xs text-text-muted">{t('communityRouting.candidateOnlyDesc')}</p>
                                  ) : (
                                    <ul className="flex flex-col gap-1.5">
                                      {matchers.map((matcher, idx) =>
                                        renderMatcherRow(summarizeMatcher(matcher), idx, t, rulesetNameById),
                                      )}
                                    </ul>
                                  )}
                                </div>
                              ) : null}

                              {!item.enabled && item.dependents.length > 0 ? (
                                <div
                                  role="status"
                                  data-testid={`simple-mode-card-dep-${item.cardId}`}
                                  className="flex items-start gap-1.5 rounded-[var(--radius-sm)] border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] text-text"
                                >
                                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                                  <span>
                                    {t('templateDetail.simpleDepWarning').replace(
                                      '{targets}',
                                      item.dependents.join(', '),
                                    )}
                                  </span>
                                </div>
                              ) : null}

                              {item.fragments.length > 0 ? (
                                <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2">
                                  {item.fragments.map((frag) => {
                                    const resolvedFrag = resolvedCardById.get(frag.cardId);
                                    const fragMatchers = resolvedFrag?.effective.matchers ?? [];
                                    const fragExpanded = expandedIds.has(frag.cardId);
                                    const isUserRule = resolvedFrag ? isUserRulesetFragment(resolvedFrag) : false;
                                    const disabledByMain = !item.enabled;
                                    return (
                                      <div
                                        key={frag.cardId}
                                        data-testid={`simple-mode-fragment-${frag.cardId}`}
                                        data-disabled-by-main={disabledByMain ? 'true' : 'false'}
                                        className={`flex flex-col gap-1.5 rounded-[var(--radius-sm)] bg-surface-muted/60 px-2.5 py-1.5 text-xs ${
                                          disabledByMain || !frag.enabled ? 'opacity-70' : ''
                                        }`}
                                      >
                                        <div className="flex items-center justify-between gap-2">
                                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                            <Button
                                              type="button"
                                              size="icon"
                                              variant="ghost"
                                              aria-expanded={fragExpanded}
                                              aria-label={
                                                fragExpanded
                                                  ? t('communityRouting.collapseSources')
                                                  : t('communityRouting.expandSources')
                                              }
                                              data-testid={`simple-mode-fragment-expand-${frag.cardId}`}
                                              className="h-5 w-5 shrink-0"
                                              onClick={() => toggleExpand(frag.cardId)}
                                            >
                                              {fragExpanded ? (
                                                <ChevronDown className="h-3 w-3 text-text-muted" />
                                              ) : (
                                                <ChevronRight className="h-3 w-3 text-text-muted" />
                                              )}
                                            </Button>
                                            <Split className="h-3 w-3 shrink-0 text-text-muted" />
                                            <span
                                              className={`truncate ${item.enabled ? 'text-text' : 'text-text-muted line-through'}`}
                                            >
                                              {frag.label}
                                            </span>
                                          </div>
                                          <div className="flex shrink-0 items-center gap-1.5">
                                            {isUserRule ? (
                                              <Badge
                                                variant="default"
                                                className="text-[10px]"
                                                data-testid={`simple-mode-fragment-my-rule-${frag.cardId}`}
                                              >
                                                {t('communityRouting.myRuleBadge')}
                                              </Badge>
                                            ) : null}
                                            {disabledByMain ? (
                                              <Badge
                                                variant="outline"
                                                className="text-[10px]"
                                                data-testid={`simple-mode-fragment-status-${frag.cardId}`}
                                              >
                                                {t('communityRouting.fragmentStatusMainDisabled')}
                                              </Badge>
                                            ) : !frag.enabled ? (
                                              <Badge
                                                variant="outline"
                                                className="text-[10px]"
                                                data-testid={`simple-mode-fragment-status-${frag.cardId}`}
                                              >
                                                {t('common.disabled')}
                                              </Badge>
                                            ) : null}
                                            <Switch
                                              checked={frag.enabled}
                                              disabled={effectiveReadOnly}
                                              aria-label={frag.label}
                                              data-testid={`simple-mode-card-switch-${frag.cardId}`}
                                              onCheckedChange={(checked) => handleToggleCard(frag.cardId, checked)}
                                            />
                                          </div>
                                        </div>
                                        {fragExpanded && fragMatchers.length > 0 ? (
                                          <div
                                            data-testid={`simple-mode-fragment-details-${frag.cardId}`}
                                            className="border-t border-border/60 pt-1.5"
                                          >
                                            <ul className="flex flex-col gap-1">
                                              {fragMatchers.map((matcher, idx) =>
                                                renderMatcherRow(summarizeMatcher(matcher), idx, t, rulesetNameById),
                                              )}
                                            </ul>
                                          </div>
                                        ) : null}
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </section>
                );
              })}
            </div>
          )}

          {filteredOrphanFragments.length > 0 ? (
            <div className="mt-2 flex flex-col gap-1.5 border-t border-border/60 pt-3">
              {filteredOrphanFragments.map((frag) => {
                const resolvedFrag = resolvedCardById.get(frag.cardId);
                const fragMatchers = resolvedFrag?.effective.matchers ?? [];
                const fragExpanded = expandedIds.has(frag.cardId);
                const isUserRule = resolvedFrag ? isUserRulesetFragment(resolvedFrag) : false;
                return (
                  <div
                    key={frag.cardId}
                    data-testid={`simple-mode-fragment-${frag.cardId}`}
                    data-target-missing="true"
                    className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border border-dashed border-border bg-bg px-3 py-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-expanded={fragExpanded}
                          aria-label={
                            fragExpanded ? t('communityRouting.collapseSources') : t('communityRouting.expandSources')
                          }
                          data-testid={`simple-mode-fragment-expand-${frag.cardId}`}
                          className="h-5 w-5 shrink-0"
                          onClick={() => toggleExpand(frag.cardId)}
                        >
                          {fragExpanded ? (
                            <ChevronDown className="h-3 w-3 text-text-muted" />
                          ) : (
                            <ChevronRight className="h-3 w-3 text-text-muted" />
                          )}
                        </Button>
                        <Link2Off className="h-3.5 w-3.5 shrink-0 text-danger" />
                        <span className="truncate text-text">{frag.label}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {isUserRule ? (
                          <Badge
                            variant="default"
                            className="text-[10px]"
                            data-testid={`simple-mode-fragment-my-rule-${frag.cardId}`}
                          >
                            {t('communityRouting.myRuleBadge')}
                          </Badge>
                        ) : null}
                        <Badge
                          variant="danger"
                          className="text-[10px]"
                          data-testid={`simple-mode-fragment-status-${frag.cardId}`}
                        >
                          {t('communityRouting.fragmentStatusMissing')}
                        </Badge>
                        <Switch
                          checked={frag.enabled}
                          disabled={effectiveReadOnly}
                          aria-label={frag.label}
                          data-testid={`simple-mode-card-switch-${frag.cardId}`}
                          onCheckedChange={(checked) => handleToggleCard(frag.cardId, checked)}
                        />
                      </div>
                    </div>
                    {fragExpanded && fragMatchers.length > 0 ? (
                      <div
                        data-testid={`simple-mode-fragment-details-${frag.cardId}`}
                        className="border-t border-border/60 pt-1.5"
                      >
                        <ul className="flex flex-col gap-1">
                          {fragMatchers.map((matcher, idx) =>
                            renderMatcherRow(summarizeMatcher(matcher), idx, t, rulesetNameById),
                          )}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card data-testid="workbench-simple-pools">
        <CardHeader>
          <CardTitle className="text-base">{t('workbench.pool')}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {getNormalizedBodyPools(resolvedBody).map((pool) => (
            <Button
              type="button"
              key={pool.id}
              variant="outline"
              size="sm"
              disabled={effectiveReadOnly}
              onClick={() => onOpenQuickEdit({ kind: 'pool', id: pool.id, edit: true })}
            >
              {pool.name}
            </Button>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Puzzle className="h-4 w-4 text-primary" />
            <span>{t('templateDetail.modulesTitle')}</span>
          </CardTitle>
          <CardDescription>{t('templateDetail.modulesDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {moduleBlockedReason ? (
            <div
              role="alert"
              data-testid="simple-mode-module-conflict"
              className="flex items-start gap-2 rounded-[var(--radius-md)] border border-danger bg-danger/10 px-3 py-2 text-xs text-text"
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
              <span>{moduleBlockedReason}</span>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {moduleItems.map((item) => (
              <div
                key={item.meta.id}
                data-testid={`simple-mode-module-${item.meta.id}`}
                data-enabled={item.enabled ? 'true' : 'false'}
                className="flex items-start justify-between gap-3 rounded-[var(--radius-md)] border border-border bg-bg p-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <BlockIcon
                      kind="module"
                      name={item.meta.name}
                      icon={item.meta.icon}
                      size={22}
                      className="rounded-[var(--radius-sm)]"
                    />
                    <span className="text-sm font-medium text-text">{item.meta.name}</span>
                  </div>
                  <p className="mt-1 text-xs text-text-muted">{item.meta.description}</p>
                  {item.conflictReason ? <p className="mt-1 text-[11px] text-warning">{item.conflictReason}</p> : null}
                </div>
                {!effectiveReadOnly ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onOpenQuickEdit({ kind: 'module', id: item.meta.id, edit: true })}
                  >
                    {t('workbench.edit')}
                  </Button>
                ) : null}
                <Switch
                  checked={item.enabled}
                  disabled={effectiveReadOnly}
                  aria-label={item.meta.name}
                  data-testid={`simple-mode-module-switch-${item.meta.id}`}
                  onCheckedChange={(checked) => handleToggleModule(item.meta.id, checked)}
                />
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
