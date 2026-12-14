<script lang="ts">
  import { Switch as SwitchPrimitive } from "bits-ui";
  import { cn } from "../../../lib/ui.ts";

  let { checked = $bindable(false), ref = $bindable(null), class: className, ...rest }: SwitchPrimitive.RootProps = $props();
</script>

<SwitchPrimitive.Root
  bind:ref
  bind:checked
  class={cn(
    "peer relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-[var(--switch-off)] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-50 data-[state=checked]:bg-primary motion-reduce:transition-none",
    className,
  )}
  {...rest}
>
  <SwitchPrimitive.Thumb class="pointer-events-none block size-4 translate-x-0.5 rounded-full bg-white shadow-[0_1px_2px_oklch(0_0_0/25%)] transition-transform data-[state=checked]:translate-x-[18px] motion-reduce:transition-none" />
</SwitchPrimitive.Root>
