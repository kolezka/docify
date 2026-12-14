<script lang="ts">
  import type { Snippet } from "svelte";
  import { cn } from "../lib/ui.ts";

  // Label leading, value or control trailing; a hairline above every row but the first.
  let {
    label,
    sub,
    for: htmlFor,
    class: className = "",
    children,
    leading,
  }: { label?: string; sub?: string; for?: string; class?: string; children?: Snippet; leading?: Snippet } = $props();
</script>

<div class={cn("flex min-h-12 items-center gap-4 border-t border-border px-4 py-2.5 first:border-t-0", className)}>
  {#if leading}{@render leading()}{/if}
  {#if label !== undefined}
    <div class="min-w-0 flex-1">
      {#if htmlFor}<label for={htmlFor} class="block text-[14px]">{label}</label>{:else}<div class="text-[14px]">{label}</div>{/if}
      {#if sub}<p class="text-[12px] leading-4 text-muted-foreground">{sub}</p>{/if}
    </div>
  {/if}
  {@render children?.()}
</div>
