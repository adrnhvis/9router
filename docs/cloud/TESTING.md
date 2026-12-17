# Cloud Edition Testing & Verification Status

## Commands

```bash
# Cloud Edition test suite (Vitest, in-memory PostgreSQL via pg-mem)
npm run test:cloud
# equivalent: npx vitest run --config tests/vitest.config.js tests/cloud

# Production build (includes all /api/cloud routes)
npm run build
```

Last run in the authoring environment (Windows, Node 22.20.0):

- `tests/cloud`: **53 tests passed** across 6 files.
- `npm run build`: **passed**; Next.js listed all `/api/cloud/*` routes as
  dynamic server routes. (The build required adding the `react-is` peer
  dependency for the pre-existing Recharts dashboard page, which `npm install
  --legacy-peer-deps` had omitted.)

## What the tests cover

| File | Tests | Coverage |
| --- | --- | --- |
| `security.test.js` | 9 | AES-256-GCM round-trip, unique IVs, tamper/AAD rejection, key formats and invalid key rejection, API key generation/hash/constant-time compare, secret redaction |
| `repositories.test.js` | 8 | Migrations up/idempotency/rollback (pg-mem), user CRUD + password sessions, API key hashing/lookup/revocation/ownership, provider credential encryption + CAS version conflicts, aliases/combos/usage/audit, durable rate limits + progressive login lockout, OAuth state single-use/provider/TTL, lease locks |
| `auth-routes.test.js` | 7 | Health without secret leakage, bootstrap token/one-time/validation, login success/failure, cookie attributes, lockout 429 + Retry-After, session endpoint, logout cookie clearing, password change invalidating old sessions |
| `admin-routes.test.js` | 7 | Key show-once/list-no-secret/ownership/admin listing/revocation, provider admin-only + credential write-only/encrypted + metadata PATCH preserving credentials, aliases/combos/models listing + admin writes, per-user usage isolation and admin all, audit admin-only, user create/disable/self-disable guard, cron secret enforcement and empty summaries |
| `gateway.test.js` | 12 | Missing/malformed/query/revoked key rejection, non-stream chat with credential decryption + usage persistence, Claude Messages ↔ OpenAI conversion, OpenAI SSE streaming + single `[DONE]` + usage, fallback across connections, redacted upstream errors, JSON-to-SSE fallback, per-key RPM 429, allowed models 403, monthly budget 402, aliases/combos/model listing filtering, no-connection 503, invalid model 400, unknown provider 404 |
| `oauth.test.js` | 10 | Hashed/encrypted OAuth state storage + single use, authorize session guard + auth URL + state row, callback token exchange + encrypted credential storage + replay rejection, denial/exchange failure handling, token normalization, refresh via lease + CAS, fresh token skip, CAS conflict protection, refresh failure cleanup, cron sweep summary |

Test doubles / isolation:

- Database: `pg-mem` via `tests/cloud/helpers/cloudDb.js` swaps the global pool
  through `setPoolForTests`.
- Provider upstream: `open-sse/executors/index.js` is mocked in
  `gateway.test.js`; no real network calls are made.
- OAuth exchange and token refresh: `@/lib/oauth/providers/index.js` and
  `open-sse/services/tokenRefresh.js` are mocked in `oauth.test.js`.

## What is NOT tested

| Area | Status | Notes |
| --- | --- | --- |
| Real PostgreSQL | **NOT TESTED** | No local PostgreSQL/Docker in the authoring environment. SQL was exercised only under `pg-mem`, which differs in some edge semantics (e.g., `DROP TABLE` leaves primary-key relation names, `ON CONFLICT DO NOTHING RETURNING` behaved oddly). Run the checklist in OPERATIONS.md against real PostgreSQL. |
| Live provider API calls | **NOT TESTED** | All upstream calls were mocked. Real translator/executor compatibility for each provider was not verified in the Cloud path (though the same `open-sse` functions are used by the local app). |
| Live OAuth flows | **NOT TESTED** | No provider credentials/accounts were used; token exchange and refresh were mocked. |
| Vercel deployment | **BLOCKED** | Prohibited by Vercel policy (see VERCEL_COMPLIANCE.md); no deployment attempted. |
| Vercel Cron | **BLOCKED / NOT TESTED** | Routes tested locally; platform scheduling not exercised. |
| Docker Compose (`docker-compose.cloud.yml`) | **NOT TESTED** | Docker unavailable. |
| Migration CLI against real DB | **PARTIALLY TESTED** | Script syntax checked and missing-env exit code verified; migration logic tested only with `pg-mem` through Vitest. |
| Dashboard UI | **NOT IMPLEMENTED** | Cloud Edition is API-only; no UI screens were added. |
| Local SQLite routes regression | **NOT RE-RUN** | The Cloud changes do not modify local routes except the `/api/cloud` bypass in `src/proxy.js`; full existing test suite was not re-run. |
| Load/concurrency testing | **NOT TESTED** | Lease/CAS logic tested only sequentially with simulated interleaving. |
| Security audit / penetration test | **NOT DONE** | See SECURITY.md known caveats. |

## Known `pg-mem` vs PostgreSQL differences encountered

- Creating a table with `IF NOT EXISTS` over an existing table that has a
  primary key hit a pg-mem planner quirk; `ensureMigrationTable` now probes
  `information_schema` instead.
- `ON CONFLICT(name) DO UPDATE ... WHERE ... RETURNING *` did not apply the
  `WHERE` guard reliably in pg-mem; the lease-lock acquisition was rewritten as
  a conditional `UPDATE` followed by a guarded `INSERT` and is portable to real
  PostgreSQL.
- After `DROP TABLE`, pg-mem retained the primary-key relation name, so the
  migration rollback/reapply test re-creates a fresh in-memory database for the
  reapply assertion.
- Migration runner now pins a single `pool.connect()` client for transactions
  on real PostgreSQL; tests pass through that path with the pg-mem pool adapter.

## Summary status

- Local automated Cloud tests: **PASS (53/53)**
- Production build: **PASS**
- Real PostgreSQL integration: **NOT TESTED**
- Live provider/OAuth integration: **NOT TESTED**
- Docker Compose: **NOT TESTED**
- Vercel deployment: **BLOCKED**
