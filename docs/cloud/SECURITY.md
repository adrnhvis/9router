# Cloud Edition Security

## Secrets and configuration

- There is **no file-based fallback** for `CLOUD_JWT_SECRET` or
  `CLOUD_ENCRYPTION_KEY`. Missing or malformed values fail closed with a config
  error (HTTP 503 on routes).
- `CLOUD_JWT_SECRET` (or `JWT_SECRET`) must be at least 32 characters.
- `CLOUD_ENCRYPTION_KEY` must decode to exactly 32 bytes (base64, base64url, or
  64-character hex). Generate with `crypto.randomBytes(32)`.
- `CLOUD_BOOTSTRAP_TOKEN` and `CLOUD_CRON_SECRET` must be at least 16 characters
  (use 32+ random bytes in production). Cron also accepts `CRON_SECRET`, which is
  the variable Vercel Cron sends as a bearer token.
- Secrets are read from the environment only and are never written to the
  database, logs, responses, or the health endpoint.

## Provider credential encryption

- Algorithm: AES-256-GCM via `node:crypto` (`src/cloud/security/secretBox.js`).
- Format: `v1.<base64url iv>.<base64url authTag>.<base64url ciphertext>`.
- A fresh 12-byte IV is generated for every encryption (same plaintext encrypts
  differently).
- Associated data (AAD) binds ciphertext to its row: `providerConnection:<id>`
  for provider credentials and `oauthState:<stateHash>` for PKCE verifiers.
  Copying a ciphertext to another row fails decryption.
- The encryption key is never stored alongside ciphertext. Rotating
  `CLOUD_ENCRYPTION_KEY` makes existing provider credentials and OAuth states
  unreadable; re-enter credentials after rotation.
- Provider list/detail/usage APIs never return credentials. Provider writes are
  admin-only.

## API keys

- Format: `9rc_` + 32 random bytes (base64url). Only the SHA-256 hash is stored;
  the plaintext secret is returned exactly once at creation.
- Lookup hashes the presented key and queries by hash. Raw keys and hashes are
  never returned by list/update/revoke endpoints.
- Accepted headers: `Authorization: Bearer <key>`, `x-api-key`,
  `x-goog-api-key`. Query-string keys are rejected to avoid leaking through logs
  and referrers.
- Per-key controls: expiry timestamp, active/revoked flag, `rateLimitPerMin`,
  `monthlyBudgetUsd`, and `allowedModels` (exact, `*`, or trailing `*` prefix).
- Revocation is immediate (soft delete). Expired keys and owners of disabled
  users are rejected.

## Dashboard sessions

- HS256 JWT (`jose`) in the HttpOnly, SameSite=Lax cookie
  `9r_cloud_session`; `Secure` is set for HTTPS/production (override with
  `CLOUD_COOKIE_SECURE`). Max age is 8 hours.
- Tokens carry `session_version`. Every read reloads the user; changing the
  password or disabling the user increments `session_version`, immediately
  invalidating all older tokens. Logout clears the cookie (stateless JWT is not
  server-revoked individually).
- Passwords are hashed with bcrypt (`bcryptjs`, cost 12) using a per-password
  random salt; verification uses constant-time comparison. Minimum length is 10
  characters; values over 512 characters are rejected.

## Abuse controls

- **Login lockout** is durable in `cloud_login_attempts`: after 5 failed
  attempts within an hour, the bucket locks progressively
  (30s → 2m → 10m → 30m). Successful login clears the bucket. Locked accounts
  receive HTTP 429 with `Retry-After`.
- **Rate limits** live in `cloud_rate_limits` as atomic fixed-window counters:
  - per API key RPM (when configured),
  - monthly key budget checked against `cloud_usage` cost,
  - per-IP login bucket, bootstrap bucket, OAuth callback bucket, and per-user
    OAuth start bucket.
- `X-Forwarded-For` is only trusted when `CLOUD_TRUST_PROXY=true` or when
  `VERCEL=1` is present (Vercel overwrites client-supplied values). Do not
  enable it behind a proxy that passes client headers through.
- Request bodies are capped (`CLOUD_MAX_BODY_BYTES`, default 4.5 MB) before JSON
  parsing.

## OAuth

- Authorization state is a high-entropy value; only its SHA-256 hash is stored
  in `cloud_oauth_states`.
- PKCE verifiers are encrypted with the state hash as AAD.
- State rows are single-use (`consumed_at` set atomically via conditional
  `UPDATE ... RETURNING`), provider-bound, and TTL-bound (default 600s).
- Device-code flows are rejected because they need a polling channel outside
  the stateless browser redirect flow.
- Token refresh is coordinated across instances with a lease lock and CAS on
  `credential_version`; stale writes are discarded.

## Error handling and redaction

- `redactString` strips `Bearer` tokens, common key shapes (`sk-...`, `9rc_...`,
  etc.), and secret-like JSON fields before errors are returned/logged.
- Upstream error bodies are truncated to 512 characters and redacted.
- Unhandled database/internal errors return a generic 500; details go to
  `console.error` redacted.
- API error responses use a consistent JSON shape (OpenAI or Claude style for
  gateway endpoints).

## Transport

- This code does not terminate TLS. Deploy behind HTTPS; `Secure` cookies and
  OAuth redirect URIs require HTTPS in production.
- CORS is enabled for gateway endpoints and preflight handling is provided.
  Dashboard/admin endpoints should be called from a trusted origin; note that
  cookie auth uses `SameSite=Lax`.

## Known security gaps / caveats

- Dashboard endpoints rely on `SameSite=Lax` cookies; there is no explicit CSRF
  token. State-changing admin endpoints should not be exposed cross-site.
- Logout clears the cookie but cannot revoke a stolen JWT before its 8 hour
  expiry unless the user's `session_version` changes.
- Bootstrap checks `countUsers()` before creating the first admin; two
  simultaneous bootstrap requests with the valid token could theoretically
  race. Use a long random bootstrap token and rotate/unset it after setup.
- Rate limits are fixed-window (not sliding) and stored in PostgreSQL, so they
  hold across instances but can allow bursts at window boundaries.
- The local SQLite features and the Cloud Edition share the same process when
  running the full app. Cloud routes bypass the local dashboard guard, so do not
  expose the local `/v1/*` or dashboard on the same public host unless intended.
- Not independently audited; no penetration testing was performed.
