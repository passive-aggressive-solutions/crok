/**
 * Deactivated employees lose sign-in: lockout rule, revocation of every token table,
 * multi-shop seats, reactivation, owner refusal, and the wiring into sign-in and sessions.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { before, beforeEach, describe, it } from "node:test";
import {
  OWNER_STAYS,
  REVOKED_TABLES,
  assertMayDeactivate,
  employmentAllows,
  lockedOut,
  revokeSignIn,
  type Q,
} from "./employment-lock-core.ts";
import { DEACTIVATE_CONFIRM, setEmployeeActiveInShop } from "../people-roster.ts";

const root = join(import.meta.dirname, "..", "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const OWNER = "owner@example.com";
const protectedEmail = (e: string) => e === OWNER;

const SCHEMA = `
  create table employees (id serial primary key, shop_id text not null, user_id text, name text not null default '',
    email text not null default '', role text not null default 'estimator', active boolean not null default true);
  create table "user" (id text primary key, email text not null);
  create table "session" (id text primary key, "userId" text not null, token text not null, "expiresAt" timestamptz not null);
  create table "account" (id text primary key, "userId" text not null, "providerId" text not null, password text);
  create table "verification" (id text primary key, identifier text not null, value text not null, "expiresAt" timestamptz not null);
  create table auth_token (token_hash text primary key, purpose text not null, user_id text not null, email text not null, expires_at timestamptz not null, used_at timestamptz);
  create table auth_enroll_ok (user_id text primary key, via text not null);
  create table employee_invite (token_hash text primary key, shop_id text not null, employee_id integer, email text not null,
    issued_by text not null default 'x', expires_at timestamptz not null default now() + interval '1 day', used_at timestamptz, revoked_at timestamptz);
  create table windows_seat (shop_id text not null, email text not null, windows_login text not null, primary key (shop_id, email));
  create table windows_launch (id text primary key, shop_id text not null, user_id text not null, expires_at timestamptz not null default now());
  create table api_key (id text primary key, shop_id text not null, created_by text not null, revoked_at timestamptz);
  create table shop_mfa (user_id text primary key, enabled boolean);
  create table shop_mfa_ok (token text primary key, user_id text not null);
  create table shop_mfa_passkey (id text primary key, user_id text not null);
  create table shop_mfa_challenge (id text primary key, user_id text not null);
  create table shop_mfa_step (id text primary key, user_id text not null);
  create table shop_mfa_hold (user_id text not null, action text not null);
  create table shop_mfa_method (user_id text not null, method text not null);
  create table shop_mfa_offer (user_id text primary key);
`;

let q: Q;
let reset: () => Promise<void>;

async function seedUser(userId: string, email: string) {
  await q(`insert into "user" (id, email) values ($1, $2)`, [userId, email]);
  await q(`insert into "session" (id, "userId", token, "expiresAt") values ($1, $2, $1, now() + interval '1 day')`, [`s-${userId}`, userId]);
  await q(`insert into "account" (id, "userId", "providerId", password) values ($1, $2, 'credential', 'x')`, [`a-${userId}`, userId]);
  await q(`insert into "verification" (id, identifier, value, "expiresAt") values ($1, $2, $3, now() + interval '1 hour')`, [`v-${userId}`, `reset-password:tok-${userId}`, userId]);
  await q(`insert into auth_token (token_hash, purpose, user_id, email, expires_at) values ($1, 'reset', $2, $3, now() + interval '1 hour')`, [`t-${userId}`, userId, email]);
  await q(`insert into auth_enroll_ok (user_id, via) values ($1, 'invite')`, [userId]);
  await q(`insert into windows_launch (id, shop_id, user_id) values ($1, 'harbor', $2)`, [`w-${userId}`, userId]);
  await q(`insert into api_key (id, shop_id, created_by) values ($1, 'harbor', $2)`, [`k-${userId}`, userId]);
  await q(`insert into windows_seat (shop_id, email, windows_login) values ('harbor', $1, 'jp')`, [email]);
  for (const t of ["shop_mfa_ok", "shop_mfa_passkey", "shop_mfa_challenge", "shop_mfa_step"]) {
    await q(`insert into ${t} values ($1, $2)`, [`${t}-${userId}`, userId]);
  }
  await q(`insert into shop_mfa (user_id, enabled) values ($1, true)`, [userId]);
  await q(`insert into shop_mfa_hold values ($1, 'x')`, [userId]);
  await q(`insert into shop_mfa_method values ($1, 'totp')`, [userId]);
  await q(`insert into shop_mfa_offer values ($1)`, [userId]);
}

async function employee(shopId: string, userId: string | null, email: string, role = "estimator") {
  const row = await q<{ id: number }>(
    `insert into employees (shop_id, user_id, email, role, active) values ($1, $2, $3, $4, true) returning id`,
    [shopId, userId, email, role],
  );
  const id = Number(row[0]!.id);
  await q(`insert into employee_invite (token_hash, shop_id, employee_id, email) values ($1, $2, $3, $4)`, [`i-${id}`, shopId, id, email]);
  return id;
}

async function count(table: string, where: string, params: unknown[]): Promise<number> {
  const r = await q<{ n: number }>(`select count(*)::int as n from ${table} where ${where}`, params);
  return Number(r[0]!.n);
}

const deactivate = (id: number, shopId = "harbor") => setEmployeeActiveInShop(q, { id, shopId, active: false, protectedEmail });
const signInOk = (userId: string, email: string) => employmentAllows(q, userId, email, protectedEmail(email));

describe("deactivated employee lockout", () => {
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(SCHEMA);
    q = (async (text: string, params: unknown[] = []) => (await db.query(text, params)).rows) as Q;
    reset = async () => {
      const tables = ["employees", `"user"`, `"session"`, `"account"`, `"verification"`, ...REVOKED_TABLES.filter(
        (t) => !["session", "account", "verification"].includes(t))];
      await db.exec(`truncate ${[...new Set(tables)].join(", ")} restart identity`);
    };
  });
  beforeEach(async () => reset());

  it("the rule: locked only with rows and none active, never when exempt", () => {
    assert.equal(lockedOut({ total: 1, active: 0 }, false), true);
    assert.equal(lockedOut({ total: 2, active: 1 }, false), false);
    assert.equal(lockedOut({ total: 0, active: 0 }, false), false);
    assert.equal(lockedOut({ total: 1, active: 0 }, true), false);
  });

  it("an inactive user is denied sign-in", async () => {
    await seedUser("u1", "jason@harbor.test");
    const id = await employee("harbor", "u1", "jason@harbor.test");
    assert.equal(await signInOk("u1", "jason@harbor.test"), true);
    await deactivate(id);
    assert.equal(await signInOk("u1", "jason@harbor.test"), false);
    // Matched by email too, when the row was never linked to the login.
    await seedUser("u2", "pat@harbor.test");
    const pat = await employee("harbor", null, "Pat@Harbor.test ");
    await deactivate(pat);
    assert.equal(await signInOk("u2", "pat@harbor.test"), false);
  });

  it("an existing session is rejected and removed after deactivation", async () => {
    await seedUser("u1", "jason@harbor.test");
    const id = await employee("harbor", "u1", "jason@harbor.test");
    assert.equal(await count(`"session"`, `"userId" = 'u1'`, []), 1);
    const change = await deactivate(id);
    assert.equal(change.everywhere, true);
    assert.equal(await count(`"session"`, `"userId" = 'u1'`, []), 0);
    assert.equal(await signInOk("u1", "jason@harbor.test"), false);
  });

  it("a person active in another shop keeps that shop and their sign-in", async () => {
    await seedUser("u1", "jason@harbor.test");
    const here = await employee("harbor", "u1", "jason@harbor.test");
    const there = await employee("bay", "u1", "jason@harbor.test");
    const change = await deactivate(here);
    assert.equal(change.everywhere, false);
    assert.equal(await signInOk("u1", "jason@harbor.test"), true);
    assert.equal(await count(`"session"`, `"userId" = 'u1'`, []), 1);
    assert.equal(await count("account", `"userId" = 'u1'`, []), 1);
    // This shop's invite, seat, launch ticket and keys are gone; the other shop's invite stays.
    assert.equal(await count("employee_invite", `employee_id = $1 and revoked_at is null`, [here]), 0);
    assert.equal(await count("employee_invite", `employee_id = $1 and revoked_at is null`, [there]), 1);
    assert.equal(await count("windows_seat", `shop_id = 'harbor'`, []), 0);
    assert.equal(await count("api_key", `revoked_at is null`, []), 0);
    const active = await q<{ shop_id: string }>(`select shop_id from employees where active = true`);
    assert.deepEqual(active.map((r) => r.shop_id), ["bay"]);
  });

  it("revocation clears every token table for a user with no active shop", async () => {
    await seedUser("u1", "jason@harbor.test");
    await seedUser("u9", "keep@harbor.test");
    await employee("harbor", "u9", "keep@harbor.test");
    const id = await employee("harbor", "u1", "jason@harbor.test");
    const change = await deactivate(id);
    for (const t of REVOKED_TABLES) assert.ok(change.revoked.includes(t), `revoked ${t}`);
    const byUser: [string, string][] = [
      [`"session"`, `"userId"`], ["account", `"userId"`], ["auth_token", "user_id"], ["auth_enroll_ok", "user_id"],
      ["windows_launch", "user_id"], ["shop_mfa", "user_id"], ["shop_mfa_ok", "user_id"], ["shop_mfa_passkey", "user_id"],
      ["shop_mfa_challenge", "user_id"], ["shop_mfa_step", "user_id"], ["shop_mfa_hold", "user_id"],
      ["shop_mfa_method", "user_id"], ["shop_mfa_offer", "user_id"],
    ];
    for (const [t, col] of byUser) {
      assert.equal(await count(t, `${col} = 'u1'`, []), 0, t);
      assert.equal(await count(t, `${col} = 'u9'`, []), 1, `${t} untouched for others`);
    }
    assert.equal(await count(`"verification"`, `value = 'u1'`, []), 0);
    assert.equal(await count(`"verification"`, `value = 'u9'`, []), 1);
    assert.equal(await count("windows_seat", `email = 'jason@harbor.test'`, []), 0);
    assert.equal(await count("api_key", `created_by = 'u1' and revoked_at is null`, []), 0);
    assert.equal(await count("api_key", `created_by = 'u9' and revoked_at is null`, []), 1);
    assert.equal(await count("employee_invite", `email = 'jason@harbor.test' and revoked_at is null`, []), 0);
    assert.equal(await count("employee_invite", `email = 'keep@harbor.test' and revoked_at is null`, []), 1);
  });

  it("revokeSignIn skips tables a fresh install does not have yet", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const bare = new PGlite();
    const bq = (async (text: string, params: unknown[] = []) => (await bare.query(text, params)).rows) as Q;
    const done = await revokeSignIn(bq, { shopId: "harbor", employeeId: 1, userId: "u1", email: "a@b.test", everywhere: true });
    assert.deepEqual(done, []);
    await bare.close();
  });

  it("reactivation does not bring tokens back; they sign in fresh", async () => {
    await seedUser("u1", "jason@harbor.test");
    const id = await employee("harbor", "u1", "jason@harbor.test");
    await deactivate(id);
    const back = await setEmployeeActiveInShop(q, { id, shopId: "harbor", active: true, protectedEmail });
    assert.deepEqual(back.revoked, []);
    assert.equal(await signInOk("u1", "jason@harbor.test"), true);
    for (const t of [`"session"`, "account", "auth_token", "shop_mfa_ok", "windows_launch"]) {
      const col = t.startsWith('"') || t === "account" ? `"userId"` : "user_id";
      assert.equal(await count(t, `${col} = 'u1'`, []), 0, t);
    }
    assert.equal(await count("employee_invite", `employee_id = $1 and revoked_at is null`, [id]), 0);
  });

  it("the owner role and the software owner can never be deactivated", async () => {
    await seedUser("o1", "boss@harbor.test");
    const owner = await employee("harbor", "o1", "boss@harbor.test", "owner");
    await assert.rejects(() => deactivate(owner), new RegExp(OWNER_STAYS));
    await seedUser("d1", OWNER);
    const doug = await employee("harbor", "d1", OWNER, "admin");
    await assert.rejects(() => deactivate(doug), new RegExp(OWNER_STAYS));
    const still = await q<{ n: number }>(`select count(*)::int as n from employees where active = true`);
    assert.equal(Number(still[0]!.n), 2);
    assert.equal(await count(`"session"`, `"userId" in ('o1','d1')`, []), 2);
    assert.throws(() => assertMayDeactivate({ role: "estimator", email: " Owner@Example.com " }, protectedEmail), /owner/);
    // The software owner is exempt from the lock even with only inactive rows.
    await q(`update employees set active = false where id = $1`, [doug]);
    assert.equal(await signInOk("d1", OWNER), true);
  });
});

describe("lockout wiring", () => {
  it("session validation checks active employment", () => {
    const src = read("src/lib/auth/verify.server.ts");
    const body = src.slice(src.indexOf("export async function getVerifiedSession"), src.indexOf("export async function getSessionUser"));
    assert.match(body, /employmentAllowsLogin\(userId/);
    assert.match(src, /getSessionUser[\s\S]*getVerifiedSession\(bearerToken\)/);
    assert.match(src, /requireUserId[\s\S]*getSessionUser\(bearerToken\)/);
  });

  it("every sign-in path is refused a session (Better Auth session.create hook)", () => {
    const src = read("src/lib/auth/server.ts");
    assert.match(src, /databaseHooks: \{\s*\/\/[^\n]*\n[^\n]*\n\s*session: \{\s*create: \{\s*before:/);
    assert.match(src, /sessionUserAllowed\(session\.userId\)\)\) return false/);
  });

  it("password reset is refused for inactive employees", () => {
    const src = read("src/lib/auth/reset.server.ts");
    const request = src.slice(src.indexOf("export async function requestPasswordReset"), src.indexOf("async function takeToken"));
    assert.ok(request.indexOf("emailIsApproved(email)") > 0 && request.indexOf("emailIsApproved(email)") < request.indexOf("issue(sql"));
    const confirm = src.slice(src.indexOf("export async function confirmPasswordReset"), src.indexOf("export async function requestEmailVerification"));
    assert.ok(confirm.indexOf("emailIsApproved(t.email)") > 0 && confirm.indexOf("emailIsApproved(t.email)") < confirm.indexOf("hashPassword("));
  });

  it("setEmployeeActive and upsertEmployee deactivate in one transaction with revocation", () => {
    const src = read("src/lib/access.ts");
    const set = src.slice(src.indexOf("export const setEmployeeActive"), src.indexOf("async function moveCubbyToOwner"));
    assert.match(set, /inShopTransaction\(\(q\) =>\s*setEmployeeActiveInShop\(q/);
    assert.doesNotMatch(set, /update employees set active/);
    const up = src.slice(src.indexOf("export const upsertEmployee"), src.indexOf("export const setEmployeeActive"));
    assert.match(up, /inShopTransaction\(async \(q\) =>[\s\S]*updateEmployeeInShop\(q[\s\S]*setEmployeeActiveInShop\(q/);
  });

  it("the status picker confirms the revocation before marking inactive", () => {
    const ui = read("src/components/shop-access.tsx");
    assert.match(ui, /window\.confirm\(DEACTIVATE_CONFIRM\)/);
    assert.match(DEACTIVATE_CONFIRM, /sign-in access and open sessions are revoked/);
  });
});
