import { afterAll, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { collectLocal, DEFAULT_LIMITS } from "../src/core/collect.ts";
import * as configModule from "../src/core/config.ts";
import * as docifyModule from "../src/core/docify.ts";
import { renderSources, search, sources } from "../src/core/search.ts";
import { newDocify, tempDir, writeDocs } from "./helpers.ts";

// Namespace imports keep the collector tests runnable against code without the new exports.
const { loadConfig, saveConfig, validateConfigPatch, ConfigError } = configModule;
const resolveLocalLimits = (docifyModule as Record<string, unknown>).resolveLocalLimits as (config: object, local?: unknown) => { maxDocuments: number; maxTotalMb: number };

const dirs: string[] = [];
const dir = (prefix?: string) => {
  const d = tempDir(prefix);
  dirs.push(d);
  return d;
};
const service = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (new URL(req.url).pathname !== "/api/embed") return new Response("not found", { status: 404 });
    const { input } = await req.json() as { input: string[] };
    return Response.json({ embeddings: input.map(() => [1, 2, 3, 4]) });
  },
});
const embed = { embeddingProvider: "ollama" as const, embeddingUrl: `http://127.0.0.1:${service.port}`, embeddingModel: "test", embeddingDims: 4, embeddingQueryPrefix: "", graph: null };
afterAll(() => {
  service.stop(true);
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const quiet = () => {};
function folder(count: number, body = "# Doc\n\ntext\n") {
  const root = dir("docify-local-");
  for (let i = 0; i < count; i++) writeFileSync(join(root, `doc-${String(i).padStart(5, "0")}.md`), body);
  return root;
}

test("the default collector accepts a folder over the old 2,000-document cap", () => {
  expect(collectLocal(folder(2001), DEFAULT_LIMITS, quiet)).toHaveLength(2001);
});

test("the document limit accepts exactly its count and refuses one more", () => {
  const limits = { ...DEFAULT_LIMITS, maxDocuments: 3 };
  expect(collectLocal(folder(3), limits, quiet)).toHaveLength(3);
  expect(() => collectLocal(folder(4), limits, quiet)).toThrow(/more than 3 documents/);
});

test("the total size limit accepts exactly its bytes and refuses one more", () => {
  const body = "# Doc\n\n0123456789\n"; // 19 bytes
  const exact = { ...DEFAULT_LIMITS, maxTotalBytes: 3 * body.length };
  expect(collectLocal(folder(3, body), exact, quiet)).toHaveLength(3);
  expect(() => collectLocal(folder(3, body), { ...exact, maxTotalBytes: 3 * body.length - 1 }, quiet)).toThrow(/total size limit/);
});

test("ignored paths do not count against the document limit", () => {
  const root = folder(3);
  writeFileSync(join(root, "skip.md"), "# Skip\n");
  const docs = collectLocal(root, { ...DEFAULT_LIMITS, maxDocuments: 3 }, quiet, [/^skip/]);
  expect(docs.map((d) => d.path)).not.toContain("skip.md");
  expect(docs).toHaveLength(3);
});

test("zero disables only its own limit, and the per-file limit still skips large files", () => {
  const body = "# Doc\n\n0123456789\n";
  expect(collectLocal(folder(5, body), { ...DEFAULT_LIMITS, maxDocuments: 0 }, quiet)).toHaveLength(5);
  expect(() => collectLocal(folder(5, body), { ...DEFAULT_LIMITS, maxDocuments: 0, maxTotalBytes: 4 * body.length }, quiet)).toThrow(/total size limit/);
  expect(() => collectLocal(folder(5, body), { ...DEFAULT_LIMITS, maxDocuments: 4, maxTotalBytes: Number.POSITIVE_INFINITY }, quiet)).toThrow(/more than 4 documents/);
  const root = folder(2, body);
  writeFileSync(join(root, "big.md"), "# Big\n" + "x".repeat(100));
  const docs = collectLocal(root, { ...DEFAULT_LIMITS, maxDocuments: 0, maxTotalBytes: Number.POSITIVE_INFINITY, maxBytesPerPage: 50 }, quiet);
  expect(docs.map((d) => d.path).sort()).toEqual(["doc-00000.md", "doc-00001.md"]);
});

test("local limits default to 10,000 documents and 50 MB, are saved and reject invalid values", () => {
  const home = dir();
  expect(loadConfig(home)).toMatchObject({ localMaxDocuments: 10_000, localMaxTotalMb: 50 });
  saveConfig(home, { localMaxDocuments: 0, localMaxTotalMb: 0 });
  expect(loadConfig(home)).toMatchObject({ localMaxDocuments: 0, localMaxTotalMb: 0 });
  saveConfig(home, { localMaxDocuments: 25_000 });
  expect(loadConfig(home)).toMatchObject({ localMaxDocuments: 25_000, localMaxTotalMb: 0 });
  for (const key of ["localMaxDocuments", "localMaxTotalMb"]) {
    for (const value of [-1, 1.5, "3", null, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => validateConfigPatch({ [key]: value })).toThrow(ConfigError);
    }
  }
  expect(() => validateConfigPatch({ localMaxTotalMb: configModule.MAX_TOTAL_MB + 1 })).toThrow(ConfigError);
  expect(validateConfigPatch({ localMaxTotalMb: configModule.MAX_TOTAL_MB })).toEqual({ localMaxTotalMb: configModule.MAX_TOTAL_MB });
  const broken = dir();
  writeFileSync(join(broken, "config.json"), JSON.stringify({ localMaxDocuments: -5 }));
  expect(() => loadConfig(broken)).toThrow(ConfigError);
  writeFileSync(join(broken, "config.json"), JSON.stringify({ localMaxTotalMb: "50" }));
  expect(() => loadConfig(broken)).toThrow(ConfigError);
});

test("source overrides win over the global limits, each key falling back on its own", () => {
  const config = { localMaxDocuments: 10_000, localMaxTotalMb: 50 };
  expect(resolveLocalLimits(config)).toEqual({ maxDocuments: 10_000, maxTotalMb: 50 });
  expect(resolveLocalLimits(config, {})).toEqual({ maxDocuments: 10_000, maxTotalMb: 50 });
  expect(resolveLocalLimits(config, { maxDocuments: 0 })).toEqual({ maxDocuments: 0, maxTotalMb: 50 });
  expect(resolveLocalLimits(config, { maxDocuments: null, maxTotalMb: 0 })).toEqual({ maxDocuments: 10_000, maxTotalMb: 0 });
});

test("a refresh over the limit fails and leaves the active generation serving", async () => {
  const home = dir();
  const root = writeDocs(dir("docify-local-"), { "a.md": "# Alpha\n\nalpha words\n", "b.md": "# Beta\n\nbeta words\n" });
  const d = newDocify(home, { ...embed, localMaxDocuments: 2 });
  try {
    const id = d.addSource({ library: "local", kind: "local", locator: root }).id;
    await d.prepare(id);
    const active = d.requireSource(id).active_generation;
    expect(active).not.toBeNull();
    writeFileSync(join(root, "c.md"), "# Gamma\n\ngamma words\n");
    await expect(d.prepare(id)).rejects.toThrow(/more than 2 documents/);
    expect(d.requireSource(id).active_generation).toBe(active);
    expect(sources(d).find((s) => s.id === id)?.state).toBe("stale");
    const hit = await search(d, { query: "alpha", mode: "lexical" });
    expect(hit.status).toBe("ok");
    // A per-source zero lifts only the document limit; the global size limit still applies.
    d.db.run("UPDATE sources SET options = ? WHERE id = ?", [JSON.stringify({ localLimits: { maxDocuments: 0 } }), id]);
    await d.prepare(id);
    expect(d.requireSource(id).active_generation).not.toBe(active);
  } finally { d.close(); }
});

// Raw bytes count against the size limit; the <style> padding is dropped by normalization, so the
// prepare after the collector stays cheap (a 1 MB run of plain whitespace is slow to tokenize).
function sizedHtml(bytes: number) {
  const head = "<html><body><h1>Pad</h1><p>padding words</p><style>";
  const tail = "</style></body></html>";
  return head + " ".repeat(bytes - head.length - tail.length) + tail;
}

test("a prepare accepts exactly 1 MB (1,000,000 bytes), refuses one byte more, and zero lifts the size limit", async () => {
  const home = dir();
  const root = dir("docify-local-");
  writeFileSync(join(root, "pad.html"), sizedHtml(1_000_000));
  const d = newDocify(home, { ...embed, localMaxTotalMb: 1 });
  try {
    const id = d.addSource({ library: "sized", kind: "local", locator: root }).id;
    await d.prepare(id);
    const active = d.requireSource(id).active_generation;
    expect(active).not.toBeNull();
    writeFileSync(join(root, "pad.html"), sizedHtml(1_000_001));
    await expect(d.prepare(id)).rejects.toThrow(/total size limit/);
    expect(d.requireSource(id).active_generation).toBe(active);
    d.updateSourceLocalLimits(id, { maxTotalMb: 0 });
    expect(sources(d).find((s) => s.id === id)?.effectiveLocalLimits).toEqual({ maxDocuments: 10_000, maxTotalMb: 0 });
    await d.prepare(id);
    expect(d.requireSource(id).active_generation).not.toBe(active);
  } finally { d.close(); }
});

test("a malformed stored override is an explicit error for prepare and the source list, a null key inherits", async () => {
  const home = dir();
  const root = writeDocs(dir("docify-local-"), { "a.md": "# Alpha\n\nalpha words\n" });
  const d = newDocify(home, { ...embed, localMaxTotalMb: 1 });
  try {
    const id = d.addSource({ library: "corrupt", kind: "local", locator: root }).id;
    const healthy = d.addSource({ library: "healthy", kind: "local", locator: root, localLimits: { maxDocuments: 4 } }).id;
    const missing = d.addSource({ library: "missing", kind: "local", locator: root }).id;
    const store = (localLimits: unknown) => d.db.run("UPDATE sources SET options = ? WHERE id = ?", [JSON.stringify({ localLimits }), id]);
    const row = (sourceId: string) => sources(d).find((s) => s.id === sourceId)!;
    for (const bad of [{ maxTotalMb: "1" }, { maxDocuments: "0" }, { maxDocuments: -1 }, { maxTotalMb: 1.5 }, { maxPages: 3 }, "5", [], 7]) {
      store(bad);
      await expect(d.prepare(id)).rejects.toThrow(/localLimits/);
      // The list keeps working: the broken row reports the error and no limits, never the defaults.
      expect(row(id)).toMatchObject({ localLimits: null, effectiveLocalLimits: null, localLimitsError: expect.stringContaining("localLimits") });
      expect(row(healthy)).toMatchObject({ localLimits: { maxDocuments: 4 }, effectiveLocalLimits: { maxDocuments: 4, maxTotalMb: 1 }, localLimitsError: null });
      expect(row(missing)).toMatchObject({ localLimits: {}, effectiveLocalLimits: { maxDocuments: 10_000, maxTotalMb: 1 }, localLimitsError: null });
      expect(renderSources(sources(d))).toContain(`local limits: unreadable, ${row(id).localLimitsError}`);
      expect(() => d.updateSourceLocalLimits(id, { maxDocuments: 5 })).toThrow(/localLimits/);
    }
    expect(renderSources(sources(d).filter((s) => s.id !== id))).not.toContain("local limits: unreadable");
    expect(d.requireSource(id).active_generation).toBeNull();
    // Resetting the whole object repairs a malformed row.
    d.updateSourceLocalLimits(id, null);
    expect(JSON.parse(d.requireSource(id).options).localLimits).toBeUndefined();
    store({ maxDocuments: null, maxTotalMb: 0 });
    expect(sources(d).find((s) => s.id === id)).toMatchObject({ localLimits: { maxTotalMb: 0 }, effectiveLocalLimits: { maxDocuments: 10_000, maxTotalMb: 0 } });
    await d.prepare(id);
    expect(d.requireSource(id).active_generation).not.toBeNull();
  } finally { d.close(); }
});

test("a stored null is inherited alike by the list, prepare and a per-field edit; a request null still resets", async () => {
  const home = dir();
  const root = writeDocs(dir("docify-local-"), { "a.md": "# Alpha\n\nalpha words\n", "b.md": "# Beta\n\nbeta words\n" });
  const d = newDocify(home, { ...embed, localMaxDocuments: 1 });
  try {
    const id = d.addSource({ library: "nulls", kind: "local", locator: root }).id;
    const store = (localLimits: unknown) => d.db.run("UPDATE sources SET options = ? WHERE id = ?", [JSON.stringify({ ignore: ["^x/"], localLimits }), id]);
    const saved = () => JSON.parse(d.requireSource(id).options);
    store(null);
    expect(sources(d).find((s) => s.id === id)).toMatchObject({ localLimits: {}, effectiveLocalLimits: { maxDocuments: 1 }, localLimitsError: null });
    await expect(d.prepare(id)).rejects.toThrow(/more than 1 document/);
    d.updateSourceLocalLimits(id, { maxTotalMb: 9 });
    expect(saved()).toEqual({ ignore: ["^x/"], localLimits: { maxTotalMb: 9 } });
    store({ maxDocuments: null, maxTotalMb: 9 });
    d.updateSourceLocalLimits(id, { maxDocuments: 0 });
    expect(saved().localLimits).toEqual({ maxDocuments: 0, maxTotalMb: 9 });
    await d.prepare(id);
    d.updateSourceLocalLimits(id, { maxTotalMb: null });
    expect(saved().localLimits).toEqual({ maxDocuments: 0 });
    d.updateSourceLocalLimits(id, null);
    expect(saved()).toEqual({ ignore: ["^x/"] });
  } finally { d.close(); }
});
