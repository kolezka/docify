<p align="center">
  <img src="assets/icon.svg" alt="" width="88" height="88">
</p>

<h1 align="center">Docify</h1>

<p align="center">
  <strong>Search the docs for the version you use. Give your agent the lines to cite.</strong>
</p>

<p align="center">
  <a href="https://docify.raqz.link/">Try Docify online</a> ·
  <a href="#quick-start">Local quick start</a> ·
  <a href="#connect-an-agent">Agent setup</a> ·
  <a href="docs/guide.md">User guide</a> ·
  <a href="docs/production/README.md">Production deployment</a>
</p>

Docify indexes documentation on your machine or a shared server. Search it in a browser or terminal, or let Claude Code, Codex and other Model Context Protocol (MCP) clients search the same snapshots. Docify returns passages with citations, not a generated answer.

**Use the public instance without installing Docify.** Open [docify.raqz.link](https://docify.raqz.link/) and choose **Sign in with GitHub** to request access. An administrator must approve your account before you can search. On the **Waiting for approval** screen, select **Check Again** to refresh your status.

**Why do SQLite's `-wal` and `-shm` files stick around after `close()` on macOS?** The [Bun 1.4.3 docs](fixtures/corpus/bun-1.4.3/sqlite.mdx#L222-L247) explain that Apple's SQLite build enables persistent WAL. The [1.2.0 sample](fixtures/corpus/bun-1.2.0/sqlite.md) has no such section. With both versions indexed, you can see which one supports the answer.

[![Docify search scoped to bun@1.4.3, with the WAL sidecar file cleanup passage and its source lines selected](assets/screenshots/search.png)](assets/screenshots/search.png)

## Why use Docify?

- **Keep projects on the right version.** Run `docify pin bun 1.4.3` in your project to save a preference in `.docify.json`. If the pinned version isn't registered, Docify warns and searches the available versions. For a strict lookup, pass `--library bun --version 1.4.3` instead.
- **Spend context on the relevant lines.** Combine exact API names and keyword matches with semantic search. Set a token limit for the results and expand only the passages you need.
- **Check the evidence.** Each hit includes a document, heading path, line range and passage ID. An old ID refers to its original snapshot while retained. It never silently points at newer text.
- **Prepare once, reuse across tools.** A search doesn't crawl the site again. If a refresh fails, the last working snapshot stays searchable with a warning.

## Quick start

**Free for noncommercial use.** You can run Docify locally for personal study or a hobby project. For business or paid work, even on your own server, [get a commercial subscription](#license) first.

Install [Bun](https://bun.com/) and [uv](https://docs.astral.sh/uv/). Start with the [sample docs](fixtures/corpus/README.md) included in this repository. No API key or running server is required.

```bash
git clone https://github.com/kolezka/docify.git
cd docify
bun install --frozen-lockfile
bun link
docify setup
```

`bun link` makes `docify` available through Bun's bin directory. If it's not on your `PATH`, use `bun src/cli.ts` in place of `docify`. Setup downloads the embedding model and installs the pinned Graphify runtime. The example skips graph extraction, so it makes no LLM calls.

```bash
docify add bun ./fixtures/corpus/bun-1.4.3 --version 1.4.3
docify prepare bun@1.4.3 --no-graph
docify search "Why do WAL files persist on macOS after close?" \
  --source bun@1.4.3 --max-tokens 1500
```

Look for `status: ok` and `sqlite.mdx > WAL mode > WAL sidecar file cleanup`. To check the platform differences directly, open the cited lines:

```bash
docify open bun@1.4.3 sqlite.mdx --start-line 222 --end-line 227
```

Run `docify serve` and open [127.0.0.1:4747](http://127.0.0.1:4747/) to try the same search in the browser. The default local UI requires no sign-in. **Before sharing it, [configure access control](docs/production/README.md).**

## Connect an agent

**Using the hosted version?** Once approved, go to **Account → MCP keys → New Key…**. Use `https://docify.raqz.link/mcp` and your personal MCP key with a client that supports Streamable HTTP. Keep the key private.

| Client | Connection |
| --- | --- |
| [Codex](integrations/codex) | The plugin launches `docify mcp` over stdio. Keep `docify` on the client's `PATH`. |
| [Claude Code](integrations/claude-code) | The plugin connects to a running `/mcp` endpoint. Set the URL and MCP key with `/plugin configure docify@docify-local`. |
| [DeepSeek Harness](integrations/claude-code/docify/dsh) | The adapter uses `DOCIFY_MCP_URL` and `DOCIFY_MCP_TOKEN`. |
| Other MCP clients | Launch `docify mcp` locally or use [Streamable HTTP](docs/guide.md#mcp-over-http) with a bearer key. |

The local quick start works with stdio. To enable `/mcp` over HTTP, configure [user accounts or MCP tokens](docs/guide.md#mcp-over-http). A web UI token doesn't grant MCP access.

Follow the [plugin installation steps](docs/guide.md#agent-clients), then try this prompt:

> Search `bun@1.4.3` in Docify. Why do WAL files persist on macOS after close? Cite the document and line range. If the docs don't say, tell me.

The MCP tools are read-only. Use `docs_search` for a question, `docs_grep` for a literal string and `docs_read` or `docs_open` to verify a hit. If a result is weak or missing, check `docs_scope` and `docs_outline` before concluding the answer isn't there. On a shared server, pins come from the server's project, not the client's working directory.

In the browser, select **Agent text** to see the exact response for a search. Here, five passages fit the 1,500-token budget. The other 25 matches stayed out of the agent's context.

[![Agent text view showing the cited excerpts and 1,416 of 1,500 tokens used](assets/screenshots/agent-text.png)](assets/screenshots/agent-text.png)

## Build your own library

Choose **New Source** in the sidebar or run `docify add`. You can index [local Markdown, MDX and HTML](docs/guide.md#prepare-documentation), [Git repositories](docs/guide.md#git-repository-sources), documentation sites, `llms.txt` indexes and direct URLs to text-based PDFs. For sites that need JavaScript, choose [Crawl4AI or Browserless](docs/guide.md#javascript-rendered-documentation).

Before relying on a site-wide search, open **Documents** to check what the crawl actually indexed. This Python tutorial snapshot contains 17 documents and 170 searchable passages.

[![Documents view for the Python 3.13 tutorial, with indexed files, passage counts and the active snapshot](assets/screenshots/documents.png)](assets/screenshots/documents.png)

[Group related sources](docs/guide.md#titles-and-groups) to search them together, or [schedule refreshes](docs/guide.md#schedule-a-source-refresh) while `docify serve` is running. A version label identifies the docs you supplied. It doesn't freeze a moving URL or Git branch.

For a visual map of related topics, configure a graph provider and prepare a source with graph extraction enabled. The [Graph view](docs/guide.md#web-ui) lets you follow connections back to the passages behind them.

## Where your data goes

- **Local by default.** Docify stores SQLite indexes, snapshots and settings under `~/.config/docify` (override with `DOCIFY_HOME`). With the built-in embedding model, searches work offline after setup and preparation.
- **Optional providers.** An [embedding server](docs/guide.md#embeddings) receives passage text during indexing and queries during vector search. Optional graph extraction, summaries and [hosted reranking](docs/guide.md#reuse-host-models-with-qmd) can also send text to a configured provider. Your agent's own model sees the excerpts you give it.
- **Shared deployments.** Everyone with search access can read the indexed content, including material from private repositories. The [production README](docs/production/README.md) covers Docker Compose, GitHub sign-in, HTTPS, MCP access, backups and recovery.

## Evaluation and reference

In the [published evaluation](docs/evaluation.md), combined search passed **27 of 28** questions on the bundled Bun and Python samples, with no invalid citations or wrong-version hits. The defaults were tuned on that small set. Treat it as a reproducible check, not a prediction for your library.

[User guide](docs/guide.md) · [Design](docs/design.md) · [Verification](docs/verification.md) · [Changelog](CHANGELOG.md)

## License

Copyright (c) 2026-2027 Mariusz Rakus. The [Docify License 1.0](LICENSE) is a source-available license. It applies from the first commit published on `main` with these terms, not to an unmerged proposal or earlier releases such as `v0.7.0`. Check the `LICENSE` shipped with your copy, not just its version number.

- **Free:** personal study, hobby projects and other noncommercial use. You can make private modifications and self-host for yourself or a private group.
- **Paid:** business use, including internal evaluations and paid client work, requires an active paid subscription. This includes local and self-hosted installations.
- **Hosted:** on [docify.raqz.link](https://docify.raqz.link/), these rules apply once you accept service terms that include them and their effective date arrives. Administrator approval and MCP keys are not a commercial subscription.

[Contact Mariusz Rakus for terms and pricing](https://raqz.pl/en/contact). Describe your use and who needs access. If coverage expires, stop commercial use until you renew. Offering Docify to third parties requires separate written permission under a paid subscription.
