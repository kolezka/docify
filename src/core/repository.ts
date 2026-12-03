import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { kindFromPath } from "./normalize.ts";
import type { CollectLog, CrawlLimits, RawDoc } from "./collect.ts";

const exec = promisify(execFile);
const codeFile = /\.(?:[cm]?[jt]sx?|pyi?|rb|rs|go|java|kt[s]?|swift|[ch](?:pp|xx)?|cc|cs|fs|scala|php|lua|sh|bash|zsh|sql|vue|svelte|css|scss|dart|exs?|erl|hs|ml|zig|m|mm)$/i;
// Infrastructure repositories keep their facts in configuration, not prose.
const configFile = /\.(?:ya?ml|tf|tfvars|hcl|nomad|j2|jinja2?|tpl|tmpl|toml|ini|cfg|conf|json5?|jsonc|xml|properties|proto|graphql|rego|cue|nix|ps1|groovy|gradle)$|(?:^|\/)(?:Dockerfile|Containerfile)(?:\.[^/]+)?$|(?:^|\/)(?:Makefile|Caddyfile|Vagrantfile|Jenkinsfile|Justfile|Procfile|Tiltfile)$/i;
// Generated and large: they would crowd out real configuration within the collection limits.
const lockFile = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|composer\.lock|[^/]+\.lock|go\.sum)$/i;

export function repositoryUrl(input: string): string {
  const u = URL.canParse(input) ? new URL(input) : null;
  if (!u || u.protocol !== "https:" || u.username || u.password || u.search || u.hash || u.pathname === "/") {
    throw new Error("Use an HTTPS repository URL without credentials, query or fragment");
  }
  return u.href;
}

export function repositoryCacheDirectory(home: string, sourceId: string, locator?: string): string {
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const root = join(home, 'repository-cache', hash(sourceId));
  return locator === undefined ? root : join(root, hash(locator));
}

export async function collectRepository(locator: string, limits: CrawlLimits, ignore: RegExp[], signal: AbortSignal | undefined, cache: string, log: CollectLog): Promise<RawDoc[]> {
  const url = repositoryUrl(locator);
  const parent = dirname(cache);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const git = async (cwd: string, ...args: string[]) => (await exec("git", ["-c", "core.hooksPath=/dev/null", "-c", "http.followRedirects=false", ...args], {
    cwd, maxBuffer: 1024 * 1024, timeout: limits.timeoutMs, signal,
    env: { PATH: process.env.PATH, HOME: parent, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https", LC_ALL: "C" },
  })).stdout.trim();
  const cached = await stat(cache).catch((err: NodeJS.ErrnoException) => { if (err.code !== "ENOENT") throw err; return null; });
  if (!cached) {
    log("info", "git clone: initializing repository cache");
    const staging = await mkdtemp(join(parent, ".clone-"));
    try {
      await git(parent, "clone", "--no-checkout", "--depth=1", "--single-branch", "--no-tags", "--template=", "--", url, staging);
      // Pull needs a worktree, but collection reads blobs. Keep every remote path out of the worktree.
      await git(staging, "sparse-checkout", "set", "--no-cone", "!/*");
      await git(staging, "read-tree", "-mu", "HEAD");
      await rename(staging, cache);
    } finally { await rm(staging, { recursive: true, force: true }); }
    log("info", `git clone: indexed revision selected: ${await git(cache, "rev-parse", "--short", "HEAD")}`);
  } else {
    const before = await git(cache, "rev-parse", "HEAD");
    log("info", "git pull --ff-only: checking upstream");
    try { await git(cache, "pull", "--ff-only", "--no-rebase", "--no-recurse-submodules", url, "HEAD"); }
    catch (err) { log("warn", "git pull failed; repository was not indexed"); throw err; }
    const after = await git(cache, "rev-parse", "HEAD");
    log("info", before === after ? `git pull: Already up to date (${after.slice(0, 12)})` : `git pull: ${before.slice(0, 12)} -> ${after.slice(0, 12)}`);
  }
  return readRepositoryTree(join(cache, ".git"), limits, ignore, signal);
}

export async function fetchRepository(locator: string, limits: CrawlLimits, ignore: RegExp[], signal: AbortSignal | undefined, repo: string, token?: string): Promise<RawDoc[]> {
  const url = repositoryUrl(locator);
  await mkdir(repo, { recursive: true, mode: 0o700 });
  const git = async (args: string[], auth?: string) => (await exec('git', args, {
    cwd: repo, maxBuffer: 1024 * 1024, encoding: 'utf8', timeout: limits.timeoutMs, signal,
    env: { PATH: process.env.PATH, HOME: repo, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https', LC_ALL: 'C', ...(auth ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `http.${url}.extraHeader`, GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${auth}`).toString('base64')}` } : {}) },
  })).stdout;
  await git(['init', '--quiet', '--bare', '--template=', '.']);
  try {
    await git(['-c', 'http.followRedirects=false', 'fetch', '--no-tags', '--depth=1', '--', url, '+HEAD:refs/docify/pulled'], token);
  } catch {
    signal?.throwIfAborted();
    throw new Error('Repository fetch failed');
  }
  const commit = (await git(['rev-parse', '--verify', 'refs/docify/pulled^{commit}'])).trim();
  return readRepositoryTree(repo, limits, ignore, signal, commit);
}

export async function readRepositoryTree(repo: string, limits: CrawlLimits, ignore: RegExp[], signal?: AbortSignal, revision = 'HEAD'): Promise<RawDoc[]> {
    const git = async (args: string[], maxBuffer: number) => (await exec("git", args, { encoding: "buffer", maxBuffer, signal, timeout: limits.timeoutMs,
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", LC_ALL: "C" },
    })).stdout;
    const tree = await git(["--git-dir", repo, "ls-tree", "-rlz", revision], 16 * 1024 * 1024);
    const docs: RawDoc[] = [];
    let total = 0;
    for (const entry of tree.toString().split("\0")) {
      const match = /^100(?:644|755) blob ([0-9a-f]+) +([0-9]+)\t(.+)$/s.exec(entry);
      if (!match) continue;
      const [, oid, length, path] = match;
      if (!path || path.split("/").some(p => p.startsWith(".") || ["node_modules", "vendor", "dist", "build", "graphify-out"].includes(p)) || ignore.some(r => r.test(path))) continue;
      const kind = kindFromPath(path) ?? (lockFile.test(path) ? null : codeFile.test(path) || configFile.test(path) ? "code" : /(?:^|\/)readme$/i.test(path) ? "markdown" : null);
      const size = Number(length);
      if (!kind || !size || size > limits.maxBytesPerPage) continue;
      if (total + size > limits.maxTotalBytes || docs.length >= limits.maxPages * 40) throw new Error("repository exceeds collection limits");
      const bytes = await git(["--git-dir", repo, "cat-file", "blob", oid!], limits.maxBytesPerPage);
      if (bytes.includes(0)) continue;
      total += size;
      docs.push({ path, bytes, kind, url: null });
    }
    if (!docs.length) throw new Error("no supported documentation or source files in repository");
    return docs;
}
