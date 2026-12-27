# CROK Mail: decision, provider modes, hosting, cost reality, DNS

Owner: SBOT (software). Install: Admin (see [RUNBOOK.md](RUNBOOK.md)). App side: ME > Inbox (`/me/inbox`, S-430) and ME > Company mail (`/me/mail-settings`, S-440, admins only).

## 0. Mail is per company

Most companies running CROK already have mail. So mail is a **per-company setting** (one per CROK company/shop), chosen by that company's admin:

| Mode | What it is | Status in PR #38 |
|---|---|---|
| Off | No mail in CROK | Done (default) |
| Existing mail (IMAP / SMTP) | The company keeps its host (cPanel/Dovecot, Fastmail, Zoho, IONOS, GoDaddy, Exchange with IMAP, Proton Bridge...). Each person connects with their password or an app password | **Done**, tested live against Stalwart's IMAP + SMTP |
| Microsoft 365 / Outlook | "Sign in with Microsoft" (OAuth2 code flow + PKCE), mail through Microsoft Graph | **Done** (§0b), tested against mocked Entra + Graph; needs a real tenant test |
| Google Workspace / Gmail | OAuth2 sign-in (IMAP/SMTP with XOAUTH2) | Same: **scaffolded (TODO)** |
| CROK-hosted | Mailboxes on CROK's Stalwart, on `<company>.crok.us.com` or the company's own domain | **Done** (JMAP), tested live; MX/inbound path is the ops work below |

Every mode goes through one `MailAdapter` interface (`src/lib/mail/adapter.ts`), so ME > Inbox looks and works the same. Company secrets (OAuth client secret) and each person's mailbox credential are AES-256-GCM sealed with the key in `MAIL_CREDENTIAL_KEY`, bound to the company (and person). They never go back to the browser.

**OAuth app registration** (needed before the M365/Google modes can go live):
- Microsoft 365: see §0b for the step-by-step.
- Google: OAuth client (Web), redirect `https://<crok>/api/mail-oauth/google/callback`. `https://mail.google.com/` is a **restricted scope**: fine for an *Internal* app inside one Workspace org, but a public CROK-wide app needs Google's yearly CASA security assessment (paid, roughly $500-$4,500/yr through an assessor). Per-customer Internal apps avoid that.
- Until Google is live: Google works in IMAP/SMTP mode where the customer's admin allows app passwords (Google: yes with 2-step; Microsoft: being phased out for basic auth, so OAuth is the real answer there).

## 0b. Microsoft 365: how it works and how a company admin sets it up

**Why Graph, not IMAP/SMTP with XOAUTH2.** Graph is plain HTTPS with no long-lived connections. It does not need "Authenticated SMTP", which Microsoft turns off by default for every mailbox. Reply, reply-all and forward thread natively (`createReply`/`createForward`), and search and unread counts run on the server. With IMAP, every user's admin would have to turn SMTP AUTH back on, and Microsoft keeps tightening that. The `api: "imap"` setting from round 2 is ignored; Graph is the only path.

**Flow** (`src/lib/mail/ms-oauth.server.ts`, `src/lib/mail/adapters/graph.ts`, `src/routes/api/mail-oauth.microsoft.callback.ts`):
1. Starting sign-in:
   - In ME > Inbox the person clicks **Sign in with Microsoft**.
   - The server creates a PKCE verifier and a one-time nonce. It stores the verifier sealed in `mail_oauth_pending`, so it is never in a URL.
   - It signs `state = {user, company, nonce, expires in 10 min}` with HMAC-SHA256, using a key derived from `MAIL_CREDENTIAL_KEY`.
   - It then redirects to `login.microsoftonline.com/<tenant>/oauth2/v2.0/authorize`. The tenant is the company's tenant ID or `organizations`, and the request includes `domain_hint`.
2. The callback, `/api/mail-oauth/microsoft/callback`:
   - It **requires a signed-in CROK session**, and the state must verify for that same user and company.
   - The nonce is consumed once.
   - The server exchanges the code and verifier for tokens.
   - The tenant must match when a tenant GUID is configured.
   - The address from `/me` must be `@<company domain>`.
3. Tokens `{access, refresh, expiry, tid, oid}` are stored AES-256-GCM sealed in `mail_user_accounts`, bound to company and user.
   - The access token is refreshed when it has less than 2 minutes left.
   - Entra **rotates the refresh token** on each refresh, and the newest one is saved every time.
4. Errors:
   - consent needed (AADSTS65001): "your admin must approve CROK"
   - revoked or expired grant (`invalid_grant`, AADSTS50173/700082/70008): stored tokens are deleted and the person is asked to reconnect
   - Graph 401: one forced refresh, then retry
   - 429/503: wait for `Retry-After` when it is 8 s or less (at most 2 retries); otherwise "busy, try again in N seconds"
   - 403: an admin-consent hint
5. Disconnect (ME > Inbox, "Disconnect") deletes CROK's stored tokens immediately.
   - Microsoft has no per-app token revoke endpoint for a single user.
   - To also remove the grant at Microsoft, the person removes CROK at <https://myapps.microsoft.com>.
   - An admin can remove it under Entra > Enterprise applications > CROK Mail > Permissions, or by deleting the app.
6. Attachments: Graph accepts inline attachments up to **3 MB each**. Larger files need upload sessions, which is a TODO (`createUploadSession`).

**Step-by-step: registering the Entra app** (company admin, about 10 minutes; needs Application Administrator or Global Administrator):
1. Go to <https://entra.microsoft.com> > **Identity > Applications > App registrations > New registration**.
   - Name: `CROK Mail`.
   - Supported account types: **Accounts in this organizational directory only (Single tenant)**. See below for the multi-tenant option.
   - Redirect URI: platform **Web**, `https://<your CROK address>/api/mail-oauth/microsoft/callback`. It must match exactly, including https and with no trailing slash.
   - If CROK sits behind a different public URL than the one people browse, set `MAIL_PUBLIC_URL` on the deployment to that URL.
2. On the app's **Overview** page, copy the **Application (client) ID** and the **Directory (tenant) ID**.
3. Under **Certificates & secrets > Client secrets > New client secret**, choose an expiry (24 months maximum) and copy the **Value**, not the Secret ID.
   - Put a calendar reminder before it expires. When it does expire, sign-in fails with "client secret is wrong or expired".
4. Under **API permissions > Add a permission > Microsoft Graph > Delegated permissions**, add `offline_access`, `openid`, `profile`, `User.Read`, `Mail.ReadWrite` and `Mail.Send`.
5. Click **Grant admin consent for <org>** and confirm that every permission shows a green check.
   - Without this, users either get a consent prompt or, if user consent is disabled, a "needs admin approval" error.
6. In CROK go to **ME > Inbox > Company mail settings > Microsoft 365 / Outlook**.
   - Enter the tenant ID, client ID, client secret and company email domain, then Save.
   - Each person then clicks **Sign in with Microsoft** in ME > Inbox.
7. Optional: under Enterprise applications > CROK Mail > Properties, set **Assignment required = Yes** and assign only the people who should use CROK mail.

**Single-tenant or multi-tenant CROK app:**
- **Per-company single-tenant (the default above):** each customer registers their own app and enters its IDs.
  - Nothing is shared between companies, there is no Microsoft verification step, and it costs $0.
  - The cost is that each customer does about 10 minutes of setup.
- **One multi-tenant CROK app:** the owner registers it once with "Accounts in any organizational directory". Each company enters tenant `organizations` or its own tenant ID, plus the CROK client ID and secret.
  - Each customer's admin still grants consent once.
  - Even then, CROK checks the company email domain, and checks the tenant ID when one is given.
  - For this, the app should get **publisher verification**: a Microsoft Partner Network ID, free, and a verified domain on the app. Without it, Microsoft shows "unverified" on the consent screen, and many tenants block user consent to unverified multi-tenant apps.
  - Recommendation: start single-tenant, and switch once there are several M365 customers.

**Test without a real tenant:** `ms-graph.test.ts` uses mocked token and Graph endpoints. For screenshots, `MAIL_LAB_MS_LOGIN_BASE` and `MAIL_LAB_GRAPH_BASE` point at a local mock, but only with `MAIL_LAB_INSECURE=true`.

**Outbound relay is per company** (Brevo free / Amazon SES / CROK cloud mail server). The admin picks it in Company mail, the key is sealed, and the page shows SPF/DKIM records per relay. Applying it to Stalwart and the comparison table are in RUNBOOK §9c.

## 1. Decision: Stalwart

**CROK Mail runs on [Stalwart](https://stalw.art) (AGPL-3.0, Rust), v0.16.x, in its own unprivileged Debian 12 LXC.**

| | Stalwart | Mailcow | Mailu | docker-mailserver | Mox | Maddy |
|---|---|---|---|---|---|---|
| Shape | 1 binary, 1 service | ~18 Docker containers | ~10 containers | 1 container (Postfix+Dovecot+Rspamd) | 1 Go binary | 1 Go binary |
| Fits a plain LXC | Yes, native systemd | Needs Docker-in-LXC (nesting, fragile) | Docker | Docker | Yes | Yes |
| JMAP | **Yes** (RFC 8620/8621, + submission) | No | No | No | No (IMAP) | No (IMAP) |
| IMAP / SMTP submission | Yes | Yes | Yes | Yes | Yes | Yes |
| Spam filter | Built-in (rules, DNSBL, Bayes/classifier) | Rspamd | Rspamd | Rspamd/SpamAssassin | Built-in reputation | None (bring your own) |
| DKIM/SPF/DMARC/ARC/MTA-STS/DANE | All built-in, generates the DNS zone | Yes | Yes | Yes | Yes | DKIM/SPF/DMARC |
| Admin API to create mailboxes | **JMAP `x:Account/set`** (+ `stalwart-cli`) | REST API | REST API (limited) | CLI only (`setup email add`) | Admin web/CLI | CLI |
| Webmail | No (use CROK's ME > Inbox) | SOGo | Roundcube/SnappyMail | None | Basic | None |
| OIDC / LDAP / SQL directory | Yes | Partial | OIDC since 2024.06 | LDAP | No | LDAP/SQL |
| Upkeep | Low: one binary, built-in ACME, export/import | High | Medium | Medium | Low (one maintainer) | Low (small project, slow releases) |

Why Stalwart:
- **JMAP** means CROK's server-side mail client is plain HTTPS+JSON (one `fetch` per screen), which suits the app container and a Cloudflare Tunnel far better than holding IMAP sockets open.
- **Mailbox creation is an API call** (`x:Account/set` on `/jmap/`), so CROK can give every user an inbox under ME with one button.
- **One binary in one LXC**: no Docker-in-LXC, which Mailcow/Mailu/docker-mailserver would need on Proxmox.
- Spam filter, DKIM/SPF/DMARC/ARC, MTA-STS, TLS-RPT, ACME (including Cloudflare DNS-01) and its own backup export are built in.
- Verified on the box today: Stalwart v0.16.26 bootstrapped non-interactively, two accounts created through the admin API, mail sent between them through JMAP with an attachment, searched, downloaded. CROK's Inbox UI ran against it (screenshots in the PR).

Caveats, honestly: Stalwart is a smaller company (Stalwart Labs) and 0.x versions have changed config formats between releases (0.16 moved to a JSON registry). Pin the version, read release notes before upgrading, and keep the `--export` backup. The "Enterprise" features (e.g. web admin multi-tenancy, AI spam) are paid; nothing CROK needs is in that tier.

Docs used:
- Install on Linux: https://stalw.art/docs/install/platform/linux/
- Bootstrap mode: https://stalw.art/docs/configuration/bootstrap-mode/
- Account object / admin API: https://stalw.art/docs/ref/object/account/
- Management API: https://stalw.art/docs/development/api/
- Mailcow: https://docs.mailcow.email/ · Mailu: https://mailu.io/ · docker-mailserver: https://docker-mailserver.github.io/docker-mailserver/latest/ · Mox: https://www.xmox.nl/ · Maddy: https://maddy.email/

## 2. The real blocker: CROK's internet connection

What public DNS says today (read-only check, 2026-10-12):

| Record | Value | Problem |
|---|---|---|
| `crok.us.com MX` | `10 mail.crok.us.com.` | the owner's apex record; left as is |
| `mail.crok.us.com A` | `98.157.101.149` | Spectrum (Charter AS10796), Louisville |
| PTR of 98.157.101.149 | `syn-098-157-101-149.res.spectrum.com` | **Residential** reverse DNS; cannot be set to `mail.crok.us.com` |
| TCP 25 to that IP | closed/filtered | Port 25 blocked: the office line cannot be a public mail server |
| `crok.us.com TXT` | `v=spf1 mx -all`, plus a `protonmail-verification` record | the owner's personal setup; left as is |
| `_dmarc` | `p=none`, reports to Cloudflare | Left as is |

Spectrum residential service blocks port 25 in both directions, the IP is on "end-user" block lists, and Gmail/Microsoft reject or junk mail sent directly from residential IPs without a matching PTR. Running Stalwart at the office does not change that. So CROK-hosted mail needs either Cloudflare (inbound) + a relay (outbound), or a small VPS in front.

**`crok.us.com` itself (the apex) is the owner's personal concern and is out of scope.** The `protonmail-verification` record and the apex MX/SPF/DMARC records stay exactly as they are. Nothing in this plan repoints the apex MX; any change there happens only if the owner explicitly asks. All CROK mail work uses **subdomains** (`lab.crok.us.com` for the trial, `<company>.crok.us.com` for hosted customers) or customers' own domains, each with its own MX, so the apex is never touched.

### Recommended path (near $0), in two halves

**Inbound: Cloudflare Email Routing + an Email Worker -> Stalwart through the tunnel. $0** (Email Routing is free; Workers Paid is already on the account).
Cloudflare's MX servers accept the mail (they handle port 25, TLS and the public reputation side), an Email Worker hands the raw message to a tiny ingest service in the mail LXC through the Cloudflare Tunnel (Access service token, no open ports), and the ingest service delivers it to Stalwart on `127.0.0.1:25`, so Stalwart's spam filter and per-user delivery still run. Sketches: `email-worker.js`, `ingest/crok-mail-ingest.py`.
Limits to accept: Email Routing caps messages at 25 MiB; Cloudflare sees message metadata in transit (contents are not stored, but it is not "fully private"); Stalwart sees Cloudflare as the connecting IP, so SPF must be judged from Cloudflare's own `Received-SPF`/ARC result. Email Routing alone is forward-only; the Worker is what makes it land in our own server. Email Routing works for subdomains of a zone on our Cloudflare account (so `<company>.crok.us.com` is fine) but **not for customers' own domains** (their zones are not on our account): those need the VPS MX below. **Prototype on `lab.crok.us.com` first.**

**Outbound: Stalwart -> SMTP relay ("smarthost") on port 587/2525.** Spectrum blocks outbound 25 only, and relays listen on 587/2525.

| Relay | Free tier | After free | Notes |
|---|---|---|---|
| **SMTP2GO** (recommended start) | 1,000/month, 200/day, no card | $10/mo for 10k | Best independent deliverability scores; verify domain to avoid 25/hour cap |
| Brevo | 300/day (~9k/month) | from ~$9/mo | More volume; mixed Outlook results in tests |
| Amazon SES | none for us (12-month EC2-tied credits only) | ~$0.10 per 1,000 + small fixed | Cheapest at volume; needs AWS account + sandbox exit |

A 10-person contractor sends roughly 20-40 outgoing emails a person a day -> 4k-9k a month. **SMTP2GO free (1,000/mo) will not cover a whole office.** Realistic cost: Brevo free if under 300/day, otherwise ~$10/month (SMTP2GO Starter) or ~$1/month on SES.

### Best deliverability alternative (~$4-6/month)
A small VPS with a clean static IP and settable PTR (e.g. Hetzner CX22 ~EUR 4, OVH, Vultr; check they allow port 25, some need a ticket) runs only Postfix or a second Stalwart as the public MX + outbound relay, connected to the home LXC with WireGuard. Mailboxes stay on Proxmox; the VPS stores nothing long-term. This removes Cloudflare from the mail path and the third-party relay, and it is what I would move to if mail becomes business-critical (bids, invoices) and delivery problems appear. Spectrum Business with a static IP and PTR is the other route, but costs more than a VPS.

**Bottom line for the business case:** the server, mailboxes, spam filter and webmail are $0. Getting mail in is $0 (Cloudflare). Getting mail *out* reliably costs $0 at low volume and about **$1-10/month** at office volume, or **~$5/month** for the VPS route. A Microsoft 365 or Google Workspace seat is $6-14 per user per month, so 10 users is $720-1,680/year vs. ~$0-120/year.

## 3. DNS records (templates; nothing has been changed)

Stalwart generates the exact zone per domain (WebUI: Management > Domains > ... > View DNS zone file). `<d>` is the mail domain: `lab.crok.us.com` for the trial, `<company>.crok.us.com` for hosted customers, or a customer's own domain. **The apex `crok.us.com` records (MX, SPF, DMARC, protonmail-verification) are not touched.**

```
; ---- Inbound, CROK subdomains: Cloudflare Email Routing on the subdomain (CF adds these when enabled for <d>)
<d>.                    MX   route1.mx.cloudflare.net.   (+ route2, route3)
; ---- Inbound, customer-owned domains (CF routing cannot serve zones outside our account): VPS MX
<d>.                    MX   10 mx.crok.us.com.          ; mx.crok.us.com A = VPS static IP, PTR = mx.crok.us.com

; ---- SPF (one record per <d>)
<d>.                    TXT  "v=spf1 include:_spf.mx.cloudflare.net include:spf.smtp2go.com -all"
;   relay alternatives: include:spf.brevo.com | include:amazonses.com | VPS: include:_spf.crok.us.com
;   customers get a single include they never have to change:
_spf.crok.us.com.       TXT  "v=spf1 include:spf.smtp2go.com a:mx.crok.us.com -all"

; ---- DKIM: Stalwart's per-domain keys. Customers CNAME to us so we can rotate keys without asking them.
crok._domainkey.<d>.            CNAME <d-with-dashes>._dkim.crok.us.com.
<d-with-dashes>._dkim.crok.us.com. TXT "v=DKIM1; k=rsa; p=<from Stalwart>"
; plus the relay's DKIM CNAMEs for aligned signing (e.g. SMTP2GO s<id>._domainkey.<d> -> dkim.smtp2go.net)

; ---- DMARC per domain: none -> quarantine -> reject
_dmarc.<d>.             TXT  "v=DMARC1; p=none; rua=mailto:dmarc@crok.us.com; adkim=r; aspf=r"
;   rua to another domain needs: <d>._report._dmarc.crok.us.com. TXT "v=DMARC1"

; ---- Ownership proof for customer domains (checked by CROK's "Check verification" button)
_crok-verify.<d>.       TXT  "crok-verify=<token shown in Company mail settings>"

; ---- MTA-STS + TLS reporting per domain
_mta-sts.<d>.           TXT   "v=STSv1; id=<yyyymmddNN>"
mta-sts.<d>.            CNAME mta-sts.crok.us.com.      ; one policy host for all tenants
_smtp._tls.<d>.         TXT   "v=TLSRPTv1; rua=mailto:tlsrpt@crok.us.com"

; ---- Client autoconfig (only if phone/desktop access is approved)
autoconfig.<d>.         CNAME mail.crok.us.com.
autodiscover.<d>.       CNAME mail.crok.us.com.
_imaps._tcp.<d>.        SRV 0 1 993 mail.crok.us.com.
_submissions._tcp.<d>.  SRV 0 1 465 mail.crok.us.com.

; ---- CROK app -> Stalwart (Cloudflare Tunnel; Access app with Service Auth only). New names, apex untouched.
mail-api-lab.crok.us.com.   CNAME <tunnel-id>.cfargotunnel.com.   ; proxied
mail-in-lab.crok.us.com.    CNAME <tunnel-id>.cfargotunnel.com.   ; ingest, Access service token only
```

The existing `mail.crok.us.com A 98.157.101.149` and the apex MX are the owner's; leave them.

## 3b. Hosted multi-tenant design (CROK hosts mail for companies)

**What Stalwart gives us (verified in docs):**
- One server serves **many domains** in the free Community edition (Domain objects; DKIM per domain; the DNS zone generated per domain). https://stalw.art/docs/domains/
- **Per-account quotas** (`maxDiskQuota`, bytes, on the Account) are Community. https://stalw.art/docs/auth/authorization/quotas/
- **Tenants** (isolated accounts/groups/domains per organisation, per-tenant disk and account-count quotas, `memberTenantId`) are **Enterprise-only (paid licence)**. https://stalw.art/docs/auth/authorization/tenants/ , https://stalw.art/compare/

**So, phase 1 (Community, $0 licence): CROK is the tenant boundary.**
- Each CROK company claims exactly one mail domain (`mail_domain_claims`, unique). A second company cannot claim it (tested).
- `<company>.crok.us.com` is verified on claim (we own the zone). A customer's own domain must publish `_crok-verify.<d>` TXT before CROK will create mailboxes on it.
- CROK's provisioning account can only create accounts; CROK only ever asks it to create them in the **caller's own verified domain**, named from the caller's own profile. People sign in to Stalwart only as themselves (their sealed credential), and Stalwart only lets an account read its own mail, so one company cannot read another's mail even though they share a server.
- Quotas: per-mailbox GB (`maxDiskQuota` set at creation) x a per-company mailbox cap (`seats`), both in Company mail settings. Admins of a company can change them; the owner (as the host) should cap them per plan (decision below).
- Shared-server risks to manage: one tenant's spam outbreak hurts everyone's relay reputation (rate-limit outbound per domain in Stalwart; separate relay sub-accounts per tenant later), and one RocksDB store holds everyone (backups and restores are all-tenant; per-tenant export is via JMAP/IMAP).

**Phase 2 (when hosting is a real product): Stalwart Enterprise** for native Tenants (hard isolation and quotas inside the server, per-tenant admins and branding). Licence cost: ask Stalwart Labs; they price per mailbox. Revisit at ~50+ hosted mailboxes.

**Onboarding a hosted company:**
1. Company admin picks *CROK-hosted*, enters `acme.crok.us.com` (or `acme.com`), mailbox count and GB each.
2. Subdomain: Admin/automation adds the subdomain's Email Routing + Worker route and DKIM/SPF/DMARC records (scriptable through the Cloudflare API). Own domain: the admin adds the `_crok-verify` TXT, clicks *Check verification*, then adds the MX/SPF/DKIM/DMARC records on an agreed cut-over date (MX last).
3. People open ME > Inbox > *Create my mailbox*. CROK creates the domain on Stalwart if needed and the account (`first.last@` or `username@`), with the quota.
4. Offboarding: disable accounts in Stalwart, export the mailboxes for the customer, then release the domain claim.

**Infrastructure for hosting customers' own domains:** a small VPS as `mx.crok.us.com` (public MX + outbound relay with a clean IP and PTR), WireGuard to the Stalwart LXC. About $5/month, shared by all hosted companies.

## 4. How CROK reaches a LAN mail server

CROK on the app container and the staging container calls `MAIL_JMAP_URL=https://mail-api-lab.crok.us.com`, which is a **Cloudflare Tunnel** (outbound-only `cloudflared` in the mail LXC; no port forward) protected by a **Cloudflare Access application whose only policy is "Service Auth"** with a service token. The app sends `CF-Access-Client-Id/Secret` on every call (`MAIL_ACCESS_CLIENT_ID` / `MAIL_ACCESS_CLIENT_SECRET` in `/etc/crok/env.d/mail.env`). Behind that, Stalwart still requires each user's own mailbox credential. Nobody, LAN included, gets a mailbox without both the app sign-in (password + TOTP) and the mailbox credential CROK holds sealed.

## 5. Decisions for the owner

1. **Hosted plan limits**: default mailboxes per company and GB per mailbox (suggest 10 GB), and whether company admins can raise them or only CROK can.
2. **Subdomain naming** for hosted companies: `acme.crok.us.com` (current default) or a dedicated mail domain later (e.g. `acme.crokmail.com`), so customer mail reputation is separate from the CROK website domain.
3. **Outbound relay**: Brevo free (300/day), SMTP2GO ($0 for 1k/mo, $10/mo for 10k), Amazon SES (~$1/mo), or the ~$5/mo VPS which also unlocks customers' own domains.
4. **Approve the lab trial** on `lab.crok.us.com` (Cloudflare Email Routing + Worker on that subdomain only; apex untouched).
5. **Microsoft 365 is built.** Test it with a real tenant (§0b). Pick per-company or multi-tenant app. Google next? Its public-app CASA review is a yearly cost; per-customer Internal apps avoid it.
6. **Phone / Outlook access** for hosted mailboxes (app passwords + IMAP exposure) or web-only for now.
7. **Stalwart Enterprise** licence when hosting grows (native tenants), yes/no and at what size.

## Per-mailbox Email Routing rules (Cloudflare)

Cloudflare catch-all rules do not apply to subdomains such as `lab.crok.us.com`, so every CROK-hosted mailbox needs its own literal rule (`to` == the address → Worker `crok-mail-inbound`). The app does this itself (`src/lib/mail/cf-routing.ts`): provisioning creates the rule (idempotent, skipped if it already exists), and disconnecting a hosted mailbox or switching the company's mail mode deletes it.

Set in `/etc/crok/env.d/mail.env` on the app container and the staging container: `MAIL_CF_API_TOKEN` and `MAIL_CF_ZONE_ID` (the crok.us.com zone id). If either is missing, CROK logs a warning and skips the rule; provisioning still succeeds, but inbound mail to that address bounces until a rule is added by hand.

The token needs **only Zone > Email Routing Rules > Edit on crok.us.com**. No DNS edit, no account scope. The apex MX/SPF/DMARC (Proton) must never be touched.

## Proton Mail through Proton Mail Bridge

Proton Mail has no public IMAP/SMTP. Proton Mail Bridge provides them, and Bridge is not desktop-only: it also runs headless in CLI mode on a server, for example a small container on the same network as CROK. CROK can then read and send Proton Mail in ME > Inbox. A paid Proton plan is required, because Bridge is not available on the free plan.

**Running Bridge headless (outline):**

1. Install the official Proton Mail Bridge package for Linux on a server or container on the LAN. Install a password store it can use without a desktop session (for example `pass` with `gnome-keyring`/`libsecret`), so the Bridge keychain survives restarts.
2. Start the CLI: `protonmail-bridge --cli`. Sign in the Proton account with `login` (complete any two-factor prompt there).
3. Run `info`. It shows the local IMAP and SMTP settings (defaults: IMAP `1143` STARTTLS, SMTP `1025` STARTTLS) and the **Bridge password**. The Bridge password is generated by Bridge and is not the Proton account password.
4. By default Bridge listens on `127.0.0.1` only. To let CROK reach it from another container, make Bridge listen on the server's LAN address (Bridge's settings, or the matching CLI option) and allow those two ports only from the CROK server in the firewall. Keep Bridge off the public internet.
5. Run Bridge as a service so it starts after a reboot (for example a systemd unit running `protonmail-bridge --cli --noninteractive`).

**In CROK:** in ME > Company mail pick **Bring your own provider** > **Proton Mail** > **Connect via Proton Mail Bridge**. Enter the Bridge server's LAN IP address or host name for IMAP and SMTP (the SMTP host follows the IMAP host unless changed), and keep ports 1143 / 1025 and STARTTLS unless Bridge shows different ones. Each person then connects in ME > Inbox with their Proton address and the Bridge password from `info`.

Bridge presents its own self-signed certificate. CROK accepts it only when the company's saved provider is Proton Mail Bridge; every other provider keeps full certificate checks. Likewise, only this provider may point at a private LAN address, and link-local (including cloud metadata), unspecified and multicast addresses stay refused. `MAIL_LAB_INSECURE` is not needed and should stay unset.

**Fallback:** choose **Link out only** to keep the earlier behaviour, where ME > Inbox shows a link to Proton Mail on the web and CROK does not connect.

**Storage:** each person's Bridge password is sealed like every other mailbox credential: AES-256-GCM with `MAIL_CREDENTIAL_KEY` from the server environment, bound to that company and user.
