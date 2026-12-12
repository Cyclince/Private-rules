import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { yaml } from '@codemirror/lang-yaml';
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
  syntaxTree,
} from '@codemirror/language';
import { Annotation, Compartment, EditorState, StateEffect, StateField, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as cmPlaceholder,
  type DecorationSet,
} from '@codemirror/view';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { mikuEditorTheme } from '../codemirror-theme';

/**
 * B4-W9a professional editor left pane (design §5.0).
 *
 * CodeMirror 6 with YAML highlighting, line numbers, folding, indentation guides and a
 * dependency-free find/replace bar (`@codemirror/search` is not an approved dependency).
 * Reuses the shared `mikuEditorTheme` from the existing template editor.
 */

const setIssueLines = StateEffect.define<readonly number[]>();
const setJumpLine = StateEffect.define<number | null>();

const issueLineDecoration = Decoration.line({ class: 'cm-pro-issue-line' });
const jumpLineDecoration = Decoration.line({ class: 'cm-pro-jump-line' });

function lineDecorations(doc: EditorState['doc'], lines: readonly number[]): DecorationSet {
  const ranges = [];
  const seen = new Set<number>();
  for (const lineNumber of lines) {
    if (lineNumber < 1 || lineNumber > doc.lines || seen.has(lineNumber)) continue;
    seen.add(lineNumber);
    ranges.push(issueLineDecoration.range(doc.line(lineNumber).from));
  }
  return Decoration.set(ranges, true);
}

const issueLinesField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setIssueLines)) next = lineDecorations(tr.state.doc, effect.value);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const jumpLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setJumpLine)) continue;
      const lineNumber = effect.value;
      next =
        lineNumber && lineNumber >= 1 && lineNumber <= tr.state.doc.lines
          ? Decoration.set([jumpLineDecoration.range(tr.state.doc.line(lineNumber).from)], true)
          : Decoration.none;
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const proTheme = EditorView.theme({
  '&': { minWidth: '0' },
  '.cm-scroller': {
    overflow: 'auto',
    // Indentation guides: one hairline per indent unit, drawn behind the text.
    backgroundImage:
      'repeating-linear-gradient(to right, color-mix(in srgb, var(--text-muted) 12%, transparent) 0 1px, transparent 1px 1.1em)',
    backgroundSize: '1.1em 100%',
    backgroundPosition: '0.55em 0',
  },
  '.cm-gutters': { minWidth: '2.6em' },
  '.cm-pro-issue-line': {
    backgroundColor: 'color-mix(in srgb, var(--danger) 14%, transparent)',
    boxShadow: 'inset 2px 0 0 var(--danger)',
  },
  // B4-W9d: after a right-pane form rewrites the text, the edited line flashes briefly instead
  // of staying highlighted for the rest of the session.
  '@keyframes pro-jump-fade': {
    '0%': { backgroundColor: 'color-mix(in srgb, var(--primary) 28%, transparent)' },
    '100%': { backgroundColor: 'transparent' },
  },
  '.cm-pro-jump-line': {
    animation: 'pro-jump-fade 1.6s ease-out forwards',
  },
  '@media (prefers-reduced-motion: reduce)': {
    '.cm-pro-jump-line': {
      animation: 'none',
      backgroundColor: 'color-mix(in srgb, var(--primary) 16%, transparent)',
    },
  },
});

/** Annotation used to tell cursor updates apart from user text edits. */
const programmatic = Annotation.define<boolean>();

export type YamlCursorField = { line: number; path: string[]; matcherKind?: string };

function readCursorField(state: EditorState): YamlCursorField {
  const line = state.doc.lineAt(state.selection.main.head);
  const offset = Math.max(state.selection.main.head, line.from + (line.text.match(/^\s*/)?.[0].length ?? 0));
  const path: string[] = [];
  let matcherKind: string | undefined;
  for (
    let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(
      offset,
      1,
    );
    node;
    node = node.parent
  ) {
    if (node.name !== 'Pair') continue;
    const key = node.getChild('Key');
    if (!key) continue;
    path.unshift(state.sliceDoc(key.from, key.to).replace(/^["']|["']$/g, ''));
    if (node.parent?.parent?.name === 'Item' || node.parent?.name === 'FlowMapping') {
      for (const pair of node.parent.getChildren('Pair')) {
        const kindKey = pair.getChild('Key');
        const value = kindKey?.nextSibling?.nextSibling;
        if (kindKey && value && state.sliceDoc(kindKey.from, kindKey.to) === 'kind') {
          matcherKind ??= state.sliceDoc(value.from, value.to).replace(/^["']|["']$/g, '');
          break;
        }
      }
    }
  }
  return { line: line.number, path, ...(matcherKind ? { matcherKind } : {}) };
}

type ProYamlEditorProps = {
  value: string;
  onChange: (next: string) => void;
  onCursorLineChange?: (line: number) => void;
  onCursorFieldChange?: (field: YamlCursorField) => void;
  /** 1-based lines rendered with the red problem marker. */
  issueLines: readonly number[];
  /** Set to a line number to scroll there and highlight it; bump `token` to re-jump. */
  jump?: { line: number; token: number } | null;
  readOnly?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  minHeight?: string;
  className?: string;
  testId?: string;
};

export function ProYamlEditor({
  value,
  onChange,
  onCursorLineChange,
  onCursorFieldChange,
  issueLines,
  jump,
  readOnly = false,
  placeholder,
  ariaLabel,
  minHeight = '520px',
  className,
  testId,
}: ProYamlEditorProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onCursorRef = useRef(onCursorLineChange);
  onChangeRef.current = onChange;
  onCursorRef.current = onCursorLineChange;
  const onFieldRef = useRef(onCursorFieldChange);
  onFieldRef.current = onCursorFieldChange;

  const readOnlyCompartment = useRef(new Compartment());
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceValue, setReplaceValue] = useState('');
  const [findStatus, setFindStatus] = useState<'idle' | 'not-found' | 'replaced'>('idle');

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const extensions: Extension[] = [
      lineNumbers(),
      foldGutter(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      bracketMatching(),
      indentOnInput(),
      indentUnit.of('  '),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      mikuEditorTheme,
      proTheme,
      EditorView.theme({ '.cm-scroller': { minHeight, maxHeight: 'none' } }),
      EditorView.contentAttributes.of(ariaLabel ? { 'aria-label': ariaLabel } : {}),
      readOnlyCompartment.current.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
      yaml(),
      history(),
      keymap.of([
        {
          key: 'Mod-f',
          run: () => {
            setFindOpen(true);
            return true;
          },
        },
        ...foldKeymap,
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      issueLinesField,
      jumpLineField,
      EditorView.updateListener.of((update) => {
        if (update.docChanged && onChangeRef.current) {
          onChangeRef.current(update.state.doc.toString());
        }
        if ((update.docChanged || update.selectionSet) && onFieldRef.current) {
          onFieldRef.current(readCursorField(update.state));
        }
        if (
          (update.docChanged || update.selectionSet) &&
          !update.transactions.some((tr) => tr.annotation(programmatic))
        ) {
          const head = update.state.selection.main.head;
          onCursorRef.current?.(update.state.doc.lineAt(head).number);
        }
      }),
    ];

    if (placeholder) extensions.push(cmPlaceholder(placeholder));

    const view = new EditorView({
      state: EditorState.create({ doc: value, extensions }),
      parent: container,
    });
    viewRef.current = view;
    onFieldRef.current?.(readCursorField(view.state));

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Mount once; dynamic props sync through the effects below.
  }, []);

  // Keep the document in sync with external value changes (paste / load from a template).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      annotations: programmatic.of(true),
    });
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: setIssueLines.of(issueLines) });
  }, [issueLines]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !jump) return;
    const { line } = jump;
    if (line < 1 || line > view.state.doc.lines) return;
    const target = view.state.doc.line(line);
    view.dispatch({
      selection: { anchor: target.from, head: Math.min(target.to, target.from + 1) },
      effects: [setJumpLine.of(line), EditorView.scrollIntoView(target.from, { y: 'center' })],
      annotations: programmatic.of(true),
    });
    view.focus();
  }, [jump]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompartment.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly]);

  const selectMatch = (offset: number, length: number) => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      selection: { anchor: offset, head: offset + length },
      effects: setJumpLine.of(view.state.doc.lineAt(offset).number),
      annotations: programmatic.of(true),
    });
    view.focus();
  };

  const find = (direction: 'next' | 'prev') => {
    const view = viewRef.current;
    if (!view || !findQuery) return;
    const doc = view.state.doc.toString();
    const selection = view.state.selection.main;
    if (direction === 'next') {
      const from = selection.to;
      let index = doc.indexOf(findQuery, from);
      if (index < 0) index = doc.indexOf(findQuery);
      if (index < 0) {
        setFindStatus('not-found');
        return;
      }
      setFindStatus('idle');
      selectMatch(index, findQuery.length);
      return;
    }
    const before = doc.lastIndexOf(findQuery, Math.max(0, selection.from - 1));
    const index = before >= 0 ? before : doc.lastIndexOf(findQuery);
    if (index < 0) {
      setFindStatus('not-found');
      return;
    }
    setFindStatus('idle');
    selectMatch(index, findQuery.length);
  };

  const replaceCurrent = () => {
    const view = viewRef.current;
    if (!view || !findQuery) return;
    const selection = view.state.selection.main;
    if (view.state.sliceDoc(selection.from, selection.to) === findQuery) {
      view.dispatch({
        changes: { from: selection.from, to: selection.to, insert: replaceValue },
        selection: { anchor: selection.from + replaceValue.length },
      });
      setFindStatus('replaced');
      find('next');
      return;
    }
    find('next');
  };

  const replaceAll = () => {
    const view = viewRef.current;
    if (!view || !findQuery) return;
    const doc = view.state.doc.toString();
    if (!doc.includes(findQuery)) {
      setFindStatus('not-found');
      return;
    }
    const next = doc.split(findQuery).join(replaceValue);
    view.dispatch({ changes: { from: 0, to: doc.length, insert: next } });
    setFindStatus('replaced');
  };

  return (
    <div className={cn('flex min-w-0 flex-col gap-2', className)}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant={findOpen ? 'secondary' : 'outline'}
          data-testid="pro-editor-find-toggle"
          onClick={() => setFindOpen((open) => !open)}
        >
          {t('templates.pro.findToggle')}
        </Button>
        {findStatus === 'not-found' ? (
          <span data-testid="pro-editor-find-status" className="text-[11px] text-warning">
            {t('templates.pro.findNoMatch')}
          </span>
        ) : null}
        {findStatus === 'replaced' ? (
          <span data-testid="pro-editor-find-status" className="text-[11px] text-success">
            {t('templates.pro.replaceDone')}
          </span>
        ) : null}
      </div>

      {findOpen ? (
        <div
          data-testid="pro-editor-find-bar"
          className="flex flex-wrap items-center gap-1.5 rounded-[var(--radius-md)] border border-border bg-surface-muted px-2 py-1.5"
        >
          <Input
            data-testid="pro-editor-find-input"
            value={findQuery}
            onChange={(event) => {
              setFindQuery(event.target.value);
              setFindStatus('idle');
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') find(event.shiftKey ? 'prev' : 'next');
            }}
            placeholder={t('templates.pro.findPlaceholder')}
            className="h-7 w-32 text-xs sm:w-44"
          />
          <Button type="button" size="sm" variant="outline" onClick={() => find('prev')}>
            {t('templates.pro.findPrev')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="pro-editor-find-next"
            onClick={() => find('next')}
          >
            {t('templates.pro.findNext')}
          </Button>
          <Input
            data-testid="pro-editor-replace-input"
            value={replaceValue}
            onChange={(event) => setReplaceValue(event.target.value)}
            placeholder={t('templates.pro.replacePlaceholder')}
            className="h-7 w-32 text-xs sm:w-44"
          />
          <Button type="button" size="sm" variant="outline" onClick={replaceCurrent}>
            {t('templates.pro.replaceOne')}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={replaceAll}>
            {t('templates.pro.replaceAll')}
          </Button>
        </div>
      ) : null}

      <div ref={containerRef} data-testid={testId} className="w-full min-w-0 overflow-hidden" />
    </div>
  );
}
