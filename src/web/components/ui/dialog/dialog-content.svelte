<script lang="ts">
  import { Dialog as DialogPrimitive } from "bits-ui";
  import { cn } from "../../../lib/ui.ts";

  let { ref = $bindable(null), width = 420, class: className, children, ...rest }: DialogPrimitive.ContentProps & { width?: number } = $props();
</script>

<DialogPrimitive.Portal>
  <DialogPrimitive.Overlay class="fixed inset-0 z-[65] bg-overlay" />
  <DialogPrimitive.Content
    bind:ref
    class={cn("fixed top-1/2 left-1/2 z-[66] max-h-[85dvh] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-border bg-background p-5 shadow-2xl outline-none", className)}
    style={`width:${width}px`}
    {...rest}
  >
    {@render children?.()}
  </DialogPrimitive.Content>
</DialogPrimitive.Portal>
