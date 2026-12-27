#!/usr/bin/env node
/**
 * Offline admin commands. Run ON THE CROK SERVER (needs direct database access).
 *
 *   crok admin reset-owner [--email owner@example.com] [--reset-mfa] [--confirm owner@example.com]
 *   crok admin create-owner --email owner@example.com [--name "Pat Owner"] [--confirm owner@example.com]
 *   crok admin adopt-sample --email owner@example.com [--confirm owner@example.com]
 *   crok admin clear-estimating-upload [--id SESSION] --yes
 *   crok admin create-test-shop --name "Test Shop A" --email-prefix <prefix>
 *   crok admin remove-test-shop --name "Test Shop A" --confirm "Test Shop A"
 *   crok admin active-sessions [--window 30m] [--exclude-email EMAIL] [--json]
 *   crok admin patch-notice on [--ttl 2h] | off | status
 *   crok admin guest-members keygen --out DIR | check
 *
 * create-test-shop adds one staging company with an Owner/Admin, a Chief Estimator
 * (rank 40), a PM, and an Employee. Passwords go to a mode 0600 file and are not
 * printed. remove-test-shop deletes only the rows that command tagged. Both refuse
 * on production. Set CROK_ENVIRONMENT=staging or CROK_DEPLOY_ENV=staging, or
 * CROK_ALLOW_TEST_SHOPS=1 when neither mark is set. Production still refuses.
 *
 * clear-estimating-upload removes one unfinished estimating upload and its chunks.
 * With no --id, that is allowed only when exactly one session is stored. The command
 * prints session and chunk counts. It does not print a file name, a sheet name, or cell text.
 *
 * create-owner (setup bootstrap): only while NO real owner is stored. A sample-only
 * shop_owner row (from crok seed-sample) is replaced. Records the owner in shop_owner,
 * creates their account with no password, and prints a single-use 60-minute link to set one.
 * When the sample shop is already loaded, this also seats the new account on it, so the
 * sample jobs and estimates show up. They then sign in and must enrol an authenticator.
 *
 * adopt-sample: for an install that already created the real owner and then found the
 * sample lists empty. Seats that stored owner on the sample shop. No new password link
 * and no authenticator change. Exit 0 when they are already seated.
 *
 * reset-owner: signs the owner out everywhere and prints a single-use, 60-minute link to set a
 * new password. No email is needed (works when system mail is broken). MFA stays required;
 * --reset-mfa also clears the owner's authenticator so they enrol a new one at next sign-in.
 * You must type the owner email to confirm (or pass --confirm with it). Every run is logged
 * in auth_event_log and to stderr.
 */
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { hostname, userInfo } from "node:os";
import pg from "pg";
import { LEGACY_OWNER, validEmail, OWNER_RECOVERY_TTL_MIN, hashEmail, hashToken, newToken, parseArgs, pickUploadSession, resolveOwners, sampleOwnerOnly, serverRefusal } from "./crok-admin-core.mjs";
import { adoptSampleRecord, createOwnerRecord } from "./crok-admin-owner.mjs";
import { activeSessionExit, activeSessionsJson, collapseSessions, formatActiveSessions, listActiveSessions, parseWindow } from "../src/lib/active-sessions-core.ts";
import { parseTtl, patchExpiry, patchStatusLine, readPatchNotice, writePatchNotice } from "../src/lib/patch-notice-core.ts";
import { TEST_SHOP_PASSWORD_DIR, TestShopError, createTestShop, removeTestShop, testShopDecision, unlinkTestShopPasswordFile } from "../src/lib/test-shop.ts";
import { cleanupEmptyLeftoverShops, leftoverLines } from "./sample-replace.mjs";
import { databaseUrlForClient, pgClientOptions } from "./db-ca.mjs";
import { guestMemberCheck, guestMemberKeygen } from "./crok-admin-guest-members.mjs";

function loadEnv(path, override) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 1) continue;
    const k = t.slice(0, eq);
    if (!override && process.env[k]) continue;
    let v = t.slice(eq + 1);
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    process.env[k] = v;
  }
}

function loadEnvDir(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".env")).sort()) loadEnv(join(dir, name), true);
}

const TEST_SHOP_CMDS = new Set(["admin create-test-shop", "admin remove-test-shop"]);
const ADMIN_CMDS = new Set([
  "admin reset-owner",
  "admin create-owner",
  "admin adopt-sample",
  "admin clear-estimating-upload",
  "admin create-test-shop",
  "admin remove-test-shop",
  "admin active-sessions",
  "admin patch-notice",
  "admin guest-members",
]);

/** Names the config registry scans. Production still refuses when the allow flag is set. */
function testShopEnv(env) {
  return {
    CROK_ENVIRONMENT: env.CROK_ENVIRONMENT,
    CROK_DEPLOY_ENV: env.CROK_DEPLOY_ENV,
    CROK_ALLOW_TEST_SHOPS: env.CROK_ALLOW_TEST_SHOPS,
    CROK_PUBLIC_URL: env.CROK_PUBLIC_URL,
    BETTER_AUTH_URL: env.BETTER_AUTH_URL,
  };
}

function testShopUsage(cmd) {
  if (cmd === "admin create-test-shop") return 'Usage: crok admin create-test-shop --name "Test Shop A" --email-prefix <prefix>';
  return 'Usage: crok admin remove-test-shop --name "Test Shop A" --confirm "Test Shop A"';
}

async function activeSessions(db, args) {
  const minutes = parseWindow(args.window);
  try {
    await db.query("begin read only");
    try {
      const rows = await listActiveSessions(async (text, params) => (await db.query(text, params)).rows, minutes);
      // The owner's own sessions are never "other users", even when the caller
      // did not pass --exclude-email (a JSON check without it counted the owner).
      let stored = [];
      await db.query("savepoint shop_owner_read");
      try {
        stored = (await db.query(`select email, source from shop_owner`)).rows;
        await db.query("release savepoint shop_owner_read");
      } catch {
        await db.query("rollback to savepoint shop_owner_read").catch(() => {});
      }
      await db.query("commit");
      // Sample-data owner rows do not replace the fallback owner (same rule as adopt-sample).
      const owners = [...resolveOwners(sampleOwnerOnly(stored) ? [] : stored.map((r) => r.email), process.env), LEGACY_OWNER];
      const sessions = collapseSessions(rows, [...args.excludeEmails, ...owners]);
      const code = activeSessionExit(sessions);
      if (args.json) process.stdout.write(`${activeSessionsJson(sessions, minutes)}\n`);
      else process.stdout.write(formatActiveSessions(sessions, minutes));
      process.exitCode = code;
    } catch (e) {
      await db.query("rollback").catch(() => {});
      throw e;
    }
  } catch (e) {
    console.error(`[crok-admin] failed: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}

async function patchNotice(db, args, actor) {
  const q = async (text, params) => (await db.query(text, params)).rows;
  try {
    if (args.action === "status") {
      await db.query("begin read only");
      try {
        const view = await readPatchNotice(q, new Date());
        await db.query("commit");
        process.stdout.write(`${patchStatusLine(view)}\n`);
      } catch (e) {
        await db.query("rollback").catch(() => {});
        throw e;
      }
      return;
    }
    if (args.action === "off") {
      await writePatchNotice(q, { enabled: false, expiresAt: null, actor });
      process.stdout.write("patch notice: off\n");
      return;
    }
    const expiresAt = patchExpiry(new Date(), parseTtl(args.ttl));
    await writePatchNotice(q, { enabled: true, expiresAt, actor });
    const view = await readPatchNotice(q, new Date());
    process.stdout.write(`${patchStatusLine(view)}\n`);
  } catch (e) {
    const missing = e && (e.code === "42P01" || (/system_patch_notice/.test(String(e.message || "")) && /does not exist/i.test(String(e.message || ""))));
    console.error(missing ? "Patch notice is not in this database yet. Run: sudo crok migrate" : `[crok-admin] failed: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}

function adminUsage() {
  console.error("Usage: crok admin reset-owner [--email owner@example.com] [--reset-mfa] [--confirm owner@example.com]");
  console.error("       crok admin create-owner --email owner@example.com [--name \"Pat Owner\"] [--confirm owner@example.com]");
  console.error("       crok admin adopt-sample --email owner@example.com [--confirm owner@example.com]");
  console.error("       crok admin clear-estimating-upload [--id SESSION] --yes");
  console.error('       crok admin create-test-shop --name "Test Shop A" --email-prefix <prefix>');
  console.error('       crok admin remove-test-shop --name "Test Shop A" --confirm "Test Shop A"');
  console.error("       crok admin active-sessions [--window 30m] [--exclude-email EMAIL] [--json]");
  console.error("       crok admin patch-notice on [--ttl 2h]");
  console.error("       crok admin patch-notice off");
  console.error("       crok admin patch-notice status");
  console.error("       crok admin guest-members keygen --out DIR");
  console.error("       crok admin guest-members check");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!ADMIN_CMDS.has(args.cmd)) {
    adminUsage();
    process.exit(2);
  }
  if (args.cmd === "admin create-test-shop" && (!args.name.trim() || !args.emailPrefix.trim())) {
    console.error(testShopUsage(args.cmd));
    process.exit(2);
  }
  if (args.cmd === "admin remove-test-shop" && !args.name.trim()) {
    console.error(testShopUsage(args.cmd));
    process.exit(2);
  }
  if (args.cmd === "admin patch-notice" && args.action !== "on" && args.action !== "off" && args.action !== "status") {
    adminUsage();
    process.exit(2);
  }
  if (args.cmd === "admin active-sessions") {
    try {
      parseWindow(args.window);
      for (const email of args.excludeEmails) {
        if (!validEmail(email)) throw new Error("--exclude-email needs an email address.");
      }
    } catch (e) {
      console.error(e.message);
      process.exit(2);
    }
  }
  if (args.cmd === "admin patch-notice" && args.action === "on") {
    try {
      parseTtl(args.ttl);
    } catch (e) {
      console.error(e.message);
      process.exit(2);
    }
  }
  if (args.cmd === "admin guest-members" && args.action !== "keygen" && args.action !== "check") {
    console.error("Usage: crok admin guest-members keygen --out DIR | check");
    process.exit(2);
  }
  // Env vars already set win over crok.env (CROK_ENV_FILE overrides the path, for tests).
  loadEnv(process.env.CROK_ENV_FILE || "/etc/crok/crok.env");
  loadEnvDir("/etc/crok/env.d");
  // Guest membership needs no database. The signing key is never printed.
  if (args.cmd === "admin guest-members") {
    try {
      if (args.action === "keygen") {
        const made = guestMemberKeygen(args.out);
        process.stdout.write(
          `Wrote ${made.keyPath} (mode 0600, not printed) and ${made.pubPath}.\n` +
            `Add to /etc/crok/env.d/guest-membership.env:\n` +
            `CROK_GUEST_MEMBER_PUBLIC_KEY=${made.pub}\n` +
            `CROK_GUEST_MEMBER_SIGNING_KEY_FILE=${made.keyPath}\n` +
            `Then: chown root:crok ${made.keyPath} && chmod 640 ${made.keyPath}, and restart crok.\n`,
        );
      } else {
        const result = guestMemberCheck(process.env);
        process.stdout.write(`${result.lines.join("\n")}\n`);
        process.exitCode = result.ok ? 0 : 1;
      }
    } catch (e) {
      console.error(`[crok-admin] ${e.message}`);
      process.exitCode = 1;
    }
    return;
  }
  if (process.env.DATABASE_URL) process.env.DATABASE_URL = databaseUrlForClient(process.env);
  const refusal = serverRefusal(process.env);
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
  const db = new pg.Client(pgClientOptions(process.env.DATABASE_URL));
  const actor = `${userInfo().username}@${hostname()}`;
  const log = (event, userId, email, detail) =>
    db.query(`insert into auth_event_log (event, user_id, email_hash, ip, detail) values ($1,$2,$3,'cli',$4)`, [event, userId, email ? hashEmail(email) : "", `${detail} by ${actor}`.slice(0, 300)]);
  if (TEST_SHOP_CMDS.has(args.cmd)) {
    const decision = testShopDecision(testShopEnv(process.env));
    if (!decision.ok) {
      const event = args.cmd === "admin create-test-shop" ? "test_shop_create" : "test_shop_remove";
      try {
        await db.connect();
        await log(event, null, "", decision.code);
        await db.end();
      } catch {
        console.error(decision.message);
        process.exitCode = 1;
        return;
      }
      console.error(decision.message);
      process.exitCode = 1;
      return;
    }
  }
  try {
    await db.connect();
  } catch (e) {
    console.error(`Can't reach the CROK database (${e && e.code ? e.code : "connect failed"}). Check DATABASE_URL in /etc/crok/env.d/database.env and that PostgreSQL is running.`);
    process.exit(1);
  }
  if (args.cmd === "admin create-test-shop") return createTestShopCommand(db, args, actor);
  if (args.cmd === "admin remove-test-shop") return removeTestShopCommand(db, args, log, actor);
  if (args.cmd === "admin create-owner") return createOwner(db, args, log, actor);
  if (args.cmd === "admin adopt-sample") return adoptSample(db, args, log, actor);
  if (args.cmd === "admin clear-estimating-upload") return clearEstimatingUpload(db, args, log, actor);
  if (args.cmd === "admin active-sessions") return activeSessions(db, args);
  if (args.cmd === "admin patch-notice") return patchNotice(db, args, actor);
  try {
    let stored = [];
    try {
      stored = (await db.query(`select email from shop_owner`)).rows.map((r) => r.email);
    } catch { /* migration 0062 not applied */ }
    const owners = resolveOwners(stored, process.env);
    const email = (args.email || owners[0]).trim().toLowerCase();
    if (!owners.includes(email)) {
      console.error(`${email} is not a CROK owner. Owners: ${owners.join(", ")}`);
      await log("owner_recovery", null, email, "refused_not_owner");
      process.exit(1);
    }
    const u = (await db.query(`select id from "user" where lower(email) = $1 limit 1`, [email])).rows[0];
    if (!u) {
      console.error(`No CROK account exists for ${email} yet. The owner must sign in once first.`);
      await log("owner_recovery", null, email, "refused_no_user");
      process.exit(1);
    }
    let confirm = args.confirm.trim().toLowerCase();
    if (!confirm) {
      if (!process.stdin.isTTY) {
        console.error("Not a terminal. Pass --confirm <owner email> to confirm.");
        process.exit(1);
      }
      console.error(`This signs ${email} out everywhere${args.resetMfa ? " and clears their authenticator" : ""}, then prints a one-time password link.`);
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      confirm = (await rl.question(`Type ${email} to continue: `)).trim().toLowerCase();
      rl.close();
    }
    if (confirm !== email) {
      console.error("Confirmation didn't match. Nothing changed.");
      await log("owner_recovery", u.id, email, "cancelled");
      process.exit(1);
    }
    await db.query("begin");
    await db.query(`update auth_token set used_at = now() where user_id = $1 and purpose in ('reset','owner_recovery') and used_at is null`, [u.id]);
    const token = newToken();
    await db.query(
      `insert into auth_token (token_hash, purpose, user_id, email, expires_at) values ($1,'owner_recovery',$2,$3, now() + ($4 || ' minutes')::interval)`,
      [hashToken(token), u.id, email, String(OWNER_RECOVERY_TTL_MIN)],
    );
    // Sign out everywhere: end every session, and clear every device's authenticator pass.
    await db.query(`delete from session where "userId" = $1`, [u.id]);
    await db.query(`delete from shop_mfa_ok where user_id = $1`, [u.id]).catch(() => {});
    if (args.resetMfa) {
      await db.query(`delete from shop_mfa where user_id = $1`, [u.id]).catch(() => {});
      await db.query(`delete from shop_mfa_passkey where user_id = $1`, [u.id]).catch(() => {});
      await db.query(`delete from shop_mfa_challenge where user_id = $1`, [u.id]).catch(() => {});
      await db.query(`delete from shop_mfa_step where user_id = $1`, [u.id]).catch(() => {});
      await db.query(`delete from shop_mfa_hold where user_id = $1`, [u.id]).catch(() => {});
      await db.query(`delete from shop_mfa_method where user_id = $1`, [u.id]).catch(() => {});
      await db.query(`delete from shop_mfa_offer where user_id = $1`, [u.id]).catch(() => {});
    }
    await log("owner_recovery", u.id, email, args.resetMfa ? "issued+mfa_reset" : "issued");
    await db.query("commit");
    const base = (process.env.CROK_PUBLIC_URL || process.env.BETTER_AUTH_URL || "").trim().replace(/\/+$/, "");
    console.error(`[crok-admin] owner recovery issued for ${email} by ${actor}. Sessions revoked. Logged.`);
    // The link is the only copy; it goes to this terminal only.
    console.log(`${base || "https://<your-crok-address>"}/reset-password?token=${token}`);
    console.error(`Open it within ${OWNER_RECOVERY_TTL_MIN} minutes. It works once. Then sign in and use${args.resetMfa ? " a new" : " your"} authenticator.`);
  } catch (e) {
    await db.query("rollback").catch(() => {});
    console.error(`[crok-admin] failed: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}
async function confirmTyped(args, email, what) {
  let confirm = args.confirm.trim().toLowerCase();
  // create-owner with --email and no terminal (scripts, ssh -T): the explicit --email is the confirmation.
  if (!confirm && !process.stdin.isTTY && args.email.trim()) confirm = args.email.trim().toLowerCase();
  if (!confirm) {
    if (!process.stdin.isTTY) {
      console.error("Not a terminal. Pass --confirm <owner email> to confirm.");
      return false;
    }
    console.error(what);
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    confirm = (await rl.question(`Type ${email} to continue: `)).trim().toLowerCase();
    rl.close();
  }
  return confirm === email;
}

async function createOwner(db, args, log, actor) {
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  try {
    const email = args.email.trim().toLowerCase();
    if (!validEmail(email)) {
      console.error("Pass --email with the owner's email address.");
      process.exitCode = 2;
      return;
    }
    const existing = await q(`select email, source from shop_owner`);
    if (existing.length && !sampleOwnerOnly(existing)) {
      console.error(`An owner is already set (${existing.map((r) => r.email).join(", ")}). Use: crok admin reset-owner`);
      await log("owner_create", null, email, "refused_owner_exists");
      process.exitCode = 1;
      return;
    }
    if (!(await confirmTyped(args, email, `This makes ${email} the CROK owner and prints a one-time link to set their password.`))) {
      console.error("Confirmation didn't match. Nothing changed.");
      await log("owner_create", null, email, "cancelled");
      process.exitCode = 1;
      return;
    }
    await db.query("begin");
    const created = await createOwnerRecord(q, { email, name: args.name });
    await log("owner_create", created.userId, email, created.adopted ? "created+sample" : "created");
    await db.query("commit");
    const base = (process.env.CROK_PUBLIC_URL || process.env.BETTER_AUTH_URL || "").trim().replace(/\/+$/, "");
    console.error(`[crok-admin] owner ${email} set by ${actor}. Logged.`);
    if (created.adopted) console.error(`[crok-admin] ${email} now owns the sample shop. Its jobs and estimates are on this account.`);
    console.log(`${base || "https://<your-crok-address>"}/reset-password?token=${created.token}`);
    console.error(`Open it within ${OWNER_RECOVERY_TTL_MIN} minutes to set the password, then sign in and set up the authenticator.`);
  } catch (e) {
    await db.query("rollback").catch(() => {});
    console.error(`[crok-admin] failed: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}

async function clearEstimatingUpload(db, args, log, actor) {
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  try {
    const rows = await q(
      `select s.id, (select count(*)::int from estimating_upload_chunks c where c.upload_id = s.id) as chunks
       from estimating_upload_sessions s
       order by s.created_at`,
    );
    const picked = pickUploadSession(rows, args.id.trim());
    if (!picked.ok) {
      console.error(picked.message);
      for (const row of picked.rows) console.error(`id ${row.id} chunks ${row.chunks}`);
      process.exitCode = 2;
      return;
    }
    const chunks = picked.rows.reduce((sum, row) => sum + row.chunks, 0);
    if (!picked.rows.length) {
      console.error("[crok-admin] No unfinished estimating upload.");
      return;
    }
    console.error(`[crok-admin] upload sessions ${picked.rows.length}, chunks ${chunks}.`);
    if (!args.yes) {
      console.error("Pass --yes to remove that session and its chunks.");
      process.exitCode = 2;
      return;
    }
    await db.query("begin");
    for (const row of picked.rows) {
      await db.query(`delete from estimating_upload_sessions where id = $1`, [row.id]);
    }
    await log("estimating_upload_clear", null, "", `sessions=${picked.rows.length} chunks=${chunks}`);
    await db.query("commit");
    console.error(`[crok-admin] Cleared ${picked.rows.length} upload session and ${chunks} chunks (${actor}).`);
  } catch (e) {
    await db.query("rollback").catch(() => {});
    console.error(`[crok-admin] failed: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}

async function adoptSample(db, args, log, actor) {
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  try {
    const email = args.email.trim().toLowerCase();
    if (!validEmail(email)) {
      console.error("Pass --email with the owner's email address.");
      process.exitCode = 2;
      return;
    }
    if (!(await confirmTyped(args, email, `This seats ${email} on the sample shop. It does not change the password or the authenticator.`))) {
      console.error("Confirmation didn't match. Nothing changed.");
      await log("owner_adopt", null, email, "cancelled");
      process.exitCode = 1;
      return;
    }
    await db.query("begin");
    const result = await adoptSampleRecord(q, { email });
    const preview = await cleanupEmptyLeftoverShops(q, result.userId, { confirm: false });
    for (const line of leftoverLines(preview.plan)) console.error(`[crok-admin] ${line}`);
    const leftover = await cleanupEmptyLeftoverShops(q, result.userId, { confirm: true });
    await log("owner_adopt", result.userId, email, result.already ? "already" : "adopted");
    await db.query("commit");
    for (const shop of leftover.removed) {
      console.error(`[crok-admin] Removed empty leftover shop ${shop.shopId} (${shop.people} people). The owner login was not changed.`);
    }
    if (result.already && !leftover.removed.length) {
      console.error(`[crok-admin] ${email} is already seated on the sample shop. Nothing changed.`);
      return;
    }
    if (!result.already) {
      console.error(`[crok-admin] ${email} now owns the sample shop (${actor}). Jobs, estimates, and the other sample rows are on this account. Password and authenticator were not changed.`);
    }
  } catch (e) {
    await db.query("rollback").catch(() => {});
    console.error(`[crok-admin] failed: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}

async function createTestShopCommand(db, args, actor) {
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  let created;
  try {
    await db.query("begin");
    created = await createTestShop(q, {
      env: testShopEnv(process.env),
      name: args.name,
      prefix: args.emailPrefix,
      actor,
      passwordDir: TEST_SHOP_PASSWORD_DIR,
    });
    await db.query("commit");
    console.error(`[crok-admin] test shop "${created.name}" created by ${actor}. Logged.`);
    for (const seat of created.seats) {
      const rank = seat.role === "chief_estimator" && seat.rank != null ? ` (rank ${seat.rank})` : "";
      const label = seat.role === "owner" ? "Owner/Admin" : seat.label;
      console.error(`[crok-admin] ${label}${rank}: ${seat.email}`);
    }
    console.error(`[crok-admin] sample estimate ${created.estimateNumber}, sample job ${created.jobNumber}.`);
    console.error(`[crok-admin] passwords: ${created.passwordFile} (mode 0600). Not printed.`);
  } catch (e) {
    await db.query("rollback").catch(() => {});
    if (created?.passwordFile) await unlinkTestShopPasswordFile(created.passwordFile, TEST_SHOP_PASSWORD_DIR).catch(() => {});
    console.error(`[crok-admin] failed: ${e.message}`);
    process.exitCode = e instanceof TestShopError && e.code === "USAGE" ? 2 : 1;
  } finally {
    await db.end();
  }
}

async function removeTestShopCommand(db, args, log, actor) {
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  try {
    const name = args.name.trim();
    let confirm = args.confirm;
    if (!confirm) {
      if (!process.stdin.isTTY) {
        console.error("Not a terminal. Pass --confirm with the shop name to confirm.");
        await log("test_shop_remove", null, "", "cancelled");
        process.exitCode = 1;
        return;
      }
      console.error(`This deletes the test shop "${name}" and only the rows tagged for it.`);
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      confirm = (await rl.question(`Type ${name} to continue: `)).trim();
      rl.close();
    }
    if (confirm !== name) {
      console.error("Confirmation didn't match. Nothing changed.");
      await log("test_shop_remove", null, "", "cancelled");
      process.exitCode = 1;
      return;
    }
    let removed;
    try {
      await db.query("begin");
      removed = await removeTestShop(q, { env: testShopEnv(process.env), name, confirm, actor });
      await db.query("commit");
    } catch (e) {
      await db.query("rollback").catch(() => {});
      if (e instanceof TestShopError && e.code === "CANCELLED") await log("test_shop_remove", null, "", "cancelled");
      throw e;
    }
    const removedFile = await unlinkTestShopPasswordFile(removed.passwordFile, TEST_SHOP_PASSWORD_DIR);
    console.error(`[crok-admin] Removed test shop "${removed.name}" and its tagged rows (${actor}). Logged.`);
    if (removedFile) console.error("[crok-admin] Removed the password file. Passwords were not printed.");
  } catch (e) {
    if (!process.exitCode) {
      console.error(`[crok-admin] failed: ${e.message}`);
      process.exitCode = e instanceof TestShopError && e.code === "USAGE" ? 2 : 1;
    }
  } finally {
    await db.end();
  }
}

// Always leave with an explicit status: 0 only when the command did what was asked.
try {
  await main();
} catch (e) {
  console.error(`[crok-admin] failed: ${String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/gi, "<url>")}`);
  if (!process.exitCode) process.exitCode = 1;
}
process.exit(process.exitCode ?? 0);
