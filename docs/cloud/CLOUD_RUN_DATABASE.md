# Cloud Run PostgreSQL Database Guide

9Router Cloud Edition uses PostgreSQL as its only source of truth. There is no
SQLite or filesystem fallback. All Cloud gateway/orchestration code imports
`pg` via `src/cloud/db/client.js`.

Status: schema and pool code are implemented and tested only with `pg-mem` in
the authoring environment. **Real PostgreSQL, Cloud SQL, and Cloud Run
connectivity are NOT TESTED.** No database was provisioned or modified.

## Required schema

The migration CLI creates and tracks:

- `cloud_schema_migrations` (version ledger)
- `cloud_settings`
- `cloud_users`, `cloud_api_keys`
- `cloud_providers` (encrypted credentials, credential version CAS)
- `cloud_model_aliases`, `cloud_combos`
- `cloud_usage`, `cloud_audit_log`
- `cloud_oauth_states`
- `cloud_locks`, `cloud_rate_limits`, `cloud_login_attempts`

Apply migrations from one deploy step:

```bash
# External Postgres over TLS
export CLOUD_DATABASE_URL='postgres://USER:PASSWORD@HOST:5432/DB?sslmode=require'
export CLOUD_DATABASE_SSL=true
node scripts/cloud-migrate.mjs
node scripts/cloud-migrate.mjs --status

# Roll back the latest migration (destructive for 001; drops Cloud tables)
node scripts/cloud-migrate.mjs --down
```

Notes:

- URL-encode special characters in the password (`@` -> `%40`, `#` -> `%23`,
  etc.). The application also accepts `DATABASE_URL` or `POSTGRES_URL` if
  `CLOUD_DATABASE_URL` is unset, but prefer the explicit `CLOUD_DATABASE_URL`.
- `CLOUD_DATABASE_SSL=true` sets TLS with `rejectUnauthorized: false` (common
  for managed providers with private CAs). Use a provider-verified CA instead
  where available.
- The migration runner pins one pooled client per transaction and re-checks
  the version before applying; concurrent runners serialize on the version
  primary key. There is no automatic migration at app startup.
- `CLOUD_DB_POOL_MAX` defaults to 5; keep it small on Cloud Run / Starter
  resources. Transaction pooling is safe because the code holds no session
  state between statements.

## Option A: External managed PostgreSQL over TLS (recommended default)

Use any managed PostgreSQL reachable from Cloud Run's dynamic egress (for
example Neon/Supabase/other provider). Requirements:

- Network access from Cloud Run egress (no IP allow-list that blocks Cloud Run
 's dynamic addresses; use TLS + strong password / provider pooling).
- `CLOUD_DATABASE_URL` with SSL parameters and `CLOUD_DATABASE_SSL=true`.
- Run migrations from your workstation/CI before or after the first deploy.
- Backups/restore are your responsibility (provider-managed snapshots/PITR or
  `pg_dump`). Store `CLOUD_ENCRYPTION_KEY` separately from backups.
- Avoid using the same connection string for migrations and a small pool if the
  provider offers a direct vs pooled endpoint; transaction pooling works with
  this app, but migrations may need a direct connection.

This option does not depend on Starter Tier Cloud SQL quotas and is the most
testable deployment path.

## Option B: Cloud SQL for PostgreSQL Developer Edition (Starter Tier)

Per official Google AI Studio/Cloud SQL documentation:

- Starter Tier allows publishing **2 apps with Cloud SQL**.
- AI Studio provisions Cloud SQL for **PostgreSQL Developer Edition**
  (PostgreSQL 18) in a Google-managed Starter Tier project.
- Fixed configuration on Starter Tier: **0.5 vCPU, 2 GB RAM, 1 GB storage**;
  configuration cannot be changed without upgrading to a paid project.
- Scale-to-zero/auto-pause when there are no active connections; first request
  after idle may be slow.
- Developer Edition does **not** support HA, replicas, private networks, CMEK,
  or backup/recovery. Treat the 1 GB database as non-durable for production and
  export data yourself if needed.
- Developer Edition can only be created through Google AI Studio (not the
  Cloud console / gcloud / API / Terraform).
- Starter Tier cannot edit IAM/service accounts; AI Studio manages the Cloud
  SQL integration and app connection.

Connection from Cloud Run:

```text
CLOUD_DATABASE_URL=postgres://USER:PASSWORD@localhost/DB?host=/cloudsql/PROJECT:REGION:INSTANCE
CLOUD_DATABASE_SSL=false
```

`pg-connection-string` resolves the `host` query parameter to the Unix socket
path. The Cloud Run service must be attached to the Cloud SQL instance (the
socket is mounted at `/cloudsql/PROJECT:REGION:INSTANCE`). On Starter Tier,
AI Studio's Cloud SQL integration is expected to handle attachment; this was
**NOT TESTED**.

**Migration caveat:** the socket exists only inside the attached Cloud Run
instance/environment. You must run migrations from a socket-enabled environment
(e.g. AI Studio's build/agent environment, or a temporary Cloud Run container
execution with the socket attached) or use Cloud SQL Proxy if available.
Running `scripts/cloud-migrate.mjs` from a laptop cannot reach the socket
unless the proxy is running. Verify the actual AI Studio-provided environment
variables and socket mount before publishing; if AI Studio injects a different
variable name (e.g. `DATABASE_URL`) or sets the socket host itself, map it to
`CLOUD_DATABASE_URL` or rely on the `DATABASE_URL` fallback.

## Health and verification

- `GET /api/cloud/health` runs `SELECT 1`; returns `200` only when configured
  and reachable, else `503`. It reports `database.configured`, `database.ok`,
  and `latencyMs` without returning the URL or secrets.
- Live migration verification checklist (NOT TESTED here):
  - `--status` shows `1 001_initial_cloud_schema`.
  - Insert/select a user, API key, provider, alias/combo, usage row.
  - Concurrent login-lockout/rate-limit/OAuth-state/token-refresh CAS tests
    against real PostgreSQL.
  - Restart/redeploy Cloud Run and verify state persists.
  - Simulate Cloud SQL auto-pause and confirm cold-start within probe timeout.

## Backups, key rotation, and failure modes

- All authoritative Cloud state is in PostgreSQL; container filesystem is
  ephemeral.
- `CLOUD_ENCRYPTION_KEY` must be stored separately from the database. A DB
  restore without the matching key cannot decrypt provider credentials/OAuth
  states; rotate by re-entering provider credentials (v1 has no multi-key
  decrypt).
- Losing `CLOUD_JWT_SECRET` only invalidates dashboard sessions.
- Cloud SQL Developer Edition lacks backup/recovery; if using it on Starter,
  periodically export logical dumps (if possible in your environment) and keep
  secrets separate. External managed Postgres is recommended when recovery
  matters.
- If the database is unreachable, Cloud routes return `503`/`cloud_not_configured`
  or sanitized errors; health check returns `503`.
