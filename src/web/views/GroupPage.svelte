<script lang="ts">
  import { onMount } from "svelte";
  import { ChevronRight, Search, Sparkles } from "@lucide/svelte";
  import ViewToolbar from "../components/ViewToolbar.svelte";
  import { Alert } from "../components/ui/alert/index.ts";
  import { Badge } from "../components/ui/badge/index.ts";
  import { ApiError, errorText } from "../lib/api.ts";
  import { ago } from "../lib/format.ts";
  import { generateGroupSummary, loadGroupOverview, pendingGroupSummary, type GroupOverview } from "../lib/group-overview.ts";
  import { groupMembers } from "../lib/groups.ts";
  import { nav } from "../lib/nav.svelte.ts";
  import { session } from "../lib/session.svelte.ts";
  import type { RowStatus } from "../lib/sidebar-groups.ts";
  import { STATUS_LABEL, STATUS_TONE } from "../lib/source-row.ts";
  import { sources } from "../lib/sources.svelte.ts";
  import { buttonVariants, card, cn, footnote } from "../lib/ui.ts";

  // App keys this page by name, so read errors and write progress belong to one group.
  let { name }: { name: string } = $props();
  let overview = $state.raw<GroupOverview | null>(null);
  let loadError = $state("");
  let generationError = $state("");
  let generationStatus = $state("");
  let generating = $state(false);
  let loading = $state(true);
  let refresh = $state(0);
  let mounted = true;
  let readController: AbortController | undefined;
  const coverage = $derived(overview ? `${overview.preparedSourceCount} of ${overview.sources.length} sources prepared` : "");
  const liveMembers = $derived(groupMembers(sources.list ?? [], name));
  // Refetch when the live list changes coverage or membership, not on each prepare progress tick.
  const membersKey = $derived(JSON.stringify(liveMembers.map((s) => [s.id, s.title, s.state, s.activeGeneration?.id])));

  $effect(() => {
    void membersKey;
    void refresh;
    const controller = readController = new AbortController();
    loading = true;
    loadGroupOverview(name, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]))
      .then((result) => {
        if (controller.signal.aborted) return;
        overview = result;
        loadError = "";
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && err.code === "group_unknown") overview = null;
        loadError = errorText(err);
      })
      .finally(() => { if (!controller.signal.aborted) loading = false; });
    return () => controller.abort();
  });

  function refreshIfIdle() {
    if (!document.hidden && !loading) refresh += 1;
  }

  async function watchGeneration(request: Promise<GroupOverview>) {
    generating = true;
    generationStatus = "Generating group summary…";
    generationError = "";
    try {
      const result = await request;
      if (!mounted) return;
      overview = result;
      loadError = "";
      generationStatus = "Group summary saved.";
    } catch (err) {
      if (!mounted) return;
      generationStatus = "";
      generationError = errorText(err);
    } finally {
      if (mounted) {
        // A read begun before the write settled must not overwrite its result.
        readController?.abort();
        generating = false;
        refresh += 1;
      }
    }
  }

  onMount(() => {
    const request = pendingGroupSummary(name);
    if (request && session.admin) void watchGeneration(request);
    // The source feed does not carry summaries saved in other tabs.
    const timer = setInterval(refreshIfIdle, 15_000);
    return () => { mounted = false; clearInterval(timer); };
  });

  function generate() {
    if (!session.admin || loadError || generating || !overview?.preparedSourceCount) return;
    void watchGeneration(generateGroupSummary(name, !!overview.summary));
  }

  const statusOf = (value: string): RowStatus | null => Object.hasOwn(STATUS_LABEL, value) ? value as RowStatus : null;
</script>

<svelte:window onfocus={refreshIfIdle} />

<ViewToolbar title="Source group">
  {#snippet trailing()}
    {#if overview}
      <!-- Search resolves its scope against the live list. Do not send it an unresolved group. -->
      <button type="button" class={buttonVariants({ variant: "outline" })} disabled={!!loadError || !liveMembers.length} onclick={() => nav.searchScope(`group:${name}`)}>
        <Search size={16} strokeWidth={1.75} aria-hidden="true" />Search this group
      </button>
    {/if}
  {/snippet}
</ViewToolbar>

<div class="min-h-0 flex-1 overflow-y-auto">
  <div class="mx-auto w-full max-w-3xl space-y-6 p-4 sm:p-8">
    <header>
      <h2 class="text-xl font-semibold break-words">{name}</h2>
      {#if coverage}<p class="mt-1 text-[13px] text-muted-foreground">{coverage}</p>{/if}
    </header>

    {#if loadError}
      <Alert tone="bad" title="Could not load the group overview">{loadError}</Alert>
      <button type="button" class={buttonVariants({ variant: "outline" })} onclick={() => (refresh += 1)}>Retry</button>
    {/if}

    {#if !overview}
      {#if generationError}<Alert tone="bad" title="Could not generate the group summary">{generationError}</Alert>{/if}
      {#if generating}
        <p role="status" class="text-muted-foreground">{generationStatus}</p>
      {:else if loading}
        <p role="status" class="text-muted-foreground">Loading group overview…</p>
      {/if}
    {:else}
      <section aria-labelledby="group-summary-title">
        <h3 id="group-summary-title" class="mb-2 px-1 text-[13px] font-medium">Group summary</h3>
        <div class={cn(card, "space-y-3 p-4")}>
          {#if overview.summary}
            <p class="break-words whitespace-pre-wrap">{overview.summary.text}</p>
            <p class={footnote}>
              Generated <time datetime={overview.summary.generatedAt} title={overview.summary.generatedAt}>{ago(overview.summary.generatedAt)}</time> · {overview.summary.model}
            </p>
          {:else}
            <p class="text-muted-foreground">No group summary yet.</p>
          {/if}
          {#if !overview.preparedSourceCount}
            <p id="group-summary-coverage" class="text-[13px] text-muted-foreground">Prepare at least one source in this group before generating a summary.</p>
          {:else if overview.preparedSourceCount < overview.sources.length}
            <p class="text-[13px] text-muted-foreground">Only prepared sources can contribute to the summary.</p>
          {/if}
          {#if generationError}<Alert tone="bad" title="Could not generate the group summary">{generationError}</Alert>{/if}
          {#if session.admin}
            <div class="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
              <p id="group-summary-provider" class={cn(footnote, "min-w-40 flex-1")}>
                Generation sends source names and sampled documentation excerpts from prepared sources to the configured OpenAI-compatible graph provider.
              </p>
              <button
                type="button"
                class={buttonVariants({ variant: "default" })}
                aria-describedby={overview.preparedSourceCount ? "group-summary-provider" : "group-summary-coverage group-summary-provider"}
                disabled={!!loadError || generating || !overview.preparedSourceCount}
                onclick={generate}
              >
                <Sparkles size={16} strokeWidth={1.75} aria-hidden="true" />{overview.summary ? "Regenerate summary" : "Generate summary"}
              </button>
            </div>
          {/if}
          <div role="status" class={cn("text-[13px] text-muted-foreground", !generationStatus && "sr-only")}>{generationStatus}</div>
        </div>
        <p class={cn(footnote, "mt-1.5 px-1")}>An automatically generated description, not cited evidence.</p>
      </section>

      <section aria-labelledby="group-sources-title">
        <h3 id="group-sources-title" class="mb-2 px-1 text-[13px] font-medium">Sources <span class="ml-1 font-mono text-muted-foreground">{overview.sources.length}</span></h3>
        {#if overview.sources.length}
          <ul class={cn(card, "divide-y divide-border")}>
            {#each overview.sources as member (member.id)}
              {@const status = statusOf(member.state)}
              <li>
                <button
                  type="button"
                  class="flex min-h-11 w-full items-center gap-2 rounded-md px-4 py-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  onclick={() => nav.openSource(member.id, name)}
                >
                  <span class="min-w-0 flex-1 break-words">
                    <span class="block font-medium">{member.title ?? (member.id.endsWith("@unknown") ? member.library : member.id)}</span>
                    {#if member.title || member.id.endsWith("@unknown")}<span class={cn(footnote, "block font-mono")}>{member.id}</span>{/if}
                  </span>
                  {#if status}<Badge tone={STATUS_TONE[status]} label={STATUS_LABEL[status]} />{:else}<span class={footnote}>Unknown status</span>{/if}
                  <ChevronRight class="shrink-0 text-muted-foreground" size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </li>
            {/each}
          </ul>
        {:else}
          <p class={cn(card, "p-4 text-muted-foreground")}>This group has no sources.</p>
        {/if}
      </section>
    {/if}
  </div>
</div>
