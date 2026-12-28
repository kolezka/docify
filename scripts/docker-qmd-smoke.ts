// Run from the checkout: docker run --rm -i --network none --entrypoint bun IMAGE run - < scripts/docker-qmd-smoke.ts
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const { Docify } = await import(resolve("src/core/docify.ts")) as typeof import("../src/core/docify.ts");
const { search } = await import(resolve("src/core/search.ts")) as typeof import("../src/core/search.ts");
const home = mkdtempSync(resolve(tmpdir(), "docify-qmd-store-"));
const docs = mkdtempSync(resolve(tmpdir(), "docify-qmd-source-"));
const docify = new Docify({ home, graph: null });
try {
  assert.equal(docify.config.lexicalProvider, "builtin");
  writeFileSync(resolve(docs, "beacon.md"), "# Quartz beacon\n\nThe quartz beacon guides ships safely.\n");
  const source = docify.addSource({ kind: "local", library: "beacon", locator: docs });
  const original = await docify.prepare(source.id);
  docify.saveConfig({ lexicalProvider: "hybrid" });
  const backfill = await docify.prepare(source.id);
  assert.equal(backfill.generationId, original.generationId);
  const result = await search(docify, { query: "quartz beacon", mode: "lexical", sources: [source.id] });
  assert.equal(result.hits[0]?.citation.document, "beacon.md");
  assert.deepEqual(result.hits[0]?.via, ["lexical#1", "qmd#1"], result.warnings.join(" "));
  assert.deepEqual(result.warnings, []);
  console.log("Built-in remains the default; Prepare and hybrid search use qmd in the production image.");
} finally {
  docify.close();
  for (const dir of [home, docs]) rmSync(dir, { recursive: true, force: true });
}
