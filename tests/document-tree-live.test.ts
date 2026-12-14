import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { uiAssets } from "../src/web/bundle.ts";

// Run the production client against a local DOM, controlled API responses and a fake live socket, without a browser or server.
test("live source updates preserve the document tree until the active generation changes", async () => {
  const win = new Window({ url: "http://localhost/", settings: { enableJavaScriptEvaluation: true } });
  const assets = await uiAssets();
  const script = [...assets].find(([path]) => path.endsWith(".js"))![1];
  let generation = 1, progress = 0, reads = 0, documents = 0;
  const source = () => ({ id: "fixture", library: "fixture", kind: "local", state: "preparing", locator: "/fixture", groups: [], ignore: [], graphIgnore: [], latest: { phase: "collect", progress: `step-${progress}` }, activeGeneration: { id: generation, stats: {}, graphStatus: "skipped" } });
  win.fetch = (async (url: string) => {
    let data: unknown;
    if (url === "/api/session") data = { accounts: false, user: null };
    else if (url === "/api/sources") { reads++; data = [source()]; }
    else if (url === "/api/sources/fixture/documents") { documents++; data = { paths: [`folder/page-${generation}.md`] }; }
    else throw new Error(`Unexpected request: ${url}`);
    return Response.json(data);
  }) as unknown as typeof win.fetch;
  // The page gets source changes over /api/live; the test plays the server.
  class Socket {
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly url: string) { sockets.push(this); }
    send() {}
    close() {}
  }
  const sockets: Socket[] = [];
  (win as unknown as { WebSocket: unknown }).WebSocket = Socket;
  const until = async (predicate: () => boolean) => {
    const deadline = Date.now() + 5000;
    while (!predicate() && Date.now() < deadline) await Bun.sleep(10);
    expect(predicate()).toBe(true);
  };
  // Each frame carries a new source object with new progress text; the test waits until the page shows it.
  const push = async (reset = false) => {
    progress++;
    sockets[0]!.onmessage!({ data: JSON.stringify({ type: "sources", reset, upserts: [source()], removed: [] }) });
    await until(() => win.document.body.textContent.includes(`collect step-${progress}`));
  };
  try {
    win.sessionStorage.setItem("docify-nav", JSON.stringify({ view: "source", sourceId: "fixture" }));
    // The tree is on the source page's Documents tab.
    win.sessionStorage.setItem("docify-source-tab", "documents");
    win.document.body.innerHTML = '<div id="app"></div>';
    win.eval(await script.body.text());
    await until(() => !!win.document.querySelector("details"));
    const folder = win.document.querySelector("details")!;
    folder.open = true;
    expect(sockets.length).toBe(1);
    expect(sockets[0]!.url).toBe("ws://localhost/api/live");
    sockets[0]!.onopen!();
    await push(true);
    for (let i = 0; i < 3; i++) await push();
    expect(reads).toBe(1);
    expect(documents).toBe(1);
    expect(win.document.querySelector("details")).toBe(folder);
    expect(folder.open).toBe(true);
    generation++;
    await push();
    await until(() => win.document.body.textContent.includes("page-2.md"));
    expect(documents).toBe(2);
  } finally { await win.happyDOM.close(); }
}, 15000);
