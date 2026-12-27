# CROK packaging (installer phases 1–8)

Builds `crok_<version>_<arch>.deb` for Debian 12/13 and Ubuntu 24.04, plus a one-command bootstrap.
Nothing here changes the app listen address. crok.us.com is the public name in front of the app container.

| Path | What |
|---|---|
| `/opt/crok/app` | Nitro **node-server** build (`.output/`), `migrations/`, migrate + admin scripts, `pg` |
| `/opt/crok/node` | Bundled Node.js 22 (official tarball, SHA-256 checked at build time) |
| `/opt/crok/bin/crok` → `/usr/bin/crok` | Admin CLI: `crok admin`, `developers seed`, `migrate`, `backup`/`restore`, `setup` (db/proxy/tunnel/interview), `mail test`, `status`, … |
| `/lib/systemd/system/crok.service` | Runs migrations, then the app on 127.0.0.1:3000 as user `crok`, hardened |
| `/etc/crok/crok.env` | Created on first install from `crok.env.template` (640 root:crok). `CROK_INSTALL=1`, `CROK_AUTH_MODE=local`. The session secret is generated on the box and never printed. Kept on upgrade. |
| `/etc/crok/proxy.conf` | Written by `crok setup proxy` (TLS mode, hostname). No private keys. |
| `/etc/crok/tunnel.conf` | Written by `crok setup tunnel` (flags only; the token stays with cloudflared). |
| `/var/lib/crok` (`files/`, `backups/`) | Data, owned by `crok`. Kept even on purge. |
| `/var/log/crok` | Logs (journald is primary: `crok logs`) |

**Node runtime strategy:** bundle a pinned official Node 22 (`CROK_NODE_VERSION`) per architecture so the app never depends on the distro's node or NodeSource. `crok-node` falls back to a system `node` only if the bundle is missing.

## Build
```bash
packaging/build-deb.sh            # vite build (NITRO_PRESET=node-server) + stage + dpkg-deb
packaging/build-deb.sh --skip-build --arch arm64
dpkg-deb --info packaging/out/crok_*.deb && lintian packaging/out/crok_*.deb
```

## Sign one .deb
`CROK_SIGNING_KEY=/secure/crok-release.key packaging/sign-deb.sh packaging/out/crok_*.deb` (minisign) or `CROK_GPG_KEY_ID=...`.
Private keys never go in this repo (the script refuses a key inside it, and `.gitignore` blocks key files). Only the public key will be embedded in `bootstrap.sh`.

## Install
```bash
sudo sh packaging/bootstrap.sh --deb ./crok_<version>_amd64.deb
# from the signed apt repo:  curl -fsSL https://get.crok.us.com/install.sh | sudo sh
```
Bootstrap installs the package, then:
- `crok setup db`: local PostgreSQL, role + database `crok` (UTF8 from template0, locale C.UTF-8 or en_US.UTF-8). The app login is `crok_app`. Its URL is `/etc/crok/env.d/database.env` (mode 600). The owner URL is `/etc/crok/migrate.url` (mode 600, not loaded by the service). Idempotent. `crok setup app-role --rotate` replaces the app password and does not print it. Migrations run on every `crok` service start, as the owner, and refuse a database that is not UTF8.
- `crok setup proxy [--hostname NAME] [--tls …]`: Caddy on 443 proxying to `127.0.0.1:3000`; sets `BETTER_AUTH_URL`. Default name is the machine's IP.
- Optional: `crok setup tunnel` when `--tunnel-token` / `--tunnel-token-file` is passed.
- After install: `crok setup interview` prints the one-time `/setup` link (owner → company → mail).
- Sign-in methods and the step-up gate: `docs/mfa-step-up.md`.
- `crok status` shows version, service, database, app health, HTTPS, tunnel and setup, and exits non-zero if any fail.

Bootstrap flags: `--hostname NAME`, `--no-proxy`, `--no-db`, `--pg-version N`, `--tls internal|acme|file`, `--email`, `--cert`, `--key`, `--tunnel-token`, `--tunnel-token-file`.

## Phase 2: database and backups
- `crok setup db` (run by bootstrap) installs PostgreSQL 17 from apt.postgresql.org (key pinned with `signed-by`), falling back to the distro version if PGDG is unreachable. Override with `--pg-version N` / `CROK_PG_VERSION`, or `CROK_PG_SOURCE=distro`. The crok database is always UTF8 from template0, locale C.UTF-8 or en_US.UTF-8. A new install starts empty. The old hosted database is not imported. `crok migrate` refuses to start when an existing database is not UTF8.
- `crok backup [--label NAME]`, `crok backup list`, `crok backup prune`, `crok restore FILE --yes`, and the same check `crok doctor` runs. Dumps are `pg_dump -Fc`, mode 600, with a `.sha256`, in `/var/lib/crok/backups`. Restore checks the checksum, takes a `pre-restore` backup, then replaces the data. A loopback URL is dumped as the `postgres` OS user; table data is restored as that user, schema as `--role=crok`. Any other host is dumped as `crok_backup` (BYPASSRLS, not a superuser) over TLS. The URL is `/etc/crok/backup.url`, mode 600, root-only, not `DATABASE_URL` and not `env.d`. Its host, port, and database name must be the exact text of `DATABASE_URL`. The check requires USAGE, table, view, and sequence rights, and default privileges, on every schema `crok` owns (including `graphile_worker`), not only `public`. A remote restore applies `--clean --if-exists` as one transaction on database `crok` and does not drop the database. Data restore does not `SET ROLE crok`. A loopback restore loads `crok_next` and renames it over `crok` only after the restore check; until then the previous database is `crok_prev`. The script never passes `--enable-row-security`. The app machine needs `postgresql-client-17` (`pg_dump` at least the server version). Host steps: `docs/self-host-prod.md`.
- A confirmed helper request writes one marker in `/var/lib/crok/backup-requests/` (mode 750, owner `crok:crok`). The marker name is the label: `[a-z0-9-]`, at most 48 characters. `crok-backup-request.path` starts `crok-backup-request.service`, which runs only `crok backup --label` for that label, then writes `/var/lib/crok/backup-requests/result.json`. The app does not run as root and does not call sudo. One request at a time, and at most one every 10 minutes. Postinst enables the path unit except on a demo install. Nightly and manual dumps publish `/var/lib/crok/backup-status.json` (mode 640, `crok:crok`) with the time, size, checksum, count, and disk percent. The helper reads those files and does not return paths.
- `crok-backup.timer` runs nightly at 02:30 (±30 min, catches up after downtime). Retention, in crok.env (not on the command line): `CROK_BACKUP_KEEP_MIN` (10 when unset, at least 1; a file that still says 7 keeps 7) is how many newest dumps to keep. `CROK_BACKUP_KEEP_DAYS` (14 when unset; empty or 0 disables it) drops a dump only when it is past that count and older than that many days. `CROK_BACKUP_KEEP_DEPLOYS` (unset, empty, or 0 leaves it off; not a command-line flag) keeps the newest N `pre-update` groups. A group is a `pre-update` dump whose version ends in `g<sha>` together with the helper dump labeled `pre-<git sha>` (a short sha and the full sha match). Nightly dumps are not counted in N. While this is on, those `pre-update` dumps are not part of the newest count, so a `pre-update` dump past N groups is removed even when it is young. Helper dumps labeled `pre-<git sha>` are not removed by that count. They stay when they are younger than `CROK_BACKUP_KEEP_PRE_DAYS` (7 when unset; empty or 0 disables that age limit) or among the newest `CROK_BACKUP_KEEP_PRE_MIN` (10 when unset, at least 1), and the newest of them stays. Other labels stay on the newest count and the age limit. Staging and production set 5. Dumps for the running package and the previous one are kept. A verified backup, including a helper label and the pre-update dump `crok update` takes, prunes afterward. Only a symlink that is the backups directory itself is refused, in any spelling (`link`, `link/`, `link/.`). A symlink in an ancestor is intended, including `/var` or `/var/lib`. Prune does not follow a symlinked backups directory. The newest verified pre-update dump and the rollback target are kept. Prune is skipped while the restore lock exists. `crok backup prune` applies that without writing a new dump. `--dry-run` only logs. `crok doctor` reports the dump count, total size, and disk use, warns at 70%, and exits 1 at 90% so `crok update` stops until space is freed. The nightly timer does not run that check first, so it can still dump and then prune.
- Package upgrades take a `pre-upgrade-<old version>` backup, then migrate, before restarting. `crok update` applies the new package's migrations while the current version is still running. If that migration fails, the new package is not installed and the service is not restarted.

## Phase 3: HTTPS (ACME, bring-your-own, optional tunnel)
The app always listens on `127.0.0.1` only. TLS terminates in front.

```bash
# Lab / IP: Caddy internal CA (browsers warn)
sudo crok setup proxy                          # uses this machine's IP
sudo crok setup proxy --hostname 198.51.100.10 --tls internal

# Public DNS: Let's Encrypt (HTTP-01). Ports 80 and 443 must reach this box.
sudo crok setup proxy --hostname crok.example.com --tls acme --email you@example.com

# Bring-your-own PEM cert + key (key must not be world-readable)
sudo crok setup proxy --hostname crok.example.com --tls file \
  --cert /etc/ssl/crok/fullchain.pem --key /etc/ssl/crok/privkey.pem

# Office LAN listener on this machine's IPv4, port 443. Writes the ingress
# secret to /etc/crok/env.d/ingress.env (mode 0600). Does not change the
# public URL or the firewall. Allow TCP 443 from the office subnet.
sudo crok setup proxy --lan

# Replace that ingress value, restart caddy, then restart crok. Other sites
# in the Caddyfile are left as they are. The value is not printed.
sudo crok setup proxy --rotate-secret

# Optional: Cloudflare Tunnel (no open ports; Cloudflare terminates TLS)
sudo crok setup tunnel --token-file /root/crok-tunnel.token --hostname crok.example.com
```

- `--tls` defaults to `internal` for an IP hostname and `acme` for a DNS name.
- ACME requires `--email` or `CROK_ACME_EMAIL`. Caddy validates the Caddyfile before restart.
- The site file is `/etc/caddy/crok.d/crok.caddy`. The command adds one `import` line to `/etc/caddy/Caddyfile` and leaves every other byte alone, including global options and other sites. A missing Caddyfile is created with that import and the globals this command used to write (admin endpoint, internal-CA trust skip, ACME email). An old file that still starts with `# Managed by crok setup proxy` is replaced by that small file; the previous bytes are kept in `Caddyfile.bak.<UTC timestamp>`. `caddy validate` runs on the result and the backup is copied back if validation fails.
- The command installs `/etc/systemd/system/caddy.service.d/no-environ.conf`. The packaged unit's `ExecStart` is kept, including its config path, except `caddy run --environ` is removed so the process environment is not copied into the journal. The file is rewritten only when the command changes. Package removal and a downgrade delete it, reload systemd, and restart caddy. To undo only that file: delete it, run `systemctl daemon-reload`, and restart caddy.
- `crok setup proxy --rotate-secret` replaces the ingress value in `/etc/crok/env.d/ingress.env` and the caddy `EnvironmentFile` drop-in, validates, restarts caddy, and tells you to restart crok. It does not print the value and it does not edit other sites.
- `auto_https off` or `auto_https disable_certs` in an existing Caddyfile refuses `--tls acme`. `--tls internal` still installs the site: the site uses a certificate file for that host, because Caddy does not present a `tls internal` leaf while automatic certificates are disabled.
- Proxy settings land in `/etc/crok/proxy.conf`. `crok status` shows the TLS mode and whether caddy / cloudflared are active. It reads `proxy.conf`, not the Caddyfile path.
- Tunnel tokens are never stored under `/etc/crok`; cloudflared keeps its own credentials. `/etc/crok/tunnel.conf` only records that a tunnel was set up.

## Phase 4: setup interview (first slice)
Browser wizard behind a one-time token. Finishes the owner account, company name, and optional system mail.

```bash
sudo crok setup interview            # prints https://…/setup?token=… (24h, one-time)
sudo crok setup interview --status   # Setup: needed|complete
```

- Token hash only is stored (`crok_setup_token`); finishing burns it. Re-running mints a new link and invalidates earlier ones.
- `/setup` steps: **owner** (email, name, password + MFA enrol grant) → **company name** → **system mail** (presets, test, or skip) → finish.
- Headless alternative remains: `sudo crok admin create-owner --email … --confirm …`.
- `crok status` shows a Setup line and exits non-zero while setup is still needed.
- The interview refuses to run until `DATABASE_URL` is a Postgres URL.

### Not in this slice (later)
Books basis / fiscal year, storage volumes, backups target, optional modules picker, Windows switch, data imports. Module apt services are phase 5.

## Phase 5: module services
Optional modules declare their apt packages, systemd units, scheduled jobs and env keys in
`packaging/modules/manifest` (installed to `/opt/crok/modules/manifest`).

```bash
crok module list                      # module, on/off, units active, default status
sudo crok module enable recruit       # clamav-daemon + freshclam, CLAMD_SOCKET, hourly resume scan
sudo crok module enable chat          # coturn, generated TURN_SECRET, TURN_URLS for the public host
sudo crok module disable chat         # stop + disable units; packages, data and the secret stay
sudo crok module sync [--apply]       # match Company Modules (live/beta = on, else off)
```

| Module | apt | Units / jobs | Env |
|---|---|---|---|
| recruit | clamav-daemon, clamav-freshclam | clamd, freshclam, `crok-cron-recruit-scan.timer`, `crok-cron-seeker-sweep.timer`, `crok-cron-job-feed.timer` | `CLAMD_SOCKET` |
| chat | coturn | coturn (UDP/TCP 3478, TCP 5349, UDP 49160–49200) | `TURN_SECRET`, `TURN_URLS` |
| windows | manual (ops/guacamole) | – | `GUAC_URL`, `GUAC_JSON_SECRET`, `GUAC_RDP_USERNAME`, `GUAC_RDP_PASSWORD` |
| local-ai | manual (own host) | – | `LOCAL_AI_URL` |
| engineering | libredwg-tools | – | optional `CROK_DWG2DXF` |

LibreDWG is GPLv3. `crok module enable engineering` installs `libredwg-tools` so `dwg2dxf` can run as its own process for preview and title-block reading. CROK does not link or ship that program. See `docs/drawing-preview.md`.

- State is `/etc/crok/modules.conf` (`ID=on|off`). `crok status` prints a Modules and a Jobs line.
- File scan: the app and the office signer post to the authenticated clamav-rest gateway (`CLAMAV_URL`, bearer `CLAMAV_TOKEN`, pinned `CLAMAV_CA_FILE`). On the office container those names live in `/etc/crok-office.env`. `CLAMD_SOCKET` is a unix socket on this same machine and is never a network port. `CLAMD_HOST` and `CLAMD_PORT` are not used. Uploads are rejected until a scan is clean. See `docs/virus-scan.md`.
- coturn never relays into private ranges (`denied-peer-ip`). Its config is `/etc/turnserver.conf` (640 root:turnserver); the secret is generated on the box and never printed.
- `CROK_MODULE_DRY_RUN=1 crok module enable ID` prints what would run.
- Windows automatic sign-in reads `GUAC_RDP_USERNAME` and `GUAC_RDP_PASSWORD` (optional `GUAC_RDP_DOMAIN`). Guacamole database connection 1's stored username and password are not used. `crok doctor` exits 1 when those required names are missing. `crok update` warns after the app is healthy and does not roll back.

### Scheduler
`crok-cron@.service` runs `crok cron NAME` as user `crok`, which calls `/api/NAME` on 127.0.0.1 with `Authorization: Bearer $CRON_SECRET`. The package generates `CRON_SECRET` in crok.env once (also on upgrade). Timers: `crok-cron-price-cutover` (04:05 UTC daily), `crok-cron-knox-sweep` (03:40 UTC nightly), `crok-cron-demo-wipe` (04:20 UTC daily), and `crok-cron-pid-step` (hourly) are core and always on; the worker also runs the Knox sweep at 03:40 UTC and the industry-demo wipe at 04:20 UTC. `crok-cron-recruit-scan` (hh:15), `crok-cron-seeker-sweep` (hh:45, careers resume scan + idle profile expiry), and `crok-cron-job-feed` (08:15 UTC, public job boards) follow the Recruit module. The worker also schedules the feed from `JOB_FEED_CRON` (same default). A run inside `JOB_FEED_MIN_INTERVAL_HOURS` is skipped unless Fetch now is used.

## Phase 6: updates
```bash
crok update --check                      # installed vs available
sudo crok update                         # download latest, or: --deb ./crok_X.deb | --url URL
sudo crok update --deb /var/lib/crok/incoming/crok.deb --yes
sudo crok update rollback --yes          # undo the last update (package + database)
crok update history
```
Steps: get the package from the signed apt repo when `/etc/apt/sources.list.d/crok.sources` exists (apt verifies it), else download and verify SHA-256 (+ minisign when `CROK_PUBKEY` is set) → package/arch/version check → keep the running package in `/var/lib/crok/releases` (cache, else `dpkg-repack`) → `crok backup --label pre-update-<ver>` → migrate from the new package while the current version keeps running (a failure stops here) → apt install (postinst migrates again; already applied files are a no-op; its own backup is skipped) → restart → health check (service, database, `/login`; `CROK_UPDATE_HEALTH_TIMEOUT`, default 90s) → on failure reinstall the previous package and restore the pre-update backup. A version that is not newer is left in place, except `crok update --deb <file> --yes`, which reinstalls that file (the deploy gate uses this). Only one update runs at a time (flock). Current + previous packages are kept.

The Proxmox deploy path (forced SSH command, self-hosted runner) is `docs/self-host-prod.md`.

`sudo crok seed-sample` loads Harbor & Pine Electric. It is safe to run again: it skips in demo mode, when a live company is already in the database, and when the sample company is loaded and the real owner is seated. create-owner and seed-sample work in either order. An older install whose lists are empty after create-owner is repaired by running seed-sample again or `crok admin adopt-sample`. It does not store a password. See `docs/self-host.md`.

## Phase 7: signed releases (apt repo, release feed, get.crok.us.com)
The release keys live offline; CI never sees them.

1. Tag `vX.Y.Z` → `.github/workflows/release.yml` builds `crok_X.Y.Z_{amd64,arm64}.deb` and attaches them (plus `SHA256SUMS`) to a **draft** GitHub Release.
2. On the signing machine, download the debs and build the site (kept between releases, outside the repo):
   ```bash
   CROK_GPG_KEY_ID=<apt key fingerprint> CROK_SIGNING_KEY=/secure/crok-release.key \
     packaging/release/make-release.sh --site ~/crok-site crok_X.Y.Z_amd64.deb crok_X.Y.Z_arm64.deb
   ```
   Writes `apt/` (pool + `dists/stable` with `InRelease`/`Release.gpg`, `Valid-Until` +90 days, so re-run at least quarterly), `releases/<ver>/` and `releases/latest/` (with `.sha256`, `.minisig`), `releases/index.json` (the feed), `crok-archive-keyring.gpg`, `crok-release.pub`, and `install.sh` = `bootstrap.sh` with the apt fingerprint and minisign key pinned. A version already published with different bytes is refused. `--suite testing` for a pre-release channel; `--unsigned` only for lab tests.
3. Publish: `packaging/release/publish.sh --site ~/crok-site --to user@host:/srv/get.crok.us.com` (rsync) or `--to rclone:r2:get-crok` (Cloudflare R2 etc.). It checks the signature and checksums, uploads packages before indexes, and never deletes.

Installs: `curl -fsSL https://get.crok.us.com/install.sh | sudo sh` fetches the keyring, checks its fingerprint against the pinned one, writes `/usr/share/keyrings/crok-archive-keyring.gpg` and `/etc/apt/sources.list.d/crok.sources` (`Signed-By`), then `apt-get install crok`. `--no-apt` (or `--deb`/`CROK_DEB_URL`) keeps the verified .deb download. `crok update` then pulls from the repo; plain `apt upgrade` also works but skips crok update's backup/rollback, so prefer `crok update`.

## Phase 8: demo from the same installer
The demo instance is now just an install with one flag. Same package, same bootstrap, same `crok update`.

```bash
curl -fsSL https://get.crok.us.com/install.sh | sudo sh -s -- --demo --no-proxy   # behind a Cloudflare Tunnel
sudo sh packaging/bootstrap.sh --deb ./crok_X_amd64.deb --demo --hostname demo.example.com
sudo crok setup demo            # or switch an existing, still-empty install
sudo crok setup demo --reset    # wipe + reseed now
sudo crok setup demo --status
```

- Sets `CROK_DEMO_MODE=1` (plus `DEMO_MAIL_TRANSPORT=console` if unset) in `/etc/crok/crok.env` and writes `/etc/crok/demo.conf`. The app's existing guards apply unchanged: refuses a Neon host, public/production DB hosts, and the production URL; outbound HTTP loopback-only; integration and cron routes answer 503.
- Before switching, it runs the same guard plus a check that the database has no real (non-`.invalid`) users, since demo mode wipes it nightly.
- Loads the sample company (Acme Demo Builders) via `scripts/demo/reset.mjs`, now shipped in the package. `crok-demo-reset.timer` reruns it at 03:30 America/New_York (stop crok → drop schema → migrate → seed → start crok), so every night exercises the installed migrate path.
- Turns off `crok-backup.timer` and the `crok-cron-*` timers (postinst keeps them off on upgrades). `crok setup interview` refuses; `crok status` shows a Demo line instead of Setup.
- The browser side reads demo mode at runtime from the server (root route), so one build serves both; `npm run build:demo` still works for the hand-built CT.
- Sign-in links: `journalctl -u crok | grep 'magic link'`, or `DEMO_MAIL_TRANSPORT=smtp` + `DEMO_SMTP_*` and `sudo crok restart`.
- There is no `--off`: a demo database is sample data. Reinstall on a fresh CT for a real company.

## Not yet (later phases)
Company Modules toggle triggering `crok module sync` by itself (needs a root helper; today run sync after changing statuses), file-scan for all uploads (receipts, job files), Guacamole/AnythingLLM installers, automatic/scheduled updates and files snapshot before update (6, later), hosting get.crok.us.com and generating the real release keys (7, ops), apt key rotation. Rebuilding the demo container from `install.sh --demo` (ops; needs a published release).
