# Domain Verification and HTTPS Status

Target: `https://aksara-cuy.bbroot.com/` and
`https://aksara-cuy.bbroot.com/v1`.

Status: **BLOCKED / NOT VERIFIED**. Do not claim this hostname or its HTTPS
endpoints work until DNS, ownership verification, TLS, and end-to-end API tests
actually pass. None of those were performed here, and making changes was
prohibited (no DNS changes, no billing, no paid resources, no new subdomain).

## Current evidence (queried 2026-12-17)

| Check | Result | Status |
| --- | --- | --- |
| `aksara-cuy.bbroot.com` A/AAAA/CNAME/TXT resolution | NXDOMAIN (Status 3) from Windows resolver and Google DNS-over-HTTPS | **FAIL / BLOCKED** (not configured) |
| `bbroot.com` delegation | NS `a.nic.dnshe.org`, `b.nic.dnshe.org`; apex A `13.250.16.35`; TXT `v=spf1 -all`; SOA DNSHE | Recorded, untouched |
| Registrar/RDAP | `BBROOT.COM` registered 2025-12-14, expires 2029-12-14, `clientTransferProhibited`, DNSHE NS | Recorded, untouched |
| AI Studio custom domain on Starter Tier | Docs: custom domains require paid Google Cloud project; Starter only gets `.ai.studio` | **BLOCKED** |
| AI Studio external-registrar domain attach | Docs: only domains bought in AI Studio appear in reuse list; external registrar support planned | **BLOCKED / NOT IMPLEMENTED** |
| Google domain ownership verification record | None present / process not started | **NOT TESTED / BLOCKED** |
| TLS certificate for `aksara-cuy.bbroot.com` | No hostname resolution, no certificate | **BLOCKED** |
| `https://aksara-cuy.bbroot.com/api/cloud/health` | Not reachable | **NOT TESTED / BLOCKED** |
| `https://aksara-cuy.bbroot.com/v1/*` | Not reachable | **NOT TESTED / BLOCKED** |
| Starter free URL `https://<app>.ai.studio` | No app published (requires user's Google account) | **NOT TESTED** |

## Why verification cannot proceed in this environment

1. Starter Tier does not permit custom domains (paid project + billing
   required); billing/upgrade is prohibited.
2. `bbroot.com` is managed at DNSHE and is not an AI Studio-purchased domain;
   Google ownership verification and DNS target records cannot be created
   without the domain owner's DNSHE account and explicit approval.
3. No Google Cloud / AI Studio account access is available here; no app was
   imported or published.
4. The task explicitly prohibits DNS, nameserver, existing-record, billing, or
   paid-resource changes; and prohibits claiming `aksara-cuy.bbroot.com` works.

## Paid-project verification plan (future, after explicit approval)

1. **Decide the HTTPS front end** (see
   [DNSHE_CUSTOM_DOMAIN.md](./DNSHE_CUSTOM_DOMAIN.md)): global external
   Application Load Balancer (Google recommended), Cloud Run domain mapping
   (limited/preview), or Firebase Hosting. AI Studio's own custom-domain panel
   only purchases/manages Cloud Domains domains and is not a path to attach
   the externally registered `bbroot.com` today.
2. **Verify domain ownership with Google**: add the exact verification record
   Google issues (typically a TXT record at the apex or a specified host in
   Google Search Console / Cloud console). Adding a verification TXT is
   additive; do not edit or remove the existing SPF TXT or apex A record.
3. **Create the host record** at DNSHE for `aksara-cuy` exactly as directed by
   the chosen Google console (CNAME for domain mapping, or A/AAAA for LB /
   Firebase Hosting). Use only the values shown in the console; TTL 600 or
   provider minimum 1s.
4. **Wait for propagation and certificate issuance** (AI Studio docs cite
   15–30 minutes for DNS/SSL; Cloud Run/LB managed certs can take longer).
5. **Run live end-to-end checks** (all **NOT TESTED** until then):
   - `nslookup`/`Resolve-DnsName` for `aksara-cuy.bbroot.com` shows expected
     record(s) and does not return NXDOMAIN.
   - `curl -fsS https://aksara-cuy.bbroot.com/api/cloud/health` returns 200
     with `database.ok: true`.
   - `curl -fsS -H "Authorization: Bearer 9rc_..." https://aksara-cuy.bbroot.com/v1/models`
     returns 200 Cloud model list.
   - `POST https://aksara-cuy.bbroot.com/v1/chat/completions` non-stream and
     `stream: true` SSE complete correctly.
   - `POST https://aksara-cuy.bbroot.com/v1/messages` and `/v1/responses` work;
     unsupported `/v1/embeddings` returns 404 `cloud_route_not_found`.
   - Login cookie has `Secure`, `HttpOnly`, `SameSite=Lax`; `CLOUD_PUBLIC_ORIGIN`
     matches the live origin; OAuth callback completes.
   - TLS certificate chain is valid and HTTP redirects to HTTPS.
6. **Rollback:** remove only the newly added `aksara-cuy` record and any
   verification record added solely for this; preserve all pre-existing DNSHE
   records. Restore DNSHE zone if needed via DNSHE history.

## Free Starter URL alternative (for initial testing only)

Use the AI Studio-provided `.ai.studio` URL for first live tests. Set
`CLOUD_PUBLIC_ORIGIN` to that URL, do not configure DNS, and do not present it
as the final `aksara-cuy.bbroot.com` deployment. This path is also **NOT
TESTED** because AI Studio publishing requires the user's account.

## Summary

- DNS records changed: **NO**
- Ownership verification completed: **NO**
- HTTPS/TLS provisioned for target: **NO**
- End-to-end target tests: **NOT TESTED / BLOCKED**
- `aksara-cuy.bbroot.com` working: **NOT CLAIMED**
