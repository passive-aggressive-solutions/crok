/**
 * Regression tests for the E2E round-2 findings (Oct 15 2026): cross-shop leaks in Time, Expense and
 * the Jobs list, race-safe job numbers, nested assemblies and the receipt TBD wording.
 */
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { shopUserIds } from "./approvals-settings.ts";
import { bypassesShopFilter, fieldJobOnShop, isUniqueViolation, projectOnShop, RECEIPT_TBD_MESSAGE, takeNextNumber } from "./job-guard-core.ts";
import {
  addOffEstimate, assertPurchasable, assertReceiptCoding, estimateLinesWithCopies, expandLine, flattenMembers, MAX_ASSEMBLY_DEPTH,
  seedEstimateLines, type Actor, type TreeMember,
} from "./job-materials-core.ts";
import type { Query } from "./accounting-core.ts";

const src = (f: string) => readFileSync(join(import.meta.dirname, f), "utf8");
const fn = (file: string, name: string) => {
  const s = src(file);
  const a = s.indexOf(`export const ${name} = `);
  assert.ok(a >= 0, `${name} in ${file}`);
  const b = s.indexOf("\nexport ", a + 10);
  return s.slice(a, b < 0 ? undefined : b);
};
const who = (userId: string, role: string, extra: Partial<Actor> = {}): Actor => ({ userId, shopId: "doug", role, isOwner: false, isDeveloper: false, ...extra });
const m = (partId: number, partNumber: string, qty: number, extra: Partial<TreeMember> = {}): TreeMember =>
  ({ partId, partNumber, description: partNumber, unit: "ea", unitCost: 1, qty, ...extra });

describe("bugs 1-4 and 8: shop scoping in Time, Expense and the Jobs list (source guards)", () => {
  it("1. getTimeDesk job pick lists are this shop's projects and field jobs", () => {
    const s = fn("time.ts", "getTimeDesk");
    assert.match(s, /from projects where \(\$1::boolean or user_id = any\(\$2::text\[\]\)\)/);
    assert.match(s, /from field_jobs where \(\$1::boolean or user_id = any\(\$2::text\[\]\) or shop_id = \$3\)/);
    assert.match(s, /bypassesShopFilter\(me\)/);
    assert.doesNotMatch(s, /from projects order by id desc/);
    assert.doesNotMatch(s, /from field_jobs order by id desc/);
  });
  it("2. saveTimeSegment refuses field jobs, jobs and proposals on another shop", () => {
    const s = fn("time.ts", "saveTimeSegment");
    assert.match(s, /fieldJobOnShop\(/);
    assert.equal((s.match(/projectOnShop\(/g) ?? []).length, 2);
    assert.equal((s.match(/JOB_NOT_IN_SHOP_MESSAGE/g) ?? []).length, 3);
    assert.match(s, /shop_id/);
  });
  it("3. Expense resolves job numbers on this shop only", () => {
    const c = src("charge-jobs.ts");
    assert.doesNotMatch(c, /from projects where number = \$1 limit 1/);
    assert.match(c, /\(number = \$1 or source_ref = \$1\) and \(\$2::boolean or user_id = any\(\$3::text\[\]\) or shop_id = \$4\)/);
    assert.match(c, /from field_jobs where \(\$1::boolean or user_id = any\(\$2::text\[\]\) or shop_id = \$3\)/);
    const ingest = src("ingest.ts");
    const saveAt = ingest.indexOf("async function saveExpenseBuffer");
    assert.ok(saveAt >= 0, "saveExpenseBuffer");
    const save = ingest.slice(saveAt, ingest.indexOf("\nexport ", saveAt));
    assert.match(save, /from field_jobs where number = \$1 and \(\$2::boolean or user_id = any\(\$3::text\[\]\) or shop_id = \$4\)/);
    assert.match(fn("ingest.ts", "addExpenseReceipt"), /saveExpenseBuffer\(/);
    assert.match(fn("ingest.ts", "finishExpenseUpload"), /saveExpenseBuffer\(/);
  });
  it("4. listFieldJobs, listJobYears and listMyJobs filter by shop", () => {
    const list = src("job-shop-actions.ts");
    assert.match(list, /j\.year = \$1 or \(j\.year is null and \$1 = \$4\)/);
    assert.match(list, /\$5::boolean or j\.user_id = any\(\$3::text\[\]\) or j\.shop_id = \$6/);
    assert.match(fn("field-jobs.ts", "listFieldJobs"), /listFieldJobsFor/);
    assert.match(fn("field-jobs.ts", "listJobYears"), /\$2::boolean or user_id = any\(\$1::text\[\]\) or shop_id = \$3/);
    assert.match(fn("field-jobs.ts", "listMyJobs"), /\$3::boolean or j\.user_id = any\(\$2::text\[\]\) or j\.shop_id = \$4/);
    assert.doesNotMatch(fn("field-jobs.ts", "listFieldJobs"), /seed\(/);
    assert.doesNotMatch(fn("field-jobs.ts", "listJobYears"), /seed\(/);
    assert.doesNotMatch(fn("field-jobs.ts", "listMyJobs"), /seed\(/);
    assert.doesNotMatch(src("field-jobs.ts"), /Riverbend panel room/);
  });
  it("8. setMyJob refuses pinning another shop's job", () => {
    const s = fn("field-jobs.ts", "setMyJob");
    assert.match(s, /setMyJobFor\(/);
    const a = src("job-shop-actions.ts");
    assert.match(a, /fieldJobOnShop\(\{ userId: job\.user_id, shopId: job\.shop_id \}, scope\)/);
    assert.match(a, /JOB_NOT_IN_SHOP_MESSAGE/);
    assert.match(a, /shop_id/);
  });
});

describe("timesheet job list: shop_id match, privileged bypass, null year", () => {
  const caller = (userId: string, shopId: string, role: string, extra: { isOwner?: boolean; isDeveloper?: boolean; platformDeveloper?: boolean } = {}) =>
    ({ userId, shopId, role, isOwner: extra.isOwner ?? false, isDeveloper: extra.isDeveloper ?? false, platformDeveloper: extra.platformDeveloper ?? false });

  it("only the platform developer bypasses; owner, admin and a shop developer role do not", () => {
    assert.equal(bypassesShopFilter({ platformDeveloper: true, role: "developer" }), true);
    assert.equal(bypassesShopFilter({ isDeveloper: true, role: "developer" }), false);
    assert.equal(bypassesShopFilter({ isDeveloper: true, role: "viewer" }), false);
    assert.equal(bypassesShopFilter({ isOwner: true, role: "owner" }), false);
    assert.equal(bypassesShopFilter({ isOwner: true, role: "viewer" }), false);
    assert.equal(bypassesShopFilter({ role: "admin" }), false);
    assert.equal(bypassesShopFilter({ role: " Admin " }), false);
    assert.equal(bypassesShopFilter({ role: "owner" }), false);
    assert.equal(bypassesShopFilter({ role: "developer" }), false);
    assert.equal(bypassesShopFilter({ role: "estimator" }), false);
    assert.equal(bypassesShopFilter({ role: "purchasing-admin" }), false);
  });

  it("a refused cost-code lookup is surfaced instead of an empty picker", () => {
    const picker = src("../components/cost-code-picker.tsx");
    assert.match(picker, /costCodeLookupError\(q\.error\)/);
    assert.match(picker, /role="alert"/);
    const sheet = src("../components/time-sheet.tsx");
    assert.match(sheet, /jobCodes\.error/);
    assert.match(sheet, /role="alert"/);
  });

  it("guardFieldJob allows a shop_id match and the platform-developer bypass", () => {
    const s = src("job-guard.ts");
    assert.match(s, /bypassesShopFilter\(me\)/);
    assert.match(s, /guardFieldJobAccess\(/);
    const a = src("job-shop-actions.ts");
    assert.match(a, /select user_id, shop_id from field_jobs where id = \$1/);
    assert.match(a, /fieldJobOnShop\(\{ userId: r\[0\]\.user_id, shopId: r\[0\]\.shop_id \}, scope\)/);
  });

  describe("PGLite", () => {
    let q: Query;
    before(async () => {
      const { PGlite } = await import("@electric-sql/pglite");
      const db = new PGlite();
      q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
      await db.exec(`create table employees (id serial primary key, shop_id text, user_id text, name text, role text, active boolean default true)`);
      await db.exec(`insert into employees (shop_id, user_id, name, role) values
        ('doug', 'pam', 'Pam', 'estimator'),
        ('zed', 'zed', 'Zed', 'estimator')`);
      await db.exec(`create table field_jobs (id serial primary key, user_id text not null, shop_id text, number text not null, name text not null default '', year int)`);
      await db.exec(`insert into field_jobs (user_id, shop_id, number, name, year) values
        ('legacy-user', 'doug', '2026-000010', 'Mill', 2026),
        ('zed', 'zed', '2026-000011', 'Other shop', 2026),
        ('pam', 'doug', '2026-000012', 'No year', null),
        ('pam', 'doug', '2025-000001', 'Old', 2025)`);
      await db.exec(`create table projects (id serial primary key, user_id text not null, number text not null, name text not null default '', status text not null default 'estimate')`);
      await db.exec(`insert into projects (user_id, number, status) values
        ('legacy-user', 'P-LEGACY', 'estimate'),
        ('zed', 'P-ZED', 'estimate'),
        ('pam', 'P-PAM', 'estimate')`);
    });

    const usersOf = (userId: string, shopId: string) => shopUserIds(q, { shopId, userId });
    async function fieldNumbers(userId: string, shopId: string, role: string, extra?: { isOwner?: boolean; isDeveloper?: boolean; platformDeveloper?: boolean }) {
      const who = caller(userId, shopId, role, extra);
      const users = await usersOf(userId, shopId);
      const rows = await q<{ number: string }>(
        `select number from field_jobs where ($1::boolean or user_id = any($2::text[]) or shop_id = $3) order by number`,
        [bypassesShopFilter(who), users, shopId],
      );
      return rows.map((r) => r.number);
    }
    async function proposalNumbers(userId: string, shopId: string, role: string, extra?: { isOwner?: boolean; isDeveloper?: boolean; platformDeveloper?: boolean }) {
      const who = caller(userId, shopId, role, extra);
      const users = await usersOf(userId, shopId);
      const rows = await q<{ number: string }>(
        `select number from projects where status = 'estimate' and ($1::boolean or user_id = any($2::text[])) order by number`,
        [bypassesShopFilter(who), users],
      );
      return rows.map((r) => r.number);
    }
    async function yearNumbers(year: number, now: number) {
      const users = await usersOf("pam", "doug");
      const rows = await q<{ number: string }>(
        `select number from field_jobs j
          where (j.year = $1 or (j.year is null and $1 = $2))
            and ($3::boolean or j.user_id = any($4::text[]) or j.shop_id = $5)
          order by number`,
        [year, now, false, users, "doug"],
      );
      return rows.map((r) => r.number);
    }

    it("an owner sees every job on their own shop, and not another shop", async () => {
      assert.deepEqual(await usersOf("owner-auth", "owner-auth"), ["owner-auth"]);
      const who = caller("owner-auth", "doug", "owner", { isOwner: true });
      assert.equal(bypassesShopFilter(who), false);
      assert.equal(fieldJobOnShop({ userId: "legacy-user", shopId: "doug" }, { users: ["doug", "owner-auth"], shopId: "doug", bypass: false }), true);
      assert.equal(fieldJobOnShop({ userId: "legacy-user", shopId: "doug" }, { users: ["owner-auth"], shopId: "owner-auth", bypass: bypassesShopFilter(who) }), false);
      assert.equal(fieldJobOnShop({ userId: "zed", shopId: "zed" }, { users: ["doug", "owner-auth"], shopId: "doug", bypass: false }), false);
      assert.equal(projectOnShop("legacy-user", { users: ["owner-auth"], shopId: "owner-auth", bypass: false }), false);
      assert.equal(projectOnShop("legacy-user", { users: ["owner-auth"], shopId: "owner-auth", bypass: true }), true);
      const jobs = await fieldNumbers("owner-auth", "doug", "owner", { isOwner: true });
      assert.ok(jobs.includes("2026-000010"));
      assert.ok(jobs.includes("2026-000012"));
      assert.ok(!jobs.includes("2026-000011"));
      const foreign = await fieldNumbers("owner-auth", "owner-auth", "owner", { isOwner: true });
      assert.deepEqual(foreign, []);
      const devJobs = await fieldNumbers("dev-user", "doug", "developer", { isDeveloper: true, platformDeveloper: true });
      assert.ok(devJobs.includes("2026-000010") && devJobs.includes("2026-000011"));
    });

    it("a job created by a user who is not on the shop list is still visible via shop_id", async () => {
      assert.deepEqual(await usersOf("pam", "doug"), ["doug", "pam"]);
      assert.equal(fieldJobOnShop({ userId: "legacy-user", shopId: "doug" }, { users: ["doug", "pam"], shopId: "doug" }), true);
      const jobs = await fieldNumbers("pam", "doug", "estimator");
      assert.ok(jobs.includes("2026-000010"));
      assert.ok(jobs.includes("2026-000012"));
      assert.ok(!jobs.includes("2026-000011"));
      const proposals = await proposalNumbers("pam", "doug", "estimator");
      assert.deepEqual(proposals, ["P-PAM"]);
    });

    it("a non-owner in another shop is still blocked", async () => {
      assert.deepEqual(await usersOf("zed", "zed"), ["zed"]);
      assert.equal(fieldJobOnShop({ userId: "legacy-user", shopId: "doug" }, { users: ["zed"], shopId: "zed" }), false);
      assert.equal(projectOnShop("pam", { users: ["zed"], shopId: "zed" }), false);
      const jobs = await fieldNumbers("zed", "zed", "estimator");
      assert.deepEqual(jobs, ["2026-000011"]);
      const proposals = await proposalNumbers("zed", "zed", "estimator");
      assert.deepEqual(proposals, ["P-ZED"]);
      const adminJobs = await fieldNumbers("ada", "doug", "admin");
      assert.ok(adminJobs.includes("2026-000010"));
      assert.ok(!adminJobs.includes("2026-000011"));
      const buyerJobs = await fieldNumbers("buy", "doug", "purchasing-admin");
      assert.ok(buyerJobs.includes("2026-000010"));
      assert.ok(!buyerJobs.includes("2026-000011"));
    });

    it("null-year jobs are included in the current year list", async () => {
      assert.deepEqual(await yearNumbers(2026, 2026), ["2026-000010", "2026-000012"]);
      assert.deepEqual(await yearNumbers(2025, 2026), ["2025-000001"]);
      assert.deepEqual(await yearNumbers(2026, 2027), ["2026-000010"]);
    });
  });
});

describe("bugs 5 and 6: race-safe next numbers", () => {
  it("takeNextNumber retries a lost race and passes other errors through", async () => {
    let n = 0;
    assert.equal(await takeNextNumber(async () => (++n < 3 ? null : "2026-000003")), "2026-000003");
    let k = 0;
    const dup = Object.assign(new Error('duplicate key value violates unique constraint "projects_user_number_idx"'), { code: "23505" });
    assert.equal(await takeNextNumber(async () => { if (++k < 2) throw dup; return "ok"; }), "ok");
    await assert.rejects(takeNextNumber(async () => { throw new Error("boom"); }), /boom/);
    await assert.rejects(takeNextNumber(async () => null, 3), /next job number/);
    assert.ok(isUniqueViolation(dup) && isUniqueViolation({ code: "23505" }) && !isUniqueViolation(new Error("x")));
  });
  it("openFieldJob and createJob insert with on conflict and retry", () => {
    const s = src("field-jobs.ts");
    assert.match(s, /on conflict do nothing/); // both shop indexes: (shop_id, year, number) and (shop_id, source_ref, source_rev)
    assert.match(s, /takeNextNumber\(/);
    const j = fn("jobs.ts", "createJob");
    assert.match(j, /takeNextNumber\(/);
    assert.match(j, /on conflict \(user_id, number\) do nothing/);
  });

  describe("migration 0077 (PGLite)", () => {
    let q: Query;
    let exec: (sql: string) => Promise<unknown>;
    before(async () => {
      const { PGlite } = await import("@electric-sql/pglite");
      const db = new PGlite();
      exec = (sql) => db.exec(sql);
      q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
      await db.exec(`create table employees (id serial primary key, shop_id text, user_id text, name text, role text, active boolean default true)`);
      await db.exec(`insert into employees (shop_id, user_id, name) values ('doug', 'doug', 'Doug'), ('doug', 'pam', 'Pam'), ('zed', 'zed', 'Zed')`);
      await db.exec(`create table field_jobs (id serial primary key, user_id text not null, number text not null, name text not null, client text not null default '',
        industry text not null default 'General', source_ref text not null default '', source_rev int not null default 0, snapshot text not null default '{}',
        created_at timestamptz not null default now(), year int)`);
      // A pre-existing duplicate on shop doug (two members), a sample pair, and the same number on another shop.
      await db.exec(`insert into field_jobs (user_id, number, name, year, snapshot) values
        ('doug', '2026-000132', 'A', 2026, '{}'), ('pam', '2026-000132', 'B', 2026, '{}'),
        ('doug', '2026-000005', 'Sample', 2026, '{"sample":true,"rev":1}'), ('pam', '2026-000005', 'Sample', 2026, '{"sample":true,"rev":1}'),
        ('zed', '2026-000132', 'Z', 2026, '{}'), ('doug', '2026-000133', 'C', null, '{}')`);
      await db.exec(readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0077_job_number_unique.sql"), "utf8"));
    });
    it("backfills shop_id; an existing duplicate and samples stay out of the index; numbers are not changed", async () => {
      const rows = await q<{ name: string; number: string; shop_id: string | null; year: number }>(`select name, number, shop_id, year from field_jobs order by id`);
      assert.deepEqual(rows.map((r) => [r.name, r.number, r.shop_id]), [
        ["A", "2026-000132", "doug"], ["B", "2026-000132", null], ["Sample", "2026-000005", null], ["Sample", "2026-000005", null],
        ["Z", "2026-000132", "zed"], ["C", "2026-000133", "doug"],
      ]);
      assert.ok(rows.every((r) => r.year != null));
    });
    it("a second job on the same shop number is refused; another shop may reuse it", async () => {
      const ins = (user: string, shop: string, number: string) => q<{ id: number }>(
        `insert into field_jobs (user_id, number, name, year, shop_id) values ($1, $2, 'x', 2026, $3)
         on conflict (shop_id, year, number) where shop_id is not null do nothing returning id`, [user, number, shop]);
      assert.equal((await ins("pam", "doug", "2026-000133")).length, 0);
      assert.equal((await ins("pam", "doug", "2026-000134")).length, 1);
      assert.equal((await ins("zed", "zed", "2026-000134")).length, 1);
      await assert.rejects(q(`insert into field_jobs (user_id, number, name, year, shop_id) values ('doug', '2026-000134', 'y', 2026, 'doug')`), /duplicate key/);
    });
    it("is safe to run twice", async () => {
      await exec(readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0077_job_number_unique.sql"), "utf8"));
      assert.equal((await q(`select 1 from field_jobs where shop_id is not null`)).length, 5);
    });
  });
});

describe("bug 7: nested assemblies expand recursively", () => {
  it("flattenMembers multiplies down the tree", () => {
    const inner = m(20, "ASM-IN", 2, { isAssembly: true, members: [m(1, "BRK", 3), m(2, "W", 10)] });
    const out = flattenMembers([inner, m(3, "BOX", 1)]);
    assert.deepEqual(out.map((r) => [r.partNumber, r.qty]), [["BRK", 6], ["W", 20], ["BOX", 1]]);
  });
  it("expandLine expands nested members x the qty copied", () => {
    const inner = m(20, "ASM-IN", 2, { isAssembly: true, members: [m(1, "BRK", 3)] });
    const rows = expandLine({ partId: 10, partNumber: "ASM-OUT", description: "Outer", unit: "ea", unitCost: 0, isAssembly: true, members: [inner, m(3, "BOX", 1)] }, 2);
    assert.deepEqual(rows.map((r) => [r.partNumber, r.qty, r.sourceMemberPartId]), [["BRK", 12, 1], ["BOX", 2, 3]]);
  });
  it("a cycle stops at the repeated assembly and keeps it as one line", () => {
    const loop: TreeMember = m(10, "ASM-OUT", 1, { isAssembly: true, members: [m(4, "LEAF", 5)] });
    const rows = expandLine({ partId: 10, partNumber: "ASM-OUT", description: "", unit: "ea", unitCost: 0, isAssembly: true, members: [loop, m(4, "LEAF", 1)] }, 1);
    assert.deepEqual(rows.map((r) => [r.partNumber, r.qty]), [["ASM-OUT", 1], ["LEAF", 1]]);
  });
  it("depth is limited", () => {
    let node: TreeMember = m(1, "LEAF", 1);
    for (let i = 0; i < MAX_ASSEMBLY_DEPTH + 4; i++) node = m(100 + i, `ASM-${i}`, 1, { isAssembly: true, members: [node] });
    const out = flattenMembers([node]);
    assert.equal(out.length, 1);
    assert.match(out[0].partNumber, /^ASM-/);
  });

  describe("catalog and estimate copy (PGLite)", () => {
    let q: Query;
    let job: number;
    let tbd: number;
    let elec: number;
    let outer: number;
    let projectId: number;
    const ann = who("ann", "estimator");
    before(async () => {
      const { PGlite } = await import("@electric-sql/pglite");
      const db = new PGlite();
      const dir = join(import.meta.dirname, "..", "..", "migrations");
      const files = readdirSync(dir).filter((n) => n.endsWith(".sql")).sort();
      q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
      for (const f of files.filter((n) => n < "0046")) await db.exec(readFileSync(join(dir, f), "utf8"));
      await q(`create table if not exists field_jobs (id serial primary key, user_id text not null, number text not null, name text not null, client text not null default '',
               industry text not null default 'General', source_ref text not null default '', source_rev int not null default 0, snapshot text not null default '{}', created_at timestamptz not null default now())`);
      for (const f of files.filter((n) => n >= "0046")) await db.exec(readFileSync(join(dir, f), "utf8"));
      await db.exec(`create table if not exists "user" (id text primary key, name text, email text)`);
      await q(`alter table parts add column if not exists is_assembly boolean not null default false`);
      const part = async (pn: string, asm = false) =>
        (await q<{ id: number }>(`insert into parts (user_id, part_number, description, unit, unit_cost, is_assembly) values ('doug', $1, $1, 'ea', 2, $2) returning id`, [pn, asm]))[0].id;
      const brk = await part("BRK-20");
      const wire = await part("W-12");
      const inner = await part("ASM-IN", true);
      outer = await part("ASM-OUT", true);
      const loopA = await part("ASM-LA", true);
      const loopB = await part("ASM-LB", true);
      await q(`insert into assembly_members (user_id, assembly_id, component_id, qty) values
        ('doug', $1, $2, 4), ('doug', $3, $1, 2), ('doug', $3, $4, 10),
        ('doug', $5, $6, 1), ('doug', $6, $5, 1), ('doug', $6, $2, 3)`, [inner, brk, outer, wire, loopA, loopB]);
      projectId = (await q<{ id: number }>(`insert into projects (user_id, year, seq, number, name, client, status) values ('doug', 2026, 1, '000001-2026', 'Mill', 'Acme', 'won') returning id`))[0].id;
      const snap = JSON.stringify({ items: [
        { section: "Material", partNumber: "ASM-OUT", description: "Outer", qty: 3, unit: "ea", unitCost: 1 },
        { section: "Material", partNumber: "ASM-LA", description: "Loop", qty: 1, unit: "ea", unitCost: 1 },
      ] });
      job = (await q<{ id: number }>(`insert into field_jobs (user_id, number, name, source_ref, source_rev, snapshot) values ('doug', '2026-000001', 'Mill', '000001-2026', 1, $1) returning id`, [snap]))[0].id;
      await seedEstimateLines(q, job, projectId, ["doug", "ann"]);
      tbd = (await q<{ id: number }>(`insert into job_cost_codes (field_job_id, code, description, is_default, sort_order) values ($1, 'TBD', 'Unassigned', true, 1e9) returning id`, [job]))[0].id;
      elec = (await q<{ id: number }>(`insert into job_cost_codes (field_job_id, code, description) values ($1, 'ELEC', 'Electrical') returning id`, [job]))[0].id;
      await q(`insert into employees (shop_id, user_id, name, role) values ('doug', 'doug', 'Doug', 'owner'), ('doug', 'ann', 'Ann', 'estimator')`);
    });
    it("the estimate copy stores the leaf parts of a nested assembly; a cycle terminates", async () => {
      const [outerLine, loopLine] = await estimateLinesWithCopies(q, ann, job);
      assert.deepEqual(outerLine.members.map((x) => [x.partNumber, x.qty]), [["BRK-20", 8], ["W-12", 10]]);
      assert.deepEqual(loopLine.members.map((x) => [x.partNumber, x.qty]), [["ASM-LA", 1], ["BRK-20", 3]]);
    });
    it("adding a nested assembly from the catalog adds its leaf parts", async () => {
      const r = await addOffEstimate(q, ann, job, { partId: outer, description: "Outer", qty: 2, costCodeId: elec });
      const rows = await q<{ part_number: string; qty: number }>(`select part_number, qty from job_materials where id = any($1::int[]) order by id`, [r.ids]);
      assert.deepEqual(rows.map((x) => [x.part_number, Number(x.qty)]), [["BRK-20", 16], ["W-12", 20]]);
    });
    it("9. receipts on TBD say receipt, not material", async () => {
      await assert.rejects(assertReceiptCoding(q, ann, projectId, tbd), (e: Error) => e.message === RECEIPT_TBD_MESSAGE);
      await assert.rejects(assertReceiptCoding(q, ann, projectId, null), /for this receipt/);
      await assert.rejects(assertPurchasable(q, ann, job, tbd), /before requesting this material/);
      assert.doesNotMatch(RECEIPT_TBD_MESSAGE, /material/i);
    });
  });
});
