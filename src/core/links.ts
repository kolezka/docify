import type { DocKind } from "./normalize.ts";

// Links between documents of one snapshot, read from the raw bytes. Normalization keeps only the
// main content and drops one-line MDX components, and Graphify sees staged file names, so without
// this the graph has no edge for a link at all. Page chrome (nav, header, footer) stays out.

export interface LinkDoc {
  path: string;
  url: string | null;
  kind: DocKind;
  raw: string;
}

export interface DocLink {
  from: string;
  to: string;
}

const LOCAL_BASE = "file:///docify-root/";

// Null for a document URL that does not parse ("https://100%.invalid/"): its links resolve nowhere.
function baseOf(doc: Pick<LinkDoc, "path" | "url">): URL | null {
  try {
    return new URL(doc.url ?? LOCAL_BASE + doc.path.split("/").map(encodeURIComponent).join("/"));
  } catch {
    return null;
  }
}

// One key for every spelling of a document route: "guide", "guide/", "guide.md", "guide.html",
// "guide/index.html" and "guide/README.md" all name the same page.
function routeKey(u: URL): string {
  let path = u.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // A stray "%" ("100%.md") is no escape; the encoded spelling is still a usable key.
  }
  path = path.replace(/\.(md|mdx|markdown|html?)$/i, "").replace(/\/(index|readme)$/i, "/");
  // Trailing slashes trimmed by hand: /\/+$/ rescans every inner slash run of a crafted href.
  // "/" stays "/", while "//" (from "/%2F") becomes "", so the two remain different routes.
  if (path.length > 1) {
    let end = path.length;
    while (end > 0 && path[end - 1] === "/") end--;
    path = path.slice(0, end);
  }
  return `${u.protocol}//${u.host}${path}`;
}

// Which lines of a Markdown document are outside fenced code. A line scan, because a fence
// regex over the whole text backtracks quadratically on crafted input. Fences inside list items
// and MDX components are indented, so any indentation counts. An opener with no closing line of
// its character below it is no fence, as before: one stray fence line must not hide the rest of
// the document. One with only shorter closers below ends at the first of them, as it did when a
// fence regex matched any run of three or more as the opener.
const FENCE = /^\s*(`{3,}|~{3,})/;
const CLOSER = /^\s*(`{3,}|~{3,})\s*$/;
// A fence on the line that opens a list item or quotes a block ("- ```js", "> ```"). It ends at
// its closer or where that container ends, as in a renderer, so it needs no closer below.
const CONTAINER_FENCE = /^(\s*(?:(?:[-+*]|\d{1,9}[.)])\s+|>\s*)+)(`{3,}|~{3,})/;

function proseLines(lines: string[]): boolean[] {
  const fences = lines.map((line) => FENCE.exec(line));
  const closes = (i: number) => fences[i] !== null && lines[i]!.slice(fences[i]![0].length).trim() === "";
  // Longest closing run of each fence character at or below each line, so the check is linear.
  const below: { "`": number; "~": number }[] = new Array(lines.length + 1);
  below[lines.length] = { "`": 0, "~": 0 };
  for (let i = lines.length - 1; i >= 0; i--) {
    const next = { ...below[i + 1]! };
    if (closes(i)) {
      const run = fences[i]![1]!;
      const c = run[0] as "`" | "~";
      next[c] = Math.max(next[c], run.length);
    }
    below[i] = next;
  }
  const info = (line: string, at: number, run: string) => run[0] === "`" && line.slice(at).includes("`");
  const prose: boolean[] = [];
  let fence: string | null = null;
  // The length a closing line needs: the opener's, or 3 when no closer that long follows.
  let need = 0;
  let inner: { run: string; width: number; quote: RegExp | null } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (inner) {
      // A quoted fence goes on while lines are quoted; a list item's while lines are indented
      // under its content (or blank). Any other line ends it and is read afresh.
      const inside = inner.quote ? inner.quote.test(line) : line.trim() === "" || line.length - line.trimStart().length >= inner.width;
      if (inside) {
        prose.push(false);
        const c = CLOSER.exec(inner.quote ? line.replace(inner.quote, "") : line);
        if (c && c[1]![0] === inner.run[0] && c[1]!.length >= inner.run.length) inner = null;
        continue;
      }
      inner = null;
    }
    const m = fences[i];
    if (fence) {
      prose.push(false);
      if (m && m[1]![0] === fence[0] && m[1]!.length >= need && closes(i)) fence = null;
      continue;
    }
    const c = CONTAINER_FENCE.exec(line);
    if (c && !info(line, c[0].length, c[2]!)) {
      prose.push(false);
      // The closer sits behind as many quote markers as the opener, no more.
      const depth = c[1]!.split(">").length - 1;
      inner = { run: c[2]!, width: c[1]!.length, quote: depth ? new RegExp(`^(?:\\s*>){${depth}}`) : null };
    } else if (m && !info(line, m[0].length, m[1]!) && below[i + 1]![m[1]![0] as "`" | "~"] > 0) {
      prose.push(false);
      fence = m[1]!;
      need = below[i + 1]![fence[0] as "`" | "~"] >= fence.length ? fence.length : 3;
    } else prose.push(true);
  }
  return prose;
}

// Every line terminator a multiline regex knows ("^" and "$" match at each), so a fence closed
// by a CR line ends as it did when fences were found by such a regex.
const EOL = /(\r\n|[\n\r\u2028\u2029])/;

// Runs of consecutive prose lines joined back together, so a link may still span a line break.
function proseBlocks(markdown: string, map: (block: string) => string): string {
  // split() with a capture group alternates lines and the terminators between them.
  const parts = markdown.split(EOL);
  const lines = parts.filter((_, k) => k % 2 === 0);
  const prose = proseLines(lines);
  const join = (from: number, to: number) => parts.slice(2 * from, 2 * to - 1).join("");
  let out = "";
  for (let i = 0; i < lines.length; ) {
    let j = i;
    while (j < lines.length && prose[j] === prose[i]) j++;
    const block = join(i, j);
    out += (prose[i] ? map(block) : block) + (j < lines.length ? parts[2 * j - 1]! : "");
    i = j;
  }
  return out;
}

// Page chrome (site and section navigation, breadcrumbs, footers): its links would join every
// page of a section to every other page. Script and style hold no links.
const CHROME = new Set(["nav", "aside", "header", "footer"]);
// Elements whose content an HTML parser reads as text: a tag or an href written there is no link,
// so the whole element is cut.
const RAW_TEXT = new Set(["script", "style", "title", "textarea", "iframe", "noembed", "noframes", "xmp"]);
// SVG and MathML content, where "/>" closes any element. An HTML parser leaves it on these tags.
const FOREIGN = new Set(["svg", "math"]);
// HTML start tags that end SVG or MathML content, as in an HTML parser.
const BREAKOUT = new Set(["b", "big", "blockquote", "body", "br", "center", "code", "dd", "div", "dl", "dt", "em", "embed", "h1", "h2", "h3", "h4", "h5", "h6", "head", "hr", "i", "img", "li", "listing", "menu", "meta", "nobr", "ol", "p", "pre", "ruby", "s", "small", "span", "strong", "strike", "sub", "sup", "table", "tt", "u", "ul", "var"]);
// SVG and MathML elements whose content is HTML again (HTML and MathML text integration points).
const INTEGRATION: Record<string, Set<string>> = {
  svg: new Set(["foreignobject", "desc", "title"]),
  math: new Set(["mi", "mo", "mn", "ms", "mtext"]),
};
// The attributes of one start tag (from after its name); quoted values are consumed whole.
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/g;
// An annotation-xml whose encoding attribute, character references decoded, names HTML.
function htmlEncoded(tag: string, nameEnd: number): boolean {
  ATTRIBUTE.lastIndex = nameEnd;
  for (let m; (m = ATTRIBUTE.exec(tag)); ) {
    if (m[1]!.toLowerCase() !== "encoding") continue;
    const value = (m[2] ?? m[3] ?? m[4] ?? "").replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(sol|plus););?/gi, (ref, d, x, n) =>
      n ? (n.toLowerCase() === "sol" ? "/" : "+") : String.fromCodePoint(Math.min(d ? Number(d) : parseInt(x, 16), 0x10ffff)),
    );
    const v = value.toLowerCase();
    return v === "text/html" || v === "application/xhtml+xml";
  }
  return false;
}
// Inside a script, "<!--<script>" hides the next "</script>" from the parser (script data escape
// states). Returns where the script ends, or -1.
const SCRIPT_TOKEN = /<!--(?:-*>)?|-->|<(\/?)script(?=[\s/>])/gi;
function scriptEnd(html: string, from: number): number {
  // 0: script data, 1: escaped, 2: double escaped.
  let state = 0;
  SCRIPT_TOKEN.lastIndex = from;
  for (let m; (m = SCRIPT_TOKEN.exec(html)); ) {
    const s = m[0];
    if (s.startsWith("<!--")) {
      // "<!-->" and "<!---->" end any escape; a bare "<!--" starts one only in plain script data.
      if (s.endsWith(">")) state = 0;
      else if (state === 0) state = 1;
    } else if (s === "-->") state = 0;
    else if (m[1]) {
      if (state !== 2) return m.index;
      state = 1;
    } else if (state === 1) state = 2;
  }
  return -1;
}
// A tag name runs to whitespace, "/" or ">", as in an HTML parser: "<nav.item>" is no nav.
const TAG_NAME = /<(\/?)([a-zA-Z][^\s/>]*)/y;
// The ">" that ends a tag, past quoted attribute values (end tags have them too), or -1.
// `unquoted`: the tag ended inside an unquoted value, so a "/" before ">" belongs to that value.
function tagEnd(html: string, from: number): { gt: number; unquoted: boolean } | null {
  let last = "";
  let unquoted = false;
  for (let j = from; j < html.length; j++) {
    const c = html[j]!;
    if (c === ">") return { gt: j, unquoted };
    if ((c === '"' || c === "'") && last === "=") {
      const q = html.indexOf(c, j + 1);
      if (q < 0) return null;
      j = q;
      last = c;
      unquoted = false;
    } else if (/\s/.test(c)) unquoted = false;
    else {
      if (last === "=") unquoted = true;
      last = c;
    }
  }
  return null;
}

// SVG or MathML content (`foreign`), or HTML inside one of its integration points (`ip`).
type Context =
  | { foreign: true; root: string; names: string[]; starts: number[]; count: Map<string, number> }
  | { foreign: false; ip: string };

// Cuts closed chrome elements, nested ones included, and comments. A one-pass tag scanner: quoted
// attribute values and comments are skipped, so "<nav>" inside them is not a tag. An element that is never
// closed is kept, as it was before chrome was cut, so a stray tag cannot drop the rest of the page.
function stripChrome(html: string): string {
  // Kept in source order: a new cut either follows every earlier one or contains it.
  const cuts: [number, number][] = [];
  const cut = (from: number, to: number) => {
    while (cuts.length && cuts[cuts.length - 1]![0] >= from) cuts.pop();
    cuts.push([from, to]);
  };
  // Open chrome elements, each with the number of contexts open where it started.
  const open: { name: string; start: number; depth: number }[] = [];
  const openCount = new Map<string, number>();
  const ctxs: Context[] = [];
  // Closes the open SVG or MathML elements of `c` down to `keep`. A script or style among them is
  // text up to `to`, so it is cut.
  const closeForeign = (c: Context & { foreign: true }, keep: number, to: number) => {
    while (c.names.length > keep) {
      const name = c.names.pop()!;
      const start = c.starts.pop()!;
      c.count.set(name, c.count.get(name)! - 1);
      if (name === "script" || name === "style") cut(start, to);
    }
  };
  const popContext = (to: number) => {
    const c = ctxs.pop()!;
    if (c.foreign) closeForeign(c, 0, to);
  };
  // A search that fails from one position fails from every later one.
  const missing = new Set<string>();
  const find = (key: string, re: RegExp, from: number): RegExpExecArray | null => {
    if (missing.has(key)) return null;
    re.lastIndex = from;
    const m = re.exec(html);
    if (!m) missing.add(key);
    return m;
  };
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    let top = ctxs[ctxs.length - 1];
    if (html.startsWith("<!--", lt)) {
      // From lt + 2: "<!-->" and "<!--->" are whole (empty) comments.
      const end = find("--", /-->/g, lt + 2);
      // Commented-out markup ("<!-- <a href=...> -->", IE conditional comments) links to nothing.
      if (end) cut(lt, end.index + 3);
      i = end ? end.index + 3 : lt + 4;
      continue;
    }
    // CDATA is text in SVG and MathML.
    if (top?.foreign && html.startsWith("<![CDATA[", lt)) {
      const end = find("]]>", /\]\]>/g, lt + 9);
      i = end ? end.index + 3 : lt + 9;
      continue;
    }
    TAG_NAME.lastIndex = lt;
    const t = TAG_NAME.exec(html);
    // "<?", "<!x" and "</" before a non-letter open a bogus comment that runs to the next ">".
    const next = html[lt + 1];
    if (!t && (next === "?" || next === "!" || (next === "/" && lt + 2 < html.length && html[lt + 2] !== ">"))) {
      const gt = html.indexOf(">", lt + 2);
      if (gt < 0) break;
      i = gt + 1;
      continue;
    }
    if (!t) {
      i = lt + 1;
      continue;
    }
    const end = tagEnd(html, TAG_NAME.lastIndex);
    // An unterminated tag: the rest of the page is no markup this scan can trust.
    if (!end) break;
    const j = end.gt;
    const after = j + 1;
    const closing = t[1] === "/";
    const name = t[2]!.toLowerCase();
    i = after;
    // "/>" closes an element only inside SVG or MathML (and on svg and math themselves); HTML
    // ignores it. A slash that ends an unquoted value ("<title a=/x/>") is part of the value.
    const slash = !closing && html[j - 1] === "/" && !end.unquoted;
    // The end tag of an integration point returns to its SVG or MathML content. Only start tags
    // and text are HTML there, so an end tag of an element around it ("</script>") closes that.
    const outer = ctxs[ctxs.length - 2];
    if (closing && top && !top.foreign && (top.ip === name || (outer?.foreign && outer.count.get(name)))) {
      ctxs.pop();
      top = ctxs[ctxs.length - 1];
    }
    if (top?.foreign) {
      // "</p>" and "</br>" leave SVG and MathML too, as their start tags do.
      if (closing ? name === "p" || name === "br" : BREAKOUT.has(name)) {
        while (top?.foreign) {
          popContext(lt);
          top = ctxs[ctxs.length - 1];
        }
      } else if (!closing) {
        if (slash) continue;
        // An svg start tag right inside a MathML annotation-xml begins SVG content of its own.
        if (name === "svg" && top.root === "math" && top.names[top.names.length - 1] === "annotation-xml") {
          ctxs.push({ foreign: true, root: name, names: [name], starts: [lt], count: new Map([[name, 1]]) });
          continue;
        }
        top.names.push(name);
        top.starts.push(lt);
        top.count.set(name, (top.count.get(name) ?? 0) + 1);
        const tag = html.slice(lt, after);
        if (INTEGRATION[top.root]!.has(name) || (top.root === "math" && name === "annotation-xml" && htmlEncoded(tag, 1 + name.length))) ctxs.push({ foreign: false, ip: name });
        continue;
      } else if (top.count.get(name)) {
        // Closes the element and the elements opened inside it, as an HTML parser does.
        const k = top.names.lastIndexOf(name);
        closeForeign(top, k, after);
        if (!top.names.length) ctxs.pop();
        continue;
      }
      // Any other end tag is read as HTML (it may close a chrome element around this content).
    }
    if (FOREIGN.has(name)) {
      if (!closing && !slash) ctxs.push({ foreign: true, root: name, names: [name], starts: [lt], count: new Map([[name, 1]]) });
      continue;
    }
    if (!closing && RAW_TEXT.has(name)) {
      // The end tag is found by name, then its ">" past quoted values: a pattern spanning both
      // would rescan the rest of the page from every "</script" of a crafted page.
      let endAt: number;
      if (name === "script" && !missing.has("escape")) {
        endAt = scriptEnd(html, after);
        // An escape that never closes: this and every later script end at their first end tag, as
        // before, so a stray tag cannot drop the rest of the page and no script is scanned twice.
        if (endAt < 0) {
          missing.add("escape");
          endAt = find("/script", /<\/script(?=[\s/>])/gi, after)?.index ?? -1;
        }
      } else endAt = find(name, new RegExp(`</${name}(?=[\\s/>])`, "gi"), after)?.index ?? -1;
      if (endAt < 0) continue;
      const close = tagEnd(html, endAt + 2 + name.length);
      if (!close) break;
      cut(lt, close.gt + 1);
      i = close.gt + 1;
      continue;
    }
    if (!CHROME.has(name)) continue;
    if (!closing) {
      open.push({ name, start: lt, depth: ctxs.length });
      openCount.set(name, (openCount.get(name) ?? 0) + 1);
      continue;
    }
    if (!openCount.get(name)) continue;
    // A closing tag also closes the chrome elements opened inside it, as an HTML parser does, and
    // any SVG or MathML content opened inside it.
    for (;;) {
      const top = open.pop()!;
      openCount.set(top.name, openCount.get(top.name)! - 1);
      if (top.name === name) {
        while (ctxs.length > top.depth) popContext(after);
        cut(top.start, after);
        break;
      }
    }
  }
  let out = "";
  let at = 0;
  for (const [from, to] of cuts) {
    out += html.slice(at, from);
    at = to;
  }
  return out + html.slice(at);
}

// Inline links "[text](dest)", read as the old patterns did: text runs to the first "]" and may hold
// "[", and it is a link when any "[" since the last "]" or line break is not preceded by "!". A
// plain destination runs to whitespace or ")", an angled one to ">". One pass: where a destination
// ends is found by pointers that only move forward, and what may follow it is tried once per end.
type InlineLink = { index: number; space: string; dest: string; destEnd: number };
const SPACE = /\s*/y;
// After the destination: an optional "title" and ")".
const LINK_END = /(?:\s+"[^"\n]*")?\s*\)/y;
function inlineLinks(text: string, needClose: boolean): InlineLink[] {
  const out: InlineLink[] = [];
  let stop = -1;
  const plainEnd = (p: number) => {
    if (stop < p) stop = p;
    while (stop < text.length && text[stop] !== ")" && !/\s/.test(text[stop]!)) stop++;
    return stop;
  };
  let gt = -1;
  const angledEnd = (p: number) => {
    if (gt < p) gt = p;
    while (gt < text.length && text[gt] !== ">" && text[gt] !== "\n") gt++;
    return gt;
  };
  const closes = new Map<number, number>();
  const closeAt = (p: number) => {
    let c = closes.get(p);
    if (c === undefined) {
      LINK_END.lastIndex = p;
      c = LINK_END.test(text) ? LINK_END.lastIndex : -1;
      closes.set(p, c);
    }
    return c;
  };
  let open = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "[") open ||= text[i - 1] !== "!";
    else if (c === "\n") open = false;
    else if (c === "]") {
      if (open && text[i + 1] === "(") {
        SPACE.lastIndex = i + 2;
        SPACE.test(text);
        const p = SPACE.lastIndex;
        let link: InlineLink | null = null;
        let to = -1;
        if (text[p] === "<") {
          const g = angledEnd(p + 1);
          if (g > p + 1 && text[g] === ">" && (to = needClose ? closeAt(g + 1) : g + 1) >= 0) link = { index: i, space: text.slice(i + 2, p), dest: text.slice(p + 1, g), destEnd: g + 1 };
        }
        if (!link) {
          const s = plainEnd(p);
          if (s > p && (to = needClose ? closeAt(s) : s) >= 0) link = { index: i, space: text.slice(i + 2, p), dest: text.slice(p, s), destEnd: s };
        }
        if (link) {
          out.push(link);
          i = to - 1;
        }
      }
      open = false;
    }
  }
  return out;
}
// A reference definition "[label]: target" at the start of a line, label up to its first "]" and
// without a "\n" (so it may span a CR line). Scanned forward: a pattern would rescan the same label
// from each line start inside it.
const LINE_START = /(?:^|[\n\r\u2028\u2029])[^\S\n\r\u2028\u2029]{0,3}\[/g;
const REF_TARGET = /:\s*<?([^\s>]+)>?/y;
function refDefs(text: string): string[] {
  const out: string[] = [];
  // The next "]" and "\n" after the current "[", moved forward only.
  let close = 0;
  let nl = 0;
  let doneTo = 0;
  let failedAt = -1;
  for (const m of text.matchAll(LINE_START)) {
    const open = m.index + m[0].length - 1;
    if (open < doneTo) continue;
    if (close <= open) close = text.indexOf("]", open + 1);
    if (close < 0) break;
    if (nl >= 0 && nl <= open) nl = text.indexOf("\n", open + 1);
    // An empty label, a "\n" inside it, or a target already found missing after this "]".
    if (close === open + 1 || (nl >= 0 && nl < close) || close === failedAt) continue;
    REF_TARGET.lastIndex = close + 1;
    const t = REF_TARGET.exec(text);
    if (!t) {
      failedAt = close;
      continue;
    }
    out.push(t[1]!);
    doneTo = REF_TARGET.lastIndex;
  }
  return out;
}
const ATTR = /\b(?:href|to)\s*=\s*["']([^"'\s]+)["']/gi;

export function extractHrefs(raw: string, kind: DocKind): string[] {
  if (kind === "code") return [];
  const out: string[] = [];
  if (kind === "html") {
    for (const m of stripChrome(raw).matchAll(ATTR)) out.push(m[1]!);
    return out;
  }
  // Fenced code shows example links, not links of this document.
  proseBlocks(raw, (text) => {
    for (const l of inlineLinks(text, true)) out.push(l.dest);
    for (const h of refDefs(text)) out.push(h);
    // MDX components and inline HTML: <Card href="..."/>, <Link to="..."/>, <a href="...">.
    for (const m of text.matchAll(ATTR)) out.push(m[1]!);
    return text;
  });
  return out;
}

export class LinkResolver {
  private byKey = new Map<string, string>();

  constructor(docs: Pick<LinkDoc, "path" | "url">[]) {
    // First document wins a shared key, so the result does not depend on map order.
    for (const d of docs) {
      const base = baseOf(d);
      if (!base) continue;
      const key = routeKey(base);
      if (!this.byKey.has(key)) this.byKey.set(key, d.path);
    }
  }

  // The document path an href in `from` points to, or null when it leaves the snapshot.
  resolve(from: Pick<LinkDoc, "path" | "url">, href: string): string | null {
    if (/^(?:mailto|tel|javascript|data):/i.test(href) || href.startsWith("#")) return null;
    const base = baseOf(from);
    if (!base) return null;
    let u: URL;
    try {
      u = new URL(href, base);
    } catch {
      return null;
    }
    return this.byKey.get(routeKey(u)) ?? null;
  }
}

export interface LinkGraph {
  links: DocLink[];
  // Targets linked from most documents: site navigation, which would join every page to every page.
  navigation: string[];
}

export function documentLinks(docs: LinkDoc[]): LinkGraph {
  const resolver = new LinkResolver(docs);
  const targets = new Map<string, Set<string>>();
  for (const d of docs) {
    const seen = new Set<string>();
    for (const href of extractHrefs(d.raw, d.kind)) {
      const to = resolver.resolve(d, href);
      if (to && to !== d.path) seen.add(to);
    }
    targets.set(d.path, seen);
  }
  const inbound = new Map<string, number>();
  for (const set of targets.values()) for (const to of set) inbound.set(to, (inbound.get(to) ?? 0) + 1);
  const navigation = docs.length >= 5 ? [...inbound].filter(([, n]) => n > docs.length / 2).map(([to]) => to).sort() : [];
  const nav = new Set(navigation);
  const links: DocLink[] = [];
  for (const [from, set] of targets) for (const to of [...set].sort()) if (!nav.has(to)) links.push({ from, to });
  return { links, navigation };
}

// Points Markdown links that resolve to a document at that document's staged file name, so the
// graph model can relate the two files it was given.
export function rewriteLinksForGraph(doc: Pick<LinkDoc, "path" | "url">, markdown: string, resolver: LinkResolver, staged: (path: string) => string): string {
  return proseBlocks(markdown, (text) => {
    let out = "";
    let at = 0;
    for (const l of inlineLinks(text, false)) {
      const to = resolver.resolve(doc, l.dest);
      if (!to || to === doc.path) continue;
      out += `${text.slice(at, l.index)}](${l.space}${staged(to)}`;
      at = l.destEnd;
    }
    return out + text.slice(at);
  });
}
