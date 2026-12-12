import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  List,
  Maximize2,
  Network,
  Plus,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { buildTemplateCardMap } from '../../../domain/templates/model';
import type { AppCard } from '../../../shared/schemas/card';
import type { TemplateBody, TemplateOverlayOp } from '../../../shared/schemas/template';
import { useI18n } from '../../i18n';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Switch } from '../ui/switch';
import { MindMapSourceDrawer } from './MindMapSourceDrawer';
import {
  buildMindMapGraph,
  buildPriorityMoveOp,
  clampMindMapZoom,
  computeFitTransform,
  layoutMindMap,
  MIND_MAP_LAYOUT,
  moveNodeLayoutOffset,
  type MindMapColumn,
  type MindMapLayoutOffsets,
  type PositionedMindMapEdge,
  type PositionedMindMapNode,
} from './mind-map-model';

type TemplateMindMapCanvasProps = {
  body: TemplateBody;
  cardMap: ReadonlyMap<string, AppCard>;
  readOnly?: boolean;
  layoutKey?: string;
  onApplyOp: (op: TemplateOverlayOp) => void;
  onAddObject?: (kind: 'source' | 'group' | 'pool', existingId?: string) => void;
  onEditObject?: (kind: 'group' | 'pool', id: string) => void;
};

type ViewMode = 'graph' | 'list';
type PaletteAddKind = 'source' | 'group' | 'pool';
type PaletteDragPayload = {
  kind: PaletteAddKind;
  existingId?: string;
};

const LAYOUT_STORAGE_PREFIX = 'template-mindmap-layout:';

function getLayoutStorageKey(layoutKey?: string): string | null {
  if (!layoutKey) return null;
  const trimmed = layoutKey.trim();
  return trimmed ? `${LAYOUT_STORAGE_PREFIX}${trimmed}` : null;
}

function readLayoutOffsets(layoutKey?: string): MindMapLayoutOffsets {
  const storageKey = getLayoutStorageKey(layoutKey);
  if (!storageKey || typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const sanitized: Record<string, { dx: number; dy: number }> = {};
    for (const [nodeId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const dx = (value as { dx?: unknown }).dx;
      const dy = (value as { dy?: unknown }).dy;
      if (typeof dx === 'number' && Number.isFinite(dx) && typeof dy === 'number' && Number.isFinite(dy)) {
        sanitized[nodeId] = { dx, dy };
      }
    }
    return sanitized;
  } catch {
    return {};
  }
}

function writeLayoutOffsets(layoutKey: string | undefined, offsets: MindMapLayoutOffsets): void {
  const storageKey = getLayoutStorageKey(layoutKey);
  if (!storageKey || typeof window === 'undefined') return;
  try {
    if (Object.keys(offsets).length === 0) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, JSON.stringify(offsets));
    }
  } catch {
    // Ignore storage quota / privacy mode failures
  }
}

function edgePath(edge: PositionedMindMapEdge): string {
  if (edge.sameColumn) {
    const loopOffset = 46;
    return `M ${edge.x1} ${edge.y1} C ${edge.x1 + loopOffset} ${edge.y1}, ${edge.x2 + loopOffset} ${edge.y2}, ${edge.x2} ${edge.y2}`;
  }
  const span = Math.max(28, Math.abs(edge.x2 - edge.x1) * 0.45);
  return `M ${edge.x1} ${edge.y1} C ${edge.x1 + span} ${edge.y1}, ${edge.x2 - span} ${edge.y2}, ${edge.x2} ${edge.y2}`;
}

export function TemplateMindMapCanvas({
  body,
  cardMap,
  readOnly = false,
  layoutKey,
  onApplyOp,
  onAddObject,
  onEditObject,
}: TemplateMindMapCanvasProps) {
  const { t } = useI18n();
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const loadedLayoutKeyRef = useRef<string | undefined>(layoutKey);
  const suppressClickRef = useRef(false);
  const palettePointer = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const suppressPaletteClick = useRef(false);

  const [viewMode, setViewMode] = useState<ViewMode>('graph');
  const [zoom, setZoom] = useState(0.95);
  const [pan, setPan] = useState({ x: 8, y: 8 });
  const [layoutOffsets, setLayoutOffsets] = useState<MindMapLayoutOffsets>(() => readLayoutOffsets(layoutKey));
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [drawerCardId, setDrawerCardId] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  useEffect(() => {
    if (loadedLayoutKeyRef.current !== layoutKey) {
      loadedLayoutKeyRef.current = layoutKey;
      setLayoutOffsets(readLayoutOffsets(layoutKey));
      return;
    }
    writeLayoutOffsets(layoutKey, layoutOffsets);
  }, [layoutKey, layoutOffsets]);

  const dragStateRef = useRef<{
    kind: 'pan' | 'node';
    nodeId?: string;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null>(null);

  const fullCardMap = useMemo(() => buildTemplateCardMap(body, cardMap), [body, cardMap]);
  const graph = useMemo(() => buildMindMapGraph({ ...body, modules: [] }, cardMap), [body, cardMap]);
  const layout = useMemo(() => layoutMindMap(graph, layoutOffsets), [graph, layoutOffsets]);

  const cardRefById = useMemo(() => new Map(body.cards.map((ref) => [ref.cardId, ref])), [body.cards]);
  const drawerCardRef = drawerCardId ? (cardRefById.get(drawerCardId) ?? null) : null;
  const drawerCardDef = drawerCardId ? fullCardMap.get(drawerCardId) : undefined;

  const eligibleLibraryCards = useMemo(() => {
    const cards: AppCard[] = [];
    for (const card of cardMap.values()) {
      if (cardRefById.has(card.id) || card.ruleOnly) continue;
      cards.push(card);
    }
    return cards.sort((a, b) => a.name.localeCompare(b.name));
  }, [cardMap, cardRefById]);

  const hasCustomLayout = Object.keys(layoutOffsets).length > 0;

  const handleFit = () => {
    const el = viewportRef.current;
    const vw = el?.clientWidth || 720;
    const vh = el?.clientHeight || 480;
    const fit = computeFitTransform(layout.width, layout.height, vw, vh);
    setZoom(fit.zoom);
    setPan({ x: fit.panX, y: fit.panY });
  };

  const handleViewportPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-mindmap-node="true"]')) return;
    suppressClickRef.current = false;
    dragStateRef.current = {
      kind: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleNodePointerDown = (e: PointerEvent<HTMLDivElement>, nodeId: string) => {
    if ((e.target as HTMLElement).closest('button, input, [role="switch"]')) return;
    e.stopPropagation();
    suppressClickRef.current = false;
    dragStateRef.current = {
      kind: 'node',
      nodeId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.lastX;
    const dy = e.clientY - drag.lastY;
    if (Math.abs(e.clientX - drag.startX) > 3 || Math.abs(e.clientY - drag.startY) > 3) {
      drag.moved = true;
    }
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;

    if (drag.kind === 'pan') {
      setPan((prev) => ({ x: prev.x + dx, y: prev.y + dy }));
    } else if (drag.kind === 'node' && drag.nodeId) {
      const scaledDx = dx / zoom;
      const scaledDy = dy / zoom;
      setLayoutOffsets((prev) => moveNodeLayoutOffset(prev, drag.nodeId!, scaledDx, scaledDy));
    }
  };

  const handlePointerUp = () => {
    if (dragStateRef.current?.moved) {
      suppressClickRef.current = true;
    }
    dragStateRef.current = null;
  };

  const activateNode = (node: PositionedMindMapNode) => {
    setSelectedNodeId(node.id);
    if ((node.kind === 'source-card' || node.kind === 'rule-fragment') && node.cardId) {
      setDrawerCardId(node.cardId);
      return;
    }
    if (node.kind === 'group') {
      onEditObject?.('group', node.entityId);
      return;
    }
    if (node.kind === 'pool') {
      onEditObject?.('pool', node.entityId);
    }
  };

  const handleNodeKeyDown = (e: KeyboardEvent<HTMLDivElement>, node: PositionedMindMapNode) => {
    if (e.target !== e.currentTarget && (e.target as HTMLElement).closest('button, input, [role="switch"]')) {
      return;
    }
    if (e.altKey) {
      const step = 16;
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setLayoutOffsets((prev) => moveNodeLayoutOffset(prev, node.id, 0, -step));
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setLayoutOffsets((prev) => moveNodeLayoutOffset(prev, node.id, 0, step));
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setLayoutOffsets((prev) => moveNodeLayoutOffset(prev, node.id, -step, 0));
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        setLayoutOffsets((prev) => moveNodeLayoutOffset(prev, node.id, step, 0));
        return;
      }
    }
    const isInteractiveNode =
      ((node.kind === 'source-card' || node.kind === 'rule-fragment') && Boolean(node.cardId)) ||
      node.kind === 'group' ||
      node.kind === 'pool';
    if ((e.key === 'Enter' || e.key === ' ') && isInteractiveNode) {
      e.preventDefault();
      activateNode(node);
    }
  };

  const isOverViewport = (x: number, y: number) => {
    const viewport = viewportRef.current?.getBoundingClientRect();
    return Boolean(viewport && x >= viewport.left && x <= viewport.right && y >= viewport.top && y <= viewport.bottom);
  };

  const paletteEvents = (payload: PaletteDragPayload) => ({
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      suppressPaletteClick.current = false;
      if (readOnly || event.pointerType === 'touch' || event.button !== 0) return;
      palettePointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: PointerEvent<HTMLButtonElement>) {
      const pointer = palettePointer.current;
      if (!pointer || pointer.id !== event.pointerId) return;
      pointer.moved ||= Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) >= 6;
      if (pointer.moved) setIsDragOver(isOverViewport(event.clientX, event.clientY));
    },
    onPointerUp(event: PointerEvent<HTMLButtonElement>) {
      const pointer = palettePointer.current;
      palettePointer.current = null;
      setIsDragOver(false);
      if (!pointer?.moved || pointer.id !== event.pointerId) return;
      suppressPaletteClick.current = true;
      if (!readOnly && isOverViewport(event.clientX, event.clientY)) onAddObject?.(payload.kind, payload.existingId);
    },
    onPointerCancel() {
      palettePointer.current = null;
      setIsDragOver(false);
    },
    onClick(event: React.MouseEvent<HTMLButtonElement>) {
      if (!readOnly && (!suppressPaletteClick.current || event.detail === 0))
        onAddObject?.(payload.kind, payload.existingId);
      suppressPaletteClick.current = false;
    },
  });

  const handleMovePriority = (cardId: string, direction: 'up' | 'down') => {
    if (readOnly) return;
    const op = buildPriorityMoveOp(body.cards, cardId, direction);
    if (op) onApplyOp(op);
  };

  const columnLabels: Record<MindMapColumn, string> = {
    source: t('templates.mindMap.colSources'),
    group: t('templates.mindMap.colGroups'),
    pool: t('templates.mindMap.colPools'),
  };

  return (
    <div data-testid="template-mindmap-canvas" className="flex min-w-0 max-w-full flex-col gap-2.5">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border bg-bg px-2.5 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant={viewMode === 'graph' ? 'primary' : 'outline'}
            data-testid="mindmap-view-graph"
            onClick={() => setViewMode('graph')}
          >
            <Network className="h-3.5 w-3.5" />
            <span>{t('templates.mindMap.viewGraph')}</span>
          </Button>
          <Button
            size="sm"
            variant={viewMode === 'list' ? 'primary' : 'outline'}
            data-testid="mindmap-view-list"
            onClick={() => setViewMode('list')}
          >
            <List className="h-3.5 w-3.5" />
            <span>{t('templates.mindMap.viewList')}</span>
          </Button>

          {!readOnly ? (
            <Button
              size="sm"
              variant={paletteOpen ? 'primary' : 'outline'}
              aria-expanded={paletteOpen}
              data-testid="mindmap-palette-toggle"
              onClick={() => setPaletteOpen((prev) => !prev)}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t('workbench.add')}</span>
            </Button>
          ) : null}

          {graph.danglingCount > 0 ? (
            <Badge variant="danger" data-testid="mindmap-diag-dangling" className="gap-1 px-2 py-0.5 text-[11px]">
              <AlertTriangle className="h-3 w-3" />
              <span>{t('templates.mindMap.diagDangling').replace('{count}', String(graph.danglingCount))}</span>
            </Badge>
          ) : null}
          {graph.cycleCount > 0 ? (
            <Badge variant="warning" data-testid="mindmap-diag-cycle" className="gap-1 px-2 py-0.5 text-[11px]">
              <AlertTriangle className="h-3 w-3" />
              <span>{t('templates.mindMap.diagCycle').replace('{count}', String(graph.cycleCount))}</span>
            </Badge>
          ) : null}
        </div>

        {viewMode === 'graph' ? (
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="outline"
              aria-label={t('templates.mindMap.zoomOut')}
              data-testid="mindmap-zoom-out"
              onClick={() => setZoom((z) => clampMindMapZoom(z - 0.15))}
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </Button>
            <span className="w-11 text-center font-mono text-[11px] text-text-muted">{Math.round(zoom * 100)}%</span>
            <Button
              size="sm"
              variant="outline"
              aria-label={t('templates.mindMap.zoomIn')}
              data-testid="mindmap-zoom-in"
              onClick={() => setZoom((z) => clampMindMapZoom(z + 0.15))}
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm"
              variant="outline"
              aria-label={t('templates.mindMap.fit')}
              data-testid="mindmap-fit"
              onClick={handleFit}
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </Button>
            {hasCustomLayout ? (
              <Button
                size="sm"
                variant="outline"
                aria-label={t('templates.mindMap.resetLayout')}
                data-testid="mindmap-reset-layout"
                onClick={() => setLayoutOffsets({})}
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {!readOnly && paletteOpen ? (
        <div
          data-testid="mindmap-palette"
          className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-surface px-3 py-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                data-testid="mindmap-palette-add-source"
                className="cursor-grab select-none"
                {...paletteEvents({ kind: 'source' })}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t('workbench.source')}</span>
              </Button>
              <Button
                size="sm"
                variant="outline"
                data-testid="mindmap-palette-add-group"
                className="cursor-grab select-none"
                {...paletteEvents({ kind: 'group' })}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t('workbench.group')}</span>
              </Button>
              <Button
                size="sm"
                variant="outline"
                data-testid="mindmap-palette-add-pool"
                className="cursor-grab select-none"
                {...paletteEvents({ kind: 'pool' })}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t('workbench.pool')}</span>
              </Button>
            </div>
            <span data-testid="mindmap-palette-drop-hint" className="text-[11px] text-text-muted">
              {t('workbench.dropHint')}
            </span>
          </div>

          {eligibleLibraryCards.length > 0 ? (
            <div
              data-testid="mindmap-palette-library-cards"
              className="flex max-h-28 flex-wrap items-center gap-1.5 overflow-auto border-t border-border pt-2"
            >
              {eligibleLibraryCards.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  data-testid={`mindmap-palette-card-${card.id}`}
                  {...paletteEvents({ kind: 'group', existingId: card.id })}
                  className="inline-flex cursor-grab items-center gap-1 rounded-[var(--radius-sm)] border border-border bg-bg px-2 py-1 text-[11px] font-medium text-text transition-colors hover:border-primary/60 hover:bg-surface-muted active:cursor-grabbing"
                >
                  <span>{card.name}</span>
                  <span className="font-mono text-[10px] text-text-muted">{card.group.type}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <p className="text-[11px] text-text-muted">{t('templates.mindMap.layoutHint')}</p>

      {viewMode === 'graph' ? (
        <div
          ref={viewportRef}
          data-testid="mindmap-viewport"
          onPointerDown={handleViewportPointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`relative h-[520px] min-h-[460px] w-full max-w-full touch-none overflow-hidden rounded-[var(--radius-md)] border bg-bg select-none sm:h-[600px] lg:h-[68vh] lg:max-h-[780px] ${
            isDragOver ? 'border-primary ring-2 ring-primary/30' : 'border-border'
          }`}
        >
          <div
            style={{
              width: layout.width,
              height: layout.height,
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: '0 0',
            }}
            className="relative"
          >
            {/* Column Headers */}
            {(['source', 'group', 'pool'] as const).map((col) => (
              <div
                key={col}
                style={{ left: layout.columnX[col], top: MIND_MAP_LAYOUT.padding, width: MIND_MAP_LAYOUT.nodeWidth }}
                className="pointer-events-none absolute text-xs font-semibold text-text-muted"
              >
                {columnLabels[col]}
              </div>
            ))}

            {/* SVG Edges */}
            <svg
              width={layout.width}
              height={layout.height}
              className="pointer-events-none absolute inset-0"
              aria-hidden="true"
            >
              {layout.edges.map((edge) => {
                const isSelected = selectedNodeId && (edge.from === selectedNodeId || edge.to === selectedNodeId);
                const stroke = edge.isDangling
                  ? 'var(--danger)'
                  : edge.isCycle
                    ? 'var(--warning)'
                    : isSelected
                      ? 'var(--primary)'
                      : 'var(--border)';
                return (
                  <path
                    key={edge.id}
                    d={edgePath(edge)}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={isSelected || edge.isDangling || edge.isCycle ? 2.2 : 1.5}
                    strokeDasharray={edge.isDangling ? '5 4' : undefined}
                    opacity={selectedNodeId && !isSelected && !edge.isDangling && !edge.isCycle ? 0.35 : 0.9}
                  />
                );
              })}
            </svg>

            {/* HTML Nodes */}
            {layout.nodes.map((node) => {
              const isSourceCard = node.kind === 'source-card' || node.kind === 'rule-fragment';
              const isDangling = node.diagnostics.includes('dangling');
              const isCycle = node.diagnostics.includes('cycle');
              const isSelected = selectedNodeId === node.id;

              return (
                <div
                  key={node.id}
                  data-mindmap-node="true"
                  data-testid={`mindmap-node-${node.id}`}
                  tabIndex={0}
                  role="button"
                  aria-label={node.label}
                  onPointerDown={(e) => handleNodePointerDown(e, node.id)}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onKeyDown={(e) => handleNodeKeyDown(e, node)}
                  onClick={() => {
                    if (suppressClickRef.current) {
                      suppressClickRef.current = false;
                      return;
                    }
                    activateNode(node);
                  }}
                  style={{
                    left: node.x,
                    top: node.y,
                    width: node.width,
                    height: node.height,
                  }}
                  className={`absolute flex cursor-grab flex-col justify-between rounded-[var(--radius-md)] border bg-surface px-2.5 py-1.5 text-left shadow-xs transition-colors focus-visible:outline-2 focus-visible:outline-primary active:cursor-grabbing ${
                    isDangling
                      ? 'border-danger bg-danger/5'
                      : isCycle
                        ? 'border-warning bg-warning/5'
                        : isSelected
                          ? 'border-primary ring-2 ring-primary/30'
                          : 'border-border hover:border-primary/60'
                  } ${!node.enabled && node.kind !== 'dangling' ? 'opacity-60' : ''}`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-1">
                      {node.priorityIndex !== undefined ? (
                        <span className="shrink-0 font-mono text-[10px] font-semibold text-text-muted">
                          #{node.priorityIndex}
                        </span>
                      ) : null}
                      <span className="truncate text-xs font-semibold text-text">{node.label}</span>
                    </div>

                    {isSourceCard && node.cardId ? (
                      <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                        {!readOnly ? (
                          <>
                            <button
                              type="button"
                              aria-label={`${t('templates.mindMap.moveUp')} ${node.label}`}
                              data-testid={`mindmap-priority-up-${node.cardId}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMovePriority(node.cardId!, 'up');
                              }}
                              className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-text-muted hover:bg-surface-muted hover:text-text"
                            >
                              <ArrowUp className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              aria-label={`${t('templates.mindMap.moveDown')} ${node.label}`}
                              data-testid={`mindmap-priority-down-${node.cardId}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMovePriority(node.cardId!, 'down');
                              }}
                              className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-text-muted hover:bg-surface-muted hover:text-text"
                            >
                              <ArrowDown className="h-3 w-3" />
                            </button>
                          </>
                        ) : null}
                        <Switch
                          checked={node.enabled}
                          disabled={readOnly}
                          aria-label={`${node.label} ${t('common.enabled')}`}
                          data-testid={`mindmap-toggle-${node.cardId}`}
                          onCheckedChange={(checked) =>
                            onApplyOp({ op: 'setCardEnabled', cardId: node.cardId!, enabled: checked })
                          }
                        />
                      </div>
                    ) : null}
                  </div>

                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate font-mono text-[10px] text-text-muted">
                      {node.subtitle ?? (node.kind === 'rule-fragment' ? t('templates.mindMap.ruleFragmentBadge') : '')}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      {isDangling ? (
                        <Badge variant="danger" className="px-1 py-0 text-[9px]">
                          {t('templates.mindMap.danglingBadge')}
                        </Badge>
                      ) : null}
                      {isCycle ? (
                        <Badge variant="warning" className="px-1 py-0 text-[9px]">
                          {t('templates.mindMap.cycleBadge')}
                        </Badge>
                      ) : null}
                      {node.hasBinaryMatcher ? (
                        <Badge variant="warning" className="px-1 py-0 text-[9px]">
                          {t('templates.mindMap.binaryBadge')}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        /* Accessible Keyboard & Mobile List Equivalent */
        <div data-testid="mindmap-list-view" className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {(['source', 'group', 'pool'] as const).map((col) => {
            const colNodes = graph.nodes.filter((n) => n.column === col);
            return (
              <div key={col} className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-bg p-3">
                <h3 className="text-xs font-semibold text-text-muted">{columnLabels[col]}</h3>
                {colNodes.map((node) => {
                  const isSourceCard = node.kind === 'source-card' || node.kind === 'rule-fragment';
                  return (
                    <div
                      key={node.id}
                      data-testid={`mindmap-list-node-${node.id}`}
                      className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border border-border bg-surface p-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate font-semibold text-text">
                          {node.priorityIndex !== undefined ? `#${node.priorityIndex} ` : ''}
                          {node.label}
                        </span>
                        {isSourceCard && node.cardId ? (
                          <Switch
                            checked={node.enabled}
                            disabled={readOnly}
                            aria-label={`${node.label} ${t('common.enabled')}`}
                            onCheckedChange={(checked) =>
                              onApplyOp({ op: 'setCardEnabled', cardId: node.cardId!, enabled: checked })
                            }
                          />
                        ) : null}
                      </div>
                      {node.subtitle ? (
                        <span className="truncate font-mono text-[10px] text-text-muted">{node.subtitle}</span>
                      ) : null}
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <div className="flex flex-wrap gap-1">
                          {node.diagnostics.includes('dangling') ? (
                            <Badge variant="danger" className="px-1.5 py-0 text-[10px]">
                              {t('templates.mindMap.danglingBadge')}
                            </Badge>
                          ) : null}
                          {node.diagnostics.includes('cycle') ? (
                            <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                              {t('templates.mindMap.cycleBadge')}
                            </Badge>
                          ) : null}
                        </div>
                        {isSourceCard && node.cardId ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setDrawerCardId(node.cardId!)}
                            className="h-6 px-2 text-[11px]"
                          >
                            {t('templates.mindMap.editSources')}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}

      <MindMapSourceDrawer
        open={drawerCardId !== null}
        cardRef={drawerCardRef}
        cardDef={drawerCardDef}
        allCards={body.cards}
        readOnly={readOnly}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDrawerCardId(null);
        }}
        onApplyOp={onApplyOp}
      />
    </div>
  );
}
