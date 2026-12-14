<script lang="ts" generics="T extends string">
  import type { Snippet } from "svelte";
  import { cn } from "../../../lib/ui.ts";

  // Segmented control: a radio group (or a tab list for `role="tablist"`) on a muted track.
  let {
    options,
    value = $bindable(),
    label,
    role = "radiogroup",
    size = "default",
    class: className,
    onchange,
    item,
  }: {
    options: { value: T; label: string }[];
    value: T;
    label: string;
    role?: "radiogroup" | "tablist";
    size?: "default" | "sm";
    class?: string;
    onchange?: (value: T) => void;
    item?: Snippet<[{ value: T; label: string }]>;
  } = $props();

  let buttons: HTMLButtonElement[] = $state([]);

  function pick(next: T) {
    if (next === value) return;
    value = next;
    onchange?.(next);
  }

  // Arrow keys move and select, as in a native radio group.
  function key(event: KeyboardEvent, index: number) {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + options.length) % options.length;
    pick(options[next]!.value);
    buttons[next]?.focus();
  }
</script>

<div class={cn("inline-flex items-center gap-0.5 rounded-lg bg-muted p-1 text-[13px]", size === "sm" ? "h-8 p-0.5" : "h-9", className)} {role} aria-label={label}>
  {#each options as o, i (o.value)}
    {@const on = o.value === value}
    <button
      bind:this={buttons[i]}
      type="button"
      role={role === "tablist" ? "tab" : "radio"}
      aria-checked={role === "radiogroup" ? on : undefined}
      aria-selected={role === "tablist" ? on : undefined}
      tabindex={on ? 0 : -1}
      class={cn(
        "inline-flex h-full flex-1 items-center justify-center gap-1.5 rounded-md px-3 whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring",
        on && "bg-background font-medium text-foreground shadow-[0_1px_2px_oklch(0_0_0/10%)] dark:bg-white/12",
      )}
      onclick={() => pick(o.value)}
      onkeydown={(e) => key(e, i)}
    >
      {#if item}{@render item(o)}{:else}{o.label}{/if}
    </button>
  {/each}
</div>
