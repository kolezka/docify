import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parse } from "svelte/compiler";

const source = readFileSync(new URL("../src/web/views/SourcePage.svelte", import.meta.url), "utf8");
const ast = parse(source);
const prepare = ast.instance!.content.body.find((node: any) => node.type === "FunctionDeclaration" && node.id.name === "prepare")!;
const handler = new Bun.Transpiler({ loader: "ts" }).transformSync(source.slice(prepare.start, prepare.end));

function invoke(graph: boolean, graphOnly = false, force = false) {
  const requests: unknown[] = [];
  const run = (action: () => unknown) => action();
  const api = (path: string, options: unknown) => requests.push({ path, options });
  const call = new Function("api", "run", "graph", "graphOnly", "force", `let menuOpen = true; const path = '/api/sources/docs'; ${handler}; prepare(graph, graphOnly, force); return menuOpen;`);
  expect(call(api, run, graph, graphOnly, force)).toBe(false);
  return requests;
}

test("preparation actions preserve ordinary requests and force only the explicit cache bypass", () => {
  expect(invoke(true)).toEqual([{ path: "/api/sources/docs/prepare", options: { method: "POST", body: { graph: true } } }]);
  expect(invoke(false)).toEqual([{ path: "/api/sources/docs/prepare", options: { method: "POST", body: { graph: false } } }]);
  expect(invoke(true, true)).toEqual([{ path: "/api/sources/docs/prepare", options: { method: "POST", body: { graphOnly: true } } }]);
  expect(invoke(true, true, true)).toEqual([{ path: "/api/sources/docs/prepare", options: { method: "POST", body: { graphOnly: true, force: true } } }]);
});

test("the cache bypass is an explicit graph retry menu action", () => {
  expect(source).toContain('onclick={() => prepare(true, true, true)}>Retry Graph Only without Cache</button');
});

// Runs one top-level function of the page with fake `api` and `run`; returns its requests and whether it closed the menu.
function call(name: string, ...args: unknown[]) {
  const node = ast.instance!.content.body.find((n: any) => n.type === "FunctionDeclaration" && n.id.name === name);
  expect(node, `function ${name} in SourcePage.svelte`).toBeDefined();
  const code = new Bun.Transpiler({ loader: "ts" }).transformSync(source.slice(node!.start, node!.end));
  const requests: unknown[] = [];
  const run = (action: () => unknown) => action();
  const api = (path: string, options: unknown) => requests.push({ path, options });
  const fn = new Function("api", "run", "args", `let menuOpen = true; const path = '/api/sources/docs'; ${code}; ${name}(...args); return menuOpen;`);
  const menuOpen = fn(api, run, args);
  return { requests, menuOpen };
}

test("continue posts a resume with or without the graph", () => {
  expect(call("continueCrawl", true)).toEqual({ requests: [{ path: "/api/sources/docs/prepare", options: { method: "POST", body: { resume: true, graph: true } } }], menuOpen: false });
  expect(call("continueCrawl", false)).toEqual({ requests: [{ path: "/api/sources/docs/prepare", options: { method: "POST", body: { resume: true, graph: false } } }], menuOpen: false });
});

test("start over posts a restart", () => {
  expect(call("startOver")).toEqual({ requests: [{ path: "/api/sources/docs/prepare", options: { method: "POST", body: { restart: true } } }], menuOpen: false });
});

test("pause posts to the pause route with a JSON body", () => {
  expect(call("pause")).toEqual({ requests: [{ path: "/api/sources/docs/pause", options: { method: "POST", body: {} } }], menuOpen: false });
});

test("discard deletes the saved crawl with a JSON body", () => {
  expect(call("discard")).toEqual({ requests: [{ path: "/api/sources/docs/crawl", options: { method: "DELETE", body: {} } }], menuOpen: false });
});

test("the toolbar and menu carry the six crawl labels on their own controls", () => {
  expect(source).toContain("onclick={pause}><Pause size={14} />Pause</button>");
  expect(source).toMatch(/onclick=\{\(\) => \(cancelNeedsConfirm\(s\) \? \(confirmCancel = true\) : cancel\(\)\)\}><X size=\{14\} \/>Cancel<\/button>/);
  expect(source).toContain('class={capsuleButton({ class: "rounded-r-none pr-2" })} disabled={busy} onclick={() => continueCrawl(true)}>Continue</button>');
  expect(source).toMatch(/role="menuitem"[^>]*onclick=\{\(\) => continueCrawl\(false\)\}>Continue Without Graph<\/button/);
  expect(source).toMatch(/role="menuitem"[^>]*onclick=\{\(\) => openConfirm\("startOver"\)\}>Start Over<\/button/);
  expect(source).toMatch(/role="menuitem"[^>]*onclick=\{\(\) => openConfirm\("discard"\)\}>Discard Saved Pages<\/button/);
  expect(source).toContain('class={capsuleButton({ class: "rounded-r-none pr-2" })} disabled={busy} onclick={() => openConfirm("startOver")}>Start Over</button>');
});

test("each destructive crawl action is confirmed before it runs", () => {
  expect(source).toMatch(/<ConfirmDialog\s+bind:open=\{confirmCancel\}[^<]*?confirmLabel="Discard Pages"\s+onconfirm=\{cancel\}/);
  expect(source).toMatch(/<ConfirmDialog\s+bind:open=\{confirmStartOver\}[^<]*?confirmLabel="Start Over"\s+onconfirm=\{startOver\}/);
  expect(source).toMatch(/<ConfirmDialog\s+bind:open=\{confirmDiscard\}[^<]*?confirmLabel="Discard Pages"\s+onconfirm=\{discard\}/);
});
