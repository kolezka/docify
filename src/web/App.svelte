<script lang="ts">
  import { onMount } from "svelte";
  import { Tooltip } from "bits-ui";
  import Sidebar from "./components/Sidebar.svelte";
  import Toaster from "./components/Toaster.svelte";
  import Account from "./views/Account.svelte";
  import AddSourceSheet from "./views/AddSourceSheet.svelte";
  import Graph from "./views/Graph.svelte";
  import GroupPage from "./views/GroupPage.svelte";
  import Logs from "./views/Logs.svelte";
  import Search from "./views/Search.svelte";
  import Settings from "./views/Settings.svelte";
  import SignIn from "./views/SignIn.svelte";
  import SourcePage from "./views/SourcePage.svelte";
  import Users from "./views/Users.svelte";
  import { handleShortcut, nav } from "./lib/nav.svelte.ts";
  import { session } from "./lib/session.svelte.ts";
  import { sources } from "./lib/sources.svelte.ts";
  import { users } from "./lib/users.svelte.ts";

  onMount(session.refresh);
  // Data is asked for only once this person may see it, and again after an approval or a new sign-in.
  $effect(() => {
    if (!session.ready) return;
    if (session.accounts && session.admin) users.refresh();
    return sources.start();
  });
</script>

<svelte:window onkeydown={handleShortcut} />

<Tooltip.Provider>
  {#if !session.loaded}
    <div class="h-dvh" aria-busy="true"></div>
  {:else if !session.ready}
    <SignIn />
  {:else}
    <div class="flex h-dvh overflow-hidden">
      <Sidebar />
      <div class="flex min-w-0 flex-1 flex-col">
        {#if sources.liveNotice}<p role="status" class="border-b border-border bg-warn/10 px-4 py-1.5 text-[13px]">{sources.liveNotice}</p>{/if}
        <!-- Search stays mounted so its results survive a visit to another view. -->
        <main class="flex min-h-0 flex-1 flex-col" class:hidden={nav.shown !== "search"}>
          <Search />
        </main>
        {#if nav.shown === "source"}
          <main class="flex min-h-0 flex-1 flex-col"><SourcePage /></main>
        {:else if nav.shown === "group" && nav.groupName}
          {#key nav.groupName}
            <main class="flex min-h-0 flex-1 flex-col"><GroupPage name={nav.groupName} /></main>
          {/key}
        {:else if nav.shown === "graph"}
          <main class="flex min-h-0 flex-1 flex-col"><Graph /></main>
        {:else if nav.shown === "logs"}
          <main class="flex min-h-0 flex-1 flex-col"><Logs /></main>
        {:else if nav.shown === "settings"}
          <main class="flex min-h-0 flex-1 flex-col"><Settings /></main>
        {:else if nav.shown === "users"}
          <main class="flex min-h-0 flex-1 flex-col"><Users /></main>
        {:else if nav.shown === "account"}
          <main class="flex min-h-0 flex-1 flex-col"><Account /></main>
        {/if}
      </div>
    </div>

    {#if session.admin}<AddSourceSheet />{/if}
    <Toaster />
  {/if}
</Tooltip.Provider>
