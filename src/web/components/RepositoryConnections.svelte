<script lang="ts">
  import { onMount } from 'svelte';
  import Group from './Group.svelte';
  import Row from './Row.svelte';
  import { api, errorText } from '../lib/api.ts';
  import { button, footnote } from '../lib/ui.ts';

  type Connection = { key: string; account: string };
  let connections = $state<Connection[] | null>(null);
  let busy = $state(false);
  let notice = $state('');
  const storageKey = 'docify-repo-auth';
  const base = '/api/repository-connections';
  async function refresh() { connections = (await api<{ connections: Connection[] }>(base)).connections; }
  async function run(action: () => Promise<void>) {
    busy = true; notice = '';
    try { await action(); } catch (err) { notice = errorText(err); } finally { busy = false; }
  }
  onMount(() => { void run(async () => {
    const params = new URLSearchParams(location.hash.slice(1));
    if (params.has('repositoryReturn')) {
      history.replaceState(null, '', location.pathname);
      const browserNonce = sessionStorage.getItem(storageKey);
      sessionStorage.removeItem(storageKey);
      if (!browserNonce || !params.get('code')) notice = 'GitHub authorization was cancelled or expired.';
      else {
        await api(base + '/finish', { method: 'POST', body: { browserNonce, state: params.get('state'), code: params.get('code') } });
        notice = 'GitHub connection saved.';
      }
    }
    await refresh();
  }); });
  function connect() { void run(async () => {
    const browserNonce = crypto.randomUUID();
    sessionStorage.setItem(storageKey, browserNonce);
    const { url } = await api<{ url: string }>(base + '/start', { method: 'POST', body: { browserNonce } });
    location.assign(url);
  }); }
  function disconnect(key: string) { void run(async () => {
    await api(base + '/' + encodeURIComponent(key), { method: 'DELETE', body: {} });
    await refresh();
  }); }
</script>

<Group title="Repository access">
  <Row label="GitHub App"><button class={button({})} disabled={busy} onclick={connect}>Connect GitHub</button></Row>
  {#each connections ?? [] as connection (connection.key)}
    <Row label={connection.account}><button class={button({})} disabled={busy} aria-label={'Disconnect ' + connection.account} onclick={() => disconnect(connection.key)}>Disconnect</button></Row>
  {/each}
</Group>
<p class={footnote}>Connect an installation to pull selected repositories with read-only access. Disconnecting stops future private pulls; documents already indexed remain searchable.</p>
{#if connections?.length === 0}<p class={footnote}>No connected installations.</p>{/if}
{#if notice}<p role="status">{notice}</p>{/if}
