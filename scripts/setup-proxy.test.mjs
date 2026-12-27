import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(repo, "packaging/lib/setup-proxy.sh");
const caddyBin = spawnSync("sh", ["-c", "command -v caddy"], { encoding: "utf8" }).stdout.trim();

function scratch() {
  return mkdtempSync(join(tmpdir(), "crok-proxy-"));
}

function stubBin(dir, fail) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const stub = join(bin, "caddy");
  const flag = fail ? "1" : "0";
  writeFileSync(
    stub,
    `#!/bin/sh
printf '%s\\n' "$*" >> '${join(dir, "caddy-args")}'
if [ -n "\${CROK_INGRESS_SECRET:-}" ]; then
  printf '%s\\n' "$CROK_INGRESS_SECRET" >&2
fi
if [ "${flag}" = 1 ]; then
  echo "stub validate failed" >&2
  exit 1
fi
exit 0
`,
  );
  chmodSync(stub, 0o755);
  return bin;
}

function run(dir, args, { fail = false, bin } = {}) {
  const pathBin = bin || stubBin(dir, fail);
  return spawnSync("sh", [script, ...args], {
    encoding: "utf8",
    env: {
      PATH: `${pathBin}:${process.env.PATH}`,
      HOME: process.env.HOME || "/tmp",
      LANG: "C",
      LC_ALL: "C",
      CROK_PROXY_ROOT: dir,
    },
  });
}

function caddyPath(dir) {
  return join(dir, "etc/caddy/Caddyfile");
}

function sitePath(dir) {
  return join(dir, "etc/caddy/crok.d/crok.caddy");
}

function importLine(dir) {
  return `import ${sitePath(dir)}`;
}

function writeCaddy(dir, text) {
  const folder = join(dir, "etc/caddy");
  mkdirSync(folder, { recursive: true });
  writeFileSync(caddyPath(dir), text);
}

function backups(dir) {
  return readdirSync(join(dir, "etc/caddy")).filter((name) => name.startsWith("Caddyfile.bak."));
}

function dropinPath(dir) {
  return join(dir, "etc/systemd/system/caddy.service.d/no-environ.conf");
}

// Debian's caddy package unit. ExecStart matches the packaged service;
// LimitNPROC is the Debian addition.
const debianUnit = `[Unit]
Description=Caddy
Documentation=https://caddyserver.com/docs/
After=network.target network-online.target
Requires=network-online.target

[Service]
Type=notify
User=caddy
Group=caddy
ExecStart=/usr/bin/caddy run --environ --config /etc/caddy/Caddyfile
ExecReload=/usr/bin/caddy reload --config /etc/caddy/Caddyfile --force
TimeoutStopSec=5s
LimitNOFILE=1048576
LimitNPROC=512
PrivateTmp=true
ProtectSystem=full
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
`;

function plantUnit(dir, rel, text) {
  const file = join(dir, rel);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
}

const foreignSite = `{
	admin off
	auto_https off
}
https://192.0.2.10:8443 {
	tls /etc/caddy/certs/site.crt /etc/caddy/certs/site.key
	respond "foreign-site"
}
`;

function assertOk(result, label) {
  assert.equal(result.status, 0, `${label}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
}

test("foreign Caddyfile is kept byte-for-byte except one import line", () => {
  const dir = scratch();
  const foreign = foreignSite;
  writeCaddy(dir, foreign);
  mkdirSync(join(dir, "etc/crok/env.d"), { recursive: true });
  const ingress = "# kept\nCROK_ACCESS_AUD=test-aud\nCROK_INGRESS_SECRET=fixture-ingress-value\n";
  const ingressPath = join(dir, "etc/crok/env.d/ingress.env");
  writeFileSync(ingressPath, ingress, { mode: 0o600 });
  const envPath = join(dir, "etc/crok/crok.env");
  const envBefore = "BETTER_AUTH_URL=https://shop.example\nCROK_PUBLIC_URL=https://shop.example\n";
  writeFileSync(envPath, envBefore);

  try {
    const first = run(dir, ["--lan", "--hostname", "192.0.2.11", "--tls", "internal"]);
    assertOk(first, "first lan run");
    assert.equal(readFileSync(caddyPath(dir), "utf8"), `${foreign}${importLine(dir)}\n`);
    assert.equal(backups(dir).length, 1);
    assert.equal(readFileSync(join(dir, "etc/caddy", backups(dir)[0]), "utf8"), foreign);
    const site = readFileSync(sitePath(dir), "utf8");
    assert.match(site, /^# Managed by crok setup proxy/m);
    assert.match(site, /https:\/\/:443 \{\n\tbind 192\.0\.2\.11\n\ttls .*\/internal\.crt .*\/internal\.key\n/);
    assert.doesNotMatch(site, /^\ttls internal$/m);
    assert.match(site, /request_header -X-CROK-Ingress/);
    assert.match(site, /header_up X-CROK-Ingress \{env\.CROK_INGRESS_SECRET\}/);
    assert.match(site, /reverse_proxy 127\.0\.0\.1:3000/);
    assert.doesNotMatch(site, /fixture-ingress-value/);
    assert.doesNotMatch(`${first.stdout}${first.stderr}`, /fixture-ingress-value/);
    assert.equal(readFileSync(ingressPath, "utf8"), ingress);
    assert.equal(statSync(ingressPath).mode & 0o777, 0o600);
    assert.equal(readFileSync(envPath, "utf8"), envBefore);
    const conf = readFileSync(join(dir, "etc/crok/proxy.conf"), "utf8");
    assert.match(conf, /^BIND=lan$/m);
    assert.match(conf, /^TLS_MODE=internal$/m);
    assert.match(conf, /^HOSTNAME=192\.0\.2\.11$/m);
    const keyMode = statSync(join(dir, "etc/caddy/crok.d/internal.key")).mode & 0o777;
    assert.equal(keyMode & 0o004, 0, "internal key is world-readable");
    const imports = readFileSync(caddyPath(dir), "utf8").split("\n").filter((line) => line.startsWith("import "));
    assert.deepEqual(imports, [importLine(dir)]);
    const dropin = readFileSync(dropinPath(dir), "utf8");
    assert.doesNotMatch(dropin, /--environ/);
    assert.match(dropin, /^ExecStart=$/m);
    assert.match(dropin, /^ExecStart=\/usr\/bin\/caddy run --config \/etc\/caddy\/Caddyfile$/m);
    assert.doesNotMatch(dropin, /fixture-ingress-value/);

    const second = run(dir, ["--lan", "--hostname", "192.0.2.11", "--tls", "internal"]);
    assertOk(second, "second lan run");
    assert.equal(readFileSync(caddyPath(dir), "utf8"), `${foreign}${importLine(dir)}\n`);
    assert.equal(backups(dir).length, 1);
    assert.equal(readFileSync(ingressPath, "utf8"), ingress);
    assert.equal(readFileSync(sitePath(dir), "utf8"), site);
    assert.equal(readFileSync(dropinPath(dir), "utf8"), dropin);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a Caddyfile with no trailing newline gains the import on its own line", () => {
  const dir = scratch();
  const original = "{\n\tadmin off\n}\nhttps://192.0.2.10:8443 {\n\trespond \"keep\"\n}";
  writeCaddy(dir, original);
  try {
    const result = run(dir, ["--hostname", "192.0.2.12", "--tls", "internal"]);
    assertOk(result, "no newline");
    assert.equal(readFileSync(caddyPath(dir), "utf8"), `${original}\n${importLine(dir)}\n`);
    assert.match(readFileSync(sitePath(dir), "utf8"), /\ttls internal\n/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fresh install writes a minimal Caddyfile and a second run does not change it", () => {
  const dir = scratch();
  try {
    const first = run(dir, ["--hostname", "192.0.2.20", "--tls", "internal"]);
    assertOk(first, "fresh");
    const expected = `{\n\tadmin localhost:2019\n\tskip_install_trust\n}\n${importLine(dir)}\n`;
    assert.equal(readFileSync(caddyPath(dir), "utf8"), expected);
    assert.equal(backups(dir).length, 0);
    const site = readFileSync(sitePath(dir), "utf8");
    assert.equal(
      site,
      `# Managed by crok setup proxy. Re-run it to change the name or TLS mode.
https://192.0.2.20 {
	tls internal
	encode gzip
	reverse_proxy 127.0.0.1:3000
}
`,
    );
    assert.match(readFileSync(join(dir, "etc/crok/crok.env"), "utf8"), /^BETTER_AUTH_URL=https:\/\/192\.0\.2\.20$/m);
    const second = run(dir, ["--hostname", "192.0.2.20", "--tls", "internal"]);
    assertOk(second, "fresh again");
    assert.equal(readFileSync(caddyPath(dir), "utf8"), expected);
    assert.equal(readFileSync(sitePath(dir), "utf8"), site);
    assert.equal(backups(dir).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an old crok-managed Caddyfile moves to the site file", () => {
  const dir = scratch();
  const old = `# Managed by crok setup proxy. Re-run it to change the name or TLS mode.
{
	admin localhost:2019
	skip_install_trust
}
https://192.0.2.9 {
	tls internal
	encode gzip
	reverse_proxy 127.0.0.1:3000
}
`;
  writeCaddy(dir, old);
  try {
    const first = run(dir, ["--hostname", "192.0.2.11", "--tls", "internal"]);
    assertOk(first, "migrate");
    const next = readFileSync(caddyPath(dir), "utf8");
    assert.equal(next, `{\n\tadmin localhost:2019\n\tskip_install_trust\n}\n${importLine(dir)}\n`);
    assert.doesNotMatch(next, /reverse_proxy/);
    assert.doesNotMatch(next, /^# Managed by crok setup proxy/);
    assert.equal(backups(dir).length, 1);
    assert.equal(readFileSync(join(dir, "etc/caddy", backups(dir)[0]), "utf8"), old);
    const site = readFileSync(sitePath(dir), "utf8");
    assert.match(site, /https:\/\/192\.0\.2\.11 \{/);
    assert.match(site, /\ttls internal\n/);
    assert.match(site, /reverse_proxy 127\.0\.0\.1:3000/);
    const second = run(dir, ["--hostname", "192.0.2.11", "--tls", "internal"]);
    assertOk(second, "migrate again");
    assert.equal(readFileSync(caddyPath(dir), "utf8"), next);
    assert.equal(backups(dir).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed caddy validate restores the previous Caddyfile", () => {
  const dir = scratch();
  const original = "{\n\tadmin off\n}\n# KEEP-192.0.2.10-BYTES\nhttps://192.0.2.10:8443 {\n\trespond \"keep\"\n}\n";
  writeCaddy(dir, original);
  try {
    const result = run(dir, ["--hostname", "192.0.2.11", "--tls", "internal"], { fail: true });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Restored the previous Caddyfile/);
    assert.equal(readFileSync(caddyPath(dir), "utf8"), original);
    assert.equal(existsSync(sitePath(dir)), false);
    assert.equal(backups(dir).length, 1);
    assert.equal(readFileSync(join(dir, "etc/caddy", backups(dir)[0]), "utf8"), original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("auto_https off refuses ACME and does not edit the Caddyfile", () => {
  const dir = scratch();
  const original = "{\n\tadmin off\n\tauto_https off\n}\nhttps://192.0.2.10:8443 {\n\trespond \"keep\"\n}\n";
  writeCaddy(dir, original);
  try {
    const result = run(dir, ["--hostname", "shop.example", "--tls", "acme", "--email", "ops@example.com"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /auto_https off/);
    assert.match(result.stderr, /will not change that global option/);
    assert.equal(readFileSync(caddyPath(dir), "utf8"), original);
    assert.equal(backups(dir).length, 0);
    assert.equal(existsSync(sitePath(dir)), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("auto_https disable_certs refuses ACME; a comment or a nested block does not", () => {
  const dir = scratch();
  const blocked = "{\n\tauto_https disable_certs\n}\nhttps://192.0.2.10:8443 {\n\trespond \"keep\"\n}\n";
  writeCaddy(dir, blocked);
  try {
    const refused = run(dir, ["--hostname", "shop.example", "--tls", "acme", "--email", "ops@example.com"]);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /auto_https disable_certs/);
    assert.equal(readFileSync(caddyPath(dir), "utf8"), blocked);
    assert.equal(backups(dir).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const nestedDir = scratch();
  const nested = `{
	servers {
		auto_https off
	}
	email ops@example.com
}
https://192.0.2.10:8443 {
	respond "keep"
}
`;
  writeCaddy(nestedDir, nested);
  try {
    const ok = run(nestedDir, ["--hostname", "shop.example", "--tls", "acme", "--email", "ops@example.com"]);
    assertOk(ok, "nested");
    assert.equal(readFileSync(caddyPath(nestedDir), "utf8"), `${nested}${importLine(nestedDir)}\n`);
    assert.doesNotMatch(readFileSync(caddyPath(nestedDir), "utf8"), /admin localhost:2019/);
    assert.match(readFileSync(sitePath(nestedDir), "utf8"), /\ttls ops@example.com\n/);
    assert.doesNotMatch(readFileSync(sitePath(nestedDir), "utf8"), /http:\/\/shop\.example/);
  } finally {
    rmSync(nestedDir, { recursive: true, force: true });
  }

  const commentDir = scratch();
  const commented = `{
	# auto_https off
	email ops@example.com
}
https://192.0.2.10:8443 {
	respond "keep"
}
`;
  writeCaddy(commentDir, commented);
  try {
    const ok = run(commentDir, ["--hostname", "shop.example", "--tls", "acme", "--email", "ops@example.com"]);
    assertOk(ok, "comment");
    assert.equal(readFileSync(caddyPath(commentDir), "utf8"), `${commented}${importLine(commentDir)}\n`);
  } finally {
    rmSync(commentDir, { recursive: true, force: true });
  }

  const redirectDir = scratch();
  const redirects = "{\n\tauto_https disable_redirects\n}\nhttps://192.0.2.10:8443 {\n\trespond \"keep\"\n}\n";
  writeCaddy(redirectDir, redirects);
  try {
    const ok = run(redirectDir, ["--hostname", "shop.example", "--tls", "acme", "--email", "ops@example.com"]);
    assertOk(ok, "disable_redirects");
    assert.equal(readFileSync(caddyPath(redirectDir), "utf8"), `${redirects}${importLine(redirectDir)}\n`);
  } finally {
    rmSync(redirectDir, { recursive: true, force: true });
  }
});

test("auto_https off with an internal DNS name uses a certificate file", () => {
  const dir = scratch();
  const original = "{\n\tauto_https off\n}\nhttps://192.0.2.10:8443 {\n\trespond \"keep\"\n}\n";
  writeCaddy(dir, original);
  try {
    const result = run(dir, ["--hostname", "shop.example", "--tls", "internal"]);
    assertOk(result, "dns internal");
    assert.equal(readFileSync(caddyPath(dir), "utf8"), `${original}${importLine(dir)}\n`);
    const site = readFileSync(sitePath(dir), "utf8");
    assert.match(site, /https:\/\/shop\.example \{\n\ttls .*\/internal\.crt .*\/internal\.key\n/);
    assert.match(site, /http:\/\/shop\.example \{\n\tredir https:\/\/shop\.example\{uri\}\n/);
    const san = spawnSync("openssl", ["x509", "-in", join(dir, "etc/caddy/crok.d/internal.crt"), "-noout", "-ext", "subjectAltName"], { encoding: "utf8" });
    assert.equal(san.status, 0, san.stderr);
    assert.match(san.stdout, /DNS:shop\.example/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Debian caddy unit loses only the environment flag", () => {
  const dir = scratch();
  plantUnit(dir, "lib/systemd/system/caddy.service", debianUnit);
  const override = `[Service]
# ExecStart=/usr/bin/caddy run --environ --config /etc/caddy/Caddyfile
ExecStart=
ExecStart=/usr/bin/caddy run --config /etc/caddy/Caddyfile --environ --adapter caddyfile
`;
  plantUnit(dir, "etc/systemd/system/caddy.service.d/override.conf", override);
  writeCaddy(dir, foreignSite);
  try {
    const result = run(dir, ["--hostname", "192.0.2.11", "--tls", "internal"]);
    assertOk(result, "debian unit");
    const dropin = readFileSync(dropinPath(dir), "utf8");
    assert.doesNotMatch(dropin, /--environ/);
    assert.match(dropin, /^ExecStart=$/m);
    assert.match(dropin, /^ExecStart=\/usr\/bin\/caddy run --config \/etc\/caddy\/Caddyfile --adapter caddyfile$/m);
    assert.match(readFileSync(caddyPath(dir), "utf8"), /192\.0\.2\.10:8443/);
    assert.match(readFileSync(caddyPath(dir), "utf8"), /admin off/);
    assert.match(readFileSync(caddyPath(dir), "utf8"), /auto_https off/);
    const again = run(dir, ["--hostname", "192.0.2.11", "--tls", "internal"]);
    assertOk(again, "debian unit again");
    assert.equal(readFileSync(dropinPath(dir), "utf8"), dropin);
    const removed = run(dir, ["--remove-dropin"]);
    assertOk(removed, "remove drop-in");
    assert.equal(existsSync(dropinPath(dir)), false);
    assert.match(readFileSync(caddyPath(dir), "utf8"), /192\.0\.2\.10:8443/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a unit under /usr/lib is used when /lib has none", () => {
  const dir = scratch();
  const unit = debianUnit.replace(
    "ExecStart=/usr/bin/caddy run --environ --config /etc/caddy/Caddyfile",
    "ExecStart=/usr/bin/caddy run --environ --config /etc/caddy/Caddyfile --watch",
  );
  plantUnit(dir, "usr/lib/systemd/system/caddy.service", unit);
  writeCaddy(dir, foreignSite);
  try {
    const result = run(dir, ["--hostname", "192.0.2.11", "--tls", "internal"]);
    assertOk(result, "usr lib unit");
    const dropin = readFileSync(dropinPath(dir), "utf8");
    assert.doesNotMatch(dropin, /--environ/);
    assert.match(dropin, /^ExecStart=\/usr\/bin\/caddy run --config \/etc\/caddy\/Caddyfile --watch$/m);
    assert.match(readFileSync(caddyPath(dir), "utf8"), /auto_https off/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rotate replaces the ingress value and leaves other caddy sites", () => {
  const dir = scratch();
  plantUnit(dir, "lib/systemd/system/caddy.service", debianUnit);
  writeCaddy(dir, foreignSite);
  mkdirSync(join(dir, "etc/crok/env.d"), { recursive: true });
  const old = "fixture-ingress-value";
  const ingressPath = join(dir, "etc/crok/env.d/ingress.env");
  writeFileSync(ingressPath, `# kept\nCROK_ACCESS_AUD=test-aud\nCROK_INGRESS_SECRET=${old}\n`, { mode: 0o600 });
  const envPath = join(dir, "etc/crok/crok.env");
  const envBefore = "BETTER_AUTH_URL=https://shop.example\nCROK_PUBLIC_URL=https://shop.example\n";
  writeFileSync(envPath, envBefore);
  try {
    const first = run(dir, ["--lan", "--hostname", "192.0.2.11", "--tls", "internal"]);
    assertOk(first, "lan before rotate");
    const caddyAfter = readFileSync(caddyPath(dir), "utf8");
    const siteAfter = readFileSync(sitePath(dir), "utf8");
    assert.match(caddyAfter, /192\.0\.2\.10:8443/);
    assert.match(caddyAfter, /admin off/);
    assert.match(caddyAfter, /auto_https off/);
    assert.equal(readFileSync(ingressPath, "utf8").includes(old), true);

    const rotated = run(dir, ["--rotate-secret"]);
    assertOk(rotated, "rotate");
    const body = readFileSync(ingressPath, "utf8");
    assert.match(body, /^# kept$/m);
    assert.match(body, /^CROK_ACCESS_AUD=test-aud$/m);
    const match = body.match(/^CROK_INGRESS_SECRET=(.*)$/m);
    assert.ok(match, body);
    assert.notEqual(match[1], old);
    assert.match(match[1], /^[0-9a-f]{64}$/);
    assert.equal(statSync(ingressPath).mode & 0o777, 0o600);
    const out = `${first.stdout}${first.stderr}${rotated.stdout}${rotated.stderr}`;
    assert.doesNotMatch(out, new RegExp(old.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.doesNotMatch(out, new RegExp(match[1]));
    assert.match(rotated.stdout, /Restart crok/);
    assert.equal(readFileSync(caddyPath(dir), "utf8"), caddyAfter);
    assert.equal(readFileSync(sitePath(dir), "utf8"), siteAfter);
    assert.equal(readFileSync(envPath, "utf8"), envBefore);
    const dropin = readFileSync(dropinPath(dir), "utf8");
    assert.doesNotMatch(dropin, /--environ/);
    assert.doesNotMatch(dropin, new RegExp(match[1]));
    const ingressDrop = readFileSync(join(dir, "etc/systemd/system/caddy.service.d/crok-ingress.conf"), "utf8");
    assert.match(ingressDrop, /EnvironmentFile=-/);
    assert.doesNotMatch(ingressDrop, new RegExp(match[1]));
    assert.doesNotMatch(readFileSync(caddyPath(dir), "utf8"), new RegExp(match[1]));

    const again = run(dir, ["--rotate-secret"]);
    assertOk(again, "rotate again");
    const next = readFileSync(ingressPath, "utf8").match(/^CROK_INGRESS_SECRET=(.*)$/m)[1];
    assert.notEqual(next, match[1]);
    assert.doesNotMatch(`${again.stdout}${again.stderr}`, new RegExp(next));
    assert.doesNotMatch(`${again.stdout}${again.stderr}`, new RegExp(match[1]));
    assert.equal(readFileSync(caddyPath(dir), "utf8"), caddyAfter);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed rotate restores the ingress value and does not print it", () => {
  const dir = scratch();
  writeCaddy(dir, foreignSite);
  mkdirSync(join(dir, "etc/crok/env.d"), { recursive: true });
  const old = "fixture-ingress-value";
  const ingress = `# kept\nCROK_ACCESS_AUD=test-aud\nCROK_INGRESS_SECRET=${old}\n`;
  const ingressPath = join(dir, "etc/crok/env.d/ingress.env");
  writeFileSync(ingressPath, ingress, { mode: 0o600 });
  try {
    const result = run(dir, ["--rotate-secret"], { fail: true });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Restored the previous ingress file/);
    assert.equal(readFileSync(ingressPath, "utf8"), ingress);
    assert.equal(readFileSync(caddyPath(dir), "utf8"), foreignSite);
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /fixture-ingress-value/);
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /[0-9a-f]{64}/);
    assert.equal(existsSync(dropinPath(dir)), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("auto_https off lan site completes a TLS handshake", { skip: !caddyBin && "caddy is not installed" }, async () => {
  const dir = scratch();
  const certDir = join(dir, "certs");
  mkdirSync(certDir);
  const crt = join(certDir, "site.crt");
  const key = join(certDir, "site.key");
  const made = spawnSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-sha256", "-days", "2", "-nodes",
    "-keyout", key, "-out", crt, "-subj", "/CN=192.0.2.10",
    "-addext", "subjectAltName=IP:192.0.2.10",
  ], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  chmodSync(key, 0o600);
  const foreign = `{
	admin off
	auto_https off
}
https://192.0.2.10:8443 {
	tls ${crt} ${key}
	respond "foreign-ok"
}
`;
  writeCaddy(dir, foreign);
  const work = join(dir, "run");
  mkdirSync(work);
  const log = join(work, "caddy.log");
  let child;
  try {
    const result = run(dir, ["--lan", "--hostname", "127.0.0.1", "--tls", "internal"], { bin: dirname(caddyBin) });
    assertOk(result, "real validate");
    assert.equal(readFileSync(caddyPath(dir), "utf8"), `${foreign}${importLine(dir)}\n`);
    const liveSite = readFileSync(sitePath(dir), "utf8").replace("https://:443 {", "https://:18443 {").replace("\tbind 127.0.0.1\n", "");
    const liveSitePath = join(work, "crok.caddy");
    writeFileSync(liveSitePath, liveSite);
    const liveMain = `{
	admin off
	auto_https off
}
https://192.0.2.10:18444 {
	tls ${crt} ${key}
	respond "foreign-ok"
}
import ${liveSitePath}
`;
    const liveMainPath = join(work, "Caddyfile");
    writeFileSync(liveMainPath, liveMain);
    const fd = openSync(log, "w");
    child = spawn(caddyBin, ["run", "--config", liveMainPath, "--adapter", "caddyfile"], { stdio: ["ignore", fd, fd] });
    const started = Date.now();
    let ready = false;
    while (Date.now() - started < 5000) {
      if (existsSync(log) && readFileSync(log, "utf8").includes("server running")) {
        ready = true;
        break;
      }
      if (child.exitCode != null) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(ready, true, readFileSync(log, "utf8"));
    const lan = spawnSync("curl", ["-sk", "--max-time", "3", "-o", join(work, "lan-body"), "-w", "%{http_code}", "https://127.0.0.1:18443/"], { encoding: "utf8" });
    assert.equal(lan.stdout, "502", `${lan.stderr}\n${readFileSync(log, "utf8")}`);
    const san = spawnSync("sh", ["-c", "echo | openssl s_client -connect 127.0.0.1:18443 2>/dev/null | openssl x509 -noout -ext subjectAltName"], { encoding: "utf8" });
    assert.match(san.stdout, /IP Address:127\.0\.0\.1/);
    const foreignHit = spawnSync("curl", ["-sk", "--max-time", "3", "--resolve", "192.0.2.10:18444:127.0.0.1", "https://192.0.2.10:18444/"], { encoding: "utf8" });
    assert.equal(foreignHit.stdout, "foreign-ok");
  } finally {
    if (child && child.exitCode == null) child.kill("SIGTERM");
    rmSync(dir, { recursive: true, force: true });
  }
});
