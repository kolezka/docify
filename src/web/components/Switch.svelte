<script lang="ts">
  import { Switch as UiSwitch } from "./ui/switch/index.ts";

  // A labelled switch: the label leading, or only for screen readers with hideLabel.
  let {
    checked = $bindable(false),
    label,
    hideLabel = false,
    disabled = false,
    onchange,
  }: { checked: boolean; label: string; hideLabel?: boolean; disabled?: boolean; onchange?: (checked: boolean) => void } = $props();
</script>

{#if hideLabel}
  <UiSwitch bind:checked aria-label={label} {disabled} onCheckedChange={onchange} />
{:else}
  <label class="inline-flex items-center gap-2.5 text-[13px] has-disabled:opacity-50">
    {label}
    <UiSwitch bind:checked {disabled} onCheckedChange={onchange} />
  </label>
{/if}
