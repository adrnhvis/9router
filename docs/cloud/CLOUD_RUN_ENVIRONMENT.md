# Cloud Run Environment Variables

All Cloud Edition configuration is via environment variables / AI Studio
Secrets. There is no file-based secret fallback. Never commit real values.

## Required for Cloud Edition

| Variable | Example / format | Notes |
| --- | --- | --- |
| `CLOUD_DATABASE_URL` | `postgres://user:pass@host:5432/db?sslmode=require` | Canonical PostgreSQL connection string. Falls back to `DATABASE_URL` / `POSTGRES_URL`. For Cloud Run + Cloud SQL Unix socket: `postgres://USER:PASSWORD@localhost/DB?host=/cloudsql/PROJECT:REGION:INSTANCE`. Password must be URL-encoded if it contains `@ : / ? #`. |
| `CLOUD_ENCRYPTION_KEY` | 32-byte base64 / base64url / 64-char hex | Encrypts provider credentials and OAuth PKCE verifiers (AES-256-GCM). Rotating invalidates existing ciphertext. |
| `CLOUD_JWT_SECRET` | random string >= 32 chars | Signs dashboard session JWT (HS256). Rotating logs all users out. |
| `CLOUD_PUBLIC_ORIGIN` | `https://<actual-origin>` | Public HTTPS origin used for OAuth redirect URIs. Must be the real live origin; not `aksara-cuy.bbroot.com` until it works. |
| `CLOUD_STANDARD_V1` | `true` | Enables `/v1/models`, `/v1/chat/completions`, `/v1/messages`, `/v1/responses` -> `/api/cloud/v1/*`. Unset/false keeps local `/v1` behavior. Baked into `Dockerfile.cloudrun`. |
| `CLOUD_TRUST_PROXY` | `true` | Trust `X-Forwarded-For` / `X-Forwarded-Proto` from Cloud Run. Baked into `Dockerfile.cloudrun`; required for source-based AI Studio runtime. |

## Bootstrap, cron, OAuth

| Variable | Notes |
| --- | --- |
| `CLOUD_BOOTSTRAP_TOKEN` | >= 16 chars. Required for initial `POST /api/cloud/auth/bootstrap`; unset/rotate after use (subsequent calls return 409 once an admin exists). |
| `CLOUD_CRON_SECRET` | >= 16 chars. Accepted as `x-cron-secret` or bearer on `/api/cloud/cron/*`. `CRON_SECRET` is a fallback name. |
| `CLOUD_OAUTH_<PROVIDER>_CLIENT_ID` | Optional per-provider OAuth client override, e.g. `CLOUD_OAUTH_CLAUDE_CLIENT_ID`. |
| `CLOUD_OAUTH_<PROVIDER>_CLIENT_SECRET` | Optional per-provider OAuth client secret. |
| `CLOUD_OAUTH_STATE_TTL_SECONDS` | Default `600`. |

## TLS, cookies, limits

| Variable | Default | Notes |
| --- | --- | --- |
| `CLOUD_DATABASE_SSL` | driver default | `true` enables TLS (`rejectUnauthorized: false`). Use `true` for managed Postgres over public TCP. Leave unset/`false` for Cloud SQL Unix socket. |
| `CLOUD_DB_POOL_MAX` | `5` | Pool size per process; keep small on 0.5–1 vCPU / single instance. |
| `CLOUD_MAX_BODY_BYTES` | `4718592` (4.5 MiB) | Request JSON body cap. Raise only if needed for large multimodal/context bodies; consider Cloud Run memory. |
| `CLOUD_COOKIE_SECURE` | auto | `true`/`false` override; auto uses `x-forwarded-proto`/URL. |
| `CLOUD_TRUST_PROXY` | `false` unless `VERCEL=1` | Must be `true` on Cloud Run. |

## AI Studio secret handling

- Starter Tier does **not** include Secret Manager. Store values using AI
  Studio's Secrets panel; they are injected server-side and are not exposed to
  client code.
- Do not include secrets in `.env` files in the repository or in Docker build
  context. `.dockerignore` excludes `.env*` (keeping only examples).
- Do not paste production secrets into AI Studio chat prompts; add them through
  the Secrets UI.
- Review logs after deploy; Cloud Edition redacts errors, but verify.

## Container/runtime variables

| Variable | Dockerfile.cloudrun value | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | Next production mode. |
| `PORT` | `8080` | Cloud Run injects `PORT`; standalone server reads it; image default 8080. |
| `HOSTNAME` | `0.0.0.0` | Required bind address in container. |
| `NEXT_TELEMETRY_DISABLED` | `1` | Disable telemetry. |

## Local variables that must NOT be relied on in Cloud

- Do not use the local dashboard password / `.env` dashboard auth for Cloud
  Edition. Cloud dashboard APIs use `9r_cloud_session` JWT cookies.
- Do not use local SQLite data files, `DATA_DIR`, or `~/.9router`. Cloud Run
  filesystem state is ephemeral and Cloud gateway does not use SQLite.
- Do not use `GEMINI_API_KEY` as a Cloud Edition API key; Cloud Edition API
  keys are created with `POST /api/cloud/keys` (`9rc_...`). A Gemini API key
  may be stored as an upstream provider credential if you connect a Gemini
  provider connection.

## Suggested AI Studio / Cloud Run settings summary

```
CLOUD_STANDARD_V1=true
CLOUD_TRUST_PROXY=true
CLOUD_DATABASE_SSL=true            # false/unset for Cloud SQL socket
CLOUD_DB_POOL_MAX=5
CLOUD_MAX_BODY_BYTES=4718592
CLOUD_PUBLIC_ORIGIN=https://<actual-app-origin>
```

No billing, DNS, or paid resources are required for the Starter free-URL path.
