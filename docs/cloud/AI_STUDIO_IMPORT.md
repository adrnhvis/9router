# AI Studio GitHub Import Guide

Status: **NOT EXECUTED**. Importing requires the user's Google AI Studio and
GitHub accounts; no Google account actions, publishing, or billing changes were
made by this task.

## Supported import path (per official AI Studio docs)

Google AI Studio Build mode imports existing code through:

1. Open [Google AI Studio Build mode](https://aistudio.google.com/apps).
2. In the prompt input, open the **Add files (+ icon)** menu.
3. Select **Import from GitHub**.
4. Choose the repository and the branch to import.

AI Studio supports full-stack web apps with a server-side **Node.js runtime**
and npm packages. AI Studio docs also describe linking an existing GitHub repo
and two-way sync through **Settings → GitHub**.

## Repository preparation checklist

- [ ] Push the feature branch only to the allowed remote (`adrnhvis`), never
      `origin` or `main`.
- [ ] Ensure `AGENTS.md` and prior audit docs are preserved and no secrets or
      `.env.cloud` files are committed (`.env*` is ignored and excluded from
      Docker builds).
- [ ] Confirm the branch selected in the import dialog is
      `feature/google-cloud-run-starter` (or the PR branch created from it).
      Do not modify `main` to perform the import.
- [ ] Confirm the repo is accessible to the GitHub account connected to AI
      Studio. Private-repository import permission was **NOT TESTED**; if the
      repo is private and not visible in the picker, use a public fork/copy or
      grant the GitHub App/AI Studio access, subject to user approval.
- [ ] Confirm package manager is **npm** and Node engine `>=20.18.1` is
      accepted by AI Studio's runtime (image uses Node 22).
- [ ] Confirm the build command used by AI Studio is `npm run build`
      (`next build --webpack` + standalone asset copy). `postbuild` copies
      static/public assets and `cloud-run-server.js` into `.next/standalone`.
- [ ] If AI Studio runs `npm start`, note it resolves to
      `node custom-server.js --port 20127`; the Next standalone server itself
      reads `PORT` from the environment, and `custom-server.js` preserves
      `X-Forwarded-*` and skips local background refresh when
      `CLOUD_STANDARD_V1=true` or `CLOUD_TRUST_PROXY=true`. For an explicit
      Cloud Run container build, use `Dockerfile.cloudrun` with
      `node cloud-run-server.js`.
- [ ] Do not let AI Studio's agent rewrite the Cloud Edition to SQLite,
      Firebase, Firestore, or a local filesystem; this app requires PostgreSQL
      via `CLOUD_DATABASE_URL`.

## Required runtime configuration before first publish

Add the following in AI Studio **Settings → Secrets** (or environment panel,
depending on the Build UI) before/while publishing. Values are placeholders;
never paste real secrets into chat or repository files:

| Variable | Required | Notes |
| --- | --- | --- |
| `CLOUD_DATABASE_URL` | Yes | PostgreSQL URL; for Cloud SQL use the `/cloudsql/...` host query form. |
| `CLOUD_DATABASE_SSL` | Depends | `true` for most external managed Postgres over TCP; unset/false for Cloud SQL socket. |
| `CLOUD_ENCRYPTION_KEY` | Yes | 32-byte base64/base64url/hex key. |
| `CLOUD_JWT_SECRET` | Yes | At least 32 random characters. |
| `CLOUD_BOOTSTRAP_TOKEN` | Yes initially | At least 16 chars; use once then treat as disabled/rotate. |
| `CLOUD_CRON_SECRET` | Yes for cron | At least 16 chars. |
| `CLOUD_PUBLIC_ORIGIN` | Yes | Actual published HTTPS origin (e.g. `https://<app>.ai.studio`); do not use the custom domain until it actually serves HTTPS. |
| `CLOUD_TRUST_PROXY` | Yes (`true`) | Cloud Run sets trusted forwarding headers. |
| `CLOUD_COOKIE_SECURE` | Optional (`true`) | Force Secure cookies if proxy protocol detection is ambiguous. |
| `CLOUD_STANDARD_V1` | Yes (`true`) | Enables standard `/v1/models`, `/v1/chat/completions`, `/v1/messages`, `/v1/responses` routing to Cloud Edition. |
| `CLOUD_MAX_BODY_BYTES` | Optional | Default 4.5 MiB. |
| `CLOUD_DB_POOL_MAX` | Optional | Default 5; keep small for Starter 0.5 vCPU Cloud SQL / single instance. |

Starter Tier does **not** include Secret Manager; AI Studio Secrets panel is
the intended store. There is no file-based secret fallback in Cloud Edition.

## Build and startup expectations

- `next.config.mjs` keeps `output: "standalone"` and `pg` in
  `serverExternalPackages`.
- Runtime image (`Dockerfile.cloudrun`) exposes `PORT=8080` and
  `HOSTNAME=0.0.0.0`, runs as `node`, and starts `node cloud-run-server.js`.
- Health/startup probe path: `/api/cloud/health` (HTTP GET; returns 503 if DB
  unreachable). TCP probe on the container port also works. If using an HTTP
  startup probe with Cloud SQL auto-pause, allow up to ~60–90s initial delay or
  a higher failure threshold; this is a recommendation, **NOT TESTED**.
- Startup fails fast only if the standalone `server.js` is missing; DB
  connectivity is not required for the process to bind the port, so health
  checks decide readiness.
- `CLOUD_PUBLIC_ORIGIN` must be updated after AI Studio shows the final URL,
  before OAuth authorize/callback flows are used.
- Register OAuth callbacks as
  `https://<actual-origin>/api/cloud/oauth/<provider>/callback`.

## Post-publish checks (must be run live by the user)

1. `GET https://<origin>/api/cloud/health` returns 200 with `database.ok: true`.
2. Run migrations against the production database (see
   [CLOUD_RUN_DATABASE.md](./CLOUD_RUN_DATABASE.md)); the app does not
   auto-migrate.
3. Bootstrap the first admin, verify `POST /api/cloud/auth/bootstrap` returns
   201 and a second call returns 409; then login and confirm cookie is `Secure`.
4. Create an API key, create a provider connection, call
   `GET https://<origin>/v1/models` and
   `POST https://<origin>/v1/chat/completions` with the key.
5. Verify `POST /v1/messages` and `POST /v1/responses` route to Cloud Edition
   (not local SQLite) and `POST /v1/embeddings` returns the Cloud JSON 404.
6. Verify SSE streaming terminates cleanly through Cloud Run and that a long
   stream respects the configured request timeout.
7. Verify no secrets appear in logs and that error responses are redacted.

All of the above live checks are **NOT TESTED** at the time of writing; no
public deployment was performed.

## Out of scope / prohibited actions in this task

- No DNS, nameserver, registrar, or `aksara-cuy.bbroot.com` record changes.
- No billing, payment method, paid Google Cloud project upgrade, or paid
  resources.
- No public deployment or claim that `aksara-cuy.bbroot.com` works.
- No new subdomain creation; target remains the existing requested hostname,
  but on Starter Tier only the free `.ai.studio` URL can be used.
