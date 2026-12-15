<script lang="ts">
  import { onMount, tick } from "svelte";
  import { Maximize, Minus, Plus, Rotate3d, RotateCcw, Search as SearchIcon, X } from "@lucide/svelte";
  import ViewToolbar from "../components/ViewToolbar.svelte";
  import Inspector from "../components/Inspector.svelte";
  import SectionTitle from "../components/SectionTitle.svelte";
  import { Alert } from "../components/ui/alert/index.ts";
  import { Badge } from "../components/ui/badge/index.ts";
  import * as Select from "../components/ui/select/index.ts";
  import { api, errorText, type GraphView, type SourceInfo } from "../lib/api.ts";
  import { labelBudget, labelCandidates, labelOpacity, placeLabels as placePills, type Box } from "../lib/graph-labels.ts";
  import { nav } from "../lib/nav.svelte.ts";
  import { GraphRenderer, type Theme } from "../lib/graph-renderer.ts";
  import { createGraphSearch, isEmptyQuery, matchRanges, parseQuery, type MatchField } from "../lib/graph-search.ts";
  import { isEditableTarget } from "../lib/shortcuts.ts";
  import { buttonVariants, cn, footnote, menuItem, menuSurface, nf } from "../lib/ui.ts";

  const STORE_KEY = "docify-graph-source";
  // Legend order; each type also has its own shape in the renderer.
  const NODE_TYPES = ["concept", "document", "code"];
  // Widest a node label gets, in CSS pixels: the selection's, then any other.
  const LABEL_MAX_MAIN = 240;
  const LABEL_MAX = 176;
  const MAX_RESULTS = 50;
  // Filters the search field understands, offered while it is empty.
  const HINTS = ["type:concept", "type:document", "type:code", "is:ungrounded", "links:>5", "page:", "group:"];
  const FIELD_NOTE: Record<MatchField, string> = { label: "", id: "Node id", page: "Page", group: "Group", text: "Passage", filter: "" };
  const MAX_LINKS = 8;
  const MAX_MISSING = 6;

  let sources = $state<SourceInfo[] | null>(null);
  let sourceId = $state("");
  let graph = $state<GraphView | null>(null);
  let loading = $state(false);
  let error = $state("");
  let renderError = $state("");
  let selected = $state(-1);
  let showAllLinks = $state(false);
  let labels = $state<{ index: number; x: number; y: number; w: number; main: boolean; opacity: number }[]>([]);
  // The hovered node is named in this tooltip, not a pill; null while nothing is hovered or it is off the canvas.
  let tip = $state<{ index: number; x: number; y: number } | null>(null);
  let tipEl = $state<HTMLElement | null>(null);
  // Overlays the labels must not cover: the legend, the zoom controls, the tooltip.
  let legendEl = $state<HTMLElement | null>(null);
  let zoomEl = $state<HTMLElement | null>(null);
  let showAllMissing = $state(false);
  let hovered = $state(-1);
  let query = $state("");
  let searchFocused = $state(false);
  let active = $state(0);
  let hiddenTypes = $state<string[]>([]);
  let autoRotate = $state(false);
  let reduceMotion = $state(false);
  // Bumped for each new renderer, so the effects below push their state into it.
  let rendererVersion = $state(0);
  let mounts = 0;
  let searchInput = $state<HTMLInputElement>();

  let canvas = $state<HTMLCanvasElement>();
  let stage = $state<HTMLDivElement>();
  let renderer: GraphRenderer | null = null;
  let loadToken = 0;

  const hasGraph = (s: SourceInfo) => s.activeGeneration?.graphStatus === "ok" || s.activeGeneration?.graphStatus === "partial";
  const withGraph = $derived((sources ?? []).filter(hasGraph));
  const node = $derived(graph && selected >= 0 ? graph.nodes[selected] : null);
  const drawn = $derived(!!graph?.nodes.length && !renderError);
  const links = $derived.by(() => {
    if (!graph || selected < 0) return [];
    const out: { other: number; relation: string; outgoing: boolean }[] = [];
    for (const e of graph.edges) {
      if (e.source === selected) out.push({ other: e.target, relation: e.relation, outgoing: true });
      else if (e.target === selected) out.push({ other: e.source, relation: e.relation, outgoing: false });
    }
    return out.sort((a, b) => graph!.nodes[b.other]!.degree - graph!.nodes[a.other]!.degree);
  });
  const degrees = $derived(graph ? Float32Array.from(graph.nodes, (n) => n.degree) : new Float32Array());
  // Search matches as a mask for labelCandidates.
  const hitMask = $derived.by(() => {
    if (!graph || !searching) return null;
    const mask = new Uint8Array(graph.nodes.length);
    for (const h of hits) mask[h.index] = 1;
    return mask;
  });
  // The three known types always, then any other type the graph holds (the renderer draws those as documents).
  const typeCounts = $derived.by(() => {
    const counts = new Map<string, number>(NODE_TYPES.map((t) => [t, 0]));
    for (const n of graph?.nodes ?? []) counts.set(n.type, (counts.get(n.type) ?? 0) + 1);
    return [...counts].filter(([type, count]) => NODE_TYPES.includes(type) || count > 0);
  });
  const missing = $derived(graph?.stats.missingDocuments ?? []);
  // Reach comes from the renderer, which skips hidden nodes. Set when the selection, the hidden types or the
  // renderer change; `renderer` is a plain variable, so this is an effect rather than a derived value.
  let nodeReach = $state<{ two: number; three: number } | null>(null);
  $effect(() => {
    void rendererVersion;
    void hiddenTypes;
    nodeReach = selected >= 0 ? (renderer?.reach(selected) ?? null) : null;
  });
  // Out and in counts as the server reports them on each node.
  const linkCounts = $derived(node && typeof node.out === "number" && typeof node.in === "number" ? { out: node.out, in: node.in } : null);
  const ungrounded = $derived(graph ? graph.stats.nodes - graph.stats.grounded : 0);

  // Search runs in the browser over the graph already loaded; it never calls the server.
  const searcher = $derived(
    graph
      ? createGraphSearch(
          graph.nodes.map((n) => ({
            id: n.id,
            label: n.label,
            type: n.type,
            page: n.page,
            group: n.group >= 0 ? (graph!.groups[n.group]?.label ?? null) : null,
            grounded: n.grounding !== null,
            degree: n.degree,
            text: n.grounding ? `${n.grounding.headingPath.join(" > ")}\n${n.grounding.excerpt}` : "",
          })),
        )
      : null,
  );
  const parsed = $derived(parseQuery(query));
  const searching = $derived(!isEmptyQuery(parsed));
  // A hidden type is left out, so a result never leads to a node that is not drawn.
  const hits = $derived(searcher && graph && searching ? searcher.search(parsed).filter((h) => !hiddenTypes.includes(graph!.nodes[h.index]!.type)) : []);
  const listOpen = $derived(searchFocused && drawn);

  const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  function currentTheme(): Theme {
    const root = document.documentElement;
    if (root.classList.contains("dark")) return "dark";
    if (root.classList.contains("light")) return "light";
    return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function duration(ms: number | null) {
    if (ms === null) return null;
    const s = Math.round(ms / 1000);
    return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
  }

  // Labels come from graph-labels.ts: which nodes get a pill, where it goes clear of the overlays, and how
  // strongly it shows. The hovered node gets the tooltip instead of a pill.
  function placeLabels(screen: Float32Array) {
    const r = renderer;
    if (!graph || !stage || !r) {
      if (labels.length) labels = [];
      tip = null;
      return;
    }
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    const inView = (i: number) => !!screen[i * 4 + 3] && screen[i * 4]! >= 0 && screen[i * 4]! <= width && screen[i * 4 + 1]! >= 0 && screen[i * 4 + 1]! <= height;
    // The tooltip sits above the hovered node, clear of its shape.
    tip = hovered >= 0 && inView(hovered) ? { index: hovered, x: screen[hovered * 4]!, y: Math.max(4, screen[hovered * 4 + 1]! - r.nodeRadius(hovered) - 34) } : null;
    const box = stage.getBoundingClientRect();
    const PAD = 6;
    const obstacles: Box[] = [legendEl, zoomEl, tip ? tipEl : null]
      .filter((el): el is HTMLElement => !!el)
      .map((el) => {
        const rect = el.getBoundingClientRect();
        return [rect.left - box.left - PAD, rect.top - box.top - PAD, rect.right - box.left + PAD, rect.bottom - box.top + PAD];
      });
    const hops = r.hops();
    const ids = labelCandidates({ degree: degrees, inView, radius: (i) => r.nodeRadius(i), fog: (i) => r.fog[i] ?? 0, selected, hovered, hops, highlight: hitMask });
    const points = ids.map((index) => {
      const strong = index === selected;
      const text = graph!.nodes[index]!.label;
      // An estimate of the pill width at 12 px; the real width is capped in CSS at the same maximum.
      const w = Math.min(strong ? LABEL_MAX_MAIN : LABEL_MAX, Math.ceil(text.length * 6.6 + 14));
      return { index, x: screen[index * 4]!, y: screen[index * 4 + 1]!, radius: r.nodeRadius(index), width: w, height: 20, strong };
    });
    const focused = selected >= 0 || hovered >= 0 || searching;
    labels = placePills(points, { width, height, obstacles, max: focused ? 30 : labelBudget(width, height) }).map((p) => ({
      index: p.index,
      x: p.x,
      y: p.y,
      w: p.width,
      main: p.strong,
      opacity: labelOpacity(p.strong, r.fog[p.index] ?? 0, hops?.[p.index] ?? 255),
    }));
  }

  function select(index: number, center = true) {
    // A node reached from a list must be drawn, so its type comes back if it was hidden.
    const type = index >= 0 ? graph?.nodes[index]?.type : undefined;
    if (type && hiddenTypes.includes(type)) hiddenTypes = hiddenTypes.filter((t) => t !== type);
    selected = index;
    showAllLinks = false;
    renderer?.select(index, { center });
  }

  function toggleType(type: string) {
    hiddenTypes = hiddenTypes.includes(type) ? hiddenTypes.filter((t) => t !== type) : [...hiddenTypes, type];
    if (node && hiddenTypes.includes(node.type)) select(-1);
  }

  // Text cut into plain and matched pieces, for marking the query in a result.
  function pieces(text: string): { text: string; hit: boolean }[] {
    const out: { text: string; hit: boolean }[] = [];
    let at = 0;
    for (const [start, end] of matchRanges(text, parsed.terms)) {
      if (start > at) out.push({ text: text.slice(at, start), hit: false });
      out.push({ text: text.slice(start, end), hit: true });
      at = end;
    }
    if (at < text.length) out.push({ text: text.slice(at), hit: false });
    return out;
  }

  // The part of a grounding passage around the first match, on one line.
  function passageSnippet(index: number): string {
    const text = (graph?.nodes[index]?.grounding?.excerpt ?? "").replace(/^#+\s*/, "").replace(/\s+/g, " ");
    const first = matchRanges(text, parsed.terms)[0];
    if (!first) return "";
    const start = Math.max(0, first[0] - 28);
    return (start ? "…" : "") + text.slice(start, first[1] + 70).trim() + (first[1] + 70 < text.length ? "…" : "");
  }

  async function goToHit(k: number) {
    const hit = hits[k];
    if (!hit) return;
    active = k;
    select(hit.index);
    await tick();
    document.getElementById(`graph-hit-${k}`)?.scrollIntoView({ block: "nearest" });
  }

  function searchKey(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!hits.length) return;
      e.preventDefault();
      const shown = Math.min(hits.length, MAX_RESULTS);
      const step = e.key === "ArrowDown" ? 1 : -1;
      // The first press goes to the first result; after that the keys step and wrap.
      goToHit(selected === hits[active]?.index ? (active + step + shown) % shown : active);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!hits.length) return;
      goToHit(active);
      canvas?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (query) query = "";
      else canvas?.focus();
    }
  }

  function addHint(hint: string) {
    query = query.trim() ? `${query.trim()} ${hint}` : hint;
    active = 0;
    searchInput?.focus();
  }

  function showAllHits() {
    renderer?.frameNodes(hits.map((h) => h.index));
  }

  // Highlights a hyperedge group through the search field, so there is one highlight, and brings it into view.
  function showGroup(label: string) {
    // A quote would end the filter value early; the longest piece without one still finds the group.
    const value = label.split('"').sort((a, b) => b.length - a.length)[0]!.trim();
    query = `group:"${value}"`;
    active = 0;
    select(-1);
    const ids = searcher?.search(query).map((h) => h.index) ?? [];
    if (!ids.length || !graph) return;
    // A group picked from the list must be drawn, so the types of its nodes come back if they were hidden.
    const types = new Set(ids.map((i) => graph!.nodes[i]!.type));
    if (hiddenTypes.some((t) => types.has(t))) {
      hiddenTypes = hiddenTypes.filter((t) => !types.has(t));
      renderer?.setHidden(graph.nodes.map((n) => hiddenTypes.includes(n.type)));
    }
    renderer?.frameNodes(ids);
  }

  // "/" moves to the search field from anywhere in the view, as it does in many apps.
  function viewKey(e: KeyboardEvent) {
    if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || isEditableTarget(e.target) || !searchInput) return;
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  }

  function mountRenderer() {
    renderer?.dispose();
    renderer = null;
    renderError = "";
    labels = [];
    hovered = -1;
    if (!canvas || !graph || !graph.nodes.length) return;
    try {
      renderer = new GraphRenderer(
        canvas,
        {
          nodes: graph.nodes.map((n) => ({ type: n.type, degree: n.degree, group: n.group, grounded: n.grounding !== null })),
          edges: graph.edges,
        },
        { theme: currentTheme(), onSelect: (i) => select(i, false), onHover: (i) => (hovered = i), onFrame: placeLabels },
      );
      rendererVersion = ++mounts;
    } catch (err) {
      renderError = errorText(err);
    }
  }

  async function load(id: string) {
    const token = ++loadToken;
    sourceId = id;
    selected = -1;
    showAllMissing = false;
    error = "";
    renderError = "";
    loading = true;
    try {
      sessionStorage.setItem(STORE_KEY, id);
    } catch {
      // the choice is then not kept across reloads
    }
    try {
      const view = await api<GraphView>(`/api/sources/${encodeURIComponent(id)}/graph`);
      if (token !== loadToken) return;
      graph = view;
    } catch (err) {
      if (token !== loadToken) return;
      graph = null;
      error = errorText(err);
    } finally {
      if (token === loadToken) loading = false;
    }
  }

  // The canvas exists only once a graph with nodes is shown, so the renderer follows the graph.
  $effect(() => {
    if (canvas && graph) mountRenderer();
    return () => {
      renderer?.dispose();
      renderer = null;
    };
  });

  // What the renderer shows beyond the graph itself: matches, hidden types, auto-rotate.
  $effect(() => {
    void rendererVersion;
    renderer?.setHighlight(searching ? hits.map((h) => h.index) : null);
  });
  $effect(() => {
    void rendererVersion;
    if (graph) renderer?.setHidden(graph.nodes.map((n) => hiddenTypes.includes(n.type)));
  });
  $effect(() => {
    void rendererVersion;
    renderer?.setAutoRotate(autoRotate && !reduceMotion);
  });

  onMount(() => {
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const syncMotion = () => (reduceMotion = motion.matches);
    syncMotion();
    motion.addEventListener("change", syncMotion);

    (async () => {
      try {
        sources = await api<SourceInfo[]>("/api/sources");
      } catch (err) {
        error = errorText(err);
        sources = [];
        return;
      }
      let stored = "";
      try {
        stored = sessionStorage.getItem(STORE_KEY) ?? "";
      } catch {
        // storage blocked
      }
      // "Open in Graph" on a source page names the source; otherwise the last one viewed here.
      const asked = nav.graphSource;
      nav.graphSource = null;
      const first = sources.find((s) => s.id === asked) ?? sources.find((s) => s.id === stored) ?? withGraph[0] ?? sources[0];
      if (first) await load(first.id);
    })();

    // Follow the theme switch and, on System, the OS setting; the renderer re-reads its colour tokens.
    const media = matchMedia("(prefers-color-scheme: dark)");
    const sync = () => renderer?.setTheme(currentTheme());
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    media.addEventListener("change", sync);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", sync);
      motion.removeEventListener("change", syncMotion);
    };
  });
</script>

{#snippet shape(type: string, hollow = false, size = 12)}
  <!-- Teal circle, amber rounded square, berry diamond; a node with no grounding passage is hollow. -->
  {@const color = `var(--hig-node-${NODE_TYPES.includes(type) ? type : "document"})`}
  <svg width={size} height={size} viewBox="0 0 12 12" class="shrink-0" aria-hidden="true">
    {#if type === "concept"}
      <circle cx="6" cy="6" r="5" style:fill={hollow ? `color-mix(in oklch, ${color} 18%, var(--graph-canvas))` : color} style:stroke={hollow ? color : "none"} stroke-width="1.5" />
    {:else if type === "code"}
      <path d="M6 0.8 11.2 6 6 11.2 0.8 6z" style:fill={hollow ? `color-mix(in oklch, ${color} 18%, var(--graph-canvas))` : color} style:stroke={hollow ? color : "none"} stroke-width="1.5" />
    {:else}
      <rect x="1" y="1" width="10" height="10" rx="2.5" style:fill={hollow ? `color-mix(in oklch, ${color} 18%, var(--graph-canvas))` : color} style:stroke={hollow ? color : "none"} stroke-width="1.5" />
    {/if}
  </svg>
{/snippet}

<svelte:window onkeydown={viewKey} />

<div class="flex min-h-0 flex-1 flex-col">
  <ViewToolbar title="Graph" inspector="graph">
    {#snippet center()}
      <Select.Root type="single" value={sourceId} onValueChange={(v) => v && load(v)} items={(sources ?? []).map((s) => ({ value: s.id, label: s.id }))} disabled={!sources?.length}>
        <Select.Trigger class="w-[240px] max-md:w-[160px]" aria-label={`Source: ${sourceId || "none"}`}>
          <span class="min-w-0 flex-1 truncate text-left font-mono text-[12px]">{sourceId || "No source"}</span>
        </Select.Trigger>
        <Select.Content class="w-[280px]" align="start">
          {#each sources ?? [] as s (s.id)}<Select.Item value={s.id} label={s.id} note={hasGraph(s) ? undefined : "no graph"} />{/each}
        </Select.Content>
      </Select.Root>
      {#if graph?.graphStatus === "ok" || graph?.graphStatus === "partial"}
        <Badge tone={graph.graphStatus === "ok" ? "ok" : "warn"} label={graph.graphStatus === "ok" ? "Complete" : "Partial"} />
        <span class="hidden truncate font-mono text-[12px] text-muted-foreground xl:inline">{nf(graph.stats.nodes)} nodes · {nf(graph.stats.edges)} links · {nf(graph.stats.grounded)} grounded</span>
      {/if}
      {#if drawn && graph}
        <!-- Results open under the field; the inspector keeps the selection. -->
        <div class="relative ml-2 w-[240px] min-w-[120px] shrink max-md:hidden">
          <label class="flex h-8 items-center gap-2 rounded-md border border-input bg-background px-2.5 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/20">
            <SearchIcon size={16} strokeWidth={1.75} class="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span class="sr-only">Find nodes</span>
            <input
              bind:this={searchInput}
              class="h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
              type="text"
              placeholder="Find nodes"
              role="combobox"
              aria-expanded={listOpen}
              aria-controls="graph-search-results"
              aria-autocomplete="list"
              aria-activedescendant={listOpen && hits.length ? `graph-hit-${active}` : undefined}
              autocomplete="off"
              spellcheck="false"
              bind:value={query}
              oninput={() => (active = 0)}
              onfocus={() => (searchFocused = true)}
              onblur={() => (searchFocused = false)}
              onkeydown={searchKey}
            />
            {#if query}
              <button type="button" class="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground" title="Clear search" aria-label="Clear search" onclick={() => ((query = ""), searchInput?.focus())}><X size={14} strokeWidth={1.75} /></button>
            {:else}
              <kbd class="font-mono text-[12px] text-muted-foreground" title="Press / to search">/</kbd>
            {/if}
          </label>
          {#if listOpen}
            <!-- mousedown is cancelled so a click here does not take focus from the field and close the list. -->
            <div class={cn(menuSurface, "absolute top-full right-0 mt-1 flex max-h-[min(440px,60vh)] w-[min(380px,calc(100vw-2.5rem))] flex-col overflow-hidden p-0")} role="presentation" onmousedown={(e) => e.preventDefault()}>
              {#if !searching}
                <div id="graph-search-results" class="px-3 py-3" role="listbox" aria-label="Search filters">
                  <p class={footnote}>Type to search labels, pages, groups and grounding passages. Narrow the result with a filter:</p>
                  <div class="mt-2 flex flex-wrap gap-1.5">
                    {#each HINTS as hint (hint)}
                      <button type="button" role="option" aria-selected="false" class="rounded-md border border-border bg-background px-2 py-0.5 font-mono text-[12px] hover:bg-muted" onclick={() => addHint(hint)}>{hint}</button>
                    {/each}
                  </div>
                </div>
              {:else if !hits.length}
                <div id="graph-search-results" role="listbox" aria-label="Matching nodes">
                  <p class="px-3 py-2.5 text-[13px] text-muted-foreground">No node matches. Hidden node types are left out.</p>
                </div>
              {:else}
                <div id="graph-search-results" class="min-h-0 flex-1 overflow-y-auto p-1" role="listbox" aria-label="Matching nodes">
                  {#each hits.slice(0, MAX_RESULTS) as hit, k (hit.index)}
                    {@const n = graph.nodes[hit.index]!}
                    <button type="button" id={`graph-hit-${k}`} role="option" aria-selected={k === active} class={cn(menuItem, "items-start py-1.5 hover:bg-muted", k === active && "bg-muted")} onclick={() => goToHit(k)}>
                      <span class="mt-1">{@render shape(n.type, n.grounding === null, 8)}</span>
                      <span class="min-w-0 flex-1">
                        <span class="block truncate">
                          {#each pieces(n.label) as part, i (i)}{#if part.hit}<mark class="bg-transparent font-semibold text-primary">{part.text}</mark>{:else}{part.text}{/if}{/each}
                        </span>
                        {#if hit.field === "text"}
                          <span class="block truncate text-[12px] text-muted-foreground">{#each pieces(passageSnippet(hit.index)) as part, i (i)}{#if part.hit}<mark class="bg-transparent font-semibold text-foreground">{part.text}</mark>{:else}{part.text}{/if}{/each}</span>
                        {:else if hit.field === "group" && n.group >= 0}
                          <span class="block truncate text-[12px] text-muted-foreground">{graph.groups[n.group]?.label}</span>
                        {:else if hit.field === "id"}
                          <span class="block truncate font-mono text-[12px] text-muted-foreground">{n.id}</span>
                        {:else if n.page}
                          <span class="block truncate font-mono text-[12px] text-muted-foreground">{n.page}</span>
                        {/if}
                      </span>
                      <span class="mt-0.5 shrink-0 text-[12px] text-muted-foreground">{FIELD_NOTE[hit.field] || capitalize(n.type)}</span>
                    </button>
                  {/each}
                </div>
                <div class="flex shrink-0 items-center gap-3 border-t border-border px-3 py-2">
                  <button type="button" class={buttonVariants({ variant: "link" })} onclick={showAllHits}>Show All in View</button>
                  <span class={cn(footnote, "ml-auto")}>{hits.length > MAX_RESULTS ? `First ${MAX_RESULTS} of ${hits.length}` : "↑ ↓ to step, Return to go"}</span>
                </div>
              {/if}
            </div>
          {/if}
        </div>
      {/if}
    {/snippet}
  </ViewToolbar>

  <div class="flex min-h-0 flex-1 max-lg:flex-col max-lg:overflow-y-auto">
    <section bind:this={stage} class="relative min-h-[420px] min-w-0 flex-1 overflow-hidden bg-graph-canvas" aria-label="Graph canvas">
      {#if graph && drawn}
        <!-- A new canvas per graph: dispose() loses the old WebGL context, and a lost context cannot be reused. -->
        {#key `${graph.source}:${graph.generation}`}
          <canvas
            bind:this={canvas}
            tabindex="0"
            class="block size-full touch-none cursor-grab focus:outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            aria-label={`Semantic graph of ${graph.source}, ${graph.stats.nodes} nodes. Arrow keys orbit, W A S D fly, plus and minus zoom.`}
          ></canvas>
        {/key}
        <div class="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          {#each labels as l (l.index)}
            <span
              class={cn("absolute h-5 truncate rounded-md border bg-card px-1.5 text-[12px] leading-[18px] font-medium text-foreground", l.main ? "border-primary/55 font-semibold" : "border-border")}
              style:left={`${l.x}px`}
              style:top={`${l.y}px`}
              style:max-width={`${l.main ? LABEL_MAX_MAIN : LABEL_MAX}px`}
              style:opacity={l.opacity}>{graph.nodes[l.index]?.label}</span
            >
          {/each}
          {#if tip}
            {@const t = graph.nodes[tip.index]}
            {#if t}
              <span
                bind:this={tipEl}
                class="absolute z-[5] flex h-[26px] max-w-[320px] -translate-x-1/2 items-center gap-1.5 rounded-lg border border-border bg-card px-2 text-[12px] font-medium whitespace-nowrap shadow-[0_4px_12px_oklch(0_0_0/10%)]"
                style:left={`${tip.x}px`}
                style:top={`${tip.y}px`}
                >{@render shape(t.type, t.grounding === null, 10)}<span class="truncate">{t.label}</span><span class="font-mono text-muted-foreground">{t.degree}</span></span
              >
            {/if}
          {/if}
        </div>

        <div bind:this={legendEl} class="absolute bottom-4 left-4 hidden w-[232px] rounded-xl border border-border bg-card p-2 sm:block">
          <p class="px-1.5 pt-0.5 pb-1 text-[12px] font-medium text-muted-foreground">Node type</p>
          <ul class="flex flex-col">
            {#each typeCounts as [type, count] (type)}
              {@const off = hiddenTypes.includes(type)}
              <!-- Each row shows or hides its type. The state is in the wording and the strike, not only the fade. -->
              <li>
                <button
                  type="button"
                  class={cn("flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[13px] hover:bg-muted disabled:pointer-events-none", off && "text-muted-foreground")}
                  aria-pressed={!off}
                  aria-label={`${off ? "Show" : "Hide"} ${type} nodes`}
                  disabled={!count}
                  onclick={() => toggleType(type)}
                >
                  {#if off}<span class="size-2.5 shrink-0 rounded-sm border-[1.5px] border-muted-foreground" aria-hidden="true"></span>{:else}{@render shape(type, false, 10)}{/if}
                  <span class={cn("flex-1", off && "line-through")}>{capitalize(type)}</span>
                  <span class="font-mono text-[12px] text-muted-foreground">{off ? "hidden" : nf(count)}</span>
                </button>
              </li>
            {/each}
          </ul>
          <div class="mt-1 flex items-center gap-2 border-t border-border px-1.5 pt-2 text-[13px]">
            <span class="size-2.5 shrink-0 rounded-full border-[1.5px] border-muted-foreground" aria-hidden="true"></span>
            <span class="flex-1">No grounding</span>
            <span class="font-mono text-[12px] text-muted-foreground">{nf(ungrounded)}</span>
          </div>
          <p class="mt-1 px-1.5 pb-0.5 text-[12px] leading-4 text-muted-foreground">Hollow nodes have no grounding passage. Size follows links. A selection lights links up to 3 steps out, fainter with each step. Drag to turn, Shift-drag to pan.</p>
        </div>

        <div bind:this={zoomEl} class="absolute right-4 bottom-4 flex items-center gap-0.5 rounded-lg border border-border bg-card p-0.5" role="toolbar" aria-label="View">
          <button type="button" class={buttonVariants({ variant: "icon", size: "icon" })} title="Zoom out (-)" aria-label="Zoom out" onclick={() => renderer?.zoomBy(1 / 0.7)}><Minus size={16} strokeWidth={1.75} /></button>
          <button type="button" class={buttonVariants({ variant: "icon", size: "icon" })} title="Zoom in (+)" aria-label="Zoom in" onclick={() => renderer?.zoomBy(0.7)}><Plus size={16} strokeWidth={1.75} /></button>
          <button type="button" class={buttonVariants({ variant: "icon", size: "icon" })} title="Fit graph in view (F)" aria-label="Fit graph in view" onclick={() => renderer?.frameNodes()}><Maximize size={16} strokeWidth={1.75} /></button>
          <button type="button" class={buttonVariants({ variant: "icon", size: "icon" })} title="Reset view (0)" aria-label="Reset view" onclick={() => renderer?.resetCamera()}><RotateCcw size={16} strokeWidth={1.75} /></button>
          {#if !reduceMotion}
            <span class="mx-0.5 h-5 w-px bg-border" aria-hidden="true"></span>
            <button type="button" class={buttonVariants({ variant: "icon", size: "icon" })} title={autoRotate ? "Stop rotating" : "Rotate slowly"} aria-label="Rotate slowly" aria-pressed={autoRotate} onclick={() => (autoRotate = !autoRotate)}><Rotate3d size={16} strokeWidth={1.75} /></button>
          {/if}
        </div>
      {:else}
        <div class="grid size-full place-items-center p-6">
          <div class="w-full max-w-md">
            {#if error}
              <Alert tone="bad">{error}</Alert>
            {:else if renderError}
              <Alert tone="bad" title="The graph cannot be drawn here.">{renderError}</Alert>
            {:else if sources === null || loading}
              <p class="text-center text-[13px] text-muted-foreground" role="status">Loading graph…</p>
            {:else if !sources.length}
              <Alert tone="neutral">No sources yet. Add one and prepare it with a graph.</Alert>
            {:else if !graph?.generation}
              <Alert tone="neutral"><span class="font-mono">{sourceId}</span> is not prepared yet. Prepare it to build its graph.</Alert>
            {:else if graph.graphStatus === "skipped" && graph.stats.ignoredDocuments}
              <Alert tone="neutral">Every page of <span class="font-mono">{sourceId}</span> matches its graph ignore patterns, so no graph was built. Change the patterns on the source page, then update it.</Alert>
            {:else}
              <Alert tone="neutral"><span class="font-mono">{sourceId}</span> was prepared without a graph. Prepare it again with a graph to see one here.</Alert>
            {/if}
          </div>
        </div>
      {/if}
    </section>

    <Inspector key="graph">
      <section>
        <SectionTitle title="Selected node">
          {#snippet extra()}
            {#if node}<button type="button" class={buttonVariants({ variant: "icon", size: "icon-xs" })} title="Clear selection" aria-label="Clear selection" onclick={() => select(-1)}><X size={16} strokeWidth={1.75} /></button>{/if}
          {/snippet}
        </SectionTitle>
        {#if graph && node}
          <div class="rounded-xl border border-border bg-card p-3">
            <p class="flex items-start gap-2 font-medium"><span class="mt-[5px]">{@render shape(node.type, node.grounding === null, 10)}</span><span class="min-w-0 break-words">{node.label}</span></p>
            <div class="mt-1.5 flex flex-wrap gap-1.5"><Badge tone="neutral" dot={false} label={capitalize(node.type)} />{#if !node.grounding}<Badge tone="neutral" dot={false} label="No grounding" />{/if}</div>
            <dl class="mt-3 grid grid-cols-[64px_1fr] gap-x-2 gap-y-1.5 text-[13px]">
              <dt class="text-muted-foreground">Page</dt><dd class="font-mono text-[12px] leading-5 break-all">{node.page || "None"}</dd>
              {#if linkCounts}<dt class="text-muted-foreground">Links</dt><dd class="font-mono">{linkCounts.out} out · {linkCounts.in} in</dd>{/if}
              {#if nodeReach}<dt class="text-muted-foreground">Reach</dt><dd>{nf(nodeReach.two)} within 2 links · {nf(nodeReach.three)} within 3</dd>{/if}
              <dt class="text-muted-foreground">Group</dt>
              <dd class="break-words">{#if node.group >= 0}<button type="button" class="text-left text-primary hover:underline" onclick={() => showGroup(graph!.groups[node.group]!.label)}>{graph.groups[node.group]?.label}</button>{:else}<span class="text-muted-foreground">None</span>{/if}</dd>
              {#if node.grounding}<dt class="text-muted-foreground">Passage</dt><dd class="truncate font-mono text-[12px] leading-5" title={node.grounding.passage}>{node.grounding.passage}</dd>{/if}
            </dl>
            {#if node.grounding}
              <!-- Excerpt text is untrusted documentation; Svelte renders it as text. -->
              <blockquote class="mt-3 max-h-40 overflow-y-auto rounded-md bg-code px-2.5 py-2 font-mono text-[12px] leading-[18px] break-words whitespace-pre-wrap">{node.grounding.excerpt.replace(/^#+\s*/, "")}</blockquote>
            {/if}
          </div>
          {#if links.length}
            <ul class="mt-2 flex flex-col">
              {#each showAllLinks ? links : links.slice(0, MAX_LINKS) as l (`${l.other}:${l.outgoing}`)}
                {@const other = graph.nodes[l.other]}
                <li>
                  <button type="button" class="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] hover:bg-muted" onclick={() => select(l.other)} title={l.relation}>
                    {@render shape(other?.type ?? "document", other?.grounding === null, 8)}
                    <span class="flex-1 truncate">{other?.label}</span>
                    <span class="text-[12px] text-muted-foreground">{l.outgoing ? "Outgoing" : "Incoming"}</span>
                  </button>
                </li>
              {/each}
            </ul>
            {#if links.length > MAX_LINKS && !showAllLinks}
              <button type="button" class={cn(buttonVariants({ variant: "link" }), "mt-1 px-2 text-[12px]")} onclick={() => (showAllLinks = true)}>{links.length - MAX_LINKS} more {links.length - MAX_LINKS === 1 ? "link" : "links"}</button>
            {/if}
          {:else}
            <p class="mt-2 px-2 text-[13px] text-muted-foreground">No links.</p>
          {/if}
        {:else}
          <p class="text-[13px] text-muted-foreground">{graph?.nodes.length ? "No node selected. Click a node or use Find nodes." : "No node selected."}</p>
        {/if}
      </section>

      {#if graph?.groups.length}
        <section class="border-t border-border pt-4">
          <SectionTitle title="Largest groups">{#snippet extra()}<span class="font-mono text-[12px] font-normal text-muted-foreground">{nf(graph!.groups.length)}</span>{/snippet}</SectionTitle>
          <ul class="flex flex-col">
            {#each graph.groups.slice(0, 5) as g (g.label)}
              <li>
                <button type="button" class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted" aria-label={`Highlight this group: ${g.label}`} onclick={() => showGroup(g.label)}>
                  <span class="flex-1 truncate" title={g.label}>{g.label}</span><span class="font-mono text-[12px] text-muted-foreground">{g.size}</span>
                </button>
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      {#if missing.length}
        <section class="border-t border-border pt-4">
          <SectionTitle title="Not in the graph">{#snippet extra()}<span class="font-mono text-[12px] font-normal text-muted-foreground">{missing.length}</span>{/snippet}</SectionTitle>
          <p class="mb-2 text-[13px] text-muted-foreground">Every page of {graph?.source} listed here has no graph node. The next update retries these pages from Graphify’s cache.</p>
          <ul class="flex flex-col gap-0.5">
            {#each showAllMissing ? missing : missing.slice(0, MAX_MISSING) as p (p)}<li class="truncate font-mono text-[12px]" title={p}>{p}</li>{/each}
          </ul>
          {#if missing.length > MAX_MISSING}
            <button type="button" class={cn(buttonVariants({ variant: "outline", size: "sm" }), "mt-2")} onclick={() => (showAllMissing = !showAllMissing)}>{showAllMissing ? "Show Fewer" : `Show All ${missing.length}`}</button>
          {/if}
        </section>
      {/if}

      {#if graph?.generation}
        <section class="border-t border-border pt-4">
          <SectionTitle title="Generation" />
          <dl class="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 text-[13px]">
            <dt class="text-muted-foreground">Number</dt><dd class="text-right font-mono">#{graph.generation}</dd>
            {#if graph.stats.ignoredDocuments}<dt class="text-muted-foreground">Ignored pages</dt><dd class="text-right font-mono">{graph.stats.ignoredDocuments}</dd>{/if}
            {#if graph.stats.model}<dt class="text-muted-foreground">Model</dt><dd class="truncate text-right font-mono text-[12px]" title={graph.stats.model}>{graph.stats.model}</dd>{/if}
            {#if graph.stats.graphMs !== null}<dt class="text-muted-foreground">Build time</dt><dd class="text-right">{duration(graph.stats.graphMs)}</dd>{/if}
            {#if graph.stats.costEstimate}<dt class="text-muted-foreground">Cost</dt><dd class="text-right font-mono">{graph.stats.costEstimate}</dd>{/if}
          </dl>
        </section>
      {/if}

      {#if drawn}
        <section class="border-t border-border pt-4">
          <SectionTitle title="Moving around" />
          <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
            <dt class="text-muted-foreground">Orbit</dt><dd class="text-right">Drag, arrow keys</dd>
            <dt class="text-muted-foreground">Pan</dt><dd class="text-right">Shift-drag, right-drag</dd>
            <dt class="text-muted-foreground">Zoom</dt><dd class="text-right">Scroll, pinch, + and -</dd>
            <dt class="text-muted-foreground">Fly</dt><dd class="text-right">W A S D, Q and E</dd>
            <dt class="text-muted-foreground">Go to node</dt><dd class="text-right">Double-click it</dd>
            <dt class="text-muted-foreground">Fit, reset, find</dt><dd class="text-right">F, 0, /</dd>
          </dl>
          <p class="mt-1.5 text-[12px] leading-4 text-muted-foreground">Keys work while the graph has focus.</p>
        </section>
      {/if}
    </Inspector>
  </div>
</div>
