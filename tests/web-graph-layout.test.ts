import { expect, test } from "bun:test";
import { densityStyle, EXACT_LIMIT, islands, layoutGraph, type LayoutGraph } from "../src/web/lib/graph-layout.ts";

// Islands of small trees, like a docs graph: one island per page, no links between them.
function archipelago(count: number, size: number, grouped = false): LayoutGraph {
  const nodes: LayoutGraph["nodes"] = [];
  const edges: LayoutGraph["edges"] = [];
  for (let k = 0; k < count; k++) {
    const base = nodes.length;
    for (let j = 0; j < size; j++) {
      nodes.push({ degree: 0, group: grouped && j < 4 ? k : -1 });
      if (j > 0) edges.push({ source: base + Math.floor((j - 1) / 2), target: base + j });
    }
  }
  for (const e of edges) {
    nodes[e.source]!.degree++;
    nodes[e.target]!.degree++;
  }
  return { nodes, edges };
}

// Median distance from an island's centroid to the nearest other centroid, over the median island radius.
// Above 1 the islands stand apart; a single tangled cloud scores well below 1.
function separation(graph: LayoutGraph, pos: Float32Array): number {
  const of = islands(graph);
  const count = Math.max(...of) + 1;
  const sum = new Float64Array(count * 4);
  of.forEach((k, i) => {
    for (let a = 0; a < 3; a++) sum[k * 4 + a]! += pos[i * 3 + a]!;
    sum[k * 4 + 3]!++;
  });
  const centre = (k: number) => [0, 1, 2].map((a) => sum[k * 4 + a]! / sum[k * 4 + 3]!);
  const sq = new Float64Array(count);
  of.forEach((k, i) => {
    const c = centre(k);
    sq[k]! += [0, 1, 2].reduce((s, a) => s + (pos[i * 3 + a]! - c[a]!) ** 2, 0);
  });
  const radius = Array.from({ length: count }, (_, k) => Math.sqrt(sq[k]! / sum[k * 4 + 3]!));
  const nearest = Array.from({ length: count }, (_, k) => {
    const a = centre(k);
    let best = Infinity;
    for (let j = 0; j < count; j++) if (j !== k) best = Math.min(best, Math.hypot(...(centre(j).map((v, i) => v - a[i]!) as [number, number, number])));
    return best;
  });
  const median = (xs: number[]) => xs.slice().sort((x, y) => x - y)[xs.length >> 1]!;
  return median(nearest) / median(radius);
}

test("islands joins nodes by links and by shared groups", () => {
  const graph: LayoutGraph = {
    nodes: [{ degree: 1, group: -1 }, { degree: 1, group: 3 }, { degree: 0, group: 3 }, { degree: 0, group: -1 }],
    edges: [{ source: 0, target: 1 }],
  };
  expect([...islands(graph)]).toEqual([0, 0, 0, 1]);
});

test("layout is deterministic, finite and fits the fixed radius", () => {
  const graph = archipelago(12, 10);
  const a = layoutGraph(graph);
  const b = layoutGraph(graph);
  expect(a).toEqual(b);
  let max = 0;
  for (let i = 0; i < a.length; i += 3) {
    expect(Number.isFinite(a[i]! + a[i + 1]! + a[i + 2]!)).toBe(true);
    max = Math.max(max, Math.hypot(a[i]!, a[i + 1]!, a[i + 2]!));
  }
  expect(max).toBeLessThanOrEqual(1.25 * 1.2);
  expect(max).toBeGreaterThan(1);
});

test("separate islands stay apart with exact repulsion", () => {
  const graph = archipelago(30, 20, true);
  expect(graph.nodes.length).toBeLessThanOrEqual(EXACT_LIMIT);
  expect(separation(graph, layoutGraph(graph))).toBeGreaterThan(1.5);
});

test("separate islands stay apart with the octree", () => {
  const graph = archipelago(150, 20, true);
  expect(graph.nodes.length).toBeGreaterThan(EXACT_LIMIT);
  expect(separation(graph, layoutGraph(graph))).toBeGreaterThan(1.5);
});

test("density style shrinks nodes and links as the graph grows", () => {
  const small = densityStyle(300, 400);
  const large = densityStyle(11000, 19000);
  expect(small.nodeScale).toBe(1);
  expect(small.edgeScale).toBe(1);
  expect(large.nodeScale).toBeLessThan(0.5);
  expect(large.edgeScale).toBeLessThan(small.edgeScale);
  expect(large.minPixels).toBeLessThan(small.minPixels);
  expect(large.fog).toBeGreaterThan(small.fog);
});
