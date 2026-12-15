<script lang="ts">
  import { Select as SelectPrimitive } from "bits-ui";
  import { Check } from "@lucide/svelte";
  import { cn, menuItem } from "../../../lib/ui.ts";

  // The label shows the option; `note` sits at the trailing side (a count, "no graph").
  let { ref = $bindable(null), value, label, note, class: className, ...rest }: SelectPrimitive.ItemProps & { note?: string } = $props();
</script>

<SelectPrimitive.Item bind:ref {value} {label} class={cn(menuItem, className)} {...rest}>
  {#snippet children({ selected })}
    <span class="min-w-0 flex-1 truncate">{label ?? value}</span>
    {#if note}<span class="shrink-0 text-[12px] text-muted-foreground">{note}</span>{/if}
    <span class="flex w-4 shrink-0 justify-center">{#if selected}<Check size={16} strokeWidth={1.75} aria-hidden="true" />{/if}</span>
  {/snippet}
</SelectPrimitive.Item>
