<script lang="ts">
  import { Separator as SeparatorPrimitive } from "bits-ui";
  import { cn } from "../../../lib/ui.ts";

  let { ref = $bindable(null), orientation = "horizontal", class: className, ...rest }: SeparatorPrimitive.RootProps = $props();
</script>

<SeparatorPrimitive.Root bind:ref {orientation} class={cn("shrink-0 bg-border data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-5 data-[orientation=vertical]:w-px", className)} {...rest} />
