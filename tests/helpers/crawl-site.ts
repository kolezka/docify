import type { Fetcher } from "../../src/core/collect.ts";

export const SITE = "http://docs.test/docs/";
export type Page = string | { status: number; location?: string; body?: string; type?: string };

// "" links to p1..pn; each page is small distinct HTML.
export function chain(n: number): Record<string, Page> {
  const pages: Record<string, Page> = {
    "": `<html><body>${Array.from({ length: n }, (_, i) => `<a href="p${i + 1}">p${i + 1}</a>`).join("")}</body></html>`,
  };
  for (let i = 1; i <= n; i++) pages[`p${i}`] = `<html><body><h1>Page ${i}</h1><p>Text of page ${i}.</p></body></html>`;
  return pages;
}

export function fakeSite(pages: Record<string, Page>) {
  const calls: string[] = [];
  const answered: string[] = [];
  let hook: (url: string, n: number) => void | Promise<void> = () => {};
  const fetcher: Fetcher = async (url, init) => {
    const n = calls.length;
    calls.push(url);
    await hook(url, n);
    if (init.signal?.aborted) throw init.signal.reason;
    const key = url.startsWith(SITE) ? url.slice(SITE.length) : null;
    const page = key !== null ? pages[key] : undefined;
    const res = page === undefined ? new Response("not found", { status: 404 }) : respond(page);
    answered.push(url);
    return res;
  };
  return { fetcher, calls, answered, before(fn: (url: string, n: number) => void | Promise<void>) { hook = fn; } };
}

function respond(page: Page): Response {
  if (typeof page === "string") return new Response(page, { status: 200, headers: { "content-type": "text/html" } });
  const headers: Record<string, string> = { "content-type": page.type ?? "text/html" };
  if (page.location !== undefined) headers.location = page.location;
  const bodiless = page.status === 204 || page.status === 205 || page.status === 304 || (page.status >= 300 && page.status < 400);
  return new Response(bodiless ? null : (page.body ?? ""), { status: page.status, headers });
}

// A fake Ollama embedding service answering 4-number vectors; config is what newDocify takes.
export function embedServer(): { config: Record<string, unknown>; stop(): void } {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname !== "/api/embed") return new Response("not found", { status: 404 });
      const { input } = await req.json() as { input: string[] };
      return Response.json({ embeddings: input.map(() => [1, 2, 3, 4]) });
    },
  });
  const url = `http://127.0.0.1:${server.port}`;
  return {
    config: { embeddingProvider: "ollama", embeddingUrl: url, embeddingModel: "test", embeddingDims: 4, embeddingQueryPrefix: "" },
    stop: () => void server.stop(true),
  };
}
