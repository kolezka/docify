import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { describeConfig } from "../src/core/config.ts";
import { search, searchMany } from "../src/core/search.ts";
import { newDocify, tempDir, writeDocs } from "./helpers.ts";

const ENV = "DOCIFY_QMD_RERANK_URL";

test("qmd Combined reuses host vectors and reranks only in-scope candidates through TEI", async () => {
  const previous = process.env[ENV];
  delete process.env[ENV];
  const embeddings: { model: string; input: string[] }[] = [];
  const reranks: { query: string; texts: string[]; raw_scores: boolean; truncate: boolean }[] = [];
  let behavior: "rank" | "failure" | "duplicate" | "redirect" = "rank";
  let redirected = 0;
  const host = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      switch (new URL(req.url).pathname) {
        case "/api/embed": {
          const body = await req.json() as typeof embeddings[number];
          embeddings.push(body);
          return Response.json({ embeddings: body.input.map((text) => text.includes("flashes") ? [0.8, 0.6] : [1, 0]) });
        }
        case "/tei/rerank": {
          const body = await req.json() as typeof reranks[number];
          reranks.push(body);
          if (behavior === "failure") return new Response("PRIVATE-BODY", { status: 503 });
          if (behavior === "redirect") return new Response(null, { status: 307, headers: { Location: "/unexpected-target" } });
          return Response.json(body.texts.map((text, index) => ({ index: behavior === "duplicate" ? 0 : index, score: text.includes("flashes") ? 1 : 0 })).reverse());
        }
        case "/unexpected-target":
          redirected++;
          return new Response(null, { status: 500 });
        default:
          return new Response(null, { status: 404 });
      }
    },
  });
  const home = tempDir();
  const docs = tempDir();
  const outside = tempDir();
  const docify = newDocify(home, {
    graph: null, lexicalProvider: "hybrid", embeddingProvider: "ollama", embeddingModel: "bge-m3",
    embeddingUrl: host.url.origin, embeddingDims: 2, embeddingQueryPrefix: "",
  });
  try {
    writeDocs(docs, {
      "exact.md": "# Quartz beacon\n\nQuartz beacon guides ships safely.\n",
      "alternate.md": "# Backup\n\nThe quartz beacon flashes every minute.\n",
      "symbol.md": "# Exact API\n\n`Beacon.scan` reads the quartz beacon.\n",
    });
    writeDocs(outside, { "private.md": "# Quartz beacon\n\nOUTSIDE-SCOPE quartz beacon.\n" });
    const source = docify.addSource({ kind: "local", library: "beacon", locator: docs });
    const excluded = docify.addSource({ kind: "local", library: "outside", locator: outside });
    const gen = await docify.prepare(source.id);
    await docify.prepare(excluded.id);
    expect(embeddings.flatMap(({ input }) => input)).toHaveLength(4);
    const input = { query: "quartz beacon", sources: [source.id], mode: "combined" as const };
    const baseline = await search(docify, input);
    expect(baseline.hits[0]?.citation.document).toBe("exact.md");
    expect(baseline.hits[0]?.via).toEqual(expect.arrayContaining(["qmd#1", "vector#1"]));
    expect(reranks).toHaveLength(0);
    expect(await docify.prepare(source.id)).toMatchObject({ status: "unchanged", generationId: gen.generationId });
    expect(embeddings.flatMap(({ input }) => input)).toHaveLength(5);

    process.env[ENV] = `${host.url.origin}/tei/`;
    const withHost = await search(docify, input);
    expect(withHost.hits[0]?.citation.document).toBe("alternate.md");
    expect(describeConfig(docify.config).environment.find((item) => item.name === ENV)).toMatchObject({ set: true, value: null });
    expect(withHost.hits[0]?.via).toEqual(expect.arrayContaining([expect.stringMatching(/^qmd#/), expect.stringMatching(/^vector#/), "tei#1"]));
    expect(withHost.hits[0]?.score).toBe(baseline.hits.find((hit) => hit.id === withHost.hits[0]?.id)?.score);
    expect(embeddings.at(-1)).toEqual({ model: "bge-m3", input: [input.query] });
    expect(embeddings.flatMap(({ input }) => input)).toHaveLength(6);
    expect(reranks).toHaveLength(1);
    expect(reranks[0]).toMatchObject({ query: input.query, raw_scores: false, truncate: true });
    expect(reranks[0]?.texts).toHaveLength(3);
    expect(reranks[0]?.texts.join("\n")).not.toContain("OUTSIDE-SCOPE");
    expect(withHost.searched).toEqual([{ source: source.id, generation: gen.generationId }]);
    expect(withHost.hits.map((hit) => hit.id).sort()).toEqual(baseline.hits.map((hit) => hit.id).sort());

    const symbol = await search(docify, { ...input, query: "Beacon.scan quartz beacon" });
    expect(symbol.hits[0]?.citation.document).toBe("symbol.md");
    expect(symbol.hits[0]?.via).toContain("symbol");
    expect(reranks.at(-1)?.texts.join("\n")).not.toContain("Beacon.scan");
    const batch = await searchMany(docify, { ...input, queries: [input.query, "Beacon.scan quartz beacon"] });
    expect(batch.hits[0]?.citation.document).toBe("alternate.md");
    expect(reranks).toHaveLength(4);

    for (const mode of ["lexical", "vector", "graph"] as const) await search(docify, { ...input, mode });
    expect((await search(docify, { ...input, query: "Missing.symbol quartz beacon" })).status).toBe("no_match");
    expect(reranks).toHaveLength(4);
    for (const bad of ["failure", "duplicate", "redirect"] as const) {
      behavior = bad;
      const fallback = await search(docify, input);
      expect(fallback.hits).toEqual(baseline.hits);
      expect(fallback.warnings).toContain("Host reranker unavailable; using the original search ranking.");
      expect(fallback.text).not.toContain("PRIVATE-BODY");
    }
    expect(redirected).toBe(0);
    docify.config.lexicalProvider = "builtin";
    await search(docify, input);
    expect(reranks).toHaveLength(7);
  } finally {
    if (previous === undefined) delete process.env[ENV];
    else process.env[ENV] = previous;
    await host.stop(true);
    docify.close();
    for (const dir of [home, docs, outside]) rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
