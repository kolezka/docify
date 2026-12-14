<script lang="ts">
  import { tick, untrack } from "svelte";
  import { ArrowDown, ArrowDownToLine, Bot, ChevronDown, ChevronRight, ChevronsUpDown, CircleX, Copy, Download, Ellipsis, Library, Pause, Search, TriangleAlert, X } from "@lucide/svelte";
  import ViewToolbar from "../components/ViewToolbar.svelte";
  import { Alert } from "../components/ui/alert/index.ts";
  import { Badge } from "../components/ui/badge/index.ts";
  import * as DropdownMenu from "../components/ui/dropdown-menu/index.ts";
  import * as Select from "../components/ui/select/index.ts";
  import { api, errorText } from "../lib/api.ts";
  import type { LogFeedState } from "../lib/log-feed.ts";
  import { ApiError } from "../lib/api.ts";
  import { filterChips, filterLog, isAgent, isFiltered, levelCounts, logQuery, logTime, newSince, NO_FILTER, plainLines, searchOf, statusList, tokensText, type LevelFilter, type LogFilter, type LogRow } from "../lib/log-filter.ts";
  import { PagedLogs } from "../lib/paged-logs.ts";
  import { nav } from "../lib/nav.svelte.ts";
  import { sources } from "../lib/sources.svelte.ts";
  import { toast } from "../lib/toast.svelte.ts";
  import { buttonVariants, cn, nf, searchStatusLabel, searchTone } from "../lib/ui.ts";

  // How many matching lines are in the page at once; older ones come in steps.
  const PAGE = 1000;

  let feedState = $state<LogFeedState>({ lines: [], loading: true, live: false, capped: false, error: "" });
  let loadOlder = $state<(() => Promise<void>) | undefined>();
  let hasOlder = $state(false);

  let filter = $state<LogFilter>({ ...NO_FILTER });
  let follow = $state(true);
  let wrap = $state(true);
  let times = $state(true);
  let shownCount = $state(PAGE);
  // The newest line seen while following; lines after it are "new" while paused.
  let seenSeq = $state<number | null>(null);
  // Expanded agent requests: seq -> their response text, or the error that kept it from loading.
  let open = $state<Record<number, { text: string | null; truncated: boolean; error: string }>>({});

  let scroller = $state<HTMLElement | null>(null);
  let filterInput = $state<HTMLInputElement | null>(null);

  // History comes filtered by the server; lines that arrive live are not, so the same rule runs here too.
  const lines = $derived(feedState.lines as LogRow[]);
  const matching = $derived(filterLog(lines, filter));
  const shown = $derived(matching.slice(-shownCount));
  const chips = $derived(filterChips(filter));
  const fresh = $derived(follow ? 0 : newSince(lines, seenSeq, filter));
  const connected = $derived(feedState.live && !sources.liveNotice);
  // Level counts need every level, so they are taken while no level is chosen and kept for the same other filters.
  const otherKey = $derived(JSON.stringify({ ...filter, level: "all" }));
  let counted = $state<{ key: string; warnings: number; errors: number } | null>(null);
  $effect(() => {
    const c = feedState.loading ? null : levelCounts(lines, filter);
    if (c) counted = { key: otherKey, ...c };
  });
  const counts = $derived(counted && counted.key === otherKey ? counted : null);

  // Registered sources, then any other source the loaded lines name (a removed source, the server itself).
  const sourceOptions = $derived.by(() => {
    const ids = new Set((sources.list ?? []).map((x) => x.id));
    for (const l of lines) if (!isAgent(l)) ids.add(l.source);
    if (filter.source !== "all" && filter.source !== "agents") ids.add(filter.source);
    return [
      { value: "all", label: "All activity", section: "all" },
      { value: "agents", label: "Agent requests", section: "agents" },
      ...[...ids].sort().map((id) => ({ value: id, label: id, section: "sources" })),
    ];
  });
  const sourceLabel = $derived(sourceOptions.find((o) => o.value === filter.source)?.label ?? filter.source);

  // Any change of the text (a chip, Clear all, Clear Filters) drops a pending typed value, so it cannot come back.
  function setFilter(patch: Partial<LogFilter>) {
    if (patch.text !== undefined) stopTextTimer();
    filter = { ...filter, ...patch };
    shownCount = PAGE;
  }

  // The text filter goes to the server after a short pause in typing.
  let textDraft = $state("");
  let textTimer: ReturnType<typeof setTimeout> | undefined;
  function stopTextTimer() {
    clearTimeout(textTimer);
    textTimer = undefined;
  }
  function typeText(value: string) {
    textDraft = value;
    stopTextTimer();
    textTimer = setTimeout(() => {
      textTimer = undefined;
      setFilter({ text: value });
    }, 250);
  }
  $effect(() => {
    if (filter.text !== textDraft.trim() && !textTimer) textDraft = filter.text;
  });

  // Following keeps the newest line in view; scrolling up pauses, the pill or Follow jumps back.
  async function toBottom() {
    await tick();
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }
  $effect(() => {
    void shown.length;
    void lines.at(-1)?.seq;
    if (follow) {
      seenSeq = lines.at(-1)?.seq ?? null;
      void toBottom();
    }
  });

  function setFollow(on: boolean) {
    follow = on;
    if (on) void toBottom();
  }

  function onScroll() {
    if (!scroller) return;
    const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 8;
    if (follow && !atBottom) follow = false;
    else if (!follow && atBottom && !Object.keys(open).length) follow = true;
  }

  async function toggle(line: LogRow) {
    if (open[line.seq]) {
      const { [line.seq]: _, ...rest } = open;
      open = rest;
      return;
    }
    follow = false;
    open = { ...open, [line.seq]: { text: null, truncated: false, error: "" } };
    if (!line.hasResponse) {
      open = { ...open, [line.seq]: { text: null, truncated: false, error: "The response of this request was not kept. Only the newest agent requests keep theirs." } };
      return;
    }
    try {
      const r = await api<{ text: string; truncated: boolean }>(`/api/logs/${line.seq}/response`);
      if (open[line.seq]) open = { ...open, [line.seq]: { text: r.text, truncated: r.truncated, error: "" } };
    } catch (err) {
      if (open[line.seq]) open = { ...open, [line.seq]: { text: null, truncated: false, error: errorText(err) } };
    }
  }

  function expandAll() {
    for (const l of shown) if (isAgent(l) && !open[l.seq]) void toggle(l);
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.show(what);
    } catch {
      toast.show("Could not copy. Select the text and copy it by hand.", "bad");
    }
  }

  function download() {
    const blob = new Blob([plainLines(matching, true) + "\n"], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().slice(0, 10);
    Object.assign(document.createElement("a"), { href: url, download: `docify-logs-${stamp}.txt` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }


  function key(e: KeyboardEvent) {
    if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    e.preventDefault();
    filterInput?.focus();
  }

  // One feed per filter: history pages from the server with the filter applied, then the live lines after it.
  // A server that takes one level only answers 400 to "warn,error"; the level is then filtered here instead.
  let levelFallback = false;
  $effect(() => {
    // Only the filter starts a new feed; everything the feed writes is untracked, or each write would restart it.
    const f = { ...filter };
    untrack(() => startFeed(f));
    return () => stopFeed?.();
  });
  let stopFeed: (() => void) | undefined;
  function startFeed(f: LogFilter) {
    stopFeed?.();
    let stopped = false;
    let leave: (() => void) | undefined;
    let feed: PagedLogs;
    const start = () => {
      const page = (before: number | null, signal: AbortSignal) => {
        const query = logQuery(f, levelFallback);
        query.set("limit", "1000");
        if (before === null) query.set("tail", "1");
        else query.set("before", String(before));
        return api(`/api/logs?${query}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
      };
      feed = new PagedLogs(
        async (before, signal) => {
          try {
            return await page(before, signal);
          } catch (err) {
            // The level list is refused by a server that takes one level: ask again without it.
            if (!(err instanceof ApiError && err.code === "invalid_input" && (err.field === "level" || err.message.startsWith("level:")) && f.level === "warnings" && !levelFallback)) throw err;
            levelFallback = true;
            return page(before, signal);
          }
        },
        (next) => {
          if (stopped) return;
          feedState = next;
          hasOlder = feed.hasOlder;
        },
      );
      loadOlder = async () => {
        await feed.load();
        if (stopped) return;
        hasOlder = feed.hasOlder;
        if (!feed.state.error) leave ??= sources.live.logs(() => feed.after, (entries) => feed.append(entries));
      };
      void loadOlder();
    };
    feedState = { lines: [], loading: true, live: false, capped: false, error: "" };
    open = {};
    start();
    stopFeed = () => {
      stopped = true;
      leave?.();
      feed.dispose();
      stopFeed = undefined;
    };
  }

  const LEVELS: { value: LevelFilter; label: string }[] = [
    { value: "all", label: "All" },
    { value: "warnings", label: "Warnings" },
    { value: "errors", label: "Errors" },
  ];
</script>

<svelte:window onkeydown={key} />

<ViewToolbar>
  {#snippet heading()}
    <span class="flex shrink-0 items-center gap-2">
      <h1 class="text-[15px] font-semibold">Logs</h1>
      <span class="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground" aria-live="polite">
        {#if feedState.loading}<span class="size-1.5 rounded-full bg-muted-foreground"></span>Loading
        {:else if !connected}<span class="size-1.5 rounded-full bg-bad"></span>Disconnected
        {:else if follow}<span class="size-1.5 rounded-full bg-ok motion-safe:animate-pulse"></span>Live
        {:else}<span class="size-1.5 rounded-full bg-muted-foreground"></span>Paused{/if}
      </span>
    </span>
  {/snippet}
  {#snippet center()}
    <label class="flex h-8 w-full max-w-[360px] items-center gap-2 rounded-md border border-input bg-background px-2.5 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/20">
      <Search size={16} strokeWidth={1.75} class="text-muted-foreground" aria-hidden="true" />
      <span class="sr-only">Filter lines</span>
      <input
        bind:this={filterInput}
        value={textDraft}
        oninput={(e) => typeText(e.currentTarget.value)}
        class="min-w-0 flex-1 bg-transparent font-mono text-[13px] outline-none placeholder:font-sans placeholder:text-muted-foreground"
        placeholder="Filter lines or sources"
      />
      <kbd class="font-mono text-[12px] text-muted-foreground" title="Press / to filter">/</kbd>
    </label>
  {/snippet}
  {#snippet trailing()}
    <div class="inline-flex h-8 items-center gap-0.5 rounded-lg bg-muted p-0.5 text-[13px] max-xl:hidden" role="radiogroup" aria-label="Level">
      {#each LEVELS as lv (lv.value)}
        {@const on = filter.level === lv.value}
        <button
          type="button"
          role="radio"
          aria-checked={on}
          class={cn("inline-flex h-full items-center gap-1.5 rounded-md px-2.5 text-muted-foreground hover:text-foreground", on && "bg-background font-medium text-foreground shadow-[0_1px_2px_oklch(0_0_0/10%)] dark:bg-white/12")}
          onclick={() => setFilter({ level: lv.value })}
        >
          {#if lv.value === "warnings"}<TriangleAlert size={16} strokeWidth={1.75} class="text-warn" aria-hidden="true" />{:else if lv.value === "errors"}<CircleX size={16} strokeWidth={1.75} class="text-bad" aria-hidden="true" />{/if}
          {lv.label}
          {#if lv.value !== "all" && counts}<span class="font-mono text-[12px] text-muted-foreground" title="In the loaded lines">{nf(lv.value === "warnings" ? counts.warnings : counts.errors)}</span>{/if}
        </button>
      {/each}
    </div>
    <Select.Root type="single" value={filter.source} onValueChange={(v) => v && setFilter({ source: v })} items={sourceOptions.map((o) => ({ value: o.value, label: o.label }))}>
      <Select.Trigger class="w-[208px] max-lg:w-11 max-lg:px-0 max-lg:[&>svg:last-child]:hidden" aria-label={`Source: ${sourceLabel}`}>
        <Library size={16} strokeWidth={1.75} class="shrink-0 text-muted-foreground" aria-hidden="true" />
        <span class="min-w-0 flex-1 truncate text-left max-lg:hidden">{sourceLabel}</span>
      </Select.Trigger>
      <Select.Content align="end" class="w-[240px]">
        <Select.Item value="all" label="All activity" />
        <Select.Group>
          <Select.GroupHeading>Agents</Select.GroupHeading>
          <Select.Item value="agents" label="Agent requests" />
        </Select.Group>
        {#if sourceOptions.some((o) => o.section === "sources")}
          <Select.Group>
            <Select.GroupHeading>Sources</Select.GroupHeading>
            {#each sourceOptions.filter((o) => o.section === "sources") as o (o.value)}<Select.Item value={o.value} label={o.label} />{/each}
          </Select.Group>
        {/if}
      </Select.Content>
    </Select.Root>
    <span class="h-5 w-px bg-border max-md:hidden" aria-hidden="true"></span>
    <button
      type="button"
      class={buttonVariants({ variant: "icon", size: "icon" })}
      aria-pressed={follow}
      aria-label={follow ? "Pause live updates" : "Follow new lines"}
      title={follow ? "Pause live updates" : "Follow new lines"}
      onclick={() => setFollow(!follow)}>{#if follow}<Pause size={16} strokeWidth={1.75} />{:else}<ArrowDownToLine size={16} strokeWidth={1.75} />{/if}</button
    >
    <DropdownMenu.Root>
      <DropdownMenu.Trigger class={buttonVariants({ variant: "icon", size: "icon" })} aria-label="View options" title="View options"><Ellipsis size={16} strokeWidth={1.75} /></DropdownMenu.Trigger>
      <DropdownMenu.Content align="end" class="w-[232px]">
        <!-- Narrow windows: the level segment moves in here. -->
        <div class="xl:hidden">
          <DropdownMenu.Label>Level</DropdownMenu.Label>
          <DropdownMenu.RadioGroup value={filter.level} onValueChange={(v) => setFilter({ level: v as LevelFilter })}>
            {#each LEVELS as lv (lv.value)}<DropdownMenu.RadioItem value={lv.value}>{lv.label}{#if lv.value !== "all" && counts} <span class="font-mono text-[12px] text-muted-foreground">{nf(lv.value === "warnings" ? counts.warnings : counts.errors)}</span>{/if}</DropdownMenu.RadioItem>{/each}
          </DropdownMenu.RadioGroup>
          <DropdownMenu.Separator />
        </div>
        <DropdownMenu.CheckboxItem bind:checked={wrap} closeOnSelect={false}>Wrap long lines</DropdownMenu.CheckboxItem>
        <DropdownMenu.CheckboxItem bind:checked={times} closeOnSelect={false}>Show time</DropdownMenu.CheckboxItem>
        <DropdownMenu.CheckboxItem checked={filter.showAgents} onCheckedChange={(v) => setFilter({ showAgents: v })} closeOnSelect={false}>Show agent requests</DropdownMenu.CheckboxItem>
        <DropdownMenu.Item onSelect={expandAll}><ChevronsUpDown size={16} strokeWidth={1.75} class="text-muted-foreground" />Expand all responses</DropdownMenu.Item>
        <DropdownMenu.Separator />
        <DropdownMenu.Item onSelect={() => copy(plainLines(shown, times), `Copied ${nf(shown.length)} ${shown.length === 1 ? "line" : "lines"}`)}><Copy size={16} strokeWidth={1.75} class="text-muted-foreground" />Copy visible lines</DropdownMenu.Item>
        <DropdownMenu.Item onSelect={download}><Download size={16} strokeWidth={1.75} class="text-muted-foreground" />Download log</DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  {/snippet}
</ViewToolbar>

<div class="flex min-h-0 flex-1 flex-col">
  <div class="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-1 text-[12px] text-muted-foreground">
    <span class="whitespace-nowrap" aria-live="polite">{nf(matching.length)} {matching.length === 1 ? "line" : "lines"}{isFiltered(filter) ? " match" : ""}</span>
    <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
      {#each chips as c (c.label)}
        <button type="button" class="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-background px-2 text-[12px] text-foreground hover:bg-muted" aria-label={`Remove filter ${c.label}`} onclick={() => (c.clear.text !== undefined && (textDraft = ""), setFilter(c.clear))}>{c.label}<X size={12} strokeWidth={1.75} aria-hidden="true" /></button>
      {/each}
      {#if isFiltered(filter)}<button type="button" class="text-[12px] text-primary hover:underline" onclick={() => ((textDraft = ""), setFilter({ ...NO_FILTER }))}>Clear all</button>{/if}
    </div>
    <span class="max-lg:hidden">Docify activity, Graphify output and agent requests over MCP</span>
  </div>

  {#if feedState.error}
    <div class="px-4 pt-3">
      <Alert tone="bad">
        {feedState.error} Lines loaded before stay visible.
        {#snippet action()}<button type="button" class={buttonVariants({ variant: "outline", size: "sm" })} onclick={() => loadOlder?.()}>Retry</button>{/snippet}
      </Alert>
    </div>
  {/if}

  <div class="relative min-h-0 flex-1">
    <div bind:this={scroller} onscroll={onScroll} class="absolute inset-0 overflow-y-auto bg-card py-1" role="table" aria-label="Log lines">
      {#if feedState.capped}<p class="px-4 py-1 text-[12px] text-muted-foreground">Older lines were dropped. Only the latest 10,000 lines are kept.</p>{/if}
      {#if matching.length > shown.length || hasOlder}
        <div class="px-4 py-1.5">
          <button
            type="button"
            class={buttonVariants({ variant: "outline", size: "sm" })}
            onclick={async () => {
              if (matching.length > shown.length) shownCount += PAGE;
              else await loadOlder?.();
            }}>Show older lines</button
          >
        </div>
      {/if}
      <div role="rowgroup">
        {#each shown as line (line.seq)}
          {#if isAgent(line)}
            {@const st = open[line.seq]}
            {@const again = searchOf(line)}
            <div class={cn(st && "bg-muted/50")} role="row">
              <button type="button" class="flex w-full items-start gap-3 px-4 py-1 text-left font-mono text-[12px] leading-5 hover:bg-muted/60" aria-expanded={!!st} onclick={() => toggle(line)}>
                <span class="w-4 shrink-0 pt-0.5 text-primary" role="cell"><Bot size={16} strokeWidth={1.75} aria-hidden="true" /><span class="sr-only">Agent request</span></span>
                {#if times}<span class="w-[112px] shrink-0 whitespace-nowrap text-muted-foreground" role="cell">{logTime(line.ts)}</span>{/if}
                <span class="w-[150px] shrink-0 truncate font-sans text-[12px] font-medium text-primary max-sm:w-[96px]" role="cell">Agent · {line.tool ?? "request"}</span>
                <span class={cn("min-w-0 flex-1", wrap ? "break-words whitespace-pre-wrap" : "truncate")} role="cell">{line.text}</span>
                <span class="shrink-0 pt-0.5 text-muted-foreground" aria-hidden="true">{#if st}<ChevronDown size={16} strokeWidth={1.75} />{:else}<ChevronRight size={16} strokeWidth={1.75} />{/if}</span>
              </button>
              {#if st}
                <div class={cn("mr-4 mb-2 rounded-lg border border-border bg-background max-sm:ml-4", times ? "ml-[152px]" : "ml-[28px]")}>
                  <div class="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-3 py-2 text-[12px]">
                    {#if line.client}<span><span class="text-muted-foreground">Client</span> {line.client}</span>{/if}
                    {#if line.status}<span class="flex items-center gap-1.5"><span class="text-muted-foreground">Status</span> {#each statusList(line.status) as st (st)}<Badge tone={searchTone(st)} label={line.tool === "docs_search" ? searchStatusLabel(st) : st} />{/each}</span>{/if}
                    {#if tokensText(line.tokens)}<span><span class="text-muted-foreground">Tokens</span> <span class="font-mono">{tokensText(line.tokens)}</span></span>{/if}
                    <span class="flex-1"></span>
                    {#if st.text !== null}<button type="button" class={buttonVariants({ variant: "outline", size: "sm" })} onclick={() => copy(st.text!, "Response copied")}><Copy size={16} strokeWidth={1.75} />Copy Response</button>{/if}
                    {#if again}<button type="button" class={buttonVariants({ variant: "outline", size: "sm" })} onclick={() => nav.searchScope(again.scope, again.query)}><Search size={16} strokeWidth={1.75} />Open in Search</button>{/if}
                  </div>
                  {#if st.error}
                    <p class="px-3 py-2 text-[12px] text-muted-foreground">{st.error}</p>
                  {:else if st.text === null}
                    <p class="px-3 py-2 text-[12px] text-muted-foreground" role="status">Loading the response…</p>
                  {:else}
                    <p class="px-3 pt-2 text-[12px] text-muted-foreground">Exact text the agent received{st.truncated ? ", cut at 64 KiB" : ""}</p>
                    <pre class="max-h-[320px] overflow-auto px-3 pt-1 pb-3 font-mono text-[12px] leading-5 whitespace-pre-wrap">{st.text}</pre>
                  {/if}
                </div>
              {/if}
            </div>
          {:else}
            <div
              class={cn(
                "flex items-start gap-3 px-4 py-1 font-mono text-[12px] leading-5 hover:bg-muted/60 max-sm:flex-wrap max-sm:gap-y-0",
                line.level === "error" && "bg-bad/5 shadow-[inset_2px_0_0_var(--bad)]",
                line.level === "warn" && "bg-warn/5 shadow-[inset_2px_0_0_var(--warn)]",
              )}
              role="row"
            >
              <span class={cn("w-4 shrink-0 pt-0.5", line.level === "warn" ? "text-warn" : "text-bad")} role="cell">
                {#if line.level === "warn"}<TriangleAlert size={16} strokeWidth={1.75} aria-hidden="true" /><span class="sr-only">Warning</span>{:else if line.level === "error"}<CircleX size={16} strokeWidth={1.75} aria-hidden="true" /><span class="sr-only">Error</span>{/if}
              </span>
              {#if times}<span class="w-[112px] shrink-0 whitespace-nowrap text-muted-foreground max-sm:w-auto" role="cell" title={line.ts}>{logTime(line.ts)}</span>{/if}
              <button type="button" class="w-[150px] shrink-0 truncate text-left hover:text-primary hover:underline max-sm:w-auto max-sm:max-w-[160px]" role="cell" title={`Show only ${line.source}`} onclick={() => setFilter({ source: line.source })}>{line.source.replace(/@unknown$/, "")}</button>
              <span class={cn("min-w-0 flex-1 max-sm:basis-full max-sm:pl-7", wrap ? "break-words whitespace-pre-wrap" : "truncate", line.level === "error" ? "text-bad" : line.stream === "system" && "text-muted-foreground")} role="cell">{line.text}</span>
            </div>
          {/if}
        {:else}
          <div class="px-4 py-16 text-center font-sans" role="row">
            <div class="font-medium" role="cell">{feedState.loading ? "Loading lines…" : filter.level === "errors" ? "No errors" : filter.level === "warnings" ? "No warnings or errors" : lines.length || isFiltered(filter) ? "No matching lines" : "No application logs yet"}</div>
            {#if !feedState.loading}
              <p class="mt-1 text-[13px] text-muted-foreground">{isFiltered(filter) ? "Clear the filters to see every line." : "Add or prepare a source to see progress, warnings and Graphify output here. Earlier runs were not recorded."}</p>
              {#if isFiltered(filter)}<button type="button" class={cn(buttonVariants({ variant: "outline" }), "mt-3")} onclick={() => ((textDraft = ""), setFilter({ ...NO_FILTER }))}>Clear Filters</button>{/if}
            {/if}
          </div>
        {/each}
      </div>
    </div>
    {#if fresh > 0}
      <button type="button" class="absolute bottom-4 left-1/2 inline-flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full bg-primary px-3.5 text-[13px] font-medium text-primary-foreground shadow-lg" onclick={() => setFollow(true)}
        ><ArrowDown size={16} strokeWidth={1.75} aria-hidden="true" />{nf(fresh)} new {fresh === 1 ? "line" : "lines"}</button
      >
    {/if}
  </div>
</div>
