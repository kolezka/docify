// Reproducible agent workflow over real stdio. Only the throwaway store is written.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Docify } from "../src/core/docify.ts";
import { embedServer } from "../tests/helpers/crawl-site.ts";

const home = mkdtempSync(join(tmpdir(), "docify-mcp-smoke-"));
const embed = embedServer();
const client = new Client({ name: "docify-smoke", version: "0" });
const d = new Docify({ home, ...embed.config });
const corpus = join(import.meta.dir, "../fixtures/corpus/bun-1.4.3");
const text = async (name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: args });
  assert(!r.isError, `${name}: ${JSON.stringify(r.content)}`);
  const part = (r.content as { type: string; text: string }[])[0];
  assert(part?.type === "text", `${name}: missing text`);
  return part.text;
};
try {
  writeFileSync(join(home, "config.json"), JSON.stringify(embed.config));
  const src = d.addSource({ library: "bun", version: "1.4.3", kind: "local", locator: corpus });
  await d.prepare(src.id, { graph: false });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dir, "../src/cli.ts"), "mcp"], env: { PATH: process.env.PATH ?? "", DOCIFY_HOME: home, DOCIFY_PROJECT: home }, stderr: "inherit" });
  await client.connect(transport);
  const tools = (await client.listTools()).tools.map(t => t.name);
  console.log("tools:", tools.join(", "));
  assert(tools.includes("docs_grep"));
  const sources = await text("docs_sources", { query: "bun" });
  const source = /^(\S+) \[ready\]/m.exec(sources)?.[1];
  assert.equal(source, src.id, sources);
  const search = await text("docs_search", { query: Bun.argv[2] ?? "WAL sidecar files", sources: [source], mode: "lexical", max_tokens: 1000 });
  const id = /id (p_[0-9a-f]{20})/.exec(search)?.[1];
  assert(id, search);
  const passage = await text("docs_read", { id, max_tokens: 500 });
  assert.match(passage, /^status: ok/m);
  assert(passage.includes(id), passage);
  assert.match(await text("docs_open", { source, path: "sqlite.mdx", heading: "Transactions", max_tokens: 500 }), /^status: ok/m);
  for (const tool of ["docs_search", "docs_scope"]) {
    assert.match(await text(tool, { ...(tool === "docs_search" ? { query: "WAL" } : {}), library: "bun", version: "9.9" }), /status: version_unavailable/);
  }
  // The reference is independent of the grep implementation. This MDX fixture keeps raw line numbers.
  const needle = "// Disable persistent WAL (needed on macOS)";
  const path = "sqlite.mdx";
  const lines = readFileSync(join(corpus, path), "utf8").split("\n");
  const expectedLine = lines.indexOf(needle) + 1;
  assert(expectedLine > 0 && lines.lastIndexOf(needle) + 1 === expectedLine, "fixture must contain one reference line");
  const hit = await text("docs_grep", { pattern: needle, sources: [source], path_globs: ["*.mdx"] });
  assert.match(hit, /^status: ok/m);
  const citation = /^(\S+) \| ("[^"\n]+") \| line (\d+) \| revision (\S+)/m.exec(hit);
  assert(citation, hit);
  const [, hitSource, quotedPath, number, revision] = citation;
  assert.equal(hitSource, source, hit);
  const hitPath: string = JSON.parse(quotedPath!);
  const line = Number(number);
  assert.equal(hitPath, path);
  assert.equal(line, expectedLine);
  const opened = await text("docs_open", { source, path: hitPath, start_line: line, end_line: line, expected_revision: revision });
  assert.match(opened, /^status: ok/m);
  assert(opened.split("\n").includes(`revision: ${revision}`), opened);
  assert(opened.split("\n").includes(`${line}\t${needle}`), opened);
  console.log(`Verified docs_grep → docs_open: ${source}, ${hitPath}:${line}, revision ${revision}, ${needle}`);
} finally {
  await client.close();
  d.close();
  embed.stop();
  rmSync(home, { recursive: true, force: true });
}
