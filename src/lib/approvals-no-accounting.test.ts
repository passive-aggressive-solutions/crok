/**
 * Approvals and Time are core: they work with Accounting off (Account module hidden) and even
 * with no accounting tables at all. Accounting only adds ledger posting on top (approval-effects.ts).
 */
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { approveItem, countPending, listQueue, rejectItem, reopenItem, type Approver } from "./approvals-core.ts";
import {
  approvalSettings, approvalsOn, receiptApprovalStatus, receiptApprovalsOn, resolveApprovalSettings, saveApprovalSettings, saveEstimateBandSettings,
  timesheetApprovalsOn, timesheetWeekStatus, type Query, type SettingsActor,
} from "./approvals-settings.ts";
import { accountingEnabled } from "./approval-effects-core.ts";

const who = (userId: string, role: string, extra: Partial<Approver> = {}): Approver => ({ userId, shopId: "doug", role, isOwner: false, isDeveloper: false, ...extra });
const sue = who("sue", "foreman", { isManager: true });
const ada = who("ada", "admin");
const actor = (userId: string, shopId: string, role: string, extra: Partial<SettingsActor> = {}): SettingsActor => ({
  userId, shopId, role, isOwner: role === "owner", isDeveloper: false, platformDeveloper: false, ...extra,
});
const lib = import.meta.dirname;

function bandsOf(raw: unknown): { from: number }[] {
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  return Array.isArray(parsed) ? parsed : [];
}

describe("core approvals: no Accounting imports", () => {
  for (const f of ["approvals-core.ts", "approvals-settings.ts", "approvals.ts", "time.ts", "time-flow.ts"]) {
    it(`${f} does not import Accounting`, () => {
      const src = readFileSync(join(lib, f), "utf8");
      assert.doesNotMatch(src, /from ["'](@\/lib\/|\.\/)accounting[\w-]*(\.ts)?["']|import\(["']@\/lib\/accounting/);
    });
  }
  it("only approval-effects.ts bridges to Accounting, and checks the module first", () => {
    const src = readFileSync(join(lib, "approval-effects.ts"), "utf8");
    assert.match(src, /if \(!\(await accountingOn\(\)\)\) return;/);
    assert.match(src, /!\(await accountingOn\(\)\)\) return 0;/);
  });
});

describe("Account module switch", () => {
  it("on by default (production: beta), off when hidden", () => {
    assert.equal(accountingEnabled({}), true);
    assert.equal(accountingEnabled({ account: "live" }), true);
    assert.equal(accountingEnabled({ account: "hidden" }), false);
  });
});

describe("settings resolution", () => {
  it("falls back to the old switch, then company default, then shop row", () => {
    assert.deepEqual(resolveApprovalSettings([], "doug", true), { enabled: true, timesheets: true, receipts: true, source: "legacy" });
    assert.equal(resolveApprovalSettings([], "doug", false).enabled, false);
    const star = { shop_id: "*", enabled: true, timesheets: true, receipts: false };
    assert.equal(resolveApprovalSettings([star], "doug", true).source, "default");
    assert.equal(resolveApprovalSettings([star, { shop_id: "doug", enabled: false, timesheets: true, receipts: true }], "doug", true).enabled, false);
    assert.equal(resolveApprovalSettings([star], "doug", false).enabled, false, "columns are required");
  });
});

describe("Approvals and Time with no accounting tables (PGLite)", () => {
  let q: Query;
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(lib, "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    // Accounting off and gone: drop every accounting table.
    const acct = (await db.query<{ t: string }>(`select tablename as t from pg_tables where schemaname = current_schema() and tablename like 'acct\\_%'`)).rows;
    for (const r of acct) await db.exec(`drop table if exists "${r.t}" cascade`);
    await db.exec(`create table if not exists "user" (id text primary key, name text, email text)`);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const sueId = (await q<{ id: number }>(`insert into employees (shop_id, user_id, name, role) values ('doug', 'sue', 'Sue', 'foreman') returning id`))[0]!.id;
    await q(`insert into employees (shop_id, user_id, name, role, supervisor_employee_id) values ('doug', 'ann', 'Ann', 'estimator', $1)`, [sueId]);
    await q(`insert into employees (shop_id, user_id, name, role) values ('doug', 'ada', 'Ada', 'admin')`);
  });

  it("migration 0066 carried the old switch over (on)", async () => {
    const s = await approvalSettings(q, "doug");
    assert.equal(s.enabled, true);
    assert.equal(s.source, "default");
    assert.equal(await approvalsOn(q), true);
  });

  it("a submitted week is approved, rejected and reopened without Accounting", async () => {
    await q(`insert into time_segments (user_id, work_date, hours, pay, charge, code_id) values ('ann', '2026-04-01', 8, 'regular', 'shop', 1)`);
    await q(`insert into time_weeks (user_id, week_start, straight, ot) values ('ann', '2026-03-30', 8, 0)`);
    assert.deepEqual(await countPending(q, ada), { weeks: 1, receipts: 0 });
    assert.equal((await listQueue(q, sue))[0]?.kind, "week");
    const ref = { kind: "week" as const, userId: "ann", weekStart: "2026-03-30" };
    await approveItem(q, sue, ref);
    assert.equal((await q<{ status: string }>(`select status from time_weeks where user_id = 'ann'`))[0]!.status, "approved");
    await reopenItem(q, ada, ref, "wrong hours");
    await rejectItem(q, sue, ref, "Tuesday is missing");
    assert.equal((await q<{ status: string }>(`select status from time_weeks where user_id = 'ann'`))[0]!.status, "rejected");
  });

  it("a receipt is approved without Accounting", async () => {
    const job = (await q<{ id: number }>(`insert into projects (user_id, year, seq, number, name, client, status) values ('doug', 2026, 1, '000001-2026', 'Mill roof', 'Acme', 'job') returning id`))[0]!.id;
    const id = (await q<{ id: number }>(`insert into expense_items (user_id, project_id, vendor, amount) values ('ann', $1, 'Lowes', 12) returning id`, [job]))[0]!.id;
    assert.equal((await countPending(q, ada)).receipts, 1);
    await approveItem(q, sue, { kind: "x", id });
    assert.equal((await q<{ approval_status: string }>(`select approval_status from expense_items where id = $1`, [id]))[0]!.approval_status, "approved");
  });

  it("saves write the caller shop only; another shop's owner or admin is refused", async () => {
    const doug = actor("doug", "doug", "owner");
    const zedOwner = actor("zed", "zed", "owner");
    const zedAdmin = actor("zed-admin", "zed", "admin", { isOwner: false });
    const dev = actor("dev-user", "dev-user", "developer", { isOwner: false, isDeveloper: true, platformDeveloper: true });

    await saveApprovalSettings(q, doug, { enabled: true, timesheets: false, receipts: true });
    assert.equal(await timesheetApprovalsOn(q, "doug"), false);
    assert.equal(await receiptApprovalsOn(q, "doug"), true);
    assert.equal((await approvalSettings(q, "doug")).source, "shop");
    assert.equal(await timesheetApprovalsOn(q, "zed"), true, "another shop still uses the company default");
    assert.equal((await q<{ timesheets: boolean }>(`select timesheets from approval_settings where shop_id = '*'`))[0]!.timesheets, true);

    await assert.rejects(saveApprovalSettings(q, zedOwner, { enabled: false, timesheets: false, receipts: false }, "doug"), /own shop/);
    await assert.rejects(saveApprovalSettings(q, zedAdmin, { enabled: false, timesheets: false, receipts: false }, "doug"), /own shop/);
    await assert.rejects(saveApprovalSettings(q, actor("sue", "doug", "foreman"), { enabled: false, timesheets: false, receipts: false }), /owner or admin/);
    assert.equal(await timesheetApprovalsOn(q, "doug"), false, "the refused calls did not change doug");

    await saveApprovalSettings(q, zedOwner, { enabled: true, timesheets: true, receipts: false });
    assert.equal(await receiptApprovalsOn(q, "zed"), false);
    assert.equal(await receiptApprovalsOn(q, "doug"), true, "zed's save stays on zed");

    await saveApprovalSettings(q, dev, { enabled: true, timesheets: true, receipts: false });
    assert.equal((await q<{ receipts: boolean }>(`select receipts from approval_settings where shop_id = '*'`))[0]!.receipts, false, "platform developer writes the company row");
    assert.equal(await receiptApprovalsOn(q, "doug"), true, "doug's row still wins");
    assert.equal(await receiptApprovalsOn(q, "nobody"), false, "a shop with no row uses the company default");
    assert.equal(timesheetWeekStatus(false), "approved");
    assert.equal(receiptApprovalStatus(false), "approved");
    assert.equal(receiptApprovalStatus(true), "pending");
  });

  it("estimate bands save the caller shop, and a disabled type leaves the queue", async () => {
    const doug = actor("doug", "doug", "owner");
    const zedAdmin = actor("zed-admin", "zed", "admin", { isOwner: false });
    const dev = actor("dev-user", "dev-user", "developer", { isOwner: false, isDeveloper: true, platformDeveloper: true });
    await saveEstimateBandSettings(q, doug, { enabled: true, bands: [{ from: 5000, roles: ["admin"], people: ["ann"] }] });
    const dougRow = (await q<{ estimate_bands: unknown; timesheets: boolean }>(`select estimate_bands, timesheets from approval_settings where shop_id = 'doug'`))[0]!;
    assert.equal(bandsOf(dougRow.estimate_bands)[0]?.from, 5000);
    assert.equal(dougRow.timesheets, false, "saving bands does not reset the shop's switches");
    await assert.rejects(saveEstimateBandSettings(q, zedAdmin, { enabled: false, bands: [] }, "doug"), /own shop/);
    assert.equal(bandsOf((await q<{ estimate_bands: unknown }>(`select estimate_bands from approval_settings where shop_id = 'doug'`))[0]!.estimate_bands)[0]?.from, 5000);

    await saveEstimateBandSettings(q, dev, { enabled: true, bands: [{ from: 8000, roles: ["owner"], people: [] }] });
    assert.equal(bandsOf((await q<{ estimate_bands: unknown }>(`select estimate_bands from approval_settings where shop_id = '*'`))[0]!.estimate_bands)[0]?.from, 8000);
    assert.equal(bandsOf((await q<{ estimate_bands: unknown }>(`select estimate_bands from approval_settings where shop_id = 'doug'`))[0]!.estimate_bands)[0]?.from, 5000, "doug keeps its own bands");

    const mia = actor("mia", "mia", "owner");
    await saveApprovalSettings(q, mia, { enabled: true, timesheets: true, receipts: true });
    assert.equal(bandsOf((await q<{ estimate_bands: unknown }>(`select estimate_bands from approval_settings where shop_id = 'mia'`))[0]!.estimate_bands)[0]?.from, 8000, "a new shop row copies the company bands");

    await q(`insert into time_weeks (user_id, week_start, straight, ot, status) values ('ann', '2026-04-13', 8, 0, 'submitted') on conflict (user_id, week_start) do update set status = 'submitted'`);
    await q(`insert into account_items (user_id, person_name, amount, approval_status) values ('ann', 'Ann', 9, 'pending')`);
    await saveApprovalSettings(q, doug, { enabled: true, timesheets: false, receipts: true });
    const receiptsOnly = await listQueue(q, ada);
    assert.equal(receiptsOnly.some((i) => i.kind === "week"), false, "timesheets off: weeks stay out of the queue");
    assert.equal(receiptsOnly.some((i) => i.kind === "a"), true);
    await saveApprovalSettings(q, doug, { enabled: true, timesheets: true, receipts: false });
    const weeksOnly = await listQueue(q, ada);
    assert.equal(weeksOnly.some((i) => i.kind === "week"), true);
    assert.equal(weeksOnly.some((i) => i.kind !== "week"), false, "receipts off: receipts stay out of the queue");
  });
});

describe("approval readers use the shop and the type switch", () => {
  const src = (f: string) => readFileSync(join(lib, f), "utf8");
  it("saves are per shop and posting follows the type switch", () => {
    assert.match(src("approvals-settings.ts"), /Effective rule/);
    assert.doesNotMatch(src("approvals.ts"), /values \('\*'/);
    assert.match(src("approvals.ts"), /approvalsOn\(q, shopId\)/);
    assert.match(src("estimate-signoff.ts"), /saveEstimateBandSettings/);
    assert.doesNotMatch(src("estimate-signoff.ts"), /values \('\*'/);
    assert.match(src("time.ts"), /timesheetWeekStatus/);
    assert.match(src("time.ts"), /shopIdFor\(userId\)/);
    assert.match(src("ingest.ts"), /receiptApprovalStatus\(false\)/);
    assert.match(src("ingest.ts"), /shopIdFor\(context\.userId\)/);
    assert.match(src("accounting-core.ts"), /receiptApprovalsOn\(q, v\.shopId\)/);
    assert.match(src("accounting-books-core.ts"), /timesheetApprovalsOn\(q, v\.shopId\)/);
    const patch = src("jobs.ts").slice(src("jobs.ts").indexOf("export const patchJob"));
    const statusWrite = patch.indexOf("status = ${status}");
    assert.ok(statusWrite > 0 && patch.indexOf("assertContractReviewForProject") < statusWrite);
  });
});
