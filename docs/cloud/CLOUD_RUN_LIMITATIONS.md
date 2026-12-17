# Cloud Run Limitations and Feature Parity

This document is the honest gap list for running 9Router Cloud Edition on
Google AI Studio / Cloud Run Starter Tier. It does not claim parity with the
full local 9Router application.

Status legend: **IMPLEMENTED**, **PARTIALLY_IMPLEMENTED**,
**NOT_IMPLEMENTED**, **LOCAL_ONLY**, **BLOCKED**.

## Feature parity matrix (Cloud Edition vs. local 9Router)

| Feature | Cloud status | Notes |
| --- | --- | --- |
| Dashboard UI | **LOCAL_ONLY** | Cloud Edition is API-only; the local dashboard UI still runs on the local SQLite engine. No Cloud management UI screens exist. |
| Provider management | **PARTIALLY_IMPLEMENTED** | REST CRUD for provider connections with encrypted credentials (`/api/cloud/providers`); no UI, no model discovery from provider, no proxy pools. |
| API keys | **IMPLEMENTED** | Hashed show-once keys, expiry, RPM, monthly budget, allowed models, revoke; list/update/revoke APIs. |
| Model catalog | **PARTIALLY_IMPLEMENTED** | `GET /api/cloud/models` and `/v1/models` list models for active providers; the local models.dev catalog file sync is intentionally skipped in Cloud mode. |
| Model aliases | **IMPLEMENTED** | Alias CRUD; gateway resolves alias before combo/literal model. |
| Combos | **IMPLEMENTED** | Ordered combo CRUD; gateway falls back through combo models. |
| Chat completions (OpenAI format) | **IMPLEMENTED** | `/api/cloud/v1/chat/completions` and `/v1/chat/completions`; tested with mocked providers (stream + non-stream). |
| Responses API | **IMPLEMENTED** | `/api/cloud/v1/responses` and `/v1/responses`; tested with mocked providers. |
| Messages API (Claude format) | **IMPLEMENTED** | `/api/cloud/v1/messages` and `/v1/messages`; tested with mocked providers. |
| Streaming (SSE) | **IMPLEMENTED** | Streaming translation tested with mocked upstream SSE; not tested through Cloud Run front end. |
| Embeddings | **NOT_IMPLEMENTED** | Cloud returns `404 cloud_route_not_found`; local `/v1/embeddings` exists only in local mode. |
| Image generation | **NOT_IMPLEMENTED** | No Cloud route. |
| Audio (TTS/STT) | **NOT_IMPLEMENTED** | No Cloud route. |
| Video | **NOT_IMPLEMENTED** | No Cloud route. |
| Web search | **NOT_IMPLEMENTED** | No Cloud route. |
| Usage tracking | **IMPLEMENTED** | `cloud_usage` rows per request, summary/list API (`/api/cloud/usage`); no dashboard charts in Cloud. |
| OAuth (provider login) | **PARTIALLY_IMPLEMENTED** | Browser-redirect authorize/callback with hashed single-use state and encrypted PKCE; device-code flows unsupported; live exchange untested. |
| Backup / restore | **NOT_IMPLEMENTED** | Cloud has no export/import endpoints; the local `exportDb`/`importDb` is LOCAL_ONLY. Database backup is the operator/provider responsibility. |
| Settings | **PARTIALLY_IMPLEMENTED** | `cloud_settings` table is reserved; there is no general settings management API. Runtime settings are environment variables. |
| MCP | **LOCAL_ONLY** | Not ported to Cloud Edition. |
| CLI | **LOCAL_ONLY** | CLI talks to the local app. |
| Tunnel (Cloudflare/Tailscale) | **LOCAL_ONLY** | Not appropriate for Cloud Run. |
| MITM proxy | **LOCAL_ONLY** | Not ported. |
| Local proxy pools | **LOCAL_ONLY** | Not ported. |
| Admin user management | **IMPLEMENTED** | Admin-only user list/create/disable via `/api/cloud/admin/users`; audit log API. |
| Health endpoint | **IMPLEMENTED** | `/api/cloud/health` returns 200 only when PostgreSQL answers; 503 otherwise. |

## Cloud Run / Starter Tier platform limits

| Limit | Impact |
| --- | --- |
| Max **1 Cloud Run instance** with scale-to-zero on Starter Tier | No horizontal scaling; one instance handles all traffic; cold starts after idle. Concurrency is the capacity ceiling. |
| Custom domain requires a paid Google Cloud project | `aksara-cuy.bbroot.com` cannot be attached on Starter Tier; only the free `.ai.studio` URL is available. **BLOCKED**. |
| No Secret Manager on Starter Tier | Secrets live in AI Studio's Secrets panel / environment variables. |
| No IAM or service-account editing | Cloud SQL attachment and permissions are AI Studio-managed. |
| Cloud SQL Developer Edition fixed size (0.5 vCPU, 2 GB RAM, 1 GB storage) | Small database, auto-pause, no HA/replicas/backups; not production-durable. External PostgreSQL is the recommended primary option. |
| Request timeout default 300s, max 3600s | Long LLM streams must finish within the configured timeout or the connection is closed with HTTP 504. |
| Ephemeral filesystem | No SQLite, uploads, or caches as source of truth; Cloud Edition uses PostgreSQL only. |
| No platform cron | Token refresh and cleanup run only when `/api/cloud/cron/*` is called (needs an external scheduler). |
| Restricted region choice | Starter resources stay in one supported region; cannot be changed later per AI Studio docs. |
| Google Cloud AUP / multi-tenant gateway question | No explicit blanket prohibition of AI-proxy gateways was found in the AUP, but serving multiple external users through one app is a compliance decision that is **NOT TESTED / PENDING**; do not treat as approved for public multi-tenant use. |

## Runtime limitations

- One process, one Node server: background daemons from the local app
  (background token refresh, model-catalog sync) are intentionally not started
  in Cloud mode. Cloud cron endpoints replace them.
- Standard `/v1` in Cloud mode serves only four endpoints; every other
  `/v1/*` path returns JSON `404 cloud_route_not_found` by design.
- No Cloud Edition dashboard UI; all management is REST.
- No retry/backoff beyond connection-level fallback; no queueing.
- Cost accounting uses `open-sse` pricing tables; unknown models record 0.
- `CLOUD_PUBLIC_ORIGIN` must be updated whenever the actual origin changes;
  OAuth redirect URIs depend on it.
- Request body cap default 4.5 MiB (`CLOUD_MAX_BODY_BYTES`).

## Verification limitations (this environment)

- No real PostgreSQL, Docker, gcloud, or psql: database tests ran on `pg-mem`
  only; the container image was never built or run.
- No live provider or OAuth credentials: those flows are mocked.
- No Google account: AI Studio import/publish was not performed.
- No DNSHE access: no DNS records were changed; the hostname is NXDOMAIN.
- No lint/typecheck configuration exists in the repository.

## What would move this to READY

1. User imports the branch in AI Studio and publishes on the free
   `.ai.studio` URL.
2. A real PostgreSQL database is provisioned and migrations applied.
3. Live gateway calls with a real provider key pass, including streaming.
4. Docker build/smoke is run where Docker exists.
5. The Google AUP / multi-tenant question is resolved for the intended usage.
6. Custom domain only after a paid project and DNS verification are approved.
