# CROK demo instance (self-hosted on Proxmox)

> **Preferred now (installer phase 8):** install the normal package with `--demo` (`install.sh --demo`, or `sudo crok setup demo` on a fresh install). See `packaging/README.md`, Phase 8. The hand-built steps below stay valid for the current the demo container until it is rebuilt.

A separate, throwaway CROK for demos. One LXC runs everything: the Node server and a local
Postgres 16. It never talks to a Neon host or to production CROK.

- **Sign-in:** a single-use email link that expires after 30 minutes (`MAGIC_LINK_TTL_MIN` in `src/lib/demo/demo-core.ts`). No 2FA and no password rules, but sign-in is still required for everything.
- **Visitors** get the `demo` role. Estimates, jobs, time and receipts are edit; accounting and reports are view. There's no CROKPIT and no Admin, and the owner and developer addresses are refused.
- **Data:** a fake company ("Acme Demo Builders", all `*.demo.crok.invalid`) with 3 jobs (industry folders and cost codes, including TBD), estimates and 1 open bid, receipts, balanced journal entries, and CRM. It resets every night at 03:30 ET.
- **Off in demo:**
  - All outbound mail except the sign-in links.
  - Cloudflare Email Routing calls.
  - The PID and price-cutover crons.
  - Rack, UPS and ingest pings, GPU queues, and mail OAuth. Those routes return 503 `Disabled in demo`.
  - The Windows tab and Diagnostics (Proxmox), which show "Disabled in demo".
  - All other outbound HTTP from the server, except to loopback.
- **Hard guard:** with `CROK_DEMO_MODE=1`, the app, `start.mjs`, `reset.mjs` and `seed.mjs` refuse to run when `DATABASE_URL` is a Neon host, is not a loopback, private or socket host, or is listed in `CROK_PROD_DB_HOSTS`. They also refuse when `BETTER_AUTH_URL` is a production CROK host.

## LXC steps (Admin)

Create a new CT (suggested name `crok-demo`). Never clone the template container. Use Debian 12, 2 vCPU, 2 GB RAM, a 16 GB disk, unprivileged, on the LAN bridge. Don't set up port forwards: traffic arrives only through the Cloudflare Tunnel. The app listens on 127.0.0.1 only.

```bash
# 1. Base packages, Node 22, Postgres 16 (PGDG)
apt update && apt install -y curl ca-certificates gnupg git build-essential openssl
curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt install -y nodejs
install -d /usr/share/postgresql-common/pgdg
curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list
apt update && apt install -y postgresql-16
node -v   # v22.x

# 2. Demo database (Postgres listens on localhost only, the default)
DBPASS=$(openssl rand -hex 16)
sudo -u postgres psql -c "create role crok_demo login password '$DBPASS'"
sudo -u postgres psql -c "create database crok_demo owner crok_demo"
sudo -u postgres psql -d crok_demo -c "alter schema public owner to crok_demo"

# 3. App user, code, build (Nitro node-server output in .output/)
useradd --system --create-home --home-dir /opt/crok-demo --shell /usr/sbin/nologin crok
sudo -u crok git clone https://github.com/passive-aggressive-solutions/crok.git /opt/crok-demo
cd /opt/crok-demo && sudo -u crok npm ci && sudo -u crok npm run build:demo

# 4. Env file from the template (never print it)
install -d -m 750 -o root -g crok /etc/crok-demo
install -m 640 -o root -g crok ops/demo/crok-demo.env.example /etc/crok-demo/crok-demo.env
sed -i "s#crok_demo:CHANGE_ME@#crok_demo:$DBPASS@#" /etc/crok-demo/crok-demo.env
sed -i "s#^BETTER_AUTH_SECRET=CHANGE_ME#BETTER_AUTH_SECRET=$(openssl rand -hex 32)#" /etc/crok-demo/crok-demo.env
unset DBPASS

# 5. First load (schema + sample data), then the services
sudo -u crok bash -c 'set -a; . /etc/crok-demo/crok-demo.env; set +a; npm run demo:reset'
cp ops/demo/crok-demo.service ops/demo/crok-demo-reset.service ops/demo/crok-demo-reset.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now crok-demo.service crok-demo-reset.timer
```

Health checks to report back:

```bash
systemctl status crok-demo --no-pager
journalctl -u crok-demo -n 30 --no-pager                              # "demo mode on: outbound calls limited to loopback"
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3000/login  # 200
curl -s http://127.0.0.1:3000/api/pid-step                            # {"ok":false,"error":"Disabled in demo."}
systemctl list-timers crok-demo-reset.timer --no-pager
systemctl start crok-demo-reset.service && journalctl -u crok-demo-reset -n 5 --no-pager   # "[demo-reset] done"
```

To check sign-in with `DEMO_MAIL_TRANSPORT=console`, request a link on `/login` and read it with `journalctl -u crok-demo | grep "magic link"`. The first time you open it, you're signed in. Opening it again fails.

### Cloudflare Tunnel (the owner confirms first)

The suggested hostname is **demo.crok.us.com**. It's a new tunnel hostname on a subdomain, and the apex records (MX, SPF, DMARC, protonmail-verification) stay as they are. **Admin confirms this DNS change with the owner directly before creating it.** Don't put Cloudflare Access in front of it. The demo's own email-link sign-in is the gate, so visitors don't need a Cloudflare login.

```bash
# in the CT, after the owner confirms
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg
echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared bookworm main" > /etc/apt/sources.list.d/cloudflared.list
apt update && apt install -y cloudflared
# Zero Trust > Networks > Tunnels > create "crok-demo"; public hostname demo.crok.us.com -> http://127.0.0.1:3000
cloudflared service install <TUNNEL_TOKEN>   # never paste the token into chat
```

### Emailing real links (optional)

By default the links go to the log. To email them, set `DEMO_MAIL_TRANSPORT=smtp` plus `DEMO_SMTP_USER` and `DEMO_SMTP_PASS` (a Brevo SMTP key), then `systemctl restart crok-demo`. The `DEMO_MAIL_FROM` sender must be one Brevo has already verified. If verifying it needs new DNS records, the owner confirms them first, and the preview SPF stays untouched.

## Updating

```bash
cd /opt/crok-demo && sudo -u crok git pull && sudo -u crok npm ci && sudo -u crok npm run build:demo
systemctl start crok-demo-reset.service   # stop app, wipe, migrate, seed, start app
```

## Env vars

| Var | Required | Purpose |
|---|---|---|
| `CROK_DEMO_MODE` | yes (`1`) | Turns on demo mode and every guard |
| `DATABASE_URL` | yes | The local demo Postgres. Neon and public hosts are refused |
| `BETTER_AUTH_URL` | yes | `https://demo.crok.us.com` |
| `BETTER_AUTH_SECRET` | yes | Session signing key (`openssl rand -hex 32`) |
| `HOST` / `PORT` | no | Default `127.0.0.1` / `3000` |
| `CROK_PROD_DB_HOSTS` | no | Extra database hostnames to refuse |
| `DEMO_MAIL_TRANSPORT` | no | `console` (default) or `smtp` |
| `DEMO_SMTP_HOST` / `_PORT` / `_USER` / `_PASS` | for smtp | Brevo: `smtp-relay.brevo.com` / `587` (STARTTLS) |
| `DEMO_MAIL_FROM` | no | Sender for sign-in links |
| `DEMO_ALLOWED_HOSTS` | no | Outbound HTTP allowlist. Keep it empty |

`npm run build:demo` sets these build flags: `CROK_DEMO_MODE=1`, `VITE_CROK_DEMO_MODE=1` (the banner and the email-link login), and `NITRO_PRESET=node-server` (builds `.output/server/index.mjs`). The default production build uses that same preset.
