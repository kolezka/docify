// Code that Graphify parses itself must reach it with its extension, in one folder per real
// directory, and unchanged. These tests run a git source through prepare and the real
// runGraphify against a stand-in executable that mimics Graphify's file and module nodes.
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stagedName, unstageLabel } from "../src/core/graph.ts";
import { newDocify, tempDir, writeDocs } from "./helpers.ts";

test("stagedName keeps parsed code extensions in a folder per real directory", () => {
  const a = stagedName("infra/a.tf", "code");
  const b = stagedName("infra/b.tf", "code");
  const c = stagedName("net/c.tf", "code");
  expect(a).toMatch(/^d[0-9a-f]{12}\/doc[0-9a-f]{12}\.tf$/);
  expect(dirname(a)).toBe(dirname(b));
  expect(dirname(a)).not.toBe(dirname(c));
  expect(stagedName("app/run.py", "code")).toMatch(/^d[0-9a-f]{12}\/doc[0-9a-f]{12}\.py$/);
  // Formats the installed parser extras handle (SQL, OCaml, Erlang, R, Solidity, Pascal, Fortran...).
  for (const ext of [".r", ".sol", ".jl", ".pas", ".f90", ".mli", ".hrl", ".lisp", ".robot", ".sv", ".psm1", ".astro"]) {
    expect(stagedName(`src/x${ext}`, "code")).toMatch(new RegExp(`^d[0-9a-f]{12}/doc[0-9a-f]{12}\\${ext}$`));
  }
  // Ambiguous short extensions (.v is also Coq, .cl also OpenCL, .f also Forth) stay text.
  for (const ext of [".v", ".cl", ".f"]) expect(stagedName(`src/x${ext}`, "code")).toMatch(/^doc[0-9a-f]{12}\.md$/);
  // YAML and an HTML page that happens to end in .sh go to the model as Markdown, flat.
  expect(stagedName("deploy/app.yaml", "code")).toMatch(/^doc[0-9a-f]{12}\.md$/);
  expect(stagedName("docs/run.sh", "html")).toMatch(/^doc[0-9a-f]{12}\.md$/);
  expect(stagedName("guide.md")).toBe(stagedName("guide.md", "markdown"));
});

test("unstageLabel shows real paths for staged file and folder names", () => {
  const fileToPath = new Map([[stagedName("infra/a.tf", "code").split("/").pop()!, "infra/a.tf"]]);
  const folder = dirname(stagedName("infra/a.tf", "code"));
  const file = stagedName("infra/a.tf", "code").split("/").pop()!;
  expect(unstageLabel(`Terraform module: ${folder}`, fileToPath)).toBe("Terraform module: infra");
  expect(unstageLabel(file, fileToPath)).toBe("infra/a.tf");
  expect(unstageLabel("doc000000000000.tf", fileToPath)).toBe("doc000000000000.tf");
  const f90 = stagedName("num/solve.f90", "code").split("/").pop()!;
  expect(unstageLabel(`module ${f90}`, new Map([[f90, "num/solve.f90"]]))).toBe("module num/solve.f90");
});

// Like Graphify's AST pass: a node per file labelled with its staged name, and per folder of
// .tf files a "Terraform module: <folder>" node that contains them. It also copies the corpus.
function fakeGraphify(dir: string) {
  const bin = join(dir, "graphify");
  const seen = join(dir, "seen");
  writeFileSync(
    bin,
    `#!${process.execPath}
import { cpSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
const args = process.argv.slice(2);
const corpus = args[1];
const out = args[args.indexOf("--out") + 1];
cpSync(corpus, ${JSON.stringify(seen)}, { recursive: true });
const nodes = [], edges = [];
for (const rel of readdirSync(corpus, { recursive: true }).sort()) {
  const file = join(corpus, rel);
  if (statSync(file).isDirectory()) continue;
  nodes.push({ id: rel, label: basename(rel), source_file: file });
  if (rel.endsWith(".tf")) {
    const name = /resource "(\\w+)" "(\\w+)"/.exec(readFileSync(file, "utf8"));
    if (name) nodes.push({ id: rel + "#" + name[2], label: name[1], source_file: file });
    const module = "module:" + dirname(rel);
    if (!nodes.some((n) => n.id === module)) nodes.push({ id: module, label: "Terraform module: " + basename(dirname(rel)), source_file: file });
    edges.push({ source: module, target: rel, relation: "contains" });
  }
}
mkdirSync(join(out, "graphify-out"), { recursive: true });
writeFileSync(join(out, "graphify-out", "graph.json"), JSON.stringify({ nodes, edges }));
`,
  );
  chmodSync(bin, 0o755);
  return { bin, seen };
}

test("prepare stages git code by real directory, unchanged, and stores real paths in labels", async () => {
  const root = tempDir("docify-staging-");
  const remote = join(root, "remote");
  const bin = join(root, "bin");
  const url = "https://example.invalid/infra.git";
  const realGit = execFileSync("sh", ["-c", "command -v git"]).toString().trim();
  const originalPath = process.env.PATH;
  const run = "import os\n# Notes: [readme](../README.md)\nprint(os.getcwd())\n";
  for (const dir of ["infra", "net", "app"]) mkdirSync(join(remote, dir), { recursive: true });
  writeDocs(remote, {
    "README.md": "# Infra\n\nSee [the runner](app/run.py).\n",
    "infra/a.tf": 'resource "null_resource" "a" {}\n',
    "infra/b.tf": 'resource "null_resource" "b" {}\n',
    "net/c.tf": 'resource "null_resource" "c" {}\n',
    "app/run.py": run,
  });
  const git = (...args: string[]) => execFileSync(realGit, args, { cwd: remote });
  git("init", "--quiet", "--template=");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgSign=false", "commit", "-qm", "fixture");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\nexport GIT_ALLOW_PROTOCOL=file\nexec "${realGit}" -c 'url.file://${remote}.insteadOf=${url}' "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  const fake = fakeGraphify(tempDir("docify-fake-graphify-"));
  const d = newDocify(tempDir(), { graph: { backend: "ollama", model: "fake", timeoutSeconds: 60 }, graphifyBin: fake.bin });
  process.env.PATH = `${bin}:${originalPath}`;
  try {
    const source = d.addSource({ library: "infra", kind: "git", locator: url });
    await d.prepare(source.id);
    const gen = d.requireSource(source.id).active_generation!;

    const staged = (path: string) => join(fake.seen, stagedName(path, "code"));
    expect(readFileSync(staged("app/run.py"), "utf8")).toBe(run);
    expect(dirname(staged("infra/a.tf"))).toBe(dirname(staged("infra/b.tf")));
    expect(dirname(staged("infra/a.tf"))).not.toBe(dirname(staged("net/c.tf")));
    // A Markdown link to code points at the staged path, folder included.
    expect(readFileSync(join(fake.seen, stagedName("README.md")), "utf8")).toContain(`](${stagedName("app/run.py", "code")})`);

    const labels = d.db.query<{ label: string }, [number]>("SELECT label FROM graph_nodes WHERE generation_id = ? AND node_type IS NOT 'document' ORDER BY label").all(gen).map((r) => r.label);
    expect(labels).toEqual(expect.arrayContaining(["Terraform module: infra", "Terraform module: net", "infra/a.tf", "net/c.tf", "app/run.py"]));
    expect(labels.filter((l) => /\bdo?c?[0-9a-f]{12}\b/.test(l))).toEqual([]);
    const contains = d.db.query<{ n: number }, [number]>("SELECT count(*) AS n FROM graph_edges WHERE generation_id = ? AND relation = 'contains'").get(gen)!.n;
    expect(contains).toBe(3);
  } finally {
    process.env.PATH = originalPath;
    d.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);
