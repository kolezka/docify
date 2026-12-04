import type { Database } from "bun:sqlite";

// index.md of one generation: every document with its title and heading outline, line ranges and
// first passage id. Built from the rows of that generation alone, so it needs no model.

export const INDEX_FILE = "index.md";
// Graphify's wiki of the graph, when the generation has one.
export const WIKI_DIR = "wiki";

interface IndexDoc {
  id: number;
  path: string;
  url: string | null;
  title: string | null;
  kind: string;
}

interface IndexPassage {
  document_id: number;
  id: string;
  heading_path: string;
  start_line: number;
  end_line: number;
}

export interface SourceIndexMeta {
  sourceId: string;
  library: string;
  version: string | null;
  generation: number;
  downloadedAt: string;
  graphStatus: string;
}

// Markdown control characters in titles and headings would change the outline's structure.
const text = (value: string) => value.replace(/\s+/g, " ").replace(/([\\`*_[\]<>#|])/g, "\\$1").trim();

export function buildSourceIndex(db: Database, meta: SourceIndexMeta): string {
  const docs = db
    .query<IndexDoc, [number]>("SELECT id, path, url, title, kind FROM documents WHERE generation_id = ? ORDER BY path")
    .all(meta.generation);
  const passages = db
    .query<IndexPassage, [number]>("SELECT document_id, id, heading_path, start_line, end_line FROM passages WHERE generation_id = ? ORDER BY document_id, ord")
    .all(meta.generation);
  const byDoc = new Map<number, IndexPassage[]>();
  for (const p of passages) {
    const list = byDoc.get(p.document_id);
    if (list) list.push(p);
    else byDoc.set(p.document_id, [p]);
  }

  const out = [
    `# ${text(meta.library)} ${meta.version ? text(meta.version) : "(no version)"}`,
    "",
    `Source \`${meta.sourceId}\`, generation ${meta.generation}, downloaded ${meta.downloadedAt}.`,
    `${docs.length} documents, ${passages.length} passages, graph ${meta.graphStatus}.`,
    "",
  ];
  for (const doc of docs) {
    const own = byDoc.get(doc.id) ?? [];
    const last = own.reduce((max, p) => Math.max(max, p.end_line), 0);
    out.push(`## \`${doc.path.replace(/`/g, "'")}\``, "");
    if (doc.title) out.push(`Title: ${text(doc.title)}`);
    out.push(`Kind: ${doc.kind}, lines 1-${last}${doc.url ? `, ${doc.url}` : ""}`, "");
    // One line per heading, at its depth, spanning every passage under it.
    const outline = new Map<string, { depth: number; label: string; start: number; end: number; passage: string }>();
    for (const p of own) {
      const path = JSON.parse(p.heading_path) as string[];
      for (let depth = 1; depth <= path.length; depth++) {
        const key = JSON.stringify(path.slice(0, depth));
        const entry = outline.get(key);
        if (entry) entry.end = Math.max(entry.end, p.end_line);
        else outline.set(key, { depth, label: path[depth - 1]!, start: p.start_line, end: p.end_line, passage: p.id });
      }
    }
    for (const h of outline.values()) out.push(`${"  ".repeat(h.depth - 1)}- ${text(h.label) || "(untitled)"} (lines ${h.start}-${h.end}, ${h.passage})`);
    if (outline.size) out.push("");
  }
  return out.join("\n");
}
