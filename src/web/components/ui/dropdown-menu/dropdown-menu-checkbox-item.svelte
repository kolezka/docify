<script lang="ts">
  import { DropdownMenu as DropdownMenuPrimitive } from "bits-ui";
  import { Check } from "@lucide/svelte";
  import { cn, menuItem } from "../../../lib/ui.ts";

  let { ref = $bindable(null), checked = $bindable(false), class: className, children: label, ...rest }: DropdownMenuPrimitive.CheckboxItemProps = $props();
</script>

<DropdownMenuPrimitive.CheckboxItem bind:ref bind:checked class={cn(menuItem, className)} {...rest}>
  {#snippet children({ checked })}
    <span class="flex-1">{@render label?.({ checked, indeterminate: false })}</span>
    <span class="flex w-4 justify-center">{#if checked}<Check size={16} strokeWidth={1.75} aria-hidden="true" />{/if}</span>
  {/snippet}
</DropdownMenuPrimitive.CheckboxItem>
