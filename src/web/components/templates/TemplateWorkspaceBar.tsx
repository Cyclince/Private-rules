import { AlertTriangle, RefreshCw, RotateCcw, Save, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../i18n';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import type { TemplateWorkspace } from './useTemplateWorkspace';

type TemplateWorkspaceBarProps = {
  workspace: TemplateWorkspace;
  inTelegram: boolean;
  onRestoredDraft?: (result: { restoredInvalidCode: boolean }) => void;
};

/**
 * Shared workspace bar rendered across all 3 editing modes (`simple`, `visual`, `code`)
 * and all template tabs so dirty status, draft recovery, 409 / remote-update banners,
 * metadata fields and CAS Save stay consistent without unmounting.
 */
export function TemplateWorkspaceBar({ workspace, inTelegram, onRestoredDraft }: TemplateWorkspaceBarProps) {
  const { t } = useI18n();
  const [showMeta, setShowMeta] = useState(false);

  const serverTemplate = workspace.serverTemplate;
  const resolvedBody = workspace.resolvedBody;
  if (!serverTemplate || !resolvedBody) return null;

  return (
    <div className="flex flex-col gap-2.5" data-testid="template-workspace-bar">
      <div className="flex flex-col gap-2.5 rounded-[var(--radius-lg)] border border-border bg-surface px-3.5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span data-testid="editor-template-title" className="truncate text-sm font-semibold text-text">
                {workspace.name || serverTemplate.name}
              </span>
              {workspace.hasUnsavedChanges ? (
                <Badge variant="warning" data-testid="editor-dirty-badge">
                  {t('templates.editorDirtyBadge')}
                </Badge>
              ) : null}
              {workspace.draftSavedAt ? (
                <span data-testid="editor-draft-saved-indicator" className="text-[11px] text-text-muted">
                  {t('templates.editorSavedDraftHint')}
                </span>
              ) : null}
            </div>
            <div className="truncate font-mono text-[11px] text-text-muted">
              {workspace.slug || serverTemplate.slug} · {resolvedBody.cards.length} {t('templates.cardsCountSuffix')}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="outline" data-testid="editor-meta-toggle" onClick={() => setShowMeta((v) => !v)}>
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>{t('templates.editorMetaToggle')}</span>
            </Button>

            {!inTelegram ? (
              <>
                <Input
                  data-testid="editor-version-note-input"
                  value={workspace.versionNote}
                  disabled={workspace.isSaving}
                  onChange={(e) => workspace.setVersionNote(e.target.value)}
                  placeholder={t('templates.editorVersionNotePlaceholder')}
                  className="h-8 w-36 text-xs sm:w-48"
                />
                <Button
                  size="sm"
                  data-testid="editor-save-version-btn"
                  disabled={workspace.isSaving || workspace.hasInvalidCode}
                  onClick={() => workspace.handleSaveVersion()}
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{workspace.isSaving ? t('common.loading') : t('templates.editorSaveVersionBtn')}</span>
                </Button>
              </>
            ) : null}
          </div>
        </div>

        {showMeta ? (
          <div className="grid grid-cols-1 gap-2 border-t border-border/70 pt-2.5 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-[11px] font-medium text-text-muted">
              <span>{t('templates.fieldName')}</span>
              <Input
                data-testid="editor-meta-name"
                value={workspace.name}
                disabled={inTelegram || workspace.isSaving}
                onChange={(e) => workspace.setName(e.target.value)}
                className="h-8 text-xs"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-text-muted">
              <span>{t('templates.fieldSlug')}</span>
              <Input
                data-testid="editor-meta-slug"
                value={workspace.slug}
                disabled={inTelegram || workspace.isSaving}
                onChange={(e) => workspace.setSlug(e.target.value)}
                className="h-8 font-mono text-xs"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-text-muted">
              <span>{t('templates.fieldDescription')}</span>
              <Input
                data-testid="editor-meta-description"
                value={workspace.description}
                disabled={inTelegram || workspace.isSaving}
                onChange={(e) => workspace.setDescription(e.target.value)}
                className="h-8 text-xs"
              />
            </label>
          </div>
        ) : null}
      </div>

      {/* IndexedDB Draft Recovery Banner */}
      {workspace.recoverableDraft && !inTelegram ? (
        <div
          role="status"
          data-testid="editor-draft-recovery-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-primary/50 bg-primary/10 px-3.5 py-2.5 text-xs"
        >
          <div className="flex items-center gap-2 text-text">
            <RotateCcw className="h-4 w-4 shrink-0 text-primary" />
            <div>
              <span className="font-semibold">{t('templates.editorDraftBannerTitle')}</span>
              <span className="ml-1.5 text-text-muted">{t('templates.editorDraftBannerDesc')}</span>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              data-testid="editor-restore-draft-btn"
              disabled={workspace.isSaving}
              onClick={() => {
                void workspace.handleRestoreDraft().then((result) => {
                  onRestoredDraft?.(result);
                });
              }}
            >
              {t('templates.editorDraftRestoreBtn')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              data-testid="editor-discard-draft-btn"
              disabled={workspace.isSaving}
              onClick={() => void workspace.handleDiscardDraft()}
            >
              {t('templates.editorDraftDiscardBtn')}
            </Button>
          </div>
        </div>
      ) : null}

      {/* Remote Refetch / CAS 409 Conflict Banner */}
      {(workspace.remoteUpdateAvailable || workspace.saveConflict) && !inTelegram ? (
        <div
          role="alert"
          data-testid="editor-remote-conflict-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-warning bg-warning/10 px-3.5 py-2.5 text-xs"
        >
          <div className="flex items-center gap-2 text-text">
            <AlertTriangle className="h-4 w-4 shrink-0 text-warning" />
            <span>
              {workspace.saveConflict ? t('templateDetail.casConflictBanner') : t('templateDetail.remoteUpdateBanner')}
            </span>
          </div>
          <Button
            size="sm"
            variant="outline"
            data-testid="editor-load-latest-btn"
            disabled={workspace.isSaving}
            onClick={() => void workspace.acceptRemoteUpdate()}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t('templateDetail.loadLatestBtn')}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
