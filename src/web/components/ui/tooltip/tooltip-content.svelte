<script lang="ts">
  import { Tooltip as TooltipPrimitive } from "bits-ui";
  import { cn } from "../../../lib/ui.ts";

  let { ref = $bindable(null), sideOffset = 6, class: className, ...rest }: TooltipPrimitive.ContentProps = $props();
</script>

<TooltipPrimitive.Portal>
  <TooltipPrimitive.Content bind:ref {sideOffset} class={cn("z-[70] rounded-md bg-foreground px-2 py-1 text-[12px] font-medium text-background", className)} {...rest} />
</TooltipPrimitive.Portal>
