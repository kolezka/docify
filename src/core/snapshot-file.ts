import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { sha256 } from "./hash.ts";

// Snapshot files that nothing opens by line number are stored gzipped, with ".gz" added to the name.
// Stores and backups made before that hold plain files, so every reader accepts both.

const GZ = ".gz";
// One document is bounded by the per-page limit (maxBytesPerPage), far below this.
// A backup is untrusted, so unpacking stops here.
const MAX_CONTENT_BYTES = 1_000_000_000;

// Snapshot file of a document, relative to its generation directory, from the stored absolute path.
export function snapshotRel(snapshotDir: string, file: string): string | null {
  const rel = relative(snapshotDir, file);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

// Writes a snapshot file, gzipped when asked, and returns the path it was written to.
export function writeSnapshotFile(file: string, content: Uint8Array | string, gzip: boolean): string {
  if (!gzip) {
    writeFileSync(file, content);
    return file;
  }
  writeFileSync(file + GZ, gzipSync(content));
  return file + GZ;
}

// The content a stored snapshot file holds, or null when it is not what the database recorded.
// The recorded hash is over the content, so it also tells a gzipped file from a plain one named "*.gz".
export function snapshotContent(name: string, stored: Uint8Array<ArrayBuffer>, sha: string, maxBytes = MAX_CONTENT_BYTES): Uint8Array<ArrayBuffer> | null {
  if (stored.byteLength > maxBytes) return null;
  if (name.endsWith(GZ)) {
    let content: Uint8Array<ArrayBuffer> | null = null;
    try {
      content = gunzipSync(stored, { maxOutputLength: maxBytes });
    } catch {
      // Not gzip, or damaged: the plain comparison below decides.
    }
    if (content && sha256(content) === sha) return content;
  }
  return sha256(stored) === sha ? stored : null;
}

export function readSnapshotFile(file: string, sha: string): Uint8Array<ArrayBuffer> | null {
  return snapshotContent(file, readFileSync(file), sha);
}

// The normalized Markdown of a document, read only from this store's generation directory
// (base = <home>/snapshots/<source>/<generation>), or null when it is missing, damaged, or would
// resolve outside the normalized directory. `rel` comes from the recorded path, never the path itself,
// so a moved store still works and a stale absolute path is never opened. The gzipped and the plain
// name are both tried; the hash decides which content is the recorded one.
// Line reads stop here, before reading and while inflating; larger documents read as unavailable.
export const MAX_NORMALIZED_BYTES = 8 * 1024 * 1024;

function within(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

// Read at most maxBytes + 1 from an already-resolved regular file. The extra byte detects growth
// after fstat without allowing a file that changed concurrently to allocate an unbounded buffer.
function readBounded(file: string, maxBytes: number): Uint8Array<ArrayBuffer> | null {
  let fd: number;
  try {
    const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
    fd = openSync(file, flags);
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const stored = new Uint8Array(stat.size + 1);
    let length = 0;
    while (length < stored.byteLength) {
      const count = readSync(fd, stored, length, stored.byteLength - length, null);
      if (!count) break;
      length += count;
      if (length > stat.size) return null;
    }
    return length === stat.size ? stored.subarray(0, length) : null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

// The normalized Markdown of a document, read only from its configured snapshots root.
// `base` is <home>/snapshots/<source>/<generation>; `rel` comes from the recorded path,
// never the path itself, so a moved store still works and a stale absolute path is never opened.
// Both the gzipped and legacy plain name are tried; the hash decides which content is recorded.
export function readNormalizedSnapshot(snapshotsRoot: string, base: string, rel: string, sha: string): Uint8Array<ArrayBuffer> | null {
  const parts = rel.split("/");
  if (parts[0] !== "normalized" || parts.length < 2 || parts.some((p) => !p || p === "." || p === "..")) return null;
  const storePath = resolve(snapshotsRoot);
  const generationPath = resolve(base);
  let root: string;
  try {
    const home = realpathSync(dirname(storePath));
    const store = realpathSync(storePath);
    const source = realpathSync(dirname(generationPath));
    const generation = realpathSync(generationPath);
    root = realpathSync(join(generationPath, "normalized"));
    if (![home, store, source, generation, root].every((path) => statSync(path).isDirectory())) return null;
    if (!within(home, store) || !within(store, source) || !within(source, generation) || !within(generation, root)) return null;
  } catch {
    return null;
  }
  const names = rel.endsWith(GZ) ? [rel, rel.slice(0, -GZ.length)] : [rel, rel + GZ];
  for (const name of names) {
    try {
      const real = realpathSync(join(generationPath, ...name.split("/")));
      if (!within(root, real)) continue;
      const stored = readBounded(real, MAX_NORMALIZED_BYTES);
      if (!stored) continue;
      const content = snapshotContent(name, stored, sha, MAX_NORMALIZED_BYTES);
      if (content) return content;
    } catch {
      // Missing or unreadable: try the other name.
    }
  }
  return null;
}
