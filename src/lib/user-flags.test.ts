import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { STEP_UP_GRANT, type Q } from "./auth/mfa-methods-core.ts";
import { DEVELOPER_EMAILS } from "./shop.ts";
import {
  DEVELOPER_FLAG_EVENT,
  DEVELOPER_FLAG_FORBIDDEN,
  DEVELOPER_FLAG_LAST,
  DEVELOPER_FLAG_SELF,
  LEGACY_DEVELOPER_EVENT,
  commitDeveloperToggle,
  developerBitsFor,
  developerDialogBox,
  developerFlagOn,
  developerToggleGate,
  legacyDeveloperGrantCount,
  recordLegacyDeveloperGrant,
  type DeveloperToggleInput,
} from "./user-flags-core.ts";
import { parseDeveloperArgs, seedDeveloperEmail } from "../../scripts/crok-developers-core.mjs";
import { pendingMigrations } from "../../scripts/migration-plan.mjs";

const root = join(import.meta.dirname, "..", "..");
const LOCAL = { CROK_AUTH_MODE: "local" };

function runnable(sql: string): string {
  return sql.replace(/^set local [^;]+;\s*/gim, "");
}

function read(rel: string): string {
  return readFileSync(join(root, rel), "utf8");
}

async function pg() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  const q: Q = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  return { db, q };
}

async function toggleShop() {
  const { db, q } = await pg();
  await db.exec(`
    create table "user" (
      id text primary key,
      name text not null default '',
      email text not null unique
    );
    create table employees (
      id serial primary key,
      user_id text,
      name text not null default '',
      email text not null default '',
      role text not null default 'estimator',
      active boolean not null default true
    );
    create table user_flags (
      user_id text not null,
      flag text not null,
      enabled boolean not null default true,
      granted_by text,
      granted_at timestamptz not null default now(),
      revoked_by text,
      revoked_at timestamptz,
      note text not null default '',
      primary key (user_id, flag),
      constraint user_flags_flag_check check (flag in ('developer'))
    );
    create table auth_event_log (
      id bigserial primary key,
      at timestamptz not null default now(),
      event text not null,
      user_id text,
      email_hash text not null default '',
      ip text not null default '',
      detail text not null default ''
    );
    create table "session" (
      id text primary key,
      "userId" text not null,
      "expiresAt" timestamptz not null default now() + interval '1 day'
    );
    create table shop_mfa_step (
      id text primary key,
      user_id text not null,
      action text not null,
      scope text not null default '',
      method text not null,
      challenge_id text not null default '',
      expires_at timestamptz not null,
      used_at timestamptz,
      created_at timestamptz not null default now()
    );
  `);
  await q(
    `insert into "user" (id, name, email) values
      ('ada', 'Ada', 'ada@example.com'),
      ('owen', 'Owen', 'owen@example.com'),
      ('est', 'Est', 'est@example.com'),
      ('sam', 'Sam', 'sam@example.com')`,
  );
  await q(`insert into employees (user_id, name, email, role) values ('sam', 'Sam', 'sam@example.com', 'estimator')`);
  return { db, q };
}

async function grant(q: Q, id: string, userId: string, scope: string) {
  await q(
    `insert into shop_mfa_step (id, user_id, action, scope, method, expires_at)
     values ($1, $2, 'people.developer', $3, 'passkey', now() + interval '10 minutes')`,
    [id, userId, scope],
  );
}

const admin = (target: string, enabled: boolean, sessionId = ""): DeveloperToggleInput => ({
  actorId: "ada",
  actorIsOwner: false,
  actorRole: "admin",
  targetUserId: target,
  enabled,
  sessionId,
});

describe("developer flag rules", () => {
  it("grants from the flag or the legacy rule, and logs only the legacy miss", () => {
    const email = developerBitsFor({ userId: "sam", role: "estimator", developerFlag: false, developerEmail: true });
    assert.equal(email.isDeveloper, true);
    assert.equal(email.platformDeveloper, true);
    assert.equal(email.legacyDeveloper, true);
    const flagged = developerBitsFor({ userId: "sam", role: "estimator", developerFlag: true, developerEmail: true });
    assert.equal(flagged.legacyDeveloper, false);
    assert.equal(flagged.platformDeveloper, true);
    const role = developerBitsFor({ userId: "sam", role: "developer", developerFlag: false, developerEmail: false });
    assert.equal(role.isDeveloper, true);
    assert.equal(role.platformDeveloper, false);
    assert.equal(role.legacyDeveloper, true);
    const devUser = developerBitsFor({ userId: "dev-user", role: "viewer", developerFlag: false, developerEmail: false });
    assert.equal(devUser.platformDeveloper, true);
    assert.equal(devUser.legacyDeveloper, true);
    const plain = developerBitsFor({ userId: "sam", role: "estimator", developerFlag: false, developerEmail: false });
    assert.equal(plain.isDeveloper, false);
    assert.equal(plain.legacyDeveloper, false);
  });

  it("refuses the wrong person, a self-grant, and an admin turning off the last developer", () => {
    const base = {
      actorId: "ada",
      actorIsOwner: false,
      actorRole: "admin",
      targetUserId: "sam",
      targetExists: true,
      enabled: true,
      targetEnabled: false,
      enabledCount: 0,
    };
    assert.equal(developerToggleGate({ ...base, actorRole: "estimator" }).ok, false);
    assert.equal(developerToggleGate({ ...base, actorRole: "estimator" }).ok === false
      ? (developerToggleGate({ ...base, actorRole: "estimator" }) as { ok: false; error: string }).error
      : "", DEVELOPER_FLAG_FORBIDDEN);
    const self = developerToggleGate({ ...base, targetUserId: "ada" });
    assert.equal(self.ok, false);
    if (!self.ok) assert.equal(self.error, DEVELOPER_FLAG_SELF);
    const last = developerToggleGate({ ...base, enabled: false, targetEnabled: true, enabledCount: 1 });
    assert.equal(last.ok, false);
    if (!last.ok) assert.equal(last.error, DEVELOPER_FLAG_LAST);
    const ownerLast = developerToggleGate({ ...base, actorIsOwner: true, actorRole: "owner", enabled: false, targetEnabled: true, enabledCount: 1 });
    assert.equal(ownerLast.ok, true);
    const second = developerToggleGate({ ...base, enabled: false, targetEnabled: true, enabledCount: 2 });
    assert.equal(second.ok, true);
    const missing = developerToggleGate({ ...base, targetExists: false });
    assert.equal(missing.ok, false);
  });

  it("keeps the dialog inside the viewport without a second scroller", () => {
    const low = developerDialogBox({ top: 560, bottom: 590, left: 700 }, { width: 800, height: 600 });
    assert.ok(low.top >= 8);
    assert.ok(low.left >= 8);
    assert.ok(low.left + low.width <= 792);
    assert.ok(low.top + low.maxHeight <= 592);
    const edge = developerDialogBox({ top: 40, bottom: 80, left: 900 }, { width: 640, height: 480 });
    assert.ok(edge.left + edge.width <= 632);
    assert.ok(edge.top + edge.maxHeight <= 472);
    const ui = read("src/components/shop-access.tsx");
    const at = ui.indexOf('data-testid="developer-flag-dialog"');
    const dialog = ui.slice(at, at + 500);
    assert.ok(at > 0);
    assert.match(dialog, /overflow-hidden/);
    assert.doesNotMatch(dialog, /overflow-auto|overflow-y-auto/);
    assert.match(ui, /createPortal/);
    assert.match(ui, /flex flex-wrap gap-2/);
    assert.match(ui, /action="people\.developer"/);
    assert.match(ui, /Developer Test Mode/);
    const access = read("src/lib/access.ts");
    assert.match(access, /developerFlag = false/);
    assert.match(access, /recordLegacyDeveloperGrant/);
    assert.match(access, /developerFlagOn/);
    const diag = read("src/components/diagnostics-core.tsx");
    assert.match(diag, /data-testid="legacy-developer-grants"/);
    assert.match(diag, /Legacy developer grants/);
    const up = read("migrations/0231_user_flags.sql");
    assert.doesNotMatch(up, /alter\s+table\s+"user"/i);
    assert.doesNotMatch(up, /alter\s+table\s+user\b/i);
    for (const email of DEVELOPER_EMAILS) assert.equal(up.includes(email), true, email);
  });
});

describe("migration 0231 seeds developers and the down path removes them", () => {
  it("seeds the shipped address and active developer roles, then reverses", async () => {
    const { db, q } = await pg();
    await db.exec(read("migrations/0001_auth.sql"));
    await db.exec(read("migrations/0010_shop_access.sql"));
    await db.exec(`create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())`);
    const user = async (id: string, email: string) => {
      await q(
        `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ($1, $2, $3, true, now(), now())`,
        [id, id, email],
      );
    };
    await user("user-dev-email", "dev@example.com");
    await user("user-role", "role.dev@example.com");
    await user("user-both", "both.dev@example.com");
    await user("user-shop-b", "shop.b.dev@example.com");
    await user("user-inactive", "inactive.dev@example.com");
    await user("user-plain", "plain@example.com");
    await q(
      `insert into employees (shop_id, user_id, name, email, role, active) values
        ('shop-a', 'user-role', 'Role', 'role.dev@example.com', 'developer', true),
        ('shop-a', '', 'Both', 'both.dev@example.com', 'developer', true),
        ('shop-b', 'user-shop-b', 'Shop', 'shop.b.dev@example.com', 'Developer', true),
        ('shop-a', 'user-inactive', 'Old', 'inactive.dev@example.com', 'developer', false),
        ('shop-a', 'user-plain', 'Plain', 'plain@example.com', 'estimator', true)`,
    );
    const up = runnable(read("migrations/0231_user_flags.sql"));
    await db.exec(up);
    const ids = async () => {
      const rows = await q<{ user_id: string; enabled: boolean }>(
        `select user_id, enabled from user_flags where flag = 'developer' order by user_id`,
      );
      return rows.map((row) => row.user_id);
    };
    assert.deepEqual(await ids(), ["user-both", "user-dev-email", "user-role", "user-shop-b"]);
    await q(`update user_flags set enabled = false where user_id = 'user-role'`);
    await db.exec(up);
    const afterReapply = await q<{ enabled: boolean }>(`select enabled from user_flags where user_id = 'user-role'`);
    assert.equal(afterReapply[0]?.enabled, false);
    await assert.rejects(q(`insert into user_flags (user_id, flag) values ('user-plain', 'owner')`));
    await q(`insert into _migrations (name) values ('0231_user_flags.sql')`);
    await db.exec(read("migrations/down/0231_user_flags.sql"));
    const gone = await q<{ name: string | null }>(`select to_regclass('public.user_flags') as name`);
    assert.equal(gone[0]?.name ?? null, null);
    const book = await q<{ name: string }>(`select name from _migrations where name = '0231_user_flags.sql'`);
    assert.equal(book.length, 0);
    await db.exec(up);
    assert.deepEqual(await ids(), ["user-both", "user-dev-email", "user-role", "user-shop-b"]);
    await db.exec(read("migrations/0064_password_reset.sql"));
    assert.equal(await seedDeveloperEmail(q, "plain@example.com", "cli"), "seeded");
    assert.equal(await seedDeveloperEmail(q, "plain@example.com", "cli"), "already");
    assert.equal(await seedDeveloperEmail(q, "missing@example.com", "cli"), "missing");
    const seeded = await developerFlagOn(q, "user-plain");
    assert.equal(seeded, true);
    const names = readdirSync(join(root, "migrations"));
    assert.equal(names.includes("0231_user_flags.sql"), true);
    assert.equal(pendingMigrations(names, []).some((row: { name: string }) => row.name === "0231_user_flags.sql"), true);
    assert.equal(pendingMigrations(names, []).some((row: { name: string }) => row.name.includes("down")), false);
  });
});

describe("toggle enforcement and the legacy counter", () => {
  it("refuses someone who is not an owner or admin", async () => {
    const { q } = await toggleShop();
    await grant(q, "g1", "est", "sam");
    await assert.rejects(
      commitDeveloperToggle(q, { ...admin("sam", true), actorId: "est", actorRole: "estimator", grantId: "g1", env: LOCAL }),
      new Error(DEVELOPER_FLAG_FORBIDDEN),
    );
    assert.equal(await developerFlagOn(q, "sam"), false);
    const spent = await q<{ used_at: string | null }>(`select used_at from shop_mfa_step where id = 'g1'`);
    assert.equal(spent[0]?.used_at ?? null, null);
  });

  it("requires step-up before it writes", async () => {
    const { q } = await toggleShop();
    await assert.rejects(
      commitDeveloperToggle(q, { ...admin("sam", true), grantId: "", env: LOCAL }),
      new Error(STEP_UP_GRANT),
    );
    assert.equal(await developerFlagOn(q, "sam"), false);
  });

  it("refuses a self-grant", async () => {
    const { q } = await toggleShop();
    await grant(q, "g-self", "ada", "ada");
    await assert.rejects(
      commitDeveloperToggle(q, { ...admin("ada", true), grantId: "g-self", env: LOCAL }),
      new Error(DEVELOPER_FLAG_SELF),
    );
    assert.equal(await developerFlagOn(q, "ada"), false);
    const spent = await q<{ used_at: string | null }>(`select used_at from shop_mfa_step where id = 'g-self'`);
    assert.equal(spent[0]?.used_at ?? null, null);
  });

  it("lets only an owner turn off the last developer, and that ends other sessions", async () => {
    const { q } = await toggleShop();
    await q(
      `insert into user_flags (user_id, flag, enabled, granted_by, note) values ('sam', 'developer', true, 'migration', 'seed')`,
    );
    await q(`insert into "session" (id, "userId") values ('sam-a', 'sam'), ('sam-b', 'sam')`);
    await grant(q, "g-last", "ada", "sam");
    await assert.rejects(
      commitDeveloperToggle(q, { ...admin("sam", false), grantId: "g-last", env: LOCAL }),
      new Error(DEVELOPER_FLAG_LAST),
    );
    assert.equal(await developerFlagOn(q, "sam"), true);
    await grant(q, "g-own", "owen", "sam");
    const done = await commitDeveloperToggle(q, {
      actorId: "owen",
      actorIsOwner: true,
      actorRole: "owner",
      targetUserId: "sam",
      enabled: false,
      sessionId: "owen-keep",
      grantId: "g-own",
      env: LOCAL,
    });
    assert.equal(done.changed, true);
    assert.equal(await developerFlagOn(q, "sam"), false);
    const sessions = await q<{ id: string }>(`select id from "session" where "userId" = 'sam' order by id`);
    assert.deepEqual(sessions.map((row) => row.id), []);
    const logged = await q<{ event: string }>(`select event from auth_event_log where event = $1`, [DEVELOPER_FLAG_EVENT]);
    assert.equal(logged.length, 1);
    await q(`insert into user_flags (user_id, flag, enabled, granted_by) values ('owen', 'developer', true, 'owen')`);
    await q(`insert into "session" (id, "userId") values ('owen-keep', 'owen'), ('owen-other', 'owen')`);
    await grant(q, "g-self-off", "owen", "owen");
    await commitDeveloperToggle(q, {
      actorId: "owen",
      actorIsOwner: true,
      actorRole: "owner",
      targetUserId: "owen",
      enabled: false,
      sessionId: "owen-keep",
      grantId: "g-self-off",
      env: LOCAL,
    });
    const own = await q<{ id: string }>(`select id from "session" where "userId" = 'owen' order by id`);
    assert.deepEqual(own.map((row) => row.id), ["owen-keep"]);
  });

  it("writes one legacy developer grant row each time the flag is absent", async () => {
    const { q } = await toggleShop();
    const open = developerBitsFor({ userId: "sam", role: "developer", developerFlag: false, developerEmail: false });
    assert.equal(open.legacyDeveloper, true);
    await recordLegacyDeveloperGrant(q, "sam", "sam@example.com");
    await recordLegacyDeveloperGrant(q, "sam", "sam@example.com");
    const held = developerBitsFor({ userId: "sam", role: "developer", developerFlag: true, developerEmail: false });
    assert.equal(held.legacyDeveloper, false);
    const count = await legacyDeveloperGrantCount(q);
    assert.equal(count.total, 2);
    assert.equal(count.recent, 2);
    const rows = await q<{ event: string; detail: string }>(
      `select event, detail from auth_event_log where event = $1`,
      [LEGACY_DEVELOPER_EVENT],
    );
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.detail, "flag absent");
    assert.equal(parseDeveloperArgs(["developers", "seed", "--email", "Person@Example.com"]).email, "person@example.com");
    assert.throws(() => parseDeveloperArgs(["developers", "seed"]));
    const server = read("src/lib/user-flags.ts");
    assert.match(server, /authMiddleware/);
    assert.ok(server.indexOf("assertDeveloperToggle") < server.indexOf("commitDeveloperToggle"));
    assert.match(server, /commitMajorStep|commitDeveloperToggle/);
    assert.match(server, /inShopTransaction/);
    assert.match(read("src/lib/user-flags-core.ts"), /people\.developer/);
  });
});
