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

// A real site on 127.0.0.1 for a crawl in a child process: pages under /docs/ and the embed endpoint.
// hold(path) keeps requests for that page waiting until the returned function runs; stop() releases all.
export function liveSite(pages: Record<string, Page>): { url: string; requests: string[]; hold(path: string): () => void; stop(): void } {
  const requests: string[] = [];
  const holds = new Map<string, PromiseWithResolvers<void>>();
  const waiting = new Set<PromiseWithResolvers<void>>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      requests.push(req.url);
      const path = new URL(req.url).pathname;
      if (path === "/api/embed" && req.method === "POST") {
        const { input } = await req.json() as { input: string[] };
        return Response.json({ embeddings: input.map(() => [1, 2, 3, 4]) });
      }
      if (!path.startsWith("/docs/")) return new Response("not found", { status: 404 });
      const key = path.slice("/docs/".length);
      const gate = holds.get(key);
      if (gate) await gate.promise;
      const page = pages[key];
      return page === undefined ? new Response("not found", { status: 404 }) : respond(page);
    },
  });
  const release = (gate: PromiseWithResolvers<void>) => {
    gate.resolve();
    waiting.delete(gate);
  };
  return {
    url: `http://127.0.0.1:${server.port}`,
    requests,
    hold(path) {
      const gate = Promise.withResolvers<void>();
      holds.set(path, gate);
      waiting.add(gate);
      return () => {
        if (holds.get(path) === gate) holds.delete(path);
        release(gate);
      };
    },
    stop() {
      holds.clear();
      for (const gate of [...waiting]) release(gate);
      void server.stop(true);
    },
  };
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
