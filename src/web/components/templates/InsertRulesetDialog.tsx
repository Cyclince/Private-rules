import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Info, Lock, Plus, ShieldCheck } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { resolveTemplateCards, type ResolvedTemplateCard } from '../../../domain/templates/model';
import type { AppCard } from '../../../shared/schemas/card';
import type { TemplateBody, TemplateOverlayOp, TemplateRecord } from '../../../shared/schemas/template';
import type { RuleCategory } from '../../../types/domain-rules';
import { useI18n, type MessageKey } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import {
  invalidatePublications,
  invalidateTemplates,
  rulesetsListQueryOptions,
  templateDetailQueryOptions,
} from '../../lib/query';
import { useToast } from '../../lib/toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import {
  buildInsertUserRulesetOps,
  buildInsertUserRulesetOverlay,
  generateUniqueUserRuleCardId,
  listEligibleMainTargets,
  needsManualCardOrderForInsert,
  orderWorkbenchCards,
  type InsertRulesetPosition,
} from './community-routing-helpers';

export type InsertRulesetDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templateId: string;
  resolvedBody: TemplateBody;
  resolvedCards: readonly ResolvedTemplateCard[];
  globalCards: readonly AppCard[];
  readOnly: boolean;
  dirtyBlocked: boolean;
  onApplyOp?: (op: TemplateOverlayOp) => void;
  onApplyOps?: (ops: TemplateOverlayOp[]) => void;
};

function getRulesetAccessBadge(
  category: RuleCategory,
  t: (key: MessageKey) => string,
): {
  label: string;
  variant: 'outline' | 'default' | 'success';
  restricted: boolean;
} {
  if (category.publicLinksEnabled) {
    return { label: t('communityRouting.rulesetAccessPublic'), variant: 'success', restricted: false };
  }
  if (category.tokenLinksEnabled) {
    return { label: t('communityRouting.rulesetAccessToken'), variant: 'default', restricted: true };
  }
  return { label: t('communityRouting.rulesetAccessPrivate'), variant: 'outline', restricted: true };
}

function getRulesetRuleCount(category: RuleCategory): number {
  return category.ruleCount ?? category.rules.length;
}

/**
 * Dialog for inserting a template-private `ruleOnly` custom ruleset fragment
 * into a community template's overlay without modifying `baseBody` or global `app_cards`.
 */
export function InsertRulesetDialog({
  open,
  onOpenChange,
  templateId,
  resolvedBody,
  resolvedCards,
  globalCards,
  readOnly,
  dirtyBlocked,
  onApplyOp,
  onApplyOps,
}: InsertRulesetDialogProps) {
  const isControlled = Boolean(onApplyOps || onApplyOp);
  const effectiveDirtyBlocked = isControlled ? false : dirtyBlocked;
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const titleId = useId();

  const rulesetsQuery = useQuery({
    ...rulesetsListQueryOptions(),
    enabled: open,
  });

  const categories = useMemo(
    () => (rulesetsQuery.data?.data.categories ?? []).filter((cat) => cat.enabled !== false),
    [rulesetsQuery.data?.data.categories],
  );
  const eligibleTargets = useMemo(() => listEligibleMainTargets(resolvedCards), [resolvedCards]);
  const orderedAnchors = useMemo(() => orderWorkbenchCards(resolvedCards, resolvedBody), [resolvedBody, resolvedCards]);
  const needsManualOrder = useMemo(
    () => needsManualCardOrderForInsert(resolvedBody, resolvedCards),
    [resolvedBody, resolvedCards],
  );

  const [selectedRulesetId, setSelectedRulesetId] = useState<string>('');
  const [selectedTargetId, setSelectedTargetId] = useState<string>('');
  const [position, setPosition] = useState<InsertRulesetPosition>('top');
  const [anchorCardId, setAnchorCardId] = useState<string>('');
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Stable cardId reused across failed/lost-response retries for the current insertion attempt.
  const pendingCardIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSubmitError(null);
    if (!selectedRulesetId && categories[0]) {
      setSelectedRulesetId(categories[0].id);
    }
    if (!selectedTargetId && eligibleTargets[0]) {
      setSelectedTargetId(eligibleTargets[0].cardId);
    }
    if (!anchorCardId && orderedAnchors[0]) {
      setAnchorCardId(orderedAnchors[0].cardId);
    }
  }, [anchorCardId, categories, eligibleTargets, open, orderedAnchors, selectedRulesetId, selectedTargetId]);

  const selectedCategory = useMemo(
    () => categories.find((cat) => cat.id === selectedRulesetId),
    [categories, selectedRulesetId],
  );

  const resolveOrCreatePendingCardId = (latestBody: TemplateBody, slug: string): string => {
    if (pendingCardIdRef.current) {
      return pendingCardIdRef.current;
    }
    const existingIds = new Set<string>([
      ...latestBody.cards.map((c) => c.cardId),
      ...(latestBody.embeddedCards ?? []).map((c) => c.id),
      ...globalCards.map((c) => c.id),
    ]);
    const generated = generateUniqueUserRuleCardId(slug, existingIds);
    pendingCardIdRef.current = generated;
    return generated;
  };

  const insertMutation = useMutation({
    mutationFn: async () => {
      if (readOnly || dirtyBlocked) {
        throw new Error('WRITE_BLOCKED');
      }
      if (!selectedCategory) {
        throw new Error('RULESET_REQUIRED');
      }
      if (!selectedTargetId) {
        throw new Error('STALE_TARGET');
      }

      const latest = await queryClient.fetchQuery({
        ...templateDetailQueryOptions(templateId),
        staleTime: 0,
      });

      const cardId = resolveOrCreatePendingCardId(latest.resolvedBody, selectedCategory.slug || selectedCategory.id);

      // Idempotent retry: if the previous request actually succeeded before its response was lost,
      // the cardId is already present in resolvedBody / overlay — do not create a duplicate segment.
      const alreadyApplied =
        latest.resolvedBody.cards.some((c) => c.cardId === cardId) &&
        latest.template.overlay.some((op) => op.op === 'addCard' && op.cardId === cardId);
      if (alreadyApplied) {
        return { alreadyApplied: true as const };
      }

      const latestResolved = resolveTemplateCards(latest.resolvedBody, globalCards);
      const { overlay: nextOverlay } = buildInsertUserRulesetOverlay({
        latestOverlay: latest.template.overlay,
        latestBody: latest.resolvedBody,
        latestResolvedCards: latestResolved.cards,
        cardId,
        rulesetId: selectedCategory.id,
        rulesetName: selectedCategory.name,
        targetCardId: selectedTargetId,
        position,
        anchorCardId: position === 'top' ? undefined : anchorCardId,
      });

      await readApiJson<{ template: TemplateRecord }>(
        await api.api.templates[':id'].$patch({
          param: { id: templateId },
          json: {
            overlay: nextOverlay,
            note: `插入自建规则「${selectedCategory.name}」`,
            expectedUpdatedAt: latest.template.updatedAt,
          },
        }),
      );
      return { alreadyApplied: false as const };
    },
    onSuccess: async () => {
      pendingCardIdRef.current = null;
      setSubmitError(null);
      await Promise.all([invalidateTemplates(queryClient, templateId), invalidatePublications(queryClient)]);
      notify({ title: t('communityRouting.insertSuccessToast'), variant: 'success' });
      onOpenChange(false);
    },
    onError: async (err) => {
      if (err instanceof Error) {
        if (err.message === 'STALE_TARGET') {
          const msg = t('communityRouting.insertStaleTargetError');
          setSubmitError(msg);
          await invalidateTemplates(queryClient, templateId);
          notify({ title: msg, variant: 'danger' });
          return;
        }
        if (err.message === 'STALE_ANCHOR') {
          const msg = t('communityRouting.insertStaleAnchorError');
          setSubmitError(msg);
          await invalidateTemplates(queryClient, templateId);
          notify({ title: msg, variant: 'danger' });
          return;
        }
        if (err.message === 'RULESET_REQUIRED') {
          setSubmitError(t('communityRouting.insertRulesetRequired'));
          return;
        }
      }
      const msg = formatApiError(err, locale);
      setSubmitError(msg);
      notify({ title: msg, variant: 'danger' });
    },
  });

  const handleControlledSubmit = () => {
    if (readOnly) {
      setSubmitError(t('communityRouting.dirtyWriteBlocked'));
      return;
    }
    if (!selectedCategory) {
      setSubmitError(t('communityRouting.insertRulesetRequired'));
      return;
    }
    if (!selectedTargetId) {
      setSubmitError(t('communityRouting.insertStaleTargetError'));
      return;
    }
    try {
      const cardId = resolveOrCreatePendingCardId(resolvedBody, selectedCategory.slug || selectedCategory.id);
      const alreadyApplied = resolvedBody.cards.some((c) => c.cardId === cardId);
      if (!alreadyApplied) {
        const { ops } = buildInsertUserRulesetOps({
          latestBody: resolvedBody,
          latestResolvedCards: resolvedCards,
          cardId,
          rulesetId: selectedCategory.id,
          rulesetName: selectedCategory.name,
          targetCardId: selectedTargetId,
          position,
          anchorCardId: position === 'top' ? undefined : anchorCardId,
        });
        if (onApplyOps) {
          onApplyOps(ops);
        } else if (onApplyOp) {
          for (const op of ops) {
            onApplyOp(op);
          }
        }
      }
      pendingCardIdRef.current = null;
      setSubmitError(null);
      notify({ title: t('communityRouting.insertSuccessToast'), variant: 'success' });
      onOpenChange(false);
    } catch (err) {
      if (err instanceof Error) {
        if (err.message === 'STALE_TARGET') {
          const msg = t('communityRouting.insertStaleTargetError');
          setSubmitError(msg);
          notify({ title: msg, variant: 'danger' });
          return;
        }
        if (err.message === 'STALE_ANCHOR') {
          const msg = t('communityRouting.insertStaleAnchorError');
          setSubmitError(msg);
          notify({ title: msg, variant: 'danger' });
          return;
        }
      }
      const msg = formatApiError(err, locale);
      setSubmitError(msg);
      notify({ title: msg, variant: 'danger' });
    }
  };

  const canSubmit =
    !readOnly &&
    !effectiveDirtyBlocked &&
    !insertMutation.isPending &&
    Boolean(selectedCategory) &&
    Boolean(selectedTargetId) &&
    (position === 'top' || Boolean(anchorCardId));

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (insertMutation.isPending) return;
        if (!nextOpen) {
          pendingCardIdRef.current = null;
          setSubmitError(null);
        }
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent data-testid="insert-ruleset-dialog" aria-labelledby={titleId} className="max-w-lg">
        <DialogHeader>
          <DialogTitle id={titleId} className="flex items-center gap-2">
            <Plus className="h-4 w-4 text-primary" />
            <span>{t('communityRouting.insertDialogTitle')}</span>
          </DialogTitle>
          <DialogDescription>{t('communityRouting.insertDialogDesc')}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3.5 py-1">
          {submitError ? (
            <div
              role="alert"
              data-testid="insert-ruleset-error"
              className="flex items-start gap-2 rounded-[var(--radius-md)] border border-danger/60 bg-danger/10 px-3 py-2 text-xs text-text"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
              <span>{submitError}</span>
            </div>
          ) : null}

          {/* 1. Ruleset selection */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-text">{t('communityRouting.insertRulesetLabel')}</label>
            {rulesetsQuery.isLoading ? (
              <div className="h-9 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />
            ) : categories.length === 0 ? (
              <div
                data-testid="insert-ruleset-empty-rulesets"
                className="rounded-[var(--radius-md)] border border-dashed border-border px-3 py-2.5 text-xs text-text-muted"
              >
                {t('communityRouting.insertNoRulesets')}
              </div>
            ) : (
              <Select
                value={selectedRulesetId}
                disabled={insertMutation.isPending}
                onValueChange={(val) => {
                  pendingCardIdRef.current = null;
                  setSelectedRulesetId(val);
                  setSubmitError(null);
                }}
              >
                <SelectTrigger data-testid="insert-ruleset-select" className="text-xs">
                  <SelectValue placeholder={t('communityRouting.insertRulesetPlaceholder')} />
                </SelectTrigger>
                <SelectContent>
                  {categories.map((cat) => {
                    const access = getRulesetAccessBadge(cat, t);
                    const count = getRulesetRuleCount(cat);
                    return (
                      <SelectItem key={cat.id} value={cat.id} data-testid={`insert-ruleset-option-${cat.id}`}>
                        <span className="flex items-center gap-2">
                          <span className="font-medium">{cat.name}</span>
                          <span className="text-text-muted">
                            ({t('communityRouting.rulesetRuleCount').replace('{count}', String(count))} · {access.label}
                            )
                          </span>
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            )}

            {selectedCategory ? (
              <div
                data-testid="insert-ruleset-selected-meta"
                className="flex flex-wrap items-center gap-2 rounded-[var(--radius-sm)] border border-border/70 bg-surface-muted/40 px-2.5 py-1.5 text-xs"
              >
                <Badge variant="outline">
                  {t('communityRouting.rulesetRuleCount').replace(
                    '{count}',
                    String(getRulesetRuleCount(selectedCategory)),
                  )}
                </Badge>
                {(() => {
                  const access = getRulesetAccessBadge(selectedCategory, t);
                  return (
                    <Badge variant={access.variant} data-testid="insert-ruleset-access-badge">
                      {access.restricted ? <Lock className="mr-1 h-3 w-3" /> : <ShieldCheck className="mr-1 h-3 w-3" />}
                      {access.label}
                    </Badge>
                  );
                })()}
              </div>
            ) : null}
          </div>

          {/* 2. Target Main policy group */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-text">{t('communityRouting.insertTargetLabel')}</label>
            {eligibleTargets.length === 0 ? (
              <div
                data-testid="insert-ruleset-no-targets"
                className="rounded-[var(--radius-md)] border border-dashed border-border px-3 py-2.5 text-xs text-text-muted"
              >
                {t('communityRouting.insertNoTargets')}
              </div>
            ) : (
              <Select
                value={selectedTargetId}
                disabled={insertMutation.isPending}
                onValueChange={(val) => {
                  setSelectedTargetId(val);
                  setSubmitError(null);
                }}
              >
                <SelectTrigger data-testid="insert-ruleset-target-select" className="text-xs">
                  <SelectValue placeholder={t('communityRouting.insertTargetPlaceholder')} />
                </SelectTrigger>
                <SelectContent>
                  {eligibleTargets.map((card) => (
                    <SelectItem
                      key={card.cardId}
                      value={card.cardId}
                      data-testid={`insert-ruleset-target-option-${card.cardId}`}
                    >
                      {card.effective.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {/* 3. Insertion position */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-text">{t('communityRouting.insertPositionLabel')}</label>
            <div className="grid grid-cols-3 gap-2">
              {(['top', 'before', 'after'] as const).map((pos) => (
                <Button
                  key={pos}
                  type="button"
                  size="sm"
                  variant={position === pos ? 'primary' : 'outline'}
                  disabled={insertMutation.isPending}
                  data-testid={`insert-ruleset-pos-${pos}`}
                  onClick={() => {
                    setPosition(pos);
                    setSubmitError(null);
                  }}
                >
                  {t(`communityRouting.insertPos.${pos}` as MessageKey)}
                </Button>
              ))}
            </div>
          </div>

          {/* 4. Anchor card (when before/after) */}
          {position !== 'top' ? (
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-text">{t('communityRouting.insertAnchorLabel')}</label>
              <Select
                value={anchorCardId}
                disabled={insertMutation.isPending}
                onValueChange={(val) => {
                  setAnchorCardId(val);
                  setSubmitError(null);
                }}
              >
                <SelectTrigger data-testid="insert-ruleset-anchor-select" className="text-xs">
                  <SelectValue placeholder={t('communityRouting.insertAnchorPlaceholder')} />
                </SelectTrigger>
                <SelectContent>
                  {orderedAnchors.map((card) => (
                    <SelectItem
                      key={card.cardId}
                      value={card.cardId}
                      data-testid={`insert-ruleset-anchor-option-${card.cardId}`}
                    >
                      {card.effective.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          {/* 5. Explicit notice if manualCardOrder will be enabled */}
          {needsManualOrder ? (
            <div
              role="note"
              data-testid="insert-ruleset-manual-order-notice"
              className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning/60 bg-warning/10 px-3 py-2 text-xs text-text"
            >
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
              <span>{t('communityRouting.insertManualOrderNotice')}</span>
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={insertMutation.isPending}
            data-testid="insert-ruleset-cancel-btn"
            onClick={() => onOpenChange(false)}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={!canSubmit}
            data-testid="insert-ruleset-submit-btn"
            onClick={() => {
              if (isControlled) {
                handleControlledSubmit();
              } else {
                insertMutation.mutate();
              }
            }}
          >
            {insertMutation.isPending ? t('common.loading') : t('communityRouting.insertSubmitBtn')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
