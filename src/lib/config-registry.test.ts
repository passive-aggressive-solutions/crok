import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  CONFIG_VARS,
  canSeeConfig,
  evaluateConfig,
  environmentPrefixDoctor,
  formatDoctor,
  isConfigured,
  lanExpenseUrl,
  legacyRenameNote,
  missingRequired,
  readEnvAlias,
  resetLegacyEnvWarnings,
  warnMissingRequired,
} from "../../scripts/config-registry.mjs";

const root = join(import.meta.dirname, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

const REQUIRED = [
  "CROK_INSTALL",
  "CROK_AUTH_MODE",
  "HOST",
  "PORT",
  "BETTER_AUTH_URL",
  "CROK_PUBLIC_URL",
  "BETTER_AUTH_SECRET",
  "DATABASE_URL",
  "CRON_SECRET",
  "CROK_DATA_DIR",
  "CROK_BACKUP_DIR",
];

test("registry names are unique and the required set is the install set", () => {
  const names = CONFIG_VARS.map((v) => v.name);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(CONFIG_VARS.filter((v) => v.required).map((v) => v.name).sort(), [...REQUIRED].sort());
  for (const v of CONFIG_VARS) {
    if (v.surface !== "selfhost") assert.equal(v.required, false, v.name);
    assert.ok(v.degraded.length > 8, v.name);
  }
});

test("CHANGE_ME and blanks are unset, and doctor never prints a value", () => {
  assert.equal(isConfigured("  "), false);
  assert.equal(isConfigured("CHANGE_ME"), false);
  assert.equal(isConfigured("change_me"), false);
  assert.equal(isConfigured("set"), true);
  const secret = "super-secret-value-xyz";
  const env: Record<string, string> = { CROK_LAN_URL: "http://secret-host.example/token", BETTER_AUTH_SECRET: secret };
  for (const name of REQUIRED) env[name] = name === "BETTER_AUTH_SECRET" ? secret : "configured";
  const ok = formatDoctor(env);
  assert.equal(ok.exitCode, 0);
  assert.match(ok.text, /Missing required: none/);
  assert.doesNotMatch(ok.text, /super-secret-value-xyz/);
  assert.doesNotMatch(ok.text, /secret-host/);
  const httpScan = formatDoctor({ ...env, CLAMAV_URL: "http://10.0.0.5:9443/scan" });
  assert.equal(httpScan.exitCode, 1);
  assert.match(httpScan.text, /plain http to a host that is not loopback/);
  assert.doesNotMatch(httpScan.text, /10\.0\.0\.5/);
  assert.equal(formatDoctor({ ...env, CLAMAV_URL: "https://" + ["192", "168", "15", "81"].join(".") + ":9443/scan" }).exitCode, 0);
  assert.equal(formatDoctor({ ...env, CLAMAV_URL: "http://127.0.0.1:9000/scan" }).exitCode, 0);
  assert.match(ok.text, /BETTER_AUTH_SECRET\s+required\s+set/);
  assert.match(ok.text, /CROK_LAN_URL\s+optional\s+set/);
  const missing = formatDoctor({ CROK_INSTALL: "CHANGE_ME", BETTER_AUTH_SECRET: secret });
  assert.equal(missing.exitCode, 1);
  assert.match(missing.text, /CROK_INSTALL\s+required\s+missing/);
  assert.match(missing.text, /Missing required: .*CROK_INSTALL/);
  assert.doesNotMatch(missing.text, new RegExp(secret));
  assert.deepEqual(missingRequired({}).sort(), [...REQUIRED].sort());
});

test("startup warning is one line of names, and only for an install or production", () => {
  const lines: string[] = [];
  warnMissingRequired({ NODE_ENV: "development" }, (line) => lines.push(line));
  warnMissingRequired({}, (line) => lines.push(line));
  assert.equal(lines.length, 0);
  warnMissingRequired({ CROK_INSTALL: "1", BETTER_AUTH_SECRET: "not-a-value-to-print" }, (line) => lines.push(line));
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^\[crok\] missing required configuration: /);
  assert.match(lines[0]!, /DATABASE_URL/);
  assert.doesNotMatch(lines[0]!, /not-a-value-to-print/);
  assert.equal(lines[0]!.split("\n").length, 1);
  const quiet: string[] = [];
  const full: Record<string, string> = { NODE_ENV: "production" };
  for (const name of REQUIRED) full[name] = "configured";
  warnMissingRequired(full, (line) => quiet.push(line));
  assert.deepEqual(quiet, []);
  const loud: string[] = [];
  warnMissingRequired({ ...full, CLAMAV_URL: "http://" + ["192", "168", "15", "81"].join(".") + ":9443/scan" }, (line) => loud.push(line));
  assert.equal(loud.length, 1);
  assert.match(loud[0]!, /plain http/);
  assert.doesNotMatch(loud[0]!, /192\.0\.2\.81/);
});

test("CROK_LAN_URL has no built-in host", () => {
  resetLegacyEnvWarnings();
  assert.equal(lanExpenseUrl({}), null);
  assert.equal(lanExpenseUrl({ CROK_LAN_URL: "CHANGE_ME" }), null);
  assert.equal(lanExpenseUrl({ BOSS_LAN_URL: "http://10.1.1.5/" }), "http://10.1.1.5/api/expense");
  assert.equal(lanExpenseUrl({ CROK_LAN_URL: "http://10.1.1.9", BOSS_LAN_URL: "http://10.1.1.5" }), "http://10.1.1.9/api/expense");
  const ingest = read("src/lib/ingest.ts");
  assert.doesNotMatch(ingest, /192\.0\.2\.122/);
  assert.match(ingest, /lanExpenseUrl\(process\.env\)/);
});

test("old BOSS_* names fall back once and are flagged only when set", () => {
  resetLegacyEnvWarnings();
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  assert.equal(readEnvAlias({ CROK_LAN_URL: "http://10.1.1.9", BOSS_LAN_URL: "http://10.1.1.5" }, "CROK_LAN_URL", log), "http://10.1.1.9");
  assert.deepEqual(lines, []);
  assert.equal(readEnvAlias({ BOSS_OFFICE_PORT: "8219" }, "CROK_OFFICE_PORT", log), "8219");
  assert.equal(readEnvAlias({ BOSS_OFFICE_PORT: "8219" }, "CROK_OFFICE_PORT", log), "8219");
  assert.equal(lines.length, 1);
  assert.equal(lines[0], "[crok] BOSS_OFFICE_PORT is a legacy name, rename to CROK_OFFICE_PORT");
  assert.equal(readEnvAlias({ CROK_OFFICE_HOST: "CHANGE_ME", BOSS_OFFICE_HOST: "127.0.0.1" }, "CROK_OFFICE_HOST", log), "127.0.0.1");
  assert.equal(lines.length, 2);
  const secret = "http://secret-host.example/token";
  const flagged = formatDoctor({ BOSS_LAN_URL: secret });
  assert.match(flagged.text, /BOSS_LAN_URL\s+legacy name, rename to CROK_LAN_URL/);
  assert.equal(legacyRenameNote("CROK_LAN_URL"), "legacy name, rename to CROK_LAN_URL");
  assert.doesNotMatch(flagged.text, /secret-host/);
  assert.doesNotMatch(flagged.text, /BOSS_OFFICE_HOST/);
  const quiet = formatDoctor({});
  assert.doesNotMatch(quiet.text, /BOSS_/);
  const names = CONFIG_VARS.map((v) => v.name);
  for (const old of ["BOSS_LAN_URL", "BOSS_OFFICE_HOST", "BOSS_OFFICE_PORT", "BOSS_OFFICE_STORE", "BOSS_OFFICE_DS_LOCAL"]) {
    assert.equal(names.includes(old), false, old);
  }
  const rows = evaluateConfig({ BOSS_OFFICE_STORE: "/var/lib/crok-cubby" });
  const legacy = rows.find((r) => r.name === "BOSS_OFFICE_STORE");
  assert.equal(legacy?.legacy, true);
  assert.equal(legacy?.degraded, "legacy name, rename to CROK_OFFICE_STORE");
  assert.equal(rows.some((r) => r.name === "BOSS_LAN_URL"), false);
});

test("configuration visibility is owner and admin", () => {
  assert.equal(canSeeConfig({ isOwner: true }), true);
  assert.equal(canSeeConfig({ role: "admin" }), true);
  assert.equal(canSeeConfig({ role: "it_admin" }), true);
  assert.equal(canSeeConfig({ isDeveloper: true }), true);
  assert.equal(canSeeConfig({ role: "estimator" }), false);
  assert.equal(canSeeConfig({}), false);
});

test("doctor flags an environment and prefix mismatch without printing the prefix", () => {
  const secret = "prefix-secret-value";
  assert.equal(environmentPrefixDoctor({}), "");
  assert.equal(environmentPrefixDoctor({ CROK_ENVIRONMENT: "staging", CROK_DATASET_PREFIX: "knox/crok-staging" }), "");
  const bad = formatDoctor({ CROK_ENVIRONMENT: "staging", CROK_DATASET_PREFIX: secret });
  assert.equal(bad.exitCode, 1);
  assert.match(bad.text, /CROK_ENVIRONMENT and CROK_DATASET_PREFIX do not match/);
  assert.doesNotMatch(bad.text, new RegExp(secret));
});

test("crok doctor prints set or missing and hides the planted secret", () => {
  const secret = "doctor-must-not-print-this";
  const r = spawnSync(process.execPath, [join(root, "scripts/crok-doctor.mjs")], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, CROK_INSTALL: "1", BETTER_AUTH_SECRET: secret, CROK_SECRET_KEY: "CHANGE_ME" },
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /CROK_SECRET_KEY\s+optional\s+missing/);
  assert.match(r.stdout, /BETTER_AUTH_SECRET\s+required\s+set/);
  assert.doesNotMatch(r.stdout, /doctor-must-not-print-this/);
  assert.doesNotMatch(r.stderr, /doctor-must-not-print-this/);
  const bad = spawnSync(process.execPath, [join(root, "scripts/crok-doctor.mjs"), "--values"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH },
  });
  assert.equal(bad.status, 2);
  const cli = read("packaging/bin/crok");
  assert.match(cli, /crok doctor \[--all\] \[--strict-volumes\]/);
  assert.ok(cli.indexOf("*) load_env ;;") < cli.indexOf("\n  doctor)"), "doctor runs after env.d is loaded");
  assert.match(cli, /crok-doctor\.mjs/);
  assert.match(read("packaging/build-deb.sh"), /crok-doctor\.mjs,clamd-instream\.mjs,clamd-instream\.cjs,scan-gateway\.mjs,config-registry\.mjs/);
  assert.match(read("src/lib/db.ts"), /warnMissingRequired\(process\.env\)/);
  assert.match(read("src/lib/system-mail-settings.ts"), /resealIfNeeded/);
  assert.match(read("src/lib/setup-interview.server.ts"), /resealIfNeeded/);
  assert.match(read("src/components/diagnostics-core.tsx"), /Configuration/);
  assert.match(read("src/lib/diagnostics.ts"), /getConfigCheck/);
});

test("unset backup retention means 14 days and 10 dumps", () => {
  const days = CONFIG_VARS.find((v) => v.name === "CROK_BACKUP_KEEP_DAYS");
  const min = CONFIG_VARS.find((v) => v.name === "CROK_BACKUP_KEEP_MIN");
  const deploys = CONFIG_VARS.find((v) => v.name === "CROK_BACKUP_KEEP_DEPLOYS");
  assert.equal(days?.required, false);
  assert.equal(min?.required, false);
  assert.equal(deploys?.required, false);
  assert.equal(days?.degraded, "Unset means nightly backups are kept for 14 days. Empty or 0 disables the age limit.");
  assert.equal(min?.degraded, "Unset means nightly backups keep the newest 10 dumps.");
  const preDays = CONFIG_VARS.find((v) => v.name === "CROK_BACKUP_KEEP_PRE_DAYS");
  const preMin = CONFIG_VARS.find((v) => v.name === "CROK_BACKUP_KEEP_PRE_MIN");
  assert.equal(preDays?.required, false);
  assert.equal(preMin?.required, false);
  assert.equal(
    deploys?.degraded,
    "Unset, empty, or 0 leaves pre-update group retention off, so those pre-update dumps follow the newest count and the age limit.",
  );
  assert.equal(preDays?.degraded, "Unset means a pre-deploy dump younger than 7 days is kept. Empty or 0 disables that age limit.");
  assert.equal(preMin?.degraded, "Unset means pre-deploy dumps keep the newest 10. It must be at least 1.");
  const doc = read("docs/self-host-prod.md");
  assert.match(doc, /\| `CROK_BACKUP_KEEP_DAYS` \| optional \| Unset means nightly backups are kept for 14 days\. Empty or 0 disables the age limit\. \|/);
  assert.match(doc, /\| `CROK_BACKUP_KEEP_MIN` \| optional \| Unset means nightly backups keep the newest 10 dumps\. \|/);
  assert.match(
    doc,
    /\| `CROK_BACKUP_KEEP_DEPLOYS` \| optional \| Unset, empty, or 0 leaves pre-update group retention off, so those pre-update dumps follow the newest count and the age limit\. \|/,
  );
  assert.match(
    doc,
    /\| `CROK_BACKUP_KEEP_PRE_DAYS` \| optional \| Unset means a pre-deploy dump younger than 7 days is kept\. Empty or 0 disables that age limit\. \|/,
  );
  assert.match(
    doc,
    /\| `CROK_BACKUP_KEEP_PRE_MIN` \| optional \| Unset means pre-deploy dumps keep the newest 10\. It must be at least 1\. \|/,
  );
  assert.doesNotMatch(doc, /no age limit\./);
  assert.doesNotMatch(doc, /no cap on how many dumps/);
  const report = formatDoctor({});
  assert.match(report.text, /CROK_BACKUP_KEEP_DAYS\s+optional\s+missing/);
  assert.match(report.text, /CROK_BACKUP_KEEP_MIN\s+optional\s+missing/);
  assert.match(report.text, /Unset means nightly backups are kept for 14 days/);
  assert.match(report.text, /Unset means nightly backups keep the newest 10 dumps/);
  assert.doesNotMatch(report.text, /no age limit/);
  assert.doesNotMatch(report.text, /no cap/);
  const installed: Record<string, string> = {};
  for (const name of REQUIRED) installed[name] = "configured";
  const unset = formatDoctor(installed);
  assert.equal(unset.exitCode, 0, unset.text);
  assert.match(unset.text, /Missing required: none/);
  assert.match(unset.text, /CROK_BACKUP_KEEP_DAYS\s+optional\s+missing/);
  assert.match(unset.text, /CROK_BACKUP_KEEP_MIN\s+optional\s+missing/);
  const emptyDays = formatDoctor({ ...installed, CROK_BACKUP_KEEP_DAYS: "" });
  assert.equal(emptyDays.exitCode, 0, emptyDays.text);
  assert.match(emptyDays.text, /CROK_BACKUP_KEEP_DAYS\s+optional\s+set/);
  assert.doesNotMatch(emptyDays.text, /CROK_BACKUP_KEEP_DAYS\s+optional\s+missing/);
  const zeroDays = formatDoctor({ ...installed, CROK_BACKUP_KEEP_DAYS: "0" });
  assert.equal(zeroDays.exitCode, 0, zeroDays.text);
  assert.match(zeroDays.text, /CROK_BACKUP_KEEP_DAYS\s+optional\s+set/);
  assert.match(unset.text, /CROK_BACKUP_KEEP_DEPLOYS\s+optional\s+missing/);
  const emptyDeploys = formatDoctor({ ...installed, CROK_BACKUP_KEEP_DEPLOYS: "" });
  assert.equal(emptyDeploys.exitCode, 0, emptyDeploys.text);
  assert.match(emptyDeploys.text, /CROK_BACKUP_KEEP_DEPLOYS\s+optional\s+set/);
  const zeroDeploys = formatDoctor({ ...installed, CROK_BACKUP_KEEP_DEPLOYS: "0" });
  assert.equal(zeroDeploys.exitCode, 0, zeroDeploys.text);
  assert.match(zeroDeploys.text, /CROK_BACKUP_KEEP_DEPLOYS\s+optional\s+set/);
  assert.match(unset.text, /CROK_BACKUP_KEEP_PRE_DAYS\s+optional\s+missing/);
  assert.match(unset.text, /CROK_BACKUP_KEEP_PRE_MIN\s+optional\s+missing/);
  assert.match(unset.text, /Unset means a pre-deploy dump younger than 7 days is kept/);
  const emptyPreDays = formatDoctor({ ...installed, CROK_BACKUP_KEEP_PRE_DAYS: "" });
  assert.equal(emptyPreDays.exitCode, 0, emptyPreDays.text);
  assert.match(emptyPreDays.text, /CROK_BACKUP_KEEP_PRE_DAYS\s+optional\s+set/);
});

test("docs list every self-hosted name", () => {
  const doc = read("docs/self-host-prod.md");
  const missing = CONFIG_VARS.filter((v) => v.surface === "selfhost" || v.surface === "sender")
    .map((v) => v.name)
    .filter((name) => !doc.includes(name));
  assert.deepEqual(missing, []);
  assert.match(doc, /crok doctor/);
  assert.match(doc, /falls back to `BETTER_AUTH_SECRET`/);
  assert.match(doc, /192\.0\.2\.122/);
  assert.match(doc, /no built-in host/i);
});

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".output") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|mjs|py|sh)$/.test(name) && !/\.test\./.test(name) && !name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

test("every process.env read is in the registry", () => {
  const found = new Set<string>();
  const regs = [
    /process\.env\.([A-Z][A-Z0-9_]*)/g,
    /process\.env\[['"]([A-Z][A-Z0-9_]*)['"]\]/g,
    /import\.meta\.env\.([A-Z][A-Z0-9_]*)/g,
    /import\.meta\.env\[['"]([A-Z][A-Z0-9_]*)['"]\]/g,
    /\benv\(\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g,
    /\bv\(\s*env\s*,\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g,
    /\bval\(\s*env\s*,\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g,
    /os\.environ(?:\.get)?\(\s*["']([A-Z][A-Z0-9_]*)["']/g,
  ];
  // Node sets NODE_TEST_CONTEXT while the test runner is active. It is not a CROK setting.
  const deny = new Set(["PATH", "NODE", "HOME", "USER", "NODE_TEST_CONTEXT"]);
  for (const file of [...walk(join(root, "src")), ...walk(join(root, "scripts")), ...walk(join(root, "packaging")), join(root, "vite.config.ts")]) {
    const text = readFileSync(file, "utf8");
    for (const re of regs) for (const m of text.matchAll(re)) if (!deny.has(m[1]!)) found.add(m[1]!);
    if (text.includes("process.env") || file.endsWith("mail/config.ts") || file.endsWith("cf-access.ts")) {
      for (const m of text.matchAll(/\benv\??\.([A-Z][A-Z0-9_]*)/g)) if (!deny.has(m[1]!)) found.add(m[1]!);
      for (const m of text.matchAll(/\bv\(\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g)) if (!deny.has(m[1]!)) found.add(m[1]!);
    }
  }
  const known = new Set(CONFIG_VARS.map((v) => v.name));
  const missing = [...found].filter((n) => !known.has(n)).sort();
  assert.deepEqual(missing, []);
  const rows = evaluateConfig({ CROK_INSTALL: "1" });
  assert.ok(rows.every((r) => !("value" in r)));
  assert.equal(rows.find((r) => r.name === "CROK_INSTALL")?.set, true);
});
