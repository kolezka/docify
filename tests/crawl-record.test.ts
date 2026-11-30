import { afterAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crawl, DEFAULT_LIMITS, type Fetcher } from "../src/core/collect.ts";
import { recordingFetcher, SavedEntryWriteError } from "../src/core/crawl-record.ts";
import { crawlDir, dropEntry, readEntry } from "../src/core/crawl-save.ts";
import { chain, embedServer, fakeSite, SITE } from "./helpers/crawl-site.ts";
import { tempDir } from "./helpers.ts";

const homes: string[] = [];
let home = "";
beforeEach(() => {
  home = tempDir();
  homes.push(home);
});
afterAll(() => homes.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const cap = DEFAULT_LIMITS.maxBytesPerPage;

test("a crawl through the wrapper equals a plain crawl, and a second run asks nothing", async () => {
  const plain = await crawl(SITE, DEFAULT_LIMITS, fakeSite(chain(5)).fetcher);
  const a = fakeSite(chain(5));
  const first = await crawl(SITE, DEFAULT_LIMITS, recordingFetcher(home, "lib@1", a.fetcher, cap));
  const b = fakeSite(chain(5));
  const second = await crawl(SITE, DEFAULT_LIMITS, recordingFetcher(home, "lib@1", b.fetcher, cap));
  expect(first).toEqual(plain);
  expect(second).toEqual(plain);
  expect(b.calls).toEqual([]);
});

test("404 and 410 are recorded, 500 and 429 are asked again", async () => {
  const f = recordingFetcher(home, "lib@1", fakeSite({ gone: { status: 410 }, bad: { status: 500 }, slow: { status: 429 } }).fetcher, cap);
  for (const p of ["missing", "gone", "bad", "slow"]) await f(SITE + p, {});
  const again = fakeSite({});
  const g = recordingFetcher(home, "lib@1", again.fetcher, cap);
  for (const p of ["missing", "gone", "bad", "slow"]) await g(SITE + p, {});
  expect(again.calls).toEqual([SITE + "bad", SITE + "slow"]);
});

test("a thrown request is not recorded", async () => {
  const broken = fakeSite({ a: "<p>a</p>" });
  broken.before((url) => {
    if (url === SITE + "a") throw new Error("connection reset");
  });
  const thrown = await recordingFetcher(home, "lib@1", broken.fetcher, cap)(SITE + "a", {}).catch((err) => err);
  expect(thrown).toMatchObject({ message: "connection reset" });
  expect(thrown).not.toBeInstanceOf(SavedEntryWriteError);
  expect(broken.answered).toEqual([]);
  expect(readEntry(home, "lib@1", SITE + "a")).toBeNull();

  const fresh = fakeSite({ a: "<p>a</p>" });
  const res = await recordingFetcher(home, "lib@1", fresh.fetcher, cap)(SITE + "a", {});
  expect(await res.text()).toBe("<p>a</p>");
  expect(fresh.calls).toEqual([SITE + "a"]);
});

test("a body over the cap is not stored and crawl skips the page", async () => {
  const site = fakeSite({ "": `<a href="big">b</a><a href="p1">1</a>`, big: "x".repeat(2000), p1: "<p>one</p>" });
  const docs = await crawl(SITE, { ...DEFAULT_LIMITS, maxBytesPerPage: 1000 }, recordingFetcher(home, "lib@1", site.fetcher, 1000));
  expect(docs.map((d) => d.path).sort()).toEqual(["index.html", "p1"]);
  expect(readEntry(home, "lib@1", SITE + "big")).toBeNull();
});

test("every argument reaches the wrapped fetcher and calls may overlap", async () => {
  const seen: unknown[][] = [];
  const inner = (async (...args: unknown[]) => {
    seen.push(args);
    await Bun.sleep(5);
    return new Response("<p>x</p>", { headers: { "content-type": "text/html" } });
  }) as unknown as Fetcher;
  const f = recordingFetcher(home, "lib@1", inner, cap) as unknown as (...args: unknown[]) => Promise<Response>;
  const chainA = {};
  const chainB = {};
  const [ra, rb] = await Promise.all([f(SITE + "a", {}, chainA), f(SITE + "b", {}, chainB)]);
  expect(seen.find((s) => s[0] === SITE + "a")![2]).toBe(chainA);
  expect(seen.find((s) => s[0] === SITE + "b")![2]).toBe(chainB);
  expect(await ra!.text()).toBe("<p>x</p>");
  expect(await rb!.text()).toBe("<p>x</p>");
});

test("an argument after the redirect chain reaches the wrapped fetcher too", async () => {
  const seen: unknown[][] = [];
  const inner = (async (...args: unknown[]) => {
    seen.push(args);
    return new Response("<p>x</p>", { headers: { "content-type": "text/html" } });
  }) as unknown as Fetcher;
  const f = recordingFetcher(home, "lib@1", inner, cap) as unknown as (...args: unknown[]) => Promise<Response>;
  const extra = { more: true };
  await f(SITE + "a", { method: "GET" }, {}, extra);
  expect(seen[0]![1]).toEqual({ method: "GET" });
  expect(seen[0]![3]).toBe(extra);
});

test("a redirect on disk without its target fetches the target", async () => {
  const pages = { "": { status: 302, location: SITE + "home" }, home: `<p>home</p>` };
  await crawl(SITE, DEFAULT_LIMITS, recordingFetcher(home, "lib@1", fakeSite(pages).fetcher, cap));
  dropEntry(home, "lib@1", SITE + "home");
  const again = fakeSite(pages);
  const docs = await crawl(SITE, DEFAULT_LIMITS, recordingFetcher(home, "lib@1", again.fetcher, cap));
  expect(again.calls).toEqual([SITE + "home"]);
  expect(docs.length).toBe(1);
});

test("a failed write fails the request", async () => {
  mkdirSync(join(home, "crawls", "lib@1"), { recursive: true });
  writeFileSync(join(home, "crawls", "lib@1", "entries"), "a file where the directory belongs");
  await expect(recordingFetcher(home, "lib@1", fakeSite(chain(1)).fetcher, cap)(SITE, {})).rejects.toThrow();
});

// The test above already fails when the entry is read; this one reaches the write itself.
test.skipIf(process.getuid?.() === 0)("a write that cannot be made fails the request after the site answered", async () => {
  const entries = join(crawlDir(home, "lib@1"), "entries");
  mkdirSync(entries, { recursive: true });
  chmodSync(entries, 0o500);
  const site = fakeSite(chain(1));
  try {
    await expect(recordingFetcher(home, "lib@1", site.fetcher, cap)(SITE, {})).rejects.toBeInstanceOf(SavedEntryWriteError);
    expect(site.answered).toEqual([SITE]);
  } finally {
    chmodSync(entries, 0o700);
  }
});

test("a damaged entry is an error, not a fetch", async () => {
  await recordingFetcher(home, "lib@1", fakeSite(chain(1)).fetcher, cap)(SITE, {});
  const entries = join(crawlDir(home, "lib@1"), "entries");
  const files = readdirSync(entries);
  expect(files.length).toBe(1);
  writeFileSync(join(entries, files[0]!), "not a saved entry");

  const site = fakeSite(chain(1));
  await expect(recordingFetcher(home, "lib@1", site.fetcher, cap)(SITE, {})).rejects.toMatchObject({ code: "crawl_damaged" });
  expect(site.calls).toEqual([]);
});

test("a replayed response carries what crawl reads, with a null body for 204, 205, 304 and 3xx", async () => {
  const site = fakeSite({
    moved: { status: 301, location: SITE + "home", body: "ignored" },
    nothing: { status: 204 },
    reset: { status: 205 },
    same: { status: 304 },
    doc: { status: 200, body: "# hi", type: "text/markdown" },
  });
  const f = recordingFetcher(home, "lib@1", site.fetcher, cap);
  const replay = recordingFetcher(home, "lib@1", fakeSite({}).fetcher, cap);
  for (const [name, status] of [["moved", 301], ["nothing", 204], ["reset", 205], ["same", 304]] as const) {
    for (const wrapper of [f, replay]) {
      const res = await wrapper(SITE + name, {});
      expect(res.status).toBe(status);
      expect(res.body).toBeNull();
    }
  }
  for (const wrapper of [f, replay]) {
    const res = await wrapper(SITE + "moved", {});
    expect(res.headers.get("location")).toBe(SITE + "home");
  }
  for (const wrapper of [f, replay]) {
    const res = await wrapper(SITE + "doc", {});
    expect(res.ok).toBe(true);
    expect(res.headers.get("content-type")).toBe("text/markdown");
    expect(res.headers.get("content-length")).toBe("4");
    expect(await res.text()).toBe("# hi");
  }
});

test("embedServer answers /api/embed with one 4-number vector per input", async () => {
  const server = embedServer();
  try {
    const res = await fetch(`${String(server.config.embeddingUrl)}/api/embed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: ["one", "two"] }),
    });
    expect(((await res.json()) as { embeddings: number[][] }).embeddings).toEqual([[1, 2, 3, 4], [1, 2, 3, 4]]);
    expect(server.config).toMatchObject({ embeddingProvider: "ollama", embeddingModel: "test", embeddingDims: 4, embeddingQueryPrefix: "" });
  } finally {
    server.stop();
  }
});
