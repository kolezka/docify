# Changelog

## 0.7.0 (2026-12-21)

### Features

- feat: point the Claude Code plugin at the shared Docify service by default
- feat: make the git command timeout configurable
- feat: configure local folder limits independently of web crawling
- feat: settle the graph layout on screen instead of all at once

## 0.6.0 (2026-12-14)

### Features

- feat: serve Geist and Geist Mono from the web UI origin
- feat: report the newest log seq apart from the filtered cursor
- feat(web): filter logs on the server and poll the prepare queue
- feat(web): place graph labels and reach with the renderer's helpers
- feat: accept a comma list of levels in GET /api/logs
- feat(web): rebuild the shell and views as the HIG split view
- feat(web): add shadcn-svelte components and backend-backed UI helpers
- feat(web): add pure UI logic for sidebar views, groups and log filters
- feat: add backend routes for the HIG split web UI
- feat: give the graph renderer the v11 look and feel
- feat: hold graph groups together in the 3D layout

### Fixes

- fix: mark unreadable generation stats per row instead of hiding them
- fix: keep the crawl progress line short enough for the sidebar row
- fix(web): split the source toolbar into a primary action and a More menu
- fix(web): settings rows, number fields and pop-up buttons per mockup
- fix(web): show library names in the Logs source column
- fix(web): align the Graph legend and inspector lists with the mockup
- fix(web): match source rows and Search toolbar to the v11 mockup
- fix: name the Continue and Start Over buttons in the group plan
- fix: offer Pause in the sidebar menu of a running crawl
- fix: count fetched pages in a running crawl's progress line
- fix: show a group refusal message on its own line
- fix: word crawl_saved refusals in the web UI with its own buttons
- fix: label the sidebar prepare item Continue for any saved crawl
- fix: let Enter in the New Key dialog create the key
- fix: redact the Crawl4AI and Browserless keys in logs
- fix: check the queued registration when the worker takes the lease
- fix: skip unreadable saved crawls in the group update preview
- fix: let only the newest queue read publish in the web UI
- fix: refuse empty generation stats in the documents list
- fix: redact credentials named in the live config of a running server
- fix: say no matching lines when a log filter matches nothing
- fix: start filtered live logs after the newest line, not the last match
- fix: keep the group queue and document list consistent with the store
- fix: honour the agent log opt-out live and tighten what it stores
- fix: address PR 108 web UI review findings
- fix: compute hasOlder from lines that match the log filter

### Other

- docs: describe redaction with live credential variable names
- test: report latest 0 for an empty logs table
- docs: describe the new Logs view and the agent request log
- refactor: delete the unused log-viewer module
- test(web): check the bundle for the new theme and component classes
- build: add bits-ui 2.22.0 for the shadcn-svelte components
- docs: add the HIG split view design system and approved draft

## 0.5.0 (2026-12-13)

### Features

- feat: configure the Claude Code plugin through userConfig

### Fixes

- fix: keep the graph wiki copy outside graphify-out

## 0.4.1 (2026-12-08)

### Features

- feat: let local sources include code and config files
- feat: parse more code formats and write index files per generation
- feat: add Download Source button that includes the graph when present
- feat: download a source as a Markdown archive, optionally with its graph

### Fixes

- fix: renew prepare leases during synchronous indexing
- fix: drop ambiguous extensions and the VB.NET parser

### Other

- docs: explain HTTP API authentication in the Docify skill

## 0.4.0 (2026-12-04)

### Features

- feat: stage parsed code for Graphify by real directory
- feat: add exact grep and revision-bound navigation for prepared sources

### Fixes

- fix: drop HTML comment text before the href scan
- fix: end a nested quoted fence where its quote ends
- fix: match a quoted fence closer at the opener's quote depth
- fix: close a quoted fence inside a nested quote
- fix: follow list fences and MathML encodings in link extraction
- fix: close review gaps in link extraction and chrome removal
- fix: index configuration files in git repository sources
- fix: harden link extraction for graph edges

## 0.3.0 (2026-12-01)

### Features

- feat: add deterministic document link edges to the graph
- feat: index private GitHub repositories with read-only connections
- feat: drop the 1000 MB cap on the total crawl size
- feat: pause and continue a crawl in the web UI
- feat: continue, restart and discard a crawl from the CLI
- feat: pause, continue and discard a crawl over the API
- feat: report a saved crawl in the source list
- feat: continue crawls of rendering crawlers
- feat: pause and continue a crawl in prepare
- feat: record crawl responses and replay them
- feat: store a saved crawl on disk
- feat: pull repository source updates and log revisions (#88)
- feat: stream source updates and page log history on demand
- feat: edit source refresh schedules in the web UI
- feat: schedule per-source refreshes while serving
- feat: index public Git repositories as sources
- feat: add user accounts, GitHub sign-in, access list and MCP keys (#63)
- feat: more Graphify settings, including accept partial graph (#76)
- feat: show source groups in the sidebar (#75)
- feat: add source titles and source groups (#73)
- feat: serve /api from Hono with a spec generated from zod schemas (#72)
- feat: retry only the graph after a prepare fails in the graph phase

### Fixes

- fix: keep live sockets open when a frame is queued with backpressure
- fix: index foreign key child columns so recovery deletes stay fast
- fix(config): cap legacy maxTotalBytes and explain no total crawl limit
- fix: correct the pause guide and check a saved crawl's start time
- fix: list saved crawls in the CLI and correct the pause docs
- fix: close the cancel confirmation when it no longer applies
- fix: bound the Ctrl+C test and correct the resume help
- fix: refuse a pause during a cancel or a graph-only retry
- fix: move a saved crawl aside on import
- fix: keep saved crawl artifacts in one order
- fix: write only the declared fields of a saved crawl summary
- fix: count special tokens in documents as plain text
- fix: keep the document tree stable during source polling
- fix: allow settings changes during web preparation
- fix: install Git in the Docify runtime image
- fix: expose graph-only retry without cache (#71)
- fix: skip malformed graph records instead of failing the prepare
- fix: collect the page text, not the page shell, for two kinds of site

### Performance

- perf: share bounded crawl concurrency across sources (#85)

### Other

- docs: require exact source id lookup in the docify skill
- test: follow live source updates in the document tree test
- docs: describe crawl pause and resume
- docs: update the crawl pause plan for current main
- docs: plan crawl pause and resume
- docs: explain the local Docify worklog mapping (#87)
- docs: settle what a saved crawl blocks
- docs: design crawl pause and resume
- build: bump claude-plugin-dsh to 0.3.0
- chore(dsh): use claude-plugin-dsh 0.2.1

## 0.2.1 (2026-11-15)

### Features

- feat: add docify compress to gzip existing snapshot files
- feat: store raw HTML and normalized copies gzipped
- feat: add Graphify request and retry settings
- feat: set the total crawl size limit in megabytes
- feat(web): add node search, camera movement and animation to the Graph tab
- feat: report ignore patterns at their field and in graph status
- feat: add per-source ignore patterns for collection and graph
- feat(web): show and generate collection summaries on the source page
- feat: generate collection summaries for topic discovery
- feat: reuse stored embeddings for unchanged passages
- feat: connect Claude Code plugin to a Docify service over HTTP
- feat: log crawler progress and skip reasons to Logs
- feat: mount ~/Development read-only as local sources
- feat: keep compose state in local host directories
- feat: make DOCIFY_WEB_TOKEN and DOCIFY_ALLOWED_HOSTS optional
- feat: configure total crawl byte limit
- feat: configure crawl page and depth limits
- feat: show indexed source document tree
- feat: configure Graphify runtime settings
- feat(web): rebuild every view in the Apple HIG style
- feat(web): add HIG tokens, sidebar shell and shared components
- feat: add DeepSeek Harness adapter for the docify plugin
- feat: extend per-source Crawl4AI crawling
- feat: select crawler per documentation source
- feat: export and import the whole store
- feat: default multi-query budget to 1400 tokens per query
- feat: add a 3D graph tab to the web UI
- feat: let docs_search take several queries in one call
- feat: add read-only docs_open MCP tool for whole documents and sections
- feat: add read-only docs_outline MCP tool
- feat: add read-only docs_scope MCP tool
- feat: add the docify crab-with-magnifier icon as SVG
- feat: share one version across docify and the agent plugins
- feat: serve Swagger UI for the web API at /api/docs
- feat: serve MCP over HTTP with per-client tokens and rate limits
- feat: add Docker and Coolify deployment
- feat: add live Docify logs with Graphify output
- feat: add optional Crawl4AI collection provider
- feat: keep the store in ~/.config/docify
- feat: rebuild the web UI in Svelte with settings and dark mode
- feat: add lexicalWeight for word matches in combined search
- feat: crawl llm.txt and llms.txt documentation indexes
- feat: add a macOS app for sources and provider settings
- feat: add an OpenAI-compatible embedding provider for remote LiteLLM
- feat: add an Ollama embedding provider with bge-m3 and a docker-compose
- feat: add one-screen loopback web UI
- feat: add retrieval evaluation and fix issues it exposed
- feat: add MCP server and Claude Code and Codex plugins
- feat: add core store, generations and CLI vertical slice

### Fixes

- fix(graph): treat graph timeoutSeconds as an inactivity limit
- fix: give the /sources mount an absolute default
- fix: require DOCIFY_SOURCES_DIR in the prod compose
- fix: request stealth browser from Crawl4AI
- fix: store compose state in /data/docify with exact permission hint
- fix: connect DSH adapter to HTTP MCP
- fix(web): put settings More menu in the section track
- fix(web): address review of the HIG redesign
- fix: show Crawl4AI settings only when active
- fix: keep queries read-only, derive interrupted generations at read time
- fix: keep browse tools on one snapshot and within max_tokens
- fix: disable native ONNX telemetry before loading embeddings
- fix: discover linked documentation and Markdown exports
- fix: keep a partial Graphify graph instead of failing prepare
- fix: build snapshot cleanup paths from the store home
- fix: give every crawled page its own snapshot file
- fix: address independent review findings
- fix: keep an activated generation when old-generation cleanup fails

### Other

- docs: record the checks after merging main
- docs: describe Graph tab search and camera controls
- docs: stop naming a HIG source id that no store has
- docs: record verification after merging main
- ci: add manual shared-version release action
- 0.2.0
- chore(dsh): match adapter version to plugin, use runtime 0.2.0
- build: join the external shared-services network in prod compose
- docs: add LiteLLM config.example.json
- refactor: load the DSH adapter runtime from the npm package
- docs: rewrite README as a product overview
- chore: add proprietary license, all rights reserved
- chore: remove the macOS app
- docs: add Docify and Apple HIG guidance to CLAUDE.md
- chore: ver. bump
- docs: measure multi-query budget in combined and vector modes
- docs: tell agents how to react to a too-small max_tokens error
- chore: vendor svelte-log-viewer into the web UI
- docs: describe partial graphs and record their verification
- chore: add .env.example with every variable Docify reads
- docs: describe the new web UI and record its verification
- docs: record the combined vs vector diagnosis and the lexical weight result
- docs: add a page-level evaluation and record the windows result
- docs: measure embedding thresholds through a remote LiteLLM
- docs: refresh the README for LiteLLM embeddings, the app and the CLI
- docs: bring docs up to date with LiteLLM embeddings, the app and the Makefile
- build: add a Makefile with shortcuts for common commands
- docs: replace the Bun starter CLAUDE.md with project guidance
- docs: amend the offline-query default for the Ollama provider
- docs: note UI token and close plan status
- docs: record verification evidence and plan status
- test: add invariant suite and fix quadratic token counting
- docs: record Graphify and embedding feasibility evidence
- chore: baseline Bun starter and Docify handoff docs

