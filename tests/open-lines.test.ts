import { test, expect, beforeAll, afterAll } from "bun:test";
import { readdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Docify } from "../src/core/docify.ts";
import { open, type OpenResult } from "../src/core/search.ts";
import { countTokens } from "../src/core/tokens.ts";
import { grep } from "../src/core/grep.ts";
import { fakeGraph, newDocify, tempDir, writeDocs } from "./helpers.ts";

const URL_ENV = "DOCIFY_TEST_OPEN_LINES_EMBED_URL";
const KEY_ENV = "DOCIFY_TEST_OPEN_LINES_EMBED_KEY";
const embedServer = Bun.serve({
  port: 0,
  async fetch(req) {
    const b = (await req.json()) as { model: string; input: string[] };
    return Response.json({ object: "list", model: b.model, data: b.input.map((t, index) => ({ object: "embedding", index, embedding: [t.length, 1, 2, 3] })) });
  },
});
const config = () => ({ embeddingProvider: "openai", embeddingBaseUrlEnv: URL_ENV, embeddingApiKeyEnv: KEY_ENV, embeddingModel: "fake-embed", embeddingDims: 4, embeddingQueryPrefix: "" });

// Blank runs, a fence split across many lines, and a long line of astral and CJK characters.
const blank = ["# Blank", "", "", "", "Para one.", "", "", "## Two", "", "Para two.", ""].join("\n");
const fence = "```ts\n" + Array.from({ length: 80 }, (_, i) => `const value${i} = compute(${i}); // step ${i}`).join("\n") + "\n```";
const unicode = ["# Unicode", "", "## Body", "", "😀🎉漢字かな".repeat(400), "", fence, "", "Tail ünïcödé line.", ""].join("\n");
const crlf = "# CRLF\r\n\r\n```ts\r\nconst a = 1;\r\nconst b = 2;\r\n```\r\n\r\nAfter.\r\n";
const html = "<!doctype html><html><head><title>Page</title></head><body><main><h1>Page</h1><p>First paragraph.</p><pre><code>let x = 1;\nlet y = 2;</code></pre><p>Last.</p></main></body></html>";
const oddDir = "dir with spaces/ünï #odd/" + "deep-".repeat(20) + "x";
const oddPath = `${oddDir}/name (1) & more.md`;

let d: Docify;
let home: string;
let srcDir: string;

const normalizedText = (docify: Docify, h: string, source: string, path: string) => {
  const gen = docify.getSource(source)!.active_generation!;
  const row = docify.db.query<{ normalized_file: string }, [number, string]>("SELECT normalized_file FROM documents WHERE generation_id = ? AND path = ?").get(gen, path)!;
  const rel = row.normalized_file.split(`${join("snapshots", source, String(gen))}/`)[1]!;
  const bytes = readFileSync(join(h, "snapshots", source, String(gen), rel));
  return { file: join(h, "snapshots", source, String(gen), rel), text: (rel.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8") };
};

// Reads the whole range through cursors and checks every page against the budget.
function readAll(docify: Docify, source: string, path: string, maxTokens: number, first: { startLine?: number; endLine?: number } = { startLine: 1 }) {
  const pages: OpenResult[] = [];
  let r = open(docify, { source, path, maxTokens, ...first });
  for (;;) {
    expect(r.status).toBe("ok");
    expect(r.tokens).toBeLessThanOrEqual(maxTokens);
    expect(r.tokens).toBe(countTokens(r.text));
    expect(r.text).toContain(`revision: ${r.revision}`);
    pages.push(r);
    if (!r.cursor) break;
    expect(r.text).toContain(`cursor: ${r.cursor}`);
    expect(pages.length).toBeLessThan(500);
    r = open(docify, { source, path, maxTokens, cursor: r.cursor, expectedRevision: r.revision });
  }
  return pages;
}

beforeAll(async () => {
  process.env[URL_ENV] = `http://127.0.0.1:${embedServer.port}`;
  process.env[KEY_ENV] = "sk-test";
  home = tempDir();
  d = newDocify(home, config());
  srcDir = writeDocs(join(tempDir("docify-src-"), "lib"), { "blank.md": blank, "unicode.md": unicode, "crlf.md": crlf, "page.html": html, "other.md": "# Other\n\nText.\n", "dense.md": "# Dense\n" + "\n".repeat(1500) + "last" });
  writeDocs(join(srcDir, oddDir), { "name (1) & more.md": "# Odd\n\nOdd body.\n" });
  d.addSource({ library: "lib", version: "1", kind: "local", locator: srcDir });
  await d.prepare("lib@1", { graphRunner: fakeGraph });
});
afterAll(() => {
  d.close();
  embedServer.stop(true);
  delete process.env[URL_ENV];
  delete process.env[KEY_ENV];
  rmSync(home, { recursive: true, force: true });
});

test("startLine 1 returns the exact normalized document with a revision and no cursor", () => {
  const { text } = normalizedText(d, home, "lib@1", "blank.md");
  const r = open(d, { source: "lib@1", path: "blank.md", startLine: 1 });
  expect(r.status).toBe("ok");
  expect(r.content).toBe(text);
  expect(r.startLine).toBe(1);
  expect(r.totalLines).toBe(text.split("\n").length - (text.endsWith("\n") ? 1 : 0));
  expect(r.endLine).toBe(r.totalLines!);
  expect(r.cursor).toBeNull();
  expect(r.revision).toMatch(/^r1\./);
  expect(r.text).toContain(`revision: ${r.revision}`);
  expect(r.text).toContain(`lines: 1-${r.totalLines} of ${r.totalLines}`);
  expect(r.text).not.toContain("cursor:");
  // Legacy fields stay present and empty in line mode.
  expect(r.passages).toEqual([]);
  expect(r.continueFrom).toBeNull();
  expect(r.heading).toBeNull();
});

test("a range is 1-based and inclusive, keeps blank lines, and clamps its end to EOF", () => {
  const lines = normalizedText(d, home, "lib@1", "blank.md").text.split(/(?<=\n)/);
  const r = open(d, { source: "lib@1", path: "blank.md", startLine: 2, endLine: 5 });
  expect(r.content).toBe(lines.slice(1, 5).join(""));
  expect([r.startLine, r.endLine]).toEqual([2, 5]);
  const tail = open(d, { source: "lib@1", path: "blank.md", startLine: 9, endLine: 999 });
  expect(tail.endLine).toBe(lines.length);
  expect(tail.content).toBe(lines.slice(8).join(""));
  expect(tail.cursor).toBeNull();
  const only = open(d, { source: "lib@1", path: "blank.md", startLine: 1, endLine: 1 });
  expect(only.content).toBe("# Blank\n");
});

test("paged blank lines preserve coordinates through an unterminated last line", () => {
  const pages = readAll(d, "lib@1", "dense.md", 200, { startLine: 1420 });
  expect(pages.length).toBeGreaterThan(1);
  expect(pages[0]!.totalLines).toBe(1502);
  expect(pages.at(-1)!.endLine).toBe(1502);
  expect(pages.map(p => p.content).join("")).toBe("\n".repeat(82) + "last");
});

test("a start beyond EOF is out_of_range with the line count", () => {
  const r = open(d, { source: "lib@1", path: "blank.md", startLine: 500 });
  expect(r.status).toBe("out_of_range");
  expect(r.totalLines).toBe(11 - 1);
  expect(r.text).toContain("status: out_of_range");
  expect(r.content).toBeUndefined();
});

test("invalid ranges and mixed selectors are rejected with the field", () => {
  const err = (input: Record<string, unknown>) => {
    try {
      open(d, { source: "lib@1", path: "blank.md", ...input } as never);
    } catch (e) {
      return { code: (e as { code: string }).code, field: (e as { field?: string }).field };
    }
    return null;
  };
  expect(err({ endLine: 1 })).toEqual({ code: "invalid_input", field: "endLine" });
  expect(err({ expectedRevision: "r1.any" })).toEqual({ code: "invalid_input", field: "expectedRevision" });
  expect(err({ startLine: 0 })).toEqual({ code: "invalid_input", field: "startLine" });
  expect(err({ startLine: 1.5 })).toEqual({ code: "invalid_input", field: "startLine" });
  expect(err({ startLine: Number.NaN })).toEqual({ code: "invalid_input", field: "startLine" });
  expect(err({ startLine: 5, endLine: 4 })).toEqual({ code: "invalid_input", field: "endLine" });
  expect(err({ startLine: 1, heading: "Two" })).toEqual({ code: "invalid_input", field: "heading" });
  const first = open(d, { source: "lib@1", path: "unicode.md", startLine: 1, maxTokens: 200 });
  expect(first.cursor).toBeString();
  expect(err({ cursor: first.cursor, startLine: 1 })).toEqual({ code: "invalid_input", field: "cursor" });
  expect(err({ cursor: "nope" })).toEqual({ code: "invalid_input", field: "cursor" });
  // A cursor edited to point elsewhere, or used for another document, is refused.
  const tampered = first.cursor!.replace(/^c1\.(\d+)\.(\d+)\./, (_m, g, l) => `c1.${g}.${Number(l) + 1}.`);
  expect(err({ path: "unicode.md", cursor: tampered })).toEqual({ code: "invalid_input", field: "cursor" });
  expect(err({ path: "other.md", cursor: first.cursor })).toEqual({ code: "invalid_input", field: "cursor" });
  expect(err({ path: "other.md", startLine: 1, expectedRevision: first.revision })).toEqual({ code: "invalid_input", field: "expectedRevision" });
  expect(err({ startLine: 1, expectedRevision: "r1.zz" })).toEqual({ code: "invalid_input", field: "expectedRevision" });
  // Legacy heading mode is untouched.
  const h = open(d, { source: "lib@1", path: "blank.md", heading: "Two" });
  expect(h.status).toBe("ok");
  expect(h.revision).toBeUndefined();
  expect(h.section).toEqual(["Blank", "Two"]);
});

test("cursor pages reassemble the exact text across blank lines, a split fence and a long Unicode line", () => {
  for (const path of ["unicode.md", "blank.md"]) {
    const { text } = normalizedText(d, home, "lib@1", path);
    const pages = readAll(d, "lib@1", path, 200);
    if (path === "unicode.md") {
      expect(pages.length).toBeGreaterThan(3);
      // The long line needed more than one page, and no page split a surrogate pair.
      expect(pages.some((p) => p.text.includes("(part of a long line)"))).toBe(true);
      for (const p of pages) expect(p.content!).toBe(Buffer.from(p.content!, "utf8").toString("utf8"));
      expect(pages.some((p) => p.content!.includes("```ts") && !p.content!.includes("const value79"))).toBe(true);
    }
    expect(pages.map((p) => p.content).join("")).toBe(text);
    expect(new Set(pages.map((p) => p.revision)).size).toBe(1);
  }
  // A bounded range ends at its own end, not at EOF.
  const ranged = readAll(d, "lib@1", "unicode.md", 200, { startLine: 5, endLine: 40 });
  const lines = normalizedText(d, home, "lib@1", "unicode.md").text.split(/(?<=\n)/);
  expect(ranged.map((p) => p.content).join("")).toBe(lines.slice(4, 40).join(""));
  expect(ranged.at(-1)!.endLine).toBe(40);
});

test("CRLF code and HTML read as their normalized text", () => {
  const c = open(d, { source: "lib@1", path: "crlf.md", startLine: 1 });
  expect(c.content).toBe(normalizedText(d, home, "lib@1", "crlf.md").text);
  expect(c.content).not.toContain("\r");
  expect(c.content).toContain("```ts\nconst a = 1;\nconst b = 2;\n```\n");
  const h = open(d, { source: "lib@1", path: "page.html", startLine: 1 });
  expect(h.status).toBe("ok");
  expect(h.content).toBe(normalizedText(d, home, "lib@1", "page.html").text);
  expect(h.content).toContain("First paragraph.");
  expect(h.content).not.toContain("<p>");
});

test("long and odd paths open by line", () => {
  const r = open(d, { source: "lib@1", path: oddPath, startLine: 1 });
  expect(r.status).toBe("ok");
  expect(r.content).toBe("# Odd\n\nOdd body.\n");
});

test("grep revisions and page cursors disambiguate two URLs with the same logical path", async () => {
  const h = tempDir(), e = newDocify(h, config());
  const source = "dupes@1", root = "https://example.test/docs/", second = root + "index.html";
  const literal = "second page only";
  try {
    e.addSource({ library: "dupes", version: "1", kind: "url", locator: root });
    await e.prepare(source, { graph: false, fetcher: async (url) => {
      const body = url === root ? '<article>first page <a href="index.html">next</a></article>' :
        url === second ? `<article><p>${literal}</p><p>${"continued content ".repeat(500)}</p></article>` : null;
      return new Response(body, { status: body === null ? 404 : 200, headers: { "content-type": "text/html" } });
    } });
    const result = grep(e, { pattern: literal, sources: [source] });
    expect(result.status).toBe("ok");
    expect(result.hits).toHaveLength(1);
    const { path, line, revision } = result.hits[0]!;
    expect(open(e, { source, path: second, startLine: line, endLine: line, expectedRevision: revision }).content).toContain(literal);
    expect(open(e, { source, path, startLine: line, endLine: line, expectedRevision: revision }).content).toContain(literal);
    const first = open(e, { source, path, startLine: 1, expectedRevision: revision, maxTokens: 200 });
    expect(first.cursor).toBeTruthy();
    const next = open(e, { source, path, cursor: first.cursor! });
    expect(next.revision).toBe(revision);
    expect(next.content).toContain("continued content");
  } finally { e.close(); rmSync(h, { recursive: true, force: true }); }
});

test("expectedRevision that matches reads; unknown documents are not_found", () => {
  const first = open(d, { source: "lib@1", path: "other.md", startLine: 1 });
  const again = open(d, { source: "lib@1", path: "other.md", startLine: 2, expectedRevision: first.revision });
  expect(again.status).toBe("ok");
  expect(again.revision).toBe(first.revision);
  expect(open(d, { source: "lib@1", path: "missing.md", startLine: 1 }).status).toBe("not_found");
});

test("an empty document returns empty content", async () => {
  const h = tempDir();
  const e = newDocify(h, config());
  try {
    e.addSource({ library: "emptydoc", version: "1", kind: "local", locator: writeDocs(join(tempDir("docify-src-"), "e"), { "a.md": "# A\n\n## Sub\n\nText.\n", "empty.md": "" }) });
    await e.prepare("emptydoc@1", { graphRunner: fakeGraph });
    const r = open(e, { source: "emptydoc@1", path: "empty.md", startLine: 1 });
    expect(r.status).toBe("ok");
    expect(r.content).toBe("");
    expect([r.startLine, r.endLine, r.totalLines]).toEqual([1, 0, 0]);
    expect(r.cursor).toBeNull();
    expect(open(e, { source: "emptydoc@1", path: "empty.md", startLine: 2 }).status).toBe("out_of_range");
  } finally {
    e.close();
    rmSync(h, { recursive: true, force: true });
  }
});

test("a refresh turns old revisions and cursors into generation_changed, even for a deleted document", async () => {
  const h = tempDir();
  const dir = writeDocs(join(tempDir("docify-src-"), "r"), { "keep.md": unicode, "gone.md": unicode });
  const e = newDocify(h, config());
  try {
    e.addSource({ library: "refresh", version: "1", kind: "local", locator: dir });
    await e.prepare("refresh@1", { graphRunner: fakeGraph });
    const keep = open(e, { source: "refresh@1", path: "keep.md", startLine: 1, maxTokens: 200 });
    const gone = open(e, { source: "refresh@1", path: "gone.md", startLine: 1, maxTokens: 200 });
    expect(keep.cursor).toBeString();
    unlinkSync(join(dir, "gone.md"));
    writeFileSync(join(dir, "keep.md"), unicode + "\nMore.\n");
    await e.prepare("refresh@1", { graphRunner: fakeGraph });
    for (const r of [
      open(e, { source: "refresh@1", path: "keep.md", cursor: keep.cursor! }),
      open(e, { source: "refresh@1", path: "keep.md", startLine: 1, expectedRevision: keep.revision }),
      open(e, { source: "refresh@1", path: "gone.md", cursor: gone.cursor! }),
      open(e, { source: "refresh@1", path: "gone.md", startLine: 1, expectedRevision: gone.revision }),
    ]) {
      expect(r.status).toBe("generation_changed");
      expect(r.text).toContain("status: generation_changed");
    }
    expect(open(e, { source: "refresh@1", path: "gone.md", startLine: 1 }).status).toBe("not_found");
    const fresh = open(e, { source: "refresh@1", path: "keep.md", startLine: 1 });
    expect(fresh.revision).not.toBe(keep.revision);
  } finally {
    e.close();
    rmSync(h, { recursive: true, force: true });
  }
});

test("a moved store reads from its new home; missing, damaged or escaping snapshots are snapshot_unavailable", async () => {
  const h = tempDir();
  const e = newDocify(h, config());
  e.addSource({ library: "moved", version: "1", kind: "local", locator: writeDocs(join(tempDir("docify-src-"), "m"), { "a.md": blank, "b.md": blank, "c.md": blank, "d.md": blank }) });
  await e.prepare("moved@1", { graphRunner: fakeGraph });
  e.close();
  const moved = h + "-moved";
  renameSync(h, moved);
  const m = newDocify(moved, config());
  try {
    const a = open(m, { source: "moved@1", path: "a.md", startLine: 1 });
    expect(a.status).toBe("ok");
    expect(a.content).toBe(normalizedText(m, moved, "moved@1", "a.md").text);

    const unavailable = (path: string) => {
      const r = open(m, { source: "moved@1", path, startLine: 1 });
      expect(r.status).toBe("snapshot_unavailable");
      expect(r.content).toBeUndefined();
      expect(r.passages).toEqual([]);
      expect(r.text).not.toContain(moved);
      expect(r.text).not.toContain(h);
      expect(r.text).not.toContain("snapshots");
      expect(r.revision).toMatch(/^r1\./);
    };
    // Corrupted bytes.
    const b = normalizedText(m, moved, "moved@1", "b.md").file;
    writeFileSync(b, Buffer.from("not the snapshot"));
    unavailable("b.md");
    // Deleted.
    unlinkSync(normalizedText(m, moved, "moved@1", "c.md").file);
    unavailable("c.md");
    // Same bytes, but through a symlink to a file outside the store.
    const dFile = normalizedText(m, moved, "moved@1", "d.md").file;
    const outside = join(tempDir("docify-outside-"), "copy");
    writeFileSync(outside, readFileSync(dFile));
    unlinkSync(dFile);
    symlinkSync(outside, dFile);
    unavailable("d.md");
    // The old store location is never read: it is gone, and the moved store still works.
    expect(readdirSync(join(moved, "snapshots"))).toContain("moved@1");
    expect(open(m, { source: "moved@1", path: "a.md", startLine: 1 }).status).toBe("ok");
  } finally {
    m.close();
    rmSync(moved, { recursive: true, force: true });
  }
});
