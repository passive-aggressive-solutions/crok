import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  DATASETS,
  DATASET_IDS,
  STANDARD_REPORTS,
  buildReportQuery,
  formatCivilDate,
  canMoveReport,
  canSeeReport,
  canWriteReport,
  isReportManager,
  validateSpec,
  type ReportViewer,
} from "./report-spec.ts";

const A = { userIds: ["user-a"] };

describe("civil schedule dates", () => {
  it("keeps a date-only value on its calendar day in New York and in UTC", () => {
    const utcMidnight = new Date("2026-03-10T00:00:00.000Z");
    assert.equal(formatCivilDate(utcMidnight), "Mar 10, 2026");
    assert.equal(formatCivilDate("2026-03-10"), "Mar 10, 2026");
    assert.equal(formatCivilDate("2026-03-12T00:00:00.000Z"), "Mar 12, 2026");
    assert.doesNotMatch(formatCivilDate(utcMidnight), /GMT|09/);
  });
});

describe("dataset registry", () => {
  it("has the five datasets with safe column keys and scoped base SQL", () => {
    assert.deepEqual([...DATASET_IDS].sort(), ["accepted_estimates", "change_orders", "hours", "job_cost", "schedule_progress"]);
    for (const id of DATASET_IDS) {
      const ds = DATASETS[id];
      const keys = ds.columns.map((c) => c.key);
      assert.equal(new Set(keys).size, keys.length, `${id} duplicate keys`);
      for (const k of keys) assert.match(k, /^[a-z][a-z0-9_]*$/);
      assert.ok(keys.includes(ds.dateColumn), `${id} dateColumn`);
      assert.ok(keys.includes(ds.defaultSort.column), `${id} defaultSort`);
      assert.match(ds.baseSql, /= any\(\$1::text\[\]\)/, `${id} must filter on the scope`);
      for (const c of ds.columns) if (c.aggregatable) assert.equal(c.type, "number");
    }
  });

  it("every standard report validates and builds", () => {
    assert.equal(STANDARD_REPORTS.length, 6);
    const byOffice = STANDARD_REPORTS.find((s) => s.id === "std_schedule_by_office");
    assert.deepEqual(byOffice?.spec.groupBy, ["office", "office_zone"]);
    assert.match(DATASETS.schedule_progress.baseSql, /office_zone/);
    assert.match(DATASETS.schedule_progress.baseSql, /time_zone/);
    for (const s of STANDARD_REPORTS) {
      const q = buildReportQuery(s.spec, A);
      assert.ok(q.columns.length > 0, s.id);
    }
  });
});

describe("spec validation", () => {
  const base = { dataset: "change_orders", columns: ["job_number", "amount"] };

  it("rejects unknown datasets and columns", () => {
    assert.throws(() => validateSpec({ ...base, dataset: "user" }));
    assert.throws(() => validateSpec({ ...base, columns: ["password"] }), /not a column/);
    assert.throws(() => validateSpec({ ...base, columns: [] }), /at least one column/);
  });

  it("rejects identifier injection anywhere an identifier goes", () => {
    const evil = ['job_number"; drop table projects; --', "amount) from report_defs --", "JOB_NUMBER", "a b", "*"];
    for (const e of evil) {
      assert.throws(() => buildReportQuery({ ...base, columns: [e] }, A), Error, `columns ${e}`);
      assert.throws(() => buildReportQuery({ ...base, groupBy: [e] }, A), Error, `groupBy ${e}`);
      assert.throws(() => buildReportQuery({ ...base, sort: [{ column: e, dir: "asc" }] }, A), Error, `sort ${e}`);
      assert.throws(() => buildReportQuery({ ...base, filters: [{ column: e, op: "eq", value: "x" }] }, A), Error, `filter ${e}`);
      assert.throws(() => buildReportQuery({ ...base, aggregates: [{ column: e, fn: "sum" }] }, A), Error, `agg ${e}`);
    }
    assert.throws(() => buildReportQuery({ ...base, sort: [{ column: "amount", dir: "desc; drop table x" }] }, A));
    assert.throws(() => buildReportQuery({ ...base, aggregates: [{ column: "amount", fn: "pg_sleep" }] }, A));
    assert.throws(() => buildReportQuery({ ...base, filters: [{ column: "amount", op: "like", value: 1 }] }, A));
  });

  it("keeps hostile values out of the SQL text", () => {
    const payload = "x'); delete from projects; --";
    const q = buildReportQuery({ ...base, filters: [{ column: "title", op: "contains", value: payload }] }, A);
    assert.ok(!q.text.includes(payload));
    assert.ok(!q.text.includes("delete"));
    assert.ok(q.params.includes(payload));
  });

  it("types filter values and ops per column", () => {
    assert.throws(() => buildReportQuery({ ...base, filters: [{ column: "amount", op: "gt", value: "abc" }] }, A), /number/);
    assert.throws(() => buildReportQuery({ ...base, filters: [{ column: "created_on", op: "gte", value: "10/01/2026" }] }, A), /date/);
    assert.throws(() => buildReportQuery({ ...base, filters: [{ column: "title", op: "gt", value: "a" }] }, A), /does not apply/);
    assert.throws(() => buildReportQuery({ ...base, filters: [{ column: "amount", op: "between", value: [1] }] }, A), /two values/);
    assert.throws(() => buildReportQuery({ ...base, filters: [{ column: "status", op: "in", value: [] }] }, A), /at least one/);
    const q = buildReportQuery(
      {
        ...base,
        filters: [
          { column: "amount", op: "between", value: ["100", 500] },
          { column: "status", op: "in", value: ["open", "approved"] },
        ],
        dateRange: { from: "2026-01-01", to: "2026-12-31" },
      },
      A,
    );
    assert.deepEqual(q.params.slice(1, 6), [100, 500, ["open", "approved"], "2026-01-01", "2026-12-31"]);
    assert.match(q.text, /d\."amount" between \$2::double precision and \$3::double precision/);
    assert.match(q.text, /d\."status" = any\(\$4::text\[\]\)/);
  });

  it("only allows sensible aggregates and caps the limit", () => {
    assert.throws(() => buildReportQuery({ ...base, aggregates: [{ column: "title", fn: "sum" }] }, A), /Cannot sum/);
    assert.throws(() => buildReportQuery({ ...base, limit: 100000 }, A));
    assert.throws(() => buildReportQuery({ ...base, limit: 0 }, A));
    const q = buildReportQuery({ ...base, groupBy: ["status"], aggregates: [{ column: "amount", fn: "sum" }, { column: "title", fn: "count" }] }, A);
    assert.deepEqual(q.columns.map((c) => c.key), ["status", "sum_amount", "count_title"]);
    assert.match(q.text, /group by d\."status"/);
  });

  it("rejects sorting on a column that is not in the output", () => {
    assert.throws(() => buildReportQuery({ ...base, sort: [{ column: "title", dir: "asc" }] }, A), /not in the report/);
  });
});

describe("data scope", () => {
  it("refuses to build without a scope", () => {
    const spec = STANDARD_REPORTS[0].spec;
    assert.throws(() => buildReportQuery(spec, { userIds: [] }), /scope/);
    assert.throws(() => buildReportQuery(spec, undefined as never), /scope/);
    assert.throws(() => buildReportQuery(spec, { userIds: [""] }), /scope/);
  });

  it("always binds the server scope as $1, ignoring anything in the spec", () => {
    for (const s of STANDARD_REPORTS) {
      const q = buildReportQuery({ ...s.spec, userIds: ["someone-else"], scope: { userIds: ["x"] } }, A);
      assert.deepEqual(q.params[0], ["user-a"]);
      assert.deepEqual(q.totalsParams[0], ["user-a"]);
      assert.match(q.text, /\$1::text\[\]/);
      assert.match(q.totalsText, /\$1::text\[\]/);
    }
  });
});

describe("report permissions", () => {
  const member: ReportViewer = { userId: "u1", shopId: "shop", canManageShop: false };
  const admin: ReportViewer = { userId: "u2", shopId: "shop", canManageShop: true };
  const outsider: ReportViewer = { userId: "u3", shopId: "other", canManageShop: true };
  const mine = { scope: "user" as const, ownerUserId: "u1", shopId: "shop" };
  const shared = { scope: "shop" as const, ownerUserId: "u2", shopId: "shop" };

  it("user reports belong to their owner only", () => {
    assert.ok(canSeeReport(member, mine));
    assert.ok(canWriteReport(member, mine));
    assert.ok(!canSeeReport(admin, mine));
    assert.ok(!canWriteReport(admin, mine));
  });

  it("shop reports: everyone in the shop sees them, only managers write", () => {
    assert.ok(canSeeReport(member, shared));
    assert.ok(!canWriteReport(member, shared));
    assert.ok(canWriteReport(admin, shared));
    assert.ok(!canSeeReport(outsider, shared));
    assert.ok(!canWriteReport(outsider, shared));
    assert.ok(!canWriteReport(member, { scope: "shop", ownerUserId: "u1", shopId: "shop" }));
  });

  it("managers are owners, developers, the Reporting role, or Reports=admin", () => {
    const me = (role: string, extra: Partial<{ isOwner: boolean; isDeveloper: boolean; access: Record<string, string> }> = {}) => ({
      role,
      isOwner: false,
      isDeveloper: false,
      access: {},
      ...extra,
    });
    assert.ok(isReportManager(me("owner")));
    assert.ok(isReportManager(me("developer")));
    assert.ok(!isReportManager(me("admin")));
    assert.ok(!isReportManager(me("admin", { access: { report: "edit" } })));
    assert.ok(isReportManager(me("admin", { access: { report: "admin" } })));
    assert.ok(isReportManager(me("estimator", { isOwner: true })));
    assert.ok(isReportManager(me("viewer", { isDeveloper: true })));
    assert.ok(isReportManager(me("estimator", { access: { report: "admin" } })));
    assert.ok(!isReportManager(me("estimator", { access: { report: "edit" } })));
    assert.ok(!isReportManager(me("chief_estimator")));
    assert.ok(!isReportManager(me("it_admin")));
    assert.ok(!isReportManager(me("viewer")));
  });
  it("the custom Reporting role manages shop reports (by slug or label)", () => {
    const base = { isOwner: false, isDeveloper: false, access: { report: "view" } };
    assert.ok(isReportManager({ ...base, role: "reporting" }));
    assert.ok(isReportManager({ ...base, role: "Reporting" }));
    assert.ok(isReportManager({ ...base, role: "reports-team", roleLabel: "Reporting" }));
    assert.ok(!isReportManager({ ...base, role: "reports-team", roleLabel: "Reports team" }));
    assert.ok(!isReportManager({ ...base, role: "accounting", roleLabel: "Accounting" }));
    assert.ok(!isReportManager({ ...base, role: "reporting-lite" }));
    // A Reporting member gets full shop-report rights.
    const rep: ReportViewer = { userId: "r1", shopId: "shop", canManageShop: isReportManager({ ...base, role: "reporting" }) };
    const shared = { scope: "shop" as const, ownerUserId: "u2", shopId: "shop" };
    assert.ok(canWriteReport(rep, shared));
    assert.ok(canWriteReport(rep, { scope: "shop", ownerUserId: "r1", shopId: "shop" }));
    assert.ok(canMoveReport(rep, shared, "user"));
    assert.ok(canMoveReport(rep, { scope: "user", ownerUserId: "r1", shopId: "shop" }, "shop"));
  });

  it("moving between My reports and Shop reports is for managers only", () => {
    const mineA = { scope: "user" as const, ownerUserId: "u1", shopId: "shop" };
    const mineB = { scope: "user" as const, ownerUserId: "u2", shopId: "shop" };
    const shopR = { scope: "shop" as const, ownerUserId: "u2", shopId: "shop" };
    assert.ok(!canMoveReport(member, mineA, "shop"), "regular user cannot share");
    assert.ok(!canMoveReport(member, shopR, "user"), "regular user cannot take a shop report");
    assert.ok(canMoveReport(admin, mineB, "shop"), "admin shares own report");
    assert.ok(!canMoveReport(admin, mineA, "shop"), "admin cannot share someone else's private report");
    assert.ok(canMoveReport(admin, shopR, "user"));
    assert.ok(!canMoveReport(outsider, shopR, "user"), "other shop");
    assert.ok(!canMoveReport(admin, mineB, "user"), "already private");
  });
});


describe("SQL against Postgres (PGLite)", () => {
  let db: any;
  const run = async (spec: unknown, scope = A) => {
    const q = buildReportQuery(spec, scope);
    const rows = (await db.query(q.text, q.params)).rows;
    const totals = (await db.query(q.totalsText, q.totalsParams)).rows[0];
    return { rows, totals, q };
  };

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
      await db.exec(readFileSync(join(dir, f), "utf8"));
    }
    await db.exec(`
      insert into "user" (id, name, email, "emailVerified") values
        ('user-a', 'Ann', 'ann@x.test', true), ('user-b', 'Bob', 'bob@x.test', true);
      -- Bid lines are written while the project is still an estimate, then the job is accepted.
      insert into projects (id, user_id, year, seq, number, name, client, status, overhead_pct, profit_pct, tax_pct, tax_exempt, created_at, job_start, job_finish)
      values
        (1, 'user-a', 2026, 1, '26-001', 'Alpha', 'Acme', 'estimate', 0.10, 0.10, 0, false, '2026-03-01', '2026-03-10', '2026-04-10'),
        (2, 'user-a', 2026, 2, '26-002', 'Beta', 'Acme', 'estimate', 0.10, 0.10, 0, false, '2026-03-05', null, null),
        (3, 'user-b', 2026, 1, '26-001', 'Bravo', 'Other', 'estimate', 0.10, 0.10, 0, false, '2026-03-02', null, null);
      insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost) values
        ('user-a', 1, 'Labor', 'Install', 10, 'hr', 50),
        ('user-a', 1, 'Material', 'Pipe', 1, 'ea', 500),
        ('user-b', 3, 'Material', 'Secret', 1, 'ea', 9999);
      update projects set status = 'won' where id = 1;
      update projects set status = 'active' where id = 3;
      insert into change_orders (user_id, project_id, number, title, amount, status, created_at) values
        ('user-a', 1, 'CO-1', 'Extra', 200, 'approved', '2026-03-20'),
        ('user-a', 1, 'CO-2', 'Maybe', 50, 'open', '2026-03-21'),
        ('user-b', 3, 'CO-1', 'Hidden', 7, 'approved', '2026-03-20');
      insert into time_codes (id, code, name) values (1, 100, 'Install');
      insert into time_segments (user_id, work_date, hours, pay, charge, project_id, code_id) values
        ('user-a', '2026-03-11', 8, 'straight', 'job', 1, 1),
        ('user-a', '2026-03-12', 4, 'ot', 'job', 1, 1),
        ('user-b', '2026-03-11', 6, 'straight', 'job', 1, 1),
        ('user-b', '2026-03-11', 3, 'straight', 'job', 3, 1);
      insert into schedule_items (user_id, project_id, name, start_on, finish_on, pct) values
        ('user-a', 1, 'Rough-in', '2026-03-10', '2026-03-20', 40);
    `);
  });

  it("accepted estimates: scope applied, totals computed", async () => {
    const { rows, totals } = await run(STANDARD_REPORTS[0].spec);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].job_name, "Alpha");
    // direct 1000 * 1.1 * 1.1 = 1210, + approved CO 200
    assert.equal(rows[0].sell_total, 1210);
    assert.equal(rows[0].contract_total, 1410);
    assert.equal(totals.__rows, 1);
    assert.equal(totals.contract_total, 1410);
    const both = await run(STANDARD_REPORTS[0].spec, { userIds: ["user-a", "user-b"] });
    assert.equal(both.rows.length, 2);
  });

  it("job cost: hours from every employee on the job, priced at the estimate rate", async () => {
    const { rows } = await run(STANDARD_REPORTS[1].spec);
    assert.equal(rows.length, 1);
    const r = rows[0];
    assert.equal(r.est_hours, 10);
    assert.equal(r.actual_hours, 18);
    assert.equal(r.budget, 1200);
    assert.equal(r.hours_used_pct, 180);
    assert.equal(r.actual_labor_cost, 900);
    assert.equal(r.labor_variance, -400);
  });

  it("hours export keeps weekend time and applies the same OT rules as the submitted week", async () => {
    await db.exec(`
      insert into time_segments (user_id, work_date, hours, pay, charge, project_id, code_id) values
        ('user-c', '2026-03-09', 40, 'straight', 'job', 1, 1),
        ('user-c', '2026-03-13', 2, 'ot', 'job', 1, 1),
        ('user-c', '2026-03-14', 1.5, 'straight', 'job', 1, 1),
        ('user-c', '2026-03-16', 34, 'straight', 'job', 1, 1),
        ('user-c', '2026-03-21', 1.5, 'straight', 'job', 1, 1);
      insert into employees (shop_id, user_id, name, email, role) values ('shop-d', 'user-d', 'Dee', 'dee@x.test', 'field');
      insert into time_shop_settings (shop_id, weekend_ot) values ('shop-d', false);
      insert into time_segments (user_id, work_date, hours, pay, charge, project_id, code_id) values
        ('user-d', '2026-03-16', 34, 'straight', 'job', 1, 1),
        ('user-d', '2026-03-21', 1.5, 'straight', 'job', 1, 1),
        ('user-d', '2026-03-09', 40, 'straight', 'job', 1, 1),
        ('user-d', '2026-03-14', 1.5, 'straight', 'job', 1, 1);
      insert into employees (shop_id, user_id, name, email, role) values ('shop-e', 'user-e', 'Eve', 'eve@x.test', 'field');
      insert into time_shop_settings (shop_id, weekend_ot) values ('shop-e', true);
      insert into time_segments (user_id, work_date, hours, pay, charge, project_id, code_id) values
        ('user-e', '2026-03-16', 34, 'straight', 'job', 1, 1),
        ('user-e', '2026-03-21', 1.5, 'straight', 'job', 1, 1);
    `);
    const spec = { dataset: "hours" as const, columns: ["work_date", "hours", "ot_hours"] };
    const kept = await run(spec, { userIds: ["user-c"] });
    const sum = (rows: { hours: number; ot_hours: number }[]) =>
      rows.reduce((n, r) => ({ hours: n.hours + Number(r.hours), ot: n.ot + Number(r.ot_hours) }), { hours: 0, ot: 0 });
    // No shop row: Weekend OT is off. The 41.5 week puts Saturday into OT; the 35.5 week stays straight.
    assert.deepEqual(sum(kept.rows), { hours: 79, ot: 3.5 });
    const off = await run(spec, { userIds: ["user-d"] });
    // Explicitly off matches the default.
    assert.deepEqual(sum(off.rows), { hours: 77, ot: 1.5 });
    const on = await run(spec, { userIds: ["user-e"] });
    // Explicitly on: the Saturday under 40 is overtime. Nothing is dropped.
    assert.deepEqual(sum(on.rows), { hours: 35.5, ot: 1.5 });
  });

  it("hours export uses the shop's weekly cap and Sunday week", async () => {
    await db.exec(`
      insert into employees (shop_id, user_id, name, email, role) values ('shop-f', 'user-f', 'Fay', 'fay@x.test', 'field');
      insert into time_shop_settings (shop_id, weekend_ot, week_hours, week_start) values ('shop-f', false, '32', 'Monday');
      insert into time_segments (user_id, work_date, hours, pay, charge, project_id, code_id) values
        ('user-f', '2026-03-16', 34, 'straight', 'job', 1, 1);
      insert into employees (shop_id, user_id, name, email, role) values ('shop-g', 'user-g', 'Gus', 'gus@x.test', 'field');
      insert into time_shop_settings (shop_id, weekend_ot, week_hours, week_start) values ('shop-g', false, '40', 'Sunday');
      insert into time_segments (user_id, work_date, hours, pay, charge, project_id, code_id) values
        ('user-g', '2026-03-08', 10, 'straight', 'job', 1, 1),
        ('user-g', '2026-03-09', 35, 'straight', 'job', 1, 1);
      insert into employees (shop_id, user_id, name, email, role) values ('shop-h', 'user-h', 'Hal', 'hal@x.test', 'field');
      insert into time_shop_settings (shop_id, weekend_ot, week_hours, week_start) values ('shop-h', false, '40', 'Monday');
      insert into time_segments (user_id, work_date, hours, pay, charge, project_id, code_id) values
        ('user-h', '2026-03-08', 10, 'straight', 'job', 1, 1),
        ('user-h', '2026-03-09', 35, 'straight', 'job', 1, 1);
    `);
    const spec = { dataset: "hours" as const, columns: ["work_date", "hours", "ot_hours"] };
    const sum = (rows: { hours: number; ot_hours: number }[]) =>
      rows.reduce((n, r) => ({ hours: n.hours + Number(r.hours), ot: n.ot + Number(r.ot_hours) }), { hours: 0, ot: 0 });
    assert.deepEqual(sum((await run(spec, { userIds: ["user-f"] })).rows), { hours: 34, ot: 2 });
    assert.deepEqual(sum((await run(spec, { userIds: ["user-g"] })).rows), { hours: 45, ot: 5 });
    assert.deepEqual(sum((await run(spec, { userIds: ["user-h"] })).rows), { hours: 45, ot: 0 });
  });

  it("hours: only the caller's own segments unless scope widens", async () => {
    const { rows, totals } = await run(STANDARD_REPORTS[2].spec);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].employee, "Ann");
    assert.equal(rows[0].sum_hours, 12);
    assert.equal(rows[0].sum_ot_hours, 4);
    assert.equal(totals.sum_hours, 12);
    const shop = await run(STANDARD_REPORTS[2].spec, { userIds: ["user-a", "user-b"] });
    assert.equal(shop.totals.sum_hours, 21);
  });

  it("change orders and schedule progress run and stay scoped", async () => {
    const co = await run(STANDARD_REPORTS[3].spec);
    assert.deepEqual(co.rows.map((r: { title: string }) => r.title).sort(), ["Extra", "Maybe"]);
    const sp = await run(STANDARD_REPORTS[4].spec);
    assert.equal(sp.rows.length, 1);
    assert.equal(sp.rows[0].pct_complete, 40);
    assert.equal(sp.rows[0].pct_elapsed, 100);
    assert.equal(sp.rows[0].late, true);
  });

  it("schedule progress names the section and leaves a general row blank", async () => {
    await db.exec(`
      insert into estimate_sections (user_id, project_id, name, sort_order, is_default)
      values ('user-a', 1, 'Labor', 0, true);
      insert into schedule_items (user_id, project_id, name, start_on, finish_on, pct, estimate_section_id)
      values ('user-a', 1, 'Pull', '2026-03-12', '2026-03-18', 10,
        (select id from estimate_sections where project_id = 1 and user_id = 'user-a' and name = 'Labor'));
    `);
    const { rows } = await run({
      dataset: "schedule_progress",
      columns: ["item", "section", "start_on", "finish_on", "pct_complete", "office", "office_zone"],
    });
    const rough = rows.find((row: { item: string }) => row.item === "Rough-in");
    const pull = rows.find((row: { item: string }) => row.item === "Pull");
    assert.ok(rough);
    assert.equal(rough.section, "");
    assert.equal(rough.pct_complete, 40);
    assert.equal(typeof rough.start_on, "string");
    assert.equal(rough.start_on instanceof Date, false);
    assert.doesNotMatch(String(rough.start_on), /GMT/);
    assert.match(String(rough.start_on), /Mar/);
    assert.match(String(rough.start_on), /10/);
    assert.match(String(rough.start_on), /2026/);
    assert.ok(pull);
    assert.equal(pull.section, "Labor");
    assert.equal(pull.pct_complete, 10);
    assert.match(String(pull.start_on), /Mar/);
    assert.match(String(pull.start_on), /12/);
    assert.match(String(pull.finish_on), /18/);
    assert.match(String(pull.finish_on), /2026/);
    const hidden = await run(
      { dataset: "schedule_progress", columns: ["item", "section"] },
      { userIds: ["user-b"] },
    );
    assert.equal(hidden.rows.some((row: { item: string }) => row.item === "Pull"), false);
  });

  it("filters, date range and hostile values behave", async () => {
    const r1 = await run({
      dataset: "change_orders",
      columns: ["co_number", "amount"],
      filters: [{ column: "amount", op: "gte", value: 100 }],
      dateRange: { from: "2026-03-01", to: "2026-03-31" },
    });
    assert.deepEqual(r1.rows, [{ co_number: "CO-1", amount: 200 }]);
    const r2 = await run({
      dataset: "change_orders",
      columns: ["co_number"],
      filters: [{ column: "title", op: "contains", value: "'; delete from projects; --" }],
    });
    assert.equal(r2.rows.length, 0);
    const still = (await db.query("select count(*)::int as n from projects")).rows[0].n;
    assert.equal(still, 3);
    const r3 = await run({ dataset: "change_orders", columns: ["co_number"], filters: [{ column: "title", op: "contains", value: "xtr" }] });
    assert.deepEqual(r3.rows, [{ co_number: "CO-1" }]);
  });

  it("report_defs table exists with the scope check", async () => {
    await db.query(
      `insert into report_defs (shop_id, owner_user_id, scope, name, dataset, spec, created_by) values ($1, $2, 'user', 'x', 'hours', '{}'::jsonb, $2)`,
      ["shop", "user-a"],
    );
    await assert.rejects(
      db.query(`insert into report_defs (shop_id, owner_user_id, scope, name, dataset, created_by) values ('s', 'u', 'global', 'x', 'hours', 'u')`),
    );
  });
});
