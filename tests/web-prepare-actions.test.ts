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
  expect(source).toContain('class={capsuleButton()} disabled={busy} onclick={() => continueCrawl(true)}><Play size={16} strokeWidth={1.75} />Continue</button>');
  expect(source).toMatch(/role="menuitem"[^>]*onclick=\{\(\) => continueCrawl\(false\)\}>Continue Without Graph<\/button/);
  expect(source).toMatch(/role="menuitem"[^>]*onclick=\{\(\) => openConfirm\("startOver"\)\}>Start Over<\/button/);
  expect(source).toMatch(/role="menuitem"[^>]*onclick=\{\(\) => openConfirm\("discard"\)\}>Discard Saved Pages<\/button/);
  expect(source).toContain('class={capsuleButton()} disabled={busy} onclick={() => openConfirm("startOver")}><RotateCcw size={16} strokeWidth={1.75} />Start Over</button>');
});

test("each destructive crawl action is confirmed before it runs", () => {
  expect(source).toMatch(/<ConfirmDialog\s+bind:open=\{confirmCancel\}[^<]*?confirmLabel="Discard Pages"\s+onconfirm=\{confirmedCancel\}/);
  expect(source).toMatch(/<ConfirmDialog\s+bind:open=\{confirmStartOver\}[^<]*?confirmLabel="Start Over"\s+onconfirm=\{startOver\}/);
  expect(source).toMatch(/<ConfirmDialog\s+bind:open=\{confirmDiscard\}[^<]*?confirmLabel="Discard Pages"\s+onconfirm=\{discard\}/);
});

// Runs confirmedCancel with the real `cancel` and a fake `api`; `s` and `cancelNeedsConfirm` are injected.
function confirm(s: unknown, needs: boolean) {
  const body = ast.instance!.content.body;
  const pick = (name: string) => {
    const node = body.find((n: any) => n.type === "FunctionDeclaration" && n.id.name === name);
    expect(node, `function ${name} in SourcePage.svelte`).toBeDefined();
    return new Bun.Transpiler({ loader: "ts" }).transformSync(source.slice(node!.start, node!.end));
  };
  const code = `${pick("cancel")}; ${pick("confirmedCancel")}`;
  const requests: unknown[] = [];
  const run = (action: () => unknown) => action();
  const api = (path: string, options: unknown) => requests.push({ path, options });
  new Function("api", "run", "s", "cancelNeedsConfirm", `let menuOpen = true; const path = '/api/sources/docs'; ${code}; confirmedCancel();`)(api, run, s, () => needs);
  return requests;
}

test("confirming a cancel sends it only while the confirmation still applies", () => {
  expect(confirm({ id: "docs" }, true)).toEqual([{ path: "/api/sources/docs/cancel", options: { method: "POST", body: {} } }]);
  expect(confirm({ id: "docs" }, false)).toEqual([]);
  expect(confirm(null, true)).toEqual([]);
});

test("the cancel dialog confirms through confirmedCancel, not the bare cancel", () => {
  expect(source).toMatch(/<ConfirmDialog\s+bind:open=\{confirmCancel\}[^<]*?onconfirm=\{confirmedCancel\}/);
  expect(source).not.toMatch(/<ConfirmDialog\s+bind:open=\{confirmCancel\}[^<]*?onconfirm=\{cancel\}/);
});

test("the cancel sheet closes itself once the confirmation no longer applies", () => {
  expect(source).toMatch(/\$effect\(\(\) => \{\s*if \(confirmCancel && !\(s && cancelNeedsConfirm\(s\)\)\) confirmCancel = false;\s*\}\);/);
});

// Template structure: for each button whose onclick matches, the saved-crawl branches it renders in, outermost first.
// `parse` runs in legacy mode, so the template is `ast.html`; an `{:else if}` is an IfBlock inside the ElseBlock of its parent.
type Branch = { test: string; branch: "then" | "else" };
function branchesOfButtons(onclick: string): Branch[][] {
  const found: Branch[][] = [];
  const visit = (node: any, path: any[]) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach((child) => visit(child, path));
    if (typeof node.type !== "string") return;
    if (node.type === "Element" && node.name === "button") {
      const attr = node.attributes.find((a: any) => a.type === "Attribute" && a.name === "onclick");
      if (attr && source.slice(attr.start, attr.end).includes(onclick)) {
        const branches: Branch[] = [];
        path.forEach((ancestor, i) => {
          if (ancestor.type !== "IfBlock") return;
          const test = source.slice(ancestor.expression.start, ancestor.expression.end);
          if (test.includes("saved")) branches.push({ test, branch: path[i + 1]?.type === "ElseBlock" ? "else" : "then" });
        });
        found.push(branches);
      }
    }
    for (const key of Object.keys(node)) if (key !== "expression" && key !== "attributes") visit(node[key], [...path, node]);
  };
  visit(ast.html, []);
  return found;
}

const SAVED_OK = 'saved?.status === "ok"';
const SAVED_UNREADABLE = 'saved?.status === "unreadable"';

test("the plain prepare button renders only in the else after both saved-crawl branches", () => {
  expect(branchesOfButtons("prepare(true)")).toEqual([
    [
      { test: SAVED_OK, branch: "else" },
      { test: SAVED_UNREADABLE, branch: "else" },
    ],
  ]);
});

test("the Continue button renders only while the saved crawl is readable", () => {
  expect(branchesOfButtons("continueCrawl(true)")).toEqual([[{ test: SAVED_OK, branch: "then" }]]);
});

test("the no-graph prepare item renders only when there is no saved crawl", () => {
  expect(branchesOfButtons("prepare(false)")).toEqual([
    [
      { test: SAVED_OK, branch: "else" },
      { test: "!saved", branch: "then" },
    ],
  ]);
});
