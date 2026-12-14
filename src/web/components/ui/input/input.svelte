<script lang="ts">
  import type { HTMLInputAttributes } from "svelte/elements";
  import { cn, input } from "../../../lib/ui.ts";

  let { value = $bindable(), ref = $bindable(null), mono = false, invalid = false, class: className, ...rest }: HTMLInputAttributes & { mono?: boolean; invalid?: boolean; ref?: HTMLInputElement | null } = $props();
</script>

<input bind:this={ref} bind:value class={cn(input({ mono, invalid }), className)} aria-invalid={invalid || undefined} {...rest} />
