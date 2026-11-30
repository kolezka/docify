# Verification record

2026-10-21, Apple M4 Pro, macOS, Bun 1.4.2, TypeScript 7.0.2, Claude Code 2.1.305, Codex CLI 0.163.0-alpha.10.2.

## Automated checks

- `bun test`: 29 pass, 0 fail, 5 files (`tests/`). No network and no LLM: real bge-small embeddings from the local cache, a deterministic fake graph runner.
- `bunx tsc --noEmit -p .`: exit 0.
- Re-break checks: re-introducing each fixed bug made its test fail, and restoring the file made it pass. HTML fences, escaped underscores, the pipeline-version shortcut and quadratic token counting are all guarded. The exact-symbol fusion bonus is not isolated by its test (removing it at the default graph weight changes nothing measurable).

Invariants covered: offline restart with identical passage ids; version filters in all four modes; `version_unavailable` with available versions; project pins; no stale hits after edit and delete in any mode; old ids read their own snapshot as `superseded`, then `unavailable` after GC; unchanged snapshots skipped; failures at embed, graph and validate keep the previous generation and report `stale`; provider failure fails the update; `not_indexed`, `source_unknown`, `update_failed`; SIGKILL mid-prepare is recovered as `interrupted`, the lock blocks a second writer, and readers keep the old generation; readers during repeated writes from another process never mix generations; budgets hold and `tokens` equals the count of the returned text; truncation closes fences; absent questions are not `ok`; injected instructions stay inside excerpt delimiters after the untrusted-data header; queries never call `fetch`; crawl stays in origin and path, follows only in-scope redirects, and honours depth, size and page limits; crawled citations carry `url#anchor` and an unknown version.

## Offline queries after restart

Network denied with `sandbox-exec -p '(version 1)(allow default)(deny network*)'`; the control `curl https://example.com` failed with exit 6 inside the sandbox and returned 200 outside. In fresh processes against `~/.cache/docify`, `docify search` in combined, lexical, vector and graph modes, `docify read` and `docify sources` all succeeded. Embedding model reload under the same sandbox gave identical rankings (`docs/feasibility.md`).

## Web UI smoke (headless Chrome via agent-browser)

Against a scratch store on `127.0.0.1:4848`: added `bun@1.2.0` through the form, clicked "Prepare without graph", the row moved to `ready` with generation, passage count and download time; searched "bcrypt cost option for Bun.password.hash" with library and version; the page showed `status ok | 1445 of 1500 tokens | 4 hits`, the exact agent text, and citations; clicking the first citation showed the `read()` text with preceding context and the preserved source path. API checks: wrong Host 403, form-encoded POST 415, local path outside home 400, duplicate prepare 409, unknown raw passage 404, listener bound to 127.0.0.1 only.

## Claude Code (verified)

Host runs below used the code before the review fixes (`e006f11` to `a45f48a`). The fixes changed the excerpt frame text; `scripts/mcp-smoke.ts` passed against the final code, but the hosts were not re-run.

Installed with `claude plugin marketplace add integrations/claude-code` and `claude plugin install docify@docify-local` (user scope). `claude mcp list` showed `plugin:docify:docify: docify mcp - ✔ Connected`. Headless runs (`claude -p`, model `claude-opus-5-5[1m]`) in a scratch git project:

1. A natural question about removing WAL sidecar files: the agent loaded the tools, called `docs_search` (library bun, version 1.4.3), expanded the hit with `docs_read`, and answered citing passage ids.
2. With `docify pin bun 1.2.0` in the project: a search without a version returned only `bun@1.2.0` citations; a request for Bun 2.0 returned `version_unavailable` with available versions 1.2.0 and 1.4.3, which the agent reported verbatim.

## Codex (verified)

The `~/.local/bin/codex` symlink was stale; the working binary is `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`. Installed with `codex plugin marketplace add integrations/codex` and `codex plugin add docify@docify-local`; `codex plugin list` showed `installed, enabled` and `codex mcp list` listed `docify`. `codex exec --json -s read-only` in a scratch project called `docs_sources`, `docs_search`, `docs_read` twice and `docs_search` with version 2.0, all `completed`, and answered with passage ids and the exact `version_unavailable` status line.

Not verified in either host: that the skill alone makes the agent search unprompted (both prompts mentioned local docs or the tools), and interactive (non-headless) sessions.

## Independent review

Reviewer: `kolezka-bootstrap:route-gpt-sol` (`gpt-6-sol[1m]`), read-only, on commit `3258f1e`. 12 findings; all addressed:

| # | Finding | Fix | Regression test |
| --- | --- | --- | --- |
| 1 | Other local OS users could call the loopback API | Per-start random token in the URL fragment, required on `/api` (401 otherwise); store directory is 0700 | `tests/review.test.ts` token test |
| 2 | Cleanup failure after activation deleted the new active generation | Cleanup runs after the activation try, failures are reported only | generations test, fails on old code |
| 3 | Recovery could clear a lock taken between its check and its update | Recovery re-checks inside an immediate transaction and clears only the exact lock it observed | lease test |
| 4 | Vector cache keyed only by generation id leaked across stores | Cache keyed by store and generation; ranked passages restricted to selected generations | two-store test, fails on old code |
| 5 | Nested symlinks escaped the registered root | Symlinks are followed only while their real path stays inside the root | symlink test |
| 6 | Embedding await between scope and ranking could see a garbage-collected generation | Query embedded first; scope and all ranking reads share one read transaction | none (timing dependent) |
| 7 | Status-only and warning output could exceed `maxTokens` | Final rendering enforces the budget, dropping hits then warnings | budget test |
| 8 | A document could close the `>>>` frame and forge status lines | Per-response nonce delimiters, nonce scrubbed from content, citation fields one-line | framing test |
| 9 | Recovery left the staged snapshot directory | Recovery deletes it | snapshot test |
| 10 | Reused pid kept a dead lock alive | Lease renewed every 10 s; older than 60 s counts as dead | lease test |
| 11 | Graphify ignoring SIGTERM could hang prepare | SIGKILL after 5 s; pipes drained with a 5 s cap after exit | none (needs a misbehaving Graphify) |
| 12 | Truncated `~~~` fences closed with backticks | Closing marker matches the opening one | tilde test |

Each regression test with a "fails on old code" claim was run against the pre-fix source (7 of 8 in `tests/review.test.ts` failed there, the eighth was rewritten until it did). Final state: `bun test` 38 pass, 0 fail; tsc exit 0; eval combined 27/28, must-pass 16/16; MCP smoke and browser smoke pass on the token build.

## 2026-11-08: remote LiteLLM embeddings, macOS app, Makefile

Apple M4 Pro, macOS 27, Bun 1.4.4, Swift 6.4. bge-small came from `DOCIFY_MODELS_DIR=/tmp/docify-models`; without the model, 13 tests fail with `ModelNotPreparedError` on `main` and on the branch alike.

### Automated checks

- `make check` on the commit that adds this section: `tsc` exit 0, `bun test` 49 pass, 0 fail. `main` before this work (`9c2f351`) had 41, all passing in two runs; the 8 new tests are in `tests/openai-embed.test.ts`. The 3 Ollama tests from 2026-11-04 (`tests/ollama.test.ts`) pass in both.
- `make app` and `swift build`: exit 0.
- Re-break checks for the `openai` provider: each change below made exactly its own test fail, and the restored file was byte-identical to the original (`cmp`). Dropping the reorder by `index`; dropping the key masking in error bodies; the old identity without the `openai:` prefix; always appending `/v1`; dropping the `Authorization` header; not treating a 400 context-length error as too large; dropping the request timeout; not passing the cancel signal from prepare; not mapping the aborted request to `cancelled`.
- One full-suite run, the first after the model download, had one failure in `tests/generations.test.ts` ("a new process on the same store returns the same passage ids": the 9th hit differed). It did not repeat in five later runs on the branch and was not seen on `main`. Cause unknown.

### macOS app, end to end

Against a temporary store and a fake OpenAI-compatible server on `127.0.0.1`, with the app started without any `LITELLM_*` variables and pointed at the branch CLI through `DOCIFY_BIN`. The app was driven with AppleScript (System Events) and real keystrokes; `agent-device` could not drive the unbundled binary because its runner took focus.

- Settings: typing provider LiteLLM, model, `4` dimensions and `0,6` (Polish decimal comma) and clicking Save while the dimensions field still had focus wrote `openai`, the model, `4`, `0.6` and `"graph": null` to `config.json`. The base URL was stored without the trailing `/v1/`, the key was in the Keychain and not in `config.json`, and the window said every source must be prepared again.
- Prepare from the window: the fake server received `POST /v1/embeddings` with `Authorization: Bearer <test key>`, so the key reached the CLI from the Keychain. The source became `ready` with `openai:<model>` in the Embeddings column. A vector search through the same server returned `ok`.
- Add (sheet), Remove (with confirmation) and Cancel worked. Before the cancel fix, Cancel took effect only after the request in flight finished; the source ended `failed` with "preparation cancelled".
- Found and fixed during this run: number fields only committed on Enter or focus loss, so Save could store the old value; a remote server that stopped answering could hang prepare and ignore Cancel.
- `make app-run` started the app with `DOCIFY_BIN` set to the checkout's `src/cli.ts` (read from the process environment).

Not verified: a real LiteLLM server, similarity thresholds for any remote model, Settings with Ollama selected, and day-to-day use beyond the scripted run. `make link`, `setup`, `serve`, `mcp`, `eval` and `mcp-smoke` were checked with `make -n` only.

## Web UI redesign (2026-11-09)

Svelte 5 and Tailwind v4 rebuild with the Settings view, branch `feat/web-ui-redesign`, Bun 1.4.4.

- `bun test` after rebasing on `b173422`: 74 pass, 0 fail, 12 files. `bun run typecheck`: exit 0. The Svelte compiler reported no warnings for any `.svelte` file; tsc does not check them.
- Re-break checks: each change below made its own test fail, and every file was restored byte-identical. The settings API accepting `graphifyBin`; writing a partial graph object; reading a malformed `config.json` as empty; exposing a credential value; not applying the config after a save; no busy check; pins written to the server's directory instead of the nearest `.docify.json`; Tailwind scanning the current directory (`@import "tailwindcss"` without `source(none)`); building without the Svelte plugin.
- Browser (agent-browser, Chrome, 1280x577, scratch store, server started without `LITELLM_*`): a search showed the status chip, token meter, warnings and citations, and a citation opened its passage. System theme followed the OS; Light and Dark overrode it and were remembered. Add with a path outside home showed the server error. Add inside home, then "No graph", went not indexed, preparing (progress bar, Cancel), ready with 22 passages. Remove asked for confirmation and the CLI no longer listed the source. Settings: switching to LiteLLM applied the bge-m3 preset, the variable chips matched the server environment, weak above strong showed an inline error and disabled Save, and a save wrote exactly the changed keys with no secret values.
- Found and fixed during this run: pasting the link of a restarted server into the same tab changed only the fragment, so the page kept the old token and got 401; the hidden switch checkbox had no positioned parent and stretched the page so the window scrolled.
- Not verified: Cancel from the page (the fixture prepared too fast to catch), pins edited from the page (covered by tests in temp directories), widths below 1280 px, Safari and Firefox.

## Store moved to ~/.config/docify (2026-11-09)

Branch `feat/config-home`, Bun 1.4.4, Swift 6.4. The machine had only `~/.cache/docify`, so the tests loaded bge-small through the new fallback.

- `bun test`: 76 pass, 0 fail, 12 files (74 on `main` plus 2 new). `bun run typecheck` and `swift build`: exit 0.
- Re-break checks for `docifyHome()`, each restored byte-identical (`cmp`): always returning `~/.config/docify` failed the legacy assertion; preferring `~/.cache/docify` whenever it exists failed the both-exist assertion.
- The moved-store test failed on the old cleanup, which deleted the stored absolute `snapshot_dir` and so left the moved snapshot behind, and passes with paths built from `config.home`.
- CLI with a scratch `HOME`: an empty home created `.config/docify/docify.sqlite`; a home with only `.cache/docify` used it and created no `.config/docify`.
- One early run of `tests/generations.test.ts` had one failure whose name was not captured; seven later runs of the file and the full suite passed. Probably the intermittent failure recorded on 2026-11-08, not confirmed.
- Not verified: the macOS app reading the new path at runtime (compiled only), and the README move steps on a real store.

## Native ONNX telemetry shutdown (2026-11-09)

macOS 27.0.1, Bun 1.4.4, Transformers.js 4.3.1, ONNX Runtime 1.30.0, branch `feat/docify-logs`. Models came from the existing local cache through `DOCIFY_MODELS_DIR`; no models were downloaded.

- Before the fix, the full suite reported 110 passing tests and then aborted with exit 134. The native crash report showed `Microsoft::Applications::Events::HttpResponseDecoder` and `DebugEventSource::DispatchEvent` inside `libonnxruntime.1.dylib`, ending in `std::recursive_mutex::lock()` and an uncaught C++ system error.
- A direct native `getenv` probe returned no value after JavaScript set `process.env.ORT_DISABLE_TELEMETRY = "1"`. The version-matched Transformers entrypoint does set that flag before loading the binding, but this does not update Bun's native process environment.
- Positive control: native `setenv` wrote a fixture value that native `getenv` read back. Setting `ORT_DISABLE_TELEMETRY=1` in the shell before launching the unchanged suite produced 110 pass and exit 0.
- The fix applies native `setenv` before loading ONNX. It does not force process exit, skip tests, add a test-runner environment override or change the inference model. The standalone embedding probe uses the same bootstrap.
- Regression: a fresh child starts with the native flag `0`; an observer on the real `process.dlopen` call requires `1` before `onnxruntime_binding.node` loads. On the old entrypoint it failed with expected `["1"]`, received `["0"]`. Removing only the native write or moving the bootstrap after the Transformers import each reproduced that same assertion failure (exit 1). Restored sources passed (exit 0).
- Final full suite without a telemetry environment override: 111 pass, 0 fail, exit 0. `bun run typecheck`: exit 0.

Runtime verification is scoped to macOS. The Linux libc path and non-POSIX branch were source-reviewed, not executed. Rendered Logs browser acceptance and independent review of PR #18 remain separate pending gates.

## 2026-11-08: hosted deployment (Docker, Coolify)

Recorded on the branch before it was rebased onto `main` at `2ec9f08`; the rebased tree is checked in the next section.

Apple M4 Pro, macOS 27, Bun 1.4.4, Docker 29.9.2, Docker Compose v5.6.0. Docker Desktop had a 24 GB VM; unused build cache was pruned before the recorded build, after an earlier `bun install` failed with `ENOSPC`. bge-small came from `~/.cache/docify/models`.

### Automated checks

- `bun run typecheck`: exit 0.
- `bun test`: 55 pass, 0 fail, 708 `expect()` calls, 9 files. The 6 new tests are in `tests/host.test.ts` (host allowlist, Origin behind TLS, source roots, `/healthz`, token).
- `DOCIFY_WEB_TOKEN=... DOCIFY_ALLOWED_HOSTS=docify.example.com docker compose -f docker-compose.prod.yml config`: exit 0; the service publishes `127.0.0.1:4747`, mounts `docify-data` at `/data`, and the healthcheck requests `/healthz`.
- `docker build -t docify:hosting-test .`: exit 0; image 2.48 GB on linux/arm64. The build's own `setup` installed Graphify 0.9.70 and `Xenova/bge-small-en-v1.5` under `/opt/docify`; `graphify --version` runs as uid 10001.

### Container, end to end

Image run as `-e DOCIFY_WEB_TOKEN=... -e DOCIFY_ALLOWED_HOSTS=docs.example.test -p 127.0.0.1:4799:4747 -v /tmp/docify-src:/sources:ro`:

- Startup: "Docify UI listening on 0.0.0.0:4747; the access token comes from DOCIFY_WEB_TOKEN."; `id` showed uid 10001(docify); the container reached `healthy`.
- `/healthz`: 200 without a token, also with `Host: evil.test`.
- `/api/sources`: 401 without a token, 200 with the token on loopback, 403 with `Host: evil.test`, 200 with `Host: docs.example.test`.
- POST `/api/search` with `Origin: https://docs.example.test`: reached the route (400 for an empty query). Cross-site Origin: 403. Form content type: 415.
- `bun src/cli.ts add demo /sources` and `prepare demo@unknown --no-graph` ran as uid 10001; generation 1 activated with `{"pipeline":5,"documents":1,"passages":1,"embedMs":305}`. `sources --json` showed `ready`, `Xenova/bge-small-en-v1.5`, 384 dimensions, `graphStatus: skipped`. The baked model produced embeddings inside the container.
- API search "where does the zebra live": `status: ok`, one hit from `demo@unknown`, `demo.md > Demo > Alpha`, lines 3-5.
- Adding `/etc` through the web API: 400, `local sources must be inside DOCIFY_SOURCE_ROOTS (/sources)`.

### Compose, end to end

`cp .env.example .env` with a random token, then `docker compose -f docker-compose.prod.yml up -d --build`: the stack reached `healthy`; volume `docify-prod_docify-data` was created. `/healthz` returned `{"ok":true}`; `/api/sources` returned 401 without the token and 200 with it. After `docker compose restart docify`, the same token still returned 200. The stack and its volume were removed after the run.

### Not verified

linux/amd64 (the Dockerfile has no architecture-specific steps, but the x64 onnxruntime binaries were not executed here), Coolify itself, a real Traefik or Caddy TLS proxy, `DOCIFY_SETUP=true` at container start, and more than one `DOCIFY_SOURCE_ROOTS` entry in production.

## 2026-11-09: hosted deployment rebased onto main

Rebased onto `main` at `2ec9f08` (logs, config home, Svelte UI). Conflicts in `src/web/server.ts` kept the logs route, the Svelte asset handler and the project pins, and added `/healthz` and the host, Origin and source-root checks. `.env.example` keeps the development variables and adds the hosted ones commented out.

- `bun run typecheck`: exit 0.
- `DOCIFY_MODELS_DIR=~/.cache/docify/models bun test`: 117 pass, 0 fail, 19 files, exit 0.
- `docker compose -f docker-compose.prod.yml config --quiet` with a token and allowed host set: exit 0.
- Not run on the rebased tree: `docker build`. `main` now depends on `svelte-log-viewer` through `git+ssh` to a private repository, and the image has no SSH key, so the build is expected to fail at `bun install` until that dependency is reachable from the build.

## 2026-11-09: MCP over HTTP

Branch `feat/mcp-http` on `feat/host-deployment` at `46553d7`, macOS 27, Bun 1.4.4, MCP SDK 1.32.1.

- `bun run typecheck`: exit 0.
- `DOCIFY_MODELS_DIR=~/.cache/docify/models bun test`: 132 pass, 0 fail, 21 files, exit 0. New: `tests/http.test.ts` (9) and `tests/mcp-http.test.ts` (6, real server and SDK client).
- Re-break checks, one at a time, each file restored byte-identical: no bearer auth, auth before the IP limit, no client limit, no body limit, no host guard, GET accepted, `/mcp` on without tokens, first instead of last `X-Forwarded-For` entry, token prefix accepted. Each made its own test fail at an `expect` assertion (exit 1).
- Live `bun src/cli.ts serve --port 4791` with `DOCIFY_MCP_TOKENS` and `DOCIFY_MCP_RATE=3/min` from the environment: startup line named the client and limits; `tools/list` without a token returned 401, then three 200 responses listing `docs_search`, `docs_read`, `docs_sources`, then 429 with `Retry-After: 20`.
- `docker compose -f docker-compose.prod.yml config` with `DOCIFY_MCP_TOKENS` set: exit 0, rates default to `60/min` and `120/min`, `DOCIFY_TRUST_PROXY` to `1`.
- Not verified: OpenClaw as a client, Claude Code's `claude mcp add --transport http` against a deployed server, Traefik's `X-Forwarded-For` in Coolify, and `docker build` (same `svelte-log-viewer` blocker as above).

## 2026-11-12: compose state in host directories

Both compose files bind-mount a host directory instead of a named volume: `docker-compose.prod.yml` mounts `${DOCIFY_DATA_DIR:-./data/docify}` at `/data`, `docker-compose.yml` mounts `${OLLAMA_DATA_DIR:-./data/ollama}` at `/root/.ollama`. macOS 27, Docker 29.9.2 (Docker Desktop).

- `docker compose config --quiet` for both files: exit 0. The rendered prod mount is `type: bind` from `<checkout>/data/docify`, and from `/srv/docify` with `DOCIFY_DATA_DIR=/srv/docify`.
- `docker build`: exit 0. With the stack up from that image on the default path, `docify add bindtest /sources` wrote `docify.sqlite` and `logs.sqlite` into `./data/docify`. After `down` and `up`, `docify sources` still listed `bindtest@unknown`.
- Entrypoint guard: the image run with `--tmpfs /data:uid=0,mode=0755` exited 1 with `/data is not writable by uid 10001`. A shell run against a writable directory reached `bun ... serve`.
- Ollama dev service: reached `healthy` and wrote `models/`, `cache/` and its key into `./data/ollama`, which stayed after `down`. `git status` does not show `data/`.
- Not verified: a Linux host (Docker Desktop maps bind-mount ownership, so the `chown 10001:10001` step was not exercised there), Coolify, and the named-volume migration commands in the guide.

## 2026-11-13: /sources mount under Coolify

Coolify 4.7.5 deployed this compose file with `DOCIFY_SOURCES_DIR=/home/<user>/Development` set and still mounted `/data/coolify/applications/<id>/Development` at `/sources`. The same happened to `/data` at commit `323207e`: `DOCIFY_DATA_DIR=/data/docify` was set, the default was `./data/docify`, and the mount came from the application directory. After the default became `/data/docify`, the mount was `/data/docify`. Coolify used the default, not the variable. Observed on three deploys, not read in Coolify's code. The mount now has no default.

- `docker compose -f docker-compose.prod.yml --env-file /dev/null config` without the variable: exit 1, `required variable DOCIFY_SOURCES_DIR is missing a value`.
- With `--env-file .env.example`: exit 0, source `/Users/<user>/Development` (compose expands `~`), `read_only: true`.
- With `DOCIFY_SOURCES_DIR=/tmp`: exit 0, source `/tmp`.
- Coolify refused the deploy of `0eabe60`: `Invalid volume source: contains forbidden character '${'`. `${VAR:-/absolute}` passes its check, `${VAR:?message}` does not.

The mount went back to a default, now absolute: `${DOCIFY_SOURCES_DIR:-/srv/docify/sources}`. On RTX, `/srv/docify/sources` links to `/home/<user>/Development`. A container from the deployed image run as uid 10001 with `-v /srv/docify/sources:/sources:ro` listed `/sources/inkitt/knowledge-base` and found 274 Markdown files, so Docker follows the link.

### ~/Development mounted at /sources

`docker-compose.prod.yml` mounts `${DOCIFY_SOURCES_DIR:-~/Development}` read-only at `/sources`.

- `docker compose config`: the source renders as `/Users/<user>/Development` (compose expands `~`), and as `/tmp` with `DOCIFY_SOURCES_DIR=/tmp`; `read_only: true`.
- In the running container, `touch /sources/x` failed with `Read-only file system`.
- `docify add docify /sources/docify` and `prepare docify@unknown --no-graph`: generation 1 activated with 19 documents and 225 passages.
- `docify search "how are generations activated" --source docify@unknown --max-tokens 300`: status `weak_match`, top hit `CLAUDE.md > Architecture`, lines 36-46.
- Not verified: a Linux host, where the files must be readable by uid 10001.

## 2026-11-14: per-source ignore patterns

Branch `feat/ignore-paths` on `5d0cd58`, macOS, Bun 1.4.4. The model cache in the default store held only an interrupted download (`onnx/model.onnx.tmp.*`, no `model.onnx`), so the suite ran with `DOCIFY_MODELS_DIR` pointing at a fresh copy of the model. Without it `main` and the branch fail the same 30 tests with `ModelFileNotFoundError`.

- `bun test`: 318 pass, 0 fail in 56 files (313 in 55 before the web UI pass). `main` with the same model: 304 pass, 0 fail in 54 files. `bun run typecheck`: exit 0.
- After merging `main` at `4c114ac` (collection summaries in the web UI): `bun test` 322 pass, 0 fail in 57 files, `bun run typecheck` exit 0. The one conflict was an import line in `SourcePage.svelte`; `main` also turned `busy` into a derived value, so `saveIgnore` now sets `actionBusy`. The source page was opened again in Chromium: Collection summary and Ignored paths both render, and a rejected pattern still lands at its field with Save enabled afterwards.
- `tests/ignore-paths.test.ts` against a local server that records every request: with `ignore: ["^changelog/"]` no `/docs/changelog/` path was requested, including the target of a 301 from `moved.html`. The first version checked the pattern after the redirect was followed and did fetch that page; the test caught it.
- Same file: `graphIgnore` documents were not passed to the graph runner, got no nodes, were found by lexical search, and the generation had `graph_status = ok` with an empty `graphMissing`. A second prepare was `unchanged`; changing or removing the list activated a new generation. A list matching every document gave `graph_status = skipped` and the runner was not called.
- Each guard was switched off in turn (link filter, redirect check, local file filter, start URL check, runner input, `importGraph` input, the unchanged comparison, the skip when every document matches, PATCH validation). All nine made a test fail; the sources were restored and compared by SHA-256. The same was done for the two web UI inputs: without `field` in the error response `tests/web.test.ts` fails, and without the ignored count in `graphView` `tests/graph-view.test.ts` fails.
- Web UI in Chromium through `docify serve` on a scratch store, first version: the source page showed both lists, a valid edit was stored, a local source has the same group, and New Source stored both lists. In a 720 px high window the sheet body scrolled (690 px of content in 552 px) and Add Source stayed visible. A rejected pattern only appeared in the page banner; the next bullet covers the change.
- Web UI, second pass (same setup, sources prepared with `fakeGraph`): saving `^api/(v1` under Do not collect kept the form open, focused that field, gave it `aria-invalid="true"` and a red border, and showed `"^api/(v1" is not a valid regular expression (missing ))` under it; the other field stayed valid and the stored lists did not change. Editing the field cleared the message and a valid save closed the form. New Source with `[a-` under Leave out of the graph kept the sheet open with the message at that field in view, added no source, and added it once the pattern was fixed. A source with two of three pages matching `graphIgnore` read "2 pages left out by ignore patterns. Every other page has graph nodes" on its page and "Ignored pages 2" on the Graph tab. A source whose only page matches read "Every page matches the ignore patterns, so no graph was built", and the Graph tab said the same with a pointer to the source page.
- Not verified: a prepare against a real website or a real Graphify run with these lists (tests use a local server and `fakeGraph`), the Crawl4AI and Browserless collectors (they share `crawl()`, but no test ran them with `ignore`), and the macOS app.

## 2026-11-14: user accounts, GitHub sign-in, administration panel

Branch `feat/user-accounts` on `main` at `5d0cd58`, macOS, Bun 1.4.4.

- `bun test`: 331 pass, 0 fail, 57 files. `bun run typecheck`: exit 0. `sh -n docker-entrypoint.sh`: exit 0.
- `tests/accounts.test.ts` (11) covers the account store: pending sign-up, administrators named by login or `id:<number>`, sessions stored only as a hash and expiring, approve, role, disable, remove, the self and named-administrator protections, and that `exportStore` holds no accounts and `importStore` leaves them in place.
- `tests/accounts-web.test.ts` (15) drives the server with a stand-in for GitHub passed as `github.fetch`: the authorize redirect and state cookie, the callback refusing a wrong, missing or foreign state, a bad code and a cancelled sign-in, 401 without a session, a pending account reaching nothing, 13 administrator routes each refusing a member with 403, disabling ending the session at once, a cross-site write refused (403 for a foreign Origin, 415 for `text/plain`), the 31st sign-in attempt answered 429, and a server without accounts behaving as before.
- Found during the browser check and fixed: `Users.svelte` had a helper named `state`, which made Svelte compile every `$state(...)` in the file as a store read (`let busy = $state()(false)`). The bundle built and the tests passed, but the view threw when it mounted and stayed empty. `tests/web-components.test.ts` compiles every component and fails on the `store_rune_conflict` warning; with the old name it reported `views/Users.svelte:16` to `:19`, with the fix it passes.

Browser check (headless Chrome via agent-browser) against a scratch store on `127.0.0.1:4790`, with a local stand-in for GitHub on `127.0.0.1:4791` reached through the `authorizeUrl`, `tokenUrl` and `userUrl` options:

- Signed out: the page shows only "Sign In with GitHub". Signing in as the named administrator lands on the app with Logs, Settings and Users in the sidebar, and Users shows the number of waiting accounts.
- Users: two sign-ups appeared under "Waiting for approval". Approve moved one to Accounts with a role menu, Disable and Remove. Remove asked "Remove bob?" with Cancel and Remove, and afterwards that browser's `/api/session` returned no user. Disable made the member's next `/api/sources` call answer 401; Enable restored the row.
- A pending account saw "Waiting for Approval" with Sign Out and Check Again. An approved member saw Search and Graph only, no New source button, and `/api/config` answered 403.
- At 420 px wide two defects were found and fixed: there was no way to sign out (the sidebar is hidden there; the view picker now ends with "Sign Out (login)"), and an account row squeezed the name into a one-word column (the controls now wrap below the name as a group). After the fix the page had no horizontal overflow and picking Sign Out returned to the sign-in page.
- No page errors were reported in any step.

Not verified: sign-in against the real GitHub (no OAuth app was created, and GitHub's documentation could not be fetched in this session, so the endpoints and parameters come from prior knowledge); a deployment behind a TLS proxy, including the `Secure` cookie in a browser (only the header is tested); `docker build` and the compose file with the new variables; colour contrast, which was judged by eye from screenshots.

### Security review and fixes, same day

An independent read-only review of commit `29ba628` found no route that a signed-out, pending, disabled or member account could reach wrongly, and reported one high, three medium and eight low findings. Each fix below has a test that failed before it (14 new tests failed on `29ba628`, then passed).

- High: a login in `DOCIFY_ADMINS` made whoever held that login an administrator, and GitHub frees a login on rename. A named login is now tied to the first GitHub id that signs in with it (`named_logins`); another account with that login stays a pending member and the log says so.
- A login removed from `DOCIFY_ADMINS` kept the role and its sessions after a restart. Accounts that were administrators only through the variable are now demoted and signed out at start; ones made in the panel are not.
- Settings accepted `DOCIFY_GITHUB_CLIENT_SECRET`, `DOCIFY_MCP_TOKENS` and `DOCIFY_WEB_TOKEN` as a credential variable, which an administrator could have sent to a server of their choice. Those names are refused. Other variables of the environment are not; the guide now says who to make an administrator.
- Off loopback the server refuses to start without `DOCIFY_PUBLIC_URL`. With an https address the cookies are `Secure` and `__Host-` prefixed, writes must come from exactly that origin (the hostname-only check let `http://` and another port through: the new test got 200 where it wants 403), and the page sends `Strict-Transport-Security`.
- A callback with a non-ASCII `state` answered 500 and wrote an error line; it now lands on the sign-in page. State is checked before GitHub's `error` parameter. A cookie name sent twice is refused, so a planted copy cannot win.
- `/api` requests marked `Sec-Fetch-Site: cross-site` are refused, which closes the backup export by link. Signing in ends the browser's earlier session and a person keeps at most ten. `accounts.sqlite` is mode 0600. API answers carry `cache-control: no-store`. Members get local source paths cut to the last segment, no prepare error text and no pin file paths. Display names lose control and direction characters.
- An `accounts.sqlite` written by `29ba628` has no `by_env` column, and `CREATE TABLE IF NOT EXISTS` leaves an existing table alone, so the store failed to open with "no such column: by_env". The column is now added when missing; a test builds the old table and opens it.
- The new origin test wrote pins through the server's default project, which is the directory the tests run in, and left a `.docify.json` in the repository. The account tests now pass a temporary project; after a full run `git status` shows no untracked file.
- `bun test`: 346 pass, 0 fail, 57 files. `bun run typecheck`: exit 0. Browser recheck on the scratch server: administrator sign-in, the Users panel with two waiting accounts, Approve, and the new "callback address" message; no page errors. The recheck ran before the last two items, which touch only the store's start and the tests.

Left as they are, by choice: the account audit lines share the rotating log (10,000 lines) with everything else; the sign-in limit is per address, so visitors behind one proxy hop that Docify cannot see share it; a request already in flight finishes after its administrator is demoted; anyone with a GitHub account can create a pending row; member searches can reach a configured embedding server without a limit. The Users panel does not refresh by itself when someone signs up while it is open; the Refresh button does.

### After merging main, same day

`main` at `1f91661` (collection summaries in the web UI, per-source ignore patterns) merged into the branch. Three files conflicted: `src/web/server.ts`, `src/web/views/SourcePage.svelte` and this file.

- The two routes `main` added follow the accounts rule that a new route starts closed: `POST /api/sources/:id/summary` and the ignore patterns in `PATCH /api/sources/:id` are administrator only. The member test now sends both and expects 403. Members still read the graph and see a summary that exists.
- On the source page a member does not get the Ignored paths group or the Generate Summary button, and the summary hint drops the sentence about sending a sample to the graph provider.
- `bun test`: 364 pass, 0 fail, 60 files. `bun run typecheck`: exit 0.
- Browser check on a scratch store with one prepared source and the stand-in for GitHub. Administrator: groups Collection summary, Index, Source tree, Ignored paths; buttons Update, Generate Summary, Edit patterns, Remove Source. Saving `^api/(v1` kept the form open with the error at the field; a valid list was stored. Member, at 1280 and 420 px: no Ignored paths group, no buttons, the path shown as `bun-1.4.3`, no horizontal overflow. No page errors.
- One full run in eight failed with "a beforeEach/afterEach hook timed out" in `tests/generations.test.ts` ("restart and versions"). Two full suites run at the same time reproduce it every time, and so does plain `main` at `1f91661` (6 runs of 6), where `tests/graph-timeout.test.ts` also failed twice. The hook prepares two sources inside the default 5 s limit, so it is a time limit under load and not this change. Left as it is.
- Not verified: generating a summary through a real provider with accounts on (the button was not pressed; the route's own tests use a stand-in).

### Personal MCP keys and search history, same day

The tool is to be used inside a company: administrators add sources, every approved person signs in, makes their own MCP key, sees their own recent searches, and uses search and the graph. Sign-in stays GitHub for now.

- Store (`src/core/accounts.ts`): tables `mcp_keys` and `queries` in `accounts.sqlite`. A key is `dcf_` plus 32 random bytes; the file keeps its SHA-256 and the first 8 characters. At most ten keys and the newest 200 searches per person. Four tests, written first and seen failing: the file holds no key in clear, names and the limit, a key ends on revoke, disable and removal and a waiting account gets none, history order and trimming.
- Server: `/api/me/keys` (list, make, revoke), `/api/me/queries` (list, clear), `/mcp` accepts personal keys next to `DOCIFY_MCP_TOKENS` and exists whenever accounts are on. Six tests, written first and seen failing: the key is returned once and works until revoked; nobody lists or revokes another person's key and a waiting account gets 403; a search from the page and one through a key land in that person's history only; a member's key gets the source list without server paths; all keys of one person share one request limit; without accounts the routes answer 404 and `/mcp` stays off.
- `bun test`: 393 pass, 0 fail, 63 files. `bun run typecheck`: exit 0.
- Browser check on a scratch store with one prepared source and the stand-in for GitHub, administrator and member. Account is in the sidebar (⌥6) for both. New Key… keeps Create Key disabled until a name is typed, then shows the 47-character key once with the Claude Code command. A `docs_search` sent to `/mcp` with that key answered 200 and a changed key 401. After Refresh the key row read "Last used just now" and the search was listed as "Key Work laptop". Revoke… asks first, then the row is gone. The member saw none of the administrator's keys or searches, and the administrator got 404 revoking the member's key. Through the member's key `docs_sources` printed the folder name, not the path. Disabling the member turned her key's answer from 200 to 401, and re-enabling her left it at 401. Clear History… asks first and empties the list. At 420 px the picker lists Account and the page has no horizontal overflow. The log shows who made and revoked which key by name, never the key. No page errors.
- Not verified: the copy buttons (the clipboard was not read back), a real Claude Code client connecting with a personal key, and the items already listed above (real GitHub sign-in, a TLS proxy deployment, docker build).
- Left as it is, by choice: history is not shown to administrators; a search through a shared token is recorded for nobody; the Account list does not refresh by itself.

### Access list, same day

Administrators decide who gets in: a whole GitHub organization, or chosen people by GitHub login or by email. Everyone else waits for approval or is refused, as the administrator sets.

- Store (`src/core/accounts.ts`): table `access_rules` and the column `users.rule_id` in `accounts.sqlite`, plus the `outsiders` setting. At most 500 entries, ten of them organizations. Eight tests, written first and seen failing: a match by organization, login and verified email lets a person in as a member; a login entry belongs to the first GitHub account that used it; bad values, duplicates and the organization cap are refused; removing an entry suspends the people it let in and leaves hand-approved accounts; a person who no longer matches waits again at the next sign-in; a disabled account stays disabled; with outsiders refused a stranger gets no account; an accounts file from before this change still opens.
- GitHub helper (`src/http/github-oauth.ts`): asks for `read:org` only when the list has an organization and for `user:email` only when it has an address, and reads memberships and addresses only for scopes the person granted.
- Server: `/api/access` (read, set outsiders), `/api/access/rules` (add, remove), administrators only. Nine tests, written first and seen failing: an administrator edits the list and bad entries are refused at their field; sign-in asks GitHub only for what the list needs and the sign-in page is told; a member of a listed organization gets in at once while an invited one and a stranger wait; a person who does not grant the scope is not let in by that entry and GitHub is not asked; a verified address lets its owner in, an unverified one does not, and no address is kept; a refused stranger gets no account and is told why; removing an entry signs out the people it let in and ends their keys; when GitHub gives no answer about a membership nobody loses access; without accounts the routes answer 404. Five more tests cover the wording helpers of the web UI.
- `bun test`: 415 pass, 0 fail, 64 files. `bun run typecheck`: exit 0. After merging `main` at `ee889c9` (Graphify request and retry settings, no conflicts): 426 pass, 0 fail, 65 files, typecheck exit 0. After merging `main` at `cfd62b7` on 2026-11-15 (version 0.2.1, gzipped snapshots, `docify compress`, lazy page text; the one conflict was this file, both sides kept): 454 pass, 0 fail, 67 files, typecheck exit 0. `/api/raw/:id` now reads through `readSnapshotFile()` and is still a member route.
- Browser check on a scratch store with one prepared source and the stand-in for GitHub. Users shows the group Access list between the waiting accounts and the accounts. A bad organization name, a duplicate and a bad address are refused at the field with a sentence that says what to enter. With entries for an organization, a login and an address, the sign-in page said GitHub will ask for organization memberships and email addresses, and the stand-in saw the scope `read:org user:email`. Three people who matched landed in the app as members at once, and their rows named the entry that let them in; a fourth waited. Removing the organization asked first and named the consequence; the person it had let in was signed out and listed as waiting. With "Are refused" a stranger got no account and the sign-in page told them to ask an administrator. The log names every change and every admission. At 1280 px the pop-up, field and Add share one line; at 420 px there is no horizontal overflow. No page errors.
- Not verified: anything against the real GitHub. In particular that `read:org` is enough for `GET /user/memberships/orgs/{org}`, how an organization that restricts OAuth apps answers, and the consent screen. The GitHub documentation pages could not be opened here; the scope names come from search result snippets. In the browser, an organization GitHub does not answer for and a person who declines the scope were not exercised; only tests cover them.
- Left as it is, by choice: a session lasts 30 days, so a person who leaves the organization keeps access until their next sign-in unless an administrator disables the account; memberships are not rechecked in the background.

## 2026-11-14: total crawl size in megabytes

`maxTotalBytes` became `maxTotalMb` (whole megabytes, 1 MB = 1,000,000 bytes, 1 to 1000, default 50). The limit applied to a crawl is unchanged: 50 MB is the old 50,000,000 bytes.

- `bun run typecheck` and `bun test`: 306 pass, 0 fail.
- A `config.json` that still has `maxTotalBytes` is read as megabytes, rounded up; `maxTotalMb` wins when both are present; saving `maxTotalMb` removes the old key and saving any other key leaves it alone (`tests/config.test.ts`). A backup with the old key imports, and one with an invalid value is refused (`tests/backup.test.ts`).
- Prepare with the built-in crawler and two 0.6 MB pages: 1 MB fails with `crawl exceeded the 1 MB total size limit`, 2 MB activates. A source override stored in bytes still applies (`tests/per-source-crawler.test.ts`).
- Web UI in a browser against an isolated store whose `config.json` held `"maxTotalBytes": 120000000`: Settings > Web Crawling showed `Max total size 120 MB`; 1500 kept Save disabled; saving 80 wrote `{"maxTotalMb": 80}` and dropped the old key.
- Re-break checks, each file restored byte-identical (`cmp`): rounding down; ignoring the old key; keeping the old key on save; passing megabytes to the crawler as bytes; 1 MB as 1,048,576 bytes. Each made its own test fail.
- Not changed: per-source `options.crawl.maxTotalBytes` and `maxBytesPerPage` stay in bytes. Log sizes now use decimal units to match the setting.

## 2026-11-15: gzipped snapshot files

Prepare now stores raw HTML and every normalized copy gzipped, with `.gz` added to the stored path. Raw Markdown stays plain. The database schema, the recorded hashes (over the content) and the indexed text are unchanged, so an unchanged source is still skipped and keeps its plain files.

- `bun run typecheck` and `bun test`: 314 pass, 0 fail.
- New layout, `docs_open` with a heading, `/api/raw`, export and import, a store and a backup in the old plain layout, routes named like another page's gzipped file, a swapped or broken gzipped file (not served, not exported, backup refused), a local folder (`tests/snapshot-gzip.test.ts`).
- Re-break checks, each file restored identical: HTML kept plain; Markdown gzipped too; normalized kept plain; names ignoring the `.gz` and `.md.gz` forms; unpacked content not checked against the hash; no plain fallback for a name ending in `.gz`; never unpacking; `docs_open` ignoring the normalized file; `/api/raw` serving the stored bytes; backup comparing hashes of the stored bytes. Each made at least one test fail.
- Real data, on a copy of a store with 851 active documents in the old layout: export, import into an empty home, all 1702 snapshot files read with a matching hash, `docs_open` and `/api/raw` correct for one HTML document of each of five sources.
- Measured on that copy by gzipping the same files: 126.3 MB of active snapshot files become 23.7 MB (19%).
- `/api/raw` now returns 404 when the file no longer matches its recorded hash; before it sent whatever was on disk.
- Not verified: a full prepare of a real source with the new code (the tests prepare fixture sites). An older Docify cannot read a store or backup that holds gzipped files.
- Found, not fixed: export fails on a case-insensitive file system when one generation records two directories that differ only by case (`raw/human-interface-guidelines` and `raw/Human-Interface-Guidelines`). The same export fails on the code before this change.

## 2026-11-15: `docify compress` for stores prepared earlier

`docify compress` gzips the snapshot files of generations prepared before the change above: raw HTML and every normalized copy, for active and superseded generations. It runs under the lease on every source. Per file it checks the plain content against the recorded hash, writes the `.gz` beside it, reads that back, then updates the paths of the generation in one transaction and removes the plain files.

- `bun run typecheck` and `bun test`: 322 pass, 0 fail.
- A store rewritten to the old plain layout ends with exactly the files a fresh prepare writes; `docs_open` with a heading, `/api/raw`, export, import and an `unchanged` prepare still work; a second run does nothing. Superseded generations are done too and an old passage id still serves its own source. A changed file, a missing file and a taken `.gz` name (file or directory) are left untouched and reported. A run stopped after writing a `.gz`, or after the database update, is finished by the next run. A plain file another document points at, or one with other content, is never removed. A moved store is handled by its own files. Refused while a source prepares. The CLI prints the result and exits 1 when a file was left (`tests/snapshot-gzip.test.ts`).
- Re-break checks, each file restored identical: plain file not checked against its hash; raw Markdown gzipped too; plain files kept; database paths not updated; superseded generations skipped; an existing `.gz` overwritten; an existing `.gz` trusted without reading it; a leftover removed although another document owns it; a leftover removed without comparing content; leftovers kept; no lease; paths built from the stored `snapshot_dir`; exit code 0 with files left; skipped files not printed. Each made at least one test fail.
- Real data, on a copy of a store with 993 documents in active and superseded generations: 1834 files gzipped in 1.3 s, 138.7 MB to 23.8 MB (`du` of `snapshots/`: 142 MB to 33 MB), nothing skipped. Before and after, all 1986 snapshot files read with a matching hash; afterwards no HTML raw file and no normalized copy was plain, and the 152 raw Markdown files were. `docs_open` with a heading returned `ok` for an HTML document of three sources. A second run found nothing. The original store was not touched.
- Not verified: a run while another process serves the same store. A running server keeps answering, because readers accept both layouts, but a request that reads a file between the path update and the removal of the plain file is not covered by a test, so the guide says to stop the servers first.
- After merging `main` at `ee889c9` (ignore patterns, Graph tab search, Graphify settings): `bun run typecheck` clean, `bun test` 367 pass, 0 fail in 61 files, three runs in a row. The run before those had one failure, `graph timeout counts inactivity` in `tests/graph-timeout.test.ts`, a timing test that came with `main`; it passed alone three times and its code is not touched here. Conflicts: the two size limit errors in `collect.ts` keep the megabyte wording with `main`'s document path helpers, and this file keeps the sections of both sides. Settings > Web Crawling was opened again in a browser on a scratch store holding `"maxTotalBytes": 120000000`: the field read 120 with the unit MB, and saving 80 wrote `{"maxTotalMb": 80}`.

## 2026-11-15: Markdown exports from llms.txt and pages with lazy-loaded text

Three URL sources failed with `crawl exceeded` at the default 50 MB. One site lists its pages in `llm.txt` without `.md` and exports each as Markdown, but routes found in an index were fetched as HTML. The other site keeps the article in the data of a lazy Livewire component, so each page was 0.5 to 5 MB of component data and menu, and its normalized text was the menu alone. Now a route listed in an `llm.txt` / `llms.txt` index tries its `.md` export with the built-in crawler, and a page whose `<article>` is the text of a lazy component is stored as that text (`src/core/lazy-content.ts`), with only the stored bytes counted against the total limit. `normalize.ts` and `PIPELINE_VERSION` are unchanged, so no other source is rebuilt.

- `bun run typecheck` and `bun test`: 377 pass, 0 fail in 62 files.
- Index routes (`tests/llms.test.ts`): a route listed in `llm.txt` or `llms.txt` is collected from its export and fits a limit the HTML pages would exceed; a route ending in `/` or with an extension gets no probe; a missing export, an HTML answer and a failed request each fall back to the route; a rendering provider gets no probe. The scope, redirect and deduplication test for indexes and `tests/discovery.test.ts` pass unchanged.
- Lazy pages (`tests/lazy-content.test.ts`): an empty article beside a component that has not loaded is kept as the component's HTML, entities intact; the same page after the component loaded gives the same bytes; the page stays whole for an ordinary page, an article with other text, an empty article beside a loaded component, an article the component is a small part of, a component that is not lazy, a component without HTML, a page without an article and a snapshot that is not JSON. A crawl counts the kept bytes, still stops one byte under them, applies the per-page limit to the downloaded page, follows links found only in the menu and marks the page in the log. A prepared source is found by its article text, has no passage from the menu, preserves the kept document as its raw file and reads as `unchanged` on the next prepare.
- Re-break checks, each file restored identical, each made at least one test fail: index links get no probe; a rendering provider probes; the whole page kept; downloaded bytes counted; kept bytes not counted; links read from the kept text only; no log marker; an empty article beside a loaded component rewritten; a loaded article never rewritten; a component that is a small part of the article used; a component with other text used; markup spacing compared; a page without an article rewritten; a non-lazy component used; a string without HTML used; the first HTML string of a component used; the first component used; entities decoded twice; a broken snapshot throws; the page title dropped.
- Real sites, each prepared in an empty scratch store with the crawl settings of the failing source (199 pages, depth 3, default 50 MB), local embeddings, no graph. All three activated:

  | Source | Crawler | Downloaded | Counted and stored | Before this change |
  | --- | --- | --- | --- | --- |
  | `docs.openclaw.ai/llm.txt` | built-in | 3.6 MB | 3.6 MB, 199 Markdown pages | 55.6 MB, 197 HTML pages |
  | `samsungtizenos.com/docs/application/native` | Crawl4AI | 288.8 MB | 16.5 MB | 289.0 MB |
  | `samsungtizenos.com/docs/application/web` | Crawl4AI, `scanFullPage` | 128.9 MB | 16.5 MB | 129.9 MB |

  Each store has 199 documents with 199 different normalized texts (before, two different guide pages of the second site normalized to the same 151 KB of menu). Searches for text of the articles returned `ok` with the right page and heading on all three. With `scanFullPage` 192 of 199 pages came back with the component already loaded; in each of them the article contained the component's text whole, and that text was at least 76% of the article's.
- Not changed, seen on the second site: a code block inside a list item, quote or table is left as its placeholder text by `normalize.ts` (586 passages in the two scratch stores; also present in sources prepared earlier). Fixing it changes normalized output for every HTML source and needs a `PIPELINE_VERSION` bump, so it is not part of this change. Heading anchors of that site fall back to the slug of the title, because its permalink sits before the heading text.
- Not verified: Browserless against these sites; a Livewire site other than this one.

## 2026-11-15: malformed records in graph.json

Branch `fix-graph-malformed-edges` on `cfd62b7`, macOS, Bun 1.4.4. A prepare of a 873-document source on the hosted service ended with `NOT NULL constraint failed: graph_edges.src` after Graphify had written its graph.

- The `graph.json` of that run (18,362 nodes, 23,286 edges, 1,800 hyperedges) was read on the host. Two of the edges were malformed and nothing else: one is a node object placed in the edge list (no `source`, `target` or `relation`), one has `id` where `source` belongs. Four graphs of other sources in a local store had no such record, so this is occasional model output, not the format.
- Graphify 0.9.70 was read to see why they got through: `extract --no-cluster` writes the merged extraction after de-duplication only. Endpoint and member checks are in `build_from_json`, which that mode does not call.
- `tests/graph-view.test.ts`, "malformed records in graph.json are skipped and counted": the runner returns those two shapes plus an edge with a null target, an edge without a relation, a null edge, a node without a label, a hyperedge with a null first member and a hyperedge whose member list is a string. Before the change the prepare failed, with the same SQLite error once the node without a label was taken out. After it the prepare activates with `graphDropped: 8`, graph status `ok`, three nodes, two edges and the group of three.
- Re-break checks, the file restored byte-identical (SHA-256): the node check, the edge check, the hyperedge check, the member filter and the count were each switched off. All five made the test fail, two of them with the original SQLite error.
- The real `graph.json` was copied from the host and imported into a scratch store by the changed code through a runner that returns it: activated, 18,362 nodes, 31,357 edge rows (23,284 edges and 8,073 group rows), `graphDropped: 2`. The scratch store has one unrelated page, so this checks the import, not grounding or coverage.
- `bun test`: 378 pass, 0 fail in 62 files. `bun run typecheck`: exit 0.
- Not verified: a prepare of that source on the hosted service with this change (it needs a merge and a deploy), and whether the 12 documents without nodes fill in on a retry. `graphDropped` is in the generation stats and in Logs; the web UI does not show it.

## 2026-11-29: pause and continue a crawl

Branch `feat-crawl-pause-resume`, macOS, Bun 1.4.4. A crawl of a URL source now keeps the responses it received, so Pause, Ctrl+C, a server stop or a killed process does not lose the fetched pages, and `prepare --resume` continues from them. The checks below were run by four sessions. The controller session ran the ten suite runs, the browser checks, the terminal check and its own whole-suite runs of the last tree. The implementer session of the docs commit `8070157` ran the negative controls, on `00db064`, and the final gates of that commit. A later implementer session built the `docify sources` listing and ran its checks. The session that made the last commit of the branch ran the final gates of that tree.

- Final gates, as recorded. No run of the suite exited 0.
  - The docs commit `8070157`: `bun run typecheck` exit 0. `bun test` exit 1: 650 pass, 1 fail of 651 in 88 files, run by the implementer session of that commit, and again by the controller session at `8070157` with the same numbers. The one failure is `tests/document-polling.test.ts` "source progress polls preserve the document tree until the active generation changes".
  - The tree of the last commit (the same tree before the docs of the fix round were finished). Run by the implementer session that built the `docify sources` listing: `bun test` exit 1, 656 pass, 2 fail of 658 in 89 files; the failures are the polling test and `tests/graph-timeout.test.ts` "graph timeout counts inactivity, so a run that keeps reporting progress outlives it" ("graphify extract stopped after 0.5 s without output", `src/core/graph.ts:209`), which passed when run alone right after (2 pass, 0 fail). Run twice by the controller session: each `bun test` exit 1, 657 pass, 1 fail of 658 in 89 files, the failure being the polling test. Run by the session that made the last commit: `bun run typecheck` exit 0, and `bun test` exit 1, 657 pass, 1 fail of 658 in 89 files, the failure being the polling test. That run was made on the tree before the last edit of this bullet, and no test reads this file.
  - The tree of the commit that fixes the findings of the review of the whole branch (made on top of `b3f59cd`). Run by the implementer session of that commit: `bun run typecheck` exit 0. `bun test` run twice. Run 1: exit 1, 659 pass, 2 fail of 661 in 89 files; the failures were the polling test and `tests/graph-timeout.test.ts` "graph timeout counts inactivity, so a run that keeps reporting progress outlives it". Run 2, right after: exit 1, 660 pass, 1 fail of 661 in 89 files; the failure was the polling test, and the graph-timeout test passed. Both runs were made on the tree before the last edit of this bullet, and no test reads this file.
  - The polling test expects the page to poll `/api/sources`; #84 replaced polling with live updates. It fails the same way on `main` itself and is not changed here.
- Whole suite against `main`, run by the controller session: five back-to-back `bun test` runs of a clean `origin/main` at `aa80d23` gave 523 pass, 1 fail of 524 in 82 files four times (the polling test), and once 512 pass, 2 fail of 514. The second failure of that run was in `tests/backup.test.ts`: `SyntaxError: JSON Parse error: Unexpected identifier "x"` from `openaiPost` (`src/core/embed.ts:103`), thrown outside a test, which stopped the file (10 tests not run). Seen once in five runs of `main`, cause not investigated. The branch at `d6aa94d`, five full runs right after, gave 639 pass, 1 fail of 640 in 88 files each time, the failure being the polling test.
- Flaky tests seen during the build: `tests/graph-timeout.test.ts` "graph timeout counts inactivity" failed once in each of four full runs made by implementer sessions (three during the build, while other work ran on the machine, and one on the tree of the last commit) and in none of the thirteen full runs made by the controller session up to `b3f59cd` (the ten above, one at `8070157`, and two of the tree that became `b3f59cd`). The branch changes neither that test nor `src/core/graph.ts`, and this file already records the same failure on 2026-11-15. Cause not established. `tests/web-api.test.ts` "read accepts a token budget" failed once during the build and not again (19 runs with the change, 12 on the base, and the ten above).
- Tests cover: replay of saved entries so a continue asks the site only for missing pages and gives the same documents (`tests/crawl-resume.test.ts`); statuses that are recorded and the ones asked again; a held and a not held saved crawl (refusal of a plain prepare, restart, a scheduled refresh in `tests/refresh.test.ts`); no summary for an attempt that kept no document; a missing saved crawl, an unreadable summary and a damaged entry as different results (`tests/crawl-save.test.ts`, `tests/crawl-resume.test.ts`); a wrapper that passes every argument through while calls overlap (`tests/crawl-record.test.ts`); a crawl killed in collect and continued from another process (`tests/process.test.ts`); screenshot and PDF kept across a continue and a damaged artifact failing the continue (`tests/crawl4ai-artifact-integration.test.ts`); the Browserless continue and the `not_resumable` refusals for a changed crawler or wait setting (`tests/crawl-resume-providers.test.ts`); listing sources writes nothing (`tests/read-only.test.ts`); the 409 for a plain prepare in the web response, the pause route, the admin-only routes (`tests/web-api.test.ts`, `tests/accounts-web.test.ts`); an import moving `crawls/` aside (`tests/backup.test.ts`); the CLI, including the `docify sources` listing (`tests/cli-crawl.test.ts`, `tests/saved-crawls-render.test.ts`); the pure UI helpers (`tests/saved-crawl-ui.test.ts`).
- Negative controls, run by the implementer session on `00db064` and not rerun after the later fixes. 16 changes to the code were planned, and one broader mutation was added. For each one a named test was run alone and green, the one change was made (shown with `git diff -U0`), the test was run again and failed, the file was restored with `git checkout` and checked byte-identical with `cmp`, and the test was green again. All but one failed on an assertion about the broken rule: a recording fetcher that never reads an entry; `recoverInterrupted()` removing `crawls/`; every status recorded; a summary written at the first recorded entry instead of the first kept document; the refusal skipped in `prepare()`; a failure leaving the crawl held; the summary read error returned as null (in `tests/crawl-resume.test.ts`); an entry hash mismatch returned as null (in `tests/crawl-save.test.ts`); every entry read error returned as null (the broader mutation, in `tests/crawl-resume.test.ts`); artifacts not saved; a wrapper dropping the third argument; `savedCrawl()` writing the summary; the check in `startPrepare` removed (the response became 500, not 409); the pause route registered for members; an import not moving `crawls/` aside; a damaged artifact read as missing; a not held crawl refusing a plain prepare. The last one (`tests/refresh.test.ts`) failed by the 5000 ms timeout of the test ("this test timed out after 5000ms"), not by an assertion. The cause was read from the code by the controller and a reviewer and was not run: `refreshDueSources` in `src/core/refresh.ts` catches the `crawl_saved` refusal and logs it as a `Scheduled refresh:` warning, so no generation becomes active, and the test waits up to 10 s, which is longer than Bun's default 5 s test timeout. One attempt did not discriminate: a hash mismatch returned as null did not fail the test in `tests/crawl-resume.test.ts`, because that test damages the entry by truncating it; the test that flips a body byte does fail.
- Web UI in a browser, run by the controller session at `d6aa94d` (agent-browser, dark appearance): `docify serve` on a scratch store with no graph provider, a local site of 40 to 44 pages whose per-page delay could be changed while it ran, embeddings from a fake Ollama endpoint. Evidence: the accessibility tree, the page text, `/api/sources`, the site's request log and the source log; 19 screenshots, six read through a vision model because the controller cannot view images.
  - While collecting, "Pause" and "Cancel" are in one capsule. Cancel opens "Discard the saved pages?" with the page count; dismissing changes nothing; confirming stops the prepare and removes the saved crawl.
  - After Pause the status is "Paused" on the page and in the sidebar, with "Paused: 7 pages saved, crawl started just now", the exact time as its title, the button "Continue", the menu "Continue Without Graph", then "Start Over" and "Discard Saved Pages" in the destructive style. Both confirmations open and dismiss without change. Confirmed Discard removes the saved crawl. Confirmed Start Over crawls from the first page again.
  - Continue asked the site only for pages not saved: after a pause with 7 pages saved the site log shows p7 to p40 only, and the source log shows the saved pages answered in 1 ms each. The generation activated with 45 documents, `downloadedAt` equal to the start of the first attempt, and `crawls/` empty.
  - Restart: `kill -9` of the scratch `docify serve` and of its prepare worker with 31 pages saved. With no server running, `docify sources --json` reported the source stale ("interrupted: the preparing process exited before activation") and a held saved crawl of 31 pages. After `docify serve` was started again the page read "Paused: 31 pages saved" with "Continue". In 20 s nothing started by itself (no worker process, no request in the site log, the lease cleared, the 67 saved entries untouched). A plain prepare over it answered 409 `crawl_saved`. Continue asked the site only for p31 to p44.
  - A crawl that failed by itself (the site was stopped mid-crawl, ECONNREFUSED): the failure notice stays and gains "13 pages saved from the failed crawl", with the button "Continue".
  - An unreadable summary (`crawl.json` truncated by hand): a second notice "Saved pages cannot be read", the button "Start Over", the menu only "Discard Saved Pages" (this store had no index kept for a graph-only retry; the menu also shows the two "Retry Graph Only" items when one exists), a confirmation without a page count; confirming clears the saved crawl.
  - Second visit at `00db064`, after a review fix: with the cancel confirmation open over a crawl with 7 pages saved, the prepare was paused from outside (the pause route). Within 3 s the sheet was gone, the page read "Paused: 7 pages saved" with "Continue", and the saved pages were still on disk. For one saved page the sheet reads "Cancelling deletes the 1 page fetched so far. Pause keeps it."; confirming cancelled the prepare and removed the saved crawl.
- CLI in a real terminal, run by the controller session at `d6aa94d`: `docify prepare slow@1` against a site answering each page after 12 s, Ctrl+C with `crawl.json` at 7 pages. stderr, exact: `paused slow@1: 7 pages saved from a crawl started 2026-11-29T06:24:04.272Z`, `continue:   docify prepare slow@1 --resume`, `start over: docify prepare slow@1 --restart`, `error (cancelled): preparation cancelled`; exit code 1. A plain `docify prepare slow@1` after that: `error (crawl_saved): slow@1 has 7 saved pages from a crawl started 2026-11-29T06:24:04.272Z; continue it (prepare --resume) or start over (prepare --restart)`, exit code 1. `docify prepare slow@1 --resume` activated with 21 documents, exit code 0, and the site log after the pause holds requests for p7 to p20 only. Seen by accident: with a 20 s page delay, equal to the crawler's request timeout, the prepare failed by itself ("The operation timed out."); the saved crawl was then not held and the next plain prepare was not refused.
- `docify sources` listing of saved crawls, run by the session that built the listing, after the review (the CLI printed nothing about a saved crawl before). Tests: `tests/saved-crawls-render.test.ts` (6 unit tests: no saved crawl gives an empty string, a held crawl, one page in the singular, a not held crawl, an unreadable one, and the order of the lines) and the test "sources lists a saved crawl in text, not in json, and nothing without one" in `tests/cli-crawl.test.ts`, which runs `bun src/cli.ts sources` in a child process. Both were red against a stub that returned an empty string, then green (13 pass, 0 fail, exit 0, with `tests/cli-crawl.test.ts`). Two negative controls: in `src/core/search.ts` `saved.held` replaced by `true` failed "a saved crawl that does not hold the source says a plain prepare starts over" at `tests/saved-crawls-render.test.ts:38`, exit 1; in `src/cli.ts` the line that prints the block removed failed the CLI test at `tests/cli-crawl.test.ts:72` (`expect(text.out).toContain("Saved crawls:")`), exit 1. Each file was restored with `git checkout` and the diff checked empty. A hand run of `bun src/cli.ts sources` (exit 0) on a scratch store with a fixture site paused after one saved page printed, after the usual list, a blank line and `Saved crawls:` with `  site@1: paused, 1 page saved from a crawl started 2026-11-29T07:05:26.757Z; continue: docify prepare site@1 --resume; start over: docify prepare site@1 --restart; discard: docify discard site@1`. With `--json` the text `Saved crawls:` did not appear. This run went through a shell tool, not an interactive terminal.
  - A second hand run, by the controller session at `b3f59cd` on a scratch store whose `crawl.json` was written by hand, through a shell and not an interactive terminal. `docify sources` with no saved crawl printed the list only. Held: `  site@1: paused, 7 pages saved from a crawl started 2026-11-29T07:00:00.000Z; continue: docify prepare site@1 --resume; start over: docify prepare site@1 --restart; discard: docify discard site@1`. Not held: `  site@1: 1 page saved from a failed crawl started ...; continue: docify prepare site@1 --resume; a plain prepare starts over and deletes them` (the wording of the later fix says "deletes it" for one page). Unreadable: `  site@1: saved pages cannot be read; start over: docify prepare site@1 --restart; discard: docify discard site@1`. With `--json` there was no such text and the `savedCrawl` field was present. `docify discard site@1` run twice printed `discarded site@1`, then `nothing saved for site@1`; both exited 0 and `crawls/` was empty after.
- Review of the whole branch, made at `b3f59cd` against `origin/main` `aa80d23` by a model of the same family as the builders. It only read; it ran no tests. No Critical finding. Two Important findings, both sentences in `docs/guide.md` (the stop in the activate phase, and the menu of an unreadable saved crawl). The commit after it changes those two sentences, makes `checkSummary` in `src/core/crawl-save.ts` refuse a `startedAt` that is not the ISO text Docify writes, makes the not held line of `docify sources` say "deletes it" for one page, and corrects two comments. Left for later, as recorded: a source removed while the list is being read makes the whole list fail with `source_unknown` (the same happens on `main` through the graph-retry lookup); `removeSource` deletes the saved crawl after the database commit without a guard; members see that a crawl is paused (intended); and test-hygiene points.
- Found, not changed here: after a pause and a continue that ends `unchanged` (an update of a site whose pages equal the active generation), the saved crawl is removed and searches keep working, but the source page still reads "Last update stopped" with "preparation cancelled" or "interrupted", because the paused attempt's failed generation stays the newest one. `main` does the same after a cancel followed by an unchanged prepare (reproduced on `main` at `b43442c` for a local source). A first crawl cannot reach it. Fixing it needs a change to what the unchanged shortcut does with an earlier failed attempt.
- Not verified: in a browser, that Pause is absent in the graph phase and for a local source (helper tests only), light appearance, a narrow window, keyboard and VoiceOver use, a member session, and confirming at the instant the prepare ends (a function test only). The new `Saved crawls:` section of `docify sources` and `docify discard` were not read or run by a person in an interactive terminal; they were run through a shell (see above). Crawl4AI and Browserless were run against local fake services only, not a real one. The reviews of this branch were made by models of the same family as the ones that wrote it; no model of another family was reachable from this machine.

## 2026-11-30: no upper bound on the total crawl size

Branch `feat-unlimited-crawl-size` on `b43442c`, macOS, Bun 1.4.4. `maxTotalMb` had to be 1 to 1000; it now takes any whole number of 0 or more, and 0 means no total limit (`totalBytesLimit()` in `config.ts`). The per-page limit (`maxBytesPerPage`) and the 1 GB gunzip cap in `snapshot-file.ts`, which a single document never reaches, are unchanged.

- `tests/config.test.ts`: 0, 1001 and 1,000,000 are accepted; -1, 1.5 and text are refused; an old `maxTotalBytes` of 5,000,000,000 reads as 5000. `tests/web.test.ts`: `PUT /api/config` takes 5000 and 0, refuses -1.
- `tests/per-source-crawler.test.ts`: the same 1.2 MB crawl fails at `maxTotalMb: 1` and passes at 0. With `totalBytesLimit()` changed back to plain multiplication it fails with `crawl exceeded the 0 B total size limit`; the file was restored from a copy afterwards.
- `bun run typecheck`: exit 0. `bun test` after merging `main` at `8749785` (crawl pause and resume): 660 pass, 1 fail in 89 files. The failure, `source progress polls preserve the document tree until the active generation changes` in `tests/document-polling.test.ts`, fails the same way (`Expected: true, Received: false`) on unchanged `b43442c`.
- Not verified: the Settings field in a browser.

## 2026-11-30: legacy byte limit and the memory note for no total limit

Branch `fix/total-size-followups` on `9a7a3bb`. Follow-ups from a review of the change above.

- `legacyMaxTotalMb()` accepted `maxTotalBytes` up to `Number.MAX_SAFE_INTEGER`, which rounds up to one megabyte over `MAX_TOTAL_MB`, so `loadConfig` refused the file with an error about `maxTotalMb`, a key the file did not hold. The legacy value is now capped at `MAX_TOTAL_MB * BYTES_PER_MB`. `tests/config.test.ts` reads that value as `MAX_TOTAL_MB` and expects one byte more to fail with a `maxTotalBytes` message; before the fix it failed with `Received message: "maxTotalMb must be between 0 and 9007199254"`.
- The Settings hint, README and guide now say that with 0 a crawl is bounded only by `maxPages` and the 5 MB per-page limit, since every page stays in memory until the crawl ends.
- The entry of 2026-11-14 above still says "1 to 1000"; it records the range at that time.
