import { expect, test } from "bun:test";
import { Window, type HTMLButtonElement, type HTMLElement, type HTMLInputElement } from "happy-dom";
import { uiAssets } from "../src/web/bundle.ts";
import type { GroupOverview } from "../src/web/lib/group-overview.ts";

const source = (id: string, title: string | null, groups: string[], prepared = false) => ({
  id, title, groups, library: id.split("@")[0]!, kind: "local", locator: `/fixtures/${id}`, ignore: [], graphIgnore: [],
  state: prepared ? "ready" as const : "not_indexed" as const, savedCrawl: null, latest: null,
  activeGeneration: prepared ? { id: 1, stats: {}, graphStatus: "skipped" } : null,
});
const rows = [
  source("handbook@unknown", "Platform handbook", ["platform", "tooling"], true),
  source("ui@unknown", null, ["platform"]),
  source("notes@unknown", null, ["drafts"]),
  source("solo@unknown", null, []),
];
const summary = (text: string): NonNullable<GroupOverview["summary"]> => ({ text, model: "test-model", generatedAt: "2026-12-27T13:00:00Z", version: 1 });
const group = (name: string, saved: GroupOverview["summary"] = null): GroupOverview => ({
  name, sources: rows.filter((s) => s.groups.includes(name)).map(({ id, title, library, state }) => ({ id, title, library, state })),
  preparedSourceCount: rows.filter((s) => s.groups.includes(name) && s.activeGeneration).length, summary: saved,
});

type Handler = (path: string, request: RequestInit) => Response | Promise<Response>;

async function fixture(admin: boolean, handle: Handler) {
  const win = new Window({ url: "http://localhost/", settings: { enableJavaScriptEvaluation: true } });
  const assets = await uiAssets();
  const script = [...assets].find(([path]) => path.endsWith(".js"))![1];
  const requests: string[] = [];
  const unexpected: string[] = [];
  const intervals = new Map<ReturnType<Window["setInterval"]>, () => void>();
  const setInterval = win.setInterval.bind(win);
  const clearInterval = win.clearInterval.bind(win);
  win.setInterval = (callback, delay, ...args) => {
    const timer = setInterval(callback, delay, ...args);
    intervals.set(timer, () => callback(...args));
    return timer;
  };
  win.clearInterval = (timer) => { if (timer != null) intervals.delete(timer); clearInterval(timer); };
  win.fetch = (async (path: string, request: RequestInit) => {
    requests.push(path);
    if (path === "/api/session") return Response.json(admin ? { accounts: false, user: null } : {
      accounts: true, user: { id: 11, login: "member", name: null, role: "member", status: "active" },
    });
    if (path === "/api/sources") return Response.json(rows);
    if (admin && path === "/api/queue") return Response.json({ queued: [], running: null });
    if (path.startsWith("/api/groups/") || path === "/api/search") return handle(path, request);
    unexpected.push(path);
    return Response.json({ code: "fixture_error", error: `Unexpected request ${path}` }, { status: 500 });
  }) as unknown as typeof win.fetch;
  let live: { onmessage?: (event: { data: string }) => void } | undefined;
  (win as unknown as { WebSocket: unknown }).WebSocket = class {
    onmessage?: (event: { data: string }) => void;
    constructor() { live = this; }
    close() {}
  };
  win.document.body.innerHTML = '<div id="app"></div>';
  win.eval(await script.body.text());

  const observe = async (predicate: () => boolean, timeout = 1000) => {
    const deadline = Date.now() + timeout;
    while (!predicate() && Date.now() < deadline) await Bun.sleep(10);
    return predicate();
  };
  const until = async (label: string, predicate: () => boolean) => {
    if (!await observe(predicate, 3000)) throw new Error(`Timed out waiting for ${label}`);
  };
  const text = (value: string) => win.document.body.textContent.includes(value);
  const find = (label: string, selector = "button") => [...win.document.querySelectorAll<HTMLElement>(selector)].find((el) => el.textContent.trim() === label);
  const trigger = (name: string) => win.document.querySelector(`button[aria-label="Actions for group ${name}"]`);
  const openMenu = async (name: string) => {
    await until(`actions for ${name}`, () => !!trigger(name));
    trigger(name)!.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await until("the View group action", () => !!find("View group", '[role="menuitem"]'));
  };
  const selectGroup = () => find("View group", '[role="menuitem"]')!.click();
  const openGroup = async (name: string) => {
    await openMenu(name);
    selectGroup();
    await until(`the ${name} page`, () => win.document.querySelector("main h2")?.textContent === name);
  };
  const poll = () => { for (const tick of intervals.values()) tick(); };
  const replaceLiveSources = (upserts: typeof rows) => live!.onmessage!({
    data: JSON.stringify({ type: "sources", reset: true, upserts, removed: [] }),
  });
  return { win, observe, until, text, find, trigger, openMenu, selectGroup, openGroup, requests, unexpected, poll, replaceLiveSources };
}

test("members can open a group independently of disclosure, navigate its sources, and search only the group", async () => {
  let searchBody: unknown;
  const f = await fixture(false, (path, request) => {
    if (path === "/api/groups/tooling") return Response.json(group("tooling", summary("Tooling covers platform conventions.")));
    if (path === "/api/search") {
      searchBody = JSON.parse(String(request.body));
      return Response.json({ hits: [], status: "no_match", warnings: [], timings: {}, text: "", tokens: 0, maxTokens: 2000, scope: {} });
    }
    throw new Error(`Unexpected request ${path}`);
  });
  const { win } = f;
  try {
    const twin = 'button[data-source="handbook@unknown"]';
    await f.until("both source rows", () => win.document.querySelectorAll(twin).length === 2);
    expect(win.document.querySelector('button[data-source="solo@unknown"]')).not.toBeNull();
    expect(f.trigger("Ungrouped")).toBeNull();
    const disclosure = win.document.querySelector<HTMLButtonElement>('button[data-group="tooling"]')!;
    disclosure.click();
    await f.until("the collapsed tooling group", () => disclosure.getAttribute("aria-expanded") === "false");
    expect(win.document.querySelectorAll(twin)).toHaveLength(1);

    await f.openMenu("tooling");
    expect(f.find("Search this group", '[role="menuitem"]')).toBeDefined();
    expect(f.find("Update group", '[role="menuitem"]')).toBeUndefined();
    f.selectGroup();
    await f.until("the saved tooling summary", () => f.text("Tooling covers platform conventions."));
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(f.trigger("tooling")?.getAttribute("aria-current")).toBe("page");
    expect(f.text("1 of 1 sources prepared")).toBe(true);
    expect(f.find("Regenerate summary")).toBeUndefined();

    disclosure.click();
    await f.until("both source rows after disclosure", () => win.document.querySelectorAll(twin).length === 2);
    win.document.querySelector<HTMLButtonElement>('[aria-labelledby="group-sources-title"] button')!.click();
    await f.until("the source opened from tooling", () => win.document.querySelectorAll(`${twin}[aria-current="page"]`).length === 1);
    expect(win.document.querySelectorAll(twin)[1]!.getAttribute("aria-current")).toBe("page");

    await f.openGroup("tooling");
    await f.until("group search control", () => !!f.find("Search this group"));
    f.find("Search this group")!.click();
    await f.until("tooling search scope", () => !!win.document.querySelector('[aria-label="Scope: Group tooling"]'));
    const field = win.document.querySelector<HTMLInputElement>('input[name="query"]')!;
    field.value = "platform conventions";
    field.dispatchEvent(new win.Event("input", { bubbles: true }));
    field.form!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
    await f.until("group-scoped search request", () => !!searchBody);
    expect(searchBody).toMatchObject({ query: "platform conventions", groups: ["tooling"] });
    expect(f.requests).not.toContain("/api/queue");
    expect(f.requests).not.toContain("/api/groups/tooling/summary");
    expect(f.unexpected).toEqual([]);
  } finally { await win.happyDOM.close(); }
}, 25000);

test("the group view isolates late reads, rejoins an in-flight generation, and retains the saved summary on failure", async () => {
  const firstRead = Promise.withResolvers<Response>();
  const firstWrite = Promise.withResolvers<Response>();
  let readCount = 0;
  let readSignal: AbortSignal | null | undefined;
  let saved: GroupOverview["summary"] = null;
  const writes: unknown[] = [];
  const f = await fixture(true, (path, request) => {
    if (path === "/api/groups/drafts") return Response.json(group("drafts"));
    if (path === "/api/groups/platform") {
      if (++readCount === 1) {
        readSignal = request.signal;
        // Deliberately ignore the abort so a response from the old page arrives on the new page.
        return firstRead.promise;
      }
      return Response.json(group("platform", saved));
    }
    if (path === "/api/groups/platform/summary") {
      expect(request.method).toBe("POST");
      writes.push(JSON.parse(String(request.body)));
      if (writes.length === 1) return firstWrite.promise;
      if (writes.length === 2) return Response.json({ code: "summary_failed", error: "Provider did not respond." }, { status: 502 });
      saved = summary("The regenerated platform description.");
      return Response.json(group("platform", saved));
    }
    throw new Error(`Unexpected request ${path}`);
  });
  const { win } = f;
  const enabled = (label: string) => {
    const button = f.find(label) as HTMLButtonElement | undefined;
    return !!button && !button.disabled;
  };
  try {
    await f.openMenu("platform");
    expect(f.find("Update group", '[role="menuitem"]')).toBeDefined();
    expect(f.find("Rename group…", '[role="menuitem"]')).toBeDefined();
    f.selectGroup();
    await f.until("the first group loading state", () => readCount === 1 && f.text("Loading group overview…"));

    await f.openGroup("drafts");
    await f.until("the unindexed state", () => f.text("Prepare at least one source in this group"));
    expect((f.find("Generate summary") as HTMLButtonElement).disabled).toBe(true);
    expect(readSignal?.aborted).toBe(true);
    firstRead.resolve(Response.json(group("platform", summary("A stale platform result."))));

    await f.openGroup("platform");
    await f.until("the fresh platform overview", () => enabled("Generate summary"));
    expect(f.text("1 of 2 sources prepared")).toBe(true);
    expect(f.text("A stale platform result.")).toBe(false);
    expect(win.document.querySelector('#group-summary-provider')?.textContent).toContain("OpenAI-compatible graph provider");
    f.find("Generate summary")!.click();
    await f.until("the provider write starting", () => f.text("Generating group summary…"));
    expect(enabled("Generate summary")).toBe(false);
    await f.openGroup("drafts");
    await f.until("the drafts group overview", () => f.text("0 of 1 sources prepared"));
    expect(f.text("Generating group summary…")).toBe(false);
    await f.openGroup("platform");
    await f.until("the in-flight platform write", () => f.text("Generating group summary…"));
    expect(writes).toEqual([{}]);

    saved = summary("The original platform description.");
    firstWrite.resolve(Response.json(group("platform", saved)));
    await f.until("the saved platform summary", () => f.text(saved!.text) && enabled("Regenerate summary"));
    f.find("Regenerate summary")!.click();
    await f.until("the provider error", () => f.text("Provider did not respond.") && enabled("Regenerate summary"));
    expect(f.text("The original platform description.")).toBe(true);
    f.find("Regenerate summary")!.click();
    await f.until("the replacement summary", () => f.text("The regenerated platform description."));
    expect(writes).toEqual([{}, { force: true }, { force: true }]);
    expect(f.unexpected).toEqual([]);
  } finally { await win.happyDOM.close(); }
}, 25000);

test("a failed group read is distinct from an empty summary and can be retried", async () => {
  let reads = 0;
  const f = await fixture(false, (path) => {
    expect(path).toBe("/api/groups/tooling");
    return ++reads === 1
      ? Response.json({ code: "group_unknown", error: "The group was not found." }, { status: 404 })
      : Response.json(group("tooling"));
  });
  try {
    await f.openGroup("tooling");
    await f.until("the group read error", () => f.text("The group was not found.") && !!f.find("Retry"));
    expect(f.text("No group summary yet.")).toBe(false);
    expect(f.find("Search this group")).toBeUndefined();
    f.find("Retry")!.click();
    await f.until("the recovered group overview", () => f.text("No group summary yet."));
    expect(f.text("The group was not found.")).toBe(false);
    expect(reads).toBe(2);
  } finally { await f.win.happyDOM.close(); }
}, 25000);

test("an open member overview picks up another tab's saved summary without source changes", async () => {
  let saved: GroupOverview["summary"] = null;
  const f = await fixture(false, (path, request) => {
    expect(path).toBe("/api/groups/tooling");
    expect(request.method).toBe("GET");
    return Response.json(group("tooling", saved));
  });
  try {
    await f.openGroup("tooling");
    await f.until("the initially empty summary", () => f.text("No group summary yet."));

    saved = summary("Saved by an administrator in another tab.");
    let hidden = true;
    Object.defineProperty(f.win.document, "hidden", { get: () => hidden });
    const readsBeforePolling = f.requests.filter((path) => path === "/api/groups/tooling").length;
    f.poll();
    await Bun.sleep(0);
    expect(f.requests.filter((path) => path === "/api/groups/tooling")).toHaveLength(readsBeforePolling);

    hidden = false;
    f.poll();
    expect(await f.observe(() => f.text(saved!.text))).toBe(true);
    expect(f.text("No group summary yet.")).toBe(false);
    expect(f.requests.filter((path) => path === "/api/sources")).toHaveLength(1);

    saved = summary("Edited while this tab was away.");
    f.win.dispatchEvent(new f.win.Event("focus"));
    await f.until("the summary after returning to the tab", () => f.text(saved!.text));

    f.win.document.querySelector<HTMLButtonElement>('[aria-labelledby="group-sources-title"] button')!.click();
    await f.until("the source page after leaving the overview", () => !f.win.document.querySelector("#group-sources-title"));
    const reads = f.requests.filter((path) => path === "/api/groups/tooling").length;
    f.poll();
    f.win.dispatchEvent(new f.win.Event("focus"));
    await Bun.sleep(0);
    expect(f.requests.filter((path) => path === "/api/groups/tooling")).toHaveLength(reads);
    expect(f.unexpected).toEqual([]);
  } finally { await f.win.happyDOM.close(); }
}, 25000);

test("reopening a regenerating group shows its saved summary and members before the write settles", async () => {
  const write = Promise.withResolvers<Response>();
  const staleRead = Promise.withResolvers<Response>();
  let hasWrite = false;
  let pauseRead = false;
  let staleSignal: AbortSignal | null | undefined;
  let saved = summary("The saved platform summary before regeneration.");
  const f = await fixture(true, (path, request) => {
    if (path === "/api/groups/drafts") return Response.json(group("drafts"));
    if (path === "/api/groups/platform/summary") {
      expect(request.method).toBe("POST");
      expect(JSON.parse(String(request.body))).toEqual({ force: true });
      hasWrite = true;
      return write.promise;
    }
    expect(path).toBe("/api/groups/platform");
    if (pauseRead) {
      pauseRead = false;
      staleSignal = request.signal;
      return staleRead.promise;
    }
    return Response.json(group("platform", saved));
  });
  try {
    await f.openGroup("platform");
    await f.until("the initial saved summary", () => f.text(saved.text));
    f.find("Regenerate summary")!.click();
    await f.until("the pending regeneration", () => hasWrite && f.text("Generating group summary…"));
    await f.openGroup("drafts");
    await f.openGroup("platform");

    expect(await f.observe(() => f.text(saved.text))).toBe(true);
    expect(f.win.document.querySelector('[aria-labelledby="group-sources-title"]')?.textContent).toContain("handbook@unknown");
    expect(f.text("Generating group summary…")).toBe(true);
    expect((f.find("Regenerate summary") as HTMLButtonElement).disabled).toBe(true);

    pauseRead = true;
    f.poll();
    await f.until("a read begun before the write settles", () => !!staleSignal);
    const outdated = saved;
    saved = summary("The newly saved platform summary.");
    write.resolve(Response.json(group("platform", saved)));
    await f.until("the new platform summary", () => f.text(saved.text));
    expect(staleSignal?.aborted).toBe(true);
    staleRead.resolve(Response.json(group("platform", outdated)));
    await Bun.sleep(0);
    expect(f.text(saved.text)).toBe(true);
    expect(f.text(outdated.text)).toBe(false);
    expect(f.requests.filter((path) => path === "/api/groups/platform/summary")).toHaveLength(1);
  } finally { await f.win.happyDOM.close(); }
}, 25000);

test("a live group_unknown response removes a deleted group's saved summary and members", async () => {
  const saved = summary("A saved summary for a group that will be deleted.");
  let deleted = false;
  const f = await fixture(false, (path) => {
    expect(path).toBe("/api/groups/tooling");
    return deleted
      ? Response.json({ code: "group_unknown", error: "The group was deleted." }, { status: 404 })
      : Response.json(group("tooling", saved));
  });
  try {
    await f.openGroup("tooling");
    await f.until("the saved summary and member list", () => f.text(saved.text) && !!f.win.document.querySelector("#group-sources-title"));

    deleted = true;
    f.replaceLiveSources(rows.map((row) => ({ ...row, groups: row.groups.filter((name) => name !== "tooling") })));
    await f.until("the remote deletion error", () => f.text("The group was deleted."));
    expect(f.text(saved.text)).toBe(false);
    expect(f.win.document.querySelector("#group-sources-title")).toBeNull();
    expect(f.find("Search this group")).toBeUndefined();
    expect(f.find("Retry")).toBeDefined();
  } finally { await f.win.happyDOM.close(); }
}, 25000);
