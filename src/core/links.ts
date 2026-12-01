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

function baseOf(doc: Pick<LinkDoc, "path" | "url">): URL {
  return new URL(doc.url ?? LOCAL_BASE + doc.path.split("/").map(encodeURIComponent).join("/"));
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
  if (path.length > 1) path = path.replace(/\/+$/, "");
  return `${u.protocol}//${u.host}${path}`;
}

// The lines of a Markdown document outside fenced code, with their indexes. A line scan, because
// a fence regex over the whole text backtracks quadratically on crafted input. An unclosed fence
// runs to the end, as in CommonMark.
function proseLines(lines: string[]): boolean[] {
  const prose: boolean[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      prose.push(false);
      if (m && m[1]![0] === fence[0] && m[1]!.length >= fence.length && line.slice(m[0].length).trim() === "") fence = null;
    } else if (m && !(m[1]![0] === "`" && line.slice(m[0].length).includes("`"))) {
      prose.push(false);
      fence = m[1]!;
    } else prose.push(true);
  }
  return prose;
}

// Elements that hold page chrome (site and section navigation, breadcrumbs, footers) or no
// content. Their links would join every page of a section to every other page.
const CHROME = /<(script|style|nav|aside|header|footer)(?=[\s>/])/gi;

function stripChrome(html: string): string {
  let out = "";
  let at = 0;
  CHROME.lastIndex = 0;
  for (let m = CHROME.exec(html); m; m = CHROME.exec(html)) {
    out += html.slice(at, m.index);
    const close = new RegExp(`</${m[1]}\\s*>`, "gi");
    close.lastIndex = m.index + m[0].length;
    const end = close.exec(html);
    if (!end) return out;
    at = end.index + end[0].length;
    CHROME.lastIndex = at;
  }
  return out + html.slice(at);
}

// Link text stops at "[" and the destination at "(", so a scan from one "[" never runs past the
// next one: linear on any input.
const INLINE_LINK = /(?<!!)\[[^[\]\n]*\]\([ \t]*(?:<([^<>\n]+)>|([^\s()]+))(?:[ \t]+"[^"\n]*")?[ \t]*\)/g;
const REF_DEF = /^ {0,3}\[[^[\]\n]+\]:[ \t]*<?([^\s<>]+)>?/;
const ATTR = /\b(?:href|to)[ \t]*=[ \t]*["']([^"'\s]+)["']/gi;

export function extractHrefs(raw: string, kind: DocKind): string[] {
  if (kind === "code") return [];
  const out: string[] = [];
  if (kind === "html") {
    for (const m of stripChrome(raw).matchAll(ATTR)) out.push(m[1]!);
    return out;
  }
  // Fenced code shows example links, not links of this document.
  const lines = raw.split("\n");
  const prose = proseLines(lines);
  for (let i = 0; i < lines.length; i++) {
    if (!prose[i]) continue;
    const line = lines[i]!;
    for (const m of line.matchAll(INLINE_LINK)) out.push(m[1] ?? m[2]!);
    const def = REF_DEF.exec(line);
    if (def) out.push(def[1]!);
    // MDX components and inline HTML: <Card href="..."/>, <Link to="..."/>, <a href="...">.
    for (const m of line.matchAll(ATTR)) out.push(m[1]!);
  }
  return out;
}

export class LinkResolver {
  private byKey = new Map<string, string>();

  constructor(docs: Pick<LinkDoc, "path" | "url">[]) {
    // First document wins a shared key, so the result does not depend on map order.
    for (const d of docs) {
      const key = routeKey(baseOf(d));
      if (!this.byKey.has(key)) this.byKey.set(key, d.path);
    }
  }

  // The document path an href in `from` points to, or null when it leaves the snapshot.
  resolve(from: Pick<LinkDoc, "path" | "url">, href: string): string | null {
    if (/^(?:mailto|tel|javascript|data):/i.test(href) || href.startsWith("#")) return null;
    let u: URL;
    try {
      u = new URL(href, baseOf(from));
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
  const lines = markdown.split("\n");
  const prose = proseLines(lines);
  for (let i = 0; i < lines.length; i++) {
    if (!prose[i]) continue;
    lines[i] = lines[i]!.replace(/(?<!!)(\[[^[\]\n]*\]\()([ \t]*)(?:<([^<>\n]+)>|([^\s()]+))/g, (all, open: string, space: string, angled?: string, plain?: string) => {
      const to = resolver.resolve(doc, (angled ?? plain)!);
      return to && to !== doc.path ? `${open}${space}${staged(to)}` : all;
    });
  }
  return lines.join("\n");
}
