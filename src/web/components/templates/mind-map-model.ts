import { buildTemplateCardMap, type CardLookup } from '../../../domain/templates/model';
import { getNormalizedBodyPools } from '../../../domain/templates/pools';
import type { AppCard, Matcher, PolicyRef } from '../../../shared/schemas/card';
import type { TemplateBody, TemplateCardRef, TemplateOverlayOp } from '../../../shared/schemas/template';
import { isBinaryRemoteMatcher, maskSourceUrl } from './matcher-source-helpers';
import { buildMoveCardOp } from './template-editor-helpers';

export type MindMapColumn = 'source' | 'group' | 'pool';

export type MindMapNodeKind =
  'source-card' | 'rule-fragment' | 'module' | 'group' | 'final' | 'builtin' | 'pool' | 'region' | 'slot' | 'dangling';

export type MindMapDiagnosticKind = 'dangling' | 'cycle';

export type MindMapNode = {
  id: string;
  entityId: string;
  column: MindMapColumn;
  kind: MindMapNodeKind;
  label: string;
  subtitle?: string;
  enabled: boolean;
  priorityIndex?: number;
  cardId?: string;
  targetCardId?: string;
  matcherCount?: number;
  hasBinaryMatcher?: boolean;
  diagnostics: MindMapDiagnosticKind[];
};

export type MindMapEdgeKind = 'rule-to-group' | 'policy-ref' | 'final-ref' | 'pool-member' | 'pool-slot' | 'dangling';

export type MindMapEdge = {
  id: string;
  from: string;
  to: string;
  kind: MindMapEdgeKind;
  isCycle?: boolean;
  isDangling?: boolean;
};

export type MindMapGraph = {
  nodes: MindMapNode[];
  edges: MindMapEdge[];
  danglingCount: number;
  cycleCount: number;
  cycles: string[][];
};

export type MindMapLayoutOffset = { dx: number; dy: number };
export type MindMapLayoutOffsets = Readonly<Record<string, MindMapLayoutOffset>>;

export type PositionedMindMapNode = MindMapNode & {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type PositionedMindMapEdge = MindMapEdge & {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  sameColumn: boolean;
};

export type MindMapLayoutResult = {
  nodes: PositionedMindMapNode[];
  edges: PositionedMindMapEdge[];
  width: number;
  height: number;
  columnX: Record<MindMapColumn, number>;
};

export const MIND_MAP_LAYOUT = {
  padding: 24,
  headerHeight: 32,
  nodeWidth: 224,
  nodeHeight: 68,
  rowGap: 14,
  columnGap: 76,
  minZoom: 0.45,
  maxZoom: 1.8,
} as const;

function summarizeMatchersMasked(matchers: readonly Matcher[]): string | undefined {
  if (matchers.length === 0) return undefined;
  const first = matchers[0];
  let head = '';
  switch (first.kind) {
    case 'geosite':
      head = `geosite:${first.name}`;
      break;
    case 'geoip':
      head = `geoip:${first.name}`;
      break;
    case 'remote':
      head = maskSourceUrl(first.url);
      break;
    case 'catalog':
      head = `catalog:${first.entryId}`;
      break;
    case 'ruleset':
      head = `ruleset:${first.ruleSetId}`;
      break;
    case 'inline':
      head = 'inline';
      break;
  }
  return matchers.length > 1 ? `${head} (+${matchers.length - 1})` : head;
}

function addDiagnostic(node: MindMapNode | undefined, kind: MindMapDiagnosticKind): void {
  if (!node) return;
  if (!node.diagnostics.includes(kind)) {
    node.diagnostics.push(kind);
  }
}

/**
 * Builds the 3-column mind-map graph (`Rules/Modules -> Policy Groups -> Pools/Slots`)
 * strictly from real IDs and `PolicyRef` targets — never by display name.
 */
export function buildMindMapGraph(body: TemplateBody, cardLookup: CardLookup): MindMapGraph {
  const fullCardMap = buildTemplateCardMap(body, cardLookup);
  const pools = getNormalizedBodyPools(body);
  const poolIdSet = new Set(pools.map((p) => p.id));
  const legacyRegions = (body.regionGroups ?? []).filter((rg) => !poolIdSet.has(rg.id));
  const regionIdSet = new Set(legacyRegions.map((rg) => rg.id));
  const slotIdSet = new Set(body.slots.map((s) => s.id));

  const cardRefById = new Map<string, TemplateCardRef>(body.cards.map((ref) => [ref.cardId, ref]));
  const nonFragmentCardIdSet = new Set<string>();
  for (const ref of body.cards) {
    const def = fullCardMap.get(ref.cardId);
    if (!(def?.ruleOnly && def.targetCardId)) {
      nonFragmentCardIdSet.add(ref.cardId);
    }
  }

  const nodes: MindMapNode[] = [];
  const nodeById = new Map<string, MindMapNode>();
  const edges: MindMapEdge[] = [];
  const edgeIdSet = new Set<string>();

  const pushNode = (node: MindMapNode): MindMapNode => {
    const existing = nodeById.get(node.id);
    if (existing) return existing;
    nodeById.set(node.id, node);
    nodes.push(node);
    return node;
  };

  const pushEdge = (edge: MindMapEdge): void => {
    if (edgeIdSet.has(edge.id)) return;
    edgeIdSet.add(edge.id);
    edges.push(edge);
  };

  const ensureDanglingTarget = (refKind: string, targetId: string, column: MindMapColumn): MindMapNode => {
    const id = `dangling:${refKind}:${targetId}`;
    return pushNode({
      id,
      entityId: targetId,
      column,
      kind: 'dangling',
      label: targetId,
      subtitle: refKind,
      enabled: false,
      diagnostics: ['dangling'],
    });
  };

  const resolvePolicyTarget = (ref: PolicyRef): { targetNodeId: string; isDangling: boolean } => {
    switch (ref.kind) {
      case 'card': {
        if (nonFragmentCardIdSet.has(ref.cardId)) {
          return { targetNodeId: `grp:${ref.cardId}`, isDangling: false };
        }
        const dangling = ensureDanglingTarget('card', ref.cardId, 'group');
        return { targetNodeId: dangling.id, isDangling: true };
      }
      case 'pool': {
        if (poolIdSet.has(ref.poolId)) {
          return { targetNodeId: `pool:${ref.poolId}`, isDangling: false };
        }
        const dangling = ensureDanglingTarget('pool', ref.poolId, 'pool');
        return { targetNodeId: dangling.id, isDangling: true };
      }
      case 'region': {
        if (poolIdSet.has(ref.regionGroupId)) {
          return { targetNodeId: `pool:${ref.regionGroupId}`, isDangling: false };
        }
        if (regionIdSet.has(ref.regionGroupId)) {
          return { targetNodeId: `region:${ref.regionGroupId}`, isDangling: false };
        }
        const dangling = ensureDanglingTarget('region', ref.regionGroupId, 'pool');
        return { targetNodeId: dangling.id, isDangling: true };
      }
      case 'slot': {
        if (slotIdSet.has(ref.slotId)) {
          return { targetNodeId: `slot:${ref.slotId}`, isDangling: false };
        }
        const dangling = ensureDanglingTarget('slot', ref.slotId, 'pool');
        return { targetNodeId: dangling.id, isDangling: true };
      }
      case 'builtin': {
        const id = `builtin:${ref.id}`;
        pushNode({
          id,
          entityId: ref.id,
          column: 'pool',
          kind: 'builtin',
          label: ref.id,
          enabled: true,
          diagnostics: [],
        });
        return { targetNodeId: id, isDangling: false };
      }
    }
  };

  // Column 0 & Column 1: Cards (source rules + strategy groups) and ruleOnly fragments
  body.cards.forEach((ref, index) => {
    const def: AppCard | undefined = fullCardMap.get(ref.cardId);
    const effectiveMatchers = ref.overrides?.matchers ?? def?.matchers ?? [];
    const displayName = ref.overrides?.name ?? def?.name ?? ref.cardId;
    const priorityIndex = index + 1;
    const hasBinaryMatcher = effectiveMatchers.some(isBinaryRemoteMatcher);

    if (def?.ruleOnly && def.targetCardId) {
      const fragNodeId = `frag:${ref.cardId}`;
      const fragNode = pushNode({
        id: fragNodeId,
        entityId: ref.cardId,
        column: 'source',
        kind: 'rule-fragment',
        label: displayName,
        subtitle: summarizeMatchersMasked(effectiveMatchers),
        enabled: ref.enabled,
        priorityIndex,
        cardId: ref.cardId,
        targetCardId: def.targetCardId,
        matcherCount: effectiveMatchers.length,
        hasBinaryMatcher,
        diagnostics: [],
      });
      if (nonFragmentCardIdSet.has(def.targetCardId)) {
        pushEdge({
          id: `${fragNodeId}->grp:${def.targetCardId}:ruleOnly`,
          from: fragNodeId,
          to: `grp:${def.targetCardId}`,
          kind: 'rule-to-group',
        });
      } else {
        const dangling = ensureDanglingTarget('card', def.targetCardId, 'group');
        addDiagnostic(fragNode, 'dangling');
        pushEdge({
          id: `${fragNodeId}->${dangling.id}:dangling`,
          from: fragNodeId,
          to: dangling.id,
          kind: 'dangling',
          isDangling: true,
        });
      }
      return;
    }

    const srcNodeId = `src:${ref.cardId}`;
    const grpNodeId = `grp:${ref.cardId}`;
    pushNode({
      id: srcNodeId,
      entityId: ref.cardId,
      column: 'source',
      kind: 'source-card',
      label: displayName,
      subtitle: summarizeMatchersMasked(effectiveMatchers),
      enabled: ref.enabled,
      priorityIndex,
      cardId: ref.cardId,
      matcherCount: effectiveMatchers.length,
      hasBinaryMatcher,
      diagnostics: [],
    });

    pushNode({
      id: grpNodeId,
      entityId: ref.cardId,
      column: 'group',
      kind: 'group',
      label: displayName,
      subtitle: ref.overrides?.group?.type ?? def?.group.type,
      enabled: ref.enabled,
      cardId: ref.cardId,
      diagnostics: [],
    });

    pushEdge({
      id: `${srcNodeId}->${grpNodeId}:rule`,
      from: srcNodeId,
      to: grpNodeId,
      kind: 'rule-to-group',
    });
  });

  // Column 0: Enhancement modules
  for (const mod of body.modules) {
    pushNode({
      id: `mod:${mod.id}`,
      entityId: mod.id,
      column: 'source',
      kind: 'module',
      label: mod.id,
      enabled: mod.enabled,
      diagnostics: [],
    });
  }

  // Column 2: Pools, legacy regionGroups, and Slots
  for (const pool of pools) {
    pushNode({
      id: `pool:${pool.id}`,
      entityId: pool.id,
      column: 'pool',
      kind: 'pool',
      label: pool.name,
      subtitle: `${pool.kind} · ${pool.type}`,
      enabled: true,
      diagnostics: [],
    });
  }

  for (const rg of legacyRegions) {
    pushNode({
      id: `region:${rg.id}`,
      entityId: rg.id,
      column: 'pool',
      kind: 'region',
      label: rg.name,
      subtitle: `${rg.region} · ${rg.type}`,
      enabled: true,
      diagnostics: [],
    });
  }

  for (const slot of body.slots) {
    pushNode({
      id: `slot:${slot.id}`,
      entityId: slot.id,
      column: 'pool',
      kind: 'slot',
      label: slot.name,
      subtitle: slot.id,
      enabled: true,
      diagnostics: [],
    });
  }

  // Group -> candidate PolicyRef edges
  for (const ref of body.cards) {
    if (!nonFragmentCardIdSet.has(ref.cardId)) continue;
    const def = fullCardMap.get(ref.cardId);
    const grpNodeId = `grp:${ref.cardId}`;
    const grpNode = nodeById.get(grpNodeId);
    const candidates = ref.overrides?.group?.candidates ?? def?.group.candidates ?? [];
    candidates.forEach((candidate, idx) => {
      const { targetNodeId, isDangling } = resolvePolicyTarget(candidate);
      if (isDangling) {
        addDiagnostic(grpNode, 'dangling');
      }
      pushEdge({
        id: `${grpNodeId}->${targetNodeId}:cand:${idx}`,
        from: grpNodeId,
        to: targetNodeId,
        kind: isDangling ? 'dangling' : 'policy-ref',
        isDangling,
      });
    });
  }

  // FINAL -> PolicyRef edge
  const finalNode = pushNode({
    id: 'final:root',
    entityId: 'final',
    column: 'group',
    kind: 'final',
    label: 'FINAL',
    enabled: true,
    diagnostics: [],
  });
  if (body.final) {
    const { targetNodeId, isDangling } = resolvePolicyTarget(body.final);
    if (isDangling) {
      addDiagnostic(finalNode, 'dangling');
    }
    pushEdge({
      id: `final:root->${targetNodeId}:final`,
      from: 'final:root',
      to: targetNodeId,
      kind: isDangling ? 'dangling' : 'final-ref',
      isDangling,
    });
  }

  // Pool -> members & slot sources
  for (const pool of pools) {
    const poolNodeId = `pool:${pool.id}`;
    const poolNode = nodeById.get(poolNodeId);
    if (pool.kind === 'stability' && pool.members) {
      for (const memberId of pool.members) {
        if (poolIdSet.has(memberId)) {
          pushEdge({
            id: `${poolNodeId}->pool:${memberId}:member`,
            from: poolNodeId,
            to: `pool:${memberId}`,
            kind: 'pool-member',
          });
        } else {
          const dangling = ensureDanglingTarget('pool', memberId, 'pool');
          addDiagnostic(poolNode, 'dangling');
          pushEdge({
            id: `${poolNodeId}->${dangling.id}:dangling`,
            from: poolNodeId,
            to: dangling.id,
            kind: 'dangling',
            isDangling: true,
          });
        }
      }
    }
    if (Array.isArray(pool.sources)) {
      for (const slotId of pool.sources) {
        if (slotIdSet.has(slotId)) {
          pushEdge({
            id: `${poolNodeId}->slot:${slotId}:source`,
            from: poolNodeId,
            to: `slot:${slotId}`,
            kind: 'pool-slot',
          });
        } else {
          const dangling = ensureDanglingTarget('slot', slotId, 'pool');
          addDiagnostic(poolNode, 'dangling');
          pushEdge({
            id: `${poolNodeId}->${dangling.id}:dangling`,
            from: poolNodeId,
            to: dangling.id,
            kind: 'dangling',
            isDangling: true,
          });
        }
      }
    } else if (pool.sources === 'all') {
      for (const slot of body.slots) {
        pushEdge({
          id: `${poolNodeId}->slot:${slot.id}:source`,
          from: poolNodeId,
          to: `slot:${slot.id}`,
          kind: 'pool-slot',
        });
      }
    }
  }

  // Legacy regionGroups -> slotId
  for (const rg of legacyRegions) {
    if (!rg.slotId) continue;
    const rgNodeId = `region:${rg.id}`;
    const rgNode = nodeById.get(rgNodeId);
    if (slotIdSet.has(rg.slotId)) {
      pushEdge({
        id: `${rgNodeId}->slot:${rg.slotId}:source`,
        from: rgNodeId,
        to: `slot:${rg.slotId}`,
        kind: 'pool-slot',
      });
    } else {
      const dangling = ensureDanglingTarget('slot', rg.slotId, 'pool');
      addDiagnostic(rgNode, 'dangling');
      pushEdge({
        id: `${rgNodeId}->${dangling.id}:dangling`,
        from: rgNodeId,
        to: dangling.id,
        kind: 'dangling',
        isDangling: true,
      });
    }
  }

  // Unused cardRefById warning guard (keeps ref lookup explicit if extended)
  void cardRefById;

  // Local cycle detection (DFS on same-tier or cross-node edges)
  const adj = new Map<string, MindMapEdge[]>();
  for (const edge of edges) {
    if (edge.isDangling) continue;
    const list = adj.get(edge.from) ?? [];
    list.push(edge);
    adj.set(edge.from, list);
  }

  const state = new Map<string, 'visiting' | 'visited'>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  const dfs = (nodeId: string) => {
    state.set(nodeId, 'visiting');
    stack.push(nodeId);
    for (const edge of adj.get(nodeId) ?? []) {
      const targetState = state.get(edge.to);
      if (targetState === 'visiting') {
        edge.isCycle = true;
        const startIdx = stack.indexOf(edge.to);
        const cycleSlice = startIdx >= 0 ? [...stack.slice(startIdx), edge.to] : [nodeId, edge.to];
        cycles.push(cycleSlice);
        for (const memberId of cycleSlice) {
          addDiagnostic(nodeById.get(memberId), 'cycle');
        }
      } else if (!targetState) {
        dfs(edge.to);
      }
    }
    stack.pop();
    state.set(nodeId, 'visited');
  };

  for (const node of nodes) {
    if (!state.has(node.id)) {
      dfs(node.id);
    }
  }

  const danglingCount = edges.filter((e) => e.isDangling).length;

  return {
    nodes,
    edges,
    danglingCount,
    cycleCount: cycles.length,
    cycles,
  };
}

/**
 * Pure deterministic 3-column layout with optional local visual drag offsets.
 * Adjusting `layoutOffsets` never mutates template compile order.
 */
export function layoutMindMap(graph: MindMapGraph, layoutOffsets: MindMapLayoutOffsets = {}): MindMapLayoutResult {
  const { padding, headerHeight, nodeWidth, nodeHeight, rowGap, columnGap } = MIND_MAP_LAYOUT;
  const columnX: Record<MindMapColumn, number> = {
    source: padding,
    group: padding + nodeWidth + columnGap,
    pool: padding + (nodeWidth + columnGap) * 2,
  };

  const columns: Record<MindMapColumn, MindMapNode[]> = {
    source: [],
    group: [],
    pool: [],
  };
  for (const node of graph.nodes) {
    columns[node.column].push(node);
  }

  const positionedNodes: PositionedMindMapNode[] = [];
  const posById = new Map<string, PositionedMindMapNode>();

  let maxY = padding + headerHeight + 120;
  let maxX = columnX.pool + nodeWidth + padding;

  (['source', 'group', 'pool'] as const).forEach((col) => {
    columns[col].forEach((node, rowIdx) => {
      const offset = layoutOffsets[node.id];
      const x = columnX[col] + (offset?.dx ?? 0);
      const y = padding + headerHeight + rowIdx * (nodeHeight + rowGap) + (offset?.dy ?? 0);
      const positioned: PositionedMindMapNode = {
        ...node,
        x,
        y,
        width: nodeWidth,
        height: nodeHeight,
      };
      positionedNodes.push(positioned);
      posById.set(node.id, positioned);
      if (y + nodeHeight + padding > maxY) maxY = y + nodeHeight + padding;
      if (x + nodeWidth + padding > maxX) maxX = x + nodeWidth + padding;
    });
  });

  const positionedEdges: PositionedMindMapEdge[] = [];
  for (const edge of graph.edges) {
    const from = posById.get(edge.from);
    const to = posById.get(edge.to);
    if (!from || !to) continue;
    const sameColumn = from.column === to.column;
    positionedEdges.push({
      ...edge,
      sameColumn,
      x1: sameColumn ? from.x + from.width : from.x + from.width,
      y1: from.y + from.height / 2,
      x2: sameColumn ? to.x + to.width : to.x,
      y2: to.y + to.height / 2,
    });
  }

  return {
    nodes: positionedNodes,
    edges: positionedEdges,
    width: Math.max(maxX, columnX.pool + nodeWidth + padding),
    height: maxY,
    columnX,
  };
}

export function moveNodeLayoutOffset(
  offsets: MindMapLayoutOffsets,
  nodeId: string,
  dx: number,
  dy: number,
): Record<string, MindMapLayoutOffset> {
  const prev = offsets[nodeId] ?? { dx: 0, dy: 0 };
  return {
    ...offsets,
    [nodeId]: { dx: prev.dx + dx, dy: prev.dy + dy },
  };
}

export function clampMindMapZoom(zoom: number): number {
  return Math.min(MIND_MAP_LAYOUT.maxZoom, Math.max(MIND_MAP_LAYOUT.minZoom, Number(zoom.toFixed(2))));
}

export function computeFitTransform(
  graphWidth: number,
  graphHeight: number,
  viewportWidth: number,
  viewportHeight: number,
): { zoom: number; panX: number; panY: number } {
  if (graphWidth <= 0 || graphHeight <= 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return { zoom: 1, panX: 0, panY: 0 };
  }
  const scale = clampMindMapZoom(Math.min(viewportWidth / graphWidth, viewportHeight / graphHeight) * 0.94);
  const panX = Math.max(0, Math.round((viewportWidth - graphWidth * scale) / 2));
  const panY = Math.max(0, Math.round((viewportHeight - graphHeight * scale) / 2));
  return { zoom: scale, panX, panY };
}

/**
 * Builds an anchor-based `moveCard` overlay op when the user explicitly clicks
 * priority Up/Down buttons (distinct from visual layout drag).
 */
export function buildPriorityMoveOp(
  cards: readonly TemplateCardRef[],
  cardId: string,
  direction: 'up' | 'down',
): TemplateOverlayOp | null {
  const index = cards.findIndex((c) => c.cardId === cardId);
  if (index === -1) return null;
  const targetIndex = direction === 'up' ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= cards.length) return null;
  const targetCard = cards[targetIndex];
  if (!targetCard) return null;
  return buildMoveCardOp(cards, cardId, targetCard.cardId)?.op ?? null;
}
