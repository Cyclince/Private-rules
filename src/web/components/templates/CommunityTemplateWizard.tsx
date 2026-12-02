import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Info, RotateCcw, ShieldAlert, Sparkles } from 'lucide-react';
import { useCallback, useState } from 'react';
import {
  TEMPLATE_CLIENTS,
  TEMPLATE_CLIENT_IDS,
  type NodeAccessClass,
  type TemplateClientId,
} from '../../../shared/clients';
import type { TemplateRecord } from '../../../shared/schemas/template';
import { useI18n, type MessageKey } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import { isTelegramSession } from '../../lib/auth-guard';
import {
  canAdvanceFromBindStep,
  COMMUNITY_WIZARD_STEPS,
  communityWizardReducer,
  DEFAULT_COMMUNITY_WIZARD_DRAFT_KEY,
  loadCommunityWizardDraft,
  maskSubscriptionUrlForDisplay,
  saveCommunityWizardDraft,
  validateCommunitySubscriptionUrl,
  type CommunityWizardAction,
  type CommunityWizardDraft,
  type CommunityWizardStep,
  type SubscriptionUrlValidationErrorCode,
} from '../../lib/community-wizard-draft';
import { authMeQueryOptions, invalidateTemplates } from '../../lib/query';
import { useToast } from '../../lib/toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Input } from '../ui/input';
import { CommunityTemplatePlaza } from './CommunityTemplatePlaza';

const NODE_ACCESS_CLASSES: readonly NodeAccessClass[] = ['A', 'B', 'C'];

function stepLabelKey(step: CommunityWizardStep): MessageKey {
  switch (step) {
    case 'start':
      return 'communityWizard.step.start';
    case 'bind':
      return 'communityWizard.step.bind';
    case 'confirm':
      return 'communityWizard.step.confirm';
  }
}

function accessClassHintKey(nodeAccess: NodeAccessClass): MessageKey {
  switch (nodeAccess) {
    case 'A':
      return 'communityWizard.accessClass.A';
    case 'B':
      return 'communityWizard.accessClass.B';
    case 'C':
      return 'communityWizard.accessClass.C';
  }
}

function urlErrorKey(code: SubscriptionUrlValidationErrorCode): MessageKey {
  switch (code) {
    case 'INVALID_FORMAT':
      return 'communityWizard.subUrlErrorFormat';
    case 'CREDENTIALS_FORBIDDEN':
      return 'communityWizard.subUrlErrorCredentials';
    case 'PRIVATE_HOST_FORBIDDEN':
      return 'communityWizard.subUrlErrorPrivateHost';
  }
}

export type CommunityTemplateWizardProps = {
  draftKey?: string;
};

export function CommunityTemplateWizard({
  draftKey = DEFAULT_COMMUNITY_WIZARD_DRAFT_KEY,
}: CommunityTemplateWizardProps) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const authQuery = useQuery(authMeQueryOptions());
  const inTelegram = isTelegramSession(authQuery.data);

  // Lazy initializer avoids overwriting freshly restored sessionStorage data on mount.
  const [draft, setDraft] = useState<CommunityWizardDraft>(() => loadCommunityWizardDraft({ draftKey }));
  const [bindError, setBindError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);

  const dispatchAndSave = useCallback(
    (action: CommunityWizardAction) => {
      setDraft((prev) => {
        const next = communityWizardReducer(prev, action);
        if (next !== prev) {
          saveCommunityWizardDraft(next, { draftKey });
        }
        return next;
      });
    },
    [draftKey],
  );

  const createMutation = useMutation({
    mutationFn: async (payload: { catalogId: string; name?: string }) =>
      readApiJson<{ template: TemplateRecord }>(
        await api.api.templates['from-community'].$post({
          json: {
            catalogId: payload.catalogId,
            ...(payload.name ? { name: payload.name } : {}),
          },
        }),
      ),
    onSuccess: async (result, variables) => {
      setCreateError(null);
      dispatchAndSave({
        type: 'SET_CREATED_TEMPLATE',
        expectedCatalogId: variables.catalogId,
        templateId: result.template.id,
        templateSlug: result.template.slug,
        templateName: result.template.name,
      });
      await invalidateTemplates(queryClient, result.template.id);
      notify({ title: t('communityWizard.createdToast'), variant: 'success' });
    },
    onError: (error) => {
      setCreateError(formatApiError(error, locale));
    },
  });

  const handleGoStep = (target: CommunityWizardStep) => {
    if (createMutation.isPending) return;
    setBindError(null);
    setCreateError(null);
    if (target === 'confirm') {
      const check = canAdvanceFromBindStep(draft);
      if (!check.ok) {
        if (check.reason === 'client_required') {
          setBindError(t('communityWizard.clientRequiredError'));
        } else if (check.urlErrorCode) {
          setBindError(t(urlErrorKey(check.urlErrorCode)));
        }
        return;
      }
    }
    dispatchAndSave({ type: 'SET_STEP', step: target });
  };

  const handleCreateTemplate = () => {
    if (!draft.catalogId || inTelegram || createMutation.isPending || draft.operationResult.templateId) {
      return;
    }
    const check = canAdvanceFromBindStep(draft);
    if (!check.ok) {
      const message =
        check.reason === 'client_required'
          ? t('communityWizard.clientRequiredError')
          : check.urlErrorCode
            ? t(urlErrorKey(check.urlErrorCode))
            : t('communityWizard.clientRequiredError');
      setBindError(message);
      setCreateError(message);
      dispatchAndSave({ type: 'SET_STEP', step: 'bind' });
      return;
    }
    setCreateError(null);
    const trimmedName = draft.templateName.trim();
    createMutation.mutate({
      catalogId: draft.catalogId,
      ...(trimmedName ? { name: trimmedName } : {}),
    });
  };

  const urlValidation =
    !draft.skipSubscription && draft.subscriptionUrl.trim().length > 0
      ? validateCommunitySubscriptionUrl(draft.subscriptionUrl)
      : { ok: true as const };

  const hasClassCSelected = draft.selectedClients.some((id) => TEMPLATE_CLIENTS[id].nodeAccess === 'C');
  const currentStepIndex = COMMUNITY_WIZARD_STEPS.indexOf(draft.step);

  return (
    <div className="flex flex-col gap-5" data-testid="community-wizard">
      {/* 3-Step Progress Header */}
      <Card data-testid="community-wizard-progress">
        <CardContent className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" />
              <span className="text-sm font-semibold text-text">{t('communityWizard.title')}</span>
            </div>
            <Badge variant="outline" data-testid="community-wizard-step-badge">
              {t('communityWizard.stepCounter')
                .replace('{current}', String(currentStepIndex + 1))
                .replace('{total}', String(COMMUNITY_WIZARD_STEPS.length))}
            </Badge>
          </div>

          <nav aria-label={t('communityWizard.title')} className="grid grid-cols-3 gap-2">
            {COMMUNITY_WIZARD_STEPS.map((stepId, idx) => {
              const isActive = draft.step === stepId;
              const isCompleted = idx < currentStepIndex;
              const canJump =
                stepId === 'start' ||
                (stepId === 'bind' && Boolean(draft.catalogId)) ||
                (stepId === 'confirm' && Boolean(draft.catalogId) && canAdvanceFromBindStep(draft).ok);

              return (
                <button
                  key={stepId}
                  type="button"
                  disabled={createMutation.isPending || !canJump || isActive}
                  data-testid={`community-wizard-step-tab-${stepId}`}
                  data-status={isActive ? 'active' : isCompleted ? 'completed' : 'pending'}
                  aria-current={isActive ? 'step' : undefined}
                  onClick={() => handleGoStep(stepId)}
                  className={`flex items-center gap-2 rounded-[var(--radius-md)] border px-3 py-2 text-left text-xs transition-colors ${
                    isActive
                      ? 'border-primary bg-primary/10 font-semibold text-text'
                      : isCompleted
                        ? 'border-success/40 bg-success/10 text-text hover:bg-success/15'
                        : canJump
                          ? 'border-border bg-surface text-text hover:bg-surface-muted'
                          : 'border-border/60 bg-surface-muted/50 text-text-muted opacity-65'
                  }`}
                >
                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-current text-[11px]">
                    {isCompleted ? <Check className="h-3 w-3" /> : idx + 1}
                  </span>
                  <span className="truncate">{t(stepLabelKey(stepId))}</span>
                </button>
              );
            })}
          </nav>
        </CardContent>
      </Card>

      {/* Step 1: Community Template Plaza */}
      {draft.step === 'start' ? (
        <div data-testid="community-wizard-step-start">
          <CommunityTemplatePlaza
            onSelect={(selection) => {
              if (createMutation.isPending) return;
              setBindError(null);
              setCreateError(null);
              dispatchAndSave({
                type: 'SELECT_CATALOG',
                catalogId: selection.catalogId,
                catalogName: selection.entry.name,
                preview: selection.preview ?? null,
              });
            }}
          />
        </div>
      ) : null}

      {/* Step 2: Clients & Optional Subscription */}
      {draft.step === 'bind' ? (
        <Card data-testid="community-wizard-step-bind">
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex flex-col gap-1">
                <div
                  className="flex flex-wrap items-center gap-2"
                  data-testid="community-wizard-selected-starter"
                  data-catalog-id={draft.catalogId ?? ''}
                >
                  <Badge variant="primary">{t('communityPlaza.selectedBadge')}</Badge>
                  <Badge variant="outline">{draft.catalogName ?? draft.catalogId}</Badge>
                </div>
                <CardTitle className="mt-1 text-lg">{t('communityWizard.bindTitle')}</CardTitle>
                <CardDescription>{t('communityWizard.bindDesc')}</CardDescription>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="community-wizard-back-to-start-btn"
                onClick={() => handleGoStep('start')}
              >
                <ArrowLeft className="h-4 w-4" />
                <span>{t('communityPlaza.backToPlazaBtn')}</span>
              </Button>
            </div>
          </CardHeader>

          <CardContent className="flex flex-col gap-6">
            {/* Template Name */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor="cw-template-name" className="text-sm font-medium text-text">
                {t('communityWizard.templateNameLabel')}
              </label>
              <Input
                id="cw-template-name"
                data-testid="community-wizard-template-name-input"
                value={draft.templateName}
                placeholder={draft.catalogName ?? t('communityWizard.templateNamePlaceholder')}
                onChange={(e) => {
                  setBindError(null);
                  dispatchAndSave({ type: 'SET_TEMPLATE_NAME', name: e.target.value });
                }}
              />
            </div>

            {/* 7 Clients Selection grouped by A / B / C */}
            <div className="flex flex-col gap-3" data-testid="community-wizard-clients-section">
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-medium text-text">{t('communityWizard.clientsLabel')}</span>
                <span className="text-xs text-text-muted">{t('communityWizard.clientsHint')}</span>
              </div>

              <div className="flex flex-col gap-3">
                {NODE_ACCESS_CLASSES.map((accessClass) => {
                  const classClients = TEMPLATE_CLIENT_IDS.filter(
                    (id) => TEMPLATE_CLIENTS[id].nodeAccess === accessClass,
                  );
                  return (
                    <div
                      key={accessClass}
                      data-testid={`community-wizard-access-group-${accessClass}`}
                      className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-surface-muted/40 p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={accessClass === 'C' ? 'warning' : 'default'}>
                          {t(`communityWizard.accessClassBadge.${accessClass}` as MessageKey)}
                        </Badge>
                        <span className="text-xs text-text-muted">{t(accessClassHintKey(accessClass))}</span>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {classClients.map((clientId: TemplateClientId) => {
                          const selected = draft.selectedClients.includes(clientId);
                          return (
                            <Button
                              key={clientId}
                              type="button"
                              size="sm"
                              variant={selected ? 'primary' : 'outline'}
                              aria-pressed={selected}
                              data-testid={`community-wizard-client-${clientId}`}
                              onClick={() => {
                                setBindError(null);
                                dispatchAndSave({ type: 'TOGGLE_CLIENT', clientId });
                              }}
                            >
                              {selected ? <Check className="h-3.5 w-3.5" /> : null}
                              <span>{TEMPLATE_CLIENTS[clientId].label}</span>
                            </Button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              {hasClassCSelected ? (
                <div
                  data-testid="community-wizard-class-c-notice"
                  className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning/40 bg-warning/10 px-3 py-2.5 text-xs text-text"
                >
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                  <span>{t('communityWizard.classCNoOverwriteNotice')}</span>
                </div>
              ) : null}
            </div>

            {/* Optional Subscription */}
            <div
              className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-border p-4"
              data-testid="community-wizard-subscription-section"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium text-text">{t('communityWizard.subSectionTitle')}</span>
                  <span className="text-xs text-text-muted">{t('communityWizard.subSectionDesc')}</span>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-text">
                  <input
                    type="checkbox"
                    data-testid="community-wizard-skip-sub-checkbox"
                    checked={draft.skipSubscription}
                    onChange={(e) => {
                      setBindError(null);
                      dispatchAndSave({ type: 'SET_SKIP_SUBSCRIPTION', skip: e.target.checked });
                    }}
                    className="h-4 w-4 rounded border-border accent-primary"
                  />
                  <span>{t('communityWizard.skipSubLabel')}</span>
                </label>
              </div>

              {!draft.skipSubscription ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="cw-sub-name" className="text-xs font-medium text-text">
                      {t('communityWizard.subNameLabel')}
                    </label>
                    <Input
                      id="cw-sub-name"
                      data-testid="community-wizard-sub-name-input"
                      value={draft.subscriptionName}
                      placeholder={t('communityWizard.subNamePlaceholder')}
                      onChange={(e) => {
                        setBindError(null);
                        dispatchAndSave({ type: 'SET_SUBSCRIPTION_NAME', name: e.target.value });
                      }}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="cw-sub-url" className="text-xs font-medium text-text">
                      {t('communityWizard.subUrlLabel')}
                    </label>
                    <Input
                      id="cw-sub-url"
                      type="url"
                      autoComplete="off"
                      data-testid="community-wizard-sub-url-input"
                      value={draft.subscriptionUrl}
                      placeholder="https://example.com/api/v1/client/subscribe?token=..."
                      onChange={(e) => {
                        setBindError(null);
                        dispatchAndSave({ type: 'SET_SUBSCRIPTION_URL', url: e.target.value });
                      }}
                    />
                  </div>
                  <p className="text-[11px] text-text-muted sm:col-span-2">
                    {t('communityWizard.subUrlBrowserValidationNote')}
                  </p>
                  {!urlValidation.ok ? (
                    <p
                      role="alert"
                      data-testid="community-wizard-sub-url-error"
                      className="text-xs font-medium text-danger sm:col-span-2"
                    >
                      {t(urlErrorKey(urlValidation.code))}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>

            {bindError ? (
              <p role="alert" data-testid="community-wizard-bind-error" className="text-xs font-medium text-danger">
                {bindError}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
              <Button
                type="button"
                variant="outline"
                data-testid="community-wizard-bind-back-btn"
                onClick={() => handleGoStep('start')}
              >
                <ArrowLeft className="h-4 w-4" />
                <span>{t('wizard.backBtn')}</span>
              </Button>
              <Button
                type="button"
                data-testid="community-wizard-bind-next-btn"
                onClick={() => handleGoStep('confirm')}
              >
                <span>{t('wizard.nextBtn')}</span>
                <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* Step 3: Confirm & Create (Publication binding deferred to C3a2b) */}
      {draft.step === 'confirm' ? (
        <Card data-testid="community-wizard-step-confirm">
          <CardHeader>
            <CardTitle className="text-lg">{t('communityWizard.confirmTitle')}</CardTitle>
            <CardDescription>{t('communityWizard.confirmDesc')}</CardDescription>
          </CardHeader>

          <CardContent className="flex flex-col gap-5">
            {inTelegram ? (
              <div
                data-testid="community-wizard-telegram-readonly"
                className="flex items-center gap-2 rounded-[var(--radius-md)] border border-warning/40 bg-warning/10 px-4 py-2.5 text-xs text-text"
              >
                <ShieldAlert className="h-4 w-4 shrink-0 text-warning" />
                <span>{t('communityPlaza.telegramReadOnly')}</span>
              </div>
            ) : null}

            <div className="grid gap-3 rounded-[var(--radius-md)] border border-border bg-surface-muted/40 p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-text-muted">{t('communityWizard.summaryStarterLabel')}</span>
                <span className="font-medium text-text" data-testid="community-wizard-confirm-starter">
                  {draft.catalogName ?? draft.catalogId}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-text-muted">{t('communityWizard.summaryNameLabel')}</span>
                <span className="font-medium text-text" data-testid="community-wizard-confirm-name">
                  {draft.templateName.trim() || draft.catalogName || draft.catalogId}
                </span>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-text-muted">{t('communityWizard.summaryClientsLabel')}</span>
                <div className="flex flex-wrap gap-1.5" data-testid="community-wizard-confirm-clients">
                  {draft.selectedClients.map((clientId) => {
                    const meta = TEMPLATE_CLIENTS[clientId];
                    return (
                      <Badge key={clientId} variant={meta.nodeAccess === 'C' ? 'warning' : 'default'}>
                        {meta.label} ({meta.nodeAccess})
                      </Badge>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-text-muted">{t('communityWizard.summarySubLabel')}</span>
                <span className="text-xs font-medium text-text" data-testid="community-wizard-confirm-subscription">
                  {draft.skipSubscription || !draft.subscriptionUrl.trim()
                    ? t('communityWizard.summarySubSkipped')
                    : `${draft.subscriptionName.trim() || maskSubscriptionUrlForDisplay(draft.subscriptionUrl)} · ${t('communityWizard.summarySubStaged')}`}
                </span>
              </div>
            </div>

            {/* Honest C3a2b boundary notice: no fake download links */}
            <div
              data-testid="community-wizard-c3a2b-notice"
              className="flex items-start gap-2 rounded-[var(--radius-md)] border border-border bg-surface-muted px-3.5 py-2.5 text-xs text-text-muted"
            >
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <span>{t('communityWizard.c3a2bPendingNotice')}</span>
            </div>

            {createError ? (
              <p role="alert" data-testid="community-wizard-create-error" className="text-xs font-medium text-danger">
                {createError}
              </p>
            ) : null}

            {draft.operationResult.templateId ? (
              <div
                data-testid="community-wizard-created-banner"
                data-template-id={draft.operationResult.templateId}
                className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-success/40 bg-success/10 p-4"
              >
                <div className="flex items-start gap-2 text-sm font-medium text-text">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                  <span>
                    {t('communityWizard.createdRecordedNotice').replace('{id}', draft.operationResult.templateId)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="community-wizard-reset-draft-btn"
                    disabled={createMutation.isPending}
                    onClick={() => dispatchAndSave({ type: 'RESET' })}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>{t('communityWizard.startNewDraftBtn')}</span>
                  </Button>
                  <Link
                    to="/templates/$id"
                    params={{ id: draft.operationResult.templateId }}
                    data-testid="community-wizard-open-template-link"
                    className="inline-flex h-8 items-center justify-center gap-1.5 rounded-[var(--radius-md)] bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary-hover"
                  >
                    <span>{t('communityWizard.openTemplateBtn')}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
                <Button
                  type="button"
                  variant="outline"
                  data-testid="community-wizard-confirm-back-btn"
                  disabled={createMutation.isPending}
                  onClick={() => handleGoStep('bind')}
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>{t('communityWizard.backToEditBtn')}</span>
                </Button>
                <Button
                  type="button"
                  data-testid="community-wizard-create-btn"
                  disabled={inTelegram || createMutation.isPending}
                  onClick={handleCreateTemplate}
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>{createMutation.isPending ? t('common.loading') : t('communityWizard.createTemplateBtn')}</span>
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
