# Run Docify in production

[Docify](../../README.md) · [User guide](../guide.md) · [Coolify setup](../guide.md#coolify)

**Before deploying for a business**, [arrange a paid subscription](../../README.md#license) covering the intended use and users. The [Docify License](../../LICENSE) allows free noncommercial hosting for yourself or a private group. Offering Docify as a public service requires explicit written permission under a paid subscription, even if you charge no fee.

Run one Docify instance behind an HTTPS reverse proxy. Administrators prepare documentation once. Team members search the same snapshots in the browser or from an MCP client. **Everyone with access can read the shared library.** Use separate stores for teams that must not see each other's documents.

This walkthrough uses GitHub sign-in on a Linux host with Docker Compose and a proxy running on the host. Run commands from the repository root. Use [docker-compose.prod.yml](../../docker-compose.prod.yml), not the default Compose file, which starts Ollama.

## 1. Prepare storage and networking

On a new host, create the bind mounts before the first start. The container runs as UID and GID `10001`.

```bash
sudo install -d -o 10001 -g 10001 -m 0750 /data/docify
sudo install -d -m 0755 /srv/docify/sources
docker network inspect shared-services >/dev/null || docker network create shared-services
```

- **State:** `/data/docify` mounts at `/data`. It holds the writable databases, settings and snapshots. Keep it across upgrades.
- **Sources:** `/srv/docify/sources` mounts read-only at `/sources`. Mount only documentation you want to share. Files must be readable by UID `10001`.

Compose requires the [external network](https://docs.docker.com/reference/compose-file/networks/#external) even without a crawler. Only attach trusted services: containers on this network can reach Docify directly.

## 2. Require sign-in before exposing the service

Replace `docify.example.com` with your domain. Register a GitHub OAuth app with homepage `https://docify.example.com` and callback `https://docify.example.com/auth/github/callback`.

Create a private `.env` (mode `0600`) with the settings below. Fill in the client ID, secret and administrator's GitHub login. If starting from [.env.example](../../.env.example), replace its `~/Development` mount. Never commit `.env`.

```dotenv
DOCIFY_DATA_DIR=/data/docify
DOCIFY_SOURCES_DIR=/srv/docify/sources
DOCIFY_BIND=127.0.0.1
DOCIFY_ALLOWED_HOSTS=docify.example.com
DOCIFY_PUBLIC_URL=https://docify.example.com
DOCIFY_TRUST_PROXY=1
DOCIFY_ACCOUNTS_ENABLED=true
DOCIFY_GITHUB_CLIENT_ID=
DOCIFY_GITHUB_CLIENT_SECRET=
DOCIFY_ADMINS=
```

With `DOCIFY_ACCOUNTS_ENABLED=true`, missing credentials stop startup. Leave `DOCIFY_WEB_TOKEN` unset: it conflicts with accounts. **Without accounts or a web token, anyone who reaches the port can administer the store.** A host allowlist is not authentication.

## 3. Start and check access

The [image](../../Dockerfile) downloads the default embedding model and Graphify during the build. No separate `docify setup` is needed. [Validate quietly](https://docs.docker.com/reference/cli/docker/compose/config/) to avoid printing secrets, then [wait for the health check](https://docs.docker.com/reference/cli/docker/compose/up/):

```bash
docker compose -f docker-compose.prod.yml config --quiet &&
  docker compose -f docker-compose.prod.yml up --build --wait
curl -fsS http://127.0.0.1:4747/healthz
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4747/api/sources
```

Expect `{"ok":true,"version":"…"}` from `/healthz`, then **401** from `/api/sources`. If either check fails, keep the proxy route closed. A 200 on the second check means anonymous visitors can read the library. Health alone does not verify access control or the index.

Terminate TLS at the proxy and forward the full site to `http://127.0.0.1:4747`. Preserve the public `Host`, pass `Authorization` and allow WebSocket upgrades for `/api/live`. With `DOCIFY_TRUST_PROXY=1` the last `X-Forwarded-For` entry determines the client IP for MCP rate limits. Have the proxy set it from the connection, not from user input.

Repeat both checks over HTTPS. Sign in as the configured administrator before inviting users. Review approvals under **Users**. See [account roles and access rules](../guide.md#user-accounts-github-sign-in).

## 4. Verify a search end to end

Put a Markdown file with a distinctive heading in `/srv/docify/sources/handbook/`. Register that directory once, then prepare it without calling a graph provider:

```bash
docker compose -f docker-compose.prod.yml exec docify bun src/cli.ts add handbook /sources/handbook --id handbook
docker compose -f docker-compose.prod.yml exec docify bun src/cli.ts prepare handbook --no-graph
```

Search for the heading in the UI and open the cited passage. For an agent, create a personal MCP key under **Account** and configure [Streamable HTTP](../guide.md#mcp-over-http) at `https://docify.example.com/mcp` with that bearer key. Call `docs_search` with the heading as `query` and `sources: ["handbook"]`. Check that it cites the same file. REST API tokens and MCP keys are not interchangeable.

## Back up, upgrade and recover

1. **Back up the instance.** Wait for preparations to finish. Run `docker compose -f docker-compose.prod.yml stop docify` and snapshot the entire `/data/docify` directory, preserving ownership. Protect the backup and keep a copy off-host. Retain the matching image, deployment configuration and secrets separately. Back up the original source files too.
2. **Upgrade.** From the new checkout, repeat the validation and startup commands. Use `up` rather than `restart` to apply Compose environment changes. Verify sign-in, anonymous denial and a known citation before reopening access.
3. **Roll back.** Stop the service and preserve the failed store separately. Restore the complete snapshot to an empty data directory with its original ownership, use the matching image and configuration, and repeat the checks. Review restored accounts and keys before accepting traffic: the backup may predate a revocation.

For a **library transfer**, [export and import](../guide.md#backup-and-moving-to-another-machine) cover the index, settings and prepared snapshots. An export is not a full instance backup: it omits accounts, personal keys, logs and saved crawls. Import requires a compatible store schema and writable staging space beside the store. Use the stopped-directory backup for container recovery.
