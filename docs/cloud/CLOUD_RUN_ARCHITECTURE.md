# Cloud Run Architecture (9Router Cloud Edition)

Status: implemented in code, **not deployed**. Actual AI Studio import, Cloud Run
deployment, PostgreSQL connection, DNS, and HTTPS remain unverified.

## Deployment target

- Intended host: `https://aksara-cuy.bbroot.com/` (API base
  `https://aksara-cuy.bbroot.com/v1`).
- Actual testing path available on Google Cloud Starter Tier: the free
  `https://<app>.ai.studio` URL. A custom domain requires a paid Google Cloud
  project (billing), which is explicitly out of scope for this task.
- Platform: Google AI Studio Build mode, importing the GitHub repository and
  publishing the Node/npm app as a managed Cloud Run service.
- Current branch: `feature/google-cloud-run-starter` (based on
  `feature/9router-cloud-edition`). Remote: `adrnhvis` only.

## Topology

```
Client / SDK (base URL .../v1)
        |
        v
AI Studio Cloud Run URL / custom domain (Cloud Run HTTPS front end)
        |
        v
Cloud Run service (max 1 instance on Starter Tier; scale to zero)
        |
        v
Node.js 22 container, Next.js standalone server
  cloud-run-server.js  (PORT / HOSTNAME / SIGTERM drain, preserves XFF)
        |
        +--> Request proxy (src/proxy.js)
        |      CLOUD_STANDARD_V1=true:
        |        /v1/models           -> /api/cloud/v1/models
        |        /v1/chat/completions -> /api/cloud/v1/chat/completions
        |        /v1/messages         -> /api/cloud/v1/messages
        |        /v1/responses        -> /api/cloud/v1/responses
        |        other /v1/*          -> JSON 404 cloud_route_not_found
        |      flag unset:
        |        local /v1 rewrites unchanged (local SQLite engine)
        |
        +--> /api/cloud/* Cloud Edition routes (API-key or session auth)
        |      open-sse translators/executors -> external AI providers
        |      all state in PostgreSQL (CLOUD_DATABASE_URL)
        |
        +--> PostgreSQL
               (A) external managed Postgres over TLS, or
               (B) Cloud SQL for PostgreSQL Developer Edition via Cloud Run
                   Unix socket /cloudsql/PROJECT:REGION:INSTANCE
```

## Container and runtime contract

- `Dockerfile.cloudrun` is a dedicated image; the existing `Dockerfile` is not
  modified for Cloud Run.
- Base image: `node:22.23.4-alpine` (Linux amd64), non-root `node` user.
- Next.js `output: "standalone"`; runtime copies `.next/standalone`,
  `.next/static`, `public`, `open-sse`, and the entrypoint.
- `PORT` is read by the Next standalone server (Cloud Run injects 8080; the
  image default is 8080). `HOSTNAME=0.0.0.0`.
- `cloud-run-server.js` starts the standalone server, tracks HTTP servers, and
  on `SIGTERM`/`SIGINT` calls `closeIdleConnections()` + `close()` and exits
  within an 8-second drain window (Cloud Run gives 10 seconds). Unlike
  `custom-server.js`, it does not strip `X-Forwarded-For`/`X-Forwarded-Proto`.
- `src/proxy.js` bypasses the local dashboard guard for `/api/cloud/*`; all
  Cloud routes enforce their own auth.
- Health endpoint: `GET /api/cloud/health` returns `200` with `ok: true` only
  when PostgreSQL answers `SELECT 1`; otherwise `503`. Startup probe may use
  TCP (default) or HTTP `/api/cloud/health`. If Cloud SQL is paused, allow a
  generous startup failure threshold.
- No permanent container filesystem state: Cloud Edition uses PostgreSQL only.
  Cloud Run's writable layer is treated as ephemeral. The Cloud gateway modules
  do not import SQLite or local-DB code.
- `CLOUD_TRUST_PROXY=true` is required on Cloud Run so client IP extraction and
  HTTPS detection use the platform's forwarded headers. The dedicated image
  bakes it in; for source-based AI Studio publishing set it explicitly.
- `CLOUD_STANDARD_V1=true` enables the standard `/v1` routing above. The
  dedicated image bakes it in; for source-based AI Studio publishing set it
  explicitly.

## Cloud Run constraints and sizing

| Item | Starter Tier / Cloud Run behavior | Impact |
| --- | --- | --- |
| Instances | Max 1 instance, scale to zero | No horizontal scaling redundancy; cold starts after idle; single instance is a bottleneck. |
| CPU/memory | Default request-time CPU 1 vCPU; Cloud Run allows fractional CPU. AI Studio may choose defaults. | Streaming/translation okay for small traffic; concurrency limit should stay modest (e.g. 10–20) because one instance handles all traffic. |
| Request timeout | Cloud Run default 300s, configurable up to 3600s | Long streaming requests need timeout raised if used; route `maxDuration` metadata is advisory. |
| Concurrency | Default 80 per instance unless configured | Recommend lowering for gateway workload; Starter max 1 instance means concurrency is the hard capacity ceiling. |
| Regions | Starter Tier restricts resources to one supported region | Choose region nearest users/providers; cannot change resource location after creation per AI Studio docs. |
| Secrets | Starter Tier does not include Secret Manager | Use AI Studio Secrets panel / environment variables; never commit values. |
| IAM/service accounts | Starter Tier cannot edit IAM or create service accounts | No custom service-account workflows; Cloud SQL integration is AI Studio-managed. |
| Cron | No platform cron required for gateway | Call `/api/cloud/cron/token-refresh` and `/api/cloud/cron/cleanup` externally with `CLOUD_CRON_SECRET`; without scheduling, cleanup/refresh only happens on request path. |
| Filesystem | Ephemeral | No SQLite, no local uploads, no local cache as source of truth. |

## Database architecture decision

The code accepts a single `CLOUD_DATABASE_URL` and uses transaction-scoped
PostgreSQL access only (no session state), so both options work with the same
schema and migrations:

1. **External managed PostgreSQL over TLS (recommended default for delivery):**
   e.g. Neon/Supabase/other managed Postgres. Advantages: migrations and backups
   can be run independently from the Cloud Run container; connection pooling over
   TCP; explicit SSL; no Starter Tier Cloud SQL quota coupling. Requirement:
   network reachable from Cloud Run's dynamic egress, `CLOUD_DATABASE_SSL=true`,
   and strong credentials stored as AI Studio secrets.
2. **Cloud SQL for PostgreSQL Developer Edition (AI Studio Starter integration):**
   Starter Tier permits 2 apps with Cloud SQL; instance fixed at 0.5 vCPU,
   2 GB RAM, 1 GB storage, PostgreSQL 18, scale-to-zero/auto-pause; no HA,
   replicas, private networks, CMEK, or backup/recovery; configuration cannot be
   changed on Starter Tier; instance can only be created through AI Studio.
   Connect from Cloud Run via the Unix socket URL, e.g.
   `postgres://USER:PASSWORD@localhost/DB?host=/cloudsql/PROJECT:REGION:INSTANCE`
   with SSL unset/false. Migration execution requires an environment with the
   socket mounted (Cloud Run service/revision, Cloud SQL Proxy, or AI Studio
   agent); this path is **NOT TESTED**.

See [CLOUD_RUN_DATABASE.md](./CLOUD_RUN_DATABASE.md) for setup and migration
detail.

## Routing preservation

- Local mode: with `CLOUD_STANDARD_V1` unset, `src/proxy.js` does not intercept
  `/v1`; `next.config.mjs` continues to rewrite `/v1/*` to `/api/v1/*` (local
  SQLite/9Router engine). No existing local route or config was removed.
- Cloud mode: `CLOUD_STANDARD_V1=true` rewrites only the four documented
  gateway endpoints to `/api/cloud/v1/*`; unsupported `/v1/*` paths return a
  JSON `cloud_route_not_found` 404 instead of falling through to local SQLite
  handlers. `/v1beta/*`, `/codex`, `/responses`, and other local routes are not
  rewritten by this switch; the local dashboard UI remains local-only and is
  not a Cloud Edition management UI.
- `custom-server.js` (used by the local `npm start` flow) detects cloud mode
  via `CLOUD_STANDARD_V1=true` or `CLOUD_TRUST_PROXY=true`: it preserves
  forwarding headers and skips the local SQLite-backed background token-refresh
  scheduler. In local mode behavior is unchanged.

## Security model carried over

Cloud Edition keeps its existing controls on Cloud Run: AES-256-GCM encrypted
provider credentials and OAuth PKCE verifiers, hashed show-once API keys,
bcrypt password hashes, HttpOnly `SameSite=Lax` JWT session cookies (Secure on
HTTPS), durable login lockout and rate limits in PostgreSQL, single-use hashed
OAuth state, lease/CAS token refresh, model allow-lists/monthly budgets,
error-secret redaction, no secrets in logs, no API keys in query strings, CORS
preflight, and same-origin/OAuth state checks. See
[SECURITY.md](./SECURITY.md) for details and caveats.

## Not included in this architecture

- No Cloud Edition dashboard UI (management remains REST API only).
- No embedded worker/cron daemon; external scheduler required.
- No Redis; coordination is PostgreSQL-based (appropriate for max 1 instance,
  still correct if scaled later).
- No local SQLite, MITM, proxy pools, device-code OAuth, or non-text endpoints
  in the Cloud gateway.
- No live end-to-end verification or public deployment was performed here.
