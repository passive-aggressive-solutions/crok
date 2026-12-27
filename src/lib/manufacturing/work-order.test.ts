import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { Approver } from "../approvals-core.ts";
import type { Query } from "../approvals-settings.ts";
import {
  formatWorkOrderNumber,
  needsReleaseApproval,
  planningDisciplinesFromReview,
  releaseBlock,
  reviewWantsPlanning,
  workOrderActionAllowed,
  workOrderFolders,
} from "./work-order-core.ts";
import {
  actionNeeds,
  createWorkOrder,
  decideWorkOrderRelease,
  listWorkOrders,
  planWorkOrdersFromReview,
  releaseWorkOrder,
  savePoolPrefixes,
  saveReleaseSettings,
  setWorkOrderType,
} from "./work-orders.ts";

const migration = readFileSync(new URL("../../../migrations/0247_work_orders.sql", import.meta.url), "utf8");

const PARENTS = `
  create table projects (id serial primary key);
  create table field_jobs (id serial primary key, number text not null default '', name text not null default '', source_project_id int);
  create table estimate_builder_shells (id serial primary key);
  create table contract_reviews (
    id serial primary key,
    shop_id text not null,
    project_id int,
    project_name text not null default '',
    answers jsonb not null default '{}',
    status text not null default 'open'
  );
`;

async function openDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(PARENTS);
  await db.exec(migration);
  await db.exec(migration);
  const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  return q;
}

const owner: Approver = {
  userId: "ada",
  shopId: "shop",
  role: "owner",
  isOwner: true,
  isDeveloper: false,
};

describe("work order rules", () => {
  it("numbers each pool, waits on approval only when asked, and groups shells", () => {
    assert.equal(formatWorkOrderNumber("UL", 1), "UL-000001");
    assert.equal(formatWorkOrderNumber("WO", 12), "WO-000012");
    assert.equal(formatWorkOrderNumber("", 3), "WO-000003");
    assert.deepEqual(planningDisciplinesFromReview({ shop: { choice: "as_is", disciplines: ["electrical", "controls"] } }), ["electrical", "controls"]);
    assert.deepEqual(planningDisciplinesFromReview({ shop: { choice: "as_is", comment: "Mechanical and electrical work" } }), ["mechanical", "electrical"]);
    assert.deepEqual(planningDisciplinesFromReview({ shop: { choice: "as_is" } }, ["Controls panel"]), ["controls"]);
    assert.deepEqual(planningDisciplinesFromReview({ shop: { choice: "as_is" } }), ["other"]);
    assert.equal(workOrderActionAllowed("edit", "release"), true);
    assert.equal(workOrderActionAllowed("edit", "close"), false);
    assert.equal(workOrderActionAllowed("edit", "settings"), false);
    assert.equal(workOrderActionAllowed("admin", "close"), true);
    assert.equal(actionNeeds("edit", "release"), true);
    assert.equal(actionNeeds("edit", "close"), false);
    assert.equal(actionNeeds("admin", "settings"), true);
    assert.equal(needsReleaseApproval({ releaseApproval: false, releaseThreshold: 100 }, 500), false);
    assert.equal(needsReleaseApproval({ releaseApproval: true, releaseThreshold: null }, 1), true);
    assert.equal(needsReleaseApproval({ releaseApproval: true, releaseThreshold: 1000 }, 999), false);
    assert.equal(needsReleaseApproval({ releaseApproval: true, releaseThreshold: 1000 }, 1000), true);
    assert.equal(reviewWantsPlanning({ shop: { choice: "as_is" } }), true);
    assert.equal(reviewWantsPlanning({ shop_schedule: { choice: "with_changes" } }), true);
    assert.equal(reviewWantsPlanning({ shop: { choice: "not_feasible" }, shop_schedule: { choice: "na" } }), false);
    assert.equal(releaseBlock({ kind: "planning", status: "planning", fieldJobId: null, approvalStatus: "none", typeLocked: false }), "The job has to exist before this work order can be released.");
    assert.equal(releaseBlock({ kind: "stock", status: "draft", fieldJobId: null, approvalStatus: "none", typeLocked: false }), null);
    assert.equal(workOrderActionAllowed("view", "release"), false);
    assert.equal(workOrderActionAllowed("edit", "new"), true);
    assert.equal(workOrderActionAllowed("admin", "settings"), true);
    const grouped = workOrderFolders([
      {
        id: 1, title: "Panel", number: null, woType: "ul", kind: "job", status: "draft",
        fieldJobId: 4, jobLabel: "000001-2026 Panel", shellKey: "9", shellLabel: "Main",
      },
      {
        id: 2, title: "Spare", number: null, woType: "general", kind: "stock", status: "draft",
        fieldJobId: null, jobLabel: "", shellKey: "none", shellLabel: "No shell",
      },
    ]);
    assert.equal(grouped.folders.some((folder) => folder.name === "UL"), true);
    assert.equal(grouped.folders.some((folder) => folder.name === "Main" && folder.parentId === "ul:job:4"), true);
    assert.equal(grouped.folderId(grouped.folders.length ? {
      id: 2, title: "Spare", number: null, woType: "general", kind: "stock", status: "draft",
      fieldJobId: null, jobLabel: "", shellKey: "none", shellLabel: "No shell",
    } : {
      id: 2, title: "Spare", number: null, woType: "general", kind: "stock", status: "draft",
      fieldJobId: null, jobLabel: "", shellKey: "none", shellLabel: "No shell",
    }), "general:stock");
  });

  it("releases stock at once, holds a planning order, and keeps the type lock", async () => {
    const q = await openDb();
    await q(`insert into projects (id) values (1)`);
    await q(`insert into field_jobs (id, number, name, source_project_id) values (7, '000007-2026', 'Dock', 1)`);
    const stock = await createWorkOrder(q, {
      shopId: "shop", userId: "ada", title: "Spare breaker", woType: "general", discipline: "electrical",
      kind: "stock", fieldJobId: null, projectId: null, shellId: null, shellName: "", amount: 40,
    });
    const released = await releaseWorkOrder(q, "shop", "ada", stock.id);
    assert.equal(released.pending, false);
    assert.equal(released.number, "WO-000001");
    assert.equal(released.status, "released");
    assert.equal(released.typeLocked, true);
    await assert.rejects(setWorkOrderType(q, "shop", "ada", stock.id, "ul"), /locked/);

    await q(
      `insert into contract_reviews (id, shop_id, project_id, project_name, answers) values (3, 'shop', 1, 'Dock', $1)`,
      [JSON.stringify({ shop: { choice: "as_is" }, shop_schedule: { choice: "na" } })],
    );
    const planned = await planWorkOrdersFromReview(q, { shopId: "shop", projectId: 1, reviewId: 3, projectName: "Dock" });
    assert.equal(planned.length, 1);
    assert.deepEqual(await planWorkOrdersFromReview(q, { shopId: "shop", projectId: 1, reviewId: 3, projectName: "Dock" }), planned);
    const planning = (await listWorkOrders(q, "shop")).find((row) => row.kind === "planning");
    assert.ok(planning);
    assert.equal(planning.fieldJobId, 7);
    assert.equal(planning.status, "planning");
    await saveReleaseSettings(q, "shop", "ada", { releaseApproval: true, releaseThreshold: 100 });
    const jobOrder = await createWorkOrder(q, {
      shopId: "shop", userId: "bea", title: "Panel", woType: "ul", discipline: "controls",
      kind: "job", fieldJobId: 7, projectId: 1, shellId: null, shellName: "Main", amount: 250,
    });
    const waiting = await releaseWorkOrder(q, "shop", "bea", jobOrder.id);
    assert.equal(waiting.pending, true);
    assert.equal(waiting.number, null);
    await assert.rejects(
      decideWorkOrderRelease(q, { ...owner, userId: "bea", isOwner: false, role: "estimator" }, jobOrder.id, "approved"),
      /cannot approve/,
    );
    const decided = await decideWorkOrderRelease(q, owner, jobOrder.id, "approved");
    assert.equal(decided.label, "Panel");
    const after = (await listWorkOrders(q, "shop")).find((row) => row.id === jobOrder.id);
    assert.equal(after?.status, "released");
    assert.equal(after?.number, "UL-000001");
    assert.equal(after?.typeLocked, true);
    const small = await createWorkOrder(q, {
      shopId: "shop", userId: "bea", title: "Label", woType: "ul", discipline: "other",
      kind: "job", fieldJobId: 7, projectId: 1, shellId: null, shellName: "Main", amount: 20,
    });
    const under = await releaseWorkOrder(q, "shop", "bea", small.id);
    assert.equal(under.pending, false);
    assert.equal(under.number, "UL-000002");
    const renamed = await savePoolPrefixes(q, "shop", { ul: "ULX", general: "SHOP" });
    assert.deepEqual(renamed, { ul: "ULX", general: "SHOP" });
    const custom = await createWorkOrder(q, {
      shopId: "shop", userId: "ada", title: "Spare tag", woType: "general", discipline: "other",
      kind: "stock", fieldJobId: null, projectId: null, amount: 5,
    });
    const tagged = await releaseWorkOrder(q, "shop", "ada", custom.id);
    assert.equal(tagged.number, "SHOP-000002");
  });

  it("creates one planning order per used discipline and stays idempotent", async () => {
    const q = await openDb();
    await q(`insert into projects (id) values (2)`);
    await q(
      `insert into contract_reviews (id, shop_id, project_id, project_name, answers) values (8, 'shop', 2, 'Line', $1)`,
      [JSON.stringify({ shop: { choice: "with_changes", disciplines: ["electrical", "controls"] } })],
    );
    const first = await planWorkOrdersFromReview(q, { shopId: "shop", projectId: 2, reviewId: 8, projectName: "Line" });
    assert.equal(first.length, 2);
    const again = await planWorkOrdersFromReview(q, { shopId: "shop", projectId: 2, reviewId: 8, projectName: "Line" });
    assert.deepEqual(again, first);
    const rows = await listWorkOrders(q, "shop");
    assert.deepEqual(rows.filter((row) => row.kind === "planning").map((row) => row.discipline).sort(), ["controls", "electrical"]);
  });
});
