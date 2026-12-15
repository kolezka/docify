// Documents with passage counts and graph membership; group update, rename and remove.
import { afterEach, expect, test } from "bun:test";
import { writeSummary } from "../src/core/crawl-save.ts";
import { createApi } from "../src/web/api.ts";
import { graphView } from "../src/core/graph-view.ts";
import { fakeGraph, newDocify, tempDir, writeDocs } from "./helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0)) await fn(); });

function app(d: ReturnType<typeof newDocify>) {
  const api = createApi({ docify: d, project: tempDir("docify-project-"), sourceRoots: [], guard: () => null, noTimeout: () => {} });
  cleanup.unshift(() => api.stopWorkers());
  const call = async (path: string, method = "GET", body?: unknown) => {
    const res = await api.request(path, method === "GET" ? {} : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
    return { status: res.status, data: (await res.json().catch(() => null)) as any };
  };
  return { api, call };
}

function store() {
  const home = tempDir();
  const d = newDocify(home);
  cleanup.push(() => d.close());
  return d;
}

test("documents list passage counts and whether the graph has a node from each", async () => {
  const d = store();
  const dir = writeDocs(tempDir("docify-src-"), {
    "graphed.md": "# G\n\n## One\n\nFirst section text.\n\n## Two\n\nSecond section text.\n",
    "plain.md": "# Plain\n\nNo second level heading, so the fake graph makes no node from it.\n",
  });
  d.addSource({ library: "docs", version: "1", kind: "local", locator: dir });
  await d.prepare("docs@1", { graphRunner: fakeGraph });
  const { call } = app(d);
  const r = await call("/api/sources/docs@1/documents");
  expect(r.status).toBe(200);
  expect(r.data.paths).toEqual(["graphed.md", "plain.md"]);
  const passages = (path: string) => d.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM passages p JOIN documents d ON d.id = p.document_id WHERE d.path = ?").get(path)!.n;
  expect(r.data.documents).toEqual([
    { path: "graphed.md", passages: passages("graphed.md"), inGraph: true },
    { path: "plain.md", passages: passages("plain.md"), inGraph: false },
  ]);
  expect(r.data.documents[0].passages).toBeGreaterThan(0);
  expect(r.data.graphStatus).toBe("partial");
  const stats = JSON.parse(d.db.query<{ stats: string }, []>("SELECT stats FROM generations WHERE status = 'active'").get()!.stats);
  expect(stats.graphMissing).toEqual(["plain.md"]);

  // graphIgnore: indexed, never passed to the graph.
  d.addSource({ library: "ignored", version: "1", kind: "local", locator: dir, graphIgnore: ["^plain"] });
  await d.prepare("ignored@1", { graphRunner: fakeGraph });
  const ignored = await call("/api/sources/ignored@1/documents");
  expect(ignored.data.graphStatus).toBe("ok");
  expect(ignored.data.documents.map((x: any) => [x.path, x.inGraph])).toEqual([["graphed.md", true], ["plain.md", false]]);

  // Without a graph no document is in it.
  d.addSource({ library: "nograph", version: "1", kind: "local", locator: dir });
  await d.prepare("nograph@1", { graph: false });
  const none = await call("/api/sources/nograph@1/documents");
  expect(none.data.graphStatus).toBe("skipped");
  expect(none.data.documents.map((x: any) => x.inGraph)).toEqual([false, false]);
});

test("graph nodes report out and in link counts by edge direction", async () => {
  const d = store();
  d.addSource({ library: "g", version: "1", kind: "local", locator: writeDocs(tempDir("docify-src-"), { "a.md": "# A\n\n## One\n\nx\n\n## Two\n\ny\n\n## Three\n\nz\n" }) });
  await d.prepare("g@1", { graphRunner: fakeGraph });
  const view = graphView(d, "g@1");
  // fakeGraph links each heading to the next: One -> Two -> Three.
  // Counted independently from the stored edges: distinct other nodes per direction, hyperedges apart.
  const edges = d.db.query<{ src: string; dst: string }, []>("SELECT src, dst FROM graph_edges WHERE confidence IS NOT 'HYPEREDGE' AND src != dst").all();
  const count = (id: string, side: "src" | "dst") => new Set(edges.filter((e) => e[side] === id).map((e) => (side === "src" ? e.dst : e.src))).size;
  expect(view.nodes.map((n) => [n.id, n.out, n.in])).toEqual(view.nodes.map((n) => [n.id, count(n.id, "src"), count(n.id, "dst")]));
  const byLabel = new Map(view.nodes.map((n) => [n.label, n]));
  // fakeGraph links One -> Two -> Three, and the document node points at each, so direction shows.
  expect([byLabel.get("One")!.in < byLabel.get("Two")!.in, byLabel.get("Three")!.out < byLabel.get("Two")!.out]).toEqual([true, true]);
  expect(view.nodes.some((n) => n.out !== n.in)).toBe(true);
});

test("rename and remove a group change every member in one go and never remove a source", async () => {
  const d = store();
  for (const lib of ["a", "b", "c"]) d.addSource({ library: lib, version: "1", kind: "local", locator: tempDir() });
  d.updateSourceLabels("a@1", { groups: ["kotlin", "mobile"] });
  d.updateSourceLabels("b@1", { groups: ["kotlin"] });
  d.updateSourceLabels("c@1", { groups: ["mobile"] });
  const { call } = app(d);
  const renamed = await call("/api/groups/kotlin/rename", "POST", { name: "mobile" });
  expect(renamed).toEqual({ status: 200, data: { name: "mobile", sources: ["a@1", "b@1"] } });
  expect((await call("/api/groups")).data).toEqual([{ name: "mobile", sources: ["a@1", "b@1", "c@1"] }]);
  expect((await call("/api/groups/mobile/rename", "POST", { name: "Bad Name!" })).data.code).toBe("invalid_input");
  expect((await call("/api/groups/nope/rename", "POST", { name: "x" })).status).toBe(404);
  const removed = await call("/api/groups/mobile", "DELETE");
  expect(removed).toEqual({ status: 200, data: { name: "mobile", sources: ["a@1", "b@1", "c@1"] } });
  expect((await call("/api/groups")).data).toEqual([]);
  expect(d.listSourceRows().map((s) => s.id).sort()).toEqual(["a@1", "b@1", "c@1"]);
  expect((await call("/api/groups/mobile", "DELETE")).status).toBe(404);
});

test("a group update queues members, refuses like a single prepare, and runs them one after another", async () => {
  const d = store();
  const gate = Promise.withResolvers<void>();
  const order: string[] = [];
  const origin = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const name = new URL(req.url).pathname.slice(1);
    order.push(name);
    if (name === "first") await gate.promise;
    return new Response(`# ${name}\n\nOne page.`, { headers: { "content-type": "text/markdown" } });
  } });
  cleanup.push(() => { gate.resolve(); return origin.stop(true); });
  for (const id of ["first", "second", "third"]) d.addSource({ id, library: id, kind: "url", locator: new URL(`/${id}`, origin.url).href });
  for (const id of ["first", "second", "third"]) d.updateSourceLabels(id, { groups: ["g"] });
  d.updateSourceLabels("second", { groups: ["g", "h"] });
  // A held saved crawl refuses a plain prepare with crawl_saved, as a single prepare does.
  d.addSource({ id: "held", library: "held", kind: "url", locator: new URL("/held", origin.url).href });
  d.updateSourceLabels("held", { groups: ["g"] });
  writeSummary(d.config.home, "held", { version: 1, startUrl: new URL("/held", origin.url).href, provider: "builtin", render: "none", startedAt: new Date().toISOString(), held: true, pages: 1 });
  const { call } = app(d);

  const r = await call("/api/groups/g/prepare", "POST", { graph: false });
  expect(r.status).toBe(202);
  expect(r.data).toEqual({ group: "g", sources: [
    { id: "first", outcome: "queued", position: 1 },
    { id: "held", outcome: "refused", code: "crawl_saved", error: expect.stringContaining("--resume") },
    { id: "second", outcome: "queued", position: 2 },
    { id: "third", outcome: "queued", position: 3 },
  ] });
  // The first starts; the rest wait. A shared source is not queued twice by its other group.
  for (let i = 0; i < 300 && !order.includes("first"); i++) await Bun.sleep(10);
  expect((await call("/api/queue")).data).toEqual({ queued: [{ id: "second", group: "g", position: 1 }, { id: "third", group: "g", position: 2 }], running: "first" });
  const again = await call("/api/groups/h/prepare", "POST", { graph: false });
  expect(again.data.sources).toEqual([{ id: "second", outcome: "skipped", code: "queued", error: "second is already waiting in the queue" }]);
  // A single prepare of a running source is refused, and so is a group member that is running.
  const busy = await call("/api/groups/g/prepare", "POST", { graph: false });
  expect(busy.data.sources[0]).toMatchObject({ id: "first", outcome: "refused", code: "busy" });
  // Remove from queue.
  expect((await call("/api/queue/third", "DELETE")).data).toEqual({ queued: [{ id: "second", group: "g", position: 1 }], running: "first" });
  expect((await call("/api/queue/third", "DELETE")).status).toBe(404);
  expect((await call("/api/status")).data.queued).toEqual(["second"]);

  gate.resolve();
  for (let i = 0; i < 1000 && !(d.requireSource("second").active_generation && !(await call("/api/queue")).data.running); i++) await Bun.sleep(10);
  expect(d.requireSource("first").active_generation).toBeGreaterThan(0);
  expect(d.requireSource("second").active_generation).toBeGreaterThan(0);
  expect(d.requireSource("third").active_generation).toBeNull();
  // One after another: second was fetched only after first finished.
  expect(order.filter((n) => n !== "favicon.ico").slice(0, 2)).toEqual(["first", "second"]);
  expect((await call("/api/queue")).data).toEqual({ queued: [], running: null });
}, 30000);

test("retryFailed queues only members whose last prepare failed; unknown group is 404", async () => {
  const d = store();
  const ok = writeDocs(tempDir("docify-src-"), { "a.md": "# A\n\nText." });
  d.addSource({ library: "good", version: "1", kind: "local", locator: ok });
  d.addSource({ library: "bad", version: "1", kind: "local", locator: ok });
  await d.prepare("good@1", { graph: false });
  await expect(d.prepare("bad@1", { graph: false, onPhase() { throw new Error("fixture failure"); } })).rejects.toThrow("fixture failure");
  for (const id of ["good@1", "bad@1"]) d.updateSourceLabels(id, { groups: ["g"] });
  const { call } = app(d);
  const r = await call("/api/groups/g/prepare", "POST", { graph: false, retryFailed: true });
  expect(r.status).toBe(202);
  expect(r.data.sources).toEqual([
    { id: "bad@1", outcome: "queued", position: 1 },
    { id: "good@1", outcome: "skipped", code: "not_failed", error: "good@1 did not fail its last prepare" },
  ]);
  expect((await call("/api/groups/missing/prepare", "POST", {})).status).toBe(404);
  expect((await call("/api/groups/g/prepare", "POST", { retryFailed: "yes" })).status).toBe(400);
  for (let i = 0; i < 1000 && !d.requireSource("bad@1").active_generation; i++) await Bun.sleep(10);
  expect(d.requireSource("bad@1").active_generation).toBeGreaterThan(0);
}, 30000);

test("the queue drops a removed source and never prepares a new registration that took its id", async () => {
  const d = store();
  const gate = Promise.withResolvers<void>();
  const arrived = Promise.withResolvers<void>();
  const origin = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch() {
    arrived.resolve();
    await gate.promise;
    return new Response("# Gated\n\nOne page.", { headers: { "content-type": "text/markdown" } });
  } });
  cleanup.push(() => { gate.resolve(); return origin.stop(true); });
  const dir = writeDocs(tempDir("docify-src-"), { "orig.md": "# Original\n\nText." });
  const replacement = writeDocs(tempDir("docify-src-"), { "new.md": "# New registration\n\nOther content." });
  d.addSource({ id: "a", library: "a", kind: "url", locator: origin.url.href, groups: ["batch"] });
  d.addSource({ id: "b@1", library: "b", version: "1", kind: "local", locator: dir, groups: ["batch"] });
  d.addSource({ id: "c@1", library: "c", version: "1", kind: "local", locator: dir, groups: ["batch"] });
  d.addSource({ id: "e@1", library: "e", version: "1", kind: "local", locator: dir, groups: ["batch"] });
  const { call } = app(d);
  expect((await call("/api/groups/batch/prepare", "POST", { graph: false })).status).toBe(202);
  await Promise.race([arrived.promise, Bun.sleep(6000).then(() => { throw new Error("the gated source never started"); })]);

  // Removed through the API: it leaves the queue at once.
  expect((await call("/api/sources/b%401", "DELETE")).status).toBe(200);
  expect((await call("/api/queue")).data.queued.map((q: any) => q.id)).toEqual(["c@1", "e@1"]);
  // A rename relabels the waiting entries.
  expect((await call("/api/groups/batch/rename", "POST", { name: "renamed" })).status).toBe(200);
  expect((await call("/api/queue")).data.queued.map((q: any) => q.group)).toEqual(["renamed", "renamed"]);
  // Removed and registered again elsewhere (another process, the CLI): the entry stays, but its turn is skipped.
  d.removeSource("c@1");
  d.addSource({ id: "c@1", library: "c", version: "1", kind: "local", locator: replacement });
  d.addSource({ id: "b@1", library: "b", version: "1", kind: "local", locator: replacement });

  gate.resolve();
  for (let i = 0; i < 500 && !(d.requireSource("e@1").active_generation && !(await call("/api/queue")).data.running); i++) await Bun.sleep(20);
  expect(d.requireSource("e@1").active_generation).toBeGreaterThan(0);
  expect(d.requireSource("b@1").active_generation).toBeNull();
  expect(d.requireSource("c@1").active_generation).toBeNull();
  const warnings = d.logs.read(0, 1000, undefined, { source: "c@1", level: "warn" }).lines.map((l) => l.text);
  expect(warnings).toEqual([expect.stringContaining("Group renamed update skipped this source: c@1 was removed and registered again")]);
}, 30000);

test("documents refuse unreadable generation stats instead of guessing graph membership", async () => {
  const d = store();
  const dir = writeDocs(tempDir("docify-src-"), {
    "graphed.md": "# G\n\n## One\n\nFirst section text.\n\n## Two\n\nSecond section text.\n",
    "plain.md": "# Plain\n\nNo second level heading.\n",
  });
  d.addSource({ library: "docs", version: "1", kind: "local", locator: dir });
  await d.prepare("docs@1", { graphRunner: fakeGraph });
  const { call } = app(d);
  const setStats = (stats: string) => d.db.run("UPDATE generations SET stats = ? WHERE status = 'active'", [stats]);
  // Positive controls: valid stats with and without graphMissing.
  const inGraph = async () => { const r = await call("/api/sources/docs@1/documents"); return [r.status, r.data.documents.map((x: any) => x.inGraph)]; };
  setStats('{"graphMissing":["plain.md"]}');
  expect(await inGraph()).toEqual([200, [true, false]]);
  setStats("{}");
  expect(await inGraph()).toEqual([200, [true, true]]);
  // An empty string is no stats at all, not an empty object (review 2 of PR 108).
  for (const bad of ["", "{not json", "[]", '{"graphMissing":"plain.md"}', '{"graphMissing":[1]}']) {
    setStats(bad);
    const r = await call("/api/sources/docs@1/documents");
    expect([bad, r.status, r.data.code]).toEqual([bad, 500, "generation_unreadable"]);
  }
});

// Review 2 of PR 108: the pump checks the registration in the parent, but the worker takes the
// lease later. A swap in between must not prepare the new registration.
test("a source registered again after the queue checked it is refused when the worker takes the lease", async () => {
  const d = store();
  const original = writeDocs(tempDir("docify-src-"), { "document.md": "# Original\n\nThe queued registration." });
  const replacement = writeDocs(tempDir("docify-src-"), { "document.md": "# Replacement\n\nThis source was not queued." });
  const source = (locator: string) => ({ id: "swap@1", library: "swap", version: "1", kind: "local" as const, locator, groups: ["swap"] });
  d.addSource(source(original));
  const { call } = app(d);
  const settled = async () => {
    for (let i = 0; i < 500 && (await call("/api/queue")).data.running; i++) await Bun.sleep(20);
  };
  // Positive control: the same queue prepares an unchanged registration.
  expect((await call("/api/groups/swap/prepare", "POST", { graph: false })).status).toBe(202);
  await settled();
  expect(d.requireSource("swap@1").active_generation).toBeGreaterThan(0);

  const preflight = d.assertPreparable.bind(d);
  let swapped = false;
  let calls = 0;
  // The first call is the route's at enqueue; the second is startPrepare's, after the pump's
  // registration check and before the worker exists.
  d.assertPreparable = (id, opts) => {
    preflight(id, opts);
    if (++calls !== 2) return;
    d.removeSource(id);
    d.addSource(source(replacement));
    swapped = true;
  };
  expect((await call("/api/groups/swap/prepare", "POST", { graph: false })).status).toBe(202);
  await settled();
  expect(swapped).toBe(true);
  expect(d.requireSource("swap@1").locator).toBe(replacement);
  expect(d.requireSource("swap@1").active_generation).toBeNull();
  const warnings = d.logs.read(0, 1000, undefined, { source: "swap@1", level: "warn" }).lines.map((l) => l.text);
  expect(warnings).toEqual([expect.stringContaining("was removed and registered again")]);
}, 30000);

test("prepare with an expected registration refuses another one, and without one prepares as before", async () => {
  const d = store();
  const dir = writeDocs(tempDir("docify-src-"), { "a.md": "# A\n\nText." });
  d.addSource({ library: "reg", version: "1", kind: "local", locator: dir });
  const stale = JSON.stringify(["2000-01-01T00:00:00.000Z", "local", dir]);
  await expect(d.prepare("reg@1", { graph: false, registration: stale } as any)).rejects.toMatchObject({ code: "registration_changed" });
  expect(d.requireSource("reg@1").active_generation).toBeNull();
  expect(d.requireSource("reg@1").lock_pid).toBeNull();
  await d.prepare("reg@1", { graph: false });
  expect(d.requireSource("reg@1").active_generation).toBeGreaterThan(0);
}, 30000);
