import type { SourceInfo } from "./api.ts";
import { fraction } from "./format.ts";
import { isPaused, pagesText } from "./saved-crawl.ts";
import type { RowStatus } from "./sidebar-groups.ts";
import type { ChipTone } from "./ui.ts";

type Row = Pick<SourceInfo, "state" | "savedCrawl" | "latest" | "activeGeneration">;

// What a running preparation has done, for the sidebar row and the page. The server's progress text as it
// is; a crawl reports none while it collects, so the saved crawl summary gives the pages kept so far.
export function progressLine(s: Pick<SourceInfo, "latest" | "savedCrawl">): string {
  const phase = s.latest?.phase ?? "";
  if (s.latest?.progress) return [phase, s.latest.progress].filter(Boolean).join(" ");
  if (phase === "collect" && s.savedCrawl?.status === "ok") return `collect · ${pagesText(s.savedCrawl.pages)} fetched`;
  return phase ? `${phase} starting` : "Starting";
}

// The sidebar's reading of a source. `waiting` comes from the prepare queue (GET /api/queue), not from
// the source's own state: a queued source is not preparing yet.
export function rowStatus(s: Row, waiting = false): RowStatus {
  if (s.state !== "preparing" && waiting) return "waiting";
  if (isPaused(s)) return "paused";
  return s.state;
}

export const STATUS_DOT: Record<RowStatus, string> = {
  ready: "bg-ok",
  stale: "bg-warn",
  failed: "bg-bad",
  preparing: "bg-busy motion-safe:animate-pulse",
  paused: "bg-muted-foreground",
  waiting: "border-[1.5px] border-busy bg-transparent",
  not_indexed: "border-[1.5px] border-muted-foreground bg-transparent",
};

export const STATUS_TONE: Record<RowStatus, ChipTone> = {
  ready: "ok",
  stale: "warn",
  failed: "bad",
  preparing: "active",
  paused: "neutral",
  waiting: "active",
  not_indexed: "warn",
};

export const STATUS_LABEL: Record<RowStatus, string> = {
  ready: "Ready",
  stale: "Last update stopped",
  failed: "Failed",
  preparing: "Preparing",
  paused: "Paused",
  waiting: "Waiting",
  not_indexed: "Not prepared",
};

// The second line of a sidebar row. `progress` is 0..1 while the phase text carries a count.
export function rowDetail(s: Row, queued: string | null = null): { text: string; tone: "muted" | "warn" | "bad"; mono: boolean; progress: number | null; busy: boolean } {
  const status = rowStatus(s, queued !== null);
  if (status === "preparing") {
    return { text: progressLine(s), tone: "muted", mono: true, progress: fraction(s.latest?.progress), busy: true };
  }
  if (status === "paused") {
    const pages = s.savedCrawl?.status === "ok" ? ` · ${pagesText(s.savedCrawl.pages)} saved` : "";
    return { text: `Paused${pages}`, tone: "muted", mono: false, progress: null, busy: false };
  }
  if (status === "waiting") return { text: `Waiting · ${queued}`, tone: "muted", mono: false, progress: null, busy: false };
  if (status === "stale") return { text: "Last update stopped", tone: "warn", mono: false, progress: null, busy: false };
  if (status === "failed") return { text: failedIn(s.latest?.phase), tone: "bad", mono: false, progress: null, busy: false };
  if (status === "not_indexed") return { text: "Not prepared", tone: "muted", mono: false, progress: null, busy: false };
  const passages = s.activeGeneration?.stats.passages;
  return typeof passages === "number"
    ? { text: `${passages.toLocaleString("en-US")} passages`, tone: "muted", mono: true, progress: null, busy: false }
    : { text: "Ready", tone: "muted", mono: false, progress: null, busy: false };
}

const PHASE_WORDS: Record<string, string> = {
  collect: "collecting",
  normalize: "normalizing",
  chunk: "chunking",
  embed: "embedding",
  graph: "graph extraction",
  validate: "validation",
  activate: "activation",
};

export function failedIn(phase: string | null | undefined): string {
  const word = phase ? PHASE_WORDS[phase] : undefined;
  return word ? `Failed in ${word}` : "Failed";
}

// The label of the main preparation action for a source in this state. Saved pages, held or not, are
// continued (prepareSource sends resume), so the label says Continue for them.
export function primaryActionLabel(s: Pick<SourceInfo, "state" | "kind" | "savedCrawl">): string {
  if (s.kind === "git") return "Pull";
  if (s.savedCrawl?.status === "ok") return "Continue";
  return s.state === "ready" ? "Update" : s.state === "failed" ? "Retry" : s.state === "stale" ? "Prepare Again" : "Prepare";
}
