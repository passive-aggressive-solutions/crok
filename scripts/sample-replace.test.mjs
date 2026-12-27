import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { chooseShopSeat, SAMPLE_SHOP_IDS, SHOP_SEAT_SQL } from "./shop-seat.mjs";
import { chooseShopSeat as chooseTs, SAMPLE_SHOP_IDS as sampleTs, SHOP_SEAT_SQL as sqlTs } from "../src/lib/shop-seat.ts";
import { replaceRefusal, cleanupEmptyLeftoverShops, findReplaceOwner } from "./sample-replace.mjs";
import { seedSample } from "./seed-sample.mjs";
import { SAMPLE_SEED_DEV_ENV } from "./sample-seed-gate.mjs";

test("shop choice prefers a real seat with data, then the newest real seat, and never a sample shop", () => {
  const emptyUuid = { shopId: "e04adb8d-1111-4111-8111-111111111111", employeeId: 1, role: "owner", hasData: false };
  const sample = { shopId: "sample-owner", employeeId: 2, role: "owner", hasData: true };
  const live = { shopId: "live-shop", employeeId: 9, role: "owner", hasData: true };
  const older = { shopId: "older-shop", employeeId: 3, role: "owner", hasData: false };
  const newer = { shopId: "newer-shop", employeeId: 8, role: "owner", hasData: false };
  const debug = { shopId: "dindustri-lab", employeeId: 4, role: "owner", hasData: true };
  for (const choose of [chooseShopSeat, chooseTs]) {
    assert.equal(choose([emptyUuid, sample]).shopId, emptyUuid.shopId);
    assert.equal(choose([live, sample]).shopId, "live-shop");
    assert.equal(choose([emptyUuid, { ...sample, hasData: false }]).shopId, emptyUuid.shopId);
    assert.equal(choose([sample]), null);
    assert.equal(choose([debug, live]).shopId, "live-shop");
    assert.equal(choose([debug]), null);
    assert.equal(choose([older, newer]).shopId, "newer-shop");
    assert.equal(choose([newer, older]).shopId, "newer-shop");
    assert.equal(choose([]), null);
  }
  assert.deepEqual([...sampleTs], [...SAMPLE_SHOP_IDS]);
  assert.equal(sqlTs, SHOP_SEAT_SQL);
});

test("replace refuses a missing, sample, or unconfirmed owner", () => {
  assert.match(replaceRefusal({ confirm: "" }), /Pass --confirm/);
  assert.match(replaceRefusal({ confirm: "owner@example.com", owner: null }), /does not exist/);
  assert.match(replaceRefusal({ confirm: "owner@example.com", owner: { email: "owner@example.com", userId: "", sample: false } }), /No CROK account/);
  assert.match(replaceRefusal({ confirm: "owner@sample.invalid", owner: { email: "owner@sample.invalid", userId: "sample-owner", sample: true } }), /sample login/);
  assert.match(replaceRefusal({ confirm: "owner@example.com", demoMode: true, owner: { userId: "u", sample: false } }), /demo mode/);
  assert.equal(replaceRefusal({ confirm: "owner@example.com", owner: { email: "owner@example.com", userId: "u", sample: false } }), null);
});

test("seed-sample stays non-destructive and the CLI forwards replace flags", () => {
  const src = readFileSync(new URL("./seed-sample.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\b(drop|truncate|delete\s+from)\b/i);
  const repl = readFileSync(new URL("./sample-replace.mjs", import.meta.url), "utf8");
  assert.match(repl, /@sample\.invalid|SAMPLE_EMAIL_SUFFIX/);
  assert.match(repl, /id <> \$2/);
  assert.match(repl, /source = 'sample'/);
  assert.doesNotMatch(repl, /delete from "user" where id = \$/);
  const cli = readFileSync(new URL("../packaging/bin/crok", import.meta.url), "utf8");
  assert.match(cli, /seed-sample\.mjs" "\$@"/);
  const admin = readFileSync(new URL("./crok-admin.mjs", import.meta.url), "utf8");
  assert.match(admin, /cleanupEmptyLeftoverShops/);
  const careers = readFileSync(new URL("../src/lib/careers.server.ts", import.meta.url), "utf8");
  assert.match(careers, /show_sample/);
  assert.match(careers, /SAMPLE_CREATED_BY/);
  assert.match(careers, /samplePostPublic/);
  const settings = readFileSync(new URL("../src/components/careers-settings.tsx", import.meta.url), "utf8");
  assert.match(settings, /List this sample company on the public job board/);
  const access = readFileSync(new URL("../src/lib/access.ts", import.meta.url), "utf8");
  assert.match(access, /chooseShopSeat/);
  assert.match(access, /do not invent a second/);
});

async function migrated() {
  const db = new PGlite();
  const dir = join(import.meta.dirname, "..", "migrations");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) await db.exec(await readFile(join(dir, name), "utf8"));
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  return { db, q };
}

const OWNER = "e04adb8d-1111-4111-8111-111111111111";

async function insertOwner(q) {
  await q(
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     values ($1, 'Dana Owner', 'dana@example.com', true, now(), now())`,
    [OWNER],
  );
  await q(`insert into shop_owner (email, source) values ('dana@example.com', 'cli')`);
  await q(
    `insert into "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
     values ('acct-dana', 'dana@example.com', 'credential', $1, 'hashed-secret', now(), now())`,
    [OWNER],
  );
  await q(
    `insert into "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId")
     values ('sess-dana', now() + interval '2 days', 'tok-dana', now(), now(), $1)`,
    [OWNER],
  );
  await q(`insert into shop_mfa (user_id, secret, enabled) values ($1, 'mfa-secret', true)`, [OWNER]);
}

test("empty leftover shop is reported first and removed only with confirm", async () => {
  const { q } = await migrated();
  await insertOwner(q);
  await q(
    `insert into employees (shop_id, user_id, name, email, role, active) values
       ($1, $1, 'Dana Owner', 'dana@example.com', 'owner', true),
       ($1, null, 'Pat Estimator', 'pat@shop.local', 'estimator', true),
       ($1, null, 'Riley Viewer', 'riley@shop.local', 'viewer', true)`,
    [OWNER],
  );
  await q(
    `insert into projects (user_id, year, seq, number, name, client, status)
     values ('live-shop', 2026, 1, 'LIVE-1', 'Keep me', 'Real Client', 'active')`,
  );
  await q(
    `insert into employees (shop_id, user_id, name, email, role, active)
     values ('live-shop', 'someone-else', 'Other Owner', 'other@example.com', 'owner', true)`,
  );
  await q(
    `insert into projects (user_id, year, seq, number, name, client, status)
     values ('busy-shop', 2026, 1, 'BUSY-1', 'Has a job', 'Busy Client', 'active')`,
  );
  await q(
    `insert into employees (shop_id, user_id, name, email, role, active)
     values ('busy-shop', $1, 'Dana Owner', 'dana@example.com', 'owner', true)`,
    [OWNER],
  );

  const dry = await cleanupEmptyLeftoverShops(q, OWNER, { confirm: false });
  assert.deepEqual(dry.removed, []);
  assert.equal(dry.plan.length, 1);
  assert.equal(dry.plan[0].shopId, OWNER);
  assert.equal(dry.plan[0].people, 3);
  const still = await q(`select count(*)::int as n from employees where shop_id = $1`, [OWNER]);
  assert.equal(Number(still[0].n), 3);

  const done = await cleanupEmptyLeftoverShops(q, OWNER, { confirm: true });
  assert.equal(done.removed.length, 1);
  const gone = await q(`select count(*)::int as n from employees where shop_id = $1`, [OWNER]);
  assert.equal(Number(gone[0].n), 0);
  const live = await q(`select name from projects where user_id = 'live-shop'`);
  assert.equal(live[0].name, "Keep me");
  const busy = await q(`select count(*)::int as n from employees where shop_id = 'busy-shop'`);
  assert.equal(Number(busy[0].n), 1);
  const user = await q(`select email from "user" where id = $1`, [OWNER]);
  assert.equal(user[0].email, "dana@example.com");
  const password = await q(`select "password" from "account" where "userId" = $1`, [OWNER]);
  assert.equal(password[0].password, "hashed-secret");
  const session = await q(`select token from "session" where "userId" = $1`, [OWNER]);
  assert.equal(session[0].token, "tok-dana");
  const mfa = await q(`select secret from shop_mfa where user_id = $1`, [OWNER]);
  assert.equal(mfa[0].secret, "mfa-secret");
});

test("replace removes the old sample, keeps the owner, and loads Harbor & Pine", async () => {
  const { q } = await migrated();
  await q(
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values
       ('sample-owner', 'Sample Owner', 'owner@sample.invalid', true, now(), now()),
       ('sample-admin', 'Morgan', 'morgan@sample.invalid', true, now(), now())`,
  );
  await q(`insert into shop_owner (email, source) values ('owner@sample.invalid', 'sample')`);
  await q(
    `insert into employees (shop_id, user_id, name, email, role, active)
     values ('sample-owner', 'sample-owner', 'Sample Owner', 'owner@sample.invalid', 'owner', true)`,
  );
  await q(
    `insert into projects (user_id, year, seq, number, name, client, status)
     values ('sample-owner', 2024, 1, 'SB-1', 'Riverside Clinic', 'Sample Builders', 'active')`,
  );
  await q(
    `insert into recruit_careers_site (shop_id, slug, company_name, website, enabled, show_sample)
     values ('sample-owner', 'sample-builders', 'Sample Builders', '', true, false)`,
  );
  await q(
    `insert into recruit_job (shop_id, title, description, status, is_demo, created_by)
     values ('sample-owner', 'Old carpenter', 'Old post', 'open', false, 'seed-sample')`,
  );
  await insertOwner(q);
  await q(
    `insert into employees (shop_id, user_id, name, email, role, active) values
       ($1, $1, 'Dana Owner', 'dana@example.com', 'owner', true),
       ($1, null, 'Pat Estimator', 'pat@shop.local', 'estimator', true),
       ($1, null, 'Riley Viewer', 'riley@shop.local', 'viewer', true)`,
    [OWNER],
  );
  await q(
    `insert into projects (user_id, year, seq, number, name, client, status)
     values ('live-shop', 2026, 1, 'LIVE-1', 'Keep me', 'Real Client', 'active')`,
  );

  const refused = await seedSample(q, SAMPLE_SEED_DEV_ENV, { replace: true, confirm: "missing@example.com" });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /does not exist/);
  const stillOld = await q(`select name from projects where user_id = 'sample-owner'`);
  assert.equal(stillOld[0].name, "Riverside Clinic");

  const owner = await findReplaceOwner(q, "dana@example.com");
  assert.equal(owner.userId, OWNER);
  const result = await seedSample(q, SAMPLE_SEED_DEV_ENV, { replace: true, confirm: "dana@example.com" });
  assert.equal(result.ok, true);
  assert.equal(result.replaced, true);

  const oldProject = await q(`select id from projects where name = 'Riverside Clinic'`);
  assert.equal(oldProject.length, 0);
  const oldCompany = await q(`select shop_id from recruit_careers_site where company_name = 'Sample Builders'`);
  assert.equal(oldCompany.length, 0);
  const oldPost = await q(`select id from recruit_job where title = 'Old carpenter'`);
  assert.equal(oldPost.length, 0);
  const cedar = await q(`select id from projects where user_id = 'sample-owner' and name = 'Cedar Row clinic fit-out'`);
  assert.equal(cedar.length, 1);
  const posts = await q(`select title, status from recruit_job where shop_id = 'sample-owner' order by title`);
  assert.deepEqual(posts.map((p) => `${p.title}:${p.status}`), [
    "Journeyman electrician:open",
    "Project estimator:open",
    "Service electrician:closed",
    "Summer intern:draft",
  ]);
  const site = await q(`select slug, coalesce(show_sample, false) as show_sample from recruit_careers_site where shop_id = 'sample-owner'`);
  assert.equal(site[0].slug, "harbor-pine");
  assert.equal(site[0].show_sample, false);
  const publicSql = `select j.title from recruit_job j
      join recruit_careers_site s on s.shop_id = j.shop_id and s.enabled = true
     where j.status = 'open' and j.is_demo = false
       and j.shop_id = 'sample-owner'
       and (
         coalesce(s.show_sample, false)
         or (not (j.shop_id = any($1::text[])) and coalesce(j.created_by, '') <> 'seed-sample')
       )
     order by j.title`;
  const hidden = await q(publicSql, [["sample-owner", "sample-lexington"]]);
  assert.deepEqual(hidden, []);
  await q(`update recruit_careers_site set show_sample = true where shop_id = 'sample-owner'`);
  const shown = await q(publicSql, [["sample-owner", "sample-lexington"]]);
  assert.deepEqual(shown.map((row) => row.title), ["Journeyman electrician", "Project estimator"]);
  const seat = await q(`select user_id, email from employees where shop_id = 'sample-owner' and role = 'owner'`);
  assert.equal(String(seat[0].user_id), OWNER);
  assert.equal(String(seat[0].email), "dana@example.com");
  const leftover = await q(`select id from employees where shop_id = $1`, [OWNER]);
  assert.equal(leftover.length, 0);
  const kept = await q(`select name from projects where user_id = 'live-shop'`);
  assert.equal(kept[0].name, "Keep me");
  const user = await q(`select id, email from "user" where id = $1`, [OWNER]);
  assert.equal(user[0].email, "dana@example.com");
  const password = await q(`select "password" from "account" where "userId" = $1`, [OWNER]);
  assert.equal(password[0].password, "hashed-secret");
  const session = await q(`select token from "session" where "userId" = $1`, [OWNER]);
  assert.equal(session[0].token, "tok-dana");
  const mfa = await q(`select secret, enabled from shop_mfa where user_id = $1`, [OWNER]);
  assert.equal(mfa[0].secret, "mfa-secret");
  assert.equal(mfa[0].enabled, true);
  const sampleLogin = await q(`select id from "user" where email = 'owner@sample.invalid'`);
  assert.equal(sampleLogin.length, 0);
});

test("the seat query keeps the real seat when the sample shop is the one with data", async () => {
  const { q } = await migrated();
  await q(
    `insert into employees (shop_id, user_id, name, email, role, active) values
       ('e04adb8d-1111-4111-8111-111111111111', 'person-1', 'Dana', 'dana@example.com', 'owner', true),
       ('sample-owner', 'person-1', 'Dana', 'dana@example.com', 'owner', true)`,
  );
  await q(
    `insert into projects (user_id, year, seq, number, name, client, status)
     values ('sample-owner', 2026, 1, 'H-1', 'Cedar Row', 'Cedar', 'active')`,
  );
  const rows = await q(SHOP_SEAT_SQL, ["dana@example.com", "person-1"]);
  const chosen = chooseShopSeat(rows.map((r) => ({
    shopId: String(r.shop_id),
    employeeId: Number(r.employee_id),
    role: String(r.role),
    hasData: r.has_data === true || r.has_data === "t",
  })));
  assert.equal(chosen.shopId, "e04adb8d-1111-4111-8111-111111111111");
});
