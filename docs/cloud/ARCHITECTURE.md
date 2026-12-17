# Cloud Edition Architecture

## Goals

- Keep 9Router's provider routing behavior by reusing `open-sse` translators,
  provider metadata, executors, pricing, and token-refresh helpers.
- Make every piece of cross-request state durable in PostgreSQL so any number of
  stateless instances can serve the same traffic.
- Keep the existing local application untouched; the Cloud Edition is mounted
  under `/api/cloud/*` and bypasses the local dashboard password guard in
  `src/proxy.js`.
- Avoid process-local singletons as a source of truth. The only process-level
  caches are the `pg` connection pool, the JWT key derivation cache, and (when
  used) an optional request-scoped executor.

## Module map

```
src/cloud/
  config.js                 env contract and validation helpers
  http.js                   JSON/error helpers, body-size limit, error mapping
  validation.js             input validators for keys and providers
  auth/
    session.js              HS256 JWT cookie sessions, IP extraction
    apiKeyAuth.js           API key extraction/verification, model allow-lists
    guards.js               requireUser / requireAdmin / bootstrap / cron guards
    auditSafe.js            best-effort session peek for logout auditing
  security/
    secretBox.js            AES-256-GCM (v1.<iv>.<tag>.<ciphertext>)
    apiKey.js               key generation, SHA-256 hashing, constant-time compare
    password.js             bcrypt password hashing (bcryptjs, cost 12)
    redact.js               redaction of secrets in errors/logs
  db/
    client.js               pooled pg client on globalThis + test swap hook
    migrations.js           versioned SQL migrations (up/down)
    repositories.js         all SQL access, JSON mapping, CAS, leases
  coordination/
    lock.js                 durable lease locks in cloud_locks
    rateLimiter.js          per-key RPM, monthly budgets, generic buckets
  oauth/
    providers.js            reuses @/lib/oauth/providers glue; durable flow only
    state.js                SHA-256 state hash + encrypted PKCE verifier
    tokenRefresh.js         lease + CAS token refresh, cron sweep
  gateway/
    models.js               provider/model -> alias -> combo resolution, model list
    connections.js          active connections ordered by priority, credentials build
    sse.js                  streaming translation loop (no SQLite imports)
    nonStream.js            non-stream response conversion + usage extraction
    usage.js                pricing + best-effort usage persistence
    runner.js               fallback loop, error shaping, usage recording
    route.js                shared gateway request pipeline
```

Routes live in `src/app/api/cloud/**/route.js`. Every route exports
`runtime = "nodejs"` and `dynamic = "force-dynamic"`. Upstream API routes are
stateless.

## Request flow: gateway

1. `handleGatewayRequest` checks configuration, authenticates the API key
   (`Authorization: Bearer`, `x-api-key`, or `x-goog-api-key`; never query
   strings), then enforces the durable per-key RPM limit and monthly budget.
2. The JSON body is read with a size cap (default 4.5 MB).
3. `runGateway` resolves the requested model:
   - exact alias in `cloud_model_aliases`, else
   - combo in `cloud_combos` (ordered), else
   - literal `provider/model` parsed through `open-sse/services/model.js`.
4. Candidates are filtered against the key's `allowedModels`; only candidates
   that are permitted survive. If none are permitted, the request fails 403.
5. For each candidate, `resolveConnections` loads active provider connections
   ordered by `(priority, created_at)`. Credentials are decrypted in memory.
   OAuth connections that are within the refresh lead window are refreshed
   before the call (coordinated by lease + CAS).
6. For each connection in order:
   - `translateRequest(sourceFormat, targetFormat, ...)` converts the client body
     to the provider format.
   - `getExecutor(provider).execute(...)` sends the upstream request.
   - On a retryable status (401/403/408/409/429/500/502/503/504) or network
     error, the next connection is tried.
   - On success, the response is streamed/translated back to the client's
     format. Usage is extracted from upstream chunks and persisted
     best-effort to `cloud_usage`.
7. If every connection fails, a sanitized error is returned. Upstream bodies,
   provider keys, and bearer tokens are redacted.

## Request flow: dashboard / OAuth

- Dashboard endpoints use the `9r_cloud_session` HttpOnly cookie (HS256 JWT,
  8 hour expiry) carrying the user id, role, and `session_version`. Every
  request reloads the user and rejects disabled users or stale session versions.
- OAuth authorization stores a SHA-256 hash of `state`, the encrypted PKCE
  verifier, provider, redirect URI, user, and expiry in `cloud_oauth_states`.
- The callback atomically marks the state row consumed (single use), decrypts
  the verifier, calls the existing `exchangeTokens` provider glue, and stores
  normalized tokens encrypted in `cloud_providers`.
- Token refresh uses a lease in `cloud_locks` and `credential_version`
  compare-and-swap so a stale refresh never overwrites a newer token.

## Data model

| Table | Purpose |
| --- | --- |
| `cloud_schema_migrations` | applied migration versions |
| `cloud_settings` | reserved key/value settings |
| `cloud_users` | email, password hash, role, active flag, session version |
| `cloud_api_keys` | hashed keys, prefix/last4, expiry, limits, allowed models |
| `cloud_providers` | provider connections, encrypted credentials, credential version |
| `cloud_model_aliases` | alias -> `provider/model` mapping |
| `cloud_combos` | named ordered model lists |
| `cloud_usage` | per-request token/cost log |
| `cloud_audit_log` | security-relevant admin/user events |
| `cloud_oauth_states` | hashed single-use OAuth state + encrypted verifier |
| `cloud_rate_limits` | fixed-window durable counters |
| `cloud_login_attempts` | durable failed-login counters and progressive lockout |
| `cloud_locks` | expiring leases for cross-instance coordination |

All JSON-bearing columns use `TEXT` so the schema works on any PostgreSQL host.
Credentials, key hashes, and state rows are stored encrypted/hashed; no table
stores plaintext API keys or provider secrets.

## Why not reuse `chatCore` directly?

`open-sse/handlers/chatCore` and the streaming handlers import the local
SQLite-backed `@/lib/usageDb.js` and other local state. Reusing them directly
would either drag the local database into the cloud path or require invasive
changes to shared modules. The Cloud Edition instead reuses the pure pieces
(`translateRequest`, `translateResponse`, `initState`, `parseSSELine`,
`hasValuableContent`, `formatSSE`, usage tracking helpers, pricing, token
refresh, OAuth provider glue) and implements a small orchestration layer that
persists usage to PostgreSQL.

## Known limitations

- Real PostgreSQL behavior (including `ON CONFLICT` arithmetic and timestamp
  comparisons) is not verified; only `pg-mem` ran. See TESTING.md.
- Migration concurrency relies on the version primary key; run migrations from
  one deploy step.
- Gateway supports text chat formats only (OpenAI Chat, Claude Messages,
  OpenAI Responses) plus model listing. Image/embedding/audio endpoints are not
  ported.
- No retry/backoff within a single connection beyond what the upstream executor
  itself performs; fallback is across configured connections.
- Cost accounting relies on `open-sse` pricing tables; unknown models record 0.
