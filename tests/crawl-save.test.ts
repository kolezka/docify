import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  crawlDir,
  dropEntry,
  readArtifact,
  readEntry,
  readSummary,
  removeSavedCrawl,
  SavedCrawlReadError,
  writeArtifact,
  writeEntry,
  writeSummary,
} from "../src/core/crawl-save.ts";
import { tempDir } from "./helpers.ts";

const summary = { version: 1 as const, startUrl: "http://docs.test/docs/", provider: "builtin", render: "{}", startedAt: "2026-11-25T03:00:00.000Z", held: true, pages: 3 };
const entry = { url: "http://docs.test/docs/a?x=1", status: 200, contentType: "text/html", location: null, body: new TextEncoder().encode("<p>a</p>") };

function thrown(fn: () => void): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
}

function entryFile(home: string, id = "lib@1") {
  const dir = join(home, "crawls", id, "entries");
  return join(dir, readdirSync(dir)[0]!);
}

describe("saved crawl store", () => {
  test("summary and entry round trip", () => {
    const home = tempDir();
    writeSummary(home, "lib@1", summary);
    writeEntry(home, "lib@1", entry);
    expect(readSummary(home, "lib@1")).toEqual(summary);
    expect(readEntry(home, "lib@1", entry.url)).toEqual(entry);
    expect(readEntry(home, "lib@1", "http://docs.test/docs/a")).toBeNull();
    expect(readdirSync(join(home, "crawls", "lib@1", "entries")).every((n) => /^[0-9a-f]{64}\.gz$/.test(n))).toBe(true);
  });

  test("a redirect entry keeps its location and an empty body", () => {
    const home = tempDir();
    const redirect = { url: "http://docs.test/old", status: 301, contentType: null, location: "http://docs.test/new", body: new Uint8Array() };
    writeEntry(home, "lib@1", redirect);
    expect(readEntry(home, "lib@1", redirect.url)).toEqual(redirect);
  });

  test("missing, unreadable and damaged are three results", () => {
    const home = tempDir();
    expect(readSummary(home, "lib@1")).toBeNull();
    writeSummary(home, "lib@1", summary);
    writeEntry(home, "lib@1", entry);
    writeFileSync(join(home, "crawls", "lib@1", "crawl.json"), "{ not json");
    expect(() => readSummary(home, "lib@1")).toThrow(expect.objectContaining({ code: "crawl_unreadable" }));
    const file = entryFile(home);
    writeFileSync(file, readFileSync(file).subarray(0, 20));
    expect(() => readEntry(home, "lib@1", entry.url)).toThrow(expect.objectContaining({ code: "crawl_damaged" }));
  });

  test("an entry with a flipped body byte is damaged", () => {
    const home = tempDir();
    writeEntry(home, "lib@1", entry);
    const file = entryFile(home);
    const raw = gunzipSync(readFileSync(file));
    raw[raw.length - 1] = raw[raw.length - 1]! ^ 0xff;
    writeFileSync(file, gzipSync(raw));
    expect(() => readEntry(home, "lib@1", entry.url)).toThrow(expect.objectContaining({ code: "crawl_damaged" }));
  });

  test("an entry whose header names another url is damaged", () => {
    const home = tempDir();
    writeEntry(home, "lib@1", entry);
    const file = entryFile(home);
    const raw = Buffer.from(gunzipSync(readFileSync(file)));
    const nl = raw.indexOf(10);
    const header = JSON.parse(raw.subarray(0, nl).toString("utf8"));
    header.url = "http://docs.test/docs/other";
    writeFileSync(file, gzipSync(Buffer.concat([Buffer.from(JSON.stringify(header)), raw.subarray(nl)])));
    expect(() => readEntry(home, "lib@1", entry.url)).toThrow(expect.objectContaining({ code: "crawl_damaged" }));
  });

  test("an entry file that cannot be read for another reason is damaged, not missing", () => {
    const home = tempDir();
    writeEntry(home, "lib@1", entry);
    const file = entryFile(home);
    // A directory in place of the file fails the read with EISDIR, not ENOENT.
    rmSync(file);
    mkdirSync(file);
    expect(() => readEntry(home, "lib@1", entry.url)).toThrow(expect.objectContaining({ code: "crawl_damaged" }));
  });

  test("a summary from a newer build is unreadable", () => {
    const home = tempDir();
    mkdirSync(join(home, "crawls", "lib@1"), { recursive: true });
    writeFileSync(join(home, "crawls", "lib@1", "crawl.json"), JSON.stringify({ ...summary, version: 2 }));
    expect(() => readSummary(home, "lib@1")).toThrow(expect.objectContaining({ code: "crawl_unreadable" }));
  });

  test("a summary with a wrong field type is unreadable", () => {
    const home = tempDir();
    mkdirSync(join(home, "crawls", "lib@1"), { recursive: true });
    const bad: Record<string, unknown>[] = [
      { ...summary, startUrl: 5 },
      { ...summary, provider: null },
      { ...summary, render: 1 },
      { ...summary, startedAt: {} },
      { ...summary, held: "yes" },
      { ...summary, pages: "3" },
      { ...summary, pages: -1 },
      { ...summary, pages: 1.5 },
    ];
    for (const value of bad) {
      writeFileSync(join(home, "crawls", "lib@1", "crawl.json"), JSON.stringify(value));
      expect(() => readSummary(home, "lib@1")).toThrow(expect.objectContaining({ code: "crawl_unreadable" }));
    }
  });

  // The value goes into downloaded_at, stderr lines and the page, so it must be the text nowIso() writes.
  const badStartedAt = ["yesterday", "2026-11-25T03:00:00Z", "2026-13-45T03:00:00.000Z"];

  test("a summary whose startedAt is not an ISO 8601 UTC time is unreadable", () => {
    const home = tempDir();
    mkdirSync(join(home, "crawls", "lib@1"), { recursive: true });
    for (const startedAt of badStartedAt) {
      writeFileSync(join(home, "crawls", "lib@1", "crawl.json"), JSON.stringify({ ...summary, startedAt }));
      expect(() => readSummary(home, "lib@1")).toThrow(expect.objectContaining({ code: "crawl_unreadable", message: expect.stringContaining("startedAt is not an ISO 8601 UTC time") }));
    }
  });

  test("writeSummary refuses a startedAt that is not an ISO 8601 UTC time and keeps the file", () => {
    const home = tempDir();
    writeSummary(home, "lib@1", summary);
    const file = join(home, "crawls", "lib@1", "crawl.json");
    const before = readFileSync(file, "utf8");
    for (const startedAt of badStartedAt) {
      expect(() => writeSummary(home, "lib@1", { ...summary, startedAt })).toThrow("startedAt is not an ISO 8601 UTC time");
      expect(readFileSync(file, "utf8")).toBe(before);
    }
  });

  test("readSummary returns exactly the declared fields", () => {
    const home = tempDir();
    mkdirSync(join(home, "crawls", "lib@1"), { recursive: true });
    writeFileSync(join(home, "crawls", "lib@1", "crawl.json"), JSON.stringify({ ...summary, extra: "x" }));
    expect(readSummary(home, "lib@1")).toEqual(summary);
  });

  test("a crawl.json that cannot be read is unreadable, not missing", () => {
    const home = tempDir();
    mkdirSync(join(home, "crawls", "lib@1", "crawl.json"), { recursive: true });
    expect(() => readSummary(home, "lib@1")).toThrow(expect.objectContaining({ code: "crawl_unreadable" }));
  });

  test("writeSummary writes only the declared fields", () => {
    const home = tempDir();
    const withExtras = { ...summary, headers: { authorization: "secret" } } as typeof summary;
    writeSummary(home, "lib@1", withExtras);
    const text = readFileSync(join(home, "crawls", "lib@1", "crawl.json"), "utf8");
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["held", "pages", "provider", "render", "startUrl", "startedAt", "version"]);
    expect(text).not.toContain("secret");
    expect(readSummary(home, "lib@1")).toEqual(summary);
  });

  test("writeSummary refuses negative pages and leaves the saved file alone", () => {
    const home = tempDir();
    const file = join(home, "crawls", "lib@1", "crawl.json");
    writeSummary(home, "lib@1", summary);
    const before = readFileSync(file);
    const err = thrown(() => writeSummary(home, "lib@1", { ...summary, pages: -1 }));
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SavedCrawlReadError);
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(readdirSync(join(home, "crawls", "lib@1"))).toEqual(["crawl.json"]);
    expect(readSummary(home, "lib@1")).toEqual(summary);
  });

  test("writeSummary refuses every summary that readSummary would refuse", () => {
    const home = tempDir();
    const file = join(home, "crawls", "lib@1", "crawl.json");
    writeSummary(home, "lib@1", summary);
    const before = readFileSync(file);
    const bad = [
      { ...summary, pages: 1.5 },
      { ...summary, held: "yes" },
      { ...summary, version: 2 },
      { ...summary, startUrl: 5 },
    ] as unknown as (typeof summary)[];
    for (const value of bad) {
      const err = thrown(() => writeSummary(home, "lib@1", value));
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(SavedCrawlReadError);
      expect(readFileSync(file).equals(before)).toBe(true);
    }
    expect(readSummary(home, "lib@1")).toEqual(summary);
  });

  test("a source id cannot leave the crawls directory", () => {
    const home = tempDir();
    for (const id of ["../x", "a/b", "a\\b", "..", ".", "", "a\0b"]) expect(() => crawlDir(home, id)).toThrow();
    for (const id of ["../x", "..", "a/b"]) {
      expect(() => writeSummary(home, id, summary)).toThrow();
      expect(() => writeEntry(home, id, entry)).toThrow();
      expect(() => readSummary(home, id)).toThrow();
      expect(() => readEntry(home, id, entry.url)).toThrow();
      expect(() => dropEntry(home, id, entry.url)).toThrow();
      expect(() => readArtifact(home, id, "pdf")).toThrow();
      expect(() => writeArtifact(home, id, "pdf", new Uint8Array([1]))).toThrow();
      expect(() => removeSavedCrawl(home, id)).toThrow();
    }
    expect(existsSync(join(home, "x"))).toBe(false);
    expect(existsSync(join(home, "a"))).toBe(false);
    // Every refused call throws before it can create anything, so home is still empty.
    expect(readdirSync(home)).toEqual([]);
  });

  test("crawlDir is a direct child of the crawls directory and creates nothing", () => {
    const home = tempDir();
    expect(crawlDir(home, "lib@1")).toBe(join(home, "crawls", "lib@1"));
    expect(readdirSync(home)).toEqual([]);
  });

  test("a write leaves no temporary file and replaces whole", () => {
    const home = tempDir();
    const dir = join(home, "crawls", "lib@1");
    writeSummary(home, "lib@1", summary);
    writeSummary(home, "lib@1", { ...summary, pages: 9, held: false });
    expect(readSummary(home, "lib@1")).toEqual({ ...summary, pages: 9, held: false });
    expect(readdirSync(dir).sort()).toEqual(["crawl.json"]);

    writeEntry(home, "lib@1", entry);
    writeEntry(home, "lib@1", { ...entry, status: 404, body: new TextEncoder().encode("gone") });
    expect(readdirSync(dir).sort()).toEqual(["crawl.json", "entries"]);
    expect(readdirSync(join(dir, "entries"))).toHaveLength(1);
    const read = readEntry(home, "lib@1", entry.url)!;
    expect(read.status).toBe(404);
    expect(new TextDecoder().decode(read.body)).toBe("gone");
  });

  test("directories are created private", () => {
    const home = tempDir();
    writeEntry(home, "lib@1", entry);
    expect(statSync(join(home, "crawls")).mode & 0o777).toBe(0o700);
    expect(statSync(join(home, "crawls", "lib@1")).mode & 0o777).toBe(0o700);
    expect(statSync(join(home, "crawls", "lib@1", "entries")).mode & 0o777).toBe(0o700);
  });

  test("dropEntry removes one entry and tolerates a missing one", () => {
    const home = tempDir();
    writeEntry(home, "lib@1", entry);
    dropEntry(home, "lib@1", entry.url);
    expect(readEntry(home, "lib@1", entry.url)).toBeNull();
    dropEntry(home, "lib@1", entry.url);
  });

  test("artifacts round trip and removeSavedCrawl leaves nothing", () => {
    const home = tempDir();
    const shot = new Uint8Array([1, 2, 3, 250]);
    expect(readArtifact(home, "lib@1", "screenshot")).toBeNull();
    writeArtifact(home, "lib@1", "screenshot", shot);
    writeArtifact(home, "lib@1", "pdf", new Uint8Array([9]));
    expect(readArtifact(home, "lib@1", "screenshot")).toEqual(shot);
    expect(readArtifact(home, "lib@1", "pdf")).toEqual(new Uint8Array([9]));
    writeSummary(home, "lib@1", summary);
    writeEntry(home, "lib@1", entry);
    removeSavedCrawl(home, "lib@1");
    expect(existsSync(crawlDir(home, "lib@1"))).toBe(false);
    removeSavedCrawl(home, "lib@1");
  });

  test("a damaged artifact is reported", () => {
    const home = tempDir();
    writeArtifact(home, "lib@1", "pdf", new Uint8Array([1, 2, 3]));
    const file = join(home, "crawls", "lib@1", "artifact-pdf.gz");
    const raw = gunzipSync(readFileSync(file));
    raw[raw.length - 1] = raw[raw.length - 1]! ^ 0xff;
    writeFileSync(file, gzipSync(raw));
    expect(() => readArtifact(home, "lib@1", "pdf")).toThrow(expect.objectContaining({ code: "crawl_damaged" }));
  });
});
