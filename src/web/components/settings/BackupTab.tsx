import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Download, Upload } from 'lucide-react';
import { useState, type ChangeEvent } from 'react';
import { useI18n } from '../../i18n';
import { api, ApiClientError, formatApiError, readApiJson } from '../../lib/api';
import { invalidateRulesets, invalidateSettings } from '../../lib/query';
import { useToast } from '../../lib/toast';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';

type BackupValidationSummary = {
  valid: true;
  version: 1 | 2;
  categories: number;
  rules: number;
  sources: number;
  cards?: number;
  templates?: number;
  publications?: number;
  nodePools?: number;
  builtinEdits?: number;
  snapshots?: number;
  preservesExistingTemplatesAndCards: boolean;
};

type RestoreRequest = { legacy: boolean };

type PreviewCount = { testId: string; label: string; value: number | undefined };

type BackupIncomingCounts = {
  categories?: number;
  rules?: number;
  sources?: number;
  templates?: number;
  publications?: number;
  nodePools?: number;
  snapshots?: number;
};

export type BackupCountField =
  'categories' | 'rules' | 'sources' | 'templates' | 'publications' | 'nodePools' | 'snapshots';

type BackupCountSummary = Partial<Record<BackupCountField, number>>;

function countArrayField(payload: unknown, key: string): number | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const value = (payload as Record<string, unknown>)[key];
  return Array.isArray(value) ? value.length : undefined;
}

function countNestedField(payload: unknown, collection: string, nested: string): number | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const items = (payload as Record<string, unknown>)[collection];
  if (!Array.isArray(items)) return undefined;
  return items.reduce<number>((sum, item) => {
    if (!item || typeof item !== 'object') return sum;
    const list = (item as Record<string, unknown>)[nested];
    return sum + (Array.isArray(list) ? list.length : 0);
  }, 0);
}

/**
 * The validate endpoint's summary already counts what a backup will import. Only when a field is
 * missing (older summary shape) does the preview fall back to counting the parsed JSON locally —
 * the backend is never asked to validate twice.
 */
export function resolveIncomingCounts(summary: BackupCountSummary, payload: unknown): BackupIncomingCounts {
  return {
    categories: summary.categories ?? countArrayField(payload, 'categories'),
    rules: summary.rules ?? countNestedField(payload, 'categories', 'rules'),
    sources: summary.sources ?? countNestedField(payload, 'categories', 'sources'),
    templates: summary.templates ?? countArrayField(payload, 'templates'),
    publications: summary.publications ?? countArrayField(payload, 'publications'),
    nodePools: summary.nodePools ?? countArrayField(payload, 'nodePools'),
    snapshots: summary.snapshots ?? countArrayField(payload, 'snapshots'),
  };
}

export function formatBackupFilename(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  return `private-rules-backup-${y}-${m}-${d}-${hh}${mm}.json`;
}

export function BackupTab() {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const [includeSnapshots, setIncludeSnapshots] = useState(false);
  const [rawJson, setRawJson] = useState('');
  const [parsedPayload, setParsedPayload] = useState<unknown>(null);
  const [validation, setValidation] = useState<BackupValidationSummary | null>(null);
  const [validationError, setValidationError] = useState<{ message: string; problems: string[] } | null>(null);
  const [validating, setValidating] = useState(false);

  const exportMutation = useMutation({
    mutationFn: async (withSnapshots: boolean) =>
      readApiJson<Record<string, unknown>>(
        await api.api.backup.$get({ query: withSnapshots ? { includeSnapshots: 'true' } : {} }),
      ),
    onSuccess: (payload) => {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = formatBackupFilename();
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      notify({ title: t('backup.exportedToast'), variant: 'success' });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const handleFileUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setRawJson(text);
    setValidation(null);
    setValidationError(null);
    setParsedPayload(null);
  };

  const handleValidate = async () => {
    setValidation(null);
    setValidationError(null);
    setParsedPayload(null);

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      const msg = t('error.BACKUP_INVALID');
      setValidationError({ message: msg, problems: ['JSON syntax error'] });
      notify({ title: msg, variant: 'danger' });
      return;
    }

    setValidating(true);
    try {
      const response = await fetch('/api/backup/validate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const summary = await readApiJson<BackupValidationSummary>(response);
      setParsedPayload(parsed);
      setValidation(summary);
    } catch (error) {
      const message = formatApiError(error, locale);
      const problems =
        error instanceof ApiClientError &&
        error.details &&
        typeof error.details === 'object' &&
        Array.isArray((error.details as { problems?: unknown }).problems)
          ? (error.details as { problems: string[] }).problems
          : [];
      setValidationError({ message, problems });
      notify({ title: message, variant: 'danger' });
    } finally {
      setValidating(false);
    }
  };

  const restoreMutation = useMutation({
    mutationFn: async (_request: RestoreRequest) => {
      const response = await fetch('/api/backup', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(parsedPayload),
      });
      return readApiJson(response);
    },
    onSuccess: async (_data, request) => {
      setValidation(null);
      setParsedPayload(null);
      setRawJson('');
      await Promise.all([invalidateRulesets(queryClient), invalidateSettings(queryClient)]);
      notify({
        title: t(request.legacy ? 'backup.importedLegacyToast' : 'backup.restoredToast'),
        variant: 'success',
      });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  // 1.0.x backups carry only rule sets and settings; the summary never surfaces the raw format number.
  const isLegacyBackup = validation?.version === 1;
  const incoming = validation ? resolveIncomingCounts(validation, parsedPayload) : null;
  const previewCounts: PreviewCount[] = [
    { testId: 'backup-preview-count-rulesets', label: t('backup.countRulesets'), value: incoming?.categories },
    { testId: 'backup-preview-count-rules', label: t('backup.countRules'), value: incoming?.rules },
    { testId: 'backup-preview-count-sources', label: t('backup.countSources'), value: incoming?.sources },
    { testId: 'backup-preview-count-templates', label: t('backup.countTemplates'), value: incoming?.templates },
    {
      testId: 'backup-preview-count-publications',
      label: t('backup.countPublications'),
      value: incoming?.publications,
    },
    { testId: 'backup-preview-count-node-pools', label: t('backup.countNodePools'), value: incoming?.nodePools },
    { testId: 'backup-preview-count-snapshots', label: t('backup.countSnapshots'), value: incoming?.snapshots },
  ].filter((item) => item.value !== undefined);

  return (
    <div className="flex flex-col gap-4" data-testid="settings-backup-tab">
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-1.5">
            <CardTitle>{t('backup.exportTitle')}</CardTitle>
            <CardDescription>{t('backup.exportDesc')}</CardDescription>
            <p data-testid="backup-export-legacy-hint" className="text-xs text-text-muted">
              {t('backup.exportLegacyHint')}
            </p>
          </div>
          <Button
            size="sm"
            data-testid="backup-export-btn"
            disabled={exportMutation.isPending}
            onClick={() => exportMutation.mutate(includeSnapshots)}
          >
            <Download className="h-4 w-4" />
            <span>{exportMutation.isPending ? t('common.loading') : t('backup.exportBtn')}</span>
          </Button>
        </CardHeader>
        <CardContent className="flex flex-col gap-1">
          <label
            htmlFor="backup-include-snapshots"
            className="flex cursor-pointer items-center gap-2 text-xs font-medium text-text"
          >
            <input
              id="backup-include-snapshots"
              type="checkbox"
              data-testid="backup-export-include-snapshots"
              checked={includeSnapshots}
              onChange={(event) => setIncludeSnapshots(event.target.checked)}
              className="h-4 w-4 accent-[var(--primary)]"
            />
            <span>{t('backup.includeSnapshots')}</span>
          </label>
          <p data-testid="backup-include-snapshots-hint" className="pl-6 text-[11px] text-text-muted">
            {t('backup.includeSnapshotsHint')}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Upload className="h-4 w-4 text-primary" />
            <span>{t('backup.importTitle')}</span>
          </CardTitle>
          <CardDescription>{t('backup.importDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3.5">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="backup-file-input" className="text-xs font-medium">
              {t('backup.uploadFile')}
            </label>
            <input
              id="backup-file-input"
              type="file"
              accept="application/json,.json"
              data-testid="backup-file-input"
              onChange={(event) => void handleFileUpload(event)}
              className="block w-full text-xs text-text-muted file:mr-3 file:cursor-pointer file:rounded-[var(--radius-sm)] file:border file:border-border file:bg-surface-muted file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-text"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="backup-json-textarea" className="text-xs font-medium">
              {t('backup.pasteLabel')}
            </label>
            <textarea
              id="backup-json-textarea"
              rows={7}
              data-testid="backup-json-textarea"
              value={rawJson}
              onChange={(event) => {
                setRawJson(event.target.value);
                setValidation(null);
                setValidationError(null);
              }}
              placeholder='{"categories": [], "settings": {}}'
              className="w-full rounded-[var(--radius-sm)] border border-border bg-surface p-3 font-mono text-xs text-text placeholder:text-text-muted focus-visible:outline-2 focus-visible:outline-primary"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              data-testid="backup-validate-btn"
              disabled={!rawJson.trim() || validating}
              onClick={() => void handleValidate()}
            >
              {validating ? t('common.loading') : t('backup.validateBtn')}
            </Button>
          </div>

          {validationError ? (
            <div
              role="alert"
              data-testid="backup-validation-error"
              className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-danger bg-surface-muted p-3.5 text-xs"
            >
              <div className="flex items-center gap-2 font-semibold text-danger">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{t('backup.invalidTitle')}</span>
              </div>
              <p className="text-text-muted">{validationError.message}</p>
              {validationError.problems.length > 0 ? (
                <ul className="list-disc pl-5 font-mono text-[11px] text-danger">
                  {validationError.problems.slice(0, 8).map((item, idx) => (
                    <li key={`${item}-${idx}`}>{item}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {validation ? (
            <div
              data-testid="backup-validation-preview"
              className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-success bg-surface-muted p-4 text-xs"
            >
              <div className="flex items-center gap-2 font-semibold text-success">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{t('backup.validTitle')}</span>
              </div>

              {isLegacyBackup ? (
                <p data-testid="backup-preview-legacy-note" className="rounded bg-surface px-3 py-2 text-text-muted">
                  {t('backup.previewLegacyNote')}
                </p>
              ) : null}

              <div className="flex flex-col gap-2" data-testid="backup-preview-counts">
                <p data-testid="backup-preview-overwrite-note" className="text-text-muted">
                  {t('backup.previewCountsIntro')}
                </p>
                <div className="grid gap-2 sm:grid-cols-3">
                  {previewCounts.map((item) => (
                    <div key={item.testId} data-testid={item.testId} className="rounded bg-surface p-2.5">
                      <div className="text-[11px] text-text-muted">{item.label}</div>
                      <div className="mt-0.5 font-mono text-sm font-semibold">{item.value}</div>
                    </div>
                  ))}
                </div>
              </div>

              <p data-testid="backup-preview-rollback-note" className="rounded bg-surface px-3 py-2 text-text-muted">
                {t('backup.previewRollbackNote')}
              </p>

              <div className="flex justify-end">
                <Button
                  size="sm"
                  variant="danger"
                  data-testid="backup-confirm-import-btn"
                  disabled={restoreMutation.isPending}
                  onClick={() => restoreMutation.mutate({ legacy: isLegacyBackup })}
                >
                  {restoreMutation.isPending ? t('common.loading') : t('backup.confirmImportBtn')}
                </Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
