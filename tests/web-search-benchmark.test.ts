import { expect, test } from "bun:test";
import { Window, type HTMLButtonElement, type HTMLInputElement } from "happy-dom";
import { uiAssets } from "../src/web/bundle.ts";
import type { ReadResult, SearchHit, SearchResult } from "../src/web/lib/api.ts";

const hit: SearchHit = {
  id: "p_00000000000000000000", rank: 1, score: 1, excerpt: "Platform conventions", truncated: false, passageTokens: 2,
  hasCode: false, hasWarning: false, via: ["lexical"],
  citation: {
    source: "handbook@unknown", library: "handbook", version: null, document: "guide.md", headingPath: ["Conventions"],
    lines: [1, 2], url: null, rawFile: "guide.md", linesMatchRaw: true, generation: 1, downloadedAt: null,
  },
};

const read: ReadResult = {
  status: "ok", id: hit.id, text: hit.excerpt, tokens: 2, citation: hit.citation, passage: hit.excerpt, context: { before: [], after: [] },
};

function response(search: Pick<SearchResult, "status" | "query" | "mode" | "hits" | "timings">) {
  return Response.json({
    ...search, maxTokens: 1500, tokens: 20, tokenizer: "o200k_base", omitted: 0, warnings: [],
    searched: [{ source: hit.citation.source, generation: 1 }], notIndexed: [], text: `status: ${search.status}`,
  } satisfies SearchResult);
}

async function until(label: string, predicate: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!predicate() && Date.now() < deadline) await Bun.sleep(10);
  if (!predicate()) throw new Error(`Timed out waiting for ${label}`);
}

test("the Search benchmark shows only the accepted search's timings without extra searches", async () => {
  const script = [...await uiAssets()].find(([path]) => path.endsWith(".js"))![1];
  const win = new Window({ url: "http://localhost/", settings: { enableJavaScriptEvaluation: true } });
  const requests: { method: string | undefined; query: string; mode: SearchResult["mode"] }[] = [];
  const pending = Array.from({ length: 3 }, () => Promise.withResolvers<Response>());
  const unexpected: string[] = [];
  let now = 100;
  // Control browser request time independently of the server's timing fields.
  Object.defineProperty(win, "performance", { value: { now: () => now } });
  win.fetch = (async (path: string, request: RequestInit) => {
    if (path === "/api/session") return Response.json({
      accounts: true, user: { id: 11, login: "member", name: null, role: "member", status: "active" },
    });
    if (path === "/api/sources") return Response.json([]);
    if (path === `/api/read/${hit.id}`) return Response.json(read);
    if (path === "/api/search") {
      const { query, mode } = JSON.parse(String(request.body));
      const next = pending[requests.length];
      requests.push({ method: request.method, query, mode });
      if (next) return next.promise;
    }
    unexpected.push(path);
    return Response.json({ code: "fixture_error", error: `Unexpected request ${path}` }, { status: 500 });
  }) as unknown as typeof win.fetch;
  (win as unknown as { WebSocket: unknown }).WebSocket = class { close() {} };
  win.document.body.innerHTML = '<div id="app"></div>';

  const queryInput = () => win.document.querySelector<HTMLInputElement>('input[name="query"]');
  const inspector = 'aside[aria-label="Inspector"]';
  const benchmark = () => win.document.querySelector(`${inspector} [aria-label="Search benchmark"]`);
  const text = () => benchmark()?.textContent ?? "";
  const rows = () => Object.fromEntries([...benchmark()!.querySelectorAll("dl dt")].map((term) => {
    const definition = term.nextElementSibling;
    expect(definition?.tagName).toBe("DD");
    return [term.textContent.trim(), definition!.textContent.trim()];
  }));
  const withoutStats = (message: string) => {
    expect(text()).toContain(message);
    expect(text()).not.toContain("Last completed search");
    expect(benchmark()!.querySelector("dl")).toBeNull();
  };
  const submit = async (value: string, count: number) => {
    const input = queryInput()!;
    input.value = value;
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
    input.form!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
    await until(`search ${count} pending`, () => requests.length >= count && text().includes("Measuring this search…"));
    expect(requests).toHaveLength(count);
    withoutStats("Measuring this search…");
  };

  try {
    win.eval(await script.body.text());
    await until("the Search form", () => !!queryInput());
    expect(benchmark()?.querySelector("h2, h3, [role=heading]")?.textContent.trim()).toBe("Search benchmark");
    expect(benchmark()!.matches('section, [role="region"]')).toBe(true);
    expect(benchmark()!.previousElementSibling?.querySelector("label")?.textContent).toBe("Graph weight");
    withoutStats("Run a search to see timings.");
    expect(requests).toHaveLength(0);

    await submit("platform conventions", 1);
    const lexical = [...win.document.querySelectorAll<HTMLButtonElement>(`${inspector} [aria-label="Search mode"] button`)]
      .find((button) => button.textContent.trim() === "Lexical")!;
    lexical.click();
    await until("the lexical mode control", () => lexical.getAttribute("aria-checked") === "true");
    expect(requests).toHaveLength(1);
    now = 270;
    pending[0]!.resolve(response({
      status: "ok", query: "platform conventions", mode: "combined", hits: [hit],
      timings: { totalMs: 92, embedMs: 17, rankMs: 0, rerankMs: 43 },
    }));
    await until("the accepted Combined benchmark", () => text().includes("Last completed search · Combined"));
    expect(rows()).toEqual({
      "Search request": "170 ms", "Server search": "92 ms", "Query embedding": "17 ms", "Candidate ranking": "0 ms",
      "Host reranking": "43 ms", "Passages returned": "1",
    });
    expect(requests).toHaveLength(1);

    await submit("a failed search", 2);
    pending[1]!.resolve(Response.json({ code: "search_failed", error: "Search is unavailable." }, { status: 503 }));
    await until("the failed search benchmark", () => text().includes("No timings for the failed search."));
    withoutStats("No timings for the failed search.");
    expect(requests).toHaveLength(2);

    await submit("a missing phrase", 3);
    now = 500;
    pending[2]!.resolve(response({
      status: "no_match", query: "a missing phrase", mode: "lexical", hits: [], timings: { totalMs: 31, rankMs: 5 },
    }));
    await until("the accepted Lexical benchmark", () => text().includes("Last completed search · Lexical"));
    expect(rows()).toEqual({
      "Search request": "230 ms", "Server search": "31 ms", "Candidate ranking": "5 ms", "Passages returned": "0",
    });
    expect(requests).toEqual([
      { method: "POST", query: "platform conventions", mode: "combined" },
      { method: "POST", query: "a failed search", mode: "lexical" },
      { method: "POST", query: "a missing phrase", mode: "lexical" },
    ]);
    expect(unexpected).toEqual([]);
  } finally { await win.happyDOM.close(); }
}, 25000);
