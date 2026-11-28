import { describe, expect, it } from 'vitest';
import type { PolicyRef } from '../../src/shared/schemas/card';
import { analyzeProConfig } from '../../src/web/components/templates/pro/pro-editor-model';
import {
  buildStructureGraph,
  clampStructureZoom,
  estimateTextWidth,
  fitStructureZoom,
  hiddenNodeIds,
  layoutStructureGraph,
  stepStructureZoom,
  STRUCTURE_LAYOUT,
  STRUCTURE_ZOOM,
  structureHorizontalBounds,
  truncateStructureLabel,
  type StructureGraph,
  type StructureNode,
} from '../../src/web/components/templates/pro/structure-model';
import type { ProStructure, ProStructureGroup } from '../../src/web/components/templates/pro/pro-editor-model';

/**
 * B4-W9b unit tests for the structure diagram's pure model: four-layer graph building,
 * issue markers (same lint source as the 「问题」 tab + graph-level checks), the layered
 * layout with its crossing-reduction heuristic, and the 60-group / 500-rule performance
 * target from the task card (design §5.1).
 */

const SAMPLE = `mixed-port: 7890
proxies:
  - name: 日本 01
    type: ss
    server: 1.2.3.4
    port: 443
proxy-providers:
  main:
    type: http
    url: https://example.com/subscription
    interval: 3600
proxy-groups:
  - name: 香港
    type: url-test
    use:
      - main
    filter: "(?i)香港"
  - name: 🚀 节点选择
    type: select
    proxies:
      - 香港
      - DIRECT
  - name: 空池
    type: select
  - name: 没人用
    type: select
    proxies:
      - 香港
  - name: 测速混用
    type: url-test
    proxies:
      - 香港
      - DIRECT
  - name: 循环甲
    type: select
    proxies:
      - 循环乙
  - name: 循环乙
    type: select
    proxies:
      - 循环甲
  - name: 漏网之鱼
    type: select
    proxies:
      - 🚀 节点选择
      - DIRECT
rule-providers:
  ads:
    type: http
    behavior: domain
    format: mrs
    url: https://example.com/ads.mrs
rules:
  - RULE-SET,ads,REJECT
  - DOMAIN-SUFFIX,example.com,🚀 节点选择
  - DOMAIN-SUFFIX,example.com,漏网之鱼
  - MATCH,漏网之鱼
`;

function nodeByName(graph: StructureGraph, name: string): StructureNode {
  const node = graph.nodes.find((item) => item.name === name);
  expect(node, `node ${name}`).toBeDefined();
  return node!;
}

function markerKinds(node: StructureNode): string[] {
  return node.markers.map((marker) => marker.kind);
}

function expectNoOverlap(graph: ReturnType<typeof layoutStructureGraph>) {
  for (const column of graph.columns) {
    for (let i = 1; i < column.length; i += 1) {
      const previous = column[i - 1];
      const current = column[i];
      expect(current.y).toBeGreaterThanOrEqual(previous.y + previous.height);
    }
  }
}

describe('B4-W9b structure graph: four layers', () => {
  const analysis = analyzeProConfig(SAMPLE);
  const graph = buildStructureGraph(analysis.structure, analysis.issues);

  it('keeps the parsed structure on the W9a analysis (no second YAML parse)', () => {
    expect(analysis.ok).toBe(true);
    expect(analysis.structure.rules).toHaveLength(4);
    expect(analysis.structure.rules[0]).toMatchObject({
      type: 'RULE-SET',
      provider: 'ads',
      target: 'REJECT',
      line: 54,
    });
    expect(analysis.structure.ruleProviders).toContainEqual({
      name: 'ads',
      line: 48,
      behavior: 'domain',
      format: 'mrs',
      // B4-W9c: the domain test needs to know that this rule set is fetched remotely.
      remote: true,
    });
    expect(analysis.structure.slots.map((slot) => slot.name)).toEqual(['main']);
    expect(analysis.structure.pools.map((pool) => pool.name)).toEqual(['香港']);
    expect(analysis.structure.groups.find((group) => group.name === '空池')).toMatchObject({
      declared: true,
      hasMembers: false,
    });
    expect(analysis.structure.groups.find((group) => group.name === '漏网之鱼')).toMatchObject({ declared: true });
  });

  it('builds rule → group → pool → node with a builtin terminal for REJECT', () => {
    expect(graph.stats.rules).toBeGreaterThan(0);
    const ruleSet = nodeByName(graph, 'ads');
    expect(ruleSet).toMatchObject({ kind: 'rule', layer: 0, line: 54 });
    expect(ruleSet.tag).toContain('behavior:domain');

    const reject = nodeByName(graph, 'REJECT');
    expect(reject.kind).toBe('builtin');
    expect(reject.layer).toBe(3);
    expect(graph.edges).toContainEqual(
      expect.objectContaining({ from: ruleSet.id, to: reject.id, kind: 'rule', weight: 1 }),
    );
    // The synthetic `REJECT` card is collapsed into the builtin terminal, never a self-edge.
    expect(graph.edges.some((edge) => edge.from === reject.id && edge.to === reject.id)).toBe(false);

    const target = nodeByName(graph, '漏网之鱼');
    expect(target).toMatchObject({ kind: 'group', layer: 1 });
    const pool = nodeByName(graph, '香港');
    expect(pool).toMatchObject({ kind: 'pool', layer: 2 });
    const slot = nodeByName(graph, 'main');
    expect(slot).toMatchObject({ kind: 'slot', layer: 3 });
    expect(graph.edges).toContainEqual(expect.objectContaining({ from: pool.id, to: slot.id, kind: 'source' }));

    // A group only reached through another group is a “nested group” on layer 3 (column 2).
    const nested = nodeByName(graph, '🚀 节点选择');
    expect(nested).toMatchObject({ kind: 'group', nested: false, layer: 1 });
  });

  it('labels single rules by value and aggregates same-type rules per target', () => {
    const ruleNodes = graph.nodes.filter((node) => node.kind === 'rule');
    const matchers = ruleNodes.filter((node) => node.name === 'MATCH');
    expect(matchers).toHaveLength(1);
    expect(matchers[0]).toMatchObject({ name: 'MATCH', tag: '漏网之鱼', ruleCount: 1 });

    const structure: ProStructure = {
      rules: [
        { line: 10, type: 'DOMAIN-SUFFIX', value: 'a.com', target: 'A', raw: 'DOMAIN-SUFFIX,a.com,A' },
        { line: 11, type: 'DOMAIN-SUFFIX', value: 'b.com', target: 'A', raw: 'DOMAIN-SUFFIX,b.com,A' },
        { line: 12, type: 'DOMAIN-SUFFIX', value: 'c.com', target: 'A', raw: 'DOMAIN-SUFFIX,c.com,A' },
      ],
      groups: [
        {
          cardId: 'a',
          name: 'A',
          line: 2,
          type: 'select',
          hidden: false,
          declared: true,
          hasMembers: true,
          candidates: [{ kind: 'card', cardId: 'b' }],
          matchers: 3,
        },
        {
          cardId: 'b',
          name: 'B',
          line: 6,
          type: 'select',
          hidden: false,
          declared: true,
          hasMembers: true,
          candidates: [{ kind: 'slot', slotId: 's' }],
          matchers: 0,
        },
      ],
      pools: [],
      slots: [{ id: 's', name: '订阅', line: 9 }],
      ruleProviders: [],
      staticProxyCount: 0,
    };
    const custom = buildStructureGraph(structure, []);
    const aggregated = custom.nodes.find((node) => node.kind === 'rule');
    expect(aggregated).toMatchObject({ name: 'DOMAIN-SUFFIX ×3', ruleCount: 3, tag: '' });
    expect(custom.edges.find((edge) => edge.kind === 'rule' && edge.from === aggregated!.id)).toMatchObject({
      weight: 3,
      to: 'group:a',
    });
    // B is only reachable through A, so it moves to the 「节点池 / 嵌套策略组」 column.
    expect(custom.byId.get('group:b')).toMatchObject({ nested: true, layer: 2 });
  });

  it('puts an unrule-referenced group in the pinned-reachability check', () => {
    expect(nodeByName(graph, '漏网之鱼').reachable).toBe(true);
    expect(nodeByName(graph, '没人用').reachable).toBe(false);
  });
});

describe('B4-W9b structure graph: problem markers', () => {
  const analysis = analyzeProConfig(SAMPLE);
  const graph = buildStructureGraph(analysis.structure, analysis.issues);

  it('marks an empty node pool (mihomo falls back to COMPATIBLE)', () => {
    const empty = nodeByName(graph, '空池');
    expect(markerKinds(empty)).toContain('empty');
    // The importer pads empty groups with a default slot; the diagram must not draw that
    // fallback as if the user had configured it.
    expect(empty.childIds).toEqual([]);
  });

  it('treats use: [undeclared-provider] as an empty pool too', () => {
    const broken = analyzeProConfig(`proxy-groups:
  - name: 幽灵订阅
    type: select
    use:
      - ghost
rules:
  - MATCH,幽灵订阅
`);
    const brokenGraph = buildStructureGraph(broken.structure, broken.issues);
    const ghost = brokenGraph.nodes.find((node) => node.name === '幽灵订阅');
    expect(ghost?.markers.map((marker) => marker.kind)).toContain('empty');
    expect(ghost?.childIds).toEqual([]);
  });

  it('marks DIRECT / REJECT inside a test group', () => {
    expect(markerKinds(nodeByName(graph, '测速混用'))).toContain('test-builtin');
  });

  it('marks groups no rule points at (directly or through another group)', () => {
    expect(markerKinds(nodeByName(graph, '没人用'))).toContain('unreachable');
    expect(markerKinds(nodeByName(graph, '空池'))).toContain('unreachable');
    expect(markerKinds(nodeByName(graph, '漏网之鱼'))).not.toContain('unreachable');
  });

  it('reuses the existing lint checks for cycles and completely shadowed rules', () => {
    expect(analysis.issues.some((issue) => issue.code === 'group-cycle')).toBe(true);
    expect(analysis.issues.some((issue) => issue.code === 'rule-shadowing')).toBe(true);
    const cycleNode = graph.nodes.find((node) => markerKinds(node).includes('cycle'));
    expect(cycleNode).toMatchObject({ kind: 'group' });
    // Two identical DOMAIN-SUFFIX rules: the later target is completely shadowed.
    const shadowed = graph.nodes.find((node) => markerKinds(node).includes('shadowed'));
    expect(shadowed?.kind).toBe('group');
    expect(shadowed?.markers.find((marker) => marker.kind === 'shadowed')?.message).toContain('遮蔽');
  });

  it('marks a RULE-SET that references a missing rule-provider', () => {
    const broken = analyzeProConfig(`proxy-groups:
  - name: A
    type: select
    proxies:
      - DIRECT
rules:
  - RULE-SET,does-not-exist,A
  - MATCH,A
`);
    const brokenGraph = buildStructureGraph(broken.structure, broken.issues);
    const ruleSet = brokenGraph.nodes.find((node) => node.kind === 'rule' && node.name === 'does-not-exist');
    expect(ruleSet?.markers.map((marker) => marker.kind)).toContain('missing');
  });
});

describe('B4-POLISH1 structure zoom', () => {
  const contentWidth =
    STRUCTURE_LAYOUT.padding * 2 +
    STRUCTURE_LAYOUT.columnWidths.reduce((sum, value) => sum + value, 0) +
    STRUCTURE_LAYOUT.columnGap * (STRUCTURE_LAYOUT.layerCount - 1);

  it('steps by 15% and clamps to the allowed range', () => {
    expect(contentWidth).toBe(764);
    expect(stepStructureZoom(1, 1)).toBe(1.15);
    expect(stepStructureZoom(1, -1)).toBe(0.85);
    expect(clampStructureZoom(0.01)).toBe(STRUCTURE_ZOOM.min);
    expect(clampStructureZoom(9)).toBe(STRUCTURE_ZOOM.max);
    expect(clampStructureZoom(Number.NaN)).toBe(1);
  });

  it('fits the whole width inside the pane and never returns 0', () => {
    expect(fitStructureZoom(600, contentWidth)).toBe(0.78);
    expect(fitStructureZoom(2000, contentWidth)).toBe(2.5);
    expect(fitStructureZoom(0, contentWidth)).toBe(1);
    expect(fitStructureZoom(600, 0)).toBe(1);
  });

  it('measures the rightmost column, its toggle and both paddings for fit width', () => {
    const layout = {
      width: 764,
      nodes: [
        { x: 16, y: 0, width: 150, height: 30, collapsed: false, childCount: 1, node: {} },
        { x: 608, y: 0, width: 140, height: 30, collapsed: false, childCount: 1, node: {} },
      ],
    } as unknown as Parameters<typeof structureHorizontalBounds>[0];
    // 608 + 140 (full node) + 7 (collapse toggle) + 16 (right padding) = 771
    expect(structureHorizontalBounds(layout)).toEqual({ minX: 0, maxX: 771, width: 771 });
    expect(fitStructureZoom(600, structureHorizontalBounds(layout).width)).toBe(0.77);
    // No nodes: fall back to the nominal layout width.
    expect(structureHorizontalBounds({ width: 764, nodes: [] } as never)).toEqual({
      minX: 0,
      maxX: 764,
      width: 764,
    });
  });
});

describe('B4-W9b structure graph: layout', () => {
  const analysis = analyzeProConfig(SAMPLE);
  const graph = buildStructureGraph(analysis.structure, analysis.issues);

  it('places four columns left to right without overlap or missing nodes', () => {
    const layout = layoutStructureGraph(graph);
    expect(layout.nodes).toHaveLength(graph.nodes.length);
    expect(layout.columns).toHaveLength(4);
    for (let layer = 1; layer < 4; layer += 1) {
      const previous = layout.columns[layer - 1][0];
      const current = layout.columns[layer][0];
      if (!previous || !current) continue;
      expect(current.x).toBeGreaterThan(previous.x + previous.width);
    }
    expectNoOverlap(layout);
    expect(layout.height).toBeGreaterThan(STRUCTURE_LAYOUT.headerHeight);
    expect(layout.width).toBeGreaterThan(0);
  });

  it('is deterministic and leaves the graph base order untouched', () => {
    const first = layoutStructureGraph(graph);
    const second = layoutStructureGraph(graph);
    expect(second.columns.map((column) => column.map((item) => item.node.id))).toEqual(
      first.columns.map((column) => column.map((item) => item.node.id)),
    );
    expect(graph.layers[0].map((node) => node.id)).toEqual(
      graph.nodes.filter((node) => node.layer === 0).map((node) => node.id),
    );
  });

  it('hides a node only when every parent is collapsed (shared pools stay visible)', () => {
    const pool = nodeByName(graph, '香港');
    const sharedParents = graph.nodes.filter((node) => node.childIds.includes(pool.id));
    expect(sharedParents.length).toBeGreaterThan(1);
    const hidden = hiddenNodeIds(graph, new Set([sharedParents[0].id]));
    expect(hidden.has(pool.id)).toBe(false);

    // Cycles are safe: the collapsed group itself stays visible (and re-expandable), only its
    // descendants disappear.
    const cycleSource = graph.nodes.find((node) => node.name === '循环甲');
    const cycleTarget = graph.nodes.find((node) => node.name === '循环乙');
    expect(cycleSource && cycleTarget).toBeTruthy();
    const cycleHidden = hiddenNodeIds(graph, new Set([cycleSource!.id]));
    expect(cycleHidden.has(cycleSource!.id)).toBe(false);
    expect(cycleHidden.has(cycleTarget!.id)).toBe(true);

    const hiddenAll = hiddenNodeIds(graph, new Set(sharedParents.map((node) => node.id)));
    expect(hiddenAll.has(pool.id)).toBe(true);
    const collapsedLayout = layoutStructureGraph(graph, new Set(sharedParents.map((node) => node.id)));
    expect(collapsedLayout.nodes.some((item) => item.node.id === pool.id)).toBe(false);
    expectNoOverlap(collapsedLayout);
  });

  it('truncates long labels with an ellipsis instead of overflowing the node box', () => {
    const label = '这是一个特别特别长的策略组名称，用来占满整行并溢出节点框';
    expect(estimateTextWidth(label, 11)).toBeGreaterThan(120);
    const truncated = truncateStructureLabel(label, 120, 11);
    expect(truncated.endsWith('…')).toBe(true);
    expect(estimateTextWidth(truncated, 11)).toBeLessThanOrEqual(120);
    expect(truncateStructureLabel('短名', 120, 11)).toBe('短名');
  });
});

describe('B4-W9b structure graph: large configuration performance', () => {
  function syntheticStructure(): ProStructure {
    const slot: PolicyRef = { kind: 'slot', slotId: 'slot-main' };
    const groups: ProStructureGroup[] = [];
    for (let index = 0; index < 60; index += 1) {
      const empty = index % 11 === 0;
      groups.push({
        cardId: `card-${index}`,
        name: `策略组 ${index}`,
        line: 10 + index,
        type: index % 7 === 0 ? 'url-test' : 'select',
        hidden: false,
        declared: true,
        hasMembers: !empty,
        candidates: empty ? [] : [slot],
        matchers: 0,
      });
    }

    const types = ['DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'GEOSITE', 'IP-CIDR', 'DOMAIN'];
    const rules = Array.from({ length: 500 }, (_, index) => {
      const ruleSet = index % 9 === 0;
      const target = groups[index % groups.length].name;
      return {
        line: 200 + index,
        type: ruleSet ? 'RULE-SET' : types[index % types.length],
        value: ruleSet ? `set-${index % 20}` : `value-${index}.example.com`,
        target,
        ...(ruleSet ? { provider: `set-${index % 20}` } : {}),
        raw: ruleSet
          ? `RULE-SET,set-${index % 20},${target}`
          : `${types[index % types.length]},value-${index}.example.com,${target}`,
      };
    });

    return {
      rules,
      groups,
      pools: [],
      slots: [{ id: 'slot-main', name: '主力订阅', line: 2 }],
      ruleProviders: Array.from({ length: 20 }, (_, index) => ({
        name: `set-${index}`,
        line: 100 + index,
        behavior: 'domain',
        format: 'mrs',
      })),
      staticProxyCount: 0,
    };
  }

  it('lays out 60 groups and 500 rules in under 200 ms (fastest of several runs)', () => {
    const structure = syntheticStructure();
    const graph = buildStructureGraph(structure, []);
    expect(structure.rules).toHaveLength(500);
    expect(graph.stats.rules).toBeGreaterThan(40);
    expect(graph.stats.rules).toBeLessThanOrEqual(500);

    let fastest = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 7; run += 1) {
      const started = performance.now();
      layoutStructureGraph(graph);
      fastest = Math.min(fastest, performance.now() - started);
    }
    expect(fastest).toBeLessThan(200);
    expectNoOverlap(layoutStructureGraph(graph));
  });
});
