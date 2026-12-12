import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Blocks, Code2, Layers, Search, ShieldCheck } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { LintReport } from '../../../domain/templates';
import type { lintTemplate } from '../../../domain/templates/lint';
import { resolveTemplateCards } from '../../../domain/templates/model';
import type { AppCard } from '../../../shared/schemas/card';
import { useI18n, type MessageKey } from '../../i18n';
import { Button } from '../ui/button';
import { formatApiError } from '../../lib/api';
import { isTelegramSession } from '../../lib/auth-guard';
import { authMeQueryOptions } from '../../lib/query';
import { useToast } from '../../lib/toast';
import { Card, CardContent } from '../ui/card';
import type { QuickObjectSelection } from './TemplateQuickEditDialog';
import { InsertRulesetDialog } from './InsertRulesetDialog';
import { TemplateCanvas, type EditorCenterTab } from './TemplateCanvas';
import { TemplateCatalogSidebar } from './TemplateCatalogSidebar';
import { TemplateLintPanel } from './TemplateLintPanel';
import { TemplateWorkspaceBar } from './TemplateWorkspaceBar';
import { buildAddCardOp } from './template-editor-helpers';
import { useTemplateWorkspace, type TemplateWorkspace } from './useTemplateWorkspace';

type LintTemplateFn = typeof lintTemplate;

const TemplatePreviewPanel = lazy(() =>
  import('./TemplatePreviewPanel').then((m) => ({ default: m.TemplatePreviewPanel })),
);
const TemplateProbePanel = lazy(() => import('./TemplateProbePanel').then((m) => ({ default: m.TemplateProbePanel })));

export type EditorMobileStep = 'catalog' | 'editor' | 'inspect';
export type EditorRightPanelTab = 'lint' | 'probe' | 'preview';

type TemplateAdvancedEditorProps = {
  templateId: string;
  activeStep: EditorMobileStep;
  activeTab: EditorCenterTab;
  activePanel: EditorRightPanelTab;
  workspace?: TemplateWorkspace;
  hideWorkspaceBar?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onOpenQuickEdit?: (selection: QuickObjectSelection) => void;
  onUpdateSearch: (patch: {
    step?: EditorMobileStep;
    editorTab?: EditorCenterTab;
    panel?: EditorRightPanelTab;
  }) => void;
};

/**
 * Visual 3-column template editor (dnd-kit canvas, linter, probe, and preview).
 * Lazily loaded only when the user opens "可视化编辑" (`mode=visual`).
 */
export function TemplateAdvancedEditor(props: TemplateAdvancedEditorProps) {
  if (props.workspace) {
    return <TemplateAdvancedEditorInner {...props} workspace={props.workspace} />;
  }
  return <StandaloneTemplateAdvancedEditor {...props} />;
}

function StandaloneTemplateAdvancedEditor(props: TemplateAdvancedEditorProps) {
  const authQuery = useQuery(authMeQueryOptions());
  const inTelegram = isTelegramSession(authQuery.data);
  const workspace = useTemplateWorkspace(props.templateId, inTelegram);
  return <TemplateAdvancedEditorInner {...props} workspace={workspace} />;
}

function TemplateAdvancedEditorInner({
  templateId,
  onOpenQuickEdit,
  activeStep,
  activeTab,
  activePanel,
  workspace,
  hideWorkspaceBar = false,
  onUpdateSearch,
}: TemplateAdvancedEditorProps & { workspace: TemplateWorkspace }) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const authQuery = useQuery(authMeQueryOptions());
  const inTelegram = isTelegramSession(authQuery.data);

  const { detailQuery, serverTemplate, resolvedBody, baselineBody } = workspace;
  const effectiveReadOnly = inTelegram || workspace.isSaving;

  const [lintFn, setLintFn] = useState<LintTemplateFn | null>(null);
  const [insertDialogOpen, setInsertDialogOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void import('../../../domain/templates/lint').then((mod) => {
      if (!cancelled) {
        setLintFn(() => mod.lintTemplate);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const lintReport = useMemo<LintReport | null>(() => {
    if (!lintFn || !resolvedBody) return null;
    return lintFn({
      body: resolvedBody,
      cards: workspace.cardMap,
      previousBody: baselineBody ?? undefined,
      catalogIndex: workspace.catalogIndex,
    });
  }, [baselineBody, lintFn, resolvedBody, workspace.cardMap, workspace.catalogIndex]);

  const reorderDiffIssue = useMemo(
    () => lintReport?.issues.find((issue) => issue.code === 'reorder-diff'),
    [lintReport],
  );

  const resolvedCards = useMemo(
    () => (resolvedBody ? resolveTemplateCards(resolvedBody, workspace.cards).cards : []),
    [resolvedBody, workspace.cards],
  );

  const handleAddCardFromCatalog = (card: AppCard) => {
    if (effectiveReadOnly || workspace.hasInvalidCode || !resolvedBody) return;
    if (workspace.addedCardIds.has(card.id)) return;
    const op = buildAddCardOp(resolvedBody.cards, workspace.cardMap, card);
    workspace.applyOp(op);
    notify({ title: `${t('templates.editorCardAddedToast')}: ${card.name}`, variant: 'success' });
  };

  if (detailQuery.isLoading) {
    return (
      <div className="flex flex-col gap-4">
        <div className="h-14 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="h-96 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
          <div className="h-96 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
          <div className="h-96 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
        </div>
      </div>
    );
  }

  if (detailQuery.isError || !serverTemplate || !resolvedBody || !baselineBody) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
          <AlertTriangle className="h-8 w-8 text-warning" />
          <p className="text-sm font-medium text-text">
            {detailQuery.error ? formatApiError(detailQuery.error, locale) : t('templates.editorNotFound')}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div data-testid="template-editor-page" className="flex flex-col gap-3">
      {!hideWorkspaceBar ? <TemplateWorkspaceBar workspace={workspace} inTelegram={inTelegram} /> : null}

      {/* Mobile / Tablet Stepper (< lg) */}
      <nav
        aria-label="Editor steps"
        data-testid="editor-mobile-stepper"
        className={`grid grid-cols-3 gap-1 rounded-[var(--radius-md)] border border-border bg-surface p-1 ${activeTab === 'mindmap' ? '' : 'lg:hidden'}`}
      >
        {(
          [
            { id: 'catalog', label: t('templates.editorStepCatalog'), icon: Blocks },
            { id: 'editor', label: t('templates.editorStepCanvas'), icon: Layers },
            { id: 'inspect', label: t('templates.editorStepInspect'), icon: ShieldCheck },
          ] as const
        ).map((step) => {
          const Icon = step.icon;
          return (
            <button
              key={step.id}
              type="button"
              data-testid={`editor-step-${step.id}`}
              onClick={() => onUpdateSearch({ step: step.id })}
              className={`flex cursor-pointer items-center justify-center gap-1 rounded-[var(--radius-sm)] px-2 py-2 text-xs font-medium transition-colors ${
                activeStep === step.id ? 'bg-primary text-primary-foreground' : 'text-text-muted hover:text-text'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{step.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Main 3-Column Desktop Layout / Step-Switched Mobile Layout */}
      <div
        className={`grid grid-cols-1 items-start gap-3 ${activeTab === 'mindmap' ? '' : 'lg:grid-cols-[235px_minmax(0,1fr)_315px] xl:grid-cols-[255px_minmax(0,1fr)_360px]'}`}
      >
        <div
          className={
            activeStep === 'catalog' ? 'block min-w-0' : activeTab === 'mindmap' ? 'hidden' : 'hidden min-w-0 lg:block'
          }
        >
          <TemplateCatalogSidebar
            cards={workspace.cards}
            catalogItems={workspace.catalogItems}
            addedCardIds={workspace.addedCardIds}
            readOnly={effectiveReadOnly}
            onAddCard={handleAddCardFromCatalog}
          />
        </div>

        <div
          className={
            activeStep === 'editor' ? 'block min-w-0' : activeTab === 'mindmap' ? 'hidden' : 'hidden min-w-0 lg:block'
          }
        >
          <TemplateCanvas
            body={resolvedBody}
            cardMap={workspace.cardMap}
            externalSourceLabel={serverTemplate.upstreamMeta?.sourceName?.trim() || serverTemplate.name}
            activeTab={activeTab}
            readOnly={effectiveReadOnly}
            reorderDiffIssue={reorderDiffIssue}
            onTabChange={(tab) => onUpdateSearch({ editorTab: tab })}
            onApplyOp={workspace.applyOp}
            onApplyOps={workspace.applyOps}
            onOpenInsertRuleset={() => setInsertDialogOpen(true)}
            layoutKey={templateId}
            onAddObject={onOpenQuickEdit ? (kind, id) => onOpenQuickEdit({ kind, id }) : undefined}
            onEditObject={
              onOpenQuickEdit && !effectiveReadOnly
                ? (kind, id) => onOpenQuickEdit({ kind, id, edit: true })
                : undefined
            }
          />
          {activeTab === 'mindmap' ? (
            <details
              className="mt-3 rounded-md border border-border bg-surface p-3"
              data-testid="workbench-visual-modules"
            >
              <summary className="cursor-pointer text-sm font-medium">
                {t('workbench.module')} · {resolvedBody.modules.filter((mod) => mod.enabled).length}
              </summary>
              <div className="mt-3 flex flex-wrap gap-2">
                {resolvedBody.modules
                  .filter((mod) => mod.enabled)
                  .map((mod) => (
                    <Button
                      type="button"
                      key={mod.id}
                      variant="outline"
                      size="sm"
                      disabled={effectiveReadOnly}
                      onClick={() => onOpenQuickEdit?.({ kind: 'module', id: mod.id, edit: true })}
                    >
                      {t(`wizard.module.${mod.id}.name` as MessageKey)}
                    </Button>
                  ))}
                {!effectiveReadOnly && onOpenQuickEdit ? (
                  <Button type="button" size="sm" variant="outline" onClick={() => onOpenQuickEdit({ kind: 'module' })}>
                    {t('workbench.add')}
                  </Button>
                ) : null}
              </div>
            </details>
          ) : null}
        </div>

        <aside
          data-testid="editor-right-panel"
          className={`${activeStep === 'inspect' ? 'flex' : activeTab === 'mindmap' ? 'hidden' : 'hidden lg:flex'} min-w-0 flex-col gap-3 rounded-[var(--radius-lg)] border border-border bg-surface p-3`}
        >
          <div className="grid grid-cols-4 gap-1 rounded-[var(--radius-md)] border border-border bg-bg p-1">
            {(
              [
                {
                  id: 'lint',
                  label: t('templates.editorPanelLint'),
                  icon: ShieldCheck,
                  count: lintReport ? lintReport.errorCount + lintReport.warningCount : 0,
                },
                { id: 'probe', label: t('templates.editorPanelProbe'), icon: Search },
                { id: 'preview', label: t('templates.editorPanelPreview'), icon: Code2 },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`editor-panel-tab-${item.id}`}
                  onClick={() => onUpdateSearch({ panel: item.id })}
                  className={`flex cursor-pointer flex-col items-center justify-center gap-0.5 rounded-[var(--radius-sm)] px-1.5 py-1.5 text-[11px] font-medium transition-colors ${
                    activePanel === item.id ? 'bg-primary text-primary-foreground' : 'text-text-muted hover:text-text'
                  }`}
                >
                  <div className="flex items-center gap-1">
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    {'count' in item && item.count > 0 ? (
                      <span className="rounded-full bg-warning/20 px-1 text-[10px] font-semibold">{item.count}</span>
                    ) : null}
                  </div>
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>

          {activePanel === 'lint' ? (
            lintReport ? (
              <TemplateLintPanel
                templateId={serverTemplate.id}
                body={resolvedBody}
                previousBody={baselineBody}
                localReport={lintReport}
              />
            ) : (
              <div className="flex flex-col gap-2 py-4" data-testid="editor-lint-loading">
                <div className="h-8 animate-pulse rounded-[var(--radius-sm)] bg-surface-muted" />
                <div className="h-24 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />
                <p className="text-center text-xs text-text-muted">{t('common.loading')}</p>
              </div>
            )
          ) : (
            <Suspense fallback={<div className="h-56 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />}>
              {activePanel === 'probe' ? (
                <TemplateProbePanel
                  templateId={serverTemplate.id}
                  body={resolvedBody}
                  cardMap={workspace.cardMap}
                  catalogIndex={workspace.catalogIndex}
                />
              ) : activePanel === 'preview' ? (
                <TemplatePreviewPanel
                  templateId={serverTemplate.id}
                  templateName={workspace.name || serverTemplate.name}
                  body={resolvedBody}
                  cardMap={workspace.cardMap}
                  catalogIndex={workspace.catalogIndex}
                />
              ) : null}
            </Suspense>
          )}
        </aside>
      </div>

      <InsertRulesetDialog
        open={insertDialogOpen}
        onOpenChange={setInsertDialogOpen}
        templateId={serverTemplate.id}
        resolvedBody={resolvedBody}
        resolvedCards={resolvedCards}
        globalCards={workspace.cards}
        readOnly={effectiveReadOnly || workspace.hasInvalidCode}
        dirtyBlocked={false}
        onApplyOp={workspace.applyOp}
        onApplyOps={workspace.applyOps}
      />
    </div>
  );
}
