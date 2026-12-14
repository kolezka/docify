<script lang="ts">
  import type { Snippet } from "svelte";
  import { nav, type InspectorKey } from "../lib/nav.svelte.ts";

  // The trailing 272 px pane with options and metadata for what the content shows. Hidden from the toolbar;
  // windows narrower than 1024 px leave it out and the views show what matters inline.
  let { key, children }: { key: InspectorKey; children: Snippet } = $props();
</script>

{#if nav.inspector[key]}
  <aside class="hidden w-[272px] shrink-0 flex-col gap-5 overflow-y-auto border-l border-border bg-sidebar p-4 lg:flex" aria-label="Inspector">
    {@render children()}
  </aside>
{/if}
