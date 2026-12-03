// bun scripts/grep-bench.ts [--sizes 800,2000] [--cold 5] [--warm 12]
// JSONL. No configured stores or remote models. Cold = first query in a fresh Bun
// process, excluding startup; the OS page cache is NOT flushed. Warm = same process.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import { Docify } from "../src/core/docify.ts";
import { grep, type GrepInput } from "../src/core/grep.ts";
import { embedServer } from "../tests/helpers/crawl-site.ts";

const source = "bench@1", ids = [source];
const pad = (n: number) => String(n).padStart(4, "0");
const pagePath = (i: number) => `bucket-${pad(Math.floor(i / 10))}/page-${pad(i)}.md`;
const body = (i: number, n: number) => `# Page ${i}\n\nThis is a small normalized settings reference for page ${i}.\n${i === 0 ? "EARLY_KEY" : i === n-1 ? "LATE_KEY" : "ordinary setting"}\n${i % 64 === 0 ? "SPARSE_KEY" : "ordinary value"}\n`;
const cases = ["early", "late", "miss", "broad", "narrow"] as const;
type Case = typeof cases[number];
function input(which: Case): GrepInput {
  const pattern = { early: "EARLY_KEY", late: "LATE_KEY", miss: "ABSENT_KEY", broad: "SPARSE_KEY", narrow: "SPARSE_KEY" }[which];
  const pathGlobs = which === "broad" ? ["**/*.md"] : which === "narrow" ? ["bucket-0000/*.md"] : undefined;
  return { sources: ids, pattern, pathGlobs, maxMatches: 10, maxTokens: 2000, contextLines: 0 };
}
function reference(which: Case, n: number) {
  const needle = input(which).pattern;
  const result: string[] = [];
  for (let i = 0; i < n; ++i) {
    if (which === "narrow" && i >= 10) continue;
    body(i, n).split("\n").forEach((line, j) => { if (line.includes(needle)) result.push(`${pagePath(i)}:${j+1}`); });
  }
  return result;
}
function scan(d: Docify, n: number, which: Case) {
  const args = input(which), expected = reference(which, n), hits: string[] = [], pages: number[] = [];
  let cursor: string | undefined, files = 0, examined = 0, bytes = 0, firstHitMs: number | null = null;
  const seen = new Set<string>();
  const start = performance.now();
  do {
    const t = performance.now();
    const r = grep(d, { ...args, cursor });
    pages.push(performance.now() - t);
    assert(["ok", "partial", "no_match"].includes(r.status), r.text);
    if (r.cursor) { assert(!seen.has(r.cursor), "cursor repeated"); seen.add(r.cursor); }
    if (r.hits.length && firstHitMs === null) firstHitMs = performance.now() - start;
    for (const h of r.hits) { assert.equal(h.source, source); hits.push(`${h.path}:${h.line}`); }
    examined += r.coverage.filesExamined; files += r.coverage.filesRead; bytes += r.coverage.decodedBytes;
    cursor = r.cursor ?? undefined;
    if (!cursor) { assert(r.coverage.complete, r.text); assert.equal(r.status, expected.length ? "ok" : "no_match", r.text); }
    assert(pages.length <= n + 2, "cursor failed to make progress");
  } while (cursor);
  const ms = performance.now() - start;
  assert.deepEqual(hits, expected, `${which}: reference mismatch`);
  return { ms, firstHitMs, maxPageMs: Math.max(...pages), calls: pages.length, examined, files, bytes, hits: hits.length };
}
const p95 = (xs: number[]) => +xs.toSorted((a,b) => a-b)[Math.ceil(0.95*xs.length)-1]!.toFixed(2);
function positive(s: string) { const n = Number(s); assert(Number.isSafeInteger(n) && n > 0, `invalid positive integer ${s}`); return n; }

async function prepare(home: string, dir: string, n: number, plain: boolean) {
  const embed = embedServer();
  const d = new Docify({ home, ...embed.config });
  try {
    writeFileSync(join(home, "config.json"), JSON.stringify(embed.config));
    for (let i = 0; i < n; ++i) {
      const path = join(dir, pagePath(i)); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body(i,n));
    }
    d.addSource({ library: "bench", version: "1", kind: "local", locator: dir });
    const gen = await d.prepare(source, { graph: false });
    const rows = d.db.query<{ id: number; path: string; normalized_file: string }, [number]>("SELECT id,path,normalized_file FROM documents WHERE generation_id=? ORDER BY path").all(gen.generationId);
    assert.equal(rows.length, n);
    let storedBytes = 0, normalizedBytes = 0;
    for (const [i, row] of rows.entries()) {
      const gz = readFileSync(row.normalized_file), data = gunzipSync(gz);
      assert.equal(row.path, pagePath(i)); assert.equal(data.toString(), body(i,n));
      assert(row.normalized_file.startsWith(join(home,"snapshots")+"/") && row.normalized_file.endsWith(".gz"));
      if (plain) {
        const path = row.normalized_file.slice(0,-3); writeFileSync(path,data); rmSync(row.normalized_file);
        d.db.run("UPDATE documents SET normalized_file=? WHERE id=?", [path,row.id]);
      }
      normalizedBytes += data.length; storedBytes += plain ? data.length : gz.length;
    }
    return { storedBytes, normalizedBytes };
  } finally { d.close(); embed.stop(); }
}

// This requester runs in its own process so server-loop delays also delay the measured reply.
async function httpProbe(url: string, token: string, reps: number) {
  let id = 0;
  async function rpc(name: string, args: Record<string, unknown>) {
    const response = await fetch(url, { method: "POST", headers: { "content-type":"application/json", accept:"application/json, text/event-stream", authorization:`Bearer ${token}` }, body: JSON.stringify({ jsonrpc:"2.0", id:++id, method:"tools/call", params:{ name, arguments:args } }) });
    assert.equal(response.status,200);
    const obj = await response.json() as { result?: { isError?: boolean; content: { text: string }[] } };
    assert(obj.result && !obj.result.isError, JSON.stringify(obj));
    return obj.result.content[0]!.text;
  }
  const light = async () => { const t = performance.now(); assert((await rpc("docs_sources", { query:"bench" })).includes(source)); return performance.now()-t; };
  const miss = async () => { const text = await rpc("docs_grep", { sources:ids, pattern:"ABSENT_KEY" }); assert.match(text, /^status: (partial|no_match)\b/m); };
  await light(); await miss();
  const idle: number[] = [], paired: number[] = [], heavy: number[] = [], overlapped: number[] = [];
  for (let i=0; i<reps; ++i) {
    idle.push(await light());
    let pending = true;
    const t = performance.now();
    const scan = miss().finally(() => { pending = false; heavy.push(performance.now()-t); });
    await Bun.sleep(1); // let grep reach the server first; don't count a reply sent after it finished
    if (pending) { const ms = await light(); paired.push(ms); if (pending) overlapped.push(ms); }
    await scan;
  }
  assert(paired.length, "no requests paired; increase corpus size");
  return { grepP95Ms:p95(heavy), idleP95Ms:p95(idle), pairedP95Ms:p95(paired), paired:paired.length, lightFinishedBeforeGrep:overlapped.length, reps };
}
async function child(args: string[]) {
  const proc = Bun.spawn([process.execPath, import.meta.filename, ...args], { stdout:"pipe", stderr:"inherit" });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(),proc.exited]);
  assert.equal(code,0); return JSON.parse(out);
}
const args = Bun.argv.slice(2);
if (args[0] === "--first") {
  const d = new Docify({ home: args[1]! });
  try { console.log(JSON.stringify(scan(d, positive(args[2]!), args[3] as Case))); } finally { d.close(); }
} else if (args[0] === "--probe") {
  console.log(JSON.stringify(await httpProbe(args[1]!, args[2]!, positive(args[3]!))));
} else {
  const { values } = parseArgs({ args, options:{ sizes:{ type:"string", default:"800,2000" }, cold:{ type:"string", default:"5" }, warm:{ type:"string", default:"12" } } });
  const sizes = values.sizes!.split(",").map(positive), cold = positive(values.cold!), warm = positive(values.warm!);
  const tmp = mkdtempSync(join(tmpdir(),"docify-grep-bench-"));
  try {
    for (const n of sizes) for (const format of ["plain", "gzip"]) {
      const home = join(tmp,`${n}-${format}`), dir = join(tmp,`input-${n}`);
      const size = await prepare(home,dir,n,format === "plain");
      const d = new Docify({ home });
      try {
        for (const which of cases) {
          const first: number[] = [];
          for (let i=0; i<cold; ++i) first.push((await child(["--first",home,String(n),which])).ms);
          scan(d,n,which); // warm up the query before taking warm samples
          const runs = Array.from({length:warm}, () => scan(d,n,which));
          const last = runs.at(-1)!;
          console.log(JSON.stringify({ n,format,which,...size,cold,warm,coldP95Ms:p95(first),warmP95Ms:p95(runs.map(r=>r.ms)),firstHitWarmP95Ms:last.firstHitMs === null ? null : p95(runs.map(r=>r.firstHitMs!)),maxPageWarmP95Ms:p95(runs.map(r=>r.maxPageMs)),calls:[Math.min(...runs.map(r=>r.calls)), Math.max(...runs.map(r=>r.calls))],examined:last.examined,files:last.files,bytes:last.bytes,hits:last.hits }));
        }
        if (n === Math.max(...sizes)) {
          const { startServer } = await import("../src/web/server.ts");
          const token = crypto.randomUUID(), roomy = { limit:10_000,windowMs:60_000 };
          const server = await startServer(0, { host:"127.0.0.1", project:tmp, docify:d, quiet:true, token:crypto.randomUUID(), mcpClients:[{name:"bench",token}], mcpClientRate:roomy, mcpIpRate:roomy });
          try { console.log(JSON.stringify({ n,format,http:await child(["--probe",`http://127.0.0.1:${server.port}/mcp`,token,String(Math.max(20,warm))]) })); }
          finally { server.stop(true); }
        }
      } finally { d.close(); }
    }
  } finally { rmSync(tmp,{recursive:true,force:true}); }
}
