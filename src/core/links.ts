import type { DocKind } from "./normalize.ts";

// Links between documents of one snapshot, read from the raw bytes. Normalization keeps only the
// main content (no <nav>, no one-line MDX components), and Graphify sees staged file names, so
// without this the graph has no edge for a link at all.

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
  let path = decodeURIComponent(u.pathname)
    .replace(/\.(md|mdx|markdown|html?)$/i, "")
    .replace(/\/(index|readme)$/i, "/");
  if (path.length > 1) path = path.replace(/\/+$/, "");
  return `${u.protocol}//${u.host}${path}`;
}

export function extractHrefs(raw: string, kind: DocKind): string[] {
  if (kind === "code") return [];
  const out: string[] = [];
  const attr = /\b(?:href|to)\s*=\s*["']([^"'\s]+)["']/gi;
  if (kind === "html") {
    const html = raw.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "");
    for (const m of html.matchAll(attr)) out.push(m[1]!);
    return out;
  }
  // Fenced code shows example links, not links of this document.
  const text = raw.replace(/^\s*(```+|~~~+)[^\n]*\n[\s\S]*?^\s*\1\s*$/gm, "");
  for (const m of text.matchAll(/(?<!!)\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+"[^"\n]*")?\s*\)/g)) out.push(m[1] ?? m[2]!);
  for (const m of text.matchAll(/^\s{0,3}\[[^\]\n]+\]:\s*<?([^\s>]+)>?/gm)) out.push(m[1]!);
  // MDX components and inline HTML: <Card href="..."/>, <Link to="..."/>, <a href="...">.
  for (const m of text.matchAll(attr)) out.push(m[1]!);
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
  return markdown.replace(/(?<!!)(\[[^\]\n]*\]\()(\s*)(?:<([^>\n]+)>|([^\s)]+))/g, (all, open: string, space: string, angled?: string, plain?: string) => {
    const to = resolver.resolve(doc, (angled ?? plain)!);
    return to && to !== doc.path ? `${open}${space}${staged(to)}` : all;
  });
}
