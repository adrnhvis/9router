# Vercel Deployment Assessment

**Status: `VERCEL_PLATFORM_COMPLIANCE = BLOCKED`**

No Vercel deployment was attempted. No Vercel account, project, paid resource,
billing setting, domain, or DNS record was changed. `vercel.json` exists only to
document intended schedules/config for a platform that permits this workload;
its presence does **not** imply the workload is allowed on Vercel.

## What 9Router Cloud Edition is

It is an HTTP gateway/proxy that:

- accepts client requests under `/api/cloud/v1/*` on 9Router's own API keys,
- forwards prompts and streams responses to third-party LLM provider APIs using
  operator-supplied API keys or OAuth credentials, and
- supports multiple users/API keys on one deployment.

## What the Vercel terms say (checked 2026-12-17)

Source: <https://vercel.com/legal/acceptable-use-policy> (last updated
2026-04-21) and <https://vercel.com/legal/terms> (last updated 2026-10-19).

Vercel Acceptable Use Policy:

- §2 Prohibited Activities prohibits, among other things:
  - “Scrape, **proxy**, act as a VPN, or host media for hot-linking;”
  - “Rent, lease, loan, or sell access to, or otherwise attempt to transfer or
    **make the Services available to any third party**;”
  - “Create an undue burden on Vercel's or third party's websites,
    infrastructure, services or networks;”
  - “Develop a similar or competing product or service using the Services or
    Vercel's confidential information;”
  - For non-Enterprise subscriptions: “Use a service for an objectionable
    purpose.”

Vercel Terms of Service:

- §4 Hobby Plan: “You shall only use the Services under a Hobby plan for your
  personal or non-commercial use.” Vercel may disable or terminate Hobby
  projects at its discretion.
- §12 Usage Restrictions: “You will not, directly or indirectly: (i) sublicense,
  resell, rent, lease, transfer, assign, or otherwise commercially exploit or
  make the Services available to any third party; ... (iv) use the Services for
  timesharing or service bureau purposes or otherwise for the benefit of a
  third-party; ...”

## Why this blocks deployment

1. **The workload is a proxy.** Routing prompts to third-party LLM APIs and
   streaming responses back is the core function, and the policy explicitly
   lists "proxy" as a prohibited activity under §2. This applies regardless of
   whether the proxy is free or personal.
2. **Multi-tenant use makes it worse.** The Cloud Edition supports multiple
   users and API keys; exposing it to other people would also run into the
   third-party access restrictions in the Acceptable Use Policy §2 and Terms
   §12. Even single-user, it remains a proxy.
3. **Hobby is personal/non-commercial only**, and commercial use requires a paid
   plan and still would not remove the proxy restriction.
4. This is a policy judgment, not a technical limitation. Technically, the
   Next.js routes were written for Node runtime/streaming and respect Vercel's
   documented function limits (4.5 MB body, 60s route duration, `pg` external),
   but technical fit does not equal authorization.

## Is written approval a path?

Only Vercel Enterprise/other written authorization explicitly permitting this
gateway/proxy workload could make Vercel viable. That would require contacting
Vercel and likely a paid/Enterprise agreement. This task forbids paid resources,
billing changes, and DNS changes, so no such request or change was made.
Do not deploy until the account holder obtains explicit written confirmation
from Vercel.

## What was done instead

- Kept the implementation portable and standard Next.js/Node.js:
  - PostgreSQL via pooled `pg` (`DATABASE_URL` works), no Vercel-specific KV or
    filesystem state.
  - Durable coordination in PostgreSQL (leases, CAS, rate limits, OAuth state),
    so it runs on any container/VM platform with outbound HTTPS.
  - No `after()`/Vercel-only APIs; cron is exposed as authenticated HTTP routes
    callable by any scheduler.
- Added `vercel.json` with cron schedules solely as a reference configuration;
  deploying it to Vercel is not authorized.
- Documented alternative hosting (self-hosted Node/container + PostgreSQL) in
  OPERATIONS.md. Verify the chosen host's own AUP before deploying; some hosts
  also restrict proxy workloads.

## Status

| Check | Status |
| --- | --- |
| Vercel technical limits reviewed | PASS |
| Vercel policy compliance for proxy workload | **BLOCKED** |
| Deployment attempted | NO (blocked) |
| Paid plan / billing / DNS changes | NONE |
| Portable non-Vercel implementation | Implemented; live PostgreSQL testing NOT TESTED |
