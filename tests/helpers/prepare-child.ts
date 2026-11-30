// Child process used by process tests.
// argv: <home> <source-id> <mode> [docs-dir | embed-url]
//   hang:      prepare and block forever at the embed phase (parent kills it)
//   alternate: rewrite the source between two versions and re-prepare in a loop
//   crawl:     crawl the fake site of 8 pages and block forever when page p4 is asked for (parent kills it)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { newDocify, fakeGraph } from "../helpers.ts";
import { chain, fakeSite, SITE } from "./crawl-site.ts";

const [home, id, mode, dir] = Bun.argv.slice(2);
// No embedding model on disk is needed: the crawl child embeds through the parent's fake server.
const embedding = { embeddingProvider: "ollama", embeddingUrl: dir, embeddingModel: "test", embeddingDims: 4, embeddingQueryPrefix: "" };
const d = newDocify(home!, mode === "crawl" ? embedding : {});

if (mode === "hang") {
  await d.prepare(id!, {
    graphRunner: fakeGraph,
    force: true,
    onPhase: async (phase) => {
      if (phase === "embed") {
        console.log("HANGING");
        await new Promise(() => {});
      }
    },
  });
} else if (mode === "alternate") {
  for (let i = 0; i < 6; i++) {
    const marker = i % 2 === 0 ? "AMARKER" : "BMARKER";
    writeFileSync(join(dir!, "a.md"), `# Doc\n\n## Heron section\n\nHeron ${marker} herons wade in shallow water.\n\n## Crane section\n\nCrane ${marker} cranes fly high.\n`);
    await d.prepare(id!, { graphRunner: fakeGraph });
    console.log(`PREPARED ${marker}`);
  }
} else if (mode === "crawl") {
  const site = fakeSite(chain(8));
  site.before(async (url) => {
    if (url !== SITE + "p4") return;
    console.log("HANGING");
    await new Promise(() => {});
  });
  await d.prepare(id!, { graph: false, fetcher: site.fetcher });
}
d.close();
