<script lang="ts">
  import { CircleAlert, CircleCheck } from "@lucide/svelte";
  import { toast } from "../lib/toast.svelte.ts";
</script>

<div role="status" aria-live="polite" class="pointer-events-none fixed right-4 bottom-4 z-[80] max-w-[calc(100vw-32px)]">
  {#if toast.text}
    <div class="flex items-start gap-2 rounded-lg border border-border bg-card px-3 py-2 text-[13px] shadow-lg">
      {#if toast.tone === "bad"}<CircleAlert size={16} strokeWidth={1.75} class="mt-px text-bad" aria-hidden="true" />{:else}<CircleCheck size={16} strokeWidth={1.75} class="mt-px text-ok" aria-hidden="true" />{/if}
      <span class="break-words">{toast.text}</span>
    </div>
  {/if}
</div>
