import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Docify, DocifyError } from "../src/core/docify.ts";
import { exportSourceMarkdown } from "../src/core/source-export.ts";
import { open } from "../src/core/search.ts";
import { startServer } from "../src/web/server.ts";
import { fakeGraph, newDocify, tempDir, writeDocs } from "./helpers.ts";

// A local stand-in for an embedding server, so these tests need no model files.
const URL_ENV = "DOCIFY_TEST_SOURCE_EXPORT_EMBED_URL";
const KEY_ENV = "DOCIFY_TEST_SOURCE_EXPORT_EMBED_KEY";
const embedServer = Bun.serve({
  port: 0,
  async fetch(req) {
    const b = (await req.json()) as { model: string; input: string[] };
    return Response.json({ object: "list", model: b.model, data: b.input.map((t, index) => ({ object: "embedding", index, embedding: [t.length, 1, 2, 3] })) });
  },
});
const EMBED = { embeddingProvider: "openai", embeddingBaseUrlEnv: URL_ENV, embeddingApiKeyEnv: KEY_ENV, embeddingModel: "fake-embed", embeddingDims: 4, embeddingQueryPrefix: "" };

const guide = "# Guide\n\n## Install\n\nRun the installer once.\n\n## Usage\n\nCall the frobnicate function.\n";
const nested = "# Nested\n\n## Deep\n\nThe zanzibar option tunes caching.\n";

let home: string;
let d: Docify;
beforeAll(async () => {
  process.env[URL_ENV] = `http://127.0.0.1:${embedServer.port}`;
  process.env[KEY_ENV] = "sk-test";
  home = tempDir();
  d = newDocify(home, EMBED);
  const lib = writeDocs(join(tempDir("docify-src-"), "lib"), { "guide.md": guide });
  writeDocs(join(lib, "api"), { "nested.md": nested });
  d.addSource({ library: "lib", version: "1", kind: "local", locator: lib });
  d.addSource({ library: "nograph", version: "1", kind: "local", locator: writeDocs(join(tempDir("docify-src-"), "nograph"), { "a.md": guide }) });
  d.addSource({ library: "empty", version: "1", kind: "local", locator: writeDocs(join(tempDir("docify-src-"), "empty"), { "a.md": guide }) });
  await d.prepare("lib@1", { graphRunner: fakeGraph });
  await d.prepare("nograph@1", { graph: false, graphRunner: fakeGraph });
});
afterAll(() => {
  embedServer.stop(true);
  d.close();
});

async function unpack(bytes: Uint8Array): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const [name, file] of await new Bun.Archive(bytes).files()) files.set(name, await file.text());
  return files;
}

async function normalizedText(path: string): Promise<string> {
  const r = await open(d, { source: "lib@1", path, startLine: 1, maxTokens: 100_000 });
  expect(r.status).toBe("ok");
  return r.text;
}

test("exports every document's normalized Markdown with a manifest and no graph by default", async () => {
  const { bytes, filename, manifest } = await exportSourceMarkdown(d, "lib@1");
  expect(gunzipSync(bytes).byteLength).toBeGreaterThan(0);
  const files = await unpack(bytes);
  expect([...files.keys()].sort()).toEqual(["lib@1/docs/api/nested.md", "lib@1/docs/guide.md", "lib@1/index.md", "lib@1/manifest.json"]);
  // The archived text is the stored normalized copy, the same text `open` serves.
  expect(await normalizedText("guide.md")).toContain(files.get("lib@1/docs/guide.md")!.trimEnd().split("\n").at(-1)!);
  expect(files.get("lib@1/docs/guide.md")).toContain("Call the frobnicate function.");
  expect(files.get("lib@1/docs/api/nested.md")).toContain("zanzibar");
  const stored = JSON.parse(files.get("lib@1/manifest.json")!);
  expect(stored).toEqual(manifest);
  expect(manifest).toMatchObject({ format: "docify-source-markdown", source: "lib@1", library: "lib", version: "1", graph: { included: false, status: "ok", file: null } });
  expect(manifest.documents.map((doc) => [doc.file, doc.path])).toEqual([
    ["docs/api/nested.md", "api/nested.md"],
    ["docs/guide.md", "guide.md"],
  ]);
  expect(filename).toBe(`lib@1-${manifest.generation}.tar.gz`);
});

test("adds graph.json from the same generation when asked", async () => {
  const { bytes, filename, manifest } = await exportSourceMarkdown(d, "lib@1", { graph: true });
  const files = await unpack(bytes);
  const graph = JSON.parse(files.get("lib@1/graph.json")!);
  expect(graph.generation).toBe(manifest.generation);
  expect(graph.nodes.map((n: { label: string }) => n.label).sort()).toEqual(["Deep", "Guide", "Install", "Nested", "Usage"]);
  expect(graph.edges.length).toBeGreaterThan(0);
  expect(manifest.graph).toEqual({ included: true, status: "ok", file: "graph.json" });
  expect(filename).toBe(`lib@1-${manifest.generation}-graph.tar.gz`);
});

test("graph auto adds graph.json only when the generation has a graph", async () => {
  const withGraph = await exportSourceMarkdown(d, "lib@1", { graph: "auto" });
  expect((await unpack(withGraph.bytes)).has("lib@1/graph.json")).toBe(true);
  expect(withGraph.manifest.graph).toEqual({ included: true, status: "ok", file: "graph.json" });
  const without = await exportSourceMarkdown(d, "nograph@1", { graph: "auto" });
  const files = await unpack(without.bytes);
  expect(files.has("nograph@1/graph.json")).toBe(false);
  expect(files.has("nograph@1/docs/a.md")).toBe(true);
  expect(without.manifest.graph.included).toBe(false);
});

test("refuses a graph the generation does not have, and a source that is not prepared", async () => {
  const graphless = await exportSourceMarkdown(d, "nograph@1");
  expect((await unpack(graphless.bytes)).has("nograph@1/docs/a.md")).toBe(true);
  await expect(exportSourceMarkdown(d, "nograph@1", { graph: true })).rejects.toMatchObject({ code: "graph_unavailable" });
  await expect(exportSourceMarkdown(d, "empty@1")).rejects.toMatchObject({ code: "not_indexed" });
  await expect(exportSourceMarkdown(d, "missing@1")).rejects.toBeInstanceOf(DocifyError);
});

test("fails instead of leaving out a document whose stored text changed", async () => {
  const home2 = tempDir();
  const d2 = newDocify(home2, EMBED);
  try {
    d2.addSource({ library: "lib", version: "1", kind: "local", locator: writeDocs(join(tempDir("docify-src-"), "lib"), { "guide.md": guide, "other.md": nested }) });
    await d2.prepare("lib@1", { graph: false });
    const gen = d2.getSource("lib@1")!.active_generation!;
    const dir = join(home2, "snapshots", "lib@1", String(gen), "normalized");
    const file = readdirSync(dir).find((name) => name.startsWith("guide"))!;
    writeFileSync(join(dir, file), "tampered");
    await expect(exportSourceMarkdown(d2, "lib@1")).rejects.toMatchObject({ code: "snapshot_unavailable" });
  } finally {
    d2.close();
  }
});

test("GET /api/sources/:id/export serves the archive and maps refusals to 409", async () => {
  const server = await startServer(0, { docify: d, quiet: true, project: tempDir("docify-project-"), token: "a".repeat(32) });
  try {
    const base = `http://127.0.0.1:${server.port}`;
    const headers = { "x-docify-token": server.token! };
    const res = await fetch(`${base}/api/sources/lib@1/export?graph=1`, { headers });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/gzip");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="lib@1-\d+-graph\.tar\.gz"$/);
    const files = await unpack(new Uint8Array(await res.arrayBuffer()));
    expect(files.has("lib@1/graph.json")).toBe(true);
    expect(files.has("lib@1/docs/guide.md")).toBe(true);

    const plain = await fetch(`${base}/api/sources/lib@1/export`, { headers });
    expect((await unpack(new Uint8Array(await plain.arrayBuffer()))).has("lib@1/graph.json")).toBe(false);

    const refused = await fetch(`${base}/api/sources/nograph@1/export?graph=1`, { headers });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe("graph_unavailable");
    const auto = await fetch(`${base}/api/sources/nograph@1/export?graph=auto`, { headers });
    expect(auto.status).toBe(200);
    expect((await unpack(new Uint8Array(await auto.arrayBuffer()))).has("nograph@1/docs/a.md")).toBe(true);
    const autoGraph = await fetch(`${base}/api/sources/lib@1/export?graph=auto`, { headers });
    expect((await unpack(new Uint8Array(await autoGraph.arrayBuffer()))).has("lib@1/graph.json")).toBe(true);
    expect((await fetch(`${base}/api/sources/lib@1/export?graph=yes`, { headers })).status).toBe(400);
    expect((await fetch(`${base}/api/sources/empty@1/export`, { headers })).status).toBe(409);
    expect((await fetch(`${base}/api/sources/lib@1/export`)).status).toBe(401);
  } finally {
    server.stop(true);
  }
});
