// The queue store in src/web/lib/queue.svelte.ts, compiled with Svelte's client runtime so its runes run under bun test.
// Interval polls and manual reads overlap; only the newest request may change what the sidebar shows.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileModule } from "svelte/compiler";

Bun.plugin({
  name: "svelte-runes-queue-test",
  setup(build) {
    build.onLoad({ filter: /\/src\/web\/lib\/(queue|session)\.svelte\.ts$/ }, ({ path }) => {
      const js = new Bun.Transpiler({ loader: "ts" }).transformSync(readFileSync(path, "utf8"));
      return { contents: compileModule(js, { filename: path, generate: "client" }).js.code, loader: "js" };
    });
  },
});

const g = globalThis as Record<string, unknown>;
const saved = { fetch: g.fetch, location: g.location, had: "location" in g };
g.location = { hash: "", pathname: "/" };
afterAll(() => {
  g.fetch = saved.fetch;
  if (saved.had) g.location = saved.location;
  else delete g.location;
});

type Pending = ReturnType<typeof Promise.withResolvers<Response>>;
const requests: Pending[] = [];
g.fetch = (async (url: string) => {
  expect(url).toBe("/api/queue");
  const next = Promise.withResolvers<Response>();
  requests.push(next);
  return next.promise;
}) as typeof fetch;

const { queue } = await import("../src/web/lib/queue.svelte.ts");
const { session } = await import("../src/web/lib/session.svelte.ts");
session.loaded = true;

const queued = (id: string) => ({ queued: [{ id, group: "batch", position: 1 }], running: null });
const fail = (status: number, code: string) => Response.json({ code, error: code }, { status });

beforeEach(() => {
  requests.length = 0;
  queue.view = null;
  queue.supported = true;
});

test("an older queue response arriving after a newer one does not replace it", async () => {
  const older = queue.refresh();
  const newer = queue.refresh();
  expect(requests).toHaveLength(2);
  requests[1]!.resolve(Response.json(queued("fixture")));
  await newer;
  expect(queue.entry("fixture")?.id).toBe("fixture");
  requests[0]!.resolve(Response.json({ queued: [], running: null }));
  await older;
  expect(queue.entry("fixture")?.id).toBe("fixture");
});

test("an older refusal arriving after a newer answer neither clears the view nor turns the queue off", async () => {
  const older = queue.refresh();
  const newer = queue.refresh();
  requests[1]!.resolve(Response.json(queued("fixture")));
  await newer;
  requests[0]!.resolve(fail(403, "forbidden"));
  await older;
  expect(queue.supported).toBe(true);
  expect(queue.entry("fixture")?.id).toBe("fixture");
});

test("an older answer arriving after a newer refusal does not bring the queue back", async () => {
  const older = queue.refresh();
  const newer = queue.refresh();
  requests[1]!.resolve(fail(404, "404"));
  await newer;
  expect(queue.supported).toBe(false);
  requests[0]!.resolve(Response.json(queued("fixture")));
  await older;
  expect(queue.supported).toBe(false);
  expect(queue.view).toBeNull();
});

test("control: a single read publishes its answer, and a refusal turns the queue off", async () => {
  const one = queue.refresh();
  requests[0]!.resolve(Response.json(queued("fixture")));
  await one;
  expect(queue.entry("fixture")?.id).toBe("fixture");
  const two = queue.refresh();
  requests[1]!.resolve(fail(403, "forbidden"));
  await two;
  expect(queue.supported).toBe(false);
  expect(queue.view).toBeNull();
});
