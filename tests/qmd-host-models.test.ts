import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describeConfig } from "../src/core/config.ts";
import { Docify } from "../src/core/docify.ts";
import { rerankWithTei } from "../src/core/rerank.ts";
import { search, searchMany } from "../src/core/search.ts";
import { newDocify, tempDir, writeDocs } from "./helpers.ts";

const ENV = "DOCIFY_QMD_RERANK_URL";

test("qmd Combined reuses host vectors and reranks only in-scope candidates through TEI", async () => {
  const embeddings: { model: string; input: string[] }[] = [];
  const reranks: { query: string; texts: string[]; raw_scores: boolean; truncate: boolean }[] = [];
  let behavior: "rank" | "failure" | "duplicate" | "redirect" | "oversize" = "rank";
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
          if (behavior === "oversize") return Response.json(body.texts.map((_, index) => ({ index, score: index, padding: " ".repeat(17_000) })));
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
  const config = {
    graph: null, lexicalProvider: "hybrid", embeddingProvider: "ollama", embeddingModel: "bge-m3",
    embeddingUrl: host.url.origin, embeddingDims: 2, embeddingQueryPrefix: "",
  } as const;
  const baselineStore = newDocify(home, config);
  let docify = baselineStore;
  try {
    writeDocs(docs, {
      "exact.md": "# Quartz beacon\n\nQuartz beacon guides ships safely. Check the light before heading home. Write down the time in the log.\n",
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

    docify = new Docify(baselineStore.config, "query", `${host.url.origin}/tei/`);
    const withHost = await search(docify, input);
    expect(withHost.hits[0]?.citation.document).toBe("alternate.md");
    expect(describeConfig(docify.config, {}, docify.qmdRerankUrl).environment.find((item) => item.name === ENV)).toMatchObject({ set: true, value: null });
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
    expect(batch.hits.find((hit) => hit.via.includes("tei#1"))?.citation.document).toBe("alternate.md");
    expect(reranks.at(-1)?.texts.join("\n")).not.toContain("Beacon.scan");
    expect(reranks).toHaveLength(3);

    const unicode = await search(docify, { ...input, query: "配置" });
    expect(unicode.status).toBe("ok");
    expect(unicode.hits.length).toBeGreaterThan(1);
    expect(reranks).toHaveLength(3);
    baselineStore.config.lexicalProvider = "builtin";
    const builtinOnly = baselineStore.addSource({ kind: "local", library: "builtin-only", locator: outside });
    await baselineStore.prepare(builtinOnly.id);
    baselineStore.config.lexicalProvider = "hybrid";
    const unprepared = await search(docify, { ...input, sources: [source.id, builtinOnly.id] });
    expect(unprepared.status).toBe("ok");
    expect(unprepared.warnings.join(" ")).toContain("qmd index unavailable");
    expect(reranks).toHaveLength(3);

    for (const mode of ["lexical", "vector", "graph"] as const) await search(docify, { ...input, mode });
    expect((await search(docify, { ...input, query: "Missing.symbol quartz beacon" })).status).toBe("no_match");
    expect(reranks).toHaveLength(3);
    for (const bad of ["failure", "duplicate", "redirect", "oversize"] as const) {
      behavior = bad;
      const fallback = await search(docify, input);
      expect(fallback.hits).toEqual(baseline.hits);
      expect(fallback.warnings).toContain("Host reranker unavailable; using the original search ranking.");
      expect(fallback.text).not.toContain("PRIVATE-BODY");
    }
    expect(redirected).toBe(0);
    expect(reranks).toHaveLength(7);

    // At a tight budget the failure warning cannot crowd out retrieved excerpts.
    behavior = "failure";
    const tightInput = { ...input, maxTokens: 200 };
    // The response nonce also costs tokens; compare the two runs with the same nonce.
    const random = spyOn(crypto, "getRandomValues").mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
      if (array instanceof Uint32Array) array[0] = 0x12345678;
      return array;
    });
    try {
      const tightBaseline = await search(baselineStore, tightInput);
      const tight = await search(docify, tightInput);
      expect(tightBaseline.hits).toHaveLength(2);
      expect(tight.status).toBe(tightBaseline.status);
      expect(tight.hits).toEqual(tightBaseline.hits);
      expect(tight.warnings).toContain("Host reranker unavailable; using the original search ranking.");
      expect(tight.tokens).toBeLessThanOrEqual(tightInput.maxTokens);
      expect(tight.text).not.toContain("Host reranker unavailable");
      expect(tight.text).toContain("TEI fallback");
    } finally {
      random.mockRestore();
    }
    expect(reranks.at(-1)?.texts).toHaveLength(2);
    expect(reranks).toHaveLength(8);
    docify.config.lexicalProvider = "builtin";
    await search(docify, input);
    expect(reranks).toHaveLength(8);
    docify.config.lexicalProvider = "hybrid";
    behavior = "rank";

    writeDocs(docs, Object.fromEntries([1, 2, 3].map((n) => [`more-${n}.md`, `# API reference ${n}\n\n\`Beacon.scan\` reads the quartz beacon with option ${n}.\n`])));
    await baselineStore.prepare(source.id);
    const deepSymbols = await search(docify, { ...input, query: "Beacon.scan quartz beacon" });
    expect(deepSymbols.hits.filter((hit) => hit.excerpt.includes("Beacon.scan"))).toHaveLength(4);
    expect(deepSymbols.hits.filter((hit) => hit.via.includes("symbol"))).toHaveLength(3);
    expect(reranks.at(-1)?.texts).toHaveLength(2);
    expect(reranks.at(-1)?.texts.join("\n")).not.toContain("Beacon.scan");

    const batchDocs = writeDocs(join(outside, "batch"), { "shared.md": "# Quartz beacon\n\nA quartz beacon flashes every minute.", "unique.md": "# Beacon\n\nA beacon is useful on a ship." });
    const batchSource = baselineStore.addSource({ kind: "local", library: "batch", locator: batchDocs });
    await baselineStore.prepare(batchSource.id);
    docify.config.embeddingModel = "different-space";
    docify.config.lexicalProvider = "qmd";
    const shared = await searchMany(docify, { sources: [batchSource.id], queries: ["quartz beacon", "beacon"] });
    expect(shared.queries.map((q) => q.hits.length)).toEqual([1, 2]);
    expect(reranks.at(-1)?.query).toBe("beacon");
    expect(reranks.at(-1)?.texts).toHaveLength(2);

    baselineStore.saveConfig(config);
    await Bun.write(join(outside, ".env"), `${ENV}=${host.url.origin}/tei/\n`);
    const cli = new URL("../src/cli.ts", import.meta.url).pathname;
    const count = reranks.length;
    const args = [process.execPath, cli, "search", input.query, "--source", source.id, "--json"];
    for (const explicit of [false, true]) {
      const child = Bun.spawn([...args, ...(explicit ? ["--qmd-rerank-url", `${host.url.origin}/tei/`] : [])], {
        cwd: outside, env: { ...process.env, DOCIFY_HOME: home, [ENV]: undefined }, stdout: "pipe", stderr: "pipe",
      });
      const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect(status, stderr).toBe(0);
      expect(JSON.parse(stdout).hits.some((hit: { via: string[] }) => hit.via.includes("tei#1"))).toBe(explicit);
      expect(reranks.length).toBe(count + Number(explicit));
    }
  } finally {
    await host.stop(true);
    if (docify !== baselineStore) docify.close();
    baselineStore.close();
    for (const dir of [home, docs, outside]) rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("TEI payload stays valid Unicode at the request size boundary", async () => {
  const host = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const { query, texts } = await req.json() as { query: string; texts: string[] };
      if (!query.isWellFormed() || texts.some((text) => !text.isWellFormed())) return new Response("invalid Unicode", { status: 400 });
      return Response.json([{ index: 0, score: 0.1 }, { index: 1, score: 0.9 }]);
    },
  });
  try {
    expect(await rerankWithTei(host.url.origin, "x".repeat(3999) + "😀", ["hello\ud800", "world"], 1000)).toEqual([1, 0]);
  } finally {
    await host.stop(true);
  }
});
