import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { refreshDueSources } from "../src/core/refresh.ts";
import { createApi } from "../src/web/api.ts";
import { startServer } from "../src/web/server.ts";
import { chain, liveSite } from "./helpers/crawl-site.ts";
import { fakeGraph, newDocify, tempDir, writeDocs } from "./helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});

async function setup() {
  const roots = tempDir("docify-src-");
  const savedRoots = process.env.DOCIFY_SOURCE_ROOTS;
  process.env.DOCIFY_SOURCE_ROOTS = roots;
  const d = newDocify(tempDir());
  const server = await startServer(0, { docify: d, quiet: true, project: tempDir("docify-project-"), token: "a".repeat(32) });
  cleanup.push(() => {
    server.stop(true);
    d.close();
    if (savedRoots === undefined) delete process.env.DOCIFY_SOURCE_ROOTS;
    else process.env.DOCIFY_SOURCE_ROOTS = savedRoots;
  });
  const call = async (path: string, method = "GET", body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      method,
      headers: { "x-docify-token": server.token!, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };
  return { d, roots, call, port: server.port };
}

test('repository connection settings and assignment require the web credential', async () => {
  const { d, call, port } = await setup();
  const source = d.addSource({ library: 'repo', kind: 'git', locator: 'https://github.com/example/docs' });
  const path = `/api/sources/${encodeURIComponent(source.id)}/repository-connection`;
  for (const [url, method] of [['/api/repository-connections', 'GET'], [path, 'PUT']] as const) {
    const denied = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'PUT' ? '{}' : undefined });
    expect(denied.status).toBe(401);
  }
  expect((await call('/api/repository-connections')).data.connections).toEqual([]);
  expect((await call(path, 'PUT', { connection: null })).status).toBe(200);
  expect((await call(path, 'PUT', {})).status).toBe(400);
});

test('an open server cannot start repository OAuth with a caller-supplied header', async () => {
  const config = { DOCIFY_WEB_TOKEN: undefined, DOCIFY_REPOSITORY_APP_ID: '1', DOCIFY_REPOSITORY_CLIENT_ID: 'fixture', DOCIFY_REPOSITORY_CLIENT_SECRET: 'fixture', DOCIFY_REPOSITORY_CALLBACK_URL: 'https://example.invalid/callback', DOCIFY_REPOSITORY_APP_PRIVATE_KEY: 'fixture' };
  const previous = Object.keys(config).map(key => [key, process.env[key]] as const);
  const d = newDocify(tempDir());
  try {
    for (const [key, value] of Object.entries(config)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    const server = await startServer(0, { docify: d, quiet: true, project: tempDir() });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/api/repository-connections/start`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-docify-token': 'not-configured' }, body: JSON.stringify({ browserNonce: crypto.randomUUID() }) });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'Administrator session required' });
    } finally { server.stop(true); }
  } finally {
    for (const [key, value] of previous) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    d.close();
  }
});

test('repository OAuth callback returns only code and state to the same origin without caching', async () => {
  const { port } = await setup();
  const res = await fetch(`http://127.0.0.1:${port}/auth/repositories/callback?code=one&state=two&next=https://example.invalid`, { redirect: 'manual' });
  expect(res.status).toBe(302);
  expect(res.headers.get('location')).toBe('/#repositoryReturn=1&state=two&code=one');
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  expect(res.headers.get('cache-control')).toBe('no-store');
});

// A prepared local source with two documents, built without the API.
async function prepared(d: ReturnType<typeof newDocify>, roots: string) {
  const dir = writeDocs(join(roots, "docs"), {
    "guide.md": "# Guide\n\nInstall with the widget command.\n\n## Options\n\nThe frobnicate option turns on frobs.\n",
    "api.md": "# API\n\nCall widget.start() to begin.\n",
  });
  const source = d.addSource({ library: "widget", version: "1.0.0", kind: "local", locator: dir });
  await d.prepare(source.id, { graph: false, graphRunner: fakeGraph });
  return source.id;
}

test("literal grep hits reopen at the same revision over HTTP", async () => {
  const { d, roots, call } = await setup();
  const id = await prepared(d, roots);
  const grep = await call("/api/grep", "POST", { pattern: "widget.start()", sources: [id], pathGlobs: ["api.md"] });
  expect(grep.status).toBe(200);
  expect(grep.data.status).toBe("ok");
  const [hit] = grep.data.hits;
  expect(hit).toMatchObject({ source: id, path: "api.md", line: 3 });
  const range = await call(`/api/sources/${encodeURIComponent(id)}/open?path=api.md&startLine=3&endLine=3&expectedRevision=${encodeURIComponent(hit.revision)}`);
  expect(range.data.content).toBe("Call widget.start() to begin.\n");
  expect(JSON.stringify(grep.data)).not.toContain(d.config.home);
  expect((await call("/api/grep", "POST", { pattern: "widget" })).status).toBe(400);
});

test("status reports the version, store and source counts", async () => {
  const { d, roots, call } = await setup();
  await prepared(d, roots);
  const res = await call("/api/status");
  expect(res.status).toBe(200);
  expect(res.data).toMatchObject({ home: d.config.home, importing: false, running: [], sources: { ready: 1 } });
  expect(typeof res.data.version).toBe("string");
});

test("a source can be read alone, with its generations, and is 404 when unknown", async () => {
  const { d, roots, call } = await setup();
  const id = await prepared(d, roots);
  const one = await call(`/api/sources/${encodeURIComponent(id)}`);
  expect(one.status).toBe(200);
  expect(one.data).toMatchObject({ id, state: "ready", library: "widget" });
  const gens = await call(`/api/sources/${encodeURIComponent(id)}/generations`);
  expect(gens.status).toBe(200);
  expect(gens.data.activeGeneration).toBe(one.data.activeGeneration.id);
  expect(gens.data.generations).toHaveLength(1);
  expect(gens.data.generations[0]).toMatchObject({ status: "active", finishedAt: expect.any(String) });
  expect(typeof gens.data.generations[0].stats).toBe("object");
  for (const path of ["/api/sources/missing", "/api/sources/missing/generations"]) {
    const res = await call(path);
    expect([path, res.status, res.data.code]).toEqual([path, 404, "source_unknown"]);
  }
});

test("a generation with unreadable stats is marked in the list, the others stay readable", async () => {
  const { d, roots, call } = await setup();
  const id = await prepared(d, roots);
  writeDocs(join(roots, "docs"), { "extra.md": "# Extra\n\nA second page.\n" });
  await d.prepare(id, { graph: false, graphRunner: fakeGraph });
  const [newest, older] = d.generations(id);
  d.db.query("UPDATE generations SET stats = ? WHERE id = ?").run("{not json", older!.id);
  const res = await call(`/api/sources/${encodeURIComponent(id)}/generations`);
  expect(res.status).toBe(200);
  const byId = new Map(res.data.generations.map((g: { id: number }) => [g.id, g]));
  expect(byId.get(older!.id)).toMatchObject({ stats: null, statsError: "unreadable" });
  expect(byId.get(newest!.id)).toMatchObject({ statsError: null, stats: { documents: 3 } });
  for (const bad of ["", "[]", "null", "7"]) {
    d.db.query("UPDATE generations SET stats = ? WHERE id = ?").run(bad, older!.id);
    const again = await call(`/api/sources/${encodeURIComponent(id)}/generations`);
    expect([bad, again.status, again.data.generations.find((g: { id: number }) => g.id === older!.id)?.statsError]).toEqual([bad, 200, "unreadable"]);
  }
});

test("sources can be found by topic with query, and an over-long query is invalid input", async () => {
  const { d, roots, call } = await setup();
  const id = await prepared(d, roots);
  expect((await call("/api/sources?query=widget")).data.map((s: { id: string }) => s.id)).toEqual([id]);
  expect((await call("/api/sources?query=nothing-like-this")).data).toEqual([]);
  const long = await call(`/api/sources?query=${"x".repeat(501)}`);
  expect([long.status, long.data.code]).toEqual([400, "invalid_input"]);
});

test("search takes one query or several, and refuses both or neither", async () => {
  const { d, roots, call } = await setup();
  const id = await prepared(d, roots);
  const one = await call("/api/search", "POST", { query: "frobnicate option", mode: "lexical", sources: [id] });
  expect(one.status).toBe(200);
  expect(one.data.status).toBe("ok");
  expect(one.data.hits[0].citation.document).toBe("guide.md");
  expect(one.data.hits[0].citation).not.toHaveProperty("rawFile");
  const many = await call("/api/search", "POST", { queries: ["frobnicate option", "widget.start"], mode: "lexical", sources: [id] });
  expect(many.status).toBe(200);
  expect(many.data.queries.map((q: { status: string }) => q.status)).toEqual(["ok", "ok"]);
  for (const body of [{}, { query: "a", queries: ["b"] }, { queries: [] }, { queries: Array(9).fill("x") }, { query: "x", mode: "fuzzy" }]) {
    const res = await call("/api/search", "POST", body);
    expect([JSON.stringify(body), res.status, res.data.code]).toEqual([JSON.stringify(body), 400, "invalid_input"]);
  }
});

test("scope, outline and open answer like the CLI commands", async () => {
  const { d, roots, call } = await setup();
  const id = await prepared(d, roots);
  const enc = encodeURIComponent(id);
  const sc = await call(`/api/scope?library=widget`);
  expect(sc.status).toBe(200);
  expect(sc.data.selected.map((s: { source: string }) => s.source)).toEqual([id]);
  // A repeated source parameter is a list; an unknown id in it makes the scope unknown.
  expect((await call(`/api/scope?source=${enc}`)).data.selected).toHaveLength(1);
  expect((await call(`/api/scope?source=${enc}&source=other%401`)).data.status).toBe("source_unknown");

  const ol = await call(`/api/sources/${enc}/outline`);
  expect(ol.status).toBe(200);
  expect(ol.data.status).toBe("ok");
  expect(ol.data.documents.map((doc: { path: string }) => doc.path).sort()).toEqual(["api.md", "guide.md"]);
  expect((await call(`/api/sources/${enc}/outline?path=api`)).data.documents.map((doc: { path: string }) => doc.path)).toEqual(["api.md"]);

  const op = await call(`/api/sources/${enc}/open?path=guide.md&heading=options`);
  expect(op.status).toBe(200);
  expect(op.data.status).toBe("ok");
  expect(op.data.text).toContain("frobnicate");
  expect(op.data.text).not.toContain("Install with");
  expect((await call(`/api/sources/${enc}/open?path=nope.md`)).data.status).toBe("not_found");

  for (const path of [`/api/sources/${enc}/open`, `/api/sources/${enc}/outline?maxTokens=12`, `/api/sources/${enc}/open?path=guide.md&maxTokens=abc`, `/api/read/p_x?maxTokens=99999`]) {
    const res = await call(path);
    expect([path, res.status, res.data.code]).toEqual([path, 400, "invalid_input"]);
  }
});

test("open takes inclusive normalized line coordinates", async () => {
  const { d, roots, call } = await setup();
  const id = await prepared(d, roots);
  const path = `/api/sources/${encodeURIComponent(id)}/open?path=guide.md`;
  const page = await call(`${path}&startLine=2&endLine=3`);
  expect(page.status).toBe(200);
  expect(page.data.content).toBe("\nInstall with the widget command.\n");
  expect(page.data.revision).toEqual(expect.any(String));
  for (const invalid of ["&endLine=4", "&startLine=0", "&startLine=2&heading=Options", "&startLine=2&endLine=1"]) {
    const reply = await call(path + invalid);
    expect([reply.status, reply.data.code]).toEqual([400, "invalid_input"]);
  }
});

test("hosted passage citations contain logical paths and no snapshot filenames", async () => {
  const { d, roots, call } = await setup();
  const id = await prepared(d, roots);
  const op = await call(`/api/sources/${encodeURIComponent(id)}/open?path=guide.md`);
  expect(op.data.passages[0].citation.document).toBe("guide.md");
  const read = await call(`/api/read/${op.data.passages[0].id}`);
  expect(read.data.citation.document).toBe("guide.md");
  for (const result of [op, read]) {
    expect(result.status).toBe(200);
    expect(JSON.stringify(result.data)).not.toContain(d.config.home);
    expect(JSON.stringify(result.data)).not.toContain('"rawFile":');
  }
});

test("read accepts a token budget", async () => {
  const { d, roots, call } = await setup();
  const id = await prepared(d, roots);
  const hit = (await call("/api/search", "POST", { query: "frobnicate", mode: "lexical", sources: [id] })).data.hits[0];
  const res = await call(`/api/read/${hit.id}?maxTokens=200`);
  expect(res.status).toBe(200);
  expect(res.data.status).toBe("ok");
  expect(res.data.tokens).toBeLessThanOrEqual(200);
});

test("compress runs through the API and finds nothing to do on a new store", async () => {
  const { d, roots, call } = await setup();
  await prepared(d, roots);
  const res = await call("/api/compress", "POST", {});
  expect(res.status).toBe(200);
  expect(res.data).toMatchObject({ files: 0, skipped: [] });
});

test("guards answer before validation, and wrong body types keep their codes", async () => {
  const { call, port } = await setup();
  const base = `http://127.0.0.1:${port}`;
  // No token: 401 even for input that would be invalid.
  expect((await fetch(`${base}/api/search`, { method: "POST", headers: { "content-type": "application/json" }, body: "{" })).status).toBe(401);
  expect((await fetch(`${base}/api/logs?after=-1`)).status).toBe(401);
  const token = { "x-docify-token": "a".repeat(32) };
  const text = await fetch(`${base}/api/search`, { method: "POST", headers: { ...token, "content-type": "text/plain" }, body: "{}" });
  expect([text.status, (await text.json()).code]).toEqual([415, "unsupported"]);
  const malformed = await fetch(`${base}/api/search`, { method: "POST", headers: { ...token, "content-type": "application/json" }, body: "{" });
  expect([malformed.status, (await malformed.json()).code]).toEqual([400, "invalid_input"]);
  const unknown = await fetch(`${base}/api/nothing`, { headers: token });
  expect([unknown.status, await unknown.text()]).toEqual([404, "not found"]);
  expect((await call("/api/status")).status).toBe(200);
});

// Bounded poll; fails with what it waited for.
async function until(ready: () => boolean | Promise<boolean>, what: string, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}

// A URL source over a live site; the web prepare crawls it from a child process.
async function crawlSetup() {
  const site = liveSite(chain(8));
  const home = tempDir();
  const d = newDocify(home, { embeddingProvider: "ollama", embeddingUrl: site.url, embeddingModel: "test", embeddingDims: 4, embeddingQueryPrefix: "" });
  const server = await startServer(0, { docify: d, quiet: true, project: tempDir("docify-project-"), token: "a".repeat(32) });
  cleanup.push(async () => {
    await server.stop(true);
    site.stop();
    d.close();
  });
  const id = d.addSource({ library: "site", version: "1", kind: "url", locator: `${site.url}/docs/`, crawlProvider: "builtin" }).id;
  const enc = encodeURIComponent(id);
  const call = async (path: string, method = "GET", body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      method,
      headers: { "x-docify-token": server.token!, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json().catch(() => null) as any };
  };
  const page = (name: string) => `${site.url}/docs/${name}`;
  const source = async () => (await call("/api/sources")).data.find((s: { id: string }) => s.id === id);
  const requested = (name: string, from = 0) => until(() => site.requests.slice(from).includes(page(name)), `the request for ${name}`);
  // Not preparing and no operation left in the server, so a discard after cancel has run.
  const idle = () => until(async () => (await source()).state !== "preparing" && !(await call("/api/status")).data.running.includes(id), `${id} to settle`);
  // A crawl aborted in this process while p4 is asked for: held, like a pause, without the pause route.
  const paused = async () => {
    const release = site.hold("p4");
    const controller = new AbortController();
    const prepare = d.prepare(id, { graph: false, signal: controller.signal });
    const settled = prepare.catch(() => {});
    // A failed setup must not leave this prepare running against a closed store.
    cleanup.unshift(async () => {
      controller.abort();
      await settled;
    });
    await requested("p4");
    controller.abort();
    await expect(prepare).rejects.toMatchObject({ code: "cancelled" });
    release();
    expect((await source()).savedCrawl).toMatchObject({ status: "ok", held: true });
  };
  return { site, home, d, server, id, enc, call, source, requested, idle, paused };
}

// An app of its own over the store, so a test can drive startPrepare and the routes with no socket between them:
// only microtasks pass between two calls, and a child process cannot settle in that time.
function ownApp(d: ReturnType<typeof newDocify>) {
  const app = createApi({ docify: d, project: tempDir("docify-project-"), sourceRoots: [], guard: () => null, noTimeout: () => {} });
  cleanup.unshift(() => app.stopWorkers());
  const post = async (path: string, body: unknown = {}) => {
    const res = await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, data: (await res.json().catch(() => null)) as any };
  };
  const running = async (): Promise<string[]> => (await (await app.request("/api/status")).json()).running;
  return { app, post, running };
}

test("a plain prepare over a held saved crawl answers 409 in the response", async () => {
  const { id, enc, call, source, paused } = await crawlSetup();
  await paused();
  const r = await call(`/api/sources/${enc}/prepare`, "POST", {});
  expect(r.status).toBe(409);
  expect(r.data.code).toBe("crawl_saved");
  expect((await source()).savedCrawl).toMatchObject({ status: "ok", held: true });
  expect((await call("/api/status")).data.running).not.toContain(id);
}, 30000);

test("resume without a saved crawl answers 409 not_resumable; resume with one answers 202", async () => {
  const { enc, call, source, idle, paused } = await crawlSetup();
  const none = await call(`/api/sources/${enc}/prepare`, "POST", { graph: false, resume: true });
  expect([none.status, none.data?.code]).toEqual([409, "not_resumable"]);
  await paused();
  expect((await call(`/api/sources/${enc}/prepare`, "POST", { graph: false, resume: true })).status).toBe(202);
  await idle();
  expect(await source()).toMatchObject({ state: "ready", savedCrawl: null });
}, 30000);

test("restart answers 202 and discards first", async () => {
  const { site, enc, call, source, idle, paused } = await crawlSetup();
  await paused();
  // The start page is saved; only a crawl that dropped it asks the site for it again.
  const mark = site.requests.length;
  expect((await call(`/api/sources/${enc}/prepare`, "POST", { graph: false, restart: true })).status).toBe(202);
  await idle();
  expect(site.requests.slice(mark)).toContain(`${site.url}/docs/`);
  expect(await source()).toMatchObject({ state: "ready", savedCrawl: null });
}, 30000);

test("pause keeps the saved crawl, cancel discards it once the prepare settled", async () => {
  const { site, home, id, enc, call, source, requested, idle } = await crawlSetup();
  const releaseP4 = site.hold("p4");
  // Held from the start, so p6 is not saved by the first run and the continued crawl asks for it.
  const releaseP6 = site.hold("p6");
  expect((await call(`/api/sources/${enc}/prepare`, "POST", { graph: false })).status).toBe(202);
  await requested("p4");
  expect(await call(`/api/sources/${enc}/pause`, "POST", {})).toEqual({ status: 200, data: { paused: true } });
  await idle();
  const kept = (await source()).savedCrawl;
  expect(kept).toMatchObject({ status: "ok", held: true });
  expect(kept.pages).toBeGreaterThanOrEqual(1);
  releaseP4();
  const mark = site.requests.length;
  expect((await call(`/api/sources/${enc}/prepare`, "POST", { graph: false, resume: true })).status).toBe(202);
  await requested("p6", mark);
  expect(await call(`/api/sources/${enc}/cancel`, "POST", {})).toEqual({ status: 200, data: { cancelled: true } });
  await idle();
  releaseP6();
  expect((await source()).savedCrawl).toBeNull();
  expect(existsSync(join(home, "crawls", id))).toBe(false);
}, 30000);

test("stopping the server while a crawl runs keeps the saved crawl held", async () => {
  const { site, home, id, enc, call, server, requested } = await crawlSetup();
  site.hold("p4");
  expect((await call(`/api/sources/${enc}/prepare`, "POST", { graph: false })).status).toBe(202);
  await requested("p4");
  await server.stop(true);
  const fresh = newDocify(home);
  try {
    expect(fresh.savedCrawl(id)).toMatchObject({ held: true });
  } finally {
    fresh.close();
  }
}, 30000);

test("a scheduled refresh skips a held saved crawl and says so in the log", async () => {
  const { site, d, id, paused } = await crawlSetup();
  await paused();
  d.setRefreshCron(id, "* * * * *");
  const app = createApi({ docify: d, project: tempDir("docify-project-"), sourceRoots: [], guard: () => null, noTimeout: () => {} });
  cleanup.push(() => app.stopWorkers());
  const before = site.requests.length;
  const warned = () => d.logs.read(0, 1000).lines.filter((l) => l.source === id && l.level === "warn" && l.text.startsWith("Scheduled refresh:"));
  refreshDueSources(d, Math.floor(Date.now() / 60000) * 60000, async (sid) => app.startPrepare(sid));
  // A launched child would be registered by now; a refused prepare never is.
  expect((await (await app.request("/api/status")).json()).running).toEqual([]);
  await until(() => warned().length > 0, "the scheduled refresh warning");
  expect(warned()[0]!.text).toContain("--resume");
  expect(site.requests.length).toBe(before);
  expect(d.savedCrawl(id)).toMatchObject({ held: true });
}, 30000);

test("pause and cancel with nothing running answer 409 not_running and keep the saved crawl", async () => {
  const { home, id, enc, call, source, paused } = await crawlSetup();
  await paused();
  for (const action of ["pause", "cancel", "pause", "cancel"]) {
    const r = await call(`/api/sources/${enc}/${action}`, "POST", {});
    expect([action, r.status, r.data?.code]).toEqual([action, 409, "not_running"]);
  }
  expect((await source()).savedCrawl).toMatchObject({ status: "ok", held: true });
  expect(existsSync(join(home, "crawls", id))).toBe(true);
  const unknown = await call("/api/sources/missing%401/pause", "POST", {});
  expect([unknown.status, unknown.data?.code]).toEqual([404, "source_unknown"]);
}, 30000);

test("pause in the graph phase answers 409 not_pausable", async () => {
  const { site, d, id, enc, call, requested, idle } = await crawlSetup();
  const release = site.hold("p4");
  expect((await call(`/api/sources/${enc}/prepare`, "POST", { graph: false })).status).toBe(202);
  await requested("p4");
  d.db.run("UPDATE generations SET phase = 'graph' WHERE source_id = ? AND status = 'staging'", [id]);
  const r = await call(`/api/sources/${enc}/pause`, "POST", {});
  expect([r.status, r.data?.code]).toEqual([409, "not_pausable"]);
  expect((await call(`/api/sources/${enc}/cancel`, "POST", {})).status).toBe(200);
  await idle();
  release();
}, 30000);

test("pause after cancel answers 409 not_pausable and the cancel still discards", async () => {
  const { site, d, id, enc, requested } = await crawlSetup();
  const { post, running } = ownApp(d);
  const release = site.hold("p4");
  expect((await post(`/api/sources/${enc}/prepare`, { graph: false })).status).toBe(202);
  await requested("p4");
  expect((await post(`/api/sources/${enc}/cancel`)).status).toBe(200);
  const r = await post(`/api/sources/${enc}/pause`);
  expect([r.status, r.data?.code]).toEqual([409, "not_pausable"]);
  expect(r.data.error).toContain("cancel");
  release();
  await until(async () => !(await running()).includes(id), `${id} to settle`);
  expect(d.savedCrawl(id)).toBeNull();
}, 30000);

test("a cancel followed by stopping the server keeps the saved crawl", async () => {
  const { site, d, id, enc, requested } = await crawlSetup();
  const { app, post } = ownApp(d);
  site.hold("p4");
  expect((await post(`/api/sources/${enc}/prepare`, { graph: false })).status).toBe(202);
  await requested("p4");
  expect((await post(`/api/sources/${enc}/cancel`)).status).toBe(200);
  // Nothing between the cancel and the stop: the child has not settled, so only stopWorkers keeps the pages.
  await app.stopWorkers();
  expect(d.savedCrawl(id)).toMatchObject({ held: true });
}, 30000);

test("a graph-only retry is never pausable", async () => {
  const { d, id, enc } = await crawlSetup();
  const { app, post } = ownApp(d);
  // Only microtasks pass between the start and the pause; the child cannot have exited yet.
  const started = app.startPrepare(id, { graphOnly: true });
  started.catch(() => {});
  const r = await post(`/api/sources/${enc}/pause`);
  expect([r.status, r.data?.code]).toEqual([409, "not_pausable"]);
  expect(r.data.error).toContain("graph");
  await started.catch(() => {});
}, 30000);

test("pause for a source that is not a URL answers 409 not_pausable", async () => {
  const { d } = await crawlSetup();
  const { app, post } = ownApp(d);
  const dir = writeDocs(join(tempDir("docify-src-"), "docs"), { "guide.md": "# Guide\n\nInstall with the widget command.\n" });
  const local = d.addSource({ library: "local", version: "1", kind: "local", locator: dir }).id;
  // Only microtasks pass between the start and the pause; the child cannot have exited yet.
  const started = app.startPrepare(local, { graph: false });
  started.catch(() => {});
  const r = await post(`/api/sources/${encodeURIComponent(local)}/pause`);
  expect([r.status, r.data?.code]).toEqual([409, "not_pausable"]);
  await started.catch(() => {});
}, 30000);

test("pause while only a summary runs answers 409 not_running", async () => {
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const provider = Bun.serve({ port: 0, async fetch() {
    entered.resolve();
    await gate.promise;
    return Response.json({ choices: [{ message: { content: "A short description." }, finish_reason: "stop" }] });
  } });
  process.env.DOCIFY_WEB_SUMMARY_URL = provider.url.origin;
  process.env.DOCIFY_WEB_SUMMARY_KEY = "test-only-key";
  const d = newDocify(tempDir(), { graph: { backend: "openai", model: "summary-test", baseUrlEnv: "DOCIFY_WEB_SUMMARY_URL", baseUrlSuffix: "/v1", apiKeyEnv: "DOCIFY_WEB_SUMMARY_KEY" } });
  const server = await startServer(0, { docify: d, quiet: true, project: tempDir("docify-project-"), token: "a".repeat(32) });
  cleanup.push(() => {
    gate.resolve();
    provider.stop(true);
    server.stop(true);
    d.close();
    delete process.env.DOCIFY_WEB_SUMMARY_URL;
    delete process.env.DOCIFY_WEB_SUMMARY_KEY;
  });
  const id = d.addSource({ id: "reference@1.0.0", library: "reference", version: "1.0.0", kind: "url", locator: "https://example.test/reference" }).id;
  d.db.run("INSERT INTO generations(id, source_id, status, started_at, schema_version) VALUES (1, ?, 'active', 'now', 1)", [id]);
  d.db.run("UPDATE sources SET active_generation = 1 WHERE id = ?", [id]);
  d.db.run("INSERT INTO documents(generation_id,path,title,kind,raw_file,raw_sha256,normalized_file,normalized_sha256,lines_match_raw) VALUES (1, 'guide.md', 'Guide', 'markdown', '', '', '', '', 1)");
  const post = (path: string) => fetch(new URL(path, server.url), { method: "POST", headers: { "x-docify-token": server.token!, "content-type": "application/json" }, body: "{}" });
  const summary = post(`/api/sources/${encodeURIComponent(id)}/summary`);
  await entered.promise;
  expect((await (await fetch(new URL("/api/status", server.url), { headers: { "x-docify-token": server.token! } })).json()).running).toEqual([id]);
  const r = await post(`/api/sources/${encodeURIComponent(id)}/pause`);
  expect([r.status, (await r.json()).code]).toEqual([409, "not_running"]);
  gate.resolve();
  expect((await summary).status).toBe(200);
}, 30000);

test("discard while the source prepares answers 409 busy and keeps the saved crawl", async () => {
  const { site, home, d, id, enc, call, source, requested, idle } = await crawlSetup();
  const releaseP4 = site.hold("p4");
  // Held from the start, so the first run does not save p6 and the continued crawl asks for it.
  const releaseP6 = site.hold("p6");
  expect((await call(`/api/sources/${enc}/prepare`, "POST", { graph: false })).status).toBe(202);
  await requested("p4");
  expect((await call(`/api/sources/${enc}/pause`, "POST", {})).status).toBe(200);
  await idle();
  releaseP4();
  const mark = site.requests.length;
  expect((await call(`/api/sources/${enc}/prepare`, "POST", { graph: false, resume: true })).status).toBe(202);
  await requested("p6", mark);
  const r = await call(`/api/sources/${enc}/crawl`, "DELETE", {});
  expect([r.status, r.data?.code]).toEqual([409, "busy"]);
  expect(existsSync(join(home, "crawls", id))).toBe(true);
  expect(d.savedCrawl(id)).not.toBeNull();
  expect((await call(`/api/sources/${enc}/cancel`, "POST", {})).status).toBe(200);
  await idle();
  releaseP6();
  expect((await source()).savedCrawl).toBeNull();
}, 30000);

test("discard deletes and is idempotent", async () => {
  const { home, id, enc, call, source, paused } = await crawlSetup();
  await paused();
  expect(await call(`/api/sources/${enc}/crawl`, "DELETE", {})).toEqual({ status: 200, data: { discarded: true } });
  expect(await call(`/api/sources/${enc}/crawl`, "DELETE", {})).toEqual({ status: 200, data: { discarded: false } });
  expect((await source()).savedCrawl).toBeNull();
  expect(existsSync(join(home, "crawls", id))).toBe(false);
  const unknown = await call("/api/sources/missing%401/crawl", "DELETE", {});
  expect([unknown.status, unknown.data?.code]).toEqual([404, "source_unknown"]);
}, 30000);
