<script lang="ts">
  import { X } from "@lucide/svelte";
  import RepositoryConnectionPicker from "../components/RepositoryConnectionPicker.svelte";
  import Switch from "../components/Switch.svelte";
  import GroupChips from "../components/GroupChips.svelte";
  import { Alert } from "../components/ui/alert/index.ts";
  import * as Sheet from "../components/ui/sheet/index.ts";
  import * as Select from "../components/ui/select/index.ts";
  import { Segmented } from "../components/ui/tabs/index.ts";
  import { allGroups, groupMembers, GROUP_RULE } from "../lib/groups.ts";
  import { api, ApiError, errorText, type ConfigDescription } from "../lib/api.ts";
  import { nav } from "../lib/nav.svelte.ts";
  import { sources } from "../lib/sources.svelte.ts";
  import { tick } from "svelte";
  import { buttonVariants, cn, footnote, input, isPatternField, patternError, patternLines, textArea } from "../lib/ui.ts";
  import { addLimitsBody, limitDraftErrors, limitFieldOf, limitText, type LimitDraft, type LimitKey } from "../lib/local-limits.ts";

  type Kind = "url" | "git" | "local";
  const CRAWLER_LABELS: Record<string, string> = { builtin: "Built-in", crawl4ai: "Crawl4AI", browserless: "Browserless" };
  const FIELDS = ["locator", "library", "version", "crawlProvider", "ignore", "graphIgnore", "title", "groups"] as const;
  type FieldName = (typeof FIELDS)[number];

  let kind = $state<Kind>("url");
  let locator = $state("");
  let connection = $state('');
  const github = $derived(kind === 'git' && /^https:\/\/github\.com\//i.test(locator.trim()));
  $effect(() => { if (!github || !nav.addingSource) connection = ''; });
  let library = $state("");
  let version = $state("");
  let libraryEdited = $state(false);
  let versionEdited = $state(false);
  let crawlProvider = $state("");
  let ignoreText = $state("");
  let graphIgnoreText = $state("");
  let includeCode = $state(false);
  let limitsDraft = $state<LimitDraft>({ maxDocuments: "", maxTotalMb: "" });
  let limitServerError = $state<{ key: LimitKey; message: string } | null>(null);
  let globalLimits = $state<{ maxDocuments: number; maxTotalMb: number } | null>(null);
  const limitErrors = $derived(kind === "local" ? limitDraftErrors(limitsDraft) : {});
  const limitError = (key: LimitKey) => limitErrors[key] ?? (limitServerError?.key === key ? limitServerError.message : null);
  const inheritText = (key: LimitKey) => (globalLimits ? `Global default: ${limitText(key, globalLimits[key])}` : "Blank uses the global setting");
  let titleText = $state("");
  let groupsDraft = $state<string[]>([]);
  let prepareAfter = $state(true);
  let buildGraph = $state(true);
  let submitting = $state(false);
  let error = $state("");
  let fieldError = $state<{ field: FieldName; message: string } | null>(null);
  let globalCrawler = $state<string | null>(null);

  // Each time the sheet opens: clear old errors and learn the global crawler for the Default option.
  $effect(() => {
    if (!nav.addingSource) return;
    error = "";
    fieldError = null;
    limitServerError = null;
    api<ConfigDescription>("/api/config")
      .then((c) => {
        globalCrawler = c.values.crawlProvider;
        const v = c.values as { localMaxDocuments?: unknown; localMaxTotalMb?: unknown };
        globalLimits = typeof v.localMaxDocuments === "number" && typeof v.localMaxTotalMb === "number" ? { maxDocuments: v.localMaxDocuments, maxTotalMb: v.localMaxTotalMb } : null;
      })
      // Only labels the Default option and the inherit hints; without it they name no value.
      .catch(() => ((globalCrawler = null), (globalLimits = null)));
  });

  const VERSION_SEGMENT = /^v?(\d+(?:\.\d+){0,3}(?:[-+][A-Za-z0-9.]+)?)$/;
  const SKIP_HOST_LABELS = new Set(["www", "docs", "doc", "developer", "developers", "api", "dev", "learn", "help"]);

  function slug(text: string): string {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[^a-z0-9]+|[-.]+$/g, "")
      .slice(0, 61);
  }

  // A client-side guess from the URL host and path, or the folder name. The user's own text always wins.
  function suggest(kind: Kind, text: string): { library: string; version: string } {
    const value = text.trim();
    if (!value) return { library: "", version: "" };
    if (kind !== "local") {
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        return { library: "", version: "" };
      }
      if (kind === "git") return { library: slug((url.pathname.split("/").filter(Boolean).at(-1) ?? "").replace(/\.git$/, "")), version: "" };
      const labels = url.hostname.split(".").filter(Boolean);
      const name = labels.slice(0, -1).find((l) => !SKIP_HOST_LABELS.has(l)) ?? labels[0] ?? "";
      const versionSegment = url.pathname.split("/").map((p) => VERSION_SEGMENT.exec(p)?.[1]).find(Boolean) ?? "";
      return { library: slug(name), version: versionSegment };
    }
    const parts = value.replace(/[/\\]+$/, "").split(/[/\\]/).filter(Boolean);
    const last = parts.at(-1) ?? "";
    const lastVersion = VERSION_SEGMENT.exec(last)?.[1];
    if (lastVersion && parts.length > 1) return { library: slug(parts.at(-2)!), version: lastVersion };
    return { library: slug(last === "~" ? "" : last), version: "" };
  }

  const suggestion = $derived(suggest(kind, locator));
  const libraryValue = $derived(libraryEdited ? library : suggestion.library);
  const versionValue = $derived(versionEdited ? version : suggestion.version);
  const suggestedNote = $derived.by(() => {
    const parts = [!libraryEdited && suggestion.library && "Library", !versionEdited && suggestion.version && "version"].filter(Boolean);
    if (!parts.length) return "";
    const what = parts.length === 2 ? "Library and version were" : parts[0] === "Library" ? "Library was" : "Version was";
    return `${what} suggested from the ${kind !== "local" ? "URL" : "folder name"}`;
  });
  const sourceId = $derived(libraryValue.trim() ? `${libraryValue.trim().toLowerCase()}@${versionValue.trim() || "unknown"}` : "");
  const canSubmit = $derived(!submitting && !!locator.trim() && !!libraryValue.trim() && !Object.keys(limitErrors).length);
  const crawlerOptions = $derived([
    { value: "", label: "" },
    { value: "builtin", label: "Built-in" },
    { value: "crawl4ai", label: "Crawl4AI" },
    { value: "browserless", label: "Browserless" },
  ]);
  const defaultCrawlerLabel = $derived(globalCrawler ? `Default (${CRAWLER_LABELS[globalCrawler] ?? globalCrawler})` : "Default");

  const errorFor = (field: FieldName) => (fieldError?.field === field ? fieldError.message : null);

  function reset() {
    locator = library = version = crawlProvider = ignoreText = graphIgnoreText = titleText = "";
    groupsDraft = [];
    limitsDraft = { maxDocuments: "", maxTotalMb: "" };
    libraryEdited = versionEdited = includeCode = false;
    prepareAfter = buildGraph = true;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    error = "";
    fieldError = null;
    limitServerError = null;
    submitting = true;
    // What happens after adding is fixed at submit time; edits made while the request runs must not change it.
    const graph = buildGraph;
    const shouldPrepare = prepareAfter;
    const ignore = patternLines(ignoreText);
    const graphIgnore = patternLines(graphIgnoreText);
    const title = titleText.trim();
    const groups = [...groupsDraft];
    const localLimits = kind === "local" ? addLimitsBody(limitsDraft) : undefined;
    const body = {
      library: libraryValue.trim(),
      version: versionValue.trim(),
      locator: locator.trim(),
      kind,
      ...(github && connection ? { repositoryConnection: connection } : {}),
      ...(kind === "url" && crawlProvider ? { crawlProvider } : {}),
      ...(ignore.length ? { ignore } : {}),
      ...(graphIgnore.length ? { graphIgnore } : {}),
      ...(kind === "local" && includeCode ? { includeCode: true } : {}),
      ...(localLimits ? { localLimits } : {}),
      ...(title ? { title } : {}),
      ...(groups.length ? { groups } : {}),
    };
    let id: string;
    try {
      const created = await api<{ id?: string }>("/api/sources", { method: "POST", body });
      id = created?.id ?? `${body.library.toLowerCase()}@${body.version || "unknown"}`;
    } catch (err) {
      const field = err instanceof ApiError ? err.field : null;
      const limitKey = limitFieldOf(field);
      if (limitKey) limitServerError = { key: limitKey, message: err instanceof ApiError ? err.message : errorText(err) };
      else if (field && (FIELDS as readonly string[]).includes(field)) fieldError = { field: field as FieldName, message: err instanceof ApiError ? err.message : errorText(err) };
      else error = errorText(err);
      submitting = false;
      // The pattern fields sit low in the sheet; bring the one with the error into view.
      if (isPatternField(field)) {
        await tick();
        document.getElementById(field === "ignore" ? "add-ignore" : "add-graph-ignore")?.focus();
      }
      if (limitKey) {
        await tick();
        document.getElementById(limitKey === "maxDocuments" ? "add-local-max-documents" : "add-local-max-total-mb")?.focus();
      }
      return;
    }
    reset();
    let prepareError = "";
    if (shouldPrepare) {
      try {
        await api(`/api/sources/${encodeURIComponent(id)}/prepare`, { method: "POST", body: { graph } });
      } catch (err) {
        prepareError = errorText(err);
      }
    }
    submitting = false;
    await sources.refresh();
    nav.openSource(id);
    // The source exists either way; keep the sheet open only to say that preparing did not start.
    if (prepareError) error = `Added ${id}, but preparing did not start: ${prepareError}. Prepare it from its page.`;
    else nav.addingSource = false;
  }
</script>

{#snippet limitField(key: LimitKey, id: string, label: string, unit: string)}
  {@const err = limitError(key)}
  <div class="flex flex-col gap-1.5">
    <label for={id} class="text-[13px]">{label}{unit ? ` (${unit})` : ""}</label>
    <input
      {id}
      class={input({ mono: true, invalid: !!err })}
      type="text"
      inputmode="numeric"
      autocomplete="off"
      placeholder="Global default"
      aria-invalid={!!err}
      aria-describedby="{id}-note"
      bind:value={limitsDraft[key]}
      oninput={() => limitServerError?.key === key && (limitServerError = null)}
    />
    <span id="{id}-note" class={cn("text-[12px] leading-4", err ? "font-medium text-bad" : "text-muted-foreground")} role={err ? "alert" : undefined}>{err ?? inheritText(key)}</span>
  </div>
{/snippet}

<Sheet.Root bind:open={nav.addingSource}>
  <Sheet.Content aria-describedby="add-source-desc" onOpenAutoFocus={(e) => (e.preventDefault(), document.getElementById("add-locator")?.focus())}>
    <header class="flex items-start gap-3 border-b border-border px-6 py-4">
      <div class="flex-1">
        <Sheet.Title class="text-[17px] font-semibold">New Source</Sheet.Title>
        <Sheet.Description id="add-source-desc" class="text-[13px] text-muted-foreground">Docify keeps a copy of the documentation and indexes it for agents.</Sheet.Description>
      </div>
      <Sheet.Close class={buttonVariants({ variant: "icon", size: "icon" })} aria-label="Close"><X size={16} strokeWidth={1.75} /></Sheet.Close>
    </header>
    <form id="add-source-form" class="min-h-0 flex-1 overflow-y-auto px-6 py-5" onsubmit={submit} novalidate>
      <Segmented
        label="Source kind"
        class="w-full"
        bind:value={kind}
        options={[
          { value: "url", label: "Website" },
          { value: "git", label: "Repository" },
          { value: "local", label: "Local Folder" },
        ]}
        onchange={() => fieldError?.field === "locator" && (fieldError = null)}
      />

      {#if error}<Alert tone="bad" class="mt-4"><span class="whitespace-pre-wrap">{error}</span></Alert>{/if}

      <div class="mt-5 flex flex-col gap-1.5">
        <label for="add-locator" class="text-[13px] font-medium">{kind === "url" ? "Start URL" : kind === "git" ? "Repository" : "Folder"}</label>
        <input
          id="add-locator"
          class={input({ mono: true, invalid: !!errorFor("locator") })}
          type={kind !== "local" ? "url" : "text"}
          autocomplete="off"
          spellcheck="false"
          placeholder={kind === "url" ? "https://kotlinlang.org/docs/" : kind === "git" ? "https://github.com/owner/repo" : "~/Development/project/docs"}
          aria-invalid={!!errorFor("locator")}
          aria-describedby="add-locator-hint"
          bind:value={locator}
        />
        <p id="add-locator-hint" class={cn("text-[12px] leading-4", errorFor("locator") ? "font-medium text-bad" : "text-muted-foreground")}>
          {errorFor("locator") ?? (kind === "url" ? "Follows links under this path on the same site." : kind === "git" ? "Public repositories need no connection. Private ones use a GitHub App installation from Settings." : "Must be inside your home directory. Symlinks are followed only inside the folder.")}
        </p>
      </div>
      {#if github}<div class="mt-3"><RepositoryConnectionPicker bind:value={connection} disabled={submitting} /></div>{/if}

      <div class="mt-4 grid grid-cols-2 gap-3">
        <div class="flex flex-col gap-1.5">
          <label for="add-library" class="text-[13px] font-medium">Library</label>
          <input
            id="add-library"
            class={input({ mono: true, invalid: !!errorFor("library") })}
            autocomplete="off"
            spellcheck="false"
            placeholder="kotlin-docs"
            aria-invalid={!!errorFor("library")}
            value={libraryValue}
            oninput={(e) => {
              library = e.currentTarget.value;
              libraryEdited = true;
            }}
          />
          {#if errorFor("library")}<p class="text-[12px] leading-4 font-medium text-bad">{errorFor("library")}</p>{/if}
        </div>
        <div class="flex flex-col gap-1.5">
          <label for="add-version" class="text-[13px] font-medium">Version</label>
          <input
            id="add-version"
            class={input({ mono: true, invalid: !!errorFor("version") })}
            autocomplete="off"
            spellcheck="false"
            placeholder="2.3"
            aria-invalid={!!errorFor("version")}
            value={versionValue}
            oninput={(e) => {
              version = e.currentTarget.value;
              versionEdited = true;
            }}
          />
          {#if errorFor("version")}<p class="text-[12px] leading-4 font-medium text-bad">{errorFor("version")}</p>{/if}
        </div>
      </div>
      <p class={cn(footnote, "mt-1.5")}>{suggestedNote ? `${suggestedNote}. ` : ""}Version is optional. Agents can filter by it.</p>
      <div class="mt-4 flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-[13px]">
        <span class="text-muted-foreground">Source ID</span>
        {#if sourceId}<span class="font-mono">{sourceId}</span>{:else}<span class="text-muted-foreground">Needs a library name</span>{/if}
      </div>

      <div class="mt-4 flex flex-col gap-1.5">
        <label for="add-title" class="text-[13px] font-medium">Name</label>
        <input id="add-title" class={input({ invalid: !!errorFor("title") })} maxlength="120" autocomplete="off" placeholder="Optional" aria-invalid={!!errorFor("title")} bind:value={titleText} disabled={submitting} />
        <p class={cn("text-[12px] leading-4", errorFor("title") ? "font-medium text-bad" : "text-muted-foreground")} role={errorFor("title") ? "alert" : undefined}>{errorFor("title") ?? "Optional. A label; the ID stays the same."}</p>
      </div>
      <div class="mt-4 flex flex-col gap-1.5">
        <label for="add-groups" class="text-[13px] font-medium">Groups</label>
        <GroupChips id="add-groups" bind:groups={groupsDraft} all={allGroups(sources.list ?? [])} invalid={!!errorFor("groups")} describedBy="add-groups-hint" disabled={submitting} counts={(name) => groupMembers(sources.list ?? [], name).length} />
        <p id="add-groups-hint" class={cn("text-[12px] leading-4", errorFor("groups") ? "font-medium text-bad" : "text-muted-foreground")} role={errorFor("groups") ? "alert" : undefined}>{errorFor("groups") ?? `Optional; agents can search a whole group. ${GROUP_RULE}`}</p>
      </div>

      {#if kind === "url"}
        <div class="mt-4 flex items-center justify-between gap-4">
          <div>
            <p class="text-[13px] font-medium">Fetch pages with</p>
            <p class={footnote}>Crawl4AI or Browserless render JavaScript</p>
            {#if errorFor("crawlProvider")}<p class="mt-1 text-[12px] leading-4 font-medium text-bad">{errorFor("crawlProvider")}</p>{/if}
          </div>
          <Select.Root type="single" value={crawlProvider} onValueChange={(v) => (crawlProvider = v)} items={crawlerOptions.map((o) => ({ value: o.value, label: o.value ? o.label : defaultCrawlerLabel }))}>
            <Select.Trigger class="w-[188px]" aria-label="Fetch pages with"><span class="min-w-0 flex-1 truncate text-left">{crawlProvider ? CRAWLER_LABELS[crawlProvider] : defaultCrawlerLabel}</span></Select.Trigger>
            <Select.Content align="end">
              {#each crawlerOptions as o (o.value)}<Select.Item value={o.value} label={o.value ? o.label : defaultCrawlerLabel} />{/each}
            </Select.Content>
          </Select.Root>
        </div>
      {/if}

      <div class="mt-4 grid grid-cols-2 gap-3">
        <div class="flex flex-col gap-1.5">
          <label for="add-ignore" class="text-[13px] font-medium">Do not collect</label>
          <textarea id="add-ignore" class={textArea({ invalid: !!errorFor("ignore") })} rows="3" spellcheck="false" autocomplete="off" placeholder="^changelog/" aria-invalid={!!errorFor("ignore")} aria-describedby="add-ignore-hint" bind:value={ignoreText} oninput={() => fieldError?.field === "ignore" && (fieldError = null)} disabled={submitting}></textarea>
          {#if errorFor("ignore")}<span class="text-[12px] leading-4 font-medium break-words text-bad" role="alert">{patternError(errorFor("ignore") ?? "")}</span>{/if}
        </div>
        <div class="flex flex-col gap-1.5">
          <label for="add-graph-ignore" class="text-[13px] font-medium">Leave out of the graph</label>
          <textarea id="add-graph-ignore" class={textArea({ invalid: !!errorFor("graphIgnore") })} rows="3" spellcheck="false" autocomplete="off" placeholder="^api/" aria-invalid={!!errorFor("graphIgnore")} aria-describedby="add-ignore-hint" bind:value={graphIgnoreText} oninput={() => fieldError?.field === "graphIgnore" && (fieldError = null)} disabled={submitting}></textarea>
          {#if errorFor("graphIgnore")}<span class="text-[12px] leading-4 font-medium break-words text-bad" role="alert">{patternError(errorFor("graphIgnore") ?? "")}</span>{/if}
        </div>
      </div>
      <p id="add-ignore-hint" class={cn(footnote, "mt-1.5")}>Optional. Regular expressions matched against the document path, such as ^changelog/.</p>

      {#if kind === "local"}
        <fieldset class="mt-4" disabled={submitting}>
          <legend class="text-[13px] font-medium">Collection limits</legend>
          <div class="mt-1.5 grid grid-cols-2 gap-3">
            {@render limitField("maxDocuments", "add-local-max-documents", "Max documents", "")}
            {@render limitField("maxTotalMb", "add-local-max-total-mb", "Max total size", "MB")}
          </div>
          <p class={cn(footnote, "mt-1.5")}>Optional. Blank uses the global setting from Settings, 0 means no limit. A folder over a limit fails to prepare instead of being cut short.</p>
        </fieldset>
      {/if}

      <div class="mt-5 rounded-xl border border-border bg-card">
        {#if kind === "local"}
          <div class="flex items-center justify-between gap-4 px-4 py-3">
            <span><span class="block text-[14px]">Include code and config files</span><span class={footnote}>Source code, YAML, Dockerfiles and similar, as for repositories. Lock files are skipped.</span></span>
            <Switch bind:checked={includeCode} label="Include code and config files" hideLabel disabled={submitting} />
          </div>
        {/if}
        <div class={cn("flex items-center justify-between gap-4 px-4 py-3", kind === "local" && "border-t border-border")}>
          <span><span class="block text-[14px]">Prepare after adding</span><span class={footnote}>Download, index and embed right away</span></span>
          <Switch bind:checked={prepareAfter} label="Prepare after adding" hideLabel disabled={submitting} />
        </div>
        <div class="flex items-center justify-between gap-4 border-t border-border px-4 py-3">
          <span><span class={cn("block text-[14px]", !prepareAfter && "text-muted-foreground")}>Build semantic graph</span><span class={footnote}>Uses the LLM from Settings. Takes several minutes.</span></span>
          <Switch bind:checked={buildGraph} label="Build semantic graph" hideLabel disabled={submitting || !prepareAfter} />
        </div>
      </div>
    </form>
    <footer class="flex justify-end gap-2 border-t border-border px-6 py-3">
      <Sheet.Close class={buttonVariants({ variant: "outline" })}>Cancel</Sheet.Close>
      <button type="submit" form="add-source-form" class={buttonVariants({ variant: "default" })} disabled={!canSubmit}>{submitting ? "Adding…" : "Add Source"}</button>
    </footer>
  </Sheet.Content>
</Sheet.Root>
