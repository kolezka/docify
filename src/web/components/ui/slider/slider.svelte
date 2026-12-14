<script lang="ts">
  import { Slider as SliderPrimitive } from "bits-ui";
  import { cn } from "../../../lib/ui.ts";

  // A single-value slider; the number field next to it stays the precise control.
  let { value = $bindable(0), ref = $bindable(null), class: className, ...rest }: Omit<SliderPrimitive.RootProps, "type" | "value"> & { value?: number } = $props();
</script>

<SliderPrimitive.Root bind:ref bind:value type="single" class={cn("relative flex h-5 w-full touch-none items-center select-none data-disabled:opacity-50", className)} {...rest}>
  {#snippet children({ thumbItems })}
    <span class="relative h-1 w-full grow overflow-hidden rounded-full bg-muted-foreground/25">
      <SliderPrimitive.Range class="absolute h-full bg-primary" />
    </span>
    {#each thumbItems as thumb (thumb.index)}
      <SliderPrimitive.Thumb index={thumb.index} class="block size-4 rounded-full border border-primary bg-background shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
    {/each}
  {/snippet}
</SliderPrimitive.Root>
