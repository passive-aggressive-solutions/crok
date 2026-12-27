import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  approvalDocumentVisible,
  approvalRule,
  approveItem,
  canReopen,
  cleanReason,
  countPending,
  DECISION_RESET,
  isApprovalAdmin,
  listQueue,
  normStatus,
  rejectItem,
  reopenItem,
  resubmitReceipt,
  returnReceipt,
  sameSubmission,
  STALE_DECISION,
  weekSegmentIds,
  type Approver,
} from "./approvals-core.ts";
import { approvalsOn, postExpenseItem, reverseSource, syncReceipts, trialBalance, type AcctViewer, type Query } from "./accounting-core.ts";
import { syncLabor, saveLaborRate } from "./accounting-books-core.ts";

const who = (userId: string, role: string, extra: Partial<Approver> = {}): Approver => ({
  userId, shopId: "doug", role, isOwner: false, isDeveloper: false, ...extra,
});
const owner = who("doug", "owner", { isOwner: true });
const sue = who("sue", "foreman", { isManager: true });
const ann = who("ann", "estimator");
const ada = who("ada", "admin");
const acct = who("aly", "accounting");

describe("approval rules", () => {
  it("a manager approves; owners and admins always can; a supervisor who is not a manager cannot", () => {
    const annWithSue = { userId: "ann", supervisorUserId: "sue" };
    assert.equal(approvalRule(sue, annWithSue).ok, true);
    const plain = who("sue", "foreman");
    assert.equal(approvalRule(plain, annWithSue).ok, false);
    assert.match(approvalRule(plain, annWithSue).reason, /manager/);
    assert.equal(approvalRule(owner, annWithSue).ok, true);
    assert.equal(approvalRule(ada, annWithSue).ok, true);
    const no = approvalRule(acct, annWithSue);
    assert.equal(no.ok, false);
    assert.match(no.reason, /supervisor/);
  });
  it("no supervisor: owners and admins only", () => {
    const loose = { userId: "ann", supervisorUserId: null };
    assert.equal(approvalRule(sue, loose).ok, false);
    assert.match(approvalRule(sue, loose).reason, /No supervisor/);
    assert.equal(approvalRule(ada, loose).ok, true);
    assert.equal(approvalRule(owner, loose).ok, true);
  });
  it("nobody approves their own work, the owner included", () => {
    assert.equal(approvalRule(sue, { userId: "sue", supervisorUserId: "sue" }).ok, false, "even as their own supervisor");
    assert.equal(approvalRule(ada, { userId: "ada", supervisorUserId: null }).ok, false, "admins too");
    assert.equal(approvalRule(who("dev", "developer", { isDeveloper: true }), { userId: "dev", supervisorUserId: null }).ok, false);
    assert.equal(approvalRule(owner, { userId: "doug", supervisorUserId: null }).ok, false, "owner exception is off");
    assert.match(approvalRule(owner, { userId: "doug", supervisorUserId: null }).reason, /own/);
    assert.equal(approvalRule(ada, { userId: "ann", supervisorUserId: "sue", payeeUserIds: ["ada"] }).ok, false);
    assert.match(approvalRule(ada, { userId: "ann", supervisorUserId: "sue", payeeUserIds: ["ada"] }).reason, /reimbursement/);
    assert.equal(approvalRule(sue, { userId: "ann", supervisorUserId: "sue", payeeUserIds: ["ada"] }).ok, true, "supervisor who is not the payee");
    assert.equal(approvalRule(owner, { userId: "doug", supervisorUserId: null }, { ownerMaySelfApprove: true }).ok, true, "a later shop setting can allow the owner");
  });
  it("who counts as admin, who may reopen, reasons", () => {
    assert.ok(isApprovalAdmin(ada));
    assert.ok(!isApprovalAdmin(who("x", "it_admin")));
    assert.ok(!isApprovalAdmin(acct));
    assert.ok(canReopen(acct) && canReopen(ada) && canReopen(owner));
    assert.ok(!canReopen(sue));
    assert.throws(() => cleanReason("  "), /reason/);
    assert.equal(cleanReason("  wrong   job  "), "wrong job");
    assert.equal(cleanReason("x".repeat(900)).length, 500);
    assert.equal(normStatus("submitted"), "pending");
    assert.equal(normStatus("approved"), "approved");
  });
  it("an approve is for one submission; a later send is a different one", () => {
    assert.equal(sameSubmission(undefined, 2), true);
    assert.equal(sameSubmission(2, 2), true);
    assert.equal(sameSubmission(1, 2), false);
    assert.match(DECISION_RESET, /approved_by = null/);
    assert.match(DECISION_RESET, /rejected_by = null/);
    assert.match(DECISION_RESET, /reject_reason = ''/);
  });
});

describe("approvals (PGLite)", () => {
  let q: Query;
  let job: number;
  const books: AcctViewer = { userId: "doug", shopId: "doug", canEdit: true };
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    await db.exec(`create table if not exists "user" (id text primary key, name text, email text)`);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    job = (await q<{ id: number }>(`insert into projects (user_id, year, seq, number, name, client, status) values ('doug', 2026, 1, '000001-2026', 'Mill roof', 'Acme', 'job') returning id`))[0].id;
    const sueId = (await q<{ id: number }>(`insert into employees (shop_id, user_id, name, role) values ('doug', 'sue', 'Sue', 'foreman') returning id`))[0].id;
    await q(`insert into employees (shop_id, user_id, name, role, supervisor_employee_id) values ('doug', 'ann', 'Ann', 'estimator', $1)`, [sueId]);
    await q(`insert into employees (shop_id, user_id, name, role) values ('doug', 'ada', 'Ada', 'admin'), ('doug', 'aly', 'Aly', 'accounting'), ('doug', 'doug', 'Doug', 'owner')`);
  });

  it("migration: new rows wait for approval; the approval columns are detected", async () => {
    assert.equal(await approvalsOn(q), true);
    const x = (await q<{ approval_status: string }>(`insert into expense_items (user_id, project_id, vendor, amount) values ('ann', $1, 'Lowes', 1) returning approval_status`, [job]))[0];
    assert.equal(x.approval_status, "pending");
    await q(`delete from expense_items`);
    const w = (await q<{ status: string }>(`insert into time_weeks (user_id, week_start, straight, ot) values ('zed', '2020-01-06', 1, 0) returning status`))[0];
    assert.equal(w.status, "submitted");
    await q(`delete from time_weeks`);
  });

  it("timesheet week: supervisor approves, labor posts; reopen reverses it", async () => {
    await q(`insert into time_segments (user_id, work_date, hours, pay, charge, project_id, code_id) values ('ann', '2026-04-01', 8, 'regular', 'job', $1, 1)`, [job]);
    await q(`insert into time_weeks (user_id, week_start, straight, ot) values ('ann', '2026-03-30', 8, 0)`);
    await saveLaborRate(q, books, { userId: "ann", wage: 25 });
    assert.equal((await syncLabor(q, books, { from: "2026-01-01", to: "2026-12-31" })).posted, 0, "not approved yet");

    const sueQueue = await listQueue(q, sue);
    assert.deepEqual(sueQueue.map((i) => [i.kind, i.name, i.title, i.supervisor]), [["week", "Ann", "Week of 2026-03-30", "Sue"]]);
    assert.deepEqual(await listQueue(q, acct), [], "accounting is not an approver");
    assert.deepEqual(await countPending(q, ada), { weeks: 1, receipts: 0 });

    const ref = { kind: "week" as const, userId: "ann", weekStart: "2026-03-30" };
    await assert.rejects(approveItem(q, ann, ref), /own/);
    await approveItem(q, sue, ref);
    await assert.rejects(approveItem(q, ada, ref), /already approved/);
    const row = (await q<{ status: string; approved_by: string; approved_at: string | null }>(`select status, approved_by, approved_at from time_weeks where user_id = 'ann'`))[0];
    assert.equal(row.status, "approved");
    assert.equal(row.approved_by, "sue");
    assert.ok(row.approved_at);
    assert.equal((await syncLabor(q, books, { from: "2026-01-01", to: "2026-12-31" })).posted, 1);
    let tb = await trialBalance(q, books);
    const labor = tb.find((a) => a.code === "5000")!.balanceCents;
    assert.ok(labor > 0);

    await assert.rejects(reopenItem(q, sue, ref, "wrong hours"), /owner, Admin or Accounting/);
    await assert.rejects(reopenItem(q, acct, ref, ""), /reason/);
    await reopenItem(q, acct, ref, "wrong hours");
    for (const id of await weekSegmentIds(q, "ann", "2026-03-30")) await reverseSource(q, books, "labor", `t:${id}`, "reopened");
    tb = await trialBalance(q, books);
    assert.equal(tb.find((a) => a.code === "5000")!.balanceCents, 0, "reversed");
    const audit = (await q<{ status: string; reopened_by: string; reopen_reason: string }>(`select status, reopened_by, reopen_reason from time_weeks where user_id = 'ann'`))[0];
    assert.deepEqual(audit, { status: "submitted", reopened_by: "aly", reopen_reason: "wrong hours" });
    assert.equal((await syncLabor(q, books, { from: "2026-01-01", to: "2026-12-31" })).posted, 0, "back in the queue, off the books");

    await assert.rejects(rejectItem(q, sue, ref, "no"), /reason/);
    await rejectItem(q, sue, ref, "Tuesday is missing");
    const rej = (await listQueue(q, ada, "rejected"))[0];
    assert.equal(rej.rejectReason, "Tuesday is missing");
    assert.equal(rej.decidedBy, "Sue");
    await approveItem(q, ada, ref).then(() => assert.fail("rejected weeks wait for resubmission"), (e: Error) => assert.match(e.message, /rejected/));
    // Re-approval after a resubmit posts again (the reversed original no longer blocks the source id).
    await q(`update time_weeks set status = 'submitted' where user_id = 'ann'`);
    await approveItem(q, owner, ref);
    assert.equal((await syncLabor(q, books, { from: "2026-01-01", to: "2026-12-31" })).posted, 1);
    tb = await trialBalance(q, books);
    assert.equal(tb.find((a) => a.code === "5000")!.balanceCents, labor);
  });

  it("receipts: approve one or many, reject with a reason, take back or resubmit", async () => {
    const add = async (user: string, vendor: string, amount: number) =>
      (await q<{ id: number }>(`insert into expense_items (user_id, project_id, vendor, amount, spent_on, cost_code) values ($1, $2, $3, $4, '2026-04-02', 'Material') returning id`, [user, job, vendor, amount]))[0].id;
    const x1 = await add("ann", "Lowes", 100);
    const x2 = await add("ann", "Home Depot", 40);
    const mine = await add("sue", "Grainger", 12);
    const doc = (await q<{ id: number }>(`insert into documents (user_id, shop_id, scope, filename, status) values ('ann', 'doug', 'job', 'r.jpg', 'posted') returning id`))[0].id;
    await q(`update expense_items set document_id = $1 where id = $2`, [doc, x2]);

    assert.equal((await syncReceipts(q, books)).posted, 0, "nothing approved yet");
    const queue = await listQueue(q, sue);
    assert.deepEqual(queue.filter((i) => i.kind === "x").map((i) => i.title).sort(), ["Home Depot", "Lowes"], "Sue does not see her own");
    assert.ok((await listQueue(q, ada)).some((i) => i.ref.kind === "x" && i.ref.id === mine), "Sue has no supervisor: admins approve hers");

    await approveItem(q, sue, { kind: "x", id: x1 });
    await postExpenseItem(q, books, x1);
    await assert.rejects(approveItem(q, sue, { kind: "x", id: mine }), /own/);
    await approveItem(q, ada, { kind: "x", id: mine });
    assert.equal((await syncReceipts(q, books)).posted, 1, "Sue's receipt; x1 was posted on approval");

    await rejectItem(q, sue, { kind: "x", id: x2 }, "Not our job");
    await assert.rejects(resubmitReceipt(q, "sue", "x", x2), /you sent/);
    await resubmitReceipt(q, "ann", "x", x2);
    await rejectItem(q, sue, { kind: "x", id: x2 }, "Still not our job");
    await assert.rejects(returnReceipt(q, "ann", "x", x1), /rejected/);
    assert.equal(await returnReceipt(q, "ann", "x", x2), doc);
    assert.equal((await q<{ status: string }>(`select status from documents where id = $1`, [doc]))[0].status, "extracted", "back in the inbox");

    await reopenItem(q, owner, { kind: "x", id: x1 }, "vendor is wrong");
    assert.ok(await reverseSource(q, books, "receipt", `x:${x1}`, "reopened"));
    assert.equal(await reverseSource(q, books, "receipt", `x:${x1}`, "again"), 0, "nothing left to reverse");
    const approved = await listQueue(q, acct, "approved");
    assert.ok(approved.every((i) => i.canReopen));
  });

  it("reimbursement self-approval checks the payee, and the owner cannot approve their own week", async () => {
    const adaId = (await q<{ id: number }>(`select id from employees where user_id = 'ada'`))[0].id;
    const id = (await q<{ id: number }>(
      `insert into account_items (user_id, employee_id, person_name, category, amount) values ('ann', $1, 'Ada', 'reimbursement', 18) returning id`,
      [adaId],
    ))[0].id;
    const adaQueue = await listQueue(q, ada);
    assert.equal(adaQueue.some((i) => i.kind === "a" && i.ref.kind === "a" && i.ref.id === id), false, "the payee is not offered it");
    await assert.rejects(approveItem(q, ada, { kind: "a", id }), /reimbursement/);
    await assert.rejects(approveItem(q, ann, { kind: "a", id }), /own/);
    await approveItem(q, sue, { kind: "a", id });

    await q(`insert into time_weeks (user_id, week_start, straight, ot, status) values ('doug', '2026-04-06', 8, 0, 'submitted')`);
    await assert.rejects(approveItem(q, owner, { kind: "week", userId: "doug", weekStart: "2026-04-06" }), /own/);
    await approveItem(q, ada, { kind: "week", userId: "doug", weekStart: "2026-04-06" });
  });

  it("resubmit wipes the last decision, and an old approve cannot land on the new send", async () => {
    await q(
      `insert into time_weeks (user_id, week_start, straight, ot, status, submit_seq, approved_by, rejected_by, reject_reason)
       values ('ann', '2026-05-04', 8, 0, 'rejected', 1, 'sue', 'sue', 'fix tuesday')
       on conflict (user_id, week_start) do update set status = 'rejected', submit_seq = 1, approved_by = 'sue', rejected_by = 'sue', reject_reason = 'fix tuesday'`,
    );
    await q(
      `update time_weeks set status = 'submitted', submitted_at = now(), submit_seq = coalesce(submit_seq, 1) + 1, ${DECISION_RESET}
       where user_id = 'ann' and week_start = '2026-05-04' and status = 'rejected'`,
    );
    const row = (await q<{ status: string; submit_seq: number; approved_by: string | null; rejected_by: string | null; reject_reason: string }>(
      `select status, submit_seq, approved_by, rejected_by, reject_reason from time_weeks where user_id = 'ann' and week_start = '2026-05-04'`,
    ))[0];
    assert.equal(row.status, "submitted");
    assert.equal(Number(row.submit_seq), 2);
    assert.equal(row.approved_by, null);
    assert.equal(row.rejected_by, null);
    assert.equal(row.reject_reason, "");
    const week = { kind: "week" as const, userId: "ann", weekStart: "2026-05-04" };
    await assert.rejects(approveItem(q, sue, { ...week, submitSeq: 1 }), new RegExp(STALE_DECISION.replace(/[.]/g, "\\.")));
    await assert.rejects(approveItem(q, ann, { ...week, submitSeq: 2 }), /own/);
    await approveItem(q, sue, { ...week, submitSeq: 2 });
    const decided = (await q<{ status: string; approved_by: string }>(
      `select status, approved_by from time_weeks where user_id = 'ann' and week_start = '2026-05-04'`,
    ))[0];
    assert.equal(decided.status, "approved");
    assert.equal(decided.approved_by, "sue");

    const id = (await q<{ id: number }>(
      `insert into expense_items (user_id, project_id, vendor, amount, approval_status, submit_seq, approved_by, rejected_by, reject_reason)
       values ('ann', $1, 'Lowes', 8, 'rejected', 1, 'sue', 'sue', 'wrong job') returning id`,
      [job],
    ))[0].id;
    await resubmitReceipt(q, "ann", "x", id);
    const again = (await q<{ approval_status: string; submit_seq: number; approved_by: string | null; rejected_by: string | null; reject_reason: string }>(
      `select approval_status, submit_seq, approved_by, rejected_by, reject_reason from expense_items where id = $1`,
      [id],
    ))[0];
    assert.equal(again.approval_status, "pending");
    assert.equal(Number(again.submit_seq), 2);
    assert.equal(again.approved_by, null);
    assert.equal(again.rejected_by, null);
    assert.equal(again.reject_reason, "");
    await assert.rejects(approveItem(q, sue, { kind: "x", id, submitSeq: 1 }), /sent again/);
    await assert.rejects(approveItem(q, ann, { kind: "x", id, submitSeq: 2 }), /own/);
    await approveItem(q, sue, { kind: "x", id, submitSeq: 2 });
  });

  it("a supervisor can open the receipt photo; the employee cannot open someone else's", async () => {
    const doc = (await q<{ id: number }>(
      `insert into documents (user_id, shop_id, scope, filename, status) values ('ann', 'doug', 'job', 'slip.jpg', 'posted') returning id`,
    ))[0].id;
    const id = (await q<{ id: number }>(
      `insert into expense_items (user_id, project_id, document_id, vendor, amount) values ('ann', $1, $2, 'Lowes', 3) returning id`,
      [job, doc],
    ))[0].id;
    assert.ok(id > 0);
    assert.equal((await approvalDocumentVisible(q, sue, doc)).ok, true);
    assert.equal((await approvalDocumentVisible(q, ann, doc)).ok, true, "the person who sent it");
    assert.equal((await approvalDocumentVisible(q, acct, doc)).ok, true, "posting roles can open it");
    const stranger = who("zed", "foreman");
    assert.equal((await approvalDocumentVisible(q, stranger, doc)).ok, false);
    assert.equal((await approvalDocumentVisible(q, sue, 0)).ok, false);
  });
});
