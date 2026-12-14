// Which nodes get a label pill and where it goes. Pure, so it runs under bun test; the view renders the pills
// from the result and the renderer supplies the projected points (GraphRenderer.projected()).

export type Box = [left: number, top: number, right: number, bottom: number];

export interface LabelPoint {
  index: number;
  // Centre in CSS pixels relative to the canvas.
  x: number;
  y: number;
  // Projected node radius in CSS pixels; the pill keeps clear of it.
  radius: number;
  // Pill size in CSS pixels.
  width: number;
  height: number;
  // Drawn bold, as the selection's label.
  strong?: boolean;
}
export interface PlacedLabel {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  strong: boolean;
  side: "right" | "left" | "above" | "below";
}
export interface PlaceOptions {
  width: number;
  height: number;
  // Areas no pill may cover: the legend, zoom controls, the hover tooltip.
  obstacles?: readonly Box[];
  // Gap between the node and its pill.
  gap?: number;
  // Margin kept free at the canvas edge.
  margin?: number;
  // Stop after this many pills.
  max?: number;
}

const overlaps = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

// Greedy placement in the order given: each pill takes the first free side (right, left, above, below)
// inside the canvas and clear of the obstacles and of every pill already placed; a point with no free side is skipped.
// A strong label's node is also kept clear, so its neighbours' pills do not cover the selection.
export function placeLabels(points: readonly LabelPoint[], options: PlaceOptions): PlacedLabel[] {
  const { width, height, gap = 5, margin = 4, max = Infinity } = options;
  const taken: Box[] = [...(options.obstacles ?? [])];
  const out: PlacedLabel[] = [];
  const free = (b: Box) => b[0] >= margin && b[1] >= margin && b[2] <= width - margin && b[3] <= height - margin && taken.every((t) => !overlaps(b, t));
  for (const p of points) {
    if (out.length >= max) break;
    const { x, y, radius: r, width: w, height: h } = p;
    const sides: [PlacedLabel["side"], number, number][] = [
      ["right", x + r + gap, y - h / 2],
      ["left", x - r - gap - w, y - h / 2],
      ["above", x - w / 2, y - r - gap - h],
      ["below", x - w / 2, y + r + gap],
    ];
    for (const [side, lx, ly] of sides) {
      const box: Box = [lx, ly, lx + w, ly + h];
      if (!free(box)) continue;
      taken.push(box);
      out.push({ index: p.index, x: lx, y: ly, width: w, height: h, strong: !!p.strong, side });
      if (p.strong) taken.push([x - r - 4, y - r - 4, x + r + 4, y + r + 4]);
      break;
    }
  }
  return out;
}

export interface CandidateInput {
  // Per node: links, whether it is drawn and in view, projected radius in CSS pixels, fog 0..1.
  degree: ArrayLike<number>;
  inView: (index: number) => boolean;
  radius: (index: number) => number;
  fog: (index: number) => number;
  selected: number;
  hovered: number;
  // Hops from the focus (GraphRenderer.hops()), or null.
  hops: ArrayLike<number> | null;
  highlight: ArrayLike<number> | null;
}

// Nodes to label, most important first. Around a selection: the selection, then hop 1 by links, then hop 2.
// Around a hover (named by a tooltip, not a pill): its hop 1, then hop 2. With a highlight: its best-connected
// members. Otherwise a node's claim is its links times its projected size, so hubs and whatever the camera is
// near get names; nodes deep in the fog do not.
export function labelCandidates(input: CandidateInput): number[] {
  const { degree, inView, radius, fog, hops, highlight } = input;
  const n = degree.length;
  const byDegree = (a: number, b: number) => degree[b]! - degree[a]! || a - b;
  const around = (max: number) => {
    if (!hops) return [];
    const one: number[] = [];
    const two: number[] = [];
    for (let i = 0; i < n; i++) {
      if (!inView(i)) continue;
      if (hops[i] === 1) one.push(i);
      else if (hops[i] === 2) two.push(i);
    }
    return [...one.sort(byDegree), ...two.sort(byDegree)].slice(0, max);
  };
  if (input.selected >= 0) return [...(inView(input.selected) ? [input.selected] : []), ...around(30).filter((i) => i !== input.selected)];
  if (input.hovered >= 0) return around(20);
  if (highlight) {
    const ids: number[] = [];
    for (let i = 0; i < n; i++) if (highlight[i] && inView(i)) ids.push(i);
    return ids.sort(byDegree).slice(0, 40);
  }
  const claims: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    if (!inView(i)) continue;
    const f = fog(i);
    const r = radius(i);
    if (f >= 0.8 || (degree[i]! <= 1 && r <= 9)) continue;
    claims.push([i, Math.sqrt(degree[i]! + 1) * r * (1 - 0.6 * f)]);
  }
  claims.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  return claims.slice(0, 400).map(([i]) => i);
}

// Unfocused pill budget for a canvas of this size in CSS pixels.
export function labelBudget(width: number, height: number): number {
  return Math.max(8, Math.min(40, Math.round((width * height) / 26000)));
}

// Opacity of a pill: far ones step back a little, as do hop 2 and 3 pills around a focus.
export function labelOpacity(strong: boolean, fog: number, hop: number): number {
  if (strong) return 1;
  return (1 - 0.35 * fog) * (hop >= 2 && hop <= 3 ? 0.78 : 1);
}
