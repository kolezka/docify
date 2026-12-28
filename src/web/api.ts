// The /api routes as a Hono app. Each route is declared with zod schemas, which validate the
// request and generate the OpenAPI document served at /api/docs/openapi.json.
import { homedir } from "node:os";
import { basename, delimiter, join, resolve, sep } from "node:path";
import { existsSync, realpathSync } from "node:fs";
import { OpenAPIHono, createRoute, z, type RouteConfig } from "@hono/zod-openapi";
import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { Docify, DocifyError, effectiveGeneration, sourceRegistration, validateGroups, validateIgnorePatterns, validateLocalLimits, validateTitle, type SourceRow } from "../core/docify.ts";
import { ConfigError, describeConfig } from "../core/config.ts";
import { discoverSources, open, outline, read, scope, search, searchMany, sources, renderScope, type SourceInfo, type ScopeResult } from "../core/search.ts";
import { graphView } from "../core/graph-view.ts";
import { grepHosted } from "../core/grep-hosted.ts";
import { getGroupOverview, MAX_GROUP_SUMMARY_SOURCES, summarizeGroup } from "../core/group-summary.ts";
import { summarizeSource } from "../core/summary.ts";
import { exportStore, importStore } from "../core/backup.ts";
import { exportSourceMarkdown } from "../core/source-export.ts";
import { compressSnapshots } from "../core/compress-snapshots.ts";
import { readSnapshotFile } from "../core/snapshot-file.ts";
import { LogReadError } from "../core/logs.ts";
import { VERSION } from "../version.ts";
import { RepositoryConnectionFlow } from '../http/repository-connection-flow.ts';
import { RepositoryConnectionStore } from '../core/repository-connection-store.ts';
import { AccountStore, MAX_ACCESS_RULES, MAX_KEYS_PER_USER, MAX_ORG_RULES, MAX_QUERIES_PER_USER, type AccessRule, type KeyRow, type QueryRecord, type UserRow } from "../core/accounts.ts";
import { scopeText } from "../mcp/tools.ts";
import * as s from "./api-schemas.ts";
import { launchPrepare } from "./prepare-worker.ts";

const STATUS_BY_CODE: Record<string, number> = { invalid_input: 400, exists: 409, busy: 409, source_unknown: 404, generation_changed: 409, registration_changed: 409, summary_failed: 502, invalid_summary: 502, user_unknown: 404, key_unknown: 404, rule_unknown: 404, accounts_off: 404, conflict: 409, not_invited: 403, crawl_saved: 409, not_resumable: 409, not_pausable: 409, crawl_unreadable: 500, crawl_damaged: 500, generation_unreadable: 500, not_indexed: 409, graph_unavailable: 409, snapshot_unavailable: 500, group_unknown: 404 };
const GRAPH_OPTION = { "0": false, "1": true, auto: "auto" } as const;
// A store backup is uploaded whole; a real store is around 100 MB before compression.
export const IMPORT_MAX_BYTES = 1024 * 1024 * 1024;

const withPublicCitation = <T extends { citation: unknown }>(item: T) => ({
  ...item, citation: item.citation === null ? null : s.Citation.parse(item.citation),
});

export type Access = "admin" | "member" | "open";
export const memberView = (list: SourceInfo[]): SourceInfo[] => list.map((source) => ({
  ...source, locator: source.kind === "local" ? basename(source.locator) : source.locator,
  latest: source.latest && { ...source.latest, error: null },
}));

export function memberScope(result: ScopeResult): ScopeResult {
  const view = { ...result, project: null, pins: result.pins && { ...result.pins, file: null } };
  return { ...view, text: renderScope(view) };
}

export interface ApiDeps {
  docify: Docify;
  project: string;
  sourceRoots: string[];
  // Host, token, content type and Origin; null lets the request through.
  guard: (req: Request, bodyType: string, access: Access, allowApiToken?: boolean) => Response | null;
  repositorySession?: (req: Request) => string | null;
  accounts?: {
    store: AccountStore | null;
    actor: (req: Request) => UserRow | undefined;
    session: (req: Request) => UserRow | null;
    signOut: (req: Request) => string;
    remember: (user: UserRow, record: QueryRecord) => void;
  };
  // Lifts the idle timeout for a request that waits on a slow provider.
  noTimeout: (req: Request) => void;
}

export function withinSourceRoots(realPath: string, roots: string[]): boolean {
  return roots.some((root) => {
    try {
      const realRoot = realpathSync(root);
      return realPath === realRoot || realPath.startsWith(realRoot + sep);
    } catch {
      return false;
    }
  });
}

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

// zod failures answer like the core's own validation: invalid_input, and the body field when there is one.
function invalidInput(result: { success: boolean; error?: z.ZodError; target: string; data?: unknown }): Response | undefined {
  if (result.success) return;
  const issue = result.error!.issues[0]!;
  const top = issue.path[0];
  const key = issue.path[1];
  // A bad limit is named down to its key, as the core names it, so the form marks that input.
  const limitKey = top === "localLimits" && (key === "maxDocuments" || key === "maxTotalMb") ? `localLimits.${key}` : undefined;
  const field = result.target === "json" && typeof top === "string" ? (limitKey ?? top) : undefined;
  if (field === "ignore" || field === "graphIgnore") {
    // The core's message names the bad pattern; the forms show it next to the field.
    try {
      validateIgnorePatterns((result.data as Record<string, unknown>)[field], field);
    } catch (err) {
      if (err instanceof DocifyError) return json({ error: err.message, code: "invalid_input", field }, 400);
    }
  }
  if (field === "title" || field === "groups") {
    try {
      const value = (result.data as Record<string, unknown>)[field];
      if (field === "title") validateTitle(value);
      else validateGroups(value);
    } catch (err) {
      if (err instanceof DocifyError) return json({ error: err.message, code: "invalid_input", field }, 400);
    }
  }
  const where = issue.path.length ? `${issue.path.join(".")}: ` : result.target === "json" ? "body: " : "";
  return json({ error: `${where}${issue.message}`, code: "invalid_input", ...(field ? { field } : {}) }, 400);
}

export function createApi(deps: ApiDeps) {
  const { docify, project, sourceRoots } = deps;
  const running = new Map<string, AbortController>();
  const workers = new Map<string, Promise<void>>();
  const groupSummaries = new Map<string, { controller: AbortController; result: ReturnType<typeof summarizeGroup> }>();
  // Cancelled prepares whose saved crawl goes once the child has settled and released the lease.
  const discardAfter = new Set<string>();
  // The options each running prepare was started with; a graph-only retry is never pausable.
  const started = new Map<string, { graphOnly?: boolean }>();
  function startPrepare(id: string, options: { graph?: boolean; graphOnly?: boolean; force?: boolean; resume?: boolean; restart?: boolean; registration?: string } = {}) {
    if (running.has(id)) throw new DocifyError("busy", `${id} already has a running operation`);
    // In the parent: an error from the child arrives without its code.
    docify.assertPreparable(id, options);
    const controller = new AbortController();
    const job = launchPrepare({ id, config: docify.config, options }, controller.signal);
    running.set(id, controller);
    started.set(id, { graphOnly: options.graphOnly });
    const done = job.done.finally(() => {
      try {
        if (discardAfter.has(id)) docify.discardSavedCrawl(id);
      } catch (err) {
        docify.logs.append(id, `could not discard the saved crawl after cancel: ${err instanceof Error ? err.message : err}`, "system", "warn");
      } finally {
        discardAfter.delete(id);
        started.delete(id);
        running.delete(id);
        workers.delete(id);
      }
    });
    workers.set(id, done);
    void done.catch(err => console.error(`prepare ${id} failed: ${err.message}`));
    return job.started;
  }
  // Set while an import swaps the store files; the database is closed for that moment.
  let importing = false;

  // Group updates: sources wait here and prepare one after another. A source is queued once,
  // so one shared by two groups prepares once. In memory, like `running`: a restart drops it.
  // `registration` names the source row that was queued: an id removed and registered again (by
  // the CLI or another process) is another source, and its turn is skipped.
  type Queued = { id: string; group: string; registration: string; options: { graph: boolean; force: boolean } };
  const queue: Queued[] = [];
  let queueActive: string | null = null;
  let pumping = false;
  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length) {
        const next = queue.shift()!;
        queueActive = next.id;
        try {
          if (sourceRegistration(docify.requireSource(next.id)) !== next.registration) throw new DocifyError("source_unknown", `${next.id} was removed and registered again`);
          // The worker checks the registration again when it takes the lease: a swap after this check.
          await startPrepare(next.id, { ...next.options, registration: next.registration });
          await workers.get(next.id)?.catch(() => {});
        } catch (err) {
          // Refused when its turn came (started by hand meanwhile, a saved crawl, removed): say so and go on.
          docify.logs.append(next.id, `Group ${next.group} update skipped this source: ${err instanceof Error ? err.message : err}`, "system", "warn");
        } finally {
          queueActive = null;
        }
      }
    } finally {
      pumping = false;
    }
  }
  const queueView = () => ({ queued: queue.map((q, i) => ({ id: q.id, group: q.group, position: i + 1 })), running: queueActive });

  const fail = (err: unknown): Response => {
    if (err instanceof HTTPException) {
      // Hono's own body checks: malformed JSON (400) and a wrong media type (415).
      if (err.status === 415) return json({ error: "application/json body required", code: "unsupported" }, 415);
      return json({ error: err.status === 400 ? "invalid JSON body" : err.message, code: err.status === 400 ? "invalid_input" : "internal" }, err.status);
    }
    if (err instanceof LogReadError) return json({ error: err.message, code: "logs_unavailable" }, 500);
    if (err instanceof ConfigError) return json({ error: err.message, code: "invalid_input", field: err.field ?? null }, 400);
    if (err instanceof DocifyError) return json({ error: err.message, code: err.code, ...(err.field ? { field: err.field } : {}) }, STATUS_BY_CODE[err.code] ?? 400);
    docify.logs.append("docify", err instanceof Error ? err.message : String(err), "system", "error");
    console.error(err);
    return json({ error: String(err instanceof Error ? err.message : err), code: "internal" }, 500);
  };

  const app = new OpenAPIHono({ defaultHook: invalidInput });
  app.onError((err) => fail(err));
  app.notFound((c) => deps.guard(c.req.raw, "application/json", "admin", true) ?? new Response("not found", { status: 404 }));

  // Guards run before routing and validation, so a refused request learns nothing about the input.
  const guards = (access: Access, requiresAccounts: boolean, allowApiToken: boolean): MiddlewareHandler => async (c, next) => {
    const blocked = deps.guard(c.req.raw, c.req.path === "/api/import" ? "application/octet-stream" : "application/json", access, allowApiToken);
    if (blocked) return blocked;
    if (importing) return json({ error: "a store import is running; try again in a moment", code: "busy" }, 503);
    if (requiresAccounts && !deps.accounts?.store) throw new DocifyError("accounts_off", "accounts are not enabled on this server");
    await next();
  };

  app.openAPIRegistry.registerComponent("securitySchemes", "docifyToken", { type: "apiKey", in: "header", name: "X-Docify-Token" });

  app.openAPIRegistry.registerComponent("securitySchemes", "docifySession", { type: "apiKey", in: "cookie", name: "docify_session" });

  app.openAPIRegistry.registerComponent("securitySchemes", "docifyApiToken", { type: "http", scheme: "bearer", description: "Personal API token created under Account → API Tokens" });

  // REST routes are admin-only unless registered with member. Account management and browser
  // OAuth flows do not accept API tokens; otherwise a leaked token could create new credentials.
  const register = (access: Access, auth: "api" | "browser" | "account" = "api") => <R extends RouteConfig>(route: R, handler: (c: Context) => Response | Promise<Response>) => {
    const security = auth === "account" ? [{ docifySession: [] }] : auth === "browser" ? [{ docifyToken: [] }, { docifySession: [] }] : route.security;
    return app.openapi(createRoute({ ...route, ...(security && { security }), middleware: [guards(access, auth === "account", auth === "api")] }), handler as never);
  };
  const add = register("admin"), member = register("member"), publicRoute = register("open");
  const browserAdmin = register("admin", "browser");
  const accountAdmin = register("admin", "account"), accountMember = register("member", "account");
  const isMember = (c: Context) => deps.accounts?.actor(c.req.raw)?.role === "member";
  const valid = <T extends z.ZodType>(c: Context, target: "json" | "query" | "param", _schema: T) => (c.req.valid as (t: string) => unknown)(target) as z.output<T>;
  const sourceId = (c: Context) => valid(c, "param", s.SourceIdParam).id;
  const busyGuard = (id: string, what = "a running operation") => {
    if (running.has(id)) throw new DocifyError("busy", `${id} already has ${what}`);
  };
  const pinsView = () => ({ project, file: Docify.pinFile(project), pins: Docify.readPins(project) });

  const { DOCIFY_REPOSITORY_APP_ID: repoApp, DOCIFY_REPOSITORY_CLIENT_ID: repoClient, DOCIFY_REPOSITORY_CLIENT_SECRET: repoSecret, DOCIFY_REPOSITORY_CALLBACK_URL: repoCallback } = process.env;
  const repoFlow = repoApp && repoClient && repoSecret && repoCallback && process.env.DOCIFY_REPOSITORY_APP_PRIVATE_KEY ? new RepositoryConnectionFlow({ appId: repoApp, clientId: repoClient, clientSecret: repoSecret, redirectUri: repoCallback }) : null;
  const flowOwner = (req: Request, nonce: string) => {
    const identity = deps.repositorySession?.(req);
    if (!identity) throw new DocifyError('invalid_input', 'Administrator session required');
    return JSON.stringify([identity, nonce]);
  };
  browserAdmin({ method: 'post', path: '/api/repository-connections/start', tags: ['Repositories'], summary: 'Authorize GitHub repository access', request: { body: s.jsonBody(s.RepositoryFlowStart) }, responses: { 200: s.json(z.object({ url: z.string() }), 'Authorization URL'), ...s.errors(400) } }, c => {
    if (!repoFlow) throw new DocifyError('invalid_input', 'GitHub repository app is not configured');
    return json({ url: repoFlow.start(flowOwner(c.req.raw, valid(c, 'json', s.RepositoryFlowStart).browserNonce)) });
  });
  browserAdmin({ method: 'post', path: '/api/repository-connections/finish', tags: ['Repositories'], summary: 'Connect authorized GitHub installations', request: { body: s.jsonBody(s.RepositoryFlowFinish) }, responses: { 200: s.json(s.Ok, 'Connected'), ...s.errors(400) } }, async c => {
    if (!repoFlow || !repoApp) throw new DocifyError('invalid_input', 'GitHub repository app is not configured');
    const { browserNonce, state, code } = valid(c, 'json', s.RepositoryFlowFinish);
    const entries = await repoFlow.finish(flowOwner(c.req.raw, browserNonce), state, code);
    const denied = deps.guard(c.req.raw, 'application/json', 'admin');
    if (denied) return denied;
    if (!entries.length) throw new DocifyError('invalid_input', 'No active installation. Install the repository app on the selected repositories first.');
    const connections = new RepositoryConnectionStore(docify.config.home);
    try { for (const entry of entries) connections.connect(repoApp, entry); } finally { connections.close(); }
    return json({ ok: true });
  });
  add({ method: 'get', path: '/api/repository-connections', tags: ['Repositories'], summary: 'List connected GitHub installations', responses: { 200: s.json(s.RepositoryConnections, 'Connections'), ...s.errors() } }, () => {
    const appId = process.env.DOCIFY_REPOSITORY_APP_ID;
    if (!appId) return json({ connections: [] });
    const connections = new RepositoryConnectionStore(docify.config.home);
    try { return json({ connections: connections.list(appId) }); } finally { connections.close(); }
  });
  add({ method: 'delete', path: '/api/repository-connections/{key}', tags: ['Repositories'], summary: 'Disconnect a GitHub installation', request: { params: s.ConnectionKeyParam }, responses: { 200: s.json(s.Ok, 'Disconnected'), ...s.errors(400, 404) } }, c => {
    const key = valid(c, 'param', s.ConnectionKeyParam).key;
    const connections = new RepositoryConnectionStore(docify.config.home);
    try {
      if (!connections.get(process.env.DOCIFY_REPOSITORY_APP_ID ?? '', key)) return json({ error: 'Unknown connection', code: 'not_found' }, 404);
      connections.disconnect(key);
      return json({ ok: true });
    } finally { connections.close(); }
  });
  add({ method: 'put', path: '/api/sources/{id}/repository-connection', tags: ['Repositories'], summary: 'Assign or clear a GitHub connection', request: { params: s.SourceIdParam, body: s.jsonBody(s.RepositoryAssignment) }, responses: { 200: s.json(s.Ok, 'Assignment saved'), ...s.errors(400, 404, 409) } }, c => {
    const id = sourceId(c);
    busyGuard(id);
    docify.assignRepositoryConnection(id, valid(c, 'json', s.RepositoryAssignment).connection);
    return json({ ok: true });
  });

  // ---- Accounts ----
  const store = deps.accounts?.store;
  const actorOf = (c: Context) => deps.accounts?.actor(c.req.raw);
  const ruleView = (r: AccessRule) => ({ id: r.id, kind: r.kind, value: r.value, createdAt: r.created_at, createdBy: r.created_by, people: r.people, bound: r.bound });
  const userView = (u: UserRow, self?: UserRow) => {
    const rule = u.rule_id === null ? null : store!.getRule(u.rule_id);
    return {
      id: u.id,
      login: u.login,
      name: u.name,
      role: u.role,
      status: u.status,
      createdAt: u.created_at,
      approvedAt: u.approved_at,
      lastLoginAt: u.last_login_at,
      named: store!.isNamedAdmin(u),
      self: self?.id === u.id,
      // The access-list entry that let this person in; null when an administrator approved them.
      rule: rule && { kind: rule.kind, value: rule.value },
    };
  };

  const requireStore = () => {
    if (!store) throw new DocifyError("accounts_off", "accounts are not enabled on this server");
    return store;
  };
  const accountId = (c: Context, code: string, message: string) => {
    const { id } = valid(c, "param", s.AccountId);
    if (!/^\d{1,15}$/.test(id)) throw new DocifyError(code, message);
    return Number(id);
  };
  const me = (c: Context) => {
    const accountStore = requireStore();
    const user = actorOf(c);
    if (!user) throw new DocifyError("accounts_off", "accounts are not enabled on this server");
    return { accountStore, user };
  };
  const keyView = (k: KeyRow) => ({ id: k.id, name: k.name, prefix: k.prefix, createdAt: k.created_at, lastUsedAt: k.last_used_at });

  publicRoute(
    { method: "get", path: "/api/session", tags: ["Accounts"], summary: "Who is signed in", description: "Needs no token or session. `accounts` says whether GitHub sign-in is on; `user` is null when nobody is signed in. With accounts on, `asks` says what sign-in will ask GitHub for beyond the public profile, which depends on the access list.", security: [], responses: { 200: s.json(s.Session, "Who is signed in"), ...s.errors() } },
    (c) => {
      const user = deps.accounts?.session(c.req.raw) ?? null;
      const session = { accounts: !!store, user: user && { id: user.id, login: user.login, name: user.name, role: user.role, status: user.status } };
      if (!store) return json(session);
      // The sign-in page says what GitHub will be asked for before the person goes there.
      const needs = store.accessNeeds();
      return json({ ...session, asks: { orgs: needs.orgs.length > 0, emails: needs.emails } });
    },
  );
  publicRoute(
    { method: "delete", path: "/api/session", tags: ["Accounts"], summary: "Sign out", security: [], responses: { 200: s.json(s.Ok, "Sign out"), ...s.errors(409, 415) } },
    (c) => {
      if (!deps.accounts) return json({ ok: true });
      const expired = deps.accounts.signOut(c.req.raw);
      return Response.json({ ok: true }, { headers: { "set-cookie": expired, "cache-control": "no-store" } });
    },
  );
  accountAdmin(
    { method: "get", path: "/api/users", tags: ["Accounts"], summary: "List accounts", description: "Administrators only. Accounts waiting for approval come first. 404 when GitHub sign-in is off.", responses: { 200: s.json(z.object({ users: z.array(s.User) }), "List accounts"), ...s.errors(404) } },
    (c) => json({ users: requireStore().listUsers().map((u) => userView(u, actorOf(c))) }),
  );
  accountAdmin(
    { method: "patch", path: "/api/users/{id}", tags: ["Accounts"], summary: "Approve, disable or change the role of an account", description: "Administrators only. `status: active` approves a pending account or re-enables a disabled one; `disabled` also ends the person's sessions, MCP keys and API tokens. Promoting a member revokes their API tokens so they cannot gain administrator access. Your own account and accounts named in DOCIFY_ADMINS are refused with 409.", request: { params: s.AccountId, body: s.jsonBody(s.UpdateUser) }, responses: { 200: s.json(s.User, "Approve, disable or change the role of an account"), ...s.errors(404, 400, 409, 415) } },
    (c) => {
      const accountStore = requireStore();
      const b = valid(c, "json", s.UpdateUser);
      const actor = actorOf(c);
      const user = accountStore.updateUser(accountId(c, "user_unknown", "unknown user"), { role: b.role, status: b.status }, actor?.id ?? null);
      docify.logs.append("accounts", `${actor?.login ?? "?"} set ${user.login} to ${user.role}, ${user.status}`);
      return json(userView(user, actor));
    },
  );
  accountAdmin(
    { method: "delete", path: "/api/users/{id}", tags: ["Accounts"], summary: "Remove an account", description: "Administrators only. If the person signs in again, the access list decides whether they get in, wait or are refused.", request: { params: s.AccountId }, responses: { 200: s.json(s.Ok, "Remove an account"), ...s.errors(404, 409, 415) } },
    (c) => {
      const accountStore = requireStore();
      const actor = actorOf(c);
      const user = accountStore.removeUser(accountId(c, "user_unknown", "unknown user"), actor?.id ?? null);
      docify.logs.append("accounts", `${actor?.login ?? "?"} removed ${user.login}`);
      return json({ ok: true });
    },
  );
  accountAdmin(
    { method: "get", path: "/api/access", tags: ["Accounts"], summary: "Read the access list", description: "Administrators only. `rules` are the entries; `outsiders` says what happens to a person who matches none: `pending` (waits for approval) or `refuse` (gets no account). 404 when GitHub sign-in is off.", responses: { 200: s.json(s.Outsiders.extend({ rules: z.array(s.AccessRule), maxOrgs: z.number(), maxRules: z.number() }), "Read the access list"), ...s.errors(404) } },
    (c) => {
      const accountStore = requireStore();
      return json({ outsiders: accountStore.outsiders, rules: accountStore.listRules().map(ruleView), maxOrgs: MAX_ORG_RULES, maxRules: MAX_ACCESS_RULES });
    },
  );
  accountAdmin(
    { method: "put", path: "/api/access", tags: ["Accounts"], summary: "Set the policy for outsiders", description: "Administrators only. Accounts that already exist are not changed.", request: { body: s.jsonBody(s.Outsiders) }, responses: { 200: s.json(s.Outsiders, "Set the policy for outsiders"), ...s.errors(404, 400, 409, 415) } },
    (c) => {
      const accountStore = requireStore();
      const outsiders = accountStore.setOutsiders(valid(c, "json", s.Outsiders).outsiders);
      docify.logs.append("accounts", `${actorOf(c)?.login ?? "?"} set people outside the access list to ${outsiders === "refuse" ? "be refused" : "wait for approval"}`);
      return json({ outsiders });
    },
  );
  accountAdmin(
    { method: "post", path: "/api/access/rules", tags: ["Accounts"], summary: "Add an access rule", description: "Administrators only. A person who matches gets in as a member at their next sign-in. An organization or email entry makes sign-in ask GitHub for the `read:org` or `user:email` scope. A refused value is reported with `field: value`.", request: { body: s.jsonBody(s.NewRule) }, responses: { 201: s.json(s.AccessRule, "Add an access rule"), ...s.errors(404, 400, 409, 415) } },
    (c) => {
      const accountStore = requireStore();
      const b = valid(c, "json", s.NewRule);
      const actor = actorOf(c);
      const rule = accountStore.addRule(b.kind, b.value, actor?.login ?? null);
      docify.logs.append("accounts", `${actor?.login ?? "?"} added ${rule.kind} ${rule.value} to the access list`);
      return json(ruleView(rule), 201);
    },
  );
  accountAdmin(
    { method: "delete", path: "/api/access/rules/{id}", tags: ["Accounts"], summary: "Remove an access rule", description: "Administrators only. The people it let in are signed out, lose their MCP keys and API tokens, and wait for approval; `suspended` lists their logins. Accounts approved by hand stay. An entry that lets the caller in is refused with 409.", request: { params: s.AccountId }, responses: { 200: s.json(s.Ok.extend({ suspended: z.array(z.string()) }), "Remove an access rule"), ...s.errors(404, 409, 415) } },
    (c) => {
      const accountStore = requireStore();
      const actor = actorOf(c);
      const { rule, suspended } = accountStore.removeRule(accountId(c, "rule_unknown", "unknown access rule"), actor?.id ?? null);
      docify.logs.append("accounts", `${actor?.login ?? "?"} removed ${rule.kind} ${rule.value} from the access list${suspended.length ? `; waiting again: ${suspended.join(", ")}` : ""}`);
      return json({ ok: true, suspended });
    },
  );
  accountMember(
    { method: "get", path: "/api/me/keys", tags: ["Accounts"], summary: "List your MCP keys", description: "Any approved account. Only the caller's own keys; the key itself is never returned here. 404 when GitHub sign-in is off.", responses: { 200: s.json(z.object({ keys: z.array(s.Key), max: z.number() }), "List your MCP keys"), ...s.errors(404) } },
    (c) => {
      const { accountStore, user } = me(c);
      return json({ keys: accountStore.listKeys(user.id).map(keyView), max: MAX_KEYS_PER_USER });
    },
  );
  accountMember(
    { method: "post", path: "/api/me/keys", tags: ["Accounts"], summary: "Create an MCP key (token shown once)", description: "Any approved account. `token` is the key for `/mcp` (`Authorization: Bearer <token>`); this is the only response that carries it, the server keeps its SHA-256 hash. Names are unique per person, at most ten keys.", request: { body: s.jsonBody(s.KeyName) }, responses: { 201: s.json(z.object({ key: s.Key, token: z.string() }), "Create an MCP key (token shown once)"), ...s.errors(404, 400, 409, 415) } },
    (c) => {
      const { accountStore, user } = me(c);
      const { key, token } = accountStore.createKey(user.id, valid(c, "json", s.KeyName).name);
      docify.logs.append("accounts", `${user.login} created the MCP key "${key.name}"`);
      // The only answer that ever carries the key.
      return json({ key: keyView(key), token }, 201);
    },
  );
  accountMember(
    { method: "delete", path: "/api/me/keys/{id}", tags: ["Accounts"], summary: "Revoke your MCP key", description: "The key stops working at once. Another person's key answers 404.", request: { params: s.AccountId }, responses: { 200: s.json(s.Ok, "Revoke your MCP key"), ...s.errors(404, 409, 415) } },
    (c) => {
      const { accountStore, user } = me(c);
      const key = accountStore.revokeKey(user.id, accountId(c, "key_unknown", "unknown key"));
      docify.logs.append("accounts", `${user.login} revoked the MCP key "${key.name}"`);
      return json({ ok: true });
    },
  );
  accountMember(
    { method: "get", path: "/api/me/api-tokens", tags: ["Accounts"], summary: "List your API tokens", description: "Requires an approved account's browser session. Only shows your own tokens, without the secret.", responses: { 200: s.json(z.object({ keys: z.array(s.Key), max: z.number() }), "List your API tokens"), ...s.errors(404) } },
    (c) => {
      const { accountStore, user } = me(c);
      return json({ keys: accountStore.listKeys(user.id, "api").map(keyView), max: MAX_KEYS_PER_USER });
    },
  );
  accountMember(
    { method: "post", path: "/api/me/api-tokens", tags: ["Accounts"], summary: "Create an API token (shown once)", description: "Requires an approved account's browser session. The token has no expiry. Use it as `Authorization: Bearer <token>` on the REST API, not on `/mcp`. This is the only response that includes the secret. Names are unique per person, at most ten API tokens.", request: { body: s.jsonBody(s.KeyName) }, responses: { 201: s.json(z.object({ key: s.Key, token: z.string() }), "Create an API token"), ...s.errors(404, 400, 409, 415) } },
    (c) => {
      const { accountStore, user } = me(c);
      const { key, token } = accountStore.createKey(user.id, valid(c, "json", s.KeyName).name, "api");
      docify.logs.append("accounts", `${user.login} created API token ${key.id}`);
      return json({ key: keyView(key), token }, 201);
    },
  );
  accountMember(
    { method: "delete", path: "/api/me/api-tokens/{id}", tags: ["Accounts"], summary: "Revoke your API token", description: "Requires an approved account's browser session. The token stops working at once. Another person's token answers 404.", request: { params: s.AccountId }, responses: { 200: s.json(s.Ok, "Revoke your API token"), ...s.errors(404, 415) } },
    (c) => {
      const { accountStore, user } = me(c);
      const key = accountStore.revokeKey(user.id, accountId(c, "key_unknown", "unknown key"), "api");
      docify.logs.append("accounts", `${user.login} revoked API token ${key.id}`);
      return json({ ok: true });
    },
  );
  accountMember(
    { method: "get", path: "/api/me/queries", tags: ["Accounts"], summary: "Read your recent searches", description: "Any approved account. The caller's own searches from the page and through their keys, newest first: the query and its outcome, not the passages. The newest `kept` are stored.", request: { query: s.HistoryQuery }, responses: { 200: s.json(z.object({ queries: z.array(s.HistoryEntry), kept: z.number() }), "Read your recent searches"), ...s.errors(404, 400) } },
    (c) => {
      const { accountStore, user } = me(c);
      const queries = accountStore.listQueries(user.id, valid(c, "query", s.HistoryQuery).limit);
      return json({
        queries: queries.map((q) => ({ id: q.id, at: q.at, via: q.via, keyName: q.key_name, query: q.query, scope: q.scope, status: q.status, hits: q.hits })),
        kept: MAX_QUERIES_PER_USER,
      });
    },
  );
  accountMember(
    { method: "delete", path: "/api/me/queries", tags: ["Accounts"], summary: "Clear your search history", responses: { 200: s.json(s.Ok.extend({ removed: z.number() }), "Clear your search history"), ...s.errors(404, 409, 415) } },
    (c) => {
      const { accountStore, user } = me(c);
      return json({ ok: true, removed: accountStore.clearQueries(user.id) });
    },
  );

  // ---- Server ----
  add(
    { method: "get", path: "/api/status", tags: ["Server"], summary: "Server and store status", responses: { 200: s.json(s.ServerStatus, "Version, store, running operations and source counts by state"), ...s.errors() } },
    () => {
      const counts: Record<string, number> = {};
      for (const source of sources(docify)) counts[source.state] = (counts[source.state] ?? 0) + 1;
      return json({ version: VERSION, home: docify.config.home, project, importing, running: [...running.keys()], queued: queue.map((q) => q.id), sources: counts });
    },
  );
  add(
    { method: "get", path: "/api/logs", tags: ["Server"], summary: "Read log lines", description: "Lines in sequence order; pass the returned cursor as `after` to poll for new ones.", request: { query: s.LogsQuery }, responses: { 200: s.json(s.LogPage, "Log lines after the cursor"), ...s.errors(400, 500) } },
    (c) => {
      const q = valid(c, "query", s.LogsQuery);
      return json(docify.logs.read(q.after ?? 0, q.limit ?? 1000, q.tail ? Number.MAX_SAFE_INTEGER : q.before, { source: q.source, level: q.level, q: q.q, kind: q.kind }));
    },
  );
  add(
    {
      method: "get",
      path: "/api/logs/{seq}/response",
      tags: ["Server"],
      summary: "Read the response of an agent request",
      description: "The exact text an MCP tool returned, for a log entry with `hasResponse`. Kept for the newest 500 agent entries, at most 64 KiB each. 404 for any other entry.",
      request: { params: s.LogSeqParam },
      responses: { 200: s.json(s.LogResponse, "The response text"), ...s.errors(400, 404, 500) },
    },
    (c) => {
      const stored = docify.logs.readResponse(Number(valid(c, "param", s.LogSeqParam).seq));
      if (!stored) return json({ error: "no stored response for this log entry", code: "not_found" }, 404);
      return json(stored);
    },
  );
  add(
    { method: "get", path: "/api/config", tags: ["Settings"], summary: "Read the settings", responses: { 200: s.json(s.ConfigView, "Values, defaults and which keys config.json sets"), ...s.errors() } },
    () => json(describeConfig(docify.config, process.env, docify.qmdRerankUrl)),
  );
  add(
    {
      method: "put",
      path: "/api/config",
      tags: ["Settings"],
      summary: "Change settings",
      description: "Writes only the given known keys to config.json and applies them without a restart. `graphifyBin`, `modelsDir` and `home` are read-only. Refused while a source operation runs.",
      request: { body: s.jsonBody(s.ConfigPatch) },
      responses: { 200: s.json(s.ConfigView, "The settings after the change"), ...s.errors(400, 409, 415) },
    },
    (c) => {
      const patch = valid(c, "json", s.ConfigPatch);
      if (groupSummaries.size) throw new DocifyError("busy", "cannot change settings while summarizing a group");
      for (const id of running.keys()) if (!workers.has(id)) throw new DocifyError("busy", `cannot change settings while summarizing ${id}`);
      docify.saveConfig(patch);
      return json(describeConfig(docify.config, process.env, docify.qmdRerankUrl));
    },
  );
  member(
    { method: "get", path: "/api/pins", tags: ["Settings"], summary: "Read project pins", description: "The nearest `.docify.json` above the directory `docify serve` started in.", responses: { 200: s.json(s.Pins, "Pins"), ...s.errors(400) } },
    (c) => json(isMember(c) ? { ...pinsView(), project: null, file: null } : pinsView()),
  );
  add(
    { method: "put", path: "/api/pins", tags: ["Settings"], summary: "Set or remove a version pin", request: { body: s.jsonBody(s.PinBody) }, responses: { 200: s.json(s.Pins, "Pins after the change"), ...s.errors(400, 415) } },
    (c) => {
      const b = valid(c, "json", s.PinBody);
      Docify.setPin(project, b.library, str(b.version) ?? null);
      return json(pinsView());
    },
  );

  // ---- Sources ----
  member(
    { method: "get", path: "/api/groups", tags: ["Sources"], summary: "List source groups", description: "Pass a group name in `groups` to search or scope all its sources.", responses: { 200: s.json(s.Groups, "Groups"), ...s.errors() } },
    () => json(docify.listGroups()),
  );
  const groupName = (c: Context) => valid(c, "param", s.GroupParam).name;
  member(
    { method: "get", path: "/api/groups/{name}", tags: ["Sources"], summary: "Read a source group", description: "Lists members and any current saved summary without contacting the model provider.", request: { params: s.GroupParam }, responses: { 200: s.json(s.GroupOverview, "The source group"), ...s.errors(400, 404) } },
    (c) => json(getGroupOverview(docify, groupName(c))),
  );
  add(
    {
      method: "post", path: "/api/groups/{name}/summary", tags: ["Operations"], summary: "Generate the group summary",
      description: `Sends a bounded sample from every prepared member to the configured OpenAI-compatible graph provider, up to ${MAX_GROUP_SUMMARY_SOURCES} prepared sources. Unprepared sources are not included. Returns the current saved summary unless force is set.`,
      request: { params: s.GroupParam, body: s.jsonBody(s.SummaryBody) },
      responses: { 200: s.json(s.GroupOverview, "The group with its saved summary"), ...s.errors(400, 404, 409, 415, 502) },
    },
    async (c) => {
      const [name] = validateGroups([groupName(c)]);
      const { force } = valid(c, "json", s.SummaryBody);
      if (groupSummaries.has(name!)) throw new DocifyError("busy", `group ${name} is already being summarized`);
      const controller = new AbortController();
      deps.noTimeout(c.req.raw);
      const result = summarizeGroup(docify, name!, { force, signal: AbortSignal.any([controller.signal, c.req.raw.signal]) });
      groupSummaries.set(name!, { controller, result });
      try { return json(await result); }
      finally { groupSummaries.delete(name!); }
    },
  );
  const membersOf = (name: string) => {
    const group = docify.listGroups().find((g) => g.name === name.trim().toLowerCase());
    if (!group) throw new DocifyError("group_unknown", `no source is in group ${name}`);
    return group;
  };
  add(
    {
      method: "post",
      path: "/api/groups/{name}/prepare",
      tags: ["Operations"],
      summary: "Update every source of a group",
      description: "Queues the group's sources to prepare one after another and answers at once with each source's outcome. A source is refused with the code a single prepare would give (busy, crawl_saved, ...). A source queued by an earlier group update is skipped, so a source in two groups prepares once. With `retryFailed`, only sources whose last prepare failed are queued. Follow progress through the source list and `/api/queue`. Removing a source drops it from the queue; a source removed elsewhere and registered again under the same id is skipped at its turn. Renaming the group relabels its waiting entries; removing the group or a source's membership leaves them waiting (remove one with `DELETE /api/queue/{id}`).",
      request: { params: s.GroupParam, body: s.jsonBody(s.GroupPrepareBody) },
      responses: { 202: s.json(s.GroupPrepareResult, "Outcome per source"), ...s.errors(400, 404, 415) },
    },
    (c) => {
      const b = valid(c, "json", s.GroupPrepareBody);
      const group = membersOf(groupName(c));
      if (importing) throw new DocifyError("busy", "a store import is running");
      const states = new Map(sources(docify).map((x) => [x.id, x.state]));
      const outcomes = group.sources.map((id) => {
        if (b.retryFailed && !["failed", "stale"].includes(states.get(id) ?? "")) return { id, outcome: "skipped" as const, code: "not_failed", error: `${id} did not fail its last prepare` };
        if (queue.some((q) => q.id === id)) return { id, outcome: "skipped" as const, code: "queued", error: `${id} is already waiting in the queue` };
        try {
          if (running.has(id)) throw new DocifyError("busy", `${id} already has a running operation`);
          docify.assertPreparable(id, {});
        } catch (err) {
          if (!(err instanceof DocifyError)) throw err;
          return { id, outcome: "refused" as const, code: err.code, error: err.message };
        }
        queue.push({ id, group: group.name, registration: sourceRegistration(docify.requireSource(id)), options: { graph: b.graph, force: b.force } });
        return { id, outcome: "queued" as const, position: queue.length };
      });
      const queued = outcomes.filter((o) => o.outcome === "queued").length;
      if (queued) docify.logs.append("docify", `Group ${group.name} update queued ${queued} of ${group.sources.length} sources${b.retryFailed ? " (failed only)" : ""}`);
      void pump();
      return json({ group: group.name, sources: outcomes }, 202);
    },
  );
  add(
    { method: "get", path: "/api/queue", tags: ["Operations"], summary: "Read the prepare queue", description: "Sources waiting for a group update, in the order they will prepare.", responses: { 200: s.json(s.QueueView, "Waiting sources"), ...s.errors() } },
    () => json(queueView()),
  );
  add(
    { method: "delete", path: "/api/queue/{id}", tags: ["Operations"], summary: "Remove a source from the queue", description: "Only a waiting source; a running prepare is stopped with cancel.", request: { params: s.SourceIdParam }, responses: { 200: s.json(s.QueueView, "The queue after the change"), ...s.errors(404, 415) } },
    (c) => {
      const id = sourceId(c);
      const at = queue.findIndex((q) => q.id === id);
      if (at < 0) return json({ error: `${id} is not waiting in the queue`, code: "not_queued" }, 404);
      queue.splice(at, 1);
      return json(queueView());
    },
  );
  add(
    {
      method: "post",
      path: "/api/groups/{name}/rename",
      tags: ["Sources"],
      summary: "Rename a group",
      description: "Renames the group on every member source in one transaction. Renaming onto an existing group merges the two.",
      request: { params: s.GroupParam, body: s.jsonBody(z.object({ name: z.string() }).strict()) },
      responses: { 200: s.json(z.object({ name: z.string(), sources: z.array(z.string()) }), "The group after the change"), ...s.errors(400, 404, 415) },
    },
    (c) => {
      const [from] = validateGroups([groupName(c)]);
      const renamed = docify.renameGroup(from!, (c.req.valid as (t: string) => { name: string })("json").name);
      for (const q of queue) if (q.group === from) q.group = renamed.name;
      return json(renamed);
    },
  );
  add(
    {
      method: "delete",
      path: "/api/groups/{name}",
      tags: ["Sources"],
      summary: "Remove a group",
      description: "Drops the group label from every member source in one transaction. No source is removed.",
      request: { params: s.GroupParam },
      responses: { 200: s.json(z.object({ name: z.string(), sources: z.array(z.string()) }), "The former members"), ...s.errors(400, 404, 415) },
    },
    (c) => json(docify.removeGroup(groupName(c))),
  );
  member(
    {
      method: "get",
      path: "/api/sources",
      tags: ["Sources"],
      summary: "List or find sources",
      description: "Every registered source with its state, settings, summary and generations. With `query`, only sources whose identity or saved summary matches, best first.",
      request: { query: s.SourcesQuery },
      responses: { 200: s.json(z.array(s.SourceInfo), "Sources"), ...s.errors(400) },
    },
    (c) => {
      const { query } = valid(c, "query", s.SourcesQuery);
      if (query !== undefined) return json(discoverSources(docify, query, isMember(c) ? memberView : undefined));
      const list = sources(docify);
      if (isMember(c)) return json(memberView(list));
      for (const source of list) {
        if (source.kind === 'git') source.repositoryConnection = JSON.parse(docify.requireSource(source.id).options).repositoryConnection ?? null;
      }
      return json(list);
    },
  );
  add(
    {
      method: "post",
      path: "/api/sources",
      tags: ["Sources"],
      summary: "Register a source",
      description: "Registers a local directory (inside `DOCIFY_SOURCE_ROOTS`, default the home directory) or a URL. Nothing is fetched until it is prepared.",
      request: { body: s.jsonBody(s.AddSourceBody) },
      responses: { 201: s.json(z.object({ id: z.string() }).passthrough(), "The new source row"), ...s.errors(400, 409, 415) },
    },
    (c) => {
      const b = valid(c, "json", s.AddSourceBody);
      const version = str(b.version) ?? null;
      const labels = { title: b.title === undefined ? undefined : validateTitle(b.title), groups: b.groups === undefined ? undefined : validateGroups(b.groups) };
      if (b.kind === "local") {
        if (b.crawlProvider !== undefined || b.crawl !== undefined) throw new DocifyError("invalid_input", "crawler settings are only valid for URL sources");
        // The API may only register paths inside DOCIFY_SOURCE_ROOTS.
        let real: string;
        try {
          real = realpathSync(resolve(b.locator.replace(/^~(?=$|\/)/, homedir())));
        } catch {
          throw new DocifyError("invalid_input", `path does not exist: ${b.locator}`);
        }
        if (!withinSourceRoots(real, sourceRoots)) throw new DocifyError("invalid_input", `local sources must be inside DOCIFY_SOURCE_ROOTS (${sourceRoots.join(delimiter)})`);
        return json(docify.addSource({ library: b.library, repositoryConnection: b.repositoryConnection, version, kind: "local", locator: real, ignore: b.ignore, graphIgnore: b.graphIgnore, includeCode: b.includeCode, localLimits: b.localLimits, ...labels }), 201);
      }
      return json(docify.addSource({ library: b.library, repositoryConnection: b.repositoryConnection, version, kind: b.kind, locator: b.locator, crawlProvider: b.crawlProvider, crawl: b.crawl as never, ignore: b.ignore, graphIgnore: b.graphIgnore, includeCode: b.includeCode, localLimits: b.localLimits, ...labels }), 201);
    },
  );
  member(
    { method: "get", path: "/api/sources/{id}", tags: ["Sources"], summary: "Read one source", request: { params: s.SourceIdParam }, responses: { 200: s.json(s.SourceInfo, "The source"), ...s.errors(404) } },
    (c) => {
      const id = sourceId(c);
      docify.requireSource(id);
      const source = sources(docify).find((source) => source.id === id)!;
      return json(isMember(c) ? memberView([source])[0] : source);
    },
  );
  add(
    {
      method: "patch",
      path: "/api/sources/{id}",
      tags: ["Sources"],
      summary: "Change title, groups, refresh schedule, crawler settings, ignore patterns or local limits",
      description: "Every value is checked before anything is written, so a bad one leaves the whole request unapplied. Crawler settings and ignore patterns take effect on the next prepare; title and groups at once, also while the source prepares. The id never changes.",
      request: { params: s.SourceIdParam, body: s.jsonBody(s.PatchSourceBody) },
      responses: { 200: s.json(s.Ok, "Saved"), ...s.errors(400, 404, 415) },
    },
    (c) => {
      const id = sourceId(c);
      const b = valid(c, "json", s.PatchSourceBody);
      const crawler = b.crawlProvider !== undefined || b.crawl4ai !== undefined || b.crawl !== undefined;
      const ignoring = b.ignore !== undefined || b.graphIgnore !== undefined || b.includeCode !== undefined;
      const labelling = b.title !== undefined || b.groups !== undefined;
      if (!crawler && !ignoring && !labelling && b.localLimits === undefined && b.refreshCron === undefined) throw new DocifyError("invalid_input", "a source setting is required");
      // Checked before anything is written, so a bad value cannot leave half of the request applied.
      for (const name of ["ignore", "graphIgnore"] as const) {
        if (b[name] !== undefined && b[name] !== null) validateIgnorePatterns(b[name], name);
      }
      if (b.title !== undefined) validateTitle(b.title);
      if (b.groups !== undefined) validateGroups(b.groups);
      if (b.localLimits !== undefined && b.localLimits !== null) validateLocalLimits(b.localLimits);
      docify.db.transaction(() => {
        if (b.refreshCron !== undefined) docify.setRefreshCron(id, b.refreshCron);
        if (labelling) docify.updateSourceLabels(id, { title: b.title, groups: b.groups });
        if (crawler) docify.updateSourceCrawler(id, b.crawlProvider, b.crawl4ai, b.crawl);
        if (ignoring) docify.updateSourceIgnore(id, { ignore: b.ignore, graphIgnore: b.graphIgnore, includeCode: b.includeCode });
        if (b.localLimits !== undefined) docify.updateSourceLocalLimits(id, b.localLimits);
      }).immediate();
      return json({ ok: true });
    },
  );
  add(
    { method: "delete", path: "/api/sources/{id}", tags: ["Sources"], summary: "Remove a source", description: "Deletes the source, its generations and snapshots, and drops it from the prepare queue. Refused while it prepares or summarizes.", request: { params: s.SourceIdParam }, responses: { 200: s.json(s.Ok, "Removed"), ...s.errors(404, 409, 415) } },
    (c) => {
      const id = sourceId(c);
      busyGuard(id);
      docify.removeSource(id);
      for (let at = queue.findIndex((q) => q.id === id); at >= 0; at = queue.findIndex((q) => q.id === id)) queue.splice(at, 1);
      return json({ ok: true });
    },
  );
  add(
    {
      method: "get",
      path: "/api/sources/{id}/generations",
      tags: ["Sources"],
      summary: "List generations",
      description: "Every kept generation, newest first. A staging generation whose writer died reads as failed, as after recovery. A generation whose stored stats are not a JSON object has `stats: null` and `statsError: \"unreadable\"`; the other rows are unaffected.",
      request: { params: s.SourceIdParam },
      responses: { 200: s.json(z.object({ source: z.string(), activeGeneration: z.number().nullable(), generations: z.array(s.Generation) }), "Generations"), ...s.errors(404) },
    },
    (c) => {
      const id = sourceId(c);
      return json(
        docify.db.transaction(() => {
          const source = docify.requireSource(id);
          const generations = docify.generations(id).map((row) => {
            const gen = effectiveGeneration(row, source);
            // One damaged row must not hide the others, nor read as a generation with no counts.
            let stats: Record<string, unknown> | null = null;
            try {
              const parsed: unknown = JSON.parse(gen.stats);
              if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) stats = parsed as Record<string, unknown>;
            } catch {}
            return {
              id: gen.id,
              status: gen.status,
              phase: gen.phase,
              progress: gen.progress,
              error: gen.error,
              startedAt: gen.started_at,
              finishedAt: gen.finished_at,
              downloadedAt: gen.downloaded_at,
              snapshotHash: gen.snapshot_hash,
              embeddingModel: gen.embedding_model,
              embeddingDims: gen.embedding_dims,
              graphStatus: gen.graph_status,
              stats,
              statsError: stats ? null : ("unreadable" as const),
            };
          });
          return { source: id, activeGeneration: source.active_generation ?? null, generations };
        })(),
      );
    },
  );
  member(
    {
      method: "get",
      path: "/api/sources/{id}/documents",
      tags: ["Sources"],
      summary: "List document paths",
      description: "Paths of the active generation's documents, sorted. Empty when the source is not prepared. `documents` adds each one's passage count and `inGraph`: false when the model extracted nothing from it (`stats.graphMissing`), when `graphIgnore` kept it out, and for every document when the generation has no graph (`graphStatus`). 500 `generation_unreadable` when the generation's stored stats cannot be read, rather than a guess.",
      request: { params: s.SourceIdParam },
      responses: {
        200: s.json(
          z.object({
            source: z.string(),
            generation: z.number().nullable(),
            graphStatus: z.string().nullable(),
            paths: z.array(z.string()),
            documents: z.array(z.object({ path: z.string(), passages: z.number(), inGraph: z.boolean() })),
          }),
          "Document paths",
        ),
        ...s.errors(404, 500),
      },
    },
    (c) => {
      const id = sourceId(c);
      return json(
        docify.db.transaction(() => {
          const source = docify.requireSource(id);
          const generation = source.active_generation ? docify.getGeneration(source.active_generation) : null;
          if (!generation || generation.status !== "active") return { source: source.id, generation: null, graphStatus: null, paths: [], documents: [] };
          const rows = docify.db.query<{ path: string; passages: number; nodes: number }, [number]>(
            `SELECT d.path,
               (SELECT COUNT(*) FROM passages p WHERE p.document_id = d.id) AS passages,
               EXISTS (SELECT 1 FROM graph_nodes n WHERE n.generation_id = d.generation_id AND n.document_id = d.id) AS nodes
             FROM documents d WHERE d.generation_id = ? ORDER BY d.path`,
          ).all(generation.id);
          // Every document passed to the graph gets a document node of its own, so a node alone is not
          // enough: graphMissing names those the model extracted nothing from. graphIgnore documents and a
          // generation without a graph have no node at all.
          // Unreadable stats are an error like crawl_unreadable: guessing would report a document in the graph.
          const unreadable = () => new DocifyError("generation_unreadable", `the stats of generation ${generation.id} of ${source.id} cannot be read`);
          let stats: unknown;
          try { stats = JSON.parse(generation.stats); } catch { throw unreadable(); }
          if (!stats || typeof stats !== "object" || Array.isArray(stats)) throw unreadable();
          const listed = (stats as { graphMissing?: unknown }).graphMissing;
          if (listed !== undefined && !(Array.isArray(listed) && listed.every((p) => typeof p === "string"))) throw unreadable();
          const missing = new Set<string>(listed ?? []);
          return {
            source: source.id,
            generation: generation.id,
            graphStatus: generation.graph_status,
            paths: rows.map((row) => row.path),
            documents: rows.map((row) => ({ path: row.path, passages: row.passages, inGraph: row.nodes === 1 && !missing.has(row.path) })),
          };
        })(),
      );
    },
  );
  member(
    { method: "get", path: "/api/sources/{id}/graph", tags: ["Sources"], summary: "Read the knowledge graph", request: { params: s.SourceIdParam }, responses: { 200: s.json(s.GraphView, "Graph of the active generation"), ...s.errors(404) } },
    (c) => json(graphView(docify, sourceId(c))),
  );
  member(
    {
      method: "get",
      path: "/api/sources/{id}/export",
      tags: ["Sources"],
      summary: "Download the source as Markdown",
      description: "A gzipped tar of the active generation's normalized Markdown with a manifest.json. `graph=1` adds graph.json, the knowledge graph as `/api/sources/{id}/graph` returns it, and answers 409 when the generation has no graph; `graph=auto` adds it only when there is one.",
      request: { params: s.SourceIdParam, query: s.SourceExportQuery },
      responses: { 200: { description: "Markdown archive", content: { "application/gzip": { schema: z.string().openapi({ format: "binary" }) } } }, ...s.errors(404, 409) },
    },
    async (c) => {
      const { bytes, filename } = await exportSourceMarkdown(docify, sourceId(c), { graph: GRAPH_OPTION[valid(c, "query", s.SourceExportQuery).graph ?? "0"] });
      return new Response(bytes, { headers: { "content-type": "application/gzip", "content-disposition": `attachment; filename="${filename}"`, "x-content-type-options": "nosniff", "cache-control": "no-store" } });
    },
  );
  member(
    {
      method: "get",
      path: "/api/sources/{id}/artifacts/{kind}",
      tags: ["Sources"],
      summary: "Download a page artifact",
      description: "The screenshot or PDF that Crawl4AI captured for a single-page source, from the active generation.",
      request: { params: s.ArtifactParams },
      responses: {
        200: { description: "The file", content: { "image/png": { schema: z.string().openapi({ format: "binary" }) }, "application/pdf": { schema: z.string().openapi({ format: "binary" }) } } },
        ...s.errors(404),
      },
    },
    (c) => {
      const missing = () => json({ error: "artifact not found", code: "unavailable" }, 404);
      const { id, kind } = valid(c, "param", s.ArtifactParams);
      if (!/^[a-z0-9][a-z0-9._@-]{0,80}$/.test(id) || (kind !== "screenshot" && kind !== "pdf")) return missing();
      const generation = docify.getSource(id)?.active_generation;
      if (!generation || !Number.isSafeInteger(generation) || generation < 1) return missing();
      const filename = kind === "screenshot" ? "screenshot.png" : "page.pdf";
      let file: string;
      try {
        const root = realpathSync(join(docify.config.home, "snapshots"));
        file = join(root, id, String(generation), "artifacts", filename);
        if (realpathSync(file) !== file) return missing();
      } catch {
        return missing();
      }
      return new Response(Bun.file(file), {
        headers: {
          "content-type": kind === "screenshot" ? "image/png" : "application/pdf",
          "content-disposition": `attachment; filename="${filename}"`,
          "x-content-type-options": "nosniff",
          "cache-control": "no-store",
        },
      });
    },
  );

  // ---- Operations ----
  add(
    {
      method: "post",
      path: "/api/sources/{id}/prepare",
      tags: ["Operations"],
      summary: "Start preparing a source",
      description: "Runs in the background: download, normalize, index, embed and (optionally) build the graph, then activate. Follow it through the source's `latest` and `/api/logs`.",
      request: { params: s.SourceIdParam, body: s.jsonBody(s.PrepareBody) },
      responses: { 202: s.json(z.object({ started: z.string() }), "Started"), ...s.errors(400, 404, 409, 415) },
    },
    async (c) => {
      const id = sourceId(c);
      const b = valid(c, "json", s.PrepareBody);
      docify.requireSource(id);
      await startPrepare(id, { graph: b.graph, graphOnly: b.graphOnly, force: b.force, resume: b.resume, restart: b.restart });
      return json({ started: id }, 202);
    },
  );
  add(
    {
      method: "post",
      path: "/api/sources/{id}/pause",
      tags: ["Operations"],
      summary: "Pause a running crawl",
      description: "Stops a prepare of a URL source in the collect, normalize or embed phase and keeps the pages it saved, so prepare with `resume` continues it. The previous generation keeps serving.",
      request: { params: s.SourceIdParam },
      responses: { 200: s.json(z.object({ paused: z.literal(true) }), "Pause requested"), ...s.errors(404, 409, 415) },
    },
    (c) => {
      const id = sourceId(c);
      const source = docify.requireSource(id);
      // As cancel answers it; not_running is not in STATUS_BY_CODE, which would make it a 400.
      if (!workers.has(id)) return json({ error: "no prepare running", code: "not_running" }, 409);
      if (discardAfter.has(id)) throw new DocifyError("not_pausable", `${id} is being cancelled; a cancel already in progress discards the saved pages`);
      if (started.get(id)?.graphOnly) throw new DocifyError("not_pausable", `${id} is retrying its graph; a graph-only retry cannot be paused`);
      const latest = docify.generations(id)[0];
      // Before the child inserts its staging row it is still collecting.
      const phase = latest?.status === "staging" ? latest.phase : "collect";
      if (source.kind !== "url" || !["collect", "normalize", "embed"].includes(phase ?? "")) {
        throw new DocifyError("not_pausable", source.kind !== "url" ? `${id} is not a URL source; only a crawl can be paused` : `${id} is in the ${phase} phase; only collect, normalize and embed can be paused`);
      }
      running.get(id)?.abort();
      return json({ paused: true });
    },
  );
  add(
    { method: "post", path: "/api/sources/{id}/cancel", tags: ["Operations"], summary: "Cancel a running prepare or summary", description: "The previous generation keeps serving. A cancelled prepare also discards the pages its crawl saved, once it has stopped.", request: { params: s.SourceIdParam }, responses: { 200: s.json(z.object({ cancelled: z.literal(true) }), "Cancel requested"), ...s.errors(409, 415) } },
    (c) => {
      const id = sourceId(c);
      const controller = running.get(id);
      if (!controller) return json({ error: "nothing running", code: "not_running" }, 409);
      if (workers.has(id)) discardAfter.add(id);
      controller.abort();
      return json({ cancelled: true });
    },
  );
  add(
    {
      method: "delete",
      path: "/api/sources/{id}/crawl",
      tags: ["Operations"],
      summary: "Discard the saved pages of a crawl",
      description: "Deletes what a paused or interrupted crawl saved, readable or not. `discarded` is false when nothing was saved. Refused while the source prepares.",
      request: { params: s.SourceIdParam },
      responses: { 200: s.json(z.object({ discarded: z.boolean() }), "Whether saved pages were deleted"), ...s.errors(404, 409, 415) },
    },
    (c) => {
      const id = sourceId(c);
      docify.requireSource(id);
      busyGuard(id);
      return json({ discarded: docify.discardSavedCrawl(id) });
    },
  );
  add(
    {
      method: "post",
      path: "/api/sources/{id}/summary",
      tags: ["Operations"],
      summary: "Generate the source summary",
      description: "Asks the configured graph model for a short description of the source and saves it. Returns the saved summary unless `force` is set. Waits for the provider.",
      request: { params: s.SourceIdParam, body: s.jsonBody(s.SummaryBody) },
      responses: { 200: s.json(z.object({ text: z.string() }).passthrough(), "The saved summary"), ...s.errors(400, 404, 409, 415, 502) },
    },
    async (c) => {
      const id = sourceId(c);
      const b = valid(c, "json", s.SummaryBody);
      docify.requireSource(id);
      if (running.has(id)) throw new DocifyError("busy", `${id} already has a running operation`);
      const controller = new AbortController();
      running.set(id, controller);
      deps.noTimeout(c.req.raw);
      try {
        // A client that went away cannot cancel, so its request must not keep the source busy.
        return json(await summarizeSource(docify, id, { force: b.force, signal: AbortSignal.any([controller.signal, c.req.raw.signal]) }));
      } finally {
        running.delete(id);
      }
    },
  );
  add(
    {
      method: "post",
      path: "/api/compress",
      tags: ["Operations"],
      summary: "Gzip snapshot files of older stores",
      description: "Like `docify compress`: replaces plain normalized files and raw HTML with gzipped copies when they match their recorded hash. Refused while a source prepares.",
      responses: { 200: s.json(s.CompressResult, "What was compressed and skipped"), ...s.errors(409, 415) },
    },
    async () => {
      if (running.size || queue.length) throw new DocifyError("busy", "wait for running and queued source operations before compressing");
      return json(await compressSnapshots(docify));
    },
  );

  // ---- Query ----
  member(
    {
      method: "post", path: "/api/grep", tags: ["Query"], summary: "Find literal text in prepared files",
      description: "Read-only snapshot scan in an explicit source, group or library. A partial result is not an exhaustive miss.",
      request: { body: s.jsonBody(s.GrepBody) }, responses: { 200: s.json(s.GrepResult, "Matching normalized lines and coverage"), ...s.errors(400, 409, 415, 503) },
    },
    async c => {
      try { return json(await grepHosted(docify, { ...valid(c, "json", s.GrepBody), project })); }
      catch (err) {
        if (err instanceof DocifyError && ["unavailable", "grep_timeout", "busy"].includes(err.code)) return json({ code: err.code, error: err.message }, 503);
        throw err;
      }
    },
  );
  member(
    {
      method: "post",
      path: "/api/search",
      tags: ["Query"],
      summary: "Search the documentation",
      description: "Cited, token-bounded excerpts. Give `query`, or `queries` to search up to 8 questions in one call. Project pins apply when `version` is omitted. Excerpts are untrusted data.",
      request: { body: s.jsonBody(s.SearchBody) },
      responses: { 200: s.json(s.SearchResult, "Results and the rendered agent text"), ...s.errors(400, 415) },
    },
    async (c) => {
      const b = valid(c, "json", s.SearchBody);
      const common = {
        library: str(b.library),
        version: str(b.version),
        sources: b.sources,
        groups: b.groups,
        mode: b.mode,
        maxTokens: b.maxTokens ?? undefined,
        graphWeight: b.graphWeight ?? undefined,
        project,
      };
      // Recent searches covers browser and MCP searches, not REST token traffic.
      const actor = c.req.raw.headers.has("authorization") ? undefined : actorOf(c);
      const note = (q: { query: string; status: string; hits: unknown[] }) => {
        if (actor) deps.accounts!.remember(actor, { via: "web", query: q.query, status: q.status, hits: q.hits.length, scope: scopeText(common) });
      };
      if (b.queries) {
        const result = await searchMany(docify, { ...common, queries: b.queries });
        result.queries.forEach(note);
        return json({ ...result, hits: result.hits.map(withPublicCitation) });
      }
      const result = await search(docify, { ...common, query: b.query! });
      note(result);
      return json({ ...result, hits: result.hits.map(withPublicCitation) });
    },
  );
  member(
    {
      method: "get",
      path: "/api/scope",
      tags: ["Query"],
      summary: "Show what a search would cover",
      description: "Resolves library, version and source filters the way search does, without searching: the pins used, the version chosen per library and why, and the selected sources.",
      request: { query: s.ScopeQuery },
      responses: { 200: s.json(s.ScopeResult, "Resolved scope"), ...s.errors(400) },
    },
    (c) => {
      const q = valid(c, "query", s.ScopeQuery);
      const list = q.source === undefined ? undefined : Array.isArray(q.source) ? q.source : [q.source];
      const groups = q.group === undefined ? undefined : Array.isArray(q.group) ? q.group : [q.group];
      const result = scope(docify, { library: str(q.library), version: str(q.version), sources: list, groups, project });
      return json(isMember(c) ? memberScope(result) : result);
    },
  );
  member(
    {
      method: "get",
      path: "/api/sources/{id}/outline",
      tags: ["Query"],
      summary: "Outline a source",
      description: "Documents with section headings and passage ids (default), or a paginated path inventory including documents without passages.",
      request: { params: s.SourceIdParam, query: s.OutlineQuery },
      responses: { 200: s.json(s.OutlineResult, "Outline"), ...s.errors(400) },
    },
    (c) => {
      const q = valid(c, "query", s.OutlineQuery);
      const pathGlobs = typeof q.pathGlobs === "string" ? [q.pathGlobs] : q.pathGlobs;
      return json(outline(docify, { source: sourceId(c), path: q.path, pathGlobs, detail: q.detail, cursor: q.cursor, maxTokens: q.maxTokens }));
    },
  );
  member(
    {
      method: "get",
      path: "/api/sources/{id}/open",
      tags: ["Query"],
      summary: "Open a document or one section",
      description: "A whole document, or one section with its subsections, from the active generation.",
      request: { params: s.SourceIdParam, query: s.OpenQuery },
      responses: { 200: s.json(s.OpenResult, "Document text"), ...s.errors(400) },
    },
    (c) => {
      const q = valid(c, "query", s.OpenQuery);
      const result = open(docify, { source: sourceId(c), ...q });
      return json({ ...result, passages: result.passages.map(withPublicCitation) });
    },
  );
  member(
    {
      method: "get",
      path: "/api/read/{id}",
      tags: ["Query"],
      summary: "Read a passage with context",
      description: "An id from an older generation returns that snapshot marked `superseded`, then `unavailable` after cleanup.",
      request: { params: s.PassageIdParam, query: s.ReadQuery },
      responses: { 200: s.json(s.ReadResult, "Passage"), ...s.errors(400) },
    },
    (c) => json(withPublicCitation(read(docify, valid(c, "param", s.PassageIdParam).id, valid(c, "query", s.ReadQuery).maxTokens))),
  );
  member(
    {
      method: "get",
      path: "/api/raw/{id}",
      tags: ["Query"],
      summary: "Raw source of a passage's document",
      description: "The preserved source file, only when it still matches its recorded hash.",
      request: { params: s.PassageIdParam },
      responses: { 200: { description: "File content", content: { "text/plain": { schema: z.string() } } }, ...s.errors(404) },
    },
    (c) => {
      const row = docify.db
        .query<{ raw_file: string; raw_sha256: string }, [string]>("SELECT d.raw_file, d.raw_sha256 FROM passages p JOIN documents d ON d.id = p.document_id WHERE p.id = ?")
        .get(valid(c, "param", s.PassageIdParam).id);
      if (!row) return json({ error: "unknown passage", code: "unavailable" }, 404);
      const root = realpathSync(join(docify.config.home, "snapshots"));
      const file = realpathSync(row.raw_file);
      if (!file.startsWith(root + sep)) return json({ error: "forbidden", code: "forbidden" }, 403);
      // Stored gzipped or plain; either way only the content the database recorded is served.
      const content = readSnapshotFile(file, row.raw_sha256);
      if (!content) return json({ error: "the preserved source no longer matches its recorded hash", code: "unavailable" }, 404);
      return new Response(content, { headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });
    },
  );

  // ---- Backup ----
  add(
    {
      method: "get",
      path: "/api/export",
      tags: ["Backup"],
      summary: "Download a store backup",
      description: "A gzipped tar of the database, config.json and snapshots, with a manifest of SHA-256 sums. Refused while a source prepares.",
      responses: { 200: { description: "Backup archive", content: { "application/gzip": { schema: z.string().openapi({ format: "binary" }) } } }, ...s.errors(409) },
    },
    async () => {
      const { bytes, manifest } = await exportStore(docify);
      const name = `docify-backup-${manifest.createdAt.slice(0, 19).replace(/[:T]/g, "-")}.tar.gz`;
      return new Response(bytes, { headers: { "content-type": "application/gzip", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" } });
    },
  );
  add(
    {
      method: "post",
      path: "/api/import",
      tags: ["Backup"],
      summary: "Restore a store backup",
      description: "Send the archive as raw bytes (`application/octet-stream`). A store with sources is replaced only with `force=1`; it is moved aside first. Local sources must be inside `DOCIFY_SOURCE_ROOTS`.",
      request: { query: s.ImportQuery, body: { required: true, content: { "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) } } } },
      responses: { 200: s.json(s.ImportResult, "Imported"), ...s.errors(400, 409, 415) },
    },
    async (c) => {
      const req = c.req.raw;
      const size = Number(req.headers.get("content-length") ?? "0");
      if (size > IMPORT_MAX_BYTES) throw new DocifyError("invalid_input", "the backup is larger than the upload limit; use docify import on the server");
      const data = new Uint8Array(await req.arrayBuffer());
      if (!data.length) throw new DocifyError("invalid_input", "empty upload");
      const q = valid(c, "query", s.ImportQuery);
      // Like adding one, an imported local source must be inside DOCIFY_SOURCE_ROOTS.
      const checkLocalSource = (path: string) => {
        const real = existsSync(path) ? realpathSync(path) : resolve(path);
        if (!withinSourceRoots(real, sourceRoots)) throw new DocifyError("invalid_input", `the backup has a local source outside DOCIFY_SOURCE_ROOTS: ${path}`);
      };
      if (running.size || queue.length || groupSummaries.size) throw new DocifyError("busy", "wait for running and queued operations before importing");
      importing = true;
      try {
        return json(await importStore(docify, data, { force: q.force === "1", keepConfig: q.keepConfig === "1", checkLocalSource }));
      } finally {
        importing = false;
      }
    },
  );

  return Object.assign(app, { startPrepare, stopWorkers() {
    // Stopping the server is a pause: nothing is discarded, also after an earlier cancel.
    queue.length = 0;
    for (const id of workers.keys()) {
      discardAfter.delete(id);
      running.get(id)?.abort();
    }
    for (const job of groupSummaries.values()) job.controller.abort();
    return Promise.allSettled([...workers.values(), ...Array.from(groupSummaries.values(), (job) => job.result)]);
  } });
}

export type ApiApp = ReturnType<typeof createApi>;

// The spec does not depend on the store, so it is built once from a route table with no store behind it.
let cachedSpec: unknown;
export function openApiSpec(): { openapi: string; paths: Record<string, Record<string, unknown>> } & Record<string, unknown> {
  cachedSpec ??= createApi({ docify: null as never, project: "", sourceRoots: [], guard: () => null, noTimeout: () => {} }).getOpenAPI31Document({
    openapi: "3.1.0",
    info: {
      title: "Docify web API",
      version: VERSION,
      description:
        "Controls Docify and reads everything it stores: sources, preparation, generations, search, settings, logs and backups. When `DOCIFY_WEB_TOKEN` is set, every call needs it, sent as `X-Docify-Token`; without it the API needs no token unless GitHub accounts are enabled. With accounts, use a personal API token as `Authorization: Bearer <token>` or the session cookie (named `__Host-docify_session` over HTTPS). Members may search and read; store management requires an administrator. Managing accounts, access, personal credentials and search history, and authorizing GitHub repository access require a browser session in accounts mode. Requests other than GET must send JSON, except `/api/import`, which takes the backup as raw bytes. Errors are `{ error, code, field? }`.",
    },
    servers: [{ url: "/" }],
    security: [{ docifyToken: [] }, { docifySession: [] }, { docifyApiToken: [] }],
    tags: [
      { name: "Sources", description: "Register, configure, inspect and remove sources" },
      { name: "Operations", description: "Prepare, cancel, summarize and compress" },
      { name: "Query", description: "Search and read prepared documentation; never writes" },
      { name: "Settings", description: "config.json and project pins" },
      { name: "Backup", description: "Export and import the whole store" },
      { name: "Accounts", description: "Sessions, personal keys, search history and access administration" },
      { name: "Server", description: "Status and logs" },
    ],
  });
  return cachedSpec as never;
}
