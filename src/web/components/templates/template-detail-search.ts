export const EDITOR_MODE_IDS = ['simple', 'visual', 'code'] as const;
export type TemplateEditorMode = (typeof EDITOR_MODE_IDS)[number];

export const DETAIL_TAB_IDS = ['routing', 'nodes', 'modules', 'output'] as const;
export type DetailTab = (typeof DETAIL_TAB_IDS)[number];

export type EditorMobileStep = 'catalog' | 'editor' | 'inspect';
export type EditorCenterTab = 'rules' | 'mindmap' | 'groups' | 'modules' | 'patches';
export type EditorRightPanelTab = 'lint' | 'probe' | 'preview';

export type TemplateDetailSearch = {
  mode?: TemplateEditorMode;
  tab?: DetailTab;
  step?: EditorMobileStep;
  editorTab?: EditorCenterTab;
  panel?: EditorRightPanelTab;
};

const VALID_STEPS = new Set<string>(['catalog', 'editor', 'inspect']);
const VALID_EDITOR_TABS = new Set<string>(['rules', 'mindmap', 'groups', 'modules', 'patches']);
const VALID_PANELS = new Set<string>(['lint', 'probe', 'preview']);

function isDetailTab(value: string): value is DetailTab {
  return (DETAIL_TAB_IDS as readonly string[]).includes(value);
}

function isEditorMode(value: string): value is TemplateEditorMode {
  return (EDITOR_MODE_IDS as readonly string[]).includes(value);
}

export function validateTemplateDetailSearch(search: Record<string, unknown>): TemplateDetailSearch {
  const rawMode = typeof search.mode === 'string' ? search.mode : undefined;
  const rawTab = typeof search.tab === 'string' ? search.tab : undefined;
  const rawEditorTab = typeof search.editorTab === 'string' ? search.editorTab : undefined;

  let tab: DetailTab | undefined;
  let editorTab: EditorCenterTab | undefined;

  if (rawTab && isDetailTab(rawTab)) {
    tab = rawTab;
  } else if (rawTab && VALID_EDITOR_TABS.has(rawTab)) {
    tab = 'routing';
    editorTab = rawTab as EditorCenterTab;
  }

  if (rawEditorTab && VALID_EDITOR_TABS.has(rawEditorTab)) {
    editorTab = rawEditorTab as EditorCenterTab;
  }

  const step =
    typeof search.step === 'string' && VALID_STEPS.has(search.step) ? (search.step as EditorMobileStep) : undefined;
  const panel =
    typeof search.panel === 'string' && VALID_PANELS.has(search.panel)
      ? (search.panel as EditorRightPanelTab)
      : undefined;

  let mode: TemplateEditorMode | undefined;
  if (rawMode && isEditorMode(rawMode)) {
    mode = rawMode;
  } else if (editorTab || step || panel) {
    mode = 'visual';
  }

  return {
    ...(mode ? { mode } : {}),
    ...(tab ? { tab } : {}),
    ...(step ? { step } : {}),
    ...(editorTab ? { editorTab } : {}),
    ...(panel ? { panel } : {}),
  };
}
