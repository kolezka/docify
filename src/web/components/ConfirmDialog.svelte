<script lang="ts">
  import type { Snippet } from "svelte";
  import * as Dialog from "./ui/dialog/index.ts";
  import { buttonVariants } from "../lib/ui.ts";

  // Confirmation with explicit buttons and no timer. Destructive by default: the danger outline.
  let {
    open = $bindable(false),
    title,
    message,
    confirmLabel,
    onconfirm,
    danger = true,
    disabled = false,
    width = 420,
    children,
  }: { open: boolean; title: string; message: string; confirmLabel: string; onconfirm: () => void | false; danger?: boolean; disabled?: boolean; width?: number; children?: Snippet } = $props();

  function confirm() {
    if (onconfirm() === false) return;
    open = false;
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content {width} role="alertdialog">
    <Dialog.Title class="text-[17px] font-semibold">{title}</Dialog.Title>
    <Dialog.Description class="mt-2 text-[14px] text-muted-foreground">{message}</Dialog.Description>
    {@render children?.()}
    <div class="mt-5 flex justify-end gap-2">
      <Dialog.Close class={buttonVariants({ variant: "outline" })}>Cancel</Dialog.Close>
      <button type="button" class={buttonVariants({ variant: danger ? "danger" : "default" })} {disabled} onclick={confirm}>{confirmLabel}</button>
    </div>
  </Dialog.Content>
</Dialog.Root>
