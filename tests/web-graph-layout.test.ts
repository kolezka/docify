import { expect, test } from "bun:test";
import { ForceLayout, layoutGraph, type LayoutGraph } from "../src/web/lib/graph-layout.ts";

function sample(n: number): LayoutGraph {
  const nodes = Array.from({ length: n }, (_, i) => ({ degree: 0, group: i % 7 === 0 ? 1 : i % 5 === 0 ? 2 : -1 }));
  const edges: { source: number; target: number }[] = [];
  for (let i = 1; i < n; i++) edges.push({ source: Math.floor(i / 3), target: i });
  for (const e of edges) {
    nodes[e.source]!.degree++;
    nodes[e.target]!.degree++;
  }
  return { nodes, edges };
}

test("creating a layout runs no steps, so the renderer can draw before it settles", () => {
  const layout = new ForceLayout(sample(80));
  expect(layout.done).toBe(false);
  expect(layout.progress).toBe(0);
  layout.step(3);
  expect(layout.progress).toBeCloseTo(3 / layout.steps);
});

test("stepping in frames and writing midway ends where the one-call layout ends", () => {
  const graph = sample(120);
  const whole = layoutGraph(graph);
  const layout = new ForceLayout(graph);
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
  const layout = new ForceLayout(sample(60));
  const out = new Float32Array(60 * 3);
  for (const count of [0, 1, 20]) {
    layout.step(count);
    layout.write(out);
    let radius = 0;
    for (let i = 0; i < 60; i++) radius = Math.max(radius, Math.hypot(out[i * 3]!, out[i * 3 + 1]!, out[i * 3 + 2]!));
    // Centred on the mean, so the farthest node from the origin is about 1.25 away.
    expect(radius).toBeGreaterThan(1.1);
    expect(radius).toBeLessThan(1.4);
  }
});

test("an empty graph is done at once", () => {
  const layout = new ForceLayout({ nodes: [], edges: [] });
  expect(layout.done).toBe(true);
  expect(layoutGraph({ nodes: [], edges: [] }).length).toBe(0);
});
