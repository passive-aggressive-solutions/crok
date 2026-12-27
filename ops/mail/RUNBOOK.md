# CROK Mail install runbook (Admin)

Lab first. **Never touch the apex `crok.us.com` records** (MX, SPF, DMARC, `protonmail-verification`): they are the owner's personal mail setup. All mail DNS work is on subdomains (`lab.crok.us.com`, `<company>.crok.us.com`) or customers' own domains, and only with approval (sections 8-9).
Server: Stalwart **v0.16.26** (pin it). Read [README.md](README.md) for the why.

## 0. Before you start
- Pick: Proxmox node (node1 suggested, it already runs the tunnel pattern), a free **CT ID** (suggest 830), LAN IP (suggest 192.0.2.230), ZFS pool for the rootfs.
- Have: a Cloudflare API token limited to *Zone:DNS:Edit on crok.us.com* (for the ACME DNS-01 certificate only), and access to the Cloudflare Zero Trust dashboard (tunnel + Access).
- Do NOT reuse the existing office-line `mail.crok.us.com` A record for anything new.

## 1. Create the LXC (on the Proxmox node, as root)
`ops/mail/pct-create.sh` does this; read it, edit the variables at the top, then run it.

| Setting | Value | Why |
|---|---|---|
| Template | debian-12-standard | systemd, small |
| Unprivileged | yes, `nesting=0`, no `keyctl` | no Docker needed |
| CPU / RAM / swap | 2 cores / 4 GB / 1 GB | RocksDB + spam classifier; 10-30 users |
| Rootfs | 16 GB | OS + binary |
| Data mount | `mp0` 100 GB at `/var/lib/stalwart` (own ZFS dataset, `compression=zstd`) | mail store, snapshot-able on its own |
| Net | `vmbr0`, static IP, firewall=1 | |
| Start at boot | yes, order after the tunnel/DNS CTs | |

## 2. Install Stalwart (inside the CT)
`pct push <ctid> ops/mail/install-stalwart.sh /root/install-stalwart.sh && pct exec <ctid> -- bash /root/install-stalwart.sh`

The script: updates Debian, installs `nftables curl jq ca-certificates`, downloads Stalwart's official `install.sh` (prints its sha256 so you can compare it with the GitHub copy), installs v0.16.26, writes a strong `STALWART_RECOVERY_ADMIN` into `/etc/stalwart/stalwart.env` (printed once; put it in the password manager), and leaves the service in **bootstrap mode on :8080**.

## 3. First-run setup (non-interactive, from inside the CT)
`bash /root/install-stalwart.sh bootstrap` runs the same API the setup wizard uses (`x:Bootstrap/set`, tested on the box with 0.16.26):
- hostname `mail.crok.us.com` (server name only, no DNS change), default domain `lab.crok.us.com` (hosted company domains are added later by CROK)
- RocksDB at `/var/lib/stalwart/`, internal directory, logs to journald/stdout
- DKIM keys generated (RSA + Ed25519)
- `requestTlsCertificate=false` for the lab (add ACME in step 5)

It prints the **permanent admin** (`admin@lab.crok.us.com` + password) once. Save it, then `systemctl restart stalwart`.

## 4. Firewall (inside the CT) and Proxmox firewall
`ops/mail/nftables.conf` -> `/etc/nftables.conf`, `systemctl enable --now nftables`.
- Inbound allowed: SSH from the admin VLAN only; 8080 (JMAP/admin HTTP) **from 127.0.0.1 only** (cloudflared runs in the same CT); 25 **from 127.0.0.1 only** (ingest service); 993/465 from LAN only *if* the owner approves phone/desktop clients later (off by default).
- Outbound allowed: 53, 80/443 (ACME, updates, spam lists), 587/2525 (relay), 123.
- Mirror the same at the Proxmox CT firewall level (Datacenter > CT > Firewall).

Nothing on this CT listens to the internet. The hard rule holds: every path in needs either the Access service token + mailbox credential (app path) or the admin's own sign-in.

## 5. TLS
- **App path** (the app container or the staging container -> tunnel -> 8080): TLS is Cloudflare's; the hop inside the CT is loopback.
- **Stalwart's own cert** (for SMTP STARTTLS/IMAPS later and MTA-STS): WebUI > Settings > TLS > ACME Providers > Let's Encrypt, challenge **DNS-01** with DNS provider **Cloudflare** and the zone-limited token. No ports need to be open for DNS-01.

## 6. Cloudflare Tunnel + Access (the way in from the app containers)
**Lab status (done by Admin):** tunnel `crok-mail-lab` healthy; Access app `crok-mail-lab` (Service Auth, token `crok-vercel-mail`; `/admin` blocked). Hostnames are **one level** under the zone (`mail-api-lab`, `mail-in-lab`) because Cloudflare's free Universal SSL certificate covers `*.crok.us.com` but not `*.lab.crok.us.com`. The mail *domain* is still `lab.crok.us.com`. Token and ingest key live on the mail container in `/root/crok-credentials/` (`cf-access-service-token`, `ingest-key`), not in the repo.
1. In the CT: install `cloudflared` (Cloudflare apt repo), `cloudflared tunnel login` is NOT needed if you create the tunnel in the dashboard and use its token: `cloudflared service install <TUNNEL_TOKEN>`.
2. Public hostnames on that tunnel:
   - `mail-api-lab.crok.us.com` -> `http://127.0.0.1:8080` (JMAP for CROK)
   - `mail-in-lab.crok.us.com` -> `http://127.0.0.1:8025` (ingest service, section 8)
3. Zero Trust > Access > Applications: one self-hosted app covering both hostnames. **Single policy: Action = Service Auth, Include = Service Token "crok-vercel-mail".** No "Allow everyone", no email OTP. Also set the WebUI path `/admin` on `mail-api` to *Block* (admins use the LAN, see 7).
4. Give SBOT/the owner the service token Client ID/Secret for `/etc/crok/env.d/mail.env` (`MAIL_ACCESS_CLIENT_ID` / `MAIL_ACCESS_CLIENT_SECRET`). They are secrets; send through the password manager, not chat.
5. Set `STALWART_PUBLIC_URL=https://mail-api-lab.crok.us.com` in `/etc/stalwart/stalwart.env` so JMAP session URLs match, restart.

## 7. Admin access and the provisioning account
- Admin WebUI: from the LAN/VPN only, `http://192.0.2.230:8080/admin` through an SSH tunnel (`ssh -L 8080:127.0.0.1:8080 root@ct`), since 8080 is loopback-only. Turn on TOTP for `admin@lab.crok.us.com` (Account > Security).
- After setup, **remove `STALWART_RECOVERY_ADMIN`** from the env file and restart (the docs call it a backdoor credential).
- Create the CROK provisioning account (CROK uses it only to create mailboxes):
  1. Management > Roles > New: `crok-provisioner` with permissions `sysAccountCreate`, `sysAccountGet`, `sysAccountQuery`, `sysDomainGet`, `sysDomainQuery`, `sysDomainCreate` (hosted onboarding adds company domains), `authenticate`. Nothing else (no delete, no settings, no listener/relay changes).
  2. Management > Accounts > New user `crok-provisioner@lab.crok.us.com`, role `crok-provisioner`, long random password.
  3. Test from the CT: `curl -s -u crok-provisioner@lab.crok.us.com:PASS -X POST http://127.0.0.1:8080/jmap/ -H 'content-type: application/json' -d '{"using":["urn:ietf:params:jmap:core","urn:stalwart:jmap"],"methodCalls":[["x:Domain/query",{},"a"]]}'` returns ids, and an `x:Account/set` *destroy* is refused.
  (Permission names are from Stalwart's object reference; confirm the exact list in the WebUI role editor on 0.16.26 and tell SBOT if any differ.)

## 8. Mail flow (lab)
**Outbound relay**: WebUI > Settings > MTA > Outbound > Routes: add a *Relay* route to the chosen provider (`mail.smtp2go.com:2525` or `smtp-relay.brevo.com:587`), STARTTLS required, auth with the provider's SMTP user; make it the route for all remote domains. Keep DKIM signing on in Stalwart.

**Inbound (prototype on one test address only)**: install the ingest service (`ingest/crok-mail-ingest.py` + `.service`) -> listens on 127.0.0.1:8025, accepts `POST /ingest` with header `X-Crok-Ingest-Key`, and relays the raw message to Stalwart `127.0.0.1:25`. SBOT deploys `email-worker.js` as a Cloudflare Email Worker and routes a test address to it once the owner approves. Email Routing needs Cloudflare's MX on the domain it serves, so the prototype uses a **subdomain** (`lab.crok.us.com`, e.g. `mailtest@lab.crok.us.com`) with its own MX, leaving `crok.us.com` and its current MX untouched.

## 9. Going live (separate approval each)
Only after the lab passes: send/receive with Gmail and Outlook test accounts, mail-tester.com score >= 9/10, a week of clean DMARC reports on `lab.crok.us.com`.
- **Hosted company on `<company>.crok.us.com`**: enable Email Routing for that subdomain -> the same Worker; publish its SPF/DKIM/DMARC (README section 3). Scriptable with the Cloudflare API once it is routine.
- **Hosted company on its own domain**: needs the VPS MX (`mx.crok.us.com`) first; the customer adds records in their own DNS; MX last on an agreed date.
- **The apex `crok.us.com`**: not part of this plan. Only if the owner explicitly asks.

## 9b. Hosted multi-tenant notes (Community edition)
- One Stalwart, many domains. CROK enforces the company boundary: one verified domain per company (claims table), mailboxes created only in the caller's own domain, quotas = GB per mailbox x mailbox count from Company mail settings.
- Per-domain outbound rate limits in Stalwart (Settings > MTA > Throttling) so one company cannot burn the relay for everyone; alert on bounces.
- Native Tenants (hard isolation inside Stalwart) need an Enterprise licence; not needed for the first customers.
- Restores are all-tenant (one RocksDB store). To give a single company its mail back, export its mailboxes over IMAP/JMAP.

## 10. Backups
- `ops/mail/backup-stalwart.sh` (cron 02:30): `stalwart --export` of the full store to `/var/backups/stalwart/<date>` (consistent logical export; RocksDB locks the store, so the script stops Stalwart for the 1-2 minute export and starts it again), tar+zstd, keep 14 days locally, then push to the same off-site target as the Postgres backups (restic/rclone, encrypted).
- ZFS snapshots of the `/var/lib/stalwart` dataset hourly (keep 48) and daily (keep 30) via the node's existing snapshot policy.
- PBS (if used) backs up the whole CT nightly.
- **Restore test monthly**: `stalwart --import <dir>` into a throwaway CT; open one mailbox via JMAP.
- **CROK side (the app container):** `/etc/crok/env.d` is no longer in the 871 vzdump. After restoring 871, put `env.d` back from the separate secret copy on node1, `/root/crok-secrets/` (root only), before starting CROK. That copy is the only place `mail-credential.env` (`MAIL_CREDENTIAL_KEY`) lives; without the same key every sealed mailbox password and token is unreadable and each person reconnects. Update the copy whenever `env.d` changes. No value appears in this runbook. Details: docs/self-host-prod.md, Backups of env.d.

## 11. How CROK gives each person an inbox
- **Install-level env** (the app container and the staging container, mode 640 `root:crok`): `MAIL_CREDENTIAL_KEY` goes alone in `/etc/crok/env.d/mail-credential.env` (generate with `openssl rand -base64 32`; never print or paste the value). Everything else goes in `/etc/crok/env.d/mail.env`: `MAIL_ENABLED=true`. For CROK-hosted mail also `MAIL_JMAP_URL=https://mail-api-lab.crok.us.com`, `MAIL_HOSTED_BASE_DOMAIN=crok.us.com`, `MAIL_ACCESS_CLIENT_ID` / `MAIL_ACCESS_CLIENT_SECRET`, `MAIL_ADMIN_USER=crok-provisioner@lab.crok.us.com`, `MAIL_ADMIN_SECRET`, `MAIL_CF_API_TOKEN`, `MAIL_CF_ZONE_ID`. Never set `MAIL_LAB_INSECURE` outside a lab.
- **Company-level (ME > Company mail, admins only):** Off / Existing mail (IMAP/SMTP) / Microsoft 365 / Google / CROK-hosted, plus the hosts or domain. Changing the mode disconnects that company's stored mailboxes (their mail stays on the provider).
- **Person-level (ME > Inbox):** IMAP mode: connect with password or app password (checked, then sealed). CROK-hosted: *Create my mailbox* (CROK generates and seals a random secret; the person never sees it) or connect an admin-made box. M365/Google: "coming soon" until OAuth lands.
- **Auth model:** people authenticate to CROK (password + TOTP); CROK authenticates to the mail server with that person's sealed credential. Later: Stalwart app passwords for phones, and OAuth for M365/Google.
- Offboarding: disable the person in CROK, disable (not delete) the Stalwart account; mail kept per retention.

## 12. Checks before calling it done
- [ ] `systemctl status stalwart cloudflared nftables` all active; `ss -ltnp` shows nothing on 0.0.0.0 except what section 4 allows
- [ ] From outside: `curl -I https://mail-api-lab.crok.us.com/jmap/session` -> Access block (403/302), **not** Stalwart
- [ ] With the service token + a test mailbox: session JSON returned
- [ ] CROK with flag on: Company mail = CROK-hosted on `lab.crok.us.com`, create mailbox, send to a Gmail test, reply lands
- [ ] Apex `crok.us.com` records unchanged (compare before/after)
- [ ] Backup ran, restore tested
- [ ] `STALWART_RECOVERY_ADMIN` removed; admin TOTP on

## 9c. Outbound relay per company (Brevo / Amazon SES / CROK cloud mail server)
The company admin picks the relay in **Company mail > CROK-hosted > Outgoing mail relay**. The SMTP login is stored in the settings, and the key is AES-GCM sealed and never shown again. The page shows the DNS records and the exact Stalwart route for that domain. For the lab, use **Brevo**.

**Applying it to Stalwart (phase 1: Admin, by hand; LAN WebUI only, because `/admin` is blocked at Access):**
1. `ssh -L 8080:127.0.0.1:8080 root@<the mail container>` and open `http://127.0.0.1:8080/admin` as the admin.
2. Go to Settings > MTA > Outbound > Routes > Create. Copy the values from the snippet on the Company mail page:
   - id `relay-<domain>`
   - type Relay
   - host and port (Brevo: `smtp-relay.brevo.com:587`, STARTTLS, so implicit TLS off)
   - username
   - secret: paste the SMTP key from the provider console. Keep it in `/root/crok-credentials/relay-<provider>` on the mail container; never put it in chat.
3. Under Settings > MTA > Outbound > Strategy > Route, add the rule `sender_domain == '<domain>'` → `relay-<domain>` **above** the default (`mx`) rule. Other domains stay unaffected.
4. Save and reload the config, or `systemctl restart stalwart`.
5. Send a test from the CROK inbox to a Gmail account. In the Stalwart queue/log the delivery goes to the relay host. In Gmail "Show original", SPF, DKIM and DMARC all show PASS.

Field names follow Stalwart 0.16's WebUI. If a label differs, the keys in the snippet (`queue.route.*`, `queue.strategy.route`) are the authoritative settings.

Phase 2 (later): CROK pushes the route through the provisioner account's management API, using the sealed key. That needs a narrower Stalwart role than `crok-provisioner`, so it is not done yet.

**Options:**

| | Brevo free | Amazon SES | CROK cloud mail server |
|---|---|---|---|
| Cost | $0, 300 messages/day | about $0.10 per 1,000 messages | about $5/month VPS |
| Setup | Brevo account, SMTP key, verify the domain (brevo-code TXT + 2 DKIM CNAMEs) | AWS account, verify the domain (3 DKIM CNAMEs), request production access (out of sandbox), SMTP credentials | VPS with PTR/rDNS, port 25 open at the provider, Stalwart/Postfix smarthost with SMTP AUTH |
| SPF | `include:spf.brevo.com` | `include:amazonses.com` (+ optional `bounce.<d>` MAIL FROM) | `ip4:<vps ip>` |
| Privacy | Brevo (EU) sees outgoing mail | AWS sees outgoing mail | only CROK |
| Recommendation | **lab and small offices** | growing volume | when privacy or cost at volume matters |

## Email Routing rules per mailbox

- Create a Cloudflare API token: Permissions **Zone > Email Routing Rules > Edit**, Zone Resources **Include > Specific zone > crok.us.com**. Nothing else (no DNS, no account permissions).
- `/etc/crok/env.d/mail.env`: `MAIL_CF_API_TOKEN=<token>`, `MAIL_CF_ZONE_ID=<crok.us.com zone id>`.
- Provisioning adds `literal to=<address> → worker crok-mail-inbound`; disconnect / mode change removes it. Missing env = warning in logs `[mail] MAIL_CF_API_TOKEN / MAIL_CF_ZONE_ID not set`, provisioning continues.
- Check: `curl -s -H "Authorization: Bearer $TOKEN" https://api.cloudflare.com/client/v4/zones/$ZONE/email/routing/rules | jq '.result[].matchers'`.
- **Never touch the apex MX, SPF, DMARC or protonmail-verification records for crok.us.com.** This token cannot, by design.
