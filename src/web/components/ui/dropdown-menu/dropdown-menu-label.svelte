<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import { cn } from "../../../lib/ui.ts";

  let { class: className, children, ...rest }: HTMLAttributes<HTMLDivElement> = $props();
</script>

<div class={cn("px-2 pt-1.5 pb-1 text-[12px] font-medium text-muted-foreground", className)} {...rest}>{@render children?.()}</div>
