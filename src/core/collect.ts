import { readdirSync, statSync, readFileSync, realpathSync, lstatSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { lazyPageContent } from "./lazy-content.ts";
import { kindFromPath, repositoryKind, type DocKind } from "./normalize.ts";
import { extractPdfText } from "./pdf.ts";
import { CrawlPool } from "./crawl-pool.ts";

export interface RawDoc {
  path: string; // relative path or URL path, unique within the snapshot
  url: string | null;
  kind: DocKind;
  bytes: Uint8Array;
  extracted?: boolean;
}

export interface CrawlLimits {
  maxPages: number;
  maxDepth: number;
  maxBytesPerPage: number;
  maxTotalBytes: number;
  // Local folders only; 0 means no limit. URL and Git sources keep their own caps.
  maxDocuments: number;
  maxRedirects: number;
  timeoutMs: number;
}

export const DEFAULT_LIMITS: CrawlLimits = {
  maxPages: 50,
  maxDepth: 2,
  maxBytesPerPage: 5_000_000,
  maxTotalBytes: 50_000_000,
  maxDocuments: 10_000,
  maxRedirects: 5,
  timeoutMs: 20_000,
};

const SKIP_DIRS = new Set(["node_modules", ".git", "graphify-out"]);

// Progress and skip reasons for the application log. Without one, warnings go to stderr as before.
export type CollectLog = (level: "info" | "warn", text: string) => void;
const stderrWarnings: CollectLog = (level, text) => { if (level === "warn") console.error(`docify: ${text}`); };
// Decimal units, the same as the maxTotalMb setting: 1 MB = 1,000,000 bytes.
const kb = (n: number) => n < 1000 ? `${n} B` : n < 1_000_000 ? `${Number((n / 1000).toFixed(1))} KB` : `${Number((n / 1_000_000).toFixed(1))} MB`;

// Symlinks are followed only while they resolve inside the registered root, so a link
// cannot pull files from elsewhere into the store (the UI only vets the root itself).
// `ignore` patterns are tested against the document path, the one stored in the snapshot.
// `includeCode` adds code and configuration files by the rules repository sources use.
export function collectLocal(root: string, limits: CrawlLimits = DEFAULT_LIMITS, log: CollectLog = stderrWarnings, ignore: RegExp[] = [], includeCode = false): RawDoc[] {
  const kindOf = includeCode ? repositoryKind : kindFromPath;
  const abs = realpathSync(resolve(root));
  const st = statSync(abs);
  const files: string[] = [];
  const skipped: string[] = [];
  const inside = (p: string) => {
    const real = realpathSync(p);
    return real === abs || real.startsWith(abs + sep);
  };
  if (st.isFile()) files.push(abs);
  else {
    const walk = (dir: string) => {
      for (const name of readdirSync(dir).sort()) {
        if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
        const p = join(dir, name);
        if (lstatSync(p).isSymbolicLink() && !inside(p)) {
          skipped.push(p);
          continue;
        }
        const s = statSync(p);
        if (s.isDirectory()) walk(p);
        else if (kindOf(p)) files.push(p);
      }
    };
    walk(abs);
  }
  if (skipped.length) log("warn", `Skipped ${skipped.length} symlink(s) pointing outside ${abs}: ${skipped.slice(0, 3).join(", ")}`);
  let total = 0;
  let ignored = 0;
  const docs: RawDoc[] = [];
  for (const f of files) {
    const path = st.isFile() ? relative(join(abs, ".."), f) : relative(abs, f);
    if (ignore.some((pattern) => pattern.test(path))) {
      ignored++;
      continue;
    }
    const bytes = new Uint8Array(readFileSync(f));
    const kind = kindOf(f)!;
    if (bytes.length > limits.maxBytesPerPage) {
      log("warn", `Skipped ${f}: ${kb(bytes.length)} is over the ${kb(limits.maxBytesPerPage)} page limit`);
      continue;
    }
    if (kind === "code" && bytes.includes(0)) continue;
    total += bytes.length;
    if (total > limits.maxTotalBytes) throw new Error(`source exceeds the ${kb(limits.maxTotalBytes)} total size limit`);
    // Counted after the per-file skips, so a skipped file never trips the limit.
    if (limits.maxDocuments !== 0 && docs.length >= limits.maxDocuments) throw new Error(`more than ${limits.maxDocuments} documents under ${abs}`);
    docs.push({ path, url: null, kind, bytes });
  }
  if (ignored) log("info", `Ignored ${ignored} files matching the source's ignore patterns`);
  if (!docs.length) throw new Error(`no ${includeCode ? "Markdown, HTML, code or config" : "Markdown or HTML"} files found under ${abs}${ignored ? ` (${ignored} ignored)` : ""}`);
  log("info", `Collected ${docs.length} files (${kb(total)}) from ${abs}`);
  return docs;
}

export type Fetcher = (url: string, init: RequestInit, redirectChain?: object) => Promise<Response>;

export interface CrawlOptions {
  pool?: CrawlPool;
  renderer?: { hostname: string; timeoutMs: number };
  // Cancels the crawl, including a fetch in flight.
  signal?: AbortSignal;
  // Probe `<route>.md` exports before linked routes (default true). Off for a rendering service,
  // where each probe costs a full browser render and plain text comes back wrapped in HTML.
  markdownExports?: boolean;
  // Rendering providers can opt into fetching linked PDFs directly.
  pdfFetcher?: Fetcher;
  onStartPdf?: (bytes: Uint8Array) => void;
  onAcceptedPage?: (url: string) => void;
  log?: CollectLog;
  // Document paths matching any of these are neither fetched nor stored.
  ignore?: RegExp[];
}

export function isPdfUrl(url: URL): boolean {
  if (/\.pdf$/i.test(url.pathname)) return true;
  if (!url.pathname.includes("%")) return false;
  try {
    return /\.pdf$/i.test(decodeURIComponent(url.pathname));
  } catch (error) {
    if (error instanceof URIError) return false;
    throw error;
  }
}

// Breadth-first crawl limited to the start URL's origin and directory path.
// Redirects are followed by hand so every hop is checked against the same scope.
export async function crawl(start: string, limits: CrawlLimits = DEFAULT_LIMITS, fetcher: Fetcher = fetch, options: CrawlOptions = {}): Promise<RawDoc[]> {
  const startUrl = new URL(start);
  if (!/^https?:$/.test(startUrl.protocol)) throw new Error(`only http(s) URLs are supported: ${start}`);
  const scopePath = startUrl.pathname.endsWith("/") ? startUrl.pathname : startUrl.pathname.replace(/[^/]*$/, "");
  const log = options.log ?? stderrWarnings;
  const inScope = (u: URL) => u.origin === startUrl.origin && u.pathname.startsWith(scopePath);
  const canonical = (u: URL) => {
    const c = new URL(u);
    c.hash = "";
    c.search = "";
    return c.toString();
  };
  const docPath = (u: URL) => u.pathname.slice(scopePath.length) || "index.html";
  const ignored = (u: URL) => !!options.ignore?.some((pattern) => pattern.test(docPath(u)));
  // The crawl has nowhere else to begin, so say it instead of returning nothing.
  if (ignored(startUrl)) throw new Error(`the start URL matches an ignore pattern: ${docPath(startUrl)}`);

  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const pool = options.pool ?? new CrawlPool();
  const source = Symbol(start);
  const fetchInScope = async (url: URL, selectedFetcher: Fetcher = fetcher) => {
    let res: Response | null = null;
    let current = url;
    const chain = {};
    for (let hop = 0; hop <= limits.maxRedirects; hop++) {
      const timeout = AbortSignal.timeout(selectedFetcher === fetcher && options.renderer ? options.renderer.timeoutMs : limits.timeoutMs);
      signal.throwIfAborted();
      res = await selectedFetcher(current.toString(), { redirect: "manual", signal: AbortSignal.any([timeout, signal]) }, chain);
      if (res.status < 300 || res.status >= 400) break;
      const loc = res.headers.get("location");
      if (!loc) break;
      const next = new URL(loc, current);
      if (!inScope(next)) {
        log("warn", `Skipped ${current}: redirects out of scope to ${next}`);
        await res.body?.cancel();
        res = null;
        break;
      }
      // Checked before the next request, so an ignored page is never fetched.
      if (ignored(next)) {
        log("info", `Skipped ${current}: redirects to ${next}, which matches an ignore pattern`);
        await res.body?.cancel();
        res = null;
        break;
      }
      await res.body?.cancel();
      log("info", `Redirect ${current} -> ${next} (HTTP ${res.status})`);
      current = next;
      if (hop === limits.maxRedirects) throw new Error(`too many redirects from ${url}`);
    }
    return res ? { res, current } : null;
  };

  const queue: { url: URL; depth: number; preferMarkdown?: boolean }[] = [{ url: startUrl, depth: 0 }];
  const seen = new Set([canonical(startUrl)]);
  const collected = new Set<string>();
  const docs: RawDoc[] = [];
  let total = 0;
  let ignoredLinks = 0;
  log("info", `Crawl ${startUrl} within ${startUrl.origin}${scopePath}: up to ${limits.maxPages} pages, depth ${limits.maxDepth}`);
  const fetchPage = async ({ url, depth, preferMarkdown }: (typeof queue)[number]) => {
    signal.throwIfAborted();
    if (collected.has(canonical(url))) return null;
    let fetched = null;
    const markdownUrl = new URL(url);
    markdownUrl.pathname += ".md";
    if (preferMarkdown && options.markdownExports !== false && !ignored(markdownUrl)) {
      try {
        fetched = await fetchInScope(markdownUrl);
      } catch (error) {
        log("warn", `Markdown export probe failed for ${markdownUrl}; trying linked route: ${error instanceof Error ? error.message : error}`);
      }
      // A Markdown export can exist even when the linked HTML route is a soft 404.
      const exportType = fetched?.res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
      if (fetched && (!fetched.res.ok || (exportType !== "" && !["text/markdown", "text/x-markdown", "text/plain"].includes(exportType)))) {
        await fetched.res.body?.cancel();
        fetched = null;
      }
    }
    const started = performance.now();
    fetched ??= await fetchInScope(url, options.pdfFetcher && isPdfUrl(url) ? options.pdfFetcher : fetcher);
    if (!fetched) return null;
    const { res, current } = fetched;
    if (collected.has(canonical(current))) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) {
      if (depth === 0) throw new Error(`fetch ${current} failed: HTTP ${res.status}`);
      await res.body?.cancel();
      log("warn", `Skipped ${current}: HTTP ${res.status}`);
      return null;
    }
    const type = res.headers.get("content-type") ?? "";
    const acceptPdf = !!options.pdfFetcher || (depth === 0 && !options.renderer);
    const isPdf = acceptPdf && (/^application\/pdf(?:\s*;|\s*$)/i.test(type) || (isPdfUrl(current) && /^(?:application\/octet-stream)?(?:\s*;|\s*$)/i.test(type)));
    const isMarkdownIndex = /\/llms?\.txt$/i.test(current.pathname);
    const kind: DocKind | null = isPdf ? "markdown" : /text\/html|application\/xhtml/.test(type) ? "html" : /markdown/.test(type) || isMarkdownIndex ? "markdown" : kindFromPath(current.pathname);
    if (!kind) {
      await res.body?.cancel();
      log("info", `Skipped ${current}: not a document (${type || "no content type"})`);
      return null;
    }
    const bytes = await readCapped(res, limits.maxBytesPerPage);
    if (!bytes) {
      log("warn", `Skipped ${current}: over the ${kb(limits.maxBytesPerPage)} page limit`);
      return null;
    }
    return { current, kind, depth, bytes, isPdf, isMarkdownIndex, started };
  };
  const hosts = options.renderer ? [startUrl.hostname, options.renderer.hostname] : startUrl.hostname;
  const launch = (entry: (typeof queue)[number]) => pool.run(source, hosts, signal, () => fetchPage(entry))
    .then(page => ({ entry, page } as const), (error: unknown) => ({ entry, error } as const));
  const pending: ReturnType<typeof launch>[] = [];
  try {
    while ((queue.length || pending.length) && docs.length < limits.maxPages) {
      signal.throwIfAborted();
      const window = Math.min(pool.capacity, pool.perHost, limits.maxPages - docs.length);
      while (queue.length && pending.length < window) pending.push(launch(queue.shift()!));
      const outcome = await pending.shift()!;
      signal.throwIfAborted();
      if (collected.has(canonical(outcome.entry.url))) continue;
      if ('error' in outcome) throw outcome.error;
      if (!outcome.page || collected.has(canonical(outcome.page.current))) continue;
      const { current, kind, depth, bytes, isPdf, isMarkdownIndex, started } = outcome.page;
      // A page that keeps its text in a lazy component is stored as that text alone, and only
      // those bytes count: the rest is the component's data, twice, and the site navigation.
      const pageText = isPdf ? "" : new TextDecoder().decode(bytes);
      const lazy = kind === "html" ? lazyPageContent(pageText) : null;
      let content = lazy === null ? bytes : new TextEncoder().encode(lazy);
      total += lazy === null ? bytes.length : content.length;
      if (total > limits.maxTotalBytes) throw new Error(`crawl exceeded the ${kb(limits.maxTotalBytes)} total size limit`);
      const path = docPath(current);
      collected.add(canonical(current));
      if (isPdf) {
        try {
          content = new TextEncoder().encode(await extractPdfText(bytes));
        } catch (error) {
          throw new Error(`failed to extract PDF ${current}: ${error instanceof Error ? error.message : error}`);
        }
        if (depth === 0) options.onStartPdf?.(bytes);
      }
      // A download ID may be required to reopen the PDF. Cite the registered
      // URL in that case, never transient query parameters from a redirect.
      const url = isPdf && depth === 0 && (startUrl.search || current.search)
        ? startUrl.href.split("#", 1)[0]! : canonical(current);
      docs.push({ path, url, kind, bytes: content, ...(isPdf ? { extracted: true } : {}) });
      options.onAcceptedPage?.(current.toString());
      let queued = 0;
      // Ordinary Markdown pages also contain navigation, not just llms.txt indexes.
      if (!isPdf && depth < limits.maxDepth) {
        const links = kind === "html"
          ? [...pageText.matchAll(/href\s*=\s*["']([^"'#]+)(?:#[^"']*)?["']/gi)].map((m) => m[1]!)
          : [...pageText.matchAll(/(?<!!)\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+"[^"\n]*")?\s*\)/g)].map((m) => m[1] ?? m[2]!);
        for (const href of links) {
          let link: URL;
          try {
            link = new URL(href, current);
          } catch {
            continue;
          }
          const key = canonical(link);
          // Documentation routes often have no extension, including links from HTML.
          const documentPath = /(\.html?|\/|\.mdx?)$/.test(link.pathname)
            || (!!options.pdfFetcher && isPdfUrl(link))
            || !/\.[^/]+$/.test(link.pathname);
          if (!inScope(link) || seen.has(key) || !documentPath) continue;
          seen.add(key);
          if (ignored(link)) {
            ignoredLinks++;
            continue;
          }
          // An llms.txt index mostly lists routes without ".md", on sites that export each as Markdown.
          const preferMarkdown = (kind === "html" || (kind === "markdown" && (isMarkdownIndex || /\.md$/i.test(current.pathname))))
            && !link.pathname.endsWith("/") && !/\.[^/]+$/.test(link.pathname);
          queue.push({ url: link, depth: depth + 1, preferMarkdown });
          queued++;
        }
      }
      log("info", `Fetched ${current} (${docs.length}/${limits.maxPages}, ${isPdf ? "pdf" : kind}, ${kb(bytes.length)}${lazy === null ? "" : `, kept ${kb(content.length)} of lazy-loaded content`}, depth ${depth}, ${queued} new links, ${Math.round(performance.now() - started)} ms)`);
    }
  } finally {
    controller.abort();
    await Promise.all(pending);
  }
  options.signal?.throwIfAborted();
  if (queue.length) log("warn", `Stopped at the ${limits.maxPages} page limit; ${queue.length} queued links were not fetched`);
  if (ignoredLinks) log("info", `Ignored ${ignoredLinks} links matching the source's ignore patterns`);
  if (!docs.length) throw new Error(`no documents fetched from ${start}`);
  log("info", `Crawl finished: ${docs.length} pages, ${kb(total)}`);
  return docs;
}

async function readCapped(res: Response, cap: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > cap) {
    await res.body?.cancel();
    return null;
  }
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > cap) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts);
}
