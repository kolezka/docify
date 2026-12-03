import { DocifyError } from "./docify.ts";

export function validatePathGlobs(globs?: string[]): void {
  if (globs === undefined) return;
  const invalid = (message: string) => new DocifyError("invalid_input", message, "pathGlobs");
  if (!Array.isArray(globs) || globs.length < 1 || globs.length > 8) throw invalid("pathGlobs expects 1 to 8 patterns");
  for (const g of globs) {
    if (typeof g !== "string" || !g || Buffer.byteLength(g) > 256) throw invalid("Each path glob must be 1 to 256 UTF-8 bytes");
    if (/[\u0000-\u001f\u007f\\{}\[\]]/.test(g) || g.startsWith("!") || /^[a-z]:\//i.test(g)) throw invalid("Unsupported path glob syntax");
    const segments = g.split("/");
    if (segments.some(s => !s || s === "." || s === ".." || (s.includes("**") && s !== "**"))) throw invalid("Use relative path segments; ** must be a whole segment");
  }
}

// Last-star wildcard matching: retries consume one code point, not exponential combinations.
function segmentMatches(segment: string, pattern: string): boolean {
  if (!pattern.includes("*") && !pattern.includes("?")) return segment === pattern;
  const chars = Array.from(segment), tokens = Array.from(pattern);
  let c = 0, t = 0, star = -1, retry = 0;
  while (c < chars.length) {
    if (tokens[t] === "*") { star = t++; retry = c; }
    else if (tokens[t] === "?" || tokens[t] === chars[c]) { t++; c++; }
    else if (star >= 0) { t = star + 1; c = ++retry; }
    else return false;
  }
  while (tokens[t] === "*") t++;
  return t === tokens.length;
}

function globMatches(path: string, glob: string): boolean {
  if (!glob.includes("/")) return segmentMatches(path.slice(path.lastIndexOf("/") + 1), glob);
  const parts = path.split("/"), pattern = glob.split("/");
  // Same last-star algorithm at segment granularity: ** consumes zero or more segments.
  let d = 0, p = 0, star = -1, retry = 0;
  while (d < parts.length) {
    if (pattern[p] === "**") { star = p++; retry = d; }
    else if (pattern[p] !== undefined && segmentMatches(parts[d]!, pattern[p]!)) { d++; p++; }
    else if (star >= 0) { p = star + 1; d = ++retry; }
    else return false;
  }
  while (pattern[p] === "**") p++;
  return p === pattern.length;
}

// Validate once at the request boundary, not once per document.
export function matchesPath(path: string, prefix?: string, globs?: string[]): boolean {
  return (!prefix || path.startsWith(prefix)) && (!globs || globs.some(glob => globMatches(path, glob)));
}
