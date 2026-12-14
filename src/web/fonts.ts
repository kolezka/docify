import { dirname, join } from "node:path";

// Geist and Geist Mono (SIL OFL 1.1) from the pinned `geist` package, served from our origin so the CSP
// can stay `font-src 'self'`. Its exports hide the font files, so the paths start from an exported module.
const dist = dirname(Bun.resolveSync("geist/font", import.meta.dir));

// The only files under /fonts/. Request paths are looked up here, never joined onto a directory.
export const FONT_FILES: Readonly<Record<string, { file: string; type: string }>> = {
  "/fonts/geist.woff2": { file: join(dist, "fonts/geist-sans/Geist-Variable.woff2"), type: "font/woff2" },
  "/fonts/geist-mono.woff2": { file: join(dist, "fonts/geist-mono/GeistMono-Variable.woff2"), type: "font/woff2" },
  // The OFL asks that the license travel with the fonts.
  "/fonts/LICENSE.txt": { file: join(dist, "../LICENSE.txt"), type: "text/plain; charset=utf-8" },
};
