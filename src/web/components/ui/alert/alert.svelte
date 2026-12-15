<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { CircleCheck, Info, TriangleAlert, CircleAlert } from "@lucide/svelte";
  import { cn, notice } from "../../../lib/ui.ts";

  type Tone = "info" | "warn" | "bad" | "ok" | "neutral";
  // shadcn Alert with a tone; the icon carries the tone too, so it never rests on colour alone.
  let {
    tone = "info",
    title,
    icon,
    class: className,
    children,
    action,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & { tone?: Tone; title?: string; icon?: Snippet; action?: Snippet } = $props();
  const Icon = $derived({ ok: CircleCheck, info: Info, neutral: Info, warn: TriangleAlert, bad: CircleAlert }[tone]);
  const color = $derived({ ok: "text-ok", info: "text-busy", neutral: "text-muted-foreground", warn: "text-warn", bad: "text-bad" }[tone]);
</script>

<div class={cn(notice({ tone }), className)} role={tone === "bad" ? "alert" : "status"} {...rest}>
  {#if icon}{@render icon()}{:else}<Icon size={16} strokeWidth={1.75} class={cn("mt-px shrink-0", color)} aria-hidden="true" />{/if}
  <div class="min-w-0 flex-1 break-words">
    {#if title}<p class="font-medium">{title}</p>{/if}
    {#if children}<div class={title ? "mt-1" : ""}>{@render children()}</div>{/if}
  </div>
  {@render action?.()}
</div>
