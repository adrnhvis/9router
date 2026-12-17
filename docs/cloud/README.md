# 9Router Cloud Edition

A PostgreSQL-backed, multi-tenant, serverless-compatible implementation of the
9Router provider gateway. It reuses `open-sse` request/response translators and
provider executors while replacing local-SQLite orchestration with PostgreSQL,
encrypted credential storage, hashed API keys, durable rate limits, and
database-coordinated OAuth.

> **Status: PARTIALLY IMPLEMENTED.** The Cloud Edition is implemented and
> locally tested with an in-memory PostgreSQL emulator. It has **not** been run
> against a real PostgreSQL server, a real provider account, or Docker in the
> authoring environment (see [TESTING.md](./TESTING.md)).
>
> **Vercel deployment: BLOCKED.** Vercel's Acceptable Use Policy explicitly
> prohibits proxying and making the service available to third parties, and the
> Hobby plan is limited to personal/non-commercial use. See
> [VERCEL_COMPLIANCE.md](./VERCEL_COMPLIANCE.md). No deployment was attempted.
>
> The existing local dashboard and `/v1/*` routes keep using their local SQLite
> engine. The Cloud Edition lives under `/api/cloud/*` and does not claim feature
> parity with every existing 9Router feature (see "Scope and gaps" below).

## Documentation

- [ARCHITECTURE.md](./ARCHITECTURE.md) — data model, request flow, module map
- [SECURITY.md](./SECURITY.md) — encryption, API keys, sessions, lockout, abuse controls
- [API.md](./API.md) — every Cloud Edition endpoint with examples
- [CONFIGURATION.md](./CONFIGURATION.md) — environment variables and keys
- [OPERATIONS.md](./OPERATIONS.md) — migrations, local dev, Docker, cron, backups
- [VERCEL_COMPLIANCE.md](./VERCEL_COMPLIANCE.md) – honest deployment assessment
- [TESTING.md](./TESTING.md) – what is tested, how, and what is not

Cloud Run / AI Studio:

- [CLOUD_RUN_ARCHITECTURE.md](./CLOUD_RUN_ARCHITECTURE.md) – Cloud Run topology and runtime contract
- [CLOUD_RUN_DEPLOYMENT.md](./CLOUD_RUN_DEPLOYMENT.md) – deployment and verification checklist
- [AI_STUDIO_IMPORT.md](./AI_STUDIO_IMPORT.md) – importing the repo in AI Studio Build mode
- [CLOUD_RUN_ENVIRONMENT.md](./CLOUD_RUN_ENVIRONMENT.md) – environment variables and secrets
- [CLOUD_RUN_DATABASE.md](./CLOUD_RUN_DATABASE.md) – PostgreSQL/Cloud SQL setup, migrations, backups
- [CLOUD_RUN_TEST_RESULTS.md](./CLOUD_RUN_TEST_RESULTS.md) – what passed, what is untested or blocked
- [CLOUD_RUN_LIMITATIONS.md](./CLOUD_RUN_LIMITATIONS.md) – feature parity matrix and platform limits
- [DNSHE_CUSTOM_DOMAIN.md](./DNSHE_CUSTOM_DOMAIN.md) – DNSHE notes for `aksara-cuy.bbroot.com`
- [DOMAIN_VERIFICATION.md](./DOMAIN_VERIFICATION.md) – domain/HTTPS verification status

## Quick start (local)

Requirements: Node.js >= 20.18.1 and a PostgreSQL database.

```bash
# 1. Install
npm install --legacy-peer-deps

# 2. Configure
cp .env.cloud.example .env.cloud   # then fill in real secrets
# Generate values:
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"       # CLOUD_ENCRYPTION_KEY
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"    # JWT / bootstrap / cron secrets

# 3. Migrate
node --env-file=.env.cloud scripts/cloud-migrate.mjs

# 4. Run (use Node 22 --env-file or export variables manually)
npm run dev:webpack
```

Then:

```bash
# First admin (one-time, requires x-bootstrap-token)
curl -X POST http://localhost:20127/api/cloud/auth/bootstrap \
  -H "content-type: application/json" \
  -H "x-bootstrap-token: $CLOUD_BOOTSTRAP_TOKEN" \
  -d '{"email":"admin@example.com","password":"a-long-password"}'

# Log in (sets HttpOnly session cookie)
curl -i -X POST http://localhost:20127/api/cloud/auth/login \
  -H "content-type: application/json" \
  -d '{"email":"admin@example.com","password":"a-long-password"}'

# Create an API key (shown once), configure a provider, then call the gateway
curl -X POST http://localhost:20127/api/cloud/keys \
  -H "cookie: 9r_cloud_session=..." -H "content-type: application/json" \
  -d '{"name":"laptop"}'

curl -X POST http://localhost:20127/api/cloud/providers \
  -H "cookie: 9r_cloud_session=..." -H "content-type: application/json" \
  -d '{"provider":"openai","credentials":{"apiKey":"sk-..."}}'

curl -X POST http://localhost:20127/api/cloud/v1/chat/completions \
  -H "authorization: Bearer 9rc_..." -H "content-type: application/json" \
  -d '{"model":"openai/gpt-4o","messages":[{"role":"user","content":"hi"}]}'
```

## Scope and gaps (honest summary)

Implemented:

- PostgreSQL schema + versioned migrations (up/down) and CLI
- AES-256-GCM encrypted provider credentials, encrypted OAuth PKCE verifiers
- Hashed, show-once API keys with expiry, model allow-lists, RPM limits, monthly budgets
- Dashboard accounts with bcrypt password hashing (bcryptjs, cost 12), JWT session cookies, session invalidation on password change/disable
- Durable login lockout and request buckets in PostgreSQL
- OAuth authorize/callback for existing browser-redirect providers, single-use hashed state, cross-instance token refresh with lease + compare-and-swap
- OpenAI Chat Completions, Claude Messages, and OpenAI Responses gateway endpoints (streaming + non-streaming), model aliases and ordered combos, provider connection fallback, cost accounting
- Scheduled token refresh and cleanup routes protected by a shared secret
- Soft-gated health endpoint, usage reporting, audit log, admin user management
- 53 automated tests using `pg-mem` (see TESTING.md)

Not implemented / not verified:

- Live PostgreSQL queries, migrations, and concurrency were **not** exercised against a real PostgreSQL server (no local PG/Docker available). Only `pg-mem` was used.
- Real OAuth token exchange and refresh against provider endpoints were **not** exercised (no live credentials; unit tests mock token exchange/refresh).
- Existing dashboard UI does not have Cloud Edition screens; management is API-only.
- The local `/v1/*` routes, image/audio/embedding/TTS/STT endpoints, MCP, proxy pools, MITM, and other local-only 9Router features are not ported to `/api/cloud/*`.
- Device-code OAuth flows are intentionally unsupported.
- Vercel deployment is **BLOCKED** by platform policy, not merely unverified.
- `docker-compose.cloud.yml` was not started (Docker unavailable).
- No background worker process; cleanup/refresh run only via the cron endpoints.
