import type { SourceInfo } from "./api.ts";
import { refusalText } from "./saved-crawl.ts";
import { rowStatus } from "./source-row.ts";

// Same rule as GROUP_RE, MAX_SOURCE_GROUPS and validateGroups in src/core/docify.ts; the server checks again.
export const GROUP_RE = /^[a-z0-9][a-z0-9._-]{0,60}$/;
export const MAX_SOURCE_GROUPS = 20;
export const groupError = (g: string) => `${JSON.stringify(g)} is not a valid group name (lowercase letters, digits, ".", "_" and "-")`;
export const GROUP_RULE = `Lowercase letters, digits, “.”, “_” and “-”, starting with a letter or digit, up to 61 characters. A source can be in at most ${MAX_SOURCE_GROUPS} groups.`;

type Grouped = Pick<SourceInfo, "id" | "groups">;

export function allGroups(list: Grouped[]): string[] {
  return [...new Set(list.flatMap((s) => s.groups))].sort();
}

export function groupMembers<T extends Grouped>(list: T[], group: string): T[] {
  return list.filter((s) => s.groups.includes(group));
}

// Search scope: every source, a group by name, or one prepared source. Group values carry a prefix
// that a source id cannot contain.
export interface ScopeOption {
  value: string;
  label: string;
  trigger: string;
  section: "all" | "groups" | "sources";
  note?: string;
}

export function scopeOptions(list: Pick<SourceInfo, "id" | "groups" | "activeGeneration" | "title">[]): ScopeOption[] {
  const out: ScopeOption[] = [{ value: "", label: "All sources", trigger: "All sources", section: "all" }];
  for (const g of allGroups(list)) {
    const n = groupMembers(list, g).length;
    out.push({ value: `group:${g}`, label: g, trigger: `Group ${g}`, section: "groups", note: `${n} ${n === 1 ? "source" : "sources"}` });
  }
  for (const s of list) if (s.activeGeneration) out.push({ value: s.id, label: s.id, trigger: s.id, section: "sources", note: s.title ?? undefined });
  return out;
}

// What the scope value asks the search for; an unknown group or source falls back to all sources.
export function scopeBody(scope: string, list: Pick<SourceInfo, "id" | "groups" | "activeGeneration">[]): { sources?: string[]; groups?: string[] } {
  if (scope.startsWith("group:")) {
    const g = scope.slice(6);
    return allGroups(list as Grouped[]).includes(g) ? { groups: [g] } : {};
  }
  return list.some((s) => s.id === scope && s.activeGeneration) ? { sources: [scope] } : {};
}

// What Update group (or Retry failed) will do with each member, said before it runs.
export interface PlanRow {
  id: string;
  run: boolean;
  text: string;
  tone: "bad" | "warn" | "muted" | "plain";
  also: string[];
}

// What Retry failed takes: failed and stopped members, as the server does.
export function retryable<T extends Grouped & Pick<SourceInfo, "state">>(list: T[], group: string): T[] {
  return groupMembers(list, group).filter((s) => s.state === "failed" || s.state === "stale");
}

// `waiting` holds the ids in the prepare queue.
export function groupPlan(list: SourceInfo[], group: string, failedOnly: boolean, waiting: ReadonlySet<string> = new Set()): PlanRow[] {
  return (failedOnly ? retryable(list, group) : groupMembers(list, group))
    .map((s) => {
      const also = s.groups.filter((g) => g !== group);
      const st = rowStatus(s, waiting.has(s.id));
      if (st === "preparing") return { id: s.id, run: false, text: "Skipped: already preparing", tone: "muted", also };
      if (st === "waiting") return { id: s.id, run: false, text: "Skipped: already waiting", tone: "muted", also };
      // Same order as the group prepare route and savedCrawlDecision: an unreadable summary (crawl_unreadable), then
      // held pages (crawl_saved), whatever the last prepare did.
      if (s.savedCrawl?.status === "unreadable") return { id: s.id, run: false, text: "Skipped: saved pages cannot be read, see its page", tone: "bad", also };
      if (st === "paused") return { id: s.id, run: false, text: "Skipped: has saved pages, Continue or Start Over on its page", tone: "muted", also };
      if (st === "failed") return { id: s.id, run: true, text: "Will prepare · failed last time", tone: "bad", also };
      if (st === "stale") return { id: s.id, run: true, text: "Will prepare · last update stopped", tone: "warn", also };
      return { id: s.id, run: true, text: "Will prepare", tone: "plain", also };
    });
}

// The server's answer to POST /api/groups/{name}/prepare. A shape this page does not know is reported
// as such (null) instead of as "nothing happened".
export interface GroupOutcome {
  id: string;
  outcome: "queued" | "skipped" | "refused";
  position?: number;
  message?: string;
}
export function parseGroupOutcome(value: unknown): GroupOutcome[] | null {
  const rows = value && typeof value === "object" ? (value as { sources?: unknown }).sources : null;
  if (!Array.isArray(rows)) return null;
  const out: GroupOutcome[] = [];
  for (const r of rows) {
    if (!r || typeof r !== "object") return null;
    const o = r as Record<string, unknown>;
    if (typeof o.id !== "string" || (o.outcome !== "queued" && o.outcome !== "skipped" && o.outcome !== "refused")) return null;
    out.push({ id: o.id, outcome: o.outcome, ...(typeof o.position === "number" ? { position: o.position } : {}), ...(typeof o.error === "string" ? { message: refusalText(typeof o.code === "string" ? o.code : undefined, o.error) } : {}) });
  }
  return out;
}

export function outcomeText(o: GroupOutcome): string {
  if (o.outcome === "queued") return o.position === 1 ? "Queued · runs first" : o.position ? `Queued · ${o.position} in line` : "Queued";
  return o.outcome === "skipped" ? "Skipped" : "Refused";
}

// Group chips editor: suggestions for the typed text, or why it cannot be a group.
export function suggestGroups(all: string[], chosen: string[], typed: string): { add: string[]; create: string | null; error: string | null } {
  const q = typed.trim().toLowerCase();
  if (chosen.length >= MAX_SOURCE_GROUPS) return { add: [], create: null, error: `A source can be in at most ${MAX_SOURCE_GROUPS} groups.` };
  const add = all.filter((g) => !chosen.includes(g) && g.includes(q));
  if (!q || all.includes(q) || chosen.includes(q)) return { add, create: null, error: null };
  return GROUP_RE.test(q) ? { add, create: q, error: null } : { add, create: null, error: groupError(q) };
}

// Adds a group to the chips when it is valid and new; returns the list unchanged otherwise.
export function addGroup(chosen: string[], typed: string): string[] {
  const g = typed.trim().toLowerCase();
  if (!g || chosen.includes(g) || !GROUP_RE.test(g) || chosen.length >= MAX_SOURCE_GROUPS) return chosen;
  return [...chosen, g].sort();
}

// The group list of one source after a rename or removal of a group.
export function renameIn(groups: string[], from: string, to: string | null): string[] {
  return [...new Set(groups.flatMap((g) => (g === from ? (to ? [to] : []) : [g])))].sort();
}
