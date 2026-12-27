import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  deviceLabel,
  deviceTarget,
  endAllSessions,
  firstLivePass,
  listDevicePasses,
  mfaPassLive,
  mintMfaPass,
  revokeAllMfaPasses,
  revokeDevice,
  revokeSessionMfaPass,
  type Q,
} from "./mfa-pass-core.ts";

let q: Q;

before(async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`
    create table "user" (
      id text primary key,
      name text not null,
      email text not null unique,
      "emailVerified" boolean not null default true,
      "createdAt" timestamptz not null default now(),
      "updatedAt" timestamptz not null default now()
    );
    create table "session" (
      id text primary key,
      "expiresAt" timestamptz not null,
      token text not null unique,
      "createdAt" timestamptz not null default now(),
      "updatedAt" timestamptz not null default now(),
      "ipAddress" text,
      "userAgent" text,
      "userId" text not null references "user" (id) on delete cascade
    );
  `);
  const root = join(import.meta.dirname, "..", "..", "..", "migrations");
  await db.exec(readFileSync(join(root, "0015_shop_mfa.sql"), "utf8"));
  await db.exec(readFileSync(join(root, "0096_mfa_session_pass.sql"), "utf8"));
  q = (async (text: string, params: unknown[] = []) => (await db.query(text, params)).rows) as Q;
});

async function person(id: string) {
  await q(`insert into "user" (id, name, email) values ($1, $1, $2)`, [id, `${id}@shop.test`]);
}

async function openSession(id: string, userId: string, hours: number, userAgent = "", usedHoursAgo = 0) {
  await q(
    `insert into "session" (id, token, "userId", "expiresAt", "updatedAt", "userAgent")
     values ($1, $2, $3, now() + ($4 || ' hours')::interval, now() - ($5 || ' hours')::interval, $6)`,
    [id, `tok-${id}`, userId, String(hours), String(usedHoursAgo), userAgent],
  );
}

describe("per-device authenticator passes", () => {
  it("keeps two sessions verified at the same time", async () => {
    await person("ada");
    await openSession("ada-phone", "ada", 24);
    await openSession("ada-pc", "ada", 24);
    await openSession("ada-fresh", "ada", 24);
    const phone = await mintMfaPass(q, "ada", "ada-phone");
    const pc = await mintMfaPass(q, "ada", "ada-pc");
    assert.notEqual(phone, pc);
    assert.equal(await mfaPassLive(q, "ada", phone, "ada-phone"), true);
    assert.equal(await mfaPassLive(q, "ada", pc, "ada-pc"), true, "the computer stays verified after the phone signs in");
    assert.equal(await mfaPassLive(q, "ada", phone, "ada-pc"), false, "a phone pass does not unlock the computer");
    assert.equal(await mfaPassLive(q, "ada", pc, "ada-fresh"), false, "a new session still has to enter the code");
    await person("bea");
    assert.equal(await mfaPassLive(q, "bea", pc, "ada-pc"), false);
    assert.equal(await mfaPassLive(q, "ada", "", "ada-pc"), false);

    const again = await mintMfaPass(q, "ada", "ada-phone");
    assert.notEqual(again, phone);
    assert.equal(await mfaPassLive(q, "ada", phone, "ada-phone"), false, "re-entering the code replaces only that device");
    assert.equal(await mfaPassLive(q, "ada", again, "ada-phone"), true);
    assert.equal(await mfaPassLive(q, "ada", pc, "ada-pc"), true);

    const hours = await q<{ h: number }>(
      `select extract(epoch from (expires_at - now())) / 3600 as h from shop_mfa_ok where session_id = 'ada-pc'`,
    );
    assert.ok(Math.abs(Number(hours[0]!.h) - 12) < 0.05, "12-hour cap");
  });

  it("ends a pass when its session ends, and when the 12-hour cap passes", async () => {
    await person("cam");
    await openSession("cam-phone", "cam", 24);
    await openSession("cam-pc", "cam", 24);
    const phone = await mintMfaPass(q, "cam", "cam-phone");
    const pc = await mintMfaPass(q, "cam", "cam-pc");
    await q(`update "session" set "expiresAt" = now() - interval '1 minute' where id = 'cam-phone'`);
    assert.equal(await mfaPassLive(q, "cam", phone, "cam-phone"), false);
    assert.equal(await mfaPassLive(q, "cam", pc, "cam-pc"), true);
    await q(`update "session" set "expiresAt" = now() + interval '12 hours' where id = 'cam-phone'`);
    const reminted = await mintMfaPass(q, "cam", "cam-phone");
    await q(`update shop_mfa_ok set expires_at = now() - interval '1 second' where session_id = 'cam-phone'`);
    assert.equal(await mfaPassLive(q, "cam", reminted, "cam-phone"), false, "the 12-hour cap wins even if the session is still open");
    assert.equal(await mfaPassLive(q, "cam", pc, "cam-pc"), true);
  });

  it("revokes both sessions' passes together", async () => {
    await person("dee");
    await openSession("dee-phone", "dee", 24);
    await openSession("dee-pc", "dee", 24);
    const phone = await mintMfaPass(q, "dee", "dee-phone");
    const pc = await mintMfaPass(q, "dee", "dee-pc");
    assert.equal(await mfaPassLive(q, "dee", phone, "dee-phone"), true);
    assert.equal(await mfaPassLive(q, "dee", pc, "dee-pc"), true);
    await revokeAllMfaPasses(q, "dee");
    assert.equal((await q(`select token from shop_mfa_ok where user_id = 'dee'`)).length, 0);
    assert.equal(await mfaPassLive(q, "dee", phone, "dee-phone"), false);
    assert.equal(await mfaPassLive(q, "dee", pc, "dee-pc"), false);

    const phoneAgain = await mintMfaPass(q, "dee", "dee-phone");
    const pcAgain = await mintMfaPass(q, "dee", "dee-pc");
    await q(`delete from "session" where "userId" = 'dee'`);
    assert.equal(await mfaPassLive(q, "dee", phoneAgain, "dee-phone"), false);
    assert.equal(await mfaPassLive(q, "dee", pcAgain, "dee-pc"), false);
    assert.equal(
      (await q(`select token from shop_mfa_ok where user_id = 'dee'`)).length,
      0,
      "ending the sessions removes both passes",
    );
  });

  it("refuses a pass when there is no live session", async () => {
    await person("eli");
    await assert.rejects(() => mintMfaPass(q, "eli", ""), /Sign in again/);
    await assert.rejects(() => mintMfaPass(q, "eli", "missing"), /Sign in again/);
    await openSession("eli-gone", "eli", 1);
    await q(`update "session" set "expiresAt" = now() - interval '1 second' where id = 'eli-gone'`);
    await assert.rejects(() => mintMfaPass(q, "eli", "eli-gone"), /Sign in again/);
  });

  it("wires revocation through sign-out, reset, removal, and signing out everywhere", () => {
    const read = (rel: string) => readFileSync(join(import.meta.dirname, "..", "..", "..", rel), "utf8");
    const mfa = read("src/lib/mfa.ts");
    const clear = mfa.slice(mfa.indexOf("export const mfaClear"), mfa.indexOf("export const listMfaPeople"));
    assert.match(clear, /revokeSessionMfaPass/);
    assert.doesNotMatch(clear, /revokeAllMfaPasses/);
    const reset = mfa.slice(mfa.indexOf("export const resetMfa"));
    assert.match(reset, /revokeAllMfaPasses/);
    for (const file of ["src/lib/auth/reset.server.ts", "src/lib/auth/invite.server.ts", "src/lib/remove-people.ts"]) {
      assert.match(read(file), /revokeAllMfaPasses/, file);
    }
    const devices = read("src/lib/signed-in-devices.ts");
    assert.match(devices, /authMiddleware/);
    assert.match(devices, /endAllSessions/);
    assert.match(devices, /revokeDevice/);
    assert.match(devices, /listDevicePasses/);
    assert.match(read("src/routes/me.settings.tsx"), /SignedInDevices/);
    assert.match(read("src/components/shop-mfa.tsx"), /Signed-in devices/);
    assert.match(read("src/components/shop-mfa.tsx"), /SignedInDevices/);
    const panel = read("src/components/signed-in-devices.tsx");
    assert.match(panel, /Signed-in devices/);
    assert.match(panel, /Sign out everywhere/);
    assert.match(panel, /Revoke/);
    const admin = read("scripts/crok-admin.mjs");
    assert.match(admin, /delete from session where "userId" = \$1/);
    assert.match(admin, /delete from shop_mfa_ok where user_id = \$1/);
    assert.match(read("src/lib/auth/mfa-enforce.server.ts"), /firstLivePass/);
    assert.match(read("src/lib/auth/middleware.ts"), /assertMfaPassed\(session\.userId, session\.sessionId, context\.mfaToken\)/);
    assert.match(read("src/lib/auth/middleware.ts"), /sessionId/);
    const migration = read("migrations/0096_mfa_session_pass.sql");
    assert.match(migration, /session_id/);
    assert.match(migration, /on delete cascade/);
    assert.doesNotMatch(read("src/lib/auth/mfa-pass-core.ts"), /delete from shop_mfa_ok where user_id = \$1 or expires_at/);
  });

  it("sign-out clears only that device's pass", async () => {
    await person("fay");
    await openSession("fay-phone", "fay", 24);
    await openSession("fay-pc", "fay", 24);
    const phone = await mintMfaPass(q, "fay", "fay-phone");
    const pc = await mintMfaPass(q, "fay", "fay-pc");
    await revokeSessionMfaPass(q, "fay", "fay-phone");
    assert.equal(await mfaPassLive(q, "fay", phone, "fay-phone"), false);
    assert.equal(await mfaPassLive(q, "fay", pc, "fay-pc"), true, "the computer stays verified after the phone signs out");
    await revokeSessionMfaPass(q, "fay", "");
    assert.equal(await mfaPassLive(q, "fay", pc, "fay-pc"), true, "a missing session id does not clear the rest");
  });

  it("lists each device pass and revoke ends only that device", async () => {
    await person("gia");
    await openSession(
      "gia-phone",
      "gia",
      24,
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1",
      1,
    );
    await openSession(
      "gia-pc",
      "gia",
      24,
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
      0,
    );
    await mintMfaPass(q, "gia", "gia-phone");
    await mintMfaPass(q, "gia", "gia-pc");
    const listed = await listDevicePasses(q, "gia", "gia-pc");
    assert.equal(listed.length, 2);
    assert.equal(listed[0]?.device, "Chrome on Windows");
    assert.equal(listed[0]?.current, true);
    assert.equal(listed[1]?.device, "Safari on iPhone");
    assert.equal(listed[1]?.current, false);
    assert.ok(listed[0]?.created);
    assert.ok(listed[0]?.lastUsed);
    assert.equal(listed.some((d) => "token" in d), false);
    assert.equal(await revokeDevice(q, "gia", "gia-phone"), true);
    const left = await listDevicePasses(q, "gia", "gia-pc");
    assert.deepEqual(left.map((d) => d.sessionId), ["gia-pc"]);
    assert.equal((await q(`select id from "session" where id = 'gia-phone'`)).length, 0);
    assert.equal(deviceLabel(""), "Unknown device");
    assert.equal(deviceTarget("gia", undefined, false), "gia");
    assert.equal(deviceTarget("gia", "gia", false), "gia");
    assert.throws(() => deviceTarget("gia", "someone-else", false), /owner/);
    assert.equal(deviceTarget("owner", "gia", true), "gia");
  });

  it("sign out everywhere clears every pass and every session", async () => {
    await person("hal");
    await openSession("hal-phone", "hal", 24);
    await openSession("hal-pc", "hal", 24);
    const phone = await mintMfaPass(q, "hal", "hal-phone");
    const pc = await mintMfaPass(q, "hal", "hal-pc");
    await endAllSessions(q, "hal");
    assert.equal(await mfaPassLive(q, "hal", phone, "hal-phone"), false);
    assert.equal(await mfaPassLive(q, "hal", pc, "hal-pc"), false);
    assert.equal((await q(`select id from "session" where "userId" = 'hal'`)).length, 0);
    assert.equal((await q(`select token from shop_mfa_ok where user_id = 'hal'`)).length, 0);
  });
});

describe("first live pass", () => {
  it("finds the live token among stale and blank ones, and says null when none is live", async () => {
    await person("zed");
    await openSession("zed-pc", "zed", 24);
    const live = await mintMfaPass(q, "zed", "zed-pc");
    // A stale cookie must not hide a live remembered pass (the lock screen and the server agree).
    assert.equal(await firstLivePass(q, "zed", "zed-pc", ["stale-cookie", "", undefined, live]), live);
    assert.equal(await firstLivePass(q, "zed", "zed-pc", ["stale-cookie", "  ", null]), null);
    assert.equal(await firstLivePass(q, "zed", "zed-pc", []), null);
    assert.equal(await firstLivePass(q, "zed", "other-session", [live]), null, "another sign-in does not count");
    await q(`update shop_mfa_ok set expires_at = now() - interval '1 minute' where session_id = 'zed-pc'`);
    assert.equal(await firstLivePass(q, "zed", "zed-pc", [live]), null, "past 12 hours the pass is gone");
  });
});
