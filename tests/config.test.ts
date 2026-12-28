import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BYTES_PER_MB, ConfigError, DEFAULT_GRAPH, MAX_TOTAL_MB, describeConfig, docifyHome, loadConfig, saveConfig, validateConfigPatch } from "../src/core/config.ts";
import { tempDir } from "./helpers.ts";

test("the store defaults to ~/.config/docify, and a store left in ~/.cache/docify is used until it is moved", () => {
  const user = tempDir("docify-user-");
  const current = join(user, ".config", "docify");
  const legacy = join(user, ".cache", "docify");
  expect(docifyHome({}, user)).toBe(current);
  mkdirSync(legacy, { recursive: true });
  expect(docifyHome({}, user)).toBe(legacy);
  mkdirSync(current, { recursive: true });
  expect(docifyHome({}, user)).toBe(current);
  expect(docifyHome({ DOCIFY_HOME: "/srv/docify" }, user)).toBe("/srv/docify");
});

const fileOf = (home: string) => JSON.parse(readFileSync(join(home, "config.json"), "utf8"));

function rejects(fn: () => unknown, field: string, pattern: RegExp) {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ConfigError);
  expect((caught as ConfigError).field).toBe(field);
  expect((caught as ConfigError).message).toMatch(pattern);
}

test("qmd settings default to built-in search and are validated in the API and config file", () => {
  const home = tempDir();
  expect(loadConfig(home)).toMatchObject({ lexicalProvider: "builtin", qmdCandidateLimit: 30 });
  expect(saveConfig(home, { lexicalProvider: "qmd", qmdCandidateLimit: 7 })).toMatchObject({ lexicalProvider: "qmd", qmdCandidateLimit: 7 });
  expect(loadConfig(home)).toMatchObject({ lexicalProvider: "qmd", qmdCandidateLimit: 7 });
  expect(saveConfig(home, { lexicalProvider: "hybrid" })).toMatchObject({ lexicalProvider: "hybrid", qmdCandidateLimit: 7 });
  expect(loadConfig(home)).toMatchObject({ lexicalProvider: "hybrid", qmdCandidateLimit: 7 });
  rejects(() => validateConfigPatch({ lexicalProvider: "remote" }), "lexicalProvider", /builtin, qmd or hybrid/);
  rejects(() => validateConfigPatch({ qmdCandidateLimit: 31 }), "qmdCandidateLimit", /between 1 and 30/);
  writeFileSync(join(home, "config.json"), '{"qmdCandidateLimit": 1.5}');
  rejects(() => loadConfig(home), "qmdCandidateLimit", /whole number/);
});

test("paths that run or load code cannot be changed through the settings API", () => {
  rejects(() => validateConfigPatch({ graphifyBin: "/tmp/evil" }), "graphifyBin", /cannot be changed from the web UI.*DOCIFY_GRAPHIFY_BIN/);
  rejects(() => validateConfigPatch({ modelsDir: "/tmp/models" }), "modelsDir", /DOCIFY_MODELS_DIR/);
  rejects(() => validateConfigPatch({ home: "/tmp/other" }), "home", /DOCIFY_HOME/);
  rejects(() => validateConfigPatch({ graph: { backend: "openai", model: "m", bin: "/x" } }), "graph.bin", /unknown graph setting/);
  rejects(() => validateConfigPatch({ lexicalWeigth: 0.5 }), "lexicalWeigth", /unknown setting/);
});

test("wrong types and out-of-range values are errors, never coerced or dropped", () => {
  rejects(() => validateConfigPatch({ lexicalWeight: "0.5" }), "lexicalWeight", /must be a number/);
  rejects(() => validateConfigPatch({ strongVectorSim: 1.2 }), "strongVectorSim", /between 0 and 1/);
  rejects(() => validateConfigPatch({ embeddingDims: 10.5 }), "embeddingDims", /whole number/);
  rejects(() => validateConfigPatch({ keepGenerations: 0 }), "keepGenerations", /between 1 and 100/);
  rejects(() => validateConfigPatch({ embeddingProvider: "cohere" }), "embeddingProvider", /transformers, ollama or openai/);
  rejects(() => validateConfigPatch({ embeddingApiKeyEnv: "sk-live-123 456" }), "embeddingApiKeyEnv", /environment variable name/);
  rejects(() => validateConfigPatch({ embeddingModel: "--help" }), "embeddingModel", /model name/);
  rejects(() => validateConfigPatch({ embeddingModel: "org/../../etc" }), "embeddingModel", /\.\./);
  rejects(() => validateConfigPatch({ embeddingUrl: "file:///etc/passwd" }), "embeddingUrl", /http or https/);
  rejects(() => validateConfigPatch({ graph: { maxConcurrency: 0 } }), "graph.maxConcurrency", /between 1 and 64/);
  rejects(() => validateConfigPatch({ graph: { mode: "fast" } }), "graph.mode", /standard or deep/);
  rejects(() => validateConfigPatch({ graph: { tokenBudget: 0 } }), "graph.tokenBudget", /between/);
  rejects(() => validateConfigPatch({ graph: { apiTimeoutSeconds: -1 } }), "graph.apiTimeoutSeconds", /between/);
  rejects(() => validateConfigPatch({ graph: { maxWorkers: 1.5 } }), "graph.maxWorkers", /whole number/);
  rejects(() => validateConfigPatch({ graph: { maxOutputTokens: 0 } }), "graph.maxOutputTokens", /between/);
  rejects(() => validateConfigPatch({ graph: { temperature: 2.5 } }), "graph.temperature", /between 0 and 2/);
  rejects(() => validateConfigPatch({ graph: { temperature: "none" } }), "graph.temperature", /must be a number/);
  rejects(() => validateConfigPatch({ graph: { maxRetries: -1 } }), "graph.maxRetries", /between 0 and 100/);
  rejects(() => validateConfigPatch({ graph: { maxRetryDepth: 11 } }), "graph.maxRetryDepth", /between 0 and 10/);
  rejects(() => validateConfigPatch({ graph: { disableThinking: "yes" } }), "graph.disableThinking", /true or false/);
  rejects(() => validateConfigPatch({ graph: { allowPartial: 1 } }), "graph.allowPartial", /true or false/);
  for (const key of ["timing", "debug", "noBackup", "parallelLocal"]) rejects(() => validateConfigPatch({ graph: { [key]: "on" } }), `graph.${key}`, /true or false/);
  rejects(() => validateConfigPatch({ graph: { ollamaNumCtx: 512 } }), "graph.ollamaNumCtx", /between 1024 and 1048576/);
  rejects(() => validateConfigPatch({ graph: { ollamaNumCtx: 4096.5 } }), "graph.ollamaNumCtx", /whole number/);
  rejects(() => validateConfigPatch({ graph: { ollamaKeepAlive: "forever" } }), "graph.ollamaKeepAlive", /duration/);
  rejects(() => validateConfigPatch({ graph: { ollamaKeepAlive: 30 } }), "graph.ollamaKeepAlive", /must be text/);
  rejects(() => validateConfigPatch({ graph: { ollamaKeepAlive: "" } }), "graph.ollamaKeepAlive", /duration/);
  rejects(() => validateConfigPatch({ graph: { maxGraphMb: 0 } }), "graph.maxGraphMb", /between 1 and 1048576/);
  expect(validateConfigPatch({ lexicalWeight: 0.5, embeddingUrl: "http://gpu:11434/", graph: null })).toEqual({ lexicalWeight: 0.5, embeddingUrl: "http://gpu:11434", graph: null });
});

test("saving writes only the changed keys and keeps keys the UI does not know", () => {
  const home = tempDir();
  writeFileSync(join(home, "config.json"), JSON.stringify({ futureKey: { a: 1 }, graphifyBin: "/opt/graphify", embeddingModel: "bge-m3" }));
  const next = saveConfig(home, { lexicalWeight: 0.5 }, {});
  expect(fileOf(home)).toEqual({ futureKey: { a: 1 }, graphifyBin: "/opt/graphify", embeddingModel: "bge-m3", lexicalWeight: 0.5 });
  expect(next.lexicalWeight).toBe(0.5);
  expect(loadConfig(home).lexicalWeight).toBe(0.5);
});

test("a partial graph change is merged over the default provider, not written as a partial object", () => {
  const home = tempDir();
  saveConfig(home, { graph: { model: "other/model" } }, {});
  expect(fileOf(home).graph).toEqual({ ...DEFAULT_GRAPH, model: "other/model" });
  expect(loadConfig(home).graph).toEqual({ ...DEFAULT_GRAPH, model: "other/model" });

  saveConfig(home, { graph: null }, {});
  expect(loadConfig(home).graph).toBeNull();
  saveConfig(home, { graph: { maxConcurrency: 2 } }, {});
  expect(loadConfig(home).graph).toEqual({ ...DEFAULT_GRAPH, maxConcurrency: 2 });
});

test("graph extraction settings round-trip and workers can return to automatic", () => {
  const home = tempDir();
  saveConfig(home, { graph: { mode: "deep", tokenBudget: 12345, apiTimeoutSeconds: 30, maxWorkers: 2 } }, {});
  expect(loadConfig(home).graph).toMatchObject({ mode: "deep", tokenBudget: 12345, apiTimeoutSeconds: 30, maxWorkers: 2 });
  saveConfig(home, { graph: { maxWorkers: null } }, {});
  expect(loadConfig(home).graph?.maxWorkers).toBeNull();
});

test("graph request settings round-trip, keep zero and can return to the Graphify default", () => {
  const home = tempDir();
  saveConfig(home, { graph: { maxOutputTokens: 32000, temperature: 0, maxRetries: 0, maxRetryDepth: 0, disableThinking: true } }, {});
  expect(loadConfig(home).graph).toMatchObject({ maxOutputTokens: 32000, temperature: 0, maxRetries: 0, maxRetryDepth: 0, disableThinking: true });
  saveConfig(home, { graph: { maxOutputTokens: null, temperature: null, disableThinking: false } }, {});
  expect(loadConfig(home).graph).toMatchObject({ maxOutputTokens: null, temperature: null, maxRetries: 0, disableThinking: false });
  saveConfig(home, { graph: { allowPartial: true } }, {});
  expect(loadConfig(home).graph).toMatchObject({ allowPartial: true, maxRetries: 0 });
});

test("diagnostic, local-backend and limit settings round-trip and can return to Graphify's default", () => {
  const home = tempDir();
  const on = { timing: true, debug: true, noBackup: true, parallelLocal: true, ollamaNumCtx: 32768, ollamaKeepAlive: "1h30m", maxGraphMb: 1024 };
  saveConfig(home, { graph: on }, {});
  expect(loadConfig(home).graph).toMatchObject(on);
  saveConfig(home, { graph: { ollamaNumCtx: null, ollamaKeepAlive: null, maxGraphMb: null } }, {});
  expect(loadConfig(home).graph).toMatchObject({ ollamaNumCtx: null, ollamaKeepAlive: null, maxGraphMb: null, timing: true });
  for (const keep of ["-1", "0", "300", "5m", "1h30m", "90s"]) expect(validateConfigPatch({ graph: { ollamaKeepAlive: keep } })).toEqual({ graph: { ollamaKeepAlive: keep } });
});

test("cross-field rules use the merged values", () => {
  const home = tempDir();
  writeFileSync(join(home, "config.json"), JSON.stringify({ strongVectorSim: 0.58 }));
  rejects(() => saveConfig(home, { weakVectorSim: 0.6 }, {}), "weakVectorSim", /must not be above strongVectorSim/);
  expect(fileOf(home)).toEqual({ strongVectorSim: 0.58 });
  writeFileSync(join(home, "config.json"), JSON.stringify({ graph: { model: "only-a-model" } }));
  rejects(() => saveConfig(home, { lexicalWeight: 0.5 }, {}), "graph", /needs a backend and a model/);
});

test("a malformed config.json is an error for readers and is never overwritten", () => {
  for (const body of ["{ not json", "[1, 2]", '"text"']) {
    const home = tempDir();
    writeFileSync(join(home, "config.json"), body);
    expect(() => loadConfig(home)).toThrow(ConfigError);
    expect(() => describeConfig({ ...loadConfigSafe(home), home })).toThrow(ConfigError);
    expect(() => saveConfig(home, { lexicalWeight: 0.5 }, {})).toThrow(ConfigError);
    expect(readFileSync(join(home, "config.json"), "utf8")).toBe(body);
  }
  // Positive control: a missing file is an empty config, not an error.
  const missing = tempDir();
  expect(loadConfig(missing).embeddingProvider).toBe("transformers");
  expect(describeConfig(loadConfig(missing)).inFile).toEqual([]);
});

// describeConfig needs a config object even when the file is broken; build one from defaults.
function loadConfigSafe(home: string) {
  try {
    return loadConfig(home);
  } catch {
    return loadConfig(tempDir());
  }
}

test("the description never exposes credential values and names where each path comes from", () => {
  const home = tempDir();
  writeFileSync(join(home, "config.json"), JSON.stringify({ embeddingApiKeyEnv: "MY_KEY", graphifyBin: "/opt/graphify" }));
  const env = { MY_KEY: "sk-secret-value", LITELLM_API_KEY: "sk-other-secret", LITELLM_BASE_URL: "https://llm.example", DOCIFY_MODELS_DIR: "/models", DOCIFY_HOME: home };
  const config = { ...loadConfig(home), modelsDir: "/models" };
  const d = describeConfig(config, env);
  const text = JSON.stringify(d);
  expect(text).not.toContain("sk-secret-value");
  expect(text).not.toContain("sk-other-secret");
  expect(text).not.toContain("https://llm.example");
  expect(d.environment.find((e) => e.name === "MY_KEY")).toEqual({ name: "MY_KEY", purpose: "embedding API key", set: true, value: null });
  expect(d.environment.find((e) => e.name === "LITELLM_API_KEY")).toMatchObject({ purpose: "graph API key", set: true, value: null });
  expect(d.environment.find((e) => e.name === "DOCIFY_HOME")).toMatchObject({ set: true, value: home });
  expect(d.paths.graphifyBin).toEqual({ value: "/opt/graphify", source: "config.json", variable: "DOCIFY_GRAPHIFY_BIN" });
  expect(d.paths.modelsDir).toEqual({ value: "/models", source: "environment", variable: "DOCIFY_MODELS_DIR" });
  expect(d.inFile.sort()).toEqual(["embeddingApiKeyEnv", "graphifyBin"]);
  expect(d.values.embeddingApiKeyEnv).toBe("MY_KEY");
  expect(d.defaults.embeddingApiKeyEnv).toBe("LITELLM_API_KEY");
});

test("crawl limits have validated persisted global defaults", () => {
  const home = tempDir();
  expect(loadConfig(home)).toMatchObject({ maxPages: 50, maxDepth: 2, maxTotalMb: 50 });
  saveConfig(home, { maxPages: 123, maxDepth: 0, maxTotalMb: 100 });
  expect(loadConfig(home)).toMatchObject({ maxPages: 123, maxDepth: 0, maxTotalMb: 100 });
  expect(describeConfig(loadConfig(home)).values.maxTotalMb).toBe(100);
  for (const value of [-1, 1.5, "3", Number.MAX_SAFE_INTEGER]) expect(() => validateConfigPatch({ maxTotalMb: value })).toThrow();
  // No upper bound any more, and 0 turns the limit off.
  for (const value of [0, 1001, 1_000_000]) expect(validateConfigPatch({ maxTotalMb: value })).toEqual({ maxTotalMb: value });
  expect(() => validateConfigPatch({ maxTotalBytes: 100_000_000 })).toThrow("unknown setting");
  for (const value of [0, -1, 1.5, "3", 100001]) expect(() => validateConfigPatch({ maxPages: value })).toThrow();
  for (const value of [-1, 1.5, "3", 1001]) expect(() => validateConfigPatch({ maxDepth: value })).toThrow();
});

test("config.example.json passes the strict settings check and spells out the whole graph object", () => {
  const example = JSON.parse(readFileSync(join(import.meta.dir, "..", "config.example.json"), "utf8"));
  expect(validateConfigPatch(example)).toEqual(example);
  // A partial graph in config.json replaces the defaults, so the example must list every key.
  expect(Object.keys(example.graph).sort()).toEqual(Object.keys(DEFAULT_GRAPH).sort());
  const home = tempDir();
  writeFileSync(join(home, "config.json"), JSON.stringify(example));
  expect(loadConfig(home)).toMatchObject(example);
});

test("a config.json that still names the crawl limit in bytes is read as megabytes", () => {
  const home = tempDir();
  const file = join(home, "config.json");
  const write = (value: unknown) => writeFileSync(file, JSON.stringify(value));
  // Rounded up, so a crawl that fitted under the old limit still fits.
  for (const [bytes, mb] of [[100_000_000, 100], [1, 1], [1_500_000, 2], [1_000_000_000, 1000], [5_000_000_000, 5000]] as const) {
    write({ maxTotalBytes: bytes });
    expect(loadConfig(home).maxTotalMb).toBe(mb);
  }
  // The largest legacy value is the largest maxTotalMb, so the error names the key the file holds.
  write({ maxTotalBytes: MAX_TOTAL_MB * BYTES_PER_MB });
  expect(loadConfig(home).maxTotalMb).toBe(MAX_TOTAL_MB);
  write({ maxTotalBytes: MAX_TOTAL_MB * BYTES_PER_MB + 1 });
  expect(() => loadConfig(home)).toThrow(/^maxTotalBytes /);
  write({ maxTotalBytes: 100_000_000, maxTotalMb: 7 });
  expect(loadConfig(home).maxTotalMb).toBe(7);
  for (const bad of [{ maxTotalBytes: 0 }, { maxTotalBytes: "5" }, { maxTotalMb: -1 }, { maxTotalMb: 1.5 }]) {
    write(bad);
    expect(() => loadConfig(home)).toThrow(ConfigError);
  }
  // Saving another key leaves the old one alone; saving the new key retires it.
  write({ maxTotalBytes: 100_000_000, future: 1 });
  expect(saveConfig(home, { maxPages: 9 }, {}).maxTotalMb).toBe(100);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ maxTotalBytes: 100_000_000, future: 1, maxPages: 9 });
  expect(saveConfig(home, { maxTotalMb: 20 }, {}).maxTotalMb).toBe(20);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ future: 1, maxPages: 9, maxTotalMb: 20 });
  expect(loadConfig(home).maxTotalMb).toBe(20);
});
