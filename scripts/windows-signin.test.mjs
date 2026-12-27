import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { windowsSigninCheck, windowsSigninMessage, WINDOWS_SIGNIN_PUBLIC } from "./windows-signin.mjs";

const root = join(import.meta.dirname, "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const planted = "planted-rdp-value-9f3a";
const signingKey = "ab".repeat(16);

function ssoEnv(extra = {}) {
  return {
    GUAC_URL: "https://windows.example.test/guacamole/",
    GUAC_JSON_SECRET: signingKey,
    ...extra,
  };
}

test("SSO without a username or password fails, and the value is never in the sentence", () => {
  const off = windowsSigninCheck({});
  assert.equal(off.ok, true);
  assert.equal(off.sso, false);

  const manual = windowsSigninCheck({ GUAC_URL: "https://windows.example.test/guacamole/" });
  assert.equal(manual.ok, true);
  assert.equal(manual.sso, false);

  for (const env of [
    ssoEnv(),
    ssoEnv({ GUAC_RDP_USERNAME: "winbench" }),
    ssoEnv({ GUAC_RDP_PASSWORD: planted }),
    ssoEnv({ GUAC_RDP_USERNAME: "winbench", GUAC_RDP_PASSWORD: "CHANGE_ME" }),
    ssoEnv({ GUAC_RDP_USERNAME: "  ", GUAC_RDP_PASSWORD: planted }),
  ]) {
    const bad = windowsSigninCheck(env);
    assert.equal(bad.ok, false, JSON.stringify(Object.keys(env)));
    assert.equal(bad.sso, true);
    assert.match(bad.detail, /connection 1/);
    assert.equal(bad.detail.includes(planted), false);
    assert.equal(bad.detail.includes(signingKey), false);
  }

  const ready = windowsSigninCheck(ssoEnv({ GUAC_RDP_USERNAME: "winbench", GUAC_RDP_PASSWORD: planted, GUAC_RDP_DOMAIN: "SHOP" }));
  assert.equal(ready.ok, true);
  assert.equal(ready.sso, true);
  assert.match(ready.detail, /Windows sign-in is configured/);
  assert.equal(ready.detail.includes(planted), false);
  assert.equal(ready.detail.includes("SHOP"), false);

  const named = windowsSigninMessage(true, ssoEnv({ GUAC_RDP_PASSWORD: planted }));
  assert.match(named, /GUAC_RDP_USERNAME/);
  assert.equal(named.includes(planted), false);
  const hidden = windowsSigninMessage(false, ssoEnv({ GUAC_RDP_PASSWORD: planted }));
  assert.equal(hidden, WINDOWS_SIGNIN_PUBLIC);
  assert.equal(hidden.includes("GUAC_RDP"), false);
  assert.equal(hidden.includes(planted), false);
});

test("the sign-in command prints names only and takes none of the value on argv", () => {
  const script = join(root, "scripts/windows-signin.mjs");
  const args = [script];
  assert.equal(args.join(" ").includes(planted), false);
  const src = read("scripts/windows-signin.mjs");
  assert.match(src, /process\.argv\[1\]/);
  assert.doesNotMatch(src, /process\.argv\.slice|process\.argv\[2\]/);
  assert.doesNotMatch(src, /console\.(log|info|warn|error)/);

  const missing = spawnSync(process.execPath, args, {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...ssoEnv({ GUAC_RDP_USERNAME: "winbench", GUAC_RDP_PASSWORD: "CHANGE_ME" }) },
  });
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stderr, /GUAC_RDP_PASSWORD/);
  assert.match(missing.stderr, /connection 1/);
  assert.equal(missing.stderr.includes(planted), false);
  assert.equal(missing.stdout.includes(planted), false);
  assert.equal(missing.stderr.includes("CHANGE_ME"), false);

  const ready = spawnSync(process.execPath, args, {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      ...ssoEnv({ GUAC_RDP_USERNAME: "winbench", GUAC_RDP_PASSWORD: planted, GUAC_RDP_DOMAIN: "SHOP" }),
    },
  });
  assert.equal(ready.status, 0, ready.stderr);
  assert.match(ready.stdout, /Windows sign-in is configured/);
  assert.equal(ready.stdout.includes(planted), false);
  assert.equal(ready.stderr.includes(planted), false);
  assert.equal(ready.stdout.includes("SHOP"), false);
});

test("doctor fails SSO with missing RDP credentials; Diagnostics shows Windows sign-in in red", () => {
  const doctor = read("scripts/crok-doctor.mjs");
  assert.match(doctor, /windowsSigninCheck/);
  assert.match(doctor, /process\.exit\(coverage\.fail \|\| !windows\.ok \|\| !office\.ok \|\| !scan\.ok \|\| math\.fail \|\| appRole\.fail \? 1 : exitCode\)/);
  const diagnostics = read("src/lib/diagnostics.ts");
  assert.match(diagnostics, /windowsSigninCheck/);
  assert.match(diagnostics, /id: "windows"/);
  assert.match(diagnostics, /label: "Windows sign-in"/);
  assert.match(diagnostics, /authMiddleware/);
  const ui = read("src/components/diagnostics-core.tsx");
  assert.match(ui, /s\.id === "windows" && !s\.ok/);
  assert.match(ui, /data-testid=\{s\.id === "windows" \? "windows-signin" : undefined\}/);
  assert.match(ui, /border-danger\/40 bg-danger\/10/);
  assert.match(ui, /text-danger/);

  // A URL with a username makes the office probe fail closed before any connection,
  // so this test does not wait on the office container. The Windows line is still the assertion.
  const installed = {
    PATH: process.env.PATH,
    CROK_INSTALL: "1",
    CROK_AUTH_MODE: "password",
    HOST: "127.0.0.1",
    PORT: "3000",
    BETTER_AUTH_URL: "https://crok.example.test",
    CROK_PUBLIC_URL: "https://crok.example.test",
    BETTER_AUTH_SECRET: "doctor-signing-value",
    DATABASE_URL: "configured",
    CRON_SECRET: "configured",
    CROK_DATA_DIR: "/var/lib/crok",
    CROK_BACKUP_DIR: "/var/lib/crok/backups",
    VITE_ONLYOFFICE_URL: "https://user:office-pass@127.0.0.1",
  };
  const doctorArgs = [join(root, "scripts/crok-doctor.mjs")];
  assert.equal(doctorArgs.join(" ").includes(planted), false);
  assert.equal(doctorArgs.join(" ").includes("office-pass"), false);
  const down = spawnSync(process.execPath, doctorArgs, {
    encoding: "utf8",
    env: { ...installed, ...ssoEnv({ GUAC_RDP_USERNAME: "winbench" }) },
  });
  assert.equal(down.status, 1, down.stdout + down.stderr);
  assert.match(down.stderr, /Windows sign-in isn't configured/);
  assert.match(down.stderr, /GUAC_RDP_PASSWORD/);
  assert.match(down.stderr, /connection 1/);
  assert.equal(down.stderr.includes(planted), false);
  assert.equal(down.stdout.includes(planted), false);
  assert.equal(down.stderr.includes("office-pass"), false);
  assert.equal(down.stdout.includes("office-pass"), false);
  assert.doesNotMatch(down.stdout, /Windows sign-in is configured/);

  const up = spawnSync(process.execPath, doctorArgs, {
    encoding: "utf8",
    env: { ...installed, ...ssoEnv({ GUAC_RDP_USERNAME: "winbench", GUAC_RDP_PASSWORD: planted }) },
  });
  assert.match(up.stdout, /Windows sign-in is configured/);
  assert.doesNotMatch(up.stderr, /Windows sign-in isn't configured/);
  assert.equal(up.stdout.includes(planted), false);
  assert.equal(up.stderr.includes(planted), false);
  assert.equal(up.stdout.includes("doctor-signing-value"), false);
  assert.equal(up.stderr.includes("office-pass"), false);
});

test("the Windows tab refuses the popup, and client files do not carry the password name", () => {
  const open = read("src/lib/windows.ts");
  const handler = open.slice(open.indexOf("export const openWindows"), open.indexOf("export const setWindowsEnabled"));
  assert.match(handler, /authMiddleware/);
  assert.match(handler, /windowsRdpReady/);
  assert.match(handler, /windowsSigninMessage/);
  assert.ok(handler.indexOf("windowsRdpReady") < handler.indexOf("windowsLaunchUrl"));
  assert.doesNotMatch(handler, /GUAC_RDP_PASSWORD/);
  assert.doesNotMatch(handler, /console\./);
  assert.match(open, /signinError/);

  const popup = read("src/lib/windows-popup.ts");
  assert.ok(popup.indexOf("if (blocked) return blocked") < popup.indexOf("window.open"));
  assert.match(popup, /next\.origin !== window\.location\.origin/);
  assert.doesNotMatch(popup, /localStorage|sessionStorage/);
  assert.match(handler, /windowsTicketPath/);
  assert.doesNotMatch(handler, /url:\s*windowsLaunchUrl/);
  const launchRoute = read("src/routes/api/windows/launch.ts");
  const launchServer = read("src/lib/windows-launch.server.ts");
  assert.match(launchRoute, /authorizeRoute\(/);
  assert.match(launchRoute, /no-store/);
  assert.match(launchRoute, /no-referrer/);
  assert.doesNotMatch(launchRoute, /console\./);
  assert.match(launchServer, /assertMfaPassed/);
  assert.doesNotMatch(launchServer, /console\./);
  const css = read("ops/guacamole/hide-status.css");
  assert.match(css, /\.client-status/);
  assert.doesNotMatch(css, /login-ui/);
  const desk = read("src/components/windows-desk.tsx");
  assert.match(desk, /openWindowsPopup\(s\.signinError\)/);
  assert.match(desk, /data-testid="windows-signin-error"/);
  // The Apps launcher is gone; Windows is its own sidebar row. The row hands its page to the
  // shell's onOpenPage in the click, so the popup (and its sign-in check) still opens there.
  const rail = read("src/components/nav-rail.tsx");
  assert.match(rail, /if \(mod\.page\) onOpenPage\?\.\(mod\.page\)/);
  const mint = read("src/components/mint-sidebar-menu.tsx");
  assert.match(mint, /onLaunch\(row\.path, row\.page\)/);
  const shell = read("src/components/app-shell.tsx");
  const nav = shell.slice(shell.indexOf("function onOpenPage"), shell.indexOf("const approvalsQ"));
  assert.match(nav, /signinError/);
  assert.ok(nav.indexOf("signinError") < nav.indexOf("openWindowsPopup"));

  for (const file of [
    "src/components/windows-desk.tsx",
    "src/components/windows-view.tsx",
    "src/components/app-shell.tsx",
    "src/components/company-settings.tsx",
    "src/components/diagnostics-core.tsx",
    "src/lib/windows-popup.ts",
    "src/components/directory-import.tsx",
  ]) {
    const text = read(file);
    assert.equal(text.includes("GUAC_RDP_PASSWORD"), false, file);
    assert.equal(text.includes(planted), false, file);
  }
});

test("doctor and Diagnostics fail the RDP check; crok update only warns", () => {
  const update = read("packaging/lib/update.sh");
  const healthyStart = update.indexOf("healthy() {");
  const healthy = update.slice(healthyStart, update.indexOf("\n}", healthyStart));
  assert.match(healthy, /\/login/);
  assert.doesNotMatch(healthy, /windows-signin/);
  assert.doesNotMatch(healthy, /warn_windows_signin/);
  const warnStart = update.indexOf("warn_windows_signin() {");
  const warn = update.slice(warnStart, update.indexOf("\n}", warnStart));
  assert.match(warn, /windows_signin_script/);
  assert.match(warn, /deploy_step windows failed/);
  assert.match(warn, /return 0/);
  assert.doesNotMatch(warn, /\$\{?GUAC_RDP/);
  assert.match(update, /windows-signin\.mjs/);
  const success = update.slice(update.indexOf('say "Health check'), update.indexOf("deploy_step health failed"));
  assert.match(success, /if healthy; then/);
  assert.match(success, /warn_windows_signin \|\| true/);
  assert.ok(success.indexOf("warn_office_signer || true") < success.indexOf("warn_windows_signin || true"));
  assert.ok(success.indexOf("warn_windows_signin || true") < success.indexOf("exit 0"));
  assert.doesNotMatch(success, /rollback_or_exit/);
  assert.match(read("packaging/build-deb.sh"), /windows-signin\.mjs/);
  for (const doc of ["docs/self-host-prod.md", "docs/self-host.md", "ops/guacamole/README.md"]) {
    const text = read(doc);
    assert.match(text, /connection 1/, doc);
    assert.match(text, /GUAC_RDP_USERNAME/, doc);
    assert.match(text, /GUAC_RDP_PASSWORD/, doc);
    assert.match(text, /does not roll the release back|does not roll back/, doc);
  }
});

test("missing Windows sign-in warns and leaves the update exit code at 0", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-windows-warn-"));
  const node = join(dir, "node");
  const script = join(dir, "windows-signin.mjs");
  writeFileSync(
    node,
    "#!/bin/sh\necho \"Windows sign-in isn't configured. Set GUAC_RDP_USERNAME and GUAC_RDP_PASSWORD. SSO does not use the username or password stored on Guacamole database connection 1.\" >&2\nexit 1\n",
  );
  writeFileSync(script, "#!/bin/sh\nexit 0\n");
  chmodSync(node, 0o755);
  const update = join(root, "packaging/lib/update.sh");
  const env = {
    PATH: process.env.PATH,
    CROK_UPDATE_LIB: "1",
    CROK_RELEASES_DIR: dir,
    CROK_NODE_BIN: node,
    CROK_WINDOWS_SIGNIN_SCRIPT: script,
    GUAC_RDP_PASSWORD: planted,
  };
  try {
    const down = spawnSync("dash", ["-c", `set -eu\n. '${update}'\nwarn_windows_signin\necho EXIT:$?\n`], {
      encoding: "utf8",
      env,
    });
    assert.equal(down.status, 0, down.stderr);
    assert.match(down.stdout, /EXIT:0/);
    assert.match(down.stderr, /^WARNING$/m);
    assert.match(down.stderr, /not rolled back/);
    assert.match(down.stderr, /GUAC_RDP_PASSWORD/);
    assert.match(down.stderr, /connection 1/);
    assert.equal(down.stderr.includes(planted), false);
    assert.equal(down.stdout.includes(planted), false);
    const history = readFileSync(join(dir, "history"), "utf8");
    assert.match(history, /WARN windows sign-in/);
    assert.equal(history.includes(planted), false);

    writeFileSync(node, "#!/bin/sh\necho 'Windows sign-in is configured.'\nexit 0\n");
    const up = spawnSync("dash", ["-c", `set -eu\n. '${update}'\nwarn_windows_signin\necho EXIT:$?\n`], {
      encoding: "utf8",
      env,
    });
    assert.equal(up.status, 0, up.stderr);
    assert.match(up.stdout, /EXIT:0/);
    assert.doesNotMatch(up.stderr, /WARNING/);
    assert.equal(up.stdout.includes(planted), false);
    assert.equal(up.stderr.includes(planted), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
