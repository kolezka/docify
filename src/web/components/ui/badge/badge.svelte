<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import { TONE_BADGE, TONE_DOT, cn, type ChipTone } from "../../../lib/ui.ts";

  // Status badge: a dot plus a word, never colour alone (design-system.md, Status).
  let { tone = "neutral", dot = true, label, class: className, children, ...rest }: HTMLAttributes<HTMLSpanElement> & { tone?: ChipTone; dot?: boolean; label?: string } = $props();
</script>

<span class={cn("inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-[12px] leading-4 font-medium whitespace-nowrap", TONE_BADGE[tone], className)} {...rest}>
  {#if dot}<span class={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[tone].replace("bg-", "bg-"))} aria-hidden="true"></span>{/if}
  {#if label !== undefined}{label}{:else}{@render children?.()}{/if}
</span>
