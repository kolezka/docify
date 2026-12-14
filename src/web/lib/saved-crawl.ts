import { ago } from "./format.ts";
import { sourceStateLabel, sourceTone, type ChipTone } from "./ui.ts";
import type { SourceInfo } from "./api.ts";

// Pure decisions for a crawl that can be paused and continued; the page and the sidebar only render them.

type Crawl = Pick<SourceInfo, "kind" | "state" | "latest" | "savedCrawl">;

// The phases that end at a checkpoint keeping the crawled pages; from the graph phase on, Cancel already keeps the index.
const PAUSABLE_PHASES = ["collect", "normalize", "embed"];

export function canPause(s: Crawl): boolean {
  return s.state === "preparing" && s.kind === "url" && PAUSABLE_PHASES.includes(s.latest?.phase ?? "");
}

// Cancel deletes the saved pages, so it asks first whenever Pause would have kept them.
export function cancelNeedsConfirm(s: Crawl): boolean {
  return canPause(s) && s.savedCrawl?.status === "ok";
}

export function pagesText(pages: number): string {
  return `${pages.toLocaleString("en-US")} ${pages === 1 ? "page" : "pages"}`;
}

export function savedCrawlLine(saved: SourceInfo["savedCrawl"], now = Date.now()): { tone: "info" | "warn"; text: string; title: string | null } | null {
  if (!saved) return null;
  if (saved.status === "unreadable") return { tone: "warn", text: "Saved pages cannot be read", title: null };
  const text = saved.held ? `Paused: ${pagesText(saved.pages)} saved, crawl started ${ago(saved.startedAt, now)}` : `${pagesText(saved.pages)} saved from the failed crawl`;
  return { tone: "info", text, title: saved.startedAt };
}

export function isPaused(s: Pick<SourceInfo, "state" | "savedCrawl">): boolean {
  return s.state !== "preparing" && s.savedCrawl?.status === "ok" && s.savedCrawl.held;
}

// One status for the page's chip and the sidebar; the API state itself stays as it is.
export function sourceStatus(s: Pick<SourceInfo, "state" | "savedCrawl">): { tone: ChipTone; label: string } {
  if (isPaused(s)) return { tone: "neutral", label: "Paused" };
  return { tone: sourceTone(s.state), label: sourceStateLabel(s.state) };
}

export function cancelMessage(saved: SourceInfo["savedCrawl"]): string {
  if (saved?.status !== "ok") return "Cancelling deletes the pages fetched so far. Pause keeps them.";
  return `Cancelling deletes the ${pagesText(saved.pages)} fetched so far. Pause ${saved.pages === 1 ? "keeps it" : "keeps them"}.`;
}

// The server words crawl_saved for the CLI (prepare --resume, --restart); the page names its own buttons.
export function refusalText(code: string | undefined, message: string): string {
  return code === "crawl_saved" ? "Has saved pages from a paused crawl. Open the source to Continue, Start Over or Discard them." : message;
}
