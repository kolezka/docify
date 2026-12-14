<script lang="ts">
  import { Dialog as DialogPrimitive } from "bits-ui";
  import { cn } from "../../../lib/ui.ts";

  // A sheet on the trailing edge, 480 px wide on a desktop window and full width on a phone.
  let { ref = $bindable(null), class: className, children, ...rest }: DialogPrimitive.ContentProps = $props();
</script>

<DialogPrimitive.Portal>
  <DialogPrimitive.Overlay class="fixed inset-0 z-50 bg-overlay" />
  <DialogPrimitive.Content bind:ref class={cn("fixed inset-y-0 right-0 z-50 flex w-[480px] max-w-full flex-col border-l border-border bg-background shadow-2xl outline-none", className)} {...rest}>
    {@render children?.()}
  </DialogPrimitive.Content>
</DialogPrimitive.Portal>
