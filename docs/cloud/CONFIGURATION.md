# Cloud Edition Configuration

All configuration is via environment variables. There is no file-based secret
fallback. See `.env.cloud.example` for a copyable template.

## Required

| Variable | Notes |
| --- | --- |
| `CLOUD_DATABASE_URL` | PostgreSQL connection string. Fallbacks: `DATABASE_URL`, `POSTGRES_URL`. Use a pooled/serverless endpoint if your host requires it; the code uses only transaction-scoped state, so transaction pooling is safe. |
| `CLOUD_ENCRYPTION_KEY` | Encrypts provider credentials and OAuth PKCE verifiers (AES-256-GCM). Must decode to 32 bytes: base64, base64url, or 64-char hex. Rotating it invalidates existing ciphertext. |
| `CLOUD_JWT_SECRET` | Signs dashboard session JWTs (HS256). Must be at least 32 characters. Fallback: `JWT_SECRET`. |

## Bootstrap and cron

| Variable | Notes |
| --- | --- |
| `CLOUD_BOOTSTRAP_TOKEN` | At least 16 characters. Required for `POST /api/cloud/auth/bootstrap`. Unset disables bootstrap. |
| `CLOUD_CRON_SECRET` | At least 16 characters. Accepted via `x-cron-secret` or bearer token on `/api/cloud/cron/*`. Fallback: `CRON_SECRET` (used by Vercel Cron). |

## Origin, cookies, proxies

| Variable | Default | Notes |
| --- | --- | --- |
| `CLOUD_PUBLIC_ORIGIN` | request origin | Public HTTPS origin used to build OAuth redirect URIs. Set this in production. |
| `CLOUD_TRUST_PROXY` | `true` when `VERCEL=1`, else `false` | When true, client IP is read from `X-Forwarded-For` / `X-Real-IP`. Only enable behind a proxy that overwrites these headers. |
| `CLOUD_COOKIE_SECURE` | auto | `true`/`false` to force the `Secure` cookie attribute. Auto uses request protocol (`x-forwarded-proto` or URL). |
| `CLOUD_OAUTH_STATE_TTL_SECONDS` | `600` | Lifetime of OAuth state rows. |

## Limits and database

| Variable | Default | Notes |
| --- | --- | --- |
| `CLOUD_MAX_BODY_BYTES` | `4718592` (4.5 MiB) | Maximum JSON body size accepted by Cloud routes. |
| `CLOUD_DATABASE_SSL` | driver default | `true` enables TLS with `rejectUnauthorized: false`; `false` disables. Managed Postgres usually needs `true`. |
| `CLOUD_DB_POOL_MAX` | `5` | Pool size per process. Keep small on serverless platforms. |

## OAuth client overrides

Built-in OAuth providers come with their own public client configuration in
`src/lib/oauth/providers/`. To override per provider:

```
CLOUD_OAUTH_<PROVIDER>_CLIENT_ID
CLOUD_OAUTH_<PROVIDER>_CLIENT_SECRET
```

`<PROVIDER>` is the provider id uppercased with non-alphanumerics replaced by
`_` (e.g. `claude` → `CLOUD_OAUTH_CLAUDE_CLIENT_ID`). Check the provider
implementation for which values are actually consumed; the Cloud Edition's
`getOAuthClientConfig()` helper simply exposes these values. Register the
callback URL `<CLOUD_PUBLIC_ORIGIN>/api/cloud/oauth/<provider>/callback` with
each provider.

## Generating values

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"      # encryption key
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"   # JWT / tokens / cron
```

## Existing local 9Router variables

The local dashboard and `/v1/*` routes still read their existing `.env`
configuration; the variables above do not change local behavior. Do not reuse
the local file-based dashboard password as Cloud authentication.

## Platform constraints (if evaluating hosting)

These are Vercel Functions limits for reference only; deployment is **blocked**
by policy (see [VERCEL_COMPLIANCE.md](./VERCEL_COMPLIANCE.md)):

- Node.js runtime only (`runtime = "nodejs"` on every route).
- Request body limit 4.5 MB on Vercel Functions (matches default body cap).
- Streaming responses are allowed; no response buffering in the gateway for
  streaming requests.
- Hobby function duration max 300s; Cloud cron/gateway routes self-limit to 60s.
- Bundle limit 250 MB; `pg` is listed in `serverExternalPackages` in
  `next.config.mjs`.
- Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`. The cron guard accepts
  `CRON_SECRET` as a fallback for `CLOUD_CRON_SECRET`.

No paid resources, billing changes, or DNS changes were made.
