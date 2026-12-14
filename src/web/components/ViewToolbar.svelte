<script lang="ts">
  import type { Snippet } from "svelte";
  import { PanelLeft, PanelRight } from "@lucide/svelte";
  import { Tip } from "./ui/tooltip/index.ts";
  import { nav, type InspectorKey } from "../lib/nav.svelte.ts";
  import { buttonVariants, cn } from "../lib/ui.ts";

  // The 52 px toolbar over content and inspector: leading sidebar toggle and view title, the view's main
  // control in the centre, then the primary action and the inspector toggle (HIG toolbar groupings).
  let { title, heading, center, trailing, inspector }: { title?: string; heading?: Snippet; center?: Snippet; trailing?: Snippet; inspector?: InspectorKey } = $props();
  const sidebarLabel = $derived(nav.sidebar ? "Hide sidebar" : "Show sidebar");
  const inspectorLabel = $derived(inspector && nav.inspector[inspector] ? "Hide inspector" : "Show inspector");
</script>

<!-- Narrow windows: the centre control takes a second row under the title. -->
<header class="relative flex min-h-[52px] shrink-0 items-center gap-3 border-b border-border px-3 max-sm:flex-wrap max-sm:gap-y-2 max-sm:py-2">
  <Tip text={sidebarLabel}>
    {#snippet children({ props })}
      <button
        {...props}
        type="button"
        class={cn(buttonVariants({ variant: "icon", size: "icon" }), "max-md:hidden")}
        aria-label={sidebarLabel}
        aria-expanded={nav.sidebar}
        onclick={() => nav.toggleSidebar()}><PanelLeft size={16} strokeWidth={1.75} /></button
      >
    {/snippet}
  </Tip>
  <!-- Narrow windows: the sidebar opens as an overlay. -->
  <button type="button" class={cn(buttonVariants({ variant: "icon", size: "icon" }), "md:hidden")} aria-label="Show sidebar" aria-expanded={nav.compactSidebar} onclick={() => (nav.compactSidebar = true)}
    ><PanelLeft size={16} strokeWidth={1.75} /></button
  >
  {#if heading}
    {@render heading()}
  {:else}
    <h1 class="shrink-0 truncate text-[15px] font-semibold">{title}</h1>
  {/if}
  {#if center}<div class="mx-auto flex min-w-0 flex-1 items-center justify-center gap-2 max-sm:order-last max-sm:basis-full">{@render center()}</div>{:else}<span class="flex-1"></span>{/if}
  {@render trailing?.()}
  {#if inspector}
    <Tip text={inspectorLabel}>
      {#snippet children({ props })}
        <button
          {...props}
          type="button"
          class={cn(buttonVariants({ variant: "icon", size: "icon" }), "max-lg:hidden")}
          aria-label={inspectorLabel}
          aria-pressed={nav.inspector[inspector]}
          onclick={() => nav.toggleInspector(inspector)}><PanelRight size={16} strokeWidth={1.75} /></button
        >
      {/snippet}
    </Tip>
  {/if}
</header>
