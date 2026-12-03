import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  AlertTriangle,
  Blocks,
  Code2,
  FileText,
  FileUp,
  Layers,
  ListFilter,
  Puzzle,
  RefreshCw,
  Rss,
  Save,
  ShieldAlert,
  Upload,
  type LucideIcon,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CompiledConfigResult } from '../../../../domain/templates/compilers/types';
import type { TemplateRecord } from '../../../../shared/schemas/template';
import { useI18n, type MessageKey } from '../../../i18n';
import { api, formatApiError, readApiJson } from '../../../lib/api';
import { isTelegramSession } from '../../../lib/auth-guard';
import { authMeQueryOptions, invalidateTemplates, templatesListQueryOptions } from '../../../lib/query';
import { useToast } from '../../../lib/toast';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { ProYamlEditor } from './ProYamlEditor';
import type * as ProEditorModelModule from './pro-editor-model';
import type { ProAnalysis, ProBlockItem, ProBlockKind, ProIssue, ProSection } from './pro-editor-model';
import type { ProTestHighlight } from '../../../../domain/templates/route-sim';

const EMPTY_PRO_ANALYSIS: ProAnalysis = {
  ok: true,
  empty: true,
  syntaxErrors: [],
  sections: [],
  blocks: [],
  issues: [],
  counts: { sources: 0, pools: 0, groups: 0, modules: 0, rulesets: 0, preserved: 0 },
  structure: {
    rules: [],
    groups: [],
    pools: [],
    slots: [],
    ruleProviders: [],
    staticProxyCount: 0,
    dns: {
      present: false,
      enabled: true,
      enhancedMode: null,
      nameserver: [],
      nameserverPolicy: [],
      fakeIpFilter: [],
      proxyServerNameserver: [],
      respectRules: false,
    },
  },
};

function findBlockAtLine(analysis: Pick<ProAnalysis, 'sections' | 'blocks'>, line: number): ProBlockItem | null {
  let section: ProSection | null = null;
  for (const s of analysis.sections) {
    if (s.line <= line && line <= s.endLine && (!section || s.line > section.line)) {
      section = s;
    }
  }
  if (!section) return null;
  let active: ProBlockItem | null = null;
  for (const block of analysis.blocks) {
    if (block.line < section.line || block.line > section.endLine) continue;
    if (block.line > line) continue;
    if (!active || block.line >= active.line) active = block;
  }
  return active;
}

let proModelPromise: Promise<typeof ProEditorModelModule> | null = null;
function loadProModel() {
  proModelPromise ??= import('./pro-editor-model');
  return proModelPromise;
}

/**
 * B4-W9a two-pane professional editor (design §5.0, first step).
 *
 * Left: raw mihomo YAML, always the single source of truth.
 * Right: parsed blocks (「积木」) and problems (「问题」) after a 300 ms idle pause.
 * The structure diagram (§5.1) and domain test (§5.2) tabs are placeholders for W9b / W9c.
 * Lazily loaded only by `/templates/pro` — it must never reach the entry shell.
 */

const ANALYZE_DELAY_MS = 300;

/**
 * Neutral glyph per parsed block kind (B4-W2a, design §1.3): the professional editor lists raw
 * YAML blocks that carry no stored icon, so it shows the same type-specific placeholder instead
 * of a letter or an emoji. Kept local on purpose — the icon-pack matcher must not grow this
 * advanced-only chunk.
 */
const PRO_BLOCK_GLYPHS: Readonly<Record<ProBlockKind, LucideIcon>> = {
  source: Rss,
  pool: Layers,
  group: Blocks,
  module: Puzzle,
  ruleset: ListFilter,
  preserved: FileText,
};

// B4-W9b: the structure diagram is its own lazy chunk (design §5.1) and only loads when the
// 「结构图」 tab is opened. It receives W9a's parsed structure + lint issues, so it never parses
// the YAML again and adds nothing to the editor chunk beyond this import.
const ProStructureDiagram = lazy(() =>
  import('./ProStructureDiagram').then((m) => ({ default: m.ProStructureDiagram })),
);

// B4-W9c: the domain test is its own lazy chunk (design §5.2), loaded only when the 「测试」
// tab is opened. It receives W9a's parsed structure and hands back the path to highlight.
const ProDomainTest = lazy(() => import('./ProDomainTest').then((m) => ({ default: m.ProDomainTest })));

// B4-W9d: the 「积木」 edit drawer is its own lazy chunk (design §5.0 双向联动): the forms and
// the yaml Document rewrites only load when a block is opened for editing.
const ProBlockEditor = lazy(() => import('./ProBlockEditor').then((m) => ({ default: m.ProBlockEditor })));

const MOBILE_PANES = ['source', 'result'] as const;
type MobilePane = (typeof MOBILE_PANES)[number];

const BLOCK_GROUP_ORDER: ReadonlyArray<{ kind: ProBlockKind; labelKey: MessageKey }> = [
  { kind: 'source', labelKey: 'templates.pro.groupSources' },
  { kind: 'pool', labelKey: 'templates.pro.groupPools' },
  { kind: 'group', labelKey: 'templates.pro.groupGroups' },
  { kind: 'module', labelKey: 'templates.pro.groupModules' },
  { kind: 'ruleset', labelKey: 'templates.pro.groupRulesets' },
  { kind: 'preserved', labelKey: 'templates.pro.groupPreserved' },
];

const COUNT_LABEL_KEYS: Record<'candidates' | 'matchers' | 'references', MessageKey> = {
  candidates: 'templates.pro.countCandidates',
  matchers: 'templates.pro.countMatchers',
  references: 'templates.pro.countReferences',
};

type TemplateProEditorProps = {
  /** Optional `/templates/pro?templateId=...` deep link to load an existing template's mihomo output. */
  initialTemplateId?: string;
};

export function TemplateProEditor({ initialTemplateId }: TemplateProEditorProps) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const authQuery = useQuery(authMeQueryOptions());
  const inTelegram = isTelegramSession(authQuery.data);
  const templatesQuery = useQuery(templatesListQueryOptions({ limit: 200 }));

  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [analysis, setAnalysis] = useState<ProAnalysis>(EMPTY_PRO_ANALYSIS);
  const [lastGood, setLastGood] = useState<ProAnalysis | null>(null);
  // B4-W9d: while the YAML is broken the drawer still shows the last parseable text, read-only.
  const [lastGoodText, setLastGoodText] = useState('');
  const [cursorLine, setCursorLine] = useState(1);
  const [activeTab, setActiveTab] = useState<'blocks' | 'issues' | 'diagram' | 'test'>('blocks');
  // Last domain-test path, shared with the structure diagram (design §5.2 step 3).
  const [testPath, setTestPath] = useState<ProTestHighlight | null>(null);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [jump, setJump] = useState<{ line: number; token: number } | null>(null);
  const [mobilePane, setMobilePane] = useState<MobilePane>('source');
  const [selectedTemplateId, setSelectedTemplateId] = useState(initialTemplateId ?? '');
  // B4-W9d: `null` = drawer closed; `rules` = the rules list editor instead of one block.
  const [editing, setEditing] = useState<{ block: ProBlockItem | null; rules: boolean } | null>(null);
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  // Preload the YAML/lint analysis chunk in the background once the editor mounts.
  useEffect(() => {
    void loadProModel();
  }, []);

  // Debounced parse: 300 ms after the last keystroke (design §5.0).
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!text.trim()) {
        setAnalysis(EMPTY_PRO_ANALYSIS);
        return;
      }
      void loadProModel().then(({ analyzeProConfig }) => {
        if (cancelled) return;
        const next = analyzeProConfig(text);
        setAnalysis(next);
        if (next.ok && !next.empty) {
          setLastGood(next);
          setLastGoodText(text);
        }
      });
    }, ANALYZE_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [text]);

  const stale = !analysis.ok && lastGood !== null;
  const shown = stale ? (lastGood as ProAnalysis) : analysis;
  const hasSyntaxErrors = analysis.syntaxErrors.length > 0;

  // When the YAML breaks, jump to the 「问题」 tab so the plain-language explanation is visible.
  useEffect(() => {
    if (hasSyntaxErrors) setActiveTab('issues');
  }, [hasSyntaxErrors]);

  const issueLines = useMemo(() => analysis.syntaxErrors.map((error) => error.line), [analysis.syntaxErrors]);
  const activeBlock = useMemo(
    () => (stale ? null : findBlockAtLine(analysis, cursorLine)),
    [analysis, cursorLine, stale],
  );

  const loadTemplateMutation = useMutation({
    mutationFn: async (templateId: string) => {
      const res = await api.api.templates[':id'].preview.$post({
        param: { id: templateId },
        query: { client: 'mihomo' },
        json: {},
      });
      return readApiJson<{ preview: CompiledConfigResult }>(res);
    },
    onSuccess: (data, templateId) => {
      setText(data.preview.content);
      const loaded = templatesQuery.data?.templates.find((item) => item.id === templateId);
      if (loaded) {
        setName(loaded.name);
        setSlug(loaded.slug);
      }
      notify({ title: t('templates.pro.loadedToast'), variant: 'success' });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const loadTemplate = loadTemplateMutation.mutate;
  useEffect(() => {
    if (!initialTemplateId) return;
    setSelectedTemplateId(initialTemplateId);
    // Load once for the `?templateId=` deep link; later loads are user-triggered.
    loadTemplate(initialTemplateId);
  }, [initialTemplateId, loadTemplate]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const res = await api.api.templates.import.$post({
        json: {
          format: 'mihomo-yaml' as const,
          content: text,
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(slug.trim() ? { slug: slug.trim() } : {}),
          save: true,
        },
      });
      return readApiJson<{ saved?: boolean; template?: TemplateRecord }>(res);
    },
    onSuccess: async (data) => {
      if (!data.template) {
        notify({ title: t('error.INTERNAL'), variant: 'danger' });
        return;
      }
      await invalidateTemplates(queryClient, data.template.id);
      notify({ title: t('templates.pro.savedToast'), variant: 'success' });
      await navigateRef.current({ to: '/templates/$id', params: { id: data.template.id } });
    },
    onError: (error) => {
      notify({ title: formatApiError(error, locale), variant: 'danger' });
    },
  });

  const handleTestHighlight = useCallback((highlight: ProTestHighlight | null) => {
    setTestPath(highlight && highlight.nodeIds.length > 0 ? highlight : null);
  }, []);

  const clearTestHighlight = useCallback(() => setTestPath(null), []);

  // A form submit rewrites the left pane in place; CodeMirror records it as one undoable change
  // and the cursor lands on the edited line.
  const applyFormEdit = useCallback((next: string, line: number) => {
    setText(next);
    setJump((previous) => ({ line, token: (previous?.token ?? 0) + 1 }));
  }, []);

  const jumpToLine = useCallback(
    (line: number | null, blockId?: string) => {
      if (blockId) setSelectedBlockId(blockId);
      if (line === null) return;
      setJump({ line, token: (jump?.token ?? 0) + 1 });
    },
    [jump?.token],
  );

  const blocksByKind = useMemo(() => {
    const grouped = new Map<ProBlockKind, ProBlockItem[]>();
    for (const block of shown.blocks) {
      const list = grouped.get(block.kind) ?? [];
      list.push(block);
      grouped.set(block.kind, list);
    }
    return grouped;
  }, [shown.blocks]);

  // 「积木」 keeps the last good parse while stale; 「问题」 always describes the current text.
  const panelIssues = stale ? analysis.issues : shown.issues;
  const issueCount = panelIssues.filter((issue) => issue.severity !== 'info').length;
  const templates = templatesQuery.data?.templates ?? [];
  const saveDisabled = inTelegram || hasSyntaxErrors || !text.trim() || saveMutation.isPending;

  const renderBlockGroup = (kind: ProBlockKind, labelKey: MessageKey) => {
    const items = blocksByKind.get(kind) ?? [];
    if (items.length === 0) return null;
    return (
      <div key={kind} className="flex flex-col gap-1.5" data-testid={`pro-block-group-${kind}`}>
        <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-text-muted">
          <span>{t(labelKey)}</span>
          <span>{items.length}</span>
        </div>
        <ul className="flex flex-col gap-1">
          {items.map((block) => {
            const highlighted = block.id === activeBlock?.id || block.id === selectedBlockId;
            const Glyph = PRO_BLOCK_GLYPHS[block.kind];
            const editable =
              (block.kind === 'group' && block.sectionKey === 'proxy-groups') ||
              block.kind === 'pool' ||
              block.kind === 'source' ||
              block.id === 'module:dns';
            return (
              <li key={block.id} className="flex items-start gap-1">
                <button
                  type="button"
                  data-testid={`pro-block-${block.id}`}
                  data-highlighted={highlighted ? 'true' : 'false'}
                  onClick={() => jumpToLine(block.line, block.id)}
                  className={`flex min-w-0 flex-1 cursor-pointer flex-col gap-1 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-left transition-colors ${
                    highlighted ? 'border-primary bg-primary/10' : 'border-border bg-surface hover:bg-surface-muted'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Glyph
                      aria-hidden="true"
                      data-testid={`pro-block-glyph-${block.kind}`}
                      className="h-3.5 w-3.5 shrink-0 text-text-muted"
                      strokeWidth={1.6}
                    />
                    <span className="truncate text-xs font-medium text-text">{block.name}</span>
                    {block.passthrough ? (
                      <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-[10px]">
                        {t('templates.pro.passthroughBadge')}
                      </Badge>
                    ) : null}
                    <span className="ml-auto shrink-0 font-mono text-[10px] text-text-muted">
                      {t('templates.pro.lineBadge').replace('{line}', String(block.line))}
                    </span>
                  </span>
                  {block.tags.length > 0 || block.counts.length > 0 ? (
                    <span className="flex flex-wrap items-center gap-1">
                      {block.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-full bg-surface-muted px-1.5 py-0 font-mono text-[10px] text-text-muted"
                        >
                          {tag}
                        </span>
                      ))}
                      {block.counts.map((count) => (
                        <span key={count.key} className="text-[10px] text-text-muted">
                          {t(COUNT_LABEL_KEYS[count.key]).replace('{count}', String(count.value))}
                        </span>
                      ))}
                    </span>
                  ) : null}
                </button>
                {editable ? (
                  <button
                    type="button"
                    data-testid={`pro-block-edit-${block.id}`}
                    onClick={() => setEditing({ block, rules: false })}
                    className="shrink-0 cursor-pointer rounded-[var(--radius-sm)] border border-border bg-surface px-1.5 py-1.5 text-[10px] text-text-muted transition-colors hover:text-text"
                  >
                    {t('templates.pro.editBtn')}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  const renderIssue = (issue: ProIssue) => {
    const message =
      issue.source === 'syntax' && issue.messageKey
        ? t(issue.messageKey as MessageKey).replace('{line}', String(issue.line ?? '?'))
        : issue.message;
    const severityVariant: 'danger' | 'warning' | 'outline' =
      issue.severity === 'error' ? 'danger' : issue.severity === 'warning' ? 'warning' : 'outline';
    return (
      <li key={issue.id}>
        <button
          type="button"
          data-testid="pro-issue-item"
          onClick={() => jumpToLine(issue.line, issue.blockId)}
          className="flex w-full cursor-pointer flex-col gap-1 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 py-1.5 text-left transition-colors hover:bg-surface-muted"
        >
          <span className="flex items-center gap-1.5">
            <Badge variant={severityVariant} className="shrink-0 px-1.5 py-0 text-[10px]">
              {t(
                issue.severity === 'error'
                  ? 'templates.pro.severityError'
                  : issue.severity === 'warning'
                    ? 'templates.pro.severityWarning'
                    : 'templates.pro.severityInfo',
              )}
            </Badge>
            {issue.line !== null ? (
              <span className="ml-auto shrink-0 font-mono text-[10px] text-text-muted">
                {t('templates.pro.lineBadge').replace('{line}', String(issue.line))}
              </span>
            ) : null}
          </span>
          <span className="text-xs text-text">{message}</span>
        </button>
      </li>
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="template-pro-page">
      <div className="flex flex-col gap-2.5 rounded-[var(--radius-lg)] border border-border bg-surface px-3.5 py-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-text" data-testid="pro-editor-title">
              {t('templates.pro.title')}
            </h1>
            <p className="text-xs text-text-muted">{t('templates.pro.subtitle')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="primary"
              data-testid="pro-save-btn"
              disabled={saveDisabled}
              title={hasSyntaxErrors ? t('templates.pro.saveDisabledHint') : t('templates.pro.saveBtn')}
              onClick={() => saveMutation.mutate()}
            >
              <Save className="h-3.5 w-3.5" />
              <span>{saveMutation.isPending ? t('common.loading') : t('templates.pro.saveBtn')}</span>
            </Button>
          </div>
        </div>

        {inTelegram ? (
          <div className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning bg-surface-muted px-3 py-2 text-xs text-text">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <span>{t('templates.listTelegramReadOnly')}</span>
          </div>
        ) : null}

        {hasSyntaxErrors ? (
          <p data-testid="pro-save-disabled-hint" className="text-[11px] text-warning">
            {t('templates.pro.saveDisabledHint')}
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-2 border-t border-border/70 pt-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-text-muted">
            <span>{t('templates.pro.fieldName')}</span>
            <Input
              data-testid="pro-name-input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('templates.pro.fieldNamePlaceholder')}
              className="h-8 text-xs"
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-text-muted">
            <span>{t('templates.pro.fieldSlug')}</span>
            <Input
              data-testid="pro-slug-input"
              value={slug}
              onChange={(event) => setSlug(event.target.value)}
              placeholder={t('templates.pro.fieldSlugPlaceholder')}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-text-muted">
            <span>{t('templates.pro.loadFromTemplate')}</span>
            <span className="flex min-w-0 items-center gap-1.5">
              <select
                data-testid="pro-template-select"
                value={selectedTemplateId}
                onChange={(event) => setSelectedTemplateId(event.target.value)}
                className="h-8 min-w-0 flex-1 rounded-[var(--radius-sm)] border border-border bg-surface px-2 text-xs text-text"
              >
                <option value="">{t('templates.pro.loadSelectPlaceholder')}</option>
                {templates.map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.name}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="pro-load-template-btn"
                disabled={!selectedTemplateId || loadTemplateMutation.isPending}
                onClick={() => selectedTemplateId && loadTemplateMutation.mutate(selectedTemplateId)}
              >
                {loadTemplateMutation.isPending ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span>{t('templates.pro.loadBtn')}</span>
              </Button>
            </span>
          </label>
          <div className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-text-muted">
            <span>{t('templates.pro.hintLabel')}</span>
            <p className="text-[11px] font-normal leading-snug break-words text-text-muted">
              {t('templates.pro.hintBody')}
            </p>
          </div>
        </div>
      </div>

      <nav
        aria-label="Pro editor panes"
        data-testid="pro-mobile-panes"
        className="grid grid-cols-2 gap-1 rounded-[var(--radius-md)] border border-border bg-surface p-1 lg:hidden"
      >
        {MOBILE_PANES.map((pane) => (
          <button
            key={pane}
            type="button"
            data-testid={`pro-pane-${pane}`}
            onClick={() => setMobilePane(pane)}
            className={`flex cursor-pointer items-center justify-center gap-1 rounded-[var(--radius-sm)] px-2 py-2 text-xs font-medium transition-colors ${
              mobilePane === pane ? 'bg-primary text-primary-foreground' : 'text-text-muted hover:text-text'
            }`}
          >
            {pane === 'source' ? <FileUp className="h-3.5 w-3.5" /> : <Puzzle className="h-3.5 w-3.5" />}
            <span>{pane === 'source' ? t('templates.pro.sourcePane') : t('templates.pro.resultPane')}</span>
          </button>
        ))}
      </nav>

      <div className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-2">
        <section
          data-testid="pro-source-pane"
          className={`${mobilePane === 'source' ? 'flex' : 'hidden lg:flex'} min-w-0 flex-col gap-2 rounded-[var(--radius-lg)] border border-border bg-surface p-3`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-text">
              <Code2 className="h-3.5 w-3.5 text-primary" />
              {t('templates.pro.sourcePane')}
            </span>
            <span className="text-[11px] text-text-muted">
              {t('templates.pro.cursorLine').replace('{line}', String(cursorLine))}
              {activeBlock ? ` · ${activeBlock.name}` : ''}
            </span>
          </div>
          <ProYamlEditor
            value={text}
            onChange={setText}
            onCursorLineChange={setCursorLine}
            issueLines={issueLines}
            jump={jump}
            readOnly={inTelegram}
            placeholder={t('templates.pro.pastePlaceholder')}
            ariaLabel={t('templates.pro.sourcePane')}
            testId="pro-editor-source"
          />
        </section>

        <aside
          data-testid="pro-result-pane"
          className={`${mobilePane === 'result' ? 'flex' : 'hidden lg:flex'} min-w-0 flex-col gap-2 rounded-[var(--radius-lg)] border border-border bg-surface p-3`}
        >
          <div className="flex flex-wrap items-center gap-1 rounded-[var(--radius-md)] border border-border bg-bg p-1">
            {[
              { id: 'blocks' as const, label: t('templates.pro.tabBlocks'), count: shown.blocks.length },
              { id: 'issues' as const, label: t('templates.pro.tabIssues'), count: issueCount },
              { id: 'diagram' as const, label: t('templates.pro.tabDiagram'), count: 0 },
              { id: 'test' as const, label: t('templates.pro.tabTest'), count: 0 },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                data-testid={`pro-result-tab-${tab.id}`}
                aria-pressed={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-[var(--radius-sm)] px-2 py-1.5 text-[11px] font-medium transition-colors ${
                  activeTab === tab.id ? 'bg-primary text-primary-foreground' : 'text-text-muted hover:text-text'
                }`}
              >
                <span>{tab.label}</span>
                {tab.count > 0 ? (
                  <span className="rounded-full bg-warning/20 px-1 text-[10px] font-semibold text-text">
                    {tab.count}
                  </span>
                ) : null}
              </button>
            ))}
          </div>

          {stale ? (
            <div
              role="status"
              data-testid="pro-stale-banner"
              className="flex items-start gap-2 rounded-[var(--radius-md)] border border-warning bg-warning/10 px-2.5 py-2 text-[11px] text-text"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
              <span className="flex flex-col gap-0.5">
                <Badge variant="warning" className="w-fit px-1.5 py-0 text-[10px]" data-testid="pro-stale-badge">
                  {t('templates.pro.staleBadge')}
                </Badge>
                <span>{t('templates.pro.staleHint')}</span>
              </span>
            </div>
          ) : null}

          <div className="min-h-[280px] max-h-[620px] overflow-y-auto pr-1">
            {activeTab === 'blocks' ? (
              shown.blocks.length === 0 ? (
                <p data-testid="pro-blocks-empty" className="py-8 text-center text-xs text-text-muted">
                  {t('templates.pro.blocksEmpty')}
                </p>
              ) : (
                <div className="flex flex-col gap-3">
                  <button
                    type="button"
                    data-testid="pro-edit-rules"
                    onClick={() => setEditing({ block: null, rules: true })}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 py-1.5 text-left text-xs font-medium text-text transition-colors hover:bg-surface-muted"
                  >
                    <span>{t('templates.pro.editRules')}</span>
                    <span className="font-mono text-[10px] text-text-muted">{shown.structure.rules.length}</span>
                  </button>
                  {BLOCK_GROUP_ORDER.map((group) => renderBlockGroup(group.kind, group.labelKey))}
                </div>
              )
            ) : activeTab === 'diagram' ? (
              <Suspense
                fallback={
                  <div
                    data-testid="pro-structure-loading"
                    className="h-[320px] animate-pulse rounded-[var(--radius-md)] bg-surface-muted"
                  />
                }
              >
                <ProStructureDiagram
                  structure={shown.structure}
                  issues={shown.issues}
                  onJumpToLine={jumpToLine}
                  testPath={testPath?.nodeIds ?? null}
                  onClearTestPath={clearTestHighlight}
                />
              </Suspense>
            ) : activeTab === 'test' ? (
              <Suspense
                fallback={
                  <div
                    data-testid="pro-domain-test-loading"
                    className="h-[180px] animate-pulse rounded-[var(--radius-md)] bg-surface-muted"
                  />
                }
              >
                <ProDomainTest
                  structure={shown.structure}
                  broken={hasSyntaxErrors}
                  onJumpToLine={jumpToLine}
                  onHighlightChange={handleTestHighlight}
                />
              </Suspense>
            ) : panelIssues.length === 0 ? (
              <p data-testid="pro-issues-empty" className="py-8 text-center text-xs text-text-muted">
                {t('templates.pro.issuesEmpty')}
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5">{panelIssues.map(renderIssue)}</ul>
            )}
          </div>
        </aside>
      </div>

      {editing ? (
        <Suspense fallback={null}>
          <ProBlockEditor
            block={editing.block}
            rules={editing.rules}
            text={analysis.ok ? text : lastGoodText || text}
            brokenLine={analysis.syntaxErrors[0]?.line ?? null}
            readOnly={inTelegram}
            onApply={applyFormEdit}
            onClose={() => setEditing(null)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
