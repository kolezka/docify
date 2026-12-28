#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { join, resolve } from "node:path";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { Docify, DocifyError, sourceLabels, validateGroups, type CrawlProvider } from "./core/docify.ts";
import { summarizeSource } from "./core/summary.ts";
import { discoverSources, open, outline, read, renderSavedCrawls, renderSources, scope, search, searchMany, sources, type Mode } from "./core/search.ts";
import { grepReadOnly } from "./core/grep-reader.ts";
import { loadConfig } from "./core/config.ts";
import { embedTexts, loadEmbedder } from "./core/embed.ts";
import { exportStore, importStore } from "./core/backup.ts";
import { exportSourceMarkdown } from "./core/source-export.ts";
import { compressSnapshots } from "./core/compress-snapshots.ts";
import { VERSION, requireVersion } from "./version.ts";

const USAGE = `docify <command> [options]

Preparation (may use the network or the configured graph provider):
  setup                         install the pinned Graphify runtime and download the embedding model
  add <library> <path|url> [--git] [--version V] [--id ID] [--crawler builtin|crawl4ai|browserless]
                                [--ignore REGEX ...] [--graph-ignore REGEX ...] [--include-code] [--title T] [--group G ...]
                                --include-code: a local folder also gives code and config files.
  crawler <source-id> <builtin|crawl4ai|browserless|default>
  ignore <source-id> [--ignore REGEX ...] [--graph-ignore REGEX ...] [--no-ignore] [--no-graph-ignore]
                                [--include-code | --no-include-code]
                                paths left out of a source, as regular expressions over the
                                document path. --ignore: not collected at all. --graph-ignore:
                                searchable, but not in the graph. Each option replaces its list,
                                --no-... removes it; without options the current lists are shown.
                                Applies at the next prepare.
  schedule <source-id> ["minute hour day month weekday" | --clear]
                                show, set or disable automatic prepare (server local time).
                                Only runs while docify serve is up; missed runs are skipped.
  title <source-id> [title] [--clear]
                                show or set the display name of a source; the id does not change
  group <name> [add|remove <source-id> ...]
                                show a group, or add sources to it or remove them; a group
                                exists while it has sources
  groups [--json]               list source groups and their sources
  summarize <source-id> [--force] generate and save a collection summary using the configured OpenAI graph provider
  prepare <source-id> [--no-graph] [--force] [--summary]
  prepare <source-id> --graph-only [--force]
                                retry only the graph after a prepare failed in the graph phase,
                                from that attempt's saved snapshot, passages and vectors (no collecting)
  prepare <source-id> --resume | --restart
                                the pages of an interrupted or failed crawl are kept: --resume continues
                                with them, --restart crawls again from the start; after Ctrl+C a plain
                                prepare refuses until you choose one
  discard <source-id>           delete the saved crawl of a source
  remove <source-id>

Queries (local and offline only):
  sources [topic] [--json]       discover collections using saved summaries, or list all sources
  grep <literal> (--source ID | --group G | --library L) [--version V] [--ignore-case]
                                [--path-prefix PREFIX] [--path-glob GLOB] [--context-lines N]
                                [--max-matches N] [--max-tokens N] [--cursor C] [--json]
  search <query> [--library L] [--version V] [--source ID] [--group G] [--mode combined|lexical|vector|graph] [--max-tokens N] [--graph-weight W] [--json]
  search --query Q [--query Q ...] [same options]
                                up to 8 queries in one call, sharing --max-tokens
                                (default 1400 per query)
  scope [--library L] [--version V] [--source ID] [--group G] [--json]
                                show what search would search with these filters
  read <passage-id> [--max-tokens N] [--json]
  outline <source-id> [--detail sections|paths] [--path PREFIX] [--path-glob GLOB ...]
                                [--cursor C] [--max-tokens N] [--json]
  open <source-id> <path> [--heading H | --start-line N [--end-line N] | --cursor C]
                                [--expected-revision R] [--max-tokens N] [--json]
                                use --start-line 1 to read exact normalized text to EOF
  pin <library> [version]       pin (or unpin) a version in ./.docify.json
  export-source <source-id> [file.tar.gz] [--with-graph] [--force]
                                the source's Markdown as a .tar.gz with a manifest; --with-graph
                                adds graph.json; default file name <source>-<generation>.tar.gz

Backup (the database, settings and prepared snapshots; not models or the Graphify runtime):
  export <file.tar.gz> [--force]
                                write the whole store to one file; --force overwrites the file
  import <file.tar.gz> [--force] [--keep-config]
                                replace the store with a backup; --force when the store has
                                sources (they are moved aside, not deleted); --keep-config keeps
                                this machine's config.json. Restart running serve/mcp afterwards.
  compress                      gzip the snapshot files of sources prepared before Docify stored
                                them gzipped; frees disk space, changes no search result

Servers:
  serve [--port 4747] [--host 127.0.0.1] [--allowed-host HOST]
                                web UI; optional DOCIFY_WEB_TOKEN, DOCIFY_ALLOWED_HOSTS
                                and DOCIFY_SOURCE_ROOTS are read from the environment;
                                DOCIFY_MCP_TOKENS also serves MCP over HTTP at /mcp;
                                DOCIFY_GITHUB_CLIENT_ID, DOCIFY_GITHUB_CLIENT_SECRET and
                                DOCIFY_ADMINS configure GitHub sign-in; DOCIFY_ACCOUNTS_ENABLED
                                can require (true) or disable (false) accounts
  mcp [--require X.Y.Z]         MCP server on stdio; refuses to start when docify is older than X.Y.Z
  --qmd-rerank-url URL          opt in to a trusted TEI endpoint for search, serve or mcp

  --version                     print the docify version
`;

async function main(argv: string[]) {
  const [command, ...rest] = argv;
  // Checked before parseArgs: elsewhere --version is the library version option.
  if (command === "--version" || command === "-v") {
    console.log(VERSION);
    return;
  }
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      version: { type: "string" },
      id: { type: "string" },
      library: { type: "string" },
      source: { type: "string", multiple: true },
      group: { type: "string", multiple: true },
      title: { type: "string" },
      clear: { type: "boolean" },
      query: { type: "string", multiple: true },
      mode: { type: "string" },
      "max-tokens": { type: "string" },
      path: { type: "string" },
      detail: { type: "string" },
      "path-glob": { type: "string", multiple: true },
      json: { type: "boolean" },
      "no-graph": { type: "boolean" },
      "graph-only": { type: "boolean" },
      resume: { type: "boolean" },
      restart: { type: "boolean" },
      summary: { type: "boolean" },
      force: { type: "boolean" },
      "keep-config": { type: "boolean" },
      "with-graph": { type: "boolean" },
      port: { type: "string" },
      host: { type: "string" },
      "allowed-host": { type: "string", multiple: true },
      "ignore-case": { type: "boolean" },
      "path-prefix": { type: "string" },
      "context-lines": { type: "string" },
      "max-matches": { type: "string" },
      "graph-weight": { type: "string" },
      "qmd-rerank-url": { type: "string" },
      require: { type: "string" },
      heading: { type: "string" },
      "start-line": { type: "string" },
      "end-line": { type: "string" },
      "expected-revision": { type: "string" },
      cursor: { type: "string" },
      git: { type: "boolean" },
      crawler: { type: "string" },
      ignore: { type: "string", multiple: true },
      "graph-ignore": { type: "string", multiple: true },
      "no-ignore": { type: "boolean" },
      "no-graph-ignore": { type: "boolean" },
      "include-code": { type: "boolean" },
      "no-include-code": { type: "boolean" },
    },
  });
  if (!command || command === "help" || command === "--help") {
    console.log(USAGE);
    return;
  }
  if (command === "mcp") {
    if (values.require) {
      try {
        requireVersion(values.require);
      } catch (err) {
        throw new DocifyError("version_mismatch", err instanceof Error ? err.message : String(err));
      }
    }
    await import("./mcp/stdio.ts").then((m) => m.startMcp(values["qmd-rerank-url"]));
    return;
  }
  if (command === "serve") {
    const port = Number(values.port ?? process.env.DOCIFY_PORT ?? 4747);
    const host = values.host ?? process.env.DOCIFY_HOST;
    await import("./web/server.ts").then((m) => m.startServer(port, { host, allowedHosts: values["allowed-host"], accounts: m.accountsFromEnv(), qmdRerankUrl: values["qmd-rerank-url"] }));
    return;
  }
  if (command === "grep") {
    if (positionals.length !== 1) throw new DocifyError("invalid_input", "give one quoted literal pattern");
    const number = (v: string | undefined) => v === undefined ? undefined : /^\d+$/.test(v) ? Number(v) : NaN;
    let config;
    try { config = loadConfig(); }
    catch { throw new DocifyError("unavailable", "Cannot read prepared store configuration"); }
    const r = grepReadOnly(config, { pattern: positionals[0]!, sources: values.source, groups: values.group, library: values.library, version: values.version,
      project: process.env.DOCIFY_PROJECT ?? process.cwd(), caseSensitive: !values["ignore-case"], pathPrefix: values["path-prefix"],
      pathGlobs: values["path-glob"], contextLines: number(values["context-lines"]), maxMatches: number(values["max-matches"]),
      maxTokens: number(values["max-tokens"]), cursor: values.cursor });
    console.log(values.json ? JSON.stringify(r, null, 2) : r.text);
    if (r.status !== "ok" && r.status !== "partial") process.exitCode = 3;
    return;
  }
  const queryOnly = ["sources", "scope", "read", "search", "open", "outline", "groups"].includes(command);
  const docify = new Docify({}, queryOnly ? "query" : "writer", command === "search" ? values["qmd-rerank-url"] : undefined);
  try {
    switch (command) {
      case "setup":
        await setup(docify);
        break;
      case "add": {
        const [library, locator] = positionals;
        if (!library || !locator) throw new DocifyError("invalid_input", "usage: docify add <library> <path|url> [--git] [--version V]");
        const kind = values.git ? "git" : /^https?:\/\//.test(locator) ? "url" : "local";
        const s = docify.addSource({ library, locator, kind, version: values.version ?? null, id: values.id, crawlProvider: values.crawler as CrawlProvider | undefined, ignore: values.ignore, graphIgnore: values["graph-ignore"], includeCode: values["include-code"], title: values.title, groups: values.group });
        console.log(`added ${s.id} (${s.kind} ${s.locator}). Run: docify prepare ${s.id}`);
        break;
      }
      case "schedule": {
        const [id, cron] = positionals;
        if (!id || positionals.length > 2 || (values.clear && cron !== undefined)) throw new DocifyError("invalid_input", 'usage: docify schedule <source-id> ["cron" | --clear]');
        if (values.clear || cron !== undefined) docify.setRefreshCron(id, cron ?? null);
        console.log(`${id}: ${JSON.parse(docify.requireSource(id).options).refreshCron ?? "off"}`);
        break;
      }
      case "ignore": {
        const id = positionals[0];
        if (!id) throw new DocifyError("invalid_input", "usage: docify ignore <source-id> [--ignore REGEX ...] [--graph-ignore REGEX ...] [--no-ignore] [--no-graph-ignore]");
        if (values.ignore && values["no-ignore"]) throw new DocifyError("invalid_input", "use either --ignore or --no-ignore");
        if (values["graph-ignore"] && values["no-graph-ignore"]) throw new DocifyError("invalid_input", "use either --graph-ignore or --no-graph-ignore");
        const ignore = values["no-ignore"] ? null : values.ignore;
        if (values["include-code"] && values["no-include-code"]) throw new DocifyError("invalid_input", "use either --include-code or --no-include-code");
        const graphIgnore = values["no-graph-ignore"] ? null : values["graph-ignore"];
        const includeCode = values["include-code"] ? true : values["no-include-code"] ? false : undefined;
        const changed = ignore !== undefined || graphIgnore !== undefined || includeCode !== undefined;
        const options = JSON.parse((changed ? docify.updateSourceIgnore(id, { ignore, graphIgnore, includeCode }) : docify.requireSource(id)).options) as { ignore?: string[]; graphIgnore?: string[]; includeCode?: boolean };
        const list = (patterns: string[] | undefined) => (patterns?.length ? patterns.map((p) => `\n    ${p}`).join("") : " none");
        console.log(`${id}\n  ignored paths:${list(options.ignore)}\n  left out of the graph:${list(options.graphIgnore)}${options.includeCode ? "\n  code and config files: included" : ""}`);
        if (changed) console.log(`Run: docify prepare ${id}`);
        break;
      }
      case "title": {
        const [id, ...words] = positionals;
        if (!id) throw new DocifyError("invalid_input", "usage: docify title <source-id> [title] [--clear]");
        if (values.clear && words.length) throw new DocifyError("invalid_input", "give a title or --clear, not both");
        const source = values.clear || words.length ? docify.updateSourceLabels(id, { title: values.clear ? null : words.join(" ") }) : docify.requireSource(id);
        const { title } = sourceLabels(source);
        console.log(title ? `${id}: ${title}` : `${id}: no title`);
        break;
      }
      case "group": {
        const [name, action, ...ids] = positionals;
        if (!name || (action && action !== "add" && action !== "remove") || (action && !ids.length)) {
          throw new DocifyError("invalid_input", "usage: docify group <name> [add|remove <source-id> ...]");
        }
        const [group] = validateGroups([name]);
        // Check every id first, so a typo does not leave half the list applied.
        for (const id of ids) docify.requireSource(id);
        for (const id of ids) docify.setSourceGroup(id, group!, action === "add");
        const members = docify.listGroups().find((g) => g.name === group)?.sources ?? [];
        console.log(members.length ? `${group}: ${members.join(", ")}` : `${group}: no sources`);
        break;
      }
      case "groups": {
        const list = docify.listGroups();
        console.log(values.json ? JSON.stringify(list, null, 2) : list.length ? list.map((g) => `${g.name}: ${g.sources.join(", ")}`).join("\n") : "No source groups. Create one with docify group <name> add <source-id> ...");
        break;
      }
      case "crawler": {
        const [id, provider] = positionals;
        if (!id || !provider) throw new DocifyError("invalid_input", "usage: docify crawler <source-id> <builtin|crawl4ai|browserless|default>");
        docify.updateSourceCrawler(id, provider === "default" ? null : provider as CrawlProvider);
        console.log(`updated crawler for ${id}: ${provider}`);
        break;
      }
      case "prepare": {
        const id = positionals[0];
        if (!id) throw new DocifyError("invalid_input", "usage: docify prepare <source-id>");
        const controller = new AbortController();
        process.on("SIGINT", () => controller.abort());
        const timer = setInterval(() => {
          const g = docify.generations(id)[0];
          if (g?.status === "staging") console.error(`  ${g.phase} ${g.progress ?? ""}`);
        }, 2000);
        try {
          if (values["graph-only"] && values["no-graph"]) throw new DocifyError("invalid_input", "use either --graph-only or --no-graph");
          let r;
          try {
            r = await docify.prepare(id, { graph: !values["no-graph"], graphOnly: values["graph-only"], force: values.force, resume: values.resume, restart: values.restart, signal: controller.signal });
          } catch (err) {
            if (controller.signal.aborted && !values["graph-only"]) tellPaused(docify, id);
            throw err;
          }
          console.log(`${r.status} ${r.sourceId} generation ${r.generationId}: ${JSON.stringify(r.stats)}`);
          const missing = (r.stats.graphMissing as string[] | undefined) ?? [];
          const warned = ((r.stats.graphWarnings as string[] | undefined) ?? []).length > 0;
          if (r.status === "activated" && (missing.length || warned)) {
            const shown = missing.slice(0, 5).join(", ") + (missing.length > 5 ? ` (+${missing.length - 5} more)` : "");
            console.error(`warning: graph is partial${missing.length ? `, no nodes for ${missing.length} document(s): ${shown}` : ""}. The next prepare retries them.`);
          }
          if (values.summary) {
            try {
              console.log(JSON.stringify(await summarizeSource(docify, id, { signal: controller.signal }), null, 2));
            } catch (err) {
              console.error(`Preparation succeeded, but summary generation failed: ${err instanceof Error ? err.message : "unknown error"}. Retry with docify summarize ${id}.`);
              process.exitCode = 1;
            }
          }
        } finally {
          clearInterval(timer);
        }
        break;
      }
      case "remove":
        docify.removeSource(positionals[0] ?? "");
        console.log(`removed ${positionals[0]}`);
        break;
      case "discard": {
        const id = positionals[0];
        if (!id) throw new DocifyError("invalid_input", "usage: docify discard <source-id>");
        console.log(docify.discardSavedCrawl(id) ? `discarded ${id}` : `nothing saved for ${id}`);
        break;
      }
      case "summarize": {
        const id = positionals[0];
        if (!id) throw new DocifyError("invalid_input", "usage: docify summarize <source-id> [--force]");
        const controller = new AbortController();
        const cancel = () => controller.abort();
        process.once("SIGINT", cancel);
        try {
          const summary = await summarizeSource(docify, id, { force: values.force, signal: controller.signal });
          console.log(JSON.stringify(summary, null, 2));
        } finally {
          process.off("SIGINT", cancel);
        }
        break;
      }
      case "sources": {
        const list = positionals.length ? discoverSources(docify, positionals.join(" ")) : sources(docify);
        console.log(values.json ? JSON.stringify(list, null, 2) : positionals.length && !list.length ? "No matching documentation collections. Run docify sources to list all sources." : renderSources(list));
        const crawls = values.json ? "" : renderSavedCrawls(list);
        if (crawls) console.log(`\n${crawls}`);
        break;
      }
      case "search": {
        const query = positionals.join(" ");
        const common = {
          library: values.library,
          version: values.version,
          sources: values.source,
          groups: values.group,
          mode: (values.mode as Mode | undefined) ?? "combined",
          maxTokens: values["max-tokens"] ? Number(values["max-tokens"]) : undefined,
          project: process.env.DOCIFY_PROJECT ?? process.cwd(),
          graphWeight: values["graph-weight"] ? Number(values["graph-weight"]) : undefined,
        };
        if (values.query) {
          if (query) throw new DocifyError("invalid_input", "give a positional query or --query, not both");
          const m = await searchMany(docify, { ...common, queries: values.query });
          console.log(values.json ? JSON.stringify(m, null, 2) : m.text);
          if (m.queries.some((q) => q.status !== "ok")) process.exitCode = 3;
          break;
        }
        const r = await search(docify, { ...common, query });
        console.log(values.json ? JSON.stringify(r, null, 2) : r.text);
        if (r.status !== "ok") process.exitCode = 3;
        break;
      }
      case "scope": {
        const r = scope(docify, { library: values.library, version: values.version, sources: values.source, groups: values.group, project: process.env.DOCIFY_PROJECT ?? process.cwd() });
        console.log(values.json ? JSON.stringify(r, null, 2) : r.text);
        if (r.status !== "ok") process.exitCode = 3;
        break;
      }
      case "read": {
        const r = read(docify, positionals[0] ?? "", values["max-tokens"] ? Number(values["max-tokens"]) : undefined);
        console.log(values.json ? JSON.stringify(r, null, 2) : r.text);
        if (r.status === "unavailable") process.exitCode = 3;
        break;
      }
      case "outline": {
        const detail = values.detail;
        if (detail !== undefined && detail !== "sections" && detail !== "paths") throw new DocifyError("invalid_input", "--detail must be sections or paths");
        const r = outline(docify, { source: positionals[0] ?? "", path: values.path, pathGlobs: values["path-glob"], detail, cursor: values.cursor, maxTokens: values["max-tokens"] ? Number(values["max-tokens"]) : undefined });
        console.log(values.json ? JSON.stringify(r, null, 2) : r.text);
        if (r.status !== "ok") process.exitCode = 3;
        break;
      }
      case "open": {
        const r = open(docify, {
          source: positionals[0] ?? "", path: positionals[1] ?? "", heading: values.heading,
          startLine: values["start-line"] === undefined ? undefined : Number(values["start-line"]),
          endLine: values["end-line"] === undefined ? undefined : Number(values["end-line"]),
          expectedRevision: values["expected-revision"], cursor: values.cursor,
          maxTokens: values["max-tokens"] === undefined ? undefined : Number(values["max-tokens"]),
        });
        console.log(values.json ? JSON.stringify(r, null, 2) : r.text);
        if (r.status !== "ok") process.exitCode = 3;
        break;
      }
      case "pin": {
        const [library, version] = positionals;
        if (!library) throw new DocifyError("invalid_input", "usage: docify pin <library> [version]");
        const file = Docify.writePin(process.cwd(), library.toLowerCase(), version ?? null);
        console.log(version ? `pinned ${library}@${version} in ${file}` : `unpinned ${library} in ${file}`);
        break;
      }
      case "export-source": {
        const [id, file] = positionals;
        if (!id) throw new DocifyError("invalid_input", "usage: docify export-source <source-id> [file.tar.gz] [--with-graph] [--force]");
        const { bytes, filename, manifest } = await exportSourceMarkdown(docify, id, { graph: values["with-graph"] });
        const target = resolve(file ?? filename);
        if (existsSync(target) && !values.force) throw new DocifyError("exists", `${target} exists; pass --force to overwrite it`);
        const tmp = `${target}.${process.pid}.tmp`;
        writeFileSync(tmp, bytes);
        renameSync(tmp, target);
        console.log(`exported ${manifest.documents.length} document(s)${manifest.graph.included ? " and the graph" : ""} of ${manifest.source} (generation ${manifest.generation}) to ${target}`);
        break;
      }
      case "export": {
        const file = positionals[0];
        if (!file) throw new DocifyError("invalid_input", "usage: docify export <file.tar.gz> [--force]");
        const target = resolve(file);
        if (existsSync(target) && !values.force) throw new DocifyError("exists", `${target} exists; pass --force to overwrite it`);
        const { bytes, manifest } = await exportStore(docify);
        const tmp = `${target}.${process.pid}.tmp`;
        writeFileSync(tmp, bytes, { mode: 0o600 });
        renameSync(tmp, target);
        const mb = (bytes.length / 1024 / 1024).toFixed(1);
        console.log(`exported ${manifest.sources.length} source(s), ${Object.keys(manifest.files).length} files, ${mb} MB to ${target}`);
        break;
      }
      case "import": {
        const file = positionals[0];
        if (!file) throw new DocifyError("invalid_input", "usage: docify import <file.tar.gz> [--force] [--keep-config]");
        const r = await importStore(docify, readFileSync(resolve(file)), { force: values.force, keepConfig: values["keep-config"] });
        console.log(`imported ${r.sources.length} source(s) from a backup made ${r.createdAt} by Docify ${r.docifyVersion} into ${docify.config.home}`);
        if (r.movedAside) console.log(`the previous store is in ${r.movedAside}`);
        if (r.droppedConfigKeys.length) console.log(`kept this machine's ${r.droppedConfigKeys.join(", ")}; the backup's values were ignored`);
        console.log("restart running `docify serve` and `docify mcp` processes so they read the imported store");
        break;
      }
      case "compress": {
        const r = await compressSnapshots(docify);
        const mb = (n: number) => (n / 1_000_000).toFixed(1);
        console.log(r.files ? `gzipped ${r.files} snapshot file(s): ${mb(r.bytesBefore)} MB before, ${mb(r.bytesAfter)} MB now` : "no snapshot files left to gzip");
        for (const s of r.skipped) console.error(`left as it is: ${s.sourceId} generation ${s.generationId} ${s.file}: ${s.reason}`);
        if (r.skipped.length) process.exitCode = 1;
        break;
      }
      default:
        throw new DocifyError("invalid_input", `unknown command ${command}\n\n${USAGE}`);
    }
  } finally {
    docify.close();
  }
}

function tellPaused(docify: Docify, id: string) {
  try {
    const saved = docify.savedCrawl(id);
    if (!saved) return;
    console.error(`paused ${id}: ${saved.pages} pages saved from a crawl started ${saved.startedAt}`);
    console.error(`continue:   docify prepare ${id} --resume`);
    console.error(`start over: docify prepare ${id} --restart`);
  } catch {
    // Never replace the error that stopped the prepare.
  }
}

async function setup(docify: Docify) {
  const project = resolve(import.meta.dir, "..", "tools", "graphify");
  const venv = join(docify.config.home, "graphify-venv");
  console.log(`installing pinned Graphify from ${project} into ${venv}`);
  const proc = Bun.spawn(["uv", "sync", "--frozen", "--project", project], {
    env: { ...process.env, UV_PROJECT_ENVIRONMENT: venv },
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await proc.exited) !== 0) throw new Error("uv sync failed");
  if (!existsSync(docify.config.graphifyBin)) console.warn(`warning: graphify not found at ${docify.config.graphifyBin}; set DOCIFY_GRAPHIFY_BIN`);
  if (docify.config.embeddingProvider === "ollama") {
    // The model lives on the Ollama server (docker-compose.yml pulls it); check it answers.
    console.log(`checking Ollama at ${docify.config.embeddingUrl} for ${docify.config.embeddingModel}`);
    await embedTexts(docify.config, ["docify setup check"]);
    console.log(`setup complete; queries embed through ${docify.config.embeddingUrl}`);
  } else if (docify.config.embeddingProvider === "openai") {
    const urlEnv = docify.config.embeddingBaseUrlEnv;
    console.log(`checking the embedding server in ${urlEnv} for ${docify.config.embeddingModel}`);
    await embedTexts(docify.config, ["docify setup check"]);
    console.log(`setup complete; queries embed through the server in ${urlEnv}, so they need the network`);
  } else {
    console.log(`downloading embedding model ${docify.config.embeddingModel} into ${docify.config.modelsDir}`);
    await loadEmbedder(docify.config, true);
    console.log("setup complete; queries now run offline");
  }
}

main(Bun.argv.slice(2)).catch((err) => {
  if (err instanceof DocifyError) console.error(`error (${err.code}): ${err.message}`);
  else console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exitCode = process.exitCode || 1;
});
