// The opt-in agent request log: one logs.sqlite entry per MCP tool call, with the response text
// stored apart. With logAgentRequests off (the default) a tool call writes nothing.
import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createMcpServer } from "../src/mcp/tools.ts";
import { AGENT_RESPONSE_BYTES, AGENT_RESPONSE_LIMIT, LogStore } from "../src/core/logs.ts";
import { loadConfig, validateConfigPatch } from "../src/core/config.ts";
import { startServer } from "../src/web/server.ts";
import { fakeGraph, newDocify, tempDir, writeDocs } from "./helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0)) await fn(); });

async function store(logAgentRequests: boolean) {
  const home = tempDir();
  const d = newDocify(home, { logAgentRequests });
  cleanup.push(() => d.close());
  d.addSource({ library: "walrus", version: "1", kind: "local", locator: writeDocs(tempDir("docify-src-"), { "a.md": "# Walrus\n\n## Tusks\n\nWalrus tusks are long teeth used for hauling out on ice.\n" }) });
  await d.prepare("walrus@1", { graphRunner: fakeGraph });
  return { home, d };
}

async function connect(d: ReturnType<typeof newDocify>, home: string, name = "fixture-agent") {
  const server = createMcpServer(d, home);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name, version: "1.0.0" });
  await client.connect(b);
  cleanup.unshift(() => client.close());
  return client;
}

const agentRows = (home: string) => {
  const file = join(home, "logs.sqlite");
  if (!existsSync(file)) return [];
  const db = new Database(file, { readonly: true });
  try {
    const columns = db.query<{ name: string }, []>("PRAGMA table_info(logs)").all().map((c) => c.name);
    if (!columns.includes("kind")) return [];
    return db.query<{ seq: number; text: string; detail: string; response: string | null }, []>("SELECT seq, text, detail, response FROM logs WHERE kind = 'agent' ORDER BY seq").all();
  } finally { db.close(); }
};
// The entry is written on a timer after the response, so wait for it.
async function settle() { await Bun.sleep(30); }
const textOf = (r: any) => r.content[0].text as string;

test("logAgentRequests is a boolean setting, off by default", () => {
  expect(newDocify(tempDir()).config.logAgentRequests).toBe(false);
  expect(validateConfigPatch({ logAgentRequests: true })).toEqual({ logAgentRequests: true });
  expect(() => validateConfigPatch({ logAgentRequests: "yes" })).toThrow(/logAgentRequests must be true or false/);
});

test("with the key off, tool calls write no log entry", async () => {
  const { home, d } = await store(false);
  const before = agentRows(home).length;
  const lines = d.logs.read(0, 1000).lines.length;
  const client = await connect(d, home);
  await client.callTool({ name: "docs_search", arguments: { query: "walrus tusks", sources: ["walrus@1"] } });
  await client.callTool({ name: "docs_sources", arguments: {} });
  await settle();
  expect(agentRows(home).length).toBe(before);
  expect(d.logs.read(0, 1000).lines.length).toBe(lines);
});

test("with the key on, each tool call is one entry with tool, summary, status, tokens, client and the exact response", async () => {
  const { home, d } = await store(true);
  const client = await connect(d, home);
  const search = await client.callTool({ name: "docs_search", arguments: { query: "walrus tusks", sources: ["walrus@1"] } });
  const passage = textOf(search).match(/p_[0-9a-f]{20}/)![0];
  const read = await client.callTool({ name: "docs_read", arguments: { id: passage } });
  const missing = await client.callTool({ name: "docs_outline", arguments: { source: "nope@1" } });
  await settle();

  const page = d.logs.read(0, 1000, undefined, { kind: "agent" });
  expect(page.lines.map((l) => [l.source, l.kind, l.tool, l.status, l.client, l.hasResponse, l.truncated])).toEqual([
    ["agent", "agent", "docs_search", "ok", "fixture-agent", true, false],
    ["agent", "agent", "docs_read", "ok", "fixture-agent", true, false],
    ["agent", "agent", "docs_outline", "source_unknown", "fixture-agent", true, false],
  ]);
  expect(page.lines[0]!.text).toContain("walrus tusks in walrus@1");
  expect(page.lines[1]!.text).toContain(passage);
  expect(page.lines.every((l) => (l.tokens ?? 0) > 0)).toBe(true);
  expect(d.logs.readResponse(page.lines[0]!.seq)!.text).toBe(textOf(search));
  expect(d.logs.readResponse(page.lines[1]!.seq)!.text).toBe(textOf(read));
  expect(d.logs.readResponse(page.lines[2]!.seq)!.text).toBe(textOf(missing));
  // Other lines carry no agent fields and have no response.
  const other = d.logs.read(0, 1000, undefined, { kind: "other" }).lines;
  expect(other.length).toBeGreaterThan(0);
  expect(other.every((l) => l.kind === null && l.tool === undefined)).toBe(true);
  expect(d.logs.readResponse(other[0]!.seq)).toBeNull();
});

test("every registered tool is logged", async () => {
  const { home, d } = await store(true);
  const client = await connect(d, home);
  const tools = (await client.listTools()).tools.map((t) => t.name).sort();
  const args: Record<string, Record<string, unknown>> = {
    docs_search: { query: "tusks" }, docs_grep: { pattern: "tusks", sources: ["walrus@1"] }, docs_read: { id: "p_00000000000000000000" },
    docs_outline: { source: "walrus@1" }, docs_open: { source: "walrus@1", path: "a.md" }, docs_sources: {}, docs_scope: { sources: ["walrus@1"] },
    docs_groups: {}, docs_group: { name: "missing" },
  };
  expect(tools).toEqual(Object.keys(args).sort());
  for (const name of tools) await client.callTool({ name, arguments: args[name] });
  await settle();
  expect(d.logs.read(0, 1000, undefined, { kind: "agent" }).lines.map((l) => l.tool).sort()).toEqual(tools);
});

test("a response is capped at 64 KiB with a mark, redacted, and only the newest keep their text", async () => {
  const home = tempDir();
  const name = "DOCIFY_TEST_AGENT_SECRET";
  const previous = process.env[name];
  process.env[name] = "agent-secret-never-store";
  const logs = new LogStore(() => ({ ...newDocify(home).config, embeddingApiKeyEnv: name }));
  cleanup.push(() => { logs.close(); if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  const big = `${"é".repeat(AGENT_RESPONSE_BYTES)} agent-secret-never-store`;
  logs.appendAgent({ tool: "docs_open", summary: "q agent-secret-never-store", status: "ok", tokens: 9, client: "c", response: big, error: false });
  logs.appendAgent({ tool: "docs_read", summary: "small", status: "ok", tokens: 1, client: null, response: "token=agent-secret-never-store", error: false });
  const [first, second] = logs.read(0, 10).lines;
  const stored = logs.readResponse(first!.seq)!;
  expect(first!.truncated).toBe(true);
  expect(stored.truncated).toBe(true);
  expect(new TextEncoder().encode(stored.text).length).toBeLessThanOrEqual(AGENT_RESPONSE_BYTES + 100);
  expect(stored.text).toEndWith("[truncated by Docify: the response was longer than 64 KiB]");
  expect(stored.text).not.toContain("�");
  expect(logs.readResponse(second!.seq)!.text).toBe("token=[REDACTED]");
  const raw = new Database(join(home, "logs.sqlite"), { readonly: true });
  expect(JSON.stringify(raw.query("SELECT * FROM logs").all())).not.toContain("agent-secret-never-store");
  raw.close();

  for (let i = 0; i < AGENT_RESPONSE_LIMIT; i++) logs.appendAgent({ tool: "docs_read", summary: String(i), status: "ok", tokens: 1, client: null, response: `r${i}`, error: false });
  expect(logs.readResponse(first!.seq)).toBeNull();
  expect(logs.read(0, 1).lines[0]!.hasResponse).toBe(false);
  expect(logs.read(0, 1000).lines.filter((l) => l.hasResponse).length).toBe(AGENT_RESPONSE_LIMIT);
});

test("a logs.sqlite from before the agent columns is read and then migrated in place", async () => {
  const home = tempDir();
  const old = new Database(join(home, "logs.sqlite"), { create: true });
  old.run(`CREATE TABLE logs (seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, source TEXT NOT NULL, stream TEXT NOT NULL, level TEXT NOT NULL, text TEXT NOT NULL)`);
  old.run("INSERT INTO logs (ts, source, stream, level, text) VALUES (?, 'old', 'system', 'info', 'from before')", [new Date().toISOString()]);
  old.close();
  const logs = new LogStore(() => newDocify(home).config);
  cleanup.push(() => logs.close());
  expect(logs.read().lines.map((l) => [l.text, l.kind])).toEqual([["from before", null]]);
  expect(logs.read(0, 10, undefined, { kind: "agent" }).lines).toEqual([]);
  logs.appendAgent({ tool: "docs_search", summary: "x", status: "ok", tokens: 1, client: null, response: "body", error: false });
  logs.appendAgent({ tool: "docs_search", summary: "y", status: "ok", tokens: 1, client: null, response: "body", error: false });
  expect(logs.read().lines.map((l) => l.kind)).toEqual([null, "agent", "agent"]);
});

test("malformed agent metadata is a read error, not a plain line", async () => {
  const home = tempDir();
  const logs = new LogStore(() => newDocify(home).config);
  cleanup.push(() => logs.close());
  logs.appendAgent({ tool: "docs_search", summary: "x", status: "ok", tokens: 1, client: null, response: "body", error: false });
  expect(logs.read().lines[0]!.tool).toBe("docs_search");
  const db = new Database(join(home, "logs.sqlite"));
  // Only the tool is wrong; every other field stays valid, so only the tool check can reject it.
  db.run("UPDATE logs SET detail = json_set(detail, '$.tool', 5)");
  db.close();
  expect(() => logs.read()).toThrow("could not be read");
});

test("a failed log write does not fail the tool call", async () => {
  const { home, d } = await store(true);
  const client = await connect(d, home);
  const original = d.logs.appendAgent.bind(d.logs);
  let calls = 0;
  d.logs.appendAgent = () => { calls++; throw new Error("fixture: disk full"); };
  cleanup.unshift(() => { d.logs.appendAgent = original; });
  const errors: unknown[] = [];
  const onError = (e: unknown) => errors.push(e);
  process.on("uncaughtException", onError);
  cleanup.unshift(() => process.off("uncaughtException", onError));
  const r = await client.callTool({ name: "docs_search", arguments: { query: "walrus tusks" } });
  expect(r.isError).toBeFalsy();
  expect(textOf(r)).toContain("status: ok");
  await settle();
  expect(calls).toBe(1);
  expect(errors).toEqual([]);
});

test("over HTTP the token's client is recorded and the Logs API returns the fields and the response", async () => {
  const { home, d } = await store(true);
  const server = await startServer(0, { docify: d, quiet: true, token: "w".repeat(32), mcpClients: [{ name: "claude", token: "c".repeat(32) }] });
  cleanup.unshift(() => server.stop(true));
  const base = `http://127.0.0.1:${server.port}`;
  const client = new Client({ name: "http-agent", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${"c".repeat(32)}` } } }));
  cleanup.unshift(() => client.close());
  const r = await client.callTool({ name: "docs_search", arguments: { query: "walrus tusks" } });
  await settle();
  const get = (path: string) => fetch(`${base}${path}`, { headers: { "x-docify-token": server.token! } });
  const page = await (await get("/api/logs?source=agent")).json();
  expect(page.lines.map((l: any) => [l.kind, l.tool, l.client, l.status, l.hasResponse])).toEqual([["agent", "docs_search", "claude", "ok", true]]);
  expect(page.lines[0].tokens).toBeGreaterThan(0);
  const response = await get(`/api/logs/${page.lines[0].seq}/response`);
  expect(response.status).toBe(200);
  expect((await response.json()).text).toBe(textOf(r));
  // Filters: level, substring over text and source, and kind.
  expect((await (await get("/api/logs?kind=agent&level=error")).json()).lines).toEqual([]);
  // A comma list is level IN (...): the Warnings segment asks for warn and error together.
  d.logs.append("fixture", "a warning", "system", "warn");
  d.logs.append("fixture", "an error", "system", "error");
  d.logs.append("fixture", "just info", "system", "info");
  const levels = async (q: string) => (await (await get(`/api/logs?source=fixture${q}`)).json()).lines.map((l: any) => l.text);
  expect(await levels("&level=warn,error")).toEqual(["a warning", "an error"]);
  expect(await levels("&level=warn")).toEqual(["a warning"]);
  expect(await levels("")).toEqual(["a warning", "an error", "just info"]);
  for (const bad of ["warn,nope", "warn,", ","]) expect((await get(`/api/logs?level=${bad}`)).status).toBe(400);
  expect((await (await get("/api/logs?q=WALRUS%20TUSKS")).json()).lines.map((l: any) => l.tool)).toEqual(["docs_search"]);
  const otherSeq = (await (await get("/api/logs?kind=other")).json()).lines[0].seq;
  expect((await get(`/api/logs/${otherSeq}/response`)).status).toBe(404);
  expect((await get("/api/logs/0/response")).status).toBe(400);
  expect((await fetch(`${base}/api/logs/${page.lines[0].seq}/response`)).status).toBe(401);
});

test("with a filter, hasOlder counts only matching lines, and capped still means the buffer dropped lines", async () => {
  const home = tempDir();
  const logs = new LogStore(() => newDocify(home).config);
  cleanup.push(() => logs.close());
  // Plain lines first, then the matching ones, so the oldest line in the file never matches.
  logs.append("plain", Array.from({ length: 20 }, (_, i) => `plain ${i}`).join("\n"));
  for (let i = 0; i < 5; i++) logs.appendAgent({ tool: "docs_read", summary: String(i), status: "ok", tokens: 1, client: null, response: "r", error: false });
  const all = logs.read(0, 1000, Number.MAX_SAFE_INTEGER, { kind: "agent" });
  expect([all.lines.length, all.hasOlder]).toEqual([5, false]);
  // A short page of the matches: the older matches exist, so hasOlder stays true.
  const tail = logs.read(0, 2, Number.MAX_SAFE_INTEGER, { kind: "agent" });
  expect([tail.lines.map((l) => l.text.split(" ")[1]), tail.hasOlder]).toEqual([["3:", "4:"], true]);
  const older = logs.read(0, 3, tail.lines[0]!.seq, { kind: "agent" });
  expect([older.lines.length, older.hasOlder]).toEqual([3, false]);
  // No match at all: nothing older either.
  expect(logs.read(0, 10, Number.MAX_SAFE_INTEGER, { source: "missing" })).toMatchObject({ lines: [], hasOlder: false });
  // capped stays on the whole buffer: a filtered read from 0 is not capped while seq 1 is still kept.
  expect(logs.read(0, 10, undefined, { kind: "agent" }).capped).toBe(false);
});

// Review of PR 108: the flag, redaction order, the cap, the migration and invalid input.

test("a running MCP server follows logAgentRequests saved by another process, without a restart", async () => {
  const home = tempDir();
  const writer = newDocify(home);
  cleanup.push(() => writer.close());
  writer.saveConfig({ logAgentRequests: true });
  // A second instance on the same store, as `docify mcp` next to `docify serve`; the flag is not an override.
  const other = newDocify(home);
  cleanup.push(() => other.close());
  const client = await connect(other, home);
  const ask = async (query: string) => { await client.callTool({ name: "docs_sources", arguments: { query } }); await settle(); };
  await ask("before-opt-out");
  writer.saveConfig({ logAgentRequests: false });
  await ask("after-opt-out");
  writer.saveConfig({ logAgentRequests: true });
  await ask("opted-in-again");
  expect(agentRows(home).map((r) => r.text.split(":")[0])).toEqual(["docs_sources before-opt-out", "docs_sources opted-in-again"]);
});

test("logAgentRequests in config.json must be a real boolean; a string never turns logging on", async () => {
  const bad = tempDir();
  writeFileSync(join(bad, "config.json"), JSON.stringify({ logAgentRequests: "false" }));
  expect(() => loadConfig(bad)).toThrow(/logAgentRequests must be true or false/);
  // A server already running when the file gains a string keeps logging off.
  const home = tempDir();
  const d = newDocify(home);
  cleanup.push(() => d.close());
  const client = await connect(d, home);
  writeFileSync(join(home, "config.json"), JSON.stringify({ logAgentRequests: "true" }));
  await client.callTool({ name: "docs_sources", arguments: { query: "string flag" } });
  await settle();
  expect(agentRows(home)).toEqual([]);
});

test("the summary is redacted before it is clipped, so no part of a secret at the cut is stored", async () => {
  const name = "DOCIFY_TEST_CLIP_SECRET";
  const secret = "synthetic-clip-secret-0123456789abcdef";
  const previous = process.env[name];
  process.env[name] = secret;
  cleanup.push(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  const home = tempDir();
  const d = newDocify(home, { logAgentRequests: true, embeddingApiKeyEnv: name });
  cleanup.push(() => d.close());
  const client = await connect(d, home);
  await client.callTool({ name: "docs_sources", arguments: { query: `${"a".repeat(279)}${secret}` } });
  await settle();
  const rows = agentRows(home);
  expect(rows.length).toBe(1);
  expect(JSON.stringify(rows)).not.toContain(secret.slice(0, 12));
  expect(rows[0]!.text.length).toBeLessThan(400);
});

test("a capped response including its mark stays within AGENT_RESPONSE_BYTES", () => {
  const home = tempDir();
  const d = newDocify(home);
  cleanup.push(() => d.close());
  for (const response of ["X".repeat(AGENT_RESPONSE_BYTES + 1), "é".repeat(AGENT_RESPONSE_BYTES)]) {
    d.logs.appendAgent({ tool: "docs_open", summary: "cap", status: "ok", tokens: 1, client: null, response, error: false });
    const seq = d.logs.read(0, 1000).lines.at(-1)!.seq;
    const stored = d.logs.readResponse(seq)!;
    expect(stored.truncated).toBe(true);
    expect(stored.text).toEndWith("[truncated by Docify: the response was longer than 64 KiB]");
    expect(new TextEncoder().encode(stored.text).length).toBeLessThanOrEqual(AGENT_RESPONSE_BYTES);
  }
  // Exactly at the bound is kept whole.
  d.logs.appendAgent({ tool: "docs_open", summary: "exact", status: "ok", tokens: 1, client: null, response: "Y".repeat(AGENT_RESPONSE_BYTES), error: false });
  const exact = d.logs.readResponse(d.logs.read(0, 1000).lines.at(-1)!.seq)!;
  expect([exact.truncated, exact.text.length]).toEqual([false, AGENT_RESPONSE_BYTES]);
});

const OLD_LOGS = `CREATE TABLE logs (seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, source TEXT NOT NULL, stream TEXT NOT NULL, level TEXT NOT NULL, text TEXT NOT NULL)`;

test("the logs.sqlite migration holds the write lock between its column check and its ALTERs", () => {
  const home = tempDir();
  const path = join(home, "logs.sqlite");
  const old = new Database(path, { create: true });
  old.run(OLD_LOGS);
  old.close();
  const d = newDocify(home);
  cleanup.push(() => d.close());
  const run = Database.prototype.run;
  let otherWriterBlocked: boolean | undefined;
  Database.prototype.run = function (this: Database, sql: string, ...args: unknown[]) {
    if (otherWriterBlocked === undefined && sql === "ALTER TABLE logs ADD COLUMN kind TEXT") {
      // A second connection tries to write while the first is migrating.
      const other = new Database(path);
      try {
        run.call(other, "PRAGMA busy_timeout = 0");
        run.call(other, "INSERT INTO logs (ts, source, stream, level, text) VALUES ('2026-01-01T00:00:00.000Z', 'other', 'system', 'info', 'other')");
        otherWriterBlocked = false;
      } catch { otherWriterBlocked = true; } finally { other.close(); }
    }
    return (run as (...a: unknown[]) => unknown).call(this, sql, ...args);
  } as typeof run;
  try { d.logs.append("first", "first writer row"); } finally { Database.prototype.run = run; }
  expect(otherWriterBlocked).toBe(true);
  expect(d.logs.read().lines.map((l) => l.text)).toEqual(["first writer row"]);
});

test("a column another writer already added counts as migrated, not as a failed write", () => {
  const home = tempDir();
  const path = join(home, "logs.sqlite");
  const old = new Database(path, { create: true });
  old.run(OLD_LOGS);
  old.run("ALTER TABLE logs ADD COLUMN kind TEXT"); // the other writer got this far
  old.close();
  const d = newDocify(home);
  cleanup.push(() => d.close());
  // The column check sees the table as it was before the other writer's ALTER.
  const query = Database.prototype.query;
  let stale = true;
  Database.prototype.query = function (this: Database, sql: string) {
    if (stale && sql === "PRAGMA table_info(logs)") {
      stale = false;
      return { all: () => ["seq", "ts", "source", "stream", "level", "text"].map((name) => ({ name })) } as never;
    }
    return query.call(this, sql);
  } as typeof query;
  const errors: unknown[] = [];
  const error = console.error;
  console.error = (...a: unknown[]) => { errors.push(a); };
  try { d.logs.append("first", "row after a concurrent migration"); } finally { Database.prototype.query = query; console.error = error; }
  expect(stale).toBe(false);
  expect(errors).toEqual([]);
  expect(d.logs.read().lines.map((l) => l.text)).toEqual(["row after a concurrent migration"]);
});

test("a tool call refused for invalid arguments is logged too", async () => {
  const { home, d } = await store(true);
  const client = await connect(d, home);
  const before = agentRows(home).length;
  const r = await client.callTool({ name: "docs_sources", arguments: { query: "" } });
  expect(r.isError).toBe(true);
  await settle();
  const rows = agentRows(home);
  expect(rows.length).toBe(before + 1);
  const last = rows.at(-1)!;
  expect(JSON.parse(last.detail)).toMatchObject({ tool: "docs_sources", status: "invalid_input" });
  expect(last.response).toBe(textOf(r));
  expect(d.logs.read(0, 1000).lines.at(-1)!.level).toBe("error");
});

// Review 2 of PR 108: one save can turn logging on and name a new credential variable. The running
// process must redact with the names config.json holds now and the ones it started with.
test("a running MCP server redacts credentials named in the same save that turned logging on", async () => {
  const names = { old: "DOCIFY_TEST_LIVE_OLD_KEY", fresh: "DOCIFY_TEST_LIVE_NEW_KEY" };
  const secrets = { old: "synthetic-live-old-credential", fresh: "synthetic-live-new-credential" };
  const previous = Object.values(names).map((n) => [n, process.env[n]] as const);
  process.env[names.old] = secrets.old;
  process.env[names.fresh] = secrets.fresh;
  cleanup.push(() => { for (const [n, v] of previous) if (v === undefined) delete process.env[n]; else process.env[n] = v; });
  const home = tempDir();
  const writer = newDocify(home);
  cleanup.push(() => writer.close());
  writer.saveConfig({ embeddingApiKeyEnv: names.old });
  const running = newDocify(home);
  cleanup.push(() => running.close());
  const client = await connect(running, home);
  writer.saveConfig({ logAgentRequests: true, embeddingApiKeyEnv: names.fresh });
  await client.callTool({ name: "docs_sources", arguments: { query: `${secrets.fresh} ${secrets.old}` } });
  await settle();
  const rows = agentRows(home);
  expect(rows.length).toBe(1);
  expect(rows[0]!.text).toContain("[REDACTED] [REDACTED]");
  const raw = new Database(join(home, "logs.sqlite"), { readonly: true });
  const stored = JSON.stringify(raw.query("SELECT * FROM logs").all());
  raw.close();
  expect(stored).not.toContain(secrets.fresh);
  expect(stored).not.toContain(secrets.old);
});

// Review 2 of PR 108: the crawl service keys are credentials too, under the names the process
// started with and the names config.json holds now.
test("log lines redact the Crawl4AI and Browserless keys of the startup and the live config", () => {
  const home = tempDir();
  const keys = {
    DOCIFY_TEST_C4A_START: "synthetic-crawl4ai-startup-key",
    DOCIFY_TEST_BL_START: "synthetic-browserless-startup-key",
    DOCIFY_TEST_C4A_LIVE: "synthetic-crawl4ai-live-key",
    DOCIFY_TEST_BL_LIVE: "synthetic-browserless-live-key",
  };
  const previous = Object.keys(keys).map((n) => [n, process.env[n]] as const);
  Object.assign(process.env, keys);
  const base = newDocify(home);
  const startup = { ...base.config, crawl4aiApiKeyEnv: "DOCIFY_TEST_C4A_START", browserlessApiKeyEnv: "DOCIFY_TEST_BL_START" };
  const live = { ...base.config, crawl4aiApiKeyEnv: "DOCIFY_TEST_C4A_LIVE", browserlessApiKeyEnv: "DOCIFY_TEST_BL_LIVE" };
  const logs = new LogStore(() => startup, () => [startup, live]);
  cleanup.push(() => { logs.close(); base.close(); for (const [n, v] of previous) if (v === undefined) delete process.env[n]; else process.env[n] = v; });
  for (const secret of Object.values(keys)) {
    logs.append("s@1", `crawl service said ${secret}`);
    logs.appendAgent({ tool: "docs_search", summary: secret, status: "ok", tokens: 1, client: null, response: secret, error: false });
  }
  expect(logs.read(0, 100, undefined, { kind: "other" }).lines.map((l) => l.text)).toEqual(Object.values(keys).map(() => "crawl service said [REDACTED]"));
  const raw = new Database(join(home, "logs.sqlite"), { readonly: true });
  const stored = JSON.stringify(raw.query("SELECT * FROM logs").all());
  raw.close();
  for (const secret of Object.values(keys)) expect(stored).not.toContain(secret);
});
