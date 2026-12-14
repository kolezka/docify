// The seam between Graph.svelte and the graph helpers that hig-graph's renderer work will export
// (reach counts, label placement). Until those land, these are plain versions over the loaded graph;
// swap the bodies for the renderer's exports without touching the view.

type Edge = { source: number; target: number };

// Out and in neighbours per node, built once per graph.
export interface Adjacency {
  out: number[][];
  inc: number[][];
}

export function adjacency(count: number, edges: Edge[]): Adjacency {
  const out: number[][] = Array.from({ length: count }, () => []);
  const inc: number[][] = Array.from({ length: count }, () => []);
  for (const e of edges) {
    if (e.source < 0 || e.target < 0 || e.source >= count || e.target >= count) continue;
    out[e.source]!.push(e.target);
    inc[e.target]!.push(e.source);
  }
  return { out, inc };
}

// Nodes within 2 and within 3 links of `start`, links followed either way, the node itself not counted.
export function reach(adj: Adjacency, start: number): { two: number; three: number } | null {
  if (start < 0 || start >= adj.out.length) return null;
  const seen = new Set([start]);
  let frontier = [start];
  const within: number[] = [];
  for (let hop = 1; hop <= 3; hop++) {
    const next: number[] = [];
    for (const n of frontier) {
      for (const m of [...adj.out[n]!, ...adj.inc[n]!]) {
        if (seen.has(m)) continue;
        seen.add(m);
        next.push(m);
      }
    }
    within.push(seen.size - 1);
    frontier = next;
  }
  return { two: within[1]!, three: within[2]! };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LabelWish {
  index: number;
  // Screen position of the node centre and its drawn radius, in CSS pixels.
  x: number;
  y: number;
  r: number;
  width: number;
  height: number;
  main: boolean;
}

const overlaps = (a: Rect, b: Rect, gap = 4) => a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;

// Greedy pill placement: each label tries below, right, above, then left of its node, and takes the
// first side that stays on the canvas and clear of earlier labels and the keep-out rects (legend, zoom
// controls, tooltip). Labels come in order of importance; one with no free side is left out.
export function placeLabels(wishes: LabelWish[], bounds: { width: number; height: number }, keepOut: Rect[]): (Rect & { index: number; main: boolean })[] {
  const placed: (Rect & { index: number; main: boolean })[] = [];
  for (const w of wishes) {
    const gap = w.r + 4;
    const sides: Rect[] = [
      { x: w.x - w.width / 2, y: w.y + gap, w: w.width, h: w.height },
      { x: w.x + gap, y: w.y - w.height / 2, w: w.width, h: w.height },
      { x: w.x - w.width / 2, y: w.y - gap - w.height, w: w.width, h: w.height },
      { x: w.x - gap - w.width, y: w.y - w.height / 2, w: w.width, h: w.height },
    ];
    const spot = sides.find(
      (r) => r.x >= 4 && r.y >= 4 && r.x + r.w <= bounds.width - 4 && r.y + r.h <= bounds.height - 4 && !keepOut.some((k) => overlaps(r, k, 2)) && !placed.some((p) => overlaps(r, p)),
    );
    if (spot) placed.push({ ...spot, index: w.index, main: w.main });
  }
  return placed;
}
