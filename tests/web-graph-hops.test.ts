import { expect, test } from "bun:test";
import { drawOrder, FAR, fogAmount, fogRange, HOP_DIM, HOP_EDGE, hopDistances, neighbourLists, nodeSize, OUT_DIM, reachCounts, styleTargets } from "../src/web/lib/graph-hops.ts";

// A path 0-1-2-3-4-5 with a branch 1-6 and a lone node 7.
const edges = [
  { source: 0, target: 1 },
  { source: 1, target: 2 },
  { source: 2, target: 3 },
  { source: 3, target: 4 },
  { source: 4, target: 5 },
  { source: 1, target: 6 },
];
const n = 8;
const nb = neighbourLists(n, edges);
const none = new Uint8Array(n);
const style = (over: Partial<Parameters<typeof styleTargets>[0]> = {}) =>
  styleTargets({ neighbours: nb, edges, hidden: none, hovered: -1, selected: -1, highlight: null, dark: false, ...over });

test("hop distances stop at the limit and do not walk through hidden nodes", () => {
  expect(Array.from(hopDistances(nb, 0))).toEqual([0, 1, 2, 3, FAR, FAR, 2, FAR]);
  expect(Array.from(hopDistances(nb, 0, 1))).toEqual([0, 1, FAR, FAR, FAR, FAR, FAR, FAR]);
  const hidden = new Uint8Array(n);
  hidden[2] = 1;
  expect(Array.from(hopDistances(nb, 0, 3, hidden))).toEqual([0, 1, FAR, FAR, FAR, FAR, 2, FAR]);
  expect(Array.from(hopDistances(nb, -1))).toEqual(Array(n).fill(FAR));
});

test("reach counts nodes within 2 and within 3 links, not the node itself", () => {
  // From 2: hop 1 {1, 3}, hop 2 {0, 4, 6}, hop 3 {5}.
  expect(reachCounts(nb, 2)).toEqual({ two: 5, three: 6 });
  expect(reachCounts(nb, 7)).toEqual({ two: 0, three: 0 });
  // A duplicate edge and a self loop count once and not at all.
  const messy = neighbourLists(3, [{ source: 0, target: 1 }, { source: 1, target: 0 }, { source: 2, target: 2 }]);
  expect(reachCounts(messy, 0)).toEqual({ two: 1, three: 1 });
});

test("a selection lights three hops, fainter with each, and dims the rest into the canvas", () => {
  const t = style({ selected: 0 });
  // Node 0: focus; 1: hop 1; 2, 6: hop 2; 3: hop 3; 4, 5: beyond; 7: unreachable.
  expect(Array.from(t.dim)).toEqual([HOP_DIM[0], HOP_DIM[1], HOP_DIM[2], HOP_DIM[3], OUT_DIM, OUT_DIM, HOP_DIM[2], OUT_DIM].map((v) => Math.fround(v!)));
  expect(Array.from(t.lit!)).toEqual([1, 1, 1, 1, 0, 0, 1, 0]);
  // Dimmed nodes stay opaque: mixed into the canvas, not made transparent.
  expect(Array.from(t.alpha)).toEqual(Array(n).fill(1));
  // Links by the hop of their far end: 0-1 hop 1, 1-2 and 1-6 hop 2, 2-3 hop 3, 3-4 out, 4-5 out.
  expect(Array.from(t.edgeAlpha)).toEqual([HOP_EDGE[1], HOP_EDGE[2], HOP_EDGE[3], 0.035, 0.035, HOP_EDGE[2]].map((v) => Math.fround(v!)));
  expect(t.edgeAccent[0]).toBe(1);
  expect(t.litEdges).toEqual([0, 1, 5]);
});

test("a hover over a selection keeps the selection's own links lit", () => {
  const t = style({ selected: 0, hovered: 4 });
  // Hops from 4: 3, 5 at 1; 2 at 2; 1 at 3. The selection 0 is pulled in at hop 0 and its neighbour 1 at hop 1.
  expect(t.hops![0]).toBe(0);
  expect(t.hops![1]).toBe(1);
  expect(t.hops![4]).toBe(0);
  expect(t.lit![6]).toBe(0);
});

test("without a focus, a highlight lights its nodes and marks them", () => {
  const hl = new Uint8Array(n);
  hl[4] = hl[5] = 1;
  const t = style({ highlight: hl });
  expect(t.hops).toBeNull();
  expect(Array.from(t.mark)).toEqual([0, 0, 0, 0, 1, 1, 0, 0]);
  expect(t.dim[0]).toBeCloseTo(OUT_DIM);
  expect(t.dim[4]).toBe(0);
  expect(t.litEdges).toEqual([4]);
});

test("hidden nodes and their links disappear and a hidden selection is no focus", () => {
  const hidden = new Uint8Array(n);
  hidden[0] = 1;
  const t = style({ selected: 0, hidden });
  expect(t.hops).toBeNull();
  expect(t.alpha[0]).toBe(0);
  expect(t.edgeAlpha[0]).toBe(0);
  expect(t.edgeAlpha[1]).toBeCloseTo(0.17);
});

test("hovering a hidden node lights nothing; the visible selection stays the focus", () => {
  const hidden = new Uint8Array(n);
  hidden[1] = 1;
  expect(style({ hovered: 1, hidden }).hops).toBeNull();
  expect(style({ hovered: 1, hidden }).lit).toBeNull();
  const t = style({ hovered: 1, selected: 3, hidden });
  expect(Array.from(t.hops!)).toEqual(Array.from(style({ selected: 3, hidden }).hops!));
  expect(t.hops![3]).toBe(0);
});

test("draw order goes far to near, then the lit set with the farthest hop first", () => {
  const depth = [5, 4, 3, 2, 1, 6, 0.5, 7];
  const drawn = [1, 1, 1, 1, 1, 1, 1, 0];
  expect(drawOrder(depth, drawn, null, null)).toEqual({ order: [5, 0, 1, 2, 3, 4, 6], back: 7 });
  const t = style({ selected: 0 });
  const { order, back } = drawOrder(depth, drawn, t.lit, t.hops);
  expect(order.slice(0, back)).toEqual([5, 4]);
  // Hop 3 (3), then hop 2 far to near (2, 6), then hop 1 (1), the focus last.
  expect(order.slice(back)).toEqual([3, 2, 6, 1, 0]);
});

test("fog starts just behind the camera target and saturates past the far side", () => {
  const range = fogRange(3.5);
  expect(fogAmount(3.0, range)).toBe(0);
  expect(fogAmount(3.5 - 0.15, range)).toBe(0);
  expect(fogAmount(3.5 + 0.5, range)).toBeGreaterThan(0);
  expect(fogAmount(3.5 + 2.6, range)).toBe(1);
});

test("node size grows with the square root of its links", () => {
  expect(nodeSize(0)).toBeCloseTo(1.15);
  expect(nodeSize(4)).toBeCloseTo(1.15 + 0.78 * 2);
});
