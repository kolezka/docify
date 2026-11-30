import { afterAll, expect, spyOn, test } from "bun:test";
import { refreshDueSources } from "../src/core/refresh.ts";
import { chain, embedServer, fakeSite, SITE } from "./helpers/crawl-site.ts";
import { newDocify, tempDir } from "./helpers.ts";

test("serve ticks use persisted per-source schedules, skip missed times and pick up edits", () => {
  const home = tempDir();
  const writer = newDocify(home);
  const reader = newDocify(home);
  const prepare = spyOn(reader, "prepare").mockImplementation(async sourceId => ({ sourceId, generationId: 1, status: "unchanged", stats: {} }));
  try {
    for (const id of ["one", "two", "manual"]) writer.addSource({ id, library: id, kind: "url", locator: "https://example.com/docs", title: id });
    writer.setRefreshCron("one", "15 3 * * *");
    writer.setRefreshCron("two", "30 3 * * *");
    expect(() => writer.setRefreshCron("one", "75 * * * *")).toThrow("five-field cron");
    const tick = (minute: number) => refreshDueSources(reader, new Date(2026, 0, 9, 3, minute, 2).getTime());
    tick(15);
    tick(31);
    expect(prepare.mock.calls.map(([id]) => id)).toEqual(["one"]);
    writer.setRefreshCron("one", null);
    writer.setRefreshCron("two", "15 3 * * *");
    tick(15);
    expect(prepare.mock.calls.map(([id]) => id)).toEqual(["one", "two"]);
    expect(JSON.parse(reader.requireSource("one").options).title).toBe("one");
  } finally {
    reader.close();
    writer.close();
  }
});

const embed = embedServer();
afterAll(() => embed.stop());

async function until(check: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await Bun.sleep(20);
  }
  throw new Error("timed out waiting");
}

function scheduled() {
  const d = newDocify(tempDir(), embed.config);
  const id = d.addSource({ library: "site", version: "1", kind: "url", locator: SITE, crawlProvider: "builtin" }).id;
  d.setRefreshCron(id, "15 3 * * *");
  return { d, id, due: new Date(2026, 0, 9, 3, 15, 2).getTime() };
}

test("a scheduled refresh leaves a held saved crawl alone and says so", async () => {
  const { d, id, due } = scheduled();
  const site = fakeSite(chain(8));
  const controller = new AbortController();
  site.before((url) => {
    if (url === SITE + "p4") controller.abort();
  });
  await expect(d.prepare(id, { graph: false, signal: controller.signal, fetcher: site.fetcher })).rejects.toMatchObject({ code: "cancelled" });
  expect(d.savedCrawl(id)).toMatchObject({ held: true });
  const warned = () => d.logs.read().lines.filter((l) => l.source === id && l.level === "warn" && l.text.startsWith("Scheduled refresh:"));

  refreshDueSources(d, due);
  await until(() => warned().length > 0);
  expect(warned()[0]!.text).toContain("saved pages");
  expect(d.savedCrawl(id)).toMatchObject({ held: true });
  expect(d.generations(id)).toHaveLength(1);
  d.close();
});

test("a scheduled refresh starts over a saved crawl that is not held", async () => {
  const { d, id, due } = scheduled();
  const first = fakeSite(chain(8));
  first.before((url) => {
    if (url === SITE + "p2") throw new Error("socket hang up");
  });
  await expect(d.prepare(id, { graph: false, fetcher: first.fetcher })).rejects.toThrow("socket hang up");
  expect(d.savedCrawl(id)).toMatchObject({ held: false });

  const site = fakeSite(chain(8));
  const real = d.prepare.bind(d);
  spyOn(d, "prepare").mockImplementation((sid, o = {}) => real(sid, { ...o, graph: false, fetcher: site.fetcher }));
  refreshDueSources(d, due);
  await until(() => d.db.query<{ a: number | null }, [string]>("SELECT active_generation AS a FROM sources WHERE id = ?").get(id)!.a !== null);
  expect(site.calls).toContain(SITE);
  expect(d.savedCrawl(id)).toBeNull();
  d.close();
});
