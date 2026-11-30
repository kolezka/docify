# GitHub repository pulls implementation plan

**Goal:** Let an administrator connect GitHub in Settings and assign that connection to an existing or new repository source. Pull refreshes the shared index without a working checkout or push access.

**Spec:** Approved in the task conversation: readers need Docify search access, not individual GitHub access. Show that consequence before assignment. Losing or disconnecting the connection stops private pulls, not access to already published documents. Search never pulls.

**Architecture:** Use a dedicated GitHub App with read-only Contents and Metadata access to selected repositories, separate from Docify sign-in. Bind a verified installation to a server-side connection; mint short-lived, single-repository installation tokens on demand. Use the existing prepare lease and generation activation instead of a second indexing job. Stack: Bun, SQLite, Git HTTPS, Hono and Svelte.

## Global constraints

Keep the app private key in operator-provided secret configuration. Never persist user or installation tokens, put them in clone URLs, pass them as command arguments, return them in status responses or include them in logs. Do not restore live connection bindings from a source backup. Generic public HTTPS Git sources must keep working without GitHub configuration.

## Review focus

Reject replay or completion by another session; reject installation IDs not granted to the authorizing GitHub user; never forward a credential on redirect or to another origin; never substitute cached success for a failed fetch; do not attach imported or recreated sources to a prior installation by matching only a source name.

## 1. Connect and disconnect

- [ ] Add provider tests in `tests/github-repository-connections.test.ts` for authorized installation, wrong account, wrong app, expired/replayed flow and revoked installation. Run with `bun test tests/github-repository-connections.test.ts` before and after implementation.
- [ ] Implement the GitHub App flow in `src/http/github-repository-connections.ts`. Start from an admin-only POST; bind one-time state to the initiating admin session, use a dedicated callback and verify the installation via GitHub before persisting its ID and account label. Recheck authorization before finalizing. Do not reuse application login scopes. Provide list and disconnect operations in `src/web/api.ts` with schemas in `src/web/api-schemas.ts`.
- [ ] Implement `resolveRepositoryToken(connectionId: string, locator: string): Promise<string>`: validate a canonical github.com owner/repository path, resolve its numeric repository ID and request a token scoped to that ID with read-only Contents. Test the provider request and the denied case with an injected transport.

## 2. Bind connections and pull under the source lease

- [ ] Add integration cases to `tests/repository.test.ts`: first pull reads revision A, second pull of the same cache reads B, revoked access fails and leaves A searchable if B was never activated. Check decoded file contents, not just command counts. Include an unchanged pull and a public HTTPS source.
- [ ] In `src/core/docify.ts`, extend repository source creation/edit to associate an opaque binding with a local connection, invalidated on deletion/disconnect/import. Keep live credentials and mappings outside the exported documentation database. Reject connections for other source kinds and non-GitHub URLs. Resolve credentials only in preparation, including worker execution, not on query.
- [ ] In `src/core/repository.ts`, keep a bare cache isolated by source and URL under Docify home. On first use initialize privately; fetch remote HEAD into a dedicated ref, then read the fetched commit by ID. Reuse objects on the next fetch. Keep HTTPS-only transport, redirects off, disabled prompts, timeouts, cancellation and existing collection limits. Supply authentication through process-scoped Git configuration and sanitize Git errors. Failed fetch must not read the old ref as a successful new generation. Exclude disposable caches from backups; clean up on source removal.

## 3. Admin UI and acceptance

- [ ] In `src/web/views/Settings.svelte` expose connect/disconnect and installation identity. In `AddSourceSheet.svelte` and `SourcePage.svelte` expose optional assignment for GitHub repositories; show the shared-reader notice before saving. Label repository preparation Pull and use existing progress/error feedback. Do not offer repository credentials for website or local sources.
- [ ] Test admin/member route boundaries, create/edit/disconnect flows, refusal of non-GitHub assignment, continued access to the previous generation, and that search makes no provider call. Add operator setup and disconnect semantics to `docs/guide.md`.
- [ ] Run `bun run typecheck`, relevant Bun tests and the full suite; exercise the rendered UI and real Git against controlled test data. Report separately whether a live GitHub installation was available. No deployment or push is part of this change.
