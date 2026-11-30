<script lang="ts">
  import { onMount } from 'svelte';
  import { api, errorText } from '../lib/api.ts';
  import { footnote, popup } from '../lib/ui.ts';
  let { value = $bindable(''), disabled = false }: { value?: string; disabled?: boolean } = $props();
  type Choice = { key: string; account: string };
  let choices = $state<Choice[] | null>(null);
  let failure = $state('');
  onMount(() => { void api<{ connections: typeof choices }>('/api/repository-connections').then(r => { choices = r.connections; }).catch(e => { failure = errorText(e); }); });
</script>
<label class="block text-[13px]">GitHub connection
  <select class={popup()} bind:value {disabled}>
    <option value="">None (public repository)</option>
    {#if value && !choices?.some(c => c.key === value)}<option value={value}>{choices === null ? 'Assigned connection' : 'Disconnected connection'}</option>{/if}
    {#each choices ?? [] as c (c.key)}<option value={c.key}>{c.account}</option>{/each}
  </select>
</label>
{#if value}<p class={footnote}>Everyone who can search Docify will be able to read indexed content, even without access to this repository on GitHub.</p>{/if}
{#if failure}<p role="status">Could not list GitHub connections: {failure}</p>{/if}
