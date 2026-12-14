<script lang="ts">
  import { Select as SelectPrimitive } from "bits-ui";
  import { cn } from "../../../lib/ui.ts";

  let { ref = $bindable(null), class: className, ...rest }: SelectPrimitive.GroupHeadingProps = $props();
</script>

<SelectPrimitive.GroupHeading bind:ref class={cn("px-2 pt-2 pb-1 text-[12px] font-medium text-muted-foreground", className)} {...rest} />
