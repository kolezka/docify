<script lang="ts">
  import type { Snippet } from "svelte";
  import { Tooltip as TooltipPrimitive } from "bits-ui";
  import Content from "./tooltip-content.svelte";

  // A tooltip around one trigger. The trigger keeps its own aria-label; the tip only repeats it visually.
  let { text, side = "bottom", children }: { text: string; side?: "top" | "bottom" | "left" | "right"; children: Snippet<[{ props: Record<string, unknown> }]> } = $props();
</script>

<TooltipPrimitive.Root delayDuration={400}>
  <TooltipPrimitive.Trigger>
    {#snippet child({ props })}{@render children({ props })}{/snippet}
  </TooltipPrimitive.Trigger>
  <Content {side}>{text}</Content>
</TooltipPrimitive.Root>
