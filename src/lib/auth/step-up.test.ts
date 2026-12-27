import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hashPassword } from "better-auth/crypto";
import { confirmAccountStepUp, STEP_UP_MFA_BAD, STEP_UP_MFA_MISSING, STEP_UP_NO_PASSWORD, STEP_UP_PASSWORD, STEP_UP_SURE } from "./step-up.ts";
import { totpCode } from "../totp.ts";

const SECRET = "JBSWY3DPEHPK3PXP";

describe("purge confirm", () => {
  it("requires the account password and a live authenticator code", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table account (
        id text primary key,
        "userId" text not null,
        "providerId" text not null,
        password text
      );
      create table shop_mfa (
        user_id text primary key,
        secret text not null,
        enabled boolean not null default false,
        fails int not null default 0,
        locked_until timestamptz
      );
    `);
    const password = "correct horse battery";
    const hash = await hashPassword(password);
    await q(`insert into account (id, "userId", "providerId", password) values ('a', 'ada', 'credential', $1)`, [hash]);
    await q(`insert into shop_mfa (user_id, secret, enabled) values ('ada', $1, true)`, [SECRET]);

    const missing = await confirmAccountStepUp(q, "ada", password, "000000");
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.message, STEP_UP_MFA_BAD);

    const wrong = await confirmAccountStepUp(q, "ada", "nope-nope-nope", await totpCode(SECRET));
    assert.equal(wrong.ok, false);
    if (!wrong.ok) assert.equal(wrong.message, STEP_UP_PASSWORD);

    const code = await totpCode(SECRET);
    const ok = await confirmAccountStepUp(q, "ada", password, code);
    assert.deepEqual(ok, { ok: true });

    await q(`delete from account where "userId" = 'ada'`);
    const bare = await confirmAccountStepUp(q, "ada", password, code);
    assert.equal(bare.ok, false);
    if (!bare.ok) assert.equal(bare.message, STEP_UP_NO_PASSWORD);

    await q(`insert into account (id, "userId", "providerId", password) values ('b', 'sam', 'credential', $1)`, [hash]);
    const noMfa = await confirmAccountStepUp(q, "sam", password, code);
    assert.equal(noMfa.ok, false);
    if (!noMfa.ok) assert.equal(noMfa.message, STEP_UP_MFA_MISSING);
  });

  it("asks once before purging every unused catalog", () => {
    const src = readFileSync(join(import.meta.dirname, "../shop-catalogs.ts"), "utf8");
    const start = src.indexOf("export const purgeUnusedShopCatalogs");
    assert.ok(start > 0);
    const fn = src.slice(start);
    assert.match(fn, /authMiddleware/);
    assert.match(fn, /if \(!data\.sure\) throw new Error\(STEP_UP_SURE\)/);
    assert.equal(STEP_UP_SURE.length > 0, true);
    assert.equal(fn.match(/confirmAccountPassword\(/g)?.length, 1);
    assert.equal(fn.match(/commitMajorStep\(/g)?.length, 1);
    assert.ok(fn.indexOf("confirmAccountPassword(") < fn.indexOf("purgeUnusedCatalogs("));
    assert.ok(fn.indexOf("commitMajorStep(") < fn.indexOf("purgeUnusedCatalogs("));
    assert.match(fn, /assertManager\(me\)/);
    assert.doesNotMatch(fn, /noteChange\([\s\S]*data\.password/);
  });
});
