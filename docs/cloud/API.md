# Cloud Edition API

Base URL is your deployment origin. All endpoints are under `/api/cloud`.

## Authentication summary

| Caller | Credential |
| --- | --- |
| Dashboard / admin routes | `9r_cloud_session` HttpOnly cookie from login/bootstrap |
| Gateway `/api/cloud/v1/*` | API key via `Authorization: Bearer <key>`, `x-api-key`, or `x-goog-api-key` |
| `POST /api/cloud/auth/bootstrap` | `x-bootstrap-token: <CLOUD_BOOTSTRAP_TOKEN>` |
| `/api/cloud/cron/*` | `x-cron-secret: <secret>` or `Authorization: Bearer <secret>` |
| `/api/cloud/oauth/[provider]/callback` | Provider redirect (`state` binds the user; no cookie required) |

Roles: `user` and `admin`. Admin-only routes are noted below. Non-admin users
own their API keys and see only their own usage/keys; admins can pass
`?all=true` on list/usage endpoints where noted.

## Error format

Non-gateway endpoints:

```json
{ "error": { "code": "invalid_request", "message": "human readable message" } }
```

Gateway endpoints use OpenAI-style errors:

```json
{ "error": { "message": "...", "type": "invalid_request_error", "code": "model_not_allowed" } }
```

Claude Messages gateway endpoints use:

```json
{ "type": "error", "error": { "type": "authentication_error", "message": "..." } }
```

Common statuses: `400` validation, `401` unauthenticated/bad key, `402` monthly
budget exceeded, `403` forbidden/model not allowed, `404` not found/unknown
provider, `405` method not allowed, `409` conflict, `413` body too large, `429`
rate limited/locked (includes `Retry-After`), `502` upstream failure, `503`
cloud not configured / no active connection, `500` internal.

## Health

### `GET /api/cloud/health`

Public, soft-gated. Returns `200` only when the database is configured and
reachable; otherwise `503`. Never returns secrets.

```json
{
  "service": "9router-cloud",
  "ok": true,
  "database": { "configured": true, "ok": true, "latencyMs": 2 },
  "features": { "postgres": true, "credentialEncryption": true, "sessions": true, "bootstrap": true, "cron": true }
}
```

## Auth

### `POST /api/cloud/auth/bootstrap`

Creates the first admin account. Requires `x-bootstrap-token`. Returns `409`
if any user already exists. Sets the session cookie.

Request: `{ "email": "admin@example.com", "password": "at-least-10-chars" }`
Response `201`: `{ "user": { "id", "email", "role", "isActive", "sessionVersion", ... } }`

### `POST /api/cloud/auth/login`

Request: `{ "email", "password" }`. On success returns `{ "user": ... }` and sets
the session cookie. Bad credentials return `401`. After 5 failures the account
bucket locks and returns `429` with `Retry-After` (progressive 30s → 2m → 10m → 30m).

### `POST /api/cloud/auth/logout`

Clears the session cookie and audits the event if a valid session was present.

### `GET /api/cloud/auth/session`

Requires session. Returns `{ "user": ... }`.

### `POST /api/cloud/auth/password`

Requires session. Request:
`{ "currentPassword": "...", "newPassword": "at-least-10-chars" }`.
Verifies the current password, updates the hash, increments `sessionVersion`,
sets a new session cookie, and invalidates older cookies.

## API keys (dashboard session)

### `GET /api/cloud/keys`

Lists the caller's keys without secrets or hashes. Admins may pass `?all=true`
to list every user's keys. Fields include `id`, `name`, `prefix`, `last4`,
`isActive`, `expiresAt`, `rateLimitPerMin`, `monthlyBudgetUsd`, `allowedModels`,
`createdAt`, `lastUsedAt`, `revokedAt`.

### `POST /api/cloud/keys`

Request:

```json
{
  "name": "laptop",
  "expiresAt": "2027-01-01T00:00:00.000Z",
  "rateLimitPerMin": 60,
  "monthlyBudgetUsd": 25,
  "allowedModels": ["openai/*", "fast"]
}
```

Only `name` is required. Response `201` includes the secret **once**:

```json
{
  "key": { "id": "...", "name": "laptop", "prefix": "9rc_ab12cd", "last4": "wxyz", "isActive": true, "allowedModels": ["openai/*", "fast"] },
  "secret": "9rc_...",
  "warning": "Store this secret now; it is shown only once and cannot be recovered."
}
```

### `PATCH /api/cloud/keys/:id`

Partially updates `name`, `expiresAt`, `rateLimitPerMin`, `monthlyBudgetUsd`,
`allowedModels`. Users may only update their own keys (admins any key). Returns
`404` if not found/owned.

### `DELETE /api/cloud/keys/:id`

Soft-revokes a key (sets inactive + `revokedAt`). Users may only revoke their
own keys. Returns the updated key.

## Providers (admin only)

Provider credentials are write-only and encrypted at rest. List/detail
responses never include credentials.

### `GET /api/cloud/providers`

Returns `{ "providers": [...] }` without credentials.

### `POST /api/cloud/providers`

Request:

```json
{
  "provider": "openai",
  "name": "primary",
  "authType": "apikey",
  "priority": 1,
  "isActive": true,
  "baseUrl": null,
  "credentials": { "apiKey": "sk-..." }
}
```

- `provider` must be a known `open-sse` provider id or an
  `openai-compatible-*` / `anthropic-compatible-*` id.
- `credentials` is required for `apikey` connections; `oauth` connections are
  normally created by the OAuth callback.
- `baseUrl` is optional for compatible/custom endpoints (`http`/`https`).
- Returns `201` with the provider metadata (no credentials).

### `GET /api/cloud/providers/:id`

Returns `{ "provider": {...} }` (no credentials) or `404`.

### `PATCH /api/cloud/providers/:id`

Updates `name`, `authType`, `priority`, `isActive`, `baseUrl`, and/or replaces
`credentials` (increments `credentialVersion`). Empty credentials object leaves
credentials unchanged. `provider` id is immutable.

### `DELETE /api/cloud/providers/:id`

Deletes the connection. Returns `{ "ok": true }` or `404`.

## Models, aliases, combos

### `GET /api/cloud/models` (session required)

Returns active providers (metadata only), models available for active
providers, aliases, and combos:

```json
{
  "providers": [{ "id", "provider", "name", "priority", "authType" }],
  "models": [{ "id": "openai/gpt-4o", "object": "model", "owned_by": "openai", "name": "GPT-4o" }],
  "aliases": [{ "alias": "fast", "target": "openai/gpt-4o-mini" }],
  "combos": [{ "id", "name": "smart", "models": ["openai/gpt-4o", "claude/..."] }]
}
```

### `GET /api/cloud/aliases` (session)

Returns `{ "aliases": [{ "alias", "target" }] }`.

### `POST /api/cloud/aliases` (admin)

Request: `{ "alias": "fast", "target": "openai/gpt-4o-mini" }`. Upserts.
`target` must contain `provider/model`.

### `DELETE /api/cloud/aliases?alias=fast` (admin)

Deletes an alias. `404` if missing.

### `GET /api/cloud/combos` (session)

Returns `{ "combos": [{ "id", "name", "models": [...] }] }`.

### `POST /api/cloud/combos` (admin)

Request: `{ "name": "smart", "models": ["openai/gpt-4o", "claude/claude-sonnet"] }`.
Combos are tried in order by the gateway.

### `DELETE /api/cloud/combos?id=...` (admin)

Deletes a combo.

## Usage and audit

### `GET /api/cloud/usage` (session)

Query params: `limit` (1–500, default 100), `since` (ISO date), `all=true`
(admin only; ignored for non-admins).

Returns:

```json
{
  "summary": { "requests": 3, "promptTokens": 120, "completionTokens": 60, "cost": 0.12, "byProvider": [...] },
  "entries": [{ "id", "ts", "provider", "model", "endpoint", "promptTokens", "completionTokens", "cost", "status", "latencyMs", "requestId", "errorCode" }]
}
```

### `GET /api/cloud/audit?limit=100` (admin)

Returns `{ "entries": [...] }` of audit events (`bootstrap_admin`, `login`,
`login_failed`, `logout`, `password_changed`, `api_key_created`, etc.).

## Admin users (admin only)

### `GET /api/cloud/admin/users`

Returns `{ "users": [...] }`.

### `POST /api/cloud/admin/users`

Request: `{ "email", "password", "role": "user" | "admin" }`. Duplicate email
returns `409`.

### `PATCH /api/cloud/admin/users/:id`

Request: `{ "isActive": true | false }`. Admins cannot deactivate themselves.
Disabling bumps `sessionVersion`, revoking existing sessions.

## OAuth

OAuth uses the existing provider registry (`src/lib/oauth/providers`) for every
provider whose flow is not `device_code`. State is stored hashed and single-use;
PKCE verifiers are encrypted.

### `POST /api/cloud/oauth/:provider/authorize` (session required)

Starts a flow. Returns:

```json
{
  "authUrl": "https://provider.example/authorize?...&state=...",
  "redirectUri": "https://your-origin/api/cloud/oauth/:provider/callback",
  "expiresAt": "2026-12-17T12:00:00.000Z"
}
```

Redirect URI uses `CLOUD_PUBLIC_ORIGIN` if set, otherwise the request origin.
Register that callback URL with the provider. Unsupported provider returns `400`.

### `GET /api/cloud/oauth/:provider/callback`

Provider redirects here with `code` and `state` (or `error`). The state must
exist, be unexpired, match the provider, and not have been consumed. On success
tokens are normalized (`accessToken`, `refreshToken`, `expiresAt`, ...), stored
encrypted in a new OAuth provider connection, and the response is JSON
`{ "ok": true, "provider": {...} }` or a minimal HTML page when the client
accepts `text/html`. Errors: `400` (`oauth_denied`, `invalid_state`, ...),
`502` (`oauth_exchange_failed`), `429` rate limited.

## Gateway (`/api/cloud/v1`)

Requires an API key. `OPTIONS` returns CORS preflight headers. Requests pass
through key validation → per-key RPM limit → monthly budget check → JSON body
parse (default 4.5 MB cap) → model resolution → provider fallback. Usage is
recorded best-effort for successes and failures.

### `GET /api/cloud/v1/models`

Returns models available from active providers plus aliases/combos, filtered by
the key's `allowedModels`:

```json
{ "object": "list", "data": [{ "id": "openai/gpt-4o", "object": "model", "owned_by": "openai", "name": "..." }] }
```

### `POST /api/cloud/v1/chat/completions`

OpenAI Chat Completions format (source format `openai`). Supports `stream: true`.
`model` may be `provider/model`, an alias, or a combo name.

### `POST /api/cloud/v1/messages`

Claude Messages format (source format `claude`; typically uses `x-api-key`).
Translates to the target provider format and back. Supports `stream: true`.

### `POST /api/cloud/v1/responses`

OpenAI Responses format (source format `openai-responses`). Supports
`stream: true`.

#### Model resolution order

1. Alias (exact name) → its `provider/model` target.
2. Combo (exact name) → each model in order.
3. Literal `provider/model` (provider alias resolved through `open-sse`).

For each candidate, active connections are tried in `(priority, created_at)`
order. Upstream 401/403/408/409/429/500/502/503/504 and network errors fall back
to the next connection. If all fail, the last sanitized error is returned.

#### Request headers

| Header | Purpose |
| --- | --- |
| `Authorization: Bearer 9rc_...` | API key (preferred) |
| `x-api-key: 9rc_...` | API key (also used by Claude clients) |
| `x-goog-api-key: 9rc_...` | API key (Gemini-style clients) |
| `content-type: application/json` | Required for POST bodies |

Responses include `X-Request-Id`. Rate-limited requests include
`X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, and
`Retry-After` on `429`. Streaming responses use `text/event-stream`. OpenAI and
Responses streams end with `data: [DONE]`; Claude streams do not.

## Cron endpoints

Both accept `GET` or `POST` and require `x-cron-secret` or
`Authorization: Bearer <secret>` (`CLOUD_CRON_SECRET` or `CRON_SECRET`).

### `/api/cloud/cron/token-refresh`

Refreshes OAuth connections whose `expiresAt` is within 120 seconds (or
already past), up to 50 per run, using lease + CAS. Returns:

```json
{ "ok": true, "scanned": 3, "due": 1, "refreshed": 1, "failed": 0, "skipped": 2 }
```

### `/api/cloud/cron/cleanup`

Deletes expired OAuth states, expired leases/rate-limit rows, and stale login
attempt rows. Returns `{ "ok": true, "oauthStates": 0, "coordination": { "locks": 0, "rateLimits": 0 }, "loginAttempts": 0 }`.
