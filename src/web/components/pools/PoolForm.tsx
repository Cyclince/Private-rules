import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, Check, Save, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { PoolApiItem } from '../../../application/pools';
import type { GroupType } from '../../../shared/schemas/card';
import { useI18n } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import {
  draftToUpdateBody,
  poolKindLabelKey,
  POOL_TYPE_OPTIONS,
  poolToDraft,
  validatePoolDraft,
  type PoolDraft,
  type PoolDraftIssue,
} from './pool-view';

// B4-W2a: the icon picker browses every enabled icon pack, so it stays out of this chunk.
const BlockIconPicker = lazy(() => import('../blocks/BlockIconPicker').then((m) => ({ default: m.BlockIconPicker })));

export type PoolSlotOption = { id: string; label: string };
export type PoolMemberOption = { id: string; name: string };

type PoolFormProps = {
  pool: PoolApiItem;
  slotOptions: readonly PoolSlotOption[];
  memberOptions: readonly PoolMemberOption[];
  readOnly?: boolean;
  onSaved: (pool: PoolApiItem) => void | Promise<void>;
};

/**
 * Standalone node-pool editor (design r3 §4.1). Works for both user pools and built-in
 * pools: built-in saves go through the same endpoint and become "my changes" server-side.
 */
export function PoolForm({ pool, slotOptions, memberOptions, readOnly = false, onSaved }: PoolFormProps) {
  const { t, locale } = useI18n();
  const { notify } = useToast();

  const [draft, setDraft] = useState<PoolDraft>(() => poolToDraft(pool));
  const [issue, setIssue] = useState<PoolDraftIssue | null>(null);
  const [confirmAffect, setConfirmAffect] = useState(false);

  useEffect(() => {
    setDraft(poolToDraft(pool));
    setIssue(null);
    setConfirmAffect(false);
  }, [pool]);

  const initial = useMemo(() => poolToDraft(pool), [pool]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const affectedTemplates = pool.usedBy.length;

  const patch = <K extends keyof PoolDraft>(field: K, value: PoolDraft[K]) => {
    setDraft((prev) => ({ ...prev, [field]: value }));
    setIssue(null);
    setConfirmAffect(false);
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const res = await api.api.pools[':id'].$put({
        param: { id: pool.id },
        json: draftToUpdateBody(draft, pool),
      });
      return readApiJson<{ pool: PoolApiItem; updatedTemplateIds: string[] }>(res);
    },
    onSuccess: async (data) => {
      setConfirmAffect(false);
      await onSaved(data.pool);
      notify({ title: t('pools.savedToast'), variant: 'success' });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (readOnly) return;
    const found = validatePoolDraft(draft, pool.kind);
    if (found) {
      setIssue(found);
      return;
    }
    if (affectedTemplates > 1) {
      setConfirmAffect(true);
      return;
    }
    saveMutation.mutate();
  };

  const issueText = (() => {
    switch (issue) {
      case 'name':
        return t('pools.createNameRequired');
      case 'region':
        return t('pools.regionRequired');
      case 'members':
        return t('pools.membersRequired');
      case 'testUrl':
        return t('pools.testUrlInvalid');
      case 'testInterval':
        return t('pools.testIntervalInvalid');
      case 'testTolerance':
        return t('pools.testToleranceInvalid');
      case 'sources':
        return t('pools.sourceHint');
      default:
        return null;
    }
  })();

  const knownSlotIds = new Set(slotOptions.map((slot) => slot.id));
  const extraSourceIds = draft.sourceIds.filter((id) => !knownSlotIds.has(id));
  const memberIds = new Set(memberOptions.map((option) => option.id));
  const extraMemberIds = draft.members.filter((id) => !memberIds.has(id));

  return (
    <form data-testid="pool-form" onSubmit={handleSubmit} className="flex flex-col gap-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">{t('pools.formTitle')}</CardTitle>
            <Badge variant="outline" data-testid="pool-kind-badge">
              {t(poolKindLabelKey(pool.kind))}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <label className="flex flex-col gap-1 text-xs font-medium text-text">
            <span>{t('pools.nameLabel')}</span>
            <Input
              value={draft.name}
              onChange={(event) => patch('name', event.target.value)}
              data-testid="pool-name-input"
              disabled={readOnly}
              aria-invalid={issue === 'name' || undefined}
            />
          </label>

          <div className="flex flex-col gap-2">
            <Suspense fallback={<div className="h-16 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />}>
              <BlockIconPicker
                value={draft.icon}
                onChange={(value) => patch('icon', value)}
                name={draft.name || pool.name}
                kind="pool"
                disabled={readOnly}
                testIdPrefix="pool-icon-picker"
              />
            </Suspense>
          </div>

          {pool.kind === 'region' ? (
            <label className="flex flex-col gap-1 text-xs font-medium text-text sm:max-w-[12rem]">
              <span>{t('pools.regionLabel')}</span>
              <Input
                value={draft.region}
                onChange={(event) => patch('region', event.target.value)}
                placeholder={t('pools.regionPlaceholder')}
                data-testid="pool-region-input"
                disabled={readOnly}
                aria-invalid={issue === 'region' || undefined}
                className="uppercase"
              />
            </label>
          ) : null}

          <div className="flex flex-col gap-2">
            <label className="flex flex-col gap-1 text-xs font-medium text-text">
              <span>{t('pools.sourceLabel')}</span>
              <select
                value={draft.sourceMode}
                onChange={(event) => patch('sourceMode', event.target.value as PoolDraft['sourceMode'])}
                data-testid="pool-source-mode"
                disabled={readOnly}
                className="h-9 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 text-xs text-text focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
              >
                <option value="all">{t('pools.sourceAll')}</option>
                <option value="slots">{t('pools.sourceCustom')}</option>
              </select>
            </label>
            <p className="text-[11px] text-text-muted">{t('pools.sourceHint')}</p>

            {draft.sourceMode === 'slots' ? (
              <div className="flex flex-col gap-1.5" data-testid="pool-source-list">
                {slotOptions.length === 0 && extraSourceIds.length === 0 ? (
                  <p className="text-[11px] text-text-muted">{t('pools.membersEmpty')}</p>
                ) : null}
                {slotOptions.map((slot) => (
                  <label key={slot.id} className="flex items-center gap-2 text-xs text-text">
                    <input
                      type="checkbox"
                      checked={draft.sourceIds.includes(slot.id)}
                      data-testid={`pool-source-${slot.id}`}
                      disabled={readOnly}
                      onChange={(event) => {
                        const next = event.target.checked
                          ? [...draft.sourceIds, slot.id]
                          : draft.sourceIds.filter((id) => id !== slot.id);
                        patch('sourceIds', next);
                      }}
                      className="h-3.5 w-3.5 accent-[var(--color-primary)]"
                    />
                    <span>{slot.label}</span>
                  </label>
                ))}
                {extraSourceIds.map((id) => (
                  <label key={id} className="flex items-center gap-2 text-xs text-text">
                    <input
                      type="checkbox"
                      checked
                      data-testid={`pool-source-extra-${id}`}
                      disabled={readOnly}
                      onChange={() =>
                        patch(
                          'sourceIds',
                          draft.sourceIds.filter((item) => item !== id),
                        )
                      }
                      className="h-3.5 w-3.5 accent-[var(--color-primary)]"
                    />
                    <span>
                      {t('pools.sourceUnknown')} · {id}
                    </span>
                  </label>
                ))}
              </div>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-medium text-text">
              <span>{t('pools.includeLabel')}</span>
              <Input
                value={draft.include}
                onChange={(event) => patch('include', event.target.value)}
                placeholder={t('pools.includePlaceholder')}
                data-testid="pool-include-input"
                disabled={readOnly}
                className="font-mono text-xs"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-text">
              <span>{t('pools.excludeLabel')}</span>
              <Input
                value={draft.exclude}
                onChange={(event) => patch('exclude', event.target.value)}
                placeholder={t('pools.excludePlaceholder')}
                data-testid="pool-exclude-input"
                disabled={readOnly}
                className="font-mono text-xs"
              />
            </label>
          </div>
          <p className="-mt-2 text-[11px] text-text-muted">{t('pools.includeHint')}</p>

          {draft.include.trim() || draft.exclude.trim() ? (
            <details
              data-testid="pool-advanced-filters"
              className="rounded-[var(--radius-md)] border border-border bg-surface-muted/40 px-3 py-2"
            >
              <summary className="cursor-pointer text-xs font-medium text-text">{t('pools.advancedTitle')}</summary>
              <p className="mt-2 text-[11px] text-text-muted">{t('pools.advancedHint')}</p>
              <div className="mt-2 flex flex-col gap-2">
                <div>
                  <span className="text-[11px] font-medium text-text-muted">{t('pools.advancedInclude')}</span>
                  <code
                    data-testid="pool-advanced-include"
                    className="mt-1 block break-all rounded-[var(--radius-sm)] bg-bg px-2 py-1.5 font-mono text-[11px] text-text"
                  >
                    {draft.include.trim() || t('pools.advancedEmpty')}
                  </code>
                </div>
                <div>
                  <span className="text-[11px] font-medium text-text-muted">{t('pools.advancedExclude')}</span>
                  <code
                    data-testid="pool-advanced-exclude"
                    className="mt-1 block break-all rounded-[var(--radius-sm)] bg-bg px-2 py-1.5 font-mono text-[11px] text-text"
                  >
                    {draft.exclude.trim() || t('pools.advancedEmpty')}
                  </code>
                </div>
              </div>
            </details>
          ) : null}

          <label className="flex flex-col gap-1 text-xs font-medium text-text sm:max-w-[16rem]">
            <span>{t('pools.typeSelectLabel')}</span>
            <select
              value={draft.type}
              onChange={(event) => patch('type', event.target.value as GroupType)}
              data-testid="pool-type-select"
              disabled={readOnly}
              className="h-9 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 text-xs text-text focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
            >
              {POOL_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(option.labelKey)}
                </option>
              ))}
            </select>
          </label>

          {pool.kind === 'stability' ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-text">{t('pools.membersLabel')}</span>
              <p className="text-[11px] text-text-muted">{t('pools.membersHint')}</p>
              {memberOptions.length === 0 && extraMemberIds.length === 0 ? (
                <p className="text-[11px] text-text-muted">{t('pools.membersEmpty')}</p>
              ) : null}
              {memberOptions.map((option) => (
                <label key={option.id} className="flex items-center gap-2 text-xs text-text">
                  <input
                    type="checkbox"
                    checked={draft.members.includes(option.id)}
                    data-testid={`pool-member-${option.id}`}
                    disabled={readOnly}
                    onChange={(event) => {
                      const next = event.target.checked
                        ? [...draft.members, option.id]
                        : draft.members.filter((id) => id !== option.id);
                      patch('members', next);
                    }}
                    className="h-3.5 w-3.5 accent-[var(--color-primary)]"
                  />
                  <span>{option.name}</span>
                </label>
              ))}
              {extraMemberIds.map((id) => (
                <label key={id} className="flex items-center gap-2 text-xs text-text">
                  <input
                    type="checkbox"
                    checked
                    disabled={readOnly}
                    onChange={() =>
                      patch(
                        'members',
                        draft.members.filter((item) => item !== id),
                      )
                    }
                    className="h-3.5 w-3.5 accent-[var(--color-primary)]"
                  />
                  <span>
                    {t('pools.sourceUnknown')} · {id}
                  </span>
                </label>
              ))}
            </div>
          ) : null}

          <label className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border bg-bg px-3 py-2 text-xs font-medium text-text">
            <span>{t('pools.visibleLabel')}</span>
            <Switch
              checked={draft.visible}
              data-testid="pool-visible-toggle"
              aria-label={t('pools.visibleLabel')}
              disabled={readOnly}
              onCheckedChange={(checked) => patch('visible', checked)}
            />
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">{t('pools.testTitle')}</CardTitle>
            <label className="flex items-center gap-2 text-xs font-medium text-text">
              <span>{t('pools.testToggle')}</span>
              <Switch
                checked={draft.testEnabled}
                data-testid="pool-test-toggle"
                aria-label={t('pools.testToggle')}
                disabled={readOnly}
                onCheckedChange={(checked) => patch('testEnabled', checked)}
              />
            </label>
          </div>
        </CardHeader>
        {draft.testEnabled ? (
          <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-xs font-medium text-text sm:col-span-3">
              <span>{t('pools.testUrlLabel')}</span>
              <Input
                value={draft.testUrl}
                onChange={(event) => patch('testUrl', event.target.value)}
                data-testid="pool-test-url-input"
                disabled={readOnly}
                aria-invalid={issue === 'testUrl' || undefined}
                className="font-mono text-xs"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-text">
              <span>{t('pools.testIntervalLabel')}</span>
              <Input
                value={draft.testIntervalSec}
                inputMode="numeric"
                onChange={(event) => patch('testIntervalSec', event.target.value)}
                data-testid="pool-test-interval-input"
                disabled={readOnly}
                aria-invalid={issue === 'testInterval' || undefined}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-text">
              <span>{t('pools.testToleranceLabel')}</span>
              <Input
                value={draft.testToleranceMs}
                inputMode="numeric"
                onChange={(event) => patch('testToleranceMs', event.target.value)}
                data-testid="pool-test-tolerance-input"
                disabled={readOnly}
                aria-invalid={issue === 'testTolerance' || undefined}
              />
            </label>
          </CardContent>
        ) : null}
      </Card>

      {issueText ? (
        <p data-testid="pool-form-error" className="flex items-center gap-1.5 text-xs text-danger">
          <AlertTriangle className="h-3.5 w-3.5" />
          <span>{issueText}</span>
        </p>
      ) : null}

      {confirmAffect ? (
        <div
          data-testid="pool-save-affects"
          className="flex flex-col gap-2 rounded-[var(--radius-lg)] border border-warning bg-surface-muted p-3"
        >
          <p className="text-sm font-semibold text-text">
            {t('pools.saveAffectsTitle').replace('{count}', String(affectedTemplates))}
          </p>
          <p className="text-xs text-text-muted">
            {t('pools.saveAffectsBody').replace('{count}', String(affectedTemplates))}
          </p>
          <ul className="flex flex-wrap gap-1.5">
            {pool.usedBy.map((item) => (
              <li key={item.id}>
                <Badge variant="outline">{item.name}</Badge>
              </li>
            ))}
          </ul>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="primary"
              data-testid="pool-save-confirm"
              disabled={saveMutation.isPending}
              onClick={() => saveMutation.mutate()}
            >
              <Check className="h-3.5 w-3.5" />
              <span>{t('pools.saveAffectsConfirm')}</span>
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmAffect(false)}>
              <X className="h-3.5 w-3.5" />
              <span>{t('common.cancel')}</span>
            </Button>
          </div>
        </div>
      ) : null}

      {!readOnly ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {dirty ? (
            <Badge variant="warning" data-testid="pool-dirty-badge">
              {t('templates.editorDirtyBadge')}
            </Badge>
          ) : null}
          <Button
            type="submit"
            size="md"
            variant="primary"
            data-testid="pool-save-btn"
            disabled={!dirty || saveMutation.isPending || confirmAffect}
          >
            <Save className="h-4 w-4" />
            <span>{saveMutation.isPending ? t('common.loading') : t('pools.saveBtn')}</span>
          </Button>
        </div>
      ) : null}
    </form>
  );
}
