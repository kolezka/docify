import { describe, expect, test } from "bun:test";
import { addGroup, groupPlan, outcomeText, retryable, parseGroupOutcome, renameIn, scopeBody, scopeOptions, suggestGroups } from "../src/web/lib/groups.ts";
import { filterChips, filterLog, isFiltered, levelCounts, logQuery, newSince, NO_FILTER, searchOf, statusList, tokensText, type LogRow } from "../src/web/lib/log-filter.ts";
import { groupSummary, homeGroup, otherGroups, parseView, pickSelectedRow, viewSections } from "../src/web/lib/sidebar-groups.ts";
import { failedIn, rowDetail, rowStatus } from "../src/web/lib/source-row.ts";
import type { SourceInfo } from "../src/web/lib/api.ts";

function source(id: string, groups: string[], patch: Partial<SourceInfo> = {}): SourceInfo {
  return {
    id, groups, title: null, library: id, version: null, kind: "url", locator: "https://example.com", summary: null,
    crawl: null, effectiveCrawl: null, crawlProvider: null, effectiveCrawlProvider: null, ignore: [], graphIgnore: [], includeCode: false,
    localLimits: null, effectiveLocalLimits: null, localLimitsError: null,
    refreshCron: null, state: "ready", graphRetry: null, savedCrawl: null,
    activeGeneration: { id: 1, activatedAt: null, downloadedAt: null, embeddingModel: null, embeddingDims: null, graphStatus: "ok", stats: { passages: 12 } },
    latest: null, ...patch,
  };
}

describe("sidebar sections", () => {
  const list = [
    { id: "apple", groups: ["design", "mobile"], status: "ready" as const },
    { id: "kmp", groups: ["kotlin", "mobile"], status: "preparing" as const },
    { id: "api", groups: ["kotlin"], status: "failed" as const },
    { id: "loose", groups: [], status: "stale" as const },
  ];

  test("by group lists a shared source under each group and keeps the member count", () => {
    expect(viewSections(list, "groups", false).map((s) => [s.key, s.sources.map((x) => x.id), s.total])).toEqual([
      ["design", ["apple"], 1],
      ["kotlin", ["kmp", "api"], 2],
      ["mobile", ["apple", "kmp"], 2],
      ["", ["loose"], 1],
    ]);
  });

  test("show sources once keeps each source under its first group only, with the full count", () => {
    expect(viewSections(list, "groups", true).map((s) => [s.key, s.sources.map((x) => x.id), s.total])).toEqual([
      ["design", ["apple"], 1],
      ["kotlin", ["kmp", "api"], 2],
      ["mobile", [], 2],
      ["", ["loose"], 1],
    ]);
    expect(homeGroup(["mobile", "kotlin"])).toBe("kotlin");
    expect(homeGroup([])).toBeNull();
  });

  test("by status orders preparing, failed, stopped, ready and drops empty sections", () => {
    expect(viewSections(list, "status", false).map((s) => [s.title, s.sources.map((x) => x.id)])).toEqual([
      ["Preparing", ["kmp"]],
      ["Failed", ["api"]],
      ["Last update stopped", ["loose"]],
      ["Ready", ["apple"]],
    ]);
  });

  test("none is one untitled section, and no sources give none", () => {
    expect(viewSections(list, "none", false).map((s) => [s.title, s.sources.length])).toEqual([[null, 4]]);
    expect(viewSections([], "none", false)).toEqual([]);
  });

  test("group summary counts failed, preparing and waiting members", () => {
    expect(groupSummary([{ status: "failed" }, { status: "preparing" }, { status: "waiting" }, { status: "waiting" }, { status: "ready" }])).toEqual({ failed: 1, preparing: 1, waiting: 2 });
  });

  test("twins: the clicked row is the selection, others are twins; with no click the first row", () => {
    expect(pickSelectedRow(["design", "mobile"], "mobile")).toBe("mobile");
    expect(pickSelectedRow(["design", "mobile"], "kotlin")).toBe("design");
    expect(pickSelectedRow(["design", "mobile"], null)).toBe("design");
    expect(pickSelectedRow([], "design")).toBeNull();
    expect(otherGroups(["design", "mobile"], "design")).toEqual(["mobile"]);
  });

  test("a stored view is read back; damaged values fall back to the defaults", () => {
    expect(parseView('{"groupBy":"status","showOnce":true}')).toEqual({ groupBy: "status", showOnce: true });
    expect(parseView('{"groupBy":"weird","showOnce":"yes"}')).toEqual({ groupBy: "groups", showOnce: false });
    expect(parseView("{broken")).toEqual({ groupBy: "groups", showOnce: false });
    expect(parseView(null)).toEqual({ groupBy: "groups", showOnce: false });
  });
});

describe("source rows", () => {
  test("paused beats the API state; a source in the queue waits unless it already prepares", () => {
    const held = { status: "ok" as const, held: true, pages: 199, startedAt: "2026-12-13T10:00:00Z" };
    expect(rowStatus(source("a", [], { state: "stale", savedCrawl: held }))).toBe("paused");
    expect(rowStatus(source("a", [], { state: "failed" }), true)).toBe("waiting");
    expect(rowStatus(source("a", [], { state: "preparing" }), true)).toBe("preparing");
    expect(rowStatus(source("a", [], { state: "failed" }))).toBe("failed");
    expect(rowDetail(source("a", []), "2 in queue, after kotlin-core").text).toBe("Waiting · 2 in queue, after kotlin-core");
  });

  test("the second line shows progress, passages or the failing phase", () => {
    expect(rowDetail(source("a", [], { state: "preparing", latest: { id: 2, status: "staging", phase: "embed", progress: "1240/4063", error: null, startedAt: "", finishedAt: null } }))).toMatchObject({ text: "embed 1240/4063", progress: 1240 / 4063, busy: true });
    expect(rowDetail(source("a", [], { state: "preparing", latest: { id: 2, status: "staging", phase: "collect", progress: null, error: null, startedAt: "", finishedAt: null } }))).toMatchObject({ text: "collect starting", progress: null });
    expect(rowDetail(source("a", [], { state: "preparing", latest: { id: 2, status: "staging", phase: "graph", progress: "chunk 3", error: null, startedAt: "", finishedAt: null } }))).toMatchObject({ text: "graph chunk 3", progress: null });
    expect(rowDetail(source("a", []))).toMatchObject({ text: "12 passages", mono: true });
    expect(rowDetail(source("a", [], { state: "failed", latest: { id: 2, status: "failed", phase: "graph", progress: null, error: "x", startedAt: "", finishedAt: null } }))).toMatchObject({ text: "Failed in graph extraction", tone: "bad" });
    expect(failedIn(null)).toBe("Failed");
  });
});

describe("groups", () => {
  const list = [source("apple", ["design", "mobile"]), source("kmp", ["kotlin", "mobile"], { state: "preparing" }), source("api", ["kotlin"], { state: "failed", activeGeneration: null })];

  test("scope lists all sources, each group with its size, then prepared sources", () => {
    expect(scopeOptions(list).map((o) => [o.value, o.trigger, o.note ?? null])).toEqual([
      ["", "All sources", null],
      ["group:design", "Group design", "1 source"],
      ["group:kotlin", "Group kotlin", "2 sources"],
      ["group:mobile", "Group mobile", "2 sources"],
      ["apple", "apple", null],
      ["kmp", "kmp", null],
    ]);
  });

  test("scope body names a known group or prepared source, and nothing for stale values", () => {
    expect(scopeBody("group:kotlin", list)).toEqual({ groups: ["kotlin"] });
    expect(scopeBody("group:gone", list)).toEqual({});
    expect(scopeBody("apple", list)).toEqual({ sources: ["apple"] });
    expect(scopeBody("api", list)).toEqual({});
    expect(scopeBody("", list)).toEqual({});
  });

  test("update plan skips preparing and waiting members; retry failed takes failed and stopped ones", () => {
    expect(groupPlan(list, "kotlin", false).map((p) => [p.id, p.run, p.text])).toEqual([
      ["kmp", false, "Skipped: already preparing"],
      ["api", true, "Will prepare · failed last time"],
    ]);
    expect(groupPlan(list, "kotlin", true).map((p) => p.id)).toEqual(["api"]);
    expect(groupPlan([...list, source("old", ["kotlin"], { state: "stale" })], "kotlin", true).map((p) => p.id)).toEqual(["api", "old"]);
    expect(groupPlan(list, "kotlin", false, new Set(["api"])).find((p) => p.id === "api")?.text).toBe("Skipped: already waiting");
    expect(groupPlan(list, "mobile", false).find((p) => p.id === "apple")?.also).toEqual(["design"]);
  });

  test("the plan skips a member with a held saved crawl, as the server refuses it with crawl_saved", () => {
    const held = source("docs", ["web"], { savedCrawl: { status: "ok", held: true, pages: 40, startedAt: "2026-12-13T10:00:00Z" } });
    expect(groupPlan([held], "web", false).map((p) => [p.run, p.text])).toEqual([[false, "Skipped: has saved pages, Continue or Start Over on its page"]]);
    const failedHeld = source("docs", ["web"], { state: "failed", savedCrawl: { status: "ok", held: true, pages: 40, startedAt: "2026-12-13T10:00:00Z" } });
    expect(groupPlan([failedHeld], "web", true).map((p) => p.run)).toEqual([false]);
    // Saved pages not held (a failed crawl) do not block a plain prepare.
    const loose = source("docs", ["web"], { state: "failed", savedCrawl: { status: "ok", held: false, pages: 40, startedAt: "2026-12-13T10:00:00Z" } });
    expect(groupPlan([loose], "web", false).map((p) => p.run)).toEqual([true]);
    // An unreadable summary is refused with crawl_unreadable.
    const broken = source("docs", ["web"], { savedCrawl: { status: "unreadable" } });
    expect(groupPlan([broken], "web", false).map((p) => [p.run, p.text])).toEqual([[false, "Skipped: saved pages cannot be read, see its page"]]);
  });

  test("a failed or stopped member with an unreadable saved crawl is skipped, as the server refuses it before looking at its state", () => {
    for (const state of ["failed", "stale"] as const) {
      const broken = source("docs", ["web"], { state, savedCrawl: { status: "unreadable" } });
      for (const failedOnly of [false, true]) {
        expect(groupPlan([broken], "web", failedOnly).map((p) => [p.run, p.text])).toEqual([[false, "Skipped: saved pages cannot be read, see its page"]]);
      }
    }
    // Control: a failed member without a saved crawl still prepares.
    const failed = source("docs", ["web"], { state: "failed", savedCrawl: null });
    expect(groupPlan([failed], "web", true).map((p) => [p.run, p.text])).toEqual([[true, "Will prepare · failed last time"]]);
    // Waiting and preparing still win, as the server skips or refuses those before reading the saved crawl.
    expect(groupPlan([source("docs", ["web"], { state: "failed", savedCrawl: { status: "unreadable" } })], "web", true, new Set(["docs"])).map((p) => p.text)).toEqual(["Skipped: already waiting"]);
    expect(groupPlan([source("docs", ["web"], { state: "preparing", savedCrawl: { status: "unreadable" } })], "web", false).map((p) => p.text)).toEqual(["Skipped: already preparing"]);
  });

  test("Retry failed counts failed and stopped members, the set groupPlan and the server retry", () => {
    const members = [source("a", ["g"], { state: "failed" }), source("b", ["g"], { state: "stale" }), source("c", ["g"]), source("d", ["other"], { state: "failed" })];
    expect(retryable(members, "g").map((s) => s.id)).toEqual(["a", "b"]);
    expect(retryable([source("b", ["g"], { state: "stale" })], "g")).toHaveLength(1);
    expect(groupPlan(members, "g", true).map((p) => p.id)).toEqual(retryable(members, "g").map((s) => s.id));
  });

  test("group outcomes are read from the server's shape; an unknown shape is null, not empty", () => {
    const parsed = parseGroupOutcome({ group: "kotlin", sources: [{ id: "a", outcome: "queued", position: 1 }, { id: "b", outcome: "refused", code: "busy", error: "b already has a running operation" }] });
    expect(parsed).toEqual([
      { id: "a", outcome: "queued", position: 1 },
      { id: "b", outcome: "refused", message: "b already has a running operation" },
    ]);
    expect(parsed!.map(outcomeText)).toEqual(["Queued · runs first", "Refused"]);
    expect(outcomeText({ id: "c", outcome: "queued", position: 3 })).toBe("Queued · 3 in line");
    expect(parseGroupOutcome({ ok: true })).toBeNull();
    expect(parseGroupOutcome({ sources: [{ id: "a", outcome: "done" }] })).toBeNull();
    expect(parseGroupOutcome({ group: "g", sources: [] })).toEqual([]);
  });

  test("chips editor suggests existing groups, offers to create a valid new one and explains an invalid one", () => {
    expect(suggestGroups(["design", "kotlin"], ["design"], "")).toEqual({ add: ["kotlin"], create: null, error: null });
    expect(suggestGroups(["design", "kotlin"], [], "ko")).toEqual({ add: ["kotlin"], create: "ko", error: null });
    expect(suggestGroups(["design"], [], "Bad Name")).toMatchObject({ create: null, error: expect.stringContaining("is not a valid group name") });
    expect(suggestGroups([], Array.from({ length: 20 }, (_, i) => `g${i}`), "x").error).toBe("A source can be in at most 20 groups.");
    expect(addGroup(["b"], " A ")).toEqual(["a", "b"]);
    expect(addGroup(["b"], "b")).toEqual(["b"]);
    expect(addGroup(["b"], "-bad")).toEqual(["b"]);
  });

  test("rename and remove change one source's list without duplicates", () => {
    expect(renameIn(["design", "mobile"], "design", "mobile")).toEqual(["mobile"]);
    expect(renameIn(["design", "mobile"], "design", "ui")).toEqual(["mobile", "ui"]);
    expect(renameIn(["design", "mobile"], "design", null)).toEqual(["mobile"]);
  });
});

describe("log filter", () => {
  const line = (seq: number, patch: Partial<LogRow>): LogRow => ({ seq, ts: "2026-12-13T13:56:31Z", source: "apple", stream: "stdout", level: "info", text: "embed 10/20", kind: null, ...patch });
  // An agent line as the server writes it (src/core/logs.ts appendAgent).
  const agent = (seq: number, text: string, patch: Partial<LogRow> = {}): LogRow =>
    line(seq, { kind: "agent", source: "agent", stream: "system", tool: "docs_search", client: "Claude Code", status: "ok", tokens: 1450, hasResponse: true, truncated: false, text, ...patch });
  const lines = [
    line(1, {}),
    line(2, { level: "warn", source: "kotlin", text: "graph is partial" }),
    line(3, { level: "error", source: "kotlin", text: "exited 143" }),
    agent(4, "docs_search split view: ok, 1450 tokens (Claude Code)"),
  ];

  test("the server query carries source, kind, level and text; warnings ask for warn and error", () => {
    expect(logQuery(NO_FILTER).toString()).toBe("");
    expect(Object.fromEntries(logQuery({ level: "warnings", source: "kotlin", text: " exit ", showAgents: true }))).toEqual({ source: "kotlin", level: "warn,error", q: "exit" });
    expect(Object.fromEntries(logQuery({ ...NO_FILTER, level: "errors", showAgents: false }))).toEqual({ kind: "other", level: "error" });
    expect(Object.fromEntries(logQuery({ ...NO_FILTER, source: "agents", showAgents: false }))).toEqual({ kind: "agent" });
    // A server that takes one level only: no level is sent and the page filters warn and error itself.
    expect(Object.fromEntries(logQuery({ ...NO_FILTER, level: "warnings" }, true))).toEqual({});
  });

  test("the same rules filter live lines on the page: level, source, agents and text over text or source", () => {
    expect(filterLog(lines, NO_FILTER).map((l) => l.seq)).toEqual([1, 2, 3, 4]);
    expect(filterLog(lines, { ...NO_FILTER, level: "warnings" }).map((l) => l.seq)).toEqual([2, 3]);
    expect(filterLog(lines, { ...NO_FILTER, level: "errors" }).map((l) => l.seq)).toEqual([3]);
    expect(filterLog(lines, { ...NO_FILTER, source: "kotlin" }).map((l) => l.seq)).toEqual([2, 3]);
    expect(filterLog(lines, { ...NO_FILTER, source: "agents" }).map((l) => l.seq)).toEqual([4]);
    expect(filterLog(lines, { ...NO_FILTER, showAgents: false }).map((l) => l.seq)).toEqual([1, 2, 3]);
    expect(filterLog(lines, { ...NO_FILTER, text: "KOTLIN" }).map((l) => l.seq)).toEqual([2, 3]);
  });

  test("level counts are taken only while no level is chosen, over the other filters", () => {
    expect(levelCounts(lines, NO_FILTER)).toEqual({ warnings: 2, errors: 1 });
    expect(levelCounts(lines, { ...NO_FILTER, source: "apple" })).toEqual({ warnings: 0, errors: 0 });
    expect(levelCounts(lines, { ...NO_FILTER, level: "errors" })).toBeNull();
  });

  test("chips name each active filter and say how to clear it", () => {
    expect(isFiltered(NO_FILTER)).toBe(false);
    expect(filterChips({ level: "errors", source: "kotlin", text: " exit ", showAgents: false })).toEqual([
      { label: "Level: Errors", clear: { level: "all" } },
      { label: "Source: kotlin", clear: { source: "all" } },
      { label: "Agent requests hidden", clear: { showAgents: true } },
      { label: "Text: “exit”", clear: { text: "" } },
    ]);
    expect(filterChips({ ...NO_FILTER, source: "agents", showAgents: false }).map((c) => c.label)).toEqual(["Agent requests only"]);
  });

  test("new lines while paused count only those after the last seen seq that pass the filter", () => {
    expect(newSince(lines, 1, NO_FILTER)).toBe(3);
    expect(newSince(lines, 1, { ...NO_FILTER, level: "errors" })).toBe(1);
    expect(newSince(lines, null, NO_FILTER)).toBe(0);
  });

  test("Open in Search reads the query and a single scope back from the line", () => {
    expect(searchOf(agent(5, "docs_search split view sidebar: ok, 1450 tokens (Claude Code)"))).toEqual({ query: "split view sidebar", scope: "all" });
    expect(searchOf(agent(5, "docs_search Flow.collect in kotlin-core@unknown: weak_match, 412 tokens (mrakus (Work laptop))"))).toEqual({ query: "Flow.collect", scope: "kotlin-core@unknown" });
    expect(searchOf(agent(5, "docs_search expect actual in group:kotlin: ok, 900 tokens"))).toEqual({ query: "expect actual", scope: "group:kotlin" });
    expect(searchOf(agent(5, "docs_search a in group:kotlin, apple-his@unknown: ok, 900 tokens"))).toEqual({ query: "a", scope: "all" });
    // Several queries, another tool, or a line that is not an agent request: nothing to reopen.
    // " in " inside the query: only a trailing list of ids or groups is a scope.
    expect(searchOf(agent(5, "docs_search how to log in svelte: ok, 900 tokens"))).toEqual({ query: "how to log in svelte", scope: "all" });
    expect(searchOf(agent(5, "docs_search sign in with apple in apple-his@unknown: ok, 900 tokens"))).toEqual({ query: "sign in with apple", scope: "apple-his@unknown" });
    expect(searchOf(agent(5, "docs_search log in svelte in group:web: ok, 900 tokens (Claude Code)"))).toEqual({ query: "log in svelte", scope: "group:web" });
    // A clipped summary has lost the end of the query or its scope: nothing to reopen.
    expect(searchOf(agent(5, `docs_search ${"word ".repeat(60).slice(0, 299)}…: ok, 900 tokens`))).toBeNull();
    expect(searchOf(agent(5, "docs_search a | b: ok,no_match, 900 tokens"))).toBeNull();
    expect(searchOf(agent(5, "docs_read p_80cfc9549017204c5983: ok, 296 tokens", { tool: "docs_read" }))).toBeNull();
    expect(searchOf(line(5, { text: "docs_search x: ok, 1 tokens" }))).toBeNull();
  });

  test("statuses of a multi-query search become one badge each; tokens are a plain count", () => {
    expect(statusList("ok,no_match,ok")).toEqual(["ok", "no_match"]);
    expect(statusList(undefined)).toEqual([]);
    expect(tokensText(1450)).toBe("1,450");
    expect(tokensText(undefined)).toBeNull();
  });
});

import { documentList, foldersOf } from "../src/web/lib/document-tree.ts";

describe("documents tab", () => {
  test("documents with counts are used when the server sends them, plain paths otherwise", () => {
    expect(documentList({ source: "s", generation: 2, paths: ["a.md"], documents: [{ path: "a.md", passages: 4, inGraph: false }] })).toEqual([{ path: "a.md", passages: 4, inGraph: false }]);
    expect(documentList({ source: "s", generation: 2, paths: ["a.md"] })).toEqual([{ path: "a.md", passages: null, inGraph: null }]);
  });

  test("folders group by the last slash, a trailing slash stays in the name, and the filter narrows", () => {
    const docs = documentList({ source: "s", generation: 1, paths: ["guide/a.md", "guide/b.md", "awards/", "index.html"] });
    expect(foldersOf(docs).map((f) => [f.name, f.files.map((x) => x.name)])).toEqual([
      ["(top level)", ["awards/", "index.html"]],
      ["guide", ["a.md", "b.md"]],
    ]);
    expect(foldersOf(docs, "B.MD").map((f) => [f.name, f.files.map((x) => x.name)])).toEqual([["guide", ["b.md"]]]);
  });
});

// The sidebar's prepare item sends resume:true whenever pages are saved (prepareSource), held or not,
// so its label must say Continue; "Retry" on a failed crawl that left pages promised a fresh start.
test("the primary action says Continue whenever a saved crawl will be continued", async () => {
  const { primaryActionLabel } = await import("../src/web/lib/source-row.ts");
  const saved = (held: boolean) => ({ status: "ok" as const, held, pages: 12, startedAt: "2026-12-14T17:09:29.732Z" });
  expect(primaryActionLabel({ kind: "url", state: "failed", savedCrawl: saved(false) })).toBe("Continue");
  expect(primaryActionLabel({ kind: "url", state: "stale", savedCrawl: saved(false) })).toBe("Continue");
  expect(primaryActionLabel({ kind: "url", state: "failed", savedCrawl: saved(true) })).toBe("Continue");
  // Without saved pages, or with unreadable ones, the label is the plain prepare it sends.
  expect(primaryActionLabel({ kind: "url", state: "failed", savedCrawl: null })).toBe("Retry");
  expect(primaryActionLabel({ kind: "url", state: "failed", savedCrawl: { status: "unreadable" } })).toBe("Retry");
  expect(primaryActionLabel({ kind: "url", state: "ready", savedCrawl: null })).toBe("Update");
});

// The server's crawl_saved text is written for the CLI (prepare --resume, prepare --restart). The group
// dialog shows each refusal under the source, so it must name the page's buttons instead.
test("a crawl_saved refusal in the group dialog names the page's actions, not CLI flags", async () => {
  const { parseGroupOutcome } = await import("../src/web/lib/groups.ts");
  const error = "alpha@unknown has 13 saved pages from a crawl started 2026-12-14T17:09:29.732Z; continue it (prepare --resume) or start over (prepare --restart)";
  const [row] = parseGroupOutcome({ group: "batch", sources: [{ id: "alpha@unknown", outcome: "refused", code: "crawl_saved", error }] })!;
  expect(row!.message).not.toContain("--");
  expect(row!.message).toContain("Continue");
  expect(row!.message).toContain("Start Over");
  expect(row!.message).toContain("Discard");
  // Other refusals keep the server's words.
  const [busy] = parseGroupOutcome({ group: "batch", sources: [{ id: "b", outcome: "refused", code: "busy", error: "b already has a running operation" }] })!;
  expect(busy!.message).toBe("b already has a running operation");
});

// The server sets no progress text while a crawl collects, so the sidebar said "collect starting" for the
// whole crawl. The saved crawl summary counts the pages kept so far; the row shows that count.
test("a running crawl's sidebar row counts the pages fetched so far", async () => {
  const { rowDetail } = await import("../src/web/lib/source-row.ts");
  const latest = { id: 2, status: "staging", phase: "collect", progress: null, error: null, startedAt: "", finishedAt: null };
  const row = (savedCrawl: unknown) => ({ state: "preparing", latest, savedCrawl, activeGeneration: null }) as any;
  expect(rowDetail(row({ status: "ok", held: true, pages: 13, startedAt: "2026-12-14T17:24:22.174Z" })).text).toBe("collect · 13 pages");
  expect(rowDetail(row({ status: "ok", held: true, pages: 1, startedAt: "2026-12-14T17:24:22.174Z" })).text).toBe("collect · 1 page");
  // Before the first page is kept there is no summary yet.
  expect(rowDetail(row(null)).text).toBe("collect starting");
});

// The skip reason points at the page's buttons, so it names them as they are labelled there.
test("the group plan names the Continue and Start Over buttons for a paused member", async () => {
  const { groupPlan } = await import("../src/web/lib/groups.ts");
  const paused = { id: "beta@unknown", kind: "url", state: "failed", groups: ["batch"], latest: null, activeGeneration: null, savedCrawl: { status: "ok", held: true, pages: 13, startedAt: "2026-12-14T17:24:22.174Z" } } as any;
  const [row] = groupPlan([paused], "batch", false);
  expect(row!.text).toBe("Skipped: has saved pages, Continue or Start Over on its page");
});
