import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  addOffEstimate,
  approveRequest,
  assertPurchasable,
  assertReceiptCoding,
  canPurchase,
  copyFromEstimate,
  createRequest,
  estimateLinesWithCopies,
  expandLine,
  clearCatalogPick,
  draftFromCatalogPart,
  fillFromCatalogHit,
  lastUsedCostCodeId,
  listMaterials,
  manualPartDraft,
  applyPick,
  materialCatalogSelection,
  materialSelectable,
  materialSourceLabel,
  materialStatusText,
  pickMark,
  parseMaterialCatalogSelection,
  searchJobCatalog,
  listRequests,
  markOrdered,
  markReceived,
  rejectRequest,
  removeMaterial,
  requestApprovalRule,
  setJobPm,
  updateMaterial,
  type Actor,
  type PartDraft,
} from "./job-materials-core.ts";
import type { Query } from "./accounting-core.ts";

const who = (userId: string, role: string, extra: Partial<Actor> = {}): Actor => ({ userId, shopId: "doug", role, isOwner: false, isDeveloper: false, ...extra });
const owner = who("doug", "owner", { isOwner: true });
const pam = who("pam", "project manager", { isManager: true });
const ann = who("ann", "estimator");
const ada = who("ada", "admin");
const bob = who("bob", "Purchasing");
const outsider: Actor = { ...who("zed", "owner", { isOwner: true }), shopId: "zed" };

describe("rules", () => {
  it("assemblies expand: member qty x assembly qty; single lines copy as they are", () => {
    const asm = { partId: 9, partNumber: "ASM-1", description: "Panel kit", unit: "ea", unitCost: 500, isAssembly: true,
      members: [{ partId: 1, partNumber: "BRK-20", description: "Breaker", unit: "ea", unitCost: 12, qty: 4 }, { partId: 2, partNumber: "W-12", description: "Wire", unit: "ft", unitCost: 0.5, qty: 25 }] };
    assert.deepEqual(expandLine(asm, 3).map((r) => [r.partNumber, r.qty, r.sourceMemberPartId]), [["BRK-20", 12, 1], ["W-12", 75, 2]]);
    const one = expandLine({ ...asm, isAssembly: false, members: [] }, 2);
    assert.deepEqual(one.map((r) => [r.partNumber, r.qty, r.sourceMemberPartId]), [["ASM-1", 2, null]]);
    assert.throws(() => expandLine(asm, 0), /more than zero/);
  });
  it("the estimate is not a gate on copy, add, or purchase", () => {
    const core = readFileSync(join(import.meta.dirname, "job-materials-core.ts"), "utf8");
    const copy = core.slice(core.indexOf("export async function copyFromEstimate"), core.indexOf("export type CatalogAdd"));
    const add = core.slice(core.indexOf("export async function addOffEstimate"), core.indexOf("async function materialFor"));
    const request = core.slice(core.indexOf("export async function createRequest"), core.indexOf("type ReqRow"));
    assert.doesNotMatch(copy, /estimate has/);
    assert.doesNotMatch(add, /not on the estimate/);
    assert.match(request, /assertPurchasable/);
    assert.match(request, /materialSelectable/);
    assert.match(copy, /isLaborSection/);
    assert.match(request, /Some of those lines are not on this job/);
    const ui = readFileSync(join(import.meta.dirname, "../components/job-materials.tsx"), "utf8");
    const api = readFileSync(join(import.meta.dirname, "job-materials.ts"), "utf8");
    assert.doesNotMatch(ui, /not on the estimate/);
    assert.doesNotMatch(api, /not on the estimate/);
    assert.match(ui, /Number\(m\.id\)/);
    assert.match(api, /MaterialId/);
  });
  it("request approval: the job's PM, owners and admins; nobody approves their own", () => {
    assert.ok(requestApprovalRule(pam, "ann", "pam").ok);
    assert.ok(requestApprovalRule(ada, "ann", "pam").ok);
    assert.ok(!requestApprovalRule(bob, "ann", "pam").ok);
    assert.match(requestApprovalRule(pam, "ann", null).reason, /No Project Manager/);
    assert.ok(!requestApprovalRule(pam, "pam", "pam").ok);
    assert.ok(!requestApprovalRule(owner, "doug", null).ok);
    assert.match(requestApprovalRule(owner, "doug", null).reason, /own/);
    assert.ok(requestApprovalRule(owner, "ann", null).ok, "the owner still approves someone else");
  });
  it("who works the Purchasing queue", () => {
    assert.ok(canPurchase(bob) && canPurchase(ada) && canPurchase(owner));
    assert.ok(!canPurchase(pam) && !canPurchase(ann));
  });
  it("picking a catalog part fills part, description, unit and cost, and leaves qty and cost code", () => {
    const draft: PartDraft = { partId: null, catalog: "", partNumber: "sub", description: "", unit: "ea", unitCost: "", qty: "4", costCodeId: 21 };
    const next = fillFromCatalogHit(draft, { id: 9, catalog: "Electrical", partNumber: "SUB-001", description: "Electrical", unit: "ea", unitCost: 12.5 });
    assert.equal(next.qty, "4");
    assert.equal(next.costCodeId, 21);
    assert.equal(next.partId, 9);
    assert.equal(next.catalog, "Electrical");
    assert.equal(next.partNumber, "SUB-001");
    assert.equal(next.description, "Electrical");
    assert.equal(next.unit, "ea");
    assert.equal(next.unitCost, "12.50");
    const typed = manualPartDraft(next, "SUB-001-custom");
    assert.equal(typed.partId, null);
    assert.equal(typed.catalog, "");
    assert.equal(typed.assembly, false);
    assert.equal(typed.description, "Electrical");
    assert.equal(typed.qty, "4");
    assert.equal(typed.costCodeId, 21);
    const assembly = draftFromCatalogPart(draft, {
      id: 4, partNumber: "ASM-1", description: "Panel kit", partType: "Assembly", uom: "ea", unitCost: 60, isAssembly: true,
    });
    assert.equal(assembly.partId, 4);
    assert.equal(assembly.partNumber, "ASM-1");
    assert.equal(assembly.description, "Panel kit");
    assert.equal(assembly.unit, "ea");
    assert.equal(assembly.unitCost, "60.00");
    assert.equal(assembly.catalog, "Assembly");
    assert.equal(assembly.assembly, true);
    assert.equal(assembly.qty, "4");
    assert.equal(assembly.costCodeId, 21);
    const cleared = clearCatalogPick(assembly);
    assert.equal(cleared.partId, null);
    assert.equal(cleared.partNumber, "");
    assert.equal(cleared.description, "");
    assert.equal(cleared.assembly, false);
    assert.equal(cleared.qty, "4");
    assert.equal(cleared.costCodeId, 21);
    assert.equal(lastUsedCostCodeId([{ id: 1, costCodeId: 3 }, { id: 4, costCodeId: 8 }, { id: 2, costCodeId: 5 }]), 8);
    assert.equal(lastUsedCostCodeId([]), null);
    assert.equal(materialSourceLabel({ sourceLineNo: 3, sourceCatalog: "Electrical" }), "Est line 3");
    assert.equal(materialSourceLabel({ sourceLineNo: null, sourceCatalog: "Electrical" }), "Electrical");
    assert.equal(materialSourceLabel({ sourceLineNo: null, sourceCatalog: "" }), "Manual");
    assert.equal(parseMaterialCatalogSelection(undefined), null);
    assert.equal(parseMaterialCatalogSelection('["__all__"]'), null);
    assert.deepEqual(parseMaterialCatalogSelection('["Electrical","Fasteners"]'), ["Electrical", "Fasteners"]);
  });
  it("job material search uses proposal Find part, and the old preference search stays signed in", () => {
    const src = readFileSync(join(import.meta.dirname, "job-materials.ts"), "utf8");
    const ui = readFileSync(join(import.meta.dirname, "../components/job-materials.tsx"), "utf8");
    const picker = readFileSync(join(import.meta.dirname, "../components/part-picker.tsx"), "utf8");
    const parts = readFileSync(join(import.meta.dirname, "parts.ts"), "utf8");
    assert.match(ui, /<PartPicker/);
    assert.match(ui, /draftFromCatalogPart/);
    assert.doesNotMatch(ui, /searchJobParts/);
    const call = picker.slice(picker.indexOf("listParts({"), picker.indexOf("listParts({") + 700);
    assert.doesNotMatch(call, /assemblies:/);
    assert.doesNotMatch(picker, />Assemblies</);
    assert.match(call, /activeOnly: catalog === "" \|\| catalog === PART_PRICE_LIST/);
    assert.match(call, /catalog: catalog && catalog !== PART_PRICE_LIST \? catalog : undefined/);
    assert.match(call, /splitPrices: true/);
    assert.match(picker, /data-testid="picker-catalog"/);
    assert.match(picker, /to="\/material"/);
    assert.match(picker, /whitespace-nowrap/);
    assert.match(picker, /px-3 py-1 text-xs/);
    assert.doesNotMatch(picker, /text-\[10px\]/);
    const list = parts.slice(parts.indexOf("export const listParts"), parts.indexOf("export const catalogStats"));
    assert.match(list, /authMiddleware/);
    assert.match(list, /catalogOwner\(context\.userId\)/);
    assert.match(list, /where user_id = \$1/);
    const add = src.slice(src.indexOf("export const addJobMaterial"), src.indexOf("export const searchJobParts"));
    assert.match(add, /await editable\(context\.userId\)/);
    assert.doesNotMatch(add, /materialCatalogSelection/);
    const search = src.slice(src.indexOf("export const searchJobParts"), src.indexOf("export const", src.indexOf("export const searchJobParts") + 10));
    assert.match(search, /authMiddleware/);
    assert.match(search, /materialCatalogSelection\(q, context\.userId\)/);
    assert.match(search, /searchJobCatalog/);
    assert.doesNotMatch(src, /alter\s+table|create\s+table/i);
    const core = readFileSync(join(import.meta.dirname, "job-materials-core.ts"), "utf8");
    assert.doesNotMatch(core, /alter\s+table|create\s+table/i);
    assert.match(core, /from parts[\s\S]*where user_id = \$1/);
  });
});

describe("job materials (PGLite)", () => {
  let q: Query;
  let job: number;
  let other: number;
  let tbd: number;
  let elec: number;
  let otherCode: number;
  let projectId: number;
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    const files = readdirSync(dir).filter((n) => n.endsWith(".sql")).sort();
    // Everything before 0046, then a job opened from an estimate, then 0046 (exercises the backfill).
    for (const f of files.filter((n) => n < "0046")) await db.exec(readFileSync(join(dir, f), "utf8"));
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await q(`create table if not exists field_jobs (id serial primary key, user_id text not null, number text not null, name text not null, client text not null default '',
             industry text not null default 'General', source_ref text not null default '', source_rev int not null default 0, snapshot text not null default '{}', created_at timestamptz not null default now())`);
    projectId = (await q<{ id: number }>(`insert into projects (user_id, year, seq, number, name, client, status) values ('doug', 2026, 1, '000001-2026', 'Mill', 'Acme', 'won') returning id`))[0].id;
    const brk = (await q<{ id: number }>(`insert into parts (user_id, part_number, description, unit, unit_cost) values ('doug', 'BRK-20', 'Breaker 20A', 'ea', 12) returning id`))[0].id;
    const wire = (await q<{ id: number }>(`insert into parts (user_id, part_number, description, unit, unit_cost) values ('doug', 'W-12', 'Wire 12ga', 'ft', 0.5) returning id`))[0].id;
    const kit = (await q<{ id: number }>(`insert into parts (user_id, part_number, description, unit, unit_cost) values ('doug', 'ASM-1', 'Panel kit', 'ea', 60) returning id`))[0].id;
    await q(`alter table parts add column if not exists is_assembly boolean not null default false`);
    await q(`update parts set is_assembly = true where id = $1`, [kit]);
    await q(`insert into assembly_members (user_id, assembly_id, component_id, qty) values ('doug', $1, $2, 4), ('doug', $1, $3, 25)`, [kit, brk, wire]);
    const snapshot = JSON.stringify({ items: [
      { section: "Material", partNumber: "BRK-20", description: "Breaker 20A", qty: 10, unit: "ea", unitCost: 12 },
      { section: "Material", partNumber: "ASM-1", description: "Panel kit", qty: 2, unit: "ea", unitCost: 60 },
      { section: "Labor", partNumber: "", description: "Install", qty: 16, unit: "hr", unitCost: 80 },
    ] });
    job = (await q<{ id: number }>(`insert into field_jobs (user_id, number, name, source_ref, source_rev, snapshot) values ('doug', '2026-000001', 'Mill', '000001-2026', 2, $1) returning id`, [snapshot]))[0].id;
    other = (await q<{ id: number }>(`insert into field_jobs (user_id, number, name, snapshot) values ('doug', '2026-000002', 'Other', 'not json') returning id`))[0].id;
    for (const f of files.filter((n) => n >= "0046")) await db.exec(readFileSync(join(dir, f), "utf8"));
    await db.exec(`create table if not exists "user" (id text primary key, name text, email text)`);
    tbd = (await q<{ id: number }>(`insert into job_cost_codes (field_job_id, code, description, is_default, sort_order) values ($1, 'TBD', 'Unassigned', true, 1e9) returning id`, [job]))[0].id;
    elec = (await q<{ id: number }>(`insert into job_cost_codes (field_job_id, code, description) values ($1, 'ELEC', 'Electrical') returning id`, [job]))[0].id;
    otherCode = (await q<{ id: number }>(`insert into job_cost_codes (field_job_id, code, description) values ($1, 'ROOF', 'Roof') returning id`, [other]))[0].id;
    await q(`insert into employees (shop_id, user_id, name, role) values ('doug', 'doug', 'Doug', 'owner'), ('doug', 'pam', 'Pam', 'project manager'),
             ('doug', 'ann', 'Ann', 'estimator'), ('doug', 'ada', 'Ada', 'admin'), ('doug', 'bob', 'Bob', 'Purchasing'), ('doug', null, 'Nobody', 'field')`);
  });

  it("backfill: the estimate copy, linked to the estimate, with assembly contents; bad snapshots are skipped", async () => {
    const lines = await estimateLinesWithCopies(q, owner, job);
    assert.deepEqual(lines.map((l) => [l.lineNo, l.partNumber, l.qty, l.isAssembly, l.members.length]), [[1, "BRK-20", 10, false, 0], [2, "ASM-1", 2, true, 2], [3, "", 16, false, 0]]);
    const link = (await q<{ source_project_id: number }>(`select source_project_id from field_jobs where id = $1`, [job]))[0];
    assert.equal(link.source_project_id, projectId);
    assert.equal((await q(`select 1 from job_estimate_lines where field_job_id = $1`, [other])).length, 0);
    await assert.rejects(listMaterials(q, outsider, job), /not on this shop/);
  });

  it("a newly opened job gets its estimate copy (once)", async () => {
    const snap = JSON.stringify({ items: [{ section: "Material", partNumber: "ASM-1", description: "Panel kit", qty: 1, unit: "ea", unitCost: 60 }] });
    const fresh = (await q<{ id: number }>(`insert into field_jobs (user_id, number, name, snapshot) values ('doug', '2026-000003', 'New', $1) returning id`, [snap]))[0].id;
    const { seedEstimateLines } = await import("./job-materials-core.ts");
    assert.equal(await seedEstimateLines(q, fresh, null), 1);
    assert.equal(await seedEstimateLines(q, fresh, null), 0);
    const [line] = await estimateLinesWithCopies(q, owner, fresh);
    assert.equal(line.members.length, 2);
  });

  it("the estimate copy is read-only (DB triggers), but deleting the job still cascades", async () => {
    await assert.rejects(q(`update job_estimate_lines set qty = 99 where field_job_id = $1`, [job]), /read-only/);
    await assert.rejects(q(`delete from job_estimate_lines where field_job_id = $1`, [job]), /read-only/);
    const temp = (await q<{ id: number }>(`insert into field_jobs (user_id, number, name) values ('doug', '2026-000009', 'Temp') returning id`))[0].id;
    await q(`insert into job_estimate_lines (field_job_id, line_no, description, qty) values ($1, 1, 'x', 1)`, [temp]);
    await q(`delete from field_jobs where id = $1`, [temp]);
    assert.equal((await q(`select 1 from job_estimate_lines where field_job_id = $1`, [temp])).length, 0);
  });

  it("copy: single lines and expanded assemblies, traceable, including qty past the estimate", async () => {
    const lines = await estimateLinesWithCopies(q, ann, job);
    const [brk, kit] = lines;
    const first = await copyFromEstimate(q, ann, job, [{ lineId: brk.id, qty: 6, costCodeId: elec }, { lineId: kit.id, costCodeId: tbd }]);
    assert.deepEqual(first.warnings, []);
    let mats = await listMaterials(q, ann, job);
    assert.deepEqual(mats.map((m) => [m.partNumber, m.qty, m.costCode, m.sourceLineNo]), [["BRK-20", 6, "ELEC", 1], ["BRK-20", 8, "TBD", 2], ["W-12", 50, "TBD", 2]]);
    const again = await copyFromEstimate(q, ann, job, [{ lineId: brk.id, qty: 5, costCodeId: elec }]);
    assert.deepEqual(again.warnings, []);
    assert.equal((await estimateLinesWithCopies(q, ann, job))[1].copiedQty, 2, "assembly fully copied");
    await assert.rejects(copyFromEstimate(q, ann, job, [{ lineId: brk.id, costCodeId: otherCode }]), /not on this job/);
    const extra = await addOffEstimate(q, ann, job, { description: "Conduit 3/4", unit: "ft", qty: 100, unitCost: 1.1, costCodeId: elec });
    assert.deepEqual(extra.warnings, []);
    await assert.rejects(addOffEstimate(q, ann, job, { description: "x", qty: 0, costCodeId: elec }), /more than zero/);
    mats = await listMaterials(q, ann, job);
    const wire = mats.find((m) => m.partNumber === "W-12")!;
    const edited = await updateMaterial(q, ann, wire.id, { qty: 60 });
    assert.equal(edited.qty, 60);
    await assert.rejects(q(`update job_materials set cost_code_id = $1 where id = $2`, [otherCode, wire.id]), /not on this job/, "DB refuses another job's code");
  });

  it("the purchasing guard: job + real cost code, server-side and in the database", async () => {
    await assert.rejects(assertPurchasable(q, ann, null, elec), /job number/);
    await assert.rejects(assertPurchasable(q, ann, job, null), /cost code/);
    await assert.rejects(assertPurchasable(q, ann, job, tbd), /not TBD/);
    await assert.rejects(assertPurchasable(q, ann, job, otherCode), /not on this job/);
    await assertPurchasable(q, ann, job, elec);
    const onTbd = (await listMaterials(q, ann, job)).filter((m) => m.costCodeIsDefault).map((m) => m.id);
    await assert.rejects(createRequest(q, ann, job, onTbd), /not TBD/);
    const req = (await q<{ id: number }>(`insert into purchase_requests (field_job_id, requested_by) values ($1, 'ann') returning id`, [job]))[0].id;
    await assert.rejects(q(`update job_materials set status = 'requested', request_id = $1 where id = $2`, [req, onTbd[0]]), /not TBD/, "DB refuses TBD too");
    await q(`delete from purchase_requests where id = $1`, [req]);
  });

  it("requests: PM approves (fallback owner/admin), reject returns lines to draft, Purchasing orders and receives", async () => {
    let mats = await listMaterials(q, ann, job);
    const ready = mats.filter((m) => !m.costCodeIsDefault).map((m) => m.id);
    const r1 = await createRequest(q, ann, job, ready.slice(0, 2), "for Monday");
    await assert.rejects(createRequest(q, ann, job, ready.slice(0, 1)), /already on a request/);
    await assert.rejects(updateMaterial(q, ann, ready[0], { qty: 1 }), /locked/);
    await assert.rejects(removeMaterial(q, ann, ready[0]), /cannot be removed/);

    assert.deepEqual((await listRequests(q, pam, "approve")).map((r) => r.id), [], "Pam is not this job's PM yet");
    assert.deepEqual((await listRequests(q, ada, "approve")).map((r) => r.id), [r1], "no PM: admins approve");
    await assert.rejects(setJobPm(q, pam, job, 2), /owner or admin/);
    const nobody = (await q<{ id: number }>(`select id from employees where name = 'Nobody'`))[0].id;
    await assert.rejects(setJobPm(q, owner, job, nobody), /cannot sign in/);
    const pamId = (await q<{ id: number }>(`select id from employees where user_id = 'pam'`))[0].id;
    await setJobPm(q, owner, job, pamId);
    const queue = await listRequests(q, pam, "approve");
    assert.equal(queue[0].lines.length, 2);
    assert.equal(queue[0].pm, "Pam");
    await assert.rejects(approveRequest(q, bob, r1), /Project Manager/);
    await assert.rejects(rejectRequest(q, pam, r1, ""), /reason/);
    await rejectRequest(q, pam, r1, "Use the stock breakers");
    mats = await listMaterials(q, ann, job);
    assert.ok(mats.filter((m) => ready.slice(0, 2).includes(m.id)).every((m) => m.status === "draft" && m.requestId === null), "back to draft");

    const r2 = await createRequest(q, ann, job, ready);
    await assert.rejects(markOrdered(q, bob, r2, {}), /approved/);
    await approveRequest(q, pam, r2);
    await assert.rejects(approveRequest(q, ada, r2), /already approved/);
    await assert.rejects(markOrdered(q, pam, r2, {}), /Purchasing/);
    assert.deepEqual((await listRequests(q, bob, "purchasing")).map((r) => [r.id, r.canOrder]), [[r2, true]]);
    await markOrdered(q, bob, r2, { vendor: "Graybar", orderRef: "PO-77" });
    await assert.rejects(markReceived(q, ann, r2), /Purchasing/);
    await markReceived(q, bob, r2);
    mats = await listMaterials(q, ann, job);
    assert.ok(mats.filter((m) => ready.includes(m.id)).every((m) => m.status === "received"));
    const hist = await listRequests(q, ann, "history", job);
    assert.deepEqual(hist.map((r) => [r.status, r.rejectReason, r.vendor]), [["received", "", "Graybar"], ["rejected", "Use the stock breakers", ""]]);
    // Nobody approves their own request, the owner included.
    const pamLine = (await addOffEstimate(q, pam, job, { description: "Labels", qty: 1, costCodeId: elec })).ids;
    const r3 = await createRequest(q, pam, job, pamLine);
    await assert.rejects(approveRequest(q, pam, r3), /own/);
    await approveRequest(q, ada, r3);
    const ownerLine = (await addOffEstimate(q, owner, job, { description: "Owner tape", qty: 1, costCodeId: elec })).ids;
    const r4 = await createRequest(q, owner, job, ownerLine);
    await assert.rejects(approveRequest(q, owner, r4), /own/);
    await approveRequest(q, ada, r4);
  });

  it("receipts need a real cost code on their job; a material link must be on the same job", async () => {
    await assert.rejects(assertReceiptCoding(q, ann, projectId, tbd), /not TBD/);
    await assert.rejects(assertReceiptCoding(q, ann, projectId, null), /cost code/);
    const all = await listMaterials(q, ann, job);
    const mat = all.find((m) => m.status !== "received" && m.status !== "requested")!;
    assert.deepEqual(await assertReceiptCoding(q, ann, projectId, elec, mat.id), { fieldJobId: job, code: "ELEC" });
    const done = all.find((m) => m.status === "received");
    if (done) await assert.rejects(assertReceiptCoding(q, ann, projectId, elec, done.id), /received/);
    const lonely = (await q<{ id: number }>(`insert into projects (user_id, year, seq, number, name, client, status) values ('doug', 2026, 2, '000002-2026', 'Bid', '', 'estimate') returning id`))[0].id;
    await assert.rejects(assertReceiptCoding(q, ann, lonely, elec), /Open this job/);
  });

  it("catalog search stays on this shop and the person's selected catalogs", async () => {
    const elecPart = (await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, part_type, section, unit, uom, unit_cost, active, is_assembly)
       values ('doug', 'PN-E', 'Panel board', 'Electrical', 'Electrical', 'ea', 'ea', 12.5, true, false) returning id`,
    ))[0].id;
    await q(
      `insert into parts (user_id, part_number, description, part_type, section, unit, uom, unit_cost, active, is_assembly)
       values ('doug', 'PN-F', 'Lag screw', 'Fasteners', 'Fasteners', 'ea', 'ea', 0.4, true, false),
              ('zed', 'PN-E', 'Panel board foreign', 'Electrical', 'Electrical', 'ea', 'ea', 99, true, false),
              ('doug', 'PN-X', 'Old panel', 'Electrical', 'Electrical', 'ea', 'ea', 1, false, false)`,
    );
    await q(`create table if not exists catalog_prefs (user_id text not null, module_id text not null, catalogs text not null default '[]', primary key (user_id, module_id))`);
    await q(
      `insert into catalog_prefs (user_id, module_id, catalogs) values ('ann', 'material', $1), ('pam', 'material', $2)`,
      [JSON.stringify(["Electrical"]), JSON.stringify(["__all__"])],
    );
    assert.deepEqual(await materialCatalogSelection(q, "ann"), ["Electrical"]);
    assert.equal(await materialCatalogSelection(q, "pam"), null, "All is every catalog");
    assert.equal(await materialCatalogSelection(q, "ada"), null, "no row is every catalog");

    const electrical = await searchJobCatalog(q, ann, { query: "panel", catalogs: await materialCatalogSelection(q, "ann") });
    assert.deepEqual(electrical.map((h) => h.partNumber), ["PN-E"]);
    assert.equal(electrical[0].id, elecPart);
    assert.equal(electrical[0].catalog, "Electrical");
    assert.equal(electrical[0].description, "Panel board");
    assert.equal(electrical[0].unit, "ea");
    assert.equal(electrical[0].unitCost, 12.5);

    const byNumber = await searchJobCatalog(q, ann, { query: "PN-F", catalogs: ["Electrical"] });
    assert.deepEqual(byNumber, []);
    const allFast = await searchJobCatalog(q, ann, { query: "lag", catalogs: null });
    assert.deepEqual(allFast.map((h) => [h.partNumber, h.catalog]), [["PN-F", "Fasteners"]]);
    const otherShop = await searchJobCatalog(q, outsider, { query: "PN-E", catalogs: null });
    assert.deepEqual(otherShop.map((h) => h.description), ["Panel board foreign"]);
    assert.deepEqual(await searchJobCatalog(q, ann, { query: "PN", catalogs: [] }), []);
    assert.deepEqual(await searchJobCatalog(q, ann, { query: "  ", catalogs: null }), []);

    // Estimating-workbook parts are stored as part_type Material. That name is not
    // a catalog on the Parts screen, so the old preference filter returns nothing.
    // Proposal Find part does not pass a catalog list, which is catalogs null here.
    await q(
      `insert into parts (user_id, part_number, description, part_type, section, unit, uom, unit_cost, active, is_assembly)
       values ('doug', '00662-001', 'PUSHBUTTON BLACK', 'Material', 'Material', 'ea', 'ea', 18, true, false)`,
    );
    assert.deepEqual(await searchJobCatalog(q, ann, { query: "00662", catalogs: ["Electrical", "Panel"] }), []);
    const workbook = await searchJobCatalog(q, ann, { query: "00662", catalogs: null });
    assert.equal(workbook[0]?.partNumber, "00662-001");
    assert.equal(workbook[0]?.description, "PUSHBUTTON BLACK");
    assert.equal(workbook[0]?.unit, "ea");
    assert.equal(workbook[0]?.unitCost, 18);
  });

  it("manual, catalog and estimate lines keep their sources, and a move does not duplicate", async () => {
    const fresh = (await q<{ id: number }>(`insert into field_jobs (user_id, number, name) values ('doug', '2026-880001', 'Mix') returning id`))[0].id;
    const codeA = (await q<{ id: number }>(`insert into job_cost_codes (field_job_id, code, description) values ($1, '21-0500', 'Common') returning id`, [fresh]))[0].id;
    const codeB = (await q<{ id: number }>(`insert into job_cost_codes (field_job_id, code, description) values ($1, '26-0000', 'Electrical') returning id`, [fresh]))[0].id;
    await q(
      `insert into job_estimate_lines (field_job_id, line_no, section, part_number, description, qty, unit, unit_cost)
       values ($1, 1, 'Material', 'EST-1', 'From the bid', 4, 'ea', 3), ($1, 2, 'Material', 'EST-2', 'Also bid', 2, 'ea', 8)`,
      [fresh],
    );
    const lines = await estimateLinesWithCopies(q, ann, fresh);
    const [first, second] = lines;
    const moved = await copyFromEstimate(q, ann, fresh, [{ lineId: first.id, costCodeId: codeA }]);
    assert.deepEqual(moved.skipped, []);
    assert.equal(moved.ids.length, 1);

    const panel = (await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, part_type, section, unit, uom, unit_cost, active, is_assembly)
       values ('doug', 'PN-MIX', 'Panel board', 'Electrical', 'Electrical', 'ea', 'ea', 12.5, true, false) returning id`,
    ))[0].id;
    const picked = await addOffEstimate(q, ann, fresh, { partId: panel, description: "Panel board", qty: 4, unit: "ea", unitCost: 12.5, costCodeId: codeA }, { catalogs: ["Electrical"] });
    assert.equal(picked.ids.length, 1);
    const screw = (await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, part_type, section, unit, uom, unit_cost, active, is_assembly)
       values ('doug', 'PN-SCREW', 'Lag screw', 'Fasteners', 'Fasteners', 'ea', 'ea', 0.4, true, false) returning id`,
    ))[0].id;
    await assert.rejects(addOffEstimate(q, ann, fresh, { partId: screw, description: "Lag screw", qty: 1, costCodeId: codeA }, { catalogs: ["Electrical"] }), /selected catalogs/);
    const foreign = (await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, part_type, section, unit, uom, unit_cost, active, is_assembly)
       values ('zed', 'PN-MIX', 'Panel board foreign', 'Electrical', 'Electrical', 'ea', 'ea', 99, true, false) returning id`,
    ))[0].id;
    await assert.rejects(addOffEstimate(q, ann, fresh, { partId: foreign, description: "Panel board foreign", qty: 1, costCodeId: codeA }, { catalogs: null }), /not on this shop/);

    const typed = await addOffEstimate(q, ann, fresh, { partNumber: "UNIQUE-9", description: "Field-built bracket", qty: 2, unit: "ea", unitCost: 6, costCodeId: codeB });
    assert.equal(typed.ids.length, 1);

    let mats = await listMaterials(q, ann, fresh);
    assert.deepEqual(mats.map((m) => [m.partNumber, materialSourceLabel(m), m.costCodeId]), [
      ["EST-1", "Est line 1", codeA],
      ["PN-MIX", "Electrical", codeA],
      ["UNIQUE-9", "Manual", codeB],
    ]);
    const catalogLine = mats.find((m) => m.partNumber === "PN-MIX")!;
    assert.equal(catalogLine.description, "Panel board");
    assert.equal(catalogLine.unit, "ea");
    assert.equal(catalogLine.unitCost, 12.5);
    assert.equal(catalogLine.qty, 4);
    assert.equal(lastUsedCostCodeId(mats), codeB);

    const again = await copyFromEstimate(q, ann, fresh, [{ lineId: first.id, costCodeId: codeA }]);
    assert.deepEqual(again.ids, []);
    assert.deepEqual(again.skipped, [1]);
    const moveAll = await copyFromEstimate(q, ann, fresh, lines.map((l) => ({ lineId: l.id, costCodeId: codeA })));
    assert.deepEqual(moveAll.skipped, [1]);
    assert.equal(moveAll.ids.length, 1);
    const moveAllAgain = await copyFromEstimate(q, ann, fresh, lines.map((l) => ({ lineId: l.id, costCodeId: codeA })));
    assert.deepEqual(moveAllAgain.ids, []);
    assert.deepEqual(moveAllAgain.skipped, [1, 2]);
    mats = await listMaterials(q, ann, fresh);
    assert.equal(mats.filter((m) => m.sourceLineNo === 1).length, 1);
    assert.equal(mats.filter((m) => m.sourceLineNo === 2).length, 1);
    assert.deepEqual(mats.map((m) => materialSourceLabel(m)), ["Est line 1", "Electrical", "Manual", "Est line 2"]);

    const push = (await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, part_type, section, unit, uom, unit_cost, active, is_assembly)
       values ('doug', '00662-002', 'PUSHBUTTON BLACK', 'Material', 'Material', 'ea', 'ea', 18, true, false) returning id`,
    ))[0].id;
    const fromWorkbook = await addOffEstimate(q, ann, fresh, { partId: push, description: "PUSHBUTTON BLACK", qty: 2, unit: "ea", unitCost: 18, costCodeId: codeA });
    assert.equal(fromWorkbook.ids.length, 1);
    const pushRow = (await listMaterials(q, ann, fresh)).find((m) => m.partNumber === "00662-002");
    assert.equal(pushRow?.description, "PUSHBUTTON BLACK");
    assert.equal(pushRow?.sourceCatalog, "Material");
    assert.equal(pushRow?.unit, "ea");
    assert.equal(pushRow?.qty, 2);
    assert.equal(pushRow?.unitCost, 18);
  });

  it("requests estimate-sourced drafts even when ids arrive as strings, and still rejects a foreign id", async () => {
    const { seedEstimateLines } = await import("./job-materials-core.ts");
    const snap = JSON.stringify({ items: [
      { section: "Material", partNumber: "BRK-20", description: "Breaker 20A", qty: 4, unit: "ea", unitCost: 12 },
      { section: "Material", partNumber: "W-12", description: "Wire 12ga", qty: 10, unit: "ft", unitCost: 0.5 },
      { section: "Labor", partNumber: "", description: "Install", qty: 8, unit: "hr", unitCost: 80 },
    ] });
    const fresh = (await q<{ id: number }>(
      `insert into field_jobs (user_id, number, name, snapshot) values ('doug', '2026-000940', 'Gear', $1) returning id`,
      [snap],
    ))[0].id;
    assert.equal(await seedEstimateLines(q, fresh, null), 3);
    const code = (await q<{ id: number }>(
      `insert into job_cost_codes (field_job_id, code, description) values ($1, '40-9400', 'Distribution') returning id`,
      [fresh],
    ))[0].id;
    const tbd = (await q<{ id: number }>(
      `insert into job_cost_codes (field_job_id, code, description, is_default) values ($1, 'TBD', 'Unassigned', true) returning id`,
      [fresh],
    ))[0].id;
    const lines = await estimateLinesWithCopies(q, ann, fresh);
    const copied = await copyFromEstimate(q, ann, fresh, lines.map((l) => ({ lineId: l.id, costCodeId: code })));
    assert.equal(copied.warnings.length, 1, "labor still warns; the estimate quantity does not");
    assert.match(copied.warnings[0], /Labor/);
    const added = await addOffEstimate(q, ann, fresh, {
      partNumber: "00580-032", description: "Field part", qty: 1, unit: "ea", unitCost: 3, costCodeId: code,
    });
    assert.deepEqual(added.warnings, []);
    let mats = await listMaterials(q, ann, fresh);
    assert.equal(mats.length, new Set(mats.map((m) => m.id)).size);
    const estimateSourced = mats.filter((m) => m.sourceLineNo != null && m.sourceSection !== "Labor");
    assert.deepEqual(estimateSourced.map((m) => m.sourceLineNo), [1, 2]);
    assert.ok(estimateSourced.every((m) => m.status === "draft" && m.costCode === "40-9400"));
    const labor = mats.find((m) => m.sourceSection === "Labor")!;
    const off = mats.find((m) => m.partNumber === "00580-032")!;
    await assert.rejects(createRequest(q, outsider, fresh, estimateSourced.map((m) => m.id)), /not on this shop/);
    assert.equal(materialSelectable(labor), true, "an unrequested line stays selectable even when its section is Labor");
    const onTbd = await addOffEstimate(q, ann, fresh, { description: "Loose", qty: 1, costCodeId: tbd });
    await assert.rejects(createRequest(q, ann, fresh, [String(onTbd.ids[0])]), /not TBD/);

    const req = await createRequest(q, ann, fresh, estimateSourced.map((m) => String(m.id)));
    mats = await listMaterials(q, ann, fresh);
    for (const m of estimateSourced) {
      const row = mats.find((x) => x.id === m.id)!;
      assert.equal(row.status, "requested");
      assert.equal(row.requestId, req);
    }
    assert.equal(mats.find((m) => m.id === off.id)!.status, "draft");
    assert.equal(mats.find((m) => m.id === labor.id)!.status, "draft");
    assert.equal(materialSelectable(mats.find((m) => m.id === labor.id)!), true);
    assert.ok(estimateSourced.every((m) => materialSelectable(mats.find((x) => x.id === m.id)!) === false));
    await assert.rejects(createRequest(q, ann, fresh, estimateSourced.map((m) => String(m.id))), /already on a request/);

    const reqOff = await createRequest(q, ann, fresh, [off.id, String(off.id)]);
    assert.equal((await listMaterials(q, ann, fresh)).find((m) => m.id === off.id)!.requestId, reqOff);

    const foreign = (await listMaterials(q, ann, job))[0];
    assert.ok(foreign && foreign.fieldJobId !== fresh);
    const kept = await addOffEstimate(q, ann, fresh, { description: "Stay draft", qty: 1, costCodeId: code });
    await assert.rejects(createRequest(q, ann, fresh, [String(foreign.id)]), /not on this job/);
    await assert.rejects(createRequest(q, ann, fresh, [kept.ids[0], foreign.id]), /not on this job/);
    await assert.rejects(createRequest(q, ann, fresh, [999_999_999]), /not on this job/);
    assert.equal((await listMaterials(q, ann, fresh)).find((m) => m.id === kept.ids[0])!.status, "draft");
  });
});

describe("job material selection", () => {
  it("selects every line that is not on a request, including a proposal section name", () => {
    assert.equal(materialSelectable({ status: "draft", sourceSection: "Material" }), true);
    assert.equal(materialSelectable({ status: "draft", sourceSection: "" }), true);
    assert.equal(materialSelectable({ status: "draft", sourceSection: "Labor" }), true);
    assert.equal(materialSelectable({ status: "draft", sourceSection: "Labour" }), true);
    assert.equal(materialSelectable({ status: "draft", sourceSection: "Control panel" }), true);
    assert.equal(materialSelectable({ status: "draft", sourceSection: "Equipment" }), true);
    assert.equal(materialSelectable({ status: "requested", sourceSection: "Material", requestId: 12 }), false);
    assert.equal(materialSelectable({ status: "approved", sourceSection: "Control panel", requestId: 4 }), false);
    assert.equal(materialStatusText({ status: "requested", requestId: 12 }), "Requested #12");
    assert.equal(materialStatusText({ status: "draft", requestId: null }), "Draft");
    const ids = [1, 2, 3];
    assert.equal(pickMark(ids, new Set()), "none");
    assert.equal(pickMark(ids, new Set([2])), "some");
    assert.equal(pickMark(ids, new Set([1, 2, 3])), "all");
    assert.equal(pickMark([], new Set([1])), "none");
    const on = applyPick(new Set([9]), [1, 2], true);
    assert.deepEqual([...on].sort((a, b) => a - b), [1, 2, 9]);
    const off = applyPick(on, [1, 9], false);
    assert.deepEqual([...off], [2]);
    const ui = readFileSync(join(import.meta.dirname, "../components/job-materials.tsx"), "utf8");
    assert.match(ui, /Select all job material/);
    assert.match(ui, /Select \$\{groupLabel\}/);
    assert.match(ui, />\s*Clear\s*</);
    assert.match(ui, /materialSelectable/);
    assert.match(ui, /indeterminate = mark === "some"/);
    assert.match(ui, /Request purchase/);
    assert.match(ui, /materialStatusText/);
    assert.match(ui, /whitespace-nowrap/);
    assert.match(ui, /ALREADY_REQUESTED_NOTE/);
    assert.match(ui, /Those estimate lines are already on the job/);
    const estimatePanel = ui.slice(ui.indexOf('visibleTab === "estimate"'), ui.indexOf('visibleTab === "material"'));
    assert.match(estimatePanel, /copyNote/);
    assert.doesNotMatch(ui.slice(ui.indexOf('visibleTab === "material"'), ui.indexOf('visibleTab === "requests"')), /copyNote/);
  });
});
