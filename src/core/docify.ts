import type { Database } from "bun:sqlite";
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { openDb, openQueryDb, nowIso, SCHEMA_VERSION } from "./db.ts";
import { configFilePath, loadConfig, MAX_TOTAL_MB, totalBytesLimit, saveConfig, type DocifyConfig } from "./config.ts";
import { CrawlPool } from "./crawl-pool.ts";
import { collectLocal, crawl, DEFAULT_LIMITS, isPdfUrl, type CollectLog, type CrawlLimits, type Fetcher, type RawDoc } from "./collect.ts";
import { normalize } from "./normalize.ts";
import { chunk } from "./chunk.ts";
import { countTokens } from "./tokens.ts";
import { sha256 } from "./hash.ts";
import { readSnapshotFile, snapshotRel, writeSnapshotFile } from "./snapshot-file.ts";
import { embedTexts, embeddingIdentity } from "./embed.ts";
import { crawl4aiFetcher } from "./crawl4ai.ts";
import { assertArtifactSignature } from "./crawl4ai-artifacts.ts";
import { browserlessFetcher } from "./browserless.ts";
import { INDEX_FILE, WIKI_DIR, buildSourceIndex } from "./source-index.ts";
import { groundingTerms, runGraphify, stagedName, unstageLabel, type GraphRunResult } from "./graph.ts";
import { documentLinks, LinkResolver, rewriteLinksForGraph, type LinkGraph } from "./links.ts";
import type { DocKind } from "./normalize.ts";
import { extractSymbols } from "./symbols.ts";
import { LogStore } from "./logs.ts";
import { buildQmdIndex, hasQmdIndex, publishQmdIndex } from "./qmd.ts";
import { crawlDir, dropEntry, readArtifact, readSummary, removeSavedCrawl, SavedCrawlReadError, writeArtifact, writeSummary, type ArtifactKind, type SavedCrawlIdentity, type SavedCrawlSummary } from "./crawl-save.ts";
import { recordingFetcher, SavedEntryWriteError } from "./crawl-record.ts";

import { RepositoryConnectionStore } from './repository-connection-store.ts';
import { repositoryName, repositoryToken } from '../http/github-repository-connections.ts';
import { collectRepository, fetchRepository, repositoryCacheDirectory, repositoryUrl } from "./repository.ts";

export type SourceKind = "local" | "url" | "git";

// Git is a URL-backed source in v1 stores. Decode the subtype at the row boundary.
function sourceRow(row: SourceRow): SourceRow {
  return row.kind === "url" && JSON.parse(row.options).repository === true ? { ...row, kind: "git" } : row;
}
export type CrawlProvider = "builtin" | "crawl4ai" | "browserless";

function validateCrawlProvider(value: unknown): asserts value is CrawlProvider {
  if (value !== "builtin" && value !== "crawl4ai" && value !== "browserless") {
    throw new DocifyError("invalid_input", "crawlProvider must be builtin, crawl4ai or browserless");
  }
}

export interface SourceRow {
  id: string;
  library: string;
  version: string | null;
  kind: SourceKind;
  locator: string;
  options: string;
  created_at: string;
  active_generation: number | null;
  lock_pid: number | null;
  lock_at: string | null;
}

export interface GenerationRow {
  id: number;
  source_id: string;
  status: "staging" | "active" | "superseded" | "failed";
  phase: string | null;
  progress: string | null;
  error: string | null;
  pid: number | null;
  started_at: string;
  finished_at: string | null;
  downloaded_at: string | null;
  snapshot_hash: string | null;
  snapshot_dir: string | null;
  embedding_model: string | null;
  embedding_dims: number | null;
  graph_status: string | null;
  stats: string;
  schema_version: number;
}

export interface Crawl4aiSourceOptions {
  stream?: boolean;
  waitUntil?: "load" | "domcontentloaded" | "networkidle" | "commit";
  waitFor?: string;
  delayBeforeReturnHtml?: number;
  scanFullPage?: boolean;
  captureScreenshot?: boolean;
  capturePdf?: boolean;
}

function validateCrawl4aiOptions(value: unknown): Crawl4aiSourceOptions {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DocifyError("invalid_input", "crawl4ai must be an object");
  const options = value as Record<string, unknown>;
  for (const [key, v] of Object.entries(options)) {
    if (key === "stream" || key === "scanFullPage" || key === "captureScreenshot" || key === "capturePdf") {
      if (typeof v !== "boolean") throw new DocifyError("invalid_input", `${key} must be a boolean`);
    } else if (key === "waitUntil") {
      if (!["load", "domcontentloaded", "networkidle", "commit"].includes(v as string)) throw new DocifyError("invalid_input", "invalid waitUntil");
    } else if (key === "waitFor") {
      if (typeof v !== "string" || v.length > 1000) throw new DocifyError("invalid_input", "waitFor must be text of at most 1000 characters");
    } else if (key === "delayBeforeReturnHtml") {
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 60) throw new DocifyError("invalid_input", "delayBeforeReturnHtml must be between 0 and 60 seconds");
    } else throw new DocifyError("invalid_input", `unknown crawl4ai option: ${key}`);
  }
  return options as Crawl4aiSourceOptions;
}

type CrawlLimitPatch = { maxPages?: number | null; maxDepth?: number | null };

function validateCrawlLimitPatch(value: unknown, allowNull: boolean): CrawlLimitPatch {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DocifyError("invalid_input", "crawl must be an object");
  const patch = value as Record<string, unknown>;
  for (const [key, v] of Object.entries(patch)) {
    if (key !== "maxPages" && key !== "maxDepth") throw new DocifyError("invalid_input", `unknown crawl option: ${key}`);
    if (allowNull && v === null) continue;
    const min = key === "maxPages" ? 1 : 0;
    const max = key === "maxPages" ? 100_000 : 1000;
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new DocifyError("invalid_input", `crawl.${key} must be a whole number between ${min} and ${max}`);
  }
  return patch as CrawlLimitPatch;
}

const MAX_IGNORE_PATTERNS = 100;
const MAX_IGNORE_PATTERN_LENGTH = 500;

// Regular expressions tested against a document's path inside the source, anywhere in it unless anchored.
export function validateIgnorePatterns(value: unknown, name: "ignore" | "graphIgnore"): string[] {
  const invalid = (message: string) => new DocifyError("invalid_input", `${name}: ${message}`, name);
  if (!Array.isArray(value)) throw invalid("must be a list of regular expressions");
  if (value.length > MAX_IGNORE_PATTERNS) throw invalid(`at most ${MAX_IGNORE_PATTERNS} patterns are accepted`);
  for (const pattern of value) {
    if (typeof pattern !== "string" || !pattern) throw invalid("patterns must be non-empty text");
    if (pattern.length > MAX_IGNORE_PATTERN_LENGTH) throw invalid(`patterns are limited to ${MAX_IGNORE_PATTERN_LENGTH} characters`);
    try {
      new RegExp(pattern);
    } catch (err) {
      // Name the pattern: the engine's message alone does not say which line of a list is wrong.
      const reason = err instanceof Error ? err.message.replace(/^Invalid regular expression: /, "") : "";
      throw invalid(`${JSON.stringify(pattern)} is not a valid regular expression${reason ? ` (${reason})` : ""}`);
    }
  }
  return [...new Set(value as string[])];
}

// Only local folders take it: repositories already collect code, and crawled pages have no files.
function validateIncludeCode(value: unknown, kind: string): boolean {
  if (value === undefined || value === false) return false;
  if (value !== true) throw new DocifyError("invalid_input", "includeCode must be a boolean", "includeCode");
  if (kind !== "local") throw new DocifyError("invalid_input", "includeCode applies only to local folder sources", "includeCode");
  return true;
}
// Saved per-source override of the global local folder limits. A missing or null key inherits.
export interface LocalLimits { maxDocuments?: number | null; maxTotalMb?: number | null }
export interface EffectiveLocalLimits { maxDocuments: number; maxTotalMb: number }
const LOCAL_LIMIT_MAX = { maxDocuments: Number.MAX_SAFE_INTEGER, maxTotalMb: MAX_TOTAL_MB };

// Checks request input and stored options alike, so a hand-edited row fails loudly instead of inheriting.
export function validateLocalLimits(value: unknown): LocalLimits {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new DocifyError("invalid_input", "localLimits must be an object", "localLimits");
  const out: LocalLimits = {};
  for (const [key, v] of Object.entries(value)) {
    if (!Object.hasOwn(LOCAL_LIMIT_MAX, key)) throw new DocifyError("invalid_input", `localLimits has an unknown key: ${key}`, "localLimits");
    const max = LOCAL_LIMIT_MAX[key as keyof LocalLimits];
    if (v !== null && (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > max)) {
      throw new DocifyError("invalid_input", `localLimits.${key} must be a whole number from 0 to ${max}, or null to inherit`, `localLimits.${key}`);
    }
    out[key as keyof LocalLimits] = v as number | null;
  }
  return out;
}

// The one decoder of the saved `localLimits` option for read, prepare and edit: a missing or null
// object or key inherits, anything else malformed throws.
export function storedLocalLimits(stored: unknown): LocalLimits {
  return stored === undefined || stored === null ? {} : localOverrides(validateLocalLimits(stored));
}

// The one place local overrides meet the global defaults; 0 stays 0 (no limit), only nullish inherits.
export function resolveLocalLimits(config: Pick<DocifyConfig, "localMaxDocuments" | "localMaxTotalMb">, stored?: unknown): EffectiveLocalLimits {
  const local = storedLocalLimits(stored);
  return { maxDocuments: local.maxDocuments ?? config.localMaxDocuments, maxTotalMb: local.maxTotalMb ?? config.localMaxTotalMb };
}

// Stored overrides without the null (inherit) keys.
function localOverrides(value: LocalLimits): LocalLimits {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null));
}

const compileIgnore = (value: unknown, name: "ignore" | "graphIgnore") => validateIgnorePatterns(value ?? [], name).map((pattern) => new RegExp(pattern));

export interface AddSourceInput {
  repositoryConnection?: string;
  library: string;
  version?: string | null;
  kind: SourceKind;
  locator: string;
  id?: string;
  crawl?: Partial<CrawlLimits>;
  crawlProvider?: CrawlProvider;
  // Paths that are not collected at all.
  ignore?: string[];
  // Paths that stay searchable but are left out of the graph.
  graphIgnore?: string[];
  // Local sources only: also collect code and configuration files.
  includeCode?: boolean;
  // Local sources only: per-source document and size limits; a missing key inherits the global one.
  localLimits?: unknown;
  // Display name; the id is unchanged by it.
  title?: string | null;
  // Named groups an agent can search together.
  groups?: string[];
}

export interface PrepareOptions {
  graph?: boolean; // default true; false records graph_status = skipped
  // Retry only the graph of the newest generation whose graph phase failed, from its saved snapshot.
  graphOnly?: boolean;
  force?: boolean;
  signal?: AbortSignal;
  fetcher?: Fetcher;
  // Test hook: called at each phase boundary, may throw to simulate failure.
  onPhase?: (phase: string, generationId: number) => void | Promise<void>;
  graphRunner?: typeof runGraphify;
  // Continue the crawl saved by a paused or failed prepare of a URL source.
  resume?: boolean;
  // Delete the saved crawl of a URL source and crawl from the start.
  restart?: boolean;
  // sourceRegistration() of the row the caller decided to prepare. Checked when the lease is
  // taken, so a source removed and registered again meanwhile is refused. Unset: no check.
  registration?: string;
}

// Identifies one registration of a source id: removed and added again is another source.
export function sourceRegistration(row: SourceRow): string {
  return JSON.stringify([row.created_at, row.kind, row.locator]);
}

export interface SavedCrawlInfo { held: boolean; pages: number; startedAt: string }

// Wraps the fetchers of one crawl so every answer is saved, and remembers the first saving or
// reading error: crawl() only logs an error of a `.md` probe, and that one must still fail.
interface CrawlRecorder {
  wrap(fetcher: Fetcher): Fetcher;
  accepted(): void;
  rethrow(): void;
  // Saves the start page artifacts as the fetcher hands them over.
  saveArtifact(kind: ArtifactKind, bytes: Uint8Array): void;
  // The saved artifacts of the kinds asked for. When one is missing the start page is rendered again.
  restoreArtifacts(kinds: ArtifactKind[], startUrl: string): { kind: ArtifactKind; bytes: Uint8Array }[];
}

export interface PrepareResult {
  sourceId: string;
  generationId: number;
  status: "activated" | "unchanged";
  stats: Record<string, unknown>;
}

// Saved in stats.resume of a failed generation whose graph phase was reached. Its documents,
// passages, vectors and snapshot are kept, so the graph can be retried without collecting again.
export interface GraphResume {
  downloadedAt: string;
  snapshotHash: string;
  embedding: string;
  dims: number;
  // Stats of the phases before the graph.
  base: Record<string, unknown> & { pipeline: number; passages: number; documents: number };
}

export function graphResumeOf(gen: Pick<GenerationRow, "status" | "stats">): GraphResume | null {
  if (gen.status !== "failed") return null;
  return (JSON.parse(gen.stats) as { resume?: GraphResume }).resume ?? null;
}

interface GraphDoc {
  path: string;
  url: string | null;
  kind: DocKind;
  title: string | null;
  // Raw text, where the links normalization drops (navigation, one-line MDX components) still are.
  raw: string;
  markdown: string;
  docId: number;
  passages: { rowid: number; text: string; headingPath: string[] }[];
}

export class DocifyError extends Error {
  constructor(
    public code: string,
    message: string,
    // The input the error is about, when there is one; the web UI shows the message at that field.
    public field?: string,
  ) {
    super(message);
  }
}

const ID_RE = /^[a-z0-9][a-z0-9._@-]{0,80}$/;
const LIBRARY_RE = /^[a-z0-9][a-z0-9._-]{0,60}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,40}$/;
// Group names share no namespace with source ids: no "@", so "bun@1" can never be a group.
export const GROUP_RE = /^[a-z0-9][a-z0-9._-]{0,60}$/;
export const groupSummaryKey = (name: string) => `group_summary:${name}`;

// For cache eviction only. A damaged label must not prevent repairing or removing its source.
function groupSummaryCacheNames(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((name): name is string => typeof name === "string" && GROUP_RE.test(name)) : [];
}

export const MAX_TITLE_LENGTH = 120;
export const MAX_SOURCE_GROUPS = 20;

// A display name only; the id stays the key for citations, snapshots and pins.
export function validateTitle(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new DocifyError("invalid_input", "title must be text", "title");
  const title = value.replace(/\s+/g, " ").trim();
  if (!title) return null;
  if (title.length > MAX_TITLE_LENGTH) throw new DocifyError("invalid_input", `title is limited to ${MAX_TITLE_LENGTH} characters`, "title");
  return title;
}

export function validateGroups(value: unknown): string[] {
  const invalid = (message: string) => new DocifyError("invalid_input", `groups: ${message}`, "groups");
  if (value === null) return [];
  if (!Array.isArray(value)) throw invalid("must be a list of group names");
  if (value.length > MAX_SOURCE_GROUPS) throw invalid(`a source can be in at most ${MAX_SOURCE_GROUPS} groups`);
  const groups = value.map((g) => (typeof g === "string" ? g.trim().toLowerCase() : g));
  for (const g of groups) {
    if (typeof g !== "string" || !GROUP_RE.test(g)) throw invalid(`${JSON.stringify(g)} is not a valid group name (lowercase letters, digits, ".", "_" and "-")`);
  }
  return [...new Set(groups as string[])].sort();
}

export interface SourceLabels {
  title: string | null;
  groups: string[];
}

// Absent values read as unset. A malformed stored value is an error, never an empty list:
// silently dropping a group would quietly narrow what a group search covers.
export function sourceLabels(source: Pick<SourceRow, "id" | "options">): SourceLabels {
  const options = JSON.parse(source.options) as { title?: unknown; groups?: unknown };
  const broken = (what: string) => new DocifyError("invalid_store", `source ${source.id} has a malformed stored ${what}`);
  if (options.title !== undefined && (typeof options.title !== "string" || !options.title)) throw broken("title");
  if (options.groups !== undefined && (!Array.isArray(options.groups) || options.groups.some((g) => typeof g !== "string" || !GROUP_RE.test(g)))) throw broken("group list");
  return { title: (options.title as string | undefined) ?? null, groups: (options.groups as string[] | undefined) ?? [] };
}

// Bump when normalization, chunking or indexing changes, so identical raw snapshots are rebuilt.
export const PIPELINE_VERSION = 10;

// Graph node of a document. The prefix keeps it apart from ids the graph model makes up.
export const documentNodeId = (path: string) => `docify:doc:${path}`;

export function pidAlive(pid: number | null): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

// A writer renews its lease while preparing. A lease older than this, or one whose pid is
// gone, is dead; the age check also covers a reused pid.
export const LEASE_MS = 60_000;
const HEARTBEAT_MS = 10_000;

export function leaseAlive(pid: number | null, at: string | null): boolean {
  if (!pid || !pidAlive(pid)) return false;
  return at !== null && Date.now() - Date.parse(at) < LEASE_MS;
}

export const INTERRUPTED_ERROR = "interrupted: the preparing process exited before activation";

class PrepareLeaseLost extends DocifyError {
  constructor() {
    super("interrupted", "interrupted: preparation no longer holds the source lease");
  }
}

// A staging generation whose writer no longer holds a live lease on its source will never
// activate. recoverInterrupted() cleans it up; readers use this to see the same without writing.
export function isInterrupted(gen: Pick<GenerationRow, "status" | "pid">, source: Pick<SourceRow, "lock_pid" | "lock_at"> | null): boolean {
  if (gen.status !== "staging") return false;
  return !(source && source.lock_pid === gen.pid && leaseAlive(source.lock_pid, source.lock_at));
}

// The generation as readers should report it: interrupted reads as failed, as after recovery.
// The failure time is the writer's last heartbeat when known, else its start.
export function effectiveGeneration(gen: GenerationRow, source: SourceRow | null): GenerationRow {
  if (!isInterrupted(gen, source)) return gen;
  const lastSeen = source && source.lock_pid === gen.pid ? source.lock_at : null;
  return { ...gen, status: "failed", error: INTERRUPTED_ERROR, finished_at: gen.finished_at ?? lastSeen ?? gen.started_at };
}

export class Docify {
  private readonly crawlPool = new CrawlPool();
  private database: Database;
  readonly logs: LogStore;
  private current: DocifyConfig;
  private readonly overrides: Partial<DocifyConfig>;

  constructor(config: Partial<DocifyConfig> & { home?: string } = {}, access: "writer" | "query" = "writer", readonly qmdRerankUrl?: string) {
    const base = loadConfig(config.home);
    this.overrides = config;
    this.current = { ...base, ...config };
    this.database = access === "query" ? openQueryDb(this.current.home) : openDb(this.current.home);
    // Redact with the names this process started with and the ones config.json holds now: one
    // save can turn agent logging on and name a new credential variable together.
    this.logs = new LogStore(() => this.config, () => {
      const live = this.liveConfig();
      return live ? [this.config, live] : [this.config];
    });
  }

  get db(): Database {
    return this.database;
  }

  get config(): DocifyConfig {
    return this.current;
  }

  // config.json as it is now: `docify mcp` runs for hours next to a `docify serve` where an
  // administrator may change it. Re-read only when the file changes; null when it cannot be read.
  private liveFile?: { stamp: string; config: DocifyConfig | null };
  private liveConfig(): DocifyConfig | null {
    let stamp = "missing";
    try {
      const st = statSync(configFilePath(this.current.home), { bigint: true });
      stamp = `${st.ino}:${st.mtimeNs}:${st.size}`;
    } catch {}
    if (this.liveFile?.stamp !== stamp) {
      let config: DocifyConfig | null = null;
      try {
        config = loadConfig(this.current.home);
      } catch (err) {
        console.error(`docify: agent request logging is off: ${err instanceof Error ? err.message : err}`);
      }
      this.liveFile = { stamp, config };
    }
    return this.liveFile.config;
  }

  // logAgentRequests as config.json says now; unreadable is off.
  logAgentRequestsNow(): boolean {
    if ("logAgentRequests" in this.overrides) return this.overrides.logAgentRequests === true;
    return this.liveConfig()?.logAgentRequests === true;
  }

  close() {
    this.logs.close();
    this.db.close();
  }

  // ---- config --------------------------------------------------------------

  // Sources this process is preparing right now. A preparation reads the config at several
  // points, so it must never see the config change halfway.
  preparingHere(): string[] {
    return this.db
      .query<{ id: string; lock_at: string | null }, [number]>("SELECT id, lock_at FROM sources WHERE lock_pid = ?")
      .all(process.pid)
      .filter((s) => leaseAlive(process.pid, s.lock_at))
      .map((s) => s.id);
  }

  // Validates and writes the changed keys to config.json, then applies them to this instance.
  saveConfig(patch: unknown): DocifyConfig {
    const busy = this.preparingHere();
    if (busy.length) throw new DocifyError("busy", `cannot change settings while preparing ${busy.join(", ")}; wait or cancel first`);
    saveConfig(this.current.home, patch);
    this.current = { ...loadConfig(this.current.home), ...this.overrides };
    return this.current;
  }

  // ---- sources -------------------------------------------------------------

  addSource(input: AddSourceInput): SourceRow {
    const library = input.library.trim().toLowerCase();
    if (!LIBRARY_RE.test(library)) throw new DocifyError("invalid_input", `invalid library name: ${input.library}`);
    const version = input.version?.trim() || null;
    if (version && !VERSION_RE.test(version)) throw new DocifyError("invalid_input", `invalid version: ${version}`);
    const id = input.id ?? `${library}@${version ?? "unknown"}`;
    if (!ID_RE.test(id)) throw new DocifyError("invalid_input", `invalid source id: ${id}`);
    if (input.crawlProvider !== undefined) {
      validateCrawlProvider(input.crawlProvider);
      if (input.kind !== "url") throw new DocifyError("invalid_input", "crawlProvider applies only to URL sources");
    }
    if (input.crawl !== undefined) {
      if (input.kind === "git") throw new DocifyError("invalid_input", "crawler settings do not apply to repositories");
      for (const key of ["maxPages", "maxDepth"] as const) {
        if (key in input.crawl) validateCrawlLimitPatch({ [key]: input.crawl[key] }, false);
      }
    }
    const ignore = input.ignore === undefined ? [] : validateIgnorePatterns(input.ignore, "ignore");
    const graphIgnore = input.graphIgnore === undefined ? [] : validateIgnorePatterns(input.graphIgnore, "graphIgnore");
    const includeCode = validateIncludeCode(input.includeCode, input.kind);
    if (input.localLimits !== undefined && input.kind !== "local") throw new DocifyError("invalid_input", "localLimits applies only to local folder sources", "localLimits");
    const localLimits = input.localLimits === undefined ? {} : localOverrides(validateLocalLimits(input.localLimits));
    const title = input.title === undefined ? null : validateTitle(input.title);
    const groups = input.groups === undefined ? [] : validateGroups(input.groups);
    let locator = input.locator.trim();
    if (input.kind === "local") {
      locator = resolve(locator.replace(/^~(?=$|\/)/, homedir()));
      if (!existsSync(locator)) throw new DocifyError("invalid_input", `path does not exist: ${locator}`);
      if (locator === this.config.home || locator.startsWith(this.config.home + sep)) {
        throw new DocifyError("invalid_input", "cannot register Docify's own store as a source");
      }
      statSync(locator);
    } else if (input.kind === "git") {
      try { locator = repositoryUrl(locator); } catch { throw new DocifyError("invalid_input", "Use an HTTPS repository URL without credentials, query or fragment"); }
    } else {
      let u: URL;
      try {
        u = new URL(locator);
      } catch {
        throw new DocifyError("invalid_input", `invalid URL: ${locator}`);
      }
      if (!/^https?:$/.test(u.protocol)) throw new DocifyError("invalid_input", "only http(s) URLs are supported");
      locator = u.toString();
    }
    if (input.repositoryConnection !== undefined) {
      if (input.kind !== 'git') throw new DocifyError('invalid_input', 'Only repository sources support GitHub connections');
      const connection = this.requireRepositoryConnection(input.repositoryConnection);
      try { repositoryName(connection.account, locator); }
      catch { throw new DocifyError('invalid_input', 'Repository must belong to the connected GitHub account'); }
    }
    const existing = this.getSource(id);
    if (existing) throw new DocifyError("exists", `source ${id} already exists`);
    this.db.run(
      "INSERT INTO sources (id, library, version, kind, locator, options, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [id, library, version, input.kind === "git" ? "url" : input.kind, locator, JSON.stringify({
        ...(input.kind === "git" ? { repository: true, repositoryConnection: input.repositoryConnection } : {}),
        crawl: input.crawl ?? {},
        ...(input.crawlProvider === undefined ? {} : { crawlProvider: input.crawlProvider }),
        ...(ignore.length ? { ignore } : {}),
        ...(graphIgnore.length ? { graphIgnore } : {}),
        ...(includeCode ? { includeCode } : {}),
        ...(Object.keys(localLimits).length ? { localLimits } : {}),
        ...(title ? { title } : {}),
        ...(groups.length ? { groups } : {}),
      }), nowIso()],
    );
    this.logs.append(id, `Source registered (${input.kind})`);
    return this.getSource(id)!;
  }

  assignRepositoryConnection(id: string, connectionKey: string | null): SourceRow {
    return this.db.transaction(() => {
      const source = this.requireSource(id);
      if (source.kind !== 'git') throw new DocifyError('invalid_input', 'Only repository sources support GitHub connections');
      if (leaseAlive(source.lock_pid, source.lock_at)) throw new DocifyError('busy', `source ${id} is being prepared`);
      if (connectionKey !== null) {
        const connection = this.requireRepositoryConnection(connectionKey);
        try { repositoryName(connection.account, source.locator); }
        catch { throw new DocifyError('invalid_input', 'Repository must belong to the connected GitHub account'); }
      }
      const options = JSON.parse(source.options);
      if (connectionKey === null) delete options.repositoryConnection;
      else options.repositoryConnection = connectionKey;
      this.db.run('UPDATE sources SET options = ? WHERE id = ?', [JSON.stringify(options), id]);
      return this.requireSource(id);
    }).immediate();
  }

  private requireRepositoryConnection(key: string) {
    const app = process.env.DOCIFY_REPOSITORY_APP_ID;
    if (!app) throw new DocifyError('invalid_input', 'GitHub repository app is not configured');
    const store = new RepositoryConnectionStore(this.config.home);
    try {
      const entry = store.get(app, key);
      if (!entry) throw new DocifyError('invalid_input', 'GitHub repository connection is disconnected');
      return entry;
    } finally { store.close(); }
  }

  private async pullRepository(source: SourceRow, limits: CrawlLimits, ignore: RegExp[], log: CollectLog, signal?: AbortSignal) {
    const key = JSON.parse(source.options).repositoryConnection;
    if (key === undefined) return collectRepository(source.locator, limits, ignore, signal, join(this.config.home, "repositories", sha256(`${source.id}\0${source.locator}`)), log);
    const connection = this.requireRepositoryConnection(key);
    const privateKey = process.env.DOCIFY_REPOSITORY_APP_PRIVATE_KEY;
    if (!privateKey) throw new DocifyError('invalid_input', 'GitHub repository app private key is not configured');
    const token = await repositoryToken({ appId: process.env.DOCIFY_REPOSITORY_APP_ID!, privateKey }, connection, source.locator);
    return fetchRepository(source.locator, limits, ignore, signal, repositoryCacheDirectory(this.config.home, source.id, source.locator), token);
  }

  updateSourceCrawler(id: string, provider: CrawlProvider | null | undefined, crawl4ai?: unknown, crawl?: unknown): SourceRow {
    if (provider === undefined && crawl4ai === undefined && crawl === undefined) throw new DocifyError("invalid_input", "crawler settings are required");
    if (provider !== null && provider !== undefined) validateCrawlProvider(provider);
    const runOptions = crawl4ai === undefined ? undefined : validateCrawl4aiOptions(crawl4ai);
    const limitPatch = crawl === undefined ? undefined : validateCrawlLimitPatch(crawl, true);
    return this.db.transaction(() => {
      const source = this.requireSource(id);
      if (source.kind !== "url") throw new DocifyError("invalid_input", "crawlProvider applies only to URL sources");
      if (leaseAlive(source.lock_pid, source.lock_at)) throw new DocifyError("busy", `source ${id} is being prepared`);
      const options = JSON.parse(source.options);
      if (provider === null) delete options.crawlProvider;
      else if (provider !== undefined) options.crawlProvider = provider;
      if (runOptions !== undefined) options.crawl4ai = runOptions;
      if (limitPatch !== undefined) {
        options.crawl = { ...options.crawl };
        for (const [key, value] of Object.entries(limitPatch)) {
          if (value === null) delete options.crawl[key];
          else options.crawl[key] = value;
        }
      }
      this.db.run("UPDATE sources SET options = ? WHERE id = ?", [JSON.stringify(options), id]);
      return this.requireSource(id);
    }).immediate();
  }

  // Works for local and URL sources. A list replaces the stored one; null or an empty list removes it.
  // includeCode is for local sources; false or null removes it. The change applies at the next prepare.
  updateSourceIgnore(id: string, patch: { ignore?: unknown; graphIgnore?: unknown; includeCode?: unknown }): SourceRow {
    if (patch.ignore === undefined && patch.graphIgnore === undefined && patch.includeCode === undefined) throw new DocifyError("invalid_input", "ignore, graphIgnore or includeCode is required");
    const lists = (["ignore", "graphIgnore"] as const)
      .filter((name) => patch[name] !== undefined)
      .map((name) => ({ name, patterns: patch[name] === null ? [] : validateIgnorePatterns(patch[name], name) }));
    return this.db.transaction(() => {
      const source = this.requireSource(id);
      if (leaseAlive(source.lock_pid, source.lock_at)) throw new DocifyError("busy", `source ${id} is being prepared`);
      const options = JSON.parse(source.options);
      for (const { name, patterns } of lists) {
        if (patterns.length) options[name] = patterns;
        else delete options[name];
      }
      if (patch.includeCode !== undefined) {
        if (validateIncludeCode(patch.includeCode ?? undefined, source.kind)) options.includeCode = true;
        else delete options.includeCode;
      }
      this.db.run("UPDATE sources SET options = ? WHERE id = ?", [JSON.stringify(options), id]);
      return this.requireSource(id);
    }).immediate();
  }

  // Local sources only. A number sets a key, null resets it to the global value, an omitted key
  // stays as it is; null for the whole object resets both. Applies at the next prepare.
  updateSourceLocalLimits(id: string, patch: unknown): SourceRow {
    const changes = patch === null ? null : validateLocalLimits(patch);
    return this.db.transaction(() => {
      const source = this.requireSource(id);
      if (source.kind !== "local") throw new DocifyError("invalid_input", "localLimits applies only to local folder sources", "localLimits");
      if (leaseAlive(source.lock_pid, source.lock_at)) throw new DocifyError("busy", `source ${id} is being prepared`);
      const options = JSON.parse(source.options);
      const next = changes === null ? {} : localOverrides({ ...storedLocalLimits(options.localLimits), ...changes });
      if (Object.keys(next).length) options.localLimits = next;
      else delete options.localLimits;
      this.db.run("UPDATE sources SET options = ? WHERE id = ?", [JSON.stringify(options), id]);
      return this.requireSource(id);
    }).immediate();
  }

  setRefreshCron(id: string, cron: string | null): void {
    if (cron !== null) {
      cron = cron.trim();
      try {
        if (cron.split(/\s+/).length !== 5 || !Bun.cron.parse(cron)) throw new Error();
      } catch {
        throw new DocifyError("invalid_input", "expected a five-field cron expression with a future occurrence");
      }
    }
    this.db.transaction(() => {
      const options = JSON.parse(this.requireSource(id).options);
      if (cron === null) delete options.refreshCron;
      else options.refreshCron = cron;
      this.db.run("UPDATE sources SET options = ? WHERE id = ?", [JSON.stringify(options), id]);
    }).immediate();
  }

  // Title and groups only label a source: they change no snapshot or index, so they apply at once
  // and are allowed while the source prepares. null or an empty value removes them.
  updateSourceLabels(id: string, patch: { title?: unknown; groups?: unknown }): SourceRow {
    if (patch.title === undefined && patch.groups === undefined) throw new DocifyError("invalid_input", "title or groups is required");
    const title = patch.title === undefined ? undefined : validateTitle(patch.title);
    const groups = patch.groups === undefined ? undefined : validateGroups(patch.groups);
    return this.db.transaction(() => {
      const source = this.requireSource(id);
      const options = JSON.parse(source.options);
      const previousTitle = options.title ?? null;
      const previousGroups = groupSummaryCacheNames(options.groups);
      if (title !== undefined) {
        if (title) options.title = title;
        else delete options.title;
      }
      if (groups !== undefined) {
        if (groups.length) options.groups = groups;
        else delete options.groups;
      }
      const nextGroups = groupSummaryCacheNames(options.groups);
      for (const name of new Set([...previousGroups, ...nextGroups])) {
        if (previousTitle !== (options.title ?? null) || previousGroups.includes(name) !== nextGroups.includes(name)) {
          this.db.run("DELETE FROM meta WHERE key = ?", [groupSummaryKey(name)]);
        }
      }
      this.db.run("UPDATE sources SET options = ? WHERE id = ?", [JSON.stringify(options), id]);
      return this.requireSource(id);
    }).immediate();
  }

  // Adds or removes one source in one group; returns the source's groups after the change.
  setSourceGroup(id: string, group: string, member: boolean): string[] {
    const [name] = validateGroups([group]);
    return this.db.transaction(() => {
      const current = sourceLabels(this.requireSource(id)).groups;
      const next = member ? [...current, name!] : current.filter((g) => g !== name);
      return sourceLabels(this.updateSourceLabels(id, { groups: next })).groups;
    }).immediate();
  }

  // Renames a group on every member in one transaction. A source already in the target keeps one copy.
  renameGroup(from: string, to: string): { name: string; sources: string[] } {
    const [name] = validateGroups([from]);
    const [next] = validateGroups([to]);
    return this.db.transaction(() => {
      const members = this.listSourceRows().filter((s) => sourceLabels(s).groups.includes(name!));
      if (!members.length) throw new DocifyError("group_unknown", `no source is in group ${name}`);
      for (const s of members) this.updateSourceLabels(s.id, { groups: sourceLabels(s).groups.map((g) => (g === name ? next! : g)) });
      return { name: next!, sources: members.map((s) => s.id) };
    }).immediate();
  }

  // Drops the label from every member in one transaction; never removes a source.
  removeGroup(group: string): { name: string; sources: string[] } {
    const [name] = validateGroups([group]);
    return this.db.transaction(() => {
      const members = this.listSourceRows().filter((s) => sourceLabels(s).groups.includes(name!));
      if (!members.length) throw new DocifyError("group_unknown", `no source is in group ${name}`);
      for (const s of members) this.updateSourceLabels(s.id, { groups: sourceLabels(s).groups.filter((g) => g !== name) });
      return { name: name!, sources: members.map((s) => s.id) };
    }).immediate();
  }

  // Every group with its member ids, sorted by name.
  listGroups(): { name: string; sources: string[] }[] {
    const groups = new Map<string, string[]>();
    for (const s of this.listSourceRows()) for (const g of sourceLabels(s).groups) (groups.get(g) ?? groups.set(g, []).get(g)!).push(s.id);
    return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, sources]) => ({ name, sources }));
  }

  removeSource(id: string) {
    const src = this.requireSource(id);
    if (src.lock_pid && leaseAlive(src.lock_pid, src.lock_at)) throw new DocifyError("busy", `source ${id} is being prepared by pid ${src.lock_pid}`);
    const gens = this.db.query<{ id: number }, [string]>("SELECT id FROM generations WHERE source_id = ?").all(id);
    this.db.transaction(() => {
      for (const g of gens) this.deleteGenerationRows(g.id);
      this.db.run("DELETE FROM generations WHERE source_id = ?", [id]);
      const labels = this.db.query<{ groups: string | null }, [string]>(
        "SELECT CASE WHEN json_valid(options) THEN options -> 'groups' END AS groups FROM sources WHERE id = ?",
      ).get(id);
      for (const name of groupSummaryCacheNames(labels?.groups ? JSON.parse(labels.groups) : null)) {
        this.db.run("DELETE FROM meta WHERE key = ?", [groupSummaryKey(name)]);
      }
      this.db.run("DELETE FROM sources WHERE id = ?", [id]);
    })();
    rmSync(join(this.config.home, "snapshots", id), { recursive: true, force: true });
    rmSync(join(this.config.home, "graphify", id), { recursive: true, force: true });
    if (src.kind === 'git') rmSync(repositoryCacheDirectory(this.config.home, id), { recursive: true, force: true });
    removeSavedCrawl(this.config.home, id);
    this.logs.append(id, "Source removed");
  }

  getSource(id: string): SourceRow | null {
    const row = this.db.query<SourceRow, [string]>("SELECT * FROM sources WHERE id = ?").get(id);
    return row && sourceRow(row);
  }

  requireSource(id: string): SourceRow {
    const s = this.getSource(id);
    if (!s) throw new DocifyError("source_unknown", `no source with id ${id}`);
    return s;
  }

  listSourceRows(): SourceRow[] {
    return this.db.query<SourceRow, []>("SELECT * FROM sources ORDER BY library, version").all().map(sourceRow);
  }

  generations(sourceId: string): GenerationRow[] {
    return this.db.query<GenerationRow, [string]>("SELECT * FROM generations WHERE source_id = ? ORDER BY id DESC").all(sourceId);
  }

  // Marks staging generations and locks left by dead writers as interrupted. Every decision is
  // re-checked inside an immediate transaction, so a lock taken meanwhile is never cleared.
  // Only writer paths call this (prepare, serve startup); queries use effectiveGeneration().
  recoverInterrupted(): number {
    let n = 0;
    const candidates = this.db.query<{ id: number; source_id: string }, []>("SELECT id, source_id FROM generations WHERE status = 'staging'").all();
    for (const c of candidates) {
      const recovered = this.db
        .transaction(() => {
          const g = this.db.query<Pick<GenerationRow, "pid" | "status">, [number]>("SELECT pid, status FROM generations WHERE id = ?").get(c.id);
          const s = this.getSource(c.source_id);
          if (!g || !isInterrupted(g, s)) return false;
          this.deleteGenerationRows(c.id);
          // stats = '{}' also drops a graph-only retry's resume record: its index is deleted here.
          this.db.run("UPDATE generations SET status = 'failed', error = ?, finished_at = ?, stats = '{}' WHERE id = ?", [INTERRUPTED_ERROR, nowIso(), c.id]);
          if (s && s.lock_pid === g.pid) this.db.run("UPDATE sources SET lock_pid = NULL, lock_at = NULL WHERE id = ? AND lock_pid IS ?", [s.id, g.pid]);
          return true;
        })
        .immediate();
      if (recovered) {
        rmSync(join(this.config.home, "snapshots", c.source_id, String(c.id)), { recursive: true, force: true });
        n++;
      }
    }
    for (const s of this.listSourceRows()) {
      if (!s.lock_pid || leaseAlive(s.lock_pid, s.lock_at)) continue;
      this.db.run("UPDATE sources SET lock_pid = NULL, lock_at = NULL WHERE id = ? AND lock_pid = ? AND lock_at IS ?", [s.id, s.lock_pid, s.lock_at]);
    }
    return n;
  }

  // ---- preparation ---------------------------------------------------------

  private acquireLock(sourceId: string, registration?: string) {
    const ok = this.db
      .transaction(() => {
        const s = this.requireSource(sourceId);
        if (registration !== undefined && sourceRegistration(s) !== registration) {
          throw new DocifyError("registration_changed", `${sourceId} was removed and registered again`);
        }
        if (s.lock_pid && leaseAlive(s.lock_pid, s.lock_at)) return false;
        this.db.run("UPDATE sources SET lock_pid = ?, lock_at = ? WHERE id = ?", [process.pid, nowIso(), sourceId]);
        return true;
      })
      .immediate();
    if (!ok) throw new DocifyError("busy", `source ${sourceId} is already being prepared`);
  }

  // Leases every source for the length of fn, so no prepare, cleanup or removal changes the
  // store meanwhile. Fails as busy when any source is being prepared.
  async withAllLeases<T>(fn: () => Promise<T>): Promise<T> {
    this.recoverInterrupted();
    const held = this.db
      .transaction(() => {
        const rows = this.listSourceRows();
        const busy = rows.filter((s) => s.lock_pid && leaseAlive(s.lock_pid, s.lock_at)).map((s) => s.id);
        if (busy.length) throw new DocifyError("busy", `wait until ${busy.join(", ")} finished preparing, or cancel it`);
        for (const s of rows) this.db.run("UPDATE sources SET lock_pid = ?, lock_at = ? WHERE id = ?", [process.pid, nowIso(), s.id]);
        return rows.map((s) => s.id);
      })
      .immediate();
    const renew = () => {
      for (const id of held) this.renewLock(id);
    };
    const heartbeat = setInterval(renew, HEARTBEAT_MS);
    try {
      return await fn();
    } finally {
      clearInterval(heartbeat);
      for (const id of held) this.releaseLock(id);
    }
  }

  // Closes the database, lets swap replace the store files, then opens whatever is there and
  // reloads config.json.
  // Reopens even when swap throws, so this instance stays usable.
  replaceStoreFiles(swap: () => void) {
    this.database.close();
    try {
      swap();
    } finally {
      this.database = openDb(this.current.home);
      this.current = { ...loadConfig(this.current.home), ...this.overrides };
    }
  }

  private renewLock(sourceId: string) {
    this.db.run("UPDATE sources SET lock_at = ? WHERE id = ? AND lock_pid = ?", [nowIso(), sourceId, process.pid]);
  }

  private releaseLock(sourceId: string) {
    this.db.run("UPDATE sources SET lock_pid = NULL, lock_at = NULL WHERE id = ? AND lock_pid = ?", [sourceId, process.pid]);
  }

  // Within an immediate transaction: a later prepare can have the same PID, but not the same staging generation.
  private assertPrepareLease(sourceId: string, genId: number) {
    const gen = this.getGeneration(genId);
    if (gen?.source_id !== sourceId || gen.status !== "staging" || gen.pid !== process.pid || isInterrupted(gen, this.getSource(sourceId))) {
      throw new PrepareLeaseLost();
    }
    this.renewLock(sourceId);
  }

  private async buildOptionalQmd(sourceId: string, genId: number, snapshot: string, passagesFrom: number, signal?: AbortSignal, activeSnapshot?: string): Promise<void> {
    const ready = this.db.transaction(() => {
      this.assertPrepareLease(sourceId, genId);
      try {
        if (activeSnapshot) mkdirSync(snapshot, { recursive: true });
        return true;
      } catch {
        return false;
      }
    }).immediate();
    const built = ready && await buildQmdIndex(this.config.home, snapshot, passagesFrom, signal).then(() => true, () => false);
    this.db.transaction(() => {
      this.assertPrepareLease(sourceId, genId);
      if (signal?.aborted) throw new DocifyError("cancelled", "preparation cancelled");
      if (built) {
        if (!activeSnapshot) return;
        try {
          publishQmdIndex(snapshot, activeSnapshot);
          return;
        } catch {
          // A failed publish is optional, just like a failed build.
        }
      }
      this.logs.append(sourceId, "Could not build the optional qmd index. Check the compatible qmd installation and prepare again; built-in search is still available.", "system", "warn");
    }).immediate();
  }

  private setPhase(genId: number, phase: string, progress = "") {
    this.db.run("UPDATE generations SET phase = ?, progress = ? WHERE id = ?", [phase, progress, genId]);
  }

  // ---- saved crawls ---------------------------------------------------------

  // Read only, like every query: no recovery, no lease, no log line.
  savedCrawl(sourceId: string): SavedCrawlInfo | null {
    this.requireSource(sourceId);
    const summary = this.readSavedSummary(sourceId);
    return summary && { held: summary.held, pages: summary.pages, startedAt: summary.startedAt };
  }

  // Deletes without reading the summary, so it also clears an unreadable or damaged saved crawl.
  discardSavedCrawl(sourceId: string): boolean {
    this.acquireLock(sourceId);
    try {
      const existed = existsSync(crawlDir(this.config.home, sourceId));
      removeSavedCrawl(this.config.home, sourceId);
      if (existed) this.logs.append(sourceId, "Saved crawl discarded");
      return existed;
    } finally {
      this.releaseLock(sourceId);
    }
  }

  // Throws what prepare would refuse with; read only.
  assertPreparable(sourceId: string, opts: Pick<PrepareOptions, "resume" | "restart" | "graphOnly">): void {
    this.savedCrawlDecision(this.requireSource(sourceId), opts);
  }

  // The one decision of assertPreparable and prepare. Returns the saved summary a URL prepare starts from.
  private savedCrawlDecision(source: SourceRow, opts: Pick<PrepareOptions, "resume" | "restart" | "graphOnly">): SavedCrawlSummary | null {
    const id = source.id;
    if (opts.resume && opts.restart) throw new DocifyError("invalid_input", "resume and restart cannot be combined");
    if (opts.resume && opts.graphOnly) throw new DocifyError("invalid_input", "resume and graph-only cannot be combined");
    if (opts.restart && opts.graphOnly) throw new DocifyError("invalid_input", "restart and graph-only cannot be combined");
    if ((opts.resume || opts.restart) && source.kind !== "url") throw new DocifyError("invalid_input", `${id} is not a URL source; only a crawl can be continued or started over`);
    if (opts.graphOnly || opts.restart || source.kind !== "url") return null;
    const summary = this.readSavedSummary(id);
    if (opts.resume) {
      if (!summary) throw new DocifyError("not_resumable", `${id} has no saved crawl; run a full prepare`);
      const now = this.savedCrawlIdentity(source);
      const changed = (["startUrl", "provider", "render"] as const).filter((key) => summary[key] !== now[key]).map((key) => `${key} was ${summary[key]}, now ${now[key]}`);
      if (changed.length) throw new DocifyError("not_resumable", `the saved crawl of ${id} cannot be continued: ${changed.join("; ")}; start over`);
    } else if (summary?.held) {
      throw new DocifyError("crawl_saved", `${id} has ${summary.pages} saved pages from a crawl started ${summary.startedAt}; continue it (prepare --resume) or start over (prepare --restart)`);
    }
    return summary;
  }

  private readSavedSummary(sourceId: string): SavedCrawlSummary | null {
    try {
      return readSummary(this.config.home, sourceId);
    } catch (err) {
      if (err instanceof SavedCrawlReadError) throw new DocifyError(err.code, err.message);
      throw err;
    }
  }

  private savedCrawlIdentity(source: SourceRow): SavedCrawlIdentity {
    const options = JSON.parse(source.options) as { crawlProvider?: CrawlProvider; crawl4ai?: Crawl4aiSourceOptions };
    const provider = options.crawlProvider ?? this.config.crawlProvider;
    // What changes the rendered HTML; stream and capture settings do not. JSON.stringify leaves undefined keys out.
    const { waitUntil, waitFor, delayBeforeReturnHtml, scanFullPage } = options.crawl4ai ?? {};
    const render = provider === "crawl4ai" ? JSON.stringify({ waitUntil, waitFor, delayBeforeReturnHtml, scanFullPage }) : "{}";
    return { startUrl: source.locator, provider, render };
  }

  // Before collecting: start over, or take back the crawl to continue. Returns the summary continued from.
  private openSavedCrawl(source: SourceRow, opts: PrepareOptions, saved: SavedCrawlSummary | null): SavedCrawlSummary | null {
    if (opts.resume && saved) {
      const held = { ...saved, held: true };
      writeSummary(this.config.home, source.id, held);
      this.logs.append(source.id, `Continuing the crawl started ${saved.startedAt} (${saved.pages} saved pages)`);
      return held;
    }
    // Restart, nothing held, or stray entries without a summary: crawl from the start.
    removeSavedCrawl(this.config.home, source.id);
    return null;
  }

  // A failed full prepare of a URL source: a pause keeps the crawl held, another failure lets it go.
  private settleSavedCrawl(sourceId: string, err: unknown, opts: PrepareOptions, keptIndex: boolean) {
    const cancelled = opts.signal?.aborted || (err instanceof DocifyError && err.code === "cancelled");
    try {
      const summary = keptIndex ? null : readSummary(this.config.home, sourceId);
      if (!summary) removeSavedCrawl(this.config.home, sourceId);
      else if (cancelled) this.logs.append(sourceId, `Saved ${summary.pages} pages; run prepare --resume to continue`);
      else writeSummary(this.config.home, sourceId, { ...summary, held: false });
    } catch (saveErr) {
      this.logs.append(sourceId, `could not update the saved crawl: ${saveErr instanceof Error ? saveErr.message : saveErr}`, "system", "warn");
    }
  }

  // Never throws: it runs after a committed activation, which it must not undo.
  private dropSavedCrawl(sourceId: string) {
    try {
      removeSavedCrawl(this.config.home, sourceId);
    } catch (err) {
      this.logs.append(sourceId, `could not delete the saved crawl: ${err instanceof Error ? err.message : err}`, "system", "warn");
    }
  }

  private crawlRecorder(sourceId: string, identity: SavedCrawlIdentity, startedAt: string, previousPages: number, maxBytesPerPage: number): CrawlRecorder {
    const home = this.config.home;
    let failure: unknown = null;
    let accepted = 0;
    return {
      wrap: (fetcher) => {
        const recording = recordingFetcher(home, sourceId, fetcher, maxBytesPerPage);
        return async (...args) => {
          try {
            return await recording(...args);
          } catch (err) {
            if (err instanceof SavedCrawlReadError || err instanceof SavedEntryWriteError) failure ??= err;
            throw err;
          }
        };
      },
      accepted: () => {
        accepted++;
        writeSummary(home, sourceId, { version: 1, ...identity, startedAt, held: true, pages: Math.max(previousPages, accepted) });
      },
      rethrow: () => {
        if (failure instanceof SavedCrawlReadError) throw new DocifyError(failure.code, failure.message);
        if (failure) throw failure;
      },
      saveArtifact: (kind, bytes) => writeArtifact(home, sourceId, kind, bytes),
      restoreArtifacts: (kinds, startUrl) => {
        const found: { kind: ArtifactKind; bytes: Uint8Array }[] = [];
        try {
          for (const kind of kinds) {
            const bytes = readArtifact(home, sourceId, kind);
            if (bytes) found.push({ kind, bytes });
          }
        } catch (err) {
          if (err instanceof SavedCrawlReadError) throw new DocifyError(err.code, err.message);
          throw err;
        }
        if (found.length < kinds.length) dropEntry(home, sourceId, startUrl);
        return found;
      },
    };
  }

  async prepare(sourceId: string, opts: PrepareOptions = {}): Promise<PrepareResult> {
    this.recoverInterrupted();
    this.acquireLock(sourceId, opts.registration);
    const source = this.requireSource(sourceId);
    let saved: SavedCrawlSummary | null;
    try {
      saved = this.savedCrawlDecision(source, opts);
    } catch (err) {
      this.releaseLock(sourceId);
      throw err;
    }
    this.logs.append(sourceId, "Preparation started");
    const heartbeat = setInterval(() => this.renewLock(sourceId), HEARTBEAT_MS);
    try {
      return await (opts.graphOnly ? this.retryGraph(source, opts) : this.prepareLocked(source, opts, saved));
    } finally {
      clearInterval(heartbeat);
    }
  }

  private async prepareLocked(source: SourceRow, opts: PrepareOptions, saved: SavedCrawlSummary | null): Promise<PrepareResult> {
    const sourceId = source.id;
    const crawling = source.kind === "url";
    // Generations already in flight in another Docify instance of this process are covered by the lock.
    // AUTOINCREMENT keeps ids increasing even after rows are deleted, so ids never repeat.
    const genId = Number(
      this.db.run(
        "INSERT INTO generations (source_id, status, phase, pid, started_at, schema_version) VALUES (?, 'staging', 'collect', ?, ?, ?)",
        [sourceId, process.pid, nowIso(), SCHEMA_VERSION],
      ).lastInsertRowid,
    );
    const snapshotDir = join(this.config.home, "snapshots", sourceId, String(genId));
    let result: PrepareResult;
    let resume: GraphResume | null = null;
    const checkpoint = async (phase: string, progress = "") => {
      if (opts.signal?.aborted) throw new DocifyError("cancelled", "preparation cancelled");
      this.setPhase(genId, phase, progress);
      this.logs.append(sourceId, `Generation ${genId}: ${phase}${progress ? ` (${progress})` : ""}`);
      await opts.onPhase?.(phase, genId);
    };
    try {
      const continued = crawling ? this.openSavedCrawl(source, opts, saved) : null;
      await checkpoint("collect");
      const sourceOpts = JSON.parse(source.options) as { crawl?: Partial<CrawlLimits>; crawlProvider?: CrawlProvider; crawl4ai?: Crawl4aiSourceOptions; ignore?: string[]; graphIgnore?: string[]; includeCode?: boolean; localLimits?: unknown };
      const ignore = compileIgnore(sourceOpts.ignore, "ignore");
      const graphIgnore = compileIgnore(sourceOpts.graphIgnore, "graphIgnore");
      const inGraph = (path: string) => !graphIgnore.some((pattern) => pattern.test(path));
      const provider = source.kind !== "url" ? source.kind : (sourceOpts.crawlProvider ?? this.config.crawlProvider);
      if (provider !== "local" && provider !== "git") validateCrawlProvider(provider);
      const local = source.kind === "local" ? resolveLocalLimits(this.config, sourceOpts.localLimits) : null;
      const limits = { ...DEFAULT_LIMITS, ...(source.kind === "url" ? { maxPages: this.config.maxPages, maxDepth: this.config.maxDepth, maxTotalBytes: totalBytesLimit(this.config.maxTotalMb) } : {}), ...(source.kind === "git" ? { timeoutMs: this.config.gitTimeoutSeconds * 1000 } : {}), ...sourceOpts.crawl, ...(local ? { maxDocuments: local.maxDocuments, maxTotalBytes: totalBytesLimit(local.maxTotalMb) } : {}) };
      // A continued crawl keeps the time it first downloaded, since most of its pages are from then.
      const downloadedAt = continued?.startedAt ?? nowIso();
      const artifacts: { kind: "screenshot" | "pdf"; bytes: Uint8Array }[] = [];
      const collectLog: CollectLog = (level, text) => this.logs.append(sourceId, text, "system", level);
      if (provider !== "local" && provider !== "git") this.logs.append(sourceId, `Collecting with ${this.describeProvider(provider as CrawlProvider)}`);
      const raw: RawDoc[] = source.kind === "local" ? collectLocal(source.locator, limits, collectLog, ignore, sourceOpts.includeCode === true) : source.kind === "git" ? await this.pullRepository(source, limits, ignore, collectLog, opts.signal) : await this.collectUrl(source.locator, limits, opts, provider as CrawlProvider, sourceOpts.crawl4ai, artifacts, collectLog, ignore, this.crawlRecorder(sourceId, this.savedCrawlIdentity(source), downloadedAt, continued?.pages ?? 0, limits.maxBytesPerPage));
      raw.sort((a, b) => a.path.localeCompare(b.path));
      const docHashes = raw.map((d) => ({ d, rawSha: sha256(d.bytes) }));
      const snapshotHash = sha256([...docHashes.map((x) => `${x.d.path}\0${x.rawSha}`), ...artifacts.map((a) => `artifact:${a.kind}\0${sha256(a.bytes)}`)].join("\n"));
      const active = source.active_generation ? this.getGeneration(source.active_generation) : null;
      const graphEnabled = opts.graph !== false && this.config.graph !== null;
      // With every document left out there is nothing to extract, so the graph is skipped, not failed.
      const graphWanted = graphEnabled && raw.some((d) => inGraph(d.path));
      // As the user wrote them: RegExp.source escapes slashes.
      const graphIgnorePatterns = validateIgnorePatterns(sourceOpts.graphIgnore ?? [], "graphIgnore");
      const unchanged = (
        !opts.force &&
        active?.snapshot_hash === snapshotHash &&
        (JSON.parse(active.stats) as { pipeline?: number }).pipeline === PIPELINE_VERSION &&
        (JSON.parse(active.stats) as { collector?: string }).collector === provider &&
        (active.graph_status === "ok" || !graphWanted) &&
        // The same documents with another graphIgnore list need a new graph.
        (!graphEnabled || JSON.stringify((JSON.parse(active.stats) as { graphIgnore?: string[] }).graphIgnore ?? []) === JSON.stringify(graphIgnorePatterns)) &&
        active.embedding_model === embeddingIdentity(this.config)
      ) ? active : null;
      if (unchanged) {
        const activeSnapshot = join(this.config.home, "snapshots", sourceId, String(unchanged.id));
        if (this.config.lexicalProvider !== "builtin" && !hasQmdIndex(activeSnapshot)) {
          await checkpoint("qmd");
          await this.buildOptionalQmd(sourceId, genId, snapshotDir, unchanged.id, opts.signal, activeSnapshot);
          return this.db.transaction(() => {
            this.assertPrepareLease(sourceId, genId);
            return this.finishUnchanged(unchanged, genId, snapshotDir, crawling);
          }).immediate();
        }
        return this.finishUnchanged(unchanged, genId, snapshotDir, crawling);
      }

      await checkpoint("normalize", `${raw.length} documents`);
      mkdirSync(snapshotDir, { recursive: true });
      for (const artifact of artifacts) {
        const dir = join(snapshotDir, "artifacts");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, artifact.kind === "pdf" ? "page.pdf" : "screenshot.png"), artifact.bytes);
      }
      const normalizedDocs: GraphDoc[] = [];
      let passageCount = 0;
      using insertDoc = this.db.prepare(
        "INSERT INTO documents (generation_id, path, url, title, kind, raw_file, raw_sha256, normalized_file, normalized_sha256, lines_match_raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      using insertPassage = this.db.prepare(
        "INSERT INTO passages (id, generation_id, document_id, ord, heading_path, anchor, start_line, end_line, text, content_sha256, tokens, has_code, has_warning) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      using insertFts = this.db.prepare("INSERT INTO passages_fts (rowid, heading, body, symbols) VALUES (?, ?, ?, ?)");
      const fileNames = snapshotNames(docHashes.map((x) => x.d.path));
      for (const [i, { d, rawSha }] of docHashes.entries()) {
        const text = new TextDecoder().decode(d.bytes);
        // A PDF may contain literal MDX examples, not declarations to strip.
        const norm = normalize(text, d.extracted ? "text" : d.kind);
        const rawPath = join(snapshotDir, "raw", fileNames[i]!);
        const normPath = join(snapshotDir, "normalized", fileNames[i]! + ".md");
        mkdirSync(dirname(rawPath), { recursive: true });
        mkdirSync(dirname(normPath), { recursive: true });
        // Raw Markdown stays plain: its citations give raw line numbers a reader can open.
        const rawFile = writeSnapshotFile(rawPath, d.bytes, d.kind === "html");
        const normFile = writeSnapshotFile(normPath, norm.markdown, true);
        const chunks = chunk(norm.markdown, norm.anchors);
        const entry: GraphDoc = { path: d.path, url: d.url, kind: d.kind, title: norm.title, raw: text, markdown: norm.markdown, docId: 0, passages: [] };
        this.db.transaction(() => {
          entry.docId = Number(
            insertDoc.run(genId, d.path, d.url, norm.title, d.kind, rawFile, rawSha, normFile, sha256(norm.markdown), norm.linesMatchRaw && !d.extracted ? 1 : 0).lastInsertRowid,
          );
          chunks.forEach((c, ord) => {
            const contentSha = sha256(c.text);
            // Generation id is part of the hash, so an id never names content from another snapshot.
            const id = "p_" + sha256(`${sourceId}\0${genId}\0${snapshotHash}\0${d.path}\0${c.startLine}\0${c.endLine}\0${contentSha}`).slice(0, 20);
            const rowid = Number(
              insertPassage.run(id, genId, entry.docId, ord, JSON.stringify(c.headingPath), c.anchor, c.startLine, c.endLine, c.text, contentSha, countTokens(c.text), c.hasCode ? 1 : 0, c.hasWarning ? 1 : 0)
                .lastInsertRowid,
            );
            const heading = [norm.title ?? "", ...c.headingPath].join(" > ");
            insertFts.run(rowid, heading, c.text, extractSymbols(heading + "\n" + c.text).join(" "));
            entry.passages.push({ rowid, text: c.text, headingPath: c.headingPath });
          });
          // Normalization is synchronous across documents, so the interval can't renew the lease here.
          this.renewLock(sourceId);
        })();
        passageCount += chunks.length;
        normalizedDocs.push(entry);
      }
      if (!passageCount) throw new DocifyError("empty", "no passages produced from the source documents");

      await checkpoint("embed", `0/${passageCount}`);
      this.logs.append(sourceId, `Embedding with ${embeddingIdentity(this.config)}`);
      const all = normalizedDocs.flatMap((d) => d.passages.map((p) => ({ ...p, title: d.path })));
      using insertVec = this.db.prepare("INSERT INTO vectors (passage_rowid, generation_id, embedding) VALUES (?, ?, ?)");
      const embedStart = performance.now();
      // The embedding input is the heading path plus the text, so a vector is reused only when both match
      // and it came from a finished generation of the same provider, model and size.
      const reused = this.db.transaction(() => {
        const copied = this.reuseVectors(genId);
        // A recovery waiting for this write lock must see a fresh heartbeat when it gets the lock.
        this.renewLock(sourceId);
        return copied;
      }).immediate();
      const todo = all.filter((p) => !reused.has(p.rowid));
      if (reused.size) this.logs.append(sourceId, `Reused ${reused.size} of ${all.length} embeddings from earlier generations`);
      await checkpoint("embed", `${reused.size}/${all.length}`);
      for (let i = 0; i < todo.length; i += 64) {
        const batch = todo.slice(i, i + 64);
        const vecs = await embedTexts(
          this.config,
          batch.map((p) => [p.headingPath.join(" > "), p.text].filter(Boolean).join("\n")),
          "",
          opts.signal,
        ).catch((err) => {
          if (opts.signal?.aborted) throw new DocifyError("cancelled", "preparation cancelled");
          throw err;
        });
        this.db.transaction(() => vecs.forEach((v, j) => insertVec.run(batch[j]!.rowid, genId, new Uint8Array(v.buffer))))();
        await checkpoint("embed", `${reused.size + Math.min(i + 64, todo.length)}/${all.length}`);
      }
      const embedMs = Math.round(performance.now() - embedStart);
      const embedReused = reused.size;
      this.checkCounts(genId, passageCount);

      const base = { pipeline: PIPELINE_VERSION, collector: provider, documents: raw.length, passages: passageCount, embedMs, embedReused, artifacts: artifacts.map((a) => a.kind) };
      // The normalized snapshot and embeddings are ready for a graph-only retry.
      if (graphWanted) resume = { downloadedAt, snapshotHash, embedding: embeddingIdentity(this.config), dims: this.config.embeddingDims, base };
      result = await this.finishWithGraph({ sourceId, genId, snapshotDir, docs: normalizedDocs, opts, checkpoint, base, downloadedAt, snapshotHash, graphEnabled, savedCrawl: crawling });
    } catch (err) {
      if (err instanceof PrepareLeaseLost) throw err;
      this.failGeneration(sourceId, genId, snapshotDir, err, opts, resume, crawling);
      throw err;
    }
    if (result.status === "activated") this.afterActivation(sourceId, genId);
    return result;
  }

  private finishUnchanged(active: GenerationRow, staging: number, snapshot: string, savedCrawl: boolean): PrepareResult {
    this.db.run("DELETE FROM generations WHERE id = ?", [staging]);
    rmSync(snapshot, { recursive: true, force: true });
    if (savedCrawl) this.dropSavedCrawl(active.source_id);
    this.releaseLock(active.source_id);
    this.logs.append(active.source_id, `Unchanged: serving generation ${active.id}`);
    return { sourceId: active.source_id, generationId: active.id, status: "unchanged", stats: JSON.parse(active.stats) };
  }

  // Graph, validation and activation: the shared tail of a full prepare and a graph-only retry.
  private async finishWithGraph(c: {
    sourceId: string;
    genId: number;
    snapshotDir: string;
    docs: GraphDoc[];
    opts: PrepareOptions;
    checkpoint: (phase: string, progress?: string) => Promise<void>;
    base: GraphResume["base"];
    downloadedAt: string;
    snapshotHash: string;
    graphEnabled: boolean;
    // Only a full prepare of a URL source owns a saved crawl; a graph-only retry leaves it alone.
    savedCrawl: boolean;
  }): Promise<PrepareResult> {
    const { sourceId, genId, snapshotDir, opts } = c;
    const sourceOpts = JSON.parse(this.requireSource(sourceId).options) as { graphIgnore?: string[] };
    const graphIgnore = compileIgnore(sourceOpts.graphIgnore, "graphIgnore");
    const graphIgnorePatterns = validateIgnorePatterns(sourceOpts.graphIgnore ?? [], "graphIgnore");
    let graphStatus = "skipped";
    let graphStats: Record<string, unknown> = {};
    let wiki: Map<string, string> | undefined;
    const graphDocs = c.docs.filter((d) => !graphIgnore.some((pattern) => pattern.test(d.path)));
    const graphIgnored = c.docs.length - graphDocs.length;
    if (c.graphEnabled && graphIgnored) {
      this.logs.append(sourceId, graphDocs.length
        ? `Left ${graphIgnored} documents out of the graph (graphIgnore)`
        : `Every document matches graphIgnore; no graph is built`, "system", graphDocs.length ? "info" : "warn");
    }
    if (c.graphEnabled && graphDocs.length) {
      await c.checkpoint("graph", "semantic extraction");
      const runner = opts.graphRunner ?? runGraphify;
      // Links are read from the raw documents, so the ones normalization drops still count.
      const linkGraph = documentLinks(graphDocs);
      if (linkGraph.navigation.length) this.logs.append(sourceId, `Left ${linkGraph.navigation.length} navigation targets out of the link graph (linked from most pages): ${linkGraph.navigation.slice(0, 5).join(", ")}`);
      const resolver = new LinkResolver(graphDocs);
      const kinds = new Map(graphDocs.map((d) => [d.path, d.kind]));
      const staged = (path: string) => stagedName(path, kinds.get(path));
      // Code goes to Graphify unchanged: a link rewrite would edit source text a parser reads.
      const result = await runner(this.config, sourceId, graphDocs.map((d) => ({ path: d.path, kind: d.kind, markdown: d.kind === "code" ? d.markdown : rewriteLinksForGraph(d, d.markdown, resolver, staged) })), opts.signal, opts.force,
        (stream, text) => this.logs.append(sourceId, text, stream, /\b(error|failed|traceback)\b/i.test(text) ? "error" : /\bwarn(?:ing)?\b/i.test(text) ? "warn" : "info"));
      writeFileSync(join(snapshotDir, "graph.json"), result.graphJsonText);
      wiki = result.wiki;
      if (result.wikiError) this.logs.append(sourceId, `No graph wiki for this generation: ${result.wikiError}`, "system", "warn");
      // Only documents sent to the graph can be missing from it.
      graphStats = this.importGraph(genId, result, graphDocs, linkGraph);
      if (graphStats.graphDropped) this.logs.append(sourceId, `Skipped ${graphStats.graphDropped} malformed graph records (no usable id, label or relation)`, "system", "warn");
      // Partial still activates and is searchable; it never counts as unchanged, so the next prepare retries the gaps.
      graphStatus = (graphStats.graphMissing as string[]).length || result.incomplete.length ? "partial" : "ok";
      if (graphStatus === "partial") this.logs.append(sourceId, `Graph is partial: ${(graphStats.graphMissing as string[]).length} documents without nodes`, "system", "warn");
    }

    await c.checkpoint("validate");
    this.checkCounts(genId, c.base.passages);
    if (graphStatus !== "skipped" && !(graphStats.groundedNodes as number)) {
      throw new DocifyError("invalid_generation", "graph extraction produced no nodes grounded in passages");
    }
    const withQmd = this.config.lexicalProvider !== "builtin";
    if (withQmd) {
      await c.checkpoint("qmd");
      await this.buildOptionalQmd(sourceId, genId, snapshotDir, genId, opts.signal);
    }
    const stats = { ...c.base, ...graphStats, ...(c.graphEnabled && graphIgnorePatterns.length ? { graphIgnore: graphIgnorePatterns, graphIgnored } : {}) };
    // Index files sit in the snapshot, so they are backed up and pruned with their generation.
    const source = this.requireSource(sourceId);
    writeFileSync(join(snapshotDir, INDEX_FILE), buildSourceIndex(this.db, {
      sourceId, library: source.library, version: source.version, generation: genId, downloadedAt: c.downloadedAt, graphStatus,
    }));
    rmSync(join(snapshotDir, WIKI_DIR), { recursive: true, force: true });
    if (wiki?.size) {
      mkdirSync(join(snapshotDir, WIKI_DIR));
      for (const [name, text] of wiki) writeFileSync(join(snapshotDir, WIKI_DIR, name), text);
    }

    await c.checkpoint("activate");
    this.db
      .transaction(() => {
        if (withQmd) this.assertPrepareLease(sourceId, genId);
        const prev = this.requireSource(sourceId).active_generation;
        if (prev) this.db.run("UPDATE generations SET status = 'superseded' WHERE id = ?", [prev]);
        this.db.run(
          `UPDATE generations SET status = 'active', phase = 'done', progress = '', error = NULL, finished_at = ?, downloaded_at = ?, snapshot_hash = ?,
           snapshot_dir = ?, embedding_model = ?, embedding_dims = ?, graph_status = ?, stats = ? WHERE id = ?`,
          [nowIso(), c.downloadedAt, c.snapshotHash, snapshotDir, embeddingIdentity(this.config), this.config.embeddingDims, graphStatus, JSON.stringify(stats), genId],
        );
        this.db.run("UPDATE sources SET active_generation = ? WHERE id = ?", [genId, sourceId]);
      })
      .immediate();
    if (c.savedCrawl) this.dropSavedCrawl(sourceId);
    this.releaseLock(sourceId);
    this.logs.append(sourceId, `Generation ${genId} activated: ${c.base.documents} documents, ${c.base.passages} passages`);
    return { sourceId, generationId: genId, status: "activated", stats };
  }

  private checkCounts(genId: number, passageCount: number) {
    const counts = this.db
      .query<{ p: number; v: number }, [number, number]>(
        "SELECT (SELECT count(*) FROM passages WHERE generation_id = ?) AS p, (SELECT count(*) FROM vectors WHERE generation_id = ?) AS v",
      )
      .get(genId, genId)!;
    if (counts.p !== passageCount || counts.v !== passageCount) {
      throw new DocifyError("invalid_generation", `validation failed: ${counts.p} passages, ${counts.v} vectors, expected ${passageCount}`);
    }
  }

  // With resume, the generation keeps its documents, passages, vectors and snapshot (not its graph),
  // so `prepare --graph-only` can retry the graph. Without it everything goes, as before.
  private failGeneration(sourceId: string, genId: number, snapshotDir: string, err: unknown, opts: PrepareOptions, resume: GraphResume | null, savedCrawl = false) {
    const message = err instanceof Error ? err.message : String(err);
    const cancelled = opts.signal?.aborted || (err instanceof DocifyError && err.code === "cancelled");
    this.logs.append(sourceId, `${cancelled ? "Preparation cancelled" : "Preparation failed"}: ${message}`, "system", cancelled ? "warn" : "error");
    this.db.transaction(() => {
      if (resume) this.deleteGraphRows(genId);
      else this.deleteGenerationRows(genId);
      this.db.run("UPDATE generations SET status = 'failed', error = ?, finished_at = ?, stats = ?, snapshot_dir = ? WHERE id = ?", [
        message.slice(0, 2000),
        nowIso(),
        JSON.stringify(resume ? { resume } : {}),
        resume ? snapshotDir : null,
        genId,
      ]);
    })();
    if (resume) {
      rmSync(join(snapshotDir, "graph.json"), { force: true });
      rmSync(join(snapshotDir, INDEX_FILE), { force: true });
      rmSync(join(snapshotDir, WIKI_DIR), { recursive: true, force: true });
      this.logs.append(sourceId, `Generation ${genId} keeps its index; run prepare --graph-only to retry the graph without collecting again`, "system", "info");
    } else {
      rmSync(snapshotDir, { recursive: true, force: true });
    }
    if (savedCrawl) this.settleSavedCrawl(sourceId, err, opts, resume !== null);
    this.releaseLock(sourceId);
    try {
      this.pruneResumable(sourceId);
    } catch (pruneErr) {
      this.logs.append(sourceId, `cleanup of earlier failed generations failed: ${pruneErr instanceof Error ? pruneErr.message : pruneErr}`, "system", "warn");
    }
  }

  // Outside the prepare try: cleanup of old generations must never undo a committed activation.
  private afterActivation(sourceId: string, genId: number) {
    try {
      // Failed generations older than the new active one can no longer be retried.
      this.pruneResumable(sourceId);
      this.collectGarbage(sourceId);
    } catch (err) {
      const message = `cleanup of old generations failed; generation ${genId} stays active: ${err instanceof Error ? err.message : err}`;
      this.logs.append(sourceId, message, "system", "warn");
      console.error(`docify: ${sourceId}: ${message}`);
    }
  }

  // The failed generation a graph-only retry would use: the newest one with a saved index that is
  // newer than the active generation. Older ones are pruned, so there is at most one.
  resumableGeneration(sourceId: string): GenerationRow | null {
    const active = this.requireSource(sourceId).active_generation ?? 0;
    const gen = this.db
      .query<GenerationRow, [string, number]>("SELECT * FROM generations WHERE source_id = ? AND status = 'failed' AND id > ? AND json_extract(stats, '$.resume') IS NOT NULL ORDER BY id DESC LIMIT 1")
      .get(sourceId, active);
    return gen && graphResumeOf(gen) ? gen : null;
  }

  private async retryGraph(source: SourceRow, opts: PrepareOptions): Promise<PrepareResult> {
    const sourceId = source.id;
    if (opts.graph === false) throw new DocifyError("invalid_input", "--graph-only and --no-graph cannot be combined");
    const gen = this.resumableGeneration(sourceId);
    const fail = (message: string): never => {
      this.releaseLock(sourceId);
      throw new DocifyError("not_resumable", message);
    };
    if (!gen) return fail(`${sourceId} has no failed graph to retry; run a full prepare`);
    const resume = graphResumeOf(gen)!;
    if (this.config.graph === null) return fail("no graph provider is configured");
    if (resume.base.pipeline !== PIPELINE_VERSION) return fail(`generation ${gen.id} was indexed by an older pipeline; run a full prepare`);
    if (resume.embedding !== embeddingIdentity(this.config) || resume.dims !== this.config.embeddingDims) {
      return fail(`generation ${gen.id} was embedded with ${resume.embedding}, the configuration now uses ${embeddingIdentity(this.config)}; run a full prepare`);
    }
    // Built from home, never from the stored snapshot_dir.
    const snapshotDir = join(this.config.home, "snapshots", sourceId, String(gen.id));
    const genId = gen.id;
    this.db.run("UPDATE generations SET status = 'staging', phase = 'graph', progress = '', pid = ?, error = NULL, finished_at = NULL WHERE id = ?", [process.pid, genId]);
    this.logs.append(sourceId, `Retrying the graph of generation ${genId} from its saved snapshot`);
    const checkpoint = async (phase: string, progress = "") => {
      if (opts.signal?.aborted) throw new DocifyError("cancelled", "preparation cancelled");
      this.setPhase(genId, phase, progress);
      this.logs.append(sourceId, `Generation ${genId}: ${phase}${progress ? ` (${progress})` : ""}`);
      await opts.onPhase?.(phase, genId);
    };
    let result: PrepareResult;
    try {
      await checkpoint("load");
      const docs = this.loadGraphDocs(genId, snapshotDir);
      this.checkCounts(genId, resume.base.passages);
      result = await this.finishWithGraph({ sourceId, genId, snapshotDir, docs, opts, checkpoint, base: resume.base, downloadedAt: resume.downloadedAt, snapshotHash: resume.snapshotHash, graphEnabled: true, savedCrawl: false });
    } catch (err) {
      if (err instanceof PrepareLeaseLost) throw err;
      // A snapshot that can no longer be read is not worth keeping for another retry.
      const keep = !(err instanceof DocifyError && (err.code === "invalid_generation" || err.code === "snapshot_missing")) || /grounded/.test(err.message);
      this.failGeneration(sourceId, genId, snapshotDir, err, opts, keep ? resume : null);
      throw err;
    }
    this.afterActivation(sourceId, genId);
    return result;
  }

  // Documents of a generation with their normalized markdown and passages, as the graph phase needs them.
  private loadGraphDocs(genId: number, snapshotDir: string): GraphDoc[] {
    const docs = this.db.query<{ id: number; path: string; url: string | null; kind: DocKind; title: string | null; raw_file: string; raw_sha256: string; normalized_file: string; normalized_sha256: string }, [number]>(
      "SELECT id, path, url, kind, title, raw_file, raw_sha256, normalized_file, normalized_sha256 FROM documents WHERE generation_id = ? ORDER BY id",
    ).all(genId);
    const gen = this.getGeneration(genId)!;
    using passages = this.db.prepare<{ rowid: number; text: string; heading_path: string }, [number]>("SELECT rowid, text, heading_path FROM passages WHERE document_id = ? ORDER BY ord");
    const load = (path: string, file: string, sha: string) => {
      const rel = gen.snapshot_dir ? snapshotRel(gen.snapshot_dir, file) : null;
      let content: Uint8Array | null = null;
      try {
        content = rel ? readSnapshotFile(join(snapshotDir, rel), sha) : null;
      } catch {
        content = null;
      }
      if (!content) throw new DocifyError("snapshot_missing", `the saved snapshot of ${path} is missing or changed; run a full prepare`);
      return new TextDecoder().decode(content);
    };
    return docs.map((d) => {
      return {
        path: d.path,
        url: d.url,
        kind: d.kind,
        title: d.title,
        raw: load(d.path, d.raw_file, d.raw_sha256),
        markdown: load(d.path, d.normalized_file, d.normalized_sha256),
        docId: d.id,
        passages: passages.all(d.id).map((p) => ({ rowid: p.rowid, text: p.text, headingPath: JSON.parse(p.heading_path) as string[] })),
      };
    });
  }

  // Drops the saved index of every failed generation except the one resumableGeneration() returns.
  private pruneResumable(sourceId: string) {
    const keep = this.resumableGeneration(sourceId)?.id;
    const stale = this.db
      .query<{ id: number }, [string]>("SELECT id FROM generations WHERE source_id = ? AND status = 'failed' AND json_extract(stats, '$.resume') IS NOT NULL")
      .all(sourceId)
      .filter((g) => g.id !== keep);
    for (const g of stale) {
      this.db.transaction(() => {
        this.deleteGenerationRows(g.id);
        this.db.run("UPDATE generations SET stats = '{}' WHERE id = ?", [g.id]);
      })();
      rmSync(join(this.config.home, "snapshots", sourceId, String(g.id)), { recursive: true, force: true });
    }
  }

  // Service origin only: the configured URL may carry a path or query worth keeping out of logs.
  private describeProvider(provider: CrawlProvider): string {
    const origin = (url: string) => { try { return new URL(url).origin; } catch { return "an invalid URL"; } };
    if (provider === "crawl4ai") return `Crawl4AI at ${origin(this.config.crawl4aiUrl)}`;
    if (provider === "browserless") return `Browserless at ${origin(this.config.browserlessUrl)}`;
    return "the built-in crawler";
  }

  // Remote providers never fall back to the built-in crawler.
  private async collectUrl(locator: string, limits: CrawlLimits, opts: PrepareOptions, provider: CrawlProvider, runOptions: Crawl4aiSourceOptions | undefined, artifacts: { kind: "screenshot" | "pdf"; bytes: Uint8Array }[], log: CollectLog, ignore: RegExp[], recorder: CrawlRecorder): Promise<RawDoc[]> {
    try {
      const docs = await this.crawlWith(locator, limits, opts, provider, runOptions, artifacts, log, ignore, recorder);
      recorder.rethrow();
      return docs;
    } catch (err) {
      if (opts.signal?.aborted) throw new DocifyError("cancelled", "preparation cancelled");
      recorder.rethrow();
      throw err;
    }
  }

  private async crawlWith(locator: string, limits: CrawlLimits, opts: PrepareOptions, provider: CrawlProvider, runOptions: Crawl4aiSourceOptions | undefined, artifacts: { kind: "screenshot" | "pdf"; bytes: Uint8Array }[], log: CollectLog, ignore: RegExp[], recorder: CrawlRecorder): Promise<RawDoc[]> {
    if (provider === "browserless") {
      const fetcher = browserlessFetcher({
        url: this.config.browserlessUrl,
        apiKey: process.env[this.config.browserlessApiKeyEnv] || undefined,
        timeoutMs: this.config.browserlessTimeoutSeconds * 1000,
        maxBytesPerPage: limits.maxBytesPerPage,
        signal: opts.signal,
      });
      return await crawl(locator, { ...limits, timeoutMs: this.config.browserlessTimeoutSeconds * 1000 }, recorder.wrap(fetcher), { pool: this.crawlPool, renderer: { hostname: new URL(this.config.browserlessUrl).hostname, timeoutMs: this.config.browserlessTimeoutSeconds * 1000 }, signal: opts.signal, markdownExports: false, onAcceptedPage: () => recorder.accepted(), log, ignore });
    }
    if (provider === "crawl4ai") {
      // A continued crawl answers the start page from disk, so its artifacts come from disk too.
      const wanted: ArtifactKind[] = [...(runOptions?.captureScreenshot ? ["screenshot" as const] : []), ...(runOptions?.capturePdf ? ["pdf" as const] : [])];
      // One item per kind, always screenshot before pdf: the order feeds the snapshot hash, so it must not depend on what arrived first.
      const kindOrder: ArtifactKind[] = ["screenshot", "pdf"];
      const keep = (kind: ArtifactKind, bytes: Uint8Array) => {
        const at = artifacts.findIndex((a) => a.kind === kind);
        if (at < 0) artifacts.push({ kind, bytes });
        else artifacts[at] = { kind, bytes };
        artifacts.sort((a, b) => kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind));
      };
      // A direct PDF is already saved as the crawl response. Requesting a missing
      // rendered artifact would discard that response on resume.
      if (!isPdfUrl(new URL(locator))) {
        for (const restored of recorder.restoreArtifacts(wanted, locator)) keep(restored.kind, restored.bytes);
      }
      const fetcher = crawl4aiFetcher({
        url: this.config.crawl4aiUrl,
        apiKey: process.env[this.config.crawl4aiApiKeyEnv] || undefined,
        apiKeyEnv: this.config.crawl4aiApiKeyEnv,
        timeoutMs: this.config.crawl4aiTimeoutSeconds * 1000,
        maxBytesPerPage: limits.maxBytesPerPage,
        signal: opts.signal,
        capture: (runOptions?.captureScreenshot || runOptions?.capturePdf) ? {
          startUrl: locator, screenshot: !!runOptions.captureScreenshot, pdf: !!runOptions.capturePdf, maxBytes: limits.maxBytesPerPage,
          onArtifacts: (result) => {
            for (const kind of ["screenshot", "pdf"] as const) {
              const bytes = result[kind];
              if (!bytes) continue;
              recorder.saveArtifact(kind, bytes);
              keep(kind, bytes);
            }
          },
        } : undefined,
      }, runOptions);
      const docs = await crawl(locator, limits, recorder.wrap(fetcher), {
        pool: this.crawlPool, renderer: { hostname: new URL(this.config.crawl4aiUrl).hostname, timeoutMs: this.config.crawl4aiTimeoutSeconds * 1000 },
        signal: opts.signal, markdownExports: false, pdfFetcher: recorder.wrap(opts.fetcher ?? fetch),
        onStartPdf: (bytes) => {
          if (runOptions?.captureScreenshot) throw new Error("Cannot capture a screenshot of a direct PDF; turn off screenshot capture for this source");
          if (runOptions?.capturePdf) {
            assertArtifactSignature(bytes, "pdf");
            keep("pdf", bytes);
          }
        },
        onAcceptedPage: (url) => { fetcher.acceptPage(url); recorder.accepted(); }, log, ignore,
      });
      if ((runOptions?.captureScreenshot && !artifacts.some(a => a.kind === "screenshot")) || (runOptions?.capturePdf && !artifacts.some(a => a.kind === "pdf"))) {
        throw new Error("Crawl4AI did not capture the start page");
      }
      return docs;
    }
    if (provider !== "builtin") throw new DocifyError("invalid_config", `unknown crawlProvider: ${String(provider)}`);
    return await crawl(locator, limits, recorder.wrap(opts.fetcher ?? fetch), { pool: this.crawlPool, signal: opts.signal, onAcceptedPage: () => recorder.accepted(), log, ignore });
  }

  private importGraph(genId: number, result: GraphRunResult, docs: GraphDoc[], linkGraph: LinkGraph) {
    const byPath = new Map(docs.map((d) => [d.path, d]));
    using insertNode = this.db.prepare(
      "INSERT OR IGNORE INTO graph_nodes (generation_id, node_id, label, norm_label, node_type, document_id) VALUES (?, ?, ?, ?, ?, ?)",
    );
    using insertEdge = this.db.prepare("INSERT INTO graph_edges (generation_id, src, dst, relation, confidence) VALUES (?, ?, ?, ?, ?)");
    using insertGround = this.db.prepare("INSERT OR IGNORE INTO node_passages (generation_id, node_id, passage_rowid) VALUES (?, ?, ?)");
    let grounded = 0;
    let nodes = 0;
    let edges = 0;
    // graph.json is model output that Graphify's raw mode does not validate: a record without
    // a usable id is skipped and counted, so it cannot fail the prepare (NOT NULL on graph_edges).
    let dropped = 0;
    const text = (v: unknown): v is string => typeof v === "string" && v !== "";
    const covered = new Set<string>();
    const nodeDocs = new Map<string, string>();
    let linkEdges = 0;
    this.db.transaction(() => {
      for (const n of result.graph.nodes) {
        if (!n || !text(n.id) || !text(n.label)) {
          dropped++;
          continue;
        }
        nodes++;
        const path = text(n.source_file) ? result.fileToPath.get(n.source_file.split("/").pop()!) : undefined;
        const doc = path ? byPath.get(path) : undefined;
        if (doc) {
          covered.add(doc.path);
          nodeDocs.set(n.id, doc.path);
        }
        const label = unstageLabel(n.label, result.fileToPath);
        insertNode.run(genId, n.id, label, unstageLabel(text(n.norm_label) ? n.norm_label : n.label, result.fileToPath).toLowerCase(), text(n.file_type) ? n.file_type : null, doc?.docId ?? null);
        const pool = doc ? doc.passages : docs.flatMap((d) => d.passages);
        const terms = groundingTerms(label);
        const scored = pool
          .map((p) => {
            const text = p.text.toLowerCase();
            const head = p.headingPath.join(" ").toLowerCase().replace(/`/g, "");
            let score = 0;
            for (const t of terms) {
              const hits = text.split(t).length - 1;
              score += Math.min(hits, 5) + (head.includes(t.replace(/^\./, "")) ? 5 : 0);
            }
            return { p, score };
          })
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 3);
        for (const s of scored) insertGround.run(genId, n.id, s.p.rowid);
        if (scored.length) grounded++;
      }
      for (const e of result.graph.links) {
        if (!e || !text(e.source) || !text(e.target) || !text(e.relation)) {
          dropped++;
          continue;
        }
        insertEdge.run(genId, e.source, e.target, e.relation, text(e.confidence) ? e.confidence : null);
        edges++;
      }
      for (const h of result.graph.hyperedges ?? []) {
        if (!h || !text(h.label) || !Array.isArray(h.nodes)) {
          dropped++;
          continue;
        }
        const members = h.nodes.filter(text);
        dropped += h.nodes.length - members.length;
        const [hub, ...rest] = members;
        for (const m of rest) {
          insertEdge.run(genId, hub!, m, `group:${h.label}`, "HYPEREDGE");
          edges++;
        }
      }
      // One node per document, grounded in its first passage. Links between documents and the
      // document each extracted node came from are edges Docify knows without asking the model.
      for (const d of docs) {
        insertNode.run(genId, documentNodeId(d.path), d.title || d.path, (d.title || d.path).toLowerCase(), "document", d.docId);
        if (d.passages[0]) insertGround.run(genId, documentNodeId(d.path), d.passages[0].rowid);
      }
      for (const [nodeId, path] of nodeDocs) {
        insertEdge.run(genId, nodeId, documentNodeId(path), "in_document", "EXTRACTED");
        edges++;
      }
      for (const l of linkGraph.links) {
        insertEdge.run(genId, documentNodeId(l.from), documentNodeId(l.to), "links_to", "EXTRACTED");
        edges++;
        linkEdges++;
      }
    })();
    return {
      graphNodes: nodes,
      groundedNodes: grounded,
      graphEdges: edges,
      graphDropped: dropped,
      graphDocumentNodes: docs.length,
      graphLinkEdges: linkEdges,
      graphNavigation: linkGraph.navigation,
      graphMs: result.durationMs,
      graphTokensIn: result.tokensIn,
      graphTokensOut: result.tokensOut,
      graphCostEstimate: result.costEstimate,
      graphModel: this.config.graph?.model ?? null,
      // Documents no node maps to; a non-empty list makes the graph partial.
      graphMissing: docs.filter((d) => !covered.has(d.path)).map((d) => d.path),
      graphWarnings: result.incomplete,
    };
  }

  // Copies vectors for passages of genId whose text and heading path were already embedded by a finished
  // generation (any source) with the current embedding identity. Returns the passage rowids now covered.
  private reuseVectors(genId: number): Set<number> {
    const dims = this.config.embeddingDims;
    this.db.run(
      `INSERT INTO vectors (passage_rowid, generation_id, embedding)
       SELECT rowid, ?, e FROM (
         SELECT p.rowid AS rowid, (
           SELECT v.embedding FROM passages o
           JOIN vectors v ON v.passage_rowid = o.rowid
           JOIN generations g ON g.id = o.generation_id
           WHERE o.content_sha256 = p.content_sha256 AND o.heading_path = p.heading_path
             AND g.status IN ('active', 'superseded') AND g.embedding_model = ? AND g.embedding_dims = ?
             AND length(v.embedding) = ?
           LIMIT 1
         ) AS e
         FROM passages p WHERE p.generation_id = ?
       ) WHERE e IS NOT NULL`,
      [genId, embeddingIdentity(this.config), dims, dims * 4, genId],
    );
    const rows = this.db.query<{ r: number }, [number]>("SELECT passage_rowid AS r FROM vectors WHERE generation_id = ?").all(genId);
    return new Set(rows.map((x) => x.r));
  }

  private deleteGraphRows(genId: number) {
    this.db.run("DELETE FROM node_passages WHERE generation_id = ?", [genId]);
    this.db.run("DELETE FROM graph_edges WHERE generation_id = ?", [genId]);
    this.db.run("DELETE FROM graph_nodes WHERE generation_id = ?", [genId]);
  }

  private deleteGenerationRows(genId: number) {
    this.db.run("DELETE FROM passages_fts WHERE rowid IN (SELECT rowid FROM passages WHERE generation_id = ?)", [genId]);
    this.db.run("DELETE FROM vectors WHERE generation_id = ?", [genId]);
    this.db.run("DELETE FROM node_passages WHERE generation_id = ?", [genId]);
    this.db.run("DELETE FROM graph_edges WHERE generation_id = ?", [genId]);
    this.db.run("DELETE FROM graph_nodes WHERE generation_id = ?", [genId]);
    this.db.run("DELETE FROM passages WHERE generation_id = ?", [genId]);
    this.db.run("DELETE FROM documents WHERE generation_id = ?", [genId]);
  }

  // Keeps the active generation plus the newest superseded ones, so recent passage ids stay readable.
  private collectGarbage(sourceId: string) {
    const superseded = this.db
      .query<{ id: number }, [string]>("SELECT id FROM generations WHERE source_id = ? AND status = 'superseded' ORDER BY id DESC")
      .all(sourceId);
    for (const g of superseded.slice(Math.max(0, this.config.keepGenerations - 1))) {
      this.db.transaction(() => {
        this.deleteGenerationRows(g.id);
        this.db.run("DELETE FROM generations WHERE id = ?", [g.id]);
      })();
      // Built from home, not the stored snapshot_dir, so a moved store never deletes at its old path.
      rmSync(join(this.config.home, "snapshots", sourceId, String(g.id)), { recursive: true, force: true });
    }
    const failed = this.db.query<{ id: number }, [string]>("SELECT id FROM generations WHERE source_id = ? AND status = 'failed' ORDER BY id DESC").all(sourceId);
    for (const g of failed.slice(3)) this.db.run("DELETE FROM generations WHERE id = ?", [g.id]);
  }

  getGeneration(id: number): GenerationRow | null {
    return this.db.query<GenerationRow, [number]>("SELECT * FROM generations WHERE id = ?").get(id);
  }

  // ---- project pins --------------------------------------------------------

  // The nearest .docify.json at or above projectDir; that is the file whose pins apply.
  static pinFile(projectDir: string): string | null {
    let dir = resolve(projectDir);
    for (;;) {
      const file = join(dir, ".docify.json");
      if (existsSync(file)) return file;
      const parent = dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  }

  static readPins(projectDir: string | undefined): Record<string, string> {
    if (!projectDir) return {};
    const file = Docify.pinFile(projectDir);
    return file ? (readPinFile(file).pins ?? {}) : {};
  }

  // `docify pin`: always ./.docify.json in projectDir.
  static writePin(projectDir: string, library: string, version: string | null) {
    const file = join(resolve(projectDir), ".docify.json");
    writePinFile(file, library, version);
    return file;
  }

  // Web UI: edits the file that readPins uses, or creates one in projectDir.
  static setPin(projectDir: string, library: string, version: string | null) {
    const file = Docify.pinFile(projectDir) ?? join(resolve(projectDir), ".docify.json");
    writePinFile(file, library, version);
    return { file, pins: Docify.readPins(projectDir) };
  }
}

function readPinFile(file: string): { pins?: Record<string, string> } & Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new DocifyError("invalid_input", `${file} is not valid JSON: ${err instanceof Error ? err.message : err}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new DocifyError("invalid_input", `${file} is not a JSON object`);
  return parsed as { pins?: Record<string, string> };
}

function writePinFile(file: string, library: string, version: string | null) {
  const lib = library.trim().toLowerCase();
  if (!LIBRARY_RE.test(lib)) throw new DocifyError("invalid_input", `invalid library name: ${library}`);
  const ver = version?.trim() || null;
  if (ver && !VERSION_RE.test(ver)) throw new DocifyError("invalid_input", `invalid version: ${ver}`);
  const current = existsSync(file) ? readPinFile(file) : {};
  const pins = { ...(current.pins ?? {}) };
  if (ver) pins[lib] = ver;
  else delete pins[lib];
  writeFileSync(file, JSON.stringify({ ...current, pins }, null, 2) + "\n");
}

function safeRel(path: string): string {
  const parts = path.split(/[\\/]+/).filter((p) => p && p !== "." && p !== "..");
  return parts.join("/") || "index";
}

// File names under raw/ and normalized/, one per path, in order. A name mirrors its path and gets
// a "~n" suffix only when it would sit on a directory another path needs or on another document's file.
// On disk the raw file is the name or the name plus ".gz", and the normalized copy the name plus ".md.gz".
function snapshotNames(paths: string[]): string[] {
  const rels = paths.map(safeRel);
  // Compared in lower case so names also stay apart on a case-insensitive file system.
  const key = (name: string) => name.toLowerCase();
  const dirs = new Set<string>();
  for (const rel of rels) {
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(key(parts.slice(0, i).join("/")));
  }
  const used = new Set<string>();
  // Every form a name can take on disk must stay off directories and off other documents' files.
  const taken = (name: string) => [name, name + ".gz"].some((file) => used.has(key(file))) || [name, name + ".gz", name + ".md.gz"].some((file) => dirs.has(key(file)));
  return rels.map((rel) => {
    let name = rel;
    for (let n = 1; taken(name); n++) name = `${rel}~${n}`;
    used.add(key(name)).add(key(name + ".gz"));
    return name;
  });
}
