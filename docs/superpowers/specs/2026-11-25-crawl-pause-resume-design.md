# Crawl pause and resume

Status: design, revised after a builder review, waiting for owner approval. Base: `main` at `29b3d78`.

## Why

A crawl of a large documentation site can run for hours, and today all of it lives in memory. `crawl()` in `src/core/collect.ts` keeps the fetched pages, the link queue and the visited set in local variables; files are written only in the normalize phase. So:

- Cancel in the web UI and Ctrl+C in the CLI throw away every fetched page.
- A request that throws or times out on any page fails the whole prepare, with the same loss. (A page that answers an HTTP error is only skipped, unless it is the start page.)
- A killed process leaves a `staging` generation that `recoverInterrupted()` deletes.
- The only thing that survives a failure is the index of a generation that reached the graph phase (`--graph-only`).

The owner wants to stop a crawl, restart `docify serve` or the machine, and carry on from where it stopped.

## Goals

1. A crawl of a URL source can be paused and continued later, in the same process or after a restart.
2. A crash, a kill and a machine restart leave the same state as a pause. A prepare that fails by itself (a request that throws, a service error, the size limit) can also be continued, but does not hold the source (see "Held or not").
3. Continuing never happens on its own. After a restart nothing touches the network until a person asks (owner decision).
4. A continued crawl fetches only what the earlier attempts did not get.
5. The active generation keeps serving the whole time. A paused crawl never activates anything.
6. Works for all three crawl providers: built-in, Crawl4AI, Browserless.

## Non-goals

- Local folder and Git sources. They collect quickly and have nothing to pause.
- Resuming embedding or normalization in the middle. An interrupted prepare repeats them; only the crawl is saved. The existing graph-only retry stays as it is.
- Reusing saved pages after a prepare has finished (incremental refresh, ETag or If-Modified-Since requests).
- Raising `maxPages` and continuing a crawl that already completed.
- Pausing from one process a prepare that runs in another (for example the CLI pausing a crawl started by `docify serve`).
- A page-by-page progress bar for the collect phase.
- A schema change. `SCHEMA_VERSION` and `PIPELINE_VERSION` stay as they are.

## Anti-goals

- Never start a crawl or a continuation at startup or from recovery.
- Never serve, index or activate a partial crawl.
- Queries never write. Listing sources may read the saved crawl's summary, nothing more.
- Never combine responses fetched with a different crawler or different rendering settings.
- Never store credentials, request headers or a rendering service's raw reply.
- Never discard pages that a person paused, or that a dying process left, as a side effect of a plain prepare or a scheduled refresh.
- Never let one failed prepare stop a source's schedule.

## Approaches

**1. Save the responses, replay the crawl (chosen by the owner).** Every response the crawl receives is saved to disk as it arrives. Continuing runs `crawl()` from the start URL again with a fetcher that answers from disk when it can and goes to the network otherwise. The crawl is deterministic for a given set of responses, so the queue, the visited set and the documents come back by themselves.
- For: the crawl loop does not change. Nothing but responses has to be consistent on disk. Changed `ignore` patterns and limits apply on the continued run with no extra work. It does not care whether the loop is serial or concurrent.
- Against: continuing parses the saved pages again (no network, link extraction only). The disk holds raw responses, which can be larger than what the snapshot keeps. The Crawl4AI screenshot and PDF of the start page need their own save.

**2. Save the crawl state.** `crawl()` writes the queue, the visited set and each page after every step and loads them to continue.
- For: continues at the exact position; progress numbers are at hand.
- Against: changes the loop itself, three structures must be written consistently, and a change to the source's options invalidates the saved state. It also collides with the unmerged concurrent crawl loop (see Constraints).

**3. Keep the state in SQLite.** Variant 2 with atomic writes.
- Against: page bodies grow `docify.sqlite`, which backups copy whole, and it needs a schema change.

Approach 1 was picked because it leaves the scope, redirect, depth and size rules in one place and has the least state to keep consistent.

## What the owner decided

- Continuing is always explicit. No automatic continuation at startup.
- Approach 1.
- Scope: URL sources, all three providers.
- A continued crawl is a new generation; the active one keeps serving.
- The saved crawl is deleted only after activation, so a restart during embedding does not cost a second crawl (embedding does run again).
- Cancel discards the saved pages. Pause keeps them. A crash or restart behaves like Pause.
- A continued crawl combines pages from before and after the pause.

## Behaviour

Terms: the **saved crawl** is the set of responses on disk for one source, plus a small summary. There is at most one per source. It counts as existing only once it holds at least one page the crawl kept as a document. An attempt that kept none (a start URL that answers 404, a site that is down, a start URL that matches an ignore pattern) leaves nothing behind. (My call.)

### Recording

Every prepare of a URL source records, whether or not anyone plans to pause. Recording happens where `crawl()` meets its fetchers, so it sees what `crawl()` sees: one entry per requested URL with the status, the `content-type` and `location` headers and the body.

- Recorded: 2xx and 3xx responses, and 404 and 410. The last two matter because of the `<route>.md` probe: without them a continuation would probe every page again.
- Not recorded, so requested again when continuing: requests that threw or timed out, and every other status (401, 403, 429, 5xx). (My call.)
- A body over `maxBytesPerPage` is not stored. Replaying it must lead `crawl()` to the same decision as the live response did under the limits in force now, or the page is requested again.
- For Crawl4AI the screenshot and PDF of the start page are saved with the crawl when they are captured and restored on continuation. If the source now asks for an artifact the saved crawl lacks, the start page is rendered again.

### The three actions on a saved crawl

| Action | What happens | Web UI | CLI |
| --- | --- | --- | --- |
| Continue | A new generation; `crawl()` runs with saved responses first | Primary button "Continue", "Continue Without Graph" in the menu | `docify prepare <id> --resume` |
| Start over | Discards the saved crawl, then a normal prepare | "Start Over" in the menu | `docify prepare <id> --restart` |
| Discard | Deletes the saved crawl, starts nothing | "Discard Saved Pages" in the menu | builder names the flag or command |

The names of flags, API fields and routes are the builder's, as long as all three actions exist in the CLI, the API and the web UI. While a saved crawl exists the web UI offers these three and no plain prepare.

### Stopping a running prepare

- **Pause** stops the prepare and keeps the saved crawl. It is offered for URL sources in the collect, normalize and embed phases. In the graph phase there is only Cancel, which already keeps the index for a graph-only retry. (My call.)
- **Cancel** stops the prepare and discards the saved crawl.
- Both stop the prepare through the one abort signal that exists today. An aborted prepare keeps the saved crawl; Cancel then deletes it under the source's lease. If the process dies between the two, the pages stay, as after a crash. A pause therefore needs nothing that a crash does not also give. (My call.)
- Ctrl+C in `docify prepare` becomes a pause for URL sources. The CLI prints how many pages are saved and the two commands to continue or start over. (My call.)
- In the web UI, Cancel asks for confirmation when it would discard saved pages. The HIG says to offer Pause next to Cancel when stopping loses downloaded work, and to confirm a cancel that loses progress (`p_c9e73de72fdd70dec253`). (My call.)

### Held or not

How the last attempt ended decides what a saved crawl blocks.

| Last attempt ended by | Saved crawl is | Plain prepare (CLI, API) | Scheduled refresh |
| --- | --- | --- | --- |
| Pause, Ctrl+C, or a process that died (crash, kill, restart) | held | refused, the error names both choices | skips the source and logs a warning |
| An error of its own (a request that threw, a service error, the size limit) | not held | starts from zero, as today | starts from zero, as today |

- Continue, Start over and Discard work in both cases.
- Held is what a dying process leaves, so it is the state on disk while a prepare runs. Only a prepare that fails by itself changes it.
- Why: a pause says "keep this until I come back", so a habit or a nightly schedule must not delete hours of pages. A failure says nothing, and holding the source after one would stop its schedule after a single bad night.
- This narrows the sentence "a plain prepare starts from zero" from the approach summary the owner approved. It still holds after a failure, not after a pause or an interruption. (My call, flagged to the owner.)
- The API refuses in the answer to the request itself (409), not only in the log. The prepare route answers 202 before the prepare runs, so the check comes first. The same goes for `not_resumable`.
- `--resume` without a saved crawl is an error, as `--graph-only` without a kept index is today.

### When the saved crawl goes away

Activation, the `unchanged` shortcut, a generation kept for a graph-only retry (it holds everything from then on), Cancel, Start over, Discard, a plain prepare or scheduled refresh over a saved crawl that is not held, removing the source, and a store import (the imported sources may be different ones; the old saved crawl moves aside with the old store).

### When a saved crawl cannot be continued

The saved crawl carries what it was made with: the start URL, the crawl provider and the rendering options that change a page's HTML (the Crawl4AI wait and scan settings). If any of these differ now, Continue is refused with `not_resumable` and a message that says to start over, like the graph-only retry does. Changes to `ignore`, `graphIgnore`, `maxPages`, `maxDepth` and the total size limit are fine: the replay applies the rules in force now.

There is no expiry. The web UI and the CLI show when the first attempt started, and the person decides. The continued generation's `downloaded_at` is the start of the first attempt, because some of its pages are that old. (My call.)

### What readers see

- No new source state. `ready`, `stale`, `failed`, `not_indexed` and `preparing` keep their meaning and the agent-facing text does not change. (My call.)
- The source list gains one field next to `graphRetry` that says whether a saved crawl exists, whether it is held, how many pages it holds and when its first attempt started. It must be right after a SIGKILL, and reading it must not write.
- A paused crawl is shown as information, not as a failure. A crawl that stopped on an error keeps showing that error, with the saved pages next to it.

## Constraints

- **Read errors are loud.** No saved crawl, a saved crawl whose summary cannot be read, and a saved crawl with a damaged entry are three different answers. The second and third are explicit errors, never "nothing saved". An entry is written whole or not at all (temporary file, then rename), and its content hash is checked when it is replayed.
- **One writer.** Only the holder of the source's lease writes or deletes the saved crawl. That includes Cancel's delete, Discard and Start over. Today only `prepare()` takes one source's lease (`withAllLeases()` takes all of them, and a prepare has released its lease before it returns), so `Docify` needs a way to do these under a single source's lease. `recoverInterrupted()` must leave the saved crawl alone.
- **Location.** A per-source directory under the store home, outside `snapshots/`, built from `config.home` (never from a stored path). Backups do not include it. Import swaps only the database, `snapshots` and the config today, so it has to handle this directory by name. Entry file names come from a hash of the URL, never from the URL's path.
- **Size.** Bodies are stored gzipped. Raw responses can exceed the total size limit, which counts only the bytes the snapshot keeps; this is accepted and documented.
- **Routes.** New routes that change anything are non-GET and admin-only.
- **Unmerged work.** Two branches are one commit ahead of `main` and touch the same code. This design must merge with either or both in any order.
  - `shared-crawl-pool` rewrites the `crawl()` loop for concurrent fetching and gives `Fetcher` a third argument, which its Crawl4AI fetcher uses to hand a rendered page to the request that follows a redirect. So a wrapper around a fetcher passes every argument through and does not assume calls arrive one at a time.
  - `web-prepare-workers` moves the web UI's prepare into a child process, stops it over IPC and loses the error code on the way back. So stopping stays on the single abort signal, and the checks that refuse a request run in the parent before the child starts.
- **Tests** use no network. The built-in crawler takes a fake fetcher through `PrepareOptions.fetcher`. Crawl4AI and Browserless have no such hook in `prepare()`, so their tests run against a local fake service, as `tests/crawl4ai.test.ts` and `tests/crawl4ai-artifact-integration.test.ts` do. `tests/helpers/prepare-child.ts` covers the kill case.
- UI choices follow the Apple HIG source in Docify and are checked in a browser.

## Acceptance

1. Pause after K pages, then Continue: the fake fetcher is asked only for URLs it did not already answer, and the activated generation has the same document paths and content hashes as one uninterrupted crawl of the same fixture.
2. SIGKILL a child process during collect, then Continue from another process: same result; recovery did not delete the saved crawl.
3. A page that answered 500 before the pause is requested again when continuing and lands in the result once it answers. A request that throws fails the prepare, and Continue then fetches only that page and what follows it.
4. Cancel, Start over, Discard, activation, removing the source and an import each leave no saved crawl in the store home. After Cancel that holds once the prepare has settled.
5. A changed provider or rendering option refuses Continue with `not_resumable`. A changed `ignore` pattern or page limit continues and applies the new rule.
6. With Crawl4AI and a screenshot requested, the screenshot captured before the pause is in the activated generation.
7. Over a held saved crawl a plain prepare is refused (CLI exit code, API 409 in the response) and a scheduled refresh skips and logs. Over one that is not held both start from zero. `tests/per-source-crawler.test.ts`, which fails on the size limit, raises it and prepares again, passes unchanged.
8. An attempt that kept no document leaves no saved crawl (start URL answers 404, start URL matches an ignore pattern).
9. A missing saved crawl, an unreadable summary and a damaged entry give three different results at the source list and at Continue, each tested from a valid fixture that is then corrupted.
10. Listing sources with a saved crawl present writes nothing (the pattern of `tests/read-only.test.ts`).
11. The pause route is refused for a member and for a GET.
12. Each regression test is shown to fail when the behaviour it guards is removed.
13. `bun test` and `bun run typecheck` pass; the web UI is checked in a browser for the paused state, Pause, Continue, Start Over and the Cancel confirmation.

## Left to the builder

- The on-disk format of the saved crawl and its summary, and the directory name.
- Names of options, flags, API fields, routes and error codes beyond the ones named above.
- How Cancel's delete reaches the source's lease (inside the failing prepare, or after it has settled).
- How the source list learns the page count cheaply.
- How the saved-pages state is laid out on the source page, within the HIG.
- Which documents to update (`docs/design.md`, `docs/guide.md`, `docs/verification.md`, `CLAUDE.md`).
