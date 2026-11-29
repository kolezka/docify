import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { renderSavedCrawls, sources, type SourceInfo } from "../src/core/search.ts";
import { newDocify, tempDir } from "./helpers.ts";

const home = tempDir();
afterAll(() => rmSync(home, { recursive: true, force: true }));

const d = newDocify(home);
d.addSource({ library: "site", version: "1", kind: "url", locator: "http://docs.test/docs/", crawlProvider: "builtin" });
const real = sources(d)[0]!;
d.close();

const STARTED = "2026-11-29T06:24:04.272Z";
const withSaved = (id: string, savedCrawl: SourceInfo["savedCrawl"]): SourceInfo => ({ ...real, id, savedCrawl });

test("a real source has no saved crawl and renders nothing", () => {
  expect(real.savedCrawl).toBeNull();
  expect(renderSavedCrawls([])).toBe("");
  expect(renderSavedCrawls([real])).toBe("");
});

test("a held saved crawl says paused and names the three commands", () => {
  const text = renderSavedCrawls([withSaved("a@1", { status: "ok", held: true, pages: 7, startedAt: STARTED })]);
  expect(text).toBe(
    `Saved crawls:\n  a@1: paused, 7 pages saved from a crawl started ${STARTED}; continue: docify prepare a@1 --resume; start over: docify prepare a@1 --restart; discard: docify discard a@1`,
  );
});

test("one page is singular", () => {
  const text = renderSavedCrawls([withSaved("a@1", { status: "ok", held: true, pages: 1, startedAt: STARTED })]);
  expect(text).toContain("paused, 1 page saved from a crawl");
  expect(text).not.toContain("1 pages");
});

test("a saved crawl that does not hold the source says a plain prepare starts over", () => {
  const text = renderSavedCrawls([withSaved("a@1", { status: "ok", held: false, pages: 12, startedAt: STARTED })]);
  expect(text).toBe(
    `Saved crawls:\n  a@1: 12 pages saved from a failed crawl started ${STARTED}; continue: docify prepare a@1 --resume; a plain prepare starts over and deletes them`,
  );
  expect(text).not.toContain("paused");
});

test("one page that does not hold the source is deleted in the singular", () => {
  const text = renderSavedCrawls([withSaved("a@1", { status: "ok", held: false, pages: 1, startedAt: STARTED })]);
  expect(text).toBe(
    `Saved crawls:\n  a@1: 1 page saved from a failed crawl started ${STARTED}; continue: docify prepare a@1 --resume; a plain prepare starts over and deletes it`,
  );
});

test("an unreadable saved crawl offers start over and discard", () => {
  const text = renderSavedCrawls([withSaved("a@1", { status: "unreadable" })]);
  expect(text).toBe("Saved crawls:\n  a@1: saved pages cannot be read; start over: docify prepare a@1 --restart; discard: docify discard a@1");
});

test("sources without a saved crawl are left out and the rest keep list order", () => {
  const text = renderSavedCrawls([
    withSaved("z@1", { status: "unreadable" }),
    real,
    withSaved("b@1", { status: "ok", held: true, pages: 1234, startedAt: STARTED }),
  ]);
  const lines = text.split("\n");
  expect(lines[0]).toBe("Saved crawls:");
  expect(lines).toHaveLength(3);
  expect(lines[1]).toStartWith("  z@1: ");
  expect(lines[2]).toStartWith("  b@1: paused, 1234 pages saved");
  expect(text).not.toContain(real.id);
});
