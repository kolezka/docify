<script lang="ts">
  import * as Dialog from "./ui/dialog/index.ts";
  import { Alert } from "./ui/alert/index.ts";
  import { ApiError, errorText } from "../lib/api.ts";
  import { groupPlan, outcomeText, parseGroupOutcome, type GroupOutcome } from "../lib/groups.ts";
  import { queue } from "../lib/queue.svelte.ts";
  import { prepareGroup } from "../lib/source-actions.ts";
  import { sources } from "../lib/sources.svelte.ts";
  import { rowStatus, STATUS_DOT } from "../lib/source-row.ts";
  import { toast } from "../lib/toast.svelte.ts";
  import { buttonVariants, cn, plural } from "../lib/ui.ts";

  // Update group / Retry failed: says what happens to each member, then asks the server to queue them.
  let { open = $bindable(false), group, failedOnly }: { open: boolean; group: string; failedOnly: boolean } = $props();

  const plan = $derived(groupPlan(sources.list ?? [], group, failedOnly, new Set(queue.view?.queued.map((q) => q.id) ?? [])));
  const runs = $derived(plan.filter((p) => p.run));
  let busy = $state(false);
  let error = $state("");
  // The server's own per-source answer, shown in place of the plan once it arrives.
  let outcome = $state<GroupOutcome[] | null>(null);

  $effect(() => {
    if (open) {
      error = "";
      outcome = null;
    }
  });

  async function run() {
    busy = true;
    error = "";
    try {
      const result = await prepareGroup(group, failedOnly);
      const parsed = parseGroupOutcome(result);
      await Promise.all([sources.refresh(), queue.refresh()]);
      if (parsed === null) {
        // The request went through, but the answer is not one this page can read; say so instead of guessing.
        toast.show(`${failedOnly ? "Retry" : "Update"} of ${group} sent; the server's answer could not be read`, "bad");
        open = false;
      } else {
        outcome = parsed;
      }
    } catch (err) {
      // A plain 404 is a server without the group route; group_unknown is a group that went away meanwhile.
      error = err instanceof ApiError && err.code === "404" ? "This server cannot prepare a group yet. Prepare the sources one at a time from their pages." : errorText(err);
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content width={480} role="alertdialog">
    <Dialog.Title class="text-[17px] font-semibold">{failedOnly ? `Retry failed sources in ${group}?` : `Update group ${group}?`}</Dialog.Title>
    <Dialog.Description class="mt-2 text-[14px] text-muted-foreground">
      {outcome ? "The server answered for each source." : `${plural(runs.length, "source")} of ${plan.length} will be prepared.`}
    </Dialog.Description>
    <ul class="mt-4 overflow-hidden rounded-xl border border-border">
      {#if outcome}
        {#each outcome as o (o.id)}
          <li class="flex flex-wrap items-center gap-x-3 border-t border-border px-3 py-2 first:border-t-0">
            <span class="min-w-0 flex-1 truncate font-mono text-[13px]">{o.id}</span>
            <span class={cn("shrink-0 text-right text-[13px]", o.outcome === "refused" && "text-bad", o.outcome === "skipped" && "text-muted-foreground")}>{outcomeText(o)}</span>
            {#if o.message}<span class="mt-0.5 basis-full text-[12px] text-muted-foreground">{o.message}</span>{/if}
          </li>
        {:else}
          <li class="px-3 py-2 text-[13px] text-muted-foreground">No source was queued.</li>
        {/each}
      {:else}
        {#each plan as p (p.id)}
          {@const s = sources.byId(p.id)}
          {@const waiting = !!queue.entry(p.id)}
          <li class="flex items-center gap-3 border-t border-border px-3 py-2 first:border-t-0">
            <span class={cn("size-2 shrink-0 rounded-full", s ? STATUS_DOT[rowStatus(s, waiting)] : "bg-muted-foreground")} aria-hidden="true"></span>
            <span class="min-w-0 flex-1">
              <span class="block truncate font-mono text-[13px]">{p.id}</span>
              {#if p.also.length}<span class="block text-[12px] text-muted-foreground">Also in {p.also.join(", ")}</span>{/if}
            </span>
            <span class={cn("shrink-0 text-right text-[13px]", p.tone === "bad" ? "text-bad" : p.tone === "warn" ? "text-warn" : p.tone === "muted" ? "text-muted-foreground" : "")}>{p.text}</span>
          </li>
        {/each}
      {/if}
    </ul>
    {#if !outcome}
      <p class="mt-3 text-[13px] text-muted-foreground">
        Sources run one after another. A source that is in two groups is prepared once, even if both groups are updated. Each keeps serving its current generation until the new one is ready.
      </p>
    {/if}
    {#if error}<Alert tone="bad" class="mt-3">{error}</Alert>{/if}
    <div class="mt-5 flex justify-end gap-2">
      {#if outcome}
        <Dialog.Close class={buttonVariants({ variant: "default" })}>Done</Dialog.Close>
      {:else}
        <Dialog.Close class={buttonVariants({ variant: "outline" })}>Cancel</Dialog.Close>
        <button type="button" class={buttonVariants({ variant: "default" })} disabled={busy || !runs.length} onclick={run}
          >{runs.length ? `Prepare ${plural(runs.length, "Source")}` : "Nothing to Prepare"}</button
        >
      {/if}
    </div>
  </Dialog.Content>
</Dialog.Root>
