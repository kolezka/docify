import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "2.9.0";
const INDEX = `qmd-${VERSION}.sqlite`;
const COLLECTION = "passages";
const PASSAGE_ID = /^p_[a-f0-9]{20}$/;

interface Indexer {
  update(): Promise<{ indexed: number }>;
  close(): Promise<void>;
}

type SearchFTS = (db: Database, query: string, limit: number) => { filepath: string; score: number }[];
type CreateStore = (options: {
  dbPath: string;
  config: { collections: Record<string, { path: string; pattern: string }> };
}) => Promise<Indexer>;

export type QmdSearch = (snapshot: string, query: string, limit: number) => string[];

let runtime: Promise<{ createStore: CreateStore; searchFTS: SearchFTS }> | undefined;
function qmdRuntime(): NonNullable<typeof runtime> {
  return runtime ??= (async () => {
    const entry = new URL(import.meta.resolve("@tobilu/qmd"));
    const manifest = await Bun.file(new URL("../package.json", entry)).json();
    if (manifest.version !== VERSION) throw new Error(`Docify requires @tobilu/qmd@${VERSION}`);
    const { createStore } = await import(entry.href);
    // The pinned SDK opens its database read/write even for searchLex(). Reuse that
    // method's ranker with our read-only handle instead of opening a writable Store.
    const { searchFTS } = await import(new URL("./store.js", entry).href);
    if (typeof createStore !== "function" || typeof searchFTS !== "function") throw new Error("incompatible qmd SDK");
    return { createStore, searchFTS };
  })().catch((err) => {
    runtime = undefined;
    throw err;
  });
}

export function hasQmdIndex(snapshot: string): boolean {
  return existsSync(join(snapshot, INDEX));
}

export function publishQmdIndex(stagingSnapshot: string, activeSnapshot: string): void {
  renameSync(join(stagingSnapshot, INDEX), join(activeSnapshot, INDEX));
}

export async function buildQmdIndex(home: string, snapshot: string, generation: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  // The SDK's file scan and SQLite export are synchronous; keep the prepare lease and cancellation responsive.
  const proc = Bun.spawn([process.execPath, fileURLToPath(new URL("./qmd-build.ts", import.meta.url)), home, snapshot, String(generation)], {
    stdin: "ignore", stdout: "ignore", stderr: "ignore", signal, killSignal: "SIGKILL",
  });
  const status = await proc.exited;
  signal?.throwIfAborted();
  if (status !== 0 || !hasQmdIndex(snapshot)) throw new Error("qmd index build failed");
}

export async function writeQmdIndex(snapshot: string, passages: Iterable<{ id: string; heading_path: string; text: string }>): Promise<void> {
  const { createStore } = await qmdRuntime();
  const dir = mkdtempSync(join(snapshot, ".qmd-"));
  try {
    const corpus = resolve(dir, "corpus");
    mkdirSync(corpus);
    let count = 0;
    for (const p of passages) {
      if (!PASSAGE_ID.test(p.id)) throw new Error("invalid passage ID");
      // Start with a synthetic heading so qmd does not interpret passage text as front matter.
      const heading = (JSON.parse(p.heading_path) as string[]).join(" > ").replace(/\s+/gu, " ").trim();
      await Bun.write(join(corpus, `${p.id}.md`), `# ${heading}\n\n${p.text}`, { createPath: false });
      count++;
    }
    const dbPath = join(dir, INDEX);
    const store = await createStore({ dbPath, config: { collections: { [COLLECTION]: { path: corpus, pattern: "*.md" } } } });
    try {
      const { indexed } = await store.update();
      if (indexed !== count) throw new Error(`qmd indexed ${indexed} of ${count} passages`);
    } finally {
      await store.close();
    }
    // Export a standalone artifact instead of publishing qmd's WAL database and sidecars.
    const sealed = join(dir, "sealed.sqlite");
    {
      using db = new Database(dbPath, { readonly: true });
      db.query("VACUUM INTO ?").run(sealed);
    }
    chmodSync(sealed, 0o600);
    renameSync(sealed, join(snapshot, INDEX));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function loadQmdSearch(): Promise<QmdSearch> {
  const { searchFTS } = await qmdRuntime();
  return (snapshot, query, limit) => {
    using db = new Database(join(snapshot, INDEX), { readonly: true });
    return searchFTS(db, query, limit).map(({ filepath, score }) => {
      const id = /^qmd:\/\/passages\/(p_[a-f0-9]{20})\.md$/.exec(filepath)?.[1];
      if (!id || !Number.isFinite(score)) throw new Error("invalid qmd hit");
      return id;
    });
  };
}
