import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { read, search, searchMany } from "../src/core/search.ts";
import { hasQmdIndex, writeQmdIndex } from "../src/core/qmd.ts";
import { fakeGraph, newDocify, tempDir, writeDocs } from "./helpers.ts";
import { chain, fakeSite, SITE } from "./helpers/crawl-site.ts";

test("hybrid keeps both text rankings, deduplicates results and leaves embedding behavior unchanged", async () => {
  const home = tempDir();
  const docs = tempDir();
  const docify = newDocify(home, { graph: null });
  try {
    writeDocs(docs, {
      "exact.md": "# Quartz beacon\n\nThe quartz beacon guides ships safely.\n",
      "partial.md": "# Backup\n\nA quartz instrument flashes every minute.\n",
    });
    const source = docify.addSource({ kind: "local", library: "beacon", locator: docs });
    const q = { query: "quartz beacon", mode: "lexical", library: "beacon" } as const;
    const original = await docify.prepare(source.id);
    const builtIn = await search(docify, q);
    docify.saveConfig({ lexicalProvider: "hybrid", qmdCandidateLimit: 1 });
    const fallback = await search(docify, q);
    expect(fallback.hits).toEqual(builtIn.hits);
    expect(fallback.warnings.join(" ")).toContain("qmd index unavailable");

    const updated = await docify.prepare(source.id);
    expect(updated).toMatchObject({ status: "unchanged", generationId: original.generationId });
    expect(hasQmdIndex(join(home, "snapshots", source.id, String(updated.generationId)))).toBe(true);
    const hybrid = await search(docify, q);
    expect(hybrid.hits.map((hit) => [hit.citation.document, hit.via])).toEqual([
      ["exact.md", ["lexical#1", "qmd#1"]],
      ["partial.md", ["lexical#2"]],
    ]);
    expect(hybrid.hits[0]?.score).toBe(builtIn.hits[0]?.score);
    expect(hybrid.timings.embedMs).toBeUndefined();
    expect((await searchMany(docify, { ...q, queries: [q.query] })).hits[0]?.via).toEqual(["lexical#1", "qmd#1"]);

    const combined = { ...q, mode: "combined" } as const;
    const combinedHybrid = await search(docify, combined);
    expect(combinedHybrid.hits[0]?.via).toEqual(["lexical#1", "qmd#1", "vector#1"]);
    expect(combinedHybrid.timings.embedMs).toBeNumber();
    expect((await search(docify, { ...q, mode: "vector" })).hits[0]?.via).toEqual(["vector#1"]);
    docify.saveConfig({ lexicalProvider: "qmd" });
    expect(await docify.prepare(source.id)).toMatchObject({ status: "unchanged", generationId: updated.generationId });
    const qmdOnly = await search(docify, combined);
    expect(qmdOnly.hits[0]?.via).toEqual(["qmd#1", "vector#1"]);
    expect(qmdOnly.hits[0]?.score).toBe(combinedHybrid.hits[0]?.score);
    docify.saveConfig({ lexicalProvider: "builtin" });
    expect((await search(docify, q)).hits[0]?.via).toEqual(["lexical#1"]);
  } finally {
    docify.close();
    for (const dir of [home, docs]) rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("hybrid keeps graph neighbors eligible when lexical weight is zero", async () => {
  const home = tempDir();
  const docs = tempDir();
  const docify = newDocify(home, { graph: { backend: "ollama", model: "fake", timeoutSeconds: 60 } });
  try {
    writeDocs(docs, {
      "exact.md": "# Exact\n\n## Vessel controls\n\nQuartz beacon navigation guides ships safely.\n",
      "partial.md": "# Partial\n\n## Emergency procedure\n\nA quartz beacon flashes every minute.\n",
    });
    const source = docify.addSource({ kind: "local", library: "beacon", locator: docs });
    docify.saveConfig({ lexicalProvider: "qmd" });
    const generation = await docify.prepare(source.id, { graphRunner: async (config, sourceId, documents) => {
      const result = await fakeGraph(config, sourceId, documents);
      const [a, b] = result.graph.nodes;
      result.graph.links.push({ source: a!.id, target: b!.id, relation: "related" });
      result.graphJsonText = JSON.stringify(result.graph);
      return result;
    } });
    docify.db.run("UPDATE generations SET embedding_model = NULL WHERE id = ?", [generation.generationId]);
    docify.saveConfig({ lexicalWeight: 0 });
    const q = { query: "quartz beacon navigation", library: "beacon", graphWeight: 1 } as const;
    const qmdOnly = await search(docify, q);
    expect(qmdOnly.hits.find((hit) => hit.citation.document === "partial.md")?.via).toEqual([expect.stringMatching(/^graph#/)]);

    docify.saveConfig({ lexicalProvider: "hybrid" });
    const hybrid = await search(docify, q);
    expect(hybrid.status).toBe("ok");
    expect(hybrid.hits.find((hit) => hit.citation.document === "partial.md")?.via).toEqual([expect.stringMatching(/^graph#/)]);
    docify.saveConfig({ lexicalWeight: 1 });
    const withText = await search(docify, q);
    expect(withText.hits.find((hit) => hit.citation.document === "partial.md")?.via).toEqual(["lexical#2"]);
  } finally {
    docify.close();
    for (const dir of [home, docs]) rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("hybrid evaluates evidence by rank, not by stored passage order", async () => {
  const home = tempDir();
  const partial = tempDir();
  const exact = tempDir();
  const docify = newDocify(home, { graph: null });
  try {
    writeDocs(partial, Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`partial-${i}.md`, `# Backup\n\nA quartz instrument flashes ${i} times.\n`])));
    writeDocs(exact, { "exact.md": "# Quartz beacon\n\nThe quartz beacon guides ships safely.\n" });
    const a = docify.addSource({ kind: "local", library: "partial", locator: partial });
    const b = docify.addSource({ kind: "local", library: "exact", locator: exact });
    docify.saveConfig({ lexicalProvider: "hybrid" });
    const partialGeneration = await docify.prepare(a.id);
    const exactGeneration = await docify.prepare(b.id);
    docify.db.run("UPDATE generations SET embedding_model = NULL WHERE id IN (?, ?)", [partialGeneration.generationId, exactGeneration.generationId]);
    const q = { query: "quartz beacon", sources: [a.id, b.id] };
    expect((await search(docify, { ...q, mode: "lexical" })).hits[0]?.citation.document).toBe("exact.md");
    const combined = await search(docify, q);
    expect(combined.status).toBe("ok");
    expect(combined.hits[0]?.citation.document).toBe("exact.md");
    expect(combined.hits[0]?.via).toEqual(["lexical#1", "qmd#1"]);
  } finally {
    docify.close();
    for (const dir of [home, partial, exact]) rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("qmd opt-in builds a read-only index, scopes hits, and can roll back without preparing", async () => {
  const home = tempDir();
  const docs = tempDir();
  const otherDocs = tempDir();
  const docify = newDocify(home, { graph: null });
  try {
    writeDocs(docs, {
      "beacon.md": "# Quartz beacon\n\nThe quartz beacon guides ships safely. Install Bun with `bun install --production`.\n",
      "backup.md": "# Backup\n\nA quartz beacon flashes every minute.\n",
    });
    writeDocs(otherDocs, {
      "other.md": "# Other\n\nA quartz from another source.\n",
      ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`extra${i}.md`, `# Miscellaneous\n\nUnrelated guidance ${i}.\n`])),
    });
    const source = docify.addSource({ kind: "local", library: "beacon", locator: docs, version: "1" });
    const other = docify.addSource({ kind: "local", library: "beacon", locator: otherDocs, version: "2" });
    const q = { query: '"quartz beacon"', mode: "lexical", library: "beacon", version: "1" } as const;
    const original = await docify.prepare(source.id);
    expect(await docify.prepare(other.id)).toMatchObject({ status: "activated" });
    expect((await search(docify, q)).hits[0]?.via).toContain("lexical#1");

    docify.saveConfig({ lexicalProvider: "qmd", qmdCandidateLimit: 1 });
    const before = await search(docify, q);
    expect(before.hits[0]?.via).toContain("lexical#1");
    expect(before.warnings.join(" ")).toContain("qmd index unavailable");

    const updated = await docify.prepare(source.id, { onPhase: async (phase) => {
      if (phase !== "qmd") return;
      const during = await search(docify, q);
      expect(during.hits[0]?.via).toContain("lexical#1");
      expect(during.searched).toEqual([{ source: source.id, generation: original.generationId }]);
    } });
    expect(updated).toMatchObject({ status: "unchanged", generationId: original.generationId });
    const dir = join(home, "snapshots", source.id, String(updated.generationId));
    expect(hasQmdIndex(dir)).toBe(true);
    expect((await docify.prepare(source.id)).status).toBe("unchanged");
    const files = readdirSync(dir).sort();
    const index = join(dir, files.find((name) => name.startsWith("qmd-") && name.endsWith(".sqlite"))!);
    const contents = readFileSync(index);

    const active = await search(docify, q);
    expect(active.status).toBe("ok");
    expect(active.hits).toHaveLength(1);
    expect(active.hits[0]?.via).toEqual(["qmd#1"]);
    expect(active.hits[0]?.citation).toMatchObject({ source: source.id, version: "1", generation: updated.generationId, document: expect.stringMatching(/^(beacon|backup)\.md$/) });
    expect(read(docify, active.hits[0]!.id).status).toBe("ok");
    expect((await searchMany(docify, { ...q, queries: [q.query, "unrelatedword"] })).hits[0]?.via).toContain("qmd#1");
    expect(readdirSync(dir).sort()).toEqual(files);
    expect(readFileSync(index)).toEqual(contents);
    expect((await search(docify, { ...q, version: undefined })).warnings.join(" ")).toContain("qmd index unavailable");

    expect((await search(docify, { ...q, query: "bun install --production" })).hits[0]?.via).toContain("qmd#1");
    expect((await search(docify, { ...q, query: "How do I upgrade the quartz beacon?" })).hits[0]?.via).toContain("lexical#1");
    expect(await docify.prepare(other.id)).toMatchObject({ status: "unchanged" });
    const acrossSources = await search(docify, { ...q, version: undefined, query: "quartz" });
    expect(acrossSources.hits[0]?.via).toContain("qmd#1");
    expect(acrossSources.hits[0]?.citation.source).toBe(source.id);

    writeFileSync(index, "corrupt index");
    const fallback = await search(docify, q);
    expect(fallback.hits[0]?.via).toContain("lexical#1");
    expect(fallback.warnings.join(" ")).toContain("qmd index unavailable");
    docify.saveConfig({ lexicalProvider: "builtin" });
    const rolledBack = await search(docify, q);
    expect(rolledBack.hits[0]?.via).toContain("lexical#1");
    expect(rolledBack.warnings.join(" ")).not.toContain("qmd");
    expect(rolledBack.searched).toEqual(active.searched);
  } finally {
    docify.close();
    for (const dir of [home, docs, otherDocs]) rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("failed or cancelled qmd backfill preserves the live generation and its citations", async () => {
  const home = tempDir();
  const docs = tempDir();
  const docify = newDocify(home, { graph: null });
  try {
    writeDocs(docs, { "beacon.md": "# Beacon\n\nThe quartz beacon guides ships safely.\n" });
    const source = docify.addSource({ kind: "local", library: "beacon", locator: docs });
    const original = await docify.prepare(source.id);
    const q = { query: "quartz", mode: "lexical", library: "beacon" } as const;
    const hit = (await search(docify, q)).hits[0]!;
    docify.saveConfig({ lexicalProvider: "qmd" });

    // Block the index rename after a real qmd build, without changing the existing snapshot.
    const failed = await docify.prepare(source.id, { onPhase: (phase, generation) => {
      if (phase === "qmd") mkdirSync(join(home, "snapshots", source.id, String(generation), "qmd-2.9.0.sqlite"), { recursive: true });
    } });
    expect(failed).toMatchObject({ status: "unchanged", generationId: original.generationId });
    expect(read(docify, hit.id).status).toBe("ok");
    expect((await search(docify, q)).warnings.join(" ")).toContain("qmd index unavailable");
    expect(readdirSync(join(home, "snapshots", source.id))).toEqual([String(original.generationId)]);

    const cancel = new AbortController();
    await expect(docify.prepare(source.id, { signal: cancel.signal, onPhase: (phase) => {
      if (phase === "qmd") setTimeout(() => cancel.abort(), 5);
    } })).rejects.toMatchObject({ code: "cancelled" });
    expect((await search(docify, q)).searched).toEqual([{ source: source.id, generation: original.generationId }]);
    expect(readdirSync(join(home, "snapshots", source.id))).toEqual([String(original.generationId)]);
    expect(await docify.prepare(source.id)).toMatchObject({ status: "unchanged", generationId: original.generationId });
    expect((await search(docify, q)).hits[0]?.via).toContain("qmd#1");
  } finally {
    docify.close();
    for (const dir of [home, docs]) rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("backfilling qmd without graph extraction preserves the active graph and citations", async () => {
  const home = tempDir();
  const docs = tempDir();
  const docify = newDocify(home, { graph: { backend: "ollama", model: "fake", timeoutSeconds: 60 } });
  try {
    writeDocs(docs, { "beacon.md": "# Guide\n\n## Quartz beacon\n\nThe quartz beacon guides ships safely.\n" });
    const source = docify.addSource({ kind: "local", library: "beacon", locator: docs });
    const original = await docify.prepare(source.id, { graphRunner: fakeGraph });
    const q = { query: "quartz beacon", library: "beacon" };
    const graph = await search(docify, { ...q, mode: "graph" });
    expect(graph.status).toBe("ok");
    const lexical = await search(docify, { ...q, mode: "lexical" });
    const hit = lexical.hits[0]!;
    docify.saveConfig({ lexicalProvider: "hybrid" });
    const backfill = await docify.prepare(source.id, { graph: false });
    expect((await search(docify, { ...q, mode: "graph" })).hits).toEqual(graph.hits);
    expect(backfill).toMatchObject({ status: "unchanged", generationId: original.generationId });
    expect(read(docify, hit.id).status).toBe("ok");
    expect((await search(docify, { ...q, mode: "lexical" })).hits[0]?.via).toEqual(["lexical#1", "qmd#1"]);
  } finally {
    docify.close();
    for (const dir of [home, docs]) rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test.each(["before the worker starts", "before the worker result is published"] as const)("an interrupted qmd backfill cannot clear the next prepare's crawl (%s)", async (when) => {
  const home = tempDir();
  const docify = newDocify(home, { graph: null });
  const resume = Promise.withResolvers<void>();
  let successor: ReturnType<typeof docify.prepare> | undefined;
  try {
    const source = docify.addSource({ kind: "url", library: "beacon", locator: SITE, crawlProvider: "builtin" });
    const { fetcher } = fakeSite(chain(1));
    const original = await docify.prepare(source.id, { fetcher });
    const activeSnapshot = join(home, "snapshots", source.id, String(original.generationId));
    docify.saveConfig({ lexicalProvider: "hybrid" });
    const held = Promise.withResolvers<void>();
    const takeOver = async () => {
      docify.db.run("UPDATE sources SET lock_at = ? WHERE id = ?", [new Date(0).toISOString(), source.id]);
      successor = docify.prepare(source.id, { fetcher, force: true, restart: true, onPhase: async (nextPhase) => {
        if (nextPhase !== "normalize") return;
        held.resolve();
        await resume.promise;
      } });
      await Promise.race([held.promise, successor]);
    };
    const gatedSpawn = new Proxy(Bun.spawn, { apply(spawn, receiver, args) {
      const child = Reflect.apply(spawn, receiver, args) as ReturnType<typeof Bun.spawn>;
      const exited = child.exited.then(async (status) => {
        await takeOver();
        return status;
      });
      return Object.defineProperty(child, "exited", { value: exited });
    } });
    const worker = when === "before the worker result is published" ? spyOn(Bun, "spawn").mockImplementationOnce(gatedSpawn) : undefined;
    try {
      await expect(docify.prepare(source.id, { fetcher, onPhase: async (phase) => {
        if (phase === "qmd" && when === "before the worker starts") await takeOver();
      } })).rejects.toMatchObject({ code: "interrupted" });
    } finally {
      worker?.mockRestore();
    }
    expect(hasQmdIndex(activeSnapshot)).toBe(false);
    expect(docify.savedCrawl(source.id)).toMatchObject({ held: true });
    expect(docify.getSource(source.id)?.lock_pid).toBe(process.pid);
    resume.resolve();
    expect(await successor).toMatchObject({ status: "activated" });
  } finally {
    resume.resolve();
    await Promise.allSettled(successor ? [successor] : []);
    docify.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);

test("a qmd worker cannot recreate its recovered staging directory", async () => {
  const staging = tempDir();
  try {
    function* passages() {
      rmSync(staging, { recursive: true });
      yield { id: "p_00000000000000000001", heading_path: '["Quartz"]', text: "Quartz beacon" };
    }
    await expect(writeQmdIndex(staging, passages())).rejects.toMatchObject({ code: "ENOENT" });
    expect(existsSync(staging)).toBe(false);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
});
