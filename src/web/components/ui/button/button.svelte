<script lang="ts">
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from "svelte/elements";
  import { buttonVariants, cn, type ButtonSize, type ButtonVariant } from "../../../lib/ui.ts";

  // shadcn-svelte Button: an <a> when href is set, otherwise a <button> (type="button" by default).
  type Props = (HTMLButtonAttributes & HTMLAnchorAttributes) & { variant?: ButtonVariant; size?: ButtonSize; ref?: HTMLElement | null };
  let { class: className, variant = "outline", size = "default", ref = $bindable(null), href, type = "button", disabled, children, ...rest }: Props = $props();
</script>

{#if href}
  <a bind:this={ref} class={cn(buttonVariants({ variant, size }), className)} href={disabled ? undefined : href} aria-disabled={disabled} role={disabled ? "link" : undefined} tabindex={disabled ? -1 : undefined} {...rest}>{@render children?.()}</a>
{:else}
  <button bind:this={ref} class={cn(buttonVariants({ variant, size }), className)} {type} {disabled} {...rest}>{@render children?.()}</button>
{/if}
