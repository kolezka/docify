# Crawl Pause and Resume Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A crawl of a URL source can be paused, survives a kill or restart, and is continued on request without fetching again what it already has.

**Architecture:** Every response `crawl()` receives is saved to `<home>/crawls/<source-id>/` by a wrapper around the fetcher. Continue runs `crawl()` again with the same wrapper, which answers from disk first. `crawl()` itself does not change. `Docify.prepare` decides whether to continue, start over or refuse, and owns the saved crawl's lifetime under the source's lease.

**Tech Stack:** Bun, TypeScript, `bun:sqlite`, `node:fs` sync calls, Hono with zod-openapi, Svelte 5.

**Spec:** `docs/superpowers/specs/2026-11-25-crawl-pause-resume-design.md`. Read it first; this plan argues from it.

## Global Constraints

- No schema change, no `PIPELINE_VERSION` bump, no new dependency.
- `crawl()` in `src/core/collect.ts` is not edited. Since this plan was written it fetches concurrently through `CrawlPool` (#85), and the web UI prepares in a child process (`src/web/prepare-worker.ts`, #82). The branch contains both (merge `4dedc82` of `main` at `aa80d23`); line numbers below were refreshed against that tree.
- A fetcher wrapper passes every argument through to the wrapped fetcher and keeps no state that assumes one call at a time.
- Requests of one crawl overlap, so a test picks a request by its URL, never by its call number, and never asserts the order of requests. A `<route>.md` probe that throws does not fail a crawl; a test that needs a failing request throws on the page URL.
- Queries never write. `sources()` may read `crawl.json` and nothing else of a saved crawl.
- Only the holder of the source's lease writes or deletes a saved crawl. `recoverInterrupted()` never touches `crawls/`.
- Paths are built from `config.home`. Entry file names are a SHA-256 of the URL, never the URL's path.
- Nothing but status, `content-type`, `location` and the body is stored. No request headers, no service replies.
- A missing saved crawl, an unreadable summary and a damaged entry are three different results. The last two are errors, never "nothing saved".
- Routes that change anything are non-GET and registered with `add()` (admin).
- Tests use no network and no embedding model on disk (use the fake embed server from `tests/helpers/crawl-site.ts`).
- Web UI wording, exact: "Pause", "Cancel", "Continue", "Continue Without Graph", "Start Over", "Discard Saved Pages".
- No Svelte local named `state`, `derived` or `effect`. No en dash or em dash anywhere. Conventional Commits, one commit per task.
- Every regression test is run red before the code exists. Task 10 repeats that as negative controls.

## Review Focus

Inputs the spec implies and a person will meet. Each has its test in the named task.

1. A source id that would leave `crawls/` as a path (`../x`, `a/b`). Expected: refused, nothing written outside. Task 1.
2. A saved crawl written by a newer build (`version: 2`). Expected: the unreadable-summary error, not "nothing saved" and not a guess. Task 1.
3. A redirect whose entry is on disk while its target's entry is not (the process died between the two writes). Expected: Continue fetches the target and the result is the same. Task 2.
4. The entry cannot be written (disk full, directory replaced by a file). Expected: the prepare fails with that error; it does not go on unrecorded. Task 2.
5. Pause or Cancel sent when nothing runs, or twice. Expected: 409 `not_running`, the saved crawl untouched. Task 7.

## File Structure

| File | Responsibility |
| --- | --- |
| `src/core/crawl-save.ts` (new) | The saved crawl on disk: summary, entries, artifacts, read errors |
| `src/core/crawl-record.ts` (new) | Fetcher wrapper: answer from disk, else fetch and record |
| `src/core/docify.ts` | `prepare` options and rules, lifetime of the saved crawl, public `savedCrawl`, `discardSavedCrawl`, `assertPreparable` |
| `src/core/search.ts` | `SourceInfo.savedCrawl` |
| `src/core/backup.ts` | Import moves `crawls` aside |
| `src/web/api.ts`, `src/web/api-schemas.ts` | Prepare body, pre-check, pause, cancel, discard |
| `src/cli.ts` | `--resume`, `--restart`, `discard`, Ctrl+C message |
| `src/web/views/SourcePage.svelte`, `src/web/lib/api.ts` | Buttons, confirmation, saved-pages line |
| `tests/helpers/crawl-site.ts` (new) | Fake site, fake embed server |

---

### Task 1: Saved crawl store

**Files:**
- Create: `src/core/crawl-save.ts`
- Test: `tests/crawl-save.test.ts`

**Interfaces:**
- Produces:

```ts
export const CRAWL_DIR = "crawls";
export interface SavedCrawlIdentity { startUrl: string; provider: string; render: string }
export interface SavedCrawlSummary extends SavedCrawlIdentity { version: 1; startedAt: string; held: boolean; pages: number }
export interface SavedEntry { url: string; status: number; contentType: string | null; location: string | null; body: Uint8Array }
export type ArtifactKind = "screenshot" | "pdf";
export class SavedCrawlReadError extends Error { constructor(readonly code: "crawl_unreadable" | "crawl_damaged", message: string) }
export function crawlDir(home: string, sourceId: string): string;            // throws when the result is not a direct child of <home>/crawls
export function readSummary(home: string, sourceId: string): SavedCrawlSummary | null;   // null only when crawl.json does not exist
export function writeSummary(home: string, sourceId: string, summary: SavedCrawlSummary): void;
export function readEntry(home: string, sourceId: string, url: string): SavedEntry | null;  // null only when the entry file does not exist
export function writeEntry(home: string, sourceId: string, entry: SavedEntry): void;
export function dropEntry(home: string, sourceId: string, url: string): void;
export function readArtifact(home: string, sourceId: string, kind: ArtifactKind): Uint8Array | null;
export function writeArtifact(home: string, sourceId: string, kind: ArtifactKind, bytes: Uint8Array): void;
export function removeSavedCrawl(home: string, sourceId: string): void;       // rmSync recursive, force
```

- On disk: `crawl.json` (the summary), `entries/<sha256(url)>.gz`, `artifact-<kind>.gz`. An entry or artifact file is gzip of one JSON header line, `\n`, then the body. Header: `{ v: 1, url, status, contentType, location, sha256, bytes }` (artifact: `{ v: 1, kind, sha256, bytes }`).
- Every write goes to a temporary name in the same directory, then `renameSync`. Directories are created with mode `0o700`.
- `readSummary` throws `crawl_unreadable` for invalid JSON, a wrong field type or `version !== 1`. `readEntry` and `readArtifact` throw `crawl_damaged` for a failed gunzip, a bad header, a header `url` that differs from the asked one, or a body whose SHA-256 or length differs.

- [ ] **Step 1: Write the failing tests**

```ts
const summary = { version: 1 as const, startUrl: "http://docs.test/docs/", provider: "builtin", render: "{}", startedAt: "2026-11-25T03:00:00.000Z", held: true, pages: 3 };
const entry = { url: "http://docs.test/docs/a?x=1", status: 200, contentType: "text/html", location: null, body: new TextEncoder().encode("<p>a</p>") };

test("summary and entry round trip", () => {
  writeSummary(home, "lib@1", summary); writeEntry(home, "lib@1", entry);
  expect(readSummary(home, "lib@1")).toEqual(summary);
  expect(readEntry(home, "lib@1", entry.url)).toEqual(entry);
  expect(readEntry(home, "lib@1", "http://docs.test/docs/a")).toBeNull();          // the key is the whole URL
  expect(readdirSync(join(home, "crawls", "lib@1", "entries")).every((n) => /^[0-9a-f]{64}\.gz$/.test(n))).toBe(true);
});
test("missing, unreadable and damaged are three results", () => {
  expect(readSummary(home, "lib@1")).toBeNull();
  writeSummary(home, "lib@1", summary); writeEntry(home, "lib@1", entry);
  writeFileSync(join(home, "crawls", "lib@1", "crawl.json"), "{ not json");
  expect(() => readSummary(home, "lib@1")).toThrow(expect.objectContaining({ code: "crawl_unreadable" }));
  const file = join(home, "crawls", "lib@1", "entries", readdirSync(join(home, "crawls", "lib@1", "entries"))[0]!);
  writeFileSync(file, readFileSync(file).subarray(0, 20));
  expect(() => readEntry(home, "lib@1", entry.url)).toThrow(expect.objectContaining({ code: "crawl_damaged" }));
});
test("an entry with a flipped body byte is damaged", () => { /* rewrite the gzip with one body byte changed, same header */ });
test("a summary from a newer build is unreadable", () => {
  mkdirSync(join(home, "crawls", "lib@1"), { recursive: true });
  writeFileSync(join(home, "crawls", "lib@1", "crawl.json"), JSON.stringify({ ...summary, version: 2 }));
  expect(() => readSummary(home, "lib@1")).toThrow(expect.objectContaining({ code: "crawl_unreadable" }));
});
test("a source id cannot leave the crawls directory", () => {
  for (const id of ["../x", "a/b", "..", ""]) expect(() => crawlDir(home, id)).toThrow();
  expect(existsSync(join(home, "x"))).toBe(false);
});
test("a write leaves no temporary file and replaces whole", () => { /* write twice; directory holds exactly one file per entry; second content wins */ });
test("artifacts round trip and removeSavedCrawl leaves nothing", () => { /* writeArtifact + readArtifact; removeSavedCrawl; existsSync(crawlDir) false */ });
```

- [ ] **Step 2: Run** `bun test tests/crawl-save.test.ts`. Expected: FAIL, cannot resolve `../src/core/crawl-save.ts`.
- [ ] **Step 3: Implement `src/core/crawl-save.ts`** with the signatures above (`Bun.gzipSync` / `Bun.gunzipSync`, `Bun.CryptoHasher("sha256")`).
- [ ] **Step 4: Run** `bun test tests/crawl-save.test.ts` and `bun run typecheck`. Expected: PASS, exit 0.
- [ ] **Step 5: Commit** `feat: store a saved crawl on disk`

---

### Task 2: Recording fetcher

**Files:**
- Create: `src/core/crawl-record.ts`, `tests/helpers/crawl-site.ts`
- Test: `tests/crawl-record.test.ts`

**Interfaces:**
- Consumes: Task 1; `Fetcher`, `crawl`, `DEFAULT_LIMITS` from `src/core/collect.ts`.
- Produces:

```ts
export function recordingFetcher(home: string, sourceId: string, inner: Fetcher, maxBytesPerPage: number): Fetcher;
```

- Behaviour, in order: (1) `readEntry`; a hit is returned as a new `Response` with that status, `content-type`, `location`, `content-length` and body, and `inner` is not called. (2) Otherwise `inner(...args)` with every argument it was given. (3) Status 200 to 399, 404 or 410: read the body up to `maxBytesPerPage`. Within the cap: `writeEntry`, return a new `Response` built from the same fields. Over the cap (declared `content-length` or bytes read): write nothing, cancel the body, return `new Response(null, { status, headers: { "content-type": ..., "content-length": String(maxBytesPerPage + 1) } })` so `crawl()` skips the page as too large. (4) Any other status: return the response untouched, write nothing. (5) A throw from `inner`, from the body read or from `writeEntry` propagates.
- A `Response` with status 204, 205, 304 or any 3xx is built with a `null` body.
- `tests/helpers/crawl-site.ts` produces:

```ts
export const SITE = "http://docs.test/docs/";
export type Page = string | { status: number; location?: string; body?: string; type?: string };
export function chain(n: number): Record<string, Page>;       // "" links to p1..pn, each page is small distinct HTML
export function fakeSite(pages: Record<string, Page>): {
  fetcher: Fetcher; calls: string[]; answered: string[];
  before(hook: (url: string, n: number) => void | Promise<void>): void;   // n = calls made before this one; crawl requests overlap, so tests choose by url
};
export function embedServer(): { config: Record<string, unknown>; stop(): void };  // Bun.serve answering /api/embed with 4-dim vectors; config = ollama settings for newDocify
```

`fakeSite` keys are paths under `SITE`; an unknown path answers 404; the fetcher throws `init.signal.reason` when the signal is aborted; a URL is pushed to `answered` only when a response was returned.

- [ ] **Step 1: Write the failing tests**

```ts
const cap = DEFAULT_LIMITS.maxBytesPerPage;
test("a crawl through the wrapper equals a plain crawl, and a second run asks nothing", async () => {
  const plain = await crawl(SITE, DEFAULT_LIMITS, fakeSite(chain(5)).fetcher);
  const a = fakeSite(chain(5));
  const first = await crawl(SITE, DEFAULT_LIMITS, recordingFetcher(home, "lib@1", a.fetcher, cap));
  const b = fakeSite(chain(5));
  const second = await crawl(SITE, DEFAULT_LIMITS, recordingFetcher(home, "lib@1", b.fetcher, cap));
  expect(first).toEqual(plain); expect(second).toEqual(plain); expect(b.calls).toEqual([]);
});
test("404 and 410 are recorded, 500 and 429 are asked again", async () => {
  const f = recordingFetcher(home, "lib@1", fakeSite({ gone: { status: 410 }, bad: { status: 500 }, slow: { status: 429 } }).fetcher, cap);
  for (const p of ["missing", "gone", "bad", "slow"]) await f(SITE + p, {});
  const again = fakeSite({}); const g = recordingFetcher(home, "lib@1", again.fetcher, cap);
  for (const p of ["missing", "gone", "bad", "slow"]) await g(SITE + p, {});
  expect(again.calls).toEqual([SITE + "bad", SITE + "slow"]);
});
test("a thrown request is not recorded", async () => { /* inner throws once; second wrapper calls inner for that URL */ });
test("a body over the cap is not stored and crawl skips the page", async () => {
  const site = fakeSite({ "": `<a href="big">b</a><a href="p1">1</a>`, big: "x".repeat(2000), p1: "<p>one</p>" });
  const docs = await crawl(SITE, { ...DEFAULT_LIMITS, maxBytesPerPage: 1000 }, recordingFetcher(home, "lib@1", site.fetcher, 1000));
  expect(docs.map((d) => d.path).sort()).toEqual(["index.html", "p1"]);
  expect(readEntry(home, "lib@1", SITE + "big")).toBeNull();
});
test("every argument reaches the wrapped fetcher and calls may overlap", async () => {
  const seen: unknown[][] = [];
  const inner = (async (...args: unknown[]) => { seen.push(args); await Bun.sleep(5); return new Response("<p>x</p>", { headers: { "content-type": "text/html" } }); }) as unknown as Fetcher;
  const f = recordingFetcher(home, "lib@1", inner, cap) as unknown as (...args: unknown[]) => Promise<Response>;
  const chainA = {}, chainB = {};
  const [ra, rb] = await Promise.all([f(SITE + "a", {}, chainA), f(SITE + "b", {}, chainB)]);
  expect(seen.find((s) => s[0] === SITE + "a")![2]).toBe(chainA);
  expect(seen.find((s) => s[0] === SITE + "b")![2]).toBe(chainB);
  expect(await ra.text()).toBe("<p>x</p>"); expect(await rb.text()).toBe("<p>x</p>");
});
test("a redirect on disk without its target fetches the target", async () => {
  const pages = { "": { status: 302, location: SITE + "home" }, home: `<p>home</p>` };   // start URL redirects
  await crawl(SITE, DEFAULT_LIMITS, recordingFetcher(home, "lib@1", fakeSite(pages).fetcher, cap));
  dropEntry(home, "lib@1", SITE + "home");
  const again = fakeSite(pages);
  const docs = await crawl(SITE, DEFAULT_LIMITS, recordingFetcher(home, "lib@1", again.fetcher, cap));
  expect(again.calls).toEqual([SITE + "home"]); expect(docs.length).toBe(1);
});
test("a failed write fails the request", async () => {
  mkdirSync(join(home, "crawls", "lib@1"), { recursive: true });
  writeFileSync(join(home, "crawls", "lib@1", "entries"), "a file where the directory belongs");
  await expect(recordingFetcher(home, "lib@1", fakeSite(chain(1)).fetcher, cap)(SITE, {})).rejects.toThrow();
});
test("a damaged entry is an error, not a fetch", async () => { /* corrupt the entry of SITE; wrapper rejects with code crawl_damaged; inner not called */ });
```

- [ ] **Step 2: Run** `bun test tests/crawl-record.test.ts`. Expected: FAIL, cannot resolve `crawl-record.ts`.
- [ ] **Step 3: Implement** `tests/helpers/crawl-site.ts` and `recordingFetcher`. Before writing, list every property of the response that `crawl()` reads (`/usr/bin/grep -n "res\.\|probe\." src/core/collect.ts`) and make sure the rebuilt `Response` carries each one.
- [ ] **Step 4: Run** `bun test tests/crawl-record.test.ts tests/crawl.test.ts` and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: record crawl responses and replay them`

---

### Task 3: Prepare records, continues and starts over

**Files:**
- Modify: `src/core/docify.ts` (`PrepareOptions` :154, `prepare` :627, `prepareLocked` :642, `failGeneration` :872, `afterActivation` :902, `collectUrl` :1016, `removeSource` :503)
- Test: `tests/crawl-resume.test.ts`

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces:

```ts
export interface PrepareOptions { /* existing */ resume?: boolean; restart?: boolean }
export interface SavedCrawlInfo { held: boolean; pages: number; startedAt: string }
class Docify {
  savedCrawl(sourceId: string): SavedCrawlInfo | null;      // read only; DocifyError("crawl_unreadable") for a bad summary
  discardSavedCrawl(sourceId: string): boolean;             // takes the source's lease (busy when it is taken), deletes, releases; true when something was deleted
  assertPreparable(sourceId: string, opts: Pick<PrepareOptions, "resume" | "restart" | "graphOnly">): void;  // read only; throws what prepare would refuse with
}
```

- Rules of `assertPreparable`, which `prepare` repeats under the lease before it inserts a generation or logs "Preparation started":
  - `resume` with `restart` or `graphOnly`: `invalid_input`. `resume` or `restart` on a source that is not `url`: `invalid_input`.
  - `resume`, no saved crawl: `not_resumable`, message `"<id> has no saved crawl; run a full prepare"`.
  - `resume`, identity differs (`startUrl`, `provider`, `render`): `not_resumable`, message names what changed and ends `"start over"`.
  - no flag, saved crawl held: `crawl_saved`, message `"<id> has <pages> saved pages from a crawl started <startedAt>; continue it (prepare --resume) or start over (prepare --restart)"`.
  - a `SavedCrawlReadError` becomes `DocifyError(err.code, err.message)`.
- What `prepare` then does for a URL source: `restart`, or no flag over a saved crawl that is not held: `removeSavedCrawl` first. `resume`: rewrite the summary with `held: true`, and use `summary.startedAt` as the generation's `downloadedAt`. In `collectUrl` every fetcher handed to `crawl()` (also `pdfFetcher`) is wrapped in `recordingFetcher(home, id, f, limits.maxBytesPerPage)`, and `onAcceptedPage` (chained with the existing Crawl4AI one) writes the summary: created at the first accepted page with `held: true`, `startedAt` = this prepare's `downloadedAt`, then `pages = Math.max(previous, acceptedThisRun)`.
- Identity for this task: `{ startUrl: source.locator, provider, render: "{}" }`. Task 4 fills `render`.
- Lifetime, all before the lease is released:
  - `failGeneration` with a kept graph index (`resume` argument set): `removeSavedCrawl`.
  - `failGeneration` otherwise: no summary on disk: `removeSavedCrawl` (stray entries). Aborted (`opts.signal?.aborted` or code `cancelled`): leave it. Any other error: rewrite the summary with `held: false`.
  - Activation and the `unchanged` shortcut: `removeSavedCrawl`.
  - `removeSource`: `removeSavedCrawl`.
- `crawl()` swallows any error of the `<route>.md` probe (`src/core/collect.ts:174-186`). A `SavedCrawlReadError` or a failed entry write that happens there must still fail the prepare: `collectUrl` remembers the first such error from its wrappers and throws it after `crawl()` returns or throws.
- `recoverInterrupted` is not edited.

- [ ] **Step 1: Write the failing tests** in `tests/crawl-resume.test.ts`. Shared helpers in the file: `store()` returns `{ d, id, home }` for a `url` source at `SITE` with `crawlProvider: "builtin"` on `newDocify(home, embed.config)`; `docs(d, gen)` returns `d.db.query("SELECT path, raw_sha256 FROM documents WHERE generation_id = ? ORDER BY path").all(gen)`; `pausedAt(path, pages)` prepares with a fetcher that aborts the controller when the page `SITE + path` is asked for (so that page is never answered) and returns `{ d, id, home, first }`.

```ts
test("continue fetches only what is missing and gives the same documents", async () => {
  const whole = store(); const w = await whole.d.prepare(whole.id, { graph: false, fetcher: fakeSite(chain(8)).fetcher });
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
test("the first attempt rejects as cancelled and the paused prepare activates nothing", async () => { /* rejects.toMatchObject({ code: "cancelled" }); sources row active_generation is null */ });
test("a pause during embed keeps the saved crawl and continue asks the site nothing", async () => {
  /* abort in onPhase when phase === "embed"; then resume with a fresh fakeSite; expect(second.calls).toEqual([]) and status activated */
});
test("a 500 page is asked again and lands in the result", async () => {
  /* pages: chain(4) with p2 = { status: 500 }; pause when p4 is asked for; resume with p2 healthy; docs contain "p2"; second.calls includes SITE + "p2" */
});
test("a thrown request fails the prepare, leaves the crawl not held, and continue fetches from that page", async () => {
  /* before(): throw new Error("socket hang up") when SITE + "p2" is asked for; rejects.toThrow("socket hang up");
     expect(d.savedCrawl(id)).toMatchObject({ held: false }); resume: second.calls contains SITE + "p2" and no URL of first.answered; status activated */
});
test("a held saved crawl refuses a plain prepare; restart starts from zero", async () => {
  const { d, id } = await pausedAt("p4", chain(8));
  await expect(d.prepare(id, { graph: false, fetcher: fakeSite(chain(8)).fetcher })).rejects.toMatchObject({ code: "crawl_saved" });
  expect(() => d.assertPreparable(id, {})).toThrow(expect.objectContaining({ code: "crawl_saved", message: expect.stringContaining("--resume") }));
  expect(d.savedCrawl(id)).not.toBeNull();                                  // the refusal deleted nothing
  expect(d.generations(id)).toHaveLength(1);                                // and created no generation
  const again = fakeSite(chain(8));
  const r = await d.prepare(id, { graph: false, restart: true, fetcher: again.fetcher });
  expect(again.calls).toContain(SITE); expect(r.status).toBe("activated");
});
test("a saved crawl that is not held lets a plain prepare start from zero", async () => { /* after the thrown-request failure: plain prepare activates, again.calls contains SITE */ });
test("an attempt that kept no document leaves no saved crawl", async () => {
  /* (a) start URL answers 404: rejects "HTTP 404"; (b) source with ignore: ["^index\\.html$"]: rejects "ignore pattern";
     both: d.savedCrawl(id) is null and existsSync(join(home, "crawls", id)) is false */
});
test("resume without a saved crawl, and wrong flag pairs, are refused", async () => {
  /* not_resumable; { resume: true, restart: true } and { resume: true, graphOnly: true } are invalid_input; resume on a local source is invalid_input */
});
test("a changed start page limit or ignore pattern continues under the new rule", async () => {
  /* two cases. (a) pause; d.updateSourceIgnore(id, { ignore: ["^p7$"] }); resume activates; docs lack p7.
     (b) pause; d.updateSourceCrawler(id, undefined, undefined, { maxPages: 5 }); resume activates; docs have 5 rows */
});
test("an unreadable summary and a damaged entry are different errors at continue", async () => {
  /* valid paused fixture, copy it twice. (1) overwrite crawl.json with "{": savedCrawl throws crawl_unreadable, prepare resume rejects crawl_unreadable.
     (2) for each entry file in turn, on a fresh copy, truncate it: savedCrawl is fine, prepare resume rejects crawl_damaged (also when the entry belongs to a .md probe).
     (3) control: the untouched copy resumes and activates. */
});
test("discard, remove, the unchanged shortcut and a kept graph index leave no saved crawl", async () => {
  /* discardSavedCrawl returns true then false; removeSource; resume of a crawl equal to the active generation returns "unchanged";
     graph: true with a graphRunner that throws keeps stats.resume and removes the saved crawl. Each: existsSync(join(home, "crawls", id)) false */
});
test("discard is refused while the source is being prepared", async () => { /* call discardSavedCrawl from the fetcher hook: throws busy */ });
```

Comment bodies state the fixture and the assertions; `Docify` methods used: `generations(id)`, `updateSourceIgnore(id, { ignore })`, `updateSourceCrawler(id, provider, crawl4ai, crawl)`, `removeSource(id)`, `logs.read()`.

- [ ] **Step 2: Run** `bun test tests/crawl-resume.test.ts`. Expected: FAIL at the first `savedCrawl` call (`d.savedCrawl is not a function`).
- [ ] **Step 3: Implement** the Interfaces block in `src/core/docify.ts`. Keep the decision in one private method that both `assertPreparable` and `prepare` call.
- [ ] **Step 4: Run** `bun test tests/crawl-resume.test.ts tests/per-source-crawler.test.ts tests/generations.test.ts tests/graph-only.test.ts tests/crawl.test.ts` and `bun run typecheck`. Expected: PASS. `tests/per-source-crawler.test.ts` must pass without an edit.
- [ ] **Step 5: Commit** `feat: pause and continue a crawl in prepare`

---

### Task 4: Rendering crawlers

**Files:**
- Modify: `src/core/docify.ts` (`collectUrl`, identity)
- Test: `tests/crawl4ai-artifact-integration.test.ts`, `tests/crawl-resume-providers.test.ts` (new)

**Interfaces:**
- Consumes: Task 3; `writeArtifact`, `readArtifact`, `dropEntry` from Task 1.
- Produces: identity `render` = `JSON.stringify` of `{ waitUntil, waitFor, delayBeforeReturnHtml, scanFullPage }` from the source's `crawl4ai` options with undefined keys left out and keys in that order when the provider is `crawl4ai`; `"{}"` otherwise. `stream`, `captureScreenshot` and `capturePdf` are not part of it.
- Crawl4AI artifacts: `onArtifacts` also calls `writeArtifact` for each one. On continue, each requested kind is first read with `readArtifact` and pushed to `artifacts`; when a requested kind is missing, `dropEntry(home, id, locator)` so the start page is rendered again with capture.

- [ ] **Step 1: Write the failing tests.** Both files use a local fake service (`Bun.serve`) as the existing provider tests do, with a `calls` list of rendered URLs and a switch that makes the service answer 500 for one URL.

```ts
// tests/crawl4ai-artifact-integration.test.ts
test("a screenshot captured before a pause is in the continued generation", async () => {
  /* source with captureScreenshot, crawl { maxDepth: 1 }, site of start page + 2 links; the service answers 500 for the second link
     (Crawl4aiError fails the prepare). Then the service is healthy: prepare(id, { graph: false, resume: true }).
     expect(calls.filter((u) => u === startUrl)).toHaveLength(1);                     // the start page was rendered once in total
     expect(readFileSync(join(home, "snapshots", id, String(r.generationId), "artifacts", "screenshot.png"))).toEqual(PNG_BYTES);
     expect(r.stats.artifacts).toEqual(["screenshot"]); */
});
test("an artifact asked for only after the pause renders the start page again", async () => {
  /* first attempt without capture, fails as above; updateSourceCrawler(id, undefined, { captureScreenshot: true }); resume;
     calls for startUrl has length 2; the screenshot file exists */
});
// tests/crawl-resume-providers.test.ts
test("browserless: continue renders only the pages that are missing", async () => { /* same shape against a fake Browserless function endpoint */ });
test("a changed provider or wait setting refuses continue", async () => {
  /* paused crawl4ai crawl; (a) updateSourceCrawler(id, "builtin"): assertPreparable(id, { resume: true }) throws not_resumable mentioning "provider";
     (b) updateSourceCrawler(id, "crawl4ai", { waitFor: "css:.ready" }): throws not_resumable; (c) { captureScreenshot: true } alone: does not throw */
});
```

- [ ] **Step 2: Run** both files. Expected: the new tests FAIL (start page rendered twice, or `not_resumable` not thrown); the existing tests in the artifact file still pass.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test tests/crawl4ai-artifact-integration.test.ts tests/crawl-resume-providers.test.ts tests/crawl4ai.test.ts tests/browserless.test.ts tests/crawl-resume.test.ts` and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: continue crawls of rendering crawlers`

---

### Task 5: Readers, a killed process, the schedule

**Files:**
- Modify: `src/core/search.ts` (`SourceInfo` :1334, `sources()` :1372), `tests/helpers/prepare-child.ts`
- Test: `tests/process.test.ts`, `tests/read-only.test.ts`, `tests/refresh.test.ts`, `tests/crawl-resume.test.ts`

**Interfaces:**
- Consumes: `Docify.savedCrawl` (Task 3).
- Produces: `SourceInfo.savedCrawl: null | { status: "ok"; held: boolean; pages: number; startedAt: string } | { status: "unreadable" }`, set in `sources()`. `state` and `renderSources()` do not change. `refreshDueSources` needs no edit: the refused prepare is already logged as a warning.
- `tests/helpers/prepare-child.ts` gains mode `crawl`: argv `<home> <source-id> crawl <embed-url>`; it prepares with `fakeSite(chain(8))` and, when the page `p4` is asked for, prints `HANGING` and never returns.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/process.test.ts
test("a crawl killed in collect is continued from another process", async () => {
  /* spawn the child in mode crawl; wait for HANGING; child.kill("SIGKILL"); await child.exited.
     const d = newDocify(home, embed.config);
     expect(sources(d).find((s) => s.id === id)!.savedCrawl).toMatchObject({ status: "ok", held: true });
     expect(d.recoverInterrupted()).toBe(1);
     expect(d.savedCrawl(id)).toMatchObject({ held: true });                       // recovery left it alone
     await expect(d.prepare(id, { graph: false, fetcher: fakeSite(chain(8)).fetcher })).rejects.toMatchObject({ code: "crawl_saved" });
     const second = fakeSite(chain(8)); const r = await d.prepare(id, { graph: false, resume: true, fetcher: second.fetcher });
     expect(second.calls).not.toContain(SITE); expect(second.calls.length).toBeGreaterThan(0);
     expect(docs(d, r.generationId)).toEqual(uninterrupted);                        // same paths and hashes as a whole crawl in another store */
}, 60_000);
// tests/read-only.test.ts
test("listing sources with a saved crawl writes nothing", async () => {
  /* paused fixture; before = storeState(d) plus a recursive listing of <home>/crawls with size and mtimeMs;
     sources(d), the MCP docs_sources tool; after equals before */
});
// tests/crawl-resume.test.ts
test("the source list tells missing, saved and unreadable apart", async () => {
  /* null before any crawl; { status: "ok", held: true, pages, startedAt } when paused; { status: "unreadable" } after crawl.json is overwritten with "{";
     and sources(d) still returns every source in that last case */
});
// tests/refresh.test.ts
test("a scheduled refresh leaves a held saved crawl alone and says so", async () => {
  /* paused fixture (held), cron set to "15 3 * * *"; refreshDueSources(d, dueTime) with the real prepare: it is refused before any request; wait for the log entry.
     expect(d.savedCrawl(id)).toMatchObject({ held: true });
     the log of the source has a "warn" entry starting "Scheduled refresh:" that contains "saved pages" */
});
test("a scheduled refresh starts over a saved crawl that is not held", async () => {
  /* failed (not held) fixture; const real = d.prepare.bind(d); spyOn(d, "prepare").mockImplementation((sid, o = {}) => real(sid, { ...o, graph: false, fetcher: site.fetcher }));
     refreshDueSources(d, dueTime); wait until the source is ready; site.calls contains SITE; savedCrawl is null */
});
```

- [ ] **Step 2: Run** the four files. Expected: FAIL on `savedCrawl` being undefined in `SourceInfo`, and on the unknown child mode.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test tests/process.test.ts tests/read-only.test.ts tests/refresh.test.ts tests/crawl-resume.test.ts tests/mcp-http.test.ts` and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: report a saved crawl in the source list`

---

### Task 6: Backup

**Files:**
- Modify: `src/core/backup.ts` (:287-323)
- Test: `tests/backup.test.ts`

**Interfaces:**
- Consumes: `CRAWL_DIR` (Task 1).
- Produces: import adds `CRAWL_DIR` to the names moved aside with the old store. Nothing is placed back. Export is not edited.

- [ ] **Step 1: Write the failing tests**

```ts
test("an export does not contain a saved crawl", async () => { /* paused fixture next to an active source; no archive path starts with "crawls/" */ });
test("an import moves the saved crawl aside with the old store", async () => {
  /* store A with a paused crawl; import a backup of store B with force;
     expect(existsSync(join(home, "crawls"))).toBe(false);
     expect(existsSync(join(asideDir, "crawls", id, "crawl.json"))).toBe(true);   // asideDir = the <home>.before-import-<time> directory
     expect(d.savedCrawl(id)).toBeNull(); */
});
```

- [ ] **Step 2: Run** `bun test tests/backup.test.ts`. Expected: the import test FAILS (`crawls` still under home); the export test passes already and stays as a guard.
- [ ] **Step 3: Implement.** Check the rollback branch of `replaceStoreFiles` puts `crawls` back when the swap fails.
- [ ] **Step 4: Run** `bun test tests/backup.test.ts tests/backup-web.test.ts` and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `fix: move a saved crawl aside on import`

---

### Task 7: HTTP API

**Files:**
- Modify: `src/web/api.ts` (:24 `STATUS_BY_CODE`, :99-110 `startPrepare`, :583-609 prepare and cancel routes), `src/web/prepare-worker.ts` (`Options`), `src/web/api-schemas.ts` (source schema next to `graphRetry`, `PrepareBody`), `tests/helpers/crawl-site.ts` (`liveSite`)
- Test: `tests/web-api.test.ts`

**Interfaces:**
- Consumes: `assertPreparable`, `discardSavedCrawl`, `savedCrawl`, `PrepareOptions.resume|restart`.
- The web prepare runs in a child process (`launchPrepare` in `src/web/prepare-worker.ts`): the parent holds the abort controller in `running` and the settled promise in `workers`; the child holds the source's lease and writes the saved crawl. The parent never writes a saved crawl while the child lives.
- Produces:
  - `STATUS_BY_CODE` gains `crawl_saved: 409, not_resumable: 409, not_pausable: 409, crawl_unreadable: 500, crawl_damaged: 500`.
  - `Options` in `src/web/prepare-worker.ts` and the options of `startPrepare` gain `resume?: boolean; restart?: boolean`; the child passes them to `prepare` as it passes the others.
  - `startPrepare(id, options)` calls `docify.assertPreparable(id, options)` after its `busy` check and before `launchPrepare`. Both callers pass through it: the prepare route (so the refusal is in the response, not after the 202) and the scheduled refresh in `src/web/server.ts:435` (so a held saved crawl is skipped and `refreshDueSources` logs the warning).
  - `PrepareBody` gains `resume` and `restart` (boolean, default false), passed to `startPrepare`.
  - `POST /api/sources/{id}/pause` (admin): 409 `not_running` when `workers` has no entry for the id (a running summary is not a prepare); 409 `not_pausable` when the source is not `url` or its latest generation's phase is not `collect`, `normalize` or `embed`; else aborts and answers `{ paused: true }`.
  - `POST /api/sources/{id}/cancel`: as today, and when the id has a worker it joins a set of ids to discard. `startPrepare`'s `done.finally` reads that set after the child has settled (it has released the lease by then) and calls `docify.discardSavedCrawl(id)` before the id leaves `running`; a failed discard is logged with `docify.logs.append(id, ..., "system", "warn")`, never thrown. `stopWorkers()` aborts without discarding: stopping the server is a pause.
  - `DELETE /api/sources/{id}/crawl` (admin): `busyGuard`, then `{ discarded: docify.discardSavedCrawl(id) }`.
  - The source schema gains `savedCrawl` matching `SourceInfo.savedCrawl`; members receive it unchanged (it holds no path and no error text).
  - `tests/helpers/crawl-site.ts` gains `liveSite(pages: Record<string, Page>): { url: string; requests: string[]; hold(path: string): () => void; stop(): void }`: a `Bun.serve` site on 127.0.0.1 serving the same page records under `/docs/`, also answering `POST /api/embed` as `embedServer()` does. `hold(path)` makes requests for that page wait until the returned function is called.

- [ ] **Step 1: Write the failing tests.** The child process fetches for real, so a spy on the parent's `prepare` reaches nothing. Each test uses `liveSite(chain(8))`, a store created with `newDocify(home, { embeddingProvider: "ollama", embeddingUrl: site.url, embeddingModel: "test", embeddingDims: 4, embeddingQueryPrefix: "" })` (the child receives this config), a source whose locator is `site.url + "/docs/"`, and bodies with `graph: false`. A test waits for a state with a bounded poll on `GET /api/sources`, as `tests/web.test.ts:116-167` does.

```ts
test("a plain prepare over a held saved crawl answers 409 in the response", async () => {
  const r = await call(`/api/sources/${encodeURIComponent(id)}/prepare`, "POST", {});
  expect(r.status).toBe(409); expect(r.data.code).toBe("crawl_saved");
  expect((await call("/api/sources")).data.find((s) => s.id === id).savedCrawl).toMatchObject({ status: "ok", held: true });
});
test("resume without a saved crawl answers 409 not_resumable; resume with one answers 202", async () => { /* both bodies { resume: true } */ });
test("restart answers 202 and discards first", async () => { /* body { restart: true } */ });
test("pause keeps the saved crawl, cancel discards it once the prepare settled", async () => {
  /* site.hold("p4"); POST prepare; wait until site.requests contains the p4 URL; POST pause: 200 { paused: true }; wait until not preparing; savedCrawl held with pages >= 1.
     site.hold("p6"); POST prepare { resume: true }; wait for the p6 request; POST cancel: 200; wait until not preparing; savedCrawl null and no <home>/crawls/<id> */
});
test("stopping the server while a crawl runs keeps the saved crawl held", async () => {
  /* site.hold("p4"); POST prepare; wait for the p4 request; await server.stop(true); a new newDocify(home) reads savedCrawl(id) as held */
});
test("a scheduled refresh skips a held saved crawl and says so in the log", async () => {
  /* paused as above; refreshDueSources(d, <due minute>, async sid => api.startPrepare(sid)) through the server's own tick or the exported app;
     no child starts (site.requests unchanged), the source's log holds a warn line starting "Scheduled refresh:" that names --resume */
});
test("pause and cancel with nothing running answer 409 not_running and keep the saved crawl", async () => { /* twice each */ });
test("pause in the graph phase answers 409 not_pausable", async () => {
  /* site.hold("p4"); POST prepare; wait for the p4 request; d.db: set the staging generation's phase to 'graph'; POST pause: 409 not_pausable; POST cancel to finish */
});
test("discard deletes and is idempotent", async () => { /* DELETE: { discarded: true } then { discarded: false } */ });
test("the pause route is refused for a member and for a GET", async () => {
  /* accounts server as in tests/accounts-web.test.ts: member POST answers 403; GET on the path answers 404 or 405 and nothing is aborted */
});
```

- [ ] **Step 2: Run** `bun test tests/web-api.test.ts`. Expected: the new tests FAIL (404 for unknown routes, 202 where 409 is wanted).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test tests/web-api.test.ts tests/web.test.ts tests/accounts-web.test.ts tests/web-access.test.ts` and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: pause, continue and discard a crawl over the API`

---

### Task 8: CLI

**Files:**
- Modify: `src/cli.ts` (help :36-40, options :96-112, `prepare` :211-242, new `discard` case)
- Test: `tests/cli-crawl.test.ts` (new; spawn `bun src/cli.ts` with `DOCIFY_HOME` as the existing CLI tests do)

**Interfaces:**
- Produces:
  - `docify prepare <id> --resume` and `--restart`, passed as `resume` and `restart`.
  - `docify discard <id>` prints `discarded <id>` or `nothing saved for <id>`, exit 0.
  - After a prepare that was interrupted by Ctrl+C, when `docify.savedCrawl(id)` is not null, stderr gets exactly: `paused <id>: <pages> pages saved from a crawl started <startedAt>`, then `continue:   docify prepare <id> --resume`, then `start over: docify prepare <id> --restart`. The exit code stays non-zero.
  - Help lines: `prepare <source-id> --resume | --restart` and `discard <source-id>`.

- [ ] **Step 1: Write the failing tests**

```ts
test("prepare over a held saved crawl exits non-zero and names both commands", async () => {
  /* fixture paused through the core; run `prepare <id>`: exit code 1, stderr contains "error (crawl_saved)", "--resume" and "--restart" */
});
test("prepare --resume without a saved crawl exits non-zero with not_resumable", async () => {});
test("discard removes the saved crawl", async () => { /* stdout "discarded <id>", then "nothing saved for <id>"; both exit 0 */ });
test("help lists the new flags", async () => { /* stdout of `docify` contains "--resume | --restart" and "discard <source-id>" */ });
```

The Ctrl+C message has no automated test (it needs a live site); it is checked by hand in Task 10.

- [ ] **Step 2: Run** `bun test tests/cli-crawl.test.ts`. Expected: FAIL (unknown option `--resume`, unknown command `discard`).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test tests/cli-crawl.test.ts tests/version.test.ts tests/ignore-paths.test.ts` and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: continue, restart and discard a crawl from the CLI`

---

### Task 9: Web UI

**Files:**
- Modify: `src/web/views/SourcePage.svelte` (:79-142 script, :344-382 toolbar, dialogs at the end). `src/web/lib/api.ts` re-exports `SourceInfo` from the core and needs no edit.
- Test: `tests/web-prepare-actions.test.ts`

**Interfaces:**
- Consumes: the routes and `savedCrawl` field of Task 7. The source list reaches the page as WebSocket deltas (`src/web/live-server.ts`, every 500 ms), not by polling, so the page needs no refresh logic of its own for the new field.
- Produces, in `SourcePage.svelte` (the existing `prepare(graph, graphOnly, force)` keeps its signature and bodies):

```ts
function continueCrawl(graph: boolean)   // POST `${path}/prepare` with { resume: true, graph }
function startOver()                     // POST `${path}/prepare` with { restart: true }
function pause()                         // POST `${path}/pause`
function discard()                       // DELETE `${path}/crawl`
```

- Layout decisions (HIG `p_c9e73de72fdd70dec253`: offer Pause next to Cancel when stopping loses downloaded work, and confirm a cancel that loses progress):
  - While preparing: "Pause" then "Cancel" in the toolbar capsule. "Pause" is shown only for a `url` source whose latest phase is `collect`, `normalize` or `embed`.
  - "Cancel" opens a `ConfirmDialog` (title `Cancel and discard saved pages?`, message `The <pages> pages fetched so far are deleted. Pause keeps them.`, confirm label `Discard and Cancel`) when `s.savedCrawl?.status === "ok"`; otherwise it cancels at once as today.
  - Not preparing, `savedCrawl.status === "ok"`: the primary button is "Continue"; the menu holds "Continue Without Graph", "Start Over", "Discard Saved Pages" and no plain prepare item. "Discard Saved Pages" asks through a `ConfirmDialog`. The graph-retry items stay when `s.graphRetry` is set.
  - A line under the title: `Paused: <pages> pages saved, crawl started <date>` in the neutral text style when `held`; when not held the existing failure text stays and the line reads `<pages> pages saved from the failed crawl`.
  - `savedCrawl.status === "unreadable"`: the line reads `Saved pages cannot be read`, the primary button is "Start Over", the menu holds "Discard Saved Pages".
- Before choosing spacing or colour for the new line and buttons, search the HIG source (`docs_search`, source id from `docs_sources`) and cite the passage ids in the commit body.

- [ ] **Step 1: Write the failing tests** in `tests/web-prepare-actions.test.ts`, extracting each function as the file already does for `prepare`:

```ts
// continueCrawl(true)  -> POST <path>/prepare  { resume: true, graph: true }
// continueCrawl(false) -> POST <path>/prepare  { resume: true, graph: false }
// startOver()          -> POST <path>/prepare  { restart: true }
// pause()              -> POST <path>/pause
// discard()            -> DELETE <path>/crawl
// the template contains the six labels of Global Constraints, and the existing four prepare assertions still hold
```

- [ ] **Step 2: Run** `bun test tests/web-prepare-actions.test.ts`. Expected: FAIL, function `continueCrawl` not found.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test tests/web-prepare-actions.test.ts tests/web-components.test.ts tests/web.test.ts` and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Check in a browser** (`agent-browser` skill) against `bun src/cli.ts serve` on a temporary `DOCIFY_HOME` with a URL source pointed at a local `Bun.serve` site that answers slowly: Pause and Cancel while crawling, the paused line, Continue, Start Over, Discard Saved Pages, the Cancel confirmation. Save one screenshot per state.
- [ ] **Step 6: Commit** `feat: pause and continue a crawl in the web UI`

---

### Task 10: Documents, negative controls, final gates

**Files:**
- Modify: `docs/design.md`, `docs/guide.md`, `docs/verification.md`, `CLAUDE.md`

- [ ] **Step 1: Documents.** `docs/guide.md`: pause, continue, start over, discard in the CLI and the web UI; what holds a source; that saved responses can exceed the total size limit. `docs/design.md`: the saved crawl, its location and lifetime. `CLAUDE.md`: one paragraph under "Prepare pipeline" and one rule ("only the lease holder writes or deletes `crawls/`; recovery never does"). `docs/verification.md`: what was checked and how, filled from this task's results.
- [ ] **Step 2: Negative controls.** For each row: confirm the test is green, make only that change, run only that test, record the failing assertion and the exit code, restore the file (`git checkout -- <file>`), confirm green again.

| Test | Change that must make it fail |
| --- | --- |
| continue fetches only what is missing (Task 3) | `recordingFetcher` never reads an entry |
| a killed crawl is continued from another process (Task 5) | `recoverInterrupted` also removes `crawls/<id>` |
| a 500 page is asked again (Task 3) | the wrapper records every status |
| an attempt that kept no document leaves no saved crawl (Task 3) | the summary is written at the first recorded entry |
| a held saved crawl refuses a plain prepare (Task 3) | the refusal check is skipped in `prepare` |
| not held lets a plain prepare start from zero (Task 3) | `failGeneration` no longer writes `held: false` |
| unreadable summary and damaged entry (Tasks 1, 3) | `readSummary` returns `null` on a parse error; `readEntry` returns `null` on a hash mismatch (two runs) |
| a screenshot captured before a pause (Task 4) | `onArtifacts` no longer calls `writeArtifact` |
| every argument reaches the wrapped fetcher (Task 2) | the wrapper calls `inner(url, init)` |
| listing sources writes nothing (Task 5) | `savedCrawl()` rewrites the summary |
| 409 in the response (Task 7) | the route's `assertPreparable` call is removed |
| pause refused for a member (Task 7) | the pause route is registered with `member()` |
| an import moves the saved crawl aside (Task 6) | `CRAWL_DIR` removed from the list |

- [ ] **Step 3: Full gates.** `bun test` and `bun run typecheck`, each with its own exit code. Report totals from the runner's summary line. Failures with `ModelNotPreparedError` are a missing model. The baseline at merge `4dedc82` is 523 pass, 1 fail of 524: `tests/document-polling.test.ts` expects the source list to be polled, and `main` replaced polling with live updates (#84) after that test was written (#83). It fails the same way on `main` alone and is not this branch's to fix; the gate is "no failure other than that one".
- [ ] **Step 4: Current `main`.** Both branches this step was written for are merged. Instead: `git fetch origin main`; if `origin/main` moved past `aa80d23`, merge it into the branch, resolve, and rerun Step 3. Record the head that was tested in `docs/verification.md`.
- [ ] **Step 5: Ctrl+C by hand.** `bun src/cli.ts prepare <id>` against the slow local site, press Ctrl+C, confirm the three lines of Task 8, then `--resume`.
- [ ] **Step 6: Commit** `docs: describe crawl pause and resume`

## After the plan

Independent review of the whole branch by a model of another family, fixes, then push the branch and merge it to `main` (owner's instruction), with the merge bound to the reviewed head.
