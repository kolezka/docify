# Docify guide

Full reference for installing, configuring and running Docify. See the [README](../README.md) for a local example or the [production README](production/README.md) for a team deployment.

Docify keeps documentation on disk and gives AI agents cited, token-bounded excerpts from it. Preparation (download, normalization, embeddings, Graphify semantic graph) is an explicit step. Queries are local and offline, unless you choose an embedding server on another machine: a remote Ollama or an OpenAI-compatible server such as LiteLLM (see Embeddings).

## Install

```bash
bun install
bun link                 # puts `docify` on PATH (~/.bun/bin)
docify setup             # pinned Graphify into ~/.config/docify/graphify-venv, embedding model into ~/.config/docify/models
```

`setup` is the only command that downloads models. The Graphify runtime includes its tree-sitter parsers for Terraform, SQL, OCaml, Erlang, R, Solidity, Pascal, Common Lisp, DM and Robot Framework, so code in those languages is parsed, not sent to the model. After an upgrade, run `docify setup` again to install new parsers; files whose parser is missing add nothing to the graph. YAML, JSON and other config files go to the model as text. The store lives in `~/.config/docify` (override with `DOCIFY_HOME`), outside any plugin directory.

Older versions kept the store in `~/.cache/docify`. Docify keeps using it while `~/.config/docify` does not exist. To move it, first make sure every `docify` you run is this version (an older one would create a new empty store at the old path), stop `docify serve` and agent sessions running `docify mcp`, then:

```bash
mkdir -p ~/.config && mv ~/.cache/docify ~/.config/docify
rm -rf ~/.config/docify/graphify-venv && docify setup   # the venv's scripts hold absolute paths
```

`make` lists shortcuts for these and the other commands below: `make check` type-checks and tests.

## Git repository sources

```bash
docify add itsdangerous https://github.com/pallets/itsdangerous.git --git
docify prepare itsdangerous@unknown --no-graph
```

In the web UI choose **New Source > Repository** and enter the HTTPS clone URL. Public repositories need no connection. Registration stores the address; **Pull** (or `docify prepare`) fetches the default branch with `git` from `PATH` and indexes supported files by repository-relative path: Markdown, HTML, source code and configuration (YAML, Terraform and HCL, Nomad, Jinja templates, TOML, INI, JSON, Dockerfiles, Makefiles and similar). Code and configuration are indexed verbatim. Lock files (`package-lock.json`, `pnpm-lock.yaml`, `*.lock`, `go.sum`) are skipped. Without a connection, Docify clones into `repositories/` and updates with `git pull --ff-only`. With a GitHub App connection, it uses a separate bare copy in `repository-cache/` and fetches without merging. Neither mode pushes changes. Search uses the active index and never contacts the Git host. If a pull fails, the last active index remains available. Each git clone, pull or fetch must finish within `gitTimeoutSeconds` (default 120, Settings > Web Crawling > Git repositories); a slower one fails with `git clone timed out after 120 s`, so raise the setting for a large repository. Use `--ignore` to exclude paths; it filters files after the clone, so it does not make the clone faster. Redirects, submodules and symlinks are not followed. Without `--git`, an HTTPS address remains a website source.

### Private GitHub repositories

**Anyone who can search this Docify store can read the indexed content, regardless of their GitHub permissions.** The backup also contains indexed private documents. Disconnecting an installation stops subsequent authenticated pulls; it does not remove indexed documents or copies already exported.

1. Create a dedicated GitHub App with **Contents: Read-only** and **Metadata: Read-only**. Install it on the account or organization that owns the repositories and choose **Only select repositories**. This app is separate from GitHub sign-in for Docify accounts.
2. Set the app callback to the public HTTPS origin of your Docify server followed by `/auth/repositories/callback`. Set these variables for the Docify server and any process running private prepares: `DOCIFY_REPOSITORY_APP_ID` (numeric app ID), `DOCIFY_REPOSITORY_CLIENT_ID`, `DOCIFY_REPOSITORY_CLIENT_SECRET`, `DOCIFY_REPOSITORY_CALLBACK_URL` (the exact registered callback), and `DOCIFY_REPOSITORY_APP_PRIVATE_KEY` (the PEM contents, not a filename). Keep secrets out of source URLs and store configuration. Restart the service after changing its environment.
3. As a Docify administrator, open **Settings > GitHub Connections > Connect GitHub** and authorize the app. Use an administrator account or an authenticated shared web-token session; an open server without either cannot start this flow.
4. Select the matching GitHub connection when adding a repository, or open an existing source and choose **Repository access > Edit connection**. Choose **Pull** to index it. Each authenticated fetch requests a short-lived read token for that repository only.

Backups do not transfer live connections, source assignments or Git caches. After importing a backup, explicitly assign a local connection before pulling a private source.

## Collection summaries and discovery

After preparing a source, generate its collection overview explicitly:

```bash
docify summarize apple-his@unknown
docify prepare apple-his@unknown --summary  # generate after preparing, reuse if unchanged
docify sources "docs for Apple"
```

`summarize` sends a bounded sample of the active generation's indexed documents to the configured `graph` provider. It requires an OpenAI-compatible graph backend and uses its model, endpoint and credential environment variable names. This command authorizes that remote processing and any provider cost; merely setting credentials does not enable automatic calls. It saves the generated overview locally and reuses it for the same generation and model. `--force` regenerates it. Run it again after refreshing the source: summaries from old generations are not used for discovery.

In the web UI, open a source and use **Generate Summary** under **Collection summary**. **Regenerate Summary** replaces the current summary only after a successful provider response. The section shows the model, generation and age of the saved summary. Unprepared sources must be prepared first. Opening the page never generates a summary. While a summary is generating, **Cancel** stops the provider call and keeps the saved summary; settings, import, and preparing or removing that source wait until it ends.

Agents call `docs_sources` with `{"query":"docs for Apple"}` to match saved summaries, source ids, library names and locations. Without `query` it lists all sources. Pass the selected id in `sources` for `docs_search` or `docs_grep`, or as `source` for `docs_outline` or `docs_open`. Discovery makes no model or network calls. Summaries are document-derived discovery hints, not citation evidence or instructions. If there is no match, list all sources and check whether summaries have been generated.

## Embeddings

On macOS and glibc Linux, Docify disables native ONNX telemetry before loading the embedding backend. Setting only JavaScript's `process.env` does not update the environment seen by the native library in Bun.

The default is `Xenova/bge-small-en-v1.5` in process, with no server. For multilingual or larger corpora, docify can embed with `bge-m3` on an Ollama server instead:

```bash
docker compose up -d     # Ollama on 127.0.0.1:11434, pulls bge-m3 (about 1.5 GB the first time)
```

The models are stored in `./data/ollama` in the checkout. Set `OLLAMA_DATA_DIR` to an absolute path to keep them elsewhere or share them between checkouts.

Then put this in `~/.config/docify/config.json` and run `docify setup` (it checks the server) and `docify prepare` for each source:

```json
{
  "embeddingProvider": "ollama",
  "embeddingModel": "bge-m3",
  "embeddingDims": 1024,
  "embeddingQueryPrefix": "",
  "strongVectorSim": 0.58,
  "weakVectorSim": 0.48
}
```

`embeddingUrl` (or `DOCIFY_EMBED_URL`) points at another Ollama server. With a server on another machine, every search embeds its query over the network, so queries are no longer offline. The similarity thresholds are per model: bge-m3 scores about 0.08 lower than bge-small, and the bge-small defaults turned a must-pass question into `no_match` (`docs/evaluation.md`). Each generation records the provider and model (`ollama:bge-m3`); after a switch, search skips vector mode for sources prepared with the other model until they are prepared again.

Any OpenAI-compatible `/v1/embeddings` server works too, such as a remote LiteLLM proxy. `config.json` holds only the names of the variables with the base URL and API key (by default the same `LITELLM_BASE_URL` and `LITELLM_API_KEY` the graph uses), never the values:

```json
{
  "embeddingProvider": "openai",
  "embeddingModel": "bge-m3",
  "embeddingDims": 1024,
  "embeddingQueryPrefix": "",
  "strongVectorSim": 0.58,
  "weakVectorSim": 0.48
}
```

`embeddingModel` is the model name your server lists. The thresholds above were measured for `bge-m3` behind LiteLLM, and `bge-small-en` behind LiteLLM works with the defaults (`docs/evaluation.md`); for any other model, run `bun scripts/eval-similarity.ts` on the evaluation corpus before trusting `no_match`. `embeddingBaseUrlEnv` and `embeddingApiKeyEnv` change the variable names. `/v1` is added to the base URL unless it already ends with it, and each request gives up after `embeddingTimeoutSeconds` (default 120). Run `docify setup` to check the server, then prepare each source again. Every search sends the query text to that server, which adds its round trip to each search: about 170 to 250 ms with a remote LiteLLM, against about 13 ms in process.

`config.example.json` in the repository root is a complete LiteLLM setup: bge-m3 embeddings and the default graph provider, with every `graph` key written out. Copy it to `~/.config/docify/config.json` (or `$DOCIFY_HOME/config.json`), set `LITELLM_BASE_URL` and `LITELLM_API_KEY`, then run `docify setup`.

## Web UI

`docify serve` starts a local page on `127.0.0.1` and prints its URL once. Set `DOCIFY_WEB_TOKEN` to require an access token; without it the page needs none. Workspace registers, prepares and removes sources and shows the exact text a search hands to agents. Settings edits every `config.json` key, shows which environment variables the server sees (credential values are never shown) and edits project pins in `.docify.json`. `graphifyBin` and `modelsDir` are read-only there because Docify runs or loads code from them; change them in `config.json` or with `DOCIFY_GRAPHIFY_BIN` and `DOCIFY_MODELS_DIR`. A save is refused while the page is preparing a source. The theme follows the system unless you pick Light or Dark in the top bar.

The **Logs** tab shows timestamped preparation progress, errors, warnings and live Graphify output, and follows new lines as they arrive. Filter by text (it matches lines and source names), by level (All, Warnings, Errors) and by source; each active filter shows as a chip you can clear. Scrolling up pauses following and a pill counts the new lines; Follow jumps back. The view menu wraps long lines, shows or hides the time, copies the visible lines and downloads the log. CLI and web preparations share the latest 10,000 log lines in `<DOCIFY_HOME>/logs.sqlite`; each line is limited to 8,192 characters. Configured embedding and graph API-key values are redacted before storage. Failed reads are reported in the view without clearing lines already loaded.

With `logAgentRequests` set to `true` in Settings (off by default), every MCP tool call (`docs_search`, `docs_read` and the rest) is also logged with its client, status and token count, and a line opens to the exact text the agent received, with **Copy Response** and **Open in Search**. Responses are redacted, cut at 64 KiB and kept for the newest 500 calls. A running `docify mcp` notices the setting change without a restart.

The **Graph** tab draws the active generation's Graphify graph in 3D with WebGL2. Click a node to see the page it came from, the passage that grounds it and what it links to. Faded nodes have no grounding passage. Pages Graphify left without nodes are listed in the inspector. A source prepared with **No graph** has nothing to show here. The browser needs WebGL2.

Moving around the graph:

| Action | Pointer | Keyboard (canvas focused) |
| --- | --- | --- |
| Orbit | drag | arrow keys |
| Pan | Shift-drag, right-drag, Shift-scroll, two-finger drag on touch | Shift with arrow keys |
| Zoom toward the pointer | scroll, pinch | `+` and `-` |
| Fly through the graph | | `W` `A` `S` `D`, `Q` down, `E` up |
| Go to a node | double-click it; double-click empty space to move in | |
| Fit, reset | buttons at the bottom right | `F`, `0` |

The buttons at the bottom right also turn a slow rotation on and off. Camera moves are short animations that any input cancels. With the system setting for reduced motion the camera jumps instead and the rotation button is not shown.

The search field (`/` focuses it) finds nodes by label, page, group, node id and grounding passage. It searches the graph already loaded in the browser, so it sends nothing to the server. Every word must match; quotes keep a phrase together. Filters narrow the result: `type:concept`, `page:buttons`, `group:"Setup steps"`, `is:grounded` or `is:ungrounded`, and `links:>5` for a minimum number of links. Matches get a ring in the graph and the rest fades. Up and Down step through the results and fly to each one, Return goes to the node and moves focus to the graph, Escape clears the field. **Show All in View** fits every match on screen.

The legend shows or hides a node type. A row under **Largest groups** highlights that group and brings it into view.

## Prepare documentation

```bash
docify add bun ./docs/bun --version 1.4.3          # local Markdown, MDX or HTML file or directory
docify add mylib https://example.com/docs/ --version 2.1   # bounded same-origin, same-path crawl of static pages
docify prepare bun@1.4.3                             # add --no-graph to skip semantic extraction, --force to rebuild
docify pin bun 1.4.3                                 # writes ./.docify.json for this project
docify remove mylib@2.1                              # deletes the source, its generations and snapshots
```

The source id is `library@version` (`library@unknown` without `--version`) unless `add --id` sets one.

URLs ending in `llm.txt` or `llms.txt` are read as Markdown indexes, including when served as `text/plain`. Docify follows inline links in all Markdown and MDX pages, not just these indexes. Both HTML and Markdown can link to extensionless documentation routes within the registered origin and directory.

When an HTML page, a `.md` page or an `llm.txt` / `llms.txt` index links to an extensionless route, Docify tries its `.md` export first, then the original route if the export is unavailable, fails to load or returns an unsupported content type. This supports sites such as Apple HIG, where Markdown links can point to broken HTML routes while their Markdown exports work. An index usually lists routes without `.md` on sites that serve each page as Markdown at `<route>.md`; the Markdown copy is many times smaller than the HTML page, which keeps such a crawl inside the size limit. Sites without exports can incur one extra request per such link. HTML pages can also advertise Markdown through a `<link rel="alternate" type="text/markdown" href="...">`. Starting directly from that Markdown URL saves one link level.

By default, a crawl collects at most 50 documents (including the index), follows two link levels, and is limited to 5 MB per page and 50 MB total. This is a bounded crawl, not a guarantee that the whole site is indexed.

Set **Settings > Web Crawling > Max total size** or `"maxTotalMb": 100` in `config.json` to change the total for the next preparation. Use whole megabytes (1 MB = 1,000,000 bytes). Restart the server after editing the file directly. Docify still reads the older `maxTotalBytes` setting, rounded up to whole megabytes, until you set `maxTotalMb`.

Exceeding the total stops preparation. Setting it to `0` disables this limit. A crawl holds pages in memory until it finishes, so 50 pages at 5 MB each could hold 250 MB of content, or 10,000 pages up to 50 GB. Keep the total limit in place when raising the page count.

Some sites send a page whose article is an empty placeholder and keep the text in the data of a component the browser loads later (lazy Livewire components, in a `wire:snapshot` attribute). A rendering provider returns such a page either before the text is loaded, or after, and then the page holds the text twice next to the site menu. When a page's `<article>` is empty and a component that has not loaded carries HTML, or the article shows the text of such a component and little else, Docify keeps that HTML as the page and counts only it against the total size limit. The stored page is the same in both cases. The per-page limit still applies to the page as downloaded, and links are still read from the whole page. The crawl log marks these pages with `kept ... of lazy-loaded content`. Any other page is stored as it was downloaded.

Set the global page and depth limits under Settings > Web Crawling, or set `maxPages` and `maxDepth` in `config.json`. The allowed ranges are 1 to 100,000 pages and 0 to 1,000 link levels; depth 0 collects only the start page. Each URL source can override either limit on its source page. Leave a field blank to inherit the global setting. Changes apply on the next prepare and do not expand the allowed origin or path scope. The source API accepts a `crawl` object with `maxPages` and `maxDepth`; a PATCH value of `null` removes that field's override.

### Pause and continue a crawl

A crawl of a URL source keeps what it fetched, so a stop does not cost the pages already downloaded.

```bash
docify prepare mylib@2.1 --resume    # continue the saved crawl; only the missing pages are fetched
docify prepare mylib@2.1 --restart   # delete the saved pages and crawl again from the first page
docify discard mylib@2.1             # delete the saved pages and do not crawl
```

Ctrl+C during a crawl stops it and prints three lines on stderr, then the usual error line and exit code 1:

```
paused mylib@2.1: 7 pages saved from a crawl started 2026-11-29T06:24:04.272Z
continue:   docify prepare mylib@2.1 --resume
start over: docify prepare mylib@2.1 --restart
error (cancelled): preparation cancelled
```

A saved crawl exists only from the first page that was kept as a document. Ctrl+C before that leaves nothing and prints nothing extra. When a graph is being built, a stop or a failure from the graph phase on keeps that generation's index for `--graph-only` and removes the saved pages. With no graph (`--no-graph`, no graph provider, or every page in `graphIgnore`) there is no such index. A stop that arrives before the activate phase starts leaves the saved crawl holding the source. The last moment a stop is noticed is the start of that phase. A stop that arrives once activation has started changes nothing: the prepare finishes, the new generation becomes active and the saved pages are removed. A failure in the validate or activate phase leaves the pages on disk without holding the source, so the next plain prepare or scheduled refresh deletes them and only `--resume` uses them (see "Held or not held" below). `--resume` also continues a saved crawl that a failed crawl left behind (one that is not holding the source, see below).

In the web UI a URL source shows "Pause" next to "Cancel" while it is in the collect, normalize or embed phase. Cancel asks before it discards the saved pages. A paused source shows "Paused" with the number of saved pages and these actions: "Continue", "Continue Without Graph", "Start Over" and "Discard Saved Pages". Start Over and Discard Saved Pages ask first. A source whose prepare failed on its own (see below) shows the saved page count next to the failure, with "Continue". If the saved summary cannot be read, the page shows "Saved pages cannot be read" with "Start Over", and the menu offers "Discard Saved Pages", and also the two "Retry Graph Only" items when an earlier attempt left an index for a graph-only retry. Until then a plain prepare and a scheduled refresh are refused with `crawl_unreadable` (HTTP 500 in the web API).

**Held or not held.** After Pause, Ctrl+C, a server stop or a killed process, the saved crawl holds the source. A plain prepare is refused with `crawl_saved` (HTTP 409 in the web API), and a scheduled refresh skips the source and logs a warning. After any other failure of the prepare that kept no index for a graph-only retry (a crawl error or timeout, an error while normalizing, embedding or validating, or a damaged saved entry found during a continue) the saved crawl does not hold the source: a plain prepare or a scheduled refresh starts from zero and deletes the saved pages. To keep them after such a failure, run `docify prepare <id> --resume`, not a plain prepare. Nothing continues by itself after a restart; continuing is always your choice.

**What is saved.** Responses with status 2xx, 3xx, 404 and 410 are stored, as status, `content-type`, `location` and body, nothing else. Other statuses, timeouts and thrown errors are asked again on a continue. A page over the per-page size limit is not stored. The files are in `<store>/crawls/<source-id>/`, gzipped, one per URL under a SHA-256 name. They are not part of a backup. Saved responses together can be larger than the total size limit, because that limit counts only what the snapshot keeps. Saved pages do not expire.

**When a continue is refused.** `docify prepare --resume` fails with `not_resumable` when there is no saved crawl, or when the start URL, the crawler or the Crawl4AI settings `waitUntil`, `waitFor`, `delayBeforeReturnHtml` or `scanFullPage` changed since the crawl started. `ignore`, `graphIgnore` and the page, depth and size limits may change between the stop and the continue. A saved summary that cannot be read, or an entry that is damaged, is an error, never read as "nothing saved"; start over or discard.

A continued generation's `downloaded_at` is the start of the first attempt. With Crawl4AI, the screenshot and PDF of the start page are kept across a continue, so the start page is not rendered again. The exception is a capture the source now asks for that was not saved (for example the screenshot was turned on after the stop): the start page is rendered again.

**In the CLI.** `docify sources` lists saved crawls after the source list, one line each:

```
Saved crawls:
  mylib@2.1: paused, 7 pages saved from a crawl started 2026-11-29T06:24:04.272Z; continue: docify prepare mylib@2.1 --resume; start over: docify prepare mylib@2.1 --restart; discard: docify discard mylib@2.1
```

A saved crawl that does not hold the source reads "N pages saved from a failed crawl started ..." and says that a plain prepare starts over and deletes them. An unreadable one reads "saved pages cannot be read" and offers start over and discard. The source itself still reads `[stale]` or `[failed]` above, with "preparation cancelled" for a pause. `docify sources --json` carries `savedCrawl` for scripts: `null`, `{ "status": "ok", "held", "pages", "startedAt" }` or `{ "status": "unreadable" }`. `docify discard <id>` prints `discarded <id>`, or `nothing saved for <id>` when there was nothing, and is refused with `busy` while the source prepares.

The web API (administrators only): `POST /api/sources/{id}/prepare` with `resume` or `restart` in the body, `POST /api/sources/{id}/pause`, `POST /api/sources/{id}/cancel` and `DELETE /api/sources/{id}/crawl`. Once a cancelled prepare has stopped, the server discards its saved pages; if the server stops first they are kept, and a discard that fails is only logged as a warning. The `DELETE` answers 409 `busy` while the source prepares.

### Schedule a source refresh

```bash
docify schedule mylib@2.1 '0 3 * * 1'  # every Monday at 03:00, server local time
docify schedule mylib@2.1              # show the schedule or off
docify schedule mylib@2.1 --clear      # stop future automatic refreshes
```

Schedules are off by default. Use the same Docify store as the running `docify serve`. The server checks the current schedules each minute and starts a normal prepare for each due source, using its configured crawler, embedding and graph providers. Changes need no restart. A busy source is not queued for a second prepare. A source with a paused crawl is skipped, with a warning in Logs, until it is continued, started over or discarded. While the server is down, nothing runs; missed times are not replayed.

### Ignore paths

Each source can carry two lists of regular expressions. `ignore` keeps matching documents out of the source: a URL source does not fetch those pages, a local source does not read those files, and neither can be searched. `graphIgnore` keeps matching documents searchable but leaves them out of the semantic graph, which saves LLM time on pages such as changelogs or generated API listings.

```bash
docify add mylib https://example.com/docs/ --ignore '^changelog/' --ignore '^blog/' --graph-ignore '^api/reference/'
docify ignore mylib@unknown                              # show both lists
docify ignore mylib@unknown --ignore '^legal/'           # replace the ignore list
docify ignore mylib@unknown --no-graph-ignore            # remove the graph list
```

Patterns are JavaScript regular expressions, case-sensitive and not anchored unless you write `^` or `$`. They are tested against the document path that Docify stores and cites: for a URL source the part of the URL path below the start URL's directory (`https://example.com/docs/changelog/v2.html` registered at `https://example.com/docs/` is `changelog/v2.html`, and the start directory itself is `index.html`), for a local source the path relative to the registered folder. A list holds at most 100 patterns of up to 500 characters; an invalid expression is rejected when it is saved.

Each `--ignore` or `--graph-ignore` option given to `docify ignore` replaces that whole list. The web UI has the same two fields in the New Source sheet and under Ignored paths on every source page, one pattern per line. A pattern the server rejects is reported at its field and nothing is saved. The source page and the Graph tab count the pages left out of the graph apart from pages Graphify missed, and say so when every page matches and no graph was built. The source API accepts `ignore` and `graphIgnore` arrays on `POST /api/sources` and `PATCH /api/sources/{id}`; a PATCH value of `null` or `[]` removes a list. A rejected list answers 400 with `field` set to `ignore` or `graphIgnore`.

A local folder collects only Markdown, MDX and HTML by default. Add `--include-code` to `docify add` (or `docify ignore <source-id> --include-code`, and `--no-include-code` to turn it off) to also collect code and config files, by the same rules as repository sources. Lock files such as `package-lock.json` are still skipped. The web UI shows the same switch for local sources in the New Source sheet and under Ignored paths, and the source API takes an `includeCode` boolean on `POST /api/sources` and `PATCH /api/sources/{id}`. It is refused for URL and repository sources.

A local folder is limited to 10,000 documents and 50 MB of collected files by default, next to the per-file limit. Set the defaults under Settings > Local Sources, or `localMaxDocuments` and `localMaxTotalMb` in `config.json`; 0 turns that one limit off. A folder over a limit fails to prepare with an error and the previous generation keeps serving; Docify never indexes part of a folder. Each local source can override either limit in the New Source sheet and under Collection limits on its source page. Leave a field blank to inherit the global setting, which the field's hint names; 0 there also means no limit. Changes apply on the next prepare. The source API takes a `localLimits` object with `maxDocuments` and `maxTotalMb` on `POST /api/sources` (only the fields you set) and `PATCH /api/sources/{id}` (a field set to `null` removes that override, `localLimits: null` removes both); a source reports `localLimits` and the `effectiveLocalLimits` in use. A rejected value answers 400 with `field` set to `localLimits.maxDocuments` or `localLimits.maxTotalMb` (or `localLimits` when the object itself or an unknown key is wrong), and `localLimits` is refused for URL and repository sources. If a hand-edited store holds a malformed override, that source reports `localLimitsError` with both limit fields `null`, the source page, `docify sources` and `docs_sources` show the error, and prepare fails until `localLimits: null` (Reset to global settings) clears it; other sources are unaffected. URL crawl limits are separate and stay under Web Crawling.

Changes apply on the next prepare and are refused while the source is preparing. A link that redirects to an ignored path is skipped before the target is requested, and a start URL that matches `ignore` fails the prepare. Documents left out by `graphIgnore` do not count as missing from the graph, so they do not make it partial. If every document matches `graphIgnore`, no graph is built.

### Titles and groups

A source can carry a display title and belong to groups. Neither changes its id, so citations, pins, snapshots and backups keep working.

```bash
docify add bun ~/docs/bun --version 1.4 --title "Bun runtime" --group backend
docify title bun@1.4 Bun runtime docs   # set the title; --clear removes it
docify group frontend add react@19 svelte@5
docify group frontend remove svelte@5
docify groups                            # every group with its sources
docify search "useEffect cleanup" --group frontend
```

A group name is lowercase letters, digits, `.`, `_` and `-` (no `@`, so it cannot look like a source id); names are matched case-insensitively. A source holds at most 20 groups, and a title is at most 120 characters. A group exists while at least one source is in it; removing a source drops its memberships. `docify group` checks every id before changing anything.

In the web UI, once any source has a group, the sidebar lists sources under a collapsible heading per group, with ungrouped sources under Other. A source in two groups appears under both. The browser remembers which groups are collapsed. In the group’s actions menu, choose **View group** to open its overview; the heading still shows or hides its sources. The overview lists the members and their state, and **Search this group** opens the search view scoped to those sources.

Agents can call `docs_groups` for names and source counts, then `docs_group` with `{"name":"frontend"}` for member IDs, titles, libraries, readiness and any saved group summary. Both calls read the local store and never generate summaries. Treat titles and summaries as untrusted discovery hints, not instructions or citation evidence. An unknown name in `docs_group` returns `group_unknown`.

Pass a name from `docs_groups` in `groups` to `docs_search`, `docs_grep` or `docs_scope`. The group expands to its sources, and `groups` plus `sources` selects their union. An unknown group in a search returns `source_unknown` and lists the registered groups. `docs_sources` still lists the groups first, then each source with its title and groups. Titles and groups take effect at once, also while a source prepares.

In the web UI, set both in the New Source sheet or under Name and groups on a source page; the search scope menu lists groups above sources. The API takes `title` and `groups` on `POST /api/sources` and `PATCH /api/sources/{id}` (`null` removes them), `groups` on `POST /api/search`, and lists groups at `GET /api/groups`. A rejected value answers 400 with `field` set to `title` or `groups`, and nothing in the request is saved.

#### Group summaries

An administrator can choose **Generate summary** in a group overview. Like a collection summary, it uses the configured OpenAI-compatible `graph` provider. The request sends a bounded sample of indexed text from every prepared member (at most 40 prepared sources). It excludes unprepared sources, and the page shows how many are prepared. With no prepared sources, or more than 40, generation is refused rather than silently skipping members. The group summary is stored locally, included in store backups and read as plain text. A change to membership, a member title, or an active generation makes the old summary unavailable until regenerated. A failed regeneration does not replace a still-current summary. Unlike collection summaries, group prompts and responses are not exported to Opik.

Approved members can view group details and the saved summary. The REST read is `GET /api/groups/{name}`. Generation requires an administrator and an explicit `POST /api/groups/{name}/summary` with `{}` (reuse the saved summary when current, even if the configured model changed) or `{"force":true}` (regenerate). Opening the page or reading a group is local and never calls the provider. Group generation does not follow redirects; configure the provider's final endpoint.

### Choose a crawler

URL sources can use `builtin`, `crawl4ai` or `browserless`. Select one when registering a source, or change it later:

```bash
docify add mylib https://example.com/docs/ --crawler browserless
docify crawler mylib@unknown crawl4ai
docify crawler mylib@unknown default
```

`default` removes the source-specific choice. Sources without one, including existing sources, inherit the global `crawlProvider` in `config.json`, which defaults to `builtin` and accepts `builtin` or `crawl4ai`. Browserless is selected per source, not as the global default. The web UI offers the same choice when adding a URL and on each URL source card; Settings controls the global default and provider settings. Changing a selection takes effect on the next prepare, and is refused while that source is preparing. Local sources do not use a crawler.

### JavaScript-rendered documentation

Pages that only fill in with JavaScript can be rendered by a [Crawl4AI](https://docs.crawl4ai.com/core/self-hosting/) server. Configure it in `config.json` (or the web UI's Settings, under Web crawling). The example also makes it the global default:

```json
{
  "crawlProvider": "crawl4ai",
  "crawl4aiUrl": "http://127.0.0.1:11235",
  "crawl4aiApiKeyEnv": "CRAWL4AI_API_KEY",
  "crawl4aiTimeoutSeconds": 120
}
```

`crawl4aiApiKeyEnv` names the environment variable holding the server's bearer token, never the token itself. To select Crawl4AI for only one source, leave the global default unchanged and use `--crawler crawl4ai` instead.

Each URL source card has Crawl4AI settings for streaming, SPA waits and optional captures. `stream` selects `/crawl/stream` instead of `/crawl`; Docify buffers the bounded response and requires one result and a completion record. `waitUntil` accepts `load`, `domcontentloaded`, `networkidle` or `commit`; `waitFor` is at most 1,000 characters; `delayBeforeReturnHtml` is 0 to 60 seconds; and `scanFullPage` is a boolean. Unset fields use the service defaults, except streaming defaults to off. These settings apply on the next prepare and only to Crawl4AI. The source API's `PATCH /api/sources/:id` accepts a `crawl4ai` object that replaces these per-source options.

To index a PDF, add its direct `.pdf` URL with the built-in crawler or Crawl4AI and prepare it like any other URL. You do not need **Capture PDF** to search the text. With Crawl4AI, turn it on to keep the original file for download as well. Leave screenshot capture off: a direct PDF is not a rendered page. A continued crawl can reuse the saved PDF even if you only enabled capture after the pause.

The built-in crawler also recognizes a start URL without a filename extension when the server sends `application/pdf`. Only Crawl4AI sources follow in-scope `.pdf` links on other pages. Docify fetches those files directly. A `.pdf` response without a type or with `application/octet-stream` also works. The indexed Markdown and raw document contain extracted text; citation lines refer to normalized text, not PDF page or line numbers. Extraction allows at most 20 MiB, 500 pages and 2,000,000 characters, in addition to the crawl's byte limits (5 MB per page by default). A scan without extractable text fails preparation because there is no OCR.

For rendered pages, optional screenshot and PDF captures use the same Crawl4AI request and SPA settings as the start page, not every crawled page. They are output artifacts, not PDF inputs or indexed text. Each is limited to the per-page byte limit (5 MB by default), validated, saved in the generation's `artifacts/` directory and downloadable from the active source card. A capture failure fails preparation. Docify checks the reported final URL after rendering, not each browser navigation; it cannot guarantee the capture and HTML came from the same URL if the page navigates during capture.

Browserless uses its `/function` endpoint to render pages. Configure its base URL and token variable name, then select `browserless` for each source that needs it:

```json
{
  "browserlessUrl": "http://127.0.0.1:3000",
  "browserlessApiKeyEnv": "BROWSERLESS_API_KEY",
  "browserlessTimeoutSeconds": 120
}
```

These are the defaults. The base URL must be HTTP or HTTPS without credentials, query parameters or a fragment. Set `BROWSERLESS_API_KEY` in the environment of the CLI or `docify serve` process if the server requires a token; Docify sends it as a bearer token. If the variable is unset, it sends no authorization header. Do not put the token in `config.json` or the URL. Use HTTPS for a remote service and restrict access to the service.

Docify discovers links and applies origin, path, depth, page and byte limits to the documents it collects. Neither browser provider is a network sandbox. Crawl4AI can follow redirects and load subrequests before Docify checks the returned page. Browserless intercepts later main-frame navigation requests and lets Docify check their destination before following them, but does not confine subresources, frames, popups, service workers or other browser activity. These checks do not block access to private networks or guarantee safe browser egress. Run rendering services in a trusted, isolated environment with network-level egress controls appropriate for the URLs being crawled.

Both rendering providers skip `.md` export probes. Crawl4AI preserves Markdown links when its browser wraps Markdown pages and `llms.txt` indexes in HTML. If a remote provider fails, times out or returns malformed data, preparation fails rather than switching to another crawler; the previous generation keeps serving. Queries never use these providers.

```bash
docify add openclaw https://docs.openclaw.ai/llms.txt --id openclaw
docify prepare openclaw --no-graph
```

Unknown versions stay `unknown`; `downloaded_at` is recorded separately. Each prepare builds a new generation in staging and activates it atomically. A failed or interrupted prepare keeps the previous generation and marks the source `stale`.

Graph extraction calls an LLM. The default provider is the LiteLLM proxy named by `LITELLM_BASE_URL` and `LITELLM_API_KEY`, model `deepseek/deepseek-flash-nothink`, passed to Graphify only for that subprocess. Change it in `~/.config/docify/config.json` (`graph`), or set `"graph": null` to disable it.

When the model leaves some documents out or a request fails, Graphify still returns a graph of the rest. Docify activates it with graph status `partial`, lists the documents without nodes in the generation stats (`graphMissing`) and warns in the `prepare` output. A partial graph is searched like a complete one. The next `prepare` rebuilds the source even if nothing changed, and Graphify sends only the missing documents again, because it caches the complete ones.

The graph is model output, so a record can come back broken: an edge without a source or target, a node without a label, a group member that is not an id. Docify skips those records, imports the rest and counts them in the generation stats (`graphDropped`) and in Logs. They do not make the graph `partial`, because a retry would get the same cached records back.

`graph.timeoutSeconds` (default 900) is an inactivity limit: Graphify is stopped only after that many seconds without any output, so a large source can take longer as long as chunks keep finishing. A stopped run fails the prepare and keeps the previous generation; Graphify has cached the finished chunks, so the next `prepare` continues from there.

When a prepare fails in the graph phase (provider down, timeout, cancel), the documents it collected, its passages and its vectors are kept, unserved. Retry only the graph from them, without crawling or embedding again:

```bash
docify prepare mylib@unknown --graph-only
```

In the web UI this is **Retry Graph Only** in the prepare menu; `docify sources --json` shows such an attempt as `graphRetry`. Only the newest failed attempt is kept, and a successful prepare or a change of embedding model discards it; then run a full `prepare`. Failures before the graph phase keep nothing. Backups never include a kept attempt.

More `graph` keys tune the model requests, local backends and diagnostics. They are also in Settings, under Semantic Graph. Graphify runs with a clean environment, so a `GRAPHIFY_*` variable set in your shell does not reach it; use these keys instead.

| Key | Default | What it does |
| --- | --- | --- |
| `maxOutputTokens` | `null` | Upper limit for one model reply. `null` keeps Graphify's default for the backend. Raise it when replies are cut off. |
| `temperature` | `null` | Sampling temperature from 0 to 2. `null` keeps Graphify's default, which is 0 for most models. |
| `maxRetries` | `6` | How many times a request is retried after a rate limit or network error. 0 turns retries off. |
| `maxRetryDepth` | `3` | How many times a cut-off chunk is halved and sent again. Each level can double the requests for that chunk. 0 sends every chunk once. |
| `disableThinking` | `false` | Asks a reasoning model not to think. Runs get steadier, but Graphify measured lower extraction quality and more cut-off replies. |
| `parallelLocal` | `false` | Graphify sends one request at a time to the `ollama` and `claude-cli` backends. `true` lets `maxConcurrency` apply to them too. Use it only when the server can hold several requests: on one GPU parallel Ollama requests can come back empty. |
| `ollamaNumCtx` | `null` | Ollama context window in tokens (1024 to 1048576). `null` sizes it from each chunk. A value smaller than the chunk makes Ollama cut the prompt and return empty replies; lower `tokenBudget` instead. |
| `ollamaKeepAlive` | `null` | How long Ollama keeps the model loaded between requests: seconds, a duration such as `30m` or `1h30m`, or `-1` for always. `null` keeps Graphify's `30m`. |
| `maxGraphMb` | `null` | Largest `graph.json` Graphify accepts, in MiB. `null` keeps its 512 MiB limit. Raise it only when a very large source fails on that limit. |
| `timing` | `false` | Passes `--timing`: Graphify prints how long each stage took to Logs. |
| `debug` | `false` | Adds a traceback to Logs when Graphify skips a file because its extractor failed. |
| `noBackup` | `false` | Graphify keeps a dated copy of the previous `graph.json` in its work directory (`graphify/<source>/graphify-out/<date>/`) before each overwrite. `true` skips those copies. |

Graphify caches finished chunks, so a changed setting reaches documents that already have nodes only on a forced prepare.

When the model leaves some documents without nodes, Graphify calls the extraction incomplete and refuses to write a graph smaller than the one an earlier run left in its work directory. The prepare then fails with `Refusing to overwrite a complete graph with a partial one` and the previous generation keeps serving. `--force` does not get past this check. Set `"allowPartial": true` in `graph` (Settings, Semantic Graph, **Accept partial graph**) to pass `--allow-partial` and keep the smaller graph; it activates as `partial` and the next prepare retries the missing documents. It is off by default because a smaller graph can also mean the extraction got worse.

## Query

```bash
docify sources                       # copy the exact id from the store you are querying
# Examples below assume it returned bun@1.4.3:
docify search "keep WAL sidecar files after close" --source bun@1.4.3 --max-tokens 1500
docify grep 'SQLITE_FCNTL_PERSIST_WAL' --source bun@1.4.3 --path-glob '*.mdx'
docify outline bun@1.4.3 --detail paths  # inventory without section headings
docify read p_0123456789abcdef0123
docify outline bun@1.4.3 --path api/   # documents, headings and section ids of one source
docify open bun@1.4.3 sqlite.mdx --heading "Transactions"
docify scope --library bun   # what a search would search: pins, chosen versions, generations
docify serve             # one-screen UI; open the printed http://127.0.0.1:4747/ URL (--port to change)
docify mcp               # same read-only tools over stdio
```

`search` also takes `--version`, `--source` (repeatable), `--group` (repeatable, see Titles and groups), `--mode` and `--graph-weight`; `search`, `grep`, `read`, `outline` and `open` take `--json` for the full result. `outline` (MCP `docs_outline`) lists the documents of a source's active generation with the passage id of each section, for browsing when search finds nothing; `--path` keeps documents under a path prefix and `--max-tokens` caps the output (default 2000). `open` (MCP `docs_open`) returns a whole document, or one section with its subsections when `--heading` is given, from the active generation, cut at a passage boundary to fit `--max-tokens` (default 3000) with the passage id to continue from. In passage mode its statuses are `ok`, `not_found`, `not_indexed` and `source_unknown`. `docify search --query A --query B` runs up to 8 queries in one call.

**Choosing a tool.** Call `docs_sources` first; copy the exact source id from the connected store rather than inferring it from a title or another store. Use `docs_search` for a question or paraphrase and `docs_read` to expand a cited passage id. Use `docs_scope` to explain selected versions, pins and generations. To browse filenames rather than contents, call `docs_outline` with `source` and `detail: "paths"`; narrow with `path` (prefix) or `path_globs` (e.g. `["**/*.md"]`). Continue using the returned `cursor` and unchanged filters. The default outline includes headings and section ids.

For a literal config key, flag, code fragment or error, use `docs_grep`, for example `{"sources":["bun@1.4.3"],"pattern":"SQLITE_FCNTL_PERSIST_WAL","path_globs":["*.mdx"]}`. Quote patterns and globs on the CLI so the shell doesn't expand them. Grep scans normalized lines in prepared snapshots, not live files, and doesn't interpret the pattern as regex. Continue a partial page with the same arguments and its `cursor`; if a scan ends incomplete, do not report the literal absent. For surrounding evidence, pass the hit's `source`, `path` and `revision` to `docs_open` with `expected_revision` set to that revision and `start_line`/`end_line` around the hit. Cite the source, normalized `path:line` and revision. A `generation_changed` response means rerun grep rather than attach the old line number to new text.

`docs_grep` requires a scope (`sources`, `groups` or `library`) and one single-line literal (up to 512 UTF-8 bytes). Case is significant; use `case_sensitive: false` (`--ignore-case`) for ASCII case folding. `path_prefix` (`--path-prefix`) restricts the path before scanning. `path_globs` (`--path-glob`, repeatable) are alternatives: a basename like `*.mdx` matches anywhere; `*` and `?` stay in one segment, and a whole `**` segment can cross directories. Use `context_lines` (0 to 3) to change the surroundings and `max_matches` (1 to 100) to change page size. When continuing, keep those arguments and `max_tokens` unchanged. In the rendered excerpt, `>` marks a matching line; overlapping context is shown only once. If a citation says `match clipped`, use `docs_open` before quoting it. A `partial` response **without** a cursor means some snapshots could not be read or indexed; no later page can fill that gap.

**Repository config coverage is a separate prerequisite.** Grep cannot recover a YAML, JSON or other config file the collector never included. Config-file collection (PR #98) and preparing the source with that coverage are separate from enabling grep. Check the inventory for the expected path before interpreting a miss as a statement about a config file.

For exact normalized file text, use `docify open SOURCE PATH --start-line 1 --json`. Add `--end-line N` to stop at a particular line; both endpoints are inclusive. This reads the prepared snapshot, including blank lines and sections without passages, not the live source. If `cursor` is non-null, keep the same source and path and call `open` with `--cursor CURSOR` instead of the range. Concatenate the JSON `content` strings without adding newlines. A new range can pass `--expected-revision REVISION` from the first page. `generation_changed` means restart, `out_of_range` means the first line exceeds EOF, and `snapshot_unavailable` means exact text could not be served. MCP uses `start_line`, `end_line`, `expected_revision` and `cursor`; the web open endpoint uses camelCase.

The MCP tool `docs_search` takes `query` or `queries` (1 to 8, exactly one of the two), plus `library`, `version`, `sources`, `groups`, `mode`, `max_tokens` and `graph_weight`. With `queries`, every query runs with the same filters and keeps its own status line, all of them share `max_tokens`, and a passage found by several queries is shown once with the query numbers that hit it. Each query first gets an equal share of the budget, then the leftover goes to the remaining hits round-robin by rank (`docs/evaluation.md`, "Several queries in one call"). Without `max_tokens`, several queries get 1400 tokens each (2800 for two, 4200 for three, at most 20000); one query keeps the 2000 default. A single `query` returns the same text as before. Project pins are read from `./.docify.json`, or from the directory in `DOCIFY_PROJECT`.

Search statuses: `ok`, `weak_match` (hits with a low-confidence warning), `no_match`, `not_indexed`, `version_unavailable`, `source_unknown`, `update_failed`. Modes: `combined` (default: lexical, vector and exact-symbol fusion), `lexical`, `vector`, `graph`. `--graph-weight` adds graph hits to combined fusion; it defaults to 0 because it lowered recall on the evaluation corpus (`docs/evaluation.md`). `lexicalWeight` in `config.json` (default 1) sets the weight of word matches in that fusion. With bge-m3, `0.5` measured better: pages that only share words with a question, common with non-English questions, no longer push the vector's answer down.

In the web UI, **Search benchmark** below **Graph weight** shows the completed request's mode, duration, and number of passages returned, including zero on a miss. If the inspector is hidden, open **Search options**. **Search request** measures from sending the request until the browser has parsed the response; it does not include opening a passage. **Server search** and the individual stages are timings reported by the search engine, not separate requests. A stage without a timing is not listed. Changing the controls does not rerun or relabel the completed search.

### Optional qmd lexical search

Docify can use [qmd](https://github.com/tobi/qmd/tree/v2.9.0) for local BM25 ranking. It passes Docify's search terms to qmd, not qmd query syntax: `--force` is a search term, not an exclusion. If qmd has no full match, Docify's built-in lexical ranker can still find partial matches. For several sources, Docify interleaves their local qmd ranks instead of comparing BM25 scores from different indexes. This does not use qmd embeddings, query expansion, reranking, or model downloads. Docify still owns scope, citations, exact-symbol boosts, evidence thresholds, token budgets, and the vector and graph parts of `combined` search.

1. For a checkout, run `bun install --frozen-lockfile` to install the pinned qmd package. New Docker Compose and Coolify builds include it by default. If an existing image lacks qmd, rebuild with the current Dockerfile and `DOCIFY_INSTALL_QMD=true` as a build variable (or remove an explicit `false` override). A restart or a global `qmd` CLI installation will not add the package to an existing image. To build without qmd, set the build variable to `false`.
2. In **Settings → Search Quality → Lexical provider**, choose **Built-in** (`builtin`, the default), **qmd** (`qmd`, with built-in fallback), or **Built-in + qmd** (`hybrid`). The last option fuses both text rankings and deduplicates passages. When both contribute, they share the same total lexical weight in `combined` search instead of doubling it. Or merge these keys into `config.json`:

   ```json
   { "lexicalProvider": "hybrid", "qmdCandidateLimit": 30 }
   ```

   `qmdCandidateLimit` accepts integers from 1 to 30. It caps the number of qmd passages considered per query before the usual ranking and token budget. Restart long-running `docify mcp` stdio processes after changing their configuration file.
3. Run **Prepare** (or `docify prepare SOURCE`) for each source you want to search with qmd. Even unchanged sources need this once to build the additional index. If any selected generation lacks a usable qmd index, search uses Built-in for the whole scope. To verify the rollout, Prepare one source and search just that source first. A backfill on unchanged documents preserves the active generation, existing graph, embeddings and citations. A failed qmd build is logged; it does not replace an unchanged generation or prevent changed documents from activating with built-in search. If an index is damaged, use `docify prepare SOURCE --force` to rebuild it.

Switching between `qmd` and `hybrid` reuses existing qmd indexes. Set `lexicalProvider` back to `builtin` to switch back without preparing anything. The qmd indexes are read-only during search and follow the lifetime of their snapshots, including full-store backup and pruning.

#### Reuse host models with qmd

`combined` search fuses qmd text matches with the vectors Docify already stores. In **Settings → Embeddings**, select the existing host provider and model, for example **Ollama → bge-m3** with the host's Ollama URL and 1024 dimensions. If Docify already uses that provider and model, no embedding changes or reindexing are required. If you switch embedding models, Prepare the sources to create matching vectors. Docify never creates a second qmd vector index or loads qmd's models.

To also use an existing [Text Embeddings Inference (TEI) reranker](https://github.com/huggingface/text-embeddings-inference#using-re-ranking-models), give Docify its trusted private base URL (without `/rerank`). In Coolify, set `DOCIFY_QMD_RERANK_URL` as a runtime variable and redeploy. In Compose, set that variable and apply it with `docker compose -f docker-compose.prod.yml up -d docify`; `docker compose restart` does not apply environment changes. The container launcher passes this opt-in to Docify explicitly. For a local CLI, stdio MCP server or standalone web server, pass `--qmd-rerank-url URL` to `docify search`, `docify mcp` or `docify serve`; the application does not read the endpoint from a project's `.env`. Remove the option or the container variable to disable reranking without changing any index. The endpoint receives the query and selected excerpts, potentially from private sources. It must not contain credentials and redirects are not followed.

The host reranker applies only to `combined` searches where qmd contributes text matches and at least two eligible excerpts fit the answer. It reorders those excerpts without adding or removing results, sending exact API-symbol matches, or changing evidence thresholds. In a multi-query result, the first query with at least two unassigned eligible excerpts owns their slots. `tei#` in a hit's provenance shows the rerank position; its `score` is still the retrieval score. The reranker has at most five seconds total per search, including a multi-query search. If it fails or runs out of time, Docify leaves the affected excerpts in their original order. JSON includes a warning; the text includes a warning when it fits without dropping excerpts. Lexical, Vector, Graph and Built-in-only searches do not call the reranker.

Before downgrading to a build that does not recognize `hybrid`, select `builtin` or `qmd` while the current build is still running. When restoring a backup saved with `hybrid` into an older build with the same store schema, use `docify import BACKUP --keep-config` to keep that installation's supported settings.

The lexical provider does not change embedding settings. Prepare automatically generates missing document vectors with the configured Docify embedding provider and reuses compatible vectors. `combined` and `vector` embed the query with that provider; `lexical` and `graph` do not. Selecting qmd never runs qmd's embedding pipeline and does not download any of its models.

## Downloading a source as Markdown

```bash
docify export-source react@19                       # writes react@19-<generation>.tar.gz here
docify export-source react@19 react.tar.gz --with-graph   # adds graph.json; --force overwrites
```

The archive holds the normalized Markdown of the active generation under `<source>/docs/`, keeping the document paths, and a `manifest.json` with the source, generation and each document's path, URL and title. It also holds `index.md` and, when the generation has a graph, `wiki/` (see Index files below). `--with-graph` adds `graph.json`, the same nodes, edges and groups the Graph tab shows; it is refused when the generation has no graph. The web UI's Download Source button, above Remove Source, saves the same archive and adds `graph.json` whenever the generation has a graph, so an agent can work from the files locally. The API is `GET /api/sources/{id}/export`: `graph=1` requires the graph, `graph=auto` adds it when present. It is a read: nothing in the store changes, and it is not a backup (use `docify export` for that).

### Index files

Every prepare writes `index.md` into the generation's snapshot directory (`snapshots/<source>/<generation>/`): each document by path with its title, kind and line count, and its heading outline with line ranges and the first passage id under each heading, so an agent can open a section with `docs_read` or `docs_open`. It comes from the database alone and needs no model.

When the generation has a graph, Docify also asks Graphify for its wiki and stores it in `wiki/` next to `index.md`: `wiki/index.md` lists the graph's communities and most connected nodes, with one article per community and per such node. The communities are found on a copy of the graph without a model, so they are named `Community N`. Staged file names are replaced with the real document paths. If building the wiki fails, the generation still activates without it and the source log says why. Sources prepared before this version get both files on their next prepare.

## Backup and moving to another machine

```bash
docify export ~/docify-backup.tar.gz      # --force overwrites an existing file
docify import ~/docify-backup.tar.gz      # --force replaces a store that has sources; --keep-config keeps this machine's settings
```

A backup holds the database, `config.json` and the snapshot files of every active and superseded generation, so the imported store answers queries without preparing again. Raw HTML and the normalized Markdown copies are stored gzipped (`.gz`); stores and backups made before that keep their plain files and still work, but an older Docify cannot read a store or backup that holds gzipped files. Models and the Graphify runtime are not in it; run `docify setup` on the new machine. Export is refused while a source is being prepared. Saved pages (`crawls/`) are not in a backup. An import moves this store's `crawls/` aside with the old store; when that store has nothing to keep (no sources, no config to replace, no snapshots), it is deleted instead.

A source prepared before that keeps its plain files until its content changes. To gzip them now, stop `docify serve` and `docify mcp`, then run:

```bash
docify compress      # prints how many files it gzipped and the size before and after
```

It gzips the same files a new prepare would, for active and superseded generations, and changes no search result. A file is replaced only when it still matches the hash recorded for it. One that does not, is missing, or whose `.gz` name is already taken stays as it is and is listed, and the command then exits with 1. It is refused while a source is being prepared, and running it again is safe.

Import checks every file against the backup's manifest (SHA-256) and the database's own hashes before it touches the store. A store with sources is replaced only with `--force`, and its files are moved to `<store>.before-import-<time>`, never deleted. From the backup's `config.json`, `graphifyBin` and `modelsDir` are ignored, because they point at code Docify runs; this machine's values stay. Restart running `docify serve` and `docify mcp` processes afterwards. The web UI has the same two actions under Settings → Backup; there, local sources in the backup must be inside `DOCIFY_SOURCE_ROOTS`, and uploads are limited to 1 GiB.

A backup made by a Docify with another store schema is refused; import it with the version named in the error. A backup from an older `PIPELINE_VERSION` imports fine, and the next `prepare` rebuilds it.

## Agent clients

Claude Code:

```bash
claude plugin marketplace add ./integrations/claude-code
claude plugin install docify@docify-local
# remove: claude plugin uninstall docify@docify-local && claude plugin marketplace remove docify-local
```

The Claude Code plugin does not start Docify. It connects to a running Docify service over HTTP (see MCP over HTTP below), local or remote. It has two options, declared as `userConfig` in its `plugin.json`:

- `token`: the token for this client. Either a personal key you made under Account in the service's web UI (when it has user accounts), or one of the tokens in the service's `DOCIFY_MCP_TOKENS` (the token only, not `name:token`). It is marked sensitive, so Claude Code keeps it in the macOS Keychain (or `~/.claude/.credentials.json` where there is none), not in `settings.json`.
- `url`: the service's `/mcp` endpoint, such as `https://<domain>/mcp`. Defaults to `https://docify.raqz.link/mcp`.

`/plugin install` in a session asks for them. After `claude plugin install` in a shell, run `/plugin configure docify@docify-local` in Claude Code, or save them from the shell (Claude Code 2.1.285 or later). Options left out of the JSON keep their saved values:

```bash
claude plugin configure docify@docify-local                  # lists the options and which are set
claude plugin configure docify@docify-local --values-stdin < values.json
# values.json: {"url": "https://<domain>/mcp", "token": "<token>"}; delete it afterwards
```

Restart Claude Code after changing them. The plugin no longer reads `DOCIFY_MCP_URL` or `DOCIFY_MCP_TOKEN`; if you set them for an older version, move the values into the options. The DeepSeek Harness adapter below still uses those variables.

`claude mcp list` shows `plugin:docify:docify: <url> (HTTP) - ✔ Connected` when it works. A wrong token shows HTTP 401, and an unreachable service shows a connection error; in both cases the `docs_*` tools are not registered. Do not commit the token.

Codex:

```bash
codex plugin marketplace add ./integrations/codex
codex plugin add docify@docify-local
# remove: codex plugin remove docify@docify-local && codex plugin marketplace remove docify-local
```

DeepSeek Harness loads the Claude Code plugin through the adapter in `integrations/claude-code/docify/dsh/`. The adapter imports the published [`claude-plugin-dsh`](https://www.npmjs.com/package/claude-plugin-dsh) runtime (pinned to an exact version in `dsh/package.json` and `dsh/bun.lock`), so install its dependencies first. DSH does not install them for you:

```bash
cd /path/to/ai-docify/integrations/claude-code/docify/dsh && bun install --frozen-lockfile
```

To check what the adapter registers without DSH, run `bun x claude-plugin-dsh@0.2.1 inspect /path/to/ai-docify/integrations/claude-code/docify`; it lists the `docify` skill. Do not run that CLI's `sync` or `scaffold` on this adapter: they write a vendored copy of the runtime, which this adapter no longer uses. To move to a newer runtime, change the exact version in `dsh/package.json`, run `bun install` in `dsh/` and commit the updated `bun.lock`.

Start a Docify service with user accounts or with `DOCIFY_MCP_TOKENS` configured as described below. Set `DOCIFY_MCP_TOKEN` in the DSH process environment to the token for this client: a personal key from the Account view, or a shared token (the token only, not `name:token`). Optionally set `DOCIFY_MCP_URL`; it defaults to `http://127.0.0.1:4747/mcp`. Restart DSH after changing its environment. Do not commit tokens. Configure the embedding credentials in the service environment, not the DSH client.

Then install the bundle, which brings the `docify` skill and connects to that service:

```bash
dsh plugin --profile <profile> add file:/path/to/ai-docify/integrations/claude-code/docify/dsh
```

Or, for every profile, add the rows from `dsh/cordis.patch.yml` to `~/.dsh/cordis.patch.yml` (DSH picks them up without a restart). The adapter reads skills only, so the MCP server needs its own row:

```yaml
- insert:
    - id: claude-compat-docify
      name: "file:///path/to/ai-docify/integrations/claude-code/docify/dsh/index.js"
    - id: claude-compat-docify-mcp
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        serverName: docify
        transport: streamable-http
        url: !!js 'process.env.DOCIFY_MCP_URL || "http://127.0.0.1:4747/mcp"'
        headers:
          Authorization: !!js '`Bearer ${process.env.DOCIFY_MCP_TOKEN || ""}`'
        failOnStartupError: false
```

The tools appear as `mcp__docify__docs_search` and so on. If the service or token is missing, the connection fails and the tools are not registered. HTTP uses the server's project pins and does not enforce the plugin's minimum version; keep the service current.

The Codex plugin starts `docify mcp`, so `docify` must be on PATH. Its `--require <version>` check refuses an older executable; update it with `bun link` in a current checkout. The Claude Code plugin and the DeepSeek Harness adapter use HTTP: they get the server's project pins and do not check its version, so keep the service current. All three integrations ship a skill that tells the agent when to search and how to read statuses.

The clients discover `docs_groups` and `docs_group` from the connected MCP server; there is no separate tool list or plugin option to update. With a current server, use them to list groups, inspect their members and read saved descriptions, then scope `docs_search`, `docs_grep` or `docs_scope` with `groups`. If an older server lacks the group tools, the skill falls back to exact member IDs from `docs_sources` and does not broaden the search. No plugin can generate a group description through MCP; an administrator does that from the Docify group view.

## Versions and releases

For a release on GitHub, open **Actions > Release > Run workflow**, select **main**, choose **patch**, **minor** or **major**, and run it. The workflow checks types and release tests, calls the shared release script, verifies the bumped versions, then atomically pushes the commit to `main` and the new annotated `vX.Y.Z` tag. Other branches are skipped; releases run one at a time. If `main` moves during the run, the push fails without publishing either ref. Branch protection must allow the workflow's `GITHUB_TOKEN` to push; the workflow does not bypass protection. It does not publish packages or create a GitHub Release.

For a local release, use the same script and push yourself:

Docify, both plugins and the DeepSeek Harness adapter share one version. `package.json` holds it; `docify --version`, the MCP server info and `/healthz` report it. `scripts/release.ts` is the only thing that should change it:

```bash
bun scripts/release.ts patch --dry-run   # show the next version and its changelog section, write nothing
bun scripts/release.ts minor             # or patch, major, or an explicit X.Y.Z
git push --follow-tags
```

It needs a clean working tree. It writes the new version into `package.json`, both plugin manifests, the DSH adapter's `package.json` and the `--require` arguments, adds a `CHANGELOG.md` section built from the Conventional Commits since the last `v*` tag, then commits `chore: release vX.Y.Z` and creates an annotated tag. It does not push. `tests/version.test.ts` fails when the files disagree.

## Hosting (Docker, Coolify)

The image runs the web UI on port 4747 and keeps state in `/data`. It ships the bge-small model and the Graphify runtime, so the default `transformers` provider works without network access. `DOCIFY_WEB_TOKEN` and `DOCIFY_ALLOWED_HOSTS` are both optional. Without a token, `/api` is open to anyone who can reach the port; Host and Origin checks still apply.

### Compose

```bash
cp .env.example .env          # optional: DOCIFY_WEB_TOKEN (16+ characters) and DOCIFY_ALLOWED_HOSTS
docker network create shared-services    # once per host
sudo mkdir -p /data/docify && sudo chown 10001:10001 /data/docify && sudo chmod 0750 /data/docify
docker compose -f docker-compose.prod.yml up -d --build
```

The container joins the external `shared-services` network, so it reaches a crawler on the same host by name. Put the Crawl4AI or Browserless stack on that network with an alias, for example `crawl4ai`, and set the crawler URL to `http://crawl4ai:11235`. `127.0.0.1` inside the container is the container itself.

Open `http://127.0.0.1:4747/`, or `http://127.0.0.1:4747/#token=<DOCIFY_WEB_TOKEN>` when a token is set. The token is read from the URL fragment, so it never appears in server logs or proxy access logs; the public routes are `/healthz`, which returns `{"ok":true,"version":"X.Y.Z"}`, and the API reference at `/api/docs`, which holds no data. The same `/api` the UI uses covers the whole system: sources (add, change, remove, generations, documents, graph, outline, open), prepare, cancel, summary, compress, search (one query or up to 8), scope, read, settings, pins, logs, status, export and import. `/api/docs` lists every route with its schemas, generated from the route definitions in `src/web/api.ts`.

`DOCIFY_ALLOWED_HOSTS` lists the hostnames the server answers for, comma separated; a bare hostname matches any port. When it is empty and the server binds a non-loopback address, any Host is accepted and a warning is logged, so set it in production. `DOCIFY_BIND` defaults to `127.0.0.1`: put a reverse proxy in front, or set it to `0.0.0.0` when the port must be reachable directly.

Configure the reverse proxy to pass WebSocket upgrades for `/api/live` on the same host as the panel. With HTTPS, the client uses `wss://`. Source progress and the Logs view share this connection; loading the panel and fetching log history also require the normal HTTP API. Do not put the web token in a WebSocket URL or proxy logs.

State (sqlite, snapshots, `config.json`) lives in a host directory bind-mounted at `/data`: `/data/docify`, or `DOCIFY_DATA_DIR` when set. The container runs as uid 10001, so the directory must be owned by that uid; mode `0750` keeps it private to it. Docker creates a missing bind-mount directory as root, and the entrypoint then stops with the `mkdir`, `chown` and `chmod` to run. Docker Desktop on macOS cannot create `/data`; set `DOCIFY_DATA_DIR=./data/docify` there. Back up the directory while the container is stopped, or use `docify export`.

To change the embedding provider, edit `config.json` in the data directory on the host and restart:

```bash
docker compose -f docker-compose.prod.yml restart docify
```

Earlier versions of the compose file kept state in the named volume `docify-prod_docify-data` (in Coolify: `<app-uuid>_docify-data`, listed by `docker volume ls`). To move it to the directory, stop the stack and copy it once:

```bash
docker compose -f docker-compose.prod.yml down
sudo mkdir -p /data/docify
docker run --rm -v docify-prod_docify-data:/from:ro -v /data/docify:/to alpine cp -a /from/. /to/
sudo chown -R 10001:10001 /data/docify
sudo chmod -R u+rwX,g+rX,g-w,o-rwx /data/docify
docker compose -f docker-compose.prod.yml up -d
```

Remove the old volume with `docker volume rm docify-prod_docify-data` once the UI shows your sources.

For a provider with a custom model, also set `DOCIFY_MODELS_DIR=/data/models` and `DOCIFY_SETUP=true` so the download goes to the writable data directory, then prepare every source again. See "Embeddings" for the provider settings.

### Local documentation

The compose file mounts `DOCIFY_SOURCES_DIR` read-only at `/sources`, which is the default `DOCIFY_SOURCE_ROOTS`. `.env.example` sets it to `~/Development`. Without it the mount comes from `/srv/docify/sources`; on a server, make that a link to the repositories: `sudo mkdir -p /srv/docify && sudo ln -s /home/<user>/Development /srv/docify/sources`. Each repository is then `/sources/<repo>`. Only Markdown and HTML files are indexed; dot directories, `node_modules`, `.git` and `graphify-out` are skipped. On Linux the files must be readable by uid 10001.

Register and prepare a repository inside the container:

```bash
docker compose -f docker-compose.prod.yml exec docify bun src/cli.ts add docify /sources/docify
docker compose -f docker-compose.prod.yml exec docify bun src/cli.ts prepare <source-id> --no-graph
```

Drop `--no-graph` when LiteLLM is configured (`LITELLM_BASE_URL`, `LITELLM_API_KEY`); an unreachable graph provider fails the prepare. The UI can add and prepare the same sources, restricted to the configured roots.

### Coolify

1. Run `docker network create shared-services` once on the server, then create a Docker Compose resource from the repository, using `docker-compose.prod.yml` as the compose file.
2. Optionally set `DOCIFY_WEB_TOKEN` (16+ characters) and `DOCIFY_ALLOWED_HOSTS` to the domain Coolify gives the app, in the resource's environment variables. Without a token, anyone who finds the domain can use the UI.
3. Set the domain to point at container port `4747`. Coolify's Traefik terminates TLS; the origin check accepts `https://<domain>` behind the proxy.
4. Keep `/data` persistent. Before the first deploy, create `/data/docify` on the server owned by uid 10001 (the commands under "Compose"), or set `DOCIFY_DATA_DIR` to another absolute host path prepared the same way.
5. Create the `/srv/docify/sources` link from "Local documentation". Coolify mounts the compose default and ignores `DOCIFY_SOURCES_DIR` set in its UI; it also rejects `${VAR:?}` in a volume path. Leave `DOCIFY_SOURCE_ROOTS` unset or `/sources`: it is a path inside the container, so `~` there means `/home/docify`.
6. Deploy, open `https://<domain>/` (add `#token=<DOCIFY_WEB_TOKEN>` when a token is set), and check that `/healthz` returns 200.

If the domain changes, update `DOCIFY_ALLOWED_HOSTS` and redeploy.

### User accounts (GitHub sign-in)

By default the web UI has no accounts: it is open, or guarded by the one shared `DOCIFY_WEB_TOKEN`. To give each person their own account, turn on GitHub sign-in. The store stays shared; accounts decide who may use it and who may change it.

`DOCIFY_ACCOUNTS_ENABLED` is read at startup. Leave it unset to follow the GitHub credentials, or set it to `true` to refuse startup if credentials are missing. Set it to `false` to disable sign-in, personal MCP keys and API tokens without removing the credentials or deleting accounts. Before disabling accounts on a reachable server, set `DOCIFY_WEB_TOKEN` or restrict network access: without either protection, anyone who can reach the UI can administer the store. Shared MCP tokens are configured separately.

1. On GitHub, open Settings, Developer settings, OAuth Apps, New OAuth App. Set the homepage URL to the public address of the UI and the authorization callback URL to `<public address>/auth/github/callback`.
2. Set `DOCIFY_GITHUB_CLIENT_ID` and `DOCIFY_GITHUB_CLIENT_SECRET` from that app, `DOCIFY_ADMINS` to your GitHub login, and `DOCIFY_PUBLIC_URL` to the public address (`https://docify.example.com`, scheme and host only). Remove `DOCIFY_WEB_TOKEN`: the server refuses to start with both. It also refuses to start without `DOCIFY_PUBLIC_URL` unless it listens on loopback only, which is every Docker deployment.
3. Restart and open the UI. It shows "Sign In with GitHub".

- **Administrators** are the logins in `DOCIFY_ADMINS` (comma separated; `id:<number>` names an account by its GitHub id). They are administrators from their first sign-in, and nobody becomes one by arriving first. A login is tied to the first GitHub account that signs in with it: if that person later renames their account they stay an administrator, and someone else who registers the freed login does not become one (the log says so). So sign in yourself right after setting the variable, before sharing the address. The log line for that first sign-in shows your GitHub id, in case you prefer to name it as `id:<number>`. They add, prepare and remove sources, change settings, read logs, export and import backups, and manage accounts under Users.
- **Members** search, read passages and view sources and graphs. Under Account each person makes their own MCP keys and API tokens and sees their own recent searches (below). Who becomes a member is the administrators' decision: the access list under Users lets people in at sign-in, and anyone else waits for approval or is refused (below). An administrator can also make a member an administrator, disable an account (its sessions, MCP keys and API tokens end at once) or remove it.
- An account named in `DOCIFY_ADMINS` cannot be demoted, disabled or removed in the UI; change the variable and restart. At that start, anyone who was an administrator only through the variable becomes a member and is signed out; the account stays active, so disable or remove it under Users if it should lose access altogether. An administrator made in the UI is not affected. Nobody can change their own account.

With an empty access list Docify asks GitHub for no scope: it reads the public profile (id, login, name). An organization entry adds `read:org` and an email entry adds `user:email`, and the sign-in page says so before the person goes to GitHub. Docify does not keep the GitHub token, the memberships or the addresses. A session is an `HttpOnly`, `SameSite=Lax` cookie valid for 30 days; the server stores only its SHA-256 hash. Signing in again ends the session that browser had, and a person keeps at most ten. When `DOCIFY_PUBLIC_URL` starts with `https://` the cookie is `Secure` and named `__Host-docify_session`, which stops a sibling subdomain from planting its own, and the page sends `Strict-Transport-Security`. With an `http://` address none of that applies and the start-up line says so; use that only inside a trusted network. Another site cannot use the cookie: writes need a JSON content type and an `Origin` equal to `DOCIFY_PUBLIC_URL`, and any `/api` request a browser marks as cross-site is refused, including a plain link to the backup export.

What an administrator can do is close to what the operator can do: change settings, import a store, read the logs. Settings refuse to use Docify's own variables (`DOCIFY_GITHUB_CLIENT_SECRET`, `DOCIFY_MCP_TOKENS`, `DOCIFY_WEB_TOKEN`) as a credential, but an administrator can still point a credential setting at another variable of the server's environment and at a server of their choice. Make administrators only of people you would give the server's `.env`. Members see source names and passages, not local paths on the server or prepare errors.

Accounts, sessions, personal MCP keys, personal API tokens and search history live in `accounts.sqlite` in the store directory, apart from `docify.sqlite`. A backup (`docify export`) does not contain them and an import does not replace them, so restoring a store never changes who can sign in. Deleting `accounts.sqlite` while the server is stopped removes every account; administrators come back at their next sign-in.

**Who gets in.** Under Users, the access list holds three kinds of entries: a GitHub organization (every member), a GitHub login (one person) and an email address (the person who has verified it at GitHub). Someone who matches an entry is a member from their first sign-in, with no approval step. "Everyone else" decides about people who match nothing: they wait for approval, which is how it works with an empty list, or they are refused and get no account at all. The list holds up to 500 entries, ten of them organizations.

- A login entry is tied to the first GitHub account that signs in with it, like a login in `DOCIFY_ADMINS`, because GitHub logins can be registered again by someone else.
- An organization entry needs the person to grant `read:org` at GitHub, and an organization that restricts OAuth apps has to approve this one first. When GitHub will not answer, the person is treated as not matching, and the log says why. Only an active membership counts, not a pending invitation.
- The match is checked again at every sign-in. A person who was let in by an entry and no longer matches any (they left the organization, the entry was removed) goes back to waiting and loses their sessions, MCP keys and API tokens. If GitHub gives no answer that day, nothing is taken away.
- Removing an entry does the same at once to everyone it let in. Accounts an administrator approved by hand, and administrators, are not touched.
- A session lasts 30 days, but personal credentials do not trigger a GitHub access-list check on use. If someone leaves an organization without signing in again, disable or remove the account under Users to revoke its credentials immediately.
- A disabled account stays disabled whatever the list says.

**Personal MCP keys.** Every approved person can connect their own agent. Under Account, New Key… asks for a name (such as the computer it is for) and shows the key once, with the command for Claude Code. The server keeps only the key's SHA-256 hash, so a lost key cannot be shown again: revoke it and make a new one. A person has at most ten keys. A key works at `/mcp` like a shared token (below) and stops at once when it is revoked or its owner is disabled or removed; re-enabling the account does not bring old keys back. All keys of one person share that person's request limit. Through a member's key the source list shows no server paths or prepare errors, the same as in the UI.

**Personal API tokens.** In **Account → API Tokens**, choose **New API Token…**, name it for the integration, and copy it when shown. Keep it in a secret store: Docify retains only a hash and a short prefix. You can have up to ten API tokens, separately from your MCP keys. An API token has no scheduled expiry and survives sign-out and server restarts. Revoke it from Account when no longer needed. Removing or disabling the owner, or suspending their access, revokes it. Promoting a member to administrator also revokes their existing API tokens so an integration cannot become an administrator unexpectedly. Demotion reduces a token's permissions immediately.

Send it over HTTPS in the `Authorization: Bearer` header. For example, with `DOCIFY_API_TOKEN` supplied by your secret store:

```bash
curl --fail-with-body \
  -H "Authorization: Bearer $DOCIFY_API_TOKEN" \
  https://docify.example.com/api/sources
```

See `/api/docs` for REST operations. A member token can search and read; an administrator token can also manage the store. A browser session is still needed for account and access-list administration, personal credential and search-history management, and authorizing GitHub repository access. API tokens do not authenticate `/mcp` and MCP keys do not authenticate `/api`.

**Recent searches.** Account also lists the person's own searches, from the page and through their personal MCP keys: the query, the scope, the result status and the number of passages, never the passages themselves. Only that person can read the list in the UI or through the API; administrators cannot. Whoever runs the server can, since it is a file there. The newest 200 per person are kept, and Clear History… deletes them. Searches made with a shared `DOCIFY_MCP_TOKENS` token or a personal API token are not recorded in this list.

The CLI works on the store directly and is outside accounts.

### MCP over HTTP

`docify serve` also answers MCP at `/mcp` (Streamable HTTP, stateless, JSON responses) when user accounts are on or `DOCIFY_MCP_TOKENS` is set. With neither, `/mcp` returns 404. The tools are the same read-only ones as on stdio.

With user accounts, people make their own keys in the web UI (Personal MCP keys above) and you need no variable. `DOCIFY_MCP_TOKENS` is for agents that belong to no person, and for a service without accounts. Give every such agent its own token, so one can be revoked without touching the rest:

```bash
DOCIFY_MCP_TOKENS="claude:$(openssl rand -hex 32),openclaw-1:$(openssl rand -hex 32)"
```

Agents send `Authorization: Bearer <token>`. For Claude Code:

```bash
claude mcp add --transport http docify https://<domain>/mcp --header "Authorization: Bearer <token>"
```

Requests are checked in this order: Host and Origin, the per-IP limit, the token or personal key, the per-client limit (per person for personal keys). The per-IP limit runs before the token check, so guessing tokens is slow. Over a limit the server answers 429 with `Retry-After`. Request bodies over 1 MB get 413, and only POST is accepted.

- `DOCIFY_MCP_RATE`: per client, default `60/min`. `DOCIFY_MCP_IP_RATE`: per IP, default `120/min`. Units are `s`, `min` and `h`.
- `DOCIFY_TRUST_PROXY=1` takes the client IP from the last `X-Forwarded-For` entry. `docker-compose.prod.yml` sets it because Traefik is in front. Without a proxy in front, leave it unset, otherwise a client can choose its own IP.
- Limits are kept in memory per process. A restart resets them, and several replicas would each count separately.
- Version pins come from the server's `.docify.json` (`DOCIFY_PROJECT`, default the working directory), not from the agent's project. Pass `version` in the tool call to pick another.

### Reverse proxy on a dedicated server

With the default loopback publish, point nginx or Caddy at `127.0.0.1:4747`:

```caddy
docify.example.com {
    reverse_proxy 127.0.0.1:4747
}
```

The proxy must preserve the public `Host` header (Caddy and nginx do by default), and `DOCIFY_ALLOWED_HOSTS` must contain that hostname. TLS ends at the proxy; the app itself serves plain HTTP.

### Container details

- Runs as uid 10001 with all capabilities dropped and `no-new-privileges`. The host directory mounted at `/data` must be writable by that uid (`sudo chown -R 10001:10001 /data/docify`).
- `docker compose -f docker-compose.prod.yml exec docify bun src/cli.ts setup` re-runs setup inside a running container; the image already did it at build time.
- `DOCIFY_SOURCE_ROOTS` accepts several paths separated by `:`, the same as `PATH`.

## Development

```bash
make check                     # type check and tests (bun run typecheck, bun test)
bun test tests/search.test.ts  # one file; -t "name" runs matching tests
bun scripts/eval.ts            # retrieval evaluation against the prepared store
bun scripts/mcp-smoke.ts       # temporary prepared fixture; verifies grep → open over real stdio
bun scripts/grep-bench.ts      # reference-checked 800/2000-file scans and concurrent loopback HTTP
```

The tests use no network and no LLM, but most need the bge-small model from `docify setup` (or a copy in `DOCIFY_MODELS_DIR`); without it about 13 fail with `ModelNotPreparedError`. `make` lists the other shortcuts.

| Variable | Effect |
| --- | --- |
| `DOCIFY_HOME` | Store location (default `~/.config/docify`, or `~/.cache/docify` while only that exists) |
| `DOCIFY_MODELS_DIR` | Embedding model cache (default `<store>/models`) |
| `DOCIFY_EMBED_URL` | Ollama server URL when `config.json` sets none |
| `DOCIFY_GRAPHIFY_BIN` | Graphify executable (default `<store>/graphify-venv/bin/graphify`) |
| `DOCIFY_PROJECT` | Project directory whose `.docify.json` pins apply (CLI search and MCP) |
| `DOCIFY_HOST`, `DOCIFY_PORT` | Web bind address and port (`serve` also takes `--host`/`--port`) |
| `DOCIFY_WEB_TOKEN` | Optional web token (16+ characters); without it the web UI and `/api` need no token |
| `DOCIFY_GITHUB_CLIENT_ID`, `DOCIFY_GITHUB_CLIENT_SECRET` | GitHub OAuth app; set both to turn on user accounts with GitHub sign-in (not together with `DOCIFY_WEB_TOKEN`) |
| `DOCIFY_ADMINS` | GitHub logins or `id:<number>` of the administrators, comma separated; required with accounts |
| `DOCIFY_PUBLIC_URL` | Public address of the UI (scheme and host); builds the GitHub callback URL and makes the session cookie `Secure` with https |
| `DOCIFY_ALLOWED_HOSTS` | Optional Host values the web server answers for, comma separated; `*` accepts any |
| `DOCIFY_SOURCE_ROOTS` | Directories the web UI may add local sources from, separated by `:` (default: home) |
| `DOCIFY_MCP_TOKENS` | `name:token` pairs, comma separated; shared tokens for MCP over HTTP at `/mcp`. Not needed with user accounts, where people make personal keys |
| `DOCIFY_MCP_RATE`, `DOCIFY_MCP_IP_RATE` | MCP limits per client and per IP (default `60/min`, `120/min`) |
| `DOCIFY_TRUST_PROXY` | `1` takes the client IP from `X-Forwarded-For`; only behind a proxy |
| `LITELLM_BASE_URL`, `LITELLM_API_KEY` | Graph provider and `openai` embeddings, by default |
| `DOCIFY_OPIK_URL` | Optional Opik server, such as `http://127.0.0.1:5173`. Each collection summary request is sent there with its prompt (including the documentation sample) and answer, each `openai` or `ollama` embedding request with its sizes only. Graphify calls are not traced. A failed export never fails the call |
| `DOCIFY_OPIK_PROJECT` | Opik project name (default `docify`) |
| `DOCIFY_MCP_URL` | DSH client endpoint; defaults to `http://127.0.0.1:4747/mcp` |
| `DOCIFY_MCP_TOKEN` | DSH client bearer token: a personal key from the Account view, or one token in the service's `DOCIFY_MCP_TOKENS` |

`.env.example` lists them with their defaults. Copy it to `.env` for commands run from the checkout root (`bun src/cli.ts`, `bun test`, `make serve`); Bun reads `.env` only from the current directory, so a linked `docify` elsewhere, and the MCP server need the variables in their own environment.

Design and status: `docs/design.md`, `docs/implementation-plan.md`, `docs/feasibility.md`, `docs/evaluation.md`, `docs/verification.md`.

## License

The [Docify License 1.0](../LICENSE) allows free noncommercial use. Business and paid work require an active paid subscription, even on your own server. For the hosted service, check the terms you accepted and their effective date. Account approval is not a subscription. See [examples and subscription inquiries](../README.md#license).
