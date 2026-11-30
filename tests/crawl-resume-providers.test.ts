import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import type { Docify } from "../src/core/docify.ts";
import { embedServer, SITE } from "./helpers/crawl-site.ts";
import { newDocify, tempDir } from "./helpers.ts";

const embed = embedServer();
const homes: string[] = [];
const bodyOf = (n: number) => `<html><body><h1>Page ${n}</h1><p>Text of page ${n}.</p></body></html>`;
const pages: Record<string, string> = {
  [SITE]: `<html><body><a href="p1">p1</a><a href="p2">p2</a><a href="p3">p3</a></body></html>`,
  [`${SITE}p1`]: bodyOf(1),
  [`${SITE}p2`]: bodyOf(2),
  [`${SITE}p3`]: bodyOf(3),
};

// Both rendering services in one fake: Crawl4AI POST /crawl and Browserless POST /function.
const rendered: { crawl4ai: string[]; browserless: string[] } = { crawl4ai: [], browserless: [] };
let failUrl: string | null = null;
const service = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    if (path === "/crawl") {
      const { urls } = await req.json() as { urls: string[] };
      const target = urls[0]!;
      rendered.crawl4ai.push(target);
      if (target === failUrl) return new Response("boom", { status: 500 });
      return Response.json({ success: true, results: [{ url: target, html: pages[target] ?? "", success: true, status_code: pages[target] ? 200 : 404, redirected_url: target }] });
    }
    if (path === "/function") {
      const { context } = await req.json() as { context: { url: string } };
      const target = context.url;
      rendered.browserless.push(target);
      if (target === failUrl) return new Response("boom", { status: 500 });
      return Response.json({ data: { status: pages[target] ? 200 : 404, url: target, html: pages[target] ?? "" }, type: "application/json" });
    }
    return new Response("not found", { status: 404 });
  },
});
const serviceUrl = `http://127.0.0.1:${service.port}`;
afterAll(() => {
  service.stop(true);
  embed.stop();
  homes.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

function store(provider: "crawl4ai" | "browserless") {
  const home = tempDir();
  homes.push(home);
  const d = newDocify(home, { ...embed.config, crawl4aiUrl: serviceUrl, browserlessUrl: serviceUrl });
  const id = d.addSource({ library: "site", version: "1", kind: "url", locator: SITE, crawlProvider: provider, crawl: { maxDepth: 1 } }).id;
  return { d, id };
}

const docs = (d: Docify, gen: number) => d.db.query("SELECT path, raw_sha256 FROM documents WHERE generation_id = ? ORDER BY path").all(gen);

// A prepare that fails by itself on one page leaves a saved crawl that is not held.
async function failedAttempt(d: Docify, id: string, provider: "crawl4ai" | "browserless", fail: string) {
  failUrl = fail;
  await expect(d.prepare(id, { graph: false })).rejects.toThrow("HTTP 500");
  failUrl = null;
  expect(d.savedCrawl(id)).toMatchObject({ held: false });
  expect(rendered[provider]).toContain(fail);
}

test("browserless: continue renders only the pages that are missing", async () => {
  const whole = store("browserless");
  const w = await whole.d.prepare(whole.id, { graph: false });
  rendered.browserless.length = 0;

  const { d, id } = store("browserless");
  try {
    await failedAttempt(d, id, "browserless", `${SITE}p2`);
    expect(rendered.browserless.filter((u) => u === SITE)).toHaveLength(1);
    rendered.browserless.length = 0;
    const r = await d.prepare(id, { graph: false, resume: true });
    expect(r.status).toBe("activated");
    expect(rendered.browserless).not.toContain(SITE);
    expect(rendered.browserless).toContain(`${SITE}p2`);
    expect(docs(d, r.generationId)).toEqual(docs(whole.d, w.generationId));
    expect(d.savedCrawl(id)).toBeNull();
  } finally {
    d.close();
    whole.d.close();
    rendered.browserless.length = 0;
  }
});

test("a changed provider or wait setting refuses continue", async () => {
  const { d, id } = store("crawl4ai");
  try {
    await failedAttempt(d, id, "crawl4ai", `${SITE}p2`);
    // Capturing is not rendering: it never refuses.
    d.updateSourceCrawler(id, undefined, { captureScreenshot: true });
    expect(() => d.assertPreparable(id, { resume: true })).not.toThrow();

    d.updateSourceCrawler(id, "crawl4ai", { waitFor: "css:.ready" });
    expect(() => d.assertPreparable(id, { resume: true })).toThrow(expect.objectContaining({ code: "not_resumable", message: expect.stringContaining("render") }));
    await expect(d.prepare(id, { graph: false, resume: true })).rejects.toMatchObject({ code: "not_resumable" });
    expect(d.savedCrawl(id)).toMatchObject({ held: false });

    d.updateSourceCrawler(id, "builtin");
    expect(() => d.assertPreparable(id, { resume: true })).toThrow(expect.objectContaining({ code: "not_resumable", message: expect.stringContaining("provider") }));
  } finally {
    d.close();
    rendered.crawl4ai.length = 0;
  }
});

test("Crawl4AI settings stored on a Browserless source do not take part in the identity", async () => {
  const { d, id } = store("browserless");
  try {
    await failedAttempt(d, id, "browserless", `${SITE}p2`);
    d.updateSourceCrawler(id, undefined, { waitFor: "css:.ready", waitUntil: "networkidle" });
    expect(() => d.assertPreparable(id, { resume: true })).not.toThrow();
  } finally {
    d.close();
    rendered.browserless.length = 0;
  }
});
