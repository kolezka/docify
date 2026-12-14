<script lang="ts">
  import { Plus, X } from "@lucide/svelte";
  import { addGroup, GROUP_RULE, suggestGroups } from "../lib/groups.ts";
  import { cn, menuSurface, menuItem } from "../lib/ui.ts";

  // Removable chips plus a combobox that suggests existing groups and creates new ones.
  let { groups = $bindable([]), all, id, invalid = false, describedBy, disabled = false, counts }: { groups: string[]; all: string[]; id: string; invalid?: boolean; describedBy?: string; disabled?: boolean; counts?: (g: string) => number } = $props();

  let typed = $state("");
  let open = $state(false);
  let active = $state(0);
  let inputEl = $state<HTMLInputElement | null>(null);
  const hint = $derived(suggestGroups(all, groups, typed));
  const choices = $derived([...hint.add, ...(hint.create ? [hint.create] : [])]);
  const listId = $derived(`${id}-suggest`);

  function take(g: string) {
    const next = addGroup(groups, g);
    if (next !== groups) groups = next;
    typed = "";
    active = 0;
    inputEl?.focus();
  }

  function key(e: KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      const pick = choices[active] ?? typed;
      if (pick) take(pick);
    } else if (e.key === "Backspace" && !typed && groups.length) {
      groups = groups.slice(0, -1);
    } else if (e.key === "ArrowDown" && choices.length) {
      e.preventDefault();
      open = true;
      active = (active + 1) % choices.length;
    } else if (e.key === "ArrowUp" && choices.length) {
      e.preventDefault();
      active = (active - 1 + choices.length) % choices.length;
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      open = false;
    }
  }
</script>

<div class="relative">
  <div
    class={cn(
      "flex min-h-8 flex-wrap items-center gap-1 rounded-md border bg-background px-1.5 py-1 focus-within:ring-[3px]",
      invalid ? "border-bad focus-within:ring-bad/20" : "border-input focus-within:border-ring focus-within:ring-ring/20",
    )}
  >
    {#each groups as g (g)}
      <span class="inline-flex h-6 items-center gap-1 rounded-md bg-muted pr-0.5 pl-2 font-mono text-[12px]"
        >{g}<button type="button" class="grid size-5 place-items-center rounded hover:bg-background" aria-label={`Remove ${g}`} {disabled} onclick={() => (groups = groups.filter((x) => x !== g))}><X size={12} strokeWidth={1.75} /></button></span
      >
    {/each}
    <input
      bind:this={inputEl}
      {id}
      bind:value={typed}
      role="combobox"
      aria-expanded={open && (choices.length > 0 || !!hint.error)}
      aria-controls={listId}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      aria-activedescendant={open && choices.length ? `${listId}-${active}` : undefined}
      class="h-6 min-w-24 flex-1 bg-transparent px-1 font-mono text-[13px] outline-none placeholder:font-sans placeholder:text-muted-foreground"
      placeholder="Add a group"
      autocomplete="off"
      spellcheck="false"
      {disabled}
      onfocus={() => (open = true)}
      onblur={() => setTimeout(() => (open = false), 120)}
      oninput={() => ((open = true), (active = 0))}
      onkeydown={key}
    />
  </div>
  {#if open && (choices.length || hint.error)}
    <div id={listId} class={cn(menuSurface, "absolute top-full right-0 left-0 mt-1")} role="listbox" aria-label="Groups">
      {#each hint.add as g, i (g)}
        <button type="button" id={`${listId}-${i}`} role="option" aria-selected={i === active} class={cn(menuItem, i === active && "bg-muted")} onmousedown={(e) => e.preventDefault()} onclick={() => take(g)}>
          <span class="flex-1 font-mono">{g}</span>
          {#if counts}<span class="text-[12px] text-muted-foreground">{counts(g)} {counts(g) === 1 ? "source" : "sources"}</span>{/if}
        </button>
      {/each}
      {#if hint.create}
        {@const i = hint.add.length}
        <button type="button" id={`${listId}-${i}`} role="option" aria-selected={i === active} class={cn(menuItem, i === active && "bg-muted")} onmousedown={(e) => e.preventDefault()} onclick={() => take(hint.create!)}>
          <Plus size={16} strokeWidth={1.75} class="text-muted-foreground" /><span class="flex-1">Create group <span class="font-mono">{hint.create}</span></span>
        </button>
      {/if}
      {#if hint.error}<p class="px-2 py-1.5 text-[12px] text-bad" role="alert">{hint.error}</p>{/if}
    </div>
  {/if}
</div>
<p class="sr-only">{GROUP_RULE}</p>
