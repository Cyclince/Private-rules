import type { PolicyRef } from '../../../../shared/schemas/card';
import type {
  ProIssue,
  ProRuleEntry,
  ProStructure,
  ProStructureGroup,
  ProStructureRuleProvider,
} from './pro-editor-model';

/**
 * B4-W9b: pure data model behind the professional editor's structure diagram (design §5.1).
 *
 * Input is the structure payload already produced by W9a's single YAML parse — this module
 * never reads or parses YAML again. It builds the four-layer graph
 *   分流规则 → 策略组 → 节点池 / 嵌套策略组 → 节点
 * (rule sets / single rules, aggregated by target policy group), runs the graph-level
 * checks the linters cannot see offline, and computes a deterministic layered layout.
 *
 * Everything here is a pure function so it is unit-tested directly and can live inside the
 * lazily loaded diagram chunk (no React, no DOM, no i18n).
 */

export type StructureLayer = 0 | 1 | 2 | 3;
export type StructureKind = 'rule' | 'group' | 'pool' | 'slot' | 'builtin' | 'static';
export type StructureMarkerKind = 'empty' | 'test-builtin' | 'unreachable' | 'cycle' | 'shadowed' | 'missing';
export type StructureSeverity = 'error' | 'warning' | 'info';

export type StructureMarker = {
  kind: StructureMarkerKind;
  severity: StructureSeverity;
  /** Concrete lint message when available; structural markers leave it empty and use i18n copy. */
  message?: string;
  line: number | null;
};

export type StructureNode = {
  id: string;
  kind: StructureKind;
  layer: StructureLayer;
  /** Display name (rule-set name, group name, pool name, provider name, builtin id). */
  name: string;
  /** Short technical tag (`select`, `url-test`, `behavior:domain`, `DOMAIN-SUFFIX`). */
  tag: string;
  /** 1-based line to open in the editor, or `null` when the node has no anchor. */
  line: number | null;
  /** Rule lines aggregated into this node (rule nodes only; downstream nodes keep 0). */
  ruleCount: number;
  /** Rule entries that reach this node through the graph (sankey ribbon scale). */
  flow: number;
  /** `true` for groups that are only reachable through another group (layer 3). */
  nested: boolean;
  reachable: boolean;
  parentIds: string[];
  childIds: string[];
  markers: StructureMarker[];
  /** Raw rule line for rule nodes (readable list view). */
  raw?: string;
};

export type StructureEdgeKind = 'rule' | 'candidate' | 'source';

export type StructureEdge = {
  id: string;
  from: string;
  to: string;
  kind: StructureEdgeKind;
  /** Rule count carried by this edge; ribbon width in the flow view. */
  weight: number;
};

export type StructureGraph = {
  nodes: StructureNode[];
  edges: StructureEdge[];
  byId: Map<string, StructureNode>;
  /** Base order per layer, before the crossing-reduction passes. */
  layers: StructureNode[][];
  stats: { rules: number; groups: number; pools: number; slots: number; markers: number };
};

export const BUILTIN_POLICY_IDS = ['DIRECT', 'REJECT', 'REJECT-DROP'] as const;
const TEST_GROUP_TYPES = new Set(['url-test', 'fallback', 'load-balance']);
const BUILTIN_SET = new Set<string>(BUILTIN_POLICY_IDS);
const EMPTY_LAYERS: StructureNode[][] = [[], [], [], []];

/** Maps the existing lint codes that have a place on the graph (design §5.1 / §10.7). */
const ISSUE_MARKER_KIND: Readonly<Record<string, StructureMarkerKind>> = {
  'empty-group': 'empty',
  'group-cycle': 'cycle',
  'rule-shadowing': 'shadowed',
  'missing-group-ref': 'missing',
};

export function isBuiltinPolicy(name: string): boolean {
  return BUILTIN_SET.has(name);
}

function emptyGraph(): StructureGraph {
  return {
    nodes: [],
    edges: [],
    byId: new Map(),
    layers: EMPTY_LAYERS,
    stats: { rules: 0, groups: 0, pools: 0, slots: 0, markers: 0 },
  };
}

export function buildStructureGraph(structure: ProStructure, issues: readonly ProIssue[] = []): StructureGraph {
  if (structure.rules.length === 0 && structure.groups.length === 0 && structure.pools.length === 0) {
    return emptyGraph();
  }

  const nodes: StructureNode[] = [];
  const byId = new Map<string, StructureNode>();
  const edges: StructureEdge[] = [];
  const edgeById = new Map<string, StructureEdge>();

  const emit = (node: StructureNode): StructureNode => {
    nodes.push(node);
    byId.set(node.id, node);
    return node;
  };

  const addMarker = (node: StructureNode, marker: StructureMarker): void => {
    const existing = node.markers.find((item) => item.kind === marker.kind);
    if (!existing) {
      node.markers.push(marker);
      return;
    }
    // A concrete lint message is more useful than the generic structural copy: keep one marker
    // per kind but let the lint wording replace the placeholder text.
    if (marker.message && !existing.message) {
      existing.message = marker.message;
      existing.severity = marker.severity;
      existing.line = marker.line;
    }
  };

  const addEdge = (from: string, to: string, kind: StructureEdgeKind, weight: number): void => {
    const id = `${kind}|${from}|${to}`;
    const existing = edgeById.get(id);
    if (existing) {
      existing.weight += weight;
      return;
    }
    const edge: StructureEdge = { id, from, to, kind, weight };
    edges.push(edge);
    edgeById.set(id, edge);
  };

  const ensureBuiltin = (id: string): StructureNode =>
    byId.get(`builtin:${id}`) ??
    emit({
      id: `builtin:${id}`,
      kind: 'builtin',
      layer: 3,
      name: id,
      tag: 'builtin',
      line: null,
      ruleCount: 0,
      flow: 0,
      nested: false,
      reachable: false,
      parentIds: [],
      childIds: [],
      markers: [],
    });

  const slotById = new Map(structure.slots.map((slot) => [slot.id, slot]));
  const poolById = new Map(structure.pools.map((pool) => [pool.id, pool]));
  const ruleProviderByName = new Map<string, ProStructureRuleProvider>(
    structure.ruleProviders.map((provider) => [provider.name, provider]),
  );

  const ensureSlot = (slotId: string): StructureNode => {
    const existing = byId.get(`slot:${slotId}`);
    if (existing) return existing;
    const slot = slotById.get(slotId);
    return emit({
      id: `slot:${slotId}`,
      kind: 'slot',
      layer: 3,
      name: slot?.name ?? slotId,
      tag: 'source',
      line: slot?.line ?? null,
      ruleCount: 0,
      flow: 0,
      nested: false,
      reachable: false,
      parentIds: [],
      childIds: [],
      markers: slot ? [] : [{ kind: 'missing', severity: 'warning', line: null }],
    });
  };

  const ensurePool = (poolId: string): StructureNode => {
    const existing = byId.get(`pool:${poolId}`);
    if (existing) return existing;
    const pool = poolById.get(poolId);
    return emit({
      id: `pool:${poolId}`,
      kind: 'pool',
      layer: 2,
      name: pool?.name ?? poolId,
      tag: pool?.type ?? 'pool',
      line: pool?.line ?? null,
      ruleCount: 0,
      flow: 0,
      nested: false,
      reachable: false,
      parentIds: [],
      childIds: [],
      markers: pool ? [] : [{ kind: 'missing', severity: 'warning', line: null }],
    });
  };

  // 1. Policy groups. Groups whose only job is to wrap a builtin policy (`REJECT` created by
  //    `RULE-SET,ads,REJECT`) collapse into one builtin terminal instead of a redundant hop.
  const groupByName = new Map<string, ProStructureGroup>();
  for (const group of structure.groups) {
    const existing = groupByName.get(group.name);
    if (!existing || (!existing.declared && group.declared)) groupByName.set(group.name, group);
  }

  const groupNodeId = new Map<string, string>();
  const aliasGroupIds = new Set<string>();
  for (const group of structure.groups) {
    const candidate = group.candidates[0];
    const isBuiltinAlias =
      isBuiltinPolicy(group.name) &&
      group.candidates.length === 1 &&
      candidate?.kind === 'builtin' &&
      candidate.id === group.name;
    if (isBuiltinAlias) {
      aliasGroupIds.add(group.cardId);
      groupNodeId.set(group.cardId, ensureBuiltin(group.name).id);
      continue;
    }

    const node = emit({
      id: `group:${group.cardId}`,
      kind: 'group',
      layer: 1,
      name: group.name,
      tag: group.type,
      line: group.line,
      ruleCount: 0,
      flow: 0,
      nested: false,
      reachable: false,
      parentIds: [],
      childIds: [],
      markers: [],
    });
    if (group.declared && !group.hasMembers) {
      addMarker(node, { kind: 'empty', severity: 'warning', line: group.line });
    }
    if (
      TEST_GROUP_TYPES.has(group.type) &&
      group.candidates.some(
        (candidateRef) =>
          candidateRef.kind === 'builtin' && (candidateRef.id === 'DIRECT' || candidateRef.id === 'REJECT'),
      )
    ) {
      addMarker(node, { kind: 'test-builtin', severity: 'warning', line: group.line });
    }
    groupNodeId.set(group.cardId, node.id);
  }

  // 2. Node pools and node sources (subscription providers) — layer 3 and layer 4.
  for (const pool of structure.pools) {
    emit({
      id: `pool:${pool.id}`,
      kind: 'pool',
      layer: 2,
      name: pool.name,
      tag: pool.type,
      line: pool.line,
      ruleCount: 0,
      flow: 0,
      nested: false,
      reachable: false,
      parentIds: [],
      childIds: [],
      markers: [],
    });
  }
  for (const slot of structure.slots) {
    emit({
      id: `slot:${slot.id}`,
      kind: 'slot',
      layer: 3,
      name: slot.name,
      tag: 'source',
      line: slot.line,
      ruleCount: 0,
      flow: 0,
      nested: false,
      reachable: false,
      parentIds: [],
      childIds: [],
      markers: [],
    });
  }
  if (structure.staticProxyCount > 0) {
    emit({
      id: 'static:nodes',
      kind: 'static',
      layer: 3,
      name: 'proxies',
      tag: String(structure.staticProxyCount),
      line: null,
      ruleCount: 0,
      flow: 0,
      nested: false,
      reachable: false,
      parentIds: [],
      childIds: [],
      markers: [],
    });
  }

  const ensurePlaceholderGroup = (name: string, line: number | null): StructureNode => {
    const id = `group:missing:${name}`;
    const existing = byId.get(id);
    if (existing) return existing;
    const node = emit({
      id,
      kind: 'group',
      layer: 1,
      name,
      tag: 'select',
      line,
      ruleCount: 0,
      flow: 0,
      nested: false,
      reachable: false,
      parentIds: [],
      childIds: [],
      markers: [{ kind: 'missing', severity: 'warning', line }],
    });
    return node;
  };

  const resolveCandidate = (ref: PolicyRef): string | null => {
    switch (ref.kind) {
      case 'builtin':
        return ensureBuiltin(ref.id).id;
      case 'card': {
        const id = groupNodeId.get(ref.cardId);
        if (id) return id;
        const group = structure.groups.find((item) => item.cardId === ref.cardId);
        return ensurePlaceholderGroup(group?.name ?? ref.cardId, group?.line ?? null).id;
      }
      case 'region':
        return ensurePool(ref.regionGroupId).id;
      case 'pool':
        return ensurePool(ref.poolId).id;
      case 'slot':
        return ensureSlot(ref.slotId).id;
      default:
        return null;
    }
  };

  // 3. Group → candidate edges, and pool → provider edges.
  for (const group of structure.groups) {
    if (aliasGroupIds.has(group.cardId)) continue;
    // A declared group without proxies / use / include-all is empty: the importer pads it with
    // a default slot, but the graph must not pretend that fallback is a real destination.
    if (group.declared && !group.hasMembers) continue;
    const from = groupNodeId.get(group.cardId);
    if (!from) continue;
    const node = byId.get(from);
    for (const candidate of group.candidates) {
      const to = resolveCandidate(candidate);
      if (!to) continue;
      addEdge(from, to, 'candidate', 1);
      if (!node) continue;
      // A candidate pointing at a non-existent group/pool/slot is anchored by ensure* above;
      // mark the referencing group so the problem is visible on the graph itself.
      if (byId.get(to)?.markers.some((marker) => marker.kind === 'missing')) {
        addMarker(node, { kind: 'missing', severity: 'warning', line: group.line });
      }
    }
  }
  for (const pool of structure.pools) {
    if (!pool.slotId) continue;
    const slotNode = ensureSlot(pool.slotId);
    addEdge(`pool:${pool.id}`, slotNode.id, 'source', 1);
  }

  // 4. Rule layer, aggregated by target policy group (design §5.1). One node per rule set,
  //    one node per rule type for inline rules, so a 500-rule config stays readable.
  type AggregatedRule = {
    targetName: string;
    key: string;
    provider?: string;
    type: string;
    value: string;
    raw: string;
    count: number;
    line: number;
  };
  const aggregated = new Map<string, AggregatedRule>();
  const aggregatedOrder: AggregatedRule[] = [];
  const ruleRefs: ProRuleEntry[] = structure.rules;
  for (const rule of ruleRefs) {
    if (!rule.type) continue;
    const key = rule.provider ? `set:${rule.provider}` : `type:${rule.type}`;
    const aggregateKey = `${rule.target}\u0000${key}`;
    const existing = aggregated.get(aggregateKey);
    if (existing) {
      existing.count += 1;
      continue;
    }
    const entry: AggregatedRule = {
      targetName: rule.target,
      key,
      ...(rule.provider ? { provider: rule.provider } : {}),
      type: rule.type,
      value: rule.value,
      raw: rule.raw,
      count: 1,
      line: rule.line,
    };
    aggregated.set(aggregateKey, entry);
    aggregatedOrder.push(entry);
  }

  const resolveRuleTarget = (targetName: string, line: number | null): string => {
    const group = groupByName.get(targetName);
    if (group) {
      const id = groupNodeId.get(group.cardId);
      if (id) return id;
    }
    if (isBuiltinPolicy(targetName)) return ensureBuiltin(targetName).id;
    return ensurePlaceholderGroup(targetName, line).id;
  };

  for (const entry of aggregatedOrder) {
    const targetId = resolveRuleTarget(entry.targetName, entry.line);
    const nodeId = `rule:${targetId}:${entry.key}`;
    if (byId.has(nodeId)) continue;
    const provider = entry.provider ? ruleProviderByName.get(entry.provider) : undefined;
    // Inline rules use the match value as the label and the rule type as the tag, so a
    // single-rule node never repeats `DOMAIN-SUFFIX` twice. MATCH / FINAL keep their own name
    // (otherwise the fallback node would read like a second copy of its target group).
    // Aggregated rules label the count instead.
    const isMatch = entry.type === 'MATCH' || entry.type === 'FINAL';
    const label = entry.provider
      ? entry.provider
      : entry.count === 1
        ? isMatch
          ? entry.type
          : entry.value || entry.raw
        : `${entry.type} ×${entry.count}`;
    const tag = entry.provider
      ? provider
        ? [provider.behavior ? `behavior:${provider.behavior}` : '', provider.format ? `format:${provider.format}` : '']
            .filter(Boolean)
            .join(' ')
        : 'rule-set'
      : entry.count === 1
        ? isMatch
          ? entry.value
          : entry.type
        : '';
    const node = emit({
      id: nodeId,
      kind: 'rule',
      layer: 0,
      name: label,
      tag,
      line: entry.line,
      ruleCount: entry.count,
      flow: entry.count,
      nested: false,
      reachable: true,
      parentIds: [],
      childIds: [],
      markers: [],
      raw: entry.raw,
    });
    if (entry.provider && !ruleProviderByName.has(entry.provider)) {
      addMarker(node, { kind: 'missing', severity: 'warning', line: entry.line });
    }
    addEdge(node.id, targetId, 'rule', entry.count);
  }

  // 5. Parent/child links once every edge exists.
  for (const edge of edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) continue;
    if (!from.childIds.includes(edge.to)) from.childIds.push(edge.to);
    if (!to.parentIds.includes(edge.from)) to.parentIds.push(edge.from);
  }

  // 6. Layer 3 is 「节点池 / 嵌套策略组」: a group only reachable through another group moves
  //    there. A group no rule points at (also not referenced by reachable groups) stays in the
  //    policy-group column and is marked unreachable.
  const ruleTargets = new Set(edges.filter((edge) => edge.kind === 'rule').map((edge) => edge.to));
  const candidateTargets = new Set(edges.filter((edge) => edge.kind === 'candidate').map((edge) => edge.to));
  for (const node of nodes) {
    if (node.kind !== 'group' || node.id.startsWith('group:missing:')) continue;
    node.nested = !ruleTargets.has(node.id) && candidateTargets.has(node.id);
    node.layer = node.nested ? 2 : 1;
  }

  const reachable = new Set<string>(ruleTargets);
  const queue = [...ruleTargets];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const node = byId.get(current);
    if (!node) continue;
    for (const edge of edges) {
      if (edge.from !== current) continue;
      if (edge.kind === 'rule') continue;
      if (reachable.has(edge.to)) continue;
      reachable.add(edge.to);
      queue.push(edge.to);
    }
  }
  for (const node of nodes) node.reachable = reachable.has(node.id) || node.kind === 'rule';
  for (const node of nodes) {
    if (node.kind !== 'group' || node.id.startsWith('group:missing:')) continue;
    if (!reachable.has(node.id)) addMarker(node, { kind: 'unreachable', severity: 'warning', line: node.line });
  }

  // 7. Sankey weights: rules carry their own count; downstream ribs share the group's inflow.
  //    Groups are seeded from their rule edges, then flow is distributed layer by layer.
  const flow = new Map<string, number>();
  for (const node of nodes) if (node.kind === 'rule') flow.set(node.id, node.ruleCount);
  for (const edge of edges) {
    if (edge.kind !== 'rule') continue;
    flow.set(edge.to, (flow.get(edge.to) ?? 0) + edge.weight);
  }
  const byLayer = nodes.slice().sort((a, b) => a.layer - b.layer);
  for (const node of byLayer) {
    const outgoing = edges.filter((edge) => edge.from === node.id && edge.kind !== 'rule');
    if (outgoing.length === 0) continue;
    const current = flow.get(node.id) ?? 0;
    const base = Math.max(1, Math.floor(current / outgoing.length));
    let remainder = current > 0 ? current - base * outgoing.length : 0;
    for (const edge of outgoing) {
      const weight = base + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder -= 1;
      edge.weight = weight;
      flow.set(edge.to, (flow.get(edge.to) ?? 0) + weight);
    }
  }
  for (const node of nodes) {
    node.flow = node.kind === 'rule' ? node.ruleCount : (flow.get(node.id) ?? 0);
  }

  // 8. Lint markers from the same source as the 「问题」 tab.
  const issueNodes = (issue: ProIssue): StructureNode[] => {
    if (issue.blockId) {
      if (issue.blockId.startsWith('group:')) {
        const cardId = issue.blockId.slice('group:'.length);
        const id = groupNodeId.get(cardId) ?? issue.blockId;
        const node = byId.get(id);
        return node ? [node] : [];
      }
      if (issue.blockId.startsWith('pool:')) {
        const node = byId.get(issue.blockId);
        return node ? [node] : [];
      }
      if (issue.blockId.startsWith('source:')) {
        const node = byId.get(`slot:${issue.blockId.slice('source:'.length)}`);
        return node ? [node] : [];
      }
      if (issue.blockId.startsWith('ruleset:')) {
        const provider = issue.blockId.slice('ruleset:'.length);
        return nodes.filter((node) => node.kind === 'rule' && node.name === provider);
      }
    }
    if (issue.line === null) return [];
    return nodes.filter((node) => node.line === issue.line);
  };

  for (const issue of issues) {
    const kind = issue.code ? ISSUE_MARKER_KIND[issue.code] : undefined;
    if (!kind) continue;
    for (const node of issueNodes(issue)) {
      addMarker(node, { kind, severity: issue.severity, message: issue.message, line: issue.line });
    }
  }

  const layers: StructureNode[][] = [[], [], [], []];
  for (const node of nodes) layers[node.layer].push(node);

  return {
    nodes,
    edges,
    byId,
    layers,
    stats: {
      rules: nodes.filter((node) => node.kind === 'rule').length,
      groups: nodes.filter((node) => node.kind === 'group').length,
      pools: nodes.filter((node) => node.kind === 'pool').length,
      slots: nodes.filter((node) => node.kind === 'slot').length,
      markers: nodes.reduce((sum, node) => sum + node.markers.length, 0),
    },
  };
}

// --- layout -----------------------------------------------------------------------------

export const STRUCTURE_LAYOUT = {
  nodeHeight: 30,
  rowGap: 8,
  columnGap: 40,
  padding: 16,
  headerHeight: 26,
  columnWidths: [150, 166, 156, 140] as const,
  layerCount: 4,
} as const;

export type PositionedNode = {
  node: StructureNode;
  x: number;
  y: number;
  width: number;
  height: number;
  collapsed: boolean;
  childCount: number;
};

export type PositionedEdge = {
  edge: StructureEdge;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** `true` when the edge points right-to-left (cycle or nested back-reference). */
  backwards: boolean;
};

export type StructureLayout = {
  nodes: PositionedNode[];
  edges: PositionedEdge[];
  width: number;
  height: number;
  /** Positioned nodes per layer, in the order chosen by the crossing-reduction passes. */
  columns: PositionedNode[][];
  hidden: ReadonlySet<string>;
};

/**
 * Nodes hidden by collapsing. A node disappears only when *every* parent is hidden or
 * collapsed, so shared pools referenced by two groups stay visible while one side is closed.
 */
export function hiddenNodeIds(graph: StructureGraph, collapsed: ReadonlySet<string>): Set<string> {
  const hidden = new Set<string>();
  if (collapsed.size === 0) return hidden;
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of graph.nodes) {
      if (hidden.has(node.id)) continue;
      // A node the user explicitly collapsed stays visible so it can be expanded again, even
      // when it sits inside a cycle (A ↔ B): collapsing A must not swallow A itself.
      if (collapsed.has(node.id)) continue;
      if (node.parentIds.length === 0) continue;
      const fullyClosed = node.parentIds.every((parentId) => hidden.has(parentId) || collapsed.has(parentId));
      if (fullyClosed) {
        hidden.add(node.id);
        changed = true;
      }
    }
  }
  return hidden;
}

function reduceCrossings(
  columns: string[][],
  byId: ReadonlyMap<string, StructureNode>,
  baseIndex: ReadonlyMap<string, number>,
): void {
  const orderIndex = new Map<string, number>();
  const rebuild = () => {
    for (const column of columns) column.forEach((id, index) => orderIndex.set(id, index));
  };
  rebuild();

  const sortByNeighbors = (column: string[], direction: 'parents' | 'children') => {
    const score = new Map<string, number>();
    for (const id of column) {
      const node = byId.get(id);
      const neighbors = direction === 'parents' ? (node?.parentIds ?? []) : (node?.childIds ?? []);
      const positions = neighbors
        .map((neighborId) => orderIndex.get(neighborId))
        .filter((value): value is number => value !== undefined);
      const own = orderIndex.get(id) ?? 0;
      score.set(id, positions.length > 0 ? positions.reduce((sum, value) => sum + value, 0) / positions.length : own);
    }
    column.sort(
      (a, b) => (score.get(a) ?? 0) - (score.get(b) ?? 0) || (baseIndex.get(a) ?? 0) - (baseIndex.get(b) ?? 0),
    );
    column.forEach((id, index) => orderIndex.set(id, index));
  };

  // Two sweeps forward (parent barycenters) and one backward: a cheap standard heuristic.
  for (let pass = 0; pass < 2; pass += 1) {
    for (let layer = 1; layer < columns.length; layer += 1) sortByNeighbors(columns[layer], 'parents');
  }
  for (let layer = columns.length - 2; layer >= 0; layer -= 1) sortByNeighbors(columns[layer], 'children');
}

export function layoutStructureGraph(
  graph: StructureGraph,
  collapsed: ReadonlySet<string> = new Set(),
): StructureLayout {
  const hidden = hiddenNodeIds(graph, collapsed);
  const baseIndex = new Map(graph.nodes.map((node, index) => [node.id, index]));

  const columnsIds: string[][] = [];
  for (let layer = 0; layer < STRUCTURE_LAYOUT.layerCount; layer += 1) {
    columnsIds.push((graph.layers[layer] ?? []).filter((node) => !hidden.has(node.id)).map((node) => node.id));
  }
  reduceCrossings(columnsIds, graph.byId, baseIndex);

  const counts = columnsIds.map((column) => column.length);
  const tallest = Math.max(0, ...counts);
  const tallestHeight =
    tallest > 0 ? tallest * STRUCTURE_LAYOUT.nodeHeight + (tallest - 1) * STRUCTURE_LAYOUT.rowGap : 0;

  const positioned = new Map<string, PositionedNode>();
  const columns: PositionedNode[][] = [];
  let x = STRUCTURE_LAYOUT.padding;
  columnsIds.forEach((column, layer) => {
    const width = STRUCTURE_LAYOUT.columnWidths[layer] ?? STRUCTURE_LAYOUT.columnWidths[1];
    const columnHeight =
      column.length > 0
        ? column.length * STRUCTURE_LAYOUT.nodeHeight + (column.length - 1) * STRUCTURE_LAYOUT.rowGap
        : 0;
    const startY =
      STRUCTURE_LAYOUT.headerHeight + STRUCTURE_LAYOUT.padding + Math.max(0, (tallestHeight - columnHeight) / 2);
    const positionedColumn: PositionedNode[] = [];
    column.forEach((id, index) => {
      const node = graph.byId.get(id);
      if (!node) return;
      const item: PositionedNode = {
        node,
        x,
        y: startY + index * (STRUCTURE_LAYOUT.nodeHeight + STRUCTURE_LAYOUT.rowGap),
        width,
        height: STRUCTURE_LAYOUT.nodeHeight,
        collapsed: collapsed.has(id),
        childCount: node.childIds.length,
      };
      positioned.set(id, item);
      positionedColumn.push(item);
    });
    columns.push(positionedColumn);
    x += width + STRUCTURE_LAYOUT.columnGap;
  });

  const width =
    STRUCTURE_LAYOUT.padding * 2 +
    STRUCTURE_LAYOUT.columnWidths.reduce((sum, value) => sum + value, 0) +
    STRUCTURE_LAYOUT.columnGap * (STRUCTURE_LAYOUT.layerCount - 1);
  const height = STRUCTURE_LAYOUT.headerHeight + STRUCTURE_LAYOUT.padding * 2 + tallestHeight;

  const positionedEdges: PositionedEdge[] = [];
  for (const edge of graph.edges) {
    const from = positioned.get(edge.from);
    const to = positioned.get(edge.to);
    if (!from || !to) continue;
    if (from.collapsed) continue;
    const backwards = to.x <= from.x;
    positionedEdges.push({
      edge,
      x1: backwards ? from.x : from.x + from.width,
      y1: from.y + from.height / 2,
      x2: backwards ? to.x + to.width : to.x,
      y2: to.y + to.height / 2,
      backwards,
    });
  }

  return {
    nodes: [...positioned.values()],
    edges: positionedEdges,
    width,
    height,
    columns,
    hidden,
  };
}

// --- text helpers -----------------------------------------------------------------------

const WIDE_CHAR = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60\uffe0-\uffe6]/;

/** Approximate rendered width of a label at `fontSize` (CJK = full width, ASCII = 0.55em). */
export function estimateTextWidth(text: string, fontSize = 12): number {
  let width = 0;
  for (const char of text) width += WIDE_CHAR.test(char) ? fontSize : fontSize * 0.55;
  return width;
}

/** Truncates a label with an ellipsis so SVG text never spills outside its node box. */
export function truncateStructureLabel(label: string, maxWidth: number, fontSize = 12): string {
  if (estimateTextWidth(label, fontSize) <= maxWidth) return label;
  const ellipsis = '…';
  let kept = '';
  for (const char of label) {
    if (estimateTextWidth(`${kept}${char}${ellipsis}`, fontSize) > maxWidth) break;
    kept += char;
  }
  return `${kept}${ellipsis}`;
}

// --- zoom -------------------------------------------------------------------------------

/**
 * B4-POLISH1: the four layers need ~764 px, which a half-width editor pane cannot show.
 * Zoom is a pure front-end concern (no dependency): the layout is unchanged, the SVG is
 * simply drawn at `layout.width * zoom`.
 */
export const STRUCTURE_ZOOM = {
  min: 0.35,
  max: 2.5,
  step: 0.15,
  /** Reserved pixels on both sides when fitting the diagram into its container. */
  fitPadding: 2,
} as const;

export function clampStructureZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  const rounded = Math.round(value * 100) / 100;
  return Math.min(STRUCTURE_ZOOM.max, Math.max(STRUCTURE_ZOOM.min, rounded));
}

/** One +/- press; `direction` 1 zooms in, -1 zooms out. */
export function stepStructureZoom(current: number, direction: 1 | -1): number {
  return clampStructureZoom(current + direction * STRUCTURE_ZOOM.step);
}

/** Zoom that makes the whole diagram width visible inside `availableWidth`. */
export function fitStructureZoom(availableWidth: number, contentWidth: number): number {
  if (!Number.isFinite(availableWidth) || !Number.isFinite(contentWidth)) return 1;
  if (availableWidth <= 0 || contentWidth <= 0) return 1;
  return clampStructureZoom((availableWidth - STRUCTURE_ZOOM.fitPadding * 2) / contentWidth);
}

export type StructureHorizontalBounds = {
  /** Left edge of the area that must stay visible (always includes the layout padding). */
  minX: number;
  /** Right edge: the rightmost node, its collapse toggle and the right padding. */
  maxX: number;
  width: number;
};

/**
 * B4-POLISH1: 「适配宽度」 must keep every column fully visible, so measure the real drawn
 * extent instead of trusting the nominal layout width alone: each node's full width, the
 * collapse toggle drawn just outside it (radius 7), and the padding on both sides.
 */
export function structureHorizontalBounds(layout: Pick<StructureLayout, 'nodes' | 'width'>): StructureHorizontalBounds {
  const padding = STRUCTURE_LAYOUT.padding;
  const toggleReach = 7;
  let rightmost = Number.NEGATIVE_INFINITY;
  for (const item of layout.nodes) {
    rightmost = Math.max(rightmost, item.x + item.width + (item.childCount > 0 ? toggleReach : 0));
  }
  if (!Number.isFinite(rightmost)) {
    return { minX: 0, maxX: layout.width, width: layout.width };
  }
  const minX = Math.max(0, Math.min(...layout.nodes.map((item) => item.x)) - padding);
  const maxX = Math.max(rightmost + padding, layout.width);
  return { minX, maxX, width: Math.max(1, maxX - minX) };
}
