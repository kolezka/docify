<script lang="ts">
  import { Select as SelectPrimitive } from "bits-ui";
  import { cn, menuSurface } from "../../../lib/ui.ts";

  let { ref = $bindable(null), sideOffset = 4, class: className, children, ...rest }: SelectPrimitive.ContentProps = $props();
</script>

<SelectPrimitive.Portal>
  <SelectPrimitive.Content bind:ref {sideOffset} class={cn(menuSurface, "min-w-[var(--bits-select-anchor-width)]", className)} {...rest}>
    <SelectPrimitive.Viewport>{@render children?.()}</SelectPrimitive.Viewport>
  </SelectPrimitive.Content>
</SelectPrimitive.Portal>
