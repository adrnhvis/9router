# Cloud Run Deployment Guide

Status: code and container configuration prepared; **NOT DEPLOYED**.
AI Studio import, Docker build, Cloud Run deploy, HTTPS, and DNS were not
executed in the authoring environment (no Docker, gcloud, psql, or Google
account access).

## 1. Prerequisites

- A GitHub repository containing this branch:
  `feature/google-cloud-run-starter` (pushed only to `adrnhvis`).
- Google AI Studio Build mode access.
- If using Starter Tier: eligible personal Google Account (no Google Workspace
  account, no active/prior paid Cloud Billing account, supported location).
- A PostgreSQL database (external managed Postgres over TLS, or Cloud SQL
  Developer Edition provisioned through AI Studio). See
  [CLOUD_RUN_DATABASE.md](./CLOUD_RUN_DATABASE.md).
- Generated secrets:
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"    # CLOUD_ENCRYPTION_KEY
  node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))" # JWT/bootstrap/cron
  ```
- No billing/upgrade, DNS, or payment changes are required for the Starter
  free-URL path. Do not attach a billing account as part of this deployment
  procedure unless the user separately approves it.

## 2. Import and configure in AI Studio

See [AI_STUDIO_IMPORT.md](./AI_STUDIO_IMPORT.md). Summary:

1. AI Studio Build → **Add files (+)** → **Import from GitHub** → select repo
   and `feature/google-cloud-run-starter`.
2. Add all required secrets/env from
   [CLOUD_RUN_ENVIRONMENT.md](./CLOUD_RUN_ENVIRONMENT.md). At minimum:
   `CLOUD_DATABASE_URL`, `CLOUD_DATABASE_SSL` (as applicable),
   `CLOUD_ENCRYPTION_KEY`, `CLOUD_JWT_SECRET`, `CLOUD_BOOTSTRAP_TOKEN`,
   `CLOUD_CRON_SECRET`, `CLOUD_PUBLIC_ORIGIN` (set after first URL is known, or
   update before auth testing), `CLOUD_STANDARD_V1=true`,
   `CLOUD_TRUST_PROXY=true`.
3. Ensure the app builds with npm (`npm run build`) and does not introduce
   SQLite/Firebase/Firestore/local-file persistence. If using a custom
   container build, point it at `Dockerfile.cloudrun` and container port 8080.
4. If AI Studio runs a startup command, use `npm run start:cloudrun` or
   `node cloud-run-server.js` (standalone output has `server.js` beside it)
   with `PORT` respected from the platform. `Dockerfile.cloudrun` already does
   this.
5. Publish to Starter Tier using **Continue with free URL** (choose an
   available `.ai.studio` subdomain). Do **not** expect the custom domain
   option to be present on Starter Tier.

## 3. Database migration step

The app does not run migrations at startup. Before using APIs:

- External Postgres:
  ```bash
  CLOUD_DATABASE_URL='postgres://...' CLOUD_DATABASE_SSL=true \
    node scripts/cloud-migrate.mjs
  CLOUD_DATABASE_URL='postgres://...' CLOUD_DATABASE_SSL=true \
    node scripts/cloud-migrate.mjs --status
  ```
- Cloud SQL Developer Edition: run migrations from a socket-enabled environment
  (Cloud SQL Proxy or AI Studio's environment/agent) using the `/cloudsql/...`
  URL. This is **NOT TESTED**; the 1 GB storage / 0.5 vCPU limit and auto-pause
  must be considered.

## 4. Optional manual Cloud Run container deployment (paid or user-managed)

If deploying the dedicated container outside AI Studio's Starter flow:

```bash
# Build linux/amd64 image
docker build -f Dockerfile.cloudrun -t 9router-cloud:local .

# Smoke test locally (Docker was NOT available in authoring environment)
docker run --rm -p 8080:8080 \
  -e CLOUD_DATABASE_URL='postgres://...' \
  -e CLOUD_DATABASE_SSL=true \
  -e CLOUD_ENCRYPTION_KEY='...' \
  -e CLOUD_JWT_SECRET='...' \
  -e CLOUD_BOOTSTRAP_TOKEN='...' \
  -e CLOUD_CRON_SECRET='...' \
  -e CLOUD_PUBLIC_ORIGIN='https://your-service-url' \
  9router-cloud:local
```

Cloud Run service settings recommended (paid/user-managed projects only; not
applicable to Starter fixed limits):

- Container port 8080, listen `0.0.0.0`; image sets both.
- Startup probe: TCP 8080 or HTTP `/api/cloud/health`. If HTTP and using
  Cloud SQL auto-pause, generous delay/failure threshold.
- Liveness probe: optional HTTP `/api/cloud/health` with high failure threshold
  (avoid restarting on brief DB hiccups); readiness HTTP `/api/cloud/health`.
- Request timeout: default 300s; raise up to 3600s only if long LLM streams
  require it.
- Concurrency: consider 10–20 for translation/streaming workload; default 80
  may be high for 0.5–1 vCPU.
- Min instances 0 / max instances 1 on Starter Tier. Paid projects can scale
  higher; PostgreSQL coordination already supports multiple instances.
- For Cloud SQL attach the instance and grant Cloud SQL Client to the service
  identity in a paid project (Starter Tier does not allow IAM edits; AI Studio
  integration handles it there).

## 5. HTTPS, cookies, CORS, OAuth

- Cloud Run and `.ai.studio` URLs provide HTTPS at the Google front end.
- Set `CLOUD_PUBLIC_ORIGIN` to the actual HTTPS origin. Do not set it to
  `https://aksara-cuy.bbroot.com` until that hostname resolves and serves
  HTTPS end to end (currently blocked).
- Set `CLOUD_TRUST_PROXY=true` (baked in Dockerfile.cloudrun) so client IP and
  `x-forwarded-proto` are honored. Cookie `Secure` follows the forwarded HTTPS
  scheme; `CLOUD_COOKIE_SECURE=true` can force it.
- OAuth callback URLs:
  `https://<actual-origin>/api/cloud/oauth/<provider>/callback`.
- CORS allows gateway origins; API keys stay in headers (never query strings).

## 6. Verification checklist (all live items NOT TESTED here)

- [ ] `GET /api/cloud/health` returns 200, `database.ok: true`, no secrets.
- [ ] Migrations applied; `--status` shows `001_initial_cloud_schema`.
- [ ] `POST /api/cloud/auth/bootstrap` works once (201), second call 409.
- [ ] Login sets `Secure; HttpOnly; SameSite=Lax` cookie over HTTPS.
- [ ] `GET /v1/models` with `Authorization: Bearer 9rc_...` returns cloud list.
- [ ] `POST /v1/chat/completions` non-stream and stream work.
- [ ] `POST /v1/messages` and `POST /v1/responses` work (and are routed to
      `/api/cloud/v1/*`, not local SQLite).
- [ ] `POST /v1/embeddings` returns `404 cloud_route_not_found`.
- [ ] Rate limits (`429` + `Retry-After`), allowed models (`403`), budget
      (`402`), fallback works with a second provider connection.
- [ ] OAuth authorize → callback → refresh works with real credentials.
- [ ] Cron endpoints reject missing/wrong secret and return summaries with it.
- [ ] Logs contain no provider keys, bearer tokens, DB password, or session
      cookie values.
- [ ] Instance scales to zero and cold start still responds within startup
      timeout.
- [ ] `https://aksara-cuy.bbroot.com/` is **not** claimed unless DNS, TLS, and
      `/v1` end-to-end checks pass (currently BLOCKED by Starter Tier).

## 7. Rollback / teardown

- AI Studio: unpublish or delete the app (frees `.ai.studio` subdomain); delete
  the Cloud Run service revision if a bad deploy occurs.
- Database: migrations are reversible only with `--down` (destructive; drops
  Cloud Edition schema). Prefer restore from your own backup; Cloud SQL
  Developer Edition on Starter Tier has no backup/recovery feature.
- DNS: no DNS changes were made by this task, so there is no DNS rollback to
  perform. See [DNSHE_CUSTOM_DOMAIN.md](./DNSHE_CUSTOM_DOMAIN.md).
