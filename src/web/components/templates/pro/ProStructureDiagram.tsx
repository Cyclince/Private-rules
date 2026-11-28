import { ExternalLink, List, Maximize2, Minimize2, Network, Workflow, ZoomIn, ZoomOut } from 'lucide-react';
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useI18n, type MessageKey } from '../../../i18n';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Dialog, DialogContent, DialogTitle } from '../../ui/dialog';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../ui/sheet';
import type { ProIssue, ProStructure } from './pro-editor-model';
import {
  buildStructureGraph,
  fitStructureZoom,
  layoutStructureGraph,
  stepStructureZoom,
  STRUCTURE_LAYOUT,
  structureHorizontalBounds,
  truncateStructureLabel,
  type PositionedEdge,
  type PositionedNode,
  type StructureGraph,
  type StructureKind,
  type StructureMarkerKind,
  type StructureNode,
  type StructureSeverity,
} from './structure-model';

/**
 * B4-W9b: the structure diagram tab of the professional editor (design §5.1).
 *
 * Lazily loaded the first time the 「结构图」 tab is opened. It receives the structure payload
 * and lint issues from W9a's single parse, builds the four-layer graph in `structure-model.ts`
 * and draws it as hand-made SVG — no chart library, no extra dependency. Tree view is the
 * default, the sankey-style flow view can be switched on, and a readable list view is used
 * on phones and by screen readers. Clicking any node opens a drawer with 「在编辑器中打开」.
 */

type StructureView = 'tree' | 'flow' | 'list';

const VIEWS: ReadonlyArray<{ id: StructureView; labelKey: MessageKey; icon: typeof Network }> = [
  { id: 'tree', labelKey: 'templates.pro.structure.viewTree', icon: Network },
  { id: 'flow', labelKey: 'templates.pro.structure.viewFlow', icon: Workflow },
  { id: 'list', labelKey: 'templates.pro.structure.viewList', icon: List },
];

const LAYER_LABEL_KEYS: ReadonlyArray<MessageKey> = [
  'templates.pro.structure.layerRules',
  'templates.pro.structure.layerGroups',
  'templates.pro.structure.layerPools',
  'templates.pro.structure.layerNodes',
];

const KIND_LABEL_KEYS: Readonly<Record<StructureKind, MessageKey>> = {
  rule: 'templates.pro.structure.kindRule',
  group: 'templates.pro.structure.kindGroup',
  pool: 'templates.pro.structure.kindPool',
  slot: 'templates.pro.structure.kindSlot',
  builtin: 'templates.pro.structure.kindBuiltin',
  static: 'templates.pro.structure.kindStatic',
};

const MARKER_LABEL_KEYS: Readonly<Record<StructureMarkerKind, MessageKey>> = {
  empty: 'templates.pro.structure.issueEmpty',
  'test-builtin': 'templates.pro.structure.issueTestBuiltin',
  unreachable: 'templates.pro.structure.issueUnreachable',
  cycle: 'templates.pro.structure.issueCycle',
  shadowed: 'templates.pro.structure.issueShadowed',
  missing: 'templates.pro.structure.issueMissing',
};

const MARKER_ORDER: ReadonlyArray<StructureMarkerKind> = [
  'empty',
  'test-builtin',
  'unreachable',
  'cycle',
  'shadowed',
  'missing',
];

const SEVERITY_COLOR: Readonly<Record<StructureSeverity, string>> = {
  error: 'var(--danger)',
  warning: 'var(--warning)',
  info: 'var(--text-muted)',
};

const KIND_STROKE: Readonly<Record<StructureKind, string>> = {
  rule: 'var(--border)',
  group: 'var(--primary)',
  pool: 'var(--accent)',
  slot: 'var(--border)',
  builtin: 'var(--text-muted)',
  static: 'var(--border)',
};

function nodeMarkerSeverity(node: StructureNode): StructureSeverity | null {
  if (node.markers.some((marker) => marker.severity === 'error')) return 'error';
  if (node.markers.some((marker) => marker.severity === 'warning')) return 'warning';
  if (node.markers.length > 0) return 'info';
  return null;
}

function markerTestId(kind: StructureMarkerKind): string {
  return `pro-structure-marker-${kind}`;
}

function prefersList(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(max-width: 767px)').matches;
}

function layerX(layer: number): number {
  let x = STRUCTURE_LAYOUT.padding;
  for (let index = 0; index < layer; index += 1) {
    x += (STRUCTURE_LAYOUT.columnWidths[index] ?? STRUCTURE_LAYOUT.columnWidths[1]) + STRUCTURE_LAYOUT.columnGap;
  }
  return x;
}

function edgeCurve(edge: PositionedEdge): string {
  const span = Math.max(24, Math.abs(edge.x2 - edge.x1) * 0.45);
  const c1 = edge.backwards ? edge.x1 - span : edge.x1 + span;
  const c2 = edge.backwards ? edge.x2 + span : edge.x2 - span;
  return `M ${edge.x1} ${edge.y1} C ${c1} ${edge.y1}, ${c2} ${edge.y2}, ${edge.x2} ${edge.y2}`;
}

function ribbonWidth(weight: number): number {
  return Math.min(22, Math.max(1.5, 1.5 + Math.sqrt(Math.max(1, weight)) * 2.2));
}

function edgeRibbon(edge: PositionedEdge): string {
  const half = ribbonWidth(edge.edge.weight) / 2;
  const span = Math.max(24, Math.abs(edge.x2 - edge.x1) * 0.45);
  const c1 = edge.backwards ? edge.x1 - span : edge.x1 + span;
  const c2 = edge.backwards ? edge.x2 + span : edge.x2 - span;
  return [
    `M ${edge.x1} ${edge.y1 - half}`,
    `C ${c1} ${edge.y1 - half}, ${c2} ${edge.y2 - half}, ${edge.x2} ${edge.y2 - half}`,
    `L ${edge.x2} ${edge.y2 + half}`,
    `C ${c2} ${edge.y2 + half}, ${c1} ${edge.y1 + half}, ${edge.x1} ${edge.y1 + half}`,
    'Z',
  ].join(' ');
}

type StructureDiagramProps = {
  structure: ProStructure;
  issues: readonly ProIssue[];
  onJumpToLine: (line: number | null, blockId?: string) => void;
  /** B4-W9c: graph node ids of the domain test's resolved path (design §5.2). */
  testPath?: readonly string[] | null;
  onClearTestPath?: () => void;
};

export function ProStructureDiagram({
  structure,
  issues,
  onJumpToLine,
  testPath,
  onClearTestPath,
}: StructureDiagramProps) {
  const { t } = useI18n();
  const [view, setView] = useState<StructureView>(() => (prefersList() ? 'list' : 'tree'));
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const graph = useMemo(() => buildStructureGraph(structure, issues), [structure, issues]);
  const layout = useMemo(() => layoutStructureGraph(graph, collapsed), [graph, collapsed]);
  const selected = selectedId ? graph.byId.get(selectedId) : undefined;
  const testPathIds = useMemo(() => new Set(testPath ?? []), [testPath]);

  // B4-POLISH1: the right pane is often too narrow for the four columns, so the diagram can be
  // zoomed and opened full screen. Both only scale the already computed SVG — no new dependency.
  const [zoom, setZoom] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const inlineCanvasRef = useRef<HTMLDivElement | null>(null);
  const fullscreenCanvasRef = useRef<HTMLDivElement | null>(null);
  const zoomPercent = Math.round(zoom * 100);

  // The drawn width includes every column, both paddings and the toggles outside the nodes;
  // fitting against it keeps the rightmost column (and its toggle) fully visible.
  const contentWidth = useMemo(() => structureHorizontalBounds(layout).width, [layout]);

  const zoomIn = () => setZoom((current) => stepStructureZoom(current, 1));
  const zoomOut = () => setZoom((current) => stepStructureZoom(current, -1));
  const fitWidth = () => {
    const container = (fullscreen ? fullscreenCanvasRef : inlineCanvasRef).current;
    if (!container) return;
    setZoom(fitStructureZoom(container.clientWidth, contentWidth));
    // Start from the left edge so no column is hidden by an old scroll position.
    container.scrollLeft = 0;
    container.scrollTop = 0;
    window.requestAnimationFrame(() => {
      container.scrollLeft = 0;
      container.scrollTop = 0;
    });
  };
  const onZoomKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomIn();
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      zoomOut();
    } else if (event.key === '0') {
      event.preventDefault();
      fitWidth();
    }
  };

  const collapsibleIds = useMemo(
    () =>
      new Set(graph.nodes.filter((node) => node.kind !== 'rule' && node.childIds.length > 0).map((node) => node.id)),
    [graph],
  );

  const nodeKindLabel = (node: StructureNode): string =>
    t(node.kind === 'group' && node.nested ? 'templates.pro.structure.kindNested' : KIND_LABEL_KEYS[node.kind]);

  const nodeDisplayName = (node: StructureNode): string =>
    node.kind === 'static'
      ? t('templates.pro.structure.staticNodes').replace('{count}', String(structure.staticProxyCount))
      : node.name;

  const markerLabel = (kind: StructureMarkerKind): string => t(MARKER_LABEL_KEYS[kind]);

  const toggleNode = (node: StructureNode) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(node.id)) next.delete(node.id);
      else next.add(node.id);
      return next;
    });
  };

  const activate = (node: StructureNode) => setSelectedId(node.id);

  const onNodeKeyDown = (event: KeyboardEvent<SVGGElement>, node: StructureNode) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate(node);
    }
  };

  const renderMarkers = (node: StructureNode) => {
    const kinds = [...new Set(node.markers.map((marker) => marker.kind))];
    return kinds.map((kind, index) => {
      const marker = node.markers.find((item) => item.kind === kind);
      return (
        <g key={kind}>
          <circle
            data-testid={markerTestId(kind)}
            data-marker-kind={kind}
            cx={index * 13}
            cy={0}
            r={5.5}
            fill={SEVERITY_COLOR[marker?.severity ?? 'warning']}
            stroke="var(--surface)"
            strokeWidth={1}
          >
            <title>{marker?.message ?? markerLabel(kind)}</title>
          </circle>
          <text x={index * 13} y={2.6} textAnchor="middle" fontSize={7.5} fontWeight={700} fill="var(--surface)">
            !
          </text>
        </g>
      );
    });
  };

  const renderSvgNode = (item: PositionedNode) => {
    const { node } = item;
    const name = nodeDisplayName(node);
    const tag = node.kind === 'static' ? t('templates.pro.structure.kindStatic') : node.tag;
    const severity = nodeMarkerSeverity(node);
    const stroke = severity ? SEVERITY_COLOR[severity] : KIND_STROKE[node.kind];
    const selectedNode = selectedId === node.id;
    const onTestPath = testPathIds.has(node.id);
    const markerKinds = [...new Set(node.markers.map((marker) => marker.kind))];
    const toggleLabel = t(
      item.collapsed ? 'templates.pro.structure.expand' : 'templates.pro.structure.collapse',
    ).replace('{name}', name);
    return (
      <g key={node.id}>
        <g
          data-testid="pro-structure-node"
          data-node-id={node.id}
          data-node-name={name}
          data-node-kind={node.kind}
          data-node-layer={node.layer}
          data-node-issues={markerKinds.join(',')}
          data-test-path={onTestPath ? 'true' : 'false'}
          role="button"
          tabIndex={0}
          aria-label={`${name} · ${nodeKindLabel(node)}`}
          transform={`translate(${item.x}, ${item.y})`}
          className="cursor-pointer focus-visible:outline-none"
          onClick={() => activate(node)}
          onKeyDown={(event) => onNodeKeyDown(event, node)}
        >
          <title>
            {`${name} · ${nodeKindLabel(node)}${node.kind === 'rule' && node.raw ? ` · ${node.raw}` : ''}${
              markerKinds.length > 0 ? ` · ${markerKinds.map(markerLabel).join(' / ')}` : ''
            }`}
          </title>
          <rect
            width={item.width}
            height={item.height}
            rx={7}
            fill="var(--surface)"
            stroke={selectedNode || onTestPath ? 'var(--primary)' : stroke}
            strokeWidth={selectedNode ? 2.5 : onTestPath ? 2 : 1.2}
            strokeDasharray={node.kind === 'builtin' ? '4 3' : undefined}
          />
          <text x={8} y={tag ? 13 : 19} fontSize={11} fontWeight={600} fill="var(--text)">
            {truncateStructureLabel(name, item.width - 24, 11)}
          </text>
          {tag ? (
            <text x={8} y={24} fontSize={8.5} fill="var(--text-muted)">
              {truncateStructureLabel(tag, item.width - (item.childCount > 0 ? 40 : 18), 8.5)}
            </text>
          ) : null}
          {node.kind === 'rule' && node.ruleCount > 1 ? (
            <text x={item.width - 8} y={tag ? 24 : 19} fontSize={8.5} textAnchor="end" fill="var(--text-muted)">
              {`×${node.ruleCount}`}
            </text>
          ) : null}
          {markerKinds.length > 0 ? (
            <g transform={`translate(${item.width - 14 - (markerKinds.length - 1) * 12}, 8)`}>{renderMarkers(node)}</g>
          ) : null}
        </g>
        {item.childCount > 0 ? (
          <g
            data-testid="pro-structure-toggle"
            data-node-id={node.id}
            data-node-name={name}
            role="button"
            tabIndex={0}
            aria-label={toggleLabel}
            transform={`translate(${item.x + item.width}, ${item.y + item.height / 2})`}
            className="cursor-pointer"
            onClick={() => toggleNode(node)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                toggleNode(node);
              }
            }}
          >
            <title>
              {item.collapsed ? t('templates.pro.structure.expandAll') : t('templates.pro.structure.collapseAll')}
            </title>
            <circle r={7} fill="var(--surface)" stroke="var(--border)" strokeWidth={1} />
            <text y={3.5} textAnchor="middle" fontSize={10} fill="var(--text)">
              {item.collapsed ? '+' : '−'}
            </text>
          </g>
        ) : null}
      </g>
    );
  };

  const renderCanvas = (mode: 'tree' | 'flow', options: { fullscreen: boolean }) => (
    <div
      ref={options.fullscreen ? fullscreenCanvasRef : inlineCanvasRef}
      data-testid={`pro-structure-${mode}`}
      className={`min-w-0 max-w-full overflow-auto rounded-[var(--radius-md)] border border-border bg-bg ${
        options.fullscreen ? 'h-full w-full' : 'max-h-[520px]'
      }`}
    >
      <svg
        role="group"
        aria-label={t('templates.pro.structure.ariaLabel')}
        width={Math.round(layout.width * zoom)}
        height={Math.round(layout.height * zoom)}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        className="block"
      >
        {LAYER_LABEL_KEYS.map((labelKey, layer) => {
          const column = layout.columns[layer] ?? [];
          return (
            <g key={labelKey} data-testid={`pro-structure-layer-${layer}`}>
              <text x={layerX(layer)} y={16} fontSize={11} fontWeight={600} fill="var(--text-muted)">
                {t(labelKey)}
              </text>
              <text
                x={layerX(layer) + (STRUCTURE_LAYOUT.columnWidths[layer] ?? 0)}
                y={16}
                fontSize={10}
                textAnchor="end"
                fill="var(--text-muted)"
              >
                {column.length}
              </text>
            </g>
          );
        })}

        {layout.edges.map((positioned) =>
          mode === 'flow' ? (
            <path
              key={positioned.edge.id}
              data-testid="pro-structure-flow-edge"
              data-edge-kind={positioned.edge.kind}
              data-edge-weight={positioned.edge.weight}
              d={edgeRibbon(positioned)}
              fill={positioned.edge.kind === 'rule' ? 'var(--primary)' : 'var(--accent)'}
              opacity={positioned.backwards ? 0.1 : positioned.edge.kind === 'rule' ? 0.32 : 0.2}
            />
          ) : (
            <path
              key={positioned.edge.id}
              data-testid="pro-structure-edge"
              data-edge-kind={positioned.edge.kind}
              data-test-path={
                testPathIds.has(positioned.edge.from) && testPathIds.has(positioned.edge.to) ? 'true' : undefined
              }
              d={edgeCurve(positioned)}
              fill="none"
              stroke={
                testPathIds.has(positioned.edge.from) && testPathIds.has(positioned.edge.to)
                  ? 'var(--primary)'
                  : positioned.backwards
                    ? 'var(--warning)'
                    : 'var(--border)'
              }
              strokeWidth={
                testPathIds.has(positioned.edge.from) && testPathIds.has(positioned.edge.to)
                  ? 2.2
                  : positioned.edge.kind === 'rule'
                    ? 1.6
                    : 1.1
              }
              strokeDasharray={positioned.backwards ? '4 3' : undefined}
            />
          ),
        )}

        {layout.nodes.map(renderSvgNode)}
      </svg>
    </div>
  );

  const renderDrawer = () => {
    if (!selected) return null;
    const name = nodeDisplayName(selected);
    const parents = selected.parentIds
      .map((id) => graph.byId.get(id))
      .filter((node): node is StructureNode => Boolean(node));
    const children = selected.childIds
      .map((id) => graph.byId.get(id))
      .filter((node): node is StructureNode => Boolean(node));
    return (
      <Sheet open onOpenChange={(open) => (!open ? setSelectedId(null) : undefined)}>
        <SheetContent data-testid="pro-structure-drawer" className="overflow-y-auto">
          <SheetHeader>
            <SheetTitle data-testid="pro-structure-drawer-title">{name}</SheetTitle>
            <SheetDescription>
              {nodeKindLabel(selected)}
              {selected.tag ? ` · ${selected.tag}` : ''}
            </SheetDescription>
          </SheetHeader>

          <div className="flex flex-wrap items-center gap-1.5">
            {selected.line !== null ? (
              <Badge variant="outline">{t('templates.pro.lineBadge').replace('{line}', String(selected.line))}</Badge>
            ) : null}
            {selected.kind === 'rule' ? (
              <Badge variant="default">
                {t('templates.pro.structure.ruleCount').replace('{count}', String(selected.ruleCount))}
              </Badge>
            ) : null}
            {selected.markers.map((marker) => (
              <Badge
                key={`${marker.kind}-${marker.message ?? ''}`}
                data-testid={`pro-structure-drawer-marker-${marker.kind}`}
                variant={marker.severity === 'error' ? 'danger' : marker.severity === 'warning' ? 'warning' : 'outline'}
              >
                {markerLabel(marker.kind)}
              </Badge>
            ))}
          </div>

          {selected.markers.length > 0 ? (
            <section data-testid="pro-structure-drawer-issues" className="flex flex-col gap-1.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
                {t('templates.pro.structure.drawerIssues')}
              </h3>
              <ul className="flex flex-col gap-1">
                {selected.markers.map((marker) => (
                  <li key={`${marker.kind}-${marker.message ?? ''}`} className="text-xs text-text">
                    {marker.message ?? markerLabel(marker.kind)}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="flex flex-col gap-1.5" data-testid="pro-structure-drawer-incoming">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
              {t('templates.pro.structure.drawerIncoming')}
            </h3>
            {parents.length === 0 ? (
              <p className="text-xs text-text-muted">{t('templates.pro.structure.drawerNone')}</p>
            ) : (
              <ul className="flex flex-wrap gap-1">
                {parents.map((parent) => (
                  <li key={parent.id}>
                    <button
                      type="button"
                      data-testid="pro-structure-drawer-ref"
                      onClick={() => setSelectedId(parent.id)}
                      className="cursor-pointer rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] text-text hover:bg-surface-muted"
                    >
                      {nodeDisplayName(parent)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="flex flex-col gap-1.5" data-testid="pro-structure-drawer-outgoing">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
              {t('templates.pro.structure.drawerOutgoing')}
            </h3>
            {children.length === 0 ? (
              <p className="text-xs text-text-muted">{t('templates.pro.structure.drawerNone')}</p>
            ) : (
              <ul className="flex flex-wrap gap-1">
                {children.map((child) => (
                  <li key={child.id}>
                    <button
                      type="button"
                      data-testid="pro-structure-drawer-ref"
                      onClick={() => setSelectedId(child.id)}
                      className="cursor-pointer rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] text-text hover:bg-surface-muted"
                    >
                      {nodeDisplayName(child)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <Button
            type="button"
            data-testid="pro-structure-open-in-editor"
            disabled={selected.line === null}
            onClick={() => {
              if (selected.line === null) return;
              onJumpToLine(selected.line);
              setSelectedId(null);
            }}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>{t('templates.pro.structure.openInEditor')}</span>
          </Button>
        </SheetContent>
      </Sheet>
    );
  };

  const renderList = (source: StructureGraph, options: { fullscreen: boolean }) => (
    <div
      data-testid="pro-structure-list"
      className={`flex min-w-0 max-w-full flex-col gap-3 overflow-y-auto overflow-x-hidden rounded-[var(--radius-md)] border border-border bg-bg p-2.5 ${
        options.fullscreen ? 'h-full' : 'max-h-[520px]'
      }`}
    >
      <p className="text-[11px] leading-snug text-text-muted">{t('templates.pro.structure.listHint')}</p>
      {LAYER_LABEL_KEYS.map((labelKey, layer) => {
        const nodes = source.layers[layer] ?? [];
        if (nodes.length === 0) return null;
        return (
          <section key={labelKey} data-testid={`pro-structure-list-layer-${layer}`} className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-text-muted">
              <span>{t(labelKey)}</span>
              <span>{nodes.length}</span>
            </h3>
            <ul className="flex flex-col gap-1">
              {nodes.map((node) => (
                <li key={node.id} className="min-w-0">
                  <button
                    type="button"
                    data-testid="pro-structure-list-node"
                    data-test-path={testPathIds.has(node.id) ? 'true' : undefined}
                    data-node-id={node.id}
                    data-node-name={nodeDisplayName(node)}
                    data-node-kind={node.kind}
                    onClick={() => activate(node)}
                    className="flex w-full min-w-0 cursor-pointer flex-col gap-1 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 py-1.5 text-left hover:bg-surface-muted"
                  >
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="min-w-0 break-words text-xs font-medium text-text">{nodeDisplayName(node)}</span>
                      <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-[10px]">
                        {nodeKindLabel(node)}
                      </Badge>
                      {node.kind !== 'rule' && node.tag ? (
                        <span className="shrink-0 font-mono text-[10px] text-text-muted">{node.tag}</span>
                      ) : null}
                      {node.line !== null ? (
                        <span className="ml-auto shrink-0 font-mono text-[10px] text-text-muted">
                          {t('templates.pro.lineBadge').replace('{line}', String(node.line))}
                        </span>
                      ) : null}
                    </span>
                    <span className="flex flex-wrap items-center gap-1">
                      {node.kind === 'rule' ? (
                        <span className="text-[10px] text-text-muted">
                          {t('templates.pro.structure.ruleCount').replace('{count}', String(node.ruleCount))}
                        </span>
                      ) : null}
                      {node.kind === 'rule' && node.raw ? (
                        <span className="min-w-0 break-all font-mono text-[10px] text-text-muted">{node.raw}</span>
                      ) : null}
                      {node.markers.map((marker) => (
                        <Badge
                          key={`${marker.kind}-${marker.message ?? ''}`}
                          data-testid={markerTestId(marker.kind)}
                          variant={
                            marker.severity === 'error'
                              ? 'danger'
                              : marker.severity === 'warning'
                                ? 'warning'
                                : 'outline'
                          }
                          className="px-1.5 py-0 text-[10px]"
                        >
                          {markerLabel(marker.kind)}
                        </Badge>
                      ))}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );

  const renderZoomControls = (className = '') => (
    <div
      role="group"
      aria-label={t('templates.pro.structure.zoomAria')}
      className={`flex items-center gap-1 ${className}`}
    >
      <button
        type="button"
        data-testid="pro-structure-zoom-out"
        aria-label={t('templates.pro.structure.zoomOut')}
        title={t('templates.pro.structure.zoomOut')}
        onClick={zoomOut}
        className="cursor-pointer rounded-[var(--radius-sm)] border border-border bg-surface px-1.5 py-1 text-text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-primary"
      >
        <ZoomOut className="h-3 w-3" />
      </button>
      <span
        data-testid="pro-structure-zoom-value"
        aria-live="polite"
        className="min-w-10 text-center text-[11px] tabular-nums text-text-muted"
      >
        {t('templates.pro.structure.zoomValue').replace('{percent}', String(zoomPercent))}
      </span>
      <button
        type="button"
        data-testid="pro-structure-zoom-in"
        aria-label={t('templates.pro.structure.zoomIn')}
        title={t('templates.pro.structure.zoomIn')}
        onClick={zoomIn}
        className="cursor-pointer rounded-[var(--radius-sm)] border border-border bg-surface px-1.5 py-1 text-text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-primary"
      >
        <ZoomIn className="h-3 w-3" />
      </button>
      <button
        type="button"
        data-testid="pro-structure-zoom-fit"
        onClick={fitWidth}
        className="cursor-pointer rounded-[var(--radius-sm)] border border-border bg-surface px-2 py-1 text-[11px] text-text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-primary"
      >
        {t('templates.pro.structure.zoomFit')}
      </button>
    </div>
  );

  if (graph.nodes.length === 0) {
    return (
      <p data-testid="pro-structure-empty" className="py-8 text-center text-xs text-text-muted">
        {t('templates.pro.structure.empty')}
      </p>
    );
  }

  return (
    <div data-testid="pro-structure" className="flex min-w-0 max-w-full flex-col gap-2" onKeyDown={onZoomKeyDown}>
      <div className="flex flex-wrap items-center gap-1">
        <div
          role="group"
          aria-label={t('templates.pro.structure.viewAria')}
          className="flex min-w-0 items-center gap-1 rounded-[var(--radius-md)] border border-border bg-bg p-0.5"
        >
          {VIEWS.map((entry) => {
            const Icon = entry.icon;
            const active = view === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                data-testid={`pro-structure-view-${entry.id}`}
                aria-pressed={active}
                onClick={() => setView(entry.id)}
                className={`flex cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-medium transition-colors ${
                  active ? 'bg-primary text-primary-foreground' : 'text-text-muted hover:text-text'
                }`}
              >
                <Icon className="h-3 w-3" />
                <span>{t(entry.labelKey)}</span>
              </button>
            );
          })}
        </div>
        <span className="ml-auto flex flex-wrap items-center gap-1">
          {fullscreen ? null : renderZoomControls()}
          <button
            type="button"
            data-testid="pro-structure-fullscreen-open"
            onClick={() => setFullscreen(true)}
            className="flex cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] border border-border bg-surface px-2 py-1 text-[11px] text-text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-primary"
          >
            <Maximize2 className="h-3 w-3" />
            <span>{t('templates.pro.structure.fullscreenOpen')}</span>
          </button>
          <button
            type="button"
            data-testid="pro-structure-expand-all"
            onClick={() => setCollapsed(new Set())}
            className="cursor-pointer rounded-[var(--radius-sm)] border border-border bg-surface px-2 py-1 text-[11px] text-text-muted hover:text-text"
          >
            {t('templates.pro.structure.expandAll')}
          </button>
          <button
            type="button"
            data-testid="pro-structure-collapse-all"
            onClick={() => setCollapsed(new Set(collapsibleIds))}
            className="cursor-pointer rounded-[var(--radius-sm)] border border-border bg-surface px-2 py-1 text-[11px] text-text-muted hover:text-text"
          >
            {t('templates.pro.structure.collapseAll')}
          </button>
        </span>
      </div>

      {fullscreen
        ? null
        : view === 'list'
          ? renderList(graph, { fullscreen: false })
          : renderCanvas(view, { fullscreen: false })}

      {view !== 'list' ? (
        <p data-testid="pro-structure-scroll-hint" className="text-[10px] leading-snug text-text-muted">
          {t('templates.pro.structure.scrollHint')}
        </p>
      ) : null}

      {testPathIds.size > 0 ? (
        <div
          data-testid="pro-structure-test-path"
          className="flex flex-wrap items-center gap-1.5 rounded-[var(--radius-sm)] border border-primary/60 bg-primary/10 px-2 py-1 text-[11px] text-text"
        >
          <span>{t('templates.pro.structure.testPath')}</span>
          <span className="text-text-muted">
            {t('templates.pro.structure.testPathCount').replace('{count}', String(testPathIds.size))}
          </span>
          {onClearTestPath ? (
            <button
              type="button"
              data-testid="pro-structure-clear-test-path"
              onClick={onClearTestPath}
              className="ml-auto cursor-pointer rounded-[var(--radius-sm)] border border-border bg-surface px-1.5 py-0.5 text-[10px] text-text-muted hover:text-text"
            >
              {t('templates.pro.structure.clearTestPath')}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-1">
        <p data-testid="pro-structure-legend" className="text-[11px] leading-snug text-text-muted">
          {t('templates.pro.structure.legendWidth')} {t('templates.pro.structure.legendMarker')}
        </p>
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {MARKER_ORDER.map((kind) => (
            <li key={kind} className="flex items-center gap-1 text-[10px] text-text-muted">
              <span
                aria-hidden="true"
                className="inline-block h-2 w-2 rounded-full"
                style={{ background: SEVERITY_COLOR[kind === 'cycle' ? 'error' : 'warning'] }}
              />
              {markerLabel(kind)}
            </li>
          ))}
        </ul>
      </div>

      <Dialog open={fullscreen} onOpenChange={setFullscreen}>
        <DialogContent
          data-testid="pro-structure-fullscreen"
          aria-describedby={undefined}
          onKeyDown={fullscreen ? undefined : onZoomKeyDown}
          className="inset-0 left-0 top-0 flex h-[100dvh] w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-2 rounded-none border-0 p-3 sm:p-4"
        >
          <DialogTitle className="sr-only">{t('templates.pro.structure.fullscreenTitle')}</DialogTitle>
          <div className="flex flex-wrap items-center gap-1 pr-10">
            {renderZoomControls()}
            <button
              type="button"
              data-testid="pro-structure-fullscreen-close"
              onClick={() => setFullscreen(false)}
              className="ml-auto flex cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] border border-border bg-surface px-2 py-1 text-[11px] text-text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-primary"
            >
              <Minimize2 className="h-3 w-3" />
              <span>{t('templates.pro.structure.fullscreenClose')}</span>
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col">
            {view === 'list' ? renderList(graph, { fullscreen: true }) : renderCanvas(view, { fullscreen: true })}
          </div>
          <p className="text-[10px] leading-snug text-text-muted">{t('templates.pro.structure.zoomHint')}</p>
        </DialogContent>
      </Dialog>

      {renderDrawer()}
    </div>
  );
}
