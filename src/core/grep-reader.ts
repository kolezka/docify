import { Database } from "bun:sqlite";
import { join } from "node:path";
import type { DocifyConfig } from "./config.ts";
import { SCHEMA_VERSION } from "./db.ts";
import { Docify, DocifyError } from "./docify.ts";
import { grep, GrepInputError, type GrepInput, type GrepResult } from "./grep.ts";

// The normal store opener creates schema and changes permissions. Queries must
// instead validate what is already there and must never repair or create it.
export function openGrepDatabase(home: string): Database {
  let db: Database | undefined;
  try {
    db = new Database(join(home, "docify.sqlite"), { readonly: true, strict: true });
    const version = db.query<{ value: string }, []>("SELECT value FROM meta WHERE key='schema_version'").get();
    if (version?.value !== String(SCHEMA_VERSION)) throw new DocifyError("unavailable", "Prepared store has an incompatible schema");
    return db;
  } catch (e) {
    db?.close();
    if (e instanceof DocifyError) throw e;
    throw new DocifyError("unavailable", "Cannot read prepared store; check that a compatible store already exists");
  }
}

export function grepReadOnly(config: DocifyConfig, input: GrepInput): GrepResult {
  using db = openGrepDatabase(config.home);
  try {
    return grep({ db, config, listSourceRows: Docify.prototype.listSourceRows,
      generations: Docify.prototype.generations, getGeneration: Docify.prototype.getGeneration }, input);
  } catch (e) {
    if (e instanceof GrepInputError) throw e;
    throw new DocifyError("unavailable", "Prepared snapshot scan failed");
  }
}
