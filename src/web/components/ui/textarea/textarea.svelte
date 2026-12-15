<script lang="ts">
  import type { HTMLTextareaAttributes } from "svelte/elements";
  import { cn, textArea } from "../../../lib/ui.ts";

  let { value = $bindable(), ref = $bindable(null), invalid = false, class: className, ...rest }: HTMLTextareaAttributes & { invalid?: boolean; ref?: HTMLTextAreaElement | null } = $props();
</script>

<textarea bind:this={ref} bind:value class={cn(textArea({ invalid }), className)} aria-invalid={invalid || undefined} {...rest}></textarea>
