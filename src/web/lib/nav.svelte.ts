import { session } from "./session.svelte.ts";
import { matchShortcut, MODAL_SELECTOR } from "./shortcuts.ts";

// Which view the window shows. Source and group pages have a selected item.
export type View = "search" | "graph" | "logs" | "settings" | "users" | "account" | "source" | "group";

// Logs, settings and users are for administrators. The server refuses the calls anyway;
// this keeps a member from landing on a view that can only show an error.
export const ADMIN_VIEWS: readonly View[] = ["logs", "settings", "users"];

const KEY = "docify-nav";
const PANES_KEY = "docify-panes";

export type InspectorKey = "search" | "graph" | "source";

function load(): { view: View; sourceId: string | null; groupName: string | null } {
  try {
    const raw = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (raw && ["search", "graph", "logs", "settings", "users", "account", "source", "group"].includes(raw.view)) {
      const sourceId = typeof raw.sourceId === "string" ? raw.sourceId : null;
      const groupName = typeof raw.groupName === "string" && raw.groupName ? raw.groupName : null;
      return { view: raw.view === "group" && !groupName ? "search" : raw.view, sourceId, groupName };
    }
  } catch {
    // fall through to the default
  }
  return { view: "search", sourceId: null, groupName: null };
}

function loadPanes(): { sidebar: boolean; inspector: Record<InspectorKey, boolean> } {
  const fallback = { sidebar: true, inspector: { search: true, graph: true, source: true } };
  try {
    const raw = JSON.parse(localStorage.getItem(PANES_KEY) ?? "null");
    if (!raw || typeof raw !== "object") return fallback;
    const ins = raw.inspector ?? {};
    return {
      sidebar: raw.sidebar !== false,
      inspector: { search: ins.search !== false, graph: ins.graph !== false, source: ins.source !== false },
    };
  } catch {
    return fallback;
  }
}

class Nav {
  view = $state<View>("search");
  sourceId = $state<string | null>(null);
  groupName = $state<string | null>(null);
  // The sidebar row last clicked for a source shown under several groups; the others are its twins.
  sourceSection = $state<string | null>(null);
  addingSource = $state(false);
  // Panes: the sidebar slides away; each view with an inspector remembers whether it is shown.
  sidebar = $state(true);
  inspector = $state<Record<InspectorKey, boolean>>({ search: true, graph: true, source: true });
  // Narrow windows show the sidebar as an overlay instead of a pane.
  compactSidebar = $state(false);
  // A request from elsewhere to search a group (sidebar group menu, source page chips); Search consumes it.
  searchRequest = $state<{ scope: string; query?: string; seq: number } | null>(null);
  // Graph source chosen from a source page's "Open in Graph".
  graphSource = $state<string | null>(null);

  constructor() {
    const saved = load();
    this.view = saved.view;
    this.sourceId = saved.sourceId;
    this.groupName = saved.groupName;
    const panes = loadPanes();
    this.sidebar = panes.sidebar;
    this.inspector = panes.inspector;
  }

  // What to show: the chosen view, or Search when this person may not open it.
  get shown(): View {
    if (ADMIN_VIEWS.includes(this.view) && !session.admin) return "search";
    if (this.view === "users" && !session.accounts) return "search";
    // Keys and history belong to a person; a server without accounts has none.
    if (this.view === "account" && !session.user) return "search";
    return this.view;
  }

  go(view: Exclude<View, "source" | "group">) {
    this.view = view;
    this.compactSidebar = false;
    this.save();
  }

  openSource(id: string, section: string | null = null) {
    this.view = "source";
    this.sourceId = id;
    this.sourceSection = section;
    this.compactSidebar = false;
    this.save();
  }

  openGroup(name: string) {
    this.view = "group";
    this.groupName = name;
    this.compactSidebar = false;
    this.save();
  }

  searchScope(scope: string, query?: string) {
    this.searchRequest = { scope, query, seq: (this.searchRequest?.seq ?? 0) + 1 };
    this.go("search");
  }

  openGraph(sourceId: string) {
    this.graphSource = sourceId;
    this.go("graph");
  }

  toggleSidebar() {
    this.sidebar = !this.sidebar;
    this.savePanes();
  }

  toggleInspector(key: InspectorKey) {
    this.inspector = { ...this.inspector, [key]: !this.inspector[key] };
    this.savePanes();
  }

  save() {
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ view: this.view, sourceId: this.sourceId, groupName: this.groupName }));
    } catch {
      // the view is then not kept across reloads
    }
  }

  savePanes() {
    try {
      localStorage.setItem(PANES_KEY, JSON.stringify({ sidebar: this.sidebar, inspector: this.inspector }));
    } catch {
      // remembered for this page only
    }
  }
}

export const nav = new Nav();

// Option+digit and Option+N. Command shortcuts belong to the browser (Find, Settings), so they are not taken;
// ⌘K is the one exception, the common "focus search" key (handled in handleShortcut).
export const shortcuts: { code: string; label: string; run: () => void }[] = [
  { code: "Digit1", label: "⌥1", run: () => nav.go("search") },
  { code: "Digit2", label: "⌥2", run: () => nav.go("graph") },
  { code: "Digit3", label: "⌥3", run: () => nav.go("logs") },
  { code: "Digit4", label: "⌥4", run: () => nav.go("settings") },
  { code: "Digit5", label: "⌥5", run: () => nav.go("users") },
  { code: "Digit6", label: "⌥6", run: () => nav.go("account") },
  { code: "KeyN", label: "⌥N", run: () => session.admin && (nav.addingSource = true) },
];

// Set by Search: focuses its query field.
let focusQuery: (() => void) | null = null;
export function registerQueryFocus(fn: (() => void) | null) {
  focusQuery = fn;
}

const modalOpen = () => document.querySelector(MODAL_SELECTOR) !== null;

export function handleShortcut(event: KeyboardEvent): boolean {
  if (!session.ready) return false;
  // ⌘K / Ctrl+K: focus the query field from anywhere, also while typing elsewhere.
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.code === "KeyK" && !event.isComposing && !modalOpen()) {
    event.preventDefault();
    nav.go("search");
    queueMicrotask(() => focusQuery?.());
    return true;
  }
  const hit = matchShortcut(event, shortcuts, modalOpen());
  if (!hit) return false;
  event.preventDefault();
  hit.run();
  return true;
}
