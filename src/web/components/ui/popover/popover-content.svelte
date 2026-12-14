<script lang="ts">
  import { Popover as PopoverPrimitive } from "bits-ui";
  import { cn, menuSurface } from "../../../lib/ui.ts";

  let { ref = $bindable(null), sideOffset = 4, align = "end", class: className, ...rest }: PopoverPrimitive.ContentProps = $props();
</script>

<PopoverPrimitive.Portal>
  <PopoverPrimitive.Content bind:ref {sideOffset} {align} class={cn(menuSurface, "max-h-none p-3", className)} {...rest} />
</PopoverPrimitive.Portal>
