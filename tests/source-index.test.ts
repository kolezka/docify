// Every prepare writes index.md next to the snapshot, and Graphify's wiki when the graph run gave one.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Docify } from "../src/core/docify.ts";
import { stagedName, unstageText, type GraphRunResult } from "../src/core/graph.ts";
import { exportSourceMarkdown } from "../src/core/source-export.ts";
import { fakeGraph, newDocify, tempDir, writeDocs } from "./helpers.ts";

const URL_ENV = "DOCIFY_TEST_SOURCE_INDEX_EMBED_URL";
const KEY_ENV = "DOCIFY_TEST_SOURCE_INDEX_EMBED_KEY";
const embedServer = Bun.serve({
  port: 0,
  async fetch(req) {
    const b = (await req.json()) as { model: string; input: string[] };
    return Response.json({ object: "list", model: b.model, data: b.input.map((t, index) => ({ object: "embedding", index, embedding: [t.length, 1, 2, 3] })) });
  },
});
const EMBED = { embeddingProvider: "openai", embeddingBaseUrlEnv: URL_ENV, embeddingApiKeyEnv: KEY_ENV, embeddingModel: "fake-embed", embeddingDims: 4, embeddingQueryPrefix: "" };

const guide = "# Guide\n\n## Install\n\nRun the installer once.\n\n### On macOS\n\nUse the package.\n\n## Usage\n\nCall frobnicate.\n";

// fakeGraph plus a wiki that names a staged file, as Graphify's articles do.
const wikiGraph = async (...args: Parameters<typeof fakeGraph>): Promise<GraphRunResult> => {
  const result = await fakeGraph(...args);
  const staged = stagedName("guide.md");
  const wiki = new Map([
    ["index.md", "# Knowledge Graph Index\n\n- [Community 0](Community_0.md)\n"],
    ["Community_0.md", `# Community 0\n\n- **Install** - \`${result.fileToPath.has(staged) ? staged : "?"}\`\n`],
  ]);
  return { ...result, wiki: new Map([...wiki].map(([name, text]) => [name, unstageText(text, result.fileToPath)])) };
};

let home: string;
let d: Docify;
const snapshot = (id: string) => {
  const gen = d.getGeneration(d.requireSource(id).active_generation!)!;
  return join(home, "snapshots", id, String(gen.id));
};
beforeAll(async () => {
  process.env[URL_ENV] = `http://127.0.0.1:${embedServer.port}`;
  process.env[KEY_ENV] = "sk-test";
  home = tempDir();
  d = newDocify(home, EMBED);
  d.addSource({ library: "lib", version: "1", kind: "local", locator: writeDocs(join(tempDir("docify-src-"), "lib"), { "guide.md": guide, "b.md": "# B\n\nText.\n" }) });
  d.addSource({ library: "plain", version: "1", kind: "local", locator: writeDocs(join(tempDir("docify-src-"), "plain"), { "guide.md": guide }) });
  d.addSource({ library: "broken", version: "1", kind: "local", locator: writeDocs(join(tempDir("docify-src-"), "broken"), { "guide.md": guide }) });
  await d.prepare("lib@1", { graphRunner: wikiGraph });
  await d.prepare("plain@1", { graph: false, graphRunner: fakeGraph });
  await d.prepare("broken@1", { graphRunner: async (...a: Parameters<typeof fakeGraph>) => ({ ...(await fakeGraph(...a)), wikiError: "graphify cluster-only exited 1: boom" }) });
});
afterAll(() => {
  embedServer.stop(true);
  d.close();
});

test("index.md lists every document with its heading outline, line ranges and passage ids", () => {
  expect(existsSync(join(snapshot("lib@1"), "index.md"))).toBe(true);
  const index = readFileSync(join(snapshot("lib@1"), "index.md"), "utf8");
  const gen = d.requireSource("lib@1").active_generation!;
  expect(index).toContain("# lib 1");
  expect(index).toContain(`generation ${gen}`);
  expect(index).toContain("2 documents");
  // Sorted by path.
  expect(index.indexOf("## `b.md`")).toBeLessThan(index.indexOf("## `guide.md`"));
  expect(index).toContain("Title: Guide");
  const passages = d.db
    .query<{ id: string; heading_path: string; start_line: number; end_line: number }, [number]>(
      "SELECT p.id, p.heading_path, p.start_line, p.end_line FROM passages p JOIN documents doc ON doc.id = p.document_id WHERE p.generation_id = ? AND doc.path = 'guide.md' ORDER BY ord",
    )
    .all(gen);
  const onMac = passages.find((p) => JSON.parse(p.heading_path).at(-1) === "On macOS")!;
  expect(index).toContain(`- On macOS (lines ${onMac.start_line}-${onMac.end_line}, ${onMac.id})`);
  // A heading spans the passages of its subsections and is nested above them.
  const install = passages.filter((p) => JSON.parse(p.heading_path).includes("Install"));
  const installLine = `- Install (lines ${install[0]!.start_line}-${Math.max(...install.map((p) => p.end_line))}, ${install[0]!.id})`;
  expect(index).toContain(installLine);
  expect(index.split("\n").find((l) => l.includes("On macOS"))!.indexOf("-")).toBeGreaterThan(index.split("\n").find((l) => l.includes(installLine))!.indexOf("-"));
});

test("index.md is written without a graph too", () => {
  expect(existsSync(join(snapshot("plain@1"), "index.md"))).toBe(true);
  expect(readFileSync(join(snapshot("plain@1"), "index.md"), "utf8")).toContain("graph skipped");
  expect(existsSync(join(snapshot("plain@1"), "wiki"))).toBe(false);
});

test("the graph wiki lands in the snapshot with real paths instead of staged names", () => {
  const wiki = join(snapshot("lib@1"), "wiki");
  expect(existsSync(wiki)).toBe(true);
  expect(readdirSync(wiki).sort()).toEqual(["Community_0.md", "index.md"]);
  const article = readFileSync(join(wiki, "Community_0.md"), "utf8");
  expect(article).toContain("`guide.md`");
  expect(article).not.toMatch(/doc[0-9a-f]{12}/);
});

test("a wiki failure keeps the generation and says why", () => {
  expect(d.requireSource("broken@1").active_generation).not.toBeNull();
  expect(existsSync(join(snapshot("broken@1"), "wiki"))).toBe(false);
  expect(existsSync(join(snapshot("broken@1"), "index.md"))).toBe(true);
  expect(d.logs.read().lines.filter((l) => l.source === "broken@1").map((l) => l.text).join("\n")).toContain("No graph wiki for this generation: graphify cluster-only exited 1: boom");
});

test("the source export carries index.md and the wiki", async () => {
  const { bytes, manifest } = await exportSourceMarkdown(d, "lib@1");
  expect(manifest.index).toBe("index.md");
  expect(manifest.wiki).toEqual(["wiki/Community_0.md", "wiki/index.md"]);
  const names = [...(await new Bun.Archive(bytes).files()).keys()];
  expect(names).toContain("lib@1/index.md");
  expect(names).toContain("lib@1/wiki/Community_0.md");
  const plain = await exportSourceMarkdown(d, "plain@1");
  expect(plain.manifest.wiki).toEqual([]);
});

test("unstageText maps staged folders and files to real paths but leaves link targets alone", () => {
  const path = "infra/net/main.tf";
  const staged = stagedName(path, "code");
  const file = staged.split("/").pop()!;
  const map = new Map([[file, path]]);
  expect(unstageText(`Source: \`${staged}\` and [${file}](${file}.md)`, map)).toBe(`Source: \`${path}\` and [${path}](${file}.md)`);
});
