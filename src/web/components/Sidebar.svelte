<script lang="ts">
  import { ChevronDown, ChevronRight, ChevronsUpDown, CircleUser, Copy, Download, Ellipsis, Folder, Link2, ListFilter, LogOut, Logs, Network, Pause, Pencil, Plus, RefreshCw, RotateCcw, Search, Settings, Tag, Trash2, Users, X } from "@lucide/svelte";
  import * as DropdownMenu from "./ui/dropdown-menu/index.ts";
  import { Segmented } from "./ui/tabs/index.ts";
  import { Switch } from "./ui/switch/index.ts";
  import { Tip } from "./ui/tooltip/index.ts";
  import ConfirmDialog from "./ConfirmDialog.svelte";
  import GroupRunDialog from "./GroupRunDialog.svelte";
  import { errorText, type SourceInfo } from "../lib/api.ts";
  import { groupMembers, GROUP_RE, groupError, retryable } from "../lib/groups.ts";
  import { ADMIN_VIEWS, nav, shortcuts } from "../lib/nav.svelte.ts";
  import { session } from "../lib/session.svelte.ts";
  import { sources } from "../lib/sources.svelte.ts";
  import { users } from "../lib/users.svelte.ts";
  import { toast } from "../lib/toast.svelte.ts";
  import { applyTheme, loadTheme, type ThemeChoice } from "../lib/theme.ts";
  import { cancelSource, dequeueSource, exportSource, pauseSource, prepareSource, removeGroup, removeSource, renameGroup } from "../lib/source-actions.ts";
  import { queue } from "../lib/queue.svelte.ts";
  import { throttle } from "../lib/queue-poll.ts";
  import { cancelMessage, cancelNeedsConfirm, canPause } from "../lib/saved-crawl.ts";
  import { rowDetail, rowStatus, STATUS_DOT, primaryActionLabel } from "../lib/source-row.ts";
  import { groupSummary, loadCollapsed, loadView, otherGroups, pickSelectedRow, saveCollapsed, saveView, viewSections, type GroupBy, type ViewSection } from "../lib/sidebar-groups.ts";
  import { buttonVariants, cn, input, kbd } from "../lib/ui.ts";
  import { VERSION } from "../../version.ts";

  const ALL_ITEMS = [
    { view: "search", label: "Search", icon: Search, key: "⌥1" },
    { view: "graph", label: "Graph", icon: Network, key: "⌥2" },
    { view: "logs", label: "Logs", icon: Logs, key: "⌥3" },
    { view: "settings", label: "Settings", icon: Settings, key: "⌥4" },
    { view: "users", label: "Users", icon: Users, key: "⌥5" },
    { view: "account", label: "Account", icon: CircleUser, key: "⌥6" },
  ] as const;
  // Members get Search, Graph and their own Account; Users and Account exist only on a server with accounts.
  const items = $derived(
    ALL_ITEMS.filter((it) => (session.admin || !ADMIN_VIEWS.includes(it.view)) && (it.view !== "users" || session.accounts) && (it.view !== "account" || !!session.user)),
  );

  let view = $state(loadView());
  let collapsed = $state(loadCollapsed());
  let theme = $state<ThemeChoice>(loadTheme());
  // The row under the pointer, so its twin under another group is tinted too.
  let hoverId = $state<string | null>(null);

  type Row = SourceInfo & { status: ReturnType<typeof rowStatus> };
  const rows = $derived<Row[]>((sources.list ?? []).map((s) => ({ ...s, status: rowStatus(s, !!queue.entry(s.id)) })));
  // The queue is read again when the source list changes, at most once per 2 s since live ticks arrive
  // often, and every 5 s while anything waits: the live channel carries source rows but not queue changes.
  // Only administrators may read it.
  const queueTick = throttle(() => void queue.refresh(), 2000);
  $effect(() => {
    void sources.list;
    if (session.admin) queueTick.call();
  });
  $effect(() => () => queueTick.cancel());
  $effect(() => {
    if (!queue.view?.queued.length) return;
    const timer = setInterval(() => void queue.refresh(), 5000);
    return () => clearInterval(timer);
  });
  const sections = $derived(viewSections(rows, view.groupBy, view.showOnce));
  const selectedId = $derived(nav.shown === "source" ? nav.sourceId : null);
  const selectedGroup = $derived(nav.shown === "group" ? nav.groupName : null);
  // Sections the selected source is listed in; the clicked one is the selection, the rest are twins.
  const selectedSection = $derived.by(() => {
    if (!selectedId) return null;
    const keys = sections.filter((sec) => sec.sources.some((s) => s.id === selectedId)).map((sec) => sec.key);
    return pickSelectedRow(keys, nav.sourceSection);
  });

  function setView(next: Partial<typeof view>) {
    view = { ...view, ...next };
    saveView(view);
  }

  function toggle(key: string) {
    const next = new Set(collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    collapsed = next;
    saveCollapsed(next);
  }

  function pickTheme(t: ThemeChoice) {
    theme = t;
    applyTheme(t);
  }

  const initials = (login: string) => login.replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase() || "?";

  // Actions from the row and group menus; failures go to a toast, the views show the state that follows.
  async function act(label: string, run: () => Promise<unknown>) {
    try {
      await run();
      toast.show(label);
    } catch (err) {
      toast.show(errorText(err), "bad");
    }
    await sources.refresh();
  }

  // Destructive actions confirm in a dialog first.
  let confirmRemove = $state<SourceInfo | null>(null);
  let confirmRemoveOpen = $state(false);
  // Cancel discards saved pages, so it asks first as the source page does.
  let confirmCancelId = $state<string | null>(null);
  let confirmCancelOpen = $state(false);
  const cancelling = $derived(confirmCancelId ? (rows.find((r) => r.id === confirmCancelId) ?? null) : null);
  // The list updates under an open dialog; once Cancel no longer discards saved pages, the question is stale.
  $effect(() => {
    if (confirmCancelOpen && !(cancelling && cancelNeedsConfirm(cancelling))) confirmCancelOpen = false;
  });
  const cancel = (id: string) => act(`Cancelling ${id}`, () => cancelSource(id));
  let groupRun = $state<{ group: string; failedOnly: boolean } | null>(null);
  let groupRunOpen = $state(false);
  let renaming = $state<string | null>(null);
  let renameOpen = $state(false);
  let renameText = $state("");
  let renameError = $state("");
  let removingGroup = $state<string | null>(null);
  let removeGroupOpen = $state(false);

  function askRename(group: string) {
    renaming = group;
    renameText = group;
    renameError = "";
    renameOpen = true;
  }

  function rename(): false | void {
    const from = renaming;
    const to = renameText.trim().toLowerCase();
    if (!from) return;
    if (!GROUP_RE.test(to)) {
      renameError = groupError(to);
      return false;
    }
    if (to === from) return;
    void relabel(from, to);
  }

  // One request; the server changes every member in one transaction, so it either all happens or none of it.
  async function relabel(from: string, to: string | null) {
    try {
      const r = to ? await renameGroup(from, to) : await removeGroup(from);
      toast.show(to ? `Renamed ${from} to ${r.name}` : `Removed group ${from}; ${r.sources.length} ${r.sources.length === 1 ? "source" : "sources"} kept`);
      if (to && collapsed.has(from)) toggle(to);
      if (selectedGroup === from) {
        if (to) nav.openGroup(r.name);
        else nav.go("search");
      }
    } catch (err) {
      toast.show(errorText(err), "bad");
    }
    await sources.refresh();
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.show("Copied group name for agents");
    } catch {
      toast.show(`Could not copy. The text is: ${text}`, "bad");
    }
  }
</script>

{#snippet sourceMenu(s: Row, sec: ViewSection<Row>)}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger
      class={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "text-muted-foreground opacity-0 group-hover/row:opacity-100 hover:bg-background focus-visible:opacity-100 data-[state=open]:opacity-100")}
      aria-label={`Actions for ${s.id}${sec.group ? ` in ${sec.group}` : ""}`}><Ellipsis size={16} strokeWidth={1.75} /></DropdownMenu.Trigger
    >
    <DropdownMenu.Content align="start" class="w-[232px]">
      {#if s.status === "preparing"}
        <!-- As in the page header: Pause keeps the pages fetched so far, Cancel discards them after asking. -->
        {#if canPause(s)}<DropdownMenu.Item onSelect={() => act(`Pausing ${s.id}`, () => pauseSource(s.id))}><Pause size={16} strokeWidth={1.75} class="text-muted-foreground" />Pause</DropdownMenu.Item>{/if}
        <DropdownMenu.Item onSelect={() => (cancelNeedsConfirm(s) ? ((confirmCancelId = s.id), (confirmCancelOpen = true)) : cancel(s.id))}><X size={16} strokeWidth={1.75} class="text-muted-foreground" />Cancel</DropdownMenu.Item>
      {:else if s.status === "waiting"}
        <DropdownMenu.Item onSelect={() => act(`Removed ${s.id} from the queue`, async () => { await dequeueSource(s.id); await queue.refresh(); })}><X size={16} strokeWidth={1.75} class="text-muted-foreground" />Remove from Queue</DropdownMenu.Item>
      {:else}
        <DropdownMenu.Item onSelect={() => act(`Preparing ${s.id}`, () => prepareSource(s))}
          ><RefreshCw size={16} strokeWidth={1.75} class="text-muted-foreground" />{primaryActionLabel(s)}</DropdownMenu.Item
        >
        <DropdownMenu.Item disabled={!s.graphRetry} onSelect={() => act(`Retrying the graph of ${s.id}`, () => prepareSource(s, { graphOnly: true }))}
          ><Network size={16} strokeWidth={1.75} class="text-muted-foreground" />Retry Graph Only</DropdownMenu.Item
        >
      {/if}
      <DropdownMenu.Item disabled={!s.activeGeneration} onSelect={() => act(`Downloaded ${s.id}`, () => exportSource(s.id))}><Download size={16} strokeWidth={1.75} class="text-muted-foreground" />Download Source</DropdownMenu.Item>
      <DropdownMenu.Separator />
      <DropdownMenu.Item
        danger
        disabled={s.status === "preparing"}
        onSelect={() => {
          confirmRemove = s;
          confirmRemoveOpen = true;
        }}><Trash2 size={16} strokeWidth={1.75} />Remove Source…</DropdownMenu.Item
      >
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{/snippet}

{#snippet groupMenu(group: string)}
  {@const members = groupMembers(rows, group)}
  {@const failed = retryable(rows, group).length}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger
      class={cn(buttonVariants({ variant: "ghost", size: "icon-xs" }), "hover:bg-background", group === selectedGroup ? "text-accent-foreground" : "text-muted-foreground")}
      aria-current={group === selectedGroup ? "page" : undefined}
      aria-label={`Actions for group ${group}`}><Ellipsis size={16} strokeWidth={1.75} /></DropdownMenu.Trigger
    >
    <DropdownMenu.Content align="start" class="w-[260px]">
      <DropdownMenu.Label>Group {group} · {members.length} {members.length === 1 ? "source" : "sources"}</DropdownMenu.Label>
      <DropdownMenu.Item onSelect={() => nav.openGroup(group)}><Folder size={16} strokeWidth={1.75} class="text-muted-foreground" />View group</DropdownMenu.Item>
      <DropdownMenu.Item onSelect={() => nav.searchScope(`group:${group}`)}><Search size={16} strokeWidth={1.75} class="text-muted-foreground" />Search this group</DropdownMenu.Item>
      {#if session.admin}
        <DropdownMenu.Separator />
        <DropdownMenu.Item onSelect={() => ((groupRun = { group, failedOnly: false }), (groupRunOpen = true))}><RefreshCw size={16} strokeWidth={1.75} class="text-muted-foreground" />Update group</DropdownMenu.Item>
        <DropdownMenu.Item disabled={!failed} onSelect={() => ((groupRun = { group, failedOnly: true }), (groupRunOpen = true))}
          ><RotateCcw size={16} strokeWidth={1.75} class="text-muted-foreground" />{failed ? `Retry failed (${failed})` : "Retry failed"}</DropdownMenu.Item
        >
        <DropdownMenu.Item class="py-1.5" onSelect={() => copy(`groups: ["${group}"]`)}>
          <Copy size={16} strokeWidth={1.75} class="text-muted-foreground" />
          <span class="flex-1"><span class="block">Copy group name for agents</span><code class="block font-mono text-[12px] text-muted-foreground">docs_search(&#123; query, groups: ["{group}"] &#125;)</code></span>
        </DropdownMenu.Item>
        <DropdownMenu.Item onSelect={() => askRename(group)}><Pencil size={16} strokeWidth={1.75} class="text-muted-foreground" />Rename group…</DropdownMenu.Item>
        <DropdownMenu.Separator />
        <DropdownMenu.Item danger onSelect={() => ((removingGroup = group), (removeGroupOpen = true))}><Tag size={16} strokeWidth={1.75} />Remove group…</DropdownMenu.Item>
      {/if}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{/snippet}

{#snippet sourceRow(s: Row, sec: ViewSection<Row>)}
  {@const detail = rowDetail(s, queue.describe(s.id))}
  {@const others = sec.group ? otherGroups(s.groups, sec.group) : []}
  {@const selected = s.id === selectedId && sec.key === selectedSection}
  {@const twin = s.id === selectedId && !selected}
  {@const marks = view.groupBy === "groups" ? others : s.groups}
  <li class="group/row relative">
    <button
      type="button"
      data-source={s.id}
      class={cn(
        "flex w-full items-center gap-2 rounded-md py-0.5 pr-9 pl-2 text-left text-[14px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        detail.busy ? "min-h-14" : "min-h-11",
        selected ? "bg-accent font-medium text-accent-foreground" : "hover:bg-muted",
        twin && "twin-selected",
        !selected && hoverId === s.id && "twin-hover",
      )}
      aria-current={selected ? "page" : undefined}
      onclick={() => nav.openSource(s.id, sec.key)}
      onpointerenter={() => (hoverId = s.id)}
      onpointerleave={() => hoverId === s.id && (hoverId = null)}
    >
      <span class={cn("size-2 shrink-0 rounded-full", STATUS_DOT[s.status])} aria-hidden="true"></span>
      <span class="min-w-0 flex-1">
        <span class="flex min-w-0 items-center gap-1">
          <span class="min-w-0 truncate leading-5 font-medium" title={s.title ? `${s.title} (${s.id})` : s.id}>{s.title ?? (s.id.endsWith("@unknown") ? s.library : s.id)}</span>
          {#if view.groupBy === "groups" && !view.showOnce && others.length}
            <span class="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-muted px-1 font-mono text-[12px] leading-4 text-muted-foreground" title={`Also in ${others.join(", ")}`}
              ><Link2 size={12} strokeWidth={1.75} aria-hidden="true" />{s.groups.length}<span class="sr-only">groups, also in {others.join(", ")}</span></span
            >
          {:else if (view.groupBy !== "groups" || view.showOnce) && marks.length}
            <span class="inline-flex h-5 shrink-0 items-center rounded-md border border-border px-1.5 font-mono text-[12px] leading-4 text-muted-foreground">{marks[0]}</span>
            {#if marks.length > 1}<span class="shrink-0 font-mono text-[12px] text-muted-foreground" title={`Also in ${marks.slice(1).join(", ")}`}>+{marks.length - 1}</span>{/if}
          {/if}
        </span>
        {#if detail.busy}
          <span class="mt-1 block h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            {#if detail.progress !== null}
              <span class="block h-full rounded-full bg-busy" style:width={`${Math.round(detail.progress * 100)}%`}></span>
            {:else}
              <span class="block h-full w-1/3 rounded-full bg-busy motion-safe:animate-pulse"></span>
            {/if}
          </span>
        {/if}
        <span class={cn("block truncate text-[12px] leading-4", detail.mono && "font-mono", detail.tone === "bad" ? "text-bad" : detail.tone === "warn" ? "text-warn" : "text-muted-foreground")}>{detail.text}</span>
      </span>
    </button>
    {#if session.admin}<div class="absolute inset-y-0 right-1 flex items-center">{@render sourceMenu(s, sec)}</div>{/if}
  </li>
{/snippet}

{#snippet sectionBlock(sec: ViewSection<Row>)}
  {#if !sec.title}
    <ul class="flex flex-col gap-0.5">{#each sec.sources as s (s.id)}{@render sourceRow(s, sec)}{/each}</ul>
  {:else}
    {@const open = !collapsed.has(sec.key)}
    {@const sum = sec.group ? groupSummary(groupMembers(rows, sec.group)) : null}
    {@const active = !!sec.group && sec.group === selectedGroup}
    <div class={cn("mt-1 flex h-7 items-center rounded-md", active && "bg-accent text-accent-foreground")}>
      <button
        type="button"
        class={cn("flex h-7 min-w-0 flex-1 items-center gap-1 rounded-md px-2 text-[12px] font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", active ? "hover:bg-accent" : "text-muted-foreground hover:bg-muted")}
        aria-expanded={open}
        data-group={sec.key}
        onclick={() => toggle(sec.key)}
      >
        {#if open}<ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />{:else}<ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />{/if}
        <span class="truncate text-left">{sec.title}</span>
        <span class="flex min-w-0 flex-1 items-center gap-2 overflow-hidden pl-1 font-normal whitespace-nowrap">
          {#if sum?.failed}<span class="inline-flex items-center gap-1 text-bad"><span class="size-1.5 rounded-full bg-bad" aria-hidden="true"></span>{sum.failed} failed</span>{/if}
          {#if sum?.preparing}<span class="inline-flex items-center gap-1 text-busy"><span class="size-1.5 rounded-full bg-busy motion-safe:animate-pulse" aria-hidden="true"></span>{sum.preparing} preparing</span>
          {:else if sum?.waiting}<span class="inline-flex items-center gap-1 text-busy"><span class="size-1.5 rounded-full border border-busy" aria-hidden="true"></span>{sum.waiting} waiting</span>{/if}
        </span>
        <span class="font-mono">{sec.total}</span>
      </button>
      {#if sec.group}<div class="mr-1 flex items-center">{@render groupMenu(sec.group)}</div>{/if}
    </div>
    {#if open}
      <ul class="flex flex-col gap-0.5">
        {#each sec.sources as s (s.id)}{@render sourceRow(s, sec)}{:else}
          <li class="py-1 pr-2 pl-7 text-[12px] leading-4 text-muted-foreground">Every source here shows under its first group.</li>
        {/each}
      </ul>
    {/if}
  {/if}
{/snippet}

{#snippet panel()}
  <div class="flex h-[52px] shrink-0 items-center gap-2 px-4">
    <span class="grid size-6 place-items-center rounded-md bg-primary text-[12px] font-semibold text-primary-foreground" aria-hidden="true">D</span>
    <span class="font-semibold">Docify</span><span class={cn(kbd, "ml-auto")}>{VERSION}</span>
    <button type="button" class={cn(buttonVariants({ variant: "icon", size: "icon-sm" }), "md:hidden")} aria-label="Close sidebar" onclick={() => (nav.compactSidebar = false)}><X size={16} strokeWidth={1.75} /></button>
  </div>
  <nav class="min-h-0 flex-1 overflow-y-auto px-2 pb-3" aria-label="Views">
    <ul class="flex flex-col gap-0.5">
      {#each items as it (it.view)}
        {@const active = nav.shown === it.view}
        {@const waiting = it.view === "users" ? users.pending : 0}
        <li>
          <button
            type="button"
            class={cn("flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[14px]", active ? "bg-accent font-medium text-accent-foreground" : "hover:bg-muted")}
            aria-current={active ? "page" : undefined}
            onclick={() => nav.go(it.view)}
          >
            <it.icon size={16} strokeWidth={1.75} class={active ? "" : "text-muted-foreground"} aria-hidden="true" />
            <span class="flex-1">{it.label}</span>
            {#if waiting}<span class="rounded-full bg-muted px-1.5 font-mono text-[12px] font-medium text-foreground">{waiting}<span class="sr-only"> waiting for approval</span></span>{/if}
            <span class={kbd} aria-hidden="true">{it.key}</span>
          </button>
        </li>
      {/each}
    </ul>

    <div class="mt-5 flex h-8 items-center justify-between px-2">
      <h2 class="text-[12px] font-medium text-muted-foreground">Sources</h2>
      <span class="flex items-center gap-0.5">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger class={buttonVariants({ variant: "icon", size: "icon-xs" })} aria-label="Sources view options" title="View options"><ListFilter size={16} strokeWidth={1.75} /></DropdownMenu.Trigger>
          <DropdownMenu.Content align="start" class="w-[268px]">
            <DropdownMenu.Label>Group by</DropdownMenu.Label>
            <DropdownMenu.RadioGroup value={view.groupBy} onValueChange={(v) => setView({ groupBy: v as GroupBy })}>
              <DropdownMenu.RadioItem value="groups">Groups</DropdownMenu.RadioItem>
              <DropdownMenu.RadioItem value="status">Status</DropdownMenu.RadioItem>
              <DropdownMenu.RadioItem value="none">None</DropdownMenu.RadioItem>
            </DropdownMenu.RadioGroup>
            <DropdownMenu.Separator />
            <DropdownMenu.CheckboxItem class="py-1.5" disabled={view.groupBy !== "groups"} checked={view.showOnce} onCheckedChange={(v) => setView({ showOnce: v })} closeOnSelect={false}>
              {#snippet children()}
                <span class="block">Show sources once</span>
                <span class="block text-[12px] leading-4 text-muted-foreground">A source in several groups shows under its first group, with a chip for the rest</span>
              {/snippet}
            </DropdownMenu.CheckboxItem>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
        {#if session.admin}
          <Tip text={`New source (${shortcuts.find((s) => s.code === "KeyN")?.label})`}>
            {#snippet children({ props })}
              <button {...props} type="button" class={buttonVariants({ variant: "icon", size: "icon-xs" })} aria-label="New source" onclick={() => (nav.addingSource = true)}><Plus size={16} strokeWidth={1.75} /></button>
            {/snippet}
          </Tip>
        {/if}
      </span>
    </div>
    {#if sources.list === null}
      <p class="px-2 py-1 text-[12px] text-muted-foreground" role="status">{sources.error || "Loading sources…"}</p>
    {:else if sources.list.length === 0}
      <p class="px-2 py-1 text-[12px] leading-4 text-muted-foreground">No sources yet.</p>
    {:else}
      {#each sections as sec (sec.key)}{@render sectionBlock(sec)}{/each}
    {/if}
  </nav>

  <div class="shrink-0 border-t border-border p-2">
    <DropdownMenu.Root>
      <DropdownMenu.Trigger class="flex w-full items-center gap-2 rounded-lg p-1 text-left hover:bg-muted" aria-label="Account menu">
        {#if session.user}
          <span class="grid size-8 place-items-center rounded-full bg-muted text-[12px] font-medium" aria-hidden="true">{initials(session.user.login)}</span>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[13px] font-medium">{session.user.login}</span>
            <span class="block text-[12px] text-muted-foreground">{session.user.role === "admin" ? "Administrator" : "Member"}</span>
          </span>
        {:else}
          <span class="grid size-8 place-items-center rounded-full bg-muted text-muted-foreground" aria-hidden="true"><CircleUser size={16} strokeWidth={1.75} /></span>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[13px] font-medium">This computer</span>
            <span class="block text-[12px] text-muted-foreground">No sign-in on this server</span>
          </span>
        {/if}
        <ChevronsUpDown size={16} strokeWidth={1.75} class="mr-1 text-muted-foreground" aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content side="top" align="start" class="w-[240px]">
        {#if session.user}
          <div class="px-2 py-1.5">
            <p class="text-[13px] font-medium">{session.user.login}</p>
            <p class="text-[12px] text-muted-foreground">Signed in with GitHub · {session.user.role === "admin" ? "Administrator" : "Member"}</p>
          </div>
          <DropdownMenu.Separator />
          <DropdownMenu.Item onSelect={() => nav.go("account")}><CircleUser size={16} strokeWidth={1.75} class="text-muted-foreground" /><span class="flex-1">Account</span><span class={kbd}>⌥6</span></DropdownMenu.Item>
        {/if}
        <div class="px-2 py-1.5">
          <p class="mb-1.5 text-[12px] font-medium text-muted-foreground">Appearance</p>
          <Segmented
            class="w-full"
            label="Appearance"
            options={[
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
              { value: "system", label: "System" },
            ]}
            value={theme}
            onchange={pickTheme}
          />
        </div>
        {#if session.user}
          <DropdownMenu.Separator />
          <DropdownMenu.Item onSelect={() => session.signOut().catch((err) => toast.show(errorText(err), "bad"))}><LogOut size={16} strokeWidth={1.75} class="text-muted-foreground" />Sign Out</DropdownMenu.Item>
        {/if}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  </div>
{/snippet}

<!-- Wide windows: a pane that slides to zero width. Narrow ones: an overlay opened from the toolbar. -->
<aside class="sidebar-shell hidden shrink-0 flex-col border-r border-border bg-sidebar md:flex" data-collapsed={!nav.sidebar} inert={!nav.sidebar} aria-label="Sidebar">
  <div class="flex h-full flex-col">{@render panel()}</div>
</aside>
{#if nav.compactSidebar}
  <div class="fixed inset-0 z-40 bg-overlay md:hidden" aria-hidden="true" onclick={() => (nav.compactSidebar = false)}></div>
  <aside class="fixed inset-y-0 left-0 z-50 flex w-[min(300px,88vw)] flex-col border-r border-border bg-sidebar shadow-2xl md:hidden" aria-label="Sidebar">{@render panel()}</aside>
{/if}
<svelte:window onkeydown={(e) => e.key === "Escape" && nav.compactSidebar && (nav.compactSidebar = false)} />

<ConfirmDialog
  bind:open={confirmRemoveOpen}
  title={`Remove ${confirmRemove?.id ?? "source"}?`}
  message={`Removing deletes every generation and snapshot of ${confirmRemove?.id ?? "this source"} from the store. Agents can no longer search it. This cannot be undone.`}
  confirmLabel="Remove Source"
  onconfirm={() => {
    const s = confirmRemove;
    if (s) void act(`Removed ${s.id}`, async () => {
      await removeSource(s.id);
      if (nav.sourceId === s.id && nav.view === "source") nav.go("search");
    });
  }}
/>

<ConfirmDialog
  bind:open={confirmCancelOpen}
  title="Discard the saved pages?"
  message={cancelMessage(cancelling?.savedCrawl ?? null)}
  confirmLabel="Discard Pages"
  onconfirm={() => {
    // Only the prepare the user was asked about may be cancelled.
    if (cancelling && cancelNeedsConfirm(cancelling)) void cancel(cancelling.id);
  }}
/>

<ConfirmDialog
  bind:open={renameOpen}
  title={`Rename group ${renaming ?? ""}?`}
  message={`Every source in ${renaming ?? "the group"} moves to the new name. Agents that pass groups: ["${renaming ?? ""}"] must use the new name.`}
  confirmLabel="Rename"
  danger={false}
  onconfirm={rename}
>
  <label for="rename-group" class="mt-4 block text-[13px] font-medium">New name</label>
  <input id="rename-group" class={input({ mono: true, invalid: !!renameError, class: "mt-1.5" })} bind:value={renameText} autocomplete="off" spellcheck="false" oninput={() => (renameError = "")} aria-describedby="rename-group-note" />
  <p id="rename-group-note" class={cn("mt-1.5 min-h-4 text-[12px] leading-4", renameError ? "text-bad" : "text-muted-foreground")} role={renameError ? "alert" : undefined}>{renameError || "Lowercase letters, digits, “.”, “_” and “-”."}</p>
</ConfirmDialog>

<ConfirmDialog
  bind:open={removeGroupOpen}
  title={`Remove group ${removingGroup ?? ""}?`}
  message={`This removes the label ${removingGroup ?? ""} from ${groupMembers(rows, removingGroup ?? "").map((m) => m.id).join(", ")}. The sources, their generations and documents stay. Agents can no longer search them with groups: ["${removingGroup ?? ""}"].`}
  confirmLabel="Remove Group"
  onconfirm={() => {
    if (removingGroup) void relabel(removingGroup, null);
  }}
/>

{#if groupRun}
  <GroupRunDialog bind:open={groupRunOpen} group={groupRun.group} failedOnly={groupRun.failedOnly} />
{/if}
