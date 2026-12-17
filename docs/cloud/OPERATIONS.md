# Cloud Edition Operations

## Database migrations

Schema is managed by `src/cloud/db/migrations.js` and recorded in
`cloud_schema_migrations`. The initial migration (`001_initial_cloud_schema`)
creates all Cloud Edition tables/indexes; its `down` drops them (destructive —
use only in development or with backups).

```bash
# Apply pending migrations
node --env-file=.env.cloud scripts/cloud-migrate.mjs

# Apply up to a specific version
node --env-file=.env.cloud scripts/cloud-migrate.mjs --to 1

# Show applied versions
node --env-file=.env.cloud scripts/cloud-migrate.mjs --status

# Roll back the latest applied migration (destructive for v1)
node --env-file=.env.cloud scripts/cloud-migrate.mjs --down
```

Without Node's `--env-file` flag, export the variables in your shell first.
`npm run cloud:migrate` runs the same CLI but does not load `.env.cloud`
automatically. For `--env-file`, Node >= 20.6 is required.

Migration behavior:

- On PostgreSQL the runner checks out **one pooled client** and keeps
  BEGIN/COMMIT and all statements on that connection.
- Each migration runs in its own transaction and re-checks the version before
  applying. `CREATE TABLE/INDEX IF NOT EXISTS` is used.
- Run migrations from a single deploy step. Concurrent runners can race: the
  version primary key rejects a duplicate and that transaction rolls back.
- There is no automatic migration at app startup; run the CLI before starting
  or deploying new code.

## Local development

```bash
npm install --legacy-peer-deps
# Start PostgreSQL (see below) or point CLOUD_DATABASE_URL at an existing DB
cp .env.cloud.example .env.cloud
node --env-file=.env.cloud scripts/cloud-migrate.mjs
npm run dev:webpack
```

The Cloud routes are served under `http://localhost:20127/api/cloud/*` by the
regular Next.js dev server. `src/proxy.js` bypasses the local dashboard guard
for `/api/cloud/*`.

### PostgreSQL with Docker Compose

`docker-compose.cloud.yml` starts only PostgreSQL 16 on `127.0.0.1:5432`.

```bash
export CLOUD_DB_PASSWORD='choose-a-strong-password'
docker compose -f docker-compose.cloud.yml up -d
docker compose -f docker-compose.cloud.yml ps
node --env-file=.env.cloud scripts/cloud-migrate.mjs
docker compose -f docker-compose.cloud.yml down        # keep volume
docker compose -f docker-compose.cloud.yml down -v     # delete data
```

**Not verified in the authoring environment** (Docker is not installed there).
The compose file was not executed. Treat it as untested convenience tooling.

## Running in production (self-hosted)

1. Provision PostgreSQL (managed or self-hosted) with backups/PITR enabled.
2. Set all required secrets (see CONFIGURATION.md). Use a long random
   `CLOUD_BOOTSTRAP_TOKEN`, complete the first admin bootstrap, then unset the
   bootstrap token (or leave bootstrap returning `409` after the first user).
3. Run migrations with `node --env-file=.env.cloud scripts/cloud-migrate.mjs`.
4. Build and start the app (`npm run build && npm start` or the existing
   Dockerfile flow). Place it behind HTTPS.
5. Configure an external scheduler to call the cron endpoints with the cron
   secret (or set up equivalent platform cron).

### Cron

Endpoints (GET or POST, authenticated with `x-cron-secret` or bearer):

- `/api/cloud/cron/token-refresh` — refreshes OAuth connections due within
  120 seconds, up to 50 per run.
- `/api/cloud/cron/cleanup` — deletes expired OAuth states, rate-limit rows,
  locks, and stale login-attempt rows.

Example external schedules (also listed in `vercel.json` for reference only):

- token refresh every 6 hours
- cleanup daily at 03:30 UTC

```bash
curl -fsS -H "authorization: Bearer $CLOUD_CRON_SECRET" \
  https://your-origin/api/cloud/cron/token-refresh
curl -fsS -H "authorization: Bearer $CLOUD_CRON_SECRET" \
  https://your-origin/api/cloud/cron/cleanup
```

If using Vercel Cron (blocked by policy), set `CRON_SECRET` to the same value as
`CLOUD_CRON_SECRET`; Vercel sends it as a bearer token. Hobby cron granularity
and invocation limits apply.

## Backups and recovery

- All authoritative Cloud state is in PostgreSQL. Back up the database with
  your provider's snapshot/PITR or `pg_dump`.
- `CLOUD_ENCRYPTION_KEY` must be stored separately from database backups. A
  database restore without the matching key cannot decrypt provider credentials
  or OAuth states.
- Losing `CLOUD_ENCRYPTION_KEY` requires re-entering provider credentials (and
  restarting in-progress OAuth flows).
- Losing `CLOUD_JWT_SECRET` logs all dashboard users out; passwords remain valid.

## Key and secret rotation

- **Encryption key**: no multi-key decrypt support exists in v1. Rotate by
  exporting credentials, changing the key, and re-creating provider connections
  (or adding a re-encryption tool). OAuth flows in progress must restart.
- **JWT secret**: change and restart; existing sessions become invalid.
- **Cron secret / bootstrap token**: change env and restart; old values stop
  working immediately.
- **Per-connection credentials**: `PATCH /api/cloud/providers/:id` with new
  `credentials` increments `credentialVersion`.

## Monitoring and troubleshooting

- `GET /api/cloud/health` returns `503` when the DB is unavailable/unconfigured
  and `200` when healthy. It never returns secrets.
- Check that `features.*` flags match your intended env.
- `503 cloud_not_configured` means `CLOUD_DATABASE_URL` is missing on that
  instance. `CloudConfigError` (e.g. missing encryption key/JWT secret) is also
  surfaced as `503`.
- `401 invalid_api_key` for a newly created key usually means it was revoked,
  expired, or copied incorrectly; keys are shown once.
- `429` includes `Retry-After`; check per-key RPM/budget and login lockout.
- OAuth `invalid_state` means state expired (default 600s), was already used,
  was for a different provider, or `CLOUD_PUBLIC_ORIGIN` changed between start
  and callback.
- Migration errors on real PostgreSQL: inspect the failing statement; the
  migration transaction rolls back so the database stays at the prior version.

## Post-deployment verification checklist

These items were **not** executed in the authoring environment and must be
verified on a real deployment before trusting the system:

- [ ] Run migrations against real PostgreSQL; verify tables/indexes and
      `--status`.
- [ ] Run concurrent insert/update paths against real PostgreSQL (rate limits,
      login lockout, OAuth state consume, token refresh CAS).
- [ ] Bootstrap admin, log in, change password, verify old session rejected.
- [ ] Create key, configure provider, call `/api/cloud/v1/chat/completions`
      (streaming and non-streaming) and `/messages`/`/responses`.
- [ ] Verify a real provider 429/5xx falls back to the second connection.
- [ ] Complete a real OAuth flow and verify refresh via cron + request path.
- [ ] Verify cron endpoints reject unauthenticated calls and run on schedule.
- [ ] Confirm HTTPS, `Secure` cookie, CORS, and that local `/v1/*` and dashboard
      are not unintentionally exposed.
- [ ] Confirm backups and separate storage of `CLOUD_ENCRYPTION_KEY`.
