<script lang="ts">
  import type { Snippet } from "svelte";
  import { card, cn, sectionHint } from "../lib/ui.ts";

  // A titled card of rows, with an optional note under it.
  let { title, hint, class: className = "", children, footer, extra }: { title?: string; hint?: string; class?: string; children: Snippet; footer?: Snippet; extra?: Snippet } = $props();
</script>

<section class={cn("mt-6 min-w-0 first:mt-0", className)}>
  {#if title || extra}
    <h3 class="mb-2 flex items-center gap-2 px-1 text-[13px] font-medium"><span class="flex-1">{title}</span>{@render extra?.()}</h3>
  {/if}
  <div class={cn(card, "overflow-hidden")}>
    {@render children()}
  </div>
  {#if hint}<p class={sectionHint}>{hint}</p>{/if}
  {@render footer?.()}
</section>
