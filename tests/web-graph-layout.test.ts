import { expect, test } from "bun:test";
import { createLayout, effectiveGroups, groupSpread, layoutGraph, type LayoutGraph } from "../src/web/lib/graph-layout.ts";

// Four groups of 12 linked in a ring, a few links across groups, and ungrouped nodes hanging off group members.
function groupedGraph(): LayoutGraph {
  const nodes: LayoutGraph["nodes"] = [];
  const edges: LayoutGraph["edges"] = [];
  const G = 4;
  const size = 12;
  for (let g = 0; g < G; g++) for (let k = 0; k < size; k++) nodes.push({ group: g, degree: 0 });
  for (let g = 0; g < G; g++)
    for (let k = 0; k < size; k++) {
      edges.push({ source: g * size + k, target: g * size + ((k + 1) % size) });
      if (k % 3 === 0) edges.push({ source: g * size + k, target: g * size + ((k + 5) % size) });
    }
  for (let g = 0; g < G; g++) edges.push({ source: g * size, target: ((g + 1) % G) * size + 6 });
  // Two ungrouped nodes per group, each linked to two members of that group.
  for (let g = 0; g < G; g++)
    for (let k = 0; k < 2; k++) {
      const i = nodes.push({ group: -1, degree: 0 }) - 1;
      edges.push({ source: i, target: g * size + k * 4 }, { source: i, target: g * size + k * 4 + 1 });
    }
  for (const e of edges) {
    nodes[e.source]!.degree++;
    nodes[e.target]!.degree++;
  }
  return { nodes, edges };
}

const groupsOf = (graph: LayoutGraph) => graph.nodes.map((n) => n.group);

test("group cohesion pulls each group clearly tighter than the anchor-only layout", () => {
  const graph = groupedGraph();
  const before = groupSpread(layoutGraph(graph, { cohesion: false }), groupsOf(graph));
  const after = groupSpread(layoutGraph(graph), groupsOf(graph));
  // Recorded on this input: 0.376 before, 0.215 after.
  expect(after).toBeLessThan(before * 0.7);
  expect(after).toBeLessThan(0.25);
});

// Mean distance from each node without a group to the members of the group it inherits.
function inheritedDistance(graph: LayoutGraph, pos: Float32Array): number {
  const inherited = effectiveGroups(graph);
  let sum = 0;
  let count = 0;
  graph.nodes.forEach((node, i) => {
    if (node.group >= 0 || inherited[i]! < 0) return;
    graph.nodes.forEach((other, j) => {
      if (other.group !== inherited[i]) return;
      sum += Math.hypot(pos[i * 3]! - pos[j * 3]!, pos[i * 3 + 1]! - pos[j * 3 + 1]!, pos[i * 3 + 2]! - pos[j * 3 + 2]!);
      count++;
    });
  });
  return sum / count;
}

test("ungrouped nodes end up next to the group they inherit", () => {
  const graph = groupedGraph();
  const without = inheritedDistance(graph, layoutGraph(graph, { inherit: false }));
  const withIt = inheritedDistance(graph, layoutGraph(graph));
  // Recorded: 0.506 without inheritance, 0.417 with it.
  expect(withIt).toBeLessThan(without * 0.9);
});

test("the layout is deterministic and scaled to radius 1.25 around the origin", () => {
  const graph = groupedGraph();
  const a = layoutGraph(graph);
  const b = layoutGraph(graph);
  expect(Array.from(a)).toEqual(Array.from(b));
  const n = graph.nodes.length;
  let radius = 0;
  const c = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) c[k]! += a[i * 3 + k]! / n;
  for (let i = 0; i < n; i++) radius = Math.max(radius, Math.hypot(a[i * 3]! - c[0]!, a[i * 3 + 1]! - c[1]!, a[i * 3 + 2]! - c[2]!));
  expect(radius).toBeCloseTo(1.25, 4);
  for (const v of c) expect(Math.abs(v)).toBeLessThan(1e-5);
});

test("a node without a group inherits the group most of its neighbours are in, ties to the lower id", () => {
  const graph: LayoutGraph = {
    nodes: [{ group: 0, degree: 1 }, { group: 1, degree: 1 }, { group: 1, degree: 1 }, { group: -1, degree: 3 }, { group: -1, degree: 2 }, { group: -1, degree: 1 }, { group: 2, degree: 1 }],
    edges: [
      { source: 3, target: 0 },
      { source: 3, target: 1 },
      { source: 3, target: 2 },
      { source: 4, target: 6 },
      { source: 4, target: 0 },
      { source: 5, target: 4 },
    ],
  };
  // Node 3: one vote for group 0, two for group 1. Node 4: one each for 2 and 0, so 0. Node 5: only an ungrouped neighbour.
  expect(Array.from(effectiveGroups(graph))).toEqual([0, 1, 1, 1, 0, -1, 2]);
});

test("empty, single-node and groupless graphs lay out without NaN", () => {
  expect(layoutGraph({ nodes: [], edges: [] }).length).toBe(0);
  const one = layoutGraph({ nodes: [{ group: -1, degree: 0 }], edges: [] });
  expect(Array.from(one).every(Number.isFinite)).toBe(true);
  const plain = layoutGraph({ nodes: Array.from({ length: 6 }, () => ({ group: -1, degree: 1 })), edges: [{ source: 0, target: 1 }] });
  expect(Array.from(plain).every(Number.isFinite)).toBe(true);
  expect(Number.isNaN(groupSpread(plain, [-1, -1, -1, -1, -1, -1]))).toBe(true);
});

test("creating a layout runs no steps, so the renderer can draw before it settles", () => {
  const layout = createLayout(groupedGraph());
  expect(layout.done).toBe(false);
  expect(layout.progress).toBe(0);
  layout.step(3);
  expect(layout.progress).toBeCloseTo(3 / layout.steps);
});

test("stepping in frames and writing midway ends where the one-call layout ends", () => {
  const graph = groupedGraph();
  const whole = layoutGraph(graph);
  const layout = createLayout(graph);
  const shown = new Float32Array(graph.nodes.length * 3);
  let frames = 0;
  while (!layout.step(Math.ceil(layout.steps / 90))) {
    layout.write(shown);
    frames++;
  }
  expect(frames).toBeGreaterThan(1);
  expect(Array.from(layout.write(shown))).toEqual(Array.from(whole));
});

test("every step is drawn at the fixed radius the default camera fits", () => {
  const graph = groupedGraph();
  const n = graph.nodes.length;
  const layout = createLayout(graph);
  const out = new Float32Array(n * 3);
  for (const count of [0, 1, 20]) {
    layout.step(count);
    layout.write(out);
    const c = [0, 0, 0];
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) c[k]! += out[i * 3 + k]! / n;
    let radius = 0;
    for (let i = 0; i < n; i++) radius = Math.max(radius, Math.hypot(out[i * 3]! - c[0]!, out[i * 3 + 1]! - c[1]!, out[i * 3 + 2]! - c[2]!));
    expect(radius).toBeCloseTo(1.25, 4);
  }
});

test("an empty graph is done at once", () => {
  expect(createLayout({ nodes: [], edges: [] }).done).toBe(true);
});
