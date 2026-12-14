<script lang="ts">
  import { onMount } from "svelte";
  import { Check, Copy, KeyRound, RefreshCw, X } from "@lucide/svelte";
  import ConfirmDialog from "../components/ConfirmDialog.svelte";
  import ViewToolbar from "../components/ViewToolbar.svelte";
  import { Alert } from "../components/ui/alert/index.ts";
  import * as Dialog from "../components/ui/dialog/index.ts";
  import { account } from "../lib/account.svelte.ts";
  import { connectCommand, keyDetail, queryDetail, type KeyInfo } from "../lib/account.ts";
  import { api, errorText } from "../lib/api.ts";
  import { session } from "../lib/session.svelte.ts";
  import { button, buttonVariants, card, cn, footnote, input, sectionHint, textArea } from "../lib/ui.ts";

  // A person's own corner: keys for their agents and what they searched for. Nobody else sees either.
  let busy = $state(false);
  let error = $state("");
  let adding = $state(false);
  let keyName = $state("");
  let creating = $state(false);
  let createError = $state("");
  // The new key lives here only while the sheet is open; the server never sends it again.
  let made = $state<{ name: string; token: string } | null>(null);
  let copied = $state<"" | "key" | "command">("");
  let revoking = $state<KeyInfo | null>(null);
  let confirmRevoke = $state(false);
  let confirmClear = $state(false);

  const address = `${location.origin}/mcp`;
  const atLimit = $derived((account.keys?.length ?? 0) >= account.maxKeys);
  const command = $derived(made ? connectCommand(location.origin, made.token) : "");

  onMount(account.refresh);
  $effect(() => {
    if (adding) return;
    made = null;
    keyName = "";
    createError = "";
    copied = "";
  });

  async function run(action: () => Promise<unknown>) {
    busy = true;
    error = "";
    try {
      await action();
    } catch (err) {
      error = errorText(err);
    }
    await account.refresh();
    busy = false;
  }

  async function create(ev: SubmitEvent) {
    ev.preventDefault();
    if (!keyName.trim() || creating) return;
    creating = true;
    createError = "";
    try {
      const r = await api<{ key: KeyInfo; token: string }>("/api/me/keys", { method: "POST", body: { name: keyName } });
      made = { name: r.key.name, token: r.token };
      await account.refresh();
    } catch (err) {
      createError = errorText(err);
    } finally {
      creating = false;
    }
  }

  async function copy(what: "key" | "command") {
    try {
      await navigator.clipboard.writeText(what === "key" ? made!.token : command);
      copied = what;
    } catch {
      // No clipboard on a plain http address; the text is selectable.
      createError = "Could not copy. Select the text and copy it by hand.";
    }
  }

  function askRevoke(key: KeyInfo) {
    revoking = key;
    confirmRevoke = true;
  }

  function revoke() {
    const key = revoking;
    if (key) run(() => api(`/api/me/keys/${key.id}`, { method: "DELETE", body: {} }));
  }

  const initials = (login: string) => login.replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase() || "?";
  let copiedAddress = $state(false);
  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(address);
      copiedAddress = true;
      setTimeout(() => (copiedAddress = false), 1500);
    } catch {
      error = "Could not copy. Select the address and copy it by hand.";
    }
  }
  const who = $derived(session.user ? (session.user.name ? `${session.user.login} (${session.user.name})` : session.user.login) : "");
</script>

<ViewToolbar title="Account">
  {#snippet trailing()}
    <button type="button" class={buttonVariants({ variant: "icon", size: "icon" })} aria-label="Refresh" title="Refresh" disabled={busy} onclick={() => run(async () => {})}><RefreshCw size={16} strokeWidth={1.75} /></button>
  {/snippet}
</ViewToolbar>

<div class="min-h-0 flex-1 overflow-y-auto">
  <div class="mx-auto max-w-[760px] px-8 pt-6 pb-12 max-sm:px-4">
    <div class="flex items-center gap-3">
      <span class="grid size-12 shrink-0 place-items-center rounded-full bg-muted text-[15px] font-medium" aria-hidden="true">{initials(session.user?.login ?? "")}</span>
      <div>
        <p class="text-[17px] font-semibold">{who}</p>
        <p class="text-[14px] text-muted-foreground">Signed in as {session.user?.login}, {session.user?.role === "admin" ? "administrator" : "member"}. Your keys and searches are visible only to you.</p>
      </div>
    </div>

    {#if error || account.error}
      <Alert tone="bad" class="mt-4">
        {error || account.error}
        {#snippet action()}{#if error}<button type="button" class="shrink-0 rounded text-muted-foreground hover:text-foreground" aria-label="Dismiss" onclick={() => (error = "")}><X size={16} strokeWidth={1.75} /></button>{/if}{/snippet}
      </Alert>
    {/if}

    {#if account.keys === null || account.queries === null}
      {#if !account.error}<p class="mt-6 text-[13px] text-muted-foreground" role="status">Loading your account…</p>{/if}
    {:else}
      <section class="mt-8">
        <h2 class="mb-2 px-1 text-[15px] font-semibold">MCP keys</h2>
        <div class={card}>
          <div class="flex flex-wrap items-center gap-3 px-4 py-3">
            <div class="min-w-40 flex-1"><p class="font-medium">Address</p><p class="text-[12px] text-muted-foreground">Agents connect here with a key</p></div>
            <code class="font-mono text-[12px] break-all select-all">{address}</code>
            <button type="button" class={button({ size: "xs" })} onclick={copyAddress}>{#if copiedAddress}<Check size={16} strokeWidth={1.75} />Copied{:else}<Copy size={16} strokeWidth={1.75} />Copy{/if}</button>
          </div>
          {#each account.keys as key (key.id)}
            <div class="flex flex-wrap items-center gap-3 border-t border-border px-4 py-3">
              <KeyRound size={16} strokeWidth={1.75} class="text-muted-foreground" aria-hidden="true" />
              <div class="min-w-40 flex-1"><p class="font-medium">{key.name}</p><p class="font-mono text-[12px] text-muted-foreground">{keyDetail(key)}</p></div>
              <button type="button" class={button({ intent: "danger", size: "xs" })} disabled={busy} onclick={() => askRevoke(key)}>Revoke…</button>
            </div>
          {:else}
            <p class="border-t border-border px-4 py-3 text-[13px] text-muted-foreground">No keys yet.</p>
          {/each}
          <div class="flex justify-end border-t border-border px-4 py-3">
            <button type="button" class={button({ intent: "primary" })} disabled={busy || atLimit} onclick={() => (adding = true)}>New Key…</button>
          </div>
        </div>
        <p class={sectionHint}>A key lets an agent such as Claude Code search these docs as you. Up to {account.maxKeys} keys; revoke one you no longer use.</p>
      </section>

      <section class="mt-8">
        <h2 class="mb-2 px-1 text-[15px] font-semibold">Recent searches</h2>
        <div class={card}>
          {#each account.queries as q (q.id)}
            <div class="border-t border-border px-4 py-3 first:border-t-0">
              <p class="line-clamp-2 text-[14px] break-words" title={q.query}>{q.query}</p>
              <p class="mt-0.5 text-[12px] text-muted-foreground">{queryDetail(q)}</p>
            </div>
          {:else}
            <p class="px-4 py-3 text-[13px] text-muted-foreground">No searches yet.</p>
          {/each}
          {#if account.queries.length}
            <div class="flex justify-end border-t border-border px-4 py-3">
              <button type="button" class={button({ intent: "danger" })} disabled={busy} onclick={() => (confirmClear = true)}>Clear History…</button>
            </div>
          {/if}
        </div>
        <p class={sectionHint}>Your searches on this site and through your keys: the words, not the results. The newest {account.kept} are kept.</p>
      </section>
    {/if}
  </div>
</div>

<Dialog.Root bind:open={adding}>
  <Dialog.Content width={480}>
    {#if made}
      <Dialog.Title class="text-[17px] font-semibold">Key “{made.name}”</Dialog.Title>
      <Dialog.Description class="mt-1 text-[13px] text-muted-foreground">Copy it now. It is not shown again; if you lose it, revoke it and make a new one.</Dialog.Description>
      {#if createError}<Alert tone="bad" class="mt-3">{createError}</Alert>{/if}
      <label for="new-key-value" class="mt-4 block text-[13px] font-medium">Key</label>
      <div class="mt-1.5 flex gap-2">
        <input id="new-key-value" class={input({ mono: true })} readonly value={made.token} onfocus={(e) => e.currentTarget.select()} />
        <button type="button" class={button({})} onclick={() => copy("key")}>{#if copied === "key"}<Check size={16} strokeWidth={1.75} />Copied{:else}<Copy size={16} strokeWidth={1.75} />Copy{/if}</button>
      </div>
      <label for="new-key-command" class="mt-4 block text-[13px] font-medium">Add to Claude Code</label>
      <textarea id="new-key-command" class={textArea({ class: "mt-1.5 text-[12px]" })} rows="3" readonly spellcheck="false" value={command} onfocus={(e) => e.currentTarget.select()}></textarea>
      <div class="mt-2 flex justify-end">
        <button type="button" class={button({ size: "xs" })} onclick={() => copy("command")}>{#if copied === "command"}<Check size={16} strokeWidth={1.75} />Copied{:else}<Copy size={16} strokeWidth={1.75} />Copy Command{/if}</button>
      </div>
      <p class={cn(footnote, "mt-2")}>Other agents: connect to {address} and send the header Authorization: Bearer followed by the key.</p>
      <div class="mt-5 flex justify-end"><Dialog.Close class={buttonVariants({ variant: "default" })}>Done</Dialog.Close></div>
    {:else}
      <form id="new-key-form" onsubmit={create} novalidate>
        <Dialog.Title class="text-[17px] font-semibold">New Key</Dialog.Title>
        <Dialog.Description class="mt-1 text-[13px] text-muted-foreground">Name it after the computer or agent that will use it.</Dialog.Description>
        <label for="new-key-name" class="mt-4 block text-[13px] font-medium">Name</label>
        <input id="new-key-name" class={input({ invalid: !!createError, class: "mt-1.5" })} maxlength="60" autocomplete="off" spellcheck="false" placeholder="Work laptop" aria-invalid={!!createError} aria-describedby="new-key-hint" bind:value={keyName} oninput={() => (createError = "")} disabled={creating} />
        <p id="new-key-hint" class={cn("mt-1.5 min-h-4 text-[12px] leading-4", createError ? "font-medium text-bad" : "text-muted-foreground")} role={createError ? "alert" : undefined}>{createError}</p>
        <div class="mt-4 flex justify-end gap-2">
          <Dialog.Close type="button" class={buttonVariants({ variant: "outline" })}>Cancel</Dialog.Close>
          <button type="submit" class={buttonVariants({ variant: "default" })} disabled={!keyName.trim() || creating}>{creating ? "Creating…" : "Create Key"}</button>
        </div>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog
  bind:open={confirmRevoke}
  title={`Revoke “${revoking?.name ?? "key"}”?`}
  message="Agents that use this key stop working at once. This cannot be undone; make a new key to connect them again."
  confirmLabel="Revoke"
  onconfirm={revoke}
/>
<ConfirmDialog
  bind:open={confirmClear}
  title="Clear your search history?"
  message="The list of your recent searches is deleted. This cannot be undone."
  confirmLabel="Clear History"
  onconfirm={() => run(() => api("/api/me/queries", { method: "DELETE", body: {} }))}
/>
