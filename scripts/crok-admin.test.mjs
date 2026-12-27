import { test } from "node:test";
import assert from "node:assert/strict";
import { hashToken, parseArgs, pickUploadSession, resolveOwners, sampleOwnerOnly, serverRefusal } from "./crok-admin-core.mjs";

test("owner resolution order", () => {
  assert.deepEqual(resolveOwners(["A@x.co"], {}), ["a@x.co"]);
  assert.deepEqual(resolveOwners([], { CROK_OWNER_EMAILS: "b@x.co" }), ["b@x.co"]);
  assert.deepEqual(resolveOwners([], {}), []);
});
test("refuses off-server", () => {
  assert.ok(serverRefusal({}));
  assert.equal(serverRefusal({ DATABASE_URL: "postgres://h/db" }), null);
});
test("args", () => {
  const a = parseArgs(["admin", "reset-owner", "--email", "a@b.co", "--reset-mfa"]);
  assert.equal(a.cmd, "admin reset-owner");
  assert.equal(a.email, "a@b.co");
  assert.ok(a.resetMfa);
  assert.throws(() => parseArgs(["admin", "reset-owner", "--nope"]));
});
test("token hash matches the app", async () => {
  const core = await import("../src/lib/auth/reset-core.ts");
  assert.equal(hashToken("abc"), core.hashToken("abc"));
});
test("sample owner can be replaced, a real owner cannot", () => {
  assert.equal(sampleOwnerOnly([{ email: "owner@sample.invalid", source: "sample" }]), true);
  assert.equal(sampleOwnerOnly([{ email: "owner@example.com", source: "cli" }]), false);
  assert.equal(sampleOwnerOnly([]), false);
});
test("clear-estimating-upload picks one session and refuses a pile", () => {
  const one = pickUploadSession([{ id: "est-1", chunks: 45 }], "");
  assert.equal(one.ok, true);
  assert.equal(one.rows.length, 1);
  assert.equal(one.rows[0].chunks, 45);
  const none = pickUploadSession([], "");
  assert.equal(none.ok, true);
  assert.equal(none.rows.length, 0);
  const many = pickUploadSession([{ id: "a", chunks: 1 }, { id: "b", chunks: 2 }], "");
  assert.equal(many.ok, false);
  assert.equal(many.rows.length, 2);
  const chosen = pickUploadSession([{ id: "a", chunks: 1 }, { id: "b", chunks: 2 }], "b");
  assert.equal(chosen.ok, true);
  assert.equal(chosen.rows[0].id, "b");
  const missing = pickUploadSession([{ id: "a", chunks: 1 }], "nope");
  assert.equal(missing.ok, false);
  const args = parseArgs(["admin", "clear-estimating-upload", "--id", "est-1", "--yes"]);
  assert.equal(args.cmd, "admin clear-estimating-upload");
  assert.equal(args.id, "est-1");
  assert.equal(args.yes, true);
});
test("create-test-shop args", () => {
  const a = parseArgs(["admin", "create-test-shop", "--name", "Test Shop A", "--email-prefix", "alpha"]);
  assert.equal(a.cmd, "admin create-test-shop");
  assert.equal(a.name, "Test Shop A");
  assert.equal(a.emailPrefix, "alpha");
  const remove = parseArgs(["admin", "remove-test-shop", "--name", "Test Shop A", "--confirm", "Test Shop A"]);
  assert.equal(remove.cmd, "admin remove-test-shop");
  assert.equal(remove.confirm, "Test Shop A");
});
test("create-test-shop refuses production before it touches a database", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const dir = mkdtempSync(join(tmpdir(), "crok-admin-test-shop-"));
  const envFile = join(dir, "crok.env");
  writeFileSync(envFile, "DATABASE_URL=postgres://u:p@127.0.0.1:1/none\n");
  const script = join(dirname(fileURLToPath(import.meta.url)), "crok-admin.mjs");
  const run = (args, extra) => spawnSync(process.execPath, [script, ...args], {
    env: {
      PATH: process.env.PATH,
      CROK_ENV_FILE: envFile,
      DATABASE_URL: "postgres://u:p@127.0.0.1:1/none",
      ...extra,
    },
    encoding: "utf8",
    input: "",
    timeout: 20000,
  });
  const prod = run(["admin", "create-test-shop", "--name", "Test Shop A", "--email-prefix", "alpha"], {
    CROK_ENVIRONMENT: "prod",
    CROK_ALLOW_TEST_SHOPS: "1",
  });
  assert.equal(prod.status, 1);
  assert.match(prod.stderr, /Refusing test shop: this CROK instance is production/);
  assert.doesNotMatch(prod.stderr, /Can't reach the CROK database/);
  assert.doesNotMatch(`${prod.stdout}\n${prod.stderr}`, /password/i);
  const deploy = run(["admin", "remove-test-shop", "--name", "Test Shop A", "--confirm", "Test Shop A"], {
    CROK_DEPLOY_ENV: "production",
  });
  assert.equal(deploy.status, 1);
  assert.match(deploy.stderr, /production/);
  const unmarked = run(["admin", "create-test-shop", "--name", "Test Shop A", "--email-prefix", "alpha"], {});
  assert.equal(unmarked.status, 1);
  assert.match(unmarked.stderr, /CROK_ALLOW_TEST_SHOPS=1/);
  const staging = run(["admin", "create-test-shop", "--name", "Test Shop A", "--email-prefix", "alpha"], {
    CROK_ENVIRONMENT: "staging",
  });
  assert.equal(staging.status, 1);
  assert.match(staging.stderr, /Can't reach the CROK database/);
  assert.doesNotMatch(staging.stderr, /Refusing test shop/);
  const usage = run(["admin", "create-test-shop", "--name", "Test Shop A"], { CROK_ENVIRONMENT: "staging" });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /--email-prefix/);
});
test("active-sessions and patch-notice args", () => {
  const listed = parseArgs([
    "admin", "active-sessions",
    "--window", "15m",
    "--exclude-email", "owner@example.test",
    "--exclude-email", "pat@example.test",
    "--json",
  ]);
  assert.equal(listed.cmd, "admin active-sessions");
  assert.equal(listed.window, "15m");
  assert.equal(listed.json, true);
  assert.deepEqual(listed.excludeEmails, ["owner@example.test", "pat@example.test"]);
  const on = parseArgs(["admin", "patch-notice", "on", "--ttl", "2h"]);
  assert.equal(on.cmd, "admin patch-notice");
  assert.equal(on.action, "on");
  assert.equal(on.ttl, "2h");
  const off = parseArgs(["admin", "patch-notice", "off"]);
  assert.equal(off.action, "off");
  const status = parseArgs(["admin", "patch-notice", "status"]);
  assert.equal(status.action, "status");
});

test("active-sessions is read-only on production and patch-notice usage fails closed", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const dir = mkdtempSync(join(tmpdir(), "crok-admin-sessions-"));
  const envFile = join(dir, "crok.env");
  writeFileSync(envFile, "DATABASE_URL=postgres://u:p@127.0.0.1:1/none\n");
  const script = join(dirname(fileURLToPath(import.meta.url)), "crok-admin.mjs");
  const run = (args, extra = {}) => spawnSync(process.execPath, [script, ...args], {
    env: { PATH: process.env.PATH, CROK_ENV_FILE: envFile, ...extra },
    encoding: "utf8",
    input: "",
    timeout: 20000,
  });
  const usage = run(["admin", "patch-notice"]);
  assert.equal(usage.status, 2, usage.stderr);
  assert.match(usage.stderr, /patch-notice on/);
  assert.doesNotMatch(usage.stderr, /DATABASE_URL isn't set/);
  const badWindow = run(["admin", "active-sessions", "--window", "0m"], { DATABASE_URL: "postgres://u:p@127.0.0.1:1/none" });
  assert.equal(badWindow.status, 2, badWindow.stderr);
  assert.match(badWindow.stderr, /--window/);
  assert.doesNotMatch(badWindow.stderr, /Can't reach the CROK database/);
  const badEmail = run(["admin", "active-sessions", "--exclude-email", "not-an-email"], { DATABASE_URL: "postgres://u:p@127.0.0.1:1/none" });
  assert.equal(badEmail.status, 2, badEmail.stderr);
  assert.match(badEmail.stderr, /--exclude-email/);
  const badTtl = run(["admin", "patch-notice", "on", "--ttl", "9d"], { DATABASE_URL: "postgres://u:p@127.0.0.1:1/none" });
  assert.equal(badTtl.status, 2, badTtl.stderr);
  assert.match(badTtl.stderr, /--ttl/);
  const prod = run(["admin", "active-sessions", "--exclude-email", "owner@example.test", "--json"], {
    DATABASE_URL: "postgres://u:p@127.0.0.1:1/none",
    CROK_ENVIRONMENT: "prod",
  });
  assert.equal(prod.status, 1, prod.stderr);
  assert.match(prod.stderr, /Can't reach the CROK database/);
  assert.doesNotMatch(prod.stderr, /Refusing/);
  const staging = run(["admin", "patch-notice", "on", "--ttl", "2h"], {
    DATABASE_URL: "postgres://u:p@127.0.0.1:1/none",
    CROK_DEPLOY_ENV: "staging",
  });
  assert.equal(staging.status, 1, staging.stderr);
  assert.match(staging.stderr, /Can't reach the CROK database/);
  assert.doesNotMatch(staging.stderr, /Refusing/);
});

test("create-owner args", async () => {
  const { validEmail } = await import("./crok-admin-core.mjs");
  const a = parseArgs(["admin", "create-owner", "--email", "o@x.co", "--name", "Pat"]);
  assert.equal(a.cmd, "admin create-owner");
  assert.equal(a.name, "Pat");
  assert.ok(validEmail("o@x.co"));
  assert.ok(!validEmail("nope"));
  const adopt = parseArgs(["admin", "adopt-sample", "--email", "o@x.co", "--confirm", "o@x.co"]);
  assert.equal(adopt.cmd, "admin adopt-sample");
  assert.equal(adopt.confirm, "o@x.co");
});
test("env DATABASE_URL beats crok.env, and a DB failure exits non-zero", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const dir = mkdtempSync(join(tmpdir(), "crok-admin-"));
  const envFile = join(dir, "crok.env");
  writeFileSync(envFile, "DATABASE_URL=not-a-postgres-url\n");
  const script = join(dirname(fileURLToPath(import.meta.url)), "crok-admin.mjs");
  const run = (extra) => spawnSync(process.execPath, [script, "admin", "create-owner", "--email", "a@x.co"], {
    env: { PATH: process.env.PATH, CROK_ENV_FILE: envFile, ...extra }, encoding: "utf8", input: "", timeout: 20000,
  });
  const fromFile = run({});
  assert.notEqual(fromFile.status, 0);
  assert.match(fromFile.stderr, /DATABASE_URL isn't set/);
  const fromEnv = run({ DATABASE_URL: "postgres://u:p@127.0.0.1:1/none" });
  assert.notEqual(fromEnv.status, 0);
  assert.match(fromEnv.stderr, /Can't reach the CROK database/);
});

test("active-sessions leaves the owner's own sessions out of otherUsers without --exclude-email", async () => {
  const { readFileSync } = await import("node:fs");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "crok-admin.mjs"), "utf8");
  const fn = src.slice(src.indexOf("async function activeSessions("), src.indexOf("async function patchNotice("));
  assert.match(fn, /select email, source from shop_owner/);
  assert.match(fn, /collapseSessions\(rows, \[\.\.\.args\.excludeEmails, \.\.\.owners\]\)/);
  assert.match(fn, /LEGACY_OWNER\]/);
  // The exclusion applies before the JSON and the exit code are produced.
  assert.ok(fn.indexOf("collapseSessions(rows, [...args.excludeEmails, ...owners])") < fn.indexOf("activeSessionsJson("));
  assert.ok(fn.indexOf("collapseSessions(rows, [...args.excludeEmails, ...owners])") < fn.indexOf("activeSessionExit("));
});

test("guest-members keygen writes a matching pair, never overwrites, and check prints no value", async () => {
  const { mkdtempSync, readFileSync, statSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { guestMemberCheck, guestMemberKeygen } = await import("./crok-admin-guest-members.mjs");
  const args = parseArgs(["admin", "guest-members", "keygen", "--out", "/tmp/x"]);
  assert.equal(args.cmd, "admin guest-members");
  assert.equal(args.action, "keygen");
  assert.equal(args.out, "/tmp/x");
  const dir = join(mkdtempSync(join(tmpdir(), "crok-gm-")), "keys");
  const made = guestMemberKeygen(dir);
  assert.equal(statSync(made.keyPath).mode & 0o777, 0o600);
  assert.match(readFileSync(made.keyPath, "utf8"), /BEGIN PRIVATE KEY/);
  assert.throws(() => guestMemberKeygen(dir), /already has a membership key/);
  const env = {
    CROK_GUEST_MEMBER_PUBLIC_KEY: made.pub,
    CROK_GUEST_MEMBER_SIGNING_KEY_FILE: made.keyPath,
    CROK_PVE_MEMBER_TOKEN_ID: "crok@pve!notes",
    CROK_PVE_MEMBER_TOKEN_SECRET: "synthetic-secret-value",
  };
  const good = guestMemberCheck(env);
  assert.equal(good.ok, true, good.lines.join("; "));
  const text = good.lines.join("\n");
  assert.doesNotMatch(text, /synthetic-secret-value|BEGIN|crok@pve/);
  assert.equal(text.includes(made.pub), false);
  const other = guestMemberKeygen(join(dir, "other"));
  const bad = guestMemberCheck({ ...env, CROK_GUEST_MEMBER_PUBLIC_KEY: other.pub });
  assert.equal(bad.ok, false);
  assert.match(bad.lines.join("\n"), /does not match/);
  assert.equal(guestMemberCheck({}).ok, false);
});
