import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { documentNodeId } from "../src/core/docify.ts";
import { graphView } from "../src/core/graph-view.ts";
import { stagedName, type GraphRunResult } from "../src/core/graph.ts";
import { documentLinks, extractHrefs, LinkResolver, rewriteLinksForGraph } from "../src/core/links.ts";
import { normalize } from "../src/core/normalize.ts";
import { fakeGraph, newDocify, tempDir, writeDocs } from "./helpers.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

test("links normalization drops are still read from the raw HTML and MDX", () => {
  const html = `<html><body><nav><a href="/docs/a">A</a></nav><main><p>See <a href="../b/">B</a>.</p></main><footer><a href="/docs/e">E</a></footer></body></html>`;
  // The premise of this module: normalization keeps none of the nav or footer links.
  expect(normalize(html, "html").markdown).not.toContain("/docs/a");
  expect(extractHrefs(html, "html")).toEqual(["/docs/a", "../b/", "/docs/e"]);

  const mdx = '# T\n<Card href="/docs/z" title="Z" />\nSee [B](./b.md) and [ref][r].\n\n```md\n[example](./nope.md)\n```\n\n[r]: ./c.md\n';
  expect(normalize(mdx, "mdx").markdown).not.toContain("/docs/z");
  expect(extractHrefs(mdx, "mdx").sort()).toEqual(["./b.md", "./c.md", "/docs/z"]);
});

test("hrefs resolve to snapshot documents across route spellings and leave the snapshot otherwise", () => {
  const docs = [
    { path: "guide/install", url: "https://x.dev/docs/guide/install" },
    { path: "guide/index.html", url: "https://x.dev/docs/guide/index.html" },
    { path: "api.md", url: null },
    { path: "sub/README.md", url: null },
  ];
  const r = new LinkResolver(docs);
  const page = docs[0]!;
  expect(r.resolve(page, "./")).toBe("guide/index.html");
  // A link to itself resolves; documentLinks drops it.
  expect(r.resolve(page, "/docs/guide/install.md#flags")).toBe("guide/install");
  expect(r.resolve(page, "https://x.dev/docs/guide/?tab=1")).toBe("guide/index.html");
  expect(r.resolve(page, "https://other.dev/docs/guide/")).toBeNull();
  expect(r.resolve(page, "mailto:a@b.c")).toBeNull();
  expect(r.resolve(page, "#top")).toBeNull();
  const local = docs[2]!;
  expect(r.resolve(local, "./sub/")).toBe("sub/README.md");
  expect(r.resolve(local, "sub/README.md")).toBe("sub/README.md");
  expect(r.resolve(local, "../outside.md")).toBeNull();
});

test("a target linked from most pages is navigation, not a link worth an edge", () => {
  const docs = ["a", "b", "c", "d", "e", "f"].map((p) => ({
    path: `${p}.md`,
    url: null,
    kind: "markdown" as const,
    raw: `# ${p}\n[Home](./a.md)${p === "b" ? " [see c](./c.md)" : ""}\n`,
  }));
  const g = documentLinks(docs);
  expect(g.navigation).toEqual(["a.md"]);
  expect(g.links).toEqual([{ from: "b.md", to: "c.md" }]);
});

test("Markdown links to snapshot documents point at staged names for the graph model", () => {
  const r = new LinkResolver([{ path: "a.md", url: null }, { path: "b.md", url: null }]);
  const out = rewriteLinksForGraph({ path: "a.md", url: null }, "See [B](./b.md), [web](https://e.org) and ![img](./b.md).", r, stagedName);
  expect(out).toBe(`See [B](${stagedName("b.md")}), [web](https://e.org) and ![img](./b.md).`);
});

function setup(files: Record<string, string>) {
  const embed = Bun.serve({
    port: 0,
    async fetch(req) {
      const { input } = (await req.json()) as { input: string[] };
      return Response.json({ embeddings: input.map((t) => [t.length, 1, 2, 3]) });
    },
  });
  const d = newDocify(tempDir(), { embeddingProvider: "ollama", embeddingUrl: `http://127.0.0.1:${embed.port}`, embeddingModel: "stub", embeddingDims: 4, embeddingQueryPrefix: "", graph: { backend: "ollama", model: "fake", timeoutSeconds: 60 } });
  cleanup.push(() => {
    d.close();
    embed.stop(true);
  });
  d.addSource({ library: "lib", version: "1", kind: "local", locator: writeDocs(join(tempDir("docify-src-"), "lib"), files) });
  return d;
}

const FILES = {
  "a.mdx": '# Alpha\n\n<Card href="./b.md" title="Beta" />\n\n## Otter knob\n\nThe otterKnob setting.\n',
  "b.md": "# Beta\n\n## Beaver dam\n\nThe beaverDam option.\n",
};

test("prepare stores document nodes, links_to edges and in_document edges, and the graph model sees staged links", async () => {
  const d = setup(FILES);
  let sent: { path: string; markdown: string }[] = [];
  const runner: typeof fakeGraph = (cfg, id, docs) => {
    sent = docs;
    return fakeGraph(cfg, id, docs);
  };
  const r = await d.prepare("lib@1", { graphRunner: runner });
  expect(r.stats).toMatchObject({ graphDocumentNodes: 2, graphLinkEdges: 1 });
  const gen = r.generationId;
  const edges = d.db.query("SELECT src, dst, relation FROM graph_edges WHERE generation_id = ? AND relation IN ('links_to', 'in_document') ORDER BY relation, dst").all(gen);
  expect(edges).toEqual([
    { src: `${stagedName("a.mdx")}:0`, dst: documentNodeId("a.mdx"), relation: "in_document" },
    { src: `${stagedName("b.md")}:0`, dst: documentNodeId("b.md"), relation: "in_document" },
    { src: documentNodeId("a.mdx"), dst: documentNodeId("b.md"), relation: "links_to" },
  ]);
  // The one-line component link is gone from the normalized text, so the model never saw it.
  expect(sent.find((x) => x.path === "a.mdx")!.markdown).not.toContain("b.md");

  const view = graphView(d, "lib@1");
  const alpha = view.nodes.findIndex((n) => n.id === documentNodeId("a.mdx"));
  const beta = view.nodes.findIndex((n) => n.id === documentNodeId("b.md"));
  expect(view.nodes[alpha]).toMatchObject({ type: "document", label: "Alpha", page: "a.mdx" });
  expect(view.edges).toContainEqual({ source: Math.min(alpha, beta), target: Math.max(alpha, beta), relation: "links_to" });
});

test("a graph-only retry rebuilds the link edges from the saved raw snapshot", async () => {
  const d = setup(FILES);
  await d.prepare("lib@1", { graphRunner: async () => Promise.reject(new Error("provider down")) }).catch(() => {});
  const r = await d.prepare("lib@1", { graphOnly: true, graphRunner: fakeGraph });
  expect(r.stats).toMatchObject({ graphLinkEdges: 1 });
});

test("staged links reach the graph model for plain Markdown links", async () => {
  const d = setup({ "a.md": "# Alpha\n\nSee [Beta](./b.md).\n\n## Otter\n\nx\n", "b.md": "# Beta\n\n## Beaver\n\ny\n" });
  let sent: { path: string; markdown: string }[] = [];
  await d.prepare("lib@1", { graphRunner: (cfg, id, docs) => { sent = docs; return fakeGraph(cfg, id, docs) as Promise<GraphRunResult>; } });
  expect(sent.find((x) => x.path === "a.md")!.markdown).toContain(`[Beta](${stagedName("b.md")})`);
});
