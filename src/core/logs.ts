import { Database } from "bun:sqlite";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { DocifyConfig } from "./config.ts";

export type LogStream = "stdout" | "stderr" | "system";
export type LogLevel = "info" | "warn" | "error";
export interface LogEntry {
  seq: number;
  ts: string;
  source: string;
  stream: LogStream;
  level: LogLevel;
  text: string;
  // "agent" for one MCP tool call (source "agent"); null for every other line.
  kind?: "agent" | null;
  tool?: string;
  status?: string;
  tokens?: number;
  client?: string | null;
  hasResponse?: boolean; // the response text can be read from /api/logs/{seq}/response
  truncated?: boolean; // the stored response was cut at AGENT_RESPONSE_BYTES
}
// cursor is the last line of this page; latest is the newest seq in the whole buffer, whatever the
// filter, so a live view can follow from there instead of replaying older non-matching lines.
export interface LogPage { lines: LogEntry[]; cursor: number; capped: boolean; latest: number }
export interface AgentRequest { tool: string; summary: string; status: string; tokens: number; client: string | null; response: string; error: boolean }
export const LOG_LIMIT = 10_000;
const MAX_LINE = 8192;
// Response text is the bulk of an agent entry, so it is capped per entry and kept only for the
// newest entries; older ones keep their line and metadata. Worst case about 32 MiB.
export const AGENT_RESPONSE_BYTES = 64 * 1024;
export const AGENT_RESPONSE_LIMIT = 500;
const TRUNCATED_MARK = "\n[truncated by Docify: the response was longer than 64 KiB]";
const SUMMARY_CHARS = 300;

// Cuts at a byte bound without splitting a UTF-8 sequence; the mark fits inside the bound.
function capBytes(text: string, max: number): { text: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= max) return { text, truncated: false };
  let end = max - new TextEncoder().encode(TRUNCATED_MARK).length;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return { text: new TextDecoder().decode(bytes.subarray(0, end)) + TRUNCATED_MARK, truncated: true };
}

export class LogReadError extends Error {}

// Several configs redact with the union of their variable names.
export function redactLog(text: string, config: DocifyConfig | readonly DocifyConfig[]): string {
  const configs: readonly DocifyConfig[] = Array.isArray(config) ? config : [config as DocifyConfig];
  const names = new Set<string | undefined>(["OPENAI_API_KEY", "LITELLM_API_KEY", "DOCIFY_GITHUB_CLIENT_SECRET"]);
  for (const c of configs) for (const name of [c.embeddingApiKeyEnv, c.graph?.apiKeyEnv, c.crawl4aiApiKeyEnv, c.browserlessApiKeyEnv]) names.add(name);
  let clean = text;
  for (const name of names) {
    const secret = name ? process.env[name] : undefined;
    if (secret) clean = clean.replaceAll(secret, "[REDACTED]");
  }
  return clean.replace(/(Bearer\s+)\S+/gi, "$1[REDACTED]")
    .replace(/([?&](?:token|api[_-]?key|access_token|password)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[REDACTED]@");
}

export interface LogFilter { source?: string; level?: LogLevel | LogLevel[]; q?: string; kind?: "agent" | "other" }
interface StoredRow { seq: number; ts: string; source: string; stream: LogStream; level: LogLevel; text: string; kind?: string | null; detail?: string | null; has_response?: number }
interface AgentDetail { tool: string; status: string; tokens: number; client: string | null; truncated: boolean }

// Malformed metadata is a read error like any other bad entry, never a line without its details.
function agentDetail(json: string | null | undefined): AgentDetail {
  const d = JSON.parse(typeof json === "string" ? json : "null");
  if (!d || typeof d !== "object" || typeof d.tool !== "string" || typeof d.status !== "string" || !Number.isSafeInteger(d.tokens) || d.tokens < 0 ||
    (d.client !== null && typeof d.client !== "string") || typeof d.truncated !== "boolean") throw new Error("invalid agent entry");
  return d;
}

function entryOf(row: StoredRow): LogEntry {
  const base: LogEntry = { seq: row.seq, ts: row.ts, source: row.source, stream: row.stream, level: row.level, text: row.text, kind: null };
  if (row.kind === undefined || row.kind === null) return base;
  if (row.kind !== "agent") throw new Error("invalid log kind");
  const d = agentDetail(row.detail);
  return { ...base, kind: "agent", tool: d.tool, status: d.status, tokens: d.tokens, client: d.client, truncated: d.truncated, hasResponse: row.has_response === 1 };
}

/** Separate from the document schema so adding diagnostics never requires rebuilding sources. */
export class LogStore {
  private writer?: Database;
  private warned = false;
  // redactWith gives the configs whose credential variable names are redacted; by default config().
  constructor(private readonly config: () => DocifyConfig, private readonly redactWith: () => readonly DocifyConfig[] = () => [config()]) {}

  append(source: string, text: string, stream: LogStream = "system", level: LogLevel = "info") {
    this.write((db) => {
      const clean = redactLog(text, this.redactWith());
      for (const line of clean.split(/\r\n|[\r\n]/)) {
        if (!line) continue;
        db.run("INSERT INTO logs (ts, source, stream, level, text) VALUES (?, ?, ?, ?, ?)", [new Date().toISOString(), source, stream, level, line.slice(0, MAX_LINE)]);
      }
    });
  }

  // One MCP tool call as one line, with its metadata in `detail` and the response text apart.
  appendAgent(entry: AgentRequest) {
    this.write((db) => {
      const config = this.redactWith();
      // Redact before clipping: a cut through a secret leaves a prefix no pattern matches.
      const whole = redactLog(entry.summary, config).replace(/\s+/g, " ").trim();
      const summary = whole.length > SUMMARY_CHARS ? `${whole.slice(0, SUMMARY_CHARS - 1)}…` : whole;
      const client = entry.client === null ? null : redactLog(entry.client, config).replace(/\s+/g, " ").slice(0, 200);
      const response = capBytes(redactLog(entry.response, config), AGENT_RESPONSE_BYTES);
      const line = `${entry.tool}${summary ? ` ${summary}` : ""}: ${entry.status}, ${entry.tokens} tokens${client ? ` (${client})` : ""}`;
      const detail = { tool: entry.tool, status: entry.status, tokens: entry.tokens, client, truncated: response.truncated };
      db.run("INSERT INTO logs (ts, source, stream, level, text, kind, detail, response) VALUES (?, 'agent', 'system', ?, ?, 'agent', ?, ?)",
        [new Date().toISOString(), entry.error ? "error" : "info", line.slice(0, MAX_LINE), JSON.stringify(detail), response.text]);
      db.run(`UPDATE logs SET response = NULL WHERE response IS NOT NULL AND seq <= (
        SELECT seq FROM logs WHERE response IS NOT NULL ORDER BY seq DESC LIMIT 1 OFFSET ?)`, [AGENT_RESPONSE_LIMIT]);
    });
  }

  private write(insert: (db: Database) => void) {
    try {
      if (!this.writer) {
        const file = join(this.config().home, "logs.sqlite");
        const db = new Database(file, { create: true, strict: true });
        try {
          chmodSync(file, 0o600);
          db.run("PRAGMA busy_timeout = 1000");
          db.run("PRAGMA journal_mode = WAL");
          db.run(`CREATE TABLE IF NOT EXISTS logs (
            seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, source TEXT NOT NULL,
            stream TEXT NOT NULL, level TEXT NOT NULL, text TEXT NOT NULL
          )`);
          // Added later: a logs.sqlite from an older version gains the columns in place. The check
          // and the ALTERs hold the write lock, so a second writer cannot add a column in between;
          // a column that exists anyway (an older writer without the lock) is already migrated.
          db.transaction(() => {
            const columns = new Set(db.query<{ name: string }, []>("PRAGMA table_info(logs)").all().map((c) => c.name));
            for (const [name, type] of [["kind", "TEXT"], ["detail", "TEXT"], ["response", "TEXT"]] as const) {
              if (columns.has(name)) continue;
              try {
                db.run(`ALTER TABLE logs ADD COLUMN ${name} ${type}`);
              } catch (err) {
                if (!String(err instanceof Error ? err.message : err).includes("duplicate column name")) throw err;
              }
            }
          }).immediate();
          this.writer = db;
        } catch (err) { db.close(); throw err; }
      }
      const db = this.writer;
      db.transaction(() => {
        insert(db);
        db.run("DELETE FROM logs WHERE seq <= (SELECT MAX(seq) - ? FROM logs)", [LOG_LIMIT]);
      }).immediate();
      this.warned = false;
    } catch {
      // Diagnostics must not turn a committed activation into a failed preparation.
      if (!this.warned) console.error("docify: could not write application logs; check the store permissions and disk space");
      this.warned = true;
    }
  }

  read(after = 0, limit = 1000, before?: number, filter: LogFilter = {}): LogPage & { hasOlder?: boolean } {
    if (before !== undefined && (!Number.isSafeInteger(before) || before < 1 || after !== 0)) throw new RangeError("invalid backward log cursor");
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new RangeError("invalid log cursor or limit");
    const file = join(this.config().home, "logs.sqlite");
    if (!existsSync(file)) return { lines: [], cursor: after, capped: false, latest: 0, ...(before !== undefined && { hasOlder: false }) };
    let db: Database | undefined;
    try {
      db = new Database(file, { readonly: true, strict: true });
      db.run("PRAGMA busy_timeout = 1000");
      return db.transaction(() => {
        // A reader opens read-only, so a file no writer has migrated yet has no agent columns.
        const columns = new Set(db!.query<{ name: string }, []>("PRAGMA table_info(logs)").all().map((c) => c.name));
        const agent = columns.has("kind") && columns.has("detail") && columns.has("response");
        const select = `SELECT seq, ts, source, stream, level, text${agent ? ", kind, detail, response IS NOT NULL AS has_response" : ""} FROM logs`;
        const where: string[] = [];
        const args: (string | number)[] = [];
        if (filter.source !== undefined) { where.push("source = ?"); args.push(filter.source); }
        if (filter.level !== undefined) {
          const levels = [filter.level].flat();
          where.push(`level IN (${levels.map(() => "?").join(", ")})`);
          args.push(...levels);
        }
        if (filter.kind === "agent") where.push(agent ? "kind = 'agent'" : "0");
        else if (filter.kind === "other" && agent) where.push("kind IS NULL");
        const and = where.length ? ` AND ${where.join(" AND ")}` : "";
        // capped means the buffer dropped lines, so it reads the whole table; hasOlder means more
        // lines match this filter, so it reads only those.
        // The text filter runs here, not in SQL: SQLite's lower() folds ASCII only, and the web UI
        // matches with toLowerCase(). The buffer holds at most LOG_LIMIT lines.
        const needle = filter.q?.toLowerCase();
        const matches = (row: { text: string; source: string }) => needle === undefined ||
          (typeof row.text === "string" && row.text.toLowerCase().includes(needle)) || (typeof row.source === "string" && row.source.toLowerCase().includes(needle));
        const take = <T extends { text: string; source: string }>(rows: Iterable<T>, n: number): T[] => {
          const out: T[] = [];
          for (const row of rows) {
            if (!matches(row)) continue;
            out.push(row);
            if (out.length >= n) break;
          }
          return out;
        };
        const { first, last } = db!.query<{ first: number | null; last: number | null }, []>("SELECT MIN(seq) AS first, MAX(seq) AS last FROM logs").get()!;
        const rows = before !== undefined
          ? take(db!.query<StoredRow, (string | number)[]>(`${select} WHERE seq < ?${and} ORDER BY seq DESC`).iterate(before, ...args), limit).reverse()
          : take(db!.query<StoredRow, (string | number)[]>(`${select} WHERE seq > ?${and} ORDER BY seq`).iterate(after, ...args), limit);
        const olderMatch = () => !!rows.length &&
          take(db!.query<{ seq: number; text: string; source: string }, (string | number)[]>(`SELECT seq, text, source FROM logs WHERE seq < ?${and} ORDER BY seq DESC`).iterate(rows[0]!.seq, ...args), 1).length > 0;
        const lines = rows.map((row) => {
          if (!Number.isSafeInteger(row.seq) || row.seq <= after || typeof row.text !== "string" || typeof row.source !== "string" ||
            !Number.isFinite(Date.parse(row.ts)) || !["stdout", "stderr", "system"].includes(row.stream) || !["info", "warn", "error"].includes(row.level)) {
            throw new Error("invalid log entry");
          }
          return entryOf(row);
        });
        return { lines, cursor: lines.at(-1)?.seq ?? after, latest: last ?? 0, capped: before === undefined && first !== null && first > after + 1, ...(before !== undefined && { hasOlder: olderMatch() }) };
      })();
    } catch {
      throw new LogReadError("Application log history could not be read. Check logs.sqlite and store permissions.");
    } finally { db?.close(); }
  }

  // The stored response of one agent entry; null when the entry has none (any other line, or trimmed).
  readResponse(seq: number): { seq: number; tool: string; truncated: boolean; text: string } | null {
    if (!Number.isSafeInteger(seq) || seq < 1) throw new RangeError("invalid log sequence number");
    const file = join(this.config().home, "logs.sqlite");
    if (!existsSync(file)) return null;
    let db: Database | undefined;
    try {
      db = new Database(file, { readonly: true, strict: true });
      db.run("PRAGMA busy_timeout = 1000");
      const columns = new Set(db.query<{ name: string }, []>("PRAGMA table_info(logs)").all().map((c) => c.name));
      if (!columns.has("response") || !columns.has("detail")) return null;
      const row = db.query<{ kind: string | null; detail: string | null; response: string | null }, [number]>("SELECT kind, detail, response FROM logs WHERE seq = ?").get(seq);
      if (!row || row.kind !== "agent" || row.response === null) return null;
      if (typeof row.response !== "string") throw new Error("invalid response");
      const detail = agentDetail(row.detail);
      return { seq, tool: detail.tool, truncated: detail.truncated, text: row.response };
    } catch {
      throw new LogReadError("Application log history could not be read. Check logs.sqlite and store permissions.");
    } finally { db?.close(); }
  }

  close() { this.writer?.close(); this.writer = undefined; }
}
