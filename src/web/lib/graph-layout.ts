// Force layout in 3D, run in steps so the renderer can draw it while it settles.
// Hyperedge groups get their own anchor on a sphere so they read as islands.
// Pairwise repulsion is O(n^2) per step, so larger graphs get fewer steps.

export interface LayoutGraph {
  nodes: { degree: number; group: number }[];
  edges: { source: number; target: number }[];
}

export class ForceLayout {
  readonly steps: number;
  private iter = 0;
  private n: number;
  private pos: Float32Array;
  private disp: Float32Array;
  private slots = new Map<number, number>();
  private centres: Float32Array;
  private degree: number[];
  private seed = 7;

  constructor(private graph: LayoutGraph) {
    const n = (this.n = graph.nodes.length);
    this.pos = new Float32Array(n * 3);
    this.disp = new Float32Array(n * 3);
    this.degree = graph.nodes.map((node) => node.degree);
    this.steps = n > 2000 ? 60 : n > 1000 ? 150 : n > 600 ? 260 : 420;
    for (const node of graph.nodes) if (node.group >= 0 && !this.slots.has(node.group)) this.slots.set(node.group, this.slots.size);
    const slotCount = Math.max(1, this.slots.size);
    const golden = Math.PI * (3 - Math.sqrt(5));
    this.centres = new Float32Array(slotCount * 3);
    for (let k = 0; k < slotCount; k++) {
      const y = 1 - (2 * (k + 0.5)) / slotCount;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      this.centres[k * 3] = Math.cos(k * golden) * r * 1.25;
      this.centres[k * 3 + 1] = y * 0.8;
      this.centres[k * 3 + 2] = Math.sin(k * golden) * r * 1.25;
    }
    const pos = this.pos;
    graph.nodes.forEach((node, i) => {
      const slot = this.slots.get(node.group);
      const c = slot === undefined ? [0, 0, 0] : [this.centres[slot * 3]!, this.centres[slot * 3 + 1]!, this.centres[slot * 3 + 2]!];
      const spread = slot === undefined ? 1.6 : 0.3;
      pos[i * 3] = c[0]! + (this.rand() - 0.5) * spread;
      pos[i * 3 + 1] = c[1]! + (this.rand() - 0.5) * spread;
      pos[i * 3 + 2] = c[2]! + (this.rand() - 0.5) * spread;
    });
  }

  get done(): boolean {
    return this.iter >= this.steps || !this.n;
  }

  // Share of the steps already run, 0 to 1.
  get progress(): number {
    return this.done ? 1 : this.iter / this.steps;
  }

  private rand(): number {
    return (this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  }

  // Runs up to `count` steps. Returns true once the layout has finished.
  step(count = 1): boolean {
    const { n, pos, disp, degree, centres, slots, graph, steps } = this;
    for (let c = 0; c < count && this.iter < steps; c++, this.iter++) {
      const step = 0.02 * (1 - this.iter / steps) + 0.0006;
      disp.fill(0);
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          let dx = pos[i * 3]! - pos[j * 3]!;
          let dy = pos[i * 3 + 1]! - pos[j * 3 + 1]!;
          let dz = pos[i * 3 + 2]! - pos[j * 3 + 2]!;
          let d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < 1e-4) {
            dx = (this.rand() - 0.5) * 0.01;
            dy = (this.rand() - 0.5) * 0.01;
            dz = (this.rand() - 0.5) * 0.01;
            d2 = 1e-4;
          }
          const f = 0.0018 / (d2 * Math.sqrt(d2));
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
    }
    return this.done;
  }

  // Writes the current positions centred and scaled to a fixed radius, so one camera distance fits every graph
  // at every step. The working positions stay unscaled, so drawing midway does not change the result.
  write(out: Float32Array): Float32Array {
    const { n, pos } = this;
    if (!n) return out;
    const c = [0, 0, 0];
    for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) c[a]! += pos[i * 3 + a]! / n;
    let radius = 1e-3;
    for (let i = 0; i < n; i++) radius = Math.max(radius, Math.hypot(pos[i * 3]! - c[0]!, pos[i * 3 + 1]! - c[1]!, pos[i * 3 + 2]! - c[2]!));
    for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) out[i * 3 + a] = ((pos[i * 3 + a]! - c[a]!) * 1.25) / radius;
    return out;
  }
}

// The finished layout in one call.
export function layoutGraph(graph: LayoutGraph): Float32Array {
  const layout = new ForceLayout(graph);
  layout.step(layout.steps);
  return layout.write(new Float32Array(graph.nodes.length * 3));
}
