import type { LogEntry } from "../../core/logs.ts";

// A log line as the page reads it. Agent request lines carry the optional fields the server adds when
// it records MCP calls (`logAgentRequests`); older servers send none of them, and then nothing is an agent line.
export type LogRow = LogEntry & {
  kind?: string;
  tool?: string;
  status?: string;
  tokens?: number | { used: number; max?: number | null } | string | null;
  client?: string | null;
  hasResponse?: boolean;
};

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

// Warnings keep errors too: both need attention.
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
  if (!q) return true;
  return line.text.toLowerCase().includes(q) || line.source.toLowerCase().includes(q) || (line.tool ?? "").toLowerCase().includes(q) || (line.client ?? "").toLowerCase().includes(q);
}

export const filterLog = (lines: LogRow[], f: LogFilter): LogRow[] => lines.filter((l) => lineMatches(f, l));

export function isFiltered(f: LogFilter): boolean {
  return f.level !== "all" || f.source !== "all" || f.text.trim() !== "" || !f.showAgents;
}

// Counts for the level segment, over the lines the source and text filters leave.
export function levelCounts(lines: LogRow[], f: LogFilter): { warnings: number; errors: number } {
  const rest = { ...f, level: "all" as const };
  let warnings = 0;
  let errors = 0;
  for (const l of lines) {
    if (!lineMatches(rest, l)) continue;
    if (l.level !== "info") warnings++;
    if (l.level === "error") errors++;
  }
  return { warnings, errors };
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

// The sources named in the log, for the source picker; agent lines are listed under Agent requests instead.
export function logSources(lines: LogRow[]): { sources: string[]; agents: number } {
  const set = new Set<string>();
  let agents = 0;
  for (const l of lines) {
    if (isAgent(l)) agents++;
    else set.add(l.source);
  }
  return { sources: [...set].sort(), agents };
}

export function tokensText(tokens: LogRow["tokens"]): string | null {
  if (tokens === null || tokens === undefined) return null;
  if (typeof tokens === "number") return tokens.toLocaleString("en-US");
  if (typeof tokens === "string") return tokens;
  return typeof tokens.max === "number" ? `${tokens.used.toLocaleString("en-US")} / ${tokens.max.toLocaleString("en-US")}` : tokens.used.toLocaleString("en-US");
}

// Paused: the lines that arrived after the view stopped following.
export function newSince(lines: LogRow[], lastSeq: number | null, f: LogFilter): number {
  if (lastSeq === null) return 0;
  let n = 0;
  for (let i = lines.length - 1; i >= 0 && lines[i]!.seq > lastSeq; i--) if (lineMatches(f, lines[i]!)) n++;
  return n;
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
