import { AlertTriangle, CheckCircle2, Code2, RotateCcw } from 'lucide-react';
import { lazy, Suspense, useMemo, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import type { ClientCapabilities } from '../../../domain/templates/capabilities';
import { TEMPLATE_CLIENTS, TEMPLATE_CLIENT_IDS, type TemplateClientId } from '../../../shared/clients';
import { templateBodySchema } from '../../../shared/schemas/template';
import { useI18n } from '../../i18n';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { applyTemplateYamlToWorkspace, serializeTemplateBodyToYaml } from './code-mode-helpers';
const CodeFieldHelpSheet = lazy(() => import('./CodeFieldHelpSheet').then((m) => ({ default: m.CodeFieldHelpSheet })));
import { ProYamlEditor, type YamlCursorField } from './pro/ProYamlEditor';
import type { TemplateWorkspace } from './useTemplateWorkspace';

type TemplateCodeModePanelProps = {
  workspace: TemplateWorkspace;
  readOnly: boolean;
  onOpenOutput: () => void;
  clientCapabilities: Readonly<Record<TemplateClientId, ClientCapabilities>>;
};

/**
 * Code mode view (C1): lazily loads `ProYamlEditor` (CodeMirror 6) with
 * round-trippable template YAML. Validates strictly via `templateBodySchema` +
 * unknown-field check + lossless overlay computation, blocking save/mode-switch
 * on invalid or unexpressible edits without stripping fields.
 */
export function TemplateCodeModePanel({
  workspace,
  readOnly,
  onOpenOutput,
  clientCapabilities,
}: TemplateCodeModePanelProps) {
  const { t } = useI18n();
  const [jump, setJump] = useState<{ line: number; token: number } | null>(null);
  const [field, setField] = useState<YamlCursorField>();
  const [client, setClient] = useState<TemplateClientId>('mihomo');
  const [showSidebar, setShowSidebar] = useState(true);
  const [showSheet, setShowSheet] = useState(false);
  const helpTrigger = useRef<HTMLButtonElement>(null);

  const resolvedBody = workspace.resolvedBody;
  const baseBody = workspace.baseBody;

  const serializedFallback = useMemo(() => {
    if (!resolvedBody) return '';
    return serializeTemplateBodyToYaml(resolvedBody);
  }, [resolvedBody]);

  const editorValue = workspace.codeText ?? serializedFallback;
  const issueLines = useMemo(() => workspace.codeIssues.map((issue) => issue.line), [workspace.codeIssues]);

  if (!resolvedBody || !baseBody) return null;

  const effectiveReadOnly = readOnly || workspace.isSaving;

  const handleChange = (nextYaml: string) => {
    if (effectiveReadOnly) return;
    const result = applyTemplateYamlToWorkspace({
      yamlText: nextYaml,
      baseBody,
      allowBaseBodyUpdate: workspace.allowBaseBodyUpdate,
    });
    if (result.ok) {
      workspace.applyCodeResult({
        nextCodeText: nextYaml,
        issues: [],
        nextOverlay: result.nextOverlay,
        ...(result.mode === 'baseBody' ? { nextBaseBody: result.nextBaseBody } : {}),
      });
    } else {
      workspace.applyCodeResult({
        nextCodeText: nextYaml,
        issues: result.issues,
      });
    }
  };

  const handleJumpToLine = (line: number) => {
    setJump((prev) => ({ line, token: (prev?.token ?? 0) + 1 }));
  };

  const path = field?.path ?? [];
  const fieldName = path.at(-1);
  const matcherKind = path.includes('matchers') ? field?.matcherKind : undefined;
  const geo = matcherKind === 'geosite' || matcherKind === 'geoip' ? matcherKind : undefined;
  const capability = geo ? clientCapabilities[client][geo] : undefined;
  const unknown = Boolean(
    field &&
    path.length &&
    (!Object.hasOwn(templateBodySchema.shape, path[0]!) ||
      workspace.codeIssues.some((issue) => issue.line === field.line && issue.message.startsWith('Unknown'))),
  );
  const explanation = unknown
    ? 'unknown'
    : geo
      ? 'geo'
      : fieldName === 'url'
        ? 'url'
        : path.includes('final') || path.includes('candidates')
          ? 'policy'
          : path[0] === 'modules'
            ? 'module'
            : fieldName === 'id' || fieldName?.endsWith('Id')
              ? 'identifier'
              : 'generic';

  const fieldHelp = (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <label className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
        {t('codeHelp.client')}
        <select
          value={client}
          onChange={(event) => setClient(event.target.value as TemplateClientId)}
          className="rounded-md border border-border bg-surface px-2 py-1 text-text"
          data-testid="code-help-client"
        >
          {TEMPLATE_CLIENT_IDS.map((id) => (
            <option value={id} key={id}>
              {TEMPLATE_CLIENTS[id].label}
            </option>
          ))}
        </select>
      </label>
      {path.length && field ? (
        <div className="flex min-w-0 flex-col gap-2" data-testid="code-help-field">
          <span className="text-xs text-text-muted">{t('codeHelp.line').replace('{line}', String(field.line))}</span>
          <code className="break-all rounded-md bg-surface-muted px-2 py-1 text-xs">{path.join('.')}</code>
          <p>{t(`codeHelp.${explanation}`)}</p>
          {capability ? (
            <p className="text-xs text-text-muted">
              {t(
                capability === 'native'
                  ? 'codeHelp.native'
                  : capability === 'ruleset'
                    ? 'codeHelp.ruleset'
                    : 'codeHelp.alternative',
              )}
            </p>
          ) : null}
          {explanation === 'module' ? (
            <Link to="/templates/modules" className="text-primary underline">
              {t('codeHelp.moduleDirectory')}
            </Link>
          ) : null}
        </div>
      ) : (
        <p className="text-text-muted">{t('codeHelp.empty')}</p>
      )}
      <Button type="button" size="sm" variant="outline" className="self-start" onClick={onOpenOutput}>
        {t('codeHelp.output')}
      </Button>
    </div>
  );

  return (
    <div data-testid="template-code-mode-panel" className="flex flex-col gap-3">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Code2 className="h-4 w-4 text-primary" />
                <span>{t('templateDetail.codeTitle')}</span>
                {workspace.hasInvalidCode ? (
                  <Badge variant="danger" data-testid="code-mode-status-invalid">
                    {t('templateDetail.codeStatusInvalid').replace('{count}', String(workspace.codeIssues.length))}
                  </Badge>
                ) : (
                  <Badge variant="success" data-testid="code-mode-status-valid">
                    <CheckCircle2 className="mr-1 h-3 w-3" />
                    {t('templateDetail.codeStatusValid')}
                  </Badge>
                )}
              </CardTitle>
              <CardDescription>{t('templateDetail.codeDesc')}</CardDescription>
            </div>

            <Button
              type="button"
              size="sm"
              variant="outline"
              className="hidden lg:inline-flex"
              onClick={() => setShowSidebar(!showSidebar)}
              aria-expanded={showSidebar}
            >
              {t(showSidebar ? 'codeHelp.hide' : 'codeHelp.title')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="lg:hidden"
              onClick={() => setShowSheet(true)}
              ref={helpTrigger}
              data-testid="code-help-open"
            >
              {t('codeHelp.title')}
            </Button>
            {workspace.hasInvalidCode && !effectiveReadOnly ? (
              <Button
                size="sm"
                variant="outline"
                data-testid="code-mode-revert-btn"
                onClick={() => workspace.revertInvalidCode()}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{t('templateDetail.codeRevertBtn')}</span>
              </Button>
            ) : null}
          </div>
        </CardHeader>

        <CardContent
          className={
            showSidebar
              ? 'grid min-w-0 gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]'
              : 'flex min-w-0 flex-col gap-3'
          }
        >
          <ProYamlEditor
            value={editorValue}
            onChange={handleChange}
            onCursorFieldChange={setField}
            issueLines={issueLines}
            jump={jump}
            readOnly={effectiveReadOnly}
            ariaLabel={t('templateDetail.codeTitle')}
            testId="template-code-yaml-editor"
            minHeight="480px"
          />
          <div className={showSidebar ? 'flex min-w-0 flex-col gap-3' : 'lg:hidden'}>
            {workspace.hasInvalidCode ? (
              <div
                role="alert"
                data-testid="code-mode-issues-panel"
                className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-danger/60 bg-danger/10 p-3 text-xs text-text"
              >
                <div className="flex items-center gap-2 font-semibold text-danger">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>{t('templateDetail.codeSwitchBlockedHint')}</span>
                </div>
                <ul className="flex flex-col gap-1">
                  {workspace.codeIssues.map((issue, idx) => (
                    <li key={`${issue.line}:${issue.path}:${idx}`} className="flex flex-wrap items-baseline gap-2">
                      <button
                        type="button"
                        onClick={() => handleJumpToLine(issue.line)}
                        className="cursor-pointer rounded bg-danger/20 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-danger hover:bg-danger/30"
                      >
                        L{issue.line}
                      </button>
                      <span className="font-mono text-[11px] text-text-muted">{issue.path}</span>
                      <span>{issue.message}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {showSidebar ? (
              <aside
                className="hidden min-w-0 flex-col gap-3 rounded-[var(--radius-md)] border border-border bg-surface px-4 py-3 lg:flex"
                data-testid="code-help-sidebar"
              >
                <h2 className="text-sm font-semibold">{t('codeHelp.title')}</h2>
                {fieldHelp}
              </aside>
            ) : null}
          </div>
          {showSheet ? (
            <Suspense fallback={null}>
              <CodeFieldHelpSheet onClose={() => setShowSheet(false)} trigger={helpTrigger}>
                {fieldHelp}
              </CodeFieldHelpSheet>
            </Suspense>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
