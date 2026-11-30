import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/core/db.ts";

describe("store schema", () => {
  // With foreign_keys on, deleting a parent row looks up its children; without an index that
  // starts with the child column, every deleted row scans the whole child table. Recovery of a
  // large interrupted generation then blocked server start for many minutes.
  test("every foreign key column leads an index on its table", () => {
    const home = mkdtempSync(join(tmpdir(), "docify-schema-"));
    const db = openDb(home);
    try {
      const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all();
      const missing: string[] = [];
      for (const { name } of tables) {
        const fks = db.query<{ from: string; table: string }, []>(`SELECT "from", "table" FROM pragma_foreign_key_list('${name}')`).all();
        if (!fks.length) continue;
        const leading = new Set(
          db.query<{ name: string }, []>(`SELECT name FROM pragma_index_list('${name}')`).all().map(
            (idx) => db.query<{ name: string }, []>(`SELECT name FROM pragma_index_info('${idx.name}') WHERE seqno = 0`).get()?.name,
          ),
        );
        // An INTEGER PRIMARY KEY is the rowid and needs no separate index.
        const rowidAlias = db.query<{ name: string }, []>(`SELECT name FROM pragma_table_info('${name}') WHERE pk = 1 AND upper(type) = 'INTEGER'`).all();
        if (rowidAlias.length === 1 && db.query<{ n: number }, []>(`SELECT count(*) n FROM pragma_table_info('${name}') WHERE pk > 0`).get()!.n === 1) leading.add(rowidAlias[0]!.name);
        for (const fk of fks) if (!leading.has(fk.from)) missing.push(`${name}.${fk.from} -> ${fk.table}`);
      }
      expect(missing).toEqual([]);
    } finally {
      db.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
