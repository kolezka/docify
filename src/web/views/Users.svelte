<script lang="ts">
  import { onMount } from "svelte";
  import { AtSign, Building2, Mail, RefreshCw, X } from "@lucide/svelte";
  import ConfirmDialog from "../components/ConfirmDialog.svelte";
  import ViewToolbar from "../components/ViewToolbar.svelte";
  import { Alert } from "../components/ui/alert/index.ts";
  import { Badge } from "../components/ui/badge/index.ts";
  import * as Select from "../components/ui/select/index.ts";
  import { access } from "../lib/access.svelte.ts";
  import { KINDS, admittedBy, removeMessage, ruleDetail, type Outsiders, type RuleInfo, type RuleKind } from "../lib/access.ts";
  import { ApiError, api, errorText } from "../lib/api.ts";
  import { ago } from "../lib/format.ts";
  import { users, type UserInfo } from "../lib/users.svelte.ts";
  import { button, buttonVariants, card, cn, input, sectionHint, type ChipTone } from "../lib/ui.ts";

  // The administration panel: who gets in, approving sign-ups, roles, disabling and removing accounts.
  let busy = $state(false);
  let error = $state("");
  let removing = $state<UserInfo | null>(null);
  let confirmRemove = $state(false);
  let kind = $state<RuleKind>("org");
  let value = $state("");
  let addError = $state("");
  let dropping = $state<RuleInfo | null>(null);
  let confirmDrop = $state(false);

  const waiting = $derived(users.list?.filter((u) => u.status === "pending") ?? []);
  const people = $derived(users.list?.filter((u) => u.status !== "pending") ?? []);

  const entry = $derived(KINDS.find((k) => k.kind === kind) ?? KINDS[0]!);
  const refresh = () => Promise.all([users.refresh(), access.refresh()]);

  onMount(refresh);

  async function run(action: () => Promise<unknown>) {
    busy = true;
    error = "";
    addError = "";
    try {
      await action();
    } catch (err) {
      error = errorText(err);
    }
    await refresh();
    busy = false;
  }

  // A refused entry is reported at its field, not in the banner.
  async function addRule(ev: SubmitEvent) {
    ev.preventDefault();
    if (!value.trim() || busy) return;
    busy = true;
    addError = "";
    try {
      await api("/api/access/rules", { method: "POST", body: { kind, value } });
      value = "";
    } catch (err) {
      // At the field the sentence is enough; the code is for the banner.
      const message = err instanceof ApiError && err.field ? err.message : errorText(err);
      addError = message.charAt(0).toUpperCase() + message.slice(1);
    }
    await refresh();
    busy = false;
  }

  function askDrop(rule: RuleInfo) {
    dropping = rule;
    confirmDrop = true;
  }

  function drop() {
    const rule = dropping;
    if (rule) run(() => api(`/api/access/rules/${rule.id}`, { method: "DELETE", body: {} }));
  }

  const setOutsiders = (outsiders: Outsiders) => run(() => api("/api/access", { method: "PUT", body: { outsiders } }));

  const patch = (u: UserInfo, body: { role?: "admin" | "member"; status?: "active" | "disabled" }) =>
    run(() => api(`/api/users/${u.id}`, { method: "PATCH", body }));

  function askRemove(u: UserInfo) {
    removing = u;
    confirmRemove = true;
  }

  function remove() {
    const u = removing;
    if (u) run(() => api(`/api/users/${u.id}`, { method: "DELETE", body: {} }));
  }

  const title = (u: UserInfo) => (u.name ? `${u.login} (${u.name})` : u.login);
  function chipFor(u: UserInfo): { tone: ChipTone; label: string } {
    if (u.status === "disabled") return { tone: "neutral", label: "Disabled" };
    return u.role === "admin" ? { tone: "ok", label: "Administrator" } : { tone: "ok", label: "Member" };
  }
  const initials = (login: string) => login.replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase() || "?";
  const KIND_ICON = { org: Building2, login: AtSign, email: Mail } as const;
  function detail(u: UserInfo): string {
    if (u.self) return "You";
    if (u.named) return "Named in DOCIFY_ADMINS";
    const seen = `Last signed in ${ago(u.lastLoginAt)}`;
    return u.rule ? `${seen} · ${admittedBy(u.rule)}` : seen;
  }
</script>

{#snippet person(u: UserInfo, sub: string, controls: import("svelte").Snippet)}
  <div class="flex flex-wrap items-center gap-3 border-t border-border px-4 py-3 first:border-t-0">
    <span class="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-[12px] font-medium" aria-hidden="true">{initials(u.login)}</span>
    <div class="min-w-40 flex-1"><p class="font-medium">{title(u)}</p><p class="text-[12px] text-muted-foreground">{sub}</p></div>
    <div class="ml-auto flex shrink-0 items-center gap-2">{@render controls()}</div>
  </div>
{/snippet}

<ViewToolbar title="Users">
  {#snippet trailing()}
    <button type="button" class={buttonVariants({ variant: "icon", size: "icon" })} aria-label="Refresh" title="Refresh" disabled={busy} onclick={() => run(async () => {})}><RefreshCw size={16} strokeWidth={1.75} /></button>
  {/snippet}
</ViewToolbar>

<div class="min-h-0 flex-1 overflow-y-auto">
  <div class="mx-auto max-w-[760px] px-8 pt-6 pb-12 max-sm:px-4">
    <p class="text-[14px] text-muted-foreground">People sign in with GitHub. Members search and read; administrators also manage sources, settings, backups and these accounts.</p>

    {#if error || users.error || access.error}
      <Alert tone="bad" class="mt-4">
        {error || users.error || access.error}
        {#snippet action()}{#if error}<button type="button" class="shrink-0 rounded text-muted-foreground hover:text-foreground" aria-label="Dismiss" onclick={() => (error = "")}><X size={16} strokeWidth={1.75} /></button>{/if}{/snippet}
      </Alert>
    {/if}

    {#if users.list === null}
      {#if !users.error}<p class="mt-6 text-[13px] text-muted-foreground" role="status">Loading accounts…</p>{/if}
    {:else}
      {#if waiting.length}
        <section class="mt-8">
          <h2 class="mb-2 flex items-center gap-2 px-1 text-[15px] font-semibold">Waiting for approval <span class="rounded-full bg-muted px-1.5 font-mono text-[12px] font-medium">{waiting.length}</span></h2>
          <div class={card}>
            {#each waiting as u (u.id)}
              {#snippet controls()}
                <button type="button" class={button({ intent: "danger", size: "xs" })} disabled={busy} onclick={() => askRemove(u)}>Remove…</button>
                <button type="button" class={button({ intent: "primary", size: "xs" })} disabled={busy} onclick={() => patch(u, { status: "active" })}>Approve</button>
              {/snippet}
              {@render person(u, `Signed up ${ago(u.createdAt)}`, controls)}
            {/each}
          </div>
          <p class={sectionHint}>A waiting account can sign in but sees nothing until you approve it.</p>
        </section>
      {/if}

      {#if access.info}
        {@const info = access.info}
        <section class="mt-8">
          <h2 class="mb-2 px-1 text-[15px] font-semibold">Access list</h2>
          <div class={card}>
            {#each info.rules as rule (rule.id)}
              {@const Icon = KIND_ICON[rule.kind] ?? AtSign}
              <div class="flex flex-wrap items-center gap-3 border-t border-border px-4 py-3 first:border-t-0">
                <Icon size={16} strokeWidth={1.75} class="text-muted-foreground" aria-hidden="true" />
                <div class="min-w-40 flex-1"><p class="font-medium break-all">{rule.value}</p><p class="text-[12px] text-muted-foreground">{ruleDetail(rule)}</p></div>
                <button type="button" class={button({ intent: "danger", size: "xs" })} disabled={busy} onclick={() => askDrop(rule)}>Remove…</button>
              </div>
            {:else}
              <p class="px-4 py-3 text-[13px] text-muted-foreground">No entries. Nobody gets in without your approval.</p>
            {/each}
            <form class="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3" onsubmit={addRule} novalidate>
              <Select.Root type="single" value={kind} onValueChange={(v) => v && ((kind = v as RuleKind), (addError = ""))} items={KINDS.map((k) => ({ value: k.kind, label: k.label }))} disabled={busy}>
                <Select.Trigger class="w-[156px]" aria-label={`Kind of entry: ${entry.label}`}><span class="min-w-0 flex-1 truncate text-left">{entry.label}</span></Select.Trigger>
                <Select.Content>{#each KINDS as k (k.kind)}<Select.Item value={k.kind} label={k.label} />{/each}</Select.Content>
              </Select.Root>
              <input
                class={input({ invalid: !!addError, class: "min-w-40 flex-1" })}
                aria-label={entry.label}
                aria-invalid={!!addError}
                aria-describedby="access-hint"
                placeholder={entry.placeholder}
                maxlength="254"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                bind:value
                oninput={() => (addError = "")}
                disabled={busy}
              />
              <button type="submit" class={button({})} disabled={busy || !value.trim()}>Add</button>
            </form>
            <div class="flex flex-wrap items-center gap-3 border-t border-border px-4 py-3">
              <div class="min-w-40 flex-1"><p class="font-medium">Everyone else</p><p class="text-[12px] text-muted-foreground">People who match no entry</p></div>
              <Select.Root type="single" value={info.outsiders} onValueChange={(v) => v && setOutsiders(v as Outsiders)} items={[{ value: "pending", label: "Wait for approval" }, { value: "refuse", label: "Are refused" }]} disabled={busy}>
                <Select.Trigger class="w-[176px]" aria-label="Everyone else"><span class="min-w-0 flex-1 truncate text-left">{info.outsiders === "refuse" ? "Are refused" : "Wait for approval"}</span></Select.Trigger>
                <Select.Content align="end"><Select.Item value="pending" label="Wait for approval" /><Select.Item value="refuse" label="Are refused" /></Select.Content>
              </Select.Root>
            </div>
          </div>
          <p id="access-hint" class={cn(sectionHint, addError && "font-medium text-bad")} role={addError ? "alert" : undefined}>{addError || `${entry.hint} A person who matches an entry gets in as a member when they sign in.`}</p>
        </section>
      {/if}

      <section class="mt-8">
        <h2 class="mb-2 px-1 text-[15px] font-semibold">Accounts</h2>
        <div class={card}>
          {#each people as u (u.id)}
            {@const st = chipFor(u)}
            {#snippet controls()}
              {#if u.self || u.named}
                <Badge tone={st.tone} label={st.label} />
              {:else if u.status === "disabled"}
                <Badge tone={st.tone} label={st.label} />
                <button type="button" class={button({ size: "xs" })} disabled={busy} onclick={() => patch(u, { status: "active" })}>Enable</button>
                <button type="button" class={button({ intent: "danger", size: "xs" })} disabled={busy} onclick={() => askRemove(u)}>Remove…</button>
              {:else}
                <Select.Root type="single" value={u.role} onValueChange={(v) => v && v !== u.role && patch(u, { role: v as "admin" | "member" })} items={[{ value: "member", label: "Member" }, { value: "admin", label: "Administrator" }]} disabled={busy}>
                  <Select.Trigger class="h-7 w-[148px]" aria-label={`Role of ${u.login}`}><span class="min-w-0 flex-1 truncate text-left">{u.role === "admin" ? "Administrator" : "Member"}</span></Select.Trigger>
                  <Select.Content align="end"><Select.Item value="member" label="Member" /><Select.Item value="admin" label="Administrator" /></Select.Content>
                </Select.Root>
                <button type="button" class={button({ size: "xs" })} disabled={busy} onclick={() => patch(u, { status: "disabled" })}>Disable</button>
                <button type="button" class={button({ intent: "danger", size: "xs" })} disabled={busy} onclick={() => askRemove(u)}>Remove…</button>
              {/if}
            {/snippet}
            {@render person(u, detail(u), controls)}
          {/each}
        </div>
        <p class={sectionHint}>Administrators named in DOCIFY_ADMINS are changed in that variable, not here. You cannot change your own account.</p>
      </section>
    {/if}
  </div>
</div>

<ConfirmDialog
  bind:open={confirmRemove}
  title={`Remove ${removing?.login ?? "account"}?`}
  message={`${removing?.login ?? "This person"} is signed out and the account is deleted. If they sign in again, the access list decides whether they get in or wait.`}
  confirmLabel="Remove"
  onconfirm={remove}
/>
<ConfirmDialog
  bind:open={confirmDrop}
  title={`Remove ${dropping?.value ?? "this entry"} from the access list?`}
  message={dropping ? removeMessage(dropping, access.info?.outsiders ?? "pending") : ""}
  confirmLabel="Remove"
  onconfirm={drop}
/>
