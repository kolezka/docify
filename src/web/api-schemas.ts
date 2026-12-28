// Zod schemas for /api. They validate requests and are the only source of the OpenAPI spec at /api/docs.
import { z } from "@hono/zod-openapi";

export const ErrorBody = z
  .object({ error: z.string(), code: z.string(), field: z.string().nullable().optional() })
  .openapi("Error");

const ERROR_TEXT: Record<number, string> = {
  400: "Invalid input",
  401: "Missing or wrong access token, or not signed in",
  403: "Forbidden host, origin, path or account role/status",
  404: "Unknown resource, or accounts are disabled",
  409: "Busy, already exists or nothing running",
  415: "JSON body required (raw bytes for /api/import)",
  500: "Internal error",
  502: "The summary provider failed or returned an unusable summary",
  503: "Store temporarily unavailable, importing, or scan capacity or deadline reached",
};

// Every /api route can answer 401 and 403 (guards) and 503 (import running).
export const errors = (...codes: number[]) =>
  Object.fromEntries(
    [...new Set([401, 403, 503, ...codes])].sort().map((code) => [code, { description: ERROR_TEXT[code]!, content: { "application/json": { schema: ErrorBody } } }]),
  );

export const json = <T extends z.ZodType>(schema: T, description: string) => ({ description, content: { "application/json": { schema } } });
export const jsonBody = <T extends z.ZodType>(schema: T) => ({ required: true, content: { "application/json": { schema } } });

export const RepositoryFlowStart = z.object({ browserNonce: z.string().uuid() }).strict();
export const RepositoryFlowFinish = RepositoryFlowStart.extend({ state: z.string().min(1).max(256), code: z.string().min(1).max(512) });
export const RepositoryAssignment = z.object({ connection: z.string().uuid().nullable() }).strict();
export const RepositoryConnections = z.object({ connections: z.array(z.object({ key: z.string().uuid(), account: z.string(), id: z.number().int() })) });
export const ConnectionKeyParam = z.object({ key: z.string().uuid() });

export const SourceIdParam = z.object({
  id: z.string().min(1).openapi({ param: { name: "id", in: "path" }, description: "Source id, e.g. `bun@1.4.3` (URL-encode it)", example: "bun@1.4.3" }),
});
export const PassageIdParam = z.object({
  id: z.string().min(1).openapi({ param: { name: "id", in: "path" }, description: "Passage id", example: "p_0123456789abcdef0123" }),
});

// Query strings arrive as text; integers are checked as digits before they are numbers.
const queryInt = (min: number, max: number, description: string) =>
  z
    .string()
    .regex(/^\d+$/, "must be a whole number")
    .transform(Number)
    .pipe(z.number().int().min(min).max(max))
    .optional()
    .openapi({ type: "integer", minimum: min, maximum: max, description });
const MaxTokensQuery = queryInt(200, 20000, "Output budget in o200k tokens");

const Mode = z.enum(["combined", "lexical", "vector", "graph"]);
const CrawlProvider = z.enum(["builtin", "crawl4ai", "browserless"]);
const PatternList = z.array(z.string().min(1).max(500)).max(100);
// Shape only; validateTitle() and validateGroups() in the core check the content and name the field.
const Title = z.string().max(200).openapi({ description: "Display name shown next to the id, up to 120 characters; the id itself never changes" });
const GroupList = z
  .array(z.string().max(100))
  .max(20)
  .openapi({ description: "Source group names: lowercase letters, digits, dot, underscore and hyphen (pattern ^[a-z0-9][a-z0-9._-]{0,60}$), matched case-insensitively" });
const CrawlLimits = z
  .object({
    maxPages: z.number().int().min(1).max(100_000).nullable().optional(),
    maxDepth: z.number().int().min(0).max(1000).nullable().optional(),
  })
  .strict();
const LocalLimitsBody = z
  .object({
    maxDocuments: z.number().int().min(0).nullable().optional().openapi({ description: "Documents per prepare; 0 means no limit, null inherits `localMaxDocuments`" }),
    maxTotalMb: z.number().int().min(0).nullable().optional().openapi({ description: "Total collected size in MB (1,000,000 bytes); 0 means no limit, null inherits `localMaxTotalMb`" }),
  })
  .strict();
const EffectiveLocalLimits = z.object({ maxDocuments: z.number(), maxTotalMb: z.number() });
const Crawl4aiOptions = z
  .object({
    stream: z.boolean().optional(),
    waitUntil: z.enum(["load", "domcontentloaded", "networkidle", "commit"]).optional(),
    waitFor: z.string().max(1000).optional(),
    delayBeforeReturnHtml: z.number().min(0).max(60).optional(),
    scanFullPage: z.boolean().optional(),
    captureScreenshot: z.boolean().optional(),
    capturePdf: z.boolean().optional(),
  })
  .strict()
  .openapi("Crawl4aiOptions");

// This allowlist is also the HTTP projection; local storage paths stay in the core.
export const Citation = z.object({
  source: z.string(), library: z.string(), version: z.string().nullable(), document: z.string(),
  headingPath: z.array(z.string()), lines: z.array(z.number().int()).length(2), url: z.string().nullable(),
  linesMatchRaw: z.boolean(), generation: z.number().int(), downloadedAt: z.string().nullable(),
}).openapi("Citation");

export const SourceInfo = z
  .object({
    id: z.string(),
    library: z.string(),
    version: z.string().nullable(),
    kind: z.string(),
    locator: z.string(),
    state: z.enum(["ready", "stale", "preparing", "failed", "not_indexed"]),
    crawl: z.object({ maxPages: z.number().optional(), maxDepth: z.number().optional() }).nullable(),
    effectiveCrawl: z.object({ maxPages: z.number(), maxDepth: z.number() }).nullable(),
    crawlProvider: z.string().nullable().openapi({ description: "null when the source inherits the global crawler" }),
    effectiveCrawlProvider: z.string().nullable(),
    repositoryConnection: z.string().nullable().optional(),
    crawl4ai: Crawl4aiOptions.optional(),
    ignore: z.array(z.string()),
    graphIgnore: z.array(z.string()),
    includeCode: z.boolean().openapi({ description: "Local sources: code and config files are collected too" }),
    localLimits: z
      .object({ maxDocuments: z.number().optional(), maxTotalMb: z.number().optional() })
      .nullable()
      .openapi({ description: "Local sources: the saved overrides, a missing key inherits; null for other kinds" }),
    effectiveLocalLimits: EffectiveLocalLimits.nullable().openapi({ description: "Local sources: the limits the next prepare uses, 0 meaning none; null for other kinds and when `localLimitsError` is set" }),
    localLimitsError: z.string().nullable().openapi({ description: "Local sources whose saved override is malformed: the reason, with `localLimits` and `effectiveLocalLimits` null and prepare refused until the override is fixed or reset; null otherwise" }),
    refreshCron: z.string().nullable(),
    title: z.string().nullable().openapi({ description: "Display name; null when the source has none" }),
    groups: z.array(z.string()).openapi({ description: "Groups this source belongs to" }),
    summary: z.object({}).passthrough().nullable(),
    graphRetry: z
      .object({ generation: z.number(), documents: z.number(), passages: z.number(), downloadedAt: z.string() })
      .nullable()
      .openapi({ description: "A failed attempt whose index was kept; prepare with graphOnly retries just its graph" }),
    savedCrawl: z
      .union([
        z.object({ status: z.literal("ok"), held: z.boolean(), pages: z.number(), startedAt: z.string() }),
        z.object({ status: z.literal("unreadable") }),
      ])
      .nullable()
      .openapi({ description: "Pages a paused or interrupted crawl saved. While `held`, a plain prepare is refused: prepare with `resume` continues it, with `restart` starts over. `unreadable` when its summary cannot be read; null when nothing is saved" }),
    activeGeneration: z
      .object({
        id: z.number(),
        activatedAt: z.string().nullable(),
        downloadedAt: z.string().nullable(),
        embeddingModel: z.string().nullable(),
        embeddingDims: z.number().nullable(),
        graphStatus: z.string().nullable(),
        stats: z.record(z.string(), z.unknown()),
      })
      .nullable(),
    latest: z
      .object({
        id: z.number(),
        status: z.string(),
        phase: z.string().nullable(),
        progress: z.string().nullable(),
        error: z.string().nullable(),
        startedAt: z.string(),
        finishedAt: z.string().nullable(),
      })
      .nullable(),
  })
  .openapi("Source");

export const Generation = z
  .object({
    id: z.number(),
    status: z.enum(["staging", "active", "superseded", "failed"]),
    phase: z.string().nullable(),
    progress: z.string().nullable(),
    error: z.string().nullable(),
    startedAt: z.string(),
    finishedAt: z.string().nullable(),
    downloadedAt: z.string().nullable(),
    snapshotHash: z.string().nullable(),
    embeddingModel: z.string().nullable(),
    embeddingDims: z.number().nullable(),
    graphStatus: z.string().nullable(),
    stats: z.record(z.string(), z.unknown()).nullable(),
    statsError: z.enum(["unreadable"]).nullable(),
  })
  .openapi("Generation");

export const AddSourceBody = z
  .object({
    kind: z.enum(["local", "url", "git"]).default("local"),
    repositoryConnection: z.string().uuid().optional(),
    library: z.string().trim().min(1),
    locator: z.string().trim().min(1).openapi({ description: "Directory path (inside DOCIFY_SOURCE_ROOTS) or start URL" }),
    version: z.string().nullable().optional(),
    crawlProvider: CrawlProvider.optional().openapi({ description: "URL sources only; omit to inherit the global crawler" }),
    crawl: CrawlLimits.optional().openapi({ description: "URL sources only: page and depth limits" }),
    ignore: PatternList.optional().openapi({ description: "Regular expressions over document paths; matches are not collected" }),
    graphIgnore: PatternList.optional().openapi({ description: "Regular expressions over document paths; matches stay searchable but stay out of the graph" }),
    includeCode: z.boolean().optional().openapi({ description: "Local sources only: also collect code and config files" }),
    localLimits: LocalLimitsBody.optional().openapi({ description: "Local sources only: override the global document and size limits" }),
    title: Title.optional(),
    groups: GroupList.optional(),
  })
  .openapi("AddSource");

export const PatchSourceBody = z
  .object({
    crawlProvider: CrawlProvider.nullable().optional().openapi({ description: "null inherits the global crawler" }),
    crawl4ai: Crawl4aiOptions.optional().openapi({ description: "Replaces the Crawl4AI options of this URL source" }),
    crawl: CrawlLimits.optional(),
    refreshCron: z.string().max(256).nullable().optional().openapi({ description: "Five-field cron in server local time; null disables automatic refresh" }),
    ignore: PatternList.nullable().optional().openapi({ description: "Replaces the list; null or [] removes it" }),
    graphIgnore: PatternList.nullable().optional().openapi({ description: "Replaces the list; null or [] removes it" }),
    includeCode: z.boolean().optional().openapi({ description: "Local sources only: also collect code and config files from the next prepare" }),
    localLimits: LocalLimitsBody.nullable().optional().openapi({ description: "Local sources only. An omitted key stays, null resets a key (or, for the whole object, both) to the global value" }),
    title: Title.nullable().optional().openapi({ description: "Display name; null or an empty string removes it" }),
    groups: GroupList.nullable().optional().openapi({ description: "Replaces the source's groups; null or [] removes it from every group" }),
  })
  .openapi("PatchSource");

export const PrepareBody = z
  .object({
    graph: z.boolean().default(true).openapi({ description: "Build the Graphify graph" }),
    graphOnly: z.boolean().default(false).openapi({ description: "Retry only the graph of the last attempt that failed in the graph phase (see `graphRetry`)" }),
    force: z.boolean().default(false).openapi({ description: "Rebuild even when unchanged" }),
    resume: z.boolean().default(false).openapi({ description: "Continue the saved crawl of a URL source (see `savedCrawl`); refused when there is none" }),
    restart: z.boolean().default(false).openapi({ description: "Discard the saved crawl of a URL source and crawl from the start" }),
  })
  .openapi("Prepare");

export const SummaryBody = z.object({ force: z.boolean().default(false) }).strict();

export const GrepBody = z.object({
  pattern: z.string().min(1).max(512), sources: z.array(z.string().min(1)).optional(), groups: z.array(z.string().min(1)).optional(),
  library: z.string().min(1).optional(), version: z.string().optional(), caseSensitive: z.boolean().optional(),
  pathPrefix: z.string().optional(), pathGlobs: z.array(z.string().min(1).max(256)).min(1).max(8).optional(),
  contextLines: z.number().int().min(0).max(3).optional(), maxMatches: z.number().int().min(1).max(100).optional(),
  maxTokens: z.number().int().min(200).max(20000).optional(), cursor: z.string().min(1).optional(),
}).strict().openapi("GrepInput");
export const GrepResult = z.object({
  status: z.enum(["ok", "partial", "no_match", "source_unknown", "not_indexed", "version_unavailable", "update_failed", "generation_changed"]),
  reason: z.string().nullable(), text: z.string(), tokens: z.number().int(), cursor: z.string().nullable(), warnings: z.array(z.string()),
  hits: z.array(z.object({ source: z.string(), generation: z.number().int(), path: z.string(), revision: z.string(),
    line: z.number().int(), startLine: z.number().int(), endLine: z.number().int(), excerpt: z.string(), truncated: z.boolean(), matchTruncated: z.boolean(), passageId: z.string().nullable() })),
  coverage: z.object({ complete: z.boolean(), filesExamined: z.number().int(), filesRead: z.number().int(), decodedBytes: z.number().int(),
    unreadableFiles: z.number().int(), notIndexed: z.array(z.string()) }),
}).passthrough().openapi("GrepResult");

export const SearchBody = z
  .object({
    query: z.string().trim().min(1).optional().openapi({ description: "Question, API symbol or error message; give this or queries" }),
    queries: z.array(z.string().trim().min(1)).min(1).max(8).optional().openapi({ description: "1 to 8 queries searched with the same filters; they share maxTokens" }),
    library: z.string().optional(),
    version: z.string().optional().openapi({ description: "Omit to use the project pin from .docify.json" }),
    sources: z.array(z.string()).optional().openapi({ description: "Restrict to these source ids" }),
    groups: z.array(z.string()).optional().openapi({ description: "Source group names; each adds all its sources to the scope" }),
    mode: Mode.default("combined"),
    maxTokens: z.number().nullable().optional().openapi({ description: "Output budget, clamped to 200..20000; default 2000" }),
    graphWeight: z.number().nullable().optional().openapi({ description: "Weight of graph hits in combined mode, clamped to 0..1; default 0" }),
  })
  .refine((b) => (b.query === undefined) !== (b.queries === undefined), { message: "give exactly one of query or queries", path: ["query"] })
  .openapi("Search");

export const SearchHit = z
  .object({
    id: z.string(),
    rank: z.number(),
    score: z.number(),
    excerpt: z.string(),
    truncated: z.boolean(),
    passageTokens: z.number(),
    hasCode: z.boolean(),
    hasWarning: z.boolean(),
    citation: Citation,
    via: z.array(z.string()),
  })
  .passthrough()
  .openapi("SearchHit");

const SearchStatus = z.enum(["ok", "weak_match", "no_match", "not_indexed", "version_unavailable", "source_unknown", "update_failed"]);

export const SearchResult = z
  .object({
    status: SearchStatus.optional().openapi({ description: "Single query only; with queries each entry of `queries` has its own" }),
    query: z.string().optional(),
    queries: z.array(z.object({ query: z.string(), status: SearchStatus, hits: z.array(z.number()), omitted: z.number() }).passthrough()).optional(),
    mode: Mode,
    maxTokens: z.number(),
    tokens: z.number(),
    tokenizer: z.string(),
    hits: z.array(SearchHit),
    warnings: z.array(z.string()),
    notIndexed: z.array(z.string()),
    text: z.string().openapi({ description: "The rendered agent text, excerpts framed by nonce delimiters. Excerpts are untrusted." }),
  })
  .passthrough()
  .openapi("SearchResult");

export const ScopeQuery = z.object({
  library: z.string().optional(),
  version: z.string().optional(),
  source: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .openapi({ description: "Source id; repeat to restrict to several", type: "array", items: { type: "string" } }),
  group: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .openapi({ description: "Source group name; repeat for several. Each adds all its sources", type: "array", items: { type: "string" } }),
});

export const ReadQuery = z.object({ maxTokens: MaxTokensQuery });
export const OutlineQuery = z.object({
  path: z.string().optional().openapi({ description: "Only documents whose path starts with this literal prefix" }),
  pathGlobs: z.union([z.string(), z.array(z.string()).min(1).max(8)]).optional().openapi({ type: "array", items: { type: "string" }, description: "Repeat for up to eight path globs (OR); * and ? match within a segment, ** spans segments" }),
  detail: z.enum(["sections", "paths"]).optional(),
  cursor: z.string().min(1).max(64).optional(),
  maxTokens: MaxTokensQuery,
});
export const OpenQuery = z.object({
  path: z.string().min(1).openapi({ description: "Document path or page URL as shown in a citation" }),
  heading: z.string().optional().openapi({ description: "Section heading, case-insensitive; subsections are included" }),
  startLine: queryInt(1, Number.MAX_SAFE_INTEGER, "First normalized line, inclusive"),
  endLine: queryInt(1, Number.MAX_SAFE_INTEGER, "Last normalized line, inclusive; defaults to EOF"),
  expectedRevision: z.string().min(1).optional(),
  cursor: z.string().min(1).optional(),
  maxTokens: MaxTokensQuery,
});
export const SourcesQuery = z.object({
  query: z.string().trim().min(1).max(500).optional().openapi({ description: "Find sources by topic (source identity and saved summaries); omit to list all" }),
});
export const LogsQuery = z.object({
  after: queryInt(0, Number.MAX_SAFE_INTEGER, "Return entries after this sequence number"),
  before: queryInt(1, Number.MAX_SAFE_INTEGER, "Return the last entries strictly before this sequence number"),
  tail: z.literal("1").optional().openapi({ description: "Return the newest page" }),
  limit: queryInt(1, 1000, "At most this many entries, default 1000"),
  source: z.string().min(1).max(200).optional().openapi({ description: "Only entries of this source id, or `agent` for MCP tool calls" }),
  level: z
    .string()
    .transform((v) => [...new Set(v.split(","))])
    .pipe(z.array(z.enum(["info", "warn", "error"])).min(1))
    .optional()
    .openapi({ type: "string", description: "Only entries at these levels, comma separated, e.g. `warn,error`" }),
  q: z.string().min(1).max(200).optional().openapi({ description: "Only entries whose text or source contains this, ignoring case" }),
  kind: z.enum(["agent", "other"]).optional().openapi({ description: "`agent` for MCP tool calls only, `other` for everything else" }),
}).refine(q => [q.after, q.before, q.tail].filter(v => v !== undefined).length <= 1, "Choose only one of after, before or tail");
export const ImportQuery = z.object({
  force: z.enum(["0", "1"]).optional().openapi({ description: "1 replaces a store that has sources; its files are moved aside" }),
  keepConfig: z.enum(["0", "1"]).optional().openapi({ description: "1 keeps this server's config.json" }),
});
export const SourceExportQuery = z.object({
  graph: z.enum(["0", "1", "auto"]).optional().openapi({ description: "1 adds graph.json with the knowledge graph (409 without one); auto adds it when the generation has one" }),
});
export const ArtifactParams = z.object({
  id: SourceIdParam.shape.id,
  // Not an enum here: an unknown kind is a missing artifact (404), not invalid input.
  kind: z.string().openapi({ param: { name: "kind", in: "path" }, enum: ["screenshot", "pdf"] }),
});

export const Status = z.object({
  query: z.string().optional(),
  status: z.string(),
  tokens: z.number().optional(),
  text: z.string(),
}).passthrough();

export const ReadResult = z
  .object({
    status: z.enum(["ok", "superseded", "unavailable"]),
    id: z.string(),
    text: z.string(),
    tokens: z.number(),
    citation: Citation.nullable(),
    passage: z.string().nullable(),
    context: z.object({ before: z.array(z.string()), after: z.array(z.string()) }),
    note: z.string().optional(),
  })
  .openapi("ReadResult");

export const OutlineResult = z
  .object({
    status: z.enum(["ok", "no_match", "not_indexed", "source_unknown", "generation_changed"]),
    detail: z.literal("paths").optional(),
    cursor: z.string().nullable().optional(),
    source: z.string(),
    generation: z.number().nullable(),
    documents: z.array(z.object({ path: z.string(), url: z.string().nullable(), sections: z.array(z.object({ id: z.string(), headingPath: z.array(z.string()) })) })),
    omittedDocuments: z.number(),
    omittedSections: z.number(),
    tokens: z.number(),
    text: z.string(),
  })
  .openapi("OutlineResult");

export const OpenResult = z
  .object({
    status: z.enum(["ok", "not_found", "not_indexed", "source_unknown", "out_of_range", "generation_changed", "snapshot_unavailable"]),
    source: z.string(),
    path: z.string(),
    revision: z.string().optional(), cursor: z.string().nullable().optional(),
    startLine: z.number().int().optional(), endLine: z.number().int().optional(), totalLines: z.number().int().optional(),
    content: z.string().optional().openapi({ description: "Exact normalized text in this page, including its line terminators" }),
    heading: z.string().nullable(),
    maxTokens: z.number(),
    tokens: z.number(),
    text: z.string(),
  })
  .passthrough()
  .openapi("OpenResult");

export const ScopeResult = z
  .object({
    status: SearchStatus,
    project: z.string().nullable(),
    libraries: z.array(z.object({}).passthrough()),
    selected: z.array(z.object({ source: z.string(), library: z.string(), version: z.string().nullable(), generation: z.number() })),
    notIndexed: z.array(z.string()),
    registered: z.record(z.string(), z.array(z.string().nullable())),
    warnings: z.array(z.string()),
    text: z.string(),
  })
  .passthrough()
  .openapi("ScopeResult");

export const Pins = z
  .object({ project: z.string().nullable(), file: z.string().nullable(), pins: z.record(z.string(), z.string().nullable()) })
  .openapi("Pins");
export const PinBody = z.object({
  library: z.string().trim().min(1),
  version: z.string().nullable().optional().openapi({ description: "null or omitted removes the pin" }),
});

export const ConfigView = z.object({}).passthrough().openapi("Config", { description: "Values, defaults, paths and credential variables (set or not, never values)" });
export const ConfigPatch = z.record(z.string(), z.unknown()).openapi({ description: "Only known keys are accepted and only changed keys are written" });

export const LogPage = z
  .object({
    lines: z.array(z.object({
      seq: z.number(), ts: z.string(), source: z.string(), stream: z.string(), level: z.string(), text: z.string(),
      kind: z.enum(["agent"]).nullable().optional().openapi({ description: "`agent` for one MCP tool call, logged when `logAgentRequests` is on; null otherwise" }),
      tool: z.string().optional().openapi({ description: "Agent entries: the MCP tool, e.g. docs_search" }),
      status: z.string().optional().openapi({ description: "Agent entries: the status the tool answered, or the error code" }),
      tokens: z.number().optional().openapi({ description: "Agent entries: o200k_base tokens of the response text" }),
      client: z.string().nullable().optional().openapi({ description: "Agent entries: the MCP client name, else the token's client or key owner" }),
      hasResponse: z.boolean().optional().openapi({ description: "Agent entries: the response text can be read from `/api/logs/{seq}/response`" }),
      truncated: z.boolean().optional().openapi({ description: "Agent entries: the stored response was cut at 64 KiB" }),
    })),
    cursor: z.number(),
    latest: z.number().openapi({ description: "Newest sequence number in the whole log buffer, ignoring the filter; follow live from here" }),
    capped: z.boolean(),
    hasOlder: z.boolean().optional(),
  })
  .openapi("LogPage");

export const LogSeqParam = z.object({
  // At most 15 digits, so every accepted value is a safe integer.
  seq: z.string().regex(/^[1-9][0-9]{0,14}$/, "must be a positive integer of at most 15 digits").openapi({ param: { name: "seq", in: "path" }, description: "Log sequence number", example: "42" }),
});
export const LogResponse = z
  .object({ seq: z.number(), tool: z.string(), truncated: z.boolean(), text: z.string().openapi({ description: "The exact text the tool returned to the agent, redacted like log lines" }) })
  .openapi("LogResponse");

export const GroupParam = z.object({
  name: z.string().min(1).max(200).openapi({ param: { name: "name", in: "path" }, description: "Group name", example: "kotlin" }),
});
export const GroupOverview = z.object({
  name: z.string(),
  sources: z.array(SourceInfo.pick({ id: true, title: true, library: true, state: true })),
  preparedSourceCount: z.number().int().nonnegative(),
  summary: z.object({ text: z.string(), model: z.string(), generatedAt: z.string(), version: z.number().int() }).nullable(),
}).openapi("GroupOverview");
export const GroupPrepareBody = z
  .object({
    graph: z.boolean().default(true).openapi({ description: "Build the Graphify graph" }),
    force: z.boolean().default(false).openapi({ description: "Rebuild even when unchanged" }),
    retryFailed: z.boolean().default(false).openapi({ description: "Queue only sources whose last prepare failed (state `failed` or `stale`)" }),
  })
  .openapi("GroupPrepare");
export const GroupPrepareResult = z
  .object({
    group: z.string(),
    sources: z.array(z.object({
      id: z.string(),
      outcome: z.enum(["queued", "skipped", "refused"]).openapi({ description: "`queued` runs in turn; `skipped` was not failed under retryFailed, or is already queued by another group run; `refused` names the code a single prepare would answer with" }),
      position: z.number().optional().openapi({ description: "Queued: 1 runs first" }),
      code: z.string().optional(),
      error: z.string().optional(),
    })),
  })
  .openapi("GroupPrepareResult");
export const QueueView = z
  .object({ queued: z.array(z.object({ id: z.string(), group: z.string(), position: z.number() })), running: z.string().nullable().openapi({ description: "The queued source preparing now, if the queue started it" }) })
  .openapi("PrepareQueue");

export const ImportResult = z
  .object({
    sources: z.array(z.string()),
    createdAt: z.string(),
    docifyVersion: z.string(),
    movedAside: z.string().nullable(),
    configReplaced: z.boolean(),
    droppedConfigKeys: z.array(z.string()),
  })
  .openapi("ImportResult");

export const CompressResult = z
  .object({
    files: z.number(),
    bytesBefore: z.number(),
    bytesAfter: z.number(),
    skipped: z.array(z.object({ sourceId: z.string(), generationId: z.number(), file: z.string(), reason: z.string() })),
  })
  .openapi("CompressResult");

export const ServerStatus = z
  .object({
    version: z.string(),
    home: z.string(),
    project: z.string(),
    importing: z.boolean(),
    running: z.array(z.string()).openapi({ description: "Sources with a prepare or summary running in this server" }),
    queued: z.array(z.string()).openapi({ description: "Sources waiting for a group update, in order" }),
    sources: z.record(z.string(), z.number()).openapi({ description: "Source count per state" }),
  })
  .openapi("ServerStatus");

export const Ok = z.object({ ok: z.literal(true) });
export const Groups = z
  .array(z.object({ name: z.string(), sources: z.array(z.string()) }))
  .openapi("Groups", { description: "Each group with the ids of its sources. A group exists while at least one source is in it." });
export const GraphView = z.object({}).passthrough().openapi("GraphView", {
  description:
    "Nodes with their page and best grounding passage, one edge per connected node pair (indexes into `nodes`) and hyperedge groups. `nodes` is empty when the source is not prepared or has no graph; `graphStatus` says which.",
});

const Role = z.enum(["admin", "member"]);
const StatusOfUser = z.enum(["pending", "active", "disabled"]);
const KindOfRule = z.enum(["org", "login", "email"]);
const Identity = z.object({ id: z.number().int(), login: z.string(), name: z.string().nullable(), role: Role, status: StatusOfUser });
export const Session = z.object({ accounts: z.boolean(), user: Identity.nullable(), asks: z.object({ orgs: z.boolean(), emails: z.boolean() }).optional() });
export const NewRule = z.object({ kind: KindOfRule, value: z.string() });
export const AccessRule = NewRule.extend({ id: z.number().int(), createdAt: z.string(), createdBy: z.string().nullable(), people: z.number().int(), bound: z.boolean() }).openapi("AccessRule");
export const Outsiders = z.object({ outsiders: z.enum(["pending", "refuse"]) });
export const User = Identity.extend({ createdAt: z.string(), approvedAt: z.string().nullable(), lastLoginAt: z.string().nullable(), named: z.boolean(), self: z.boolean(), rule: NewRule.nullable() }).openapi("User");
export const UpdateUser = z.object({ role: Role.optional(), status: z.enum(["active", "disabled"]).optional() });
export const KeyName = z.object({ name: z.string() });
export const Key = KeyName.extend({ id: z.number().int(), prefix: z.string(), createdAt: z.string(), lastUsedAt: z.string().nullable() }).openapi("Key");
export const AccountId = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });
export const HistoryQuery = z.object({ limit: z.string().regex(/^\d{1,4}$/).transform(Number).pipe(z.number().int().min(1).max(200)).optional().openapi({ type: "integer", minimum: 1, maximum: 200 }) });
export const HistoryEntry = z.object({ id: z.number().int(), at: z.string(), via: z.enum(["web", "mcp"]), keyName: z.string().nullable(), query: z.string(), scope: z.string().nullable(), status: z.string(), hits: z.number().int() }).openapi("Query");
