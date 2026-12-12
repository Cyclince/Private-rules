import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Info,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import type { PublicationWithLinks } from '../../../server/routes/publications';
import { getApp } from '../../../shared/apps';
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
  executeCommunityWizardDelivery,
  resolveWizardAccessPolicy,
  toWizardDoneLinks,
} from '../../lib/community-wizard-delivery';
import {
  canAdvanceFromBindStep,
  clearCommunityWizardCompletedResult,
  clearCommunityWizardDraft,
  COMMUNITY_WIZARD_STEPS,
  communityWizardReducer,
  createInitialCommunityWizardDraft,
  DEFAULT_COMMUNITY_WIZARD_DRAFT_KEY,
  DEFAULT_COMMUNITY_WIZARD_RESULT_KEY,
  loadCommunityWizardCompletedResult,
  loadCommunityWizardDraft,
  maskSubscriptionUrlForDisplay,
  saveCommunityWizardCompletedResult,
  saveCommunityWizardDraft,
  validateCommunitySubscriptionUrl,
  type CommunityWizardAction,
  type CommunityWizardCompletedResult,
  type CommunityWizardDraft,
  type CommunityWizardStep,
  type SubscriptionUrlValidationErrorCode,
} from '../../lib/community-wizard-draft';
import {
  authMeQueryOptions,
  invalidatePublications,
  invalidateTemplates,
  publicationDetailQueryOptions,
  publicationsListQueryOptions,
  queryKeys,
} from '../../lib/query';
import { useToast } from '../../lib/toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Input } from '../ui/input';
import type { CommunityCatalogSection } from './CommunityCatalogBrowser';
import { CommunityTemplatePlaza } from './CommunityTemplatePlaza';
import { WizardDoneLinks } from './WizardDoneLinks';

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
  resultKey?: string;
  initialPublicationId?: string;
  initialAppId?: string;
  catalogSection?: CommunityCatalogSection;
  onCatalogAppChange?: (appId: string | undefined) => void;
  onCatalogSectionChange?: (section: CommunityCatalogSection) => void;
  onPublicationIdChange?: (publicationId: string | null) => void;
};

export function CommunityTemplateWizard({
  draftKey = DEFAULT_COMMUNITY_WIZARD_DRAFT_KEY,
  resultKey = DEFAULT_COMMUNITY_WIZARD_RESULT_KEY,
  initialPublicationId,
  initialAppId,
  catalogSection,
  onCatalogAppChange,
  onCatalogSectionChange,
  onPublicationIdChange,
}: CommunityTemplateWizardProps) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const authQuery = useQuery(authMeQueryOptions());
  const inTelegram = isTelegramSession(authQuery.data);

  // Lazy initializer avoids overwriting freshly restored sessionStorage data on mount.
  const [draft, setDraft] = useState<CommunityWizardDraft>(() => {
    const loaded = loadCommunityWizardDraft({ draftKey });
    const preselectedClient = initialAppId ? (getApp(initialAppId)?.templateClientId ?? null) : null;
    const isFreshSession =
      loaded.catalogId === null &&
      loaded.step === 'start' &&
      !loaded.templateName &&
      !loaded.subscriptionName &&
      !loaded.subscriptionUrl &&
      loaded.operationResult.templateId === null &&
      loaded.operationResult.publicationId === null;
    if (preselectedClient && isFreshSession && loaded.selectedClients.length === 0) {
      return { ...loaded, selectedClients: [preselectedClient] };
    }
    return loaded;
  });
  const draftRef = useRef<CommunityWizardDraft>(draft);
  const [completedResult, setCompletedResult] = useState<CommunityWizardCompletedResult | null>(() =>
    loadCommunityWizardCompletedResult({ draftKey: resultKey }),
  );
  const [bindError, setBindError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const urlCodeRefs = useRef<Map<string, HTMLElement>>(new Map());

  const activePublicationId = initialPublicationId || completedResult?.publicationId || null;
  const isDoneMode = Boolean(activePublicationId);

  const publicationsMetaQuery = useQuery({
    ...publicationsListQueryOptions({ limit: 1 }),
    enabled: !isDoneMode && draft.step === 'confirm',
  });
  const ruleTokenConfigured =
    publicationsMetaQuery.data !== undefined ? publicationsMetaQuery.data.ruleTokenConfigured : null;

  const completedPubQuery = useQuery({
    ...publicationDetailQueryOptions(activePublicationId ?? ''),
    enabled: Boolean(activePublicationId),
  });

  const dispatchAndSave = useCallback(
    (action: CommunityWizardAction) => {
      const next = communityWizardReducer(draftRef.current, action);
      if (next !== draftRef.current) {
        draftRef.current = next;
        saveCommunityWizardDraft(next, { draftKey });
        setDraft(next);
      }
    },
    [draftKey],
  );

  const deliveryMutation = useMutation({
    mutationFn: async () =>
      executeCommunityWizardDelivery({
        draft: draftRef.current,
        ruleTokenConfigured,
        onDispatch: dispatchAndSave,
        api: {
          listTemplatesBySlug: async (slug) =>
            readApiJson<{ templates: TemplateRecord[] }>(
              await api.api.templates.$get({ query: { q: slug, limit: '20' } }),
            ),
          createTemplate: async (payload) =>
            readApiJson<{ template: TemplateRecord }>(
              await api.api.templates['from-community'].$post({ json: payload }),
            ),
          listPublicationsBySlug: async (templateId, slug) =>
            readApiJson<{ publications: PublicationWithLinks[] }>(
              await api.api.publications.$get({
                query: { templateId, q: slug, limit: '20' },
              }),
            ),
          createPublication: async (payload) =>
            readApiJson<{ publication: PublicationWithLinks; ruleTokenConfigured: boolean }>(
              await api.api.publications.$post({ json: payload }),
            ),
          bindSlot: async (publicationId, slotId, subscriptionUrl) =>
            readApiJson(
              await api.api.publications[':id'].slots[':slotId'].$put({
                param: { id: publicationId, slotId },
                json: { subscriptionUrl },
              }),
            ),
          getPublication: async (publicationId) =>
            readApiJson<{ publication: PublicationWithLinks; ruleTokenConfigured: boolean }>(
              await api.api.publications[':id'].$get({ param: { id: publicationId } }),
            ),
        },
      }),
    onSuccess: async (outcome) => {
      if (!outcome.ok) {
        if (outcome.reason === 'no_slot') {
          setCreateError(t('communityWizard.noSlotGuidance'));
        } else if (outcome.reason === 'publication_mismatch') {
          setCreateError(t('communityWizard.publicationMismatchError'));
        } else if (outcome.reason === 'access_policy_blocked') {
          setCreateError(
            draftRef.current.accessMode === 'public'
              ? t('communityWizard.publicConfirmRequiredError')
              : t('communityWizard.tokenRequiredToCreateError'),
          );
        } else {
          setCreateError(formatApiError(outcome.error, locale));
        }
        const invalidations: Promise<unknown>[] = [];
        if (outcome.templateId) invalidations.push(invalidateTemplates(queryClient, outcome.templateId));
        if (outcome.publicationId) invalidations.push(invalidatePublications(queryClient, outcome.publicationId));
        if (invalidations.length > 0) await Promise.all(invalidations);
        return;
      }

      setCreateError(null);
      const snapshot = draftRef.current;
      const completed: CommunityWizardCompletedResult = {
        schemaVersion: 1,
        completedAt: new Date().toISOString(),
        publicationId: outcome.publication.id,
        templateId: outcome.templateId,
        templateName: outcome.templateName,
        catalogId: snapshot.catalogId,
        catalogName: snapshot.catalogName,
        catalogAuthor: snapshot.catalogAuthor,
        catalogSpdx: snapshot.catalogSpdx,
        slotBindingStatus: outcome.slotBindingStatus,
        boundSlotName: outcome.boundSlotName,
        subscriptionName: snapshot.subscriptionName.trim(),
      };

      saveCommunityWizardCompletedResult(completed, { draftKey: resultKey });
      setCompletedResult(completed);
      clearCommunityWizardDraft({ draftKey });
      const fresh = createInitialCommunityWizardDraft();
      draftRef.current = fresh;
      setDraft(fresh);

      queryClient.setQueryData(queryKeys.publications.detail(outcome.publication.id), {
        publication: outcome.publication,
        ruleTokenConfigured: outcome.ruleTokenConfigured,
      });
      onPublicationIdChange?.(outcome.publication.id);

      await Promise.all([
        invalidateTemplates(queryClient, outcome.templateId),
        invalidatePublications(queryClient, outcome.publication.id),
      ]);
      notify({ title: t('communityWizard.createdToast'), variant: 'success' });
    },
    onError: (error) => {
      setCreateError(formatApiError(error, locale));
    },
  });

  const isPending = deliveryMutation.isPending;

  const accessPolicy = resolveWizardAccessPolicy({
    ruleTokenConfigured,
    accessMode: draft.accessMode,
    publicAccessConfirmed: draft.publicAccessConfirmed,
  });

  const handleGoStep = (target: CommunityWizardStep) => {
    if (isPending || isDoneMode) return;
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

  const handleStartNew = () => {
    if (isPending) return;
    setBindError(null);
    setCreateError(null);
    clearCommunityWizardCompletedResult({ draftKey: resultKey });
    setCompletedResult(null);
    clearCommunityWizardDraft({ draftKey });
    const fresh = createInitialCommunityWizardDraft();
    draftRef.current = fresh;
    setDraft(fresh);
    onPublicationIdChange?.(null);
  };

  const handleDeliver = () => {
    if (!draft.catalogId || inTelegram || isPending) {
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
    if (!draft.operationResult.publicationId && !accessPolicy.canSubmit) {
      if (accessPolicy.requiresPublicConfirmation && !draft.publicAccessConfirmed) {
        setCreateError(t('communityWizard.publicConfirmRequiredError'));
      } else if (draft.accessMode === 'token' && ruleTokenConfigured === false) {
        setCreateError(t('communityWizard.tokenRequiredToCreateError'));
      }
      return;
    }
    setCreateError(null);
    deliveryMutation.mutate();
  };

  const handleCopyDoneUrl = async (id: string, url: string) => {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      const el = urlCodeRefs.current.get(id);
      if (el && window.getSelection) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      notify({ title: t('common.copied') });
      return;
    }
    setCopiedKey(id);
    notify({ title: t('templates.copiedLinkToast'), variant: 'success' });
    setTimeout(() => {
      setCopiedKey((current) => (current === id ? null : current));
    }, 1800);
  };

  const urlValidation =
    !draft.skipSubscription && draft.subscriptionUrl.trim().length > 0
      ? validateCommunitySubscriptionUrl(draft.subscriptionUrl)
      : { ok: true as const };

  const hasClassCSelected = draft.selectedClients.some((id) => TEMPLATE_CLIENTS[id].nodeAccess === 'C');
  const effectiveStep: CommunityWizardStep = isDoneMode ? 'confirm' : draft.step;
  const currentStepIndex = COMMUNITY_WIZARD_STEPS.indexOf(effectiveStep);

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
              const isActive = effectiveStep === stepId;
              const isCompleted = idx < currentStepIndex;
              const canJump =
                !isDoneMode &&
                (stepId === 'start' ||
                  (stepId === 'bind' && Boolean(draft.catalogId)) ||
                  (stepId === 'confirm' && Boolean(draft.catalogId) && canAdvanceFromBindStep(draft).ok));

              return (
                <button
                  key={stepId}
                  type="button"
                  disabled={isPending || !canJump || isActive}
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
      {effectiveStep === 'start' ? (
        <div data-testid="community-wizard-step-start">
          <CommunityTemplatePlaza
            appId={initialAppId}
            section={catalogSection}
            onAppChange={(appId) => {
              onCatalogAppChange?.(appId);
              const client = appId ? getApp(appId)?.templateClientId : undefined;
              if (!draft.catalogId) dispatchAndSave({ type: 'SET_CLIENTS', clients: client ? [client] : [] });
            }}
            onSectionChange={onCatalogSectionChange}
            onSelect={(selection) => {
              if (isPending) return;
              setBindError(null);
              setCreateError(null);
              dispatchAndSave({
                type: 'SELECT_CATALOG',
                catalogId: selection.catalogId,
                catalogName: selection.entry.name,
                catalogAuthor: selection.entry.author,
                catalogSpdx: selection.entry.spdx,
                preview: selection.preview ?? null,
              });
            }}
          />
        </div>
      ) : null}

      {/* Step 2: Clients & Optional Subscription */}
      {effectiveStep === 'bind' ? (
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
                  {draft.catalogAuthor && draft.catalogSpdx ? (
                    <span className="text-xs text-text-muted" data-testid="community-wizard-source-meta">
                      {t('communityWizard.sourceMetaLabel')
                        .replace('{author}', draft.catalogAuthor)
                        .replace('{license}', draft.catalogSpdx)}
                    </span>
                  ) : null}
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

      {/* Step 3: Publish & Delivery Links */}
      {effectiveStep === 'confirm' ? (
        <Card data-testid="community-wizard-step-confirm">
          {isDoneMode && activePublicationId ? (
            <>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <CheckCircle2 className="h-5 w-5 text-success" />
                  <span>{t('wizard.doneTitle')}</span>
                </CardTitle>
                <CardDescription>{t('communityWizard.fineTuneHint')}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-5">
                {completedPubQuery.isLoading ? (
                  <div
                    data-testid="community-wizard-result-loading"
                    className="rounded-[var(--radius-md)] border border-border bg-surface-muted px-4 py-3 text-sm text-text-muted"
                  >
                    {t('communityWizard.loadingResult')}
                  </div>
                ) : completedPubQuery.isError || !completedPubQuery.data ? (
                  <div
                    data-testid="community-wizard-result-error"
                    className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-danger/40 bg-danger/10 p-4"
                  >
                    <p className="text-sm text-danger">{t('communityWizard.resultLoadError')}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="community-wizard-result-retry-btn"
                        onClick={() => void completedPubQuery.refetch()}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>{t('communityPlaza.retryBtn')}</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="community-wizard-reset-draft-btn"
                        onClick={handleStartNew}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>{t('communityWizard.startNewDraftBtn')}</span>
                      </Button>
                    </div>
                  </div>
                ) : (
                  (() => {
                    const pub = completedPubQuery.data.publication;
                    const tokenConfigured = completedPubQuery.data.ruleTokenConfigured;
                    const doneHasClassC = pub.clients.some((id) => TEMPLATE_CLIENTS[id].nodeAccess === 'C');
                    const slotStatus =
                      completedResult?.slotBindingStatus ?? (pub.bindings.length > 0 ? 'bound' : 'skipped');
                    const boundSlotLabel =
                      completedResult?.boundSlotName ?? pub.slots[0]?.name ?? pub.bindings[0]?.maskedUrl ?? null;
                    const displaySubNames =
                      pub.bindings.length > 0
                        ? [completedResult?.subscriptionName || boundSlotLabel || '']
                            .map((s) => s.trim())
                            .filter(Boolean)
                        : [];

                    return (
                      <>
                        <div
                          data-testid="community-wizard-created-banner"
                          data-template-id={pub.templateId}
                          data-publication-id={pub.id}
                          className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-success/40 bg-success/10 p-4"
                        >
                          <div className="flex items-start gap-2 text-sm font-medium text-text">
                            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                            <span>{t('communityWizard.createdRecordedNotice').replace('{id}', pub.templateId)}</span>
                          </div>
                          {completedResult?.catalogAuthor && completedResult?.catalogSpdx ? (
                            <p className="text-xs text-text-muted" data-testid="community-wizard-done-attribution">
                              {t('communityWizard.sourceMetaLabel')
                                .replace('{author}', completedResult.catalogAuthor)
                                .replace('{license}', completedResult.catalogSpdx)}
                            </p>
                          ) : null}
                          {pub.bindings.length > 0 && boundSlotLabel ? (
                            <p className="text-xs text-text-muted" data-testid="community-wizard-bound-slot-info">
                              {t('communityWizard.boundSubLabel').replace('{slot}', boundSlotLabel)}
                            </p>
                          ) : null}
                        </div>

                        {doneHasClassC ? (
                          <div
                            data-testid="community-wizard-class-c-done-notice"
                            className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs text-text"
                          >
                            <Info className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                            <span>{t('communityWizard.classCDoneNotice')}</span>
                          </div>
                        ) : null}

                        {slotStatus === 'no_slot' ? (
                          <div
                            data-testid="community-wizard-no-slot-notice"
                            className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning bg-surface-muted px-3.5 py-2.5 text-xs text-text"
                          >
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                            <span>{t('communityWizard.noSlotGuidance')}</span>
                          </div>
                        ) : pub.bindings.length === 0 ? (
                          <div
                            data-testid="community-wizard-skipped-sub-notice"
                            className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning bg-surface-muted px-3.5 py-2.5 text-xs text-text"
                          >
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                            <span>{t('communityWizard.skippedSubGuidance')}</span>
                          </div>
                        ) : null}

                        {pub.access === 'public' && pub.bindings.length > 0 ? (
                          <div
                            data-testid="community-wizard-public-bindings-notice"
                            className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning bg-surface-muted px-3.5 py-2.5 text-xs text-text"
                          >
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                            <span>{t('communityWizard.linksPublicWithBindingsHint')}</span>
                          </div>
                        ) : pub.access === 'token' && !tokenConfigured ? (
                          <div
                            data-testid="community-wizard-token-missing-notice"
                            className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning bg-surface-muted px-3.5 py-2.5 text-xs text-text"
                          >
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                            <span>{t('communityWizard.linksTokenMissingHint')}</span>
                          </div>
                        ) : null}

                        <div data-testid="community-wizard-done-links">
                          <WizardDoneLinks
                            publications={toWizardDoneLinks(pub)}
                            name={pub.templateName}
                            copiedKey={copiedKey}
                            onCopy={(id, url) => void handleCopyDoneUrl(id, url)}
                            onUrlElement={(id, element) => {
                              if (element) urlCodeRefs.current.set(id, element);
                              else urlCodeRefs.current.delete(id);
                            }}
                            subscriptionNames={displaySubNames}
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-testid="community-wizard-reset-draft-btn"
                            onClick={handleStartNew}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>{t('communityWizard.startNewDraftBtn')}</span>
                          </Button>
                          <Link
                            to="/templates/$id"
                            params={{ id: pub.templateId }}
                            data-testid="community-wizard-open-template-link"
                            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-[var(--radius-md)] bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover"
                          >
                            <span>{t('communityWizard.openTemplateBtn')}</span>
                            <ArrowRight className="h-4 w-4" />
                          </Link>
                        </div>
                      </>
                    );
                  })()
                )}
              </CardContent>
            </>
          ) : (
            <>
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

                  {draft.catalogAuthor && draft.catalogSpdx ? (
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <span className="text-xs text-text-muted" data-testid="community-wizard-confirm-source-meta">
                        {t('communityWizard.sourceMetaLabel')
                          .replace('{author}', draft.catalogAuthor)
                          .replace('{license}', draft.catalogSpdx)}
                      </span>
                    </div>
                  ) : null}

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

                {hasClassCSelected ? (
                  <div
                    data-testid="community-wizard-confirm-class-c-notice"
                    className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs text-text"
                  >
                    <Info className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                    <span>{t('communityWizard.classCNoOverwriteNotice')}</span>
                  </div>
                ) : null}

                {/* Access Mode Selection (safe token default; explicit confirmation for public) */}
                {!draft.operationResult.publicationId ? (
                  <div
                    data-testid="community-wizard-access-section"
                    className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-border p-4"
                  >
                    <span className="text-sm font-medium text-text">{t('communityWizard.accessSectionTitle')}</span>

                    {ruleTokenConfigured === false ? (
                      <div
                        data-testid="community-wizard-rule-token-missing-banner"
                        className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning/50 bg-warning/10 px-3 py-2.5 text-xs text-text"
                      >
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                        <span>{t('communityWizard.ruleTokenMissingBanner')}</span>
                      </div>
                    ) : null}

                    <div className="grid gap-2 sm:grid-cols-2">
                      <label className="flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-sm)] border border-border bg-surface p-3 text-xs">
                        <input
                          type="radio"
                          name="cw-access-mode"
                          value="token"
                          data-testid="community-wizard-access-token"
                          disabled={isPending}
                          checked={draft.accessMode === 'token'}
                          onChange={() => {
                            setCreateError(null);
                            dispatchAndSave({ type: 'SET_ACCESS_MODE', access: 'token' });
                          }}
                          className="mt-0.5 accent-primary"
                        />
                        <div className="flex flex-col gap-0.5">
                          <span className="font-medium text-text">{t('communityWizard.accessTokenLabel')}</span>
                          <span className="text-text-muted">{t('communityWizard.accessTokenDesc')}</span>
                        </div>
                      </label>

                      <label className="flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-sm)] border border-border bg-surface p-3 text-xs">
                        <input
                          type="radio"
                          name="cw-access-mode"
                          value="public"
                          data-testid="community-wizard-access-public"
                          disabled={isPending}
                          checked={draft.accessMode === 'public'}
                          onChange={() => {
                            setCreateError(null);
                            dispatchAndSave({ type: 'SET_ACCESS_MODE', access: 'public' });
                          }}
                          className="mt-0.5 accent-primary"
                        />
                        <div className="flex flex-col gap-0.5">
                          <span className="font-medium text-text">{t('communityWizard.accessPublicLabel')}</span>
                          <span className="text-text-muted">{t('communityWizard.accessPublicDesc')}</span>
                        </div>
                      </label>
                    </div>

                    {draft.accessMode === 'public' ? (
                      <label className="flex cursor-pointer items-start gap-2 rounded-[var(--radius-sm)] border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-text">
                        <input
                          type="checkbox"
                          data-testid="community-wizard-public-confirm-checkbox"
                          disabled={isPending}
                          checked={draft.publicAccessConfirmed}
                          onChange={(e) => {
                            setCreateError(null);
                            dispatchAndSave({ type: 'SET_PUBLIC_ACCESS_CONFIRMED', confirmed: e.target.checked });
                          }}
                          className="mt-0.5 h-4 w-4 rounded border-border accent-primary"
                        />
                        <span>{t('communityWizard.publicConfirmCheckbox')}</span>
                      </label>
                    ) : null}
                  </div>
                ) : null}

                {draft.operationResult.publicationId ? (
                  <div
                    data-testid="community-wizard-partial-banner"
                    data-template-id={draft.operationResult.templateId ?? ''}
                    data-publication-id={draft.operationResult.publicationId}
                    className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border border-warning/50 bg-warning/10 p-4 text-xs text-text"
                  >
                    <div className="flex items-start gap-2 font-medium">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                      <span>
                        {(draft.operationResult.slotBindingStatus === 'no_slot'
                          ? t('communityWizard.noSlotPartialBanner')
                          : t('communityWizard.partialCreatedBanner')
                        )
                          .replace('{templateId}', draft.operationResult.templateId ?? '')
                          .replace('{publicationId}', draft.operationResult.publicationId)}
                      </span>
                    </div>
                    {draft.operationResult.templateId ? (
                      <div className="flex justify-end">
                        <Link
                          to="/templates/$id"
                          params={{ id: draft.operationResult.templateId }}
                          data-testid="community-wizard-partial-open-template-link"
                          className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 text-xs font-medium text-text hover:bg-surface-muted"
                        >
                          <span>{t('communityWizard.openTemplateBtn')}</span>
                          <ArrowRight className="h-3 w-3" />
                        </Link>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {createError ? (
                  <p
                    role="alert"
                    data-testid="community-wizard-create-error"
                    className="text-xs font-medium text-danger"
                  >
                    {createError}
                  </p>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      data-testid="community-wizard-confirm-back-btn"
                      disabled={isPending}
                      onClick={() => handleGoStep('bind')}
                    >
                      <ArrowLeft className="h-4 w-4" />
                      <span>{t('communityWizard.backToEditBtn')}</span>
                    </Button>
                    {draft.operationResult.templateId || draft.operationResult.publicationId ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-testid="community-wizard-reset-draft-btn"
                        disabled={isPending}
                        onClick={handleStartNew}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>{t('communityWizard.startNewDraftBtn')}</span>
                      </Button>
                    ) : null}
                  </div>

                  {draft.operationResult.publicationId ? (
                    <Button
                      type="button"
                      data-testid="community-wizard-retry-btn"
                      disabled={inTelegram || isPending}
                      onClick={handleDeliver}
                    >
                      <RefreshCw className="h-4 w-4" />
                      <span>
                        {isPending
                          ? t('common.loading')
                          : draft.operationResult.slotBindingStatus === 'failed'
                            ? t('communityWizard.retryBindBtn')
                            : t('communityWizard.continueDeliveryBtn')}
                      </span>
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      data-testid="community-wizard-create-btn"
                      disabled={inTelegram || isPending || !accessPolicy.canSubmit}
                      onClick={handleDeliver}
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      <span>{isPending ? t('common.loading') : t('communityWizard.createTemplateBtn')}</span>
                    </Button>
                  )}
                </div>
              </CardContent>
            </>
          )}
        </Card>
      ) : null}
    </div>
  );
}
