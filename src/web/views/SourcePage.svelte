<script lang="ts">
  import { tick, untrack } from "svelte";
  import { ChevronRight, Circle, Ellipsis, CircleCheck, CircleDot, Clock, Download, ExternalLink, FileStack, FileText, Folder, FolderX, Network, Pause, Play, RefreshCw, RotateCcw, Search, Sparkles, Trash2, X } from "@lucide/svelte";
  import ConfirmDialog from "../components/ConfirmDialog.svelte";
  import Group from "../components/Group.svelte";
  import Row from "../components/Row.svelte";
  import Inspector from "../components/Inspector.svelte";
  import SectionTitle from "../components/SectionTitle.svelte";
  import ViewToolbar from "../components/ViewToolbar.svelte";
  import GroupChips from "../components/GroupChips.svelte";
  import RepositoryConnectionPicker from "../components/RepositoryConnectionPicker.svelte";
  import { Alert } from "../components/ui/alert/index.ts";
  import { Badge } from "../components/ui/badge/index.ts";
  import { Progress } from "../components/ui/progress/index.ts";
  import { Switch } from "../components/ui/switch/index.ts";
  import * as Select from "../components/ui/select/index.ts";
  import { Segmented } from "../components/ui/tabs/index.ts";
  import { api, ApiError, downloadArtifact, downloadSource, errorText, type SourceInfo } from "../lib/api.ts";
  import { documentList, foldersOf, type DocumentInfo, type DocumentsResponse } from "../lib/document-tree.ts";
  import { ago, fraction, graphCoverage } from "../lib/format.ts";
  import { allGroups, GROUP_RULE, groupMembers } from "../lib/groups.ts";
  import { nav } from "../lib/nav.svelte.ts";
  import { queue } from "../lib/queue.svelte.ts";
  import { cancelMessage, cancelNeedsConfirm, canPause, isPaused, pagesText, savedCrawlLine } from "../lib/saved-crawl.ts";
  import { session } from "../lib/session.svelte.ts";
  import { sources } from "../lib/sources.svelte.ts";
  import { dequeueSource } from "../lib/source-actions.ts";
  import { progressLine, rowStatus, STATUS_LABEL, STATUS_TONE } from "../lib/source-row.ts";
  import { draftOf, limitDraftErrors, limitFieldOf, limitPatchBody, limitText, LIMIT_KEYS, type LimitDraft, type LimitKey } from "../lib/local-limits.ts";
  import { button, buttonVariants, capsuleButton, capsuleOutline, cn, footnote, input, isPatternField, menuItem, menuSurface, nf, patternError, patternLines, popup, textArea, type ChipTone, type PatternField } from "../lib/ui.ts";

  type Crawl4aiSettings = NonNullable<SourceInfo["crawl4ai"]>;
  type Tab = "overview" | "documents" | "options";

  const PHASES = ["collect", "normalize", "embed", "graph", "validate", "activate"] as const;
  const PHASE_LABELS: Record<string, string> = { collect: "Collect", normalize: "Normalize", embed: "Embed", graph: "Graph", validate: "Validate", qmd: "qmd", activate: "Activate" };
  const CRAWLER_LABELS: Record<string, string> = { builtin: "Built-in", crawl4ai: "Crawl4AI", browserless: "Browserless" };
  const MISSING_PREVIEW = 6;

  const s = $derived(sources.byId(nav.sourceId));

  // The tab is kept for this browser tab, so a reload or a visit to another view comes back to it.
  const TAB_KEY = "docify-source-tab";
  function loadTab(): Tab {
    try {
      const t = sessionStorage.getItem(TAB_KEY);
      return t === "documents" || t === "options" ? t : "overview";
    } catch {
      return "overview";
    }
  }
  let tab = $state<Tab>(loadTab());
  $effect(() => {
    try {
      sessionStorage.setItem(TAB_KEY, tab);
    } catch {
      // remembered for this page only
    }
  });
  let actionBusy = $state(false);
  let connectionDraft = $state("");
  let editingConnection = $state(false);
  // Summaries outlive a source switch, so they are tracked per source, not per page.
  let summarizingIds = $state<string[]>([]);
  const summarizing = $derived(!!nav.sourceId && summarizingIds.includes(nav.sourceId));
  const busy = $derived(actionBusy || summarizing);
  let error = $state("");
  let menuOpen = $state(false);
  let confirmRemove = $state(false);
  let confirmCancel = $state(false);
  let confirmStartOver = $state(false);
  let confirmDiscard = $state(false);
  let showAllMissing = $state(false);
  let editingCrawl4ai = $state(false);
  let stream = $state("");
  let waitUntil = $state("");
  let waitFor = $state("");
  let delay = $state("");
  let scanFullPage = $state("");
  let captureScreenshot = $state("");
  let capturePdf = $state("");
  let editingLimits = $state(false);
  let maxPages = $state("");
  let maxDepth = $state("");
  let editingLocalLimits = $state(false);
  let localDraft = $state<LimitDraft>({ maxDocuments: "", maxTotalMb: "" });
  let localServerError = $state<{ key: LimitKey; message: string } | null>(null);
  let editingIgnore = $state(false);
  let ignoreText = $state("");
  let graphIgnoreText = $state("");
  let includeCode = $state(false);
  let ignoreError = $state<{ field: PatternField; message: string } | null>(null);
  let cronDraft = $state<string | null>(null);
  let cronError = $state("");
  let editingLabels = $state(false);
  let titleText = $state("");
  let groupsDraft = $state<string[]>([]);
  let labelError = $state<{ field: "title" | "groups"; message: string } | null>(null);

  // Page state belongs to one source; start fresh when another one is shown.
  $effect.pre(() => {
    void nav.sourceId;
    untrack(() => {
      error = "";
      menuOpen = false;
      confirmRemove = false;
      confirmCancel = false;
      confirmStartOver = false;
      confirmDiscard = false;
      showAllMissing = false;
      cronDraft = null;
      cronError = "";
      editingCrawl4ai = false;
      editingLimits = false;
      editingLocalLimits = false;
      localServerError = null;
      editingIgnore = false;
      ignoreError = null;
      editingLabels = false;
      editingConnection = false;
      labelError = null;
    });
  });

  // The list updates under an open sheet; once Cancel no longer discards saved pages, the question is stale.
  $effect(() => {
    if (confirmCancel && !(s && cancelNeedsConfirm(s))) confirmCancel = false;
  });

  const path = $derived(s ? `/api/sources/${encodeURIComponent(s.id)}` : "");
  const g = $derived(s?.activeGeneration ?? null);
  const preparing = $derived(s?.state === "preparing");
  const waiting = $derived(!!s && !preparing && !!queue.entry(s.id));
  const progressText = $derived(preparing && s ? progressLine(s) : "");
  const progress = $derived(fraction(s?.latest?.progress));
  const phases = $derived(s?.latest?.phase === "qmd" ? [...PHASES.slice(0, -1), "qmd", "activate"] : [...PHASES]);
  const phaseIndex = $derived(phases.indexOf(s?.latest?.phase ?? ""));
  const failure = $derived(s?.latest?.status === "failed" ? (s.latest.error ?? "failed") : null);
  const crawl4ai = $derived<Crawl4aiSettings>(s?.crawl4ai ?? {});
  const crawlLimits = $derived(s?.crawl ?? {});
  const localErrors = $derived(editingLocalLimits ? limitDraftErrors(localDraft) : {});
  const localError = (key: LimitKey) => localErrors[key] ?? (localServerError?.key === key ? localServerError.message : null);
  const crawl4aiChanged = $derived(Object.keys(crawl4ai).length);
  const stat = (key: string): number | null => (typeof g?.stats[key] === "number" ? (g.stats[key] as number) : null);
  const graphMissing = $derived(Array.isArray(g?.stats.graphMissing) ? (g.stats.graphMissing as string[]) : []);
  const graphIgnored = $derived(typeof g?.stats.graphIgnored === "number" ? g.stats.graphIgnored : 0);
  const hasGraph = $derived(g?.graphStatus === "ok" || g?.graphStatus === "partial");
  const artifacts = $derived(Array.isArray(g?.stats.artifacts) ? (g.stats.artifacts as string[]) : []);
  // With a per-source crawler the global one is not known here, so the option then reads just "Global default".
  const globalCrawlerLabel = $derived(
    s && !s.crawlProvider && s.effectiveCrawlProvider ? `Global default (${CRAWLER_LABELS[s.effectiveCrawlProvider] ?? s.effectiveCrawlProvider})` : "Global default",
  );
  const primaryLabel = $derived(s?.kind === "git" ? "Pull" : s?.state === "ready" ? "Update" : s?.state === "failed" ? "Retry" : s?.state === "stale" ? "Prepare Again" : "Prepare");
  const noGraphLabel = $derived(s?.state === "ready" ? "Update Without Graph" : "Prepare Without Graph");
  const saved = $derived(s?.savedCrawl ?? null);
  const savedPages = $derived(saved?.status === "ok" ? pagesText(saved.pages) : null);
  const line = $derived(preparing ? null : savedCrawlLine(saved));
  // A paused crawl replaces the failure notice; pages kept by a failed one are named inside it; anything else stands alone.
  const pausedLine = $derived(s && isPaused(s) ? line : null);
  const failureLine = $derived(!pausedLine && failure && saved?.status === "ok" ? line : null);
  const ownLine = $derived(!pausedLine && !failureLine ? line : null);
  const status = $derived(s ? rowStatus(s, waiting) : null);

  // Generations for the inspector; GET /api/sources/{id}/generations is an admin route, so members see none.
  type Generation = { id: number; status: string; startedAt: string; finishedAt: string | null; downloadedAt: string | null; error: string | null; phase: string | null; progress: string | null; stats: Record<string, unknown> | null; statsError: "unreadable" | null };
  let generations = $state<Generation[] | null>(null);
  let generationsError = $state("");
  const genKey = $derived(s ? `${s.id}:${s.activeGeneration?.id ?? ""}:${s.latest?.id ?? ""}:${s.latest?.status ?? ""}` : "");
  $effect(() => {
    const key = genKey;
    const id = untrack(() => s?.id);
    if (!key || !id || !session.admin) {
      generations = null;
      return;
    }
    const controller = new AbortController();
    generationsError = "";
    api<{ generations: Generation[] }>(`/api/sources/${encodeURIComponent(id)}/generations`, { signal: controller.signal })
      .then((r) => !controller.signal.aborted && (generations = r.generations))
      .catch((err) => !controller.signal.aborted && ((generations = null), (generationsError = errorText(err))));
    return () => controller.abort();
  });
  const GEN_TONE: Record<string, ChipTone> = { active: "ok", staging: "active", failed: "bad", superseded: "neutral" };
  const capitalize = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

  // Documents: loaded when the tab opens, and again only when the active generation changes.
  let docs = $state<DocumentInfo[] | null>(null);
  let docsError = $state("");
  let docFilter = $state("");
  const docGeneration = $derived(g?.id ?? null);
  const docSource = $derived(s?.id ?? null);
  $effect(() => {
    const id = docSource;
    void docGeneration;
    if (!id || tab !== "documents") return;
    const controller = new AbortController();
    docs = null;
    docsError = "";
    api<DocumentsResponse>(`/api/sources/${encodeURIComponent(id)}/documents`, { signal: controller.signal })
      .then((r) => !controller.signal.aborted && (docs = documentList(r)))
      .catch((err) => !controller.signal.aborted && (docsError = errorText(err)));
    return () => controller.abort();
  });
  const folders = $derived(docs ? foldersOf(docs, docFilter) : []);
  const shownDocs = $derived(folders.reduce((n, f) => n + f.files.length, 0));

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    actionBusy = true;
    error = "";
    let ok = false;
    try {
      await action();
      ok = true;
    } catch (err) {
      error = errorText(err);
    } finally {
      actionBusy = false;
    }
    await sources.refresh();
    return ok;
  }

  function prepare(graph: boolean, graphOnly = false, force = false) {
    menuOpen = false;
    const body = graphOnly ? { graphOnly, ...(force ? { force } : {}) } : { graph };
    run(() => api(`${path}/prepare`, { method: "POST", body }));
  }

  function continueCrawl(graph: boolean) {
    menuOpen = false;
    run(() => api(`${path}/prepare`, { method: "POST", body: { resume: true, graph } }));
  }

  function startOver() {
    menuOpen = false;
    run(() => api(`${path}/prepare`, { method: "POST", body: { restart: true } }));
  }

  function pause() {
    menuOpen = false;
    run(() => api(`${path}/pause`, { method: "POST", body: {} }));
  }

  function discard() {
    menuOpen = false;
    run(() => api(`${path}/crawl`, { method: "DELETE", body: {} }));
  }

  function openConfirm(action: "startOver" | "discard") {
    menuOpen = false;
    if (action === "startOver") confirmStartOver = true;
    else confirmDiscard = true;
  }

  async function generateSummary() {
    const sourceId = s!.id;
    const summaryPath = `${path}/summary`;
    const force = !!s!.summary;
    summarizingIds = [...summarizingIds, sourceId];
    error = "";
    try {
      await api(summaryPath, { method: "POST", body: { force } });
    } catch (err) {
      // A cancel the user asked for is not an error, and neither is one for a page they left.
      const cancelled = err instanceof ApiError && err.code === "cancelled";
      if (!cancelled && nav.sourceId === sourceId) error = errorText(err);
    } finally {
      summarizingIds = summarizingIds.filter((id) => id !== sourceId);
      await sources.refresh();
    }
  }

  function cancel() {
    run(() => api(`${path}/cancel`, { method: "POST", body: {} }));
  }

  // Only the prepare the user was asked about may be cancelled; the route also aborts a summary of the same source.
  function confirmedCancel() {
    if (s && cancelNeedsConfirm(s)) cancel();
  }

  async function remove() {
    if (await run(() => api(path, { method: "DELETE", body: {} }))) nav.go("search");
  }

  function setCrawler(value: string) {
    run(() => api(path, { method: "PATCH", body: { crawlProvider: value || null } }));
  }

  function editLimits() {
    maxPages = crawlLimits.maxPages === undefined ? "" : String(crawlLimits.maxPages);
    maxDepth = crawlLimits.maxDepth === undefined ? "" : String(crawlLimits.maxDepth);
    editingLimits = true;
  }

  function saveLimits(event: SubmitEvent) {
    event.preventDefault();
    run(async () => {
      await api(path, { method: "PATCH", body: { crawl: { maxPages: maxPages === "" ? null : Number(maxPages), maxDepth: maxDepth === "" ? null : Number(maxDepth) } } });
      editingLimits = false;
    });
  }

  // A malformed saved override cannot be edited key by key; resetting both keys is the repair.
  async function resetLocalLimits() {
    actionBusy = true;
    error = "";
    try {
      await api(path, { method: "PATCH", body: { localLimits: null } });
    } catch (err) {
      error = errorText(err);
    } finally {
      actionBusy = false;
    }
  }

  function editLocalLimits() {
    localDraft = draftOf(s?.localLimits);
    localServerError = null;
    editingLocalLimits = true;
  }

  async function saveLocalLimits(event: SubmitEvent) {
    event.preventDefault();
    if (Object.keys(localErrors).length) return;
    const body = limitPatchBody(s?.localLimits, localDraft);
    if (!body) {
      editingLocalLimits = false;
      return;
    }
    actionBusy = true;
    error = "";
    localServerError = null;
    let invalid: LimitKey | null = null;
    try {
      await api(path, { method: "PATCH", body: { localLimits: body } });
      editingLocalLimits = false;
    } catch (err) {
      // A rejected value is shown at its field, and the form stays open with the text as typed.
      invalid = err instanceof ApiError ? limitFieldOf(err.field) : null;
      if (invalid) localServerError = { key: invalid, message: err instanceof ApiError ? err.message : errorText(err) };
      else error = errorText(err);
    } finally {
      actionBusy = false;
    }
    if (invalid) {
      await tick();
      document.getElementById(invalid === "maxDocuments" ? "source-local-max-documents" : "source-local-max-total-mb")?.focus();
    }
    await sources.refresh();
  }

  async function saveSchedule(event: SubmitEvent) {
    event.preventDefault();
    const id = nav.sourceId;
    actionBusy = true;
    cronError = "";
    try {
      await api(path, { method: "PATCH", body: { refreshCron: cronDraft?.trim() || null } });
      await sources.refresh();
      if (nav.sourceId === id) cronDraft = null;
    } catch (err) {
      if (nav.sourceId === id) cronError = errorText(err);
    } finally {
      actionBusy = false;
    }
  }

  function editIgnore() {
    ignoreText = (s?.ignore ?? []).join("\n");
    graphIgnoreText = (s?.graphIgnore ?? []).join("\n");
    includeCode = s?.includeCode ?? false;
    ignoreError = null;
    editingIgnore = true;
  }

  async function saveIgnore(event: SubmitEvent) {
    event.preventDefault();
    actionBusy = true;
    error = "";
    ignoreError = null;
    let invalid: PatternField | null = null;
    try {
      await api(path, { method: "PATCH", body: { ignore: patternLines(ignoreText), graphIgnore: patternLines(graphIgnoreText), ...(s?.kind === "local" ? { includeCode } : {}) } });
      editingIgnore = false;
    } catch (err) {
      // A bad pattern is shown at its field, and the form stays open with the text as typed.
      if (err instanceof ApiError && isPatternField(err.field)) {
        invalid = err.field;
        ignoreError = { field: invalid, message: patternError(err.message) };
      } else error = errorText(err);
    } finally {
      actionBusy = false;
    }
    if (invalid) {
      await tick();
      document.getElementById(invalid === "ignore" ? "source-ignore" : "source-graph-ignore")?.focus();
    }
    await sources.refresh();
  }

  function editLabels() {
    titleText = s?.title ?? "";
    groupsDraft = [...(s?.groups ?? [])];
    labelError = null;
    editingLabels = true;
  }

  async function saveLabels(event: SubmitEvent) {
    event.preventDefault();
    actionBusy = true;
    error = "";
    labelError = null;
    let invalid: "title" | "groups" | null = null;
    try {
      await api(path, { method: "PATCH", body: { title: titleText.trim() || null, groups: groupsDraft } });
      editingLabels = false;
    } catch (err) {
      // A bad value is shown at its field, and the form stays open with the text as typed.
      if (err instanceof ApiError && (err.field === "title" || err.field === "groups")) {
        invalid = err.field;
        labelError = { field: invalid, message: err.message.replace(/^(?:title|groups): /, "") };
      } else error = errorText(err);
    } finally {
      actionBusy = false;
    }
    if (invalid) {
      await tick();
      document.getElementById(invalid === "title" ? "source-title" : "source-groups")?.focus();
    }
    await sources.refresh();
  }

  function editCrawl4ai() {
    stream = crawl4ai.stream === undefined ? "" : String(crawl4ai.stream);
    waitUntil = crawl4ai.waitUntil ?? "";
    waitFor = crawl4ai.waitFor ?? "";
    delay = crawl4ai.delayBeforeReturnHtml === undefined ? "" : String(crawl4ai.delayBeforeReturnHtml);
    scanFullPage = crawl4ai.scanFullPage === undefined ? "" : String(crawl4ai.scanFullPage);
    captureScreenshot = crawl4ai.captureScreenshot === undefined ? "" : String(crawl4ai.captureScreenshot);
    capturePdf = crawl4ai.capturePdf === undefined ? "" : String(crawl4ai.capturePdf);
    editingCrawl4ai = true;
  }

  function saveCrawl4ai(event: SubmitEvent) {
    event.preventDefault();
    const options: Crawl4aiSettings = { ...crawl4ai };
    if (stream === "") delete options.stream;
    else options.stream = stream === "true";
    if (waitUntil.trim()) options.waitUntil = waitUntil.trim() as Crawl4aiSettings["waitUntil"];
    else delete options.waitUntil;
    if (waitFor.trim()) options.waitFor = waitFor.trim();
    else delete options.waitFor;
    if (delay === "") delete options.delayBeforeReturnHtml;
    else options.delayBeforeReturnHtml = Number(delay);
    if (scanFullPage === "") delete options.scanFullPage;
    else options.scanFullPage = scanFullPage === "true";
    if (captureScreenshot === "") delete options.captureScreenshot;
    else options.captureScreenshot = captureScreenshot === "true";
    if (capturePdf === "") delete options.capturePdf;
    else options.capturePdf = capturePdf === "true";
    run(async () => {
      await api(path, { method: "PATCH", body: { crawl4ai: options } });
      editingCrawl4ai = false;
    });
  }

  async function saveArtifact(kind: "screenshot" | "pdf") {
    error = "";
    try {
      await downloadArtifact(`${path}/artifacts/${kind}`, kind === "screenshot" ? "screenshot.png" : "page.pdf");
    } catch (err) {
      error = errorText(err);
    }
  }

  let exporting = $state(false);
  async function saveSource() {
    if (!s) return;
    menuOpen = false;
    error = "";
    exporting = true;
    try {
      await downloadSource(s.id);
    } catch (err) {
      error = errorText(err);
    } finally {
      exporting = false;
    }
  }

  function leaveQueue() {
    const id = s?.id;
    if (id) run(async () => {
      await dequeueSource(id);
      await queue.refresh();
    });
  }

  let menuRoot: HTMLElement | undefined = $state();
  function closeMenuOutside(event: MouseEvent) {
    if (menuOpen && menuRoot && !menuRoot.contains(event.target as Node)) menuOpen = false;
  }
</script>

{#snippet localLimitField(key: LimitKey, id: string, label: string, unit: string)}
  {@const err = localError(key)}
  {@const effective = s?.effectiveLocalLimits?.[key]}
  {@const own = s?.localLimits?.[key]}
  <Row {label} for={id}>
    <div class="flex w-[220px] shrink-0 flex-col items-end">
      <div class="flex w-full items-center justify-end gap-2">
        <input
          {id}
          class={input({ mono: true, invalid: !!err })}
          type="text"
          inputmode="numeric"
          autocomplete="off"
          placeholder="Global default"
          aria-invalid={!!err}
          aria-describedby="{id}-note"
          bind:value={localDraft[key]}
          oninput={() => localServerError?.key === key && (localServerError = null)}
          disabled={busy || preparing}
        />
        {#if unit}<span class="text-[13px] text-muted-foreground">{unit}</span>{/if}
      </div>
      <span id="{id}-note" class={cn("mt-1 text-right text-[12px] leading-4", err ? "font-medium text-bad" : "text-muted-foreground")} role={err ? "alert" : undefined}
        >{err ?? (typeof own !== "number" && typeof effective === "number" ? `Global default: ${limitText(key, effective)}` : "Blank uses the global setting")}</span
      >
    </div>
  </Row>
{/snippet}

<svelte:window onclick={closeMenuOutside} onkeydown={(e) => e.key === "Escape" && (menuOpen = false)} />

{#snippet patterns(label: string, list: string[])}
  <Row {label} class="items-start">
    {#if list.length}
      <ul class="flex max-w-[60%] min-w-0 flex-col items-end gap-0.5 pt-px">
        {#each list as pattern (pattern)}<li class="max-w-full truncate font-mono text-[12px] leading-[18px] text-muted-foreground" title={pattern}>{pattern}</li>{/each}
      </ul>
    {:else}
      <span class="text-[14px] text-muted-foreground">None</span>
    {/if}
  </Row>
{/snippet}

{#snippet onOff(id: string, label: string, value: string, set: (v: string) => void)}
  <Row {label} for={id} class="pl-9">
    <select {id} class={popup()} {value} onchange={(e) => set(e.currentTarget.value)} disabled={busy || preparing}>
      <option value="">Default</option><option value="true">On</option><option value="false">Off</option>
    </select>
  </Row>
{/snippet}

{#snippet stateBadge()}
  {#if status}<Badge tone={STATUS_TONE[status]} label={STATUS_LABEL[status]} />{/if}
{/snippet}

{#if !s}
  <ViewToolbar title="Source" />
  <div class="grid min-h-0 flex-1 place-items-center p-8 text-center">
    <div class="max-w-sm">
      {#if sources.error}<Alert tone="bad" class="mb-4 text-left">{sources.error}</Alert>{/if}
      <p class="font-medium">{sources.list === null ? "Loading sources…" : nav.sourceId && sources.list.length ? "Source not found" : "No source selected"}</p>
      <p class="mt-1 text-[13px] text-muted-foreground">
        {#if sources.list === null}
          The list is on its way.
        {:else if nav.sourceId && sources.list.length}
          {nav.sourceId} is no longer in the store. Pick another one in the sidebar{session.admin ? ", or add a new one" : ""}.
        {:else if sources.list.length}
          Pick a source in the sidebar to see its index{session.admin ? ", crawler settings and actions" : ""}.
        {:else}
          {session.admin ? "No sources yet. Add a website or a local folder, and Docify keeps a copy of its documentation for agents." : "No sources yet. An administrator adds them."}
        {/if}
      </p>
      <div class="mt-3 flex justify-center gap-2">
        <button type="button" class={buttonVariants({ variant: "outline" })} onclick={() => nav.go("search")}>Back to Search</button>
        {#if session.admin}<button type="button" class={buttonVariants({ variant: "default" })} onclick={() => (nav.addingSource = true)}>Add Source</button>{/if}
      </div>
    </div>
  </div>
{:else}
  <ViewToolbar inspector="source">
    {#snippet heading()}
      <h1 class="flex min-w-0 shrink items-center gap-2 text-[15px] font-semibold"><span class="truncate" title={s.title ? `${s.title} (${s.id})` : s.id}>{s.title ?? (s.id.endsWith("@unknown") ? s.library : s.id)}</span>{@render stateBadge()}</h1>
    {/snippet}
    {#snippet center()}
      <Segmented
        role="tablist"
        label="Source sections"
        class="max-sm:hidden"
        options={[
          { value: "overview" as Tab, label: "Overview" },
          { value: "documents" as Tab, label: "Documents" },
          { value: "options" as Tab, label: "Options" },
        ]}
        bind:value={tab}
      />
    {/snippet}
    {#snippet trailing()}
      <!-- Members read a source; preparing, crawler settings and removal are for administrators. -->
      <span class={cn("relative flex items-center gap-2", !session.admin && "hidden")} bind:this={menuRoot}>
        {#if waiting}
          <button type="button" class={capsuleOutline} disabled={busy} onclick={leaveQueue}><X size={16} strokeWidth={1.75} />Remove from Queue</button>
        {:else if preparing}
          <!-- Pause keeps the pages fetched so far; Cancel discards them (HIG Progress indicators). -->
          {#if canPause(s)}
            <button type="button" class={capsuleOutline} disabled={busy} onclick={pause}><Pause size={14} />Pause</button>
          {/if}
          <button type="button" class={capsuleOutline} disabled={busy} onclick={() => (cancelNeedsConfirm(s) ? (confirmCancel = true) : cancel())}><X size={14} />Cancel</button>
        {:else}
          <span class="inline-flex gap-2">
            {#if saved?.status === "ok"}
              <button type="button" class={capsuleButton()} disabled={busy} onclick={() => continueCrawl(true)}><Play size={16} strokeWidth={1.75} />Continue</button>
            {:else if saved?.status === "unreadable"}
              <button type="button" class={capsuleButton()} disabled={busy} onclick={() => openConfirm("startOver")}><RotateCcw size={16} strokeWidth={1.75} />Start Over</button>
            {:else}
              <button type="button" class={capsuleButton()} disabled={busy} onclick={() => prepare(true)}><RefreshCw size={16} strokeWidth={1.75} />{primaryLabel}</button>
            {/if}
            <button
              type="button"
              class={buttonVariants({ variant: "outline", size: "icon" })}
              aria-label="More preparation options"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              disabled={busy}
              onclick={() => (menuOpen = !menuOpen)}><Ellipsis size={16} strokeWidth={1.75} /></button
            >
          </span>
          {#if menuOpen}
            <div role="menu" class={cn(menuSurface, "absolute top-[calc(100%+6px)] right-0 w-[252px]")}>
              {#if saved?.status === "ok"}
                <button type="button" role="menuitem" class={cn(menuItem, "hover:bg-muted")} onclick={() => continueCrawl(false)}>Continue Without Graph</button>
              {:else if !saved}
                <button type="button" role="menuitem" class={cn(menuItem, "hover:bg-muted")} onclick={() => prepare(false)}>{noGraphLabel}</button>
              {/if}
              {#if s.graphRetry}
                <button
                  type="button"
                  role="menuitem"
                  title="Builds the graph from the {s.graphRetry.documents.toLocaleString()} documents the failed attempt already collected and indexed"
                  class={cn(menuItem, "hover:bg-muted")}
                  onclick={() => prepare(true, true)}>Retry Graph Only</button
                >
                <button
                  type="button"
                  role="menuitem"
                  title="Reuses the collected documents and embeddings, but calls the model again without Graphify's extraction cache. May incur additional costs. Keeps the incomplete-graph protection."
                  class={cn(menuItem, "py-1 hover:bg-muted")}
                  onclick={() => prepare(true, true, true)}>Retry Graph Only without Cache</button
                >
              {/if}
              {#if g}
                <div role="separator" class="-mx-1 my-1 h-px bg-border"></div>
                <button type="button" role="menuitem" class={cn(menuItem, "hover:bg-muted")} disabled={exporting} onclick={saveSource}>{exporting ? "Preparing…" : "Download Source"}</button>
              {/if}
              {#if saved}
                <!-- Destructive items come last and ask first (HIG Menus, Pull-down buttons). -->
                <div role="separator" class="-mx-1 my-1 h-px bg-border"></div>
                {#if saved.status === "ok"}
                  <button type="button" role="menuitem" class={cn(menuItem, "text-bad hover:bg-bad/10")} onclick={() => openConfirm("startOver")}>Start Over</button>
                {/if}
                <button type="button" role="menuitem" class={cn(menuItem, "text-bad hover:bg-bad/10")} onclick={() => openConfirm("discard")}>Discard Saved Pages</button>
              {/if}
            </div>
          {/if}
        {/if}
      </span>
    {/snippet}
  </ViewToolbar>

  <div class="flex min-h-0 flex-1">
    <section class="min-w-0 flex-1 overflow-y-auto">
      <div class="mx-auto max-w-[760px] px-8 pt-6 pb-12 max-sm:px-4">
        <!-- Narrow windows: the tabs move out of the toolbar. -->
        <Segmented
          role="tablist"
          label="Source sections"
          class="mb-4 w-full sm:hidden"
          options={[
            { value: "overview" as Tab, label: "Overview" },
            { value: "documents" as Tab, label: "Documents" },
            { value: "options" as Tab, label: "Options" },
          ]}
          bind:value={tab}
        />
        <p class="mb-5 truncate text-[13px] text-muted-foreground">
          {#if s.kind !== "local"}<a class="text-primary underline-offset-2 hover:underline" href={s.locator} target="_blank" rel="noopener noreferrer" title={s.locator}>{s.locator}</a>{:else}<span class="font-mono text-[12px]" title={s.locator}>{s.locator}</span>{/if}
          · {g ? `generation #${g.id}, downloaded ${ago(g.downloadedAt)}` : "no usable generation"}
        </p>

        {#if error}
          <Alert tone="bad" class="mb-4">
            <span class="whitespace-pre-wrap">{error}</span>
            {#snippet action()}<button type="button" class="shrink-0 rounded text-muted-foreground hover:text-foreground" aria-label="Dismiss" onclick={() => (error = "")}><X size={16} strokeWidth={1.75} /></button>{/snippet}
          </Alert>
        {/if}

        {#if tab === "overview"}
          {#if waiting}
            <Alert tone="info" title="Waiting in the queue">
              {@const q = queue.entry(s.id)}
              Group update of {q?.group}: starts {queue.describe(s.id) === "next in queue" ? "when the running preparation finishes" : `as ${queue.describe(s.id)}`}. Sources run one after another.{#if g} Generation {g.id} keeps serving searches.{/if}
              {#snippet icon()}<Clock size={16} strokeWidth={1.75} class="mt-px shrink-0 text-busy" aria-hidden="true" />{/snippet}
            </Alert>
          {:else if preparing}
            <section class="rounded-xl border border-border bg-card p-4" aria-label="Preparation progress">
              <div class="mb-3 flex flex-wrap items-center gap-2">
                <Badge tone="active" label="Preparing" />
                <span class="text-[13px] text-muted-foreground">{g ? `Generation ${g.id} keeps serving searches until the new one activates.` : "Nothing serves searches until this generation activates."}</span>
              </div>
              <ol class="flex flex-wrap gap-x-4 gap-y-2">
                {#each phases as phase, i (phase)}
                  {@const step = phaseIndex < 0 ? (i === 0 ? "current" : "pending") : i < phaseIndex ? "done" : i === phaseIndex ? "current" : "pending"}
                  <li class="flex items-center gap-1.5 text-[13px]" aria-current={step === "current" ? "step" : undefined}>
                    {#if step === "done"}
                      <CircleCheck size={16} strokeWidth={1.75} class="text-ok" aria-hidden="true" /><span class="text-muted-foreground">{PHASE_LABELS[phase]}</span><span class="sr-only">, done</span>
                    {:else if step === "current"}
                      <CircleDot size={16} strokeWidth={1.75} class="text-busy" aria-hidden="true" /><span class="font-semibold">{PHASE_LABELS[phase]}</span><span class="sr-only">, in progress</span>
                    {:else}
                      <Circle size={16} strokeWidth={1.75} class="text-muted-foreground" aria-hidden="true" /><span class="text-muted-foreground">{PHASE_LABELS[phase]}</span><span class="sr-only">, pending</span>
                    {/if}
                  </li>
                {/each}
              </ol>
              <Progress class="mt-3" value={progress} label="Preparation progress" text={progressText || "starting"} />
              <p class="mt-1.5 font-mono text-[12px] text-muted-foreground">{progressText || "starting"}</p>
            </section>
          {:else if pausedLine}
            <Alert tone="info" title={pausedLine.text}>
              <span title={pausedLine.title ?? undefined}>Continue fetches the remaining pages. Start Over discards the saved pages.</span>
              {#snippet icon()}<Pause size={16} strokeWidth={1.75} class="mt-px shrink-0 text-busy" aria-hidden="true" />{/snippet}
            </Alert>
          {:else if failure}
            <Alert tone={s.state === "stale" ? "warn" : "bad"} title={s.state === "stale" ? "The last update stopped. The previous generation still serves searches." : "Preparation failed."}>
              <p class="font-mono text-[12px] break-words whitespace-pre-wrap">{failure}</p>
              {#if failureLine}<p class="mt-1" title={failureLine.title ?? undefined}>{failureLine.text}</p>{/if}
              {#if s.latest?.finishedAt}<p class="mt-2">Failed {ago(s.latest.finishedAt)}{g ? `; serving generation ${g.id}.` : "."}</p>{/if}
            </Alert>
          {/if}
          {#if ownLine}
            <Alert tone={ownLine.tone === "warn" ? "warn" : "info"} class="mt-2"><span title={ownLine.title ?? undefined}>{ownLine.text}</span></Alert>
          {/if}
          {#if !g && !preparing && !failure && !saved && !waiting}
            <Alert tone="neutral">Not prepared yet. {primaryLabel} downloads, indexes and embeds the documentation so agents can search it.</Alert>
          {/if}

          <Group title="Name and groups" hint="The name is a label; agents and citations keep using the id. A group lets agents search all its sources at once by passing its name.">
            {#if session.admin && editingLabels}
              <form class="flex flex-col gap-3 px-4 py-3" onsubmit={saveLabels}>
                <label for="source-title" class="text-[13px] font-medium">Name</label>
                <input id="source-title" class={input({ invalid: labelError?.field === "title" })} maxlength="120" autocomplete="off" placeholder={s.id} aria-invalid={labelError?.field === "title"} aria-describedby="source-title-note" bind:value={titleText} oninput={() => labelError?.field === "title" && (labelError = null)} disabled={busy} />
                {#if labelError?.field === "title"}
                  <span id="source-title-note" class="-mt-2 text-[12px] font-medium break-words text-bad" role="alert">{labelError.message}</span>
                {:else}
                  <span id="source-title-note" class={cn(footnote, "-mt-2")}>Leave blank to show the library and version.</span>
                {/if}
                <label for="source-groups" class="text-[13px] font-medium">Groups</label>
                <GroupChips id="source-groups" bind:groups={groupsDraft} all={allGroups(sources.list ?? [])} invalid={labelError?.field === "groups"} describedBy="source-groups-note" disabled={busy} counts={(name) => groupMembers(sources.list ?? [], name).length} />
                {#if labelError?.field === "groups"}
                  <span id="source-groups-note" class="-mt-2 text-[12px] font-medium break-words text-bad" role="alert">{labelError.message}</span>
                {:else}
                  <span id="source-groups-note" class={cn(footnote, "-mt-2")}>{GROUP_RULE} Agents pass the name in <code class="font-mono">groups</code> to search all its sources at once.</span>
                {/if}
                <div class="flex justify-end gap-2">
                  <button type="button" class={button({ size: "xs" })} disabled={busy} onclick={() => (editingLabels = false)}>Cancel</button>
                  <button type="submit" class={button({ intent: "primary", size: "xs" })} disabled={busy}>Save</button>
                </div>
              </form>
            {:else}
              <Row label="Id"><span class="font-mono text-[13px] break-all">{s.id}</span></Row>
              <Row label="Name"><span class={cn("text-[14px]", !s.title && "text-muted-foreground")}>{s.title ?? "Not set"}</span></Row>
              <Row label="Groups">
                {#if s.groups.length}
                  <span class="inline-flex flex-wrap justify-end gap-1">
                    {#each s.groups as name (name)}
                      <button type="button" class="inline-flex h-6 items-center gap-1 rounded-md border border-border px-2 font-mono text-[12px] hover:bg-muted" title="Search this group" onclick={() => nav.searchScope(`group:${name}`)}
                        >{name}<Search size={12} strokeWidth={1.75} class="text-muted-foreground" aria-hidden="true" /></button
                      >
                    {/each}
                  </span>
                {:else}
                  <span class="text-[14px] text-muted-foreground">None</span>
                {/if}
              </Row>
              {#if session.admin}
                <div class="flex justify-end border-t border-border px-4 py-2.5"><button type="button" class={button({ size: "xs" })} disabled={busy} onclick={editLabels}>Edit</button></div>
              {/if}
            {/if}
          </Group>

          {#if session.admin && s.kind === "git" && /^https:\/\/github\.com\//i.test(s.locator)}
            <Group title="Repository access">
              {#if editingConnection}
                <div class="flex flex-col gap-2 px-4 py-3">
                  <RepositoryConnectionPicker bind:value={connectionDraft} disabled={busy || preparing} />
                  <div class="flex justify-end gap-2">
                    <button type="button" class={button({})} disabled={busy} onclick={() => (editingConnection = false)}>Cancel</button>
                    <button
                      type="button"
                      class={button({ intent: "primary" })}
                      disabled={busy || preparing}
                      onclick={async () => {
                        const id = s?.id;
                        if ((await run(() => api(`${path}/repository-connection`, { method: "PUT", body: { connection: connectionDraft || null } }))) && id === s?.id) editingConnection = false;
                      }}>Save connection</button
                    >
                  </div>
                </div>
              {:else}
                <Row label={s.repositoryConnection ? "GitHub connection assigned" : "No GitHub connection"}>
                  <button type="button" class={button({})} disabled={busy || preparing} onclick={() => ((connectionDraft = s?.repositoryConnection ?? ""), (editingConnection = true))}>Edit connection</button>
                </Row>
              {/if}
            </Group>
          {/if}

          <Group title="Collection summary" hint={session.admin ? "A generated discovery hint, not cited evidence. Generation sends a documentation sample to the configured OpenAI-compatible graph provider." : "A generated discovery hint, not cited evidence."}>
            <div class="flex flex-wrap items-center gap-4 px-4 py-3">
              <div class="min-w-0 flex-1">
                {#if summarizing}
                  <p class="text-[14px]" role="status">Generating summary…</p>
                {:else if s.summary}
                  <p class="text-[14px] break-words whitespace-pre-wrap">{s.summary.text}</p>
                  <p class={cn(footnote, "mt-2")} title={s.summary.generatedAt}>Generated {ago(s.summary.generatedAt)} · {s.summary.model} · generation #{s.summary.generation}</p>
                {:else}
                  <p class="text-[14px] text-muted-foreground">{!session.admin ? "No summary for this generation." : g ? "No summary for this generation. Generate one to help agents discover what this collection covers." : "Prepare this source before generating a summary."}</p>
                {/if}
              </div>
              {#if session.admin}
                {#if summarizing}
                  <button type="button" class={button({})} disabled={actionBusy} onclick={cancel}>Cancel</button>
                {:else}
                  <button type="button" class={button({})} disabled={busy || preparing || !g} onclick={generateSummary}><Sparkles size={16} strokeWidth={1.75} />{s.summary ? "Regenerate Summary" : "Generate Summary"}</button>
                {/if}
              {/if}
            </div>
          </Group>

          {#if graphMissing.length}
            <Group title={`Not in the graph · ${graphMissing.length}`} hint="The next update retries these pages from Graphify's cache.">
              {#each showAllMissing ? graphMissing : graphMissing.slice(0, MISSING_PREVIEW) as file (file)}
                <div class="truncate border-t border-border px-4 py-2 font-mono text-[12px] first:border-t-0" title={file}>{file}</div>
              {/each}
              {#if graphMissing.length > MISSING_PREVIEW}
                <div class="border-t border-border px-4 py-2.5">
                  <button type="button" class={button({ size: "xs" })} onclick={() => (showAllMissing = !showAllMissing)}>{showAllMissing ? "Show Fewer" : `Show All ${graphMissing.length}`}</button>
                </div>
              {/if}
            </Group>
          {/if}

          {#if artifacts.includes("screenshot") || artifacts.includes("pdf")}
            <Group title="Artifacts">
              {#if artifacts.includes("screenshot")}
                <Row label="Screenshot" sub="screenshot.png"><button type="button" class={button({ size: "xs" })} onclick={() => saveArtifact("screenshot")}>Download</button></Row>
              {/if}
              {#if artifacts.includes("pdf")}
                <Row label="PDF" sub="page.pdf"><button type="button" class={button({ size: "xs" })} onclick={() => saveArtifact("pdf")}>Download</button></Row>
              {/if}
            </Group>
          {/if}

          <!-- The inspector holds the index; narrow windows and a hidden inspector show it here. -->
          <div class={cn(nav.inspector.source && "lg:hidden")}>
            {@render indexCard()}
          </div>
        {:else if tab === "documents"}
          {#if !g}
            <div class="grid place-items-center rounded-xl border border-dashed border-border px-6 py-16 text-center">
              <div>
                <FolderX size={16} strokeWidth={1.75} class="mx-auto mb-2 text-muted-foreground" aria-hidden="true" />
                <p class="font-medium">No documents yet</p>
                <p class="mt-1 text-[13px] text-muted-foreground">{preparing ? "The first generation is still being prepared." : `Nothing has been activated yet. ${primaryLabel} collects ${s.locator}.`}</p>
              </div>
            </div>
          {:else}
            <div class="mb-3 flex flex-wrap items-center gap-3">
              <label class="flex h-8 w-[280px] max-w-full items-center gap-2 rounded-md border border-input bg-background px-2.5 focus-within:border-ring">
                <Search size={16} strokeWidth={1.75} class="text-muted-foreground" aria-hidden="true" /><span class="sr-only">Filter documents</span>
                <input class="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground" placeholder="Filter documents" bind:value={docFilter} />
              </label>
              <span class="text-[13px] text-muted-foreground">
                Documents in the active generation{#if docs}&nbsp;· <span class="font-mono">{nf(docs.length)}</span>{#if docFilter.trim()}, {nf(shownDocs)} shown{/if}{/if}
              </span>
            </div>
            {#if docsError}
              <Alert tone="bad">Could not load documents: {docsError}</Alert>
            {:else if docs === null}
              <p class="text-[13px] text-muted-foreground" role="status">Loading documents…</p>
            {:else if !docs.length}
              <p class="text-[13px] text-muted-foreground">No indexed documents.</p>
            {:else if !folders.length}
              <p class="text-[13px] text-muted-foreground">No document matches the filter.</p>
            {:else}
              <div class="rounded-xl border border-border bg-card p-2">
                {#each folders as f (f.name)}
                  <details open class="group/d">
                    <summary class="flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-md px-2 text-[13px] font-medium hover:bg-muted [&::-webkit-details-marker]:hidden">
                      <ChevronRight size={16} strokeWidth={1.75} class="text-muted-foreground transition-transform group-open/d:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
                      <Folder size={16} strokeWidth={1.75} class="text-muted-foreground" aria-hidden="true" />
                      <span class="truncate font-mono text-[12px]">{f.name}</span>
                      <span class="ml-auto font-mono text-[12px] text-muted-foreground">{f.files.length}</span>
                    </summary>
                    <ul class="ml-6">
                      {#each f.files as d (d.path)}
                        <li class="flex min-h-7 items-center gap-1.5 rounded-md px-2 hover:bg-muted" title={d.path}>
                          <FileText size={16} strokeWidth={1.75} class="text-muted-foreground" aria-hidden="true" />
                          <span class="min-w-0 truncate font-mono text-[12px]">{d.name}</span>
                          <span class="ml-auto flex shrink-0 items-center gap-3 pl-2 text-[12px] text-muted-foreground">
                            {#if d.inGraph === false && hasGraph}<span>Not in the graph</span>{/if}
                            {#if d.passages !== null}<span class="font-mono">{nf(d.passages)} {d.passages === 1 ? "passage" : "passages"}</span>{/if}
                          </span>
                        </li>
                      {/each}
                    </ul>
                  </details>
                {/each}
              </div>
            {/if}
          {/if}
        {:else}
          {#if session.admin}
            <Group title="Automatic refresh" hint="Uses the server’s local time. Missed runs are skipped while Docify is stopped.">
              {#if cronDraft === null}
                <Row label="Schedule"><span class={cn("font-mono text-[13px]", !s.refreshCron && "font-sans text-muted-foreground")}>{s.refreshCron ?? "Off"}</span></Row>
                <div class="flex justify-end border-t border-border px-4 py-2.5"><button type="button" class={button({ size: "xs" })} disabled={busy} onclick={() => ((cronDraft = s?.refreshCron ?? ""), (cronError = ""))}>Edit schedule</button></div>
              {:else}
                <form class="flex flex-col gap-1.5 px-4 py-3" onsubmit={saveSchedule}>
                  <label for="source-cron" class="text-[13px] font-medium">Cron expression</label>
                  <input id="source-cron" class={input({ mono: true, invalid: !!cronError })} bind:value={cronDraft} placeholder="0 3 * * *" spellcheck="false" autocomplete="off" aria-describedby="cron-help" aria-invalid={!!cronError} disabled={busy} oninput={() => (cronError = "")} />
                  <span id="cron-help" class={footnote}>Minute, hour, day of month, month, weekday. For example, 0 3 * * * runs daily at 03:00. Leave blank to turn off.</span>
                  {#if cronError}<span class="text-[12px] text-bad" role="alert">{cronError}</span>{/if}
                  <div class="mt-1 flex justify-end gap-2">
                    <button type="button" class={button({ size: "xs" })} disabled={busy} onclick={() => (cronDraft = null)}>Cancel</button>
                    <button type="submit" class={button({ intent: "primary", size: "xs" })} disabled={busy}>Save schedule</button>
                  </div>
                </form>
              {/if}
            </Group>
            <Group title="Ignored paths" hint="Regular expressions matched against the document path, such as ^changelog/. Changes apply on the next update.">
              {#if editingIgnore}
                <form class="flex flex-col gap-1.5 px-4 py-3" onsubmit={saveIgnore}>
                  <label for="source-ignore" class="text-[13px] font-medium">Do not collect</label>
                  <textarea id="source-ignore" class={textArea({ invalid: ignoreError?.field === "ignore" })} rows="3" spellcheck="false" autocomplete="off" placeholder="One pattern per line" aria-invalid={ignoreError?.field === "ignore"} aria-describedby="source-ignore-note" bind:value={ignoreText} oninput={() => ignoreError?.field === "ignore" && (ignoreError = null)} disabled={busy || preparing}></textarea>
                  {#if ignoreError?.field === "ignore"}
                    <span id="source-ignore-note" class="text-[12px] font-medium break-words text-bad" role="alert">{ignoreError.message}</span>
                  {:else}
                    <span id="source-ignore-note" class={footnote}>Matching {s.kind === "url" ? "pages are not fetched" : "files are not read"} and cannot be searched.</span>
                  {/if}
                  <label for="source-graph-ignore" class="mt-2 text-[13px] font-medium">Leave out of the graph</label>
                  <textarea id="source-graph-ignore" class={textArea({ invalid: ignoreError?.field === "graphIgnore" })} rows="3" spellcheck="false" autocomplete="off" placeholder="One pattern per line" aria-invalid={ignoreError?.field === "graphIgnore"} aria-describedby="source-graph-ignore-note" bind:value={graphIgnoreText} oninput={() => ignoreError?.field === "graphIgnore" && (ignoreError = null)} disabled={busy || preparing}></textarea>
                  {#if ignoreError?.field === "graphIgnore"}
                    <span id="source-graph-ignore-note" class="text-[12px] font-medium break-words text-bad" role="alert">{ignoreError.message}</span>
                  {:else}
                    <span id="source-graph-ignore-note" class={footnote}>Matching documents stay searchable but get no graph nodes.</span>
                  {/if}
                  {#if s.kind === "local"}
                    <div class="mt-2 flex items-center justify-between gap-4">
                      <span><span class="block text-[14px]">Include code and config files</span><span class={footnote}>Source code and configuration, as for repositories.</span></span>
                      <Switch bind:checked={includeCode} aria-label="Include code and config files" disabled={busy || preparing} />
                    </div>
                  {/if}
                  <div class="mt-1 flex justify-end gap-2">
                    <button type="button" class={button({ size: "xs" })} disabled={busy} onclick={() => (editingIgnore = false)}>Cancel</button>
                    <button type="submit" class={button({ intent: "primary", size: "xs" })} disabled={busy || preparing}>Save</button>
                  </div>
                </form>
              {:else}
                {@render patterns("Do not collect", s.ignore)}
                {@render patterns("Leave out of the graph", s.graphIgnore)}
                {#if s.kind === "local"}<Row label="Code and config files"><span class="text-[14px] text-muted-foreground">{s.includeCode ? "Included" : "Not included"}</span></Row>{/if}
                <div class="flex justify-end border-t border-border px-4 py-2.5"><button type="button" class={button({ size: "xs" })} disabled={busy || preparing} onclick={editIgnore}>Edit patterns</button></div>
              {/if}
            </Group>
          {/if}

          {#if s.kind === "local" && session.admin}
            <Group title="Collection limits" hint="Leave a field blank to use the global setting from Settings; 0 means no limit. Changes apply on the next update.">
              {#if editingLocalLimits}
                <form onsubmit={saveLocalLimits} novalidate>
                  {@render localLimitField("maxDocuments", "source-local-max-documents", "Max documents", "")}
                  {@render localLimitField("maxTotalMb", "source-local-max-total-mb", "Max total size", "MB")}
                  <div class="flex justify-end gap-2 border-t border-border px-4 py-2.5">
                    <button type="button" class={button({ size: "xs" })} disabled={busy} onclick={() => ((editingLocalLimits = false), (localServerError = null))}>Cancel</button>
                    <button type="submit" class={button({ intent: "primary", size: "xs" })} disabled={busy || preparing || Object.keys(localErrors).length > 0}>Save</button>
                  </div>
                </form>
              {:else if s.localLimitsError}
                <!-- Never the global defaults here: the next update would not use them. -->
                <div class="space-y-1 px-4 py-3">
                  <p class="text-[14px] font-medium">Saved limits</p>
                  <p class="text-[13px] text-muted-foreground">The next update will fail until they are reset</p>
                  <p role="alert" class="text-[13px] text-bad [overflow-wrap:anywhere]">{s.localLimitsError}</p>
                </div>
                <div class="flex justify-end border-t border-border px-4 py-2.5"><button type="button" class={button({ size: "xs" })} disabled={busy || preparing} onclick={resetLocalLimits}>Reset to global settings</button></div>
              {:else}
                {#each LIMIT_KEYS as key (key)}
                  {@const own = s?.localLimits?.[key]}
                  {@const effective = s?.effectiveLocalLimits?.[key]}
                  <Row label={key === "maxDocuments" ? "Max documents" : "Max total size"} sub={typeof own === "number" ? "Set for this folder" : "Global setting"}>
                    <span class="font-mono text-[13px] text-muted-foreground">{typeof effective === "number" ? limitText(key, effective) : "Global default"}</span>
                  </Row>
                {/each}
                <div class="flex justify-end border-t border-border px-4 py-2.5"><button type="button" class={button({ size: "xs" })} disabled={busy || preparing} onclick={editLocalLimits}>Edit limits</button></div>
              {/if}
            </Group>
          {/if}

          {#if s.kind === "url" && session.admin}
            <Group title="Crawl limits" hint="Leave a field blank to use the global setting. Changes apply on the next update.">
              {#if editingLimits}
                <form onsubmit={saveLimits}>
                  <Row label="Max pages" for="source-max-pages">
                    <input id="source-max-pages" class={input({ mono: true, class: "w-36" })} type="number" min="1" max="100000" step="1" placeholder="Global default" value={maxPages} oninput={(e) => (maxPages = e.currentTarget.value)} disabled={busy || preparing} />
                  </Row>
                  <Row label="Max depth" sub="0 fetches only the start page" for="source-max-depth">
                    <input id="source-max-depth" class={input({ mono: true, class: "w-36" })} type="number" min="0" max="1000" step="1" placeholder="Global default" value={maxDepth} oninput={(e) => (maxDepth = e.currentTarget.value)} disabled={busy || preparing} />
                  </Row>
                  <div class="flex justify-end gap-2 border-t border-border px-4 py-2.5">
                    <button type="button" class={button({ size: "xs" })} disabled={busy} onclick={() => (editingLimits = false)}>Cancel</button>
                    <button type="submit" class={button({ intent: "primary", size: "xs" })} disabled={busy || preparing}>Save</button>
                  </div>
                </form>
              {:else}
                <Row label="Max pages"><span class="font-mono text-[13px] text-muted-foreground">{crawlLimits.maxPages ?? "Global default"}</span></Row>
                <Row label="Max depth"><span class="font-mono text-[13px] text-muted-foreground">{crawlLimits.maxDepth ?? "Global default"}</span></Row>
                <div class="flex justify-end border-t border-border px-4 py-2.5"><button type="button" class={button({ size: "xs" })} disabled={busy || preparing} onclick={editLimits}>Edit limits</button></div>
              {/if}
            </Group>
            <Group title="Crawler">
              <Row label="Fetch pages with" sub="Applies on the next update" for="source-crawler">
                <Select.Root type="single" value={s.crawlProvider ?? ""} onValueChange={(v) => v !== (s?.crawlProvider ?? "") && setCrawler(v)} disabled={busy || preparing} items={[{ value: "", label: globalCrawlerLabel }, ...["builtin", "crawl4ai", "browserless"].map((v) => ({ value: v, label: CRAWLER_LABELS[v]! }))]}>
                  <Select.Trigger id="source-crawler" class="w-[220px]"><span class="min-w-0 flex-1 truncate text-left">{s.crawlProvider ? CRAWLER_LABELS[s.crawlProvider] : globalCrawlerLabel}</span></Select.Trigger>
                  <Select.Content align="end">
                    <Select.Item value="" label={globalCrawlerLabel} />
                    {#each ["builtin", "crawl4ai", "browserless"] as v (v)}<Select.Item value={v} label={CRAWLER_LABELS[v]} />{/each}
                  </Select.Content>
                </Select.Root>
              </Row>
              {#if s.effectiveCrawlProvider === "crawl4ai"}
                <button
                  type="button"
                  class="flex min-h-12 w-full items-center gap-1.5 border-t border-border px-4 py-2 text-left text-[14px] hover:bg-muted disabled:opacity-60"
                  aria-expanded={editingCrawl4ai}
                  disabled={preparing}
                  onclick={() => (editingCrawl4ai ? (editingCrawl4ai = false) : editCrawl4ai())}
                >
                  <ChevronRight size={16} strokeWidth={1.75} class={cn("shrink-0 text-muted-foreground motion-safe:transition-transform", editingCrawl4ai && "rotate-90")} aria-hidden="true" />
                  <span class="flex-1">Crawl4AI options</span>
                  <span class={footnote}>{crawl4aiChanged ? `${crawl4aiChanged} changed` : "Defaults"}</span>
                </button>
                {#if editingCrawl4ai}
                  <form onsubmit={saveCrawl4ai}>
                    {@render onOff("c4-stream", "Stream", stream, (v) => (stream = v))}
                    <Row label="Wait until" for="c4-wait-until" class="pl-9">
                      <select id="c4-wait-until" class={popup()} bind:value={waitUntil} disabled={busy || preparing}>
                        <option value="">Default</option><option value="load">Load</option><option value="domcontentloaded">DOM content loaded</option><option value="networkidle">Network idle</option><option value="commit">Commit</option>
                      </select>
                    </Row>
                    <Row label="Wait for" sub="CSS selector or JavaScript condition" for="c4-wait-for" class="pl-9">
                      <input id="c4-wait-for" class={input({ mono: true, class: "w-[200px]" })} bind:value={waitFor} placeholder="Default" disabled={busy || preparing} />
                    </Row>
                    <Row label="Delay before reading" sub="Seconds" for="c4-delay" class="pl-9">
                      <input id="c4-delay" class={input({ mono: true, class: "w-24" })} type="number" min="0" step="any" value={delay} oninput={(e) => (delay = e.currentTarget.value)} placeholder="Default" disabled={busy || preparing} />
                    </Row>
                    {@render onOff("c4-scan", "Scan full page", scanFullPage, (v) => (scanFullPage = v))}
                    {@render onOff("c4-screenshot", "Capture screenshot", captureScreenshot, (v) => (captureScreenshot = v))}
                    {@render onOff("c4-pdf", "Capture PDF", capturePdf, (v) => (capturePdf = v))}
                    <div class="flex justify-end gap-2 border-t border-border px-4 py-2.5 pl-9">
                      <button type="button" class={button({ size: "xs" })} disabled={busy} onclick={() => (editingCrawl4ai = false)}>Cancel</button>
                      <button type="submit" class={button({ intent: "primary", size: "xs" })} disabled={busy || preparing}>Save</button>
                    </div>
                  </form>
                {/if}
              {/if}
            </Group>
          {/if}

          {#if g}
            <Group title="Download">
              <div class="flex flex-wrap items-center gap-4 px-4 py-3">
                <p class="min-w-0 flex-1 text-[13px] text-muted-foreground">
                  {hasGraph ? "A .tar.gz with this generation's Markdown, a manifest.json and graph.json, for agents that work from local files." : "A .tar.gz with this generation's Markdown and a manifest.json. This generation has no graph."}
                </p>
                <button type="button" class={button({})} disabled={exporting} onclick={saveSource}><Download size={16} strokeWidth={1.75} />{exporting ? "Preparing…" : "Download Source"}</button>
              </div>
            </Group>
          {/if}

          {#if session.admin}
            <Group title="Remove">
              <div class="flex flex-wrap items-center gap-4 px-4 py-3">
                <p class="min-w-0 flex-1 text-[13px] text-muted-foreground">{preparing ? "Cancel the running preparation before removing this source." : `Removing deletes every generation and snapshot of ${s.id} from the store. It cannot be undone.`}</p>
                <button type="button" class={button({ intent: "danger" })} disabled={busy || preparing} onclick={() => (confirmRemove = true)}><Trash2 size={16} strokeWidth={1.75} />Remove Source…</button>
              </div>
            </Group>
          {/if}
        {/if}
      </div>
    </section>

    <Inspector key="source">
      {@render indexCard()}
      {#if session.admin}
        <section class="border-t border-border pt-4">
          <SectionTitle title="Generations" />
          {#if generationsError}
            <p class="text-[13px] text-bad">{generationsError}</p>
          {:else if generations === null}
            <p class="text-[13px] text-muted-foreground" role="status">Loading generations…</p>
          {:else if !generations.length}
            <p class="text-[13px] text-muted-foreground">No generation yet.</p>
          {:else}
            <ol class="flex flex-col gap-2">
              {#each generations as gen (gen.id)}
                {@const docsN = typeof gen.stats?.documents === "number" ? gen.stats.documents : null}
                {@const passagesN = typeof gen.stats?.passages === "number" ? gen.stats.passages : null}
                <li class="rounded-lg border border-border bg-card p-2.5">
                  <div class="flex items-center gap-2">
                    <span class="font-mono text-[13px] font-medium">#{gen.id}</span>
                    <Badge tone={GEN_TONE[gen.status] ?? "neutral"} label={capitalize(gen.status)} />
                    <span class="ml-auto text-[12px] text-muted-foreground" title={gen.finishedAt ?? gen.startedAt}>{ago(gen.finishedAt ?? gen.startedAt)}</span>
                  </div>
                  <p class="mt-1 text-[12px] break-words text-muted-foreground">
                    {#if gen.status === "staging"}{[gen.phase, gen.progress].filter(Boolean).join(" ") || "starting"}
                    {:else if gen.status === "failed"}{gen.error ? gen.error.split("\n")[0] : "Failed"}{#if s.graphRetry?.generation === gen.id}; kept for Retry Graph Only{/if}
                    {:else if gen.statsError}<span class="text-bad">Stats unreadable</span>
                    {:else if docsN !== null && passagesN !== null}{nf(docsN)} documents · {nf(passagesN)} passages
                    {:else}{gen.status === "superseded" ? "Old passage ids still read" : ""}{/if}
                  </p>
                </li>
              {/each}
            </ol>
          {/if}
        </section>
      {/if}
    </Inspector>
  </div>

  <ConfirmDialog
    bind:open={confirmRemove}
    title={`Remove ${s.id}?`}
    message={`Every generation and snapshot of ${s.id} is deleted from the store. Agents can no longer search it. This cannot be undone.`}
    confirmLabel="Remove Source"
    onconfirm={remove}
  />
  <ConfirmDialog
    bind:open={confirmCancel}
    title="Discard the saved pages?"
    message={cancelMessage(saved)}
    confirmLabel="Discard Pages"
    onconfirm={confirmedCancel}
  />
  <ConfirmDialog
    bind:open={confirmStartOver}
    title="Start over and discard the saved pages?"
    message={savedPages ? `Starting over deletes the ${savedPages} saved so far. The crawl begins again from the first page.` : "Starting over deletes the saved pages. The crawl begins again from the first page."}
    confirmLabel="Start Over"
    onconfirm={startOver}
  />
  <ConfirmDialog
    bind:open={confirmDiscard}
    title="Discard the saved pages?"
    message={savedPages ? `Discarding deletes the ${savedPages} saved so far. The next preparation starts from the first page.` : "Discarding deletes the saved pages. The next preparation starts from the first page."}
    confirmLabel="Discard Pages"
    onconfirm={discard}
  />
{/if}

{#snippet indexCard()}
  {#if s}
    {@const documents = stat("documents")}
    {@const passages = stat("passages")}
    {@const nodes = stat("graphNodes")}
    {@const edges = stat("graphEdges")}
    <section>
      <SectionTitle title="Index" />
      <dl class="grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 text-[13px]">
        <dt class="text-muted-foreground">Documents</dt><dd class="text-right font-mono">{documents !== null ? nf(documents) : "–"}</dd>
        <dt class="text-muted-foreground">Passages</dt><dd class="text-right font-mono">{passages !== null ? nf(passages) : "–"}</dd>
        <dt class="text-muted-foreground">Semantic graph</dt>
        <dd class="text-right">
          {#if g?.graphStatus === "ok"}<Badge tone="ok" label="Complete" />{:else if g?.graphStatus === "partial"}<Badge tone="warn" label="Partial" />{:else if g?.graphStatus === "failed"}<Badge tone="bad" label="Failed" />{:else}<Badge tone="neutral" label={g ? (g.graphStatus === "skipped" ? "Skipped" : (g.graphStatus ?? "Not built")) : "Not built"} />{/if}
        </dd>
      </dl>
      {#if hasGraph && nodes !== null}<p class="mt-1 text-right font-mono text-[12px] text-muted-foreground">{nf(nodes)} nodes · {nf(edges ?? 0)} edges</p>{/if}
      {#if g && graphCoverage(g.graphStatus, graphMissing.length, graphIgnored)}<p class="text-right text-[12px] text-muted-foreground">{graphCoverage(g.graphStatus, graphMissing.length, graphIgnored)}</p>{/if}
      {#if g?.embeddingModel}
        <div class="mt-3 rounded-lg border border-border bg-card p-3">
          <p class="text-[13px] font-medium">Embedding model</p>
          <p class="font-mono text-[12px] break-all">{g.embeddingModel}</p>
          <p class="text-[12px] text-muted-foreground">Vector search uses only this model’s vectors</p>
        </div>
      {/if}
      {#if hasGraph}
        <button type="button" class={cn(buttonVariants({ variant: "outline" }), "mt-3 w-full")} onclick={() => nav.openGraph(s.id)}><Network size={16} strokeWidth={1.75} />Open in Graph</button>
      {/if}
      {#if s.kind !== "local"}
        <a class={cn(buttonVariants({ variant: "outline" }), "mt-2 w-full")} href={s.locator} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} strokeWidth={1.75} />Open site</a>
      {/if}
    </section>
  {/if}
{/snippet}
