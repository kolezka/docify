import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readNormalizedSnapshot, snapshotRel } from "./snapshot-file.ts";
import { nowIso } from "./db.ts";
import { Docify, DocifyError } from "./docify.ts";
import { graphView } from "./graph-view.ts";
import { INDEX_FILE, WIKI_DIR } from "./source-index.ts";
import { VERSION } from "../version.ts";

// One source's normalized Markdown as a gzipped tar, for reading outside Docify.
// Read only: it takes no lease and writes nothing, like a query.

export const SOURCE_EXPORT_FORMAT = "docify-source-markdown";
export const SOURCE_EXPORT_FORMAT_VERSION = 1;

export interface SourceExportManifest {
  format: typeof SOURCE_EXPORT_FORMAT;
  formatVersion: number;
  docifyVersion: string;
  exportedAt: string;
  source: string;
  library: string;
  version: string | null;
  generation: number;
  downloadedAt: string | null;
  graph: { included: boolean; status: string | null; file: string | null };
  // Docify's index of the documents, and Graphify's wiki files when the generation has a graph.
  index: string | null;
  wiki: string[];
  documents: { file: string; path: string; url: string | null; title: string | null }[];
}

export interface SourceExportResult {
  bytes: Uint8Array<ArrayBuffer>;
  filename: string;
  manifest: SourceExportManifest;
}

interface DocRow {
  path: string;
  url: string | null;
  title: string | null;
  normalized_file: string;
  normalized_sha256: string;
}

// Archive names under docs/: the normalized file name without "normalized/" and ".gz". Docify adds
// ".md" to every name, so "intro.md" is stored as "intro.md.md"; that drops back to "intro.md" unless
// another document already uses it. Compared in lower case, like the snapshot names.
function markdownNames(rels: string[]): string[] {
  const full = rels.map((rel) => rel.slice("normalized/".length).replace(/\.gz$/, ""));
  const used = new Set(full.map((name) => name.toLowerCase()));
  return full.map((name) => {
    const short = name.replace(/\.md\.md$/i, ".md");
    if (short === name || used.has(short.toLowerCase())) return name;
    used.add(short.toLowerCase());
    return short;
  });
}

export async function exportSourceMarkdown(docify: Docify, sourceId: string, options: { graph?: boolean | "auto" } = {}): Promise<SourceExportResult> {
  // One read transaction, so the documents and the graph come from the same generation.
  const { source, gen, docs, graph } = docify.db.transaction(() => {
    const source = docify.requireSource(sourceId);
    const gen = source.active_generation ? docify.getGeneration(source.active_generation) : null;
    if (!gen || gen.status !== "active") throw new DocifyError("not_indexed", `${sourceId} has no prepared generation to export`);
    const docs = docify.db
      .query<DocRow, [number]>("SELECT path, url, title, normalized_file, normalized_sha256 FROM documents WHERE generation_id = ? ORDER BY path")
      .all(gen.id);
    let graph = null;
    const hasGraph = gen.graph_status === "ok" || gen.graph_status === "partial";
    // "auto" takes the graph when there is one; true refuses a generation without it.
    if (options.graph === true && !hasGraph) throw new DocifyError("graph_unavailable", `${sourceId} has no graph in generation ${gen.id}; prepare it with the graph first`);
    if (options.graph && hasGraph) graph = graphView(docify, sourceId);
    return { source, gen, docs, graph };
  })();

  const snapshots = join(docify.config.home, "snapshots");
  const base = join(snapshots, source.id, String(gen.id));
  const root = source.id;
  const entries: Record<string, Uint8Array<ArrayBuffer> | string> = {};
  const rels = docs.map((doc) => (gen.snapshot_dir ? snapshotRel(gen.snapshot_dir, doc.normalized_file) : null));
  const names = markdownNames(rels.map((rel) => rel ?? "normalized/"));
  const documents: SourceExportManifest["documents"] = [];
  docs.forEach((doc, i) => {
    const rel = rels[i];
    const bytes = rel ? readNormalizedSnapshot(snapshots, base, rel, doc.normalized_sha256) : null;
    // A missing or changed file fails the export; a partial archive would look complete.
    if (!rel || !bytes) throw new DocifyError("snapshot_unavailable", `the stored text of ${doc.path} in ${source.id} is missing or damaged; run docify prepare ${source.id} to rebuild it`);
    const file = `docs/${names[i]}`;
    entries[`${root}/${file}`] = bytes;
    documents.push({ file, path: doc.path, url: doc.url, title: doc.title });
  });
  if (graph) entries[`${root}/graph.json`] = JSON.stringify(graph, null, 2) + "\n";
  // Generations prepared before index files existed have none; the manifest says so.
  const index = existsSync(join(base, INDEX_FILE)) ? INDEX_FILE : null;
  if (index) entries[`${root}/${index}`] = readFileSync(join(base, index), "utf8");
  const wikiDir = join(base, WIKI_DIR);
  const wiki = existsSync(wikiDir) ? (readdirSync(wikiDir) as string[]).filter((n) => n.endsWith(".md")).sort().map((n) => `${WIKI_DIR}/${n}`) : [];
  for (const file of wiki) entries[`${root}/${file}`] = readFileSync(join(base, file), "utf8");

  const manifest: SourceExportManifest = {
    format: SOURCE_EXPORT_FORMAT,
    formatVersion: SOURCE_EXPORT_FORMAT_VERSION,
    docifyVersion: VERSION,
    exportedAt: nowIso(),
    source: source.id,
    library: source.library,
    version: source.version ?? null,
    generation: gen.id,
    downloadedAt: gen.downloaded_at ?? null,
    graph: { included: !!graph, status: gen.graph_status ?? null, file: graph ? "graph.json" : null },
    index,
    wiki,
    documents,
  };
  entries[`${root}/manifest.json`] = JSON.stringify(manifest, null, 2) + "\n";
  const filename = `${source.id}-${gen.id}${graph ? "-graph" : ""}.tar.gz`;
  const bytes = await new Bun.Archive(entries, { compress: "gzip" }).bytes();
  return { bytes, filename, manifest };
}
