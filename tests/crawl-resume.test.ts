import { afterAll, expect, test } from "bun:test";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AddSourceInput, Docify, PrepareOptions } from "../src/core/docify.ts";
import { stagedName, type GraphRunResult } from "../src/core/graph.ts";
import { sources } from "../src/core/search.ts";
import { chain, embedServer, fakeSite, SITE, type Page } from "./helpers/crawl-site.ts";
import { newDocify, tempDir, writeDocs } from "./helpers.ts";

const embed = embedServer();
const homes: string[] = [];
afterAll(() => {
  embed.stop();
  homes.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

function freshHome() {
  const dir = tempDir();
  homes.push(dir);
  return dir;
}

function store(add: Partial<AddSourceInput> = {}) {
  const home = freshHome();
  const d = newDocify(home, embed.config);
  const id = d.addSource({ library: "site", version: "1", kind: "url", locator: SITE, crawlProvider: "builtin", ...add }).id;
  return { d, id, home };
}

const docs = (d: Docify, gen: number) => d.db.query("SELECT path, raw_sha256 FROM documents WHERE generation_id = ? ORDER BY path").all(gen);
const paths = (d: Docify, gen: number) => (docs(d, gen) as { path: string }[]).map((row) => row.path);
const saved = (home: string, id: string) => join(home, "crawls", id);
const hex = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

// The page SITE + path is asked for and never answered: the prepare is paused there.
async function pausedAt(path: string, pages: Record<string, Page>, add: Partial<AddSourceInput> = {}, beforePause: (site: ReturnType<typeof fakeSite>) => Promise<void> = async () => {}) {
  const s = store(add);
  const first = fakeSite(pages);
  const controller = new AbortController();
  first.before(async (url) => {
    if (url !== SITE + path) return;
    await beforePause(first);
    controller.abort();
  });
  await expect(s.d.prepare(s.id, { graph: false, signal: controller.signal, fetcher: first.fetcher })).rejects.toMatchObject({ code: "cancelled" });
  return { ...s, first };
}

const resume = (d: Docify, id: string, fetcher = fakeSite(chain(8)).fetcher, extra: PrepareOptions = {}) => d.prepare(id, { graph: false, resume: true, fetcher, ...extra });
const down = async (): Promise<GraphRunResult> => Promise.reject(new Error("provider down"));

// One node per page, grounded in its "Page N" text.
const pageGraph = async (_config: unknown, _sourceId: string, input: { path: string; markdown: string }[]): Promise<GraphRunResult> => {
  const nodes = input.flatMap((doc) => {
    const m = /Page \d+/.exec(doc.markdown);
    return m ? [{ id: doc.path, label: m[0], source_file: stagedName(doc.path) }] : [];
  });
  const graph = { nodes, links: [] };
  const fileToPath = new Map(input.map((doc) => [stagedName(doc.path), doc.path]));
  return { graph, graphJsonText: JSON.stringify(graph), fileToPath, durationMs: 0, tokensIn: 0, tokensOut: 0, costEstimate: null, log: "", incomplete: [] };
};

test("continue fetches only what is missing and gives the same documents", async () => {
  const whole = store();
  const w = await whole.d.prepare(whole.id, { graph: false, fetcher: fakeSite(chain(8)).fetcher });
  const { d, id, home, first } = await pausedAt("p4", chain(8));
  expect(d.savedCrawl(id)).toMatchObject({ held: true });
  expect(d.savedCrawl(id)!.pages).toBeGreaterThan(0);
  const startedAt = d.savedCrawl(id)!.startedAt;
  const second = fakeSite(chain(8));
  const r = await d.prepare(id, { graph: false, resume: true, fetcher: second.fetcher });
  expect(r.status).toBe("activated");
  expect(second.calls.length).toBeGreaterThan(0);
  expect(second.calls.filter((u) => first.answered.includes(u))).toEqual([]);
  expect(docs(d, r.generationId)).toEqual(docs(whole.d, w.generationId));
  expect(d.db.query("SELECT downloaded_at AS at FROM generations WHERE id = ?").get(r.generationId)).toEqual({ at: startedAt });
  expect(existsSync(join(home, "crawls", id))).toBe(false);
});

test("the first attempt rejects as cancelled and the paused prepare activates nothing", async () => {
  const s = store();
  const site = fakeSite(chain(8));
  const controller = new AbortController();
  site.before((url) => {
    if (url === SITE + "p4") controller.abort();
  });
  await expect(s.d.prepare(s.id, { graph: false, signal: controller.signal, fetcher: site.fetcher })).rejects.toMatchObject({ code: "cancelled" });
  expect(s.d.db.query("SELECT active_generation AS a FROM sources WHERE id = ?").get(s.id)).toEqual({ a: null });
  expect(s.d.generations(s.id).map((g) => g.status)).toEqual(["failed"]);
  expect(s.d.savedCrawl(s.id)).toMatchObject({ held: true });
});

test("a pause during embed keeps the saved crawl and continue asks the site nothing", async () => {
  const s = store();
  const controller = new AbortController();
  const onPhase = (phase: string) => {
    if (phase === "embed") controller.abort();
  };
  await expect(s.d.prepare(s.id, { graph: false, signal: controller.signal, fetcher: fakeSite(chain(8)).fetcher, onPhase })).rejects.toMatchObject({ code: "cancelled" });
  expect(s.d.savedCrawl(s.id)).toMatchObject({ held: true, pages: 9 });
  const second = fakeSite(chain(8));
  const r = await resume(s.d, s.id, second.fetcher);
  expect(second.calls).toEqual([]);
  expect(r.status).toBe("activated");
});

test("a 500 page is asked again and lands in the result", async () => {
  const { d, id, first } = await pausedAt("p4", { ...chain(4), p2: { status: 500 } }, {}, async (site) => {
    // Requests overlap: p4 is held back until p2 got its 500, so the pause happens after it.
    const end = Date.now() + 5000;
    while (!site.answered.includes(SITE + "p2") && Date.now() < end) await Bun.sleep(5);
  });
  expect(first.answered).toContain(SITE + "p2");
  const second = fakeSite(chain(4));
  const r = await resume(d, id, second.fetcher);
  expect(r.status).toBe("activated");
  expect(second.calls).toContain(SITE + "p2");
  expect(second.calls).not.toContain(SITE);
  expect(second.calls.filter((u) => first.answered.includes(u) && u !== SITE + "p2")).toEqual([]);
  expect(paths(d, r.generationId)).toContain("p2");
});

test("a thrown request fails the prepare, leaves the crawl not held, and continue fetches from that page", async () => {
  const s = store();
  const first = fakeSite(chain(8));
  first.before((url) => {
    if (url === SITE + "p2") throw new Error("socket hang up");
  });
  await expect(s.d.prepare(s.id, { graph: false, fetcher: first.fetcher })).rejects.toThrow("socket hang up");
  expect(s.d.savedCrawl(s.id)).toMatchObject({ held: false });
  const second = fakeSite(chain(8));
  const r = await resume(s.d, s.id, second.fetcher);
  expect(second.calls).toContain(SITE + "p2");
  expect(second.calls.filter((u) => first.answered.includes(u))).toEqual([]);
  expect(r.status).toBe("activated");
});

test("a held saved crawl refuses a plain prepare; restart starts from zero", async () => {
  const { d, id } = await pausedAt("p4", chain(8));
  const started = () => d.logs.read().lines.filter((l) => l.source === id && l.text === "Preparation started").length;
  const before = started();
  await expect(d.prepare(id, { graph: false, fetcher: fakeSite(chain(8)).fetcher })).rejects.toMatchObject({ code: "crawl_saved" });
  expect(() => d.assertPreparable(id, {})).toThrow(expect.objectContaining({ code: "crawl_saved", message: expect.stringContaining("--resume") }));
  expect(d.savedCrawl(id)).not.toBeNull();
  expect(d.generations(id)).toHaveLength(1);
  expect(started()).toBe(before);
  expect(d.getSource(id)!.lock_pid).toBeNull();
  const again = fakeSite(chain(8));
  const r = await d.prepare(id, { graph: false, restart: true, fetcher: again.fetcher });
  expect(again.calls).toContain(SITE);
  expect(r.status).toBe("activated");
});

test("a saved crawl that is not held lets a plain prepare start from zero", async () => {
  const s = store();
  const first = fakeSite(chain(8));
  first.before((url) => {
    if (url === SITE + "p2") throw new Error("socket hang up");
  });
  await expect(s.d.prepare(s.id, { graph: false, fetcher: first.fetcher })).rejects.toThrow("socket hang up");
  expect(s.d.savedCrawl(s.id)).toMatchObject({ held: false });
  const again = fakeSite(chain(8));
  const r = await s.d.prepare(s.id, { graph: false, fetcher: again.fetcher });
  expect(r.status).toBe("activated");
  expect(again.calls).toContain(SITE);
  expect(existsSync(saved(s.home, s.id))).toBe(false);
});

test("an attempt that kept no document leaves no saved crawl", async () => {
  const missing = store();
  await expect(missing.d.prepare(missing.id, { graph: false, fetcher: fakeSite({ ...chain(2), "": { status: 404 } }).fetcher })).rejects.toThrow("HTTP 404");
  expect(missing.d.savedCrawl(missing.id)).toBeNull();
  expect(existsSync(saved(missing.home, missing.id))).toBe(false);

  const ignored = store({ ignore: ["^index\\.html$"] });
  await expect(ignored.d.prepare(ignored.id, { graph: false, fetcher: fakeSite(chain(2)).fetcher })).rejects.toThrow("ignore pattern");
  expect(ignored.d.savedCrawl(ignored.id)).toBeNull();
  expect(existsSync(saved(ignored.home, ignored.id))).toBe(false);
});

test("resume without a saved crawl, and wrong flag pairs, are refused", async () => {
  const s = store();
  const fetcher = fakeSite(chain(2)).fetcher;
  await expect(s.d.prepare(s.id, { graph: false, resume: true, fetcher })).rejects.toMatchObject({ code: "not_resumable", message: `${s.id} has no saved crawl; run a full prepare` });
  for (const flags of [{ resume: true, restart: true }, { resume: true, graphOnly: true }, { restart: true, graphOnly: true }]) {
    await expect(s.d.prepare(s.id, { ...flags, fetcher })).rejects.toMatchObject({ code: "invalid_input" });
    expect(() => s.d.assertPreparable(s.id, flags)).toThrow(expect.objectContaining({ code: "invalid_input" }));
  }
  const dir = writeDocs(join(freshHome(), "lib"), { "a.md": "# A\n\nSome text.\n" });
  const local = s.d.addSource({ library: "local", version: "1", kind: "local", locator: dir }).id;
  for (const flags of [{ resume: true }, { restart: true }]) {
    await expect(s.d.prepare(local, { graph: false, ...flags })).rejects.toMatchObject({ code: "invalid_input" });
    expect(() => s.d.assertPreparable(local, flags)).toThrow(expect.objectContaining({ code: "invalid_input" }));
  }
  expect(s.d.generations(s.id)).toHaveLength(0);
  expect(s.d.generations(local)).toHaveLength(0);
  expect(s.d.getSource(s.id)!.lock_pid).toBeNull();
  expect(() => s.d.assertPreparable("nope@1", {})).toThrow(expect.objectContaining({ code: "source_unknown" }));
  expect(() => s.d.savedCrawl("nope@1")).toThrow(expect.objectContaining({ code: "source_unknown" }));

  // A crawl saved by another provider cannot be continued.
  const p = await pausedAt("p4", chain(8));
  p.d.updateSourceCrawler(p.id, "crawl4ai");
  await expect(resume(p.d, p.id)).rejects.toMatchObject({ code: "not_resumable", message: expect.stringMatching(/crawl4ai.*start over$/) });
  expect(() => p.d.assertPreparable(p.id, { resume: true })).toThrow(expect.objectContaining({ code: "not_resumable" }));
  expect(p.d.savedCrawl(p.id)).toMatchObject({ held: true });
  expect(p.d.generations(p.id)).toHaveLength(1);
});

test("a changed start page limit or ignore pattern continues under the new rule", async () => {
  const a = await pausedAt("p4", chain(8));
  a.d.updateSourceIgnore(a.id, { ignore: ["^p7$"] });
  const siteA = fakeSite(chain(8));
  const ra = await resume(a.d, a.id, siteA.fetcher);
  expect(ra.status).toBe("activated");
  expect(siteA.calls).not.toContain(SITE);
  expect(siteA.calls).not.toContain(SITE + "p7");
  expect(paths(a.d, ra.generationId)).not.toContain("p7");

  const b = await pausedAt("p4", chain(8));
  b.d.updateSourceCrawler(b.id, undefined, undefined, { maxPages: 5 });
  const siteB = fakeSite(chain(8));
  const rb = await resume(b.d, b.id, siteB.fetcher);
  expect(rb.status).toBe("activated");
  expect(siteB.calls).not.toContain(SITE);
  expect(docs(b.d, rb.generationId)).toHaveLength(5);
});

test("an unreadable summary and a damaged entry are different errors at continue", async () => {
  const { d, id, home } = await pausedAt("p4", chain(8));
  d.close();
  const copy = () => {
    const to = freshHome();
    cpSync(home, to, { recursive: true });
    return to;
  };

  const unreadable = copy();
  writeFileSync(join(unreadable, "crawls", id, "crawl.json"), "{");
  const du = newDocify(unreadable, embed.config);
  expect(() => du.savedCrawl(id)).toThrow(expect.objectContaining({ code: "crawl_unreadable" }));
  await expect(resume(du, id)).rejects.toMatchObject({ code: "crawl_unreadable" });
  await expect(du.prepare(id, { graph: false, fetcher: fakeSite(chain(8)).fetcher })).rejects.toMatchObject({ code: "crawl_unreadable" });
  expect(du.generations(id)).toHaveLength(1);
  // Starting over is the way out of an unreadable saved crawl.
  expect((await du.prepare(id, { graph: false, restart: true, fetcher: fakeSite(chain(8)).fetcher })).status).toBe("activated");
  du.close();

  const entries = readdirSync(join(home, "crawls", id, "entries"));
  const probes = Array.from({ length: 8 }, (_, i) => `${hex(`${SITE}p${i + 1}.md`)}.gz`).filter((name) => entries.includes(name));
  expect(probes.length).toBeGreaterThan(0);
  for (const name of entries) {
    const damaged = copy();
    const file = join(damaged, "crawls", id, "entries", name);
    const bytes = readFileSync(file);
    writeFileSync(file, bytes.subarray(0, Math.floor(bytes.length / 2)));
    const dd = newDocify(damaged, embed.config);
    expect(dd.savedCrawl(id)).toMatchObject({ held: true });
    await expect(resume(dd, id), `entry ${name}${probes.includes(name) ? " (.md probe)" : ""}`).rejects.toMatchObject({ code: "crawl_damaged" });
    dd.close();
  }

  const control = newDocify(copy(), embed.config);
  expect((await resume(control, id)).status).toBe("activated");
  control.close();
});

test("discard, remove, the unchanged shortcut and a kept graph index leave no saved crawl", async () => {
  const a = await pausedAt("p4", chain(8));
  expect(a.d.discardSavedCrawl(a.id)).toBe(true);
  expect(a.d.discardSavedCrawl(a.id)).toBe(false);
  expect(a.d.getSource(a.id)!.lock_pid).toBeNull();
  expect(existsSync(saved(a.home, a.id))).toBe(false);

  const b = await pausedAt("p4", chain(8));
  b.d.removeSource(b.id);
  expect(existsSync(saved(b.home, b.id))).toBe(false);

  const c = store();
  await c.d.prepare(c.id, { graph: false, fetcher: fakeSite(chain(8)).fetcher });
  const site = fakeSite(chain(8));
  const controller = new AbortController();
  site.before((url) => {
    if (url === SITE + "p4") controller.abort();
  });
  await expect(c.d.prepare(c.id, { graph: false, signal: controller.signal, fetcher: site.fetcher })).rejects.toMatchObject({ code: "cancelled" });
  expect(c.d.savedCrawl(c.id)).toMatchObject({ held: true });
  expect((await resume(c.d, c.id)).status).toBe("unchanged");
  expect(existsSync(saved(c.home, c.id))).toBe(false);

  const g = store();
  await expect(g.d.prepare(g.id, { graph: true, graphRunner: down, fetcher: fakeSite(chain(8)).fetcher })).rejects.toThrow("provider down");
  expect(JSON.parse(g.d.generations(g.id)[0]!.stats)).toHaveProperty("resume");
  expect(existsSync(saved(g.home, g.id))).toBe(false);
});

test("discard is refused while the source is being prepared", async () => {
  const s = store();
  const site = fakeSite(chain(2));
  let refused: unknown = null;
  site.before((url) => {
    if (url !== SITE + "p1") return;
    try {
      s.d.discardSavedCrawl(s.id);
    } catch (err) {
      refused = err;
    }
  });
  const r = await s.d.prepare(s.id, { graph: false, fetcher: site.fetcher });
  expect(refused).toMatchObject({ code: "busy" });
  expect(r.status).toBe("activated");
});

test("a graph-only retry neither reads nor touches a paused crawl on top of a kept graph index", async () => {
  const s = store();
  await expect(s.d.prepare(s.id, { graphRunner: down, fetcher: fakeSite(chain(8)).fetcher })).rejects.toThrow("provider down");
  const kept = s.d.resumableGeneration(s.id)!;
  expect(kept).not.toBeNull();
  const site = fakeSite(chain(8));
  const controller = new AbortController();
  site.before((url) => {
    if (url === SITE + "p4") controller.abort();
  });
  await expect(s.d.prepare(s.id, { graph: false, signal: controller.signal, fetcher: site.fetcher })).rejects.toMatchObject({ code: "cancelled" });
  const before = s.d.savedCrawl(s.id);
  expect(before).toMatchObject({ held: true });
  expect(() => s.d.assertPreparable(s.id, { graphOnly: true })).not.toThrow();

  await expect(s.d.prepare(s.id, { graphOnly: true, graphRunner: down })).rejects.toThrow("provider down");
  expect(s.d.savedCrawl(s.id)).toEqual(before);

  const r = await s.d.prepare(s.id, { graphOnly: true, graphRunner: pageGraph });
  expect(r).toMatchObject({ status: "activated", generationId: kept.id });
  expect(s.d.savedCrawl(s.id)).toEqual(before);
  expect(existsSync(saved(s.home, s.id))).toBe(true);
});

test("the source list tells missing, saved and unreadable apart", async () => {
  const s = store();
  expect(sources(s.d).find((x) => x.id === s.id)!.savedCrawl).toBeNull();

  const p = await pausedAt("p4", chain(8));
  p.d.addSource({ library: "other", version: "1", kind: "url", locator: "http://other.test/docs/" });
  const info = sources(p.d).find((x) => x.id === p.id)!.savedCrawl;
  expect(info).toEqual({ status: "ok", held: true, pages: p.d.savedCrawl(p.id)!.pages, startedAt: p.d.savedCrawl(p.id)!.startedAt });
  expect(sources(p.d).find((x) => x.id === "other@1")!.savedCrawl).toBeNull();

  writeFileSync(join(p.home, "crawls", p.id, "crawl.json"), "{");
  const list = sources(p.d);
  expect(list.map((x) => x.id).sort()).toEqual(["other@1", p.id]);
  expect(list.find((x) => x.id === p.id)!.savedCrawl).toEqual({ status: "unreadable" });
});

test("the source list reports no saved crawl for a local source", () => {
  const s = store();
  const dir = writeDocs(join(freshHome(), "lib"), { "a.md": "# A\n\nSome text.\n" });
  const local = s.d.addSource({ library: "local", version: "1", kind: "local", locator: dir }).id;
  expect(sources(s.d).find((x) => x.id === local)!.savedCrawl).toBeNull();
});
