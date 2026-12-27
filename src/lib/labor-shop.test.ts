/**
 * Another shop's admin cannot read or write labor. An estimator can read,
 * including their own row, and cannot change assignments.
 */
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "./accounting-core.ts";
import { JOB_NOT_IN_SHOP_MESSAGE } from "./job-guard-core.ts";
import {
  LABOR_CODE_ARCHIVED,
  LABOR_DUPLICATE,
  LABOR_GONE,
  LABOR_PERSON_SHOP,
  LABOR_VIEW_ONLY,
} from "./labor-core.ts";
import {
  deleteAssignmentFor,
  laborDeskFor,
  laborVarianceFor,
  saveAssignmentFor,
  saveCapacityFor,
  type LaborScope,
} from "./labor-actions.ts";
import type { ShopActor } from "./job-shop-actions.ts";

const owner = (role = "owner"): ShopActor => ({ role, isOwner: role === "owner", isDeveloper: false, platformDeveloper: false });
const admin = (): ShopActor => ({ role: "admin", isOwner: false, isDeveloper: false, platformDeveloper: false });
const estimator = (): ShopActor => ({ role: "estimator", isOwner: false, isDeveloper: false, platformDeveloper: false });
const pm = (): ShopActor => ({ role: "project_manager", isOwner: false, isDeveloper: false, platformDeveloper: false });
const supervisor = (): ShopActor => ({ role: "supervisor", isOwner: false, isDeveloper: false, platformDeveloper: false });

describe("labor shop isolation and permissions", () => {
  let q: Query;
  let dougJob: number;
  let zedJob: number;
  let dougPerson: number;
  let dougForeman: number;
  let zedPerson: number;
  let dougCode: number;

  const doug: LaborScope = { shopId: "doug", users: ["doug-owner", "doug-foreman"] };
  const zed: LaborScope = { shopId: "zed", users: ["zed-admin"] };

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null,
        email text not null default '',
        role text not null default 'estimator',
        active boolean not null default true
      );
      create table employee_access (
        employee_id int not null,
        module_id text not null,
        access text not null default 'none',
        primary key (employee_id, module_id)
      );
      create table shop_roles (
        id serial primary key,
        shop_id text not null,
        slug text not null,
        label text not null,
        is_system boolean not null default false,
        defaults text not null default '{}'
      );
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default '',
        client text not null default '',
        is_test boolean not null default false
      );
      create table job_cost_codes (
        id serial primary key,
        field_job_id int not null,
        code text not null,
        description text not null default '',
        active boolean not null default true,
        sort_order double precision not null default 0
      );
      create table time_segments (
        id serial primary key,
        user_id text not null,
        work_date date not null,
        hours double precision not null default 0,
        pay text not null default 'straight',
        charge text not null default 'job',
        code_id int,
        field_job_id int,
        note text not null default ''
      );
    `);
    const sql = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0104_labor_resources.sql"), "utf8");
    const overlap = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0106_labor_assignment_overlap.sql"), "utf8");
    await db.exec(sql);
    await db.exec(sql);
    await db.exec(overlap);
    await db.exec(overlap);
    dougPerson = (await q<{ id: number }>(`insert into employees (shop_id, user_id, name, role) values ('doug', 'doug-owner', 'Doug', 'owner') returning id`))[0].id;
    dougForeman = (await q<{ id: number }>(`insert into employees (shop_id, user_id, name, role) values ('doug', 'doug-foreman', 'Casey', 'estimator') returning id`))[0].id;
    zedPerson = (await q<{ id: number }>(`insert into employees (shop_id, user_id, name, role) values ('zed', 'zed-admin', 'Zed', 'admin') returning id`))[0].id;
    dougJob = (await q<{ id: number }>(`insert into field_jobs (user_id, shop_id, number, name, is_test) values ('doug-owner', 'doug', '2026-0001', 'Cedar', true) returning id`))[0].id;
    zedJob = (await q<{ id: number }>(`insert into field_jobs (user_id, shop_id, number, name, is_test) values ('zed-admin', 'zed', '2026-9001', 'Foreign', false) returning id`))[0].id;
    dougCode = (await q<{ id: number }>(`insert into job_cost_codes (field_job_id, code, description) values ($1, 'E100', 'Rough-in') returning id`, [dougJob]))[0].id;
    await q(
      `insert into time_segments (user_id, work_date, hours, field_job_id) values ('doug-foreman', '2026-10-20', 8, $1)`,
      [dougJob],
    );
    await q(
      `insert into time_segments (user_id, work_date, hours, field_job_id) values ('zed-admin', '2026-10-20', 8, $1)`,
      [zedJob],
    );
  });

  it("the migration does not insert assignment rows", () => {
    const sql = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0104_labor_resources.sql"), "utf8");
    assert.doesNotMatch(sql, /insert into resource_assignments/i);
    assert.match(sql, /resource_kind/);
    assert.match(sql, /labor_day_hours/);
    assert.match(sql, /if not exists/);
  });

  it("copies is_test from the job and keeps the other shop out", async () => {
    const id = await saveAssignmentFor(q, owner(), doug, "doug-owner", {
      employeeId: dougForeman,
      fieldJobId: dougJob,
      costCodeId: dougCode,
      start: "2026-10-19",
      end: "2026-10-23",
      allocationPct: 100,
      note: "Rough-in",
    });
    const row = await q<{ is_test: boolean; shop_id: string }>(`select is_test, shop_id from resource_assignments where id = $1`, [id]);
    assert.equal(row[0].is_test, true);
    assert.equal(row[0].shop_id, "doug");

    const zedDesk = await laborDeskFor(q, admin(), zed, zedPerson, "2026-10-19", "2026-10-25");
    assert.equal(zedDesk.assignments.length, 0);
    assert.equal(zedDesk.people.some((p) => p.name === "Casey"), false);
    assert.equal(zedDesk.jobs.some((j) => j.name === "Cedar"), false);

    const dougDesk = await laborDeskFor(q, estimator(), doug, dougForeman, "2026-10-19", "2026-10-25");
    assert.equal(dougDesk.assignments.length, 1);
    assert.equal(dougDesk.assignments[0].employeeId, dougForeman);
    assert.equal(dougDesk.canEdit, false);

    await assert.rejects(
      saveAssignmentFor(q, admin(), zed, "zed-admin", {
        employeeId: dougForeman,
        fieldJobId: dougJob,
        start: "2026-10-19",
        end: "2026-10-23",
        allocationPct: 50,
      }),
      new RegExp(`${LABOR_PERSON_SHOP}|${JOB_NOT_IN_SHOP_MESSAGE}`),
    );
    await assert.rejects(
      saveAssignmentFor(q, admin(), zed, "zed-admin", {
        employeeId: zedPerson,
        fieldJobId: dougJob,
        start: "2026-10-19",
        end: "2026-10-23",
        allocationPct: 50,
      }),
      new RegExp(JOB_NOT_IN_SHOP_MESSAGE),
    );
    await assert.rejects(deleteAssignmentFor(q, admin(), zed, id), new RegExp(LABOR_GONE));
    const still = await q<{ n: number }>(`select count(*)::int as n from resource_assignments where id = $1`, [id]);
    assert.equal(Number(still[0].n), 1);
  });

  it("refuses an estimator and allows a PM and a supervisor on their own shop", async () => {
    await assert.rejects(
      saveAssignmentFor(q, estimator(), doug, "doug-foreman", {
        employeeId: dougForeman,
        fieldJobId: dougJob,
        start: "2026-11-02",
        end: "2026-11-06",
        allocationPct: 50,
      }),
      new RegExp(LABOR_VIEW_ONLY),
    );
    const pmId = await saveAssignmentFor(q, pm(), doug, "doug-owner", {
      employeeId: dougPerson,
      fieldJobId: dougJob,
      start: "2026-11-02",
      end: "2026-11-06",
      allocationPct: 40,
    });
    assert.ok(pmId > 0);
    await deleteAssignmentFor(q, supervisor(), doug, pmId);
    const gone = await q(`select id from resource_assignments where id = $1`, [pmId]);
    assert.equal(gone.length, 0);
  });

  it("joins planned hours to this shop's clock and ignores the other shop", async () => {
    const model = await laborVarianceFor(q, owner(), doug, "2026-10-19", "2026-10-25");
    const casey = model.people.find((r) => r.label === "Casey");
    assert.ok(casey);
    assert.equal(casey?.planned, 40);
    assert.equal(casey?.actual, 8);
    assert.equal(model.people.some((r) => r.label === "Zed"), false);
    assert.equal(model.jobs.some((r) => r.label.includes("Foreign")), false);
    const cedar = model.jobs.find((r) => r.label.includes("Cedar"));
    assert.equal(cedar?.actual, 8);
    assert.equal(cedar?.planned, 40);

    const foreign = await laborVarianceFor(q, admin(), zed, "2026-10-19", "2026-10-25");
    assert.equal(foreign.people.some((r) => r.label === "Casey"), false);
    const zedOnly = foreign.people.find((r) => r.label === "Zed");
    assert.equal(zedOnly?.actual, 8);
    assert.equal(zedOnly?.planned, 0);
    assert.equal(zedOnly?.clockedNotBooked, true);
  });

  it("stores capacity on the shop row and does not let a PM change it", async () => {
    await assert.rejects(saveCapacityFor(q, pm(), doug, 8, [1, 2, 3, 4, 5]), /owner or admin/);
    const saved = await saveCapacityFor(q, admin(), doug, 7.5, [1, 2, 3, 4]);
    assert.equal(saved.dayHours, 7.5);
    assert.deepEqual(saved.weekdays, [1, 2, 3, 4]);
    const other = await laborDeskFor(q, admin(), zed, zedPerson, "2026-10-19", "2026-10-25");
    assert.equal(other.capacity.dayHours, 8);
    assert.deepEqual(other.capacity.weekdays, [1, 2, 3, 4, 5]);
  });

  it("server functions use auth and the caller's shop", () => {
    const src = readFileSync(join(import.meta.dirname, "labor.ts"), "utf8");
    const fns = src.match(/export const \w+ = createServerFn/g) ?? [];
    assert.ok(fns.length >= 6);
    assert.equal((src.match(/\.middleware\(\[authMiddleware\]\)/g) ?? []).length, fns.length);
    assert.match(src, /shopUsersFor/);
    assert.match(src, /shopAccessFor/);
    assert.doesNotMatch(src, /data\.shopId/);
    assert.doesNotMatch(src, /bypass:\s*true/);
    const save = src.slice(src.indexOf("export const saveLaborAssignment"));
    assert.match(save, /withTransaction/);
  });

  it("refuses the same person and job on overlapping dates and allows a different job", async () => {
    const otherJob = (await q<{ id: number }>(
      `insert into field_jobs (user_id, shop_id, number, name, is_test) values ('doug-owner', 'doug', '2027-0008', 'Mill', true) returning id`,
    ))[0].id;
    const saved = await saveAssignmentFor(q, owner(), doug, "doug-owner", {
      employeeId: dougForeman,
      fieldJobId: dougJob,
      start: "2027-03-01",
      end: "2027-03-05",
      allocationPct: 50,
    });
    await assert.rejects(
      saveAssignmentFor(q, owner(), doug, "doug-owner", {
        employeeId: dougForeman,
        fieldJobId: dougJob,
        start: "2027-03-01",
        end: "2027-03-05",
        allocationPct: 40,
      }),
      new RegExp(LABOR_DUPLICATE),
    );
    await assert.rejects(
      saveAssignmentFor(q, owner(), doug, "doug-owner", {
        employeeId: dougForeman,
        fieldJobId: dougJob,
        start: "2027-03-05",
        end: "2027-03-06",
        allocationPct: 50,
      }),
      new RegExp(LABOR_DUPLICATE),
    );
    const next = await saveAssignmentFor(q, owner(), doug, "doug-owner", {
      employeeId: dougForeman,
      fieldJobId: dougJob,
      start: "2027-03-08",
      end: "2027-03-12",
      allocationPct: 50,
    });
    assert.ok(next > 0);
    const other = await saveAssignmentFor(q, owner(), doug, "doug-owner", {
      employeeId: dougForeman,
      fieldJobId: otherJob,
      start: "2027-03-01",
      end: "2027-03-05",
      allocationPct: 80,
    });
    assert.ok(other > 0);
    const sameDayOtherPerson = await saveAssignmentFor(q, owner(), doug, "doug-owner", {
      employeeId: dougPerson,
      fieldJobId: dougJob,
      start: "2027-03-01",
      end: "2027-03-05",
      allocationPct: 100,
    });
    assert.ok(sameDayOtherPerson > 0);
    await assert.rejects(
      saveAssignmentFor(q, owner(), doug, "doug-owner", {
        id: next,
        employeeId: dougForeman,
        fieldJobId: dougJob,
        start: "2027-03-04",
        end: "2027-03-12",
        allocationPct: 50,
      }),
      new RegExp(LABOR_DUPLICATE),
    );
    const edited = await saveAssignmentFor(q, owner(), doug, "doug-owner", {
      id: saved,
      employeeId: dougForeman,
      fieldJobId: dougJob,
      start: "2027-03-01",
      end: "2027-03-05",
      allocationPct: 60,
      note: "Moved the percent",
    });
    assert.equal(edited, saved);
  });

  it("one of 24 identical saves is stored and the rest say the person is already on the job", async () => {
    const input = {
      employeeId: dougForeman,
      fieldJobId: dougJob,
      start: "2028-04-04",
      end: "2028-04-08",
      allocationPct: 100,
      note: "Race",
    };
    const settled = await Promise.allSettled(
      Array.from({ length: 24 }, () => saveAssignmentFor(q, owner(), doug, "doug-owner", input)),
    );
    const ok = settled.filter((r) => r.status === "fulfilled");
    assert.equal(ok.length, 1);
    for (const result of settled) {
      if (result.status === "rejected") {
        const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
        assert.equal(message, LABOR_DUPLICATE);
      }
    }
    const n = await q<{ n: number }>(
      `select count(*)::int as n from resource_assignments
        where shop_id = 'doug' and employee_id = $1 and field_job_id = $2
          and start_date = '2028-04-04' and end_date = '2028-04-08'`,
      [dougForeman, dougJob],
    );
    assert.equal(Number(n[0].n), 1);
  });

  it("maps a database overlap to the same message when the early check is skipped", async () => {
    await saveAssignmentFor(q, owner(), doug, "doug-owner", {
      employeeId: dougPerson,
      fieldJobId: dougJob,
      start: "2028-06-01",
      end: "2028-06-05",
      allocationPct: 100,
    });
    const lying: Query = async (text, params) => {
      if (/start_date <= \$5::date/.test(text)) return [];
      return q(text, params);
    };
    await assert.rejects(
      saveAssignmentFor(lying, owner(), doug, "doug-owner", {
        employeeId: dougPerson,
        fieldJobId: dougJob,
        start: "2028-06-01",
        end: "2028-06-05",
        allocationPct: 40,
      }),
      new RegExp(LABOR_DUPLICATE),
    );
  });

  it("refuses an archived cost code and still shows it on the assignment", async () => {
    const archived = (await q<{ id: number }>(
      `insert into job_cost_codes (field_job_id, code, description, active) values ($1, 'E900', 'Old', false) returning id`,
      [dougJob],
    ))[0].id;
    await assert.rejects(
      saveAssignmentFor(q, owner(), doug, "doug-owner", {
        employeeId: dougForeman,
        fieldJobId: dougJob,
        costCodeId: archived,
        start: "2027-05-03",
        end: "2027-05-07",
        allocationPct: 100,
      }),
      new RegExp(LABOR_CODE_ARCHIVED),
    );
    const live = (await q<{ id: number }>(
      `insert into job_cost_codes (field_job_id, code, description, active) values ($1, 'E200', 'Trim', true) returning id`,
      [dougJob],
    ))[0].id;
    const id = await saveAssignmentFor(q, owner(), doug, "doug-owner", {
      employeeId: dougForeman,
      fieldJobId: dougJob,
      costCodeId: live,
      start: "2027-05-03",
      end: "2027-05-07",
      allocationPct: 100,
    });
    await q(`update job_cost_codes set active = false where id = $1`, [live]);
    const desk = await laborDeskFor(q, owner(), doug, dougPerson, "2027-05-03", "2027-05-07");
    assert.equal(desk.codes.some((code) => code.id === live || code.id === archived), false);
    const span = desk.assignments.find((row) => row.id === id);
    assert.equal(span?.costCode, "E200");
    assert.equal(span?.costCodeActive, false);
    const kept = await saveAssignmentFor(q, owner(), doug, "doug-owner", {
      id,
      employeeId: dougForeman,
      fieldJobId: dougJob,
      costCodeId: live,
      start: "2027-05-04",
      end: "2027-05-08",
      allocationPct: 100,
    });
    assert.equal(kept, id);
    await assert.rejects(
      saveAssignmentFor(q, owner(), doug, "doug-owner", {
        id,
        employeeId: dougForeman,
        fieldJobId: dougJob,
        costCodeId: archived,
        start: "2027-05-04",
        end: "2027-05-08",
        allocationPct: 100,
      }),
      new RegExp(LABOR_CODE_ARCHIVED),
    );
  });

  it("shows assignment details without a save form for view-only, and keeps heat cells at least 40px", () => {
    const src = readFileSync(join(import.meta.dirname, "..", "components", "labor-desk.tsx"), "utf8");
    const start = src.indexOf("function ReadOnlyAssignment");
    const end = src.indexOf("\nfunction ", start + 10);
    const body = src.slice(start, end);
    assert.ok(start > 0 && end > start);
    assert.match(body, /data-testid="labor-readonly"/);
    assert.match(body, /archived/);
    assert.doesNotMatch(body, /StickySaveBar|<Input|<Select|<Textarea|<input|<select|<textarea/);
    assert.match(src, /desk\.canEdit \? \(/);
    assert.match(src, /<ReadOnlyAssignment/);
    assert.match(src, /heatGridMinWidth\(model\.weeks\.length\)/);
    assert.match(src, /minWidth: HEAT_CELL_MIN_PX/);
    assert.match(src, /sticky left-0/);
    const heatAt = src.indexOf('data-testid="labor-heat"');
    assert.match(src.slice(heatAt - 180, heatAt), /overflow-auto/);
  });

  it("keeps cost codes off the heat map and the variance load", async () => {
    const full = await laborDeskFor(q, owner(), doug, dougPerson, "2026-10-19", "2026-10-25");
    assert.ok(full.codes.length > 0);
    const heat = await laborDeskFor(q, owner(), doug, dougPerson, "2026-10-19", "2026-10-25", { jobs: false, codes: false });
    assert.equal(heat.jobs.length, 0);
    assert.equal(heat.codes.length, 0);
    assert.equal(heat.assignments.length, full.assignments.length);
    assert.equal(heat.people.length, full.people.length);
    const variance = await laborDeskFor(q, owner(), doug, dougPerson, "2026-10-19", "2026-10-25", { codes: false });
    assert.equal(variance.codes.length, 0);
    assert.equal(variance.jobs.length, full.jobs.length);
    assert.equal(variance.assignments.length, full.assignments.length);
    const src = readFileSync(join(import.meta.dirname, "labor-actions.ts"), "utf8");
    const util = src.slice(src.indexOf("export async function laborUtilFor"), src.indexOf("async function loadClocks"));
    const vary = src.slice(src.indexOf("export async function laborVarianceFor"), src.indexOf("function assertEditor"));
    assert.match(util, /jobs:\s*false,\s*codes:\s*false/);
    assert.match(vary, /codes:\s*false/);
    assert.doesNotMatch(vary, /jobs:\s*false/);
  });

  it("selects a labor tab before its list is ready", () => {
    const src = readFileSync(join(import.meta.dirname, "..", "components", "labor-desk.tsx"), "utf8");
    const pick = src.slice(src.indexOf("function pickTab"), src.indexOf("const saveM"));
    assert.match(pick, /setTab\(next\)/);
    assert.doesNotMatch(pick, /startTransition|await /);
    assert.match(src, /aria-selected=\{tab === id\}/);
    assert.match(src, /aria-busy=\{tab === id && tabPending\(id\)\}/);
    assert.match(src, /aria-controls="labor-panel"/);
    assert.match(src, /role="tabpanel"/);
    assert.match(src, /aria-busy=\{tabPending\(tab\)\}/);
    assert.match(src, /ListSkeleton label="Loading the board"/);
    assert.match(src, /ListSkeleton label="Loading utilization"/);
    assert.match(src, /ListSkeleton label="Loading planned versus actual"/);
    assert.match(src, /staleTime: LABOR_FRESH_MS/);
    assert.doesNotMatch(src, /enabled:\s*tab ===/);
  });
});

describe("migration 0106 keeps existing overlaps and blocks a new one", () => {
  it("does not delete rows, leaves a pair that already overlaps, and refuses another", async () => {
    const sql = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0106_labor_assignment_overlap.sql"), "utf8");
    assert.doesNotMatch(sql, /delete\s+from\s+resource_assignments/i);
    assert.match(sql, /overlap pairs left in place/);
    assert.match(sql, /pg_advisory_xact_lock/);
    for (const file of ["scripts/seed-sample.mjs", "src/lib/labor-fixture.ts"]) {
      const src = readFileSync(join(import.meta.dirname, "..", "..", file), "utf8");
      const at = src.lastIndexOf("const plan");
      const plan = src.slice(at, src.indexOf("];", at));
      const keys = [...plan.matchAll(/\["([^"]+)",\s*(\d+)/g)].map((m) => `${m[1]}:${m[2]}`);
      assert.ok(keys.length >= 4, file);
      assert.equal(new Set(keys).size, keys.length, `${file} overlaps: ${keys.join(", ")}`);
    }

    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q: Query = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null,
        role text not null default 'estimator'
      );
      create table employee_access (
        employee_id int not null,
        module_id text not null,
        access text not null default 'none',
        primary key (employee_id, module_id)
      );
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default ''
      );
      create table job_cost_codes (
        id serial primary key,
        field_job_id int not null,
        code text not null
      );
    `);
    await db.exec(readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0104_labor_resources.sql"), "utf8"));
    await db.exec(`
      insert into employees (shop_id, user_id, name, role) values ('harbor', 'foreman', 'Casey', 'foreman');
      insert into field_jobs (user_id, shop_id, number, name) values ('foreman', 'harbor', '2026-0001', 'Cedar');
    `);
    const person = (await q<{ id: number }>(`select id from employees where user_id = 'foreman'`))[0].id;
    const job = (await q<{ id: number }>(`select id from field_jobs where shop_id = 'harbor'`))[0].id;
    await q(
      `insert into resource_assignments (shop_id, resource_kind, employee_id, field_job_id, start_date, end_date, allocation_pct, note, created_by, updated_by)
       values ('harbor', 'person', $1, $2, '2026-04-01', '2026-04-10', 100, 'Lead', 'race', 'race'),
              ('harbor', 'person', $1, $2, '2026-04-01', '2026-04-10', 100, 'Lead', 'race', 'race')`,
      [person, job],
    );
    const pairs = await q<{ n: number }>(
      `select count(*)::int as n
         from resource_assignments a
         join resource_assignments b
           on a.id < b.id
          and a.shop_id = b.shop_id
          and a.employee_id = b.employee_id
          and a.field_job_id = b.field_job_id
          and a.start_date <= b.end_date
          and b.start_date <= a.end_date`,
    );
    assert.equal(Number(pairs[0].n), 1);

    await db.exec(sql);
    const kept = await q<{ n: number }>(`select count(*)::int as n from resource_assignments where shop_id = 'harbor'`);
    assert.equal(Number(kept[0].n), 2);
    await assert.rejects(
      q(
        `insert into resource_assignments (shop_id, resource_kind, employee_id, field_job_id, start_date, end_date, allocation_pct, note, created_by, updated_by)
         values ('harbor', 'person', $1, $2, '2026-04-10', '2026-04-12', 50, 'Again', 'ada', 'ada')`,
        [person, job],
      ),
      /already on this job|resource_assignments_overlap/,
    );
    await db.exec(sql);
    const still = await q<{ n: number }>(`select count(*)::int as n from resource_assignments where shop_id = 'harbor'`);
    assert.equal(Number(still[0].n), 2);

    const other = await q(
      `insert into resource_assignments (shop_id, resource_kind, employee_id, field_job_id, start_date, end_date, created_by, updated_by)
       values ('harbor', 'person', $1, $2, '2026-05-01', '2026-05-02', 'ada', 'ada') returning id`,
      [person, job],
    );
    assert.equal(other.length, 1);
  });
});
