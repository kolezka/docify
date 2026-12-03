import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../src/core/hash.ts";
import { newDocify, tempDir } from "./helpers.ts";

const cli = join(import.meta.dir, "..", "src", "cli.ts");
let root: string, home: string;
beforeEach(() => { root = tempDir("docify-grep-cli-"); home = join(root, "store"); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
function run(...args: string[]) {
  const r = Bun.spawnSync([process.execPath, cli, "grep", ...args], { cwd: root, env: { ...process.env, DOCIFY_HOME: home, DOCIFY_PROJECT: root } });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

test("grep on a missing store returns unavailable without creating its directory", () => {
  const r = run("needle", "--library", "lib", "--json");
  expect(existsSync(home)).toBe(false);
  expect(r.code).toBe(1);
  expect(r.err).toContain("error (unavailable)");
  expect(r.err).not.toContain(home);
});

test("CLI grep leaves existing store permissions, database and inventory unchanged, and honors configured pins", () => {
  const d = newDocify(home);
  try {
    for (const gen of [1, 2]) {
      const id = `lib@${gen}`, base = join(home, "snapshots", id, String(gen));
      const file = join(base, "normalized", "guide.md"), body = `needle ${gen}\n`;
      mkdirSync(join(base, "normalized"), { recursive: true }); writeFileSync(file, body);
      d.addSource({ library: "lib", version: String(gen), kind: "url", locator: "https://example.invalid" });
      d.db.run("INSERT INTO generations(id,source_id,status,started_at,schema_version,snapshot_dir,embedding_model) VALUES (?,?,'active','today',1,?,'openai:fixture')", [gen, id, base]);
      d.db.run("UPDATE sources SET active_generation=? WHERE id=?", [gen, id]);
      d.db.run("INSERT INTO documents(generation_id,path,kind,raw_file,raw_sha256,normalized_file,normalized_sha256,lines_match_raw) VALUES (?,'guide.md','md','','',?,?,1)", [gen, file, sha256(body)]);
    }
    writeFileSync(join(root, ".docify.json"), JSON.stringify({ pins: { lib: "2" } }));
    writeFileSync(join(home, "config.json"), JSON.stringify({ embeddingProvider: "openai", embeddingModel: "fixture" }));
    chmodSync(home, 0o750);
    const before = readdirSync(home).sort(), file = join(home, "docify.sqlite"), hash = sha256(readFileSync(file));
    const r = run("needle", "--library", "lib", "--max-tokens", "350", "--json");
    expect(r.code, r.err).toBe(0);
    const result = JSON.parse(r.out);
    expect(result.status).toBe("ok");
    expect(result.hits.map((h: { source: string }) => h.source)).toEqual(["lib@2"]);
    expect(result.warnings).toEqual([]);
    expect(result.tokens).toBeLessThanOrEqual(350);
    expect(run("absent", "--source", "lib@1").code).toBe(3);
    expect(statSync(home).mode & 0o777).toBe(0o750);
    expect(readdirSync(home).sort()).toEqual(before);
    expect(sha256(readFileSync(file))).toBe(hash);
  } finally { d.close(); }
});
