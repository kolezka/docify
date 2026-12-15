// WebGL2 graph renderer: shaped points and lines in 3D, with a camera that orbits, pans, zooms and flies.
// It draws on demand. A frame loop runs only while something moves (a camera flight, an orbit flick, a fade,
// a held key, auto-rotate, the layout settling) and stops again, so an idle graph costs nothing.
// Motion is short and any input cancels it; with "reduce motion" set, the camera jumps and nothing fades.
// No library: the page's CSP allows only bundled scripts, and the graphs are a few hundred nodes.
// The layout, hop and label logic lives in pure modules (graph-layout.ts, graph-hops.ts, graph-labels.ts).

import {
  boundingSphere,
  cloneCamera,
  DEFAULT_CAMERA,
  ease,
  fitSphere,
  fly,
  mixCamera,
  orbit,
  pan,
  releaseSpin,
  stepSpin,
  trackVelocity,
  viewProjection,
  zoomAt,
  type Camera,
  type DragVelocity,
  type Spin,
} from "./graph-camera.ts";
import { drawOrder, fogAmount, fogRange, FOG_EDGE, FOG_NODE, neighbourLists, nodeSize, reachCounts, styleTargets } from "./graph-hops.ts";
import { createLayout, type ForceLayout } from "./graph-layout.ts";

export { layoutGraph } from "./graph-layout.ts";

export interface RenderNode {
  type: string; // document | concept | code
  degree: number;
  group: number; // hyperedge group, -1 for none
  grounded: boolean;
}
export interface RenderGraph {
  nodes: RenderNode[];
  edges: { source: number; target: number }[];
}
export type Theme = "light" | "dark";

export interface GraphRendererOptions {
  theme: Theme;
  onSelect?: (index: number) => void;
  onHover?: (index: number) => void;
  // Called after each frame with projected screen positions: x, y, depth, visible (1/0) per node.
  onFrame?: (screen: Float32Array) => void;
}

// One node as drawn in the last frame, in CSS pixels relative to the canvas.
export interface ProjectedNode {
  x: number;
  y: number;
  // Clip w: distance along the view axis.
  depth: number;
  // Radius of the drawn shape.
  radius: number;
  // Depth fog, 0 near to 1 far.
  fog: number;
  visible: boolean;
}

// Each type has a shape as well as a colour, so the type never rests on colour alone.
// The index is the shader's shape code: 0 rounded square, 1 circle, 2 diamond. Unknown types draw as documents.
const TYPES = ["document", "concept", "code"];
const TYPE_VARS = ["--hig-node-document", "--hig-node-concept", "--hig-node-code"];

type Rgb = [number, number, number];
interface Palette {
  types: Rgb[];
  canvas: Rgb;
  edge: Rgb;
  accent: Rgb;
  hover: Rgb;
}

// Colours come from the theme tokens in app.css. A 1px 2D canvas resolves any CSS colour, oklch included.
function readPalette(): Palette {
  const style = getComputedStyle(document.documentElement);
  const probe = document.createElement("canvas");
  probe.width = probe.height = 1;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  const rgb = (names: string[], fallback: Rgb): Rgb => {
    const value = names.map((name) => style.getPropertyValue(name).trim()).find(Boolean);
    if (!ctx || !value) return fallback;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000";
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0]! / 255, d[1]! / 255, d[2]! / 255];
  };
  return {
    types: TYPE_VARS.map((name) => rgb([name], [0.5, 0.5, 0.5])),
    // The panel behind the canvas; fog and dimming mix towards it.
    canvas: rgb(["--graph-canvas", "--hig-surface"], [1, 1, 1]),
    edge: rgb(["--graph-edge", "--hig-label"], [0.1, 0.1, 0.12]),
    accent: rgb(["--hig-accent-text"], [0, 0.38, 0.84]),
    hover: rgb(["--hig-label2"], [0.4, 0.4, 0.41]),
  };
}

// The canvas is transparent so the panel behind it shows through; every shader writes premultiplied colour.
// uFade is the entrance fade. aMark draws a ring around a node the search or a group highlights.
// uFog is where fog starts and ends along the view axis (clip w): colour moves towards the canvas.
const POINT_VS = `#version 300 es
in vec3 aPos; in float aSize; in vec3 aFill; in vec3 aStroke; in float aAlpha; in float aHollow; in float aShape; in float aMark; in float aDim;
uniform mat4 uVP; uniform float uScale; uniform vec2 uFog; uniform float uDpr; uniform vec3 uCanvas; uniform float uFogMix;
out vec3 vFill; out vec3 vStroke; out float vAlpha; out float vHollow; out float vMark; out float vGrow; out float vPx; out float vFlat; flat out int vShape;
void main() {
  vec4 clip = uVP * vec4(aPos, 1.0);
  gl_Position = clip;
  float marked = step(0.001, aMark);
  float size = clamp(aSize * uScale / max(clip.w, 0.05), (3.0 + 3.0 * marked) * uDpr, 46.0 * uDpr);
  vGrow = 1.0 + 0.4 * marked;
  gl_PointSize = size * vGrow;
  vFlat = clamp(aDim, 0.0, 1.0);
  float fog = smoothstep(uFog.x, uFog.y, clip.w) * uFogMix;
  vFill = mix(aFill, uCanvas, fog);
  vStroke = mix(aStroke, uCanvas, fog);
  vAlpha = aAlpha; vHollow = aHollow; vMark = aMark; vPx = size; vShape = int(aShape + 0.5);
}`;
const POINT_FS = `#version 300 es
precision highp float;
in vec3 vFill; in vec3 vStroke; in float vAlpha; in float vHollow; in float vMark; in float vGrow; in float vPx; in float vFlat; flat in int vShape;
uniform vec3 uMark; uniform float uFade; uniform float uDark;
out vec4 outColor;
void main() {
  vec2 p = (gl_PointCoord * 2.0 - 1.0) * vGrow;
  vec2 q = abs(p);
  float d;
  if (vShape == 1) d = length(p) - 0.8;
  else if (vShape == 2) d = (q.x + q.y) * 0.7071 - 0.66;
  else d = length(max(q - 0.52, 0.0)) + min(max(q.x, q.y) - 0.52, 0.0) - 0.18;
  float w = max(fwidth(d), 1e-3);
  float cover = 1.0 - smoothstep(-w, w, d);
  // Light from the upper left: a sphere term for circles, a gentle slope for the flat shapes.
  vec3 L = normalize(vec3(-0.45, 0.6, 0.66));
  vec2 s = p / 0.8;
  float shade;
  if (vShape == 1) { vec3 nrm = vec3(s.x, -s.y, sqrt(max(0.0, 1.0 - dot(s, s)))); shade = 0.8 + 0.28 * max(dot(nrm, L), 0.0); }
  else shade = 0.97 + 0.09 * (-s.x * 0.55 - s.y * 0.75);
  // Dimmed nodes go flat: shading on a pale fill reads as a highlight and pulls the eye.
  float lit = (1.0 - vHollow) * (1.0 - vFlat);
  vec3 col = vFill * mix(1.0, shade, lit);
  // Rim of about one device pixel, darker than the fill; hollow nodes get a stroke of the type colour instead.
  float rimW = max(1.2 * 2.0 / max(vPx, 1.0), 0.06);
  float rim = smoothstep(-rimW - w, -rimW + w, d);
  if (vHollow > 0.5) { float sw = max(1.6 * 2.0 / max(vPx, 1.0), 0.14); col = mix(col, vStroke, smoothstep(-sw - w, -sw + w, d)); }
  else col = mix(col, col * (uDark > 0.5 ? 0.62 : 0.74), rim * 0.85 * (1.0 - vFlat));
  float a = cover * vAlpha;
  vec3 c = col * a;
  if (vMark > 0.001) {
    float rd = abs(length(p) - 1.08) - 0.06;
    float rw = max(fwidth(rd), 1e-3);
    float ra = (1.0 - smoothstep(-rw, rw, rd)) * vMark * 0.9;
    c = c * (1.0 - ra) + uMark * ra;
    a = a * (1.0 - ra) + ra;
  }
  if (a <= 0.002) discard;
  outColor = vec4(c, a) * uFade;
}`;
// Far links keep at least 1 - uFogEdge of their alpha, so far structure fades but stays visible.
const LINE_VS = `#version 300 es
in vec3 aPos; in vec4 aColor; uniform mat4 uVP; uniform vec2 uFog; uniform float uFogEdge; out vec4 vColor;
void main() {
  vec4 clip = uVP * vec4(aPos, 1.0);
  gl_Position = clip;
  float fog = smoothstep(uFog.x, uFog.y, clip.w);
  vColor = vec4(aColor.rgb, aColor.a * (1.0 - uFogEdge * fog));
}`;
const LINE_FS = `#version 300 es
precision highp float;
in vec4 vColor; uniform float uFade; out vec4 outColor;
void main() { float a = vColor.a * uFade; outColor = vec4(vColor.rgb * a, a); }`;
const RING_VS = `#version 300 es
uniform vec3 uPos; uniform float uSize; uniform mat4 uVP; uniform float uScale;
void main() { vec4 clip = uVP * vec4(uPos, 1.0); gl_Position = clip; gl_PointSize = clamp(uSize * uScale / max(clip.w, 0.05), 8.0, 110.0); }`;
const RING_FS = `#version 300 es
precision highp float;
uniform vec3 uColor; uniform float uStyle; uniform float uFade; out vec4 outColor;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float w = fwidth(r);
  float a = (uStyle < 0.5 ? (1.0 - smoothstep(0.06 - w, 0.06 + w, abs(r - 0.8))) : smoothstep(1.0, 0.2, r) * 0.28) * uFade;
  if (a <= 0.003) discard;
  outColor = vec4(uColor * a, a);
}`;

function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const program = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`shader: ${gl.getShaderInfoLog(shader)}`);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`program: ${gl.getProgramInfoLog(program)}`);
  return program;
}

const mix3 = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// Durations in ms. Short, so nobody waits for the camera; any input cancels a flight or a flick.
const FLY_MS = 480;
const ZOOM_MS = 180;
const INTRO_MS = 800;
// The layout settles on screen over about this many frames; a large graph takes longer, since each frame
// spends at most LAYOUT_BUDGET_MS on it so the page stays responsive.
const LAYOUT_FRAMES = 90;
const LAYOUT_BUDGET_MS = 10;
const RING_MS = 260;
// Time constant of highlight fades.
const FADE_MS = 70;
// Auto-rotate: one turn takes about a minute.
const ROTATE_SPEED = 0.0001;
// A hovered node grows by this much.
const HOVER_GROW = 1.3;
const FLY_KEYS = ["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
// Per-node style, interleaved: size, fill rgb, stroke rgb, alpha, hollow, shape, mark, dim.
const NF = 12;

export class GraphRenderer {
  readonly positions: Float32Array;
  // Per node, after each frame: x, y (CSS pixels), depth, visible (1/0).
  readonly screen: Float32Array;
  // Per node, after each frame: depth fog 0..1.
  readonly fog: Float32Array;
  private gl: WebGL2RenderingContext;
  private n: number;
  private theme: Theme;
  private palette: Palette;
  private selected = -1;
  private hovered = -1;
  private camera: Camera = cloneCamera(DEFAULT_CAMERA);
  private flight: { from: Camera; to: Camera; start: number; ms: number } | null = null;
  private spin: Spin | null = null;
  private frame = 0;
  private lastTime = 0;
  private introStart = -1;
  private ringStart = -1;
  private autoRotate = false;
  private dragging = false;
  private keys = new Set<string>();
  private shift = false;
  private motion: MediaQueryList;
  private sizes: Float32Array;
  private neighbours: number[][];
  private hidden: Uint8Array;
  private highlight: Uint8Array | null = null;
  private hopNow: Uint8Array | null = null;
  private litNodes: Uint8Array | null = null;
  private litEdges: number[] = [];
  // Style now and where it is heading: node alpha, mix into the canvas, match ring, edge alpha and accent.
  private fading = true;
  private alphaNow: Float32Array;
  private alphaTo: Float32Array;
  private dimNow: Float32Array;
  private dimTo: Float32Array;
  private markNow: Float32Array;
  private markTo: Float32Array;
  private edgeNow: Float32Array;
  private edgeTo: Float32Array;
  private accentNow: Float32Array;
  private accentTo: Float32Array;
  private programs: { point: WebGLProgram; line: WebGLProgram; ring: WebGLProgram };
  private buffers: { style: WebGLBuffer; order: WebGLBuffer; edgeColor: WebGLBuffer; edgeOrder: WebGLBuffer };
  private vaos: { point: WebGLVertexArrayObject; line: WebGLVertexArrayObject; ring: WebGLVertexArrayObject };
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  private edgeCount: number;
  private edgeSplit = 0;
  private layout: ForceLayout | null;
  private edgePos: Float32Array;
  private posBuffers: { point: WebGLBuffer; edge: WebGLBuffer };
  private scale = 1;
  private dpr = 1;
  private cleanup: (() => void)[] = [];

  constructor(
    private canvas: HTMLCanvasElement,
    private graph: RenderGraph,
    private options: GraphRendererOptions,
  ) {
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: true, premultipliedAlpha: true });
    if (!gl) throw new Error("This browser cannot create a WebGL2 context.");
    this.gl = gl;
    this.n = graph.nodes.length;
    this.theme = options.theme;
    this.palette = readPalette();
    this.motion = matchMedia("(prefers-reduced-motion: reduce)");
    // The layout runs a few steps per frame and is drawn as it settles; with reduced motion it finishes here.
    const layout = createLayout(graph);
    if (this.still) layout.step(layout.steps);
    this.layout = layout.done ? null : layout;
    this.positions = layout.write(new Float32Array(this.n * 3));
    this.screen = new Float32Array(this.n * 4);
    this.fog = new Float32Array(this.n);
    this.sizes = new Float32Array(graph.nodes.map((node) => nodeSize(node.degree)));
    this.neighbours = neighbourLists(this.n, graph.edges);
    this.edgeCount = graph.edges.length;
    this.hidden = new Uint8Array(this.n);
    this.alphaNow = new Float32Array(this.n);
    this.alphaTo = new Float32Array(this.n);
    this.dimNow = new Float32Array(this.n);
    this.dimTo = new Float32Array(this.n);
    this.markNow = new Float32Array(this.n);
    this.markTo = new Float32Array(this.n);
    this.edgeNow = new Float32Array(this.edgeCount);
    this.edgeTo = new Float32Array(this.edgeCount);
    this.accentNow = new Float32Array(this.edgeCount);
    this.accentTo = new Float32Array(this.edgeCount);
    this.programs = { point: compile(gl, POINT_VS, POINT_FS), line: compile(gl, LINE_VS, LINE_FS), ring: compile(gl, RING_VS, RING_FS) };

    const buffer = (data: AllowSharedBufferSource, usage: number, target: number = gl.ARRAY_BUFFER) => {
      const b = gl.createBuffer()!;
      gl.bindBuffer(target, b);
      gl.bufferData(target, data, usage);
      return b;
    };
    const attribute = (program: WebGLProgram, name: string, size: number, stride = 0, offset = 0) => {
      const loc = gl.getAttribLocation(program, name);
      if (loc < 0) return;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
    };

    const point = gl.createVertexArray()!;
    gl.bindVertexArray(point);
    const posUsage = this.layout ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW;
    const pointPos = buffer(this.positions, posUsage);
    attribute(this.programs.point, "aPos", 3);
    const style = buffer(new Float32Array(this.n * NF), gl.DYNAMIC_DRAW);
    const fields: [string, number, number][] = [["aSize", 1, 0], ["aFill", 3, 1], ["aStroke", 3, 4], ["aAlpha", 1, 7], ["aHollow", 1, 8], ["aShape", 1, 9], ["aMark", 1, 10], ["aDim", 1, 11]];
    for (const [name, size, offset] of fields) attribute(this.programs.point, name, size, NF * 4, offset * 4);
    const order = buffer(new Uint32Array(this.n), gl.DYNAMIC_DRAW, gl.ELEMENT_ARRAY_BUFFER);

    this.edgePos = new Float32Array(this.edgeCount * 6);
    this.fillEdgePositions();
    const line = gl.createVertexArray()!;
    gl.bindVertexArray(line);
    const edgePos = buffer(this.edgePos, posUsage);
    attribute(this.programs.line, "aPos", 3);
    const edgeColor = buffer(new Float32Array(this.edgeCount * 8), gl.DYNAMIC_DRAW);
    attribute(this.programs.line, "aColor", 4);
    const edgeOrder = buffer(new Uint32Array(this.edgeCount * 2), gl.DYNAMIC_DRAW, gl.ELEMENT_ARRAY_BUFFER);
    const ring = gl.createVertexArray()!;
    gl.bindVertexArray(null);

    this.vaos = { point, line, ring };
    this.buffers = { style, order, edgeColor, edgeOrder };
    this.posBuffers = { point: pointPos, edge: edgePos };
    this.restyle();
    // The first frame shows the settled style; only later changes fade.
    this.alphaNow.set(this.alphaTo);
    this.dimNow.set(this.dimTo);
    this.markNow.set(this.markTo);
    this.edgeNow.set(this.edgeTo);
    this.accentNow.set(this.accentTo);
    // Entrance: the graph fades in while the camera settles into the default view.
    if (!this.still) {
      this.camera = { ...cloneCamera(DEFAULT_CAMERA), yaw: DEFAULT_CAMERA.yaw - 0.55, dist: DEFAULT_CAMERA.dist * 1.25 };
      this.flyTo(DEFAULT_CAMERA, INTRO_MS);
      this.introStart = 0;
    }
    this.bindInput();
    this.invalidate();
  }

  // True when the system asks for reduced motion: the camera jumps and nothing fades or keeps turning.
  private get still(): boolean {
    return this.motion.matches;
  }

  private get aspect(): number {
    const rect = this.canvas.getBoundingClientRect();
    return rect.width / Math.max(1, rect.height);
  }

  // Re-reads the colour tokens as well, since they switch with the theme.
  setTheme(theme: Theme) {
    this.theme = theme;
    this.palette = readPalette();
    this.restyle();
  }

  // Selects a node; with `center` the camera flies to it and moves in if it is far away.
  select(index: number, { center = true } = {}) {
    if (index !== this.selected && index >= 0) this.ringStart = 0;
    this.selected = index;
    if (center && index >= 0) {
      const base = this.flight?.to ?? this.camera;
      const p = this.positions;
      this.flyTo({ ...base, target: [p[index * 3]!, p[index * 3 + 1]!, p[index * 3 + 2]!], dist: Math.min(base.dist, 1.4) });
    }
    this.restyle();
  }

  // Marks a set of nodes (search matches, a group) and dims the rest; null clears it.
  setHighlight(indices: readonly number[] | null) {
    if (!indices) this.highlight = null;
    else {
      this.highlight = new Uint8Array(this.n);
      for (const i of indices) if (i >= 0 && i < this.n) this.highlight[i] = 1;
    }
    this.restyle();
  }

  // Hides nodes, with their links, by a per-node flag. A hidden selection or hover is dropped.
  setHidden(hidden: ArrayLike<boolean | number>) {
    for (let i = 0; i < this.n; i++) this.hidden[i] = hidden[i] ? 1 : 0;
    if (this.hovered >= 0 && this.hidden[this.hovered]) this.hovered = -1;
    this.restyle();
  }

  // Moves the camera so these nodes fill the view; without a list, every node that is not hidden.
  frameNodes(indices?: readonly number[]) {
    const ids = (indices ?? Array.from({ length: this.n }, (_, i) => i)).filter((i) => !this.hidden[i]);
    if (!ids.length) return;
    const { centre, radius } = boundingSphere(this.positions, ids);
    this.flyTo(fitSphere(this.flight?.to ?? this.camera, centre, radius, this.aspect));
  }

  // Zooms on the middle of the view; factor below 1 moves in.
  zoomBy(factor: number) {
    this.flyTo(zoomAt(this.flight?.to ?? this.camera, factor, 0, 0, this.aspect), ZOOM_MS);
  }

  resetCamera() {
    this.flyTo(DEFAULT_CAMERA);
  }

  setAutoRotate(on: boolean) {
    this.autoRotate = on;
    this.invalidate();
  }

  // Hops from the hovered node, else the selection, as last styled (255 beyond 3); null without either.
  hops(): Uint8Array | null {
    return this.hopNow;
  }

  // Nodes within 2 and within 3 links of `index`, not counting itself or walking through hidden nodes.
  reach(index: number): { two: number; three: number } | null {
    if (index < 0 || index >= this.n) return null;
    return reachCounts(this.neighbours, index, this.hidden);
  }

  // Radius of the drawn shape of node `index` in CSS pixels, as of the last frame.
  nodeRadius(index: number): number {
    const grow = index === this.hovered ? HOVER_GROW : 1;
    const px = Math.min(46 * this.dpr, Math.max(3 * this.dpr, (this.sizes[index]! * grow * this.scale) / Math.max(this.screen[index * 4 + 2]!, 0.05)));
    return (px / this.dpr) * 0.4;
  }

  // Node `index` as drawn in the last frame, for placing labels (graph-labels.ts) and tooltips.
  projected(index: number): ProjectedNode {
    return {
      x: this.screen[index * 4]!,
      y: this.screen[index * 4 + 1]!,
      depth: this.screen[index * 4 + 2]!,
      radius: this.nodeRadius(index),
      fog: this.fog[index]!,
      visible: !!this.screen[index * 4 + 3],
    };
  }

  // Draws on the next animation frame. The loop keeps going only while something moves.
  invalidate() {
    if (this.frame) return;
    this.frame = requestAnimationFrame((now) => {
      this.frame = 0;
      this.tick(now);
    });
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    for (const fn of this.cleanup) fn();
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private flyTo(to: Camera, ms = FLY_MS) {
    this.spin = null;
    if (this.still || ms <= 0) {
      this.flight = null;
      this.camera = cloneCamera(to);
    } else {
      // start 0 means "the next frame"; the frame clock is not known here.
      this.flight = { from: cloneCamera(this.camera), to: cloneCamera(to), start: 0, ms };
    }
    this.invalidate();
  }

  // Target style for the selection, hover, highlight and hidden types (graph-hops.ts).
  private restyle() {
    const t = styleTargets({
      neighbours: this.neighbours,
      edges: this.graph.edges,
      hidden: this.hidden,
      hovered: this.hovered,
      selected: this.selected,
      highlight: this.highlight,
      dark: this.theme === "dark",
    });
    this.hopNow = t.hops;
    this.litNodes = t.lit;
    this.litEdges = t.litEdges;
    this.alphaTo.set(t.alpha);
    this.dimTo.set(t.dim);
    this.markTo.set(t.mark);
    this.edgeTo.set(t.edgeAlpha);
    this.accentTo.set(t.edgeAccent);
    this.fading = true;
    this.invalidate();
  }

  // Moves the style towards its target and uploads it. Returns true while it is still moving.
  private stepStyle(dt: number): boolean {
    const k = this.still ? 1 : 1 - Math.exp(-dt / FADE_MS);
    let moving = false;
    const step = (now: Float32Array, to: Float32Array) => {
      for (let i = 0; i < now.length; i++) {
        const d = to[i]! - now[i]!;
        if (Math.abs(d) < 0.004) now[i] = to[i]!;
        else {
          now[i] = now[i]! + d * k;
          moving = true;
        }
      }
    };
    step(this.alphaNow, this.alphaTo);
    step(this.dimNow, this.dimTo);
    step(this.markNow, this.markTo);
    step(this.edgeNow, this.edgeTo);
    step(this.accentNow, this.accentTo);

    const gl = this.gl;
    const C = this.palette;
    const dark = this.theme === "dark";
    const data = new Float32Array(this.n * NF);
    this.graph.nodes.forEach((node, i) => {
      const shape = Math.max(0, TYPES.indexOf(node.type));
      const base = C.types[shape]!;
      // Ungrounded: hollow, a pale fill of the type colour inside a stroke of it.
      let fill = node.grounded ? base : mix3(base, C.canvas, dark ? 0.7 : 0.8);
      let stroke = base;
      const dim = this.dimNow[i]!;
      if (dim > 0) {
        fill = mix3(fill, C.canvas, dim);
        stroke = mix3(stroke, C.canvas, dim);
      }
      const size = this.sizes[i]! * (i === this.hovered ? HOVER_GROW : 1);
      data.set([size, ...fill, ...stroke, this.alphaNow[i]!, node.grounded ? 0 : 1, shape, this.markNow[i]!, Math.min(1, dim / 0.5)], i * NF);
    });
    const colors = new Float32Array(this.edgeCount * 8);
    for (let i = 0; i < this.edgeCount; i++) {
      const c = mix3(C.edge, C.accent, this.accentNow[i]!);
      const a = this.edgeNow[i]!;
      colors.set([...c, a, ...c, a], i * 8);
    }
    // Lit links go after the dim nodes, so a selection's links stay readable through the crowd.
    const order = new Uint32Array(this.edgeCount * 2);
    const lit = new Set(this.litEdges);
    let o = 0;
    for (let i = 0; i < this.edgeCount; i++)
      if (!lit.has(i)) {
        order[o++] = i * 2;
        order[o++] = i * 2 + 1;
      }
    this.edgeSplit = o;
    for (const i of this.litEdges) {
      order[o++] = i * 2;
      order[o++] = i * 2 + 1;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.style);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.edgeColor);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, colors);
    gl.bindVertexArray(this.vaos.line);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.edgeOrder);
    gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, order);
    gl.bindVertexArray(null);
    return moving;
  }

  // Advances the layout by this frame's share of steps, within the time budget, and uploads the new positions.
  private stepLayout(layout: ForceLayout) {
    const start = performance.now();
    const share = Math.ceil(layout.steps / LAYOUT_FRAMES);
    for (let k = 0; k < share && !layout.done; k++) {
      layout.step();
      if (performance.now() - start > LAYOUT_BUDGET_MS) break;
    }
    if (layout.done) this.layout = null;
    layout.write(this.positions);
    this.fillEdgePositions();
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuffers.point);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.positions);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuffers.edge);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.edgePos);
  }

  private fillEdgePositions() {
    this.graph.edges.forEach((e, i) => {
      this.edgePos.set(this.positions.subarray(e.source * 3, e.source * 3 + 3), i * 6);
      this.edgePos.set(this.positions.subarray(e.target * 3, e.target * 3 + 3), i * 6 + 3);
    });
  }

  // One frame: advance whatever is moving, draw, and ask for another frame only if something still moves.
  private tick(now: number) {
    // After an idle stretch the gap is not a frame time; long frames are capped so nothing jumps.
    const dt = this.lastTime ? Math.min(now - this.lastTime, 50) : 16;
    let moving = false;

    if (this.layout) {
      this.stepLayout(this.layout);
      moving = true;
    }
    if (this.flight) {
      if (!this.flight.start) this.flight.start = now;
      const t = (now - this.flight.start) / this.flight.ms;
      if (t >= 1) {
        this.camera = this.flight.to;
        this.flight = null;
      } else {
        this.camera = mixCamera(this.flight.from, this.flight.to, ease(t));
        moving = true;
      }
    }
    // Orbit inertia: a flick keeps turning and slows down; any input stops it.
    if (this.spin && !this.dragging) {
      if (this.still) this.spin = null;
      else {
        const next = stepSpin(this.camera, this.spin, dt);
        this.camera = next.camera;
        this.spin = next.spin;
        moving ||= !!next.spin;
      }
    }
    if (this.keys.size) {
      this.moveByKeys(dt);
      moving = true;
    }
    if (this.autoRotate && !this.flight && !this.dragging && !this.keys.size && !this.spin) {
      this.camera = orbit(this.camera, ROTATE_SPEED * dt, 0);
      moving = true;
    }
    if (this.fading) {
      this.fading = this.stepStyle(dt);
      moving ||= this.fading;
    }
    let fade = 1;
    if (this.introStart >= 0) {
      if (!this.introStart) this.introStart = now;
      const t = (now - this.introStart) / INTRO_MS;
      if (t >= 1) this.introStart = -1;
      else {
        fade = ease(Math.min(1, t * 1.6));
        moving = true;
      }
    }
    let ring = 1;
    if (this.ringStart >= 0) {
      if (!this.ringStart) this.ringStart = now;
      const t = this.still ? 1 : (now - this.ringStart) / RING_MS;
      if (t >= 1) this.ringStart = -1;
      else {
        ring = ease(t);
        moving = true;
      }
    }

    this.draw(fade, ring);
    this.lastTime = moving ? now : 0;
    if (moving) this.invalidate();
  }

  // Held keys: W A S D fly along the view, Q and E go down and up, arrows orbit, Shift with arrows pans.
  private moveByKeys(dt: number) {
    const has = (code: string) => (this.keys.has(code) ? 1 : 0);
    // Speed follows the distance, so crossing the view takes about a second at any zoom.
    const move = this.camera.dist * 0.0007 * dt;
    const turn = 0.0019 * dt;
    let right = has("KeyD") - has("KeyA");
    let up = has("KeyE") - has("KeyQ");
    const forward = has("KeyW") - has("KeyS");
    const ax = has("ArrowRight") - has("ArrowLeft");
    const ay = has("ArrowUp") - has("ArrowDown");
    let camera = this.camera;
    if (this.shift) {
      right += ax;
      up += ay;
    } else if (ax || ay) camera = orbit(camera, -ax * turn, ay * turn);
    this.camera = fly(camera, right * move, up * move, forward * move);
  }

  private resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width * this.dpr));
    const h = Math.max(1, Math.round(rect.height * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  private uniform(program: WebGLProgram, name: string): WebGLUniformLocation | null {
    const key = `${program === this.programs.point ? "p" : program === this.programs.line ? "l" : "r"}${name}`;
    if (!this.uniforms.has(key)) this.uniforms.set(key, this.gl.getUniformLocation(program, name));
    return this.uniforms.get(key)!;
  }

  private draw(fade: number, ringGrow: number) {
    const gl = this.gl;
    this.resize();
    const vp = viewProjection(this.camera, this.canvas.width / Math.max(1, this.canvas.height));
    const rect = this.canvas.getBoundingClientRect();
    const range = fogRange(this.camera.dist);
    const drawn = new Uint8Array(this.n);
    for (let i = 0; i < this.n; i++) {
      const x = this.positions[i * 3]!, y = this.positions[i * 3 + 1]!, z = this.positions[i * 3 + 2]!;
      const cx = vp[0]! * x + vp[4]! * y + vp[8]! * z + vp[12]!;
      const cy = vp[1]! * x + vp[5]! * y + vp[9]! * z + vp[13]!;
      const cw = vp[3]! * x + vp[7]! * y + vp[11]! * z + vp[15]!;
      const visible = cw > 0.05 && !this.hidden[i];
      this.screen[i * 4] = visible ? ((cx / cw) * 0.5 + 0.5) * rect.width : -1e4;
      this.screen[i * 4 + 1] = visible ? (0.5 - (cy / cw) * 0.5) * rect.height : -1e4;
      this.screen[i * 4 + 2] = cw;
      this.screen[i * 4 + 3] = visible ? 1 : 0;
      this.fog[i] = fogAmount(cw, range);
      drawn[i] = visible && this.alphaNow[i]! > 0.003 ? 1 : 0;
    }
    // Back to front, so near nodes cover far ones; the lit neighbourhood last, nearest hop on top.
    const depth = new Float32Array(this.n);
    for (let i = 0; i < this.n; i++) depth[i] = this.screen[i * 4 + 2]!;
    const { order, back } = drawOrder(depth, drawn, this.litNodes, this.hopNow);

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.scale = this.canvas.height * 0.034 * 0.72;
    const C = this.palette;
    const dark = this.theme === "dark";

    const { line, point, ring } = this.programs;
    gl.bindVertexArray(this.vaos.point);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.order);
    gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, Uint32Array.from(order));
    const lines = (from: number, count: number) => {
      if (count <= 0) return;
      gl.useProgram(line);
      gl.uniformMatrix4fv(this.uniform(line, "uVP"), false, vp);
      gl.uniform1f(this.uniform(line, "uFade"), fade);
      gl.uniform2f(this.uniform(line, "uFog"), range[0], range[1]);
      gl.uniform1f(this.uniform(line, "uFogEdge"), FOG_EDGE);
      gl.bindVertexArray(this.vaos.line);
      gl.drawElements(gl.LINES, count, gl.UNSIGNED_INT, from * 4);
    };
    const points = (from: number, count: number) => {
      if (count <= 0) return;
      gl.useProgram(point);
      gl.uniformMatrix4fv(this.uniform(point, "uVP"), false, vp);
      gl.uniform1f(this.uniform(point, "uScale"), this.scale);
      gl.uniform1f(this.uniform(point, "uFade"), fade);
      gl.uniform2f(this.uniform(point, "uFog"), range[0], range[1]);
      gl.uniform1f(this.uniform(point, "uFogMix"), dark ? FOG_NODE.dark : FOG_NODE.light);
      gl.uniform1f(this.uniform(point, "uDpr"), this.dpr);
      gl.uniform3fv(this.uniform(point, "uCanvas"), C.canvas);
      gl.uniform3fv(this.uniform(point, "uMark"), C.accent);
      gl.uniform1f(this.uniform(point, "uDark"), dark ? 1 : 0);
      gl.bindVertexArray(this.vaos.point);
      gl.drawElements(gl.POINTS, count, gl.UNSIGNED_INT, from * 4);
    };
    lines(0, this.edgeSplit);
    points(0, back);
    lines(this.edgeSplit, this.edgeCount * 2 - this.edgeSplit);
    points(back, order.length - back);

    const mark = (index: number, style: number, factor: number, alpha: number) => {
      if (index < 0 || this.hidden[index]) return;
      gl.useProgram(ring);
      gl.uniformMatrix4fv(this.uniform(ring, "uVP"), false, vp);
      gl.uniform3f(this.uniform(ring, "uPos"), this.positions[index * 3]!, this.positions[index * 3 + 1]!, this.positions[index * 3 + 2]!);
      gl.uniform1f(this.uniform(ring, "uSize"), this.sizes[index]! * factor);
      gl.uniform1f(this.uniform(ring, "uScale"), this.scale);
      gl.uniform1f(this.uniform(ring, "uStyle"), style);
      gl.uniform1f(this.uniform(ring, "uFade"), alpha);
      gl.uniform3fv(this.uniform(ring, "uColor"), style === 0 ? C.accent : C.hover);
      gl.bindVertexArray(this.vaos.ring);
      gl.drawArrays(gl.POINTS, 0, 1);
    };
    // A new selection's accent ring closes in on the node.
    mark(this.selected, 0, 2.0 + (1 - ringGrow) * 1.6, fade * ringGrow);
    if (this.hovered !== this.selected) mark(this.hovered, 1, 3.4, fade);
    gl.bindVertexArray(null);
    this.options.onFrame?.(this.screen);
  }

  // Nearest node under the pointer; among overlapping ones the one in front, and a lit one before a dimmed one.
  private pick(clientX: number, clientY: number): number {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best = -1;
    let bestScore = Infinity;
    for (let i = 0; i < this.n; i++) {
      if (!this.screen[i * 4 + 3] || this.alphaNow[i]! < 0.05) continue;
      const d = Math.hypot(this.screen[i * 4]! - x, this.screen[i * 4 + 1]! - y) - this.nodeRadius(i);
      if (d > 6) continue;
      const score = Math.max(d, 0) + this.screen[i * 4 + 2]! * 0.8 + (this.litNodes && !this.litNodes[i] ? 3 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best;
  }

  private setHover(index: number) {
    if (index === this.hovered) return;
    this.hovered = index;
    this.canvas.style.cursor = index >= 0 ? "pointer" : "grab";
    this.options.onHover?.(index);
    this.restyle();
  }

  // Pointer position in normalized device coordinates: -1..1, y up.
  private ndc(clientX: number, clientY: number): [number, number] {
    const rect = this.canvas.getBoundingClientRect();
    return [((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1, 1 - ((clientY - rect.top) / Math.max(1, rect.height)) * 2];
  }

  private bindInput() {
    const { canvas } = this;
    const on = <K extends keyof HTMLElementEventMap>(target: HTMLElement | Window, type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      target.addEventListener(type, fn as EventListener, opts);
      this.cleanup.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };
    // Every pointer that is down. One drags (orbit or pan); two pinch to zoom and pan.
    const pointers = new Map<number, { x: number; y: number }>();
    let drag: { mode: "orbit" | "pan"; moved: boolean; click: boolean } | null = null;
    let velocity: DragVelocity | null = null;
    const pinch = () => {
      const [a, b] = [...pointers.values()];
      return { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2, d: Math.max(1, Math.hypot(a!.x - b!.x, a!.y - b!.y)) };
    };
    let lastPinch: { x: number; y: number; d: number } | null = null;

    canvas.style.cursor = "grab";
    on(canvas, "pointerdown", (e) => {
      this.flight = null;
      this.spin = null;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      canvas.setPointerCapture(e.pointerId);
      if (pointers.size === 2) {
        lastPinch = pinch();
        if (drag) drag.moved = true;
        velocity = null;
        return;
      }
      const panning = e.button !== 0 || e.shiftKey;
      drag = { mode: panning ? "pan" : "orbit", moved: false, click: e.button === 0 && !e.shiftKey };
      velocity = { yaw: 0, pitch: 0, t: performance.now() };
      this.dragging = true;
    });
    on(canvas, "pointermove", (e) => {
      const p = pointers.get(e.pointerId);
      if (!p || !drag) {
        this.setHover(this.pick(e.clientX, e.clientY));
        return;
      }
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      if (pointers.size >= 2) {
        p.x = e.clientX;
        p.y = e.clientY;
        const next = pinch();
        if (lastPinch) {
          const rect = canvas.getBoundingClientRect();
          const [nx, ny] = this.ndc(next.x, next.y);
          this.camera = pan(zoomAt(this.camera, lastPinch.d / next.d, nx, ny, this.aspect), next.x - lastPinch.x, next.y - lastPinch.y, rect.height);
        }
        lastPinch = next;
        this.invalidate();
        return;
      }
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) <= 2) return;
      drag.moved = true;
      p.x = e.clientX;
      p.y = e.clientY;
      if (drag.mode === "pan") this.camera = pan(this.camera, dx, dy, canvas.getBoundingClientRect().height);
      else {
        this.camera = orbit(this.camera, dx * 0.008, dy * 0.006);
        if (velocity) velocity = trackVelocity(velocity, dx * 0.008, dy * 0.006, performance.now());
      }
      canvas.style.cursor = drag.mode === "pan" ? "move" : "grabbing";
      this.setHover(-1);
      this.invalidate();
    });
    const release = (e: PointerEvent) => {
      if (!pointers.delete(e.pointerId)) return;
      lastPinch = null;
      if (pointers.size) return;
      const clicked = drag?.click && !drag.moved && e.type === "pointerup";
      // A flick keeps turning if the pointer was still moving when it let go.
      if (drag?.mode === "orbit" && drag.moved && e.type === "pointerup" && !this.still) this.spin = releaseSpin(velocity, performance.now());
      drag = null;
      velocity = null;
      this.dragging = false;
      canvas.style.cursor = this.hovered >= 0 ? "pointer" : "grab";
      // Auto-rotate and the flick wait while a pointer is down; this starts them again.
      this.invalidate();
      if (!clicked) return;
      const index = this.pick(e.clientX, e.clientY);
      this.select(index, { center: false });
      this.options.onSelect?.(index);
    };
    on(canvas, "pointerup", release);
    on(canvas, "pointercancel", release);
    on(canvas, "pointerleave", () => {
      if (!pointers.size) this.setHover(-1);
    });
    // The secondary button pans, so its menu would only get in the way.
    on(canvas, "contextmenu", (e) => e.preventDefault());
    // Double click: fly to the node, or move in on the empty spot under the pointer.
    on(canvas, "dblclick", (e) => {
      const index = this.pick(e.clientX, e.clientY);
      if (index >= 0) {
        this.select(index);
        this.options.onSelect?.(index);
      } else {
        const [nx, ny] = this.ndc(e.clientX, e.clientY);
        this.flyTo(zoomAt(this.camera, 0.55, nx, ny, this.aspect), ZOOM_MS + 80);
      }
    });
    on(
      canvas,
      "wheel",
      (e) => {
        e.preventDefault();
        this.flight = null;
        this.spin = null;
        // Lines and pages, not pixels, from some mice.
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
        if (e.shiftKey) {
          // Shift turns a wheel sideways in most browsers, so take whichever axis moved.
          const rect = canvas.getBoundingClientRect();
          this.camera = pan(this.camera, -(e.deltaX || e.deltaY) * unit, e.deltaX ? -e.deltaY * unit : 0, rect.height);
        } else {
          const [nx, ny] = this.ndc(e.clientX, e.clientY);
          // A trackpad pinch arrives as a wheel event with ctrlKey and small deltas.
          const rate = e.ctrlKey ? 0.01 : 0.0012;
          this.camera = zoomAt(this.camera, Math.exp(Math.max(-400, Math.min(400, e.deltaY * unit)) * rate), nx, ny, this.aspect);
        }
        this.invalidate();
      },
      { passive: false },
    );

    // Keyboard, while the canvas has focus. Command, Control and Option combinations stay with the browser and the app.
    on(canvas, "keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      this.shift = e.shiftKey;
      this.spin = null;
      if (FLY_KEYS.includes(e.code)) {
        e.preventDefault();
        this.flight = null;
        if (!this.keys.has(e.code)) {
          this.keys.add(e.code);
          // One step right away, so a tap shorter than a frame still moves.
          this.moveByKeys(16);
        }
        this.invalidate();
        return;
      }
      if (e.repeat && e.code !== "Equal" && e.code !== "Minus" && e.code !== "NumpadAdd" && e.code !== "NumpadSubtract") return;
      if (e.code === "Equal" || e.code === "NumpadAdd") this.zoomBy(0.7);
      else if (e.code === "Minus" || e.code === "NumpadSubtract") this.zoomBy(1 / 0.7);
      else if (e.code === "Digit0" || e.code === "Numpad0" || e.code === "Home") this.resetCamera();
      else if (e.code === "KeyF") this.frameNodes();
      else if (e.code === "Escape" && this.selected >= 0) {
        this.select(-1);
        this.options.onSelect?.(-1);
      } else return;
      e.preventDefault();
    });
    on(canvas, "keyup", (e) => {
      this.shift = e.shiftKey;
      this.keys.delete(e.code);
    });
    on(canvas, "blur", () => this.keys.clear());

    // Reduced motion switched on mid-flick stops the turn and any flight at once.
    const onMotion = () => {
      if (this.still) {
        this.spin = null;
        if (this.flight) this.camera = cloneCamera(this.flight.to);
        this.flight = null;
      }
      this.invalidate();
    };
    this.motion.addEventListener("change", onMotion);
    this.cleanup.push(() => this.motion.removeEventListener("change", onMotion));

    const observer = new ResizeObserver(() => this.invalidate());
    observer.observe(canvas);
    this.cleanup.push(() => observer.disconnect());
  }
}
