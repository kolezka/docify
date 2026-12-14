import type { LogEntry } from "../../core/logs.ts";

// A log line as GET /api/logs returns it. Agent requests (`logAgentRequests` on) have kind "agent", source
// "agent" and the fields below; other lines have kind null and none of them.
export type LogRow = LogEntry;

export type LevelFilter = "all" | "warnings" | "errors";
// "all" for every line, "agents" for agent requests only, otherwise one source id.
export type SourceFilter = string;

export interface LogFilter {
  level: LevelFilter;
  source: SourceFilter;
  text: string;
  showAgents: boolean;
}
export const NO_FILTER: LogFilter = { level: "all", source: "all", text: "", showAgents: true };

export const isAgent = (line: LogRow): boolean => line.kind === "agent";

// The server filters (GET /api/logs `source`, `level`, `q`, `kind`). Warnings keep errors too, as a list
// `warn,error`; `fallbackLevel` sends none and leaves the level to `levelMatches`, for a server that takes
// one level only.
export function logQuery(f: LogFilter, fallbackLevel = false): URLSearchParams {
  const p = new URLSearchParams();
  if (f.source === "agents") p.set("kind", "agent");
  else {
    if (f.source !== "all") p.set("source", f.source);
    if (!f.showAgents) p.set("kind", "other");
  }
  if (f.level === "errors") p.set("level", "error");
  else if (f.level === "warnings" && !fallbackLevel) p.set("level", "warn,error");
  const q = f.text.trim();
  if (q) p.set("q", q);
  return p;
}

// The same rules on the client, for lines that arrive live (the live channel is not filtered) and for the
// level fallback.
export function levelMatches(level: LevelFilter, line: LogRow): boolean {
  if (level === "all") return true;
  return level === "warnings" ? line.level !== "info" : line.level === "error";
}

export function lineMatches(f: LogFilter, line: LogRow): boolean {
  if (!levelMatches(f.level, line)) return false;
  const agent = isAgent(line);
  if (f.source === "agents") {
    if (!agent) return false;
  } else {
    if (agent && !f.showAgents) return false;
    if (f.source !== "all" && line.source !== f.source) return false;
  }
  const q = f.text.trim().toLowerCase();
  // As the server's q: text or source, ignoring case.
  return !q || line.text.toLowerCase().includes(q) || line.source.toLowerCase().includes(q);
}

export const filterLog = (lines: LogRow[], f: LogFilter): LogRow[] => lines.filter((l) => lineMatches(f, l));

export function isFiltered(f: LogFilter): boolean {
  return f.level !== "all" || f.source !== "all" || f.text.trim() !== "" || !f.showAgents;
}

// Active filters as removable chips; `clear` is the part of the filter each chip resets.
export function filterChips(f: LogFilter): { label: string; clear: Partial<LogFilter> }[] {
  const chips: { label: string; clear: Partial<LogFilter> }[] = [];
  if (f.level !== "all") chips.push({ label: `Level: ${f.level === "warnings" ? "Warnings" : "Errors"}`, clear: { level: "all" } });
  if (f.source === "agents") chips.push({ label: "Agent requests only", clear: { source: "all" } });
  else if (f.source !== "all") chips.push({ label: `Source: ${f.source}`, clear: { source: "all" } });
  if (!f.showAgents && f.source !== "agents") chips.push({ label: "Agent requests hidden", clear: { showAgents: true } });
  if (f.text.trim()) chips.push({ label: `Text: “${f.text.trim()}”`, clear: { text: "" } });
  return chips;
}

export const tokensText = (tokens: number | undefined): string | null => (typeof tokens === "number" ? tokens.toLocaleString("en-US") : null);

// Paused: the lines that arrived after the view stopped following and pass the filter (live lines are not
// filtered by the server).
export function newSince(lines: LogRow[], lastSeq: number | null, f: LogFilter): number {
  if (lastSeq === null) return 0;
  let n = 0;
  for (let i = lines.length - 1; i >= 0 && lines[i]!.seq > lastSeq; i--) if (lineMatches(f, lines[i]!)) n++;
  return n;
}

// Warning and error counts over the loaded lines that pass the other filters. Only meaningful while no level
// filter is set: the server then sends every level, so the loaded lines hold them all. Null otherwise.
export function levelCounts(lines: LogRow[], f: LogFilter): { warnings: number; errors: number } | null {
  if (f.level !== "all") return null;
  let warnings = 0;
  let errors = 0;
  for (const l of lines) {
    if (!lineMatches(f, l)) continue;
    if (l.level !== "info") warnings++;
    if (l.level === "error") errors++;
  }
  return { warnings, errors };
}

const pad = (n: number) => String(n).padStart(2, "0");
// "Dec 13 13:56:31" in the browser's time zone.
export function logTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toLocaleString("en-US", { month: "short" })} ${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function plainLines(lines: LogRow[], times: boolean): string {
  return lines.map((l) => [times ? logTime(l.ts) : null, l.level.toUpperCase(), isAgent(l) ? `agent ${l.tool ?? ""}`.trim() : l.source, l.text].filter(Boolean).join("  ")).join("\n");
}

// The query and scope of a docs_search line, for Open in Search. The server writes
// `docs_search <query or q1 | q2>[ in <scope>]: <status>, <n> tokens (<client>)`, and a query may contain
// " in " itself, so only a trailing " in " followed by a list of source ids or group:<name> entries counts
// as a scope; a library scope (no "@") reads as part of the query. A structured field in the log would be exact.
// Several queries, several scope entries and clipped summaries are not reopened.
const SCOPE_ENTRY = /^(group:[a-z0-9][a-z0-9._-]*|[^\s,@]+@[^\s,@]+)$/;
export function searchOf(line: Pick<LogRow, "text" | "tool" | "kind">): { query: string; scope: string } | null {
  if (line.kind !== "agent" || line.tool !== "docs_search") return null;
  const m = /^docs_search (.+): [a-z_,]+, \d+ tokens(?: \(.*\))?$/.exec(line.text);
  if (!m) return null;
  const summary = m[1]!;
  // clipText in src/mcp/tools.ts ends a clipped summary with an ellipsis.
  if (summary.endsWith("…") || summary.includes(" | ")) return null;
  const cut = summary.lastIndexOf(" in ");
  const parts = cut > 0 ? summary.slice(cut + 4).split(", ") : [];
  if (!parts.length || !parts.every((p) => SCOPE_ENTRY.test(p))) return { query: summary, scope: "all" };
  const query = summary.slice(0, cut);
  return { query, scope: parts.length === 1 ? parts[0]! : "all" };
}

// One badge per status: a search with several queries reports them joined by commas.
export const statusList = (status: string | undefined): string[] => (status ? [...new Set(status.split(",").map((x) => x.trim()).filter(Boolean))] : []);
