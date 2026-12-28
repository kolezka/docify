<script lang="ts">
  import { onMount } from "svelte";
  import { Archive, Box, CircleCheck, CircleDot, Download, FileArchive, FolderOpen, Gauge, GitBranch, Globe, HardDrive, Network, Pin, Terminal } from "@lucide/svelte";
  import RepositoryConnections from "../components/RepositoryConnections.svelte";
  import ConfirmDialog from "../components/ConfirmDialog.svelte";
  import Group from "../components/Group.svelte";
  import Row from "../components/Row.svelte";
  import Switch from "../components/Switch.svelte";
  import ViewToolbar from "../components/ViewToolbar.svelte";
  import { Alert } from "../components/ui/alert/index.ts";
  import { Badge } from "../components/ui/badge/index.ts";
  import * as Select from "../components/ui/select/index.ts";
  import { Segmented } from "../components/ui/tabs/index.ts";
  import { api, ApiError, downloadBackup, errorText, uploadBackup, type ConfigDescription, type EditableConfig, type PathSetting, type PinsView } from "../lib/api.ts";
  import { graphChanges, graphErrors, graphForm, type GraphForm, type GraphKey, type GraphSwitch } from "../lib/graph-settings.ts";
  import { button, buttonVariants, cn, footnote, input } from "../lib/ui.ts";
  import { settingLimitError } from "../lib/local-limits.ts";

  type Provider = EditableConfig["embeddingProvider"];
  type Form = Omit<EditableConfig, "graph"> & { graphEnabled: boolean; graph: GraphForm };

  const SCALAR_KEYS = [
    "embeddingProvider",
    "embeddingModel",
    "embeddingDims",
    "embeddingQueryPrefix",
    "embeddingUrl",
    "embeddingBaseUrlEnv",
    "embeddingApiKeyEnv",
    "embeddingTimeoutSeconds",
    "strongVectorSim",
    "weakVectorSim",
    "lexicalWeight",
    "lexicalProvider",
    "qmdCandidateLimit",
    "keepGenerations",
    "crawlProvider",
    "maxTotalMb",
    "localMaxDocuments",
    "localMaxTotalMb",
    "crawl4aiUrl",
    "crawl4aiApiKeyEnv",
    "crawl4aiTimeoutSeconds",
    "browserlessUrl",
    "browserlessApiKeyEnv",
    "browserlessTimeoutSeconds",
    "gitTimeoutSeconds",
  ] as const;
  // Settings a newer server adds; each is shown and saved only when /api/config reports it.
  const OPTIONAL_KEYS = ["logAgentRequests"] as const;
  type FieldKey = Exclude<(typeof SCALAR_KEYS)[number], "embeddingProvider" | "crawlProvider" | "lexicalProvider"> | "maxPages" | "maxDepth";

  const providers: { value: Provider; label: string }[] = [
    { value: "transformers", label: "Built-in" },
    { value: "ollama", label: "Ollama" },
    { value: "openai", label: "LiteLLM (OpenAI API)" },
  ];

  const crawlProviders: { value: EditableConfig["crawlProvider"]; label: string }[] = [
    { value: "builtin", label: "Built-in" },
    { value: "crawl4ai", label: "Crawl4AI server" },
  ];
  const lexicalProviders = [
    { value: "builtin", label: "Built-in", detail: "The default. Uses Docify’s text index and can match some words when not all are present. No qmd installation or extra index." },
    { value: "qmd", label: "qmd", detail: "Ranks full word matches with qmd. Uses Built-in if qmd, the required indexes, or full matches are missing." },
    { value: "hybrid", label: "Built-in + qmd", detail: "Runs both text rankings, combines them, and shows each passage once. Adds an index and extra search work. Uses Built-in alone when qmd cannot contribute." },
  ] as const;
  const ICONS = { embeddings: Box, search: Gauge, crawling: Globe, local: FolderOpen, graph: Network, storage: HardDrive, repositories: GitBranch, environment: Terminal, pins: Pin, backup: Archive } as const;

  // One section at a time; the first five fit the segmented control, the rest sit behind "More".
  const SECTIONS = [
    { id: "embeddings", title: "Embeddings", description: "How documents and queries are turned into vectors. Applies to the next preparation and to vector search." },
    { id: "search", title: "Search Quality", description: "Text ranking, evidence thresholds, and fusion weight. Measured values are in docs/evaluation.md." },
    { id: "crawling", title: "Web Crawling", description: "How URL and repository sources are fetched when preparing. Local folders are always read from disk." },
    { id: "local", title: "Local Sources", description: "Limits for local folders. A folder over a limit fails to prepare and the previous version keeps serving. Changes apply on the next preparation." },
    { id: "graph", title: "Semantic Graph", description: "Optional Graphify knowledge graph built while preparing. It calls an LLM through the variables below." },
    { id: "storage", title: "Storage", description: "Where Docify keeps its data. Paths that run or load code can only be changed in config.json or the environment." },
    { id: 'repositories', title: 'GitHub Connections', description: 'Manage the GitHub accounts that Docify can pull repositories from.' },
    { id: "environment", title: "Environment", description: "Variables this server process started with. Change them where you start docify serve, then restart it." },
    { id: "pins", title: "Project Pins", description: "Versions used when a search names a library without a version. Saved right away to .docify.json." },
    {
      id: "backup",
      title: "Backup",
      description:
        "Export the whole store (sources, prepared snapshots, settings) to one file, or replace this store with one. Models and the Graphify runtime are not included; run docify setup on a new machine.",
    },
  ] as const;
  type SectionId = (typeof SECTIONS)[number]["id"];
  // Sections whose fields Save and Revert apply to.
  const CONFIG_SECTIONS: SectionId[] = ["embeddings", "search", "crawling", "local", "graph", "storage"];
  const SECTION_KEY = "docify-settings-section";

  function loadSection(): SectionId {
    try {
      const saved = sessionStorage.getItem(SECTION_KEY);
      if (SECTIONS.some((s) => s.id === saved)) return saved as SectionId;
    } catch {
      // storage blocked: start at the first section
    }
    return "embeddings";
  }

  let section = $state<SectionId>(loadSection());
  const current = $derived(SECTIONS.find((s) => s.id === section) ?? SECTIONS[0]);

  function go(id: SectionId) {
    section = id;
    try {
      sessionStorage.setItem(SECTION_KEY, id);
    } catch {
      // the section is then not kept across reloads
    }
  }

  // Which section shows a field, so an error elsewhere can point there.
  function sectionOf(key: string): SectionId {
    if (key.startsWith("graph")) return "graph";
    if (key.startsWith("local")) return "local";
    if (key.startsWith("embedding")) return "embeddings";
    if (key.startsWith("crawl") || key.startsWith("browserless") || key.startsWith("git") || key === "maxPages" || key === "maxDepth" || key === "maxTotalMb") return "crawling";
    if (key === "keepGenerations" || key === "logAgentRequests") return "storage";
    return "search";
  }
  const titleOf = (id: SectionId) => SECTIONS.find((s) => s.id === id)?.title ?? id;

  let desc = $state<ConfigDescription | null>(null);
  let form = $state<Form | null>(null);
  let loadError = $state("");
  let saveError = $state<{ message: string; field: string | null } | null>(null);
  let justSaved = $state(false);
  let identityNote = $state("");
  let presetNote = $state("");
  let saving = $state(false);

  let pins = $state<PinsView | null>(null);
  let pinLibrary = $state("");
  let pinVersion = $state("");
  let pinError = $state("");
  let pinBusy = $state(false);

  let backupBusy = $state(false);
  let backupNote = $state("");
  let backupError = $state("");
  let importFile = $state<File | null>(null);
  let importForce = $state(false);
  let importKeepConfig = $state(false);
  let confirmImport = $state(false);
  let fileInput = $state<HTMLInputElement | null>(null);

  async function exportBackup() {
    backupBusy = true;
    backupError = backupNote = "";
    try {
      backupNote = `Saved ${await downloadBackup()}`;
    } catch (err) {
      backupError = errorText(err);
    } finally {
      backupBusy = false;
    }
  }

  async function importBackup() {
    if (!importFile) return;
    backupBusy = true;
    backupError = backupNote = "";
    try {
      const r = await uploadBackup(importFile, { force: importForce, keepConfig: importKeepConfig });
      const aside = r.movedAside ? ` The previous store is in ${r.movedAside}.` : "";
      backupNote = `Imported ${r.sources.length} source(s) from a backup made ${new Date(r.createdAt).toLocaleString()}.${aside} Restart docify mcp clients so they read it.`;
      importFile = null;
      if (fileInput) fileInput.value = "";
      await load();
    } catch (err) {
      backupError = errorText(err);
    } finally {
      backupBusy = false;
    }
  }

  const importMessage = $derived(
    importFile ? `Replace this Docify store with ${importFile.name}?${importForce ? " The current store is moved aside, not deleted." : ""}` : "",
  );

  function toForm(d: ConfigDescription): Form {
    const values = JSON.parse(JSON.stringify(d.values)) as EditableConfig;
    return { ...values, graphEnabled: values.graph !== null, graph: graphForm(d.defaults.graph, values.graph) };
  }

  function apply(d: ConfigDescription) {
    desc = d;
    form = toForm(d);
  }

  // Same rule as embeddingIdentity() in src/core/embed.ts.
  const identity = (c: { embeddingProvider: Provider; embeddingModel: string }) =>
    c.embeddingProvider === "transformers" ? c.embeddingModel : `${c.embeddingProvider}:${c.embeddingModel}`;

  const patch = $derived.by(() => {
    const out: Record<string, unknown> = {};
    if (!form || !desc) return out;
    for (const key of SCALAR_KEYS) {
      if (key === "qmdCandidateLimit" && form.lexicalProvider === "builtin") continue;
      if (form[key] !== desc.values[key]) out[key] = form[key];
    }
    for (const key of ["maxPages", "maxDepth"] as const) if (form[key] !== desc.values[key]) out[key] = form[key];
    const values = desc.values as unknown as Record<string, unknown>;
    const draft = form as unknown as Record<string, unknown>;
    for (const key of OPTIONAL_KEYS) if (key in values && draft[key] !== values[key]) out[key] = draft[key];
    const before = desc.values.graph;
    if (!form.graphEnabled) {
      if (before !== null) out.graph = null;
    } else {
      const changed = graphChanges(form.graph, before === null ? null : graphForm(desc.defaults.graph, before));
      if (Object.keys(changed).length) out.graph = changed;
    }
    return out;
  });
  const dirty = $derived(Object.keys(patch).length > 0);

  const clientErrors = $derived.by(() => {
    const e: Record<string, string> = {};
    if (!form) return e;
    for (const key of ["embeddingDims", "embeddingTimeoutSeconds", "strongVectorSim", "weakVectorSim", "lexicalWeight", "keepGenerations", "crawl4aiTimeoutSeconds", "browserlessTimeoutSeconds", "gitTimeoutSeconds"] as const) {
      if (typeof form[key] !== "number" || Number.isNaN(form[key])) e[key] = "enter a number";
    }
    for (const [key, min, max] of [["maxPages", 1, 100000], ["maxDepth", 0, 1000], ["qmdCandidateLimit", 1, 30]] as const) {
      if (key === "qmdCandidateLimit" && form.lexicalProvider === "builtin") continue;
      if (!Number.isSafeInteger(form[key]) || form[key] < min || form[key] > max) e[key] = `enter a whole number from ${min} to ${max}`;
    }
    if (!Number.isSafeInteger(form.maxTotalMb) || form.maxTotalMb < 0 || form.maxTotalMb > Math.floor(Number.MAX_SAFE_INTEGER / 1_000_000)) e.maxTotalMb = "enter a whole number, 0 for no limit";
    for (const key of ["localMaxDocuments", "localMaxTotalMb"] as const) {
      const err = settingLimitError(key, form[key]);
      if (err) e[key] = err;
    }
    if (form.graphEnabled) Object.assign(e, graphErrors(form.graph));
    if (!e.strongVectorSim && !e.weakVectorSim && form.weakVectorSim > form.strongVectorSim) e.weakVectorSim = "must not be above strong match similarity";
    return e;
  });
  const fieldError = (key: string) => clientErrors[key] ?? (saveError?.field === key ? saveError.message : null);
  const fieldId = (key: string) => `setting-${key.replace(".", "-")}`;

  // The first invalid field outside the shown section, so the toolbar can point to it.
  const errorElsewhere = $derived.by(() => {
    const keys = Object.keys(clientErrors);
    if (saveError?.field) keys.push(saveError.field);
    const other = keys.map(sectionOf).find((s) => s !== section);
    return other ?? null;
  });

  const pathRows = $derived(
    desc
      ? [
          { label: "Store", value: desc.paths.home, note: "" },
          { label: "Config", value: desc.paths.configFile, note: "" },
          { label: "Graphify", value: desc.paths.graphifyBin.value, note: sourceLabel(desc.paths.graphifyBin) },
          { label: "Models", value: desc.paths.modelsDir.value, note: sourceLabel(desc.paths.modelsDir) },
        ]
      : [],
  );

  const identityChanged = $derived(!!form && !!desc && identity(form) !== identity(desc.values));
  const remoteEmbeddings = $derived.by(() => {
    if (!form) return false;
    if (form.embeddingProvider === "openai") return true;
    if (form.embeddingProvider !== "ollama") return false;
    try {
      return !["localhost", "127.0.0.1", "[::1]"].includes(new URL(form.embeddingUrl).hostname);
    } catch {
      return false;
    }
  });

  function envStatus(name: string | undefined): { tone: "ok" | "warn" | null; label: string } {
    const entry = desc?.environment.find((e) => e.name === name);
    if (!name) return { tone: null, label: "No variable" };
    if (!entry) return { tone: null, label: "Save to check" };
    return entry.set ? { tone: "ok", label: "Set" } : { tone: "warn", label: "Not set" };
  }

  function sourceLabel(p: PathSetting) {
    return p.source === "environment" ? `from ${p.variable}` : p.source === "config.json" ? "from config.json" : "default";
  }

  // Starting values measured in docs/evaluation.md.
  function onProvider(p: Provider) {
    if (!form || !desc) return;
    if (p === "transformers") {
      const d = desc.defaults;
      Object.assign(form, { embeddingModel: d.embeddingModel, embeddingDims: d.embeddingDims, embeddingQueryPrefix: d.embeddingQueryPrefix, strongVectorSim: d.strongVectorSim, weakVectorSim: d.weakVectorSim });
      presetNote = `Built-in defaults applied: ${d.embeddingModel}, ${d.embeddingDims} dimensions, thresholds ${d.strongVectorSim} / ${d.weakVectorSim}.`;
    } else {
      Object.assign(form, { embeddingModel: "bge-m3", embeddingDims: 1024, embeddingQueryPrefix: "", strongVectorSim: 0.58, weakVectorSim: 0.48 });
      presetNote = "Measured bge-m3 values applied: 1024 dimensions, no prefix, thresholds 0.58 / 0.48. Change the model if your server runs another one.";
    }
  }

  async function load() {
    loadError = "";
    try {
      apply(await api<ConfigDescription>("/api/config"));
    } catch (err) {
      loadError = errorText(err);
    }
    try {
      pins = await api<PinsView>("/api/pins");
    } catch (err) {
      pinError = errorText(err);
    }
  }

  onMount(load);

  function revert() {
    if (desc) form = toForm(desc);
    saveError = null;
    presetNote = "";
  }

  async function save() {
    if (!desc || Object.keys(clientErrors).length) return;
    saving = true;
    saveError = null;
    justSaved = false;
    identityNote = "";
    const before = identity(desc.values);
    try {
      const next = await api<ConfigDescription>("/api/config", { method: "PUT", body: $state.snapshot(patch) });
      apply(next);
      presetNote = "";
      const after = identity(next.values);
      justSaved = true;
      if (after !== before) identityNote = `Embeddings changed to ${after}. Prepare every source again; until then search skips vector mode for them.`;
    } catch (err) {
      saveError = err instanceof ApiError ? { message: err.message, field: err.field } : { message: errorText(err), field: null };
    } finally {
      saving = false;
    }
  }

  async function setPin(library: string, version: string | null) {
    pinBusy = true;
    pinError = "";
    try {
      pins = await api<PinsView>("/api/pins", { method: "PUT", body: { library, version } });
      if (version) pinLibrary = pinVersion = "";
    } catch (err) {
      pinError = errorText(err);
    } finally {
      pinBusy = false;
    }
  }

  const showSave = $derived(!!form && (CONFIG_SECTIONS.includes(section) || dirty));
  const hasAgentLog = $derived(!!desc && "logAgentRequests" in (desc.values as unknown as Record<string, unknown>));
  const sectionSelect = $derived(SECTIONS.map((x) => ({ value: x.id as string, label: x.title })));
</script>

{#snippet errorLine(key: string)}
  {#if fieldError(key)}<p id="{fieldId(key)}-error" class="mt-1 text-[12px] leading-4 font-medium text-bad">{fieldError(key)}</p>{/if}
{/snippet}

{#snippet envTag(name: string | undefined)}
  {@const st = envStatus(name)}
  {#if st.tone}
    <Badge tone={st.tone === "ok" ? "ok" : "warn"} label={st.label} />
  {:else}
    <span class="w-[72px] shrink-0 text-[12px] leading-4 text-muted-foreground">{st.label}</span>
  {/if}
{/snippet}

{#snippet field(f: Form, key: FieldKey, label: string, opts: { sub?: string; number?: boolean; min?: string; max?: string; step?: string; unit?: string; mono?: boolean; width?: string; placeholder?: string; env?: boolean })}
  {@const err = fieldError(key)}
  <Row {label} sub={opts.sub} for={fieldId(key)}>
    <div class={cn("flex shrink-0 flex-col items-end", opts.width ?? "w-[300px] max-w-[55%]")}>
      <div class="flex w-full items-center justify-end gap-2">
        {#if opts.number}
          <input id={fieldId(key)} type="number" min={opts.min} max={opts.max} step={opts.step} placeholder={opts.placeholder} aria-invalid={!!err} aria-describedby={err ? `${fieldId(key)}-error` : undefined} class={input({ mono: true, invalid: !!err })} bind:value={f[key]} />
        {:else}
          <input id={fieldId(key)} placeholder={opts.placeholder} aria-invalid={!!err} aria-describedby={err ? `${fieldId(key)}-error` : undefined} class={input({ mono: opts.mono ?? true, invalid: !!err })} bind:value={f[key]} />
        {/if}
        {#if opts.unit}<span class="text-[13px] text-muted-foreground">{opts.unit}</span>{/if}
        {#if opts.env}{@render envTag(f[key] as string | undefined)}{/if}
      </div>
      {@render errorLine(key)}
    </div>
  </Row>
{/snippet}

{#snippet graphField(g: GraphForm, key: Exclude<GraphKey, GraphSwitch>, label: string, opts: { sub?: string; number?: boolean; min?: string; max?: string; step?: string; unit?: string; width?: string; placeholder?: string; env?: boolean })}
  {@const k = `graph.${key}`}
  {@const err = fieldError(k)}
  <Row {label} sub={opts.sub} for={fieldId(k)}>
    <div class={cn("flex shrink-0 flex-col items-end", opts.width ?? "w-[300px] max-w-[55%]")}>
      <div class="flex w-full items-center justify-end gap-2">
        {#if opts.number}
          <input id={fieldId(k)} type="number" min={opts.min} max={opts.max} step={opts.step} placeholder={opts.placeholder} aria-invalid={!!err} aria-describedby={err ? `${fieldId(k)}-error` : undefined} class={input({ mono: true, invalid: !!err })} bind:value={g[key]} />
        {:else}
          <input id={fieldId(k)} placeholder={opts.placeholder} aria-invalid={!!err} class={input({ mono: true, invalid: !!err })} bind:value={g[key]} />
        {/if}
        {#if opts.unit}<span class="text-[13px] text-muted-foreground">{opts.unit}</span>{/if}
        {#if opts.env}{@render envTag(g[key] as string | undefined)}{/if}
      </div>
      {@render errorLine(k)}
    </div>
  </Row>
{/snippet}

{#snippet warnLine(text: string)}
  <Alert tone="warn" class="mt-3">{text}</Alert>
{/snippet}

<div class="flex min-h-0 flex-1 flex-col">
  <ViewToolbar title="Settings">
    {#snippet center()}
      <!-- Narrow windows: the section list becomes a picker here. -->
      <Select.Root type="single" value={section} onValueChange={(v) => v && go(v as SectionId)} items={sectionSelect}>
        <Select.Trigger class="w-[220px] md:hidden" aria-label={`Settings section: ${current.title}`}><span class="min-w-0 flex-1 truncate text-left">{current.title}</span></Select.Trigger>
        <Select.Content>
          {#each sectionSelect as o (o.value)}<Select.Item value={o.value} label={o.label} />{/each}
        </Select.Content>
      </Select.Root>
    {/snippet}
  </ViewToolbar>

  <div class="flex min-h-0 flex-1">
    <nav class="w-[232px] shrink-0 overflow-y-auto border-r border-border p-2 max-md:hidden" aria-label="Settings section">
      <ul class="flex flex-col gap-0.5">
        {#each SECTIONS as sec (sec.id)}
          {@const Icon = ICONS[sec.id]}
          {@const on = sec.id === section}
          <li>
            <button type="button" class={cn("flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[14px]", on ? "bg-accent font-medium text-accent-foreground" : "hover:bg-muted")} aria-current={on ? "page" : undefined} onclick={() => go(sec.id)}>
              <Icon size={16} strokeWidth={1.75} class={on ? "" : "text-muted-foreground"} aria-hidden="true" />
              <span class="flex-1 truncate">{sec.title}</span>
              {#if errorElsewhere === sec.id}<span class="size-1.5 rounded-full bg-bad" aria-label="Has an error"></span>{/if}
            </button>
          </li>
        {/each}
      </ul>
    </nav>

    <section class="flex min-w-0 flex-1 flex-col" aria-label={current.title}>
      <div class="min-h-0 flex-1 overflow-y-auto">
        <div class="mx-auto max-w-[680px] px-8 pt-6 pb-10 max-sm:px-4">
          <h2 class="mb-1 text-[20px] leading-7 font-semibold">{current.title}</h2>
          <p class="mb-5 text-[13px] text-muted-foreground">{current.description}</p>

          {#if saveError}<Alert tone="bad" class="mb-4">{saveError.message}</Alert>{/if}
          {#if identityNote}<Alert tone="warn" class="mb-4">{identityNote}</Alert>{/if}

          {#if section === "repositories"}
            <RepositoryConnections />
          {:else if section === "pins"}
            {#if pins}
              <Group title="Project">
                <Row label="Folder"><code class="max-w-[60%] truncate font-mono text-[12px] text-muted-foreground" title={pins.project}>{pins.project}</code></Row>
                <Row label="Pin file">
                  {#if pins.file}<code class="max-w-[60%] truncate font-mono text-[12px] text-muted-foreground" title={pins.file}>{pins.file}</code>{:else}<span class="max-w-[60%] text-right text-[13px] text-muted-foreground">None yet; the first pin creates .docify.json in the project</span>{/if}
                </Row>
              </Group>
              <Group title="Pins">
                {#each Object.entries(pins.pins) as [lib, ver] (lib)}
                  <Row>
                    {#snippet leading()}<span class="min-w-0 flex-1 truncate font-mono text-[13px]">{lib}<span class="text-muted-foreground">@</span>{ver}</span>{/snippet}
                    <button type="button" class={button({ size: "xs" })} disabled={pinBusy} onclick={() => setPin(lib, null)}>Unpin</button>
                  </Row>
                {:else}
                  <p class="px-4 py-3 text-[13px] text-muted-foreground">No pins. Searches use every prepared version unless a version is given.</p>
                {/each}
              </Group>
              <Group title="Add pin">
                <form class="flex flex-wrap items-center gap-2 px-4 py-3" onsubmit={(ev) => (ev.preventDefault(), setPin(pinLibrary, pinVersion))}>
                  <input class={input({ mono: true, class: "w-44 flex-none" })} placeholder="library" aria-label="Library to pin" required bind:value={pinLibrary} />
                  <input class={input({ mono: true, class: "w-32 flex-none" })} placeholder="version" aria-label="Version to pin" required bind:value={pinVersion} />
                  <button type="submit" class={cn(button({}), "ml-auto")} disabled={pinBusy}>Pin</button>
                </form>
              </Group>
            {/if}
            {#if pinError}<Alert tone="bad" class="mt-4">{pinError}</Alert>{/if}
          {:else if section === "backup"}
            <Group title="Export">
              <Row label="Export store" sub="Downloads one .tar.gz file. Fails while a source is being prepared.">
                <button type="button" class={button({})} disabled={backupBusy} onclick={exportBackup}><Download size={16} strokeWidth={1.75} aria-hidden="true" />Export Store</button>
              </Row>
            </Group>
            <Group title="Import" hint="Importing replaces this store. Restart docify mcp clients afterwards so they read it.">
              <Row label="Backup file">
                <label class={cn(buttonVariants({ variant: "outline" }), "max-w-[60%] cursor-pointer")}>
                  <FileArchive size={16} strokeWidth={1.75} aria-hidden="true" /><span class="truncate">{importFile?.name ?? "Choose File…"}</span>
                  <input bind:this={fileInput} type="file" accept=".tar.gz,.tgz,application/gzip" class="sr-only" onchange={(ev) => (importFile = (ev.currentTarget as HTMLInputElement).files?.[0] ?? null)} />
                </label>
              </Row>
              <Row label="Replace a store that already has sources" sub="The current store is moved aside, not deleted.">
                <Switch bind:checked={importForce} label="Replace a store that already has sources" hideLabel />
              </Row>
              <Row label="Keep this machine's settings">
                <Switch bind:checked={importKeepConfig} label="Keep this machine's settings" hideLabel />
              </Row>
              <div class="flex justify-end border-t border-border px-4 py-3">
                <button type="button" class={button({ intent: "danger" })} disabled={backupBusy || !importFile} onclick={() => (confirmImport = true)}>Import…</button>
              </div>
            </Group>
            {#if backupNote}<Alert tone="ok" class="mt-4">{backupNote}</Alert>{/if}
            {#if backupError}<Alert tone="bad" class="mt-4">{backupError}</Alert>{/if}
          {:else if loadError}
            <Alert tone="bad" title="Settings could not be read.">
              <p class="font-mono text-[12px] break-words">{loadError}</p>
              <p class="mt-1">Fix or remove the file, then reload this page. Nothing was changed.</p>
            </Alert>
          {:else if !form || !desc}
            <p class="text-[13px] text-muted-foreground" role="status">Loading settings…</p>
          {:else if section === "embeddings"}
            <Group hint="Changing the embedding model means every source must be prepared again; until then search skips vector mode for them.">
              <Row label="Provider" sub="Embedding provider">
                <Select.Root type="single" value={form.embeddingProvider} onValueChange={(v) => { if (form && v && v !== form.embeddingProvider) { form.embeddingProvider = v as Provider; onProvider(v as Provider); } }} items={providers}>
                  <Select.Trigger class="w-[200px]" aria-label="Embedding provider"><span class="min-w-0 flex-1 truncate text-left">{providers.find((o) => o.value === form?.embeddingProvider)?.label}</span></Select.Trigger>
                  <Select.Content>
                    {#each providers as o (o.value)}<Select.Item value={o.value} label={o.label} />{/each}
                  </Select.Content>
                </Select.Root>
              </Row>
              {@render field(form, "embeddingModel", "Model", {})}
              {@render field(form, "embeddingDims", "Dimensions", { number: true, min: "1", step: "1", width: "w-28" })}
              {@render field(form, "embeddingQueryPrefix", "Query prefix", { sub: "Added before every query", placeholder: "None", mono: false })}
              {#if form.embeddingProvider === "ollama"}
                {@render field(form, "embeddingUrl", "Ollama URL", { sub: desc.inFile.includes("embeddingUrl") ? "From config.json" : "Default, or DOCIFY_EMBED_URL when set" })}
              {/if}
              {#if form.embeddingProvider === "openai"}
                {@render field(form, "embeddingTimeoutSeconds", "Request timeout", { number: true, min: "1", unit: "seconds", width: "w-[160px]" })}
              {/if}
              {#snippet footer()}
                {#if presetNote}<p class={cn(footnote, "mt-1.5 px-1")}>{presetNote}</p>{/if}
                {#if identityChanged}{@render warnLine("The model changes when you save. Prepare every source again afterwards.")}{/if}
              {/snippet}
            </Group>
            {#if form.embeddingProvider === "openai"}
              <Group title="Server environment" hint={`Only variable names are stored, never values. The server reads them when it starts.${remoteEmbeddings ? " Every search sends the query to this server." : ""}`}>
                {@render field(form, "embeddingBaseUrlEnv", "Base URL variable", { sub: "Name only. The value stays in the environment.", env: true })}
                {@render field(form, "embeddingApiKeyEnv", "API key variable", { env: true })}
              </Group>
            {/if}
            {#if remoteEmbeddings && form.embeddingProvider !== "openai"}{@render warnLine("Every search sends the query to this server.")}{/if}
          {:else if section === "search"}
            <Group title="Lexical search">
              <Row label="Lexical provider" sub="Changes text ranking, not the embedding provider. Compare the options below.">
                <Select.Root type="single" value={form.lexicalProvider} onValueChange={(v) => { const selected = lexicalProviders.find((o) => o.value === v); if (form && selected) form.lexicalProvider = selected.value; }} items={[...lexicalProviders]}>
                  <Select.Trigger class="w-[200px]" aria-label="Lexical provider"><span class="min-w-0 flex-1 truncate text-left">{lexicalProviders.find((o) => o.value === form?.lexicalProvider)?.label}</span></Select.Trigger>
                  <Select.Content>
                    {#each lexicalProviders as o (o.value)}<Select.Item value={o.value} label={o.label} />{/each}
                  </Select.Content>
                </Select.Root>
              </Row>
              {#if form.lexicalProvider !== "builtin"}
                {@render field(form, "qmdCandidateLimit", "qmd candidate limit", { sub: "Maximum passages qmd can contribute before ranking and budget limits", number: true, min: "1", max: "30", step: "1", width: "w-28" })}
              {/if}
            </Group>
            <Group title="Evidence thresholds">
              {@render field(form, "strongVectorSim", "Strong match similarity", { sub: "0 to 1, measured for bge models", number: true, min: "0", max: "1", step: "0.01", width: "w-28" })}
              {@render field(form, "weakVectorSim", "Weak match similarity", { sub: "0 to 1, at most the strong value", number: true, min: "0", max: "1", step: "0.01", width: "w-28" })}
            </Group>
            <Group title="Fusion">
              {@render field(form, "lexicalWeight", "Lexical weight", { sub: "Weight of word matches in combined search", number: true, min: "0", step: "0.1", width: "w-28" })}
            </Group>
            <Group title="Compare lexical providers" hint="Both qmd options need the optional qmd package and prepared qmd indexes. Run Prepare for the sources you want to use. Switching between qmd options reuses existing qmd indexes.">
              <dl class="divide-y divide-border">
                {#each lexicalProviders as option (option.value)}
                  <div class="grid gap-1 px-4 py-3 text-[13px] sm:grid-cols-[9rem_1fr] sm:gap-4">
                    <dt class="font-medium">{option.label}</dt>
                    <dd class="text-muted-foreground">{option.detail}</dd>
                  </div>
                {/each}
                <div class="grid gap-1 px-4 py-3 text-[13px] sm:grid-cols-[9rem_1fr] sm:gap-4">
                  <dt class="font-medium">Embeddings</dt>
                  <dd class="text-muted-foreground">Combined search with qmd reuses Docify’s embedding provider and stored vectors. Choose Ollama in Embeddings to reuse a server on your host. Lexical and Graph search do not embed the query.</dd>
                </div>
                <div class="grid gap-1 px-4 py-3 text-[13px] sm:grid-cols-[9rem_1fr] sm:gap-4">
                  <dt class="font-medium">Host reranker</dt>
                  <dd class="text-muted-foreground">
                    <strong class="font-medium text-foreground">{desc.environment.some((e) => e.name === "DOCIFY_QMD_RERANK_URL" && e.set) ? "Configured" : "Not configured"}.</strong>
                    Set <code>DOCIFY_QMD_RERANK_URL</code> in the container environment or pass <code>--qmd-rerank-url</code> when starting Docify. Combined search sends selected excerpts to your TEI reranker and keeps its original ranking if the service fails. No qmd models are loaded.
                  </dd>
                </div>
              </dl>
            </Group>
          {:else if section === "crawling"}
            <Group title="Default crawler" hint="Used for URL sources without their own crawler selection.">
              <Row label="Crawler">
                <Select.Root type="single" value={form.crawlProvider} onValueChange={(v) => { if (form && v) form.crawlProvider = v as EditableConfig["crawlProvider"]; }} items={crawlProviders}>
                  <Select.Trigger class="w-[200px]" aria-label="Default crawl provider"><span class="min-w-0 flex-1 truncate text-left">{crawlProviders.find((o) => o.value === form?.crawlProvider)?.label}</span></Select.Trigger>
                  <Select.Content>
                    {#each crawlProviders as o (o.value)}<Select.Item value={o.value} label={o.label} />{/each}
                  </Select.Content>
                </Select.Root>
              </Row>
            </Group>
            <Group title="Crawl limits" hint="Defaults for URL sources. Individual sources can override these limits.">
              {@render field(form, "maxPages", "Max pages", { number: true, min: "1", max: "100000", step: "1", width: "w-28" })}
              {@render field(form, "maxDepth", "Max depth", { sub: "0 fetches only the start page", number: true, min: "0", max: "1000", step: "1", width: "w-28" })}
              {@render field(form, "maxTotalMb", "Max total size", { sub: "Total downloaded content per URL source; 0 means no limit", number: true, min: "0", step: "1", unit: "MB", width: "w-[140px]" })}
            </Group>
            <Group title="Crawl4AI" hint="Docify still decides which pages to crawl, but the server's browser loads each page with its scripts and subrequests. Pages that end up outside the source are dropped after rendering, not prevented. If the server fails, preparing fails and the previous version keeps serving.">
              {@render field(form, "crawl4aiUrl", "Server URL", { sub: "The server's base URL, without credentials" })}
              {@render field(form, "crawl4aiApiKeyEnv", "Token variable", { sub: "Name only. The value stays in the environment.", env: true })}
              {@render field(form, "crawl4aiTimeoutSeconds", "Page timeout", { number: true, min: "1", unit: "s", width: "w-[140px]" })}
            </Group>
            <Group title="Browserless">
              {@render field(form, "browserlessUrl", "Server URL", { sub: "Base URL without credentials or query parameters", placeholder: "https://…" })}
              {@render field(form, "browserlessApiKeyEnv", "Token variable", { sub: "Name only. The value stays in the environment.", env: true })}
              {@render field(form, "browserlessTimeoutSeconds", "Page timeout", { number: true, min: "1", unit: "s", width: "w-[140px]" })}
            </Group>
            <Group title="Git repositories" hint="Applies to every repository source on its next pull. A command over the limit fails the pull and the previous version keeps serving.">
              {@render field(form, "gitTimeoutSeconds", "Command timeout", { sub: "Each git clone, pull or fetch; a large repository needs more", number: true, min: "1", max: "3600", unit: "s", width: "w-[140px]" })}
            </Group>
          {:else if section === "local"}
            <Group title="Collection limits" hint="Defaults for every local folder. A folder can override either limit on its page; a blank override uses the value here.">
              {@render field(form, "localMaxDocuments", "Max documents", { sub: "Files collected per folder; 0 means no limit", number: true, min: "0", step: "1", width: "w-[160px]" })}
              {@render field(form, "localMaxTotalMb", "Max total size", { sub: "Total size of collected files per folder; 0 means no limit", number: true, min: "0", step: "1", unit: "MB", width: "w-[160px]" })}
            </Group>
          {:else if section === "graph"}
            <Group>
              <Row label="Build a graph when preparing">
                <Switch bind:checked={form.graphEnabled} label="Build a graph when preparing" hideLabel />
              </Row>
              {#if form.graphEnabled}
                {@render graphField(form.graph, "backend", "Backend", {})}
                {@render graphField(form.graph, "model", "Model", {})}
                {@render graphField(form.graph, "baseUrlSuffix", "Base URL suffix", { sub: "Appended to the base URL", width: "w-28" })}
              {/if}
            </Group>
            {#if form.graphEnabled}
              <Group title="Server environment" hint="Only variable names are stored, never values.">
                {@render graphField(form.graph, "baseUrlEnv", "Base URL variable", { env: true })}
                {@render graphField(form.graph, "apiKeyEnv", "API key variable", { env: true })}
              </Group>
              <Group title="Graphify runtime" hint="Changes apply on the next forced preparation. Use force prepare to rebuild existing graphs with these settings.">
                <Row label="Mode">
                  <Segmented
                    label="Graphify mode"
                    options={[
                      { value: "standard", label: "Standard" },
                      { value: "deep", label: "Deep" },
                    ]}
                    bind:value={form.graph.mode}
                  />
                </Row>
                {@render graphField(form.graph, "tokenBudget", "Token budget", { sub: "Default: 60000", number: true, min: "1", step: "1", width: "w-28" })}
                {@render graphField(form.graph, "apiTimeoutSeconds", "API timeout", { sub: "Default: 600 seconds", number: true, min: "1", step: "1", width: "w-28" })}
                {@render graphField(form.graph, "maxWorkers", "Max workers", { sub: "Leave blank for automatic selection", number: true, min: "1", step: "1", placeholder: "Automatic", width: "w-28" })}
              </Group>
              <Group title="Model requests" hint="Leave a field blank to use Graphify's default for the backend and model.">
                {@render graphField(form.graph, "maxOutputTokens", "Max output tokens", { sub: "Upper limit for one reply. Raise it if replies are cut off", number: true, min: "1", step: "1", placeholder: "Default", width: "w-28" })}
                {@render graphField(form.graph, "temperature", "Temperature", { sub: "From 0 to 2. Lower is more repeatable", number: true, min: "0", max: "2", step: "0.1", placeholder: "Default", width: "w-28" })}
                <Row label="Disable thinking" sub="Steadier runs on reasoning models, at the cost of extraction quality">
                  <Switch bind:checked={form.graph.disableThinking} label="Disable thinking" hideLabel />
                </Row>
              </Group>
              <Group title="Retries" hint="More retries finish more documents and can cost more.">
                {@render graphField(form.graph, "maxRetries", "Request retries", { sub: "After a rate limit or network error. Default: 6", number: true, min: "0", max: "100", step: "1", width: "w-28" })}
                {@render graphField(form.graph, "maxRetryDepth", "Split depth", { sub: "How many times a cut-off chunk is halved and retried. Default: 3", number: true, min: "0", max: "10", step: "1", width: "w-28" })}
                <Row label="Accept partial graph" sub="When some documents get no nodes, save the smaller graph anyway">
                  <Switch bind:checked={form.graph.allowPartial} label="Accept partial graph" hideLabel />
                </Row>
              </Group>
              <Group title="Limits">
                {@render graphField(form.graph, "maxConcurrency", "Max concurrency", { number: true, min: "1", step: "1", width: "w-28" })}
                {@render graphField(form.graph, "timeoutSeconds", "Idle timeout", { sub: "Stops Graphify after this long without output. Default: 900 seconds", number: true, min: "1", unit: "s", width: "w-[140px]" })}
                {@render graphField(form.graph, "maxGraphMb", "Max graph size", { sub: "Largest graph file Graphify accepts. Default: 512 MB", number: true, min: "1", step: "1", unit: "MB", placeholder: "Default", width: "w-[140px]" })}
              </Group>
              <Group title="Local backends" hint="Used only by the ollama and claude-cli backends.">
                <Row label="Parallel requests" sub="Graphify sends one request at a time to these backends. On lets Max concurrency apply">
                  <Switch bind:checked={form.graph.parallelLocal} label="Parallel requests" hideLabel />
                </Row>
                {@render graphField(form.graph, "ollamaNumCtx", "Ollama context window", { sub: "Leave blank to size it from each chunk", number: true, min: "1024", step: "1", placeholder: "Automatic", width: "w-28" })}
                {@render graphField(form.graph, "ollamaKeepAlive", "Ollama keep alive", { sub: "How long the model stays loaded, such as 30m or -1. Default: 30m", placeholder: "30m", width: "w-28" })}
              </Group>
              <Group title="Diagnostics" hint="Output goes to Logs.">
                <Row label="Stage timing" sub="Prints how long each extraction stage took"><Switch bind:checked={form.graph.timing} label="Stage timing" hideLabel /></Row>
                <Row label="Debug output" sub="Adds tracebacks when Graphify skips a file"><Switch bind:checked={form.graph.debug} label="Debug output" hideLabel /></Row>
                <Row label="Skip graph backups" sub="Graphify keeps a dated copy of the old graph before each overwrite. On saves disk space"><Switch bind:checked={form.graph.noBackup} label="Skip graph backups" hideLabel /></Row>
              </Group>
            {/if}
          {:else if section === "storage"}
            <Group title="Generations">
              {@render field(form, "keepGenerations", "Keep generations", { sub: "Active one plus older ones, so recent citations stay readable", number: true, min: "1", step: "1", width: "w-28" })}
            </Group>
            {#if hasAgentLog}
              {@const draft = form as unknown as { logAgentRequests: boolean }}
              <Group title="Agent requests" hint="Each MCP call is written to Logs after its response is sent, with the response text capped at 64 KiB and kept for the newest 500 calls. A failed write never fails the call.">
                <Row label="Log agent requests" sub="docs_search, docs_read and docs_sources calls, with client, status, tokens and the response text">
                  <Switch bind:checked={draft.logAgentRequests} label="Log agent requests" hideLabel />
                </Row>
              </Group>
            {/if}
            <Group title="Paths" hint="Read-only here. Change them in config.json or the environment.">
              {#each pathRows as p (p.label)}
                <Row label={p.label} sub={p.note || undefined}><code class="max-w-[70%] truncate font-mono text-[12px] text-muted-foreground" title={p.value}>{p.value}</code></Row>
              {/each}
            </Group>
          {:else if section === "environment"}
            <Group title="Variables" hint="Secret values are never shown.">
              {#each desc.environment as e (e.name)}
                <Row>
                  {#snippet leading()}
                    <div class="min-w-0 flex-1">
                      <div class="truncate font-mono text-[13px]">{e.name}</div>
                      <p class="text-[12px] leading-4 text-muted-foreground">{e.purpose}</p>
                    </div>
                  {/snippet}
                  {#if e.value}<span class="max-w-[30%] truncate font-mono text-[12px] text-muted-foreground" title={e.value}>{e.value}</span>{/if}
                  <!-- Most variables here are optional, so an unset one is neutral, not a warning. -->
                  <Badge tone={e.set ? "ok" : "neutral"} label={e.set ? "Set" : "Not set"} />
                </Row>
              {/each}
            </Group>
          {/if}
        </div>
      </div>
      {#if showSave && desc}
        <footer class="flex h-14 shrink-0 items-center gap-3 border-t border-border px-6 max-sm:px-4" role="status">
          {#if saveError}
            <span class="flex items-center gap-1.5 text-[13px] text-bad"><CircleDot size={16} strokeWidth={1.75} aria-hidden="true" />Not saved</span>
          {:else if errorElsewhere}
            <button type="button" class={buttonVariants({ variant: "link" })} onclick={() => errorElsewhere && go(errorElsewhere)}>Check {titleOf(errorElsewhere)}</button>
          {:else if dirty}
            <span class="flex items-center gap-1.5 text-[13px] text-muted-foreground"><CircleDot size={16} strokeWidth={1.75} class="text-warn" aria-hidden="true" />Unsaved changes</span>
          {:else}
            <span class="flex items-center gap-1.5 text-[13px] text-muted-foreground"><CircleCheck size={16} strokeWidth={1.75} class="text-ok" aria-hidden="true" />Saved</span>
          {/if}
          <span class="min-w-0 truncate font-mono text-[12px] text-muted-foreground max-sm:hidden">to {desc.paths.configFile}</span>
          <span class="flex-1"></span>
          <button type="button" class={buttonVariants({ variant: "outline" })} disabled={!dirty || saving} onclick={revert}>Revert</button>
          <button type="button" class={buttonVariants({ variant: "default" })} disabled={!dirty || saving || Object.keys(clientErrors).length > 0} onclick={save}>{saving ? "Saving…" : "Save"}</button>
        </footer>
      {/if}
    </section>
  </div>
</div>

<ConfirmDialog bind:open={confirmImport} title="Replace Store?" message={importMessage} confirmLabel="Replace" onconfirm={importBackup} />
