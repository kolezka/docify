import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultConfig, loadConfig, saveConfig, validateConfigPatch } from "../src/core/config.ts";
import { newDocify, tempDir, writeDocs } from "./helpers.ts";

test("gitTimeoutSeconds defaults to 120 and accepts 1 to 3600 seconds", () => {
  const home = tempDir();
  try {
    expect(defaultConfig(home).gitTimeoutSeconds).toBe(120);
    for (const value of [0, 3601, "60", null]) expect(() => validateConfigPatch({ gitTimeoutSeconds: value })).toThrow(/gitTimeoutSeconds/);
    expect(saveConfig(home, { gitTimeoutSeconds: 600 }).gitTimeoutSeconds).toBe(600);
    expect(loadConfig(home).gitTimeoutSeconds).toBe(600);
    writeFileSync(join(home, "config.json"), JSON.stringify({ gitTimeoutSeconds: "slow" }));
    expect(() => loadConfig(home)).toThrow(/gitTimeoutSeconds/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// The page timeout (20 s) used to bound git clone, so a large repository could never be indexed.
test("git commands of a repository source use gitTimeoutSeconds", async () => {
  const root = tempDir();
  const remote = join(root, "upstream");
  const bin = join(root, "bin");
  const url = "https://example.invalid/slow.git";
  const originalPath = process.env.PATH;
  const realGit = Bun.which("git")!;
  try {
    mkdirSync(remote);
    writeDocs(remote, { "README.md": "# Slow\n\nA repository that takes two seconds to clone.\n" });
    const git = (...args: string[]) => execFileSync(realGit, args, { cwd: remote });
    git("init", "--quiet", "--template=");
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgSign=false", "commit", "-qm", "fixture");
    // Clone sleeps first; the sleep keeps no pipe open, so a killed clone returns at once.
    writeDocs(bin, { git: `#!/bin/sh\ncase " $* " in *" clone "*) sleep 2 </dev/null >/dev/null 2>&1;; esac\nexport GIT_ALLOW_PROTOCOL=file\nexec "${realGit}" -c 'url.file://${remote}.insteadOf=${url}' "$@"\n` });
    chmodSync(join(bin, "git"), 0o755);
    process.env.PATH = `${bin}:${originalPath}`;

    // Stopping once collection is done keeps the test independent of the embedding model.
    const stop = (phase: string) => { if (phase === "normalize") throw new Error("collected"); };
    const short = newDocify(join(root, "short"), { gitTimeoutSeconds: 1 });
    try {
      const s = short.addSource({ library: "slow", kind: "git", locator: url });
      await expect(short.prepare(s.id, { graph: false, onPhase: stop })).rejects.toThrow(/git clone timed out after 1 s.*gitTimeoutSeconds/);
    } finally { short.close(); }

    const long = newDocify(join(root, "long"), { gitTimeoutSeconds: 30 });
    try {
      const s = long.addSource({ library: "slow", kind: "git", locator: url });
      await expect(long.prepare(s.id, { graph: false, onPhase: stop })).rejects.toThrow("collected");
    } finally { long.close(); }
  } finally { process.env.PATH = originalPath; rmSync(root, { recursive: true, force: true }); }
}, 30_000);
