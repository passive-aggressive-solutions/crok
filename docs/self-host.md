# CROK production (self-hosted)

Production runs on the CROK server from the installer in `packaging/`. The old hosted database is **not** copied. A new install is an empty Postgres 17 database plus, if you want something to click through, the sample company.

The split Proxmox layout (app, database, staging, deploy runner) is `docs/self-host-prod.md`. The second runner on that deploy container, for CI, is `docs/ci-self-hosted-runner.md`. On that install, settings live in `/etc/crok/env.d/*.env` and the Cloudflare tunnels run outside the app.

Schema changes run from `crok update` or `crok migrate` before the new version is started. They do not run on the first page view. If a migration fails, the update stops and the version that is already running stays up.

## Install

The installer (`packaging/README.md`) creates the system user, the service, Postgres, and `/etc/crok/crok.env`. After `crok setup db` and `crok setup proxy` (or tunnel):

```bash
sudo crok migrate
sudo systemctl restart crok
sudo crok setup interview
# optional sample company. Either order works with create-owner:
sudo crok seed-sample
```

`crok seed-sample` is safe to run twice. It does nothing in demo mode, when the database already belongs to a live company, or when Harbor & Pine Electric is already loaded and the real owner is seated. It does not store a password.

An older sample (Sample Builders, or a Harbor & Pine that you want to load again) stays put until you replace it. That command removes only the sample rows and reloads Harbor & Pine on the stored owner's account. It refuses if that owner does not exist, and it does not change their login, password, authenticator, or sessions:

```bash
sudo crok seed-sample --replace --confirm owner@example.com
```

If create-owner ran before the sample was adopted, that person can have a second empty shop (their user id, a few placeholder people, and no jobs). `adopt-sample` and `--replace` print that shop, then remove it when `--confirm` matches. A shop that already has jobs, estimates, customers, or recruiting posts is left alone. Someone with more than one seat sees a single shop: the one that already has that business data, then the sample shop, then the most recently adopted seat. Lists do not mix the shops.

The sample company is Harbor & Pine Electric: people in every role, customers, jobs, estimates (including ones waiting on sign-off), time with straight, overtime, and weekend hours, receipts, purchase orders, leads, careers posts and candidates, chat, and calendar items. A second sample shop stays separate. `crok admin create-owner` takes the sample owner seat when the sample company is already loaded. If the owner was created first, run `crok seed-sample` and the rows are filed on that account. If an older seed left the lists empty, run `crok seed-sample` again or `crok admin adopt-sample --email <email> --confirm <email>`. Then sign in and enroll an authenticator. Two-factor is required. `crok admin reset-owner` is for an owner that is already a real account.

## Sign-in

Password plus an authenticator is the default. The Grok broker button is hidden unless `CROK_AUTH_MODE` is `broker` or `CROK_AUTH_BROKER` is on. Leave the broker off unless you still need it during the switch.

Passkeys, the secure email link, and the extra check before a major delete, import, or restore are in `docs/mfa-step-up.md`. Set `CROK_PUBLIC_URL` and `BETTER_AUTH_URL` to the public https address, and set real system SMTP, before that email method can send.

## Developer flag

The Developer flag is a stored switch on a person. It is not Developer Test Mode. Developer Test Mode only sends a copy of approval mail. The flag is the developer seat: every module, shop access, price approvals, and locks.

An Owner or an Admin changes it on People. That asks for the sign-in method first. A person cannot grant it to themselves. Only an Owner can turn off the last developer. Turning it off ends that person's other sessions immediately.

Migration `0231` seeds the flag for the developer address shipped with that file (`dev@example.com`) and for every active employee whose role is developer. Add any other address on the server. It never has to live in the repository:

```bash
sudo crok developers seed --email person@example.com
```

The person needs a sign-in account first. The command does not create one.

The remote gate uses this stored flag. It does not use an email list. See `docs/self-host-prod.md` for `CROK_REMOTE_GATE` (default `report`), the LAN listener, and the Access JWT check.

Until the hardcoded list is removed, a developer email, the dev-user session, or a developer role still grants access when the flag is off. Each of those grants writes one `legacy developer grant` row. Diagnostics shows how many. The hardcoded list stays until that count has been zero for 14 days.

`0156` stays reserved. `0178` stays unused. The down path is `migrations/down/0231_user_flags.sql`. `crok migrate` does not run it. Run that file, then install the previous package. The legacy path still grants, so nobody is locked out.

## Settings (names only)

Values live in `/etc/crok/crok.env` (mode 640, root:crok). Do not commit them.

| Name | Role |
|---|---|
| `CROK_INSTALL` | Marks a self-hosted install. |
| `CROK_AUTH_MODE` | `local` (default) or `broker`. |
| `CROK_AUTH_BROKER` | Optional broker button while `local` stays the password path. |
| `CROK_PUBLIC_URL` | Public https address for sign-in, mail, and reset links. `crok setup proxy` sets this. |
| `BETTER_AUTH_URL` | Same address. Used when `CROK_PUBLIC_URL` is empty. |
| `CROK_TRUSTED_ORIGINS` | Extra sign-in origins, comma-separated. Does not change the office signer's browser allowlist. |
| `BETTER_AUTH_SECRET` | Session signing secret. |
| `DATABASE_URL` | Postgres URL. `crok setup db` writes a loopback URL on a single-box install. A separate database host is written by hand; see `docs/self-host-prod.md`. |
| `CROK_DATA_DIR` | Data root. Default under `/var/lib/crok`. |
| `CROK_ATTACH_DIR` | Attachment disk copies. Default `$CROK_DATA_DIR/files`, which the service is allowed to write. |
| `CROK_BACKUP_DIR` | Database dumps. |
| `CROK_BACKUP_KEEP_DAYS` | Drop dumps older than this many days, and only after the newest `CROK_BACKUP_KEEP_MIN` are kept. Unset means 14. Empty or 0 disables the age limit. A file exactly that many days old is kept. Nightly dumps stay on this age limit. |
| `CROK_BACKUP_KEEP_MIN` | How many newest dumps to keep. Unset means 10. It must be at least 1. Age does not delete those dumps. A file that still says 7 keeps 7. The newest verified pre-update dump and the rollback target stay past that cap. Prune is skipped while the restore lock exists. |
| `CROK_BACKUP_KEEP_DEPLOYS` | How many newest pre-update groups to keep. A group is a `pre-update` dump whose version ends in `g<sha>`, matched with the helper dump labeled `pre-<git sha>`. A short sha and the full sha are one group. Unset, empty, or 0 turns this off, and those pre-update dumps follow `CROK_BACKUP_KEEP_MIN` and `CROK_BACKUP_KEEP_DAYS`. The helper `pre-<git sha>` dump is not removed by this count. Nightly dumps are not part of this count. While this is on, pre-update and `pre-<git sha>` dumps are not part of the newest count. Other labels (`pre-restore`, `pre-upgrade`) stay on the newest count and the age limit. Staging and production set 5. The running package and the previous one stay. |
| `CROK_BACKUP_KEEP_PRE_DAYS` | How many days of helper `pre-<git sha>` dumps to keep. Unset means 7. Empty or 0 disables that age limit. A dump younger than this stays even when it is past `CROK_BACKUP_KEEP_PRE_MIN`. |
| `CROK_BACKUP_KEEP_PRE_MIN` | How many newest helper `pre-<git sha>` dumps to keep. Unset means 10. It must be at least 1. The newest of those dumps stays. Dumps older than `CROK_BACKUP_KEEP_PRE_DAYS` are removed only past this count. |
| `CRON_SECRET` | Loopback scheduled jobs. |
| `HOST` / `PORT` | App listen address. Keep it on loopback; TLS ends in front. |
| `CROK_PASSWORD_RESET` | Password reset by email, after system mail works. |
| `SYSTEM_MAIL_FROM` | From address for system mail. |
| `SYSTEM_SMTP_HOST` | SMTP host. |
| `SYSTEM_SMTP_PORT` | SMTP port. |
| `SYSTEM_SMTP_USER` | SMTP user. |
| `SYSTEM_SMTP_PASS` | SMTP password. |
| `SYSTEM_MAIL_TRANSPORT` | `console` is ignored on a production install. |
| `CAREERS_MAIL_TRANSPORT` | Careers mail. Same console rule. |
| `CAREERS_SMTP_HOST` | Careers SMTP host. |
| `CAREERS_SMTP_PORT` | Careers SMTP port. |
| `CAREERS_SMTP_USER` | Careers SMTP user. |
| `CAREERS_SMTP_PASS` | Careers SMTP password. |
| `CAREERS_MAIL_FROM` | Careers from address. |
| `MAIL_LAB_INSECURE` | Allow a private or self-signed mail host. Leave unset for a public mail server. |
| `CROK_OWNER_EMAILS` | Optional owner emails before setup records one. |
| `TURN_SECRET` | Chat relay. Created by `crok module enable chat`. |
| `TURN_URLS` | Chat relay addresses. |
| `CLAMD_SOCKET` | Unix socket on this same machine only. Leave unset when the authenticated gateway is used. See `docs/virus-scan.md`. |
| `CLAMD_HOST` | Not a scanner. Leave unset. A set value closes uploads. |
| `CLAMD_PORT` | Not a scanner. Leave unset. A set value closes uploads. |
| `CLAMAV_URL` | Authenticated scanner. `https://192.0.2.81:9443/scan` on the shop LAN. |
| `CLAMAV_TOKEN` | Bearer the gateway checks. Leave unset only when that gateway does not check one. |
| `CLAMAV_CA_FILE` | Pinned PEM for the gateway. Unreadable means uploads stay closed. |
| `GUAC_URL` | Windows desktop gateway, if that module is on. |
| `GUAC_JSON_SECRET` | Windows gateway signing secret. |
| `GUAC_RDP_USERNAME` | Windows RDP username for automatic sign-in. Required when that sign-in is on. |
| `GUAC_RDP_PASSWORD` | Windows RDP password for automatic sign-in. Required when that sign-in is on. |
| `GUAC_RDP_DOMAIN` | Optional Windows RDP domain for automatic sign-in. |
| `LOCAL_AI_URL` | Optional local model host. |
| `OFFICE_TICKET_SECRET` | Office document tickets. The office signer allows browser calls only from `https://crok.us.com` and `https://staging.crok.us.com`, by exact Origin match. |
| `GROK_AUTH_CLIENT_ID` | Only if the broker button is on. |
| `GROK_AUTH_CLIENT_SECRET` | Only if the broker button is on. |
| `GROK_AUTH_ISSUER` | Broker address, only if the broker button is on. |
| `CROK_ACME_EMAIL` | Contact for a public certificate. |
| `UPS_INGEST_TOKEN` | Only if a probe posts into this server. |

## Secrets to generate fresh

Nothing is migrated from the old hosted database, so every secret is new. Do not copy the old values.

Generate on the server (the installer does the first three; do not paste them into git or chat):

- `BETTER_AUTH_SECRET` — first install writes a random value
- `DATABASE_URL` — on one box, `crok setup db` creates a new role and password on empty Postgres 17. On a separate database host, create the role there and write the URL by hand. Do not copy the old hosted URL.
- `CRON_SECRET` — first install writes a random value
- `TURN_SECRET` — `crok module enable chat`, if chat is on
- `GUAC_JSON_SECRET` — new, if Windows desktops are on
- `OFFICE_TICKET_SECRET` — new, if office documents are on
- `GROK_AUTH_CLIENT_ID` and `GROK_AUTH_CLIENT_SECRET` — new application credentials, only if the broker button stays on
- `SYSTEM_SMTP_PASS`, `CAREERS_SMTP_PASS`, and any mailbox OAuth secret — new; the old mail tokens are not imported
- `UPS_INGEST_TOKEN` — new, and the probes must be given the same new token

Sessions, password hashes, authenticator seeds, and file-encryption keys from the old database do not apply. Everyone enrolls an authenticator on this server.

## Virus scan

Every upload that enters CROK is scanned by the authenticated scanner on the virus scan container before it is saved. A missing or refused scanner rejects the file. `sudo crok doctor` on the app container and the staging container exits 1 until that gateway answers, and Diagnostics → System shows File scan. Values are not printed. The office signer on the office container scans My Files uploads and office saves through the same gateway. Its names live in `/etc/crok-office.env`, and `node office-session.js --doctor` on 821 exits 1 until the gateway answers with the bearer. Setup, the CA path, and the the virus scan container admit step are in `docs/virus-scan.md`.

## Office signer (the office container)

Office apps need the encrypted dataset `tank/crok-cubby` unlocked and mounted on node2 before the office container starts. After a reboot the dataset stays locked, `crok-office-session` does not start, and `/crok/session` returns 502.

On node2:

```
zfs load-key tank/crok-cubby
zfs mount tank/crok-cubby
pct start <container-id>
```

If the container is already up, `pct reboot <container-id>` after the mount. `sudo crok doctor` checks `/healthcheck` and `/crok/session`, names the office container and `tank/crok-cubby`, and exits 1 when the signer is down. `sudo crok update` prints that same WARNING after the app is healthy and still finishes. It does not roll the release back. The same steps are in `docs/self-host-prod.md`.

My Files uploads and office saves are scanned on the office container through the authenticated gateway. Put `CLAMAV_URL`, `CLAMAV_TOKEN`, and `CLAMAV_CA_FILE=/etc/crok-office/clamav-ca.crt` in `/etc/crok-office.env`. `node office-session.js --doctor` exits 1 until the gateway answers with the bearer. Admit `192.0.2.151` on the virus scan container before that deploy. The steps are in `docs/virus-scan.md`.

## Windows sign-in

Automatic sign-in (`GUAC_URL` and `GUAC_JSON_SECRET`) sends `GUAC_RDP_USERNAME`, `GUAC_RDP_PASSWORD`, and optional `GUAC_RDP_DOMAIN` inside the signed connection. Guacamole database connection 1's stored username and password are not used for that sign-in. Without the signing secret, the tab stays in CROK and does not open a separate login. CROK draws the desktop and reconnects when it drops. The server must reach `GUAC_URL`.

If either required name is missing, the Windows tab stays in CROK and says sign-in is not configured. Guacamole's own username, password, and domain dialog is not opened. `sudo crok doctor` exits 1. Diagnostics → System shows Windows sign-in in red. `sudo crok update` prints a warning after the app is healthy and still finishes. It does not roll the release back.

## Drawing import roots

Engineering admin can import a Vault export, a PDM export, or a folder that is already mounted on the app host. Set the allowlist in the environment. The app refuses a path outside this list, a `..` segment, and a link that resolves outside the chosen root.

```
CROK_DRAWING_IMPORT_ROOTS=/mnt/vault-export:/mnt/pdm-export
```

Mount the share read-only. Zip upload does not use this list. Import planning reads a DWG title block by running `dwg2dxf` as its own process on files inside this list. A missing program leaves the import in place and the preview says title block unavailable. Zip bytes are copied into a private temp directory first. An admin can turn title-block reading off for the shop. The app does not call Autodesk or SolidWorks. A shop's folder tree, number pattern, properties, and lifecycle live in the vault structure screen. A new shop starts from a generic tree (Customers, Product lines, Disciplines) and a `DWG-0001` number pattern. Nothing in that default is a company name.

## Updates

```bash
sudo crok update
```

That backs up the database, applies migrations from the new package **while the current version is still running**, and only then installs and restarts. A failed migration does not install the new package and does not restart the service. `sudo crok update rollback --yes` returns to the previous package and its backup.

`sudo crok migrate` applies pending files and exits non-zero on failure. Restart only after it succeeds.

Scheduled jobs are systemd timers (`crok-cron-*.timer`), not a hosted cron file.
