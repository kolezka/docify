<script lang="ts">
  import { DropdownMenu as DropdownMenuPrimitive } from "bits-ui";
  import { cn, menuItem } from "../../../lib/ui.ts";

  let { ref = $bindable(null), danger = false, class: className, ...rest }: DropdownMenuPrimitive.ItemProps & { danger?: boolean } = $props();
</script>

<DropdownMenuPrimitive.Item bind:ref class={cn(menuItem, danger && "text-bad", className)} {...rest} />
