import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Docify, DocifyError } from "../src/core/docify.ts";
import { grep } from "../src/core/grep.ts";
import { grepHosted } from "../src/core/grep-hosted.ts";
import { openGrepDatabase } from "../src/core/grep-worker.ts";
import { sha256 } from "../src/core/hash.ts";
import { newDocify, tempDir } from "./helpers.ts";

let root: string, home: string, d: Docify;
const source = "worker@1", input = { pattern: "needle", sources: [source] };
beforeEach(() => {
  root = tempDir("docify-grep-worker-"); home = join(root, "store"); d = newDocify(home);
  const base = join(home, "snapshots", source, "1"), file = join(base, "normalized", "guide.md");
  mkdirSync(join(base, "normalized"), { recursive: true });
  const body = "# Guide\nneedle from this store\n";
  writeFileSync(file, body);
  d.addSource({ library: "worker", version: "1", kind: "url", locator: "https://example.invalid" });
  d.db.run("INSERT INTO generations(id,source_id,status,started_at,schema_version,snapshot_dir) VALUES (1,?,'active','today',1,?)", [source, base]);
  d.db.run("UPDATE sources SET active_generation=1 WHERE id=?", [source]);
  d.db.run("INSERT INTO documents(generation_id,path,kind,raw_file,raw_sha256,normalized_file,normalized_sha256,lines_match_raw) VALUES (1,'guide.md','md','','',?,?,1)", [file, sha256(body)]);
});
afterEach(() => { d.close(); rmSync(root, { recursive: true, force: true }); });

test("the worker scans this live store off the host loop and returns the same hits as local grep", async () => {
  let ticked = false;
  const tick = setTimeout(() => { ticked = true; }, 0);
  try {
    const result = await grepHosted(d, input);
    expect(ticked).toBe(true);
    expect(result.status).toBe("ok");
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]).toMatchObject({ line: 2, path: "guide.md", source });
    expect(result.hits).toEqual(grep(d, input).hits);
    expect(result.text).not.toContain(home);
  } finally { clearTimeout(tick); }
});

test("SQLite itself denies writes on the worker's scan connection", () => {
  using reader = openGrepDatabase(home);
  const version = reader.query<{ value: string }, []>("SELECT value FROM meta WHERE key='schema_version'").get()!;
  expect(version.value).toBe("1");
  expect(() => reader.run("INSERT INTO meta VALUES ('write_probe','no')")).toThrow(/readonly/i);
  expect(d.db.query("SELECT value FROM meta WHERE key='write_probe'").get()).toBeNull();
});

test("the worker never recreates an unavailable store or exposes its path", async () => {
  const moved = join(root, "moved"); renameSync(home, moved);
  try {
    const error = await grepHosted(d, input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DocifyError);
    expect((error as Error).message).not.toContain(root);
    expect(existsSync(home)).toBe(false);
  } finally { renameSync(moved, home); }
  expect((await grepHosted(d, input)).status).toBe("ok");
});

test("bad cursors explain how to restart without echoing the cursor or paths", async () => {
  const error = await grepHosted(d, { ...input, cursor: home }).catch((e: unknown) => e);
  expect(error).toMatchObject({ code: "invalid_input", field: "cursor" });
  expect((error as Error).message).toMatch(/restart/i);
  expect((error as Error).message).not.toContain(home);
});

test("malformed server project pins never expose their directory or file contents", async () => {
  const project = join(root, "private-project"); mkdirSync(project);
  writeFileSync(join(project, ".docify.json"), "private-pin-content-not-json");
  const error = await grepHosted(d, { ...input, project }).catch((e: unknown) => e);
  expect(error).toMatchObject({ code: "invalid_input", field: "project" });
  expect((error as Error).message).toMatch(/pin/i);
  expect((error as Error).message).not.toContain(project);
  expect((error as Error).message).not.toContain("private-pin-content");
});

test("over-capacity calls fail without queueing, and completed workers release their slots", async () => {
  const runs = [grepHosted(d, input), grepHosted(d, input)];
  try {
    await expect(grepHosted(d, input)).rejects.toMatchObject({ code: "busy" });
  } finally { await Promise.all(runs); }
  expect((await grepHosted(d, input)).hits).toHaveLength(1);
});

test("a hard deadline stops real workers and both slots are reusable", async () => {
  const timedOut = await Promise.allSettled([grepHosted(d, input, 1), grepHosted(d, input, 1)]);
  for (const r of timedOut) {
    expect(r.status).toBe("rejected");
    if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "grep_timeout" });
  }
  // Timeout settles before asynchronous termination. Retry only capacity errors,
  // and make both calls overlap to prove *both* slots became available again.
  const until = performance.now() + 3000;
  for (;;) {
    const fresh = await Promise.allSettled([grepHosted(d, input), grepHosted(d, input)]);
    const busy = fresh.filter(r => r.status === "rejected");
    for (const r of busy) expect(r.reason).toMatchObject({ code: "busy" });
    if (!busy.length) {
      for (const r of fresh) if (r.status === "fulfilled") expect(r.value.hits).toHaveLength(1);
      break;
    }
    expect(performance.now()).toBeLessThan(until);
    await Bun.sleep(10);
  }
});
