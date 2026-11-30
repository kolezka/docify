import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// A crawl saved under <home>/crawls/<source-id>/ so a paused crawl can be continued from disk.
// Only status, content-type, location and the body of a response are kept.

export const CRAWL_DIR = "crawls";
const SUMMARY_FILE = "crawl.json";
const ENTRIES_DIR = "entries";
const ARTIFACT_KINDS = ["screenshot", "pdf"] as const;

export interface SavedCrawlIdentity { startUrl: string; provider: string; render: string }
export interface SavedCrawlSummary extends SavedCrawlIdentity { version: 1; startedAt: string; held: boolean; pages: number }
export interface SavedEntry { url: string; status: number; contentType: string | null; location: string | null; body: Uint8Array }
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export class SavedCrawlReadError extends Error {
  constructor(readonly code: "crawl_unreadable" | "crawl_damaged", message: string) {
    super(message);
    this.name = "SavedCrawlReadError";
  }
}

// Every function that takes a source id goes through here, so an id can never name a path outside crawls/.
export function crawlDir(home: string, sourceId: string): string {
  if (!sourceId || sourceId === "." || sourceId === ".." || /[/\\\0]/.test(sourceId)) {
    throw new Error(`Invalid source id for a saved crawl: ${JSON.stringify(sourceId)}`);
  }
  const root = resolve(home, CRAWL_DIR);
  const dir = resolve(root, sourceId);
  if (dirname(dir) !== root) throw new Error(`Source id leaves the crawls directory: ${JSON.stringify(sourceId)}`);
  return dir;
}

function sha256Hex(data: string | Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException)?.code === "ENOENT";
}

// Written beside the target and renamed over it, so a reader never sees half a file.
function writeAtomic(file: string, data: string | Uint8Array): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function entryFile(dir: string, url: string): string {
  return join(dir, ENTRIES_DIR, `${sha256Hex(url)}.gz`);
}

function artifactFile(dir: string, kind: ArtifactKind): string {
  if (!ARTIFACT_KINDS.includes(kind)) throw new Error(`Unknown saved artifact kind: ${JSON.stringify(kind)}`);
  return join(dir, `artifact-${kind}.gz`);
}

// gzip of one JSON header line, a newline, then the body.
function pack(header: Record<string, unknown>, body: Uint8Array): Uint8Array {
  const head = new TextEncoder().encode(JSON.stringify(header) + "\n");
  const all = new Uint8Array(head.length + body.length);
  all.set(head, 0);
  all.set(body, head.length);
  return Bun.gzipSync(all);
}

function unpack(file: string, stored: Uint8Array<ArrayBuffer>, what: string): { header: Record<string, unknown>; body: Uint8Array } {
  const damaged = (why: string) => new SavedCrawlReadError("crawl_damaged", `Saved crawl ${what} ${file} is damaged: ${why}`);
  let raw: Uint8Array;
  try {
    raw = Bun.gunzipSync(stored);
  } catch {
    throw damaged("not valid gzip");
  }
  const nl = raw.indexOf(10);
  if (nl < 0) throw damaged("no header line");
  let header: unknown;
  try {
    header = JSON.parse(new TextDecoder().decode(raw.subarray(0, nl)));
  } catch {
    throw damaged("header is not JSON");
  }
  if (!header || typeof header !== "object" || Array.isArray(header) || (header as { v?: unknown }).v !== 1) throw damaged("bad header");
  const body = new Uint8Array(raw.subarray(nl + 1));
  const h = header as Record<string, unknown>;
  if (h.bytes !== body.length) throw damaged("body length differs from the header");
  if (typeof h.sha256 !== "string" || h.sha256 !== sha256Hex(body)) throw damaged("body hash differs from the header");
  return { header: h, body };
}

function readStored(file: string): Uint8Array<ArrayBuffer> | null {
  try {
    return readFileSync(file);
  } catch (err) {
    if (isMissing(err)) return null;
    throw new SavedCrawlReadError("crawl_damaged", `Saved crawl file ${file} cannot be read: ${(err as Error).message}`);
  }
}

export function readSummary(home: string, sourceId: string): SavedCrawlSummary | null {
  const file = join(crawlDir(home, sourceId), SUMMARY_FILE);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if (isMissing(err)) return null;
    throw new SavedCrawlReadError("crawl_unreadable", `Saved crawl summary ${file} cannot be read: ${(err as Error).message}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SavedCrawlReadError("crawl_unreadable", `Saved crawl summary ${file} is unreadable: not JSON`);
  }
  const checked = checkSummary(value);
  if (typeof checked === "string") throw new SavedCrawlReadError("crawl_unreadable", `Saved crawl summary ${file} is unreadable: ${checked}`);
  return checked;
}

// One check for read and write so the two cannot drift. Returns the summary cut to its declared fields, or the reason it is refused.
function checkSummary(value: unknown): SavedCrawlSummary | string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "not an object";
  const v = value as Record<string, unknown>;
  if (v.version !== 1) return `version ${JSON.stringify(v.version)} is not supported`;
  if (typeof v.startUrl !== "string" || typeof v.provider !== "string" || typeof v.render !== "string" || typeof v.startedAt !== "string") {
    return "a text field has the wrong type";
  }
  // The text nowIso() writes; the value reaches downloaded_at, stderr lines and the page.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v.startedAt) || Number.isNaN(Date.parse(v.startedAt))) return "startedAt is not an ISO 8601 UTC time";
  if (typeof v.held !== "boolean") return "held is not a boolean";
  if (typeof v.pages !== "number" || !Number.isInteger(v.pages) || v.pages < 0) return "pages is not a non-negative integer";
  return { version: 1, startUrl: v.startUrl, provider: v.provider, render: v.render, startedAt: v.startedAt, held: v.held, pages: v.pages };
}

export function writeSummary(home: string, sourceId: string, summary: SavedCrawlSummary): void {
  const file = join(crawlDir(home, sourceId), SUMMARY_FILE);
  const checked = checkSummary(summary);
  if (typeof checked === "string") throw new Error(`Refusing to save an invalid crawl summary: ${checked}`);
  writeAtomic(file, JSON.stringify(checked));
}

export function readEntry(home: string, sourceId: string, url: string): SavedEntry | null {
  const file = entryFile(crawlDir(home, sourceId), url);
  const stored = readStored(file);
  if (!stored) return null;
  const { header, body } = unpack(file, stored, "entry");
  const { status, contentType, location } = header;
  if (header.url !== url) throw new SavedCrawlReadError("crawl_damaged", `Saved crawl entry ${file} belongs to another URL`);
  if (typeof status !== "number" || !Number.isInteger(status)) throw new SavedCrawlReadError("crawl_damaged", `Saved crawl entry ${file} has a bad status`);
  if ((contentType !== null && typeof contentType !== "string") || (location !== null && typeof location !== "string")) {
    throw new SavedCrawlReadError("crawl_damaged", `Saved crawl entry ${file} has a bad header field`);
  }
  return { url, status, contentType, location, body };
}

export function writeEntry(home: string, sourceId: string, entry: SavedEntry): void {
  const header = {
    v: 1, url: entry.url, status: entry.status, contentType: entry.contentType, location: entry.location,
    sha256: sha256Hex(entry.body), bytes: entry.body.length,
  };
  writeAtomic(entryFile(crawlDir(home, sourceId), entry.url), pack(header, entry.body));
}

export function dropEntry(home: string, sourceId: string, url: string): void {
  rmSync(entryFile(crawlDir(home, sourceId), url), { force: true });
}

export function readArtifact(home: string, sourceId: string, kind: ArtifactKind): Uint8Array | null {
  const file = artifactFile(crawlDir(home, sourceId), kind);
  const stored = readStored(file);
  if (!stored) return null;
  const { header, body } = unpack(file, stored, "artifact");
  if (header.kind !== kind) throw new SavedCrawlReadError("crawl_damaged", `Saved crawl artifact ${file} is of another kind`);
  return body;
}

export function writeArtifact(home: string, sourceId: string, kind: ArtifactKind, bytes: Uint8Array): void {
  const header = { v: 1, kind, sha256: sha256Hex(bytes), bytes: bytes.length };
  writeAtomic(artifactFile(crawlDir(home, sourceId), kind), pack(header, bytes));
}

export function removeSavedCrawl(home: string, sourceId: string): void {
  rmSync(crawlDir(home, sourceId), { recursive: true, force: true });
}
