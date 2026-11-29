import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exportStore, importStore } from "../src/core/backup.ts";
import { readArtifact } from "../src/core/crawl-save.ts";
import { newDocify, tempDir } from "./helpers.ts";

const homes: string[] = [];
const home = () => { const dir = tempDir(); homes.push(dir); return dir; };
const url = "http://docs.test/docs/";
const page = "<html><body><h1>Guide</h1><p>Useful documentation text.</p></body></html>";
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
const pdf = Buffer.from("%PDF-1.7\nfirst");
let screenshot = png;
let failPdf = false;
const calls: string[] = [];
// URLs the service was asked to render (urls[0] of each POST /crawl); the service answers HTTP 500 for failUrl.
const rendered: string[] = [];
let failUrl: string | null = null;
// The start page links to `first` and `second` when set.
let linked = false;
// The service answers this URL with a browser-side redirect to the start page `url` (redirected_url).
let redirectFrom: string | null = null;
const first = `${url}first`;
const second = `${url}second`;
const linkedPage = `<html><body><h1>Start</h1><p>Useful documentation text.</p><a href="first">first</a><a href="second">second</a></body></html>`;
const service = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/api/embed") {
      const { input } = await req.json() as { input: string[] };
      return Response.json({ embeddings: input.map(() => [1, 2, 3, 4]) });
    }
    calls.push(path);
    if (path === "/crawl") {
      const { urls, crawler_config } = await req.json() as { urls: string[]; crawler_config: { params: { screenshot?: boolean; pdf?: boolean } } };
      rendered.push(urls[0]!);
      if (urls[0] === failUrl) return new Response("boom", { status: 500 });
      const params = crawler_config.params;
      const startPage = urls[0] === url || urls[0] === redirectFrom;
      return Response.json({ success: true, results: [{ url: urls[0], html: linked && startPage ? linkedPage : page, success: true, status_code: 200, redirected_url: urls[0] === redirectFrom ? url : urls[0],
        ...(params.screenshot && { screenshot: screenshot.toString("base64") }),
        ...(params.pdf && { pdf: failPdf ? "invalid" : pdf.toString("base64") }),
      }] });
    }
    return new Response("not found", { status: 404 });
  },
});
const serviceUrl = `http://127.0.0.1:${service.port}`;
const config = { crawl4aiUrl: serviceUrl, embeddingProvider: "ollama" as const, embeddingUrl: serviceUrl, embeddingModel: "test", embeddingDims: 4, embeddingQueryPrefix: "" };
const artifactPath = (dir: string, id: string, generation: number, name: string) => join(dir, "snapshots", id, String(generation), "artifacts", name);
afterAll(() => { service.stop(true); homes.forEach((dir) => rmSync(dir, { recursive: true, force: true })); });

test("prepare persists artifacts, hashes their bytes, and preserves the active generation on capture failure", async () => {
  const dir = home();
  const d = newDocify(dir, config);
  try {
    const id = d.addSource({ library: "web", kind: "url", locator: url, crawlProvider: "crawl4ai", crawl: { maxDepth: 0 } }).id;
    d.updateSourceCrawler(id, undefined, { captureScreenshot: true, capturePdf: true });
    const first = await d.prepare(id, { graph: false });
    expect(first.status).toBe("activated");
    expect(first.stats.artifacts).toEqual(["screenshot", "pdf"]);
    expect(calls).toEqual(["/crawl"]);
    expect(readFileSync(artifactPath(dir, id, first.generationId, "screenshot.png"))).toEqual(png);
    expect(readFileSync(artifactPath(dir, id, first.generationId, "page.pdf"))).toEqual(pdf);
    const firstHash = d.getGeneration(first.generationId)!.snapshot_hash;
    expect((await d.prepare(id, { graph: false })).status).toBe("unchanged");
    screenshot = Buffer.concat([png, Buffer.from([2])]);
    const second = await d.prepare(id, { graph: false });
    expect(second.status).toBe("activated");
    expect(second.generationId).not.toBe(first.generationId);
    expect(d.getGeneration(second.generationId)!.snapshot_hash).not.toBe(firstHash);
    expect(readFileSync(artifactPath(dir, id, second.generationId, "screenshot.png"))).toEqual(screenshot);
    failPdf = true;
    await expect(d.prepare(id, { graph: false })).rejects.toThrow();
    expect(d.requireSource(id).active_generation).toBe(second.generationId);
    expect(d.getGeneration(second.generationId)!.status).toBe("active");
    expect(readFileSync(artifactPath(dir, id, second.generationId, "page.pdf"))).toEqual(pdf);

    const backup = await exportStore(d);
    const importedDir = home();
    const imported = newDocify(importedDir, config);
    try {
      await importStore(imported, backup.bytes);
      expect(imported.requireSource(id).active_generation).toBe(second.generationId);
      expect(readFileSync(artifactPath(importedDir, id, second.generationId, "screenshot.png"))).toEqual(screenshot);
      expect(readFileSync(artifactPath(importedDir, id, second.generationId, "page.pdf"))).toEqual(pdf);
      expect(existsSync(artifactPath(importedDir, id, first.generationId, "screenshot.png"))).toBe(true);
    } finally { imported.close(); }
  } finally { d.close(); screenshot = png; failPdf = false; calls.length = 0; rendered.length = 0; failUrl = null; linked = false; }
});

// A crawl of the start page and two links whose second link fails the prepare (HTTP 500), so a saved crawl is left behind.
async function failedAttempt(options: Record<string, unknown>, locator = url) {
  const dir = home();
  const d = newDocify(dir, config);
  linked = true;
  const id = d.addSource({ library: "web", kind: "url", locator, crawlProvider: "crawl4ai", crawl: { maxDepth: 1 } }).id;
  d.updateSourceCrawler(id, undefined, options);
  failUrl = second;
  await expect(d.prepare(id, { graph: false })).rejects.toThrow("HTTP 500");
  failUrl = null;
  expect(d.savedCrawl(id)).toMatchObject({ held: false });
  return { d, id, dir };
}
const startRenders = () => rendered.filter((u) => u === url).length;
const reset = () => { screenshot = png; failPdf = false; calls.length = 0; rendered.length = 0; failUrl = null; linked = false; redirectFrom = null; };

test("a screenshot captured before a pause is in the continued generation", async () => {
  const { d, id, dir } = await failedAttempt({ captureScreenshot: true });
  try {
    expect(startRenders()).toBe(1);
    const r = await d.prepare(id, { graph: false, resume: true });
    expect(r.status).toBe("activated");
    expect(startRenders()).toBe(1);
    expect(rendered).toContain(second);
    expect(readFileSync(artifactPath(dir, id, r.generationId, "screenshot.png"))).toEqual(png);
    expect(r.stats.artifacts).toEqual(["screenshot"]);
    expect(existsSync(join(dir, "crawls", id))).toBe(false);
  } finally { d.close(); reset(); }
});

test("an artifact asked for only after the pause renders the start page again", async () => {
  const { d, id, dir } = await failedAttempt({});
  try {
    expect(startRenders()).toBe(1);
    d.updateSourceCrawler(id, undefined, { captureScreenshot: true });
    const r = await d.prepare(id, { graph: false, resume: true });
    expect(r.status).toBe("activated");
    expect(startRenders()).toBe(2);
    expect(readFileSync(artifactPath(dir, id, r.generationId, "screenshot.png"))).toEqual(png);
    expect(r.stats.artifacts).toEqual(["screenshot"]);
  } finally { d.close(); reset(); }
});

test("a freshly captured artifact replaces the restored one of its kind, in the result and on disk", async () => {
  const { d, id, dir } = await failedAttempt({ captureScreenshot: true });
  try {
    const changed = Buffer.concat([png, Buffer.from([7])]);
    screenshot = changed;
    d.updateSourceCrawler(id, undefined, { captureScreenshot: true, capturePdf: true });
    // This continue restores the old screenshot from disk, finds the PDF missing, renders the start page again and activates.
    const r = await d.prepare(id, { graph: false, resume: true });
    expect(r.status).toBe("activated");
    expect(startRenders()).toBe(2);
    expect(r.stats.artifacts).toEqual(["screenshot", "pdf"]);
    expect(readFileSync(artifactPath(dir, id, r.generationId, "screenshot.png"))).toEqual(changed);
    expect(readFileSync(artifactPath(dir, id, r.generationId, "page.pdf"))).toEqual(pdf);
  } finally { d.close(); reset(); }
});

test("the artifacts of a continued crawl are in the fixed order, so an unchanged site stays unchanged", async () => {
  const { d, id, dir } = await failedAttempt({ capturePdf: true });
  try {
    expect(readArtifact(dir, id, "pdf")).toEqual(new Uint8Array(pdf));
    d.updateSourceCrawler(id, undefined, { captureScreenshot: true, capturePdf: true });
    const r = await d.prepare(id, { graph: false, resume: true });
    expect(r.status).toBe("activated");
    expect(r.stats.artifacts).toEqual(["screenshot", "pdf"]);
    expect((await d.prepare(id, { graph: false })).status).toBe("unchanged");
  } finally { d.close(); reset(); }
});

test("a start URL that redirects in the browser keeps its screenshot across a continue", async () => {
  const start = "http://docs.test/docs";
  redirectFrom = start;
  const { d, id, dir } = await failedAttempt({}, start);
  try {
    const startAsked = () => rendered.filter((u) => u === start).length;
    expect(startAsked()).toBe(1);
    d.updateSourceCrawler(id, undefined, { captureScreenshot: true });
    const r = await d.prepare(id, { graph: false, resume: true });
    expect(r.status).toBe("activated");
    expect(startAsked()).toBe(2);
    expect(readFileSync(artifactPath(dir, id, r.generationId, "screenshot.png"))).toEqual(png);
    expect(r.stats.artifacts).toEqual(["screenshot"]);
  } finally { d.close(); reset(); }
});

test("an artifact the source no longer asks for is not restored", async () => {
  const { d, id, dir } = await failedAttempt({ captureScreenshot: true });
  try {
    d.updateSourceCrawler(id, undefined, {});
    const r = await d.prepare(id, { graph: false, resume: true });
    expect(startRenders()).toBe(1);
    expect(r.stats.artifacts).toEqual([]);
    expect(existsSync(join(dir, "snapshots", id, String(r.generationId), "artifacts"))).toBe(false);
  } finally { d.close(); reset(); }
});

test("a damaged saved artifact fails the continue and is never read as missing", async () => {
  const { d, id, dir } = await failedAttempt({ captureScreenshot: true });
  try {
    const file = join(dir, "crawls", id, "artifact-screenshot.gz");
    const bytes = readFileSync(file);
    writeFileSync(file, bytes.subarray(0, Math.floor(bytes.length / 2)));
    await expect(d.prepare(id, { graph: false, resume: true })).rejects.toMatchObject({ code: "crawl_damaged" });
    expect(startRenders()).toBe(1);
  } finally { d.close(); reset(); }
});
