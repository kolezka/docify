import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { MAX_NORMALIZED_BYTES, readNormalizedSnapshot } from "../src/core/snapshot-file.ts";
import { sha256 } from "../src/core/hash.ts";

const temp = () => mkdtempSync(join(tmpdir(), "docify-normalized-reader-"));

function fixture(root: string) {
  const home = join(root, "home");
  const snapshotsRoot = join(home, "snapshots");
  const base = join(snapshotsRoot, "lib@1", "1");
  mkdirSync(join(base, "normalized"), { recursive: true });
  return { home, snapshotsRoot, base };
}

function writeNormalized(base: string, rel: string, content: Uint8Array, compressed = false) {
  const file = join(base, ...rel.split("/"));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, compressed ? gzipSync(content) : content);
  return { rel, sha: sha256(content) };
}

test("reads legacy plain normalized snapshots", () => {
  const root = temp();
  try {
    const { snapshotsRoot, base } = fixture(root);
    const content = Buffer.from("# Legacy\n\nplain normalized text\n");
    const { rel, sha } = writeNormalized(base, "normalized/guide.md", content);
    expect(readNormalizedSnapshot(snapshotsRoot, base, rel, sha)).toEqual(content);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reads gzipped normalized snapshots", () => {
  const root = temp();
  try {
    const { snapshotsRoot, base } = fixture(root);
    const content = Buffer.from("# Compressed\n\nnormalized text\n");
    const { rel, sha } = writeNormalized(base, "normalized/guide.md.gz", content, true);
    expect(readNormalizedSnapshot(snapshotsRoot, base, rel, sha)).toEqual(content);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reads moved stores and a symlinked home through the configured snapshots root", () => {
  const root = temp();
  try {
    const oldHome = join(root, "old-home");
    const oldSnapshots = join(oldHome, "snapshots");
    const oldBase = join(oldSnapshots, "lib@1", "1");
    mkdirSync(join(oldBase, "normalized"), { recursive: true });
    const content = Buffer.from("moved normalized content\n");
    const { rel, sha } = writeNormalized(oldBase, "normalized/guide.md", content);

    const movedHome = join(root, "moved-home");
    renameSync(oldHome, movedHome);
    const movedSnapshots = join(movedHome, "snapshots");
    const movedBase = join(movedSnapshots, "lib@1", "1");
    expect(readNormalizedSnapshot(movedSnapshots, movedBase, rel, sha)).toEqual(content);

    const homeAlias = join(root, "home-alias");
    symlinkSync(movedHome, homeAlias, "dir");
    expect(readNormalizedSnapshot(join(homeAlias, "snapshots"), join(homeAlias, "snapshots", "lib@1", "1"), rel, sha)).toEqual(content);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects snapshots, source, generation, normalized, and file symlinks that escape the store", () => {
  const content = Buffer.from("same bytes outside the store\n");
  const sha = sha256(content);
  for (const component of ["snapshots", "source", "generation", "normalized", "file"] as const) {
    const root = temp();
    try {
      const home = join(root, "home");
      const snapshotsRoot = join(home, "snapshots");
      const source = join(snapshotsRoot, "lib@1");
      const base = join(source, "1");
      const outside = join(root, "outside");
      const outsideFile = join(outside, "normalized", "guide.md");
      mkdirSync(home, { recursive: true });

      if (component === "snapshots") {
        mkdirSync(dirname(outsideFile), { recursive: true });
        writeFileSync(outsideFile, content);
        symlinkSync(outside, snapshotsRoot, "dir");
      } else {
        mkdirSync(snapshotsRoot, { recursive: true });
        if (component === "source") {
          mkdirSync(dirname(join(outside, "1", "normalized", "guide.md")), { recursive: true });
          writeFileSync(join(outside, "1", "normalized", "guide.md"), content);
          symlinkSync(outside, source, "dir");
        } else if (component === "generation") {
          mkdirSync(dirname(outsideFile), { recursive: true });
          writeFileSync(outsideFile, content);
          mkdirSync(source, { recursive: true });
          symlinkSync(outside, base, "dir");
        } else if (component === "normalized") {
          mkdirSync(dirname(outsideFile), { recursive: true });
          writeFileSync(outsideFile, content);
          mkdirSync(base, { recursive: true });
          symlinkSync(join(outside, "normalized"), join(base, "normalized"), "dir");
        } else {
          mkdirSync(join(base, "normalized"), { recursive: true });
          mkdirSync(dirname(outsideFile), { recursive: true });
          writeFileSync(outsideFile, content);
          symlinkSync(outsideFile, join(base, "normalized", "guide.md"));
        }
      }

      expect(readNormalizedSnapshot(snapshotsRoot, base, "normalized/guide.md", sha), component).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("refuses missing, broken, directory, and hash-mismatched normalized files", () => {
  const root = temp();
  try {
    const { snapshotsRoot, base } = fixture(root);
    const missingSha = sha256(Buffer.from("content"));
    expect(readNormalizedSnapshot(snapshotsRoot, base, "normalized/missing.md", missingSha)).toBeNull();

    const broken = join(base, "normalized", "broken.md");
    symlinkSync(join(root, "does-not-exist"), broken);
    expect(readNormalizedSnapshot(snapshotsRoot, base, "normalized/broken.md", missingSha)).toBeNull();

    mkdirSync(join(base, "normalized", "directory.md"));
    expect(readNormalizedSnapshot(snapshotsRoot, base, "normalized/directory.md", missingSha)).toBeNull();

    const { rel, sha } = writeNormalized(base, "normalized/changed.md", Buffer.from("actual"));
    expect(readNormalizedSnapshot(snapshotsRoot, base, rel, sha256(Buffer.from("different")))).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("enforces the 8 MiB stored-byte cap before reading and the decoded-byte cap while inflating", () => {
  const root = temp();
  try {
    const { snapshotsRoot, base } = fixture(root);
    const oversizedPlain = join(base, "normalized", "large.md");
    writeFileSync(oversizedPlain, "");
    truncateSync(oversizedPlain, MAX_NORMALIZED_BYTES + 1);
    expect(readNormalizedSnapshot(snapshotsRoot, base, "normalized/large.md", sha256(Buffer.from("large")))).toBeNull();

    const oversizedStoredGzip = join(base, "normalized", "large.md.gz");
    writeFileSync(oversizedStoredGzip, "");
    truncateSync(oversizedStoredGzip, MAX_NORMALIZED_BYTES + 1);
    expect(readNormalizedSnapshot(snapshotsRoot, base, "normalized/large.md.gz", sha256(Buffer.from("small")))).toBeNull();

    const expanded = Buffer.alloc(MAX_NORMALIZED_BYTES + 1, 0x61);
    const compressed = gzipSync(expanded);
    expect(compressed.byteLength).toBeLessThan(MAX_NORMALIZED_BYTES);
    writeFileSync(join(base, "normalized", "bomb.md.gz"), compressed);
    expect(readNormalizedSnapshot(snapshotsRoot, base, "normalized/bomb.md.gz", sha256(expanded))).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
