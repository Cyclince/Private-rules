import { EditorView } from '@codemirror/view';

/** Shared CodeMirror theme for every YAML editor in the admin UI (reused by the pro editor). */
export const mikuEditorTheme = EditorView.theme({
  '&': {
    backgroundColor: 'var(--bg)',
    color: 'var(--text)',
    fontSize: '12px',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    borderRadius: 'var(--radius-md)',
    border: '1px solid var(--border)',
    overflow: 'hidden',
  },
  '&.cm-focused': {
    outline: '2px solid var(--primary)',
    outlineOffset: '-1px',
  },
  '.cm-scroller': {
    overflow: 'auto',
    lineHeight: '1.55',
  },
  '.cm-content': {
    padding: '10px 0',
    caretColor: 'var(--primary)',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--surface)',
    color: 'var(--text-muted)',
    borderRight: '1px solid var(--border)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'var(--surface-muted)',
    color: 'var(--text)',
  },
  '.cm-activeLine': {
    backgroundColor: 'color-mix(in srgb, var(--primary) 8%, transparent)',
  },
  '.cm-selectionBackground, ::selection': {
    backgroundColor: 'color-mix(in srgb, var(--primary) 26%, transparent) !important',
  },
  '.cm-cursor': {
    borderLeftColor: 'var(--primary)',
  },
  '.cm-placeholder': {
    color: 'var(--text-muted)',
  },
});
