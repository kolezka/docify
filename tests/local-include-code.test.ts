// Local folder sources with includeCode collect code and config files by the repository rules.
import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { collectLocal, DEFAULT_LIMITS } from "../src/core/collect.ts";
import { DocifyError } from "../src/core/docify.ts";
import { repositoryKind } from "../src/core/normalize.ts";
import { startServer } from "../src/web/server.ts";
import { newDocify, tempDir, writeDocs } from "./helpers.ts";

const dirs: string[] = [];
const temp = (prefix?: string) => {
  const dir = tempDir(prefix);
  dirs.push(dir);
  return dir;
};

// A fake Ollama endpoint, so prepare needs no local model.
const embed = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const { input } = (await req.json()) as { input: string[] };
    return Response.json({ embeddings: input.map(() => [1, 2, 3, 4]) });
  },
});
const config = { embeddingProvider: "ollama" as const, embeddingUrl: `http://127.0.0.1:${embed.port}`, embeddingModel: "test", embeddingDims: 4, embeddingQueryPrefix: "" };

afterAll(() => {
  embed.stop(true);
  dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

const project = () =>
  writeDocs(join(temp("docify-src-"), "app"), {
    "README.md": "# App\n\nRead me.\n",
    "deploy.yaml": "replicas: 3\n",
    "main.ts": "export const answer = 42;\n",
    "package-lock.json": "{}\n",
    "bun.lock": "{}\n",
    "image.png": "not text",
  });

test("collectLocal adds code and config files only when includeCode is on, and still skips lock files", () => {
  const dir = project();
  expect(collectLocal(dir, DEFAULT_LIMITS, () => {}).map((d) => d.path)).toEqual(["README.md"]);
  const docs = collectLocal(dir, DEFAULT_LIMITS, () => {}, [], true);
  expect(docs.map((d) => [d.path, d.kind])).toEqual([
    ["README.md", "markdown"],
    ["deploy.yaml", "code"],
    ["main.ts", "code"],
  ]);
});

test("repositoryKind classifies the extra Graphify languages as code", () => {
  expect(repositoryKind("contracts/x.sol")).toBe("code");
  // Short extensions with several meanings (Coq, OpenCL, Forth) are left out.
  for (const p of ["proofs/x.v", "kernels/x.cl", "words/x.f"]) expect(repositoryKind(p)).toBeNull();
  expect(repositoryKind("stats/y.r")).toBe("code");
  expect(repositoryKind("src/z.f90")).toBe("code");
  expect(repositoryKind("notes.txt")).toBeNull();
});

test("addSource accepts includeCode only for local sources and stores it only when true", () => {
  const d = newDocify(temp());
  try {
    const caught = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return e as DocifyError;
      }
      throw new Error("expected an error");
    };
    const url = caught(() => d.addSource({ library: "web", kind: "url", locator: "https://example.com/", includeCode: true }));
    expect(url).toBeInstanceOf(DocifyError);
    expect(url.code).toBe("invalid_input");
    expect(url.field).toBe("includeCode");
    expect(caught(() => d.addSource({ library: "repo", kind: "git", locator: "https://github.com/a/b", includeCode: true })).code).toBe("invalid_input");
    expect(caught(() => d.addSource({ library: "x", kind: "local", locator: project(), includeCode: "yes" as never })).code).toBe("invalid_input");

    expect(JSON.parse(d.addSource({ library: "off", kind: "local", locator: project(), includeCode: false }).options).includeCode).toBeUndefined();
    expect(JSON.parse(d.addSource({ library: "on", kind: "local", locator: project(), includeCode: true }).options).includeCode).toBe(true);
    expect(JSON.parse(d.updateSourceIgnore("on@unknown", { includeCode: false }).options).includeCode).toBeUndefined();
    d.addSource({ library: "web", kind: "url", locator: "https://example.com/" });
    expect(caught(() => d.updateSourceIgnore("web@unknown", { includeCode: true })).code).toBe("invalid_input");
  } finally {
    d.close();
  }
});

test("turning includeCode on changes the snapshot, so the next prepare is not unchanged", async () => {
  const d = newDocify(temp(), config);
  try {
    const paths = () =>
      d.db.query<{ path: string }, [number]>("SELECT path FROM documents WHERE generation_id = ? ORDER BY path").all(d.getSource("app@unknown")!.active_generation!).map((row) => row.path);
    d.addSource({ library: "app", kind: "local", locator: project() });
    await d.prepare("app@unknown", { graph: false });
    expect(paths()).toEqual(["README.md"]);
    expect((await d.prepare("app@unknown", { graph: false })).status).toBe("unchanged");
    d.updateSourceIgnore("app@unknown", { includeCode: true });
    expect((await d.prepare("app@unknown", { graph: false })).status).toBe("activated");
    expect(paths()).toEqual(["README.md", "deploy.yaml", "main.ts"]);
  } finally {
    d.close();
  }
});

test("the add and ignore commands set and clear includeCode", () => {
  const home = temp();
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const run = (...args: string[]) => {
    const p = Bun.spawnSync(["bun", cli, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, DOCIFY_HOME: home } });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  };
  expect(run("add", "app", project(), "--include-code").code).toBe(0);
  expect(run("ignore", "app@unknown").out).toContain("code and config files: included");
  expect(run("sources").out).toContain("code and config files: included");
  expect(run("ignore", "app@unknown", "--no-include-code").out).not.toContain("code and config files");
  expect(run("add", "web", "https://example.com/", "--include-code").err).toContain("includeCode applies only to local folder sources");
});

test("includeCode round trips through the create and patch APIs", async () => {
  const saved = process.env.DOCIFY_SOURCE_ROOTS;
  const roots = temp("docify-roots-");
  process.env.DOCIFY_SOURCE_ROOTS = roots;
  const d = newDocify(temp());
  const server = await startServer(0, { docify: d, quiet: true, project: temp("docify-project-"), token: "a".repeat(32) });
  try {
    const call = async (path: string, method = "GET", body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
        method,
        headers: { "x-docify-token": server.token!, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };
    const dir = writeDocs(join(roots, "app"), { "a.md": "# A\n", "main.ts": "export {};\n" });
    const read = async (id: string) => (await call("/api/sources")).data.find((s: { id: string }) => s.id === id);
    const added = await call("/api/sources", "POST", { library: "app", kind: "local", locator: dir, includeCode: true });
    expect(added.status).toBe(201);
    expect(await read("app@unknown")).toMatchObject({ includeCode: true });
    expect((await call("/api/sources/app@unknown", "PATCH", { includeCode: false })).status).toBe(200);
    expect(await read("app@unknown")).toMatchObject({ includeCode: false });
    expect((await call("/api/sources/app@unknown", "PATCH", { includeCode: true })).status).toBe(200);
    expect(await read("app@unknown")).toMatchObject({ includeCode: true });
    const url = await call("/api/sources", "POST", { library: "web", kind: "url", locator: "https://example.com/", includeCode: true });
    expect(url.status).toBe(400);
    expect(url.data.field).toBe("includeCode");
  } finally {
    server.stop(true);
    d.close();
    if (saved === undefined) delete process.env.DOCIFY_SOURCE_ROOTS;
    else process.env.DOCIFY_SOURCE_ROOTS = saved;
  }
});
