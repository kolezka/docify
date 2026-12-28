const MAX_INPUT_CHARS = 4_000;
const DEADLINE_MS = 5_000;

// TEI's model is chosen by the host. No request can override the endpoint or ask for another model.
export async function rerankWithTei(base: string, query: string, texts: string[]): Promise<number[]> {
  const url = new URL(base);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("TEI requires an HTTP(S) base URL without credentials, a query or a fragment");
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/rerank`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: query.slice(0, MAX_INPUT_CHARS),
      texts: texts.map((text) => text.slice(0, MAX_INPUT_CHARS)),
      raw_scores: false,
      truncate: true,
    }),
    redirect: "error",
    signal: AbortSignal.timeout(DEADLINE_MS),
  });
  if (!response.ok) throw new Error(`TEI reranker returned HTTP ${response.status}`);
  const rows = await response.json() as { index: number; score: number }[];
  if (!Array.isArray(rows) || rows.length !== texts.length) throw new Error("TEI reranker returned the wrong number of results");
  const seen = new Set<number>();
  for (const row of rows) {
    if (!row || !Number.isInteger(row.index) || row.index < 0 || row.index >= texts.length || seen.has(row.index) || !Number.isFinite(row.score)) {
      throw new Error("TEI reranker returned invalid results");
    }
    seen.add(row.index);
  }
  return rows.sort((a, b) => b.score - a.score || a.index - b.index).map((row) => row.index);
}
