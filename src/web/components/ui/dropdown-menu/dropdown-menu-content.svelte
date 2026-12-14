<script lang="ts">
  import { DropdownMenu as DropdownMenuPrimitive } from "bits-ui";
  import { cn, menuSurface } from "../../../lib/ui.ts";

  let { ref = $bindable(null), sideOffset = 4, class: className, ...rest }: DropdownMenuPrimitive.ContentProps = $props();
</script>

<DropdownMenuPrimitive.Portal>
  <DropdownMenuPrimitive.Content bind:ref {sideOffset} class={cn(menuSurface, className)} {...rest} />
</DropdownMenuPrimitive.Portal>
