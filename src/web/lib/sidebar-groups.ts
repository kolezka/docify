// Sidebar sections: one per source group, then ungrouped sources. A source in two groups shows in both.
export type SidebarSection<T> = { group: string | null; sources: T[] };

export function sidebarSections<T extends { groups?: string[] }>(list: T[]): SidebarSection<T>[] {
  const byGroup = new Map<string, T[]>();
  const ungrouped: T[] = [];
  for (const s of list) {
    const groups = s.groups ?? [];
    if (!groups.length) ungrouped.push(s);
    for (const g of groups) {
      const members = byGroup.get(g);
      if (members) members.push(s);
      else byGroup.set(g, [s]);
    }
  }
  const sections: SidebarSection<T>[] = [...byGroup.keys()].sort().map((group) => ({ group, sources: byGroup.get(group)! }));
  if (ungrouped.length) sections.push({ group: null, sources: ungrouped });
  return sections;
}

// How the sidebar lists sources: by group (the default), by status, or one flat list.
export type GroupBy = "groups" | "status" | "none";

// What a row needs to be placed and summarised. `status` is the sidebar's own reading of the source
// (paused and waiting are not API states), see `rowStatus` in the Sidebar.
export type RowStatus = "preparing" | "paused" | "waiting" | "failed" | "stale" | "ready" | "not_indexed";
type Row = { id: string; groups?: string[]; status: RowStatus };

export interface ViewSection<T> {
  // Stable key for the collapsed set: a group name, "" for ungrouped, "status:<name>", or "_all".
  key: string;
  // A group name when the section is a group, so it gets the group menu and summary.
  group: string | null;
  title: string | null;
  sources: T[];
  // Members of the group, also those shown under another group with Show sources once.
  total: number;
}

export const UNGROUPED_KEY = "";
const STATUS_SECTIONS: [string, RowStatus[]][] = [
  ["Preparing", ["preparing", "waiting", "paused"]],
  ["Failed", ["failed"]],
  ["Last update stopped", ["stale"]],
  ["Not prepared", ["not_indexed"]],
  ["Ready", ["ready"]],
];

// The first group by name is where a source shows when it is listed once.
export const homeGroup = (groups: string[] | undefined): string | null => (groups?.length ? [...groups].sort()[0]! : null);

export function viewSections<T extends Row>(list: T[], groupBy: GroupBy, showOnce: boolean): ViewSection<T>[] {
  if (groupBy === "none") return list.length ? [{ key: "_all", group: null, title: null, sources: list, total: list.length }] : [];
  if (groupBy === "status") {
    return STATUS_SECTIONS.map(([title, states]) => {
      const sources = list.filter((s) => states.includes(s.status));
      return { key: `status:${title}`, group: null, title, sources, total: sources.length };
    }).filter((s) => s.sources.length);
  }
  return sidebarSections(list).map(({ group, sources }) => ({
    key: group ?? UNGROUPED_KEY,
    group,
    title: group ?? "Ungrouped",
    sources: group && showOnce ? sources.filter((s) => homeGroup(s.groups) === group) : sources,
    total: sources.length,
  }));
}

// Failed, preparing and waiting counts for a group header, from the list the sidebar already has.
export function groupSummary(members: { status: RowStatus }[]): { failed: number; preparing: number; waiting: number } {
  const count = (st: RowStatus) => members.filter((m) => m.status === st).length;
  return { failed: count("failed"), preparing: count("preparing"), waiting: count("waiting") };
}

// The other groups a row's source is in, for the twin marker ("Also in …").
export function otherGroups(groups: string[] | undefined, section: string | null): string[] {
  return (groups ?? []).filter((g) => g !== section);
}

// Which row of a source counts as selected when it shows under several groups: the one clicked last,
// or the first. The others are its twins and get an outline.
export function pickSelectedRow(rows: string[], clicked: string | null): string | null {
  if (!rows.length) return null;
  return clicked !== null && rows.includes(clicked) ? clicked : rows[0]!;
}

// Collapsed sections are remembered per browser. Ungrouped sources use UNGROUPED_KEY.
const KEY = "docify-sidebar-collapsed";
const VIEW_KEY = "docify-sidebar-view";

export function parseCollapsed(raw: string | null): Set<string> {
  if (!raw) return new Set();
  try {
    const value: unknown = JSON.parse(raw);
    return new Set(Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

// Storage can be blocked (private windows, strict settings); collapsing then lasts for this page only.
export function loadCollapsed(): Set<string> {
  try {
    return parseCollapsed(localStorage.getItem(KEY));
  } catch {
    return new Set();
  }
}

export function saveCollapsed(collapsed: Set<string>) {
  try {
    if (collapsed.size) localStorage.setItem(KEY, JSON.stringify([...collapsed].sort()));
    else localStorage.removeItem(KEY);
  } catch {
    // remembered for this page only
  }
}

export interface SidebarView {
  groupBy: GroupBy;
  showOnce: boolean;
}
export const DEFAULT_VIEW: SidebarView = { groupBy: "groups", showOnce: false };

export function parseView(raw: string | null): SidebarView {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<SidebarView> | null;
    return {
      groupBy: v?.groupBy === "status" || v?.groupBy === "none" || v?.groupBy === "groups" ? v.groupBy : DEFAULT_VIEW.groupBy,
      showOnce: typeof v?.showOnce === "boolean" ? v.showOnce : DEFAULT_VIEW.showOnce,
    };
  } catch {
    return { ...DEFAULT_VIEW };
  }
}

export function loadView(): SidebarView {
  try {
    return parseView(localStorage.getItem(VIEW_KEY));
  } catch {
    return { ...DEFAULT_VIEW };
  }
}

export function saveView(view: SidebarView) {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(view));
  } catch {
    // remembered for this page only
  }
}
