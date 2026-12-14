<script lang="ts">
  import { Select as SelectPrimitive } from "bits-ui";
  import { ChevronsUpDown } from "@lucide/svelte";
  import { buttonVariants, cn } from "../../../lib/ui.ts";

  let { ref = $bindable(null), class: className, children, ...rest }: SelectPrimitive.TriggerProps = $props();
</script>

<SelectPrimitive.Trigger bind:ref class={cn(buttonVariants({ variant: "outline" }), "justify-between gap-2 font-normal data-placeholder:text-muted-foreground", className)} {...rest}>
  {@render children?.()}
  <ChevronsUpDown size={16} strokeWidth={1.75} class="shrink-0 text-muted-foreground" aria-hidden="true" />
</SelectPrimitive.Trigger>
