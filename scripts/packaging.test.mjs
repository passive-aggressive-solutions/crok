// Installer phase 1: the .deb tree, env template, systemd unit and bootstrap stay crok-named,
// placeholder-only and key-free. (The .deb itself is built and checked by packaging/build-deb.sh.)
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { pgTarget, shellQuote } from "../packaging/lib/pgpass-from-url.mjs";

const root = join(import.meta.dirname, "..");
const pkg = join(root, "packaging");
const read = (p) => readFileSync(join(pkg, p), "utf8");
const walk = (d) => readdirSync(d).flatMap((n) => {
  const p = join(d, n);
  if (n === "out") return [];
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const files = walk(pkg);

describe("packaging", () => {
  it("names and paths say crok, never boss", () => {
    for (const f of files) {
      assert.ok(!/boss/i.test(relative(root, f)), f);
      assert.ok(!/boss/i.test(readFileSync(f, "utf8")), `${relative(root, f)} mentions boss`);
    }
  });
  it("env template: install + local sign-in, placeholders only", () => {
    const env = read("crok.env.template");
    assert.match(env, /^CROK_INSTALL=1$/m);
    assert.match(env, /^CROK_AUTH_MODE=local$/m);
    assert.match(env, /^HOST=127\.0\.0\.1$/m);
    assert.match(env, /^BETTER_AUTH_SECRET=CHANGE_ME$/m);
    for (const line of env.split("\n").filter((l) => /^[A-Z_]+=/.test(l))) {
      const v = line.slice(line.indexOf("=") + 1);
      assert.ok(v.length < 40 && !/^[A-Za-z0-9+/=_-]{32,}$/.test(v), `looks like a real secret: ${line.split("=")[0]}`);
    }
    assert.doesNotMatch(env, /neon\.tech|crok\.us\.com/);
  });
  it("postinst generates the secret without printing it and never overwrites settings", () => {
    const s = read("debian/postinst");
    assert.match(s, /if \[ ! -e \/etc\/crok\/crok\.env \]/);
    assert.match(s, /chmod 640 \/etc\/crok\/crok\.env/);
    assert.doesNotMatch(s, /echo[^\n]*\$secret/);
    assert.match(s, /unset secret/);
    assert.match(s, /env-secrets\.sh/);
    assert.match(s, /should_generate_secret BETTER_AUTH_SECRET/);
    assert.match(s, /should_generate_secret CRON_SECRET/);
  });
  it("systemd unit runs as crok on the bundled node, hardened, data in /var/lib/crok", () => {
    const u = read("systemd/crok.service");
    for (const want of ["User=crok", "EnvironmentFile=-/etc/crok/crok.env", "EnvironmentFile=-/etc/crok/env.d/*.env",
      "WorkingDirectory=/opt/crok/app",
      "ExecStart=/opt/crok/bin/crok-node /opt/crok/app/.output/server/index.mjs", "NoNewPrivileges=true",
      "ProtectSystem=strict", "ReadWritePaths=/var/lib/crok /var/log/crok",
      "TimeoutStopSec=60", "KillSignal=SIGTERM", "KillMode=control-group"]) assert.ok(u.includes(want), want);
    assert.match(read("debian/control.in"), /Recommends: systemd, poppler-utils, libheif-examples/);
    const w = read("systemd/crok-worker.service");
    for (const want of ["User=crok", "EnvironmentFile=-/etc/crok/crok.env", "EnvironmentFile=-/etc/crok/env.d/*.env",
      "ExecStart=/opt/crok/bin/crok-node --experimental-strip-types --no-warnings /opt/crok/app/scripts/crok-worker.mjs",
      "After=network-online.target postgresql.service crok.service",
      "TimeoutStopSec=60", "KillSignal=SIGTERM", "KillMode=control-group"]) assert.ok(w.includes(want), want);
    assert.match(read("build-deb.sh"), /crok-worker\.service/);
    assert.match(read("build-deb.sh"), /db-tune\.sh/);
    assert.match(read("debian/postinst"), /crok-worker\.service/);
    assert.match(read("debian/prerm"), /crok-worker\.service/);
  });
  it("purge keeps /var/lib/crok data", () => {
    assert.doesNotMatch(read("debian/postrm"), /rm -rf[^\n]*\/var\/lib\/crok/);
  });
  it("no signing keys in the repo; sign-deb refuses in-repo keys", () => {
    for (const f of files) assert.ok(!/\.(key|pem|sec|minisign)$/.test(f), f);
    for (const f of files) assert.doesNotMatch(readFileSync(f, "utf8"), /BEGIN [A-Z ]*PRIVATE KEY|untrusted comment: minisign encrypted secret key/);
    assert.match(read("sign-deb.sh"), /signing key must live outside the repo/);
    assert.match(readFileSync(join(root, ".gitignore"), "utf8"), /^\*\.key$/m);
  });
  it("bootstrap: root, supported OS, checksum before install", () => {
    const b = read("bootstrap.sh");
    assert.match(b, /debian:12\|debian:13\|ubuntu:24\.04/);
    assert.ok(b.indexOf("sha256sum -c") < b.indexOf("apt-get install -y -q \"$work/crok-install.deb\""));
  });
  it("the production build script stays the app build", () => {
    const p = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    assert.doesNotMatch(p.scripts.build, /packaging/);
    const vite = readFileSync(join(root, "vite.config.ts"), "utf8");
    assert.match(vite, /preset: process\.env\.NITRO_PRESET\?\.trim\(\) \|\| "node-server"/);
    assert.match(vite, /noExternals: \[\/\[\/\\\\\]node_modules\[\/\\\\\]tslib/);
    assert.match(vite, /crok:server-output-resolve/);
    assert.match(read("build-deb.sh"), /server-output-resolve\.mjs/);
  });
  it("phase 2: PG17 from PGDG with distro fallback, UTF8 cluster and database", () => {
    const d = read("lib/setup-db.sh");
    assert.match(d, /CROK_PG_VERSION:-17/);
    assert.match(d, /apt\.postgresql\.org\/pub\/repos\/apt/);
    assert.match(d, /signed-by=/);
    assert.match(d, /apt-get install -y -q postgresql >\/dev\/null/);
    assert.match(d, /--encoding=UTF8 --locale=C\.UTF-8/);
    assert.match(d, /-E UTF8 --locale=C\.UTF-8 -T template0 crok/);
    assert.doesNotMatch(d, /echo[^\n]*\$pw|echo[^\n]*\$url/);
  });
  it("phase 2: backup/restore keep the local dump and can dump a remote URL without printing it", () => {
    const b = read("lib/backup.sh");
    assert.match(b, /pg_dump" -p "\$PORT" -d crok -Fc/);
    assert.match(b, /crok_backup/);
    assert.match(b, /\/etc\/crok\/backup\.url/);
    assert.match(b, /--section=data --no-owner/);
    assert.doesNotMatch(b.split("\n").filter((line) => !line.trim().startsWith("#")).join("\n"), /enable-row-security/);
    assert.match(b, /pg_restore" -l/);
    assert.match(b, /chmod 600/);
    assert.match(b, /sha256sum/);
    assert.match(b, /PGPASSFILE/);
    assert.match(b, /PGSSLMODE/);
    assert.match(b, /--clean --if-exists/);
    assert.match(b, /Re-run with --yes/);
    const restoreFn = b.slice(b.indexOf("do_restore()"));
    assert.ok(restoreFn.indexOf("--label pre-restore") < restoreFn.indexOf("restore_database"), "safety backup before dropping");
    assert.match(b, /dropdb/);
    assert.match(b, /KEEP_MIN/);
    assert.doesNotMatch(b, /not a local database/);
    assert.doesNotMatch(b, /DATABASE_URL[^\n]*echo|echo[^\n]*DATABASE_URL\b(?! isn)/);
    assert.match(b, /stat -c %s/);
    assert.match(b, /wc -c/);
    assert.match(b, /backup_human_size/);
    assert.doesNotMatch(b, /\bdu\b/);
  });
  it("backup size is the file's bytes in MiB, and update can still split that line", () => {
    const dir = mkdtempSync(join(tmpdir(), "crok-backup-size-"));
    const file = join(dir, "crok-20261021-191100.dump");
    const small = join(dir, "small.dump");
    try {
      writeFileSync(file, Buffer.alloc(3281149));
      writeFileSync(small, Buffer.alloc(512));
      const r = spawnSync("sh", ["-c", `
set -eu
CROK_BACKUP_LIB=1
. "$1"
size=$(backup_human_size "$2")
printf '%s\\n' "$size"
out="$2 ($size)"
path=\${out%% (*}
[ "$path" = "$2" ] || { printf 'split failed: %s\\n' "$path" >&2; exit 1; }
printf '%s\\n' "$(backup_human_size "$3")"
stat() { return 1; }
printf '%s\\n' "$(backup_human_size "$2")"
`, "sh", join(pkg, "lib/backup.sh"), file, small], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(r.stdout.trim().split("\n"), ["3.1 MiB", "512 B", "3.1 MiB"]);
      const du = spawnSync("sh", ["-c", 'du -h "$1" | cut -f1', "sh", file], { encoding: "utf8" });
      assert.equal(du.status, 0, du.stderr);
      assert.notEqual(du.stdout.trim(), "3.1 MiB");
      const u = read("lib/update.sh");
      assert.match(u, /backup\.sh check/);
    assert.ok(u.indexOf("backup.sh check") < u.indexOf('backup --label "pre-update-'), "backup check before the pre-update dump");
    assert.match(u, /PRE_BACKUP=\$\{out%% \(\*\}/);
      assert.match(u, /echo "\$out"/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("remote DATABASE_URL becomes a pgpass line and shell assignments without printing the password", () => {
    const url = "postgresql://crok:s3cret%2Fpw@10.1.0.5:5432/crok?sslmode=verify-full&sslrootcert=/etc/crok/postgres-ca.crt";
    const t = pgTarget(url);
    assert.equal(t.host, "10.1.0.5");
    assert.equal(t.port, "5432");
    assert.equal(t.user, "crok");
    assert.equal(t.database, "crok");
    assert.equal(t.password, "s3cret/pw");
    assert.equal(t.sslmode, "verify-full");
    assert.equal(t.sslrootcert, "/etc/crok/postgres-ca.crt");
    assert.equal(t.pgpassLine, "10.1.0.5:5432:crok:crok:s3cret/pw\n");
    assert.equal(pgTarget("postgresql://crok:pw@10.1.0.5/crok").sslmode, "require");
    const colon = pgTarget("postgresql://crok:a%3Ab%5Cc@10.1.0.5:5432/crok");
    assert.equal(colon.pgpassLine, "10.1.0.5:5432:crok:crok:a\\:b\\\\c\n");
    assert.equal(shellQuote("a'b"), "'a'\\''b'");
    const dir = mkdtempSync(join(tmpdir(), "crok-pgpass-"));
    const dest = join(dir, "pgpass");
    const marker = join(dir, "pwned");
    const evil = `crok'; touch ${marker}; echo`;
    try {
      const r = spawnSync(process.execPath, [join(pkg, "lib/pgpass-from-url.mjs"), dest], {
        env: { ...process.env, DATABASE_URL: `postgresql://crok:s3cret%3Akeep@10.9.9.9:5432/${encodeURIComponent(evil).replaceAll("'", "%27")}?sslmode=require` },
        encoding: "utf8",
      });
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stdout + r.stderr, /s3cret/);
      assert.equal(statSync(dest).mode & 0o077, 0);
      const sh = spawnSync("sh", ["-c", 'eval "$1"; printf %s "$PGDATABASE"', "sh", r.stdout], { encoding: "utf8" });
      assert.equal(sh.status, 0, sh.stderr);
      assert.equal(sh.stdout, evil);
      assert.equal(existsSync(marker), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("phase 2: nightly timer, enabled by postinst, stopped on remove", () => {
    assert.match(read("systemd/crok-backup.timer"), /OnCalendar=\*-\*-\* 02:30:00/);
    assert.match(read("systemd/crok-backup.timer"), /Persistent=true/);
    assert.match(read("systemd/crok-backup.service"), /crok backup --prune/);
    assert.match(read("debian/postinst"), /enable --now crok-backup\.timer/);
    assert.match(read("debian/prerm"), /crok-backup\.timer/);
    assert.match(read("build-deb.sh"), /crok-backup\.timer/);
  });
  it("phase 2: upgrades back up before migrating and leave the running version up on failure", () => {
    const s = read("debian/postinst");
    const bk = s.indexOf("crok backup --label"), mg = s.indexOf("/opt/crok/bin/crok migrate"), rs = s.indexOf("try-restart");
    assert.ok(bk > 0 && bk < mg && mg < rs, "backup -> migrate -> restart");
    assert.match(s, /UPGRADE STOPPED: the pre-upgrade backup failed/);
    assert.match(s, /UPGRADE STOPPED: a database migration failed/);
    assert.match(s, /left in place/);
    assert.doesNotMatch(s, /systemctl stop crok/);
    const u = read("lib/update.sh");
    assert.ok(u.indexOf("migrate_from_deb") < u.indexOf("say \"Installing"), "migrate before install");
    assert.match(u, /was not restarted/);
  });

  it("phase 3: proxy supports internal, ACME and bring-your-own cert", () => {
    const s = read("lib/setup-proxy.sh");
    assert.match(s, /--tls/);
    assert.match(s, /internal\|acme\|file/);
    assert.match(s, /tls internal/);
    assert.match(s, /email %s/); // ACME account email in a new Caddyfile
    assert.match(s, /tls %s %s/); // bring-your-own cert + key, and the auto_https-off certificate file
    assert.match(s, /caddy validate --config "\$CADDYFILE" --adapter caddyfile/);
    assert.match(s, /\/etc\/caddy\/Caddyfile/);
    assert.match(s, /\/etc\/caddy\/crok\.d\/crok\.caddy/);
    assert.match(s, /Restored the previous Caddyfile/);
    assert.match(s, /auto_https off/);
    assert.match(s, /proxy\.conf/);
    assert.match(s, /BETTER_AUTH_URL/);
    assert.match(s, /reverse_proxy 127\.0\.0\.1:3000/);
    assert.match(s, /world-readable/);
    assert.match(s, /--lan/);
    assert.match(s, /request_header -X-CROK-Ingress/);
    assert.match(s, /header_up X-CROK-Ingress \{env\.CROK_INGRESS_SECRET\}/);
    assert.match(s, /0600/);
    assert.match(s, /192\.0\.2\.0\/24/);
    assert.match(s, /does not change the firewall/);
    assert.match(s, /--rotate-secret/);
    assert.match(s, /no-environ\.conf/);
    assert.match(s, /install_no_environ_dropin[\s\S]*reload_caddy_unit[\s\S]*systemctl restart caddy/);
    assert.doesNotMatch(s, /iptables|ufw|nft |firewall-cmd/);
    assert.doesNotMatch(s, /echo[^\n]*ingress_secret/);
    assert.doesNotMatch(s, /\bboss\b/i);
    assert.match(read("debian/prerm"), /no-environ\.conf/);
    assert.match(read("debian/prerm"), /compare-versions/);
    assert.match(read("debian/postrm"), /no-environ\.conf/);
    assert.match(read("debian/postinst"), /--install-caddy-dropin/);
    assert.match(read("bin/crok"), /--rotate-secret/);
  });
  it("phase 3: optional Cloudflare Tunnel; token never stored under /etc/crok", () => {
    const s = read("lib/setup-tunnel.sh");
    assert.match(s, /cloudflared/);
    assert.match(s, /pkg\.cloudflare\.com\/cloudflared/);
    assert.match(s, /signed-by=/);
    assert.match(s, /--token-file/);
    assert.match(s, /service install/);
    assert.match(s, /tunnel\.conf/);
    assert.match(s, /Token is held by cloudflared, not here/);
    assert.doesNotMatch(s, /printf[^\n]*\$token|echo[^\n]*\$token/);
    assert.doesNotMatch(s, /\bboss\b/i);
    assert.match(read("bin/crok"), /setup tunnel/);
    assert.match(read("build-deb.sh"), /setup-tunnel\.sh/);
  });
  it("phase 3: status reports HTTPS mode and tunnel; bootstrap wires the new flags", () => {
    const c = read("bin/crok");
    assert.match(c, /proxy\.conf/);
    assert.match(c, /TLS_MODE/);
    assert.match(c, /tunnel\.conf/);
    assert.match(c, /cloudflared/);
    const b = read("bootstrap.sh");
    assert.match(b, /--tls/);
    assert.match(b, /--email/);
    assert.match(b, /--cert/);
    assert.match(b, /--key/);
    assert.match(b, /--tunnel-token/);
    assert.match(b, /--tunnel-token-file/);
    assert.match(read("README.md"), /Phase 3: HTTPS/);
  });


  it("phase 4: setup interview CLI, token tables, public /setup wizard", () => {
    const c = read("bin/crok");
    assert.match(c, /setup interview/);
    assert.match(c, /crok-setup-interview\.mjs/);
    assert.match(c, /Setup:/);
    const script = readFileSync(join(root, "scripts/crok-setup-interview.mjs"), "utf8");
    assert.match(script, /crok-setup-token:/);
    assert.match(script, /SETUP_TOKEN_TTL_HOURS = 24/);
    assert.match(script, /\/setup\?token=/);
    assert.doesNotMatch(script, /\bboss\b/i);
    assert.match(read("build-deb.sh"), /crok-setup-interview\.mjs/);
    assert.match(read("bootstrap.sh"), /crok setup interview/);
    assert.match(read("debian/postinst"), /crok setup interview/);
    assert.match(read("README.md"), /Phase 4: setup interview/);
    const mig = readFileSync(join(root, "migrations/0070_setup_interview.sql"), "utf8");
    assert.match(mig, /crok_setup/);
    assert.match(mig, /crok_setup_token/);
    assert.match(mig, /token_hash/);
    const route = readFileSync(join(root, "src/routes/setup.tsx"), "utf8");
    assert.match(route, /createFileRoute\("\/setup"\)/);
    assert.match(route, /submitSetupOwner/);
    assert.doesNotMatch(route, /\bboss\b/i);
  });


  it("phase 8: demo from the installer", () => {
    const demo = read("lib/setup-demo.sh");
    assert.match(demo, /set_env CROK_DEMO_MODE 1/);
    assert.match(demo, /demoRefusal\(process\.env\)/, "uses the app's own guard");
    assert.match(demo, /real user/, "refuses a database with real users");
    assert.match(demo, /systemctl disable --now crok-cron-price-cutover\.timer crok-cron-pid-step\.timer/);
    assert.match(demo, /systemctl enable crok-demo-reset\.timer/);
    const svc = read("systemd/crok-demo-reset.service");
    assert.match(svc, /^ConditionPathExists=\/etc\/crok\/demo\.conf$/m);
    assert.match(svc, /^User=crok$/m);
    assert.match(svc, /scripts\/demo\/reset\.mjs/);
    assert.match(svc, /^ExecStopPost=\+\/bin\/systemctl start crok\.service$/m);
    assert.match(svc, /systemctl stop crok-worker\.service/);
    assert.match(svc, /systemctl start crok-worker\.service/);
    assert.match(read("systemd/crok-demo-reset.timer"), /OnCalendar=\*-\*-\* 03:30:00 America\/New_York/);
    const build = read("build-deb.sh");
    assert.match(build, /scripts\/demo\/\{reset,seed\}\.mjs/);
    assert.match(build, /src\/lib\/demo\/demo-core\.ts/);
    assert.match(build, /crok-demo-reset\.timer/);
    assert.match(read("bootstrap.sh"), /--demo\) demo=1/);
    assert.match(read("bin/crok"), /demo\) shift; sh "\$LIB\/setup-demo\.sh"/);
    const cli = read("bin/crok");
    assert.match(cli, /crok mail test --to ADDR/);
    assert.match(cli, /crok-mail-test\.mjs/);
    assert.ok(cli.indexOf("*) load_env ;;") < cli.indexOf("\n  mail)"), "mail test runs after crok.env and env.d are loaded");
    assert.match(read("build-deb.sh"), /crok-mail-test\.mjs/);
    assert.match(read("debian/postinst"), /if \[ -r \/etc\/crok\/demo\.conf \]/);
  });

  it("deploy gate accepts only status or a signed deploy, and --deb --yes reinstalls", () => {
    const g = read("lib/deploy-gate.sh");
    assert.match(g, /SSH_ORIGINAL_COMMAND/);
    assert.match(g, /\^status\$/);
    assert.match(g, /\^deploy \[0-9a-f\]\{64\} \[A-Za-z0-9\+\/=\]\+\$/);
    assert.match(g, /400 \* 1024 \* 1024/);
    assert.match(g, /gpgv --keyring/);
    assert.match(g, /!= crok/);
    assert.match(g, /\/usr\/share\/crok\/crok-release\.asc/);
    assert.match(g, /\/var\/lib\/crok\/incoming\/crok\.deb/);
    assert.match(g, /sudo -n \/opt\/crok\/lib\/deploy-apply\.sh/);
    assert.match(g, /sudo -n \/usr\/bin\/crok status/);
    assert.match(g, /exit 2/);
    assert.doesNotMatch(g, /eval |sh -c/);
    const pub = read("crok-release.asc");
    assert.match(pub, /BEGIN PGP PUBLIC KEY BLOCK/);
    assert.doesNotMatch(pub, /PRIVATE KEY/);
    assert.match(read("lib/load-env.sh"), /CROK_DB_CA/);
    assert.match(read("lib/load-env.sh"), /\/etc\/crok\/postgres-ca\.crt/);
    assert.match(read("lib/backup.sh"), /\/etc\/crok\/postgres-ca\.crt/);
    assert.match(read("debian/postinst"), /\/etc\/crok\/env\.d/);
    assert.match(read("build-deb.sh"), /crok-release\.asc/);
    assert.match(read("build-deb.sh"), /load-env\.sh/);
    const a = read("lib/deploy-apply.sh");
    assert.match(a, /\/var\/lib\/crok\/incoming\/crok\.deb/);
    assert.match(a, /crok update --deb/);
    assert.match(a, /--yes/);
    assert.match(a, /takes no arguments/);
    const u = read("lib/update.sh");
    assert.match(u, /--deb\) deb=/);
    assert.match(u, /--yes\|-y\) yes=1/);
    assert.match(u, /FORCE_REINSTALL/);
    assert.match(u, /--reinstall/);
    assert.match(u, /because --deb and --yes were given/);
    assert.match(read("build-deb.sh"), /deploy-apply\.sh/);
    assert.match(read("build-deb.sh"), /deploy-gate\.sh/);
    assert.match(read("build-deb.sh"), /pgpass-from-url\.mjs/);
    assert.match(read("debian/postinst"), /\/var\/lib\/crok\/incoming/);
    assert.match(read("build-deb.sh"), /0\.1\.0~\$\(date -u \+%Y%m%d%H%M%S\)\+g/);
    const wf = readFileSync(join(root, ".github/workflows/deploy-self-host.yml"), "utf8");
    const ssh = readFileSync(join(root, ".github/workflows/ssh-deploy.sh"), "utf8");
    assert.match(wf, /CROK_SELF_HOST_DEPLOY/);
    assert.doesNotMatch(wf, /^concurrency:/m);
    assert.match(wf, /runs-on: \[self-hosted, crok-prod\]/);
    assert.match(wf, /target: \[crok-staging, crok-staging-2\]/);
    assert.match(wf, /runs-on: \[self-hosted, "\$\{\{ matrix\.target \}\}"\]/);
    assert.match(wf, /environment: production/);
    assert.match(wf, /matrix\.target == 'crok-staging-2' && 'staging-2' \|\| 'staging'/);
    assert.match(wf, /refs\/heads\/main/);
    assert.match(wf, /CROK_SELF_HOST_DEPLOY_STAGING/);
    assert.match(wf, /deploy_production == 'true'/);
    assert.match(wf, /SSH_HOST: crok-prod/);
    assert.match(wf, /SSH_HOST: \$\{\{ matrix\.target \}\}/);
    assert.match(wf, /group: deploy-self-host-prod\n\s+cancel-in-progress: false/);
    assert.match(wf, /group: deploy-self-host-\$\{\{ matrix\.target \}\}\n\s+cancel-in-progress: false/);
    assert.match(wf, /options:\n\s+- staging\n\s+- staging-2\n\s+- both\n\s+- prod\n\s+default: both/);
    assert.match(wf, /CROK_DEPLOY_KNOWN_HOSTS/);
    assert.match(wf, /retention-days: 14/);
    assert.match(wf, /CROK_RELEASE_GPG_KEY/);
    assert.match(wf, /gpg --batch --pinentry-mode loopback --yes --armor --detach-sign/);
    assert.doesNotMatch(wf, /crok-deploy/);
    const build = wf.slice(wf.indexOf("  build:"), wf.indexOf("  deploy-production:"));
    assert.match(build, /upload-artifact@v4/);
    assert.match(build, /name: crok-deb/);
    assert.doesNotMatch(build, /strategy:|concurrency:/);
    const prod = wf.slice(wf.indexOf("  deploy-production:"), wf.indexOf("  deploy-staging:"));
    const staging = wf.slice(wf.indexOf("  deploy-staging:"));
    assert.match(prod, /github\.event_name == 'workflow_dispatch'/);
    assert.doesNotMatch(prod, /workflow_run/);
    assert.match(prod, /pre-update dump/);
    assert.match(staging, /pre-update dump/);
    assert.match(prod, /download-artifact@v4/);
    assert.match(staging, /download-artifact@v4/);
    assert.match(prod, /name: crok-deb/);
    assert.match(staging, /name: crok-deb/);
    assert.doesNotMatch(prod, /matrix:/);
    assert.match(staging, /fail-fast: false/);
    assert.match(ssh, /StrictHostKeyChecking=yes/);
    assert.match(ssh, /deploy \$sha \$sig/);
    assert.match(ssh, /crok-prod\|crok-staging\|crok-staging-2/);
    assert.doesNotMatch(ssh, /StrictHostKeyChecking=no|vercel pull|VERCEL_TOKEN/);
    assert.doesNotMatch(wf, /StrictHostKeyChecking=no|vercel pull|VERCEL_TOKEN|vercel/i);
    assert.equal(existsSync(join(root, ".github/workflows/deploy.yml")), false);
    assert.equal(existsSync(join(root, ".github/workflows/neon-preview-cleanup.yml")), false);
    assert.equal(existsSync(join(root, "vercel.json")), false);
  });

  it("picks staging targets from the dispatch input and keeps a CI run off production", () => {
    const wf = readFileSync(join(root, ".github/workflows/deploy-self-host.yml"), "utf8");
    const start = wf.indexOf("# BEGIN deploy targets\n");
    const end = wf.indexOf("# END deploy targets\n");
    assert.ok(start > 0 && end > start);
    const body = wf.slice(start, end);
    const choose = (event, target, extra = {}) => {
      const dir = mkdtempSync(join(tmpdir(), "crok-deploy-plan-"));
      const out = join(dir, "github_output");
      try {
        const res = spawnSync("bash", ["-c", body], {
          env: {
            PATH: process.env.PATH,
            EVENT_NAME: event,
            TARGET: target,
            GITHUB_OUTPUT: out,
            STAGING_FLAG: extra.staging ?? "",
            SHA_INPUT: extra.sha ?? "",
          },
          encoding: "utf8",
        });
        const text = existsSync(out) ? readFileSync(out, "utf8") : "";
        return { status: res.status, stderr: res.stderr, stdout: res.stdout, text };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const plan = (event, target, extra) => {
      const result = choose(event, target, extra);
      assert.equal(result.status, 0, result.stderr);
      const rows = Object.fromEntries(
        result.text
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const i = line.indexOf("=");
            return [line.slice(0, i), line.slice(i + 1)];
          }),
      );
      return {
        targets: JSON.parse(rows.staging_targets),
        exclude: JSON.parse(rows.staging_exclude),
        production: rows.deploy_production === "true",
      };
    };
    assert.deepEqual(plan("workflow_run", ""), {
      targets: [],
      exclude: [{ target: "none" }],
      production: false,
    });
    assert.deepEqual(plan("workflow_run", "prod", { staging: "true" }), {
      targets: ["crok-staging", "crok-staging-2"],
      exclude: [{ target: "none" }],
      production: false,
    });
    assert.equal(plan("workflow_run", "both", { staging: "TRUE" }).production, false);
    assert.equal(plan("workflow_run", "", { staging: "1" }).production, false);
    assert.deepEqual(plan("workflow_run", "", { staging: "1" }).targets, []);
    const missing = choose("workflow_dispatch", "both");
    assert.notEqual(missing.status, 0);
    assert.match(`${missing.stdout}\n${missing.stderr}`, /40-character commit/);
    const prodMissing = choose("workflow_dispatch", "prod", { sha: "abc" });
    assert.notEqual(prodMissing.status, 0);
    assert.deepEqual(plan("workflow_dispatch", "both", { sha }), {
      targets: ["crok-staging", "crok-staging-2"],
      exclude: [{ target: "none" }],
      production: true,
    });
    assert.deepEqual(plan("workflow_dispatch", "prod", { sha }), {
      targets: [],
      exclude: [{ target: "crok-staging" }, { target: "crok-staging-2" }],
      production: true,
    });
    assert.deepEqual(plan("workflow_dispatch", "staging"), {
      targets: ["crok-staging"],
      exclude: [{ target: "crok-staging-2" }],
      production: false,
    });
    assert.deepEqual(plan("workflow_dispatch", "staging-2"), {
      targets: ["crok-staging-2"],
      exclude: [{ target: "crok-staging" }],
      production: false,
    });
    const bad = choose("workflow_dispatch", "everywhere");
    assert.notEqual(bad.status, 0);
    assert.match(`${bad.stdout}\n${bad.stderr}`, /target must be staging, staging-2, both, or prod/);
  });

  it("build-deb uses umask 022 and refuses a private public or static file", () => {
    const sh = read("build-deb.sh");
    const umaskAt = sh.indexOf("\numask 022\n");
    const hereAt = sh.indexOf("\nhere=");
    assert.ok(umaskAt > 0 && umaskAt < hereAt, "umask 022 is set before the build");
    const built = sh.indexOf("dpkg-deb --root-owner-group");
    assert.ok(sh.lastIndexOf('refuse_private_public_files "$(dpkg-deb -c "$deb")"') > built);
    const start = sh.indexOf("# BEGIN refuse_private_public_files\n");
    const end = sh.indexOf("# END refuse_private_public_files\n");
    assert.ok(start >= 0 && end > start);
    const fn = sh.slice(start, end);
    const check = (listing) =>
      spawnSync("bash", ["-c", `${fn}\nrefuse_private_public_files "$1"`, "bash", listing], { encoding: "utf8" });
    const hidden = check("-rw------- root/root 10 2026-10-29 00:00 ./opt/crok/app/.output/public/app.js\n");
    assert.notEqual(hidden.status, 0);
    assert.match(hidden.stderr, /not world-readable/);
    assert.match(hidden.stderr, /\.output\/public\/app\.js/);
    const open = check(
      "-rw-r--r-- root/root 10 2026-10-29 00:00 ./opt/crok/app/.output/public/app.js\n" +
        "drwxr-xr-x root/root 0 2026-10-29 00:00 ./opt/crok/app/.output/public/\n",
    );
    assert.equal(open.status, 0, open.stderr);
    const server = check("-rw------- root/root 10 2026-10-29 00:00 ./opt/crok/app/.output/server/index.mjs\n");
    assert.equal(server.status, 0, server.stderr);
    const staticFile = check("-rw-r----- root/root 10 2026-10-29 00:00 ./opt/crok/app/.output/static/app.js\n");
    assert.notEqual(staticFile.status, 0);
    assert.match(staticFile.stderr, /\.output\/static\/app\.js/);
    const dir = check("drwxr-xr-- root/root 0 2026-10-29 00:00 ./opt/crok/app/.output/public/\n");
    assert.notEqual(dir.status, 0);
  });

  it("helper backup request is a path unit that runs only crok backup --label", () => {
    const script = read("lib/backup-request.sh");
    const crokLines = script.split("\n").map((line) => line.trim()).filter((line) => line.includes("crok backup"));
    assert.deepEqual(crokLines, ['if /opt/crok/bin/crok backup --label "$base"; then']);
    assert.doesNotMatch(script, /\b(restore|prune|sudo|deploy)\b/i);
    assert.match(read("systemd/crok-backup-request.service"), /^ExecStart=\/opt\/crok\/lib\/backup-request\.sh$/m);
    assert.match(read("systemd/crok-backup-request.path"), /^Unit=crok-backup-request\.service$/m);
    assert.match(read("debian/postinst"), /\/var\/lib\/crok\/backup-requests/);
    assert.match(read("debian/postinst"), /crok-backup-request\.path/);
    assert.match(read("debian/prerm"), /crok-backup-request\.path/);
    assert.match(read("build-deb.sh"), /backup-request\.sh/);
    assert.match(read("build-deb.sh"), /crok-backup-request\.path/);
    assert.match(read("lib/setup-demo.sh"), /crok-backup-request\.path/);
    assert.match(read("README.md"), /mode 750, owner `crok:crok`/);
  });
});

describe("one crok restart per crok update", () => {
  const linux = process.platform === "linux";
  function restartBlock() {
    const s = readFileSync(join(root, "packaging/debian/postinst"), "utf8");
    const i = s.indexOf('if [ -d /run/systemd/system ]; then\n  if [ -n "$2" ]; then');
    assert.ok(i > 0, "postinst service block");
    const j = s.indexOf("\nfi\n", s.indexOf("systemctl start crok-worker.service", i)) + 4;
    return s.slice(i, j);
  }
  function runBlock(args, env) {
    const dir = mkdtempSync(join(tmpdir(), "crok-postinst-restart-"));
    try {
      const bin = join(dir, "bin");
      spawnSync("mkdir", ["-p", bin, join(dir, "systemd")]);
      const log = join(dir, "systemctl.log");
      writeFileSync(join(bin, "systemctl"), `#!/bin/sh\necho "systemctl $*" >> ${JSON.stringify(log)}\n`, { mode: 0o755 });
      const script = "set -e\n" + restartBlock().replace("[ -d /run/systemd/system ]", `[ -d ${JSON.stringify(join(dir, "systemd"))} ]`);
      const r = spawnSync("sh", ["-c", script, "postinst", ...args], {
        env: { PATH: `${bin}:${process.env.PATH}`, ...env },
        encoding: "utf8",
      });
      assert.equal(r.status, 0, r.stderr);
      return existsSync(log) ? readFileSync(log, "utf8") : "";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("postinst leaves the crok restart to crok update, and still restarts it on a plain upgrade", { skip: !linux }, () => {
    const owned = runBlock(["configure", "0.1.0~old"], { CROK_UPDATE_OWNS_RESTART: "1" });
    assert.doesNotMatch(owned, /try-restart crok\.service/);
    assert.match(owned, /try-restart crok-worker\.service/);
    const plain = runBlock(["configure", "0.1.0~old"], {});
    assert.match(plain, /try-restart crok\.service/);
    assert.match(plain, /try-restart crok-worker\.service/);
    const fresh = runBlock(["configure"], { CROK_UPDATE_OWNS_RESTART: "1" });
    assert.match(fresh, /start crok\.service/);
  });

  it("crok update tells postinst it owns the restart and restarts crok once afterwards", () => {
    const u = readFileSync(join(root, "packaging/lib/update.sh"), "utf8");
    const apt = u.slice(u.indexOf("apt_install() {"), u.indexOf("apt-get install", u.indexOf("apt_install() {")));
    assert.match(apt, /CROK_UPDATE_OWNS_RESTART=1/);
    const after = u.slice(u.indexOf('deploy_step install ok'));
    assert.match(after, /systemctl restart crok/);
  });
});
