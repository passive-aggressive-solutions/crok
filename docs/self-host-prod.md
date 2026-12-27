# CROK production on Proxmox

This is the contract for the split install that is already built: the app container, Postgres 17.11 on its own container, staging, and a deploy runner. Nothing here is copied from the old hosted environment. Generate every secret on the new machines.

LAN `192.0.2.0/24`, gateway `192.0.2.1`.

| Container | Address | Role |
|---|---|---|
| the app container `crok-app` | `192.0.2.32` | CROK on `127.0.0.1:3000`. Cloudflare Tunnel named `crok-prod` runs on this CT, outside the app |
| the database container `crok-db` | `192.0.2.33` | Postgres **17.11**, TLS, SCRAM, database and role `crok`. Port 5432 from `192.0.2.32` only |
| the staging container `crok-staging` | `192.0.2.34` | Its own local Postgres 17. Public name `staging.crok.us.com`. Cloudflare Tunnel named `crok-staging` runs on this CT, outside the app, behind Cloudflare Access |
| the deploy container `crok-deploy` | `192.0.2.35` | GitHub Actions runners, outbound only. Deploy: user `runner`, labels `self-hosted`, `crok-prod`, and `crok-staging`. CI: user `runner-ci`, labels `self-hosted`, `linux`, and `crok-ci`. Extra CI listeners use that same label and are not required to live on this CT. See `docs/ci-self-hosted-runner.md` |

`crok-prod` is two different names. The SSH config host `crok-prod` on the deploy container is `192.0.2.32` port 22. The Cloudflare tunnel `crok-prod` is the daemon already running on the app container. They are not the same setting.

Do not run `crok setup db` on the app container. That command installs a local Postgres. Staging (the staging container) is the machine that runs it. Do not run `crok setup tunnel` on the app container or the staging container. Both tunnels are already running on the container, separate from the app. The app only listens on `127.0.0.1:3000`.

Postgres on `192.0.2.33` accepts database `crok` from `192.0.2.32/32` and from nowhere else. Staging `192.0.2.34` and the deploy runner `192.0.2.35` are on the same LAN and are not clients of that database. The deploy runner opens SSH to `192.0.2.32` port 22 and does not accept inbound deploy traffic.

Deploy is `.github/workflows/deploy-self-host.yml`. It does nothing until the repository variable `CROK_SELF_HOST_DEPLOY` is turned on. A green CI run on `main` updates staging only when `CROK_SELF_HOST_DEPLOY_STAGING` is `true`. Production is a manual run on `main` with the full commit SHA.

The git server is Forgejo at https://192.0.2.27/crok/CROK. https://git.example.com is the same host. GitHub `passive-aggressive-solutions/crok` mirrors `main` and tags and still accepts branches. Commit links on Diagnostics → Deploys use `https://192.0.2.27/crok/CROK/commit/<sha>`. `CROK_COMMIT_BASE` can select `https://git.example.com/crok/CROK/commit/` or the GitHub mirror commit URL. An unknown value stays on the Forgejo default.

## Package artifact

`packaging/build-deb.sh` writes:

`crok_0.1.0~<UTC YYYYMMDDHHMMSS>+g<short git sha>_amd64.deb`

Example shape: `crok_0.1.0~20261018203045+g7d9500a_amd64.deb`. The timestamp is there so a later build sorts as a newer Debian version. `CROK_VERSION` overrides it. Production deploys are amd64. The tag workflow also builds arm64; this deploy path does not.

The Debian control field `Package` must be `crok`. The filename may still carry the version. The deploy gate reads that field and refuses anything else.

**Where CI publishes it.** `.github/workflows/deploy-self-host.yml` (workflow name "Deploy self-hosted") uploads Actions artifact `crok-deb`. The artifact contains that `.deb`, the detached signature `crok_<version>_amd64.deb.asc`, and a `SHA256SUMS` file. It runs after CI succeeds on `main` when staging deploy is on, or on a manual run, and only when `CROK_SELF_HOST_DEPLOY` is on.

**Retention.** 14 days (`retention-days: 14` on that artifact).

**Signing.** CI signs the `.deb` with a detached ASCII-armored GPG signature. The secret is repository secret `CROK_RELEASE_GPG_KEY`: the full armored secret key, no passphrase, pasted as a multiline secret. The matching public key is `packaging/crok-release.asc` (also installed to `/usr/share/crok/crok-release.asc`). Identity `CROK Release Signing <owner@example.com>`. Fingerprint:

```text
04E6C2712E6A4B5A1D5C93642B5DCE751E0A4562
```

Public key:

```text
-----BEGIN PGP PUBLIC KEY BLOCK-----

mDMEatU2BhYJKwYBBAHaRw8BAQdAX1Qs53s0TfSe0qG8JUmnHvaZoiYc+mjFdG4b
uIlNr1G0LENST0sgUmVsZWFzZSBTaWduaW5nIDxkb3VnbWNjdXJyeUBwcm90b24u
bWU+iJAEExYKADgWIQQE5sJxLmpLWh1ck2QrXc51HgpFYgUCatU2BgIbAwULCQgH
AgYVCgkICwIEFgIDAQIeAQIXgAAKCRArXc51HgpFYnBTAQCkPKGAhqmPm3dUmk04
9l8x8RthEtmvxIAA7IPHp0Bt1gD/dkJgL/YIZs9pWBzMArUScyY1Z1WmaY+xKNrb
98soHwM=
=HPqP
-----END PGP PUBLIC KEY BLOCK-----
```

The workflow checks that the secret's fingerprint matches that file before it signs. It does not print the secret. Do not set `CROK_PUBKEY` or `CROK_DEB_SHA256` in the environment files for this path. `CROK_PUBKEY` is the minisign key for a URL update. A pinned `CROK_DEB_SHA256` would reject every later package.

**Verification.** The runner computes the SHA-256, base64-encodes the armored signature into one token, and SSHes:

```text
deploy <64 lowercase hex sha256> <base64 armored signature>
```

with the raw `.deb` on stdin. `packaging/lib/deploy-gate.sh` checks the checksum, decodes the signature, and runs `gpgv` before it moves the file or calls sudo. A bad signature is not installed.

The gate's keyring is `/usr/share/crok/crok-release.asc` (mode 644, replaced when a package installs). It uses `/etc/crok/crok-release.asc` instead when that file is readable by the deploy user. `/etc/crok` is mode 750 `root:crok`, so user `crokdeploy` cannot read the `/etc` copy and the gate uses the share path. The package copies the share key to `/etc/crok/crok-release.asc` once and does not replace that copy on upgrade. To rotate the key, install the new public key as root at `/usr/share/crok/crok-release.asc` (and replace the `/etc` copy so they match) before the first deploy signed by the new key. Verification happens before the new package is unpacked, so the key already on disk is the one that must match the signature.

A separate workflow, `.github/workflows/release.yml`, on tags `v*` attaches unsigned `crok_*.deb` and `SHA256SUMS` to a draft GitHub Release. Those drafts stay until someone deletes them. Signing those is offline (`packaging/release/make-release.sh`, `packaging/sign-deb.sh`). The SSH deploy path uses the CI GPG signature above, not that offline signature.

## `crok update`

It takes a file path:

```bash
sudo crok update --deb /var/lib/crok/incoming/crok.deb --yes
```

`--yes` and `-y` are the same flag. Other forms: `--url`, the apt repo when it is configured, `--check`, `--no-rollback`, `--timeout SECS`, `crok update rollback --yes`, `crok update history`.

**Root.** Required. A non-root run exits 1. The SSH user is not root. After the gate accepts the package, sudo runs `/opt/crok/lib/deploy-apply.sh`, which has no arguments and calls the command above.

**Exit codes.**

| Code | Meaning |
|---|---|
| 0 | Installed and healthy. Also: already up to date (when not forcing), `--check`, `history`, and a rollback that itself comes back healthy. |
| 1 | Not root, unknown option, missing file, checksum or signature mismatch, wrong package or architecture, CROK is not installed, backup failed (nothing was changed), migration failed, or install/health failed. |

A migration failure exits 1 with the previous package still installed and the service not restarted. An install or health failure rolls back when rollback is enabled, then still exits 1. The deploy gate uses exit 2 for a command that is not `status` or `deploy <sha256> <signature>`. A gate failure (size, checksum, signature, package name) exits 1 and does not call sudo. `crok update` itself does not use exit 2.

**When the version is not newer.** Without `--deb` and `--yes` together, the command prints `Already up to date.` and exits 0. With both, it installs that file even when the Debian version is the same or older (`apt-get install --reinstall --allow-downgrades`). Migrations only move forward. If the older program cannot serve the database, the health check fails and rollback puts back the previous package and the pre-update dump.

`crok update` reads `DATABASE_URL` the same way systemd does (`crok.env`, then every file in `env.d`). If that name is missing, the update stops and says so. It does not skip the backup and the migrations.

**Rollback.** Before install, `crok update` keeps a copy of the current package and takes a backup labeled `pre-update-<version>`. After a bad install or a failed health check it stops CROK, reinstalls that package, restores that dump, starts CROK, and checks health. `sudo crok update rollback --yes` does the same later. Without `--yes`, rollback exits 1 and changes nothing. `--no-rollback` leaves a failed install in place.

A remote restore drops a relation only when `crok` itself owns it (`pg_class.relowner`), it is in a schema `crok` owns, and its schema and name are absent from the unfiltered `pg_restore -l` list. It does not cascade. Indexes, row-security policies, and triggers on those relations are dropped with the table. A drawing table from `0239` or `0240` is in that set when the dump was taken before those migrations. Do not drop those tables by hand before `crok update rollback --yes`. That command is the confirmation: without `--yes`, rollback exits 1 and changes nothing. If anything else outside that drop depends on one of those relations, the restore stops before changing anything and names the dependents. A postgres-owned relation, and a relation owned by another role, are not dropped. A column on a dumped table is replaced with the dumped column. Types, functions, and other objects that are not relations can still be left behind. The restored `_migrations` table does not list those newer files, so the next `crok migrate` runs them again. Re-applying is safe: migrations create tables, indexes, schemas, and sequences with `IF NOT EXISTS`, or inside a `DO` block that checks `to_regclass(...) IS NULL` before the create, and they add columns with `ADD COLUMN IF NOT EXISTS`. `scripts/migration-reapply.test.mjs` rejects a migration that does not. A temporary table is session-local and is not a leftover.

A failed migration does not restore. Restore would stop the running service. The failed migration file rolls back its own transaction. Earlier files from that run stay applied. The old package is still the one on disk. Fix the migration, or restore by hand from the pre-update dump once you mean to stop the service.

`--yes` also allows an update when a copy of the current package could not be kept. Prefer installing `dpkg-repack` so rollback has a package to return to.

## Listen address

| Name | Required | Value on the app container and the staging container |
|---|---|---|
| `HOST` | yes | `127.0.0.1` |
| `PORT` | yes | `3000` |

The LAN address is not the listen address. The app stays on loopback. On the app container, inbound on `192.0.2.32` is SSH from `192.0.2.35`. Database connections go out to `192.0.2.33`. The tunnels `crok-prod` and `crok-staging` dial `http://127.0.0.1:3000` on their own container.

The node server reads `NITRO_HOST` before `HOST`, and `NITRO_PORT` before `PORT`. Leave the `NITRO_*` names unset unless you are overriding those two. If no port is set, the server uses 3000. If `HOST` is unset, the server does not force loopback. Keep `HOST=127.0.0.1`.

Leave `NITRO_SSL_CERT` and `NITRO_SSL_KEY` unset. TLS ends at Cloudflare.

## Office LAN listener and the remote gate

The app stays on `127.0.0.1:3000`. Office browsers can reach a Caddy listener on the container's LAN address, port 443, which proxies to that loopback port. The LAN site is `https://:443` with `bind` set to that LAN address, so it answers any Host: an overlay VPN serve on another machine that forwards to it passes the overlay network name as Host, and a site tied to the IP would answer that with an empty 200. Home and other remote browsers still arrive through the Cloudflare tunnel, which dials loopback directly and does not pass through that Caddy site.

```bash
sudo crok setup proxy --lan
```

That writes a 32-byte secret to `/etc/crok/env.d/ingress.env` (mode 0600, root). Caddy strips any client `X-CROK-Ingress` header and sets its own from that file. Re-running the command keeps an existing secret. `sudo crok setup proxy --rotate-secret` writes a new one into that file and the caddy environment drop-in, validates, restarts caddy, and does not print the value. Then `sudo systemctl restart crok` so the app process reads it. The command does not change `BETTER_AUTH_URL` or `CROK_PUBLIC_URL`, and it does not change the firewall. Allow TCP 443 from `192.0.2.0/24` to the app container. `sudo crok status` and `sudo crok update` send the header on the loopback `/login` check when the secret is loaded.

The packaged caddy unit runs `caddy run --environ`, which copies the process environment into the journal, including this value once the drop-in loads it. `crok setup proxy` installs `/etc/systemd/system/caddy.service.d/no-environ.conf` so ExecStart is the distro command without that flag. The config path and the other flags stay. Removing the package, or downgrading it, deletes that file, reloads systemd, and restarts caddy. To undo only the file: delete it, run `systemctl daemon-reload`, and restart caddy.

The command writes `/etc/caddy/crok.d/crok.caddy` and adds one `import` line to the existing Caddyfile. Other sites and global options stay as they are. A timestamped copy of the Caddyfile is saved beside it before a change, and that copy is restored if `caddy validate` fails. On a Caddyfile that sets `auto_https off`, `--tls internal` still serves this LAN site: the site uses a certificate file for the container address, because Caddy will not present a leaf from `tls internal` while automatic HTTPS is disabled. `--tls acme` is refused in that case.

The app classifies each desk or sign-in request:

| Class | When | Treated as |
|---|---|---|
| `lan` | The header matches the secret and the request has no `cf-ray` or `cf-connecting-ip` | office |
| `tunnel` | Those Cloudflare headers are present. A copied LAN secret on that request is ignored | remote, unless `CROK_OFFICE_CIDRS` is set and the trusted client IP is inside it |
| `unknown` | Neither the LAN secret nor the Cloudflare headers | remote |

Office requests use the normal role checks. A remote desk or sign-in request needs a valid Cloudflare Access JWT (`Cf-Access-Jwt-Assertion`, checked in the app against the team certs and `CROK_ACCESS_AUD`) and the stored Developer flag on the signed-in person. The flag is the row in `user_flags`. An email list is not a substitute. Someone who is not signed in yet can open sign-in when the JWT is valid; the flag is checked once a session exists. A refusal is a short page with no error detail. The row is stored in `remote_gate_audit` (user id, ingress class, reason, trusted IP, path, and a hit count). Email is not stored. Diagnostics looks up the email from the person record when it lists a recent refusal.

Public careers requests on the careers host are unchanged. Machine and service routes are unchanged: `/api/coder-runner`, `/api/demo-wipe`, `/api/deploy-events`, `/api/gpu`, `/api/gpu-queue`, `/api/health`, `/api/ingest`, `/api/job-feed`, `/api/knox-sweep`, `/api/pid-step`, `/api/pipeline-peer`, `/api/pipeline-runner-status`, `/api/price-cutover`, `/api/recruit-scan`, `/api/seeker-sweep`, `/api/edgekit-queue`, `/api/storage-usage`, `/api/telemetry-prune`, `/api/ups`, and `/api/volume-agent`.

`CROK_REMOTE_GATE` is `off`, `report`, or `enforce`. Unset means `report`. Report allows every request and records a `would_refuse` row. A direct loopback peer (`127.0.0.1` or `::1`) with no Cloudflare headers is machine traffic: `crok status`, `crok doctor`, and other local checks are not gated and write no row. A tunnel that dials loopback still has Cloudflare headers and stays remote. The same person, address, ingress class, and reason share one row for 10 minutes; later requests in that window add to `hit_count` and do not add another journal line. Diagnostics → System shows `Office / remote` for the current request, the gate mode, and, for an owner, IT admin, or developer, how many requests would have been refused in the last 24 hours, plus a short list whose email is read from the person record. A shop admin who cannot open Diagnostics does not see that count. If `CROK_ACCESS_TEAM_DOMAIN` or `CROK_ACCESS_AUD` is missing, report logs a warning at most once an hour per process and still allows the request. Enforce refuses remote requests when those names are missing. The hourly telemetry prune deletes `remote_gate_audit` rows older than 90 days. `CROK_REMOTE_GATE_KEEP_DAYS` changes that age. Empty or 0 leaves the rows in place.

Rollout, as its own steps:

1. Ship with `CROK_REMOTE_GATE` unset, so the gate is in report and blocks nobody.
2. On the app container, run `sudo crok setup proxy --lan`, open TCP 443 from `192.0.2.0/24`, and restart crok.
3. Set `CROK_ACCESS_TEAM_DOMAIN` (the team host, such as `team-name.cloudflareaccess.com`) and `CROK_ACCESS_AUD` in `/etc/crok/env.d/ingress.env`. Leave `CROK_OFFICE_CIDRS` empty unless a tunnel client address should count as office.
4. Read the would-refuse count on Diagnostics and the `remote_gate_audit` rows. Office LAN without the Developer flag should not appear. A tunnel without the flag should.
5. A later change sets `CROK_REMOTE_GATE=enforce` and restarts crok. That is a separate config change, not part of the package install.

Rollback without a package downgrade: set `CROK_REMOTE_GATE=off` and restart crok. The gate stops classifying and stops writing rows. To return to the previous package, restore the pre-update dump and run `migrations/down/0234_remote_gate_audit_window.sql`, then `migrations/down/0233_remote_gate_audit.sql`, before the older package starts. `crok migrate` does not run the down files. `0156` stays reserved. `0178` stays unused. `0234` adds `hit_count` and `last_at` and clears stored email.

## Health URL

`http://127.0.0.1:3000/login`

That is `http://127.0.0.1:${PORT}/login` with the template port. `crok status` and `crok update` treat 2xx and 3xx as healthy. They also require the `crok` service to be active and the database check to succeed. The wait is `CROK_UPDATE_HEALTH_TIMEOUT` seconds (default 90). The check always dials `127.0.0.1`, not the value of `HOST`.

## Weekday production deploy

Run these on the CROK host (`sudo`, so the command can read the database). They work on production and on staging. `active-sessions` only reads. It does not sign anyone out.

Before a weekday production deploy, list sessions used in the last 30 minutes. Exit 0 means no one else is signed in. Exit 3 means someone else is. A deploy script stops on 3.

```bash
sudo crok admin active-sessions --exclude-email owner@example.test
```

The shop owner's own sessions are left out of the "other users" count automatically, with or without `--exclude-email`, in both the text and the `--json` output. The owner is the `shop_owner` row from setup, else `CROK_OWNER_EMAILS`, else the legacy owner. `--exclude-email` can be repeated to leave out more people. `--window 30m` is the default (`2h` or a minute count also work). `--json` prints the same list for a script. Times are ET. The line includes the person's email, role, shop, last activity, and the IP and user agent when those were stored.

Turn the patch notice on before migrations. The default span is 2 hours, so a deploy that never finishes the last step still clears the banner. Signed-in people see `CROK system patch being applied` on every screen, at any time of day, without reloading. The timesheet line `Please submit your time` stays on its own hours (weekdays, 3:00 PM to 6:00 PM on the device, and only when that day has no time yet). When both lines are up, the bar flips about every 5 seconds, holds still while the pointer is over it, and stacks the lines when the device asks for less motion.

```bash
sudo crok admin patch-notice on --ttl 2h
```

After the health check passes (`crok status`, or the update health check), turn it off:

```bash
sudo crok admin patch-notice off
```

`sudo crok admin patch-notice status` prints whether it is on and when it ends. Owner and Admin can use the same switch under Settings. Other roles cannot.

## Migrations

Command:

```bash
sudo crok migrate
```

That runs `scripts/migrate.mjs` against `DATABASE_URL`. Each file is one transaction. Applied file names are recorded. A non-zero exit means the migration failed.

`crok update` runs that script from the **new** package **before** apt installs it, while the current process keeps serving. Failure there does not install and does not restart.

`crok.service` also has `ExecStartPre` running the same migrate script as root (the `+` prefix) so it can read `/etc/crok/migrate.url`. The app process stays user `crok` and does not receive the owner login. That is a second, idempotent pass on every start (first boot, and after a successful update). It is not what saves a failed deploy: a restart would already have stopped the old process before `ExecStartPre`. A failed `crok update` migration never gets that far.

### Document shop trigger and a code-only reinstall

`0118` adds `documents.shop_id`. `0121` replaces the trigger so an insert that omits `shop_id` (the upload used before that column) fills the shop from the employee seat, a user in exactly one shop, one field job, or the estimate owner, and rejects the row only when none of those is clear. Receipt and bid uploads from that older program keep working when the person or the job identifies one shop.

`sudo crok update rollback --yes` reinstalls the previous package and restores the pre-update database dump (`update.sh` does both). That dump was taken before the new migrations, so `documents_require_shop` is not in the restored database. This warning does not apply to `sudo crok update rollback --yes`.

It applies only to a code-only reinstall: older code put back on the machine while the migrated database is left in place. The trigger stays, and an old upload that still cannot be tied to one shop fails. This one command on the database container turns the check off. It does not guess a shop.

```bash
sudo -u postgres psql -d crok -c "alter table documents disable trigger documents_require_shop;"
```

After the new package is installed again:

```bash
sudo -u postgres psql -d crok -c "alter table documents enable trigger documents_require_shop;"
```

### AI library row security

`0120` forces row security on the `ai_*` library tables. The app connects as `crok`, which owns those tables. Forcing row security is what makes the shop policy apply to that role. The app sets `crok.shop_id` and `crok.user_id` for each library statement. An empty setting matches no rows. The migration does not create a role (`crok` cannot create roles, and a role the app could set would not be shop isolation).

`0124` forces the same shop policy on the chat tables (`ai_threads`, `ai_messages`, `ai_audit`, `ai_models`, `ai_caps`). Each chat statement sets `crok.shop_id` the same way. No new role is created, and `crok_backup` still bypasses row security for backups. The same migration rejects a document insert whose `shop_id` does not match the shop resolved from the person, job, or project, and a shop that does not exist. It rejects any update that changes `shop_id`. A blank insert is still filled. A legacy blank row can still change its other columns.

The app login stays `crok` with neither superuser nor `BYPASSRLS`. Confirm from the database container:

```bash
sudo -u postgres psql -d crok -c "select rolname, rolsuper, rolbypassrls from pg_roles where rolname = 'crok';"
```

Both flags must be false. If `rolbypassrls` is true, `ALTER ROLE crok NOBYPASSRLS` as `postgres`, then restart CROK. Do not make `crok` a superuser, and do not point the app at another role.

## Companies

Production keeps two companies: the main company (shop `10000`, company id 1) and Second Company (shop `10001`, company id 2). Do not load Harbor & Pine, Lexington, or any other sample shop on production or staging.

`crok seed-sample` and `crok admin adopt-sample` refuse unless `CROK_ALLOW_SAMPLE_SEED=1` and the host is a development database. `CROK_ENVIRONMENT` or `CROK_DEPLOY_ENV` of `prod`, `production`, or `staging`, and a public URL on `crok.us.com`, `estimate.crok.us.com`, or `staging.crok.us.com`, refuse even when that flag is set. `crok admin create-owner` still creates the owner. It does not seat that owner on `sample-owner` unless the same development flag is set.

A person with a blank active shop lands on their first real seat. Sample shops (`sample-owner`, `sample-lexington`) and debugging-era `dindustri*` shops are never chosen. The software owner, with a blank active shop, lands on shop `10000` when that company is on the install.

Leave `CROK_DEMO_MODE` unset on production. Demo mode wipes an industry-demo database on a timer. That wipe is separate from the sample seeder and stays available for an expired demo.

On a development database only:

```bash
CROK_ALLOW_SAMPLE_SEED=1 crok seed-sample
```

`crok status` reports `Setup: complete` once a real owner is stored. The browser setup interview stays available until that wizard is finished, so company and mail can still be filled in. The deploy runner treats anything other than `complete` on that line as a failed status.

## Test shops on staging

`crok admin create-test-shop` adds a second company for security testing. It refuses when this host is production (`CROK_ENVIRONMENT` or `CROK_DEPLOY_ENV` is `prod` or `production`, or the public URL is crok.us.com or estimate.crok.us.com). On staging, `CROK_ENVIRONMENT=staging` or `CROK_DEPLOY_ENV=staging` is enough. A host with neither mark needs `CROK_ALLOW_TEST_SHOPS=1`. That flag does not override production.

The command creates one Owner/Admin, one Chief Estimator (rank 40), one PM, and one Employee. Mail is `<prefix>+owner@example.test`, `<prefix>+chief@example.test`, `<prefix>+pm@example.test`, and `<prefix>+employee@example.test`. Passwords are random, written to a root-only file under `/etc/crok/test-shops` (mode 0600), and are not printed. One sample estimate and one sample job are tagged as test data. `remove-test-shop` deletes only those tagged rows. Type the shop name to confirm.

```bash
sudo crok admin create-test-shop --name "Test Shop A" --email-prefix alpha
sudo crok admin remove-test-shop --name "Test Shop A" --confirm "Test Shop A"
```

Run this on the staging container only. It does not change the install owner.

## Owner

Same address on both servers, because the databases are not shared:

```bash
sudo crok admin create-owner --email owner@example.com --confirm owner@example.com
```

Set `CROK_PUBLIC_URL` and `BETTER_AUTH_URL` before this command so the printed link uses the right host. The command prints one `/reset-password?token=` link, valid for 60 minutes. It does not enroll the authenticator and it does not store a password. Open the link, set a password, sign in, and enroll an authenticator. Two-factor is required to finish sign-in. Passkeys, the secure email link, and the step-up gate are in `docs/mfa-step-up.md`.

## `CROK_DATA_DIR`

Default `/var/lib/crok`. The service may write only `/var/lib/crok` and `/var/log/crok`.

| Path | What |
|---|---|
| `/var/lib/crok` | Data root, home of user `crok`, systemd `StateDirectory`. Mode 750, `crok`. |
| `/var/lib/crok/files` | Attachment copies. `CROK_ATTACH_DIR` defaults to `$CROK_DATA_DIR/files`. |
| `/var/lib/crok/backups` | `crok-<UTC>[-label].dump` and a sibling `.sha256`. Mode 600. Nightly and pre-update dumps keep the newest `CROK_BACKUP_KEEP_MIN` (10 when unset, and at least 1; a file that still says 7 keeps 7). Dumps older than `CROK_BACKUP_KEEP_DAYS` (14 when unset; empty or 0 disables the age limit) are removed only past that many newest dumps. `CROK_BACKUP_KEEP_DEPLOYS` (unset, empty, or 0 leaves it off) keeps the newest N groups of `pre-update` dumps. A group matches the helper `pre-<git sha>` dump for that same sha. A short sha and the full sha are one group. Older `pre-update` dumps are removed even when they are younger than the age limit or inside the newest count. The helper `pre-<git sha>` dump is not removed by that count. It stays when it is younger than `CROK_BACKUP_KEEP_PRE_DAYS` (7 when unset; empty or 0 disables that age limit) or among the newest `CROK_BACKUP_KEEP_PRE_MIN` (10 when unset, at least 1), and the newest helper dump stays. While N is on, `pre-update` and `pre-<git sha>` dumps are not part of that newest count. Nightly dumps are not part of N. Other labels stay on the newest count and the age limit. the app container and the staging container set N to 5. On those hosts `CROK_BACKUP_KEEP_MIN` stays 7 where the file already says 7, and `CROK_BACKUP_KEEP_DAYS` stays 14 for nightly dumps. The newest checksum-verified pre-update dump and the `PRE_BACKUP` in `releases/last` are kept. The running package SHA and the previous package (`FROM` and `TO` in `releases/last`) are kept too. Prune is skipped while the restore lock exists. Only a symlink that is this backups directory itself is refused, in any spelling (`link`, `link/`, `link/.`). A symlink in an ancestor of this directory is intended, including `/var` or `/var/lib`, so prune and doctor still run. Prune does not follow a symlinked backups directory. Nothing outside this directory is removed. |
| `/var/lib/crok/incoming` | Deploy upload. The gate writes `crok.deb` here and the apply script deletes it when `crok update` returns. Created mode 700, root. |
| `/var/lib/crok/releases` | Cached packages, `history`, and `last`. Mode 750, root. |
| `/var/log/crok` | Log directory. `crok logs` reads the journal. |
| `/etc/crok/crok.env` | Installer settings. Mode 640, `root:crok`. Created once, never overwritten. Loaded first. |
| `/etc/crok/env.d/*.env` | Production settings. Loaded after `crok.env`. A later file wins. Mode 640, `root:crok`. Directory mode 750, `root:crok`. |
| `/etc/crok/postgres-ca.crt` | Postgres CA for `verify-full`. Mode 644 so user `crok` and `pg_dump` can read it. Not a key. |
| `/usr/share/crok/crok-release.asc` | Release public key the gate verifies with. Mode 644. |

Give the deploy user the incoming directory on the app container (the package does not create that user):

```bash
sudo chown crokdeploy:crokdeploy /var/lib/crok/incoming
```

Leave the mode at 700. A later package upgrade sets the mode back to 700 and does not change the owner. Mode 700 is still writable by `crokdeploy` after that chown.

## Tunnel

The production tunnel `crok-prod` and the staging tunnel `crok-staging` are already installed on the app container and the staging container. They are not part of the CROK process. Point each tunnel at `http://127.0.0.1:3000` on that container. Do not run `crok setup tunnel` there.

`crok setup tunnel` is a different path, for a machine that does not already have cloudflared. It installs cloudflared from Cloudflare's apt repo and runs `cloudflared service install`. It does not attach to an external daemon. The token is not written under `/etc/crok`. Leave that command unused on these four containers.

## Node

The `.deb` bundles Node **22.20.0** (`CROK_NODE_VERSION` at build time; override that name to pin a different 22.x tarball). `crok version` and the service use `/opt/crok/bin/crok-node`, which execs `/opt/crok/node/bin/node`. A system `node` is used only when that binary is missing, and it must be Node 22 or newer.

The build machine (the deploy runner) needs Node 22, npm, `curl`, `xz`, `dpkg-deb`, `gpg`, and `base64`. The workflow does not install them for you.

## Deploy flow

1. Repository variable `CROK_SELF_HOST_DEPLOY` is `1`, `true`, `yes`, or `on` (any case). Until then the deploy jobs are skipped and the `crok-prod` runner is not queued. The gate that reads the flag runs on the CI runner (`self-hosted`, `linux`, `crok-ci` — user `runner-ci` on this same CT), records the flag, and exits. See `docs/ci-self-hosted-runner.md`.
2. The build job runs on the runner labels `self-hosted` and `crok-prod` (the deploy container, user `runner`). That machine also has the label `crok-staging`. The build is one job. It is not a matrix. The second staging server uses a different runner, labelled `self-hosted` and `crok-staging-2`, so that deploy can run while this machine is busy with the package or with production.
3. It checks out the CI commit, runs `npm ci`, and `packaging/build-deb.sh --arch amd64`.
4. It signs the `.deb` with `CROK_RELEASE_GPG_KEY` and uploads artifact `crok-deb` (14 days): the package, the `.asc`, and `SHA256SUMS`.
5. The deploy jobs download that artifact. Production is its own job: labels `self-hosted` and `crok-prod`, GitHub environment `production`, SSH alias `crok-prod`, concurrency group `deploy-self-host-prod`. An in-progress production deploy is not cancelled. Staging is one matrix over `crok-staging` and `crok-staging-2`. Each leg runs on `self-hosted` plus that name (`crok-staging` is the existing label), SSHes to that alias, and uses concurrency group `deploy-self-host-<target>`, so the two staging servers do not wait on each other or on production. `crok-staging` uses GitHub environment `staging`. `crok-staging-2` uses GitHub environment `staging-2`. One staging failure does not cancel the other. Production still runs only for `main` (a workflow dispatch from another branch does not deploy there). In the GitHub environment settings, limit `production` to the `main` branch as well. Create environment `staging-2` the same way as `staging` (no branch limit) before the first deploy there. A manual run has inputs `target` and `sha`. `target` is `staging`, `staging-2`, `both`, or `prod`. The default is `both`: both staging servers and production. `staging` and `staging-2` update only that server. `prod` updates production only. `both` and `prod` run only when `sha` is the full 40-character commit, and the jobs check out that commit. A green CI run on `main` never deploys production. It deploys both staging servers only when the repository variable `CROK_SELF_HOST_DEPLOY_STAGING` is `true` (any case). `1`, `yes`, and `on` do not turn that variable on. `crok update` still writes the pre-update dump before it migrates or installs.

The command an operator runs by hand from the deploy container has the same shape. Stdin is the raw package, so the signature cannot be a second file on that stream. It is the third field:

```bash
sig=$(base64 -w0 crok.deb.asc)
sha=$(sha256sum crok.deb | awk '{print $1}')
ssh crok-prod "deploy $sha $sig" < crok.deb
ssh crok-prod status
ssh crok-staging "deploy $sha $sig" < crok.deb
ssh crok-staging-2 "deploy $sha $sig" < crok.deb
```

`ssh crok-prod "deploy <sha256>"` without the signature is refused. The same rule applies to `crok-staging` and `crok-staging-2`. `status` takes no package.

The command stays `deploy <sha256> <signature>`. The gate already installed on the app container and the staging container keeps accepting it. Who started the GitHub run is written into the signed package at build time (`CROK_BUILD_ACTOR` on the build job), not sent as an extra SSH argument. A manual `sudo crok update` records the sudo user instead.

## Deploys page

### Owner approvals

The Approvals tab on Deploys is for the software owner account only. It records a merge approval for one pull request at its exact head commit and, when `CROK_FORGEJO_STATUS_TOKEN` is set (in `/etc/crok/env.d/owner-gates.env`, secret, never logged), posts the `crok/owner-approval` status on that commit to Forgejo. It also records deploy approvals for one commit and staging or production. With `CROK_DEPLOY_APPROVAL_REQUIRED=on` in production's install env, `crok update` refuses a package whose commit has no staging approval, healthy staging check and unused production approval. Every approval spends a step-up grant. See `docs/deploy-approvals.md` and `ops/owner-gates/README.md`.


Diagnostics > Deploys (`/diagnostics/deploys`) is signed-in, and only for the install owner or an Owner/Admin of that owner's shop. Another company's admin on the same install does not see it. It reads the database on this server. It does not call an open HTTP endpoint, and it does not open a new port between the app container and the staging container. Each page shows that server only.

The package embeds the git SHA, the build time, and the commits it contains (`/opt/crok/build-info.json`, also compiled into the server). `crok update` writes a row as it backs up, migrates, installs, restarts, and health-checks. The first boot of this package records the install from `postinst` if `crok update` on the previous package did not. After that, each update records the steps and the log.

Migration `0101_deploys.sql` creates `deploys` and `deploy_steps`. `sudo crok update` applies it before the new version starts. Nothing else has to be run by hand for the tables.

Optional, in `/etc/crok/env.d/install.env` (then `sudo systemctl restart crok` so the process sees it):

| Container | Name | Value |
|---|---|---|
| the app container | `CROK_DEPLOY_ENV` | `production` |
| the staging container | `CROK_DEPLOY_ENV` | `staging` |

Leave it unset and the page uses the hostname (`crok-app` is production, a name containing `staging` is staging).

Optional, in `/etc/crok/env.d/integrations.env` on each app container: `CROK_GITHUB_TOKEN`, a fine-grained GitHub token with read-only access to contents of the mirror `passive-aggressive-solutions/crok`. When it is set, Deploys lists commits on `main` that are newer than the running SHA. When it is missing, or GitHub cannot be read, that block is hidden. Commit links on the same page use Forgejo and do not need this value. The rest of the page does not need it. Do not put the token in the GitHub Actions secrets for the app process; it is an env file on the container, mode 640 `root:crok`. Restart `crok` after adding it.

`CROK_COMMIT_BASE` in that same file overrides the commit-link host. Unset means `https://192.0.2.27/crok/CROK/commit/`. The other accepted values are `https://git.example.com/crok/CROK/commit/` and `https://github.com/passive-aggressive-solutions/crok/commit/`.

The runner that deploys a server must define that server's host alias. Nothing else is substituted for the name. On the deploy container (user `runner`) the aliases are `crok-prod` and `crok-staging`:

```text
Host crok-prod
  HostName 192.0.2.32
  User crokdeploy

Host crok-staging
  HostName 192.0.2.34
  User crokdeploy
```

Add the identity file and host keys there too. The runner labelled `crok-staging-2` needs the same kind of alias: `Host crok-staging-2`, `User crokdeploy`, and `HostName` set to the second staging server. Append that server's host key to `CROK_DEPLOY_KNOWN_HOSTS`. The workflow already writes that value to the known-hosts file for every alias, including `crok-staging-2`. The SSH identity stays `CROK_DEPLOY_SSH_KEY` when that is set, otherwise the runner's own key. The workflow SSHes the alias and does not take a host from anywhere else. Host key checking stays on.

| Name | Purpose |
|---|---|
| `CROK_RELEASE_GPG_KEY` | Required once deploy is enabled. Armored secret key, no passphrase. Must match `packaging/crok-release.asc`. |
| `CROK_DEPLOY_USER` | Optional. When unset, the runner's SSH config supplies the user (`crokdeploy`). |
| `CROK_DEPLOY_SSH_KEY` | Optional. When set, the workflow uses this key. Otherwise the runner's own key is used. |
| `CROK_DEPLOY_KNOWN_HOSTS` | Optional. When set, this is the known-hosts file for `crok-prod`, `crok-staging`, and `crok-staging-2`. Otherwise the runner's known hosts are used. Add the second server's host key to this same value. |

sshd on the app container, for that user only:

```text
Match User crokdeploy
  ForceCommand /opt/crok/lib/deploy-gate.sh
  PermitTTY no
  AllowTcpForwarding no
  X11Forwarding no
  PermitTunnel no
```

```text
crokdeploy ALL=(root) NOPASSWD: /opt/crok/lib/deploy-apply.sh, /usr/bin/crok status
```

The gate, in order: the command matches `status` or `deploy` plus 64 hex characters plus one base64 token; stdin is at most 400 MiB (`400 * 1024 * 1024` = 419430400 bytes; one extra byte is refused); SHA-256 matches; the token decodes to a signature that `gpgv` accepts; `dpkg-deb -f Package` is `crok`; the file is moved to `/var/lib/crok/incoming/crok.deb`; `sudo -n /opt/crok/lib/deploy-apply.sh`. The command string is not evaluated as a shell script. Any other command exits 2.

`deploy-apply.sh` takes no arguments, runs `crok update --deb /var/lib/crok/incoming/crok.deb --yes`, then deletes the incoming file.

First install does not go through this gate. The gate, the sudoers line, and `/var/lib/crok/incoming` exist only after the package is installed by hand. After that, production updates use `ssh crok-prod`, the first staging server uses `ssh crok-staging`, and the second staging server uses `ssh crok-staging-2`. Put the same `ForceCommand` and sudoers on the app container, the staging container, and the second staging server before that server is in the matrix.

the app container needs `gpg` and `gpgv` (package `gnupg`) before a gated deploy can verify a signature, and `postgresql-client-17` so `crok backup` (which `crok update` runs first) can talk to Postgres 17.11. `pg_dump` must be at least the server version. The runner needs `dpkg-deb`, `curl`, `xz`, `sha256sum`, `ssh`, `awk`, `gpg`, and `base64` already installed.

## Database

Postgres **17.11** on the database container (`192.0.2.33`), port 5432, database `crok`, role `crok`. The role is not a superuser. The only client is the app container (`192.0.2.32`). SCRAM and TLS are on. The database encoding must be UTF8. `crok setup db` creates it with `ENCODING 'UTF8'` from `template0` and locale `C.UTF-8`, or `en_US.UTF-8` when `C.UTF-8` is not installed. `crok migrate` (including the service `ExecStartPre`) and the app refuse to run when the connected database is anything else, including `SQL_ASCII`. Fix that by dumping the data, creating a UTF8 database, and restoring into it. Staging's loopback database from `crok setup db` is already UTF8.

Allowlist on `192.0.2.33`, and nowhere else on `192.0.2.0/24`:

- Firewall: TCP 5432 from `192.0.2.32` only. Drop `192.0.2.34`, `192.0.2.35`, the gateway `192.0.2.1`, and the rest of the LAN.
- `pg_hba.conf` on the production database (the database container), for the production app host the app container only: `hostssl crok crok_app 192.0.2.32/32 scram-sha-256`, `hostssl crok crok 192.0.2.32/32 scram-sha-256`, and `hostssl crok crok_backup 192.0.2.32/32 scram-sha-256`. Staging is the staging container at `192.0.2.34`. Its database allows `192.0.2.34/32`, not `192.0.2.32/32`. Do not copy the production address onto staging. No `host` line without SSL, and no wider CIDR. The app role is migration `0238` plus the steps in [docs/app-role.md](app-role.md). The backup role is created in [Backup login on the database host](#backup-login-on-the-database-host).
- `listen_addresses` may be the LAN address `192.0.2.33`. It must not be paired with a `pg_hba` entry for `192.0.2.0/24`.

On the app container, `DATABASE_URL` lives in `/etc/crok/env.d/database.env`. systemd loads every `/etc/crok/env.d/*.env` (`EnvironmentFile=-/etc/crok/env.d/*.env`, after `/etc/crok/crok.env`). The leading `-` means a missing file is not fatal. The same files are sourced by the shell helpers. Put the URL in double quotes so `&` is not a shell separator. systemd strips those quotes. Percent-encode any reserved character in the password (`:`, `@`, `/`, `?`, `#`, `%`, and space). A hex password from `openssl rand -hex 32` has none of those.

```bash
DATABASE_URL="postgresql://crok_app:PASSWORD@crok-db:5432/crok?sslmode=verify-full&sslrootcert=/etc/crok/postgres-ca.crt"
CROK_DB_CA=/etc/crok/postgres-ca.crt
```

`PASSWORD` is a placeholder. Generate it on the database host and set the `crok_app` password there, then write the same value into this URL on the app host. The owner login (`crok`) is not this file. It is one line in `/etc/crok/migrate.url`, mode 600, root, and `env.d` does not load it. `crok migrate` and the service's root `ExecStartPre` read that file. Until that file exists, migrate keeps using `DATABASE_URL` and `crok doctor` warns. See [docs/app-role.md](app-role.md). Production's host string is `crok-db`, port `5432` (the database container, `192.0.2.33`). The server certificate covers `crok-db` and `192.0.2.33`, so `verify-full` accepts either name. `crok backup` does not compare the certificate. `backup.url` has to repeat the host, port, and database name from this URL as exact text, so production uses `crok-db`, not the IP. Copy the CA to `/etc/crok/postgres-ca.crt` on `192.0.2.32`, mode 644.

**sslmode.** Use `sslmode=verify-full`. The CA is `/etc/crok/postgres-ca.crt`.

The app and the CLI honor a CA in this order: `sslrootcert` already in the URL, then `CROK_DB_CA`, then `/etc/crok/postgres-ca.crt` when that file exists. Put both the URL parameter and `CROK_DB_CA` in `database.env` so node-pg and `pg_dump` verify the same file. An empty `DATABASE_URL` is left empty (a machine with no database still falls back the way it did before).

The app uses node-pg. In the driver shipped with this repo, `sslmode=require`, `prefer`, and `verify-ca` are currently treated as `verify-full` and emit a warning. A later major version of the driver will give `require` the weaker libpq meaning (encrypt, do not verify) unless the URL says `verify-full`. Set `verify-full` now.

node-pg only sets the TLS server name when the host is a DNS name. Against `192.0.2.33` the certificate check would run as `Host: localhost` and fail with `ERR_TLS_CERT_ALTNAME_INVALID`. Every Pool and Client this app opens sets `ssl.servername` and the identity check from the host in `DATABASE_URL`, so an IP SAN and a DNS SAN both verify. `rejectUnauthorized` stays on. There is no fallback that skips verification. `crok backup` still uses `pg_dump -h` (libpq), which already checks the host you pass it.

`crok backup` / `crok update` use `pg_dump` (libpq), not node-pg. libpq `sslmode=require` encrypts and does **not** verify the server certificate. `verify-full` plus `sslrootcert` does. The backup reads `sslmode` and `sslrootcert` from the URL, and if the URL has no `sslrootcert` it uses `CROK_DB_CA` or `/etc/crok/postgres-ca.crt`. It does not print the URL or the password. The password file is mode 600 and removed when the command exits. A local database has no password file; that cleanup still exits 0, so a good dump is a successful backup. `PGSSLROOTCERT` is exported only when a certificate path is set.

Do not use `sslmode=disable` or `sslmode=no-verify` on this link. Do not add `uselibpqcompat=true`. With that flag, node-pg `require` skips certificate verification unless `sslrootcert` is set, and even then it does not check the host name.

A loopback URL (what `crok setup db` writes) is dumped as the local `postgres` operating-system user and does not use this TLS path. Staging stays on that. That user is a superuser, so forced row security does not hide rows. Restore still builds the schema with `--role=crok` so `crok` owns the objects. The table-data section does not use `--role=crok`: `SET ROLE crok` would make the load subject to forced row security and the `ai_*` rows would not come back. Production must not use a loopback URL.

A remote dump does not run as `crok`. `0120` forces row security on the `ai_*` tables, and `crok` owns them. `pg_dump -U crok` then exits 1 with `query would be affected by row-level security policy for table "ai_access"`. `pg_dump --enable-row-security` exits 0 and writes those tables with zero rows. Neither is acceptable. Nightly `crok-backup` and every `crok update` (the pre-update backup) use the same script. `crok backup` never passes `--enable-row-security`.

Remote dump uses the login `crok_backup` from `/etc/crok/backup.url`. That login is dump-only: `SELECT` on tables and views, `USAGE` and `SELECT` on sequences, and the same rights in default privileges. After this package is installed it must not keep `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, or sequence `UPDATE`. Schema restore (`--clean` included) and indexes still run as `crok`, so objects stay owned by `crok`. The data section of an explicit `crok restore` also runs as `crok`. `crok_restore` keeps the write grants, `BYPASSRLS`, and `NOINHERIT`, and stays `NOLOGIN` with no password. This package does not need that role for its own copy. `crok update` rollback holds `/run/crok-update-restore.lock` for every remote restore, because crok is stopped and an unheld lock would make the backup check treat that as an interrupted rollback. It arms that role only when the `backup.sh` installed by the downgrade contains `restore_expect_armed` or `load_restore_login`. This package has neither, so `crok_restore_arm` failing does not block its restore. An older package that loads rows as `crok_restore` still gets the arm. The arm is accepted by this check only while the update holds `/run/crok-update-restore.lock`. The grants stay so that older package can be armed. the app container does not ssh to the database host. The password is not printed and is not passed on a command line. The database is not dropped. `sudo crok doctor` and `crok update` run `backup.sh check` before a dump. That check exits 1 when the dump login would not see the forced tables, when `crok_restore` can log in while unarmed, when `crok_restore` has a password while unarmed and `crok_private` exists to see it, when `crok_restore` is a member of `pg_read_all_data` or `pg_write_all_data`, or when a schema `crok` owns is missing grants. The check covers every such schema, not only `public`. Leftover write grants on `crok_backup` print a warning that says to run the revoke, and the dump still runs, so the cutover does not block `crok update` or the nightly backup. A missing `crok_private` before step 3 is a warning and does not exit 1. `crok restore` skips `crok_private`. On a remote database it also skips every other entry not owned by `crok`, except a `crok`-owned extension (the listing has no owner on `EXTENSION` lines). An older dump that contains `crok_private` still restores. Do not set `CROK_BACKUP_URL`. Do not create `/etc/crok/restore.url`. The app loads every `env.d` file, and a backup password there would let the app connect as a role that bypasses shop isolation.

### Backup login on the database host

Do this once, with the install owner's OK, before the package that contains `0120` is deployed. The migration does not create the role. `crok` cannot, and must not be given a way to become it.

On the database container, as `postgres`, create the role with no password. `BYPASSRLS` is an attribute of this role only. It is not inherited, and it is not a policy the app can turn on. Do not put a password in this command. `psql -c` would put it on the process arguments.

```bash
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -c "CREATE ROLE crok_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS;"
```

`pg_hba.conf` on the database container (the file `SHOW hba_file` prints, on this install `/etc/postgresql/17/main/pg_hba.conf`). Add this next to the existing `crok` line. Do not widen the address and do not use `all` for the user.

```text
hostssl crok crok_backup 192.0.2.32/32 scram-sha-256
```

Reload, then grant dump rights on the existing database. Role `crok` owns schema `public` and schema `graphile_worker` (5 tables, 3 sequences, and 1 view). A grant list that names only `public` leaves `pg_dump` failing with `permission denied for schema graphile_worker`. The block below grants `USAGE`, `SELECT` on tables (views included), and `USAGE` plus `SELECT` on sequences, plus those default privileges, on every schema `crok` owns. It does not grant writes. On PostgreSQL 15, `public` may be owned by `pg_database_owner` while `crok` owns the database; that schema is included. A default that names only `public` does not cover `graphile_worker`. One global default (no `IN SCHEMA`) also satisfies the check.

```bash
sudo -u postgres psql -d crok -v ON_ERROR_STOP=1 -c "SELECT pg_reload_conf();"
sudo -u postgres psql -d crok -v ON_ERROR_STOP=1 <<'SQL'
GRANT CONNECT ON DATABASE crok TO crok_backup;
DO $$
DECLARE s text;
BEGIN
  FOR s IN
    SELECT n.nspname
    FROM pg_namespace n
    JOIN pg_roles owner ON owner.oid = n.nspowner
    JOIN pg_database d ON d.datname = current_database()
    JOIN pg_roles dbowner ON dbowner.oid = d.datdba
    WHERE n.nspname <> 'information_schema'
      AND n.nspname !~ '^pg_'
      AND (
        owner.rolname = 'crok'
        OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')
      )
  LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO crok_backup', s);
    EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO crok_backup', s);
    EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO crok_backup', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I GRANT SELECT ON TABLES TO crok_backup', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I GRANT USAGE, SELECT ON SEQUENCES TO crok_backup', s);
  END LOOP;
END $$;
SQL
```

On the app container, as root, generate the password and store it only in `/etc/crok/backup.url`. `/etc/crok` is already mode 750 `root:crok`. Do not recreate that directory. Write `backup.url` inside it, mode 600 `root:root`, and leave the directory ownership and mode as they are. Do not write the password into `/etc/crok/env.d/` or into `DATABASE_URL`. `DATABASE_URL` is the app login (`crok_app` after the cutover), not `crok_backup` and not the owner login. Do not print the password, do not `echo` it, and do not run the shell with `set -x`. The host in `backup.url` is `crok-db`, the same text as production `DATABASE_URL`. The certificate covers `crok-db` and `192.0.2.33`, and the check still refuses the IP when `DATABASE_URL` says `crok-db`.

```bash
umask 077
pw=$(openssl rand -hex 32)
printf 'postgresql://crok_backup:%s@crok-db:5432/crok?sslmode=verify-full&sslrootcert=/etc/crok/postgres-ca.crt\n' "$pw" | sudo tee /etc/crok/backup.url >/dev/null
sudo chown root:root /etc/crok/backup.url
sudo chmod 600 /etc/crok/backup.url
```

Set the password on the database host as a client-side SCRAM-SHA-256 verifier, over a stdin pipe. Build the verifier on the app container. The password stays in that shell and in `backup.url`. Carry the verifier line to the database container (or to node1) by hand. the app container has no ssh to the database host. Do not ssh from the app host. The SQL stream carries the verifier, not the password. Nothing is echoed. Do not use `psql -c` with the password, and do not pass the verifier with `psql -v` (that puts it on the process arguments). On the database host the pipe below is stdin, not an argument to `psql`. `crok-db` is the database container. A hex password needs no extra encoding. The verifier's base64 has no quotes or spaces. Unset both values when the pipe finishes. Do not cat `backup.url`.

```bash
verifier=$(printf '%s' "$pw" | /opt/crok/bin/crok-node -e '
const crypto = require("crypto");
const chunks = [];
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => {
  const password = Buffer.concat(chunks);
  const iterations = 4096;
  const salt = crypto.randomBytes(16);
  const salted = crypto.pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const clientKey = crypto.createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = crypto.createHash("sha256").update(clientKey).digest();
  const serverKey = crypto.createHmac("sha256", salted).update("Server Key").digest();
  const b64 = (buf) => buf.toString("base64");
  process.stdout.write("SCRAM-SHA-256$" + iterations + ":" + b64(salt) + "$" + b64(storedKey) + ":" + b64(serverKey));
});
') || exit 1
unset pw
```

On the database container as `postgres`, or from node1, with `$verifier` set to that one line:

```bash
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -X -q -f - <<SQL
ALTER ROLE crok_backup PASSWORD '${verifier}';
SQL
unset verifier
```

Do not run any of these:

```sql
GRANT crok_backup TO crok;
GRANT crok TO crok_backup;
GRANT crok_restore TO crok;
GRANT crok TO crok_restore;
GRANT crok_backup TO crok_restore;
GRANT crok_restore TO crok_backup;
ALTER ROLE crok BYPASSRLS;
ALTER ROLE crok SUPERUSER;
```

### Restore login, then deploy, then revoke writes

The package already on the app container is the efedc9c backup script. `crok update` runs that installed `backup.sh check` before it replaces any files. That check requires `crok_backup` to have `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, and sequence `UPDATE`. Revoking those grants first makes `crok update` exit 1 and stops the nightly backup. Do these steps in this order.

1. On the database container, add `crok_restore` and its `192.0.2.32/32` line. This step only adds. It does not revoke `crok_backup`'s writes, and it does not create schema `crok_private`.
2. Deploy this package (`sudo crok update`). The pre-update dump is taken by the efedc9c script, which dumps every schema it can see.
3. On the database container, revoke `crok_backup`'s writes and create `crok_private` (the password check). Do this only after the new package is installed, so that pre-update dump never contains `crok_private`.
4. On the app container, `sudo crok doctor` and `sudo crok backup --label rls-probe`. Before step 3, a missing `crok_private` is a warning. It does not fail doctor or the backup.

`crok_restore` may already exist. Production has one with `LOGIN`, a password, `INHERIT`, not `BYPASSRLS`, membership in `pg_read_all_data`, and a `pg_hba` line for `192.0.2.34`. The SQL below normalizes that role. It does not only create a role that is missing. There is no ssh from the app container to the database host. Run the SQL as `postgres` on the database container, or from node1.

`crok_restore` is used only by an explicit `crok restore`. Leave it `NOLOGIN` with no password. Do not write a password into SQL on the command line, and do not store one in `/etc/crok/backup.url`, `/etc/crok/restore.url`, or `env.d`.

`pg_hba.conf` on the database container, next to the `crok_backup` line. Add this line. Do not widen the address. Do not remove the `crok_backup` line. If a `crok_restore` line for another address is already there (the `192.0.2.34` line), delete that line. The only allowed line is:

```text
hostssl crok crok_restore 192.0.2.32/32 scram-sha-256
```

```bash
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -c "SELECT pg_reload_conf();"
sudo -u postgres psql -d crok -v ON_ERROR_STOP=1 <<'SQL'
DO $$
DECLARE
  granted text;
  hba text;
  line text;
  norm_line text;
  norm_allowed text;
  allowed text := 'hostssl crok crok_restore 192.0.2.32/32 scram-sha-256';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crok_restore') THEN
    CREATE ROLE crok_restore NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS PASSWORD NULL;
  END IF;
  ALTER ROLE crok_restore NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS PASSWORD NULL;
  FOR granted IN
    SELECT r.rolname
    FROM pg_auth_members am
    JOIN pg_roles r ON r.oid = am.roleid
    JOIN pg_roles m ON m.oid = am.member
    WHERE m.rolname = 'crok_restore'
  LOOP
    EXECUTE format('REVOKE %I FROM crok_restore', granted);
  END LOOP;
  hba := pg_read_file(current_setting('hba_file'));
  FOR line IN SELECT btrim(l) FROM regexp_split_to_table(hba, E'\n') AS l
  LOOP
    IF line = '' OR left(ltrim(line), 1) = '#' THEN
      CONTINUE;
    END IF;
    norm_line := (SELECT string_agg(tok, ' ' ORDER BY n) FROM regexp_split_to_table(btrim(line), '[[:space:]]+') WITH ORDINALITY AS s(tok, n));
    norm_allowed := (SELECT string_agg(tok, ' ' ORDER BY n) FROM regexp_split_to_table(btrim(allowed), '[[:space:]]+') WITH ORDINALITY AS s(tok, n));
    IF norm_line ~ 'crok_restore' AND norm_line <> norm_allowed THEN
      RAISE WARNING 'pg_hba line for crok_restore is not the app host 192.0.2.32/32 line. Remove it. Only this line is allowed: %', allowed;
      RAISE WARNING 'offending pg_hba line: %', line;
    END IF;
  END LOOP;
END $$;
GRANT CONNECT ON DATABASE crok TO crok_restore;
DO $$
DECLARE
  s text;
  rel record;
BEGIN
  FOR s IN
    SELECT n.nspname
    FROM pg_namespace n
    JOIN pg_roles owner ON owner.oid = n.nspowner
    JOIN pg_database d ON d.datname = current_database()
    JOIN pg_roles dbowner ON dbowner.oid = d.datdba
    WHERE n.nspname <> 'information_schema'
      AND n.nspname !~ '^pg_'
      AND (
        owner.rolname = 'crok'
        OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')
      )
  LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO crok_backup, crok_restore', s);
    EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO crok_backup', s);
    EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO crok_backup', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I GRANT SELECT ON TABLES TO crok_backup', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I GRANT USAGE, SELECT ON SEQUENCES TO crok_backup', s);
    FOR rel IN
      SELECT c.relname, c.relkind
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = s
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
        AND NOT EXISTS (
          SELECT 1
          FROM pg_depend d
          JOIN pg_extension e ON e.oid = d.refobjid
          JOIN pg_roles extowner ON extowner.oid = e.extowner
          WHERE d.classid = 'pg_class'::regclass
            AND d.objid = c.oid
            AND d.refclassid = 'pg_extension'::regclass
            AND d.deptype = 'e'
            AND extowner.rolname <> 'crok'
        )
    LOOP
      IF rel.relkind = 'S' THEN
        EXECUTE format('GRANT USAGE, SELECT, UPDATE ON SEQUENCE %I.%I TO crok_restore', s, rel.relname);
      ELSE
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLE %I.%I TO crok_restore', s, rel.relname);
      END IF;
    END LOOP;
    FOR rel IN
      SELECT c.relname, c.relkind
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = s
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
        AND EXISTS (
          SELECT 1
          FROM pg_depend d
          JOIN pg_extension e ON e.oid = d.refobjid
          JOIN pg_roles extowner ON extowner.oid = e.extowner
          WHERE d.classid = 'pg_class'::regclass
            AND d.objid = c.oid
            AND d.refclassid = 'pg_extension'::regclass
            AND d.deptype = 'e'
            AND extowner.rolname <> 'crok'
        )
    LOOP
      IF rel.relkind = 'S' THEN
        EXECUTE format('REVOKE USAGE, SELECT, UPDATE ON SEQUENCE %I.%I FROM crok_restore', s, rel.relname);
      ELSE
        EXECUTE format('REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLE %I.%I FROM crok_restore', s, rel.relname);
      END IF;
    END LOOP;
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLES TO crok_restore', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO crok_restore', s);
  END LOOP;
END $$;
SQL
```

`crok_restore` writes are not granted on tables, views, or sequences that belong to an extension `crok` does not own (`pg_depend.deptype` `e`). `GRANT ON ALL TABLES` had included `public.pg_stat_statements`. Re-running this block revokes `SELECT`, `INSERT`, `UPDATE`, `DELETE`, and `TRUNCATE` on those objects. An extension `crok` owns, such as `btree_gist`, still receives the grants.

Read the warnings. Compare `pg_hba` fields after splitting on whitespace, so column-aligned spaces are the same line as the one above. A line whose fields are not `hostssl`, `crok`, `crok_restore`, `192.0.2.32/32`, `scram-sha-256` (the `192.0.2.34` line included) has to be deleted, then reload again.

Deploy this package only after that SQL has been applied. `crok update` still runs the efedc9c check, which needs `crok_backup`'s write grants, so those grants are still in place and the update can dump. The efedc9c script has no `-N crok_private`. If `crok_private` already exists, that pre-update dump contains it, and restoring the dump as `crok` with `--clean` fails: `permission denied for schema crok_private` on `DROP FUNCTION`, and on `DROP SCHEMA`. Create the schema only in the next step.

After the new package is installed, revoke the writes and create `crok_private` together. This package's check warns and continues while the writes remain, and warns when `crok_private` is still missing. Neither warning exits 1. Do not leave the writes in place.

`crok_private.crok_role_password_set` returns only true or false. It does not return the password. This package's `pg_dump` also skips the schema (`-N crok_private`). `crok restore` builds a `pg_restore -l` list and passes it with `-L`. The list comments out `crok_private`. On a remote database it also comments out every other entry whose owner is not `crok`. `EXTENSION` and `COMMENT - EXTENSION` lines have no owner in that listing (the last field is the extension name). Those lines stay when `crok` owns the extension, so `btree_gist` is installed again. A single-machine restore (staging on the staging container) loads database `crok_next` and renames it to `crok` only after the restore check passes. Until that check passes the previous database is `crok_prev`. A failure drops `crok_next` and leaves `crok` in place, so a dump that contains `pg_stat_statements` does not leave an empty database. `resource_assignments_no_overlap` needs that extension. The skip list is every extension on the target that `crok` does not own, plus every `EXTENSION` entry in the dump that `crok` cannot create (`pg_available_extension_versions` has no trusted version of that name). `pg_stat_statements` is not trusted, so a single-machine restore of a prod dump comments it out even when staging's database does not have the extension yet. `ACL` lines for objects of a skipped extension are commented out too, including a `GRANT` on `public.pg_stat_statements`. Those objects are the names `pg_depend` reports for the extension, not every table whose name starts with the extension name. When the extension is not installed, the loopback restore creates it in a temporary database, reads `pg_depend`, and drops that database. `btree_gist` stays, because `crok` owns it and can create it. A remote `--clean` fails with `must be owner of extension pg_stat_statements` if that line stays. `COMMENT - EXTENSION` lines are skipped with the extension. A single-machine restore comments out only `crok_private` and those extensions. Do not put shop tables in `crok_private`. `crok doctor` calls the function as `crok_backup` once step 3 has created it.

A remote restore does not drop the database. `pg_hba` on the database container names only database `crok`, and `crok` cannot `CREATE DATABASE`, so the app host cannot restore into a scratch database and rename it. The filtered archive is one transaction. `pg_restore` drops constraints before tables, so a foreign key such as `vault_files_pocket_id_fkey` does not block `DROP TABLE`. If that transaction fails, the database was not changed. Row security is disabled only inside the transaction, for the row copy, and forced again before commit. There is no `SET ROLE` around that copy. A loopback restore notes whether the previous database had `pg_stat_statements` and `crok_private.crok_role_password_set` before it builds `crok_next`. After the three restore sections, and before the rename, it revokes `CREATE` on schema `public` from `crok` and from `PUBLIC`. `crok` remains the database owner, so `pg_database_owner` still lets `crok migrate` create tables. When the previous database had `pg_stat_statements`, the scratch database runs `CREATE EXTENSION IF NOT EXISTS pg_stat_statements` as `postgres`. When the previous database had the function, the scratch database recreates `crok_private` and `crok_role_password_set`. When role `crok_backup` exists, it runs the step 3 revoke in the block below. If `CREATE EXTENSION` fails, the rename does not happen, database `crok` was not changed, and the operator must re-run CREATE EXTENSION and step 3. A remote restore does not recreate those objects: the database is not dropped, so they are still there.

```bash
sudo -u postgres psql -d crok -v ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA IF NOT EXISTS crok_private;
REVOKE ALL ON SCHEMA crok_private FROM PUBLIC;
GRANT USAGE ON SCHEMA crok_private TO crok_backup;
CREATE OR REPLACE FUNCTION crok_private.crok_role_password_set(role_name text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  RETURN EXISTS (SELECT 1 FROM pg_authid WHERE rolname = role_name AND rolpassword IS NOT NULL);
END
$fn$;
REVOKE ALL ON FUNCTION crok_private.crok_role_password_set(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crok_private.crok_role_password_set(text) TO crok_backup;
CREATE OR REPLACE FUNCTION crok_private.crok_restore_arm(new_password text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF session_user <> 'crok_backup' THEN
    RAISE EXCEPTION 'crok_restore_arm may be called only by crok_backup';
  END IF;
  IF new_password IS NULL OR char_length(new_password) < 32 OR new_password ~ '[[:space:]]' THEN
    RAISE EXCEPTION 'crok_restore password must be at least 32 characters and must not contain whitespace';
  END IF;
  PERFORM set_config('log_statement', 'none', true);
  PERFORM set_config('log_min_duration_statement', '-1', true);
  BEGIN
    PERFORM set_config('pg_stat_statements.track', 'none', true);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  EXECUTE format(
    'ALTER ROLE crok_restore LOGIN PASSWORD %L VALID UNTIL %L',
    new_password,
    (clock_timestamp() + interval '15 minutes')::text
  );
END
$fn$;
REVOKE ALL ON FUNCTION crok_private.crok_restore_arm(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crok_private.crok_restore_arm(text) TO crok_backup;
CREATE OR REPLACE FUNCTION crok_private.crok_restore_disarm()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF session_user <> 'crok_backup' THEN
    RAISE EXCEPTION 'crok_restore_disarm may be called only by crok_backup';
  END IF;
  PERFORM set_config('log_statement', 'none', true);
  PERFORM set_config('log_min_duration_statement', '-1', true);
  BEGIN
    PERFORM set_config('pg_stat_statements.track', 'none', true);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  EXECUTE 'ALTER ROLE crok_restore NOLOGIN PASSWORD NULL VALID UNTIL ''infinity''';
END
$fn$;
REVOKE ALL ON FUNCTION crok_private.crok_restore_disarm() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crok_private.crok_restore_disarm() TO crok_backup;
DO $$
DECLARE s text;
BEGIN
  FOR s IN
    SELECT n.nspname
    FROM pg_namespace n
    JOIN pg_roles owner ON owner.oid = n.nspowner
    JOIN pg_database d ON d.datname = current_database()
    JOIN pg_roles dbowner ON dbowner.oid = d.datdba
    WHERE n.nspname <> 'information_schema'
      AND n.nspname !~ '^pg_'
      AND (
        owner.rolname = 'crok'
        OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')
      )
  LOOP
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA %I FROM crok_backup', s);
    EXECUTE format('REVOKE UPDATE ON ALL SEQUENCES IN SCHEMA %I FROM crok_backup', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLES FROM crok_backup', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I REVOKE UPDATE ON SEQUENCES FROM crok_backup', s);
  END LOOP;
END $$;
ALTER DEFAULT PRIVILEGES FOR ROLE crok REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLES FROM crok_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE crok REVOKE UPDATE ON SEQUENCES FROM crok_backup;
SQL
```

Confirm. The membership query must not show `crok`, `crok_backup`, and `crok_restore` paired, and must not show `pg_read_all_data` or `pg_write_all_data` granted to `crok_restore`. `crok_backup` and `crok_restore` are not superusers. `crok` does not bypass row security. `crok` has a password: the app container logs in as `crok` with `DATABASE_URL`, so `password_set` true for `crok` passes. `crok_restore` is `NOLOGIN`, `NOINHERIT`, `BYPASSRLS`, and has no password. The query does not print the password.

```bash
sudo -u postgres psql -d crok -c "SELECT rolname, rolsuper, rolbypassrls, rolcanlogin, rolinherit, (rolpassword IS NOT NULL) AS password_set FROM pg_authid WHERE rolname IN ('crok', 'crok_backup', 'crok_restore');"
sudo -u postgres psql -d crok -c "SELECT r.rolname AS role, m.rolname AS member FROM pg_auth_members am JOIN pg_roles r ON r.oid = am.roleid JOIN pg_roles m ON m.oid = am.member WHERE m.rolname IN ('crok', 'crok_backup', 'crok_restore') OR r.rolname IN ('pg_read_all_data', 'pg_write_all_data');"
```

`password_set` is true for `crok_backup` (the dump URL on the app container) and true for `crok` (the app container logs in as `crok` with `DATABASE_URL`). It is false for `crok_restore` while that role is unarmed. `rolcanlogin` is true for `crok` and false for `crok_restore`. A password on `crok` does not fail `crok doctor` or `backup.sh check`.

On the app container, after the revoke:

```bash
sudo crok doctor
sudo crok backup --label rls-probe
```

`crok doctor` exits 0 when the backup login can read forced tables in every non-system schema, `crok` cannot, `crok_backup` has `USAGE`, `SELECT` on tables and views, and `USAGE` plus `SELECT` on sequences, and `crok_restore` has the write grants and write default privileges and is unarmed. Tables and sequences that belong to an extension `crok` does not own are left out of that grant check. `crok_backup`'s SELECT check on tables and views, and its USAGE and SELECT check on sequences, also skips every extension member (`pg_depend` deptype `e`), including `public.pg_buffercache` and `public.pg_stat_statements`. That skip does not grant SELECT. It exits 1 when `crok_restore` can log in while unarmed, when that role has a password while unarmed and `crok_private` exists to see it, or when it is a member of `pg_read_all_data` or `pg_write_all_data`. That armed failure is skipped only while a live `crok update` holds `/run/crok-update-restore.lock`. A lock whose pid is gone is stale. When `crok` is running and `crok_restore` is already `NOLOGIN` with no password, the next doctor or update removes that lock and `/run/crok-restore.url` without calling `crok_restore_disarm`. A password this check cannot read is not that quiet state. Otherwise the next doctor or update calls `crok_private.crok_restore_disarm` and removes `/run/crok-restore.url`. The lock file is removed only when `crok` is running. While `crok` is down the lock stays, and every later doctor exits 1 until `crok` is running. A lock line of `<pid> restored` means pg_restore finished and the restart did not. Doctor still exits 1, and it says the database is the restored pre-update copy.  A manual arm with no live lock still exits 1. The nightly backup uses the same check. Leftover writes on `crok_backup` are a warning that says to run the revoke. A missing `crok_private` is a warning until step 3. Neither warning exits 1 by itself. The probe dump is a normal backup. A loopback install (`crok setup db` on one machine) does not use `crok_backup` or `crok_restore`. Dump and table-data restore there run as the `postgres` operating-system user. A stale restore lock while `crok` is not running exits 1 after the disarm: the rollback was interrupted. See "Arming a restore". Doctor also reports how many dumps are in the backup directory, their total size, and how full that filesystem is. Disk use at 70% is a warning and does not exit 1 by itself. Disk use at 90% is an alarm: the check exits 1 and does not print `backup check ok`, so `crok update` stops until `sudo crok backup prune` frees space. The nightly timer does not run this check first, so it can still write a dump and then prune.

### Arming a restore

This package does not arm `crok_restore` for its own copy. `crok restore` loads rows as `crok` and does not read `/run/crok-restore.url`. It does not print arm commands. An armed role, or a password on that role, fails `crok restore` and `crok doctor` (`crok_restore` can log in while unarmed, or `crok_restore` has a password while unarmed), except while a live `crok update` holds `/run/crok-update-restore.lock`. the app container does not ssh to the database host. Do not create `/etc/crok/restore.url` or `/run/crok-restore.url`. If a previous package left the role able to log in, disarm it on the database host (as `postgres` on the database container, or from node1) before `crok restore` or `crok doctor`:

```bash
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -X -q -c "ALTER ROLE crok_restore NOLOGIN PASSWORD NULL;"
rm -f /run/crok-restore.url
```

Run the `ALTER ROLE` on the database host. Run the `rm` on the app container. Until the role is `NOLOGIN` with no password, `sudo crok doctor` and the nightly backup exit 1.

`crok update` does not use that manual arm. Rollback calls `crok_private.crok_restore_arm` as `crok_backup` only when the `backup.sh` installed by the downgrade contains `restore_expect_armed` or `load_restore_login` (the 39679b6 restore). It takes `/run/crok-update-restore.lock` and writes its pid for every remote rollback restore, so the backup check does not treat the stopped service as an interrupted rollback. It arms the role only when that script reads the login. A package that loads the restore as `crok` has neither marker, so an arm failure does not block it. The password is 32 bytes of hex, read from a systemd `LoadCredential` or from stdin. `DATABASE_URL` is a second `LoadCredential`, written to a mode 0600 file that is removed when the helper returns. Neither value is a command argument, a `systemd-run --setenv`, or a line in the unit environment (`systemctl show` and the journal must not contain them). Login expires after 15 minutes if the disarm does not run. `EXECUTE` on `crok_restore_arm` and `crok_restore_disarm` is granted only to `crok_backup`. `die` and the EXIT trap disarm the role only when this run armed it or started the arm helper, including when the restore fails. A rollback that only held the lock releases the lock and does not call disarm, so a denied disarm cannot print `CROK RESTORE DISARM FAILED` after a restore that never armed the role. A restore that returns an error still restarts CROK on the previous package. A SIGTERM during the rollback does not: crok stays stopped, the lock stays, and the deploy row is marked failed. The next `crok doctor` exits 1 while crok is down and that lock remains. Restarting from that signal is not safe, because the database may still be the post-migration database. A killed update or backup can leave mode 0600 files under `/run` named `crok-private.<pid>.*`, `crok-pgpass.<pid>.*`, `crok-backup-pgpass.<pid>.*`, `crok-restore-pgpass.<pid>.*`, `crok-restore-secret.<pid>.*`, `crok-restore-sql.<pid>.*`, `crok-restore-toc.<pid>.*`, `crok-restore-list.<pid>.*`, or `crok-restore-schemas.<pid>.*`. The script removes the files it created on EXIT, INT, and TERM. `crok doctor`, the next `crok update`, and the nightly backup remove a leftover file when the pid in its name is not running. A name with no pid is removed only when no open file descriptor points at it.  Closing the lock fd is grouped (`{ exec 8>&-; }`) so dash does not send the rest of the script's stderr to `/dev/null`. `DATABASE RESTORE FAILED` and `CROK RESTORE DISARM FAILED` still reach the operator. If that disarm fails, the flock is released and the lock file is left only when the disarm did not run, with a pid and no holder. The restore puts the pre-update `deploys` table back, which deletes the open row, so the disarm line is written again with `deploy_note` after the restore. That note is what Diagnostics > Deploys shows. It is not only a step on the row the restore removed.

The update that installs this package is not itself protected. Rollback runs the `update.sh` that is already installed, and apt replaces that script only after the failure. Apply `crok_private.crok_restore_arm` and `crok_private.crok_restore_disarm` on the database host before the next `crok update`. Until that SQL is there, rollback cannot arm `crok_restore`, and the database is not restored.

A remote restore drops a relation only when `crok` itself owns it (`pg_class.relowner`), it is in a schema `crok` owns (`public` included when the schema owner is `pg_database_owner` and `crok` owns the database), it is not an extension member, it is not in `crok_private`, and its schema and name are absent from the unfiltered `pg_restore -l` list. The keep list is the relation name on each `pg_class` entry. The schema is the longest crok-owned schema name from `pg_namespace` that is a prefix of the text before the trailing owner, not the first word, so a schema name with a space still matches when only one split is possible. If more than one crok-owned schema is a prefix of that text, the restore stops and changes nothing. The relation name is the rest of that text, so a space, quote, or semicolon is part of the name and is not a separate word. A crok-owned schema name that contains a newline or a tab stops the restore before anything changes. A schema `crok` does not own is not a keep entry.  `pg_restore -l` prints names unquoted. The name is written only as a SQL string literal. Drops use `format('%I')` on the name from `pg_class`, not the TOC text. A dump oid is not the keep key, because `pg_restore --clean` recreates the relation under a new oid. The filtered list still comments out entries whose TOC owner is not `crok`, and that filtered list is not the keep list. A postgres-owned table, view, or sequence in `public` is not dropped, including when the filtered list skips it. A table owned by another role is not dropped. There is no cascade. If anything outside that drop set depends on one of those relations, the restore stops before changing anything and names the dependents. `pg_restore --clean --if-exists` then recreates the objects the dump contains, in the same transaction. The database itself is not dropped.

A lock is stale when the file exists, `flock` can be acquired (nobody holds it), and the pid in the file is dead or not a pid. A live pid that has not taken the flock yet is an update starting, so that file is not removed. When `crok` is running and `crok_restore` is already `NOLOGIN` with no password, the next `crok update` or `sudo crok doctor` removes the lock and `/run/crok-restore.url` without calling `crok_restore_disarm`. A password this check cannot read is not that quiet state. Otherwise the next `crok update` or `sudo crok doctor` calls `crok_private.crok_restore_disarm` and removes `/run/crok-restore.url`. The lock file is removed only when `crok` is running, and only then does the check continue. If PostgreSQL reports permission denied, doctor says permission denied and includes that error. It says the function is missing only when PostgreSQL reports that the function does not exist. That stale file does not make the next update fail to take the lock, and `crok restore` does not wait on it. A manual arm with no lock still fails doctor and the nightly backup. `sudo crok doctor` and the nightly backup accept the armed role only while a live update holds the lock. If the lock was stale and `crok` is not running, doctor still disarms the role, then exits 1. The lock stays. A second doctor, while `crok` is still down, exits 1 again with the same message. When `crok` is running, that doctor removes the lock and the check continues. The message says the rollback was interrupted, that crok is down, the installed package version, the from/to versions and pre-update backup from `/var/lib/crok/releases/last`, and that the database may still be the unrestored post-migration database. The next command is `sudo crok update rollback --yes`. the app container does not ssh to the database host.

### Rolling back to an efedc9c-era package

An efedc9c-era `backup.sh` restores table data as `crok_backup` and its check requires that login's write grants. To restore with that package after the revoke, grant the writes back for that restore only, restore, then revoke again with the block above.

```bash
sudo -u postgres psql -d crok -v ON_ERROR_STOP=1 <<'SQL'
DO $$
DECLARE s text;
BEGIN
  FOR s IN
    SELECT n.nspname
    FROM pg_namespace n
    JOIN pg_roles owner ON owner.oid = n.nspowner
    JOIN pg_database d ON d.datname = current_database()
    JOIN pg_roles dbowner ON dbowner.oid = d.datdba
    WHERE n.nspname <> 'information_schema'
      AND n.nspname !~ '^pg_'
      AND (
        owner.rolname = 'crok'
        OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')
      )
  LOOP
    EXECUTE format('GRANT INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA %I TO crok_backup', s);
    EXECUTE format('GRANT UPDATE ON ALL SEQUENCES IN SCHEMA %I TO crok_backup', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I GRANT INSERT, UPDATE, DELETE, TRUNCATE ON TABLES TO crok_backup', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I GRANT UPDATE ON SEQUENCES TO crok_backup', s);
  END LOOP;
END $$;
ALTER DEFAULT PRIVILEGES FOR ROLE crok GRANT INSERT, UPDATE, DELETE, TRUNCATE ON TABLES TO crok_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE crok GRANT UPDATE ON SEQUENCES TO crok_backup;
SQL
```

After that restore, run the revoke again. Do not leave `crok_backup` able to write. A rollback that lands on this package, not on efedc9c, loads rows as `crok` and does not arm `crok_restore`. The write grants on `crok_restore` stay so the efedc9c-era script can still be armed by hand.

The efedc9c restore still fails on every dump that old script took, including the pre-update dump. `DROP EXTENSION` runs as `crok_backup` and Postgres returns `must be owner of extension pg_stat_statements`. The re-grant does not change extension ownership. `pg_stat_statements` is owned by `postgres`. Restoring that same dump with this package's `crok restore` works, because the list leaves that extension out and a remote restore does not drop the database. After a rollback to the efedc9c package, restore the database with this package's restore path (`sudo crok restore` loads rows as `crok` and does not arm `crok_restore`), or skip the extension entries: comment out the `EXTENSION` and `COMMENT - EXTENSION` lines in a `pg_restore -l` list and pass the list to the old restore with `-L`.

## Database visibility, pools, and jobs

These are the steps after the package that contains them is installed. Database changes still happen only when `crok migrate` runs (package upgrade, `sudo crok migrate`, or `crok.service` start). Nothing here creates a table on a request.

### What to run on the database container (Postgres) and the app container (app)

The tune script is not installed on the database container. It lives in the package on the app host. It writes a `conf.d` drop-in and prints the next command. It does not restart or reload Postgres.

On the app container, after the new package is installed:

```bash
scp /opt/crok/lib/db-tune.sh root@192.0.2.33:/tmp/crok-db-tune.sh
ssh root@192.0.2.33 'sh /tmp/crok-db-tune.sh'
```

Read the last lines.

- If they say `Postgres restart required`, on the database container run `systemctl restart postgresql`. That drops the app's connections. Then on the app container run `sudo systemctl restart crok`. The start runs migrations, which create the `pg_stat_statements` extension once the library is loaded. Then `sudo systemctl restart crok-worker` (or `sudo systemctl enable --now crok-worker` the first time).
- If they say `no restart required` and `A reload is enough`, on the database container run `systemctl reload postgresql`. Do not restart Postgres. On the app container, `sudo systemctl try-restart crok crok-worker` is enough if the new package is already running; a reload of Postgres does not require an app restart.
- If they say `running settings already match`, do nothing to Postgres.

Check the extension from the database container after the app has restarted:

```bash
sudo -u postgres psql -d crok -c "select extname from pg_extension where extname = 'pg_stat_statements';"
```

One row means it is installed. If that is empty and the app log says the extension is not installed yet, the `crok` role could not create it. As the postgres user on the database container:

```bash
sudo -u postgres psql -d crok -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;"
```

The drop-in sets `shared_preload_libraries` so it includes `pg_stat_statements` (other libraries already loaded are kept), `log_min_duration_statement = 500ms`, `track_io_timing = on`, and `idle_in_transaction_session_timeout = 60s`. Only the preload needs a restart. The other three reload. Re-running the script is safe.

### Staging (the staging container)

Postgres is local. After the package upgrade:

```bash
sudo crok db tune
```

Restart or reload only if that command says so (`systemctl restart postgresql` or `systemctl reload postgresql`). Then:

```bash
sudo systemctl restart crok
sudo systemctl enable --now crok-worker
sudo systemctl status crok crok-worker
```

`sudo crok setup db` also writes the drop-in. It does not restart Postgres. A re-run of setup does not bounce the database.

### Pools and timeouts

No new variable is required. Defaults stay main 10, auth 10, seeker 3, statement timeout 30 seconds. Reports and the hours dataset (payroll-shaped work) use a second pool, default 2 connections and 120 seconds. Optional names, in `/etc/crok/env.d/database.env` on the app container:

| Name | Default |
|---|---|
| `CROK_DB_POOL_MAX` | 10 |
| `CROK_DB_AUTH_POOL_MAX` | 10 |
| `CROK_DB_SEEKER_POOL_MAX` | 3 |
| `CROK_DB_LONG_POOL_MAX` | 2 |
| `CROK_DB_STATEMENT_TIMEOUT_MS` | 30000 |
| `CROK_DB_LONG_STATEMENT_TIMEOUT_MS` | 120000 |

Do not add PgBouncer. The database is at about 2 of 100 connections. A pooler is another moving part until more than one app process serves traffic, or the pools together would hold more than about 60 connections. One `crok.service` plus `crok-worker` is not that.

### Background jobs

`crok-worker.service` runs as `crok`, loads the same env files as the app, and uses graphile-worker in Postgres. No Redis. The package enables it and starts it after `crok`. Outgoing mail (the system and careers SMTP settings, including a Brevo preset) is queued. AI work that does not need an answer in the request is the `ollama` job and goes through the same limiter as a live call. Failures retry with backoff. Permanently failed rows stay in `graphile_worker.jobs` with `last_error`. Diagnostics → System shows pending, running, failed, and the recent errors, for a signed-in admin.

A mail job carries the shop id. The worker reads that shop's system mail row only. It does not pick another shop's password. The request that queued the mail already checked who may send.

Reports and payroll still run in the request, on the long pool. They are not queued. When one moves later, enqueue it with the shop id and the same shop checks the page already does.

`crok mail test` and the Diagnostics / setup mail tests send immediately so the SMTP error is on screen. They are not queued.

The nightly demo reset stops `crok-worker` before it drops the schema, then starts it again after `crok`.

### AI concurrency

Server calls to Ollama from this app go through one in-process queue. `CROK_AI_MAX_CONCURRENT` defaults to 1. `CROK_AI_QUEUE_MAX` defaults to 20. A full queue answers `AI is busy, try again shortly`. One person may have two AI jobs waiting. A chat and a picture count together. Demo companies (a live `demo_company` row) share 60 GPU starts on the America/New_York day. Chat, the helper, pictures, receipt OCR, bid scoring, and document indexing all count. A demo company also stops at 20 chats, 5 pictures, 8 receipt reads, 4 bid scores, and 12 index calls. The 20 and 5 match the demo cap change. Demo chats wait behind shop chats, and this process keeps at most two demo chats waiting. A demo picture is drawn only when no shop chat or shop picture is on the GPU, and only one demo picture is admitted at a time. `CROK_AI_TIMEOUT_MS` defaults to 900000 so one chat covers the 180 second GPU lock wait and a cold load of a large model. `CROK_AI_KEEP_ALIVE` defaults to `10m`. A value of `-1` is ignored so a model is not pinned until the machine reboots. Set `OLLAMA_URL` in `integrations.env` (or `LOCAL_AI_URL` if that name is already there) to `https://192.0.2.31:11443` on the app container and the staging container. That address is the GPU gateway on the GPU container. Local AI and the helper both use it. The helper's default model is `qwen3-vl:30b-a3b-instruct` unless `HELPER_LLM_MODEL` or the Models tab picks another enabled chat model. `HELPER_LLM_URL` is optional and names a second box: base URL only (scheme, host, and port). The app posts to `{base}/v1/chat/completions`. A path on `HELPER_LLM_URL` is ignored. Leave `HELPER_LLM_URL`, `HELPER_LLM_TOKEN`, and `HELPER_LLM_CA` unset so that box is not called. `HELPER_LLM_CA`, when set, is a PEM trusted only on that optional request. Unset uses the system trust store. Set but unreadable fails closed. The gateway call uses TLS and `LOCAL_AI_GATEWAY_TOKEN` (this install's bearer) from `/etc/crok/env.d/integrations.env` on the app hosts (the app container and the staging container). On the gateway, `GATEWAY_TOKEN` remains caller `default`, so a file that only sets that variable keeps working. `LOCAL_AI_GATEWAY_TOKENS` is comma-separated `name=token` pairs, one per holder: `prod`, `staging`, and `coder` (the coder runner sends `OLLAMA_GATEWAY_TOKEN`). Each app still sends its own `LOCAL_AI_GATEWAY_TOKEN`. To rotate one holder, add the new token, restart the gateway, switch that holder, then remove the old token and restart the gateway. The journal logs the caller name and does not log the token. Empty tokens and malformed pairs keep the gateway from starting. Trust the gateway CA with `NODE_EXTRA_CA_CERTS=/etc/ssl/certs/crok-gpu-ca.pem`. The gateway must accept those hosts. Owners can turn a model on only when it is on the gateway allowlist (`GET /allowlist` with that bearer token). That list is what the Models tab dropdown shows. llama-swap models are added on the GPU container, not in app env. On the GPU container, copy `infra/gpu-gateway/gateway.py` to `/opt/crok-gpu-gateway/gateway.py`, add these lines to `/etc/crok-gpu-gateway.env`, then `systemctl restart crok-gpu-gateway` and `systemctl is-active crok-gpu-gateway`:

```
GATEWAY_LLAMASWAP_URL=http://127.0.0.1:8080
GATEWAY_LLAMASWAP_MODELS=glm-4.5-air-q4,gpt-oss-120b-mxfp4,qwen3-coder-30b-q4,qwen3-coder-30b-q5,qwen3-coder-480b-udq2
```

`qwen3-coder-480b` shows `loading model` in the chat while the weights load. The full handoff, timeouts, and the journal check are in `infra/gpu-gateway/README.md`. There is no migration.

The app and `crok-worker` share that cap with a Postgres advisory lock. Diagnostics shows this process's in-flight count and queue depth. `crok-gpu-receipt.py`, `crok-gpu-bid.py`, and `crok-gpu-push.sh` run on node1 from systemd timers (`crok-gpu-receipt.timer`, `crok-gpu-bid.timer`, and `crok-gpu.timer`). They do not run on the GPU container. the GPU container is the GPU gateway and the image service. The receipt and bid timers on node1 reach that gateway through the forwarder on node1. They are not this queue.

Pictures are a second service on the GPU container, not a second call through Ollama. `LOCAL_AI_IMAGE_URL` is the image gateway (TLS on port 11445) and `LOCAL_AI_IMAGE_TOKEN` is its bearer token, a different secret from `GATEWAY_TOKEN`. Host steps, the SDXL checksum, and the 70% / 90% disk rule are in `infra/gpu-image/README.md`. The usage log stores the person, the model, the image count, and the seconds. It does not store the prompt or the picture.

Drawing pages and HEIC chat attachments need two packages on the app host (the app container), not on the GPU host. `poppler-utils` provides `pdftoppm` and `pdfinfo`, which render one PDF page to a PNG. `libheif-examples` provides `heif-convert`, which turns a HEIC photo into a JPEG before the vision model sees it. Install both, then leave the paths unset so the app uses the binaries on `PATH`, or set `AI_PDFTOPPM_BIN`, `AI_PDFINFO_BIN`, and `AI_HEIF_CONVERT_BIN` to absolute paths. A missing tool refuses that file and names the package. It does not send the page anywhere else. ClamAV is unchanged: an image is not sent or indexed when the scanner is missing. Each described drawing page is one local vision call. The Documents tab shows the seconds that call took.

The package recommends `poppler-utils` and `libheif-examples`, so a normal apt install of `crok` pulls them in. If recommends were skipped:

```bash
sudo apt-get install -y poppler-utils libheif-examples
```

Optional worker knobs, same `database.env` file: `CROK_WORKER_CONCURRENCY` (default 2), `CROK_WORKER_POOL_MAX` (default 4).

### Public page cache

The signed-out marketing page and the public careers listing pages send `Cache-Control: public, s-maxage=300, stale-while-revalidate=600`. Hashed files under `/assets/` send `public, max-age=31536000, immutable`. A session cookie or any `Set-Cookie` forces `private, no-store`. Authenticated pages are not cached.

Cloudflare may ignore `Vary: Cookie`. In the Cloudflare cache rule for `crok.us.com` and `careers.crok.us.com`, bypass cache when a request has a session cookie (`__Host-grok-auth.session_token`, `__Host-grok-auth.session_data`, `__Host-grok_gate_session`, `crok_seeker`, or `better-auth.session_token`). Do not cache a response that includes `Set-Cookie`. This install stays on the app container and the staging container.

## Environment files

Names only. Do not commit values. Put them in `/etc/crok/env.d` on the app container.

systemd order: `EnvironmentFile=-/etc/crok/crok.env`, then `EnvironmentFile=-/etc/crok/env.d/*.env`. The shell helpers source the same way. A name set in `env.d` replaces the same name in `crok.env`. Inside `env.d`, files load in lexical order and a later file wins. `NODE_ENV=production` is set by the systemd unit, not by these files. `forgejo-webhook.env`, `pve-metrics.env`, and `pipeline-peer.env` are picked up by that same optional glob. The leading `-` means a missing file is not fatal. See `docs/pipeline-metrics.md`.

`/etc/crok` and `/etc/crok/env.d` are mode 750 `root:crok`. Every file below is mode 640 `root:crok`. The CA file is the exception: mode 644.

The installer creates `/etc/crok/crok.env` from the template on first install and does not overwrite that file later. It writes `BETTER_AUTH_SECRET` and `CRON_SECRET` there without printing them, but only when that name is not already a real value in `/etc/crok/env.d/*.env` or in `crok.env`. `CHANGE_ME` and an empty value count as unset. A secret that env.d already defines is left alone, and an existing value in `crok.env` is not replaced. Generate the production secrets yourself and put them in the files below before you install, or let the installer fill `crok.env` and then override from env.d. env.d still wins at runtime when both are set.

| File | Names |
|---|---|
| `/etc/crok/env.d/install.env` | `CROK_INSTALL=1`, `CROK_AUTH_MODE=local`, `HOST=127.0.0.1`, `PORT=3000`, `CROK_DATA_DIR=/var/lib/crok`, `CROK_BACKUP_DIR=/var/lib/crok/backups`, `CROK_BACKUP_KEEP_DAYS=14`, `CROK_BACKUP_KEEP_MIN=10`. the app container and the staging container also set `CROK_BACKUP_KEEP_DEPLOYS=5`. A host file that already says `CROK_BACKUP_KEEP_MIN=7` keeps 7. |
| `/etc/crok/env.d/database.env` | `DATABASE_URL` (quoted), `CROK_DB_CA=/etc/crok/postgres-ca.crt`. the app container only. Do not create this file on the staging container. |
| `/etc/crok/env.d/public.env` | `BETTER_AUTH_URL`, `CROK_PUBLIC_URL` |
| `/etc/crok/env.d/auth.env` | `BETTER_AUTH_SECRET` |
| `/etc/crok/env.d/cron.env` | `CRON_SECRET` |
| `/etc/crok/env.d/recruit.env` | `RECRUIT_FILE_KEY`, `CAREERS_HASH_SALT` |
| `/etc/crok/env.d/mail.env` | Optional. `SYSTEM_MAIL_FROM`, `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER`, `SYSTEM_SMTP_PASS`, `SYSTEM_MAIL_TRANSPORT`, and the `CAREERS_SMTP_*` / `CAREERS_MAIL_*` names below. |
| `/etc/crok/env.d/mail-credential.env` | Optional. `MAIL_CREDENTIAL_KEY` only: the key that seals every mailbox password and token. Not in the 871 vzdump; see Backups of env.d below. |
| `/etc/crok/env.d/integrations.env` | Ingest and agent tokens from the section below, when that name is not already in another env.d file. Leave a name out until that feature is on. Phone ring uses `CROK_VAPID_PUBLIC_KEY`, `CROK_VAPID_PRIVATE_KEY`, and optional `CROK_VAPID_SUBJECT` in this file. |
| `/etc/crok/env.d/ingest.env` | Production keeps `VOLUME_AGENT_TOKEN` here. systemd loads every `env.d/*.env` file. Any of those files works. Put each variable name in only one file. Files load in lexical order and a later file wins. |
| `/etc/crok/env.d/pve-metrics.env` | Optional. `CROK_PVE_HOSTS`, `CROK_PVE_TOKEN_ID`, `CROK_PVE_TOKEN_SECRET`, `CROK_PVE_TLS_FINGERPRINTS`. |
| `/etc/crok/env.d/guest-membership.env` | Optional. `CROK_GUEST_MEMBER_PUBLIC_KEY`, `CROK_GUEST_MEMBER_SIGNING_KEY_FILE`, `CROK_PVE_MEMBER_TOKEN_ID`, `CROK_PVE_MEMBER_TOKEN_SECRET`. Mode 640 `root:crok`. Without the public key, Diagnostics > Cluster and Pipeline list no Proxmox guests except to the software owner. See "CROK guest membership" in `docs/pipeline-metrics.md`. |
| `/etc/crok/env.d/deploy-events.env` | Optional. `CROK_DEPLOY_EVENT_TOKEN`, the bearer for `POST /api/deploy-events` (see `ops/deploy-events/README.md`). Mode 640 `root:crok` on the production app container. The route stays off (404) until it is set. |
| `/etc/crok/env.d/pipeline-peer.env` | Optional. `CROK_PIPELINE_PEER_TOKEN`, `CROK_PIPELINE_PEER_URL`, `CROK_PIPELINE_PEER_TLS_FINGERPRINT`. Mode 640 `root:crok` on production and staging. |
| `/etc/crok/env.d/company-map.env` | Optional. `CROK_MAP_PMTILES_PATH`, `CROK_MAP_PMTILES_ACCEL`, `CROK_MAP_PMTILES_URL`, `CROK_MAP_GLYPHS_DIR`, `CROK_MAP_MAX_ZOOM`, `CROK_GEOCODER_URL`, `CROK_GEOCODER_KIND`, `CROK_GEOCODER_ALLOW_PUBLIC`, and optionally `TRACCAR_URL` and `TRACCAR_TOKEN` for the software-owner-only Live Devices layer. Mode 640 `root:crok`. See `docs/company-map.md`. |
| `/etc/crok/env.d/forgejo-webhook.env` | Optional. `CROK_FORGEJO_WEBHOOK_SECRET`, `CROK_FORGEJO_READ_TOKEN`, the optional `CROK_FORGEJO_RUNNER_TOKEN` (secret, read:organization, runner list only), and when needed `CROK_FORGEJO_TLS_FINGERPRINT` and `CROK_FORGEJO_REPO`. Mode 640 `root:crok` on the app container. Live pipeline webhooks stay refused until the secret is set. Each CI check shows once the read-only token is set. Diagnostics > Deploys > Pipeline reads PR opened, CI, Merge and lead time from Forgejo with the same token (see `docs/pipeline-metrics.md`). See `docs/pipeline-live.md`. |
| `/etc/crok/env.d/runner-status.env` | Optional. `CROK_RUNNER_STATUS_SECRET`, the shared HMAC secret for the signed runner status pushed from the Forgejo container (see `docs/pipeline-live.md`). Mode 640 `root:crok` on the app container. The endpoint stays off (404) until it is set. |

### Backups of env.d

`/etc/crok/env.d` is no longer in the the app container vzdump. A restored 871 comes back with an empty `env.d`, and CROK will not start correctly until it is put back. Restore the whole directory from the separate secret copy on node1, `/root/crok-secrets/` (root only), keeping mode 750 `root:crok` on the directory and 640 `root:crok` on each file. Then `sudo crok doctor` must list every required name as set before `systemctl start crok`. This page never gives a value. `MAIL_CREDENTIAL_KEY` (`/etc/crok/env.d/mail-credential.env`) is in that copy and nowhere else: without that exact key, every sealed mailbox password and token in the database is unreadable, and each person has to connect their mailbox again.

When `env.d` changes on 871 (a new file, or a rotated value), update `/root/crok-secrets/` on node1 in the same sitting.

Other secret files under `/etc/crok` (`crok.env`, `backup.url`, `migrate.url`, and the `guest-member/` directory) belong with that copy too. The vzdump exclude list is set on the Proxmox side, not in this repo. Until it also leaves those out, treat every 871 vzdump as holding secrets.

The complete name list for every file, including optional features, is [Full list by file](#full-list-by-file). `crok doctor` prints the same names as set or missing and never prints a value.

### Generate fresh

Nothing is imported from the old host. Sessions, password hashes, authenticator seeds, and file keys from that database do not apply. Each machine gets its own values. Staging and production do not share them.

| Name | How |
|---|---|
| `BETTER_AUTH_SECRET` | `openssl rand -hex 32` into `auth.env`. If `auth.env` already has it when the package is installed, the installer does not write another one into `crok.env`. Restart after a rotation. Everyone signs in again. |
| `CRON_SECRET` | `openssl rand -hex 32` into `cron.env`. |
| `DATABASE_URL` password | `openssl rand -hex 32` on the database container, then set the role password there. Write the URL on the app container. |
| `RECRUIT_FILE_KEY` | `openssl rand -hex 32` into `recruit.env` before the first resume is stored. If unset, `BETTER_AUTH_SECRET` is used when it is at least 24 characters. A separate key means rotating the session secret does not re-key files. |
| `CAREERS_HASH_SALT` | `openssl rand -hex 32` into `recruit.env`. If unset, the fallback is `RECRUIT_FILE_KEY`, then `BETTER_AUTH_SECRET`. Changing it later changes hashes. |
| `TURN_SECRET` | `sudo crok module enable chat` writes one, or `openssl rand -hex 32`. Only if chat relay is on. |
| `GUAC_JSON_SECRET` | `openssl rand -hex 32`. Only if Windows desktops are on. |
| `OFFICE_TICKET_SECRET` | `openssl rand -hex 32`. Only if office documents are on. |
| `SYSTEM_SMTP_PASS` | New mailbox password. |
| `CAREERS_SMTP_PASS` | New mailbox password. |
| `GROK_AUTH_CLIENT_ID`, `GROK_AUTH_CLIENT_SECRET` | New application credentials. Only if `CROK_AUTH_MODE=broker` or `CROK_AUTH_BROKER` is on. |
| Ingest and agent tokens | `openssl rand -hex 32` for each feature you turn on. The names, the env.d file, and the matching sender variable are in the next section. |

### Ingest and agent tokens

Generate each value with `openssl rand -hex 32`. Put the app's copy in the env.d file named here (mode 640 `root:crok`). Copy that same value to the sender. Do not reuse one token for two features. Leave a token out until that feature is on. When the feature is on, the token is required: the app answers 401 to the sender, or the app cannot call out.

The app reads `INGEST_TOKEN` first and `UPS_INGEST_TOKEN` only when `INGEST_TOKEN` is unset. Set one of them on the app. Senders read `UPS_INGEST_TOKEN` first and `INGEST_TOKEN` second. Use the same string on both sides.

| App variable | Feature | env.d file | Required when | Sender variable |
|---|---|---|---|---|
| `INGEST_TOKEN` | Sentinel, rack ping, GPU heartbeat, GPU receipt and bid queue, Modalix receipt queue, UPS probe, device health | `integrations.env` | Any of those senders post to this install | `UPS_INGEST_TOKEN` (or `INGEST_TOKEN`) in `/etc/crok-ingest.env` on the Modalix and on node1. The rack ping script reads the same names from the environment, then `/opt/open-estimate/.env`, then `/etc/crok-ingest.env`. |
| `UPS_INGEST_TOKEN` | Same check as `INGEST_TOKEN`, used only when `INGEST_TOKEN` is unset | `integrations.env` | Same as `INGEST_TOKEN`, if you did not set that name | Same sender variable as `INGEST_TOKEN`. Prefer setting `INGEST_TOKEN` on the app and `UPS_INGEST_TOKEN` on the senders. |
| `STORAGE_AGENT_TOKEN` | Pool and dataset usage (`/api/storage-usage`) | `integrations.env` | The storage report timer is on | `STORAGE_AGENT_TOKEN` in `/etc/crok-storage-report.env` |
| `VOLUME_AGENT_TOKEN` | Volume jobs (`/api/volume-agent`) | any `env.d/*.env` file (production uses `ingest.env`) | The volume agent timer is on | `VOLUME_AGENT_TOKEN` in `/etc/crok-volume-agent.env`. Not the same value as `STORAGE_AGENT_TOKEN`. Put this name in only one env.d file. systemd loads every `env.d/*.env` file and a later file wins. |
| `FILES_HOST_TOKEN` | Job files and sealed drops. The app calls the files host with this bearer | `integrations.env` | The files host is used | The same value as that install's token file. Production reads `SHOP_TOKEN` (default `/shop-files/token`). Staging uses a different file, named from `SHOP_CALLERS`. The token is not passed on a command line. |
| `BOOKS_TOKEN` | Account books (`account.crok.us.com`) | `integrations.env` | Account books is on | `BOOKS_TOKEN` in `/etc/crok-books.env` on the books host |
| `CRM_TOKEN` | CRM client list | `integrations.env` | CRM is on | `CRM_TOKEN` in `/etc/crok-crm.env` on the CRM host |
| `CLAMAV_TOKEN` | Upload scan against the authenticated clamav-rest gateway | `host-carryover.env` | `CLAMAV_URL` is set. The LAN gateway returns 401 without this bearer | The same value on the scanner gateway. The LAN scanner is `https://192.0.2.81:9443/scan`. Plain `http` is refused whenever this is set. the office container sets the same name in `/etc/crok-office.env`. |
| `CLAMAV_CA_FILE` | PEM trust for the scanner TLS certificate | `host-carryover.env` | The scanner certificate is signed by a private CA | `/etc/crok/clamav-ca.crt` on the app container and the staging container, readable by user `crok`. It is used only for scanner requests. If the path is set and cannot be read, the scan fails closed. the office container sets this to `/etc/crok-office/clamav-ca.crt`, readable by the office signer. |
| `ANYTHINGLLM_API_KEY` | Local AI sign-in | `integrations.env` | Local AI is on | The API key shown by that AnythingLLM host. Copy it. Do not invent a second one. |

Cloudflare Access service tokens are not made with `openssl`. Create them in Cloudflare and put both halves in env.d. A pair is used only when both halves are set. `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` go in `integrations.env` and are required when account books, CRM, the files host, or local AI sits behind Access. The GPU bid and receipt timers on node1 read the same two names from `/etc/crok-ingest.env` when `CROK_EXTRA_DESK_URL` is behind Access (Service Auth). Set both halves or neither. Until both are set, that desk answers 403 and the timer logs it once and keeps polling production. The scanner does not receive that pair. A LAN scanner such as `https://192.0.2.81:9443/scan` gets `CLAMAV_TOKEN` and `CLAMAV_CA_FILE`.

The client posts the file to `/v2/scan`. A `CLAMAV_URL` that ends in `/scan` is called as `/v2/scan` (`ajilaag/clamav-rest` 0.6.5 logs `/scan` as deprecated). Clean is HTTP 200 and a JSON array whose every `Status` is `OK`. Infected is `Status` `FOUND` (the scanner sends that with HTTP 406). An empty array, a status other than `OK` or `FOUND`, or a clean array on any status other than 200 is an error, and the file is not treated as clean. Plain `http` is allowed only for loopback, and not at all when `CLAMAV_TOKEN` is set.

the virus scan container (`crok-clamav`, the LAN scanner at `https://192.0.2.81:9443/scan`) has an `/etc/nftables.conf` that starts with `flush ruleset`. Restarting the `nftables` service runs that file and wipes the rules Docker installed for the scanner. Do not `systemctl restart nftables` on the virus scan container while Docker is running. Load the CROK table from its own file (for example `/etc/nftables.d/crok.nft`, applied by a oneshot unit the way the GPU container applies `crok-lockdown.nft`) or from an include that does not flush the whole ruleset. Plain `http` to any other host fails `crok doctor` and is an error, not an unset scanner. The scan client waits at least 5 minutes, about 5 seconds per megabyte, and at most 40 minutes. A resume that is pending, errored, or infected cannot be opened or downloaded. The hiring screen shows the reason. Only a clean scan opens the file.

`GPU_GATEWAY_TOKEN` is the bearer the workers send. The app does not read it. It must match `GATEWAY_TOKEN` or one name in `LOCAL_AI_GATEWAY_TOKENS`.

`CRON_SECRET`, `TURN_SECRET`, `OFFICE_TICKET_SECRET`, `GUAC_JSON_SECRET`, and the mail passwords are in the tables above. They are not ingest tokens.

One-request uploads use the 8 MB cap.

### Volume agent mounts

`crok-volume-agent.service` is a oneshot and must stay in the host mount namespace. Leave `PrivateTmp`, `ProtectHome`, `ProtectSystem`, `PrivateDevices`, and `PrivateMounts` unset. Any of those gives the process its own mount namespace. `zfs create` then mounts the dataset only inside the unit. When the unit exits, the dataset still exists, `zfs get mounted` is `no`, and `/knox/crok/<name>` is an empty directory on the parent.

Leave `ProtectClock`, `DeviceAllow`, and `DevicePolicy` unset. `ProtectClock` was not what hid the mounts. On systemd 252 (node2) it adds a clock device rule only when `DevicePolicy` or `DeviceAllow` is already set, and `zfs list` still works with `ProtectClock=yes` alone. Do not set `DeviceAllow` or `DevicePolicy`: once any device rule exists, only that list is allowed, and `/dev/zfs` is not on it. The private mount namespace came from `PrivateTmp` and `ProtectHome`. The unit keeps `NoNewPrivileges`, `RestrictNamespaces`, `RestrictSUIDSGID`, `LockPersonality`, `RestrictRealtime`, `SystemCallArchitectures=native`, and `ProtectHostname`. Those do not open a mount namespace or a device allow-list. `ProtectHostname` is a UTS namespace only. The replication key stays in `/etc/crok-volume-agent`. Remote `zfs recv` uses `ssh -F /etc/ssh/ssh_config`, so it does not read `/root/.ssh/config`.

After `zfs create` and after a clone, the agent requires `zfs get -H -o value mounted <dataset>` to be `yes` and `findmnt -n -o SOURCE,FSTYPE -M <mountpoint>` to print exactly `<dataset> zfs`. If either check fails, the job is failed and the volume is not marked ready. The CROKPIT job row shows that error.

On each poll the agent checks every `knox/crok/*-files` dataset CROK already has as ready or adopted. It does not scan datasets that are not in CROK. A retired record is not on that list. One with `canmount=on` that is not mounted is listed under Company Modules → Volumes → Tools, “Not mounted on the host”. Only the owner can use **Mount on the host**. The agent runs `zfs mount <dataset>` on its next pass and checks the mount again before it reports success. That attempt is written down even when the same mounted or failed sentence is already in the log, so the request clears. The same failure is not tried again until the owner clicks **Mount on the host** again. A dataset mounted by hand is reported mounted on the next poll, and the flag clears. A repeat of the same state does not add another changelog line.

On node2, install this script and this unit together, then `systemctl daemon-reload` and let the timer run. The flag and the button need this app. The mount itself needs this unit and script. Either side may be installed first. Do not put `PrivateTmp`, `ProtectHome`, or `ProtectClock` back on the unit.

### Module file volumes

An upload in Job, Estimate, Expense, Local AI, Recruit, Software, or Sandbox is refused until that module has an adopted or ready volume. Knox drops, Vault, and Sandbox all use the Sandbox module and `knox/crok/storage-files`. The refusal names the feature the person is in, the module, and the dataset, and it points the owner to Company Modules → Volumes. The bytes are not written to the app host disk and they are not kept in Postgres. A retired volume is not a target for a new upload and does not appear in Assign volume. Deploy this app only after the datasets are mounted and `SHOP_VOLUME_MOUNTS` is set on the files host. Job files already live on `knox/crok/jobs-files`. Estimate, Expense, Local AI, Recruit, and Sandbox do not.

`crok doctor` prints a WARN listing every one of those modules that has no adopted or ready volume. The exit code stays the same. `crok doctor --strict-volumes` exits 1 when any of them is missing. `crok update` prints the same warning after a healthy install and still exits 0. Company Modules → Volumes shows the owner that list. A ready volume that is not assigned, such as `storage-files` with no module, is still missing.

Operator checklist, in this order:

1. On the storage host, create these datasets if they are not already there. `knox/crok/jobs-files` already exists.
   - `knox/crok/jobs-files`
   - `knox/crok/estimate-files`
   - `knox/crok/expense-files`
   - `knox/crok/ai-files`
   - `knox/crok/recruit-files`
   - `knox/crok/storage-files`
   - `knox/crok/software-files`
2. Mount every dataset except `knox/crok/jobs-files`. That one stays the files-host root (`SHOP_FILES`, default `/shop-files`). Point `SHOP_DATASET` at `knox/crok/jobs-files` only if the root dataset is not already that name.
3. On the files host, set `SHOP_VOLUME_MOUNTS` to the other six, comma-separated, `dataset=path`. Example: `knox/crok/estimate-files=/srv/crok/estimate-files,knox/crok/expense-files=/srv/crok/expense-files,knox/crok/ai-files=/srv/crok/ai-files,knox/crok/recruit-files=/srv/crok/recruit-files,knox/crok/storage-files=/srv/crok/storage-files,knox/crok/software-files=/srv/crok/software-files`. Restart the files host. An unknown dataset is refused. Do not put `knox/crok/jobs-files` in this list.
4. In CROKPIT → Company Modules → Volumes, adopt each dataset and assign it to its module (Job, Estimate, Expense, Local AI, Recruit, Sandbox, Software). The status has to be adopted or ready. A planned volume does not accept a file. A retired record is hidden from the assign list.
5. Deploy this app. Until step 4, Expense, Local AI, Recruit, and Sandbox refuse a new file and name the dataset an owner must assign.
6. After the deploy, a new upload writes straight to the module volume. Receipt bytes are not stored in Postgres, and files are not written on the app host. The old Volumes tools that moved those leftovers (Job files in Postgres, and Dry run / Move files) are gone.

Chat does not take a volume. Do not create `knox/crok/chat-files`.

### Retiring a volume record

Company Modules → Volumes can retire a volume record. Only the owner can retire or restore it, the same check as approving a volume job. Retire is refused while the volume is mapped to a module, while file rows point at it, or while a volume job is still open. File rows include every `volume_id` added by migration 0144. The message says what is using it. Retire sets `status` to `retired` and writes who, when, and the reason in the changelog. It does not run `zfs destroy` and does not delete bytes. If the dataset is still on the host, infra removes it. Retired records are hidden from Assign volume, from new uploads, and from the not-mounted list. They stay under Retired, and the owner can restore the previous status. No migration: `storage_volume.status` is plain text and already allows `retired`.

### Staging and production file datasets

Staging and production share the files container. They do not share datasets. Production stays on `knox/crok/<module>-files`. Staging uses `knox/crok-staging/<module>-files`. Nothing is moved. With `SHOP_CALLERS` unset, the files host keeps today's behavior: one token file and the datasets already in `SHOP_DATASET` and `SHOP_VOLUME_MOUNTS`.

Deploy the files host first, then the app. Production keeps working through that window because the new host still serves the existing token and mounts until the callers file is installed.

Each caller has its own token file. The callers file lists the token file path and the prefix. It does not contain the token. A systemd unit can hand the files to the process with `LoadCredential=`. Do not put a token on a command line.

`/etc/crok-files/callers` (mode 640):

```
prod /shop-files/token knox/crok/
staging /etc/crok-files/staging.token knox/crok-staging/
```

Set `SHOP_CALLERS=/etc/crok-files/callers` for the files host and restart it. If that path is missing or the file is empty, every request is refused. Production's prefix does not include `knox/crok-staging/`. Staging's token cannot read or write `knox/crok/`, including the legacy drops path on `/shop-files`. A symlink inside a mount that points outside the mount is refused. `..` in a dataset or shop id is refused.

On the staging app, in `integrations.env`:

- `CROK_ENVIRONMENT=staging`
- `CROK_DATASET_PREFIX=knox/crok-staging`
- `FILES_HOST_TOKEN` is the staging token file, not the production one
- `FILES_HOST_URL` stays `https://192.0.2.28:8089`

Leave both names unset on production. That is production and `knox/crok`. If the name and the prefix disagree, `crok doctor` exits 1 and does not print the prefix. Company Modules → Volumes shows the same mismatch, hides those datasets from Assign volume, and refuses a new record and a new upload.

Staging bootstrap, on the storage host, with the install owner's OK. Do not change `knox/crok/*`.

1. `zfs create -o mountpoint=none knox/crok-staging` if that parent is not already there.
2. Create one dataset per file module, mounted beside production, not on top of it:
   - `knox/crok-staging/jobs-files` at `/srv/crok-staging/jobs-files`
   - `knox/crok-staging/estimate-files` at `/srv/crok-staging/estimate-files`
   - `knox/crok-staging/expense-files` at `/srv/crok-staging/expense-files`
   - `knox/crok-staging/ai-files` at `/srv/crok-staging/ai-files`
   - `knox/crok-staging/recruit-files` at `/srv/crok-staging/recruit-files`
   - `knox/crok-staging/storage-files` at `/srv/crok-staging/storage-files`
   - `knox/crok-staging/software-files` at `/srv/crok-staging/software-files`
3. On the files container, append those seven `dataset=path` pairs to `SHOP_VOLUME_MOUNTS`. Leave `SHOP_DATASET` and the production pairs as they are. Do not put a staging dataset in `SHOP_DATASET`.
4. Install the staging token file (mode 640) and the callers file. Restart the files host.
5. Deploy the staging app with the env above. In Company Modules → Volumes, adopt each `knox/crok-staging/<module>-files` dataset and assign it to its module. A `knox/crok/` dataset is rejected. The screen says Staging and names the prefix. A record that is still on `knox/crok/` is listed by the prefix doctor and is not offered for assign.

### Required

| Name | How it is set |
|---|---|
| `CROK_INSTALL` | `install.env` sets `1`. Marks a self-hosted install. |
| `CROK_AUTH_MODE` | `install.env` sets `local` (password plus required authenticator). Set `broker` only if the Grok sign-in button must stay on. |
| `HOST` | `install.env` sets `127.0.0.1`. |
| `PORT` | `install.env` sets `3000`. |
| `BETTER_AUTH_URL` | Public `https` origin in `public.env`. |
| `CROK_PUBLIC_URL` | Same origin. Used first for sign-in, mail, and reset links. Set both. |
| `BETTER_AUTH_SECRET` | `openssl rand -hex 32` in `auth.env`. |
| `DATABASE_URL` | Quoted URL in `database.env` on the app container. On the staging container, `crok setup db` writes a loopback URL into `crok.env`. |
| `CRON_SECRET` | `openssl rand -hex 32` in `cron.env`. Loopback timers send it. |
| `CROK_DATA_DIR` | `install.env` sets `/var/lib/crok`. |
| `CROK_BACKUP_DIR` | `install.env` sets `/var/lib/crok/backups`. |
| `CROK_BACKUP_KEEP_DAYS` | `install.env` sets `14`. Empty or `0` disables the age limit. Unset means 14. |
| `CROK_BACKUP_KEEP_MIN` | `install.env` sets `10`. Unset means 10. It must be a whole number of at least 1. A file that still says `7` keeps 7 until it is changed. Age does not delete those newest dumps. the app container and the staging container keep 7. |
| `CROK_BACKUP_KEEP_DEPLOYS` | Unset, empty, or 0 leaves pre-update group retention off. the app container and the staging container set `5`. Nightly dumps are not part of this count. They stay on `CROK_BACKUP_KEEP_DAYS`. Helper `pre-<git sha>` dumps are not removed by this count. |
| `CROK_BACKUP_KEEP_PRE_DAYS` | Unset means 7. Empty or 0 disables the pre-deploy age limit. A helper `pre-<git sha>` dump younger than this stays. |
| `CROK_BACKUP_KEEP_PRE_MIN` | Unset means 10. It must be at least 1. Helper `pre-<git sha>` dumps older than `CROK_BACKUP_KEEP_PRE_DAYS` are removed only past this many newest dumps. The newest of those dumps stays. |

Production public origin is `https://crok.us.com`. Staging public origin is `https://staging.crok.us.com`.

The office signer on the office container (`scripts/office-session.js`) echoes `Access-Control-Allow-Origin` only for those two values, compared as exact Origin strings. It does not read `CROK_PUBLIC_URL`, `BETTER_AUTH_URL`, or `CROK_TRUSTED_ORIGINS`. It does not allow `https://estimate.crok.us.com` or loopback dev origins.

More exact origins can be added with `CROK_OFFICE_ALLOWED_ORIGINS` in `/etc/crok-office.env` on the office container: a comma- or space-separated list of bare origins (`scheme://host[:port]`, no path or trailing slash). The two public origins above always stay allowed. `*`, `null`, and entries that are not a bare http(s) origin are ignored, and the response never sends `Access-Control-Allow-Origin: *`. For the LAN and overlay VPN entries of CROK prod:

```
CROK_OFFICE_ALLOWED_ORIGINS=https://192.0.2.32,https://node1.overlay.example:8443
```

Restart the signer after changing it (`systemctl restart crok-office-session` on the office container). Without these, the office apps opened from `https://192.0.2.32` or `https://node1.overlay.example:8443` cannot load their session, because the browser blocks the signer's answer.

### Office signer (the office container)

Spreadsheet, Document, Slides, and PDF open through the office signer on the office container. The public host is `https://office.crok.us.com` unless `VITE_ONLYOFFICE_URL` is set. The signer process is `crok-office-session`. Its files live on the encrypted dataset `tank/crok-cubby` on node2, mounted into the office container.

Unlock and mount `tank/crok-cubby` on node2 before the office container starts. After a reboot the dataset stays locked. The signer then refuses to start, nginx answers `/crok/session` with 502, and the office apps stop opening. That 502 is the signer being down. It is not a browser allowlist miss.

Recover on node2:

```
zfs load-key tank/crok-cubby
zfs mount tank/crok-cubby
pct start <container-id>
```

If the office container is already running and `crok-office-session` still did not start, reboot the container from node2 (`pct reboot <container-id>`) after the dataset is mounted. On the office container, `systemctl status crok-office-session` should show the signer running.

`crok doctor` GETs `/healthcheck` (must be 200) and `/crok/session` (401, 403, or 405 means the signer answered; 502, 503, 504, or a connection failure means it did not). The check reads `VITE_ONLYOFFICE_URL` from the config registry and sends no username, password, or bearer. When that name is unset it uses `https://office.crok.us.com`. A failure names the office container and `tank/crok-cubby` and `crok doctor` exits 1. Diagnostics → System lists the same result as Office signer. The time on that page is the device clock.

On the office container the signer scans My Files uploads (once, when the last chunk lands) and office saves through the same authenticated gateway. The three names `CLAMAV_URL`, `CLAMAV_TOKEN`, and `CLAMAV_CA_FILE` go in `/etc/crok-office.env`. The CA file is `/etc/crok-office/clamav-ca.crt`. `node office-session.js --doctor` on 821 exits 1 until the gateway answers with the bearer, and the signer writes that line at startup. Values are not printed. the virus scan container must admit `192.0.2.151` before that deploy. The steps are in `docs/virus-scan.md`.

`crok update` runs that check once after the app itself is healthy. A failure prints a WARNING that names the office container and `tank/crok-cubby`, with the same `zfs load-key`, `zfs mount`, and `pct start <container-id>` steps, and records the line on the deploy. It does not fail the update and it does not roll the release back. the office container is a separate machine.

### Windows sign-in

Apps → Windows draws the desktop inside CROK. Automatic sign-in builds the RDP connection from `GUAC_RDP_USERNAME`, `GUAC_RDP_PASSWORD`, and optional `GUAC_RDP_DOMAIN`. Guacamole database connection 1's stored username and password are not used for that sign-in. Without the signing secret, the tab stays in CROK and does not open a separate login. If the desktop drops, CROK reconnects on its own. The CROK server must be able to reach `GUAC_URL` (`/api/tokens` and `/tunnel`). The browser does not load Guacamole's web app.

When `GUAC_URL` and `GUAC_JSON_SECRET` are set and either required name is missing, the Windows tab stays in CROK and says sign-in is not configured. It does not open Guacamole's username, password, and domain dialog. An Owner or Admin sees the variable names. The value is never shown.

`crok doctor` exits 1 in that case. Diagnostics → System lists Windows sign-in, and that line is red while the names are missing. `crok update` prints a warning after the app itself is healthy. The warning does not fail the update and it does not roll the release back.

### Optional

| Name | When |
|---|---|
| `CROK_DB_CA` | CA path when `sslrootcert` is not already in the URL. Set it in `database.env` anyway. |
| `CROK_AUTH_BROKER` | `1` shows the Grok button while password sign-in stays. Leave unset for production. |
| `CROK_TRUSTED_ORIGINS` | Extra sign-in origins, comma-separated absolute URLs. Does not change the office signer's browser allowlist. |
| `CROK_ATTACH_DIR` | Override attachment copies. Default `$CROK_DATA_DIR/files`. Keep it under `/var/lib/crok`. |
| `CROK_COMPANY_EXPORT_DIR` | Company export archives. Default `$CROK_DATA_DIR/company-exports`, already under `/var/lib/crok`, which the service can write. Leave unset unless the archives should sit on another disk. That disk needs free space for the archive plus a second copy while a restore checks it. A path outside `/var/lib/crok` also has to be added to the service `ReadWritePaths`. |
| `CROK_OWNER_EMAILS` | Owner emails before setup records one. |
| `CROK_PASSWORD_RESET` | `1` after system mail works. |
| `SYSTEM_MAIL_FROM`, `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER`, `SYSTEM_SMTP_PASS`, `SYSTEM_MAIL_TRANSPORT` | System mail, in `mail.env`. `console` is ignored when `CROK_INSTALL` is set or `NODE_ENV` is `production`. After they are set, `sudo crok mail test --to you@example.com` sends one message. It prints that the message was sent, or the SMTP error. It does not print the password or the username. |
| `CAREERS_MAIL_FROM`, `CAREERS_MAIL_TRANSPORT`, `CAREERS_SMTP_HOST`, `CAREERS_SMTP_PORT`, `CAREERS_SMTP_USER`, `CAREERS_SMTP_PASS` | Careers and candidate mail. Same console rule. `sudo crok mail test --careers --to you@example.com` sends one message with these settings. |
| `CAREERS_PUBLIC_URL` | Public careers origin. Default `https://careers.crok.us.com`. |
| `CAREERS_HOST` | Host names that are the careers site, comma-separated. |
| `RECRUIT_MAIL_FROM` | Candidate-mail from address. Falls back to `CAREERS_MAIL_FROM`. |
| `MAIL_LAB_INSECURE` | `true` allows a private or self-signed mail host. Leave unset for a public mail server. |
| `MAIL_PUBLIC_URL` | Public base for mail links. Falls back to the public origin. |
| `MAIL_HOSTED_BASE_DOMAIN` | Base domain for hosted mailboxes. Default `crok.us.com`. |
| `CLAMD_SOCKET` | Set by `crok module enable recruit`. |
| `TURN_URLS`, `STUN_URLS` | Chat relay and STUN. `TURN_URLS` is set when the chat module is enabled. |
| `GUAC_URL`, `GUAC_TOKEN_TTL_SECONDS`, `GUAC_CONNECTION_ID`, `GUAC_RDP_HOST`, `GUAC_RDP_PORT`, `GUAC_RDP_USERNAME`, `GUAC_RDP_PASSWORD`, `GUAC_RDP_DOMAIN`, `GUAC_MANUAL_CLIENT_ID` | Windows desktop gateway. Leave unset until that host exists. |
| `OLLAMA_URL` | GPU gateway base URL for server calls and the helper. On the app hosts this is `https://192.0.2.31:11443`. `LOCAL_AI_URL` is the fallback name. |
| `AI_OCR_BIN` | Absolute path to `ocrmypdf` for Local AI indexing of scanned PDFs. Leave unset until OCRmyPDF is installed. Indexing then stores the file as needing OCR. Receipts, job files, and the workers do not use it. |
| `AI_PDFTOPPM_BIN` | Absolute path to `pdftoppm` from poppler-utils. Drawing pages of a PDF are rendered with it. Leave unset to use `pdftoppm` on `PATH`. If it is missing, those pages are marked failed and the Documents tab says poppler is not installed. |
| `AI_PDFINFO_BIN` | Absolute path to `pdfinfo` from the same package. Leave unset to use `pdfinfo` on `PATH`. |
| `AI_HEIF_CONVERT_BIN` | Absolute path to `heif-convert` from libheif-examples. HEIC chat attachments are converted to JPEG with it. Leave unset to use `heif-convert` on `PATH`. If it is missing, a HEIC attachment is refused. |
| `FILES_HOST_URL` | Files host. Default `https://files.crok.us.com`. |
| `CROK_TRASH_DAYS` | How long deleted job files stay restorable. |
| `CROK_REQUEST_TIMEOUT_MS` | Optional. Unset means an ordinary request is refused after 30 seconds. Workbook import, company export, file scans, and open streams have their own longer clocks. |
| `CROK_SHUTDOWN_DEADLINE_MS` | Optional. Unset means SIGTERM waits about 10 seconds for in-flight work, then the process exits. The systemd stop timeout stays at 60 seconds. |
| `CROK_IMPORT_WORKER` | Optional. Unset means a workbook commit runs in the web process. Set to 1 to queue it when the worker heartbeat is fresh. See `docs/crok-worker.md`. |
| `CROK_DEPENDENCY_POLL` | Optional. Unset means dependency checks run in the background. Set to 0 to leave those checks off. |
| `CROK_ALERTS_POLL` | Optional. Unset means saved alert rules (Diagnostics > Alerts) are checked every five minutes; nothing is checked while every rule is off. Set to 0 to stop the timer. |
| `CROK_RESPONSE_MAX_BYTES` | Optional. Unset means a JSON response larger than 8 MB is refused. Streamed and binary responses are not held to that cap. |
| `CROK_LAN_URL` | Optional LAN base for an expense ingest link. When it is unset, receipt ingest does not post anywhere. There is no built-in host. The old default `http://192.0.2.122` is gone (that machine is stopped). For one release, `BOSS_LAN_URL` is still read when `CROK_LAN_URL` is unset. |
| `CROK_SECRET_KEY` | Optional. SMTP passwords and Local AI message bodies are sealed with this when it is at least 24 characters. Otherwise sealing falls back to `BETTER_AUTH_SECRET`. Opening tries `CROK_SECRET_KEY` first, then `BETTER_AUTH_SECRET` when that value is at least 24 characters and not the same string, so setting `CROK_SECRET_KEY` later still opens seals made before it existed. The next save of system mail re-seals a password. Opening a Local AI chat re-seals that chat's messages. A send does not rewrite the stored password. There is no separate reseal command. |
| `CROK_SECRET` | Optional. Estimating workbook file names are sealed with this when `BETTER_AUTH_SECRET` is unset. It must be at least 24 characters. Leave unset when `BETTER_AUTH_SECRET` is already set. |
| `CROK_SOFFICE` | Optional absolute path to `soffice`. Leave unset to use `/usr/bin/soffice`, `/usr/lib/libreoffice/program/soffice`, or `/opt/libreoffice/program/soffice`. An `.xlsb` whose formulas did not come through cannot be converted when none of those exist. |
| `CROK_ESTIMATING_PARSE_TIMEOUT_MS` | Optional. Milliseconds for one estimating workbook parse. Unset, or a value outside 1000–600000, keeps 120000. The parse runs off the main thread and stops when the limit is hit. |
| `CROK_ESTIMATING_PARSE_HEAP_MB` | Optional. Old-generation heap cap, in MB, for one estimating parse. Unset, or a value outside 512–6144, keeps 4096. |
| `CROK_ESTIMATING_PARSE_TIMING` | Optional. Set to `1` to also log one summary line of stage milliseconds after a successful parse. Progress counts are logged either way. A line never includes a file name, a sheet name, or a cell value. |
| `CROK_ACME_EMAIL` | Contact for `crok setup proxy --tls acme`. Unused while Cloudflare terminates TLS. |
| `CROK_PG_VERSION` | Default `17`. Used by `crok setup db` (staging), not by the app process. The database container is 17.11. |
| `CROK_PG_SOURCE` | `distro` to skip the PGDG apt repo on a local install. |
| `CROK_RELEASE_BASE` | Base URL for `crok update` without `--deb`. Not used by the SSH gate. |
| `CROK_PUBKEY` | Minisign public key for a URL update. Leave unset for the SSH gate. |
| `CROK_DEB_SHA256` | Optional checksum for one `--deb` run. Leave unset. |
| `CROK_UPDATE_HEALTH_TIMEOUT` | Seconds to wait for `/login`. Default 90. |
| `CROK_SKIP_UPGRADE_BACKUP` | `1` skips the backup inside the package postinst. `crok update` sets this for the apt step because it already backed up. Do not set it in the file. |
| `MODALIX_RECEIPTS` | Optional. Receipts are read on the 4090 either way. The Modalix does not serve them. |

An estimating upload stores the file in chunks, then reads it after the request has already returned. The screen polls a status check that does not open the workbook. One request stays well under a minute, which is inside the Cloudflare tunnel limit. Chunks are removed when the read finishes, fails, or runs out of time. On startup, a session left in `parsing` is removed because that worker is gone. Once an hour, sessions older than an hour with no read in progress are removed too. Chunks belong to the session and are removed with it.

An Owner or Admin can clear one unfinished upload from the Estimating workbook screen. On the server, the same cleanup is:

```
sudo crok admin clear-estimating-upload --yes
```

That removes the only unfinished session and its chunks. It prints counts, not the file name. When more than one session is stored, pass `--id` with one id from the list it prints. Without `--yes` it only prints the counts.

While a workbook is being read, and again if that read stops for time, memory, or an error, the service logs one counts-only line per stage. The line has the stage name, sheets finished, sheet total, cells so far, elapsed milliseconds, and the worker heap used in MB. It does not include a file name, a sheet name, or a cell value. Read them with:

```
journalctl -u crok.service -o cat --no-pager | grep 'estimating parse'
```

### Configuration check

`crok doctor` loads `/etc/crok/crok.env` and `/etc/crok/env.d/*.env` the same way the service does, then prints each name as set or missing. It never prints a value. Empty and `CHANGE_ME` count as missing. The command exits 1 when a required name is missing, and when `CLAMAV_URL` is plain `http` to a host that is not loopback. That URL is not treated as no scanner. Optional features stay listed and do not fail the command. `crok doctor --all` also lists sender, dev, and package-script names. `sudo crok doctor` also runs the backup row-security check. On a remote database that check exits 1 when a dump would fail or omit forced rows, when `crok_restore` can log in while unarmed, when `crok_restore` has a password while unarmed, when `crok_restore` is a member of `pg_read_all_data` or `pg_write_all_data`, when `crok_restore` is missing, or when either login is missing rights on a schema `crok` owns (`public` and `graphile_worker` included). An armed role is allowed only while a live `crok update` holds `/run/crok-update-restore.lock`. A stale lock is disarmed by that check. While `crok` is down the lock stays and every later doctor exits 1. The lock is removed only once `crok` is running. The nightly backup uses the same check. That check also exits 1, before any migration, when one crok-owned schema name starts with another crok-owned schema name plus a space. `odd` and `oddsch` do not overlap. The database is not changed. Leftover write grants on `crok_backup` print a warning that says to run the revoke and do not by themselves exit 1. A missing `crok_private` before step 3 prints a warning and does not by itself exit 1. The host in `/etc/crok/backup.url` must be the exact host string from `DATABASE_URL`. Run it as root. A non-root run cannot read `/etc/crok/backup.url` and fails the command when `DATABASE_URL` is not loopback. `crok doctor` also checks the office signer on the office container and exits 1 when it is down. `crok update` only warns. See Office signer (the office container) above. `crok doctor` also exits 1 when `GUAC_URL` and `GUAC_JSON_SECRET` are set and `GUAC_RDP_USERNAME` or `GUAC_RDP_PASSWORD` is missing. `crok update` only warns. See Windows sign-in above.

The names to set are the `CROK_*` names. For one release the app still reads an old name when the new one is unset, and logs that once: `BOSS_LAN_URL` to `CROK_LAN_URL`, `BOSS_OFFICE_HOST` to `CROK_OFFICE_HOST`, `BOSS_OFFICE_PORT` to `CROK_OFFICE_PORT`, `BOSS_OFFICE_STORE` to `CROK_OFFICE_STORE`, and `BOSS_OFFICE_DS_LOCAL` to `CROK_OFFICE_DS_LOCAL`. Those old names are not settings. If one is set, `crok doctor` and the Diagnostics card flag it as `legacy name, rename to CROK_*`.

Diagnostics → System shows the same report on a Configuration card for the install owner or an Owner/Admin of that shop. Each missing name says which feature is degraded. Values are not shown.

On startup, a self-hosted install (`CROK_INSTALL=1`) or a production process logs one warning line with the missing required names and keeps running. Optional features do not crash the process and are not on that line.

`CROK_SECRET_KEY` sealing falls back to `BETTER_AUTH_SECRET` as described in the optional table. Local AI chats re-seal on read. System mail re-seals on the next save.

### Full list by file

Names only. Required means a self-hosted install is degraded without it. Optional means that feature is off or uses a built-in default.

#### /etc/crok/env.d/install.env

| Name | Required | Missing means |
|---|---|---|
| `CROK_INSTALL` | required | The server does not treat this as a self-hosted install, so install-only rules (including production mail) stay off. |
| `CROK_AUTH_MODE` | required | Sign-in mode is unset. An install sets local (password plus authenticator). |
| `HOST` | required | The service has no listen address. The package default is 127.0.0.1, behind the TLS proxy. |
| `PORT` | required | The service has no listen port. Loopback timers and the package default use 3000. |
| `CROK_DATA_DIR` | required | Attachment copies and the Diagnostics disk check fall back to a default path instead of the install data directory. |
| `CROK_BACKUP_DIR` | required | Nightly dumps have no destination, and Diagnostics cannot show backups. |
| `CROK_BACKUP_KEEP_DAYS` | optional | Unset means nightly backups are kept for 14 days. Empty or 0 disables the age limit. |
| `CROK_BACKUP_KEEP_MIN` | optional | Unset means nightly backups keep the newest 10 dumps. |
| `CROK_BACKUP_KEEP_DEPLOYS` | optional | Unset, empty, or 0 leaves pre-update group retention off, so those pre-update dumps follow the newest count and the age limit. |
| `CROK_BACKUP_KEEP_PRE_DAYS` | optional | Unset means a pre-deploy dump younger than 7 days is kept. Empty or 0 disables that age limit. |
| `CROK_BACKUP_KEEP_PRE_MIN` | optional | Unset means pre-deploy dumps keep the newest 10. It must be at least 1. |
| `CROK_AUTH_BROKER` | optional | The Grok sign-in button stays off. Password sign-in is unchanged. |
| `CROK_TRUSTED_ORIGINS` | optional | Extra sign-in origins are not accepted. The public URL still works. |
| `CROK_ATTACH_DIR` | optional | Attachment copies use CROK_DATA_DIR/files (or the dev data folder). |
| `CROK_OWNER_EMAILS` | optional | No owner emails are known until setup records one. |
| `CROK_PASSWORD_RESET` | optional | Password reset by email stays off. |
| `CROK_TRASH_DAYS` | optional | Deleted job files use the built-in restorable period. |
| `CROK_REQUEST_TIMEOUT_MS` | optional | Unset means an ordinary request is refused after 30 seconds. Workbook import, company export, file scans, and open streams have their own longer clocks. |
| `CROK_SHUTDOWN_DEADLINE_MS` | optional | Unset means SIGTERM waits about 10 seconds for in-flight work, then the process exits. The systemd stop timeout stays at 60 seconds. |
| `CROK_RESPONSE_MAX_BYTES` | optional | Unset means a JSON response larger than 8 MB is refused. Streamed and binary responses are not held to that cap. |
| `CROK_DEPLOY_ENV` | optional | Deploys names this server from its hostname. Set `production` on the app container and `staging` on the staging container. |
| `CROK_ALLOW_TEST_SHOPS` | optional | Test shops stay off. Set to 1 only on a host that is not production when `CROK_ENVIRONMENT` and `CROK_DEPLOY_ENV` are unset. Production still refuses. |
| `CROK_DEMO_MODE` | optional | This is not a demo install. Live side effects stay available. |
| `VITE_CROK_DEMO_MODE` | optional | The client does not show demo-only disabled states. |
| `DEMO_ALLOWED_HOSTS` | optional | A demo install may call only loopback. |

#### /etc/crok/env.d/database.env

| Name | Required | Missing means |
|---|---|---|
| `DATABASE_URL` | required | The app uses the embedded database. Shop data is not the install database. |
| `CROK_DB_CA` | optional | The database TLS check uses only the CA already named in DATABASE_URL. |
| `CROK_DB_POOL_MAX` | optional | The main database pool stays at 10 connections. |
| `CROK_DB_AUTH_POOL_MAX` | optional | The sign-in database pool stays at 10 connections. |
| `CROK_DB_SEEKER_POOL_MAX` | optional | The careers sign-in pool stays at 3 connections. |
| `CROK_DB_LONG_POOL_MAX` | optional | Reports and payroll stay on a pool of 2 connections. |
| `CROK_DB_STATEMENT_TIMEOUT_MS` | optional | Ordinary queries keep the 30 second statement timeout. |
| `CROK_DB_LONG_STATEMENT_TIMEOUT_MS` | optional | Reports and payroll keep the 120 second statement timeout. |
| `CROK_WORKER_CONCURRENCY` | optional | Background jobs stay at 2 at a time. |
| `CROK_WORKER_POOL_MAX` | optional | The background-job database pool stays at 4 connections. |
| `CROK_PROD_DB_HOSTS` | optional | Demo-mode refuses the built-in production database hosts. |

#### /etc/crok/env.d/public.env

| Name | Required | Missing means |
|---|---|---|
| `BETTER_AUTH_URL` | required | Sign-in has no public origin. |
| `CROK_PUBLIC_URL` | required | Mail, sign-in, and password-reset links have no public origin. |
| `DEMO_TURNSTILE_SITE_KEY` | optional | The industry demo form does not show a Turnstile check. |
| `DEMO_TURNSTILE_SECRET_KEY` | optional | The industry demo form does not check Turnstile answers. |

#### /etc/crok/env.d/auth.env

| Name | Required | Missing means |
|---|---|---|
| `BETTER_AUTH_SECRET` | required | Sessions cannot be signed. Sealed SMTP passwords and Local AI messages also lose their fallback key. |
| `CROK_SECRET_KEY` | optional | SMTP passwords and Local AI messages are sealed with BETTER_AUTH_SECRET instead. Setting this later still opens older seals. The next mail save re-seals passwords. Opening a chat re-seals that chat's messages. |
| `CROK_SECRET` | optional | Estimating workbook file names are sealed with BETTER_AUTH_SECRET. File storage stays off when that secret is missing or shorter than 24 characters. |
| `GROK_AUTH_CLIENT_ID` | optional | Broker sign-in has no client id. Leave unset when CROK_AUTH_MODE is local. |
| `GROK_AUTH_CLIENT_SECRET` | optional | Broker sign-in has no client secret. Leave unset when CROK_AUTH_MODE is local. |
| `PREVIEW_CLIENT_SECRET` | optional | Shared live-preview OAuth client secret, read only from the environment. Leave unset unless live previews sign in through the broker preview client; unset keeps broker preview sign-in off. Rotate it on the auth broker if it was ever committed. |
| `CROK_ADMIN_EMAIL` | optional | Comma-separated software-owner emails for the hidden sample-sites page, its share links, and the developer-test shortcut. Empty or unset means nobody. No owner email is built in; set `CROK_OWNER_EMAILS` or create the owner with `crok admin create-owner`. |
| `GROK_AUTH_ISSUER` | optional | Broker sign-in uses the built-in issuer. Leave unset on a local install. |

#### /etc/crok/env.d/cron.env

| Name | Required | Missing means |
|---|---|---|
| `CRON_SECRET` | required | Scheduled jobs (price cutover, telemetry prune, resume scan, seeker sweep) refuse to run. |

#### /etc/crok/env.d/mail-credential.env

One name, alone in its own file, mode 640 `root:crok`. It is not in the 871 vzdump. Restore it from the separate secret copy (see Backups of env.d).

| Name | Required | Missing means |
|---|---|---|
| `MAIL_CREDENTIAL_KEY` | optional | Mailbox secrets cannot be sealed. Company inbox stays off. |

#### /etc/crok/env.d/mail.env

| Name | Required | Missing means |
|---|---|---|
| `SYSTEM_MAIL_FROM` | optional | System mail has no From address until Settings or this name is set. |
| `SYSTEM_SMTP_HOST` | optional | System mail has no SMTP server until Settings or this name is set. |
| `SYSTEM_SMTP_PORT` | optional | System mail uses the preset port (587). |
| `SYSTEM_SMTP_USER` | optional | System mail sends without an SMTP username, unless Settings saved one. |
| `SYSTEM_SMTP_PASS` | optional | System mail has no SMTP password in the environment. A password saved in Settings still works. |
| `SYSTEM_MAIL_TRANSPORT` | optional | System mail does not fall back to log-only. On an install, log-only is ignored anyway. |
| `CAREERS_MAIL_FROM` | optional | Candidate mail has no From address. RECRUIT_MAIL_FROM is not set either, so careers mail stays off. |
| `CAREERS_MAIL_TRANSPORT` | optional | Careers and candidate mail stay off until SMTP is configured. |
| `CAREERS_SMTP_HOST` | optional | Careers mail uses the Brevo preset host when the other careers SMTP names are set. |
| `CAREERS_SMTP_PORT` | optional | Careers mail uses the preset port. |
| `CAREERS_SMTP_USER` | optional | Careers mail cannot sign in to SMTP. |
| `CAREERS_SMTP_PASS` | optional | Careers mail cannot sign in to SMTP. |
| `RECRUIT_MAIL_FROM` | optional | Candidate mail uses CAREERS_MAIL_FROM. |
| `MAIL_LAB_INSECURE` | optional | A private or self-signed mail host is refused. Leave unset for a public mail server. |
| `MAIL_LAB_DEV_NAME` | optional | Lab mail has no stand-in display name. Leave unset outside a lab. |
| `MAIL_PUBLIC_URL` | optional | Mail links use the public origin. |
| `MAIL_HOSTED_BASE_DOMAIN` | optional | Hosted mailboxes use crok.us.com. |
| `MAIL_ENABLED` | optional | Company inbox and mail settings stay switched off. |
| `MAIL_JMAP_URL` | optional | CROK-hosted mailbox choice stays hidden. |
| `MAIL_ACCESS_CLIENT_ID` | optional | Hosted mail cannot pass the Cloudflare Access check. |
| `MAIL_ACCESS_CLIENT_SECRET` | optional | Hosted mail cannot pass the Cloudflare Access check. |
| `MAIL_ADMIN_USER` | optional | New hosted mailboxes cannot be provisioned. |
| `MAIL_ADMIN_SECRET` | optional | New hosted mailboxes cannot be provisioned. |
| `MAIL_CF_API_TOKEN` | optional | Inbound mail routing rules are not created. Mail to a new address bounces until a rule exists. |
| `MAIL_CF_ZONE_ID` | optional | Inbound mail routing rules are not created. Mail to a new address bounces until a rule exists. |
| `DEMO_MAIL_TRANSPORT` | optional | A demo install logs the sign-in link instead of emailing it. |
| `DEMO_MAIL_FROM` | optional | Demo mail uses the built-in From address. |
| `DEMO_SMTP_HOST` | optional | Demo SMTP uses the Brevo preset host. |
| `DEMO_SMTP_PORT` | optional | Demo SMTP uses the preset port. |
| `DEMO_SMTP_USER` | optional | Demo email cannot sign in to SMTP. |
| `DEMO_SMTP_PASS` | optional | Demo email cannot sign in to SMTP. |

#### /etc/crok/env.d/recruit.env

| Name | Required | Missing means |
|---|---|---|
| `RECRUIT_FILE_KEY` | optional | Stored resumes are sealed with BETTER_AUTH_SECRET. Rotating the session secret re-keys files unless this is set before the first resume. |
| `CAREERS_HASH_SALT` | optional | Resume hashes fall back to RECRUIT_FILE_KEY, then BETTER_AUTH_SECRET. Changing it later changes hashes. |
| `CAREERS_PUBLIC_URL` | optional | The public careers site uses https://careers.crok.us.com. |
| `CAREERS_HOST` | optional | Only the built-in careers host names are treated as the careers site. |
| `CAREERS_SEEKERS_ENABLED` | optional | Job seekers can create accounts. Set this to false to turn seeker sign-in off. |
| `SEEKER_AUTH_SECRET` | optional | Job-seeker sign-in stays off. |
| `CAREERS_TURNSTILE_SITE_KEY` | optional | The careers forms do not show a Turnstile check. |
| `CAREERS_TURNSTILE_SECRET_KEY` | optional | The careers forms do not show a Turnstile check. |
| `CAREERS_JOBS_PUBLIC` | optional | The public job list stays on. Set this to false to hide it. |
| `JOB_FEED_CRON` | optional | The worker fetches public job boards at 08:15 UTC. Set off to leave that schedule to the systemd timer only. A value that is not five cron fields is ignored. |
| `JOB_FEED_MAX_AGE_DAYS` | optional | Public listings stay up for 45 days after the posted date. |
| `JOB_FEED_MIN_INTERVAL_HOURS` | optional | A second fetch inside 20 hours is skipped unless Fetch now is used. |
| `JOB_FEED_RATE_MS` | optional | Each job-board host is called at most about once a second. |
| `JOB_FEED_TIMEOUT_MS` | optional | Each board request, including the body, waits up to 90 seconds. Large boards need the longer wait. |
| `JOB_FEED_MAX_BYTES` | optional | A board response larger than 32 MB is skipped as too_large. Full HTML job boards are several megabytes. |
| `JOB_FEED_JSONLD_PAGES` | optional | A careers-page crawl reads at most 50 job pages per board. Kentucky and Tennessee URLs are read first. |
| `JOB_FEED_CONTACT_URL` | optional | Outbound requests identify CROK with https://careers.crok.us.com/jobs. |
| `USAJOBS_API_KEY` | optional | The USAJOBS board stays off. Request a free key from developer.usajobs.gov and put it only in recruit.env. |
| `USAJOBS_USER_AGENT` | optional | USAJOBS stays off until this is an email address. USAJOBS requires the User-Agent header to be an email. It is not printed. |
| `CAREERS_PRIVACY_EMAIL` | optional | The careers privacy notice has no contact address. |
| `RECRUIT_TIME_ZONE` | optional | Candidate mail uses the built-in time zone. |
| `CLAMD_SOCKET` | optional | No unix socket on this machine. Leave unset when the authenticated gateway is used. A socket is never a network address. Uploads are rejected until a scan is clean. |
| `CLAMD_HOST` | optional | This name is not a scanner. Unset it. A network clamd port has no authentication, and uploads stay closed while it is set. |
| `CLAMD_PORT` | optional | This name is not a scanner. Unset it. A network clamd port has no authentication, and uploads stay closed while it is set. |
| `CLAMAV_URL` | optional | Uploads are not sent to the authenticated scanner. They are rejected until it answers. Plain http to a host that is not loopback fails crok doctor. That URL is not treated as no scanner. |
| `CLAMAV_TOKEN` | optional | The gateway is called without a bearer. It returns 401 and the upload is rejected. Plain http is refused when this is set. |
| `CLAMAV_CA_FILE` | optional | The scanner uses the process trust store. A private CA on the LAN gateway is not trusted, and the scan fails closed. The shop file is /etc/crok/clamav-ca.crt. |
| `CLAMAV_FILE_TIMEOUT_MS` | optional | A file scan waits at least 5 minutes, about 5 seconds per megabyte, and at most 40 minutes. Unset, or a value outside 1000–2400000, keeps that size-based wait. |

#### /etc/crok/env.d/ingress.env

| Name | Required | Missing means |
|---|---|---|
| `CROK_REMOTE_GATE` | optional | Remote desk requests are logged and allowed (report). Set enforce to refuse them, or off to skip the gate. |
| `CROK_INGRESS_SECRET` | optional | No request is classified as the office LAN listener. crok setup proxy --lan writes this into ingress.env. |
| `CROK_OFFICE_CIDRS` | optional | A tunnel request stays remote. Set a comma-separated IPv4 CIDR list to treat those client addresses as office. |
| `CROK_LAN_ONLY` | optional | Unset means the saved LAN-only switch applies. Set to `off` from the server console and restart to force LAN-only off (recovery; see docs/lan-only.md). |
| `CROK_ACCESS_TEAM_DOMAIN` | optional | Remote Access JWTs cannot be checked. Report mode allows them and records would-refuse. Enforce mode refuses remote desk requests. |
| `CROK_ACCESS_AUD` | optional | Remote Access JWTs cannot be checked. Report mode allows them and records would-refuse. Enforce mode refuses remote desk requests. |
| `CROK_REMOTE_GATE_KEEP_DAYS` | optional | Unset means remote_gate_audit rows older than 90 days are removed by the hourly telemetry prune. Empty or 0 leaves those rows in place. |

#### /etc/crok/env.d/integrations.env

| Name | Required | Missing means |
|---|---|---|
| `FILES_HOST_URL` | optional | Job files and sealed drops use https://files.crok.us.com. |
| `FILES_HOST_TOKEN` | optional | Job files and sealed drops cannot call the files host. Staging uses a different token file than production. |
| `CROK_ENVIRONMENT` | optional | This install is production. Set staging only on the staging app so its volumes stay under knox/crok-staging. |
| `CROK_DATASET_PREFIX` | optional | File datasets use knox/crok on production and knox/crok-staging on staging. A prefix that does not match CROK_ENVIRONMENT fails crok doctor. |
| `CROK_DWG2DXF` | optional | DWG preview looks for dwg2dxf on PATH. Set this only when that program lives somewhere else. LibreDWG stays a separate process. |
| `BOOKS_TOKEN` | optional | Account books stay disconnected. |
| `CRM_TOKEN` | optional | The CRM client list stays disconnected. |
| `CF_ACCESS_CLIENT_ID` | optional | Calls to books, CRM, files, or local AI skip Cloudflare Access. GPU bid and receipt timers on node1 also skip it for a desk behind Access. Set both halves in integrations.env and in /etc/crok-ingest.env. Hosts that are not behind Access are unchanged. |
| `CF_ACCESS_CLIENT_SECRET` | optional | Calls to books, CRM, files, or local AI skip Cloudflare Access. GPU bid and receipt timers on node1 also skip it for a desk behind Access. Set both halves in integrations.env and in /etc/crok-ingest.env. Hosts that are not behind Access are unchanged. |
| `INGEST_TOKEN` | optional | Device posts (sentinel, rack, GPU, UPS) are rejected until INGEST_TOKEN or UPS_INGEST_TOKEN is set. |
| `UPS_INGEST_TOKEN` | optional | Used only when INGEST_TOKEN is unset. Device posts are rejected when both are missing. |
| `STORAGE_AGENT_TOKEN` | optional | Pool and dataset usage reports are rejected. |
| `VOLUME_AGENT_TOKEN` | optional | Volume-agent jobs are rejected. Any env.d file works; production uses ingest.env. Put the name in only one file (a later file wins). |
| `MODALIX_RECEIPTS` | optional | Receipts are read on the 4090 either way. The Modalix does not serve them. |
| `CROK_LAN_URL` | optional | Receipt ingest does not hand expenses to a LAN service. There is no built-in host. |
| `CROK_HOSTED_TENANT` | optional | This install is not a hosted tenant. Volume jobs stay on the company pool. |
| `TURN_SECRET` | optional | Calls have no relay credential. Direct connections may still work. |
| `TURN_URLS` | optional | Calls have no TURN relay. Direct connections may still work. |
| `STUN_URLS` | optional | Calls use the built-in public STUN servers. |
| `VITE_STUN_URLS` | optional | The browser uses /api/ice, then the built-in public STUN servers. |
| `LIVEKIT_URL` | optional | Group video stays off. |
| `LIVEKIT_API_KEY` | optional | Group video stays off. |
| `LIVEKIT_API_SECRET` | optional | Group video stays off. |
| `CROK_VAPID_PUBLIC_KEY` | optional | Phone ring for calls stays off. Calls still ring while CROK is open. |
| `CROK_VAPID_PRIVATE_KEY` | optional | Phone ring for calls stays off. Calls still ring while CROK is open. |
| `CROK_VAPID_SUBJECT` | optional | Phone ring uses mailto:crok@localhost as the push contact. |
| `GUAC_URL` | optional | Windows desktops stay hidden. |
| `GUAC_JSON_SECRET` | optional | Windows stays in CROK and says sign-in is not configured, instead of signing in automatically. |
| `GUAC_TOKEN_TTL_SECONDS` | optional | Windows sign-in tokens last 60 seconds. |
| `GUAC_CONNECTION_ID` | optional | Windows uses the built-in connection id. |
| `GUAC_RDP_HOST` | optional | Windows remote desktop uses the connection's saved host. |
| `GUAC_RDP_PORT` | optional | Windows remote desktop uses port 3389. |
| `GUAC_RDP_USERNAME` | optional | Automatic Windows sign-in has no username. SSO uses this name, not Guacamole's stored connection. |
| `GUAC_RDP_PASSWORD` | optional | Automatic Windows sign-in has no password. SSO uses this name, not Guacamole's stored connection. |
| `GUAC_RDP_DOMAIN` | optional | Automatic Windows sign-in sends no domain. |
| `GUAC_MANUAL_CLIENT_ID` | optional | The manual Guacamole client id uses the built-in value. |
| `OFFICE_TICKET_SECRET` | optional | Office documents cannot mint an open ticket. |
| `VITE_ONLYOFFICE_URL` | optional | Office documents have no document server URL baked into the client. |
| `CROK_OFFICE_HOST` | optional | The office session helper has no document server host. |
| `CROK_OFFICE_PORT` | optional | The office session helper has no document server port. |
| `CROK_OFFICE_STORE` | optional | The office session helper has no document store path. |
| `CROK_OFFICE_SAMPLES` | optional | Blank office templates stay in /opt/crok-office-samples. |
| `CROK_OFFICE_DS_LOCAL` | optional | The office session helper does not treat the document server as local. |
| `CROK_CUBBY_MARKER` | optional | The office session helper uses its built-in cubby marker. |
| `CROK_GITHUB_TOKEN` | optional | Diagnostics > Deploys hides commits waiting on main. A read-only token (contents: read on the GitHub mirror passive-aggressive-solutions/crok) shows them. Commit links use Forgejo either way. The page still works without it. |
| `CROK_COMMIT_BASE` | optional | Commit links on Diagnostics > Deploys use https://192.0.2.27/crok/CROK/commit/. Set https://git.example.com/crok/CROK/commit/ or the GitHub mirror commit URL to use that host instead. |
| `CROK_PVE_HOSTS` | optional | Pipeline host charts say Proxmox metrics are not configured. |
| `CROK_PVE_TOKEN_ID` | optional | Pipeline cannot sign in to Proxmox, so host charts stay empty. |
| `CROK_PVE_TOKEN_SECRET` | optional | Pipeline cannot sign in to Proxmox, so host charts stay empty. |
| `CROK_PVE_TLS_FINGERPRINTS` | optional | Pipeline refuses Proxmox hosts that do not have a pinned certificate. |
| `CROK_GUEST_MEMBER_PUBLIC_KEY` | optional | CROK membership is not configured: Cluster and Pipeline list no Proxmox guests for anyone but the software owner. |
| `CROK_GUEST_MEMBER_SIGNING_KEY_FILE` | optional | The software owner cannot sign guests as CROK members. Verification still works. |
| `CROK_PVE_MEMBER_TOKEN_ID` | optional | Sign and revoke cannot write guest notes in Proxmox. |
| `CROK_PVE_MEMBER_TOKEN_SECRET` | optional | Same as the notes token id. Never log this value. |
| `CROK_PIPELINE_PEER_TOKEN` | optional | Pipeline staging stages stay unlinked until this bearer is set on both servers. |
| `CROK_DEPLOY_EVENT_TOKEN` | optional | POST /api/deploy-events stays off (404), so the deb build and staging check events cannot be recorded. Those two bars then draw as a mark or a derived gap. Never log this value. |
| `CROK_PIPELINE_PEER_URL` | optional | Pipeline cannot read the staging server, so staging stages stay unlinked. |
| `CROK_PIPELINE_PEER_TLS_FINGERPRINT` | optional | Pipeline uses the system trust store for the staging link. Set this when staging uses a self-signed certificate. |
| `CROK_MAP_PMTILES_PATH` | optional | Company map shows the bundled world outline only. Set an absolute path to a Protomaps .pmtiles file on the app host for streets. |
| `CROK_MAP_PMTILES_ACCEL` | optional | CROK reads basemap bytes itself. Set an nginx internal location so nginx sends them after CROK checks sign-in. |
| `CROK_MAP_PMTILES_URL` | optional | No LAN tile host is used. Set a LAN-only .pmtiles address that CROK fetches on the server side. |
| `CROK_MAP_GLYPHS_DIR` | optional | Company map tiles show no street or place names. Set a folder of self-hosted font glyphs to turn them on. |
| `CROK_MAP_MAX_ZOOM` | optional | Unset means the company map stops at zoom 15 with a .pmtiles basemap. |
| `CROK_GEOCODER_URL` | optional | Company map does not look up addresses. People place pins by hand. Set a self-hosted Nominatim or Photon address. |
| `CROK_GEOCODER_KIND` | optional | Unset means the company map tries the Nominatim path, then the Photon path. |
| `CROK_GEOCODER_ALLOW_PUBLIC` | optional | Unset means a public geocoder address is refused, so company addresses never leave the install. |
| `TRACCAR_URL` | optional | The software owner sees no Live Devices layer data on the company map. Set the tracking server base URL on the LAN, read on the server only. |
| `TRACCAR_TOKEN` | optional | The software owner sees no Live Devices layer data on the company map. Set a tracking server API bearer token. Server-only secret; never log this value. |
| `CROK_FORGEJO_WEBHOOK_SECRET` | optional | Live pipeline does not accept Forgejo webhooks, so push, pull request, and check events stay unreported. |
| `CROK_FORGEJO_READ_TOKEN` | optional | Pipeline PR opened, CI, Merge and lead time say Forgejo timings are not configured. Live pipeline shows the Forgejo Actions run result only. Each of the eight checks stays on the run result until a read-only token is set. |
| `CROK_FORGEJO_RUNNER_TOKEN` | optional | Runners tab reads the runner list with CROK_FORGEJO_READ_TOKEN from the repository path, which Forgejo refuses unless that token's user owns the repository, so the tiles show Unknown. Set a read:organization token (secret, never logged) to read the organization's runner list instead. |
| `CROK_FORGEJO_TLS_FINGERPRINT` | optional | Live pipeline reads Forgejo with the system trust store. Set this SHA-256 pin when the Forgejo certificate is self-signed. |
| `CROK_PIPELINE_RUNNER_MAP` | optional | Runners panel names the six Forgejo runners and where they live (crok-ci-fj the deploy container node2 through crok-ci-6-fj CI container 6 node1). Set name=where pairs separated by semicolons to change it. Not a secret. |
| `CROK_RUNNER_POLL_SECONDS` | optional | Unset means a visible Live or Runners page asks for a runner refresh every 15 seconds. Whole seconds, at least 15 and at most 3600. A hidden tab asks for nothing. Not a secret. |
| `CROK_RUNNER_STATUS_SECRET` | optional | The runner status endpoint stays off (404), so Runners tiles stay Unknown until a runner read from Forgejo succeeds. |
| `CROK_FORGEJO_REPO` | optional | Live pipeline reads checks from crok/CROK. Set owner/name to read another repository on the same Forgejo host. |
| `HELPER_LLM_URL` | optional | Unset means the helper does not call an optional second box. Set the base URL only; the completions path is added by the app. |
| `HELPER_LLM_MODEL` | optional | Unset means the helper prefers qwen3-vl:30b-a3b-instruct on the GPU gateway. An owner or admin can pick another enabled chat model. |
| `HELPER_LLM_TOKEN` | optional | Unset means the optional second box is called without a bearer. The GPU gateway uses LOCAL_AI_GATEWAY_TOKEN. |
| `HELPER_LLM_CA` | optional | Unset means the optional second box uses the system trust store. The GPU gateway trusts NODE_EXTRA_CA_CERTS. |
| `OLLAMA_URL` | optional | Server AI and the helper have no GPU gateway address. LOCAL_AI_URL is the other name. |
| `LOCAL_AI_URL` | optional | Server AI calls have no fallback Ollama address when OLLAMA_URL is unset. |
| `ANYTHINGLLM_URL` | optional | Local AI stays off. |
| `ANYTHINGLLM_API_KEY` | optional | Local AI stays off. |
| `ANYTHINGLLM_PUBLIC_URL` | optional | Local AI links use the AnythingLLM API address. |
| `CROK_AI_MAX_CONCURRENT` | optional | Server AI stays at one call at a time. |
| `CROK_AI_QUEUE_MAX` | optional | The AI queue stays at 20 waiting calls. |
| `CROK_AI_TIMEOUT_MS` | optional | Server AI calls wait up to 900 seconds when this is unset, long enough for the GPU lock and a cold load. Set a lower value only when a short cap is intended. |
| `CROK_AI_KEEP_ALIVE` | optional | Ollama keep-alive stays at 10 minutes. |
| `LOCAL_AI_GATEWAY_TOKEN` | optional | Local AI and the helper cannot pass the GPU gateway. Set this install's bearer. It must match GATEWAY_TOKEN (caller default) or one name in LOCAL_AI_GATEWAY_TOKENS on the gateway. |
| `LOCAL_AI_IMAGE_URL` | optional | Local AI cannot draw pictures. Set the image gateway on the GPU container. |
| `LOCAL_AI_IMAGE_TOKEN` | optional | Local AI cannot authenticate to the image gateway. Set the same secret as IMAGE_GATEWAY_TOKEN on the GPU container. |
| `XAI_API_KEY` | optional | Grok stays off. The key is read on the server and is never sent to the browser. |
| `XAI_API_BASE` | optional | Grok calls https://api.x.ai/v1. Set this only to point at another https xAI base URL. |
| `XAI_MODEL` | optional | Unset means the default Grok model is grok-4.7. |
| `XAI_MODELS` | optional | Unset means the only Grok model a company may allow is XAI_MODEL, or grok-4.7 when that is also unset. |
| `AI_OCR_BIN` | optional | Scanned PDFs are stored as needing OCR and are not embedded. Uploads, receipts, job files, and the GPU and Modalix workers keep working. |
| `CROK_SOFFICE` | optional | LibreOffice is used from the usual install paths. An .xlsb whose formulas did not come through cannot be converted when none of those paths exist. |
| `CROK_ESTIMATING_PARSE_TIMEOUT_MS` | optional | Estimating workbook parsing keeps the 120 second limit. A workbook that exceeds it is stopped and can be discarded. |
| `CROK_ESTIMATING_PARSE_HEAP_MB` | optional | Estimating workbook parsing keeps a 4096 MB heap cap. A workbook that exceeds it is stopped and can be discarded. |
| `CROK_ESTIMATING_PARSE_TIMING` | optional | Estimating parse progress is logged as sheet and cell counts. The extra summary line stays off. |

#### Platform (leave unset on a self-hosted install)

| Name | Required | Missing means |
|---|---|---|
| `VITE_AUTH_ENABLED` | optional | Leave unset on a self-hosted install. Set to false only to force preview sign-in off. |
| `GROK_PROJECT_ID` | optional | Leave unset on a self-hosted install. It marks a hosted publish. |
| `GROK_GATE_ORIGIN` | optional | Leave unset on a self-hosted install. |
| `GROK_CONNECTORS_URL` | optional | Viewer connector data stays off. |
| `GROK_CONNECTOR_ACCESS_TOKEN` | optional | Viewer connector data stays off. |

#### Set by the systemd unit

| Name | Required | Missing means |
|---|---|---|
| `NODE_ENV` | optional | The systemd unit sets production. Without it, production-only mail and safety checks stay in development behavior. |

#### crok setup and crok update (not the app process)

| Name | Required | Missing means |
|---|---|---|
| `CROK_ACME_EMAIL` | optional | crok setup proxy --tls acme has no default contact. Unused while Cloudflare terminates TLS. |
| `CROK_PG_VERSION` | optional | crok setup db uses PostgreSQL 17. |
| `CROK_PG_SOURCE` | optional | crok setup db uses the PGDG apt repo. Set distro to skip it. |
| `CROK_RELEASE_BASE` | optional | crok update without a package path has no download base. |
| `CROK_PUBKEY` | optional | A URL update cannot check a minisign key. The SSH deploy gate does not use this. |
| `CROK_DEB_SHA256` | optional | One --deb install is not pinned to a checksum. |
| `CROK_UPDATE_HEALTH_TIMEOUT` | optional | crok update waits 90 seconds for /login. |
| `CROK_SKIP_UPGRADE_BACKUP` | optional | Leave unset in the file. crok update sets it for the apt step after it has already backed up. |
| `CROK_ENV_FILE` | optional | The env loader reads /etc/crok/crok.env. |
| `CROK_ENV_DIR` | optional | The env loader reads /etc/crok/env.d. |
| `PGSSLMODE` | optional | Backup uses the SSL mode in DATABASE_URL. |
| `PGSSLROOTCERT` | optional | Backup uses the CA in DATABASE_URL or CROK_DB_CA. |
| `PGCONNECT_TIMEOUT` | optional | Backup uses the client default connect timeout. |
| `PG_PORT` | optional | Local Postgres setup uses the default port. |
| `PGPORT` | optional | The books helper uses port 5432. |
| `PG_CLUSTER` | optional | crok db tune uses the default cluster name. |
| `PG_VERSION` | optional | crok db tune uses the installed PostgreSQL version. |

#### Sender hosts (not read by the app process)

| Name | Required | Missing means |
|---|---|---|
| `CROK_DESK_URL` | optional | Senders use https://crok.us.com. Set this on the sender, not on the app. |
| `CROK_EXTRA_DESK_URL` | optional | GPU bid and receipt timers poll only CROK_DESK_URL. A second desk's queue stays queued. |
| `CROK_EXTRA_INGEST_TOKEN` | optional | GPU timers cannot sign in to CROK_EXTRA_DESK_URL. Set both, on the sender, not on the app. |
| `CF_ACCESS_CLIENT_ID` | optional | Calls to books, CRM, files, or local AI skip Cloudflare Access. GPU bid and receipt timers on node1 also skip it for a desk behind Access. Set both halves in integrations.env and in /etc/crok-ingest.env. Hosts that are not behind Access are unchanged. |
| `CF_ACCESS_CLIENT_SECRET` | optional | Calls to books, CRM, files, or local AI skip Cloudflare Access. GPU bid and receipt timers on node1 also skip it for a desk behind Access. Set both halves in integrations.env and in /etc/crok-ingest.env. Hosts that are not behind Access are unchanged. |
| `CROK_GPU_LOCK` | optional | GPU workers and the image service use /run/lock/crok-gpu.lock. Set this only when that file lives somewhere else. |
| `CROK_URL` | optional | UPS and sentinel senders use https://crok.us.com. Set this on the sender. |
| `CROK_CODER_REPO` | optional | The coder runner uses /home/opencode/work/CROK. Set this on the coder container, not on the app. |
| `CROK_CODER_JOBS` | optional | Job worktrees live in /home/opencode/work/crok-jobs, next to the checkout. Set this on the coder container to use another directory outside that checkout. |
| `CROK_CODER_MODEL` | optional | Optional idle label on the coder container. A coder job uses the Developer tab tier, not this value. |
| `CROK_CODER_TOKEN_FILE` | optional | The coder runner reads /etc/crok/coder-runner.token. Set this on the coder container, not on the app. |
| `CROK_CODER_FORGE` | optional | Unset means the coder runner opens pull requests on GitHub with gh. forgejo pushes the job branch to the Forgejo remote and opens the pull request there. |
| `CROK_FORGEJO_URL` | optional | Unset means https://192.0.2.27. https://git.example.com is the same Forgejo host. The value is the origin only, with no credential in it. |
| `CROK_FORGEJO_REMOTE` | optional | Unset means the git remote name forgejo. The coder runner pushes the job branch there when CROK_CODER_FORGE is forgejo. |
| `CROK_FORGEJO_TOKEN_FILE` | optional | Unset means /etc/crok/coder-forgejo.token when Forgejo mode is on. The file is one line. The runner does not print it. |
| `CROK_FORGEJO_CA_FILE` | optional | Unset means Forgejo TLS uses the system trust store. Set this to the Forgejo CA file when the certificate is self-signed. TLS verification stays on. The journal names this variable and does not print the path. |
| `OLLAMA_API_BASE` | optional | Aider jobs need the gateway Ollama root in gateway.env on the coder container. OpenCode jobs still run when this is unset. |
| `CROK_CODER_CA_BUNDLE` | optional | Aider trusts /etc/ssl/certs/ca-certificates.crt. Set this on the coder container when that bundle lives somewhere else. The file must include the public roots and the GPU gateway CA. TLS verification stays on. |
| `CROK_CODER_JOB_TIMEOUT_MIN` | optional | Unset means one engine run may take 45 minutes on Fast, 150 on Heavy, and 240 on Big. A value replaces that limit for every tier and is clamped between 10 and 480 minutes. |
| `OLLAMA_BASE_URL` | optional | the coder container `gateway.env`: the gateway https base ending in `/v1`, for OpenCode jobs and the coder soak. |
| `OLLAMA_GATEWAY_TOKEN` | optional | the coder container `gateway.env`: the gateway bearer for the coder runner and the coder soak. Never in a unit or this repository. |
| `CROK_CODER_REVIEW_MODEL` | optional | the coder container `gateway.env`: the second-review model on the GPU gateway, different from the coder model. Unset means no second review. See docs/coder-autonomy.md. |
| `CROK_CODER_REVIEW_BLOCKING` | optional | the coder container `gateway.env`: `1` makes a concerns or fail verdict a failing `crok/second-review` status. Unset is advisory. |
| `CROK_CODER_REVIEW_URL` | optional | the coder container `gateway.env`: another /v1 base for reviews, local network only. Unset uses `OLLAMA_BASE_URL`. |
| `CROK_SOAK_DIR` | optional | Coder soak results on the coder container. Unset means `crok-soak` beside the checkout. |
| `CROK_SOAK_TIERS` | optional | Unset means the soak alternates Fast and Heavy. A comma list of `fast`, `heavy`, `big` replaces that. |
| `CROK_SOAK_ENGINES` | optional | Unset means the soak rotates Aider and OpenCode. A comma list of `aider`, `opencode` replaces that. |
| `CROK_SOAK_JOB_TIMEOUT_MIN` | optional | Unset means 45 minutes on Fast, 150 on Heavy, 240 on Big for one soak run. At least 5, at most 480. |
| `CROK_SOAK_PUSH` | optional | Unset means the soak never pushes. `1` pushes a passing run to `soak/<id>` and deletes that branch again. No pull request either way. |
| `CROK_CODER_WARM_TIMEOUT_SEC` | optional | Unset means the runner waits 600 seconds for the job model to load before OpenCode or Aider starts. The wait is clamped between 30 and 1800 seconds. |
| `CROK_RACK_HOSTS` | optional | The rack ping sender uses its built-in host list. |
| `CROK_NODE` | optional | The storage sender has no node name. |
| `CROK_RECEIPT_VENV` | optional | The Modalix receipt installer picks a default virtualenv. |
| `CROK_RECEIPT_IDLE_SEC` | optional | The Modalix receipt worker waits 10 seconds when the queue is empty. |
| `UPS_NAME` | optional | The UPS probe uses its built-in device name. |
| `UPS_TEXT` | optional | The UPS probe passes the live reading into its parser. Not an app setting. |
| `GPU_LINE` | optional | The GPU sender passes one sample into its parser. Not an app setting. |
| `GPU_GATEWAY_TOKEN` | optional | The app does not read this. Workers send it as their gateway bearer. It must match GATEWAY_TOKEN or one name in LOCAL_AI_GATEWAY_TOKENS. |
| `GPU_GATEWAY_URL` | optional | 4090 workers call Ollama directly instead of the GPU gateway. |
| `GPU_BID_MODEL` | optional | The bid worker uses qwen2.5:14b. |
| `GPU_BID_PROMPT_CHARS` | optional | The bid worker keeps the built-in prompt length. |
| `GPU_RECEIPT_MODEL` | optional | The receipt worker uses qwen3-vl:30b-a3b-instruct. |
| `EDGEKIT_VLM_URL` | optional | Receipts are not read with this. The helper uses it as the optional box address only when HELPER_LLM_URL is unset. |
| `SENTINEL_SOCK` | optional | The sentinel sender uses /run/edgekitai-sentinel/api.sock. |
| `NODE2_IP` | optional | The LAN ingest helper uses the built-in node2 address. |
| `SHOP_FILES` | optional | The files host uses /shop-files. |
| `SHOP_DATASET` | optional | The files host treats this dataset as the root mount. Default knox/crok/jobs-files. |
| `SHOP_VOLUME_MOUNTS` | optional | Other module datasets on the files host, dataset=path and comma-separated. An unknown dataset is refused. |
| `SHOP_TOKEN` | optional | The files host reads /shop-files/token. |
| `SHOP_CALLERS` | optional | The files host uses one token and the existing prod datasets. Set this to a callers file to give staging its own token and the knox/crok-staging prefix. A missing file fails closed. |
| `SWEEP` | optional | The files host does not run a one-shot sweep. |
| `CROK_TENANT` | optional | The volume agent does not limit itself to one tenant slug. |
| `CROK_TENANT_QUOTA_MAX` | optional | The volume agent does not cap company quota. |
| `CROK_REPLICA_SSH` | optional | The volume agent cannot replicate or move across nodes. |
| `CROK_REPL_CLEANUP` | optional | The volume agent keeps replica cleanup on. |

## First install

The gate is only for a machine that already has the package, the `crokdeploy` user, and sudoers. The first install on the app container and the staging container is by hand. Verify the signature before `apt-get` unpacks anything. Use the public key in this document (fingerprint `04E6C2712E6A4B5A1D5C93642B5DCE751E0A4562`), not the copy inside the package you are about to trust.

On the machine where you have the artifact (the deploy container, or a copy of the artifact):

```bash
# crok-release.asc is the public key from this document, or packaging/crok-release.asc
gpg --batch --yes --dearmor --output /tmp/crok-release.gpg crok-release.asc
gpgv --keyring /tmp/crok-release.gpg crok_0.1.0~*_amd64.deb.asc crok_0.1.0~*_amd64.deb
sha256sum -c SHA256SUMS
```

`gpgv` prints `Good signature` for a match. Copy the `.deb` to the target CT only after that.

Install `gnupg` on the app container so later gated deploys can run `gpg` and `gpgv`. Install `postgresql-client-17` on the app container so backups can reach Postgres 17.11.

### the app container (`192.0.2.32`)

Do not run `crok setup db`. Do not run `crok setup tunnel`. Do not point this host at a local database.

```bash
sudo apt-get install -y ./crok_0.1.0~*_amd64.deb
sudo install -d -m 750 -o root -g crok /etc/crok/env.d
sudo install -m 644 /path/to/postgres-ca.crt /etc/crok/postgres-ca.crt
```

Write the `env.d` files from the table above. `public.env` uses `https://crok.us.com` for both `CROK_PUBLIC_URL` and `BETTER_AUTH_URL`. `database.env` uses the quoted URL for `crok-db`. Then:

```bash
sudo systemctl restart crok
sudo crok migrate
sudo crok admin create-owner --email owner@example.com --confirm owner@example.com
```

Do not run `crok seed-sample` here. Production keeps the main company and Second Company. Open the printed link, set a password, sign in, and enroll an authenticator.

Then create user `crokdeploy`, chown `/var/lib/crok/incoming` to that user (mode 700), and install the `ForceCommand` and sudoers lines from the deploy section. The next package goes through `ssh crok-prod "deploy <sha256> <signature>"`. Install `gnupg` so `gpg` and `gpgv` exist.

### the staging container (`192.0.2.34`)

Do not run `crok setup tunnel`. Do not create `database.env`. Do not point `DATABASE_URL` at `192.0.2.33`.

```bash
sudo apt-get install -y ./crok_0.1.0~*_amd64.deb
sudo crok setup db
sudo install -d -m 750 -o root -g crok /etc/crok/env.d
```

`crok setup db` writes a loopback `DATABASE_URL` into `/etc/crok/crok.env`. Write `install.env`, `public.env`, `auth.env`, `cron.env`, and `recruit.env` as on production, with new `openssl rand -hex 32` values. `public.env` uses `https://staging.crok.us.com` for both public URL names. Cloudflare Access is in front of that name; the app does not implement Access.

```bash
sudo systemctl restart crok
sudo crok migrate
sudo crok admin create-owner --email owner@example.com --confirm owner@example.com
```

Do not run `crok seed-sample` on staging. Same address as production, separate database. Open the printed link, set a password, sign in, and enroll an authenticator.

Then create user `crokdeploy`, chown `/var/lib/crok/incoming` to that user (mode 700), and install the same `ForceCommand` and sudoers lines. Install `gnupg`. The next package goes through `ssh crok-staging "deploy <sha256> <signature>"`. Staging does not need `postgresql-client-17` for a remote dump; `crok setup db` uses the local server. A local `pg_dump` still has to be at least that server's version.
