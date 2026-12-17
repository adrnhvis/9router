# Cloud Run Test Results

Date: 2026-12-17
Environment: Windows, Node.js 22.20.0, npm. No Docker, gcloud, or psql
installed. No Google AI Studio account access. No DNSHE account access.

Status legend: **PASS**, **FAIL**, **BLOCKED**, **NOT TESTED**,
**PARTIALLY SUPPORTED**.

## Automated Cloud Edition tests

Command: `npm run test:cloud`
(`vitest run --config tests/vitest.config.js tests/cloud`)

Result: **PASS** - 8 test files, **64 tests passed**, 0 failed (~11s).
Database is `pg-mem` (in-memory PostgreSQL emulator), not real PostgreSQL.

| Test file | Tests | Result | Coverage |
| --- | --- | --- | --- |
| `tests/cloud/security.test.js` | 9 | PASS | AES-256-GCM round-trip, unique IVs, tamper/AAD rejection, key formats, API key hash/compare, redaction |
| `tests/cloud/repositories.test.js` | 8 | PASS | Migrations up/idempotent/rollback, users, keys, provider encryption + CAS, aliases/combos/usage/audit, rate limits, lockout, OAuth state, leases |
| `tests/cloud/auth-routes.test.js` | 7 | PASS | Health (no secrets), bootstrap one-time, login, cookie attributes, lockout 429, session, logout, password change invalidation |
| `tests/cloud/admin-routes.test.js` | 7 | PASS | Key show-once/ownership, provider admin-only + encrypted credentials, aliases/combos, usage isolation, audit, user disable, cron secret |
| `tests/cloud/gateway.test.js` | 15 | PASS | Key rejection, non-stream chat, Claude Messages conversion, SSE stream + `[DONE]`, fallback, redacted errors, JSON-to-SSE, RPM 429, allowed models 403, budget 402, aliases/combos/listing, 503/400/404, upstream timeout and client abort |
| `tests/cloud/oauth.test.js` | 10 | PASS | Hashed/encrypted single-use state, authorize guard, callback exchange + encrypted storage, replay rejection, denial/failure, normalization, refresh lease + CAS, cron sweep |
| `tests/cloud/routing.test.js` | 5 | PASS | `CLOUD_STANDARD_V1` opt-in gate, cloud runtime detection, four-endpoint map, non-`/v1` passthrough, unsupported `/v1` -> `not_found` |
| `tests/cloud/proxy-routing.test.js` | 3 | PASS | Proxy leaves `/v1` untouched when flag off; rewrites `/v1/chat/completions` preserving query; JSON 404 for `/v1/embeddings` |

New regression tests added on this branch: standard `/v1` routing helper
(5), proxy rewrite/404 behavior (3), gateway upstream-timeout and
client-abort handling (3 of the 15 gateway tests). No failing test was
deleted or skipped.

## Production build

Command: `npm run build`

Result: **PASS**. Next.js 16.5.2 compiled all routes, including
`/api/cloud/*`, and `postbuild` copied static assets, `public`,
`custom-server.js`, and `cloud-run-server.js` into `.next/standalone`.

## Standalone Cloud Run entrypoint smoke test

Command shape: `PORT=18081 HOSTNAME=127.0.0.1 CLOUD_STANDARD_V1=true
CLOUD_TRUST_PROXY=true node cloud-run-server.js` (no database configured),
then HTTP requests with `curl`.

| Check | Result | Evidence |
| --- | --- | --- |
| Server starts from repo root and locates `.next/standalone/server.js` | PASS | `Ready` on `http://127.0.0.1:18081` |
| `GET /api/cloud/health` without DB | PASS (expected behavior) | `503` `{"error":{"code":"unhealthy",...}}`; no secrets |
| `GET /v1/models` | PASS | `401 missing_api_key`; `x-middleware-rewrite: .../api/cloud/v1/models` |
| `POST /v1/chat/completions` | PASS | Rewritten to `/api/cloud/v1/chat/completions`; `503 cloud_not_configured` (no DB) |
| `POST /v1/embeddings` | PASS | `404 cloud_route_not_found` |
| No local SQLite initialization in Cloud mode | PASS | Server log contains no `[DB] Driver: ...` line |

## Local mode regression smoke test

Command shape: same entrypoint without `CLOUD_STANDARD_V1` /
`CLOUD_TRUST_PROXY`.

| Check | Result | Evidence |
| --- | --- | --- |
| `GET /v1/models` stays on the local route | PASS | `401 {"error":"API key required for remote API access"}` (no Cloud rewrite header) |
| Local SQLite engine still initializes | PASS (expected local behavior) | `[DB] Driver: better-sqlite3 | file: ...\9router\db\data.sqlite` |

## Static checks

| Check | Result | Notes |
| --- | --- | --- |
| Lint | **NOT TESTED** | `eslint` is a devDependency but the repo has no `eslint.config.*`/`.eslintrc*` and no lint script; ESLint 9 cannot run without a config. Adding a project-wide config was out of scope. |
| Type checking | **NOT TESTED** | The project is JavaScript with no `tsconfig.json`/`jsconfig.json` and no `checkJs` setup. |

## Docker

| Check | Result | Notes |
| --- | --- | --- |
| `docker build -f Dockerfile.cloudrun` | **NOT TESTED** | Docker is not installed in the authoring environment. |
| Container run / smoke test | **NOT TESTED** | Same reason. The entrypoint was smoke-tested directly with Node instead. |

## Integration tests that could not be run here

| Area | Status | Reason |
| --- | --- | --- |
| Real PostgreSQL (queries, migrations, concurrency, CAS/leases) | **NOT TESTED** | No PostgreSQL server, `psql`, or Docker available; only `pg-mem`. |
| Cloud SQL Developer Edition (Unix socket, auto-pause) | **NOT TESTED / BLOCKED** | Requires AI Studio provisioning and a Cloud Run environment; no account access. |
| Live provider API calls (real upstream keys) | **NOT TESTED** | No provider credentials; executors mocked. |
| Live OAuth exchange/refresh | **NOT TESTED** | No provider accounts; token exchange mocked. |
| AI Studio GitHub import and publish | **NOT TESTED / BLOCKED** | Requires the user's Google AI Studio + GitHub accounts. |
| Public HTTPS deployment on `.ai.studio` URL | **NOT TESTED** | No app was published. |
| `https://aksara-cuy.bbroot.com/` / `/v1` | **BLOCKED** | Hostname is NXDOMAIN and Starter Tier requires a paid project for custom domains. |
| Docker image on Cloud Run | **NOT TESTED** | No Docker and no deployment access. |
| Load / concurrency test on 1 instance | **NOT TESTED** | No deployed service. |

## Summary

- Cloud unit/integration-style tests (`pg-mem`): **PASS (64/64)**
- Production build: **PASS**
- Standalone Cloud Run entrypoint (Cloud routing + no SQLite): **PASS**
- Local mode regression smoke: **PASS**
- Lint / typecheck: **NOT TESTED** (not configured in repo)
- Docker build/smoke: **NOT TESTED**
- Real PostgreSQL / live providers / live OAuth: **NOT TESTED**
- AI Studio import / public deployment: **NOT TESTED / BLOCKED**
- Custom domain: **BLOCKED**
