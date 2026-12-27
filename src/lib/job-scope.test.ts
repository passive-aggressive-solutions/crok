import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { asLevel, jobsLevel, type JobLevel } from "./job-scope-core.ts";
import { resolveEstimateScope } from "./estimate-scope-core.ts";

const L: JobLevel[] = ["none", "view", "edit", "admin"];

describe("no access change for current users (Estimates visible)", () => {
  it("Jobs level is exactly the old Estimate level, whatever the Job tab or job_permission say", () => {
    for (const e of L) for (const j of L) for (const p of [null, ...L]) {
      assert.equal(jobsLevel({ estimateLevel: e, jobTabLevel: j, jobPermission: p, estimatesHidden: false }), e);
    }
  });
  it("same scope as before for every level and mode", () => {
    for (const e of L) for (const mode of ["view", "edit"] as const) {
      const caller = { userId: "emp", shopId: "shop", isOwner: false, isDeveloper: false };
      const old = (() => { try { return resolveEstimateScope({ ...caller, level: e }, mode); } catch (x) { return (x as Error).message; } })();
      const lvl = jobsLevel({ estimateLevel: e, jobTabLevel: "admin", jobPermission: "admin", estimatesHidden: false });
      const now = (() => { try { return resolveEstimateScope({ ...caller, level: lvl }, mode); } catch (x) { return (x as Error).message; } })();
      assert.deepEqual(now, old);
    }
  });
});

describe("Jobs with Estimates hidden", () => {
  it("uses the migrated Jobs permission", () => {
    assert.equal(jobsLevel({ estimateLevel: "none", jobTabLevel: "none", jobPermission: "edit", estimatesHidden: true }), "edit");
  });
  it("or the Job tab grant, whichever is higher", () => {
    assert.equal(jobsLevel({ estimateLevel: "admin", jobTabLevel: "view", jobPermission: null, estimatesHidden: true }), "view");
    assert.equal(jobsLevel({ estimateLevel: "none", jobTabLevel: "admin", jobPermission: "view", estimatesHidden: true }), "admin");
  });
  it("a view-only person can read shop jobs but not change them; none sees only their own rows", () => {
    const caller = { userId: "emp", shopId: "shop", isOwner: false, isDeveloper: false };
    const v = jobsLevel({ estimateLevel: "admin", jobTabLevel: "view", jobPermission: null, estimatesHidden: true });
    assert.equal(resolveEstimateScope({ ...caller, level: v }, "view").dataUserId, "shop");
    assert.throws(() => resolveEstimateScope({ ...caller, level: v }, "edit"));
    const n = jobsLevel({ estimateLevel: "admin", jobTabLevel: "none", jobPermission: "none", estimatesHidden: true });
    assert.equal(resolveEstimateScope({ ...caller, level: n }, "edit").dataUserId, "emp");
  });
  it("owner keeps full access", () => {
    const s = resolveEstimateScope({ userId: "o", shopId: "o", isOwner: true, isDeveloper: false, level: "none" }, "edit");
    assert.equal(s.canEdit, true);
  });
  it("junk levels read as none", () => assert.equal(asLevel("superuser"), "none"));
});

describe("wiring", () => {
  it("jobs.ts uses the Jobs scope, not the Estimate scope", () => {
    const src = readFileSync(join(import.meta.dirname, "jobs.ts"), "utf8");
    assert.doesNotMatch(src, /estimate-scope"|estimateViewMiddleware|estimateEditMiddleware/);
    assert.match(src, /jobViewMiddleware/);
  });
});

describe("migration 0067 (PGLite)", () => {
  it("copies each person's Estimate access into job_permission and is re-runnable", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    const files = readdirSync(dir).filter((n) => n.endsWith(".sql")).sort();
    const before = files.filter((f) => f < "0067");
    for (const f of before) await db.exec(readFileSync(join(dir, f), "utf8"));
    const ids = (await db.query<{ id: number }>(`insert into employees (shop_id, user_id, name, role) values ('s','a','A','estimator'),('s','b','B','it'),('s','c','C','admin') returning id`)).rows.map((r) => r.id);
    await db.query(`insert into employee_access (employee_id, module_id, access) values ($1,'estimate','edit'),($1,'job','none'),($2,'estimate','view'),($3,'job','edit')`, ids);
    const m = readFileSync(join(dir, "0067_job_permission.sql"), "utf8");
    await db.exec(m);
    await db.exec(m);
    const rows = (await db.query<{ employee_id: number; level: string }>(`select employee_id, level from job_permission order by employee_id`)).rows;
    assert.deepEqual(rows.map((r) => [r.employee_id, r.level]), [[ids[0], "edit"], [ids[1], "view"]]);
  });
});
