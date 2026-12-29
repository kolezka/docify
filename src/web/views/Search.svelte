<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { Bot, Check, Copy, ExternalLink, Library, Search as SearchIcon, SlidersHorizontal } from "@lucide/svelte";
  import ViewToolbar from "../components/ViewToolbar.svelte";
  import Inspector from "../components/Inspector.svelte";
  import SectionTitle from "../components/SectionTitle.svelte";
  import { Alert } from "../components/ui/alert/index.ts";
  import { Badge } from "../components/ui/badge/index.ts";
  import * as Popover from "../components/ui/popover/index.ts";
  import * as Select from "../components/ui/select/index.ts";
  import { Slider } from "../components/ui/slider/index.ts";
  import { Segmented } from "../components/ui/tabs/index.ts";
  import { api, errorText, type Mode, type ReadResult, type SearchHit, type SearchResult } from "../lib/api.ts";
  import { scopeBody, scopeOptions } from "../lib/groups.ts";
  import { nav, registerQueryFocus } from "../lib/nav.svelte.ts";
  import { session } from "../lib/session.svelte.ts";
  import { sources } from "../lib/sources.svelte.ts";
  import { buttonVariants, cn, input, kbd, nf, searchStatusLabel, searchTone } from "../lib/ui.ts";

  let query = $state("");
  // "all" stands for every source; otherwise "group:<name>" or a source id.
  let scope = $state("all");
  let mode = $state<Mode>("combined");
  // One option state for the toolbar popover and the inspector, so both always show the same values.
  let maxTokens = $state(1500);
  let graphWeight = $state(0);

  let searching = $state(false);
  let error = $state("");
  let result = $state<SearchResult | null>(null);
  let requestMs = $state<number | "failed" | null>(null);
  // The reader shows one hit's passage, or the agent text when `agentTab` is on.
  let selected = $state<SearchHit | null>(null);
  let agentTab = $state(false);
  let passage = $state<{ id: string; read: ReadResult | null; error: string } | null>(null);
  let copied = $state(false);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let queryInput = $state<HTMLInputElement | null>(null);

  const modes: { value: Mode; label: string }[] = [
    { value: "combined", label: "Combined" },
    { value: "lexical", label: "Lexical" },
    { value: "vector", label: "Vector" },
    { value: "graph", label: "Graph" },
  ];
  const searchStages = [
    { key: "totalMs", label: "Server search" },
    { key: "embedMs", label: "Query embedding" },
    { key: "rankMs", label: "Candidate ranking" },
    { key: "rerankMs", label: "Host reranking" },
  ];
  const list = $derived(sources.list ?? []);
  const options = $derived(scopeOptions(list).map((o) => (o.value === "" ? { ...o, value: "all" } : o)));
  const current = $derived(options.find((o) => o.value === scope) ?? options[0]!);
  const noPrepared = $derived(sources.list !== null && !list.some((s) => s.activeGeneration));
  const totalMs = $derived(result ? Math.round(result.timings.totalMs ?? 0) : 0);
  const budgetPct = $derived(result ? Math.min(100, (result.tokens / Math.max(1, result.maxTokens)) * 100) : 0);

  onMount(() => {
    registerQueryFocus(() => queryInput?.focus());
    return () => registerQueryFocus(null);
  });

  // A request from the sidebar or a source page: set the scope, and search when it brings a query.
  $effect(() => {
    const req = nav.searchRequest;
    if (!req) return;
    untrack(() => {
      scope = req.scope;
      if (req.query !== undefined) query = req.query;
      if (query.trim()) void runSearch();
      else queueMicrotask(() => queryInput?.focus());
    });
  });

  // A group or source that went away leaves the scope at All sources rather than searching nothing.
  $effect(() => {
    if (sources.list && !options.some((o) => o.value === scope)) scope = "all";
  });

  function submit(ev: SubmitEvent) {
    ev.preventDefault();
    void runSearch();
  }

  // A search asked for while one runs is not dropped: it runs when the current one ends, with the query and
  // scope as they are then, and the outdated answer is not shown.
  let searchAgain = false;
  async function runSearch() {
    if (!query.trim()) return;
    if (searching) {
      searchAgain = true;
      return;
    }
    searching = true;
    error = "";
    // A scope names one source by id, which is exact even when two sources share a library and version.
    const body: Record<string, unknown> = { query, mode, maxTokens: Number(maxTokens), graphWeight: Number(graphWeight), ...scopeBody(scope === "all" ? "" : scope, list) };
    const start = performance.now();
    try {
      const answer = await api<SearchResult>("/api/search", { method: "POST", body });
      if (!searchAgain) {
        requestMs = Math.round(performance.now() - start);
        result = answer;
        agentTab = false;
        passage = null;
        selected = null;
        if (answer.hits[0]) void open(answer.hits[0]);
      }
    } catch (err) {
      if (!searchAgain) {
        requestMs = "failed";
        error = errorText(err);
      }
    } finally {
      searching = false;
      if (searchAgain) {
        searchAgain = false;
        void runSearch();
      }
    }
  }

  async function open(hit: SearchHit) {
    selected = hit;
    agentTab = false;
    copied = false;
    if (passage?.id === hit.id && passage.read) return;
    passage = { id: hit.id, read: null, error: "" };
    try {
      const read = await api<ReadResult>(`/api/read/${hit.id}`);
      if (passage?.id === hit.id) passage = { id: hit.id, read, error: "" };
    } catch (err) {
      if (passage?.id === hit.id) passage = { id: hit.id, read: null, error: errorText(err) };
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => (copied = false), 1500);
    } catch (err) {
      error = `Could not copy: ${errorText(err)}`;
    }
  }

  const clampTokens = (v: number) => Math.max(200, Math.min(20000, Math.round(v / 100) * 100 || 200));
  const clampWeight = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));

  const title = (hit: SearchHit) => hit.citation.headingPath.at(-1) ?? hit.citation.document;
  const parents = (hit: SearchHit) => hit.citation.headingPath.slice(0, -1);
  const lines = (hit: SearchHit) => `lines ${hit.citation.lines[0]}-${hit.citation.lines[1]}`;
  // Warnings that name an older generation in use go first in the inspector; the rest follow.
  const nonce = $derived(result ? (/<<<doc ([0-9a-f]+)/.exec(result.text)?.[1] ?? null) : null);
</script>

{#snippet optionFields(prefix: string)}
  <div>
    <div class="mb-2 flex items-center justify-between">
      <label for={`${prefix}-mt`} class="text-[13px] font-medium">Max tokens</label>
      <input
        id={`${prefix}-mt`}
        type="number"
        min="200"
        max="20000"
        step="100"
        class={input({ mono: true, class: "h-7 w-20 px-2 text-right" })}
        value={maxTokens}
        onchange={(e) => (maxTokens = clampTokens(Number(e.currentTarget.value)))}
      />
    </div>
    <Slider bind:value={maxTokens} min={200} max={20000} step={100} aria-label="Max tokens" />
    <p class="mt-1 flex justify-between font-mono text-[12px] text-muted-foreground"><span>200</span><span>20,000</span></p>
  </div>
  <div>
    <div class="mb-2 flex items-center justify-between">
      <label for={`${prefix}-gw`} class="text-[13px] font-medium">Graph weight</label>
      <input
        id={`${prefix}-gw`}
        type="number"
        min="0"
        max="1"
        step="0.05"
        class={input({ mono: true, class: "h-7 w-20 px-2 text-right" })}
        value={graphWeight}
        onchange={(e) => (graphWeight = clampWeight(Number(e.currentTarget.value)))}
      />
    </div>
    <Slider bind:value={graphWeight} min={0} max={1} step={0.05} aria-label="Graph weight" />
    <p class="mt-1 text-[13px] text-muted-foreground">Graph weight applies to Combined mode.</p>
  </div>
{/snippet}

{#snippet benchmark(className = "")}
  <section class={cn("border-t border-border pt-4", className)} aria-label="Search benchmark">
    <SectionTitle title="Search benchmark" />
    <div aria-live="polite" class="text-[13px] text-muted-foreground">
      {#if searching}
        <p>Measuring this search…</p>
      {:else if requestMs === "failed"}
        <p>No timings for the failed search.</p>
      {:else if typeof requestMs === "number" && result}
        <p>Last completed search · {modes.find((m) => m.value === result.mode)?.label}</p>
        <dl class="mt-2 grid grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-1">
          <dt>Search request</dt><dd class="text-right font-mono text-foreground">{nf(requestMs)} ms</dd>
          {#each searchStages as stage (stage.key)}
            {@const ms = result.timings[stage.key]}
            {#if ms !== undefined}
              <dt>{stage.label}</dt><dd class="text-right font-mono text-foreground">{nf(ms)} ms</dd>
            {/if}
          {/each}
          <dt>Passages returned</dt><dd class="text-right font-mono text-foreground">{nf(result.hits.length)}</dd>
        </dl>
      {:else}
        <p>Run a search to see timings.</p>
      {/if}
    </div>
  </section>
{/snippet}

<section class="flex min-h-0 flex-1 flex-col" aria-label="Search">
  <ViewToolbar title="Search" inspector="search">
    {#snippet center()}
      <form class="flex w-full max-w-[720px] min-w-0 items-center gap-2" onsubmit={submit} role="search">
        <label class="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md border border-input bg-background px-3 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/20">
          <SearchIcon size={16} strokeWidth={1.75} class="text-muted-foreground" aria-hidden="true" />
          <span class="sr-only">Query</span>
          <input
            bind:this={queryInput}
            class="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted-foreground"
            name="query"
            placeholder="Question, API symbol or error"
            autocomplete="off"
            required
            bind:value={query}
          />
          <kbd class={cn(kbd, "rounded border border-border px-1.5 max-sm:hidden")} title="Press ⌘K to search">⌘K</kbd>
        </label>
        <Select.Root type="single" value={scope} onValueChange={(v) => (scope = v)} items={options.map((o) => ({ value: o.value, label: o.label }))}>
          <Select.Trigger class="h-9 w-[168px] max-md:w-11 max-md:px-0 max-md:[&>svg:last-child]:hidden" aria-label={`Scope: ${current.trigger}`}>
            <Library size={16} strokeWidth={1.75} class="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span class="min-w-0 flex-1 truncate text-left max-md:hidden">{current.trigger}</span>
          </Select.Trigger>
          <Select.Content class="w-[260px]" align="end">
            {#each options.filter((o) => o.section === "all") as o (o.value)}<Select.Item value={o.value} label={o.label} />{/each}
            {#if options.some((o) => o.section === "groups")}
              <Select.Group>
                <Select.GroupHeading>Groups</Select.GroupHeading>
                {#each options.filter((o) => o.section === "groups") as o (o.value)}<Select.Item value={o.value} label={o.label} note={o.note} />{/each}
              </Select.Group>
            {/if}
            {#if options.some((o) => o.section === "sources")}
              <Select.Group>
                <Select.GroupHeading>Sources</Select.GroupHeading>
                {#each options.filter((o) => o.section === "sources") as o (o.value)}<Select.Item value={o.value} label={o.label} />{/each}
              </Select.Group>
            {/if}
          </Select.Content>
        </Select.Root>
        <Popover.Root>
          <Popover.Trigger class={cn(buttonVariants({ variant: "outline", size: "icon" }), "size-9")} aria-label="Search options" title="Search options"><SlidersHorizontal size={16} strokeWidth={1.75} /></Popover.Trigger>
          <Popover.Content class="flex max-h-[var(--bits-popover-content-available-height)] w-[280px] flex-col gap-4 overflow-y-auto [&>*]:shrink-0">
            <p class="text-[13px] font-medium">Search options</p>
            <div>
              <p class="mb-2 text-[13px] font-medium">Mode</p>
              <Segmented options={modes} bind:value={mode} label="Search mode" class="grid w-full grid-cols-4 [&>button]:px-1" />
            </div>
            {@render optionFields("pop")}
            {@render benchmark(nav.inspector.search ? "lg:hidden" : "")}
          </Popover.Content>
        </Popover.Root>
        <button type="submit" class={buttonVariants({ variant: "default", class: "h-9" })} disabled={searching}>{searching ? "Searching…" : "Search"}</button>
      </form>
    {/snippet}
  </ViewToolbar>

  <div class="flex min-h-0 flex-1 max-md:flex-col max-md:overflow-y-auto">
    {#if result}
      <section class="flex shrink-0 flex-col border-r border-border md:w-[340px] max-md:max-h-[45vh] max-md:border-r-0 max-md:border-b" aria-label="Results">
        <div class="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
          <Badge tone={searchTone(result.status)} label={searchStatusLabel(result.status)} />
          <span class="text-[13px] text-muted-foreground"><span class="font-mono">{result.hits.length}</span> {result.hits.length === 1 ? "passage" : "passages"} · <span class="font-mono">{nf(totalMs)} ms</span></span>
        </div>
        <ul class="min-h-0 flex-1 overflow-y-auto p-2">
          {#each result.hits as hit, i (hit.id)}
            {@const on = !agentTab && selected?.id === hit.id}
            <li>
              <button type="button" onclick={() => open(hit)} aria-current={on ? "true" : undefined} class={cn("w-full rounded-lg px-3 py-2.5 text-left", on ? "bg-accent" : "hover:bg-muted")}>
                <span class="flex items-baseline gap-2">
                  <span class={cn("flex-1 truncate font-medium", on && "text-accent-foreground")}>{title(hit)}</span>
                  <span class={cn("font-mono text-[12px]", on ? "text-accent-foreground" : "text-muted-foreground")}>#{i + 1}</span>
                </span>
                <span class="block truncate text-[13px] text-muted-foreground">{[parents(hit).join(" › "), hit.citation.library].filter(Boolean).join(" · ")}</span>
                <span class="flex items-center gap-2 font-mono text-[12px] text-muted-foreground">{lines(hit)}{#if hit.truncated}<span class="rounded border border-border px-1 font-sans">truncated</span>{/if}</span>
              </button>
            </li>
          {/each}
          <li>
            <button type="button" onclick={() => ((agentTab = true), (copied = false))} aria-current={agentTab ? "true" : undefined} class={cn("mt-1 flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left", agentTab ? "bg-accent" : "hover:bg-muted")}>
              <Bot size={16} strokeWidth={1.75} class="text-muted-foreground" aria-hidden="true" />
              <span class="flex-1"><span class={cn("block font-medium", agentTab && "text-accent-foreground")}>Show agent text</span><span class="block text-[13px] text-muted-foreground">The exact text an agent receives for this query</span></span>
            </button>
          </li>
        </ul>
        {#if result.omitted > 0}
          <div class="shrink-0 border-t border-border px-4 py-3 text-[13px] text-muted-foreground">
            <span class="font-mono">{nf(result.omitted)}</span> more {result.omitted === 1 ? "passage" : "passages"} matched but did not fit in <span class="font-mono">{nf(result.maxTokens)}</span> tokens. Raise Max tokens in the inspector to see them.
          </div>
        {/if}
      </section>
    {/if}

    <section class="flex min-h-[320px] min-w-0 flex-1 flex-col" aria-label="Reader">
      {#if error}<div class="px-6 pt-4"><Alert tone="bad">{error}</Alert></div>{/if}
      {#if result && (result.warnings.length || result.notIndexed.length)}
        <!-- The inspector holds these; when it is hidden or the window is narrow they show here. -->
        <div class={cn("flex flex-col gap-2 px-6 pt-4", nav.inspector.search && "lg:hidden")}>
          {#each result.warnings as w, i (i)}<Alert tone="warn"><span class="line-clamp-3" title={w}>{w}</span></Alert>{/each}
          {#if result.notIndexed.length}<p class="text-[13px] text-muted-foreground">Not indexed: <span class="font-mono text-[12px]">{result.notIndexed.join(", ")}</span></p>{/if}
        </div>
      {/if}
      {#if result && (agentTab || selected)}
        {@const hit = agentTab ? null : selected}
        <div class="flex flex-wrap items-start gap-3 px-6 pt-5 pb-4">
          <div class="min-w-0 flex-1">
            <p class="text-[13px] text-muted-foreground">{hit ? parents(hit).join(" › ") || hit.citation.library : "Agent text"}</p>
            <h2 class="text-[20px] leading-7 font-semibold break-words">{hit ? title(hit) : "What an agent receives"}</h2>
            <p class="mt-1 truncate font-mono text-[12px] text-muted-foreground">
              {hit ? `${hit.citation.source} · ${lines(hit)} · ${hit.id}` : `status: ${result.status} · ${nf(result.tokens)} / ${nf(result.maxTokens)} tokens${nonce ? ` · nonce ${nonce}` : ""}`}
            </p>
          </div>
          <button type="button" class={buttonVariants({ variant: "outline" })} onclick={() => copy(hit ? hit.id : result!.text)}>
            {#if copied}<Check size={16} strokeWidth={1.75} />Copied{:else}<Copy size={16} strokeWidth={1.75} />{hit ? "Copy ID" : "Copy text"}{/if}
          </button>
          {#if hit?.citation.url}<a class={buttonVariants({ variant: "outline" })} href={hit.citation.url} target="_blank" rel="noreferrer"><ExternalLink size={16} strokeWidth={1.75} />Open page</a>{/if}
        </div>
        <div class="px-6">
          <Segmented
            role="tablist"
            label="Reader"
            options={[
              { value: "passage", label: "Passage" },
              { value: "agent", label: "Agent text" },
            ]}
            value={agentTab ? "agent" : "passage"}
            onchange={(v) => {
              if (v === "agent") agentTab = true;
              else if (selected) void open(selected);
              else if (result?.hits[0]) void open(result.hits[0]);
            }}
          />
        </div>
        <div class="m-6 mt-3 min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-code p-5 font-mono text-[13px] leading-[1.6] break-words whitespace-pre-wrap" role="tabpanel" tabindex="0">{#if agentTab}{result.text}{:else if passage?.id === hit?.id && passage?.error}<span class="font-sans text-bad">{passage.error}</span>{:else if passage?.id === hit?.id && passage?.read}{passage.read.passage ?? passage.read.text}{:else}<span class="font-sans text-muted-foreground">Loading passage…</span>{/if}</div>
      {:else if result}
        <div class="grid flex-1 place-items-center p-8 text-center">
          <div>
            <p class="font-medium">{searchStatusLabel(result.status)}</p>
            <p class="mt-1 max-w-sm text-[13px] text-muted-foreground">No passage to show. The agent text says what an agent would receive.</p>
            <button type="button" class={cn(buttonVariants({ variant: "outline" }), "mt-3")} onclick={() => (agentTab = true)}>Show agent text</button>
          </div>
        </div>
      {:else if noPrepared}
        <div class="grid flex-1 place-items-center p-8 text-center">
          <div>
            <p class="font-medium">Nothing to search yet</p>
            <p class="mt-1 max-w-sm text-[13px] text-muted-foreground">{session.admin ? "Add a documentation source and prepare it to search it here." : "An administrator adds and prepares sources."}</p>
            {#if session.admin}<button type="button" class={cn(buttonVariants({ variant: "default" }), "mt-3")} onclick={() => (nav.addingSource = true)}>Add Source</button>{/if}
          </div>
        </div>
      {:else}
        <div class="grid flex-1 place-items-center p-8 text-center">
          <p class="max-w-sm text-[13px] text-muted-foreground">Search your prepared documentation. The agent text shows exactly what an agent receives.</p>
        </div>
      {/if}
    </section>

    <Inspector key="search">
      <div>
        <SectionTitle title="Mode" />
        <Segmented options={modes} bind:value={mode} label="Search mode" class="grid h-auto w-full grid-cols-2 gap-1 [&>button]:h-7" />
      </div>
      {@render optionFields("ins")}
      {@render benchmark()}
      {#if result}
        <div class="border-t border-border pt-4">
          <SectionTitle title="Budget" />
          <div class="h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true"><span class="block h-full rounded-full bg-primary" style:width={`${budgetPct.toFixed(0)}%`}></span></div>
          <p class="mt-1.5 font-mono text-[13px]">{nf(result.tokens)} / {nf(result.maxTokens)} tokens</p>
          <p class="text-[13px] text-muted-foreground">Text handed to agents for this query.</p>
        </div>
        {#each result.warnings as w, i (i)}
          <Alert tone="warn" title={/older generation|serving older/i.test(w) ? "Older generation in use" : "Warning"}><span class="line-clamp-6" title={w}>{w}</span></Alert>
        {/each}
        {#if result.notIndexed.length}
          <p class="text-[13px] text-muted-foreground">Not indexed: {#each result.notIndexed as id, i (id)}{#if i}, {/if}<span class="font-mono text-[12px]">{id}</span>{/each}</p>
        {/if}
      {/if}
    </Inspector>
  </div>
</section>
