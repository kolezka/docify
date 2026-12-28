import { DocifyError, groupSummaryKey, sourceLabels, sourceRegistration, validateGroups, type Docify } from "./docify.ts";
import { sha256 } from "./hash.ts";
import { sourceGenerationState, type SourceInfo } from "./search.ts";
import { clipSummaryText, requestSummary, SUMMARY_INPUT_MAX_TOKENS, SUMMARY_MAX_CHARS } from "./summary.ts";
import { countTokens } from "./tokens.ts";

const GROUP_SUMMARY_VERSION = 1;
export const MAX_GROUP_SUMMARY_SOURCES = 40;

export interface GroupSummary {
  text: string;
  model: string;
  generatedAt: string;
  version: number;
}

export interface GroupOverview {
  name: string;
  sources: Pick<SourceInfo, "id" | "title" | "library" | "state">[];
  preparedSourceCount: number;
  summary: GroupSummary | null;
}

function parseCachedSummary(value: string): (GroupSummary & { signature: string }) | null {
  try { return JSON.parse(value); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // A derived cache can be replaced without repairing the underlying store.
    return null;
  }
}

function groupSnapshot(docify: Docify, name: string) {
  const members = docify.listSourceRows().flatMap((source) => {
    const { title, groups } = sourceLabels(source);
    if (!groups.includes(name)) return [];
    const { state, active } = sourceGenerationState(docify, source);
    return [{
      view: { id: source.id, title, library: source.library, state },
      registration: sourceRegistration(source),
      active: active?.status === "active" ? active : null,
    }];
  }).sort((a, b) => a.view.id.localeCompare(b.view.id));
  if (!members.length) throw new DocifyError("group_unknown", `no source is in group ${name}`);
  const signature = sha256(JSON.stringify(members.map(({ view, registration, active }) => [
    view.id, view.library, view.title, registration, active?.id, active?.snapshot_hash,
  ])));
  const prepared = members.flatMap(({ view, active }) => active ? [{ view, generation: active.id }] : []);
  const row = docify.db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(groupSummaryKey(name));
  const cached = row ? parseCachedSummary(row.value) : null;
  const summary = cached && cached.signature === signature && cached.version === GROUP_SUMMARY_VERSION &&
    typeof cached.text === "string" && cached.text.trim() && cached.text.length <= SUMMARY_MAX_CHARS &&
    typeof cached.model === "string" && typeof cached.generatedAt === "string"
    ? { text: cached.text, model: cached.model, generatedAt: cached.generatedAt, version: cached.version }
    : null;
  const overview: GroupOverview = { name, sources: members.map(({ view }) => view), preparedSourceCount: prepared.length, summary };
  return { overview, prepared, signature };
}

export function getGroupOverview(docify: Docify, name: string): GroupOverview {
  const [canonical] = validateGroups([name]);
  return docify.db.transaction(() => groupSnapshot(docify, canonical!).overview)();
}

function evidence(docify: Docify, prepared: ReturnType<typeof groupSnapshot>["prepared"]): string {
  if (!prepared.length) throw new DocifyError("not_indexed", "prepare a source in this group before generating its summary");
  if (prepared.length > MAX_GROUP_SUMMARY_SOURCES) {
    throw new DocifyError("invalid_input", `group summaries support at most ${MAX_GROUP_SUMMARY_SOURCES} prepared sources; split the group first`);
  }
  // Give every prepared member part of the budget before taking any additional samples.
  const budget = Math.floor(SUMMARY_INPUT_MAX_TOKENS / prepared.length) - 8;
  const passages = docify.db.query<{ text: string }, [number]>(`
    SELECT substr(p.text, 1, 2000) AS text
    FROM documents d JOIN passages p ON p.rowid = (
      SELECT rowid FROM passages WHERE document_id = d.id ORDER BY ord LIMIT 1
    )
    WHERE d.generation_id = ?
    ORDER BY CASE WHEN lower(d.path) LIKE '%readme.%' THEN 0 ELSE 1 END, length(d.path), d.path, d.id
    LIMIT 3
  `);
  return prepared.map(({ view, generation }) => {
    const samples = passages.all(generation);
    if (!samples.length) throw new DocifyError("not_indexed", `source ${view.id} has no indexed passages to summarize`);
    // Metadata must not crowd out the passage, even for long, token-dense display titles.
    const identity = JSON.stringify({ source: view.id, library: clipSummaryText(view.library, 24), title: view.title && clipSummaryText(view.title, 24) });
    const perSample = Math.floor((budget - countTokens(identity)) / samples.length);
    return [identity, ...samples.map(({ text }) => clipSummaryText(text, perSample))].join("\n");
  }).join("\n\n");
}

export async function summarizeGroup(docify: Docify, name: string, options: { force?: boolean; signal?: AbortSignal } = {}): Promise<GroupOverview> {
  if (options.signal?.aborted) throw new DocifyError("cancelled", "summary request cancelled");
  const [canonical] = validateGroups([name]);
  const db = docify.db;
  const provider = docify.config.graph;
  const snapshot = db.transaction(() => {
    const group = groupSnapshot(docify, canonical!);
    if (!options.force && group.overview.summary) {
      return { ...group, input: null };
    }
    return { ...group, input: evidence(docify, group.prepared) };
  })();
  if (snapshot.input === null) return snapshot.overview;
  if (!provider || provider.backend !== "openai") throw new DocifyError("invalid_config", "summaries require an OpenAI-compatible graph provider");
  const text = await requestSummary(provider, `Group: ${canonical}\nPrepared sources represented: ${snapshot.prepared.length} of ${snapshot.overview.sources.length}`,
    snapshot.input,
    "Describe the group's overall purpose, shared themes, and complementary topics in 2 to 4 concise sentences. Consider every listed source sample. Do not invent coverage, claim the sample is exhaustive or describe unindexed sources as if they were read.",
    { signal: options.signal, redirect: "error" });
  if (options.signal?.aborted) throw new DocifyError("cancelled", "summary request cancelled");
  if (docify.db !== db) throw new DocifyError("generation_changed", "store changed while summarizing; generate the group summary again");
  return db.transaction(() => {
    const current = groupSnapshot(docify, canonical!);
    if (current.signature !== snapshot.signature) throw new DocifyError("generation_changed", "group changed while summarizing; generate its summary again");
    const summary: GroupSummary = { text, model: provider.model, generatedAt: new Date().toISOString(), version: GROUP_SUMMARY_VERSION };
    db.run("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)", [groupSummaryKey(canonical!), JSON.stringify({ ...summary, signature: current.signature })]);
    return { ...current.overview, summary };
  }).immediate();
}
