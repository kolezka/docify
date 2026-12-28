import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { loadConfig } from "../src/core/config.ts";
import { embedTexts } from "../src/core/embed.ts";
import { flushTraces } from "../src/core/opik.ts";
import { summarizeSource } from "../src/core/summary.ts";
import { newDocify, tempDir } from "./helpers.ts";

const PROVIDER_URL = "DOCIFY_TEST_OPIK_PROVIDER_URL";
const PROVIDER_KEY = "DOCIFY_TEST_OPIK_PROVIDER_KEY";
const KEY = "sk-test-opik-0123456789";

let exports: { path: string; body: any; raw: string }[] = [];
let opikStatus = 200;
let providerStatus = 200;
const opik = Bun.serve({ port: 0, async fetch(req) {
  const raw = await req.text();
  exports.push({ path: new URL(req.url).pathname, raw, body: JSON.parse(raw) });
  return new Response("{}", { status: opikStatus });
} });
const provider = Bun.serve({ port: 0, async fetch(req) {
  const body = await req.json() as any;
  if (providerStatus !== 200) return new Response("boom", { status: providerStatus });
  if (new URL(req.url).pathname === "/api/embed") {
    return Response.json({ embeddings: body.input.map(() => [1, 2, 3, 4]), prompt_eval_count: 9 });
  }
  if (new URL(req.url).pathname.endsWith("/embeddings")) {
    return Response.json({ data: body.input.map((_: string, index: number) => ({ index, embedding: [1, 2, 3, 4] })), usage: { prompt_tokens: 7, total_tokens: 7 } });
  }
  return Response.json({ choices: [{ message: { content: "Covers widgets." }, finish_reason: "stop" }], usage: { prompt_tokens: 40, completion_tokens: 5 } });
} });
const home = tempDir();
const homes = [home];

beforeEach(() => {
  exports = []; opikStatus = 200; providerStatus = 200;
  process.env[PROVIDER_URL] = provider.url.origin;
  process.env[PROVIDER_KEY] = KEY;
  process.env.DOCIFY_OPIK_URL = `${opik.url.origin}/`;
});
afterEach(() => { for (const name of [PROVIDER_URL, PROVIDER_KEY, "DOCIFY_OPIK_URL", "DOCIFY_OPIK_PROJECT"]) delete process.env[name]; });
afterAll(() => { opik.stop(true); provider.stop(true); homes.forEach((h) => rmSync(h, { recursive: true, force: true })); });

const embedConfig = () => ({
  ...loadConfig(home), embeddingProvider: "openai" as const, embeddingBaseUrlEnv: PROVIDER_URL, embeddingApiKeyEnv: PROVIDER_KEY,
  embeddingModel: "fake-embed", embeddingDims: 4, embeddingQueryPrefix: "",
});
const ollamaConfig = () => ({ ...embedConfig(), embeddingProvider: "ollama" as const, embeddingUrl: provider.url.origin });
const spanOf = (i = 0) => exports[i]!.body.resourceSpans[0].scopeSpans[0].spans[0];
const attrs = (list: any[]) => Object.fromEntries(list.map((a) => [a.key, a.value.stringValue ?? Number(a.value.intValue)]));

test("an embedding request sends its sizes and tokens, never the text or the key", async () => {
  await embedTexts(embedConfig(), ["private question"]);
  await flushTraces();
  expect(exports.map((e) => e.path)).toEqual(["/api/v1/private/otel/v1/traces"]);
  expect(attrs(exports[0]!.body.resourceSpans[0].resource.attributes)["opik.project_name"]).toBe("docify");
  const a = attrs(spanOf().attributes);
  expect(a).toMatchObject({ "gen_ai.request.model": "fake-embed", "gen_ai.usage.input_tokens": 7, "gen_ai.prompt": '{"texts":1,"characters":16}' });
  expect(BigInt(spanOf().endTimeUnixNano) >= BigInt(spanOf().startTimeUnixNano)).toBe(true);
  expect(exports[0]!.raw).not.toContain("private question");
  expect(exports[0]!.raw).not.toContain(KEY);
});

test("an ollama embedding request sends its sizes and tokens, never the text", async () => {
  await embedTexts(ollamaConfig(), ["private question"]);
  await flushTraces();
  expect(exports).toHaveLength(1);
  expect(attrs(spanOf().attributes)).toMatchObject({ "gen_ai.request.model": "fake-embed", "gen_ai.usage.input_tokens": 9, "gen_ai.prompt": '{"texts":1,"characters":16}' });
  expect(exports[0]!.raw).not.toContain("private question");
});

test("a failed ollama call is traced without the server's reply", async () => {
  providerStatus = 500;
  await expect(embedTexts(ollamaConfig(), ["x"])).rejects.toThrow("HTTP 500: boom");
  await flushTraces();
  expect(spanOf().status).toEqual({ code: 2, message: "HTTP 500" });
  expect(exports[0]!.raw).not.toContain("boom");
});

test("a summary sends its prompt, answer and tokens", async () => {
  process.env.DOCIFY_OPIK_PROJECT = "docify-staging";
  const summaryHome = tempDir();
  homes.push(summaryHome);
  const d = newDocify(summaryHome, { graph: { backend: "openai", model: "summary-test", baseUrlEnv: PROVIDER_URL, baseUrlSuffix: "/v1", apiKeyEnv: PROVIDER_KEY } });
  try {
    const source = d.addSource({ library: "widgets", kind: "url", locator: "https://example.test/widgets" });
    d.db.run("INSERT INTO generations(id, source_id, status, started_at, schema_version) VALUES (1, ?, 'active', 'now', 1)", [source.id]);
    d.db.run("UPDATE sources SET active_generation = 1 WHERE id = ?", [source.id]);
    d.db.run("INSERT INTO documents(generation_id, path, title, kind, raw_file, raw_sha256, normalized_file, normalized_sha256, lines_match_raw) VALUES (1, 'a.md', 'Widget guide', 'markdown', '', '', '', '', 1)");
    await summarizeSource(d, source.id);
    await flushTraces();
  } finally { d.close(); }
  expect(attrs(exports[0]!.body.resourceSpans[0].resource.attributes)["opik.project_name"]).toBe("docify-staging");
  const a = attrs(spanOf().attributes);
  expect(a["gen_ai.prompt"]).toContain("Widget guide");
  expect(a).toMatchObject({ "gen_ai.completion": "Covers widgets.", "gen_ai.usage.input_tokens": 40, "gen_ai.usage.output_tokens": 5 });
  expect(exports[0]!.raw).not.toContain(KEY);
});

test("a failed provider call is traced as an error and still throws", async () => {
  providerStatus = 500;
  await expect(embedTexts(embedConfig(), ["x"])).rejects.toThrow("HTTP 500");
  await flushTraces();
  expect(spanOf().status).toEqual({ code: 2, message: "HTTP 500" });
});

test("an Opik failure never fails the call", async () => {
  opikStatus = 500;
  expect(await embedTexts(embedConfig(), ["x"])).toHaveLength(1);
  await flushTraces();
  process.env.DOCIFY_OPIK_URL = "http://127.0.0.1:9";
  expect(await embedTexts(embedConfig(), ["x"])).toHaveLength(1);
  await flushTraces();
});

test("nothing is sent without DOCIFY_OPIK_URL, or with it empty", async () => {
  delete process.env.DOCIFY_OPIK_URL;
  await embedTexts(embedConfig(), ["x"]);
  process.env.DOCIFY_OPIK_URL = "";
  await embedTexts(embedConfig(), ["x"]);
  await flushTraces();
  expect(exports).toEqual([]);
});
