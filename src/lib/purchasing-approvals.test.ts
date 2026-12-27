import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CROSS_SHOP_SETTINGS, SETTINGS_FORBIDDEN, type Query, type SettingsActor } from "./approvals-settings.ts";
import {
  DEFAULT_PURCHASE_LEVELS,
  DEFAULT_RECEIPT_LEVELS,
  saveApprovalLevels,
} from "./approval-levels.ts";
import {
  addOffEstimate,
  approveRequest,
  createRequest,
  markOrdered,
  markReceived,
  RECORDED_APPROVAL,
  rejectRequest,
  setJobPm,
  type Actor,
} from "./job-materials-core.ts";
import { myPending, pendingCounts } from "./my-approvals-core.ts";
import { listQueue } from "./approvals-core.ts";
import { listRequests } from "./job-materials-core.ts";
import {
  QUOTE_FIRST,
  addQuote,
  claimOrder,
  closeOrder,
  listFulfillment,
  pickQuote,
  placeOrder,
  readDocument,
  receiveLines,
  storeDocument,
} from "./purchasing-core.ts";
import { canOpenScreen, emptyGrants, screenByNo } from "./screens.ts";

const who = (userId: string, role: string, extra: Partial<Actor> = {}): Actor => ({
  userId, shopId: "doug", role, isOwner: false, isDeveloper: false, ...extra,
});
const owner = who("doug", "owner", { isOwner: true });
const pam = who("pam", "project manager", { isManager: true });
const ann = who("ann", "estimator");
const ada = who("ada", "admin");
const bob = who("bob", "Purchasing");
const sue = who("sue", "foreman", { isManager: true });
const outsider: Actor = { ...who("zed", "admin"), shopId: "zed" };

function settings(a: Actor): SettingsActor {
  return { userId: a.userId, shopId: a.shopId, role: a.role, isOwner: a.isOwner, isDeveloper: a.isDeveloper, platformDeveloper: false };
}

describe("screens and source", () => {
  it("approval settings are owner and admin; purchasing follows the material module", () => {
    const settingsScreen = screenByNo(16)!;
    const purchasing = screenByNo(176)!;
    const gate = (role: string, extra: { isOwner?: boolean; isDeveloper?: boolean; access?: Record<string, string> } = {}) =>
      canOpenScreen({ isOwner: false, isDeveloper: false, role, access: {}, grants: emptyGrants(), ...extra }, settingsScreen);
    assert.equal(gate("owner", { isOwner: true }), true);
    assert.equal(gate("admin"), true);
    assert.equal(gate("estimator", { access: { me: "admin" } }), false);
    assert.equal(gate("project_manager"), false);
    assert.equal(gate("Purchasing"), false);
    assert.equal(canOpenScreen({ isOwner: false, isDeveloper: true, role: "estimator", access: {}, grants: emptyGrants() }, settingsScreen), true);
    assert.equal(canOpenScreen({ isOwner: false, isDeveloper: false, role: "estimator", access: { material: "view" }, grants: emptyGrants() }, purchasing), true);
    assert.equal(canOpenScreen({ isOwner: false, isDeveloper: false, role: "viewer", access: { material: "none" }, grants: emptyGrants() }, purchasing), false);
    assert.equal(screenByNo(16)?.path, "/approvals/settings");
    assert.equal(screenByNo(176)?.path, "/purchasing");
  });

  it("no runtime DDL, and the purchasing screen has no approve or reject action", () => {
    const dir = import.meta.dirname;
    for (const name of ["purchasing.ts", "purchasing-core.ts", "approval-levels.ts", "job-materials-core.ts", "approval-desk.ts", "my-approvals.ts"]) {
      assert.doesNotMatch(readFileSync(join(dir, name), "utf8"), /alter\s+table|create\s+table/i, name);
    }
    const desk = readFileSync(join(dir, "..", "components", "purchasing-desk.tsx"), "utf8");
    assert.doesNotMatch(desk, /\bApprove\b|\bReject\b/);
    const queue = readFileSync(join(dir, "..", "components", "purchase-queue.tsx"), "utf8");
    assert.match(queue, /needs approval/);
    const jobs = readFileSync(join(dir, "..", "components", "job-materials.tsx"), "utf8");
    assert.match(jobs, /needs approval/);
    assert.match(desk, /Received now/);
    assert.match(desk, /Quotes/);
    assert.match(desk, /Documents/);
    const stamp = readFileSync(join(dir, "..", "components", "device-stamp.tsx"), "utf8");
    assert.match(stamp, /formatDeviceDateTime/);
    assert.doesNotMatch(stamp, /timeZoneName|deploys-core/);
    const sql = readFileSync(join(dir, "..", "..", "migrations", "0142_purchasing_approvals.sql"), "utf8");
    assert.match(sql, /set local lock_timeout/);
  });
});

describe("purchasing fulfillment and approval routing", { concurrency: false }, () => {
  let q: Query;
  let exec: (sql: string) => Promise<unknown>;
  let job: number;
  let projectId: number;
  let elec: number;
  let waiting: number;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    exec = (sql) => db.exec(sql);
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    await db.exec(`create table if not exists "user" (id text primary key, name text, email text)`);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    projectId = (await q<{ id: number }>(
      `insert into projects (user_id, year, seq, number, name, client, status) values ('doug', 2026, 1, '000001-2026', 'Mill', 'Acme', 'job') returning id`,
    ))[0].id;
    job = (await q<{ id: number }>(
      `insert into field_jobs (user_id, shop_id, number, name) values ('doug', 'doug', '2026-000001', 'Mill') returning id`,
    ))[0].id;
    elec = (await q<{ id: number }>(
      `insert into job_cost_codes (field_job_id, code, description) values ($1, 'ELEC', 'Electrical') returning id`,
      [job],
    ))[0].id;
    const sueId = (await q<{ id: number }>(`insert into employees (shop_id, user_id, name, role) values ('doug', 'sue', 'Sue', 'foreman') returning id`))[0].id;
    const pamId = (await q<{ id: number }>(
      `insert into employees (shop_id, user_id, name, role) values
        ('doug', 'doug', 'Doug', 'owner'),
        ('doug', 'pam', 'Pam', 'project manager'),
        ('doug', 'ann', 'Ann', 'estimator'),
        ('doug', 'ada', 'Ada', 'admin'),
        ('doug', 'bob', 'Bob', 'Purchasing')
       returning id`,
    )).find(() => true);
    await q(`update employees set supervisor_employee_id = $1 where user_id = 'ann'`, [sueId]);
    await q(`insert into employees (shop_id, user_id, name, role) values ('zed', 'zed', 'Zed', 'admin')`);
    await setJobPm(q, owner, job, (await q<{ id: number }>(`select id from employees where user_id = 'pam'`))[0].id);
    void pamId;
    const lines = (await addOffEstimate(q, ann, job, { description: "Breakers", qty: 10, unitCost: 5, costCodeId: elec })).ids;
    waiting = await createRequest(q, ann, job, lines, "panel");
    await q(
      `insert into time_weeks (user_id, week_start, straight, ot, status) values ('ann', '2026-06-01', 8, 0, 'submitted')`,
    );
    await q(
      `insert into expense_items (user_id, project_id, vendor, amount, approval_status) values ('ann', $1, 'Lowes', 40, 'pending')`,
      [projectId],
    );
    const bid = (await q<{ id: number }>(
      `insert into projects (user_id, year, seq, number, name, client, status, created_by) values ('doug', 2026, 2, '000002-2026', 'Bid', 'Acme', 'estimate', 'ann') returning id`,
    ))[0].id;
    const revisionId = (await q<{ id: number }>(
      `insert into estimate_revisions (user_id, project_id, rev, status, baseline, published_by) values ('ann', $1, 1, 'published', 80000, 'ann') returning id`,
      [bid],
    ))[0].id;
    await q(
      `insert into contract_reviews (shop_id, project_id, revision_id, amount, proposal_number, project_name, customer_name)
       values ('doug', $1, $2, 80000, '000002-2026', 'Bid', 'Acme')`,
      [bid, revisionId],
    );
  });

  it("Me shows only the approvals that person may make, in their shop", async () => {
    const see = async (a: Actor) => pendingCounts(await myPending(q, a));
    const sueC = await see(sue);
    assert.equal(sueC.timesheet, 1);
    assert.equal(sueC.expense, 1);
    assert.equal(sueC.purchase, 0);
    assert.equal(sueC.estimate, 1);
    const pamC = await see(pam);
    assert.equal(pamC.purchase, 1);
    assert.equal(pamC.estimate, 1);
    assert.equal(pamC.timesheet, 0);
    const adaC = await see(ada);
    assert.equal(adaC.timesheet, 1);
    assert.equal(adaC.expense, 1);
    assert.equal(adaC.purchase, 1);
    assert.equal(adaC.estimate, 1);
    const own = await see(ann);
    assert.deepEqual(own, { timesheet: 0, estimate: 0, expense: 0, purchase: 0, pto: 0, work_order: 0, ncr: 0, stock_adjust: 0 });
    const buyer = await see(bob);
    assert.deepEqual(buyer, { timesheet: 0, estimate: 1, expense: 0, purchase: 0, pto: 0, work_order: 0, ncr: 0, stock_adjust: 0 });
    const other = await see(outsider);
    assert.deepEqual(other, { timesheet: 0, estimate: 0, expense: 0, purchase: 0, pto: 0, work_order: 0, ncr: 0, stock_adjust: 0 });
    const mine = await myPending(q, pam);
    assert.equal(mine.purchases[0]?.href, "/approvals?tab=purchase");
    assert.equal(mine.estimates[0]?.href, "/jobs/000002-2026?tab=review");
    assert.match(mine.purchases[0]?.title ?? "", /Mill|2026-000001|Request/);
  });

  it("an approved order is priced, placed, received in part, documented, and closed", async () => {
    const lines = (await addOffEstimate(q, ann, job, { description: "Wire", qty: 10, unit: "ft", unitCost: 2, costCodeId: elec })).ids;
    const id = await createRequest(q, ann, job, lines, "wire");
    await assert.rejects(approveRequest(q, bob, id), /Project Manager|Purchasing|own/);
    await assert.rejects(placeOrder(q, pam, id, { orderRef: "PO-1", expectedOn: "2026-11-01" }), /Purchasing/);
    await approveRequest(q, pam, id);
    const openBefore = (await listFulfillment(q, bob, "open")).map((o) => o.id);
    assert.ok(openBefore.includes(id));
    assert.equal((await listFulfillment(q, ann, "open")).length, 0);
    assert.equal((await listFulfillment(q, outsider, "open")).some((o) => o.id === id), false);
    await assert.rejects(addQuote(q, outsider, id, { vendor: "Other", amount: 1 }), /not on this shop/);
    await assert.rejects(placeOrder(q, bob, id, { orderRef: "PO-9", expectedOn: "2026-11-01" }), new RegExp(QUOTE_FIRST.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    const quote = await addQuote(q, bob, id, { vendor: "Graybar", amount: 18, expectedOn: "2026-11-02", note: "stock" });
    await addQuote(q, bob, id, { vendor: "Rexel", amount: 21, expectedOn: "2026-11-05" });
    await pickQuote(q, bob, id, quote);
    await placeOrder(q, bob, id, { orderRef: "PO-44", expectedOn: "2026-11-02", cost: 18 });
    const placed = (await listFulfillment(q, bob, "open")).find((o) => o.id === id)!;
    assert.equal(placed.status, "ordered");
    assert.equal(placed.vendor, "Graybar");
    assert.equal(placed.orderRef, "PO-44");
    assert.equal(placed.poCost, 18);
    assert.equal(placed.expectedOn, "2026-11-02");
    assert.equal(placed.ownerName, "Bob");
    assert.equal(placed.jobNumber, "2026-000001");
    assert.ok(placed.lines.some((l) => l.costCode === "ELEC"));
    const materialId = placed.lines[0].id;
    assert.equal(await receiveLines(q, bob, id, [{ materialId, qty: 4 }], "first box"), "partial");
    assert.equal((await q<{ status: string }>(`select status from job_materials where id = $1`, [materialId]))[0].status, "ordered");
    assert.equal(Number((await q<{ n: number }>(`select count(*)::int as n from purchase_receipt_lines where request_id = $1`, [id]))[0].n), 1);
    assert.equal(Number((await q<{ n: number }>(`select count(*)::int as n from recv_receipts`))[0].n), 0);
    assert.equal(Number((await q<{ n: number }>(`select count(*)::int as n from stock_ledger`))[0].n), 0);
    assert.equal(await receiveLines(q, bob, id, [{ materialId, qty: 6 }], "rest"), "received");
    assert.equal((await q<{ status: string }>(`select status from job_materials where id = $1`, [materialId]))[0].status, "received");
    const doc = await storeDocument(q, bob, id, { filename: "packing-slip.pdf", note: "dock", content: Buffer.from("slip-bytes") });
    const got = await readDocument(q, bob, doc);
    assert.equal(got.filename, "packing-slip.pdf");
    assert.equal(Buffer.from(got.content ?? []).toString(), "slip-bytes");
    await assert.rejects(readDocument(q, outsider, doc), /not on this shop/);
    await assert.rejects(storeDocument(q, bob, id, { filename: "big.pdf", content: Buffer.alloc(1_500_001) }), /1\.5 MB/);
    await closeOrder(q, bob, id);
    assert.equal((await q<{ status: string }>(`select status from job_materials where id = $1`, [materialId]))[0].status, "received");
    assert.equal((await listFulfillment(q, bob, "open")).some((o) => o.id === id), false);
    const closed = (await listFulfillment(q, bob, "closed")).find((o) => o.id === id)!;
    assert.equal(closed.status, "closed");
    assert.equal(closed.ownerUserId, "bob");
    assert.equal(closed.documents.length, 1);
    const rejectedLines = (await addOffEstimate(q, ann, job, { description: "Tape", qty: 1, unitCost: 3, costCodeId: elec })).ids;
    const rejected = await createRequest(q, ann, job, rejectedLines);
    await rejectRequest(q, pam, rejected, "not this job");
    const openIds = (await listFulfillment(q, bob, "open")).map((o) => o.id);
    assert.equal(openIds.includes(waiting), false, "a request still waiting on approval is not an order");
    assert.equal(openIds.includes(rejected), false);
    assert.equal((await q<{ status: string }>(`select status from purchase_requests where id = $1`, [waiting]))[0].status, "requested");
  });

  it("custom levels route receipts and purchases, and only an owner or admin of this shop can save them", async () => {
    const big = (await q<{ id: number }>(
      `insert into expense_items (user_id, project_id, vendor, amount, approval_status) values ('ann', $1, 'Supply', 600, 'pending') returning id`,
      [projectId],
    ))[0].id;
    const small = (await q<{ id: number }>(
      `select id from expense_items where vendor = 'Lowes' and user_id = 'ann'`,
    ))[0].id;
    try {
      await saveApprovalLevels(q, settings(owner), "receipt", [
        { from: 0, roles: ["admin", "owner"], supervisor: true, pm: false },
        { from: 500, roles: ["owner"], supervisor: false, pm: false },
      ]);
      const sueIds = (await listQueue(q, sue, "pending")).filter((i) => i.kind === "x").map((i) => i.ref.kind === "x" ? i.ref.id : 0);
      assert.ok(sueIds.includes(small));
      assert.equal(sueIds.includes(big), false);
      const ownerIds = (await listQueue(q, owner, "pending")).filter((i) => i.kind === "x").map((i) => (i.ref.kind === "x" ? i.ref.id : 0));
      assert.ok(ownerIds.includes(big));
      await saveApprovalLevels(q, settings(ada), "purchase", [{ from: 0, roles: [], supervisor: false, pm: true }]);
      assert.equal((await listRequests(q, pam, "approve")).some((r) => r.id === waiting), true);
      assert.equal((await listRequests(q, ada, "approve")).some((r) => r.id === waiting), false);
      await assert.rejects(
        saveApprovalLevels(q, settings(owner), "purchase", [{ from: 0, roles: ["purchasing"], supervisor: false, pm: true }]),
        /Purchasing does not approve/,
      );
      await assert.rejects(saveApprovalLevels(q, settings(ann), "receipt", DEFAULT_RECEIPT_LEVELS), new RegExp(SETTINGS_FORBIDDEN));
      await assert.rejects(
        saveApprovalLevels(q, settings(outsider), "receipt", DEFAULT_RECEIPT_LEVELS, undefined, "doug"),
        new RegExp(CROSS_SHOP_SETTINGS),
      );
    } finally {
      await saveApprovalLevels(q, settings(owner), "receipt", DEFAULT_RECEIPT_LEVELS);
      await saveApprovalLevels(q, settings(owner), "purchase", DEFAULT_PURCHASE_LEVELS);
    }
    assert.ok(await listRequests(q, ada, "approve").then((rows) => rows.some((r) => r.id === waiting)));
  });

  it("an order without a recorded approval stays off Purchasing until an admin records one", async () => {
    const skipped = (await q<{ id: number }>(
      `insert into purchase_requests (field_job_id, status, note, requested_by, vendor, order_ref, ordered_by, shop_id)
       values ($1, 'ordered', 'never approved', 'ann', 'Harbor', 'PO-SKIP', 'bob', 'doug') returning id`,
      [job],
    ))[0].id;
    const bareApproved = (await q<{ id: number }>(
      `insert into purchase_requests (field_job_id, status, requested_by, shop_id)
       values ($1, 'approved', 'ann', 'doug') returning id`,
      [job],
    ))[0].id;
    const bareClosed = (await q<{ id: number }>(
      `insert into purchase_requests (field_job_id, status, requested_by, shop_id)
       values ($1, 'closed', 'ann', 'doug') returning id`,
      [job],
    ))[0].id;
    const own = (await q<{ id: number }>(
      `insert into purchase_requests (field_job_id, status, requested_by, order_ref, shop_id)
       values ($1, 'ordered', 'ada', 'PO-OWN', 'doug') returning id`,
      [job],
    ))[0].id;

    const hidden = async (id: number) => {
      assert.equal((await listFulfillment(q, bob, "open")).some((o) => o.id === id), false);
      assert.equal((await listFulfillment(q, ada, "open")).some((o) => o.id === id), false);
      assert.equal((await listFulfillment(q, bob, "closed")).some((o) => o.id === id), false);
      assert.equal((await listRequests(q, bob, "purchasing")).some((r) => r.id === id), false);
    };
    await hidden(skipped);
    await hidden(bareApproved);
    await hidden(bareClosed);

    await assert.rejects(claimOrder(q, bob, skipped), new RegExp(RECORDED_APPROVAL));
    await assert.rejects(addQuote(q, bob, skipped, { vendor: "Graybar", amount: 10 }), new RegExp(RECORDED_APPROVAL));
    await assert.rejects(pickQuote(q, bob, skipped, 1), new RegExp(RECORDED_APPROVAL));
    await assert.rejects(placeOrder(q, bob, skipped, { orderRef: "PO-X", expectedOn: "2026-12-01" }), new RegExp(RECORDED_APPROVAL));
    await assert.rejects(receiveLines(q, bob, skipped, [{ materialId: 1, qty: 1 }]), new RegExp(RECORDED_APPROVAL));
    await assert.rejects(storeDocument(q, bob, skipped, { filename: "slip.pdf" }), new RegExp(RECORDED_APPROVAL));
    await assert.rejects(closeOrder(q, bob, skipped), new RegExp(RECORDED_APPROVAL));
    await assert.rejects(markReceived(q, bob, skipped), new RegExp(RECORDED_APPROVAL));
    await assert.rejects(markOrdered(q, bob, bareApproved, { vendor: "Graybar", orderRef: "PO-BARE" }), new RegExp(RECORDED_APPROVAL));
    await assert.rejects(approveRequest(q, bob, skipped), /owner or admin/);
    await assert.rejects(approveRequest(q, pam, skipped), /owner or admin/);

    const admin = (await listRequests(q, ada, "approve")).find((r) => r.id === skipped);
    assert.equal(admin?.needsApproval, true);
    assert.equal(admin?.canApprove, true);
    assert.equal(admin?.why, "needs approval");
    assert.equal(admin?.status, "ordered");
    assert.equal((await listRequests(q, ada, "approve")).some((r) => r.id === bareClosed), true);
    assert.equal((await listRequests(q, bob, "approve")).some((r) => r.id === skipped), false);
    assert.equal((await listRequests(q, pam, "approve")).some((r) => r.id === skipped), false);
    assert.equal((await listRequests(q, ada, "approve")).some((r) => r.id === own), false, "an admin does not approve their own skipped request");
    const ownerRow = (await listRequests(q, owner, "approve")).find((r) => r.id === own);
    assert.equal(ownerRow?.needsApproval, true);
    assert.equal(ownerRow?.canApprove, true);
    await assert.rejects(approveRequest(q, ada, own), /own/);
    const hist = (await listRequests(q, ann, "history", job)).find((r) => r.id === skipped);
    assert.equal(hist?.needsApproval, true);
    assert.equal(hist?.canApprove, false);

    const pending = await myPending(q, ada);
    assert.equal(pending.purchases.find((p) => p.key === `purchase:${skipped}`)?.detail, "needs approval");
    assert.equal((await myPending(q, bob)).purchases.some((p) => p.key === `purchase:${skipped}`), false);
    assert.equal((await myPending(q, pam)).purchases.some((p) => p.key === `purchase:${skipped}`), false);

    await approveRequest(q, ada, skipped);
    const stamped = (await q<{ status: string; approved_by: string }>(
      `select status, approved_by from purchase_requests where id = $1`,
      [skipped],
    ))[0];
    assert.equal(stamped.status, "ordered");
    assert.equal(stamped.approved_by, "ada");
    assert.equal((await listRequests(q, ada, "approve")).some((r) => r.id === skipped), false);
    await claimOrder(q, bob, skipped);
    const open = (await listFulfillment(q, bob, "open")).find((o) => o.id === skipped);
    assert.equal(open?.status, "ordered");
    assert.equal(open?.ownerUserId, "bob");
    assert.equal(open?.orderRef, "PO-SKIP");
  });

  it("migration 0142 keeps approved and ordered rows and closes a historical receipt", async () => {
    const oldReceived = (await q<{ id: number }>(
      `insert into purchase_requests (field_job_id, status, requested_by, vendor, order_ref, received_by, received_at, shop_id)
       values ($1, 'received', 'ann', 'Old Supply', 'PO-OLD', 'bob', now(), 'doug') returning id`,
      [job],
    ))[0].id;
    const stayApproved = (await q<{ id: number }>(
      `insert into purchase_requests (field_job_id, status, requested_by, shop_id) values ($1, 'approved', 'ann', 'doug') returning id`,
      [job],
    ))[0].id;
    const stayOrdered = (await q<{ id: number }>(
      `insert into purchase_requests (field_job_id, status, requested_by, vendor, order_ref, ordered_by, shop_id)
       values ($1, 'ordered', 'ann', 'Kept Vendor', 'PO-KEEP', 'bob', 'doug') returning id`,
      [job],
    ))[0].id;
    const sql = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0142_purchasing_approvals.sql"), "utf8");
    await exec(sql);
    await exec(sql);
    const rows = await q<{ id: number; status: string; closed_by: string | null; vendor: string; order_ref: string }>(
      `select id, status, closed_by, vendor, order_ref from purchase_requests where id = any($1::int[])`,
      [[oldReceived, stayApproved, stayOrdered]],
    );
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    assert.equal(byId.get(oldReceived)?.status, "closed");
    assert.equal(byId.get(oldReceived)?.closed_by, "bob");
    assert.equal(byId.get(stayApproved)?.status, "approved");
    assert.equal(byId.get(stayOrdered)?.status, "ordered");
    assert.equal(byId.get(stayOrdered)?.vendor, "Kept Vendor");
    assert.equal(byId.get(stayOrdered)?.order_ref, "PO-KEEP");
    assert.equal((await q<{ status: string }>(`select status from purchase_requests where id = $1`, [waiting]))[0].status, "requested");
    assert.equal((await listFulfillment(q, bob, "open")).some((o) => o.id === stayOrdered || o.id === stayApproved), false);
    assert.equal((await listFulfillment(q, bob, "closed")).some((o) => o.id === oldReceived), false);
    const needs = await listRequests(q, ada, "approve");
    for (const id of [stayOrdered, stayApproved, oldReceived]) {
      assert.equal(needs.find((r) => r.id === id)?.needsApproval, true, `request ${id} needs approval`);
    }
    assert.equal((await listRequests(q, bob, "purchasing")).some((r) => r.id === stayOrdered), false);
  });
});
