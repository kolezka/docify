<script lang="ts">
  import type { Snippet } from "svelte";

  let { title, extra }: { title: string; extra?: Snippet } = $props();
</script>

<h3 class="mb-2 flex items-center justify-between gap-2 text-[13px] font-medium">{title}{@render extra?.()}</h3>
