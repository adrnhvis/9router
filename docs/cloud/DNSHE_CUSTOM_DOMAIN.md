# DNSHE Custom Domain Notes (`aksara-cuy.bbroot.com`)

Status: **NO DNS CHANGES MADE.** The hostname is currently not configured in
DNS. Custom domain attachment on Starter Tier is **BLOCKED** by Google's paid
project requirement. No registrar login, DNS API token, record creation, or
nameserver change was performed.

## Observed DNS state (queried 2026-12-17)

Public DNS queries (`Resolve-DnsName` and Google DNS-over-HTTPS resolver):

| Name / type | Result |
| --- | --- |
| `aksara-cuy.bbroot.com` A / AAAA / CNAME / TXT | **NXDOMAIN** (Status 3); no record exists. |
| `bbroot.com` A | `13.250.16.35` |
| `bbroot.com` AAAA / CNAME | None observed. |
| `bbroot.com` NS | `a.nic.dnshe.org`, `b.nic.dnshe.org` |
| `bbroot.com` TXT | `v=spf1 -all` |
| `bbroot.com` SOA | `a.nic.dnshe.org dns.dnshe.org`, serial `2026316712`, TTL 600 |
| RDAP `BBROOT.COM` | Registered 2025-12-14, expires 2029-12-14, status `clientTransferProhibited`, NS: `A.NIC.DNSHE.ORG`, `B.NIC.DNSHE.ORG` |

Interpretation: `bbroot.com` is delegated to DNSHE nameservers. The target
label `aksara-cuy` does not exist yet, so it cannot resolve to any Cloud Run
service and cannot serve HTTPS.

## DNSHE capability review (documentation, not account-verified)

From DNSHE's public pages (`dnshe.com`, `dnshe.com/dns.html`,
`dnshe.com/tos.html`):

- Free DNS hosting supports main domains and multi-level subdomains (example on
  the site includes `xx.xx.com` / `xx.xx.xx.com`).
- DNS API is advertised for record management; TTL can be as low as 1 second
  (minimum 1s), with unlimited record count on free DNS per comparison table.
- DNSSEC is listed as supported.
- DNSHE terms allow setting record quotas/limits for risk, abuse, or compliance;
  usage must comply with their terms.
- The service is a free/community DNS provider; no SLA was verified. Keep
  `bbroot.com` apex and NS unchanged unless the owner chooses otherwise.

## Why the custom domain cannot be used today

1. **Starter Tier blocks custom domains.** Google AI Studio docs state apps use
   free `.ai.studio` subdomains and custom domains require a paid Google Cloud
   project. Starter Tier cannot attach `aksara-cuy.bbroot.com`.
2. **AI Studio custom-domain UI limitation.** AI Studio docs state custom
   domains are bought/registered via Cloud Domains and only domains purchased
   in AI Studio in the same project appear under "Use a domain bought in AI
   Studio"; connecting externally registered domains is not supported there
   yet. `bbroot.com` is registered externally with DNSHE nameservers.
3. **Billing is prohibited in this task.** Upgrading/attaching billing is
   explicitly out of scope; do not attempt it.
4. **No DNS exists for the hostname.** Even after a paid project is available,
   a DNS record and ownership verification are required.

## Future paid-project options (do not execute without separate approval)

| Path | What would be needed | Notes |
| --- | --- | --- |
| Global external Application Load Balancer + serverless NEG (Google recommended) | Reserve a global static IP, create serverless NEG for the Cloud Run service, backend service + HTTPS proxy + managed certificate, then add `aksara-cuy` DNS record pointing to the LB IP in DNSHE. | Most control; requires paid project. |
| Cloud Run domain mapping (limited availability/preview) | Verify ownership in Search Console, add the record type/target displayed by Cloud Run console for `aksara-cuy` (historically a CNAME to `ghs.googlehosted.com` for subdomains, or A/AAAA where directed), wait for managed cert. | Preview/limited availability; verify support in target region. |
| Firebase Hosting → Cloud Run | Add Firebase Hosting site, connect Cloud Run service, add console-provided TXT/ownership and A/AAAA records at DNSHE. | Requires Firebase terms + setup; paid project for custom domain. |

### Placeholder DNS records (NOT ADDED)

Because DNSHE owns the `bbroot.com` zone, the likely change is a single record
at DNSHE (assuming the chosen target values from Google Console):

| Type | Host / Name | Value | TTL | Status |
| --- | --- | --- | --- | --- |
| CNAME (if Cloud Run domain mapping directs) | `aksara-cuy` (FQDN `aksara-cuy.bbroot.com`) | target from Google Cloud console (e.g. `ghs.googlehosted.com`) | 600 (or DNSHE min 1s) | NOT ADDED |
| OR A/AAAA (LB / Firebase Hosting) | `aksara-cuy` | IP(s) issued by Google Cloud/Firebase console | 600 | NOT ADDED |
| TXT (ownership verification, only if required) | `_google-site-verification` / apex or console-specified host | token issued by Google Search Console / Firebase | 600 | NOT ADDED |

Do **not** use placeholders literally; Google consoles generate the exact
target/token. Do not change apex `A 13.250.16.35`, NS, MX/SPF, or add unrelated
subdomains.

## Safe manual DNSHE procedure (later, with approval)

1. Confirm the user approves DNS changes and the paid HTTPS path.
2. Log in to `my.dnshe.com` (use 2FA if available; never share API tokens or
   commit them to the repo/env example).
3. Open the `bbroot.com` DNS zone; do not alter existing NS or apex records.
4. Add the single record provided by the chosen Google console for host
   `aksara-cuy` (or the exact verification host/token requested).
5. Wait for propagation; verify with:
   ```powershell
   Resolve-DnsName -Name aksara-cuy.bbroot.com -Type CNAME
   Resolve-DnsName -Name aksara-cuy.bbroot.com -Type A
   ```
   and Google DNS-over-HTTPS (`https://dns.google/resolve?name=aksara-cuy.bbroot.com&type=A`).
6. Confirm Google-managed certificate is provisioned (15–30 minutes per AI
   Studio docs; DNS propagation can take longer) and test HTTPS/redirects.
7. **Rollback:** delete only the added record(s) for `aksara-cuy` (and any
   verification TXT added solely for this); leave all existing DNSHE records
   intact.

No DNS records were modified by this task; there is nothing to roll back.
