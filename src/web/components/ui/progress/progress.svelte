<script lang="ts">
  import { cn } from "../../../lib/ui.ts";

  // Determinate when value is a number from 0 to 1, otherwise a pulsing third.
  let { value = null, label, text, tone = "busy", class: className }: { value?: number | null; label: string; text?: string; tone?: "busy" | "primary"; class?: string } = $props();
  const pct = $derived(value === null ? null : Math.round(Math.max(0, Math.min(1, value)) * 100));
</script>

<div class={cn("h-1.5 overflow-hidden rounded-full bg-muted", className)} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined} aria-valuetext={text}>
  {#if pct !== null}
    <div class={cn("h-full rounded-full motion-safe:transition-[width] motion-safe:duration-300", tone === "busy" ? "bg-busy" : "bg-primary")} style:width={`${pct}%`}></div>
  {:else}
    <div class={cn("h-full w-1/3 rounded-full motion-safe:animate-pulse", tone === "busy" ? "bg-busy/70" : "bg-primary/70")}></div>
  {/if}
</div>
