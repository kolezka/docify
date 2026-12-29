import { openQueryDb } from "./db.ts";
import { writeQmdIndex } from "./qmd.ts";

const [home, snapshot, generation] = Bun.argv.slice(2);
if (!home || !snapshot || !Number.isSafeInteger(Number(generation))) throw new Error("Invalid qmd build arguments");
using db = openQueryDb(home);
const passages = db.query<{ id: string; heading_path: string; text: string }, [number]>(
  "SELECT id, heading_path, text FROM passages WHERE generation_id = ? ORDER BY rowid",
);
// Read persisted passage rows, not source files or any upstream URL.
await writeQmdIndex(snapshot, passages.iterate(Number(generation)));
