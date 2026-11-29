import { afterAll, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chain, embedServer, fakeSite, liveSite, SITE } from "./helpers/crawl-site.ts";
import { newDocify, tempDir } from "./helpers.ts";

const cli = join(import.meta.dir, "..", "src", "cli.ts");
const embed = embedServer();
const homes: string[] = [];
afterAll(() => {
  embed.stop();
  homes.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

function run(home: string, ...args: string[]) {
  const p = Bun.spawnSync(["bun", cli, ...args], { stdout: "pipe", stderr: "pipe", timeout: 30_000, killSignal: "SIGKILL", env: { ...process.env, DOCIFY_HOME: home } });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

// A URL source whose first prepare was paused on page p4, so it holds a saved crawl; the store is closed before the CLI looks at it.
async function pausedHome() {
  const home = tempDir();
  homes.push(home);
  const d = newDocify(home, embed.config);
  try {
    const id = d.addSource({ library: "site", version: "1", kind: "url", locator: SITE, crawlProvider: "builtin" }).id;
    const site = fakeSite(chain(8));
    const controller = new AbortController();
    site.before((url) => {
      if (url === SITE + "p4") controller.abort();
    });
    await expect(d.prepare(id, { graph: false, signal: controller.signal, fetcher: site.fetcher })).rejects.toMatchObject({ code: "cancelled" });
    expect(d.savedCrawl(id)).toMatchObject({ held: true });
    return { home, id };
  } finally {
    d.close();
  }
}

test("prepare over a held saved crawl exits non-zero and names both commands", async () => {
  const { home, id } = await pausedHome();
  const r = run(home, "prepare", id, "--no-graph");
  expect(r.code).toBe(1);
  expect(r.err).toContain("error (crawl_saved)");
  expect(r.err).toContain("--resume");
  expect(r.err).toContain("--restart");
});

test("prepare --resume without a saved crawl exits non-zero with not_resumable", () => {
  const home = tempDir();
  homes.push(home);
  expect(run(home, "add", "site", SITE, "--version", "1", "--crawler", "builtin").code).toBe(0);
  const r = run(home, "prepare", "site@1", "--resume", "--no-graph");
  expect(r.code).toBe(1);
  expect(r.err).toContain("error (not_resumable)");
});

test("discard removes the saved crawl", async () => {
  const { home, id } = await pausedHome();
  const first = run(home, "discard", id);
  expect(first).toMatchObject({ code: 0, out: `discarded ${id}\n` });
  const second = run(home, "discard", id);
  expect(second).toMatchObject({ code: 0, out: `nothing saved for ${id}\n` });
});

test("sources lists a saved crawl in text, not in json, and nothing without one", async () => {
  const { home, id } = await pausedHome();
  const saved = JSON.parse(run(home, "sources", "--json").out)[0].savedCrawl;
  expect(saved).toMatchObject({ status: "ok", held: true });
  const text = run(home, "sources");
  expect(text.code).toBe(0);
  expect(text.out).toContain("Saved crawls:");
  expect(text.out).toContain(`  ${id}: paused, ${saved.pages} ${saved.pages === 1 ? "page" : "pages"} saved from a crawl started ${saved.startedAt}; continue: docify prepare ${id} --resume;`);
  const json = run(home, "sources", "--json");
  expect(json.code).toBe(0);
  expect(() => JSON.parse(json.out)).not.toThrow();
  expect(json.out).not.toContain("Saved crawls:");

  const plain = tempDir();
  homes.push(plain);
  expect(run(plain, "add", "site", SITE, "--version", "1", "--crawler", "builtin").code).toBe(0);
  const none = run(plain, "sources");
  expect(none.code).toBe(0);
  expect(none.out).toContain("site@1");
  expect(none.out).not.toContain("Saved crawls:");
});

test("discard of an unknown source or without an id is an error", () => {
  const home = tempDir();
  homes.push(home);
  const unknown = run(home, "discard", "nosuch@1");
  expect(unknown.code).toBe(1);
  expect(unknown.err).toContain("error (");
  expect(unknown.err).toContain("nosuch@1");
  expect(unknown.err).not.toContain("unknown command");
  expect(unknown.out).toBe("");
  const missing = run(home, "discard");
  expect(missing.code).toBe(1);
  expect(missing.err).toContain("usage: docify discard <source-id>");
});

test("help lists the new flags", () => {
  const home = tempDir();
  homes.push(home);
  const r = run(home, "--help");
  expect(r.code).toBe(0);
  expect(r.out).toContain("--resume | --restart");
  expect(r.out).toContain("discard <source-id>");
});

test("Ctrl+C during a crawl prints how to continue and still fails", async () => {
  const site = liveSite(chain(8));
  const home = tempDir();
  homes.push(home);
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    writeFileSync(join(home, "config.json"), JSON.stringify({ embeddingProvider: "ollama", embeddingUrl: site.url, embeddingModel: "test", embeddingDims: 4, embeddingQueryPrefix: "" }));
    expect(run(home, "add", "site", `${site.url}/docs/`, "--version", "1", "--crawler", "builtin").code).toBe(0);
    site.hold("p4");
    const spawned = Bun.spawn(["bun", cli, "prepare", "site@1", "--no-graph"], { stdout: "pipe", stderr: "pipe", env: { ...process.env, DOCIFY_HOME: home } });
    child = spawned;
    const stderr = new Response(spawned.stderr).text();
    const end = Date.now() + 20_000;
    while (!site.requests.some((u) => u.endsWith("/docs/p4")) && Date.now() < end) await Bun.sleep(20);
    expect(site.requests.some((u) => u.endsWith("/docs/p4"))).toBe(true);
    spawned.kill("SIGINT");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const code = await Promise.race([
      spawned.exited,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("prepare did not exit within 10 s after SIGINT")), 10_000);
      }),
    ]).finally(() => clearTimeout(timer));
    const err = await stderr;
    expect(code).toBe(1);
    expect(err).toContain("error (cancelled)");
    expect(err).toMatch(/^paused site@1: \d+ pages saved from a crawl started \S+$/m);
    expect(err).toContain("continue:   docify prepare site@1 --resume");
    expect(err).toContain("start over: docify prepare site@1 --restart");
  } finally {
    if (child && child.exitCode === null) child.kill("SIGKILL");
    site.stop();
  }
}, 30_000);
