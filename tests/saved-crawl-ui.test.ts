import { describe, expect, test } from "bun:test";
import { canPause, cancelMessage, cancelNeedsConfirm, pagesText, savedCrawlLine, sourceStatus } from "../src/web/lib/saved-crawl.ts";

const STARTED = "2026-11-28T10:00:00.000Z";
const NOW = Date.parse("2026-11-28T13:00:00.000Z");
const held = (pages: number) => ({ status: "ok" as const, held: true, pages, startedAt: STARTED });
const failedCrawl = (pages: number) => ({ status: "ok" as const, held: false, pages, startedAt: STARTED });
const unreadable = { status: "unreadable" as const };

function source(over: Partial<{ kind: string; state: string; phase: string | null; savedCrawl: any }> = {}) {
  const { kind = "url", state = "preparing", phase = "collect", savedCrawl = null } = over;
  return { kind, state, latest: { phase }, savedCrawl } as any;
}

describe("canPause", () => {
  for (const phase of ["collect", "normalize", "embed"]) test(`offered in ${phase}`, () => expect(canPause(source({ phase }))).toBe(true));
  for (const phase of ["graph", "load", "validate", "activate"]) test(`not offered in ${phase}`, () => expect(canPause(source({ phase }))).toBe(false));
  test("not before a phase is known", () => expect(canPause(source({ phase: null }))).toBe(false));
  test("not for a local source", () => expect(canPause(source({ kind: "local" }))).toBe(false));
  test("not when not preparing", () => {
    for (const state of ["ready", "stale", "failed", "not_indexed"]) expect(canPause(source({ state, savedCrawl: held(3) }))).toBe(false);
  });
});

describe("cancelNeedsConfirm", () => {
  test("only when Pause is offered and pages are saved", () => {
    expect(cancelNeedsConfirm(source({ savedCrawl: held(3) }))).toBe(true);
    expect(cancelNeedsConfirm(source({ phase: "embed", savedCrawl: held(3) }))).toBe(true);
    expect(cancelNeedsConfirm(source({ savedCrawl: null }))).toBe(false);
    expect(cancelNeedsConfirm(source({ savedCrawl: unreadable }))).toBe(false);
    expect(cancelNeedsConfirm(source({ phase: "graph", savedCrawl: held(3) }))).toBe(false);
    expect(cancelNeedsConfirm(source({ kind: "local", savedCrawl: held(3) }))).toBe(false);
    expect(cancelNeedsConfirm(source({ state: "stale", savedCrawl: held(3) }))).toBe(false);
  });
});

describe("pagesText", () => {
  test("singular and grouped counts", () => {
    expect(pagesText(1)).toBe("1 page");
    expect(pagesText(2)).toBe("2 pages");
    expect(pagesText(1234)).toBe("1,234 pages");
  });
});

describe("savedCrawlLine", () => {
  test("none without a saved crawl", () => expect(savedCrawlLine(null, NOW)).toBeNull());
  test("held", () => expect(savedCrawlLine(held(12), NOW)).toEqual({ tone: "info", text: "Paused: 12 pages saved, crawl started 3 h ago", title: STARTED }));
  test("held, one page", () => expect(savedCrawlLine(held(1), NOW)?.text).toBe("Paused: 1 page saved, crawl started 3 h ago"));
  test("held, four digits", () => expect(savedCrawlLine(held(4096), NOW)?.text).toBe("Paused: 4,096 pages saved, crawl started 3 h ago"));
  test("not held", () => expect(savedCrawlLine(failedCrawl(12), NOW)).toEqual({ tone: "info", text: "12 pages saved from the failed crawl", title: STARTED }));
  test("not held, one page", () => expect(savedCrawlLine(failedCrawl(1), NOW)?.text).toBe("1 page saved from the failed crawl"));
  test("not held, four digits", () => expect(savedCrawlLine(failedCrawl(1500), NOW)?.text).toBe("1,500 pages saved from the failed crawl"));
  test("unreadable", () => expect(savedCrawlLine(unreadable, NOW)).toEqual({ tone: "warn", text: "Saved pages cannot be read", title: null }));
});

describe("sourceStatus", () => {
  test("Paused only for a held crawl of a source that is not preparing", () => {
    for (const state of ["stale", "failed", "not_indexed", "ready"]) expect(sourceStatus(source({ state, savedCrawl: held(3) }))).toEqual({ tone: "neutral", label: "Paused" });
  });
  test("a preparing source with a saved crawl stays Preparing", () => {
    expect(sourceStatus(source({ state: "preparing", savedCrawl: held(3) }))).toEqual({ tone: "active", label: "Preparing" });
  });
  test("a crawl that is not held keeps today's label and tone", () => {
    expect(sourceStatus(source({ state: "failed", savedCrawl: failedCrawl(3) }))).toEqual({ tone: "bad", label: "Failed" });
    expect(sourceStatus(source({ state: "stale", savedCrawl: unreadable }))).toEqual({ tone: "warn", label: "Last update stopped" });
    expect(sourceStatus(source({ state: "ready", savedCrawl: null }))).toEqual({ tone: "ok", label: "Ready" });
    expect(sourceStatus(source({ kind: "local", state: "not_indexed" }))).toEqual({ tone: "warn", label: "Not prepared" });
  });
});

describe("cancelMessage", () => {
  test("one page keeps the singular", () => expect(cancelMessage(held(1))).toBe("Cancelling deletes the 1 page fetched so far. Pause keeps it."));
  test("several pages", () => expect(cancelMessage(held(7))).toBe("Cancelling deletes the 7 pages fetched so far. Pause keeps them."));
  test("four digits are grouped", () => expect(cancelMessage(held(1234))).toBe("Cancelling deletes the 1,234 pages fetched so far. Pause keeps them."));
  test("no count without a saved crawl", () => expect(cancelMessage(null)).toBe("Cancelling deletes the pages fetched so far. Pause keeps them."));
  test("no count for unreadable pages", () => expect(cancelMessage(unreadable)).toBe("Cancelling deletes the pages fetched so far. Pause keeps them."));
});
