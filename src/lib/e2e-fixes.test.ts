/**
 * Regression tests for the estimating-to-jobs E2E findings (Oct 15 2026): shop scoping, view-only
 * refusals, labor lines, rejected-request history, wording, receipt picker, posting roles and the
 * client-safe import in import-estimates.
 */
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  canEditJobs, canViewJobs, displayJobNumber, isLaborSection, jobAccessLevel, jobOwnerInShop, nextJobNumber, receiptPickable,
} from "./job-guard-core.ts";
import { isPostingRole, POSTING_ROLES } from "./approvals-settings.ts";
import { canReopen } from "./approvals-core.ts";
import {
  assertReceiptCoding, copyFromEstimate, createRequest, estimateLinesWithCopies, laborCopyWarning, listMaterials, materialSelectable,
  listRequests, OWN_REQUEST_MESSAGE, rejectRequest, requestApprovalRule, savedLines, seedEstimateLines, approveRequest, type Actor,
} from "./job-materials-core.ts";
import type { Query } from "./accounting-core.ts";

const src = (f: string) => readFileSync(join(import.meta.dirname, f), "utf8");
const who = (userId: string, role: string, extra: Partial<Actor> = {}): Actor => ({ userId, shopId: "doug", role, isOwner: false, isDeveloper: false, ...extra });

describe("job guard rules", () => {
  it("view-only Job access cannot change jobs; owners and developers always can", () => {
    assert.ok(!canEditJobs({ role: "estimator", isOwner: false, isDeveloper: false, access: { job: "view" } }));
    assert.ok(canViewJobs({ role: "estimator", isOwner: false, isDeveloper: false, access: { job: "view" } }));
    assert.ok(!canViewJobs({ role: "viewer", isOwner: false, isDeveloper: false, access: { job: "none" } }));
    assert.ok(canEditJobs({ role: "project-manager", isOwner: false, isDeveloper: false, access: { job: "admin" } }));
    assert.ok(canEditJobs({ role: "x", isOwner: false, isDeveloper: false, access: { job: "edit" } }));
    assert.ok(!canEditJobs({ role: "admin", isOwner: false, isDeveloper: false, access: {} }));
    assert.ok(canEditJobs({ role: "admin", isOwner: false, isDeveloper: false, access: { job: "edit" } }));
    assert.equal(jobAccessLevel({ role: "admin", isOwner: false, isDeveloper: false, access: { job: "edit" } }), "edit");
    assert.equal(jobAccessLevel({ role: "admin", isOwner: false, isDeveloper: false, access: { job: "admin" } }), "admin");
    assert.ok(canEditJobs({ role: "viewer", isOwner: true, isDeveloper: false }));
    assert.ok(canEditJobs({ role: "viewer", isOwner: false, isDeveloper: true }));
    assert.equal(jobAccessLevel({ role: "purchasing-admin", isOwner: false, isDeveloper: false, access: { job: "view" } }), "view");
  });
  it("a job is on the shop only when its owner id is one of the shop's users", () => {
    assert.ok(jobOwnerInShop("doug", ["doug", "pam"]));
    assert.ok(!jobOwnerInShop("zed", ["doug", "pam"]));
    assert.ok(!jobOwnerInShop(null, ["doug"]));
  });
  it("labor sections, receipt picker statuses and shop-wide job numbers", () => {
    assert.ok(isLaborSection("Labor") && isLaborSection(" labour ") && !isLaborSection("Material") && !isLaborSection(""));
    assert.deepEqual(["draft", "requested", "approved", "ordered", "received"].filter(receiptPickable), ["draft", "approved", "ordered"]);
    assert.equal(nextJobNumber(2026, 0), "2026-000001");
    assert.equal(nextJobNumber(2026, 41), "2026-000042");
    assert.equal(displayJobNumber("2026-000042", "000042-2026"), "2026-000042");
    assert.equal(displayJobNumber("", "000042-2026"), "000042-2026");
    assert.equal(displayJobNumber("  ", "000042-2026"), "000042-2026");
  });
});

describe("posting roles are exact slugs", () => {
  it("owner, admin and accounting only", () => {
    assert.deepEqual([...POSTING_ROLES], ["owner", "admin", "accounting"]);
    for (const r of ["owner", "Admin", " accounting "]) assert.ok(isPostingRole(r), r);
    for (const r of ["purchasing-admin", "Purchasing Admin", "it_admin", "IT Admin", "accounting-clerk", "bookkeeper", "estimator"]) assert.ok(!isPostingRole(r), r);
    assert.ok(!canReopen({ role: "purchasing-admin", isOwner: false, isDeveloper: false }));
  });
});

describe("purchase request wording", () => {
  it("your own request says purchase request, not time or receipts", () => {
    const pam = who("pam", "project-manager", { isManager: true });
    const r = requestApprovalRule(pam, "pam", "pam");
    assert.ok(!r.ok);
    assert.equal(r.reason, OWN_REQUEST_MESSAGE);
    assert.doesNotMatch(r.reason, /time or receipts/);
  });
});

describe("source invariants", () => {
  it("revisions use the shop's job scope (edit to publish/purchase) and number per estimate", async () => {
    const s = src("revisions.ts");
    assert.doesNotMatch(s, /authMiddleware/);
    assert.match(s, /listRevisions = createServerFn\(\{ method: "GET" \}\)\s*\.middleware\(\[jobViewMiddleware\]\)/);
    assert.match(s, /publishRevision = createServerFn\(\{ method: "POST" \}\)\s*\.middleware\(\[jobEditMiddleware\]\)/);
    assert.match(s, /purchaseRevision = createServerFn\(\{ method: "POST" \}\)\s*\.middleware\(\[jobEditMiddleware\]\)/);
    assert.doesNotMatch(s, /from estimate_revisions\s+where project_id = \$\{job\.id\} and user_id/);
    const { nextRevision } = await import("./revisions.ts").catch(() => ({ nextRevision: null as null | ((n: unknown) => number) }));
    if (nextRevision) {
      assert.equal(nextRevision(null), 1);
      assert.equal(nextRevision(3), 4);
    }
  });
  it("every cost-code server function checks shop and role", () => {
    const s = src("cost-codes.ts");
    const fns = s.split(/export const \w+ = createServerFn/).slice(1);
    assert.equal(fns.length, 4);
    assert.match(fns[0], /listCostCodesFor\(/);
    assert.match(fns[0], /guardFieldJobAccess\([\s\S]*"shop"\)/);
    assert.match(fns[1], /addCostCodeFor\(/);
    assert.match(fns[2], /archiveCostCodeFor\(/);
    assert.match(fns[3], /reorderCostCodesFor\(/);
    const gate = src("job-shop-actions.ts");
    assert.equal((gate.match(/guardFieldJobAccess\(q, me, scope, [^,]+, "edit"\)/g) ?? []).length, 3);
    assert.match(gate, /guardFieldJobAccess\(q, me, scope, fieldJobId, "shop"\)/);
  });
  it("job material writes and new purchase requests refuse view-only callers", () => {
    const s = src("job-materials.ts");
    for (const fn of ["copyEstimateLines", "addJobMaterial", "editJobMaterial", "deleteJobMaterial", "requestPurchase"]) {
      const body = s.slice(s.indexOf(`export const ${fn} `), s.indexOf("export const", s.indexOf(`export const ${fn} `) + 10));
      assert.match(body, /await editable\(context\.userId\)/, fn);
    }
  });
  it("getFieldJob, openFieldJob and time admins are shop-scoped", () => {
    const f = src("field-jobs.ts");
    assert.match(f, /where j\.id = \$1 and \(\$4::boolean or j\.user_id = any\(\$3::text\[\]\) or j\.shop_id = \$5\)/);
    assert.match(f, /allocateJobNumber\(shopId, input\.actorUserId \?\? input\.userId, year, input\.tx\)/);
    assert.match(f, /seedEstimateLines\(q, jobId, input\.sourceProjectId \?\? null, users\)/);
    assert.match(src("time.ts"), /That person is not on this shop\./);
  });
  it("client-reachable modules do not statically import node builtins", () => {
    assert.doesNotMatch(src("import-estimates.ts"), /^import .* from "node:(fs|path)";/m);
    // jobs.ts pulls these in, and the route tree loads jobs.ts in the browser.
    // A top-level node: import crashes hydration ("externalized for browser compatibility").
    assert.doesNotMatch(src("attach-dir.ts"), /^import .* from ["']node:/m);
    const ca = readFileSync(join(import.meta.dirname, "../../scripts/db-ca.mjs"), "utf8");
    assert.doesNotMatch(ca, /^import .* from ["']node:/m);
  });
});

describe("materials fixes (PGLite)", () => {
  let q: Query;
  let job: number;
  let elec: number;
  let projectId: number;
  const owner = who("doug", "owner", { isOwner: true });
  const pam = who("pam", "project-manager", { isManager: true });
  const ann = who("ann", "estimator");
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    const files = readdirSync(dir).filter((n) => n.endsWith(".sql")).sort();
    for (const f of files.filter((n) => n < "0046")) await db.exec(readFileSync(join(dir, f), "utf8"));
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await q(`create table if not exists field_jobs (id serial primary key, user_id text not null, number text not null, name text not null, client text not null default '',
             industry text not null default 'General', source_ref text not null default '', source_rev int not null default 0, snapshot text not null default '{}', created_at timestamptz not null default now())`);
    for (const f of files.filter((n) => n >= "0046")) await db.exec(readFileSync(join(dir, f), "utf8"));
    await db.exec(`create table if not exists "user" (id text primary key, name text, email text)`);
    await q(`alter table parts add column if not exists is_assembly boolean not null default false`);
    projectId = (await q<{ id: number }>(`insert into projects (user_id, year, seq, number, name, client, status) values ('doug', 2026, 1, '000001-2026', 'Mill', 'Acme', 'won') returning id`))[0].id;
    // The catalog belongs to the shop ('doug'); the job is opened by Pam.
    const brk = (await q<{ id: number }>(`insert into parts (user_id, part_number, description, unit, unit_cost) values ('doug', 'BRK-20', 'Breaker', 'ea', 12) returning id`))[0].id;
    const kit = (await q<{ id: number }>(`insert into parts (user_id, part_number, description, unit, unit_cost, is_assembly) values ('doug', 'ASM-1', 'Kit', 'ea', 60, true) returning id`))[0].id;
    await q(`insert into assembly_members (user_id, assembly_id, component_id, qty) values ('doug', $1, $2, 4)`, [kit, brk]);
    await q(`insert into employees (shop_id, user_id, name, role) values ('doug', 'doug', 'Doug', 'owner'), ('doug', 'pam', 'Pam', 'project-manager'), ('doug', 'ann', 'Ann', 'estimator')`);
    const snap = JSON.stringify({ items: [
      { section: "Material", partNumber: "BRK-20", description: "Breaker", qty: 10, unit: "ea", unitCost: 12 },
      { section: "Material", partNumber: "ASM-1", description: "Kit", qty: 2, unit: "ea", unitCost: 60 },
      { section: "Labor", partNumber: "", description: "Install", qty: 16, unit: "hr", unitCost: 80 },
    ] });
    job = (await q<{ id: number }>(`insert into field_jobs (user_id, number, name, source_ref, source_rev, snapshot) values ('pam', '2026-000001', 'Mill', '000001-2026', 1, $1) returning id`, [snap]))[0].id;
    elec = (await q<{ id: number }>(`insert into job_cost_codes (field_job_id, code, description) values ($1, 'ELEC', 'Electrical') returning id`, [job]))[0].id;
  });

  it("seeding uses the shop's catalog when someone else opened the job (assemblies expand)", async () => {
    assert.equal(await seedEstimateLines(q, job, projectId, ["doug", "pam", "ann"]), 3);
    const lines = await estimateLinesWithCopies(q, owner, job);
    assert.deepEqual(lines.map((l) => [l.partNumber, l.partId != null, l.isAssembly, l.members.length]), [["BRK-20", true, false, 0], ["ASM-1", true, true, 1], ["", false, false, 0]]);
  });

  it("labor lines copy with a warning and stay selectable until they are requested", async () => {
    const lines = await estimateLinesWithCopies(q, owner, job);
    const labor = lines.find((l) => l.section === "Labor")!;
    const r = await copyFromEstimate(q, pam, job, [{ lineId: labor.id, costCodeId: elec }]);
    assert.deepEqual(r.warnings, [laborCopyWarning(labor.lineNo)]);
    const copied = (await listMaterials(q, owner, job)).find((m) => m.sourceSection === "Labor")!;
    assert.equal(materialSelectable(copied), true);
    const req = await createRequest(q, ann, job, r.ids);
    const after = (await listMaterials(q, owner, job)).find((m) => m.id === copied.id)!;
    assert.equal(after.requestId, req);
    assert.equal(materialSelectable(after), false);
    await assert.rejects(createRequest(q, ann, job, r.ids), /already on a request/);
  });

  it("a rejected request keeps its lines in the history", async () => {
    const lines = await estimateLinesWithCopies(q, owner, job);
    const brk = lines.find((l) => l.partNumber === "BRK-20")!;
    const { ids } = await copyFromEstimate(q, pam, job, [{ lineId: brk.id, qty: 3, costCodeId: elec }]);
    const reqId = await createRequest(q, ann, job, ids);
    await q(`update field_jobs set pm_employee_id = (select id from employees where user_id = 'pam') where id = $1`, [job]);
    await rejectRequest(q, pam, reqId, "Wrong vendor");
    const hist = (await listRequests(q, owner, "history", job)).find((x) => x.id === reqId)!;
    assert.equal(hist.status, "rejected");
    assert.equal(hist.lines.length, 1);
    assert.equal(hist.total, 36);
    assert.equal((await q<{ status: string }>(`select status from job_materials where id = $1`, [ids[0]]))[0].status, "draft");
    assert.deepEqual(savedLines("not json"), []);
  });

  it("receipts cannot point at requested or received lines", async () => {
    const lines = await estimateLinesWithCopies(q, owner, job);
    const brk = lines.find((l) => l.partNumber === "BRK-20")!;
    const { ids } = await copyFromEstimate(q, pam, job, [{ lineId: brk.id, qty: 1, costCodeId: elec }]);
    await assertReceiptCoding(q, ann, projectId, elec, ids[0]);
    const reqId = await createRequest(q, ann, job, ids);
    await assert.rejects(assertReceiptCoding(q, ann, projectId, elec, ids[0]), /requested/);
    await approveRequest(q, pam, reqId);
    await assertReceiptCoding(q, ann, projectId, elec, ids[0]);
  });
});

describe("mobile e2e leftovers", () => {
  it("resubmit bumps a sequence, cost codes stay, and phone screens stay inside the phone", () => {
    const time = readFileSync(join(import.meta.dirname, "time.ts"), "utf8");
    assert.match(time, /submit_seq = coalesce\(time_weeks\.submit_seq, 1\) \+ 1, \$\{DECISION_RESET\}/);
    const mobile = readFileSync(join(import.meta.dirname, "..", "components", "time-mobile.tsx"), "utf8");
    assert.match(mobile, /keepCostCode/);
    assert.match(mobile, /if \(key === currentKey\) return null/);
    const expense = readFileSync(join(import.meta.dirname, "..", "routes", "expense.tsx"), "utf8");
    assert.match(expense, /Personal card — reimburse me/);
    assert.match(expense, /min-h-11 flex-1/);
    assert.doesNotMatch(expense, /min-w-\[12rem\] flex-1/);
    const ingest = readFileSync(join(import.meta.dirname, "ingest.ts"), "utf8");
    assert.match(ingest, /personal: z\.boolean\(\)\.optional\(\)/);
    assert.match(ingest, /payment_source_id/);
    assert.match(ingest, /FIELD_JOB_NUMBER/);
    const books = readFileSync(join(import.meta.dirname, "..", "components", "account-books.tsx"), "utf8");
    assert.match(books, /sm:hidden/);
    const approvals = readFileSync(join(import.meta.dirname, "..", "routes", "approvals.index.tsx"), "utf8");
    assert.match(approvals, /retry: false/);
    assert.match(approvals, /Open receipt photo/);
    const tap = readFileSync(join(import.meta.dirname, "tap.ts"), "utf8");
    assert.match(tap, /min-h-11/);
    const file = readFileSync(join(import.meta.dirname, "..", "routes", "api", "approval-file.ts"), "utf8");
    assert.match(file, /approvalDocumentVisible/);
  });
});
