// Seeded 3D force layout for the graph view. Pure, so it runs under bun test.
// Pairwise repulsion is O(n^2) per step, so larger graphs get fewer steps.

export interface LayoutNode {
  degree: number;
  group: number; // hyperedge group, -1 for none
}
export interface LayoutGraph {
  nodes: LayoutNode[];
  edges: { source: number; target: number }[];
}
export interface LayoutOptions {
  // Group cohesion (the default). Off gives the earlier layout: group anchors only.
  cohesion?: boolean;
  // Pull nodes without a group towards the group of their neighbours (the default).
  inherit?: boolean;
}

// Spring from a member to its group's live centroid: no pull inside COHESION_SLACK, then COHESION per unit beyond.
// 0.15 brings the group spread (groupSpread) of the four local graphs from 0.16-0.29 to 0.10-0.12.
const COHESION = 0.15;
const COHESION_SLACK = 0.05;
// A node without a group follows the group most of its neighbours are in, at this share of the pull.
const INHERITED = 0.5;
// Repulsion between members of one group.
const GROUP_REPULSION = 0.35;
const RADIUS = 1.25;

export function layoutSteps(n: number): number {
  return n > 2000 ? 60 : n > 1000 ? 150 : n > 600 ? 260 : 420;
}

// The group each node is held to: its own, or for a node without one the group most of its direct
// neighbours are in (ties go to the lower group id), or -1.
export function effectiveGroups(graph: LayoutGraph): Int32Array {
  const n = graph.nodes.length;
  const out = new Int32Array(n);
  const votes: Map<number, number>[] = graph.nodes.map(() => new Map());
  for (const { source: s, target: t } of graph.edges) {
    const gs = graph.nodes[s]!.group;
    const gt = graph.nodes[t]!.group;
    if (gt >= 0) votes[s]!.set(gt, (votes[s]!.get(gt) ?? 0) + 1);
    if (gs >= 0) votes[t]!.set(gs, (votes[t]!.get(gs) ?? 0) + 1);
  }
  for (let i = 0; i < n; i++) {
    const own = graph.nodes[i]!.group;
    if (own >= 0) {
      out[i] = own;
      continue;
    }
    let best = -1;
    let count = 0;
    for (const [g, c] of votes[i]!) if (c > count || (c === count && g < best)) [best, count] = [g, c];
    out[i] = best;
  }
  return out;
}

// A layout run in steps, so the renderer can draw it while it settles.
export interface ForceLayout {
  readonly steps: number;
  readonly done: boolean;
  // Share of the steps already run, 0 to 1.
  readonly progress: number;
  // Runs up to `count` steps. Returns true once the layout has finished.
  step(count?: number): boolean;
  // Writes the current positions centred and scaled to RADIUS, so one camera distance fits every step.
  // The working positions stay unscaled, so drawing midway does not change the result.
  write(out: Float32Array): Float32Array;
}

export function createLayout(graph: LayoutGraph, { cohesion = true, inherit = true }: LayoutOptions = {}): ForceLayout {
  const n = graph.nodes.length;
  const pos = new Float32Array(n * 3);
  const slots = new Map<number, number>();
  for (const node of graph.nodes) if (node.group >= 0 && !slots.has(node.group)) slots.set(node.group, slots.size);
  const slotCount = Math.max(1, slots.size);
  let seed = 7;
  const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const golden = Math.PI * (3 - Math.sqrt(5));
  const centres = new Float32Array(slotCount * 3);
  for (let k = 0; k < slotCount; k++) {
    const y = 1 - (2 * (k + 0.5)) / slotCount;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    centres[k * 3] = Math.cos(k * golden) * r * 1.25;
    centres[k * 3 + 1] = y * 0.8;
    centres[k * 3 + 2] = Math.sin(k * golden) * r * 1.25;
  }
  graph.nodes.forEach((node, i) => {
    const slot = slots.get(node.group);
    const c = slot === undefined ? [0, 0, 0] : [centres[slot * 3]!, centres[slot * 3 + 1]!, centres[slot * 3 + 2]!];
    const spread = slot === undefined ? 1.6 : 0.3;
    pos[i * 3] = c[0]! + (rand() - 0.5) * spread;
    pos[i * 3 + 1] = c[1]! + (rand() - 0.5) * spread;
    pos[i * 3 + 2] = c[2]! + (rand() - 0.5) * spread;
  });
  const degree = graph.nodes.map((node) => node.degree);
  const steps = layoutSteps(n);

  // Cohesion: slot of the group each node is held to, its weight, and the live centroid of each group's own members.
  const own = new Int32Array(n).fill(-1);
  const held = new Int32Array(n).fill(-1);
  const weight = new Float32Array(n);
  if (cohesion) {
    const effective = effectiveGroups(graph);
    for (let i = 0; i < n; i++) {
      own[i] = slots.get(graph.nodes[i]!.group) ?? -1;
      held[i] = slots.get(effective[i]!) ?? -1;
      weight[i] = held[i]! < 0 ? 0 : own[i]! >= 0 ? 1 : inherit ? INHERITED : 0;
    }
  }
  // Few steps leave little time to gather a group, so the pull grows, up to 3x.
  const boost = Math.min(3, Math.max(1, 420 / steps));
  const centroid = new Float32Array(slotCount * 3);
  const members = new Float32Array(slotCount);

  const disp = new Float32Array(n * 3);
  let iter = 0;
  const advance = () => {
    const step = 0.02 * (1 - iter / steps) + 0.0006;
    disp.fill(0);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = pos[i * 3]! - pos[j * 3]!;
        let dy = pos[i * 3 + 1]! - pos[j * 3 + 1]!;
        let dz = pos[i * 3 + 2]! - pos[j * 3 + 2]!;
        let d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < 1e-4) {
          dx = (rand() - 0.5) * 0.01;
          dy = (rand() - 0.5) * 0.01;
          dz = (rand() - 0.5) * 0.01;
          d2 = 1e-4;
        }
        let f = 0.0018 / (d2 * Math.sqrt(d2));
        if (own[i]! >= 0 && own[i] === own[j]) f *= GROUP_REPULSION;
        disp[i * 3]! += dx * f;
        disp[i * 3 + 1]! += dy * f;
        disp[i * 3 + 2]! += dz * f;
        disp[j * 3]! -= dx * f;
        disp[j * 3 + 1]! -= dy * f;
        disp[j * 3 + 2]! -= dz * f;
      }
    }
    for (const { source: s, target: t } of graph.edges) {
      const dx = pos[t * 3]! - pos[s * 3]!;
      const dy = pos[t * 3 + 1]! - pos[s * 3 + 1]!;
      const dz = pos[t * 3 + 2]! - pos[s * 3 + 2]!;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-4;
      const rest = 0.1 + 0.014 * Math.min(degree[s]!, degree[t]!);
      const f = ((d - rest) / d) * 0.07;
      disp[s * 3]! += dx * f;
      disp[s * 3 + 1]! += dy * f;
      disp[s * 3 + 2]! += dz * f;
      disp[t * 3]! -= dx * f;
      disp[t * 3 + 1]! -= dy * f;
      disp[t * 3 + 2]! -= dz * f;
    }
    if (cohesion) {
      centroid.fill(0);
      members.fill(0);
      for (let i = 0; i < n; i++) {
        const k = own[i]!;
        if (k < 0) continue;
        members[k]!++;
        for (let a = 0; a < 3; a++) centroid[k * 3 + a]! += pos[i * 3 + a]!;
      }
      for (let k = 0; k < slotCount; k++) if (members[k]) for (let a = 0; a < 3; a++) centroid[k * 3 + a]! /= members[k]!;
      for (let i = 0; i < n; i++) {
        const k = held[i]!;
        if (k < 0 || !members[k]) continue;
        const dx = centroid[k * 3]! - pos[i * 3]!;
        const dy = centroid[k * 3 + 1]! - pos[i * 3 + 1]!;
        const dz = centroid[k * 3 + 2]! - pos[i * 3 + 2]!;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d <= COHESION_SLACK) continue;
        const f = (COHESION * boost * weight[i]! * (d - COHESION_SLACK)) / d;
        disp[i * 3]! += dx * f;
        disp[i * 3 + 1]! += dy * f;
        disp[i * 3 + 2]! += dz * f;
      }
    }
    for (let i = 0; i < n; i++) {
      const slot = slots.get(graph.nodes[i]!.group);
      const pull = slot === undefined ? 0.003 : 0.0065;
      const cx = slot === undefined ? 0 : centres[slot * 3]!;
      const cy = slot === undefined ? 0 : centres[slot * 3 + 1]!;
      const cz = slot === undefined ? 0 : centres[slot * 3 + 2]!;
      disp[i * 3]! += (cx - pos[i * 3]!) * pull;
      disp[i * 3 + 1]! += (cy - pos[i * 3 + 1]!) * pull;
      disp[i * 3 + 2]! += (cz - pos[i * 3 + 2]!) * pull;
      const l = Math.hypot(disp[i * 3]!, disp[i * 3 + 1]!, disp[i * 3 + 2]!) || 1;
      const k = Math.min(l, step) / l;
      pos[i * 3]! += disp[i * 3]! * k;
      pos[i * 3 + 1]! += disp[i * 3 + 1]! * k;
      pos[i * 3 + 2]! += disp[i * 3 + 2]! * k;
    }
  };
  const isDone = () => !n || iter >= steps;
  return {
    steps,
    get done() {
      return isDone();
    },
    get progress() {
      return isDone() ? 1 : iter / steps;
    },
    step(count = 1) {
      for (let k = 0; k < count && !isDone(); k++, iter++) advance();
      return isDone();
    },
    write(out) {
      if (!n) return out;
      const c = [0, 0, 0];
      for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) c[a]! += pos[i * 3 + a]! / n;
      let radius = 1e-3;
      for (let i = 0; i < n; i++) radius = Math.max(radius, Math.hypot(pos[i * 3]! - c[0]!, pos[i * 3 + 1]! - c[1]!, pos[i * 3 + 2]! - c[2]!));
      for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) out[i * 3 + a] = ((pos[i * 3 + a]! - c[a]!) * RADIUS) / radius;
      return out;
    },
  };
}

// The finished layout in one call.
export function layoutGraph(graph: LayoutGraph, options: LayoutOptions = {}): Float32Array {
  const layout = createLayout(graph, options);
  layout.step(layout.steps);
  return layout.write(new Float32Array(graph.nodes.length * 3));
}

// Mean distance between members of one group over the mean distance between any two nodes.
// Lower means tighter groups; NaN when no group has two members.
export function groupSpread(positions: Float32Array, groups: ArrayLike<number>): number {
  const n = groups.length;
  const dist = (i: number, j: number) =>
    Math.hypot(positions[i * 3]! - positions[j * 3]!, positions[i * 3 + 1]! - positions[j * 3 + 1]!, positions[i * 3 + 2]! - positions[j * 3 + 2]!);
  let all = 0;
  let allPairs = 0;
  let within = 0;
  let withinPairs = 0;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const d = dist(i, j);
      all += d;
      allPairs++;
      if (groups[i]! >= 0 && groups[i] === groups[j]) {
        within += d;
        withinPairs++;
      }
    }
  if (!withinPairs || !all) return Number.NaN;
  return within / withinPairs / (all / allPairs);
}
