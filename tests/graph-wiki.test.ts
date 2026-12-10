import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildGraphWiki } from "../src/core/graph.ts";
import { newDocify, tempDir } from "./helpers.ts";

const graphifyBin = process.env.DOCIFY_GRAPHIFY_BIN ?? join(process.env.HOME ?? "", ".config", "docify", "graphify-venv", "bin", "graphify");

// Raw extraction output can repeat a node id. Graphify's loader merges them, so the clustered graph
// has fewer nodes than the file it read, which its shrink guard refused when both shared a path.
test.skipIf(!existsSync(graphifyBin))("graph wiki builds when Graphify's load shrinks the raw graph", async () => {
  const d = newDocify(tempDir(), { graphifyBin });
  try {
    const node = (id: string, label: string, file: string) => ({ id, label, source_file: file, file_type: "document" });
    const raw = {
      directed: false,
      nodes: [node("a", "Alpha", "doc1.md"), node("a", "Alpha", "doc1.md"), node("b", "Beta", "doc1.md"), node("c", "Gamma", "doc2.md")],
      edges: [{ source: "a", target: "b", relation: "mentions", confidence: "EXTRACTED" }, { source: "b", target: "c", relation: "mentions", confidence: "EXTRACTED" }],
    };
    const wiki = await buildGraphWiki(d.config, tempDir(), JSON.stringify(raw), new Map());
    expect(wiki.has("index.md")).toBe(true);
  } finally { d.close(); }
}, 120_000);
