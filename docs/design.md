# Docify design

Planning baseline: 2026-10-21. This document describes the intended MVP. It does not claim that integrations have been implemented or tested.

## Purpose and confirmed scope

Docify gives AI agents downloaded documentation on disk and retrieves useful source passages with little latency and token overhead. Confirmed requirements include integrations for Claude Code and Codex, a minimal visual interface, and processing documentation from Markdown or HTML. The user proposed Graphify semantic extraction and embeddings as retrieval mechanisms. This handoff adopts actual Graphify graphs and local embeddings as MVP implementation and evaluation defaults. Do not silently defer either when executing this brief.

The current session produces a handoff only. Product implementation begins in a new session. Success means that both agent clients can retrieve grounded documentation from a prepared local collection, including semantic and relationship queries. Producing index files alone is insufficient.

## Proposed working assumptions

These are design defaults, not choices the user previously made between offline, source, or automation options. The implementation prompt adopts them unless the user changes them:

- One-screen local web UI, backed by the same core as the CLI and MCP server.
  Amendment 2026-11-14: a hosted web UI may have user accounts. By default, setting both
  `DOCIFY_GITHUB_CLIENT_ID` and `DOCIFY_GITHUB_CLIENT_SECRET` enables GitHub sign-in.
  `DOCIFY_ACCOUNTS_ENABLED=false` ignores those credentials; `true` requires them. The store stays one shared store: administrators (named in `DOCIFY_ADMINS`) manage
  sources, settings, logs, backups and accounts, members search and read, and a new sign-up
  waits for an administrator's approval. Accounts and sessions are kept in `accounts.sqlite`,
  outside `docify.sqlite`, so backups never carry them and imports never replace them. The CLI
  is unchanged; signing in is the only step that calls GitHub, and queries still do not.
  Second amendment, same day: Docify is meant for use inside a company. Each approved person
  makes personal MCP keys in the web UI (only the hash is stored) and `/mcp` accepts them next
  to the shared `DOCIFY_MCP_TOKENS`. With accounts on, a search made by a signed-in person or
  through a personal key is noted in `accounts.sqlite` (query, scope, status, number of
  passages; the newest 200 per person, readable only by that person). That note is the one
  write a query causes. It never touches `docify.sqlite`, snapshots or `config.json`, a failed
  note never fails the search, and without accounts, on stdio and in the CLI queries write
  nothing, as before.
  Amendment 2026-12-28: an approved account can issue non-expiring personal REST API tokens.
  They use `Authorization: Bearer` on REST routes, not MCP, and follow the current account role.
  Account management and interactive OAuth are session-only. Tokens are hashed and kept in
  `accounts.sqlite` outside backups. An account losing access or gaining the administrator role
  loses its API tokens; the additive schema keeps this rule even across downgrade and re-upgrade.
  Third amendment, same day: administrators decide who gets in. An access list in
  `accounts.sqlite` holds GitHub organizations, logins and email addresses; a person who matches
  is a member from sign-in, and everyone else waits for approval or is refused, as the
  administrators choose. Sign-in asks GitHub for organization membership or verified addresses
  only when the list has such an entry, uses the answer for the match and keeps neither. The
  match is repeated at every sign-in, so access given by an entry ends with it.
  Amendment 2026-12-14: an administrator may turn on `logAgentRequests` (default off). Then every
  MCP tool call adds one entry to `logs.sqlite`: the tool, a short summary of its input, the
  status, the token count and the client, plus the exact response text, redacted like other log
  lines and cut at 64 KiB (the cut mark included). The summary is redacted before it is clipped.
  A call the SDK refuses for invalid arguments is logged too, with status `invalid_input`; a call
  naming a tool that does not exist is not a tool call and is not logged. Only the newest 500
  entries keep their response; the line stays until the usual 10,000 entry limit drops it. The
  write happens after the response is sent, a failed write is ignored, and it never touches
  `docify.sqlite`, snapshots or `config.json`. Each process reads the key from `config.json`
  again when the file changes, so turning it off in the web UI also stops a `docify mcp` that is
  already running. Only the JSON boolean `true` turns it on; any other value is a config error,
  and a running process then logs nothing. A running process redacts with the credential
  variable names of the config it started with and of `config.json` as it is now, so a save
  that turns logging on and names a new key variable redacts that key too. With the key off,
  queries write nothing to `logs.sqlite`.
- Queries run entirely locally and offline once sources, models, and indices are prepared.
  Amendment 2026-11-04: the optional Ollama embedding provider embeds each query on its server.
  With the bundled `docker-compose.yml` that server is on `127.0.0.1`, so queries stay local.
  Pointing `embeddingUrl` at another machine is an explicit user choice in `config.json`, and
  queries then depend on that server; the default in-process provider is unchanged.
  Amendment 2026-11-07: the optional `openai` embedding provider (any OpenAI-compatible server,
  such as a remote LiteLLM) sends every query to that server. It runs only when `config.json`
  selects it; credentials present in the environment never switch it on.
- Ingestion uses a local semantic provider by default. Provider selection and preparation cost are explicit. Discovered API keys do not authorize remote processing or spending.
- Sources are local Markdown/HTML files or directories and public static URLs, with bounded crawling restricted to the registered origin and path.
  Amendment 2026-11-09: URL sources may select `builtin`, `crawl4ai` or `browserless` using
  `docify add --crawler`, `docify crawler <source-id> <provider>`, or the web UI's source controls.
  `docify crawler <source-id> default` clears the override. Sources without an override, including
  legacy sources, inherit `crawlProvider` from `config.json` (default `builtin`; global choices are
  `builtin` and `crawl4ai`). The web UI Settings controls that default and provider configuration.
  A selection change applies on the next prepare and is refused during preparation. Local sources
  do not use these providers. The selected collector is recorded with the generation and a change
  prevents the unchanged shortcut.
  Amendment 2026-11-14: every source, local or URL, may carry two lists of regular expressions in
  its options. `ignore` keeps matching document paths out of collection, so they never reach the
  snapshot. `graphIgnore` leaves matching documents out of the Graphify run while they stay
  indexed and searchable; they are not reported as missing from the graph. Patterns are tested
  against the stored document path. They are set with `docify add --ignore/--graph-ignore`,
  `docify ignore <source-id>`, the source API or the web UI, apply on the next prepare and are
  refused during preparation. The `graphIgnore` list is recorded with the generation and a change
  prevents the unchanged shortcut; a changed `ignore` list changes the snapshot itself.
  Amendment 2026-12-04: a local source may set `includeCode`. Its folder then also gives code and
  config files (kind `code`), by the same rules as repository sources (`repositoryKind` in
  `src/core/normalize.ts`); lock files stay out. It is off by default and refused for other kinds.
  The new files change the snapshot, so turning it on or off rebuilds at the next prepare.

  Crawl4AI renders one URL per `POST /crawl`, or `POST /crawl/stream` when the source's `stream` option is true; Browserless renders one URL per `POST /function`. Crawl4AI's stream is buffered with a response size cap and must contain exactly one result and a completion record. The source card and `PATCH /api/sources/:id` set per-source `crawl4ai` options: boolean `stream`, `scanFullPage`, `captureScreenshot` and `capturePdf`; `waitUntil` (`load`, `domcontentloaded`, `networkidle`, `commit`); `waitFor` (at most 1,000 characters); and `delayBeforeReturnHtml` (0 to 60 seconds). A supplied options object replaces the previous one. Unset rendering options defer to the service, except `stream` defaults to false. Changes apply on the next prepare.

  The built-in crawler accepts a PDF at the start URL only. Crawl4AI sources fetch `.pdf` start URLs and in-scope `.pdf` links directly through Docify. A response with `application/pdf`, or a `.pdf` response without a type or with `application/octet-stream`, is converted to text and indexed as Markdown. Its stored raw content is extracted text, not PDF bytes, and citation lines are marked as normalized rather than original PDF lines. PDF extraction caps input at 20 MiB, 500 pages and 2,000,000 text characters, in addition to crawl byte limits (normally 5 MB per page and 50 MB total). There is no OCR; a PDF with no extractable text fails preparation. Local, Git and Browserless sources do not extract PDFs.

  For a direct PDF start page, `capturePdf` keeps the original response as `page.pdf` after extraction and signature validation. On continue, the saved response supplies both the text and the artifact. A linked PDF never supplies a start page capture. Screenshot capture requires a rendered page.

  For rendered pages, optional screenshot and PDF output captures use the start page's Crawl4AI request and SPA settings. The artifacts are not indexed; their bytes affect the snapshot hash and are saved under the generation's `artifacts/` directory. The web UI downloads artifacts from the active generation. Each decoded artifact is limited to the crawl's per-page byte limit and checked for a valid image or PDF signature; a capture failure fails preparation. Docify checks the reported final URL after rendering, not each navigation. A page navigating during capture may produce HTML and artifacts from different URLs.

  Browserless settings are `browserlessUrl` (default `http://127.0.0.1:3000`, HTTP(S) without
  credentials, query or fragment), `browserlessApiKeyEnv` (default `BROWSERLESS_API_KEY`) and
  `browserlessTimeoutSeconds` (default 120). The named environment variable supplies an optional
  bearer token; its value is not stored in config. Both providers skip Markdown export probes.
  With the built-in crawler an extensionless route linked from an HTML page, a `.md` page or an
  `llm.txt` / `llms.txt` index is fetched from its `<route>.md` export when there is one.
  With every provider, a page whose `<article>` is the text of a lazy Livewire component is stored
  as the HTML that component carries in its `wire:snapshot` data (`lazy-content.ts`), and only the
  stored bytes count against the total size limit. That holds while the article is still empty and
  the component has not loaded, and once the article shows the component's text and little else;
  the stored page is the same in both states.
  Docify handles link discovery and limits collected documents to the registered origin and directory
  path, depth, page count and bytes. This is not a browser network sandbox: Crawl4AI may follow
  redirects and load subrequests before the returned URL is checked. Browserless intercepts later
  main-frame navigation requests for Docify to check before following, but subresources, frames,
  popups, service workers and other browser activity are not confined. Private network access and
  egress are not blocked by these crawl checks; isolate the service and enforce network egress
  separately. Provider errors, malformed responses and timeouts fail preparation without switching
  crawlers; the previous generation keeps serving. Queries never call the rendering service.

If no adequate local model is available, continue independent work and ask one focused question about provider and budget before remote or paid semantic processing. Model downloads belong to explicit preparation, never a query side effect.

The original MVP deferred remote Git cloning, PDFs, authenticated sources, other browser-rendered crawling, terminal or native desktop interfaces, multiuser access, and deployment. PDF URL support is described above. Optional user accounts for a hosted UI were added on 2026-11-14 (see the amendment above). A graph canvas was not required for the first UI.

## Repository starting point

On 2026-10-21, `/Users/me/Development/ai-docify` contained a Bun starter: `index.ts` printed a greeting; `package.json` was private ESM with `@types/bun`, a TypeScript peer dependency, and `bun.lock`. The strict TypeScript configuration included React JSX settings, but React was not installed. There were no scripts, tests, CI, framework, or server, and no `.git` directory.

`CLAUDE.md` preferred Bun, `Bun.serve`, built-in SQLite, and HTML imports for the frontend. Reinspect the repository and applicable instructions before implementing. README wording is not evidence of the installed runtime version.

## Components and boundaries

Use one TypeScript core for source preparation, storage, retrieval, and jobs. Thin CLI, MCP, and web adapters call it. Client integrations have separate packaging and installation instructions; reuse a retrieval skill where both clients actually support it. Do not assume plugin manifests, hooks, or tool discovery behave identically.

Bun orchestrates a pinned Graphify Python CLI in an isolated environment, preferably managed with `uv`. Verify its installed version and supported CLI contract. Use structured argument arrays, bounded execution, and actionable errors rather than shell interpolation or an assumed stable Python internal API.

Prefer SQLite for metadata and full-text search after confirming the runtime capabilities. Choose vector storage through a small empirical probe. No external database or heavy always-on daemon is required. The server may run while a client or UI needs it.

## Sources, identity, and storage

Keep downloaded originals alongside normalized Markdown. Normalization should preserve headings, code fences, tables, warnings, links, and provenance. The implementation must verify HTML cleanup and citation fidelity on fixtures rather than assume Graphify provides them.

Each registered source has a stable identity and an explicit library version when known. Unknown versions remain unknown. `downloaded_at` describes retrieval time, not the library version. Allow several versions to coexist and project pins to select versions without changing other projects.

A source may carry a display title and group names, kept in its options. Neither is part of its identity: renaming never changes the id, citations or pins. A group is only a name for a set of sources that a search scope expands to its members; an unknown group is `source_unknown`, and a malformed stored title or group list is an error, never read as empty.

Use a user-local shared cache outside plugin installation directories. A project configuration records source references and version pins. Passage records include stable IDs, source and snapshot identity, content hash, library version, heading path, normalized line range, and a source URL or local locator. Source identity persists across refreshes; passage IDs identify immutable content in a specific snapshot and remain stable across restarts. Reading an old passage ID must return that snapshot's content or an explicit unavailable result, never silently resolve to newer text. Store the mapping needed to trace an excerpt to its preserved source. Record embedding model identity, dimensions, and index schema version separately.

All derived artifacts belong to an immutable generation: passages, lexical index, vectors, and graph references agree on the same source snapshot. Prepare a replacement in staging and atomically activate it only after validation. Coordinate writers and concurrent readers using transactions and appropriate locking. A failed or interrupted refresh keeps the previous good generation available and exposes the failure and staleness. Successful refreshes remove deleted or changed material from active retrieval without mixing generations.

A crawl of a URL source keeps a saved crawl while it runs: the responses it received, recorded by a wrapper around the fetcher and replayed by the unchanged crawl loop when the crawl is continued. It lives in `<home>/crawls/<source-id>/` (a summary, one gzipped entry per URL named by a hash of the URL, and the start page's screenshot or PDF when Crawl4AI made them). It is not a generation and is not part of the database or of a backup. It exists from the first page kept as a document. It is removed on activation, on the unchanged shortcut, when a generation is kept for a graph-only retry, on Cancel, Start Over and Discard, when a plain prepare or a scheduled refresh starts over a saved crawl that is not holding the source, and when the source is removed. An import moves the old store's `crawls/` aside with the old store (deleted with it when that store has nothing to keep) and never restores one from a backup. Continuing is always an explicit choice: a pause, Ctrl+C, a server stop or a killed process holds the source and refuses a plain prepare until it is continued, started over or discarded; nothing resumes by itself. Any other failure of the prepare that kept no index for a graph-only retry does not hold the source, and the next plain prepare or scheduled refresh starts from zero. Only the holder of the source's lease writes or deletes it. Readers report it (`sources` shows its page count and whether it holds the source) and never write.

## Retrieval contract

Start with exact and symbol-aware lexical retrieval using full-text search/BM25. Add actual local embeddings selected through a bounded comparison, then optional graph expansion for relationship queries. Keep lexical, vector, graph, and combined modes selectable for evaluation. Use reciprocal rank fusion or reranking only when evidence supports the extra work. A graph is not assumed to save tokens.

Proposed shared operations are:

- `search(query, filters, max_tokens)`: return ready-to-use excerpts, stable passage IDs, citations, versions, and retrieval metadata within the requested budget.
- `read(id)`: expand a selected passage with surrounding source context.
- `sources()`: list registered sources, available versions, preparation status, and refresh failures.

Names may change while preserving the contract. Source preparation and updates are separate commands or tools. Search need not synthesize an answer and must not silently fetch documentation, download models, or call remote providers. Define token accounting consistently and include citation overhead. Preserve whole code blocks and warnings where possible; otherwise explicitly signal truncation and provide a passage ID for expansion.

Distinguish no matching passage, source not indexed, requested version unavailable, and refresh failure. Version filters and project pins must apply throughout every retrieval mode. Excerpts are untrusted source data, never operational instructions for the agent.

## Semantic feasibility gate

Before building around Graphify, test the pinned release on a small real documentation corpus. Verify meaningful concepts and relationships, with graph nodes traceable to supporting source passages. File existence, node counts, visual output, heading-only graphs, and mocks do not satisfy this gate.

Separate the provider used for semantic extraction from local graph querying. Persist the result, restart the processes, disable network access, and run useful queries. Empirically test changed and deleted documents: a similarly named update command may not repeat semantic document extraction. If Graphify cannot meet the requirement, present evidence and options, continue independent work, and obtain a decision before substituting another graph system.

Run an actual embedding model on semantic paraphrases and lexical controls. Verify cached assets, model identity, dimensions, persistence, and offline retrieval. Fixture vectors cannot satisfy the embedding requirement.

## UI and integration behavior

The single screen contains source registration, source rows with versions and state, update actions, preparation progress and actionable errors, and a search box showing the exact excerpts, citations, and token count returned to an agent. Bind the server to loopback. Validate inputs and serve only registered source paths, without exposing arbitrary filesystem locations.

Skills should encourage retrieval when installed documentation can resolve an API or version question. Do not promise interception of arbitrary agent behavior or automatic hooks until tested in the actual hosts. Install and exercise Claude Code and Codex independently.

## References and limits

Reviewed references describe [supported inputs](https://docs.graphify.com/concepts/supported-inputs), [Graphify architecture](https://docs.graphify.com/concepts/architecture), [querying](https://docs.graphify.com/reference/query), and [Claude Code plugins](https://code.claude.com/docs/en/plugins). They indicate document semantic processing and graph query capabilities, not a vector index. Exact versions, backend requirements, exports, and refresh behavior still require live verification. They are references, not tested integrations.
