// Force layout in 3D for the graph view. Pure, so it runs under bun test.
// Small graphs use exact pairwise repulsion; larger ones a Barnes-Hut octree, because the O(n^2) loop
// froze the page for about 30 s on a 10k node graph and still stopped long before the layout settled.

export interface LayoutNode {
  degree: number;
  group: number; // hyperedge group, -1 for none
}
export interface LayoutGraph {
  nodes: LayoutNode[];
  edges: { source: number; target: number }[];
}

const REPULSION = 0.0018;
// Linear pull of every node towards the centre, and of a group's members towards their centroid.
const CENTRE_PULL = 0.003;
const GROUP_PULL = 0.02;
// Up to this many nodes the exact loop is fast enough and keeps small layouts as they were.
export const EXACT_LIMIT = 1000;
// Barnes-Hut opening angle: a cell this small relative to its distance counts as one body.
const THETA = 0.9;

export function layoutSteps(n: number): number {
  if (n > EXACT_LIMIT) return n > 20000 ? 120 : n > 5000 ? 180 : 240;
  return n > 600 ? 260 : 420;
}

export function layoutGraph(graph: LayoutGraph): Float32Array {
  const n = graph.nodes.length;
  const pos = new Float32Array(n * 3);
  if (!n) return pos;
  let seed = 7;
  const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  // Islands: nodes joined by a link or a shared group. Each island starts packed around its own spot, so
  // islands never have to pass through each other to separate; a single random cloud stayed tangled.
  const islandOf = islands(graph);
  const islandCount = islandOf.reduce((m, k) => Math.max(m, k + 1), 0);
  const islandSize = new Int32Array(islandCount);
  for (const k of islandOf) islandSize[k]!++;
  // Where repulsion and the pull to the centre balance, the graph's radius grows with the cube root of n.
  const settled = Math.cbrt((REPULSION * n) / CENTRE_PULL);
  const spots = new Float32Array(islandCount * 3);
  for (let k = 0; k < islandCount; k++) {
    // Uniform in a ball: a random direction and the cube root of a uniform radius.
    const u = rand() * 2 - 1;
    const phi = rand() * Math.PI * 2;
    const r = Math.cbrt(rand()) * settled * 0.7;
    const s = Math.sqrt(1 - u * u);
    spots[k * 3] = Math.cos(phi) * s * r;
    spots[k * 3 + 1] = u * r;
    spots[k * 3 + 2] = Math.sin(phi) * s * r;
  }
  for (let i = 0; i < n; i++) {
    const k = islandOf[i]!;
    const spread = 0.25 * Math.cbrt(islandSize[k]!);
    for (let a = 0; a < 3; a++) pos[i * 3 + a] = spots[k * 3 + a]! + (rand() - 0.5) * spread;
  }
  // A group pulls its members towards their own centroid, so it reads as a cluster inside its island.
  const groupIds = new Map<number, number>();
  for (const node of graph.nodes) if (node.group >= 0 && !groupIds.has(node.group)) groupIds.set(node.group, groupIds.size);
  const groupOf = Int32Array.from(graph.nodes, (node) => groupIds.get(node.group) ?? -1);
  const groupSum = new Float32Array(groupIds.size * 4);
  const degree = graph.nodes.map((node) => node.degree);
  const steps = layoutSteps(n);
  const disp = new Float32Array(n * 3);
  const tree = n > EXACT_LIMIT ? new Octree(n) : null;
  const maxStep = 0.02 * Math.max(1, settled / 5);
  for (let iter = 0; iter < steps; iter++) {
    const step = maxStep * (1 - iter / steps) + 0.0006;
    disp.fill(0);
    groupSum.fill(0);
    for (let i = 0; i < n; i++) {
      const g = groupOf[i]!;
      if (g < 0) continue;
      for (let a = 0; a < 3; a++) groupSum[g * 4 + a]! += pos[i * 3 + a]!;
      groupSum[g * 4 + 3]!++;
    }
    if (tree) tree.repel(pos, disp, rand);
    else repelExact(pos, disp, n, rand);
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
      for (let a = 0; a < 3; a++) disp[i * 3 + a]! -= pos[i * 3 + a]! * CENTRE_PULL;
      const g = groupOf[i]!;
      if (g >= 0) {
        const m = groupSum[g * 4 + 3]!;
        for (let a = 0; a < 3; a++) disp[i * 3 + a]! += (groupSum[g * 4 + a]! / m - pos[i * 3 + a]!) * GROUP_PULL;
      }
      const l = Math.hypot(disp[i * 3]!, disp[i * 3 + 1]!, disp[i * 3 + 2]!) || 1;
      const k = Math.min(l, step) / l;
      pos[i * 3]! += disp[i * 3]! * k;
      pos[i * 3 + 1]! += disp[i * 3 + 1]! * k;
      pos[i * 3 + 2]! += disp[i * 3 + 2]! * k;
    }
  }
  // Centre and scale to a fixed radius, so one camera distance fits every graph.
  const c = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) c[a]! += pos[i * 3 + a]! / n;
  let radius = 1e-3;
  for (let i = 0; i < n; i++) radius = Math.max(radius, Math.hypot(pos[i * 3]! - c[0]!, pos[i * 3 + 1]! - c[1]!, pos[i * 3 + 2]! - c[2]!));
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) pos[i * 3 + a] = ((pos[i * 3 + a]! - c[a]!) * 1.25) / radius;
  return pos;
}

// Connected components, with a hyperedge group counted as linking its members. Returns an island index per node.
export function islands(graph: LayoutGraph): Int32Array {
  const n = graph.nodes.length;
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const join = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  for (const e of graph.edges) if (e.source >= 0 && e.source < n && e.target >= 0 && e.target < n) join(e.source, e.target);
  const firstInGroup = new Map<number, number>();
  graph.nodes.forEach((node, i) => {
    if (node.group < 0) return;
    const first = firstInGroup.get(node.group);
    if (first === undefined) firstInGroup.set(node.group, i);
    else join(first, i);
  });
  const index = new Map<number, number>();
  return Int32Array.from({ length: n }, (_, i) => {
    const root = find(i);
    if (!index.has(root)) index.set(root, index.size);
    return index.get(root)!;
  });
}

function repelExact(pos: Float32Array, disp: Float32Array, n: number, rand: () => number) {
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
      const f = REPULSION / (d2 * Math.sqrt(d2));
      disp[i * 3]! += dx * f;
      disp[i * 3 + 1]! += dy * f;
      disp[i * 3 + 2]! += dz * f;
      disp[j * 3]! -= dx * f;
      disp[j * 3 + 1]! -= dy * f;
      disp[j * 3 + 2]! -= dz * f;
    }
  }
}

// Octree in flat typed arrays, rebuilt every step. A cell holds its centre of mass, its mass (node count)
// and either eight children or, as a leaf, one node. Nodes that land on the same spot share a leaf.
class Octree {
  private cap: number;
  private child: Int32Array; // 8 per cell, -1 empty
  private body: Int32Array; // leaf node index, -1 internal or empty
  private mass: Float32Array;
  private com: Float32Array; // 3 per cell
  private box: Float32Array; // centre xyz and half size per cell
  private count = 0;
  private stack: Int32Array;

  constructor(n: number) {
    this.cap = n * 4 + 16;
    this.child = new Int32Array(this.cap * 8);
    this.body = new Int32Array(this.cap);
    this.mass = new Float32Array(this.cap);
    this.com = new Float32Array(this.cap * 3);
    this.box = new Float32Array(this.cap * 4);
    this.stack = new Int32Array(this.cap);
  }

  private grow() {
    const cap = this.cap * 2;
    const extend = <T extends Int32Array | Float32Array>(a: T, k: number, fill?: number): T => {
      const b = new (a.constructor as { new (n: number): T })(cap * k);
      if (fill !== undefined) b.fill(fill);
      b.set(a);
      return b;
    };
    this.child = extend(this.child, 8, -1);
    this.body = extend(this.body, 1, -1);
    this.mass = extend(this.mass, 1);
    this.com = extend(this.com, 3);
    this.box = extend(this.box, 4);
    this.stack = extend(this.stack, 1);
    this.cap = cap;
  }

  private cell(x: number, y: number, z: number, h: number): number {
    if (this.count >= this.cap) this.grow();
    const c = this.count++;
    this.child.fill(-1, c * 8, c * 8 + 8);
    this.body[c] = -1;
    this.mass[c] = 0;
    this.com[c * 3] = this.com[c * 3 + 1] = this.com[c * 3 + 2] = 0;
    this.box[c * 4] = x;
    this.box[c * 4 + 1] = y;
    this.box[c * 4 + 2] = z;
    this.box[c * 4 + 3] = h;
    return c;
  }

  private octant(c: number, x: number, y: number, z: number): number {
    return (x >= this.box[c * 4]! ? 1 : 0) | (y >= this.box[c * 4 + 1]! ? 2 : 0) | (z >= this.box[c * 4 + 2]! ? 4 : 0);
  }

  private childCell(c: number, o: number): number {
    const h = this.box[c * 4 + 3]! / 2;
    return this.cell(
      this.box[c * 4]! + (o & 1 ? h : -h),
      this.box[c * 4 + 1]! + (o & 2 ? h : -h),
      this.box[c * 4 + 2]! + (o & 4 ? h : -h),
      h,
    );
  }

  private build(pos: Float32Array) {
    const n = pos.length / 3;
    let lo = [Infinity, Infinity, Infinity];
    let hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++)
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a]!, pos[i * 3 + a]!);
        hi[a] = Math.max(hi[a]!, pos[i * 3 + a]!);
      }
    const half = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) / 2 + 1e-3;
    this.count = 0;
    const root = this.cell((lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2, half);
    for (let i = 0; i < n; i++) this.insert(root, i, pos);
    // Mass and centre of mass, children before parents: cells are created after their parent.
    for (let c = this.count - 1; c >= 0; c--) {
      const b = this.body[c]!;
      if (b >= 0) continue;
      let m = 0, x = 0, y = 0, z = 0;
      for (let o = 0; o < 8; o++) {
        const k = this.child[c * 8 + o]!;
        if (k < 0) continue;
        const mk = this.mass[k]!;
        m += mk;
        x += this.com[k * 3]! * mk;
        y += this.com[k * 3 + 1]! * mk;
        z += this.com[k * 3 + 2]! * mk;
      }
      this.mass[c] = m;
      if (m > 0) {
        this.com[c * 3] = x / m;
        this.com[c * 3 + 1] = y / m;
        this.com[c * 3 + 2] = z / m;
      }
    }
  }

  private insert(root: number, i: number, pos: Float32Array) {
    const x = pos[i * 3]!, y = pos[i * 3 + 1]!, z = pos[i * 3 + 2]!;
    let c = root;
    for (;;) {
      const b = this.body[c]!;
      if (b >= 0) {
        const bx = pos[b * 3]!, by = pos[b * 3 + 1]!, bz = pos[b * 3 + 2]!;
        // The same spot, or a cell too small to split: the leaf just gets heavier.
        if (this.box[c * 4 + 3]! < 1e-5 || (bx === x && by === y && bz === z)) {
          const m = this.mass[c]! + 1;
          this.com[c * 3] = (this.com[c * 3]! * (m - 1) + x) / m;
          this.com[c * 3 + 1] = (this.com[c * 3 + 1]! * (m - 1) + y) / m;
          this.com[c * 3 + 2] = (this.com[c * 3 + 2]! * (m - 1) + z) / m;
          this.mass[c] = m;
          return;
        }
        // Push the resident body one level down and keep descending.
        const leafMass = this.mass[c]!;
        const lx = this.com[c * 3]!, ly = this.com[c * 3 + 1]!, lz = this.com[c * 3 + 2]!;
        this.body[c] = -1;
        const o = this.octant(c, bx, by, bz);
        const k = this.childCell(c, o);
        this.child[c * 8 + o] = k;
        this.body[k] = b;
        this.mass[k] = leafMass;
        this.com[k * 3] = lx;
        this.com[k * 3 + 1] = ly;
        this.com[k * 3 + 2] = lz;
        continue;
      }
      const o = this.octant(c, x, y, z);
      const k = this.child[c * 8 + o]!;
      if (k >= 0) {
        c = k;
        continue;
      }
      // An empty root or an empty octant takes the node as a leaf.
      const leaf = c === root && this.mass[c] === 0 && !this.hasChildren(c) ? c : this.childCell(c, o);
      if (leaf !== c) this.child[c * 8 + o] = leaf;
      this.body[leaf] = i;
      this.mass[leaf] = 1;
      this.com[leaf * 3] = x;
      this.com[leaf * 3 + 1] = y;
      this.com[leaf * 3 + 2] = z;
      return;
    }
  }

  private hasChildren(c: number): boolean {
    for (let o = 0; o < 8; o++) if (this.child[c * 8 + o]! >= 0) return true;
    return false;
  }

  repel(pos: Float32Array, disp: Float32Array, rand: () => number) {
    this.build(pos);
    const n = pos.length / 3;
    const theta2 = THETA * THETA;
    for (let i = 0; i < n; i++) {
      const x = pos[i * 3]!, y = pos[i * 3 + 1]!, z = pos[i * 3 + 2]!;
      let fx = 0, fy = 0, fz = 0;
      let top = 0;
      this.stack[top++] = 0;
      while (top) {
        const c = this.stack[--top]!;
        const m = this.mass[c]!;
        if (!m) continue;
        let dx = x - this.com[c * 3]!;
        let dy = y - this.com[c * 3 + 1]!;
        let dz = z - this.com[c * 3 + 2]!;
        let d2 = dx * dx + dy * dy + dz * dz;
        const b = this.body[c]!;
        const size = this.box[c * 4 + 3]! * 2;
        if (b >= 0 || size * size < theta2 * d2) {
          // A leaf holding this node itself pushes only with the other nodes stacked on the same spot.
          const self = b === i ? 1 : 0;
          const other = m - self;
          if (other <= 0) continue;
          if (d2 < 1e-4) {
            dx = (rand() - 0.5) * 0.01;
            dy = (rand() - 0.5) * 0.01;
            dz = (rand() - 0.5) * 0.01;
            d2 = 1e-4;
          }
          const f = (REPULSION * other) / (d2 * Math.sqrt(d2));
          fx += dx * f;
          fy += dy * f;
          fz += dz * f;
          continue;
        }
        for (let o = 0; o < 8; o++) {
          const k = this.child[c * 8 + o]!;
          if (k >= 0) this.stack[top++] = k;
        }
      }
      disp[i * 3]! += fx;
      disp[i * 3 + 1]! += fy;
      disp[i * 3 + 2]! += fz;
    }
  }
}

export interface DensityStyle {
  // Multiplies every node size; 1 up to a few hundred nodes.
  nodeScale: number;
  // Smallest node on screen, in device pixels.
  minPixels: number;
  // Multiplies the resting edge alpha; thousands of faint lines otherwise add up to a grey fog.
  edgeScale: number;
  // How much the far side of the graph fades, 0 to 1. A depth cue that dense graphs need most.
  fog: number;
}

// The layout always fills the same sphere, so the space per node shrinks with the cube root of the count.
export function densityStyle(nodes: number, edges: number): DensityStyle {
  const nodeScale = Math.min(1, Math.max(0.3, Math.cbrt(500 / Math.max(1, nodes))));
  return {
    nodeScale,
    minPixels: Math.max(2, 4 * nodeScale),
    edgeScale: Math.min(1, Math.max(0.35, Math.sqrt(1500 / Math.max(1, edges)))),
    fog: nodes > 2000 ? 0.55 : nodes > 500 ? 0.4 : 0.25,
  };
}
