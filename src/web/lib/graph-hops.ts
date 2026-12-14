// Neighbourhood maths for the graph view: hop distances, reach counts and the style targets a hover,
// selection or highlight gives each node and link. Pure, so it runs under bun test.

export const FAR = 255;
// How far a hover or selection reaches.
export const MAX_HOP = 3;
// Per hop (index 0 is the focus itself): node colour mixed into the canvas, link alpha, share of accent in a link.
export const HOP_DIM = [0, 0, 0.42, 0.66];
export const HOP_EDGE = [0.9, 0.9, 0.42, 0.2];
export const HOP_ACCENT = [1, 1, 0.55, 0.25];
// Anything outside the lit set is mixed this far into the canvas, not made transparent.
export const OUT_DIM = 0.86;

export type Neighbours = readonly (readonly number[])[];

export function neighbourLists(n: number, edges: readonly { source: number; target: number }[]): number[][] {
  const out: number[][] = Array.from({ length: n }, () => []);
  for (const e of edges) {
    if (e.source === e.target) continue;
    out[e.source]!.push(e.target);
    out[e.target]!.push(e.source);
  }
  return out;
}

// Distance in links from `from`, up to `max`; FAR beyond or when `from` is -1. Hidden nodes do not carry the walk.
export function hopDistances(neighbours: Neighbours, from: number, max = MAX_HOP, hidden?: ArrayLike<number>): Uint8Array {
  const d = new Uint8Array(neighbours.length).fill(FAR);
  if (from < 0 || from >= neighbours.length) return d;
  d[from] = 0;
  let frontier = [from];
  for (let h = 1; h <= max && frontier.length; h++) {
    const next: number[] = [];
    for (const v of frontier)
      for (const w of neighbours[v]!)
        if (d[w] === FAR && !hidden?.[w]) {
          d[w] = h;
          next.push(w);
        }
    frontier = next;
  }
  return d;
}

// Nodes within 2 and within 3 links of `index`, the node itself not counted. For the inspector's reach line.
export function reachCounts(neighbours: Neighbours, index: number, hidden?: ArrayLike<number>): { two: number; three: number } {
  const d = hopDistances(neighbours, index, 3, hidden);
  let two = 0;
  let three = 0;
  for (let k = 0; k < d.length; k++) {
    if (d[k]! >= 1 && d[k]! <= 2) two++;
    if (d[k]! >= 1 && d[k]! <= 3) three++;
  }
  return { two, three };
}

export interface StyleInput {
  neighbours: Neighbours;
  edges: readonly { source: number; target: number }[];
  hidden: ArrayLike<number>;
  hovered: number;
  selected: number;
  highlight: ArrayLike<number> | null;
  dark: boolean;
}
export interface StyleTargets {
  // Hop of each node from the focus (FAR beyond), or null without a focus.
  hops: Uint8Array | null;
  // Nodes drawn in front, or null when nothing is lit.
  lit: Uint8Array | null;
  alpha: Float32Array;
  // Share mixed into the canvas colour.
  dim: Float32Array;
  mark: Float32Array;
  edgeAlpha: Float32Array;
  edgeAccent: Float32Array;
  // Links drawn after the dim nodes.
  litEdges: number[];
}

// Targets for hover, selection, highlight and hidden types. A hover or selection lights up to MAX_HOP links,
// fainter with each hop; a hover over a selection keeps the selection's own neighbours lit too.
// Without a focus a highlight (search matches, a group) lights its nodes.
export function styleTargets(input: StyleInput): StyleTargets {
  const { neighbours, edges, hidden, highlight, dark } = input;
  const n = neighbours.length;
  const sel = input.selected >= 0 && input.selected < n && !hidden[input.selected] ? input.selected : -1;
  // A hidden node is no focus, hovered or selected.
  const focus = input.hovered >= 0 && input.hovered < n && !hidden[input.hovered] ? input.hovered : sel;
  let hops: Uint8Array | null = null;
  if (focus >= 0) {
    hops = hopDistances(neighbours, focus, MAX_HOP, hidden);
    if (sel >= 0 && sel !== focus) {
      const own = hopDistances(neighbours, sel, 1, hidden);
      for (let i = 0; i < n; i++) if (own[i]! < hops[i]!) hops[i] = own[i]!;
    }
  }
  let lit: Uint8Array | null = null;
  if (hops) {
    lit = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (hops[i]! <= MAX_HOP) lit[i] = 1;
  } else if (highlight) lit = Uint8Array.from({ length: n }, (_, i) => (highlight[i] ? 1 : 0));

  const alpha = new Float32Array(n);
  const dim = new Float32Array(n);
  const mark = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const dimmed = lit !== null && !lit[i];
    const marked = !!highlight?.[i] && !hidden[i];
    alpha[i] = hidden[i] ? 0 : dimmed && marked ? 0.75 : 1;
    dim[i] = dimmed && !marked ? OUT_DIM : hops && hops[i]! <= MAX_HOP ? HOP_DIM[hops[i]!]! : 0;
    mark[i] = marked ? (dimmed ? 0.55 : 1) : 0;
  }

  const idle = dark ? 0.2 : 0.17;
  const edgeAlpha = new Float32Array(edges.length);
  const edgeAccent = new Float32Array(edges.length);
  const litEdges: number[] = [];
  edges.forEach(({ source: s, target: t }, i) => {
    let a = idle;
    let acc = 0;
    if (hidden[s] || hidden[t]) a = 0;
    else if (hops) {
      // A link belongs to the hop of its far end when that end is one link further than the near one.
      const near = Math.min(hops[s]!, hops[t]!);
      const far = Math.max(hops[s]!, hops[t]!);
      if (near < MAX_HOP && far === near + 1) {
        // While hovering away from the selection, the selection's own links step back a little.
        const second = focus !== sel && sel >= 0 && far === 1 && s !== sel && t !== sel;
        a = HOP_EDGE[far]! * (second ? 0.8 : 1);
        acc = HOP_ACCENT[far]!;
      } else if (far <= MAX_HOP) a = 0.06;
      else a = 0.035;
    } else if (highlight) a = highlight[s] && highlight[t] ? (dark ? 0.6 : 0.55) : 0.035;
    edgeAlpha[i] = a;
    edgeAccent[i] = acc;
    if (acc > 0.5 || (!hops && highlight && highlight[s] && highlight[t] && a > 0)) litEdges.push(i);
  });
  return { hops, lit, alpha, dim, mark, edgeAlpha, edgeAccent, litEdges };
}

// Draw order: far to near, so near nodes cover far ones; the lit set goes last, farthest hop first so the
// focus ends on top. `depth` is clip w per node; nodes not drawn are left out.
export function drawOrder(depth: ArrayLike<number>, drawn: ArrayLike<number>, lit: ArrayLike<number> | null, hops: ArrayLike<number> | null): { order: number[]; back: number } {
  const ids: number[] = [];
  for (let i = 0; i < depth.length; i++) if (drawn[i]) ids.push(i);
  ids.sort((a, b) => depth[b]! - depth[a]! || a - b);
  if (!lit) return { order: ids, back: ids.length };
  const back = ids.filter((i) => !lit[i]);
  const front = ids.filter((i) => lit[i]);
  // Stable sort keeps far-to-near within one hop.
  if (hops) front.sort((a, b) => hops[b]! - hops[a]!);
  return { order: [...back, ...front], back: back.length };
}

// Depth fog: 0 up to just behind the camera target, rising smoothly to 1 well past the far side of the graph.
export function fogRange(cameraDist: number): [number, number] {
  return [cameraDist - 0.15, cameraDist + 2.6];
}
export function fogAmount(depth: number, range: readonly [number, number]): number {
  const t = Math.min(1, Math.max(0, (depth - range[0]) / (range[1] - range[0])));
  return t * t * (3 - 2 * t);
}
// Largest share of the canvas colour fog gives a node; links lose at most FOG_EDGE of their alpha.
export const FOG_NODE = { light: 0.6, dark: 0.55 };
export const FOG_EDGE = 0.55;

// Node size in renderer units: grows with the square root of its links.
export function nodeSize(links: number): number {
  return 1.15 + 0.78 * Math.sqrt(Math.max(0, links));
}
