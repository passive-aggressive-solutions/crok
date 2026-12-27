import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import type { Approver } from "./approvals-core.ts";
import type { Query } from "./approvals-settings.ts";
import { decidePtoFor, myPtoFor, requestPtoFor } from "./pto-db.ts";

const who = (userId: string, role: string, extra: Partial<Approver> = {}): Approver => ({
  userId,
  shopId: "doug",
  role,
  isOwner: false,
  isDeveloper: false,
  ...extra,
});

describe("PTO requests", () => {
  let q: Query;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
      await db.exec(readFileSync(join(dir, name), "utf8"));
    }
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const sue = (await q<{ id: number }>(
      `insert into employees (shop_id, user_id, name, role, is_manager, pto_hours) values ('doug', 'sue', 'Sue', 'foreman', true, 0) returning id`,
    ))[0].id;
    await q(
      `insert into employees (shop_id, user_id, name, role, supervisor_employee_id, pto_hours) values ('doug', 'ann', 'Ann', 'estimator', $1, 40)`,
      [sue],
    );
    await q(`insert into employees (shop_id, user_id, name, role, pto_hours) values ('doug', 'ada', 'Ada', 'admin', 0), ('doug', 'doug', 'Doug', 'owner', 0)`);
  });

  it("sends a weekday request to a manager, and an owner can decide without the flag", async () => {
    const asked = await requestPtoFor(q, "ann", "doug", { start: "2026-11-02", end: "2026-11-03", note: "dentist" });
    assert.equal(asked.hours, 16);
    const mine = await myPtoFor(q, "ann", "doug");
    assert.equal(mine.availableHours, 24);
    assert.equal(mine.managerName, "Sue");
    const plain = who("sue", "foreman");
    await assert.rejects(decidePtoFor(q, plain, asked.id, "approved", ""), /manager/);
    await decidePtoFor(q, who("ada", "admin"), asked.id, "approved", "");
    const after = await myPtoFor(q, "ann", "doug");
    assert.equal(after.balanceHours, 24);
    assert.equal(after.requests[0]?.status, "approved");
  });

  it("lets the manager deny, and does not spend the balance", async () => {
    const asked = await requestPtoFor(q, "ann", "doug", { start: "2026-11-09", end: "2026-11-09", note: "" });
    await decidePtoFor(q, who("sue", "foreman", { isManager: true }), asked.id, "denied", "crew is short");
    const after = await myPtoFor(q, "ann", "doug");
    assert.equal(after.balanceHours, 24);
    assert.equal(after.requests.find((row) => row.id === asked.id)?.status, "denied");
  });
});
