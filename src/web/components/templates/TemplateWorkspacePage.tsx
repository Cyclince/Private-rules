import { CLIENT_CAPABILITIES } from '../../../domain/templates/capabilities';
import type { QuickObjectSelection } from './TemplateQuickEditDialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  History,
  LayoutTemplate,
  MoreHorizontal,
  Pencil,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import type { TemplateRecord } from '../../../shared/schemas/template';
import { useI18n, type MessageKey } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import { isTelegramSession } from '../../lib/auth-guard';
import {
  authMeQueryOptions,
  invalidatePublications,
  invalidateTemplates,
  settingsDetailQueryOptions,
  templateSimpleQueryOptions,
} from '../../lib/query';
import { sharedElementStyle, SHARED_ELEMENT_NAMES } from '../../lib/shared-element';
import { useToast } from '../../lib/toast';
import { ActionMenu } from '../ui/action-menu';
import { Button } from '../ui/button';
import { Card, CardContent } from '../ui/card';
import { Input } from '../ui/input';
import { SlidingIndicator, useSlidingIndicator } from '../ui/sliding-indicator';
import { TemplateWorkspaceBar } from './TemplateWorkspaceBar';
import { TemplateDetailTabs } from './detail/TemplateDetailTabs';
import {
  EDITOR_MODE_IDS,
  type DetailTab,
  type EditorCenterTab,
  type EditorMobileStep,
  type EditorRightPanelTab,
  type TemplateDetailSearch,
  type TemplateEditorMode,
} from './template-detail-search';
import { useTemplateWorkspace } from './useTemplateWorkspace';

// Each editing mode and tab panel is a separate lazy chunk so CodeMirror, yaml,
// lintTemplate, and dnd-kit never enter the route's initial chunk.
const TemplateSimpleModePanel = lazy(() =>
  import('./TemplateSimpleModePanel').then((m) => ({ default: m.TemplateSimpleModePanel })),
);
const TemplateCodeModePanel = lazy(() =>
  import('./TemplateCodeModePanel').then((m) => ({ default: m.TemplateCodeModePanel })),
);
const TemplateModulesTab = lazy(() => import('./TemplateModulesTab').then((m) => ({ default: m.TemplateModulesTab })));
const TemplateSimpleOutputTab = lazy(() =>
  import('./TemplateSimpleOutputTab').then((m) => ({ default: m.TemplateSimpleOutputTab })),
);
const TemplateAdvancedEditor = lazy(() =>
  import('./TemplateAdvancedEditor').then((m) => ({ default: m.TemplateAdvancedEditor })),
);
const TemplateAdvancedNodesPanel = lazy(() =>
  import('./TemplateAdvancedNodesPanel').then((m) => ({ default: m.TemplateAdvancedNodesPanel })),
);
const TemplateAdvancedOutputPanel = lazy(() =>
  import('./TemplateAdvancedOutputPanel').then((m) => ({
    default: m.TemplateAdvancedOutputPanel,
  })),
);
const TemplateConsistencyPanel = lazy(() =>
  import('./TemplateConsistencyPanel').then((m) => ({
    default: m.TemplateConsistencyPanel,
  })),
);
const HistoryDrawer = lazy(() => import('../history/HistoryDrawer').then((m) => ({ default: m.HistoryDrawer })));
const TemplateModificationsDrawer = lazy(() =>
  import('./TemplateModificationsDrawer').then((m) => ({
    default: m.TemplateModificationsDrawer,
  })),
);
const DeleteConfirmDialog = lazy(() =>
  import('../rulesets/DeleteConfirmDialog').then((m) => ({ default: m.DeleteConfirmDialog })),
);
const TemplateUpstreamBar = lazy(() =>
  import('./TemplateUpstreamBar').then((m) => ({ default: m.TemplateUpstreamBar })),
);

const TemplateRuleOutputProfiles = lazy(() =>
  import('./TemplateRuleOutputProfiles').then((m) => ({ default: m.TemplateRuleOutputProfiles })),
);
const TemplateQuickEditDialog = lazy(() =>
  import('./TemplateQuickEditDialog').then((module) => ({ default: module.TemplateQuickEditDialog })),
);

function TemplateModeSwitch({
  activeMode,
  onSelect,
}: {
  activeMode: TemplateEditorMode;
  onSelect: (mode: TemplateEditorMode) => void;
}) {
  const { t } = useI18n();
  const { containerRef, rect } = useSlidingIndicator<HTMLDivElement>({
    selector: '[data-state="active"]',
  });

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const nextIdx = (index + delta + EDITOR_MODE_IDS.length) % EDITOR_MODE_IDS.length;
    onSelect(EDITOR_MODE_IDS[nextIdx]);
  };

  return (
    <div
      ref={containerRef}
      role="radiogroup"
      aria-label={t('templateDetail.modeSwitchAriaLabel')}
      data-testid="template-mode-switch"
      data-mode={activeMode}
      className="relative flex items-center gap-0.5 rounded-[var(--radius-md)] border border-border bg-bg p-0.5"
    >
      <SlidingIndicator rect={rect} dataTestId="template-mode-indicator" className="bg-primary/12" />
      {EDITOR_MODE_IDS.map((modeId, index) => {
        const active = modeId === activeMode;
        return (
          <button
            key={modeId}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            data-state={active ? 'active' : 'inactive'}
            data-testid={`template-mode-${modeId}`}
            onClick={() => onSelect(modeId)}
            onKeyDown={(e) => handleKeyDown(e, index)}
            className={`relative z-10 cursor-pointer rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-semibold transition-colors ${
              active ? 'text-primary' : 'text-text-muted hover:text-text'
            }`}
          >
            {t(`templateDetail.mode.${modeId}` as MessageKey)}
          </button>
        );
      })}
    </div>
  );
}

export function TemplateWorkspacePage() {
  const { id } = useParams({ from: '/templates/$id' });
  const search = useSearch({ from: '/templates/$id' });
  const routeNavigate = useNavigate({ from: '/templates/$id' });
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t, locale } = useI18n();
  const { notify } = useToast();

  const onUpdateSearch = (patch: Partial<TemplateDetailSearch>) => {
    void routeNavigate({
      search: (prev) => ({
        ...prev,
        ...patch,
      }),
      replace: true,
    });
  };

  const authQuery = useQuery(authMeQueryOptions());
  const inTelegram = isTelegramSession(authQuery.data);
  const simpleQuery = useQuery(templateSimpleQueryOptions(id));
  const settingsQuery = useQuery(settingsDetailQueryOptions());
  const experienceMode = settingsQuery.data?.settings.experienceMode;

  const workspace = useTemplateWorkspace(id, inTelegram);

  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [modificationsOpen, setModificationsOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [quickEdit, setQuickEdit] = useState<QuickObjectSelection | null>(null);
  const openQuickEdit = (selection: QuickObjectSelection) => {
    if (!inTelegram && !workspace.isSaving && !workspace.hasInvalidCode) setQuickEdit(selection);
  };

  const view = simpleQuery.data;
  const activeMode: TemplateEditorMode = search.mode ?? 'simple';
  const activeTab: DetailTab = search.tab ?? 'routing';
  const activeStep: EditorMobileStep = search.step ?? 'editor';
  const activeEditorTab: EditorCenterTab = search.editorTab ?? 'mindmap';
  const activePanel: EditorRightPanelTab = search.panel ?? (experienceMode === 'expert' ? 'preview' : 'lint');

  useEffect(() => {
    if (view?.template.name && !editingName) {
      setNameInput(view.template.name);
    }
  }, [editingName, view?.template.name]);

  const handleSelectMode = (nextMode: TemplateEditorMode) => {
    if (nextMode === activeMode) return;
    if (activeMode === 'code' && workspace.hasInvalidCode) {
      notify({ title: t('templateDetail.codeSwitchBlockedToast'), variant: 'danger' });
      return;
    }
    onUpdateSearch({ mode: nextMode, tab: 'routing' });
  };

  const renameMutation = useMutation({
    mutationFn: async (nextName: string) =>
      readApiJson<{ template: TemplateRecord }>(
        await api.api.templates[':id'].$patch({
          param: { id },
          json: { name: nextName },
        }),
      ),
    onSuccess: async () => {
      setEditingName(false);
      await invalidateTemplates(queryClient, id);
      notify({ title: t('templateDetail.renamedToast'), variant: 'success' });
    },
    onError: (err) => {
      notify({ title: formatApiError(err, locale), variant: 'danger' });
    },
  });

  const duplicateMutation = useMutation({
    mutationFn: async () => {
      const detail = await readApiJson<{ template: TemplateRecord }>(
        await api.api.templates[':id'].$get({ param: { id } }),
      );
      const tpl = detail.template;
      return readApiJson<{ template: TemplateRecord }>(
        await api.api.templates.$post({
          json: {
            name: tpl.name,
            description: tpl.description,
            baseKind: tpl.baseKind,
            ...(tpl.baseSourceUrl ? { baseSourceUrl: tpl.baseSourceUrl } : {}),
            baseBody: tpl.baseBody,
            overlay: tpl.overlay,
            note: `${t('templates.duplicatedFrom')} ${tpl.slug}`,
          },
        }),
      );
    },
    onSuccess: async (data) => {
      await invalidateTemplates(queryClient);
      notify({ title: t('templates.duplicatedToast'), variant: 'success' });
      void navigate({ to: '/templates/$id', params: { id: data.template.id } });
    },
    onError: (err) => {
      notify({ title: formatApiError(err, locale), variant: 'danger' });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => readApiJson(await api.api.templates[':id'].$delete({ param: { id } })),
    onSuccess: async () => {
      setDeleteOpen(false);
      await Promise.all([invalidateTemplates(queryClient), invalidatePublications(queryClient)]);
      notify({ title: t('templates.deletedToast'), variant: 'success' });
      void navigate({ to: '/templates' });
    },
    onError: (err) => {
      notify({ title: formatApiError(err, locale), variant: 'danger' });
    },
  });

  const handleSaveName = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = nameInput.trim();
    if (!trimmed || !view) return;
    if (trimmed === view.template.name) {
      setEditingName(false);
      return;
    }
    renameMutation.mutate(trimmed);
  };

  if (simpleQuery.isLoading) {
    return (
      <div className="flex flex-col gap-4">
        <div className="h-14 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
        <div className="h-10 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />
        <div className="h-80 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
      </div>
    );
  }

  if (simpleQuery.isError || !view) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
          <AlertTriangle className="h-8 w-8 text-warning" />
          <p className="text-sm font-medium text-text">
            {simpleQuery.error ? formatApiError(simpleQuery.error, locale) : t('templates.editorNotFound')}
          </p>
          <Link
            to="/templates"
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-md)] border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text hover:bg-surface-muted"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t('templateDetail.backToTemplates')}</span>
          </Link>
        </CardContent>
      </Card>
    );
  }

  const moreMenuItems = [
    {
      key: 'history',
      label: t('templateDetail.menuHistory'),
      icon: <History className="h-4 w-4 text-text-muted" />,
      testId: 'template-menu-history',
      onSelect: () => setHistoryOpen(true),
    },
    ...(!inTelegram
      ? [
          {
            key: 'duplicate',
            label: t('templateDetail.menuDuplicate'),
            icon: <Copy className="h-4 w-4 text-text-muted" />,
            testId: 'template-menu-duplicate',
            disabled: duplicateMutation.isPending,
            onSelect: () => duplicateMutation.mutate(),
          },
          {
            key: 'delete',
            label: t('templateDetail.menuDelete'),
            icon: <Trash2 className="h-4 w-4 text-danger" />,
            testId: 'template-menu-delete',
            danger: true,
            onSelect: () => setDeleteOpen(true),
          },
        ]
      : []),
  ];

  const tabs: ReadonlyArray<{ id: DetailTab; label: string }> = [
    { id: 'routing', label: t('templateDetail.tabRouting') },
    { id: 'nodes', label: t('templateDetail.tabNodes') },
    { id: 'modules', label: t('templateDetail.tabModules') },
    { id: 'output', label: t('templateDetail.tabOutput') },
  ];

  return (
    <div data-testid="template-detail-page" className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-border bg-surface px-3.5 py-3 shadow-sm">
        <div className="flex w-full min-w-0 items-center gap-2.5 sm:w-auto sm:flex-1">
          <Link
            to="/templates"
            data-testid="editor-back-btn"
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[var(--radius-md)] border border-border bg-bg px-2.5 text-xs font-medium text-text-muted transition-colors hover:bg-surface-muted hover:text-text"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t('templateDetail.backToTemplates')}</span>
          </Link>

          {editingName && !inTelegram ? (
            <form onSubmit={handleSaveName} className="flex min-w-0 flex-1 items-center gap-1.5">
              <Input
                autoFocus
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                data-testid="template-rename-input"
                className="h-8 max-w-xs text-sm"
              />
              <Button
                type="submit"
                size="icon"
                variant="primary"
                aria-label={t('common.save')}
                data-testid="template-rename-save"
                disabled={renameMutation.isPending || !nameInput.trim()}
              >
                <Check className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t('common.cancel')}
                onClick={() => {
                  setEditingName(false);
                  setNameInput(view.template.name);
                }}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </form>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5">
              <span
                aria-hidden="true"
                style={sharedElementStyle(SHARED_ELEMENT_NAMES.templatesIcon)}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-surface-muted"
              >
                <LayoutTemplate className="h-4 w-4 text-text-muted" strokeWidth={1.6} />
              </span>
              <h1
                data-testid="template-detail-title"
                style={sharedElementStyle(SHARED_ELEMENT_NAMES.templatesTitle)}
                className="truncate text-base font-semibold text-text sm:text-lg"
              >
                {view.template.name}
              </h1>
              {!inTelegram ? (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t('templateDetail.renameBtn')}
                  data-testid="template-rename-btn"
                  onClick={() => {
                    setNameInput(view.template.name);
                    setEditingName(true);
                  }}
                >
                  <Pencil className="h-3.5 w-3.5 text-text-muted" />
                </Button>
              ) : null}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <TemplateModeSwitch activeMode={activeMode} onSelect={handleSelectMode} />

          <ActionMenu
            align="end"
            menuTestId="template-more-menu"
            trigger={({ open, toggle }) => (
              <Button
                type="button"
                size="icon"
                variant="outline"
                aria-label={t('templateDetail.moreActions')}
                aria-expanded={open}
                aria-haspopup="menu"
                data-testid="template-more-menu-btn"
                onClick={toggle}
              >
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            )}
            items={moreMenuItems}
          />
        </div>
      </header>

      <Suspense fallback={null}>
        <TemplateUpstreamBar
          templateId={id}
          readOnly={inTelegram}
          hasUnsavedChanges={workspace.hasUnsavedChanges}
          onOpenModifications={() => setModificationsOpen(true)}
        />
      </Suspense>

      {inTelegram ? (
        <div
          role="status"
          data-testid="templates-telegram-readonly"
          className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-warning bg-surface-muted px-3.5 py-2.5 text-xs text-text"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <span>{t('templates.listTelegramReadOnly')}</span>
        </div>
      ) : null}

      <TemplateWorkspaceBar
        workspace={workspace}
        inTelegram={inTelegram}
        onRestoredDraft={(res) => {
          if (res.restoredInvalidCode) {
            onUpdateSearch({ mode: 'code', tab: 'routing' });
          }
        }}
      />

      {workspace.canUndoQuickEdit ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          disabled={workspace.isSaving}
          onClick={workspace.undoQuickEdit}
          data-testid="workbench-undo"
        >
          {t('workbench.undo')}
        </Button>
      ) : null}
      <TemplateDetailTabs
        tabs={tabs.map((tab) => ({ id: tab.id, label: tab.label, testId: `template-tab-${tab.id}` }))}
        activeTab={activeTab}
        ariaLabel={t('templateDetail.tabsAriaLabel')}
        onSelect={(tab) => onUpdateSearch({ tab })}
      />

      <div
        key={`${activeTab}:${activeTab === 'routing' ? activeMode : 'shared'}`}
        className="motion-tab-panel flex flex-col gap-4"
      >
        <Suspense
          fallback={
            <div className="flex flex-col gap-3" data-testid="template-tab-loading">
              <div className="h-24 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
              <div className="h-64 animate-pulse rounded-[var(--radius-lg)] bg-surface-muted" />
            </div>
          }
        >
          {activeTab === 'routing' ? (
            activeMode === 'simple' ? (
              <TemplateSimpleModePanel workspace={workspace} readOnly={inTelegram} onOpenQuickEdit={openQuickEdit} />
            ) : activeMode === 'visual' ? (
              <TemplateAdvancedEditor
                templateId={id}
                workspace={workspace}
                onOpenQuickEdit={openQuickEdit}
                hideWorkspaceBar
                activeStep={activeStep}
                activeTab={activeEditorTab}
                activePanel={activePanel}
                onUpdateSearch={(patch) => onUpdateSearch(patch)}
              />
            ) : (
              <TemplateCodeModePanel
                workspace={workspace}
                readOnly={inTelegram}
                clientCapabilities={CLIENT_CAPABILITIES}
                onOpenOutput={() => onUpdateSearch({ tab: 'output' })}
              />
            )
          ) : activeTab === 'nodes' ? (
            <TemplateAdvancedNodesPanel
              templateId={id}
              readOnly={inTelegram}
              workspace={workspace}
              onGoToOutput={() => onUpdateSearch({ tab: 'output' })}
            />
          ) : activeTab === 'modules' ? (
            <TemplateModulesTab view={view} readOnly={inTelegram} workspace={workspace} />
          ) : (
            <div className="flex flex-col gap-4">
              {activeMode === 'simple' ? (
                <TemplateSimpleOutputTab
                  view={view}
                  readOnly={inTelegram}
                  hasUnsavedChanges={workspace.hasUnsavedChanges}
                />
              ) : (
                <TemplateAdvancedOutputPanel
                  templateId={id}
                  readOnly={inTelegram}
                  hasUnsavedChanges={workspace.hasUnsavedChanges}
                />
              )}

              <TemplateRuleOutputProfiles
                clientCapabilities={CLIENT_CAPABILITIES}
                workspace={workspace}
                readOnly={inTelegram}
                onEditCode={() => onUpdateSearch({ mode: 'code', tab: 'routing' })}
              />
              <TemplateConsistencyPanel
                templateId={id}
                updatedAt={workspace.serverTemplate?.updatedAt ?? view.template.updatedAt}
                body={workspace.serverResolvedBody}
                readOnly={inTelegram}
                hasUnsavedChanges={workspace.hasUnsavedChanges}
                onNavigateToEdit={() =>
                  onUpdateSearch({
                    tab: 'routing',
                    ...(activeMode === 'visual' ? { editorTab: 'rules' } : {}),
                  })
                }
              />
            </div>
          )}
        </Suspense>
      </div>

      {quickEdit && workspace.resolvedBody ? (
        <Suspense fallback={null}>
          <TemplateQuickEditDialog selection={quickEdit} workspace={workspace} onClose={() => setQuickEdit(null)} />
        </Suspense>
      ) : null}
      {historyOpen ? (
        <Suspense fallback={null}>
          <HistoryDrawer
            open={historyOpen}
            onOpenChange={setHistoryOpen}
            kind="template"
            objectId={id}
            readOnly={inTelegram}
            onRestored={async () => {
              await invalidateTemplates(queryClient, id);
            }}
          />
        </Suspense>
      ) : null}

      {modificationsOpen ? (
        <Suspense fallback={null}>
          <TemplateModificationsDrawer
            open={modificationsOpen}
            onOpenChange={setModificationsOpen}
            templateId={id}
            readOnly={inTelegram}
            hasUnsavedChanges={workspace.hasUnsavedChanges}
          />
        </Suspense>
      ) : null}

      {deleteOpen ? (
        <Suspense fallback={null}>
          <DeleteConfirmDialog
            open={deleteOpen}
            title={t('templates.deleteConfirmTitle')}
            description={`${view.template.name} — ${t('templates.deleteConfirmBodyPlain')}`}
            submitting={deleteMutation.isPending}
            onOpenChange={setDeleteOpen}
            onConfirm={() => deleteMutation.mutate()}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
