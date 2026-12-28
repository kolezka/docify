const MAX_INPUT_CHARS = 4_000;
const MAX_RESPONSE_BYTES = 16_384;

const clip = (text: string) => text.slice(0, MAX_INPUT_CHARS).toWellFormed();

async function readScores(response: Response): Promise<unknown> {
  if (!response.body) throw new Error("TEI returned no response body");
  const reader = response.body.getReader();
  const bytes = new Uint8Array(MAX_RESPONSE_BYTES);
  let used = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return JSON.parse(new TextDecoder().decode(bytes.subarray(0, used)));
    if (used + value.length > bytes.length) {
      await reader.cancel();
      throw new Error("TEI response is too large");
    }
    bytes.set(value, used);
    used += value.length;
  }
}

// TEI's model is chosen by the host. No request can override the endpoint or ask for another model.
export async function rerankWithTei(base: string, query: string, texts: string[], timeoutMs: number): Promise<number[]> {
  const url = new URL(base);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("TEI requires an HTTP(S) base URL without credentials, a query or a fragment");
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/rerank`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: clip(query),
      texts: texts.map(clip),
      raw_scores: false,
      truncate: true,
    }),
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`TEI reranker returned HTTP ${response.status}`);
  }
  const rows = await readScores(response) as { index: number; score: number }[];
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
