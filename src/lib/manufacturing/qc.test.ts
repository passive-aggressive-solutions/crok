/**
 * QC templates, the UL release gate, nonconformance, approvals, and step-up.
 * Time and payroll math are not part of this file.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { Approver } from "../approvals-core.ts";
import { approveItem } from "../approvals-core.ts";
import { APPROVAL_KINDS, approvalLinks, routedApproverIds } from "../approval-route-core.ts";
import type { Query } from "../approvals-settings.ts";
import { installFileScan } from "../file-scan.ts";
import { FEEDBACK_FILE_BYTES, FEEDBACK_FILE_MAX, FEEDBACK_FILE_TOTAL } from "../feedback-files-core.ts";
import { appendNcrQueue, addNcrVisit, askNcrClose, deleteNcrs, importNcrs, raiseNcr, setNcrDisposition } from "./ncr.ts";
import {
  QC_FILE_BYTES,
  QC_FILE_MAX,
  QC_FILE_TOTAL,
  UL_508A_FINAL,
  ncrMenu,
  parseNcrImport,
  parseQcImport,
  prepareQcFile,
  qcReleaseReasons,
  qcResultMark,
  qcTemplateMenu,
} from "./qc-core.ts";
import {
  addQcCheckFile,
  attachQcTemplate,
  deleteQcTemplates,
  importQcTemplates,
  listQcTemplates,
  listWorkOrderChecks,
  recordQcCheck,
  type StepGate,
} from "./qc.ts";
import { saveSccr, saveUlComponent, setUlAuthorized, setWorkOrderProgram, signUlCheck, ulReleaseMessages } from "./ul.ts";
import { ulReleaseReasons } from "./ul-core.ts";
import { appendWorkOrderQueue, createWorkOrder, releaseWorkOrder, saveReleaseSettings } from "./work-orders.ts";

const migration247 = readFileSync(new URL("../../../migrations/0247_work_orders.sql", import.meta.url), "utf8");
const migration248 = readFileSync(new URL("../../../migrations/0248_work_order_bom.sql", import.meta.url), "utf8");
const migration249 = readFileSync(new URL("../../../migrations/0249_work_order_routing.sql", import.meta.url), "utf8");
const migration250 = readFileSync(new URL("../../../migrations/0250_ul_program.sql", import.meta.url), "utf8");
const migration251 = readFileSync(new URL("../../../migrations/0251_qc_ncr.sql", import.meta.url), "utf8");
const down251 = readFileSync(new URL("../../../migrations/down/0251_qc_ncr.sql", import.meta.url), "utf8");

const PARENTS = `
  create table field_jobs (
    id serial primary key,
    shop_id text,
    number text not null default '',
    name text not null default ''
  );
  create table employees (
    id serial primary key,
    shop_id text,
    user_id text,
    name text,
    active boolean default true
  );
  create table time_segments (
    id serial primary key,
    user_id text not null,
    work_date date not null,
    hours double precision not null default 0,
    pay text not null default 'straight'
  );
  create table shop_mfa_step (
    id text primary key,
    user_id text not null,
    action text not null,
    scope text not null default '',
    method text not null,
    challenge_id text not null default '',
    expires_at timestamptz not null,
    used_at timestamptz,
    created_at timestamptz not null default now()
  );
`;

const openGate: StepGate = { userId: "mgr", grantId: "", env: { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" } };
const closedGate: StepGate = { userId: "mgr", grantId: "", env: { CROK_AUTH_MODE: "local" } };
const manager = { userId: "mgr", role: "Manufacturing Manager" };
const owner: Approver = { userId: "ada", shopId: "shop", role: "owner", isOwner: true, isDeveloper: false, isManager: true };
const raiser: Approver = { userId: "bea", shopId: "shop", role: "estimator", isOwner: false, isDeveloper: false, isManager: true };
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

async function openDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(PARENTS);
  await db.exec(migration247);
  await db.exec(migration248);
  await db.exec(migration249);
  await db.exec(migration250);
  await db.exec(migration251);
  const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  await q(`insert into employees (shop_id, user_id, name) values ('shop', 'mgr', 'Floor lead'), ('shop', 'signer', 'Panel tech'), ('shop', 'bea', 'Estimator')`);
  return { db, q };
}

async function stock(q: Query, woType: "ul" | "general", title: string, amount = 10) {
  return createWorkOrder(q, {
    shopId: "shop",
    userId: "mgr",
    title,
    woType,
    discipline: "electrical",
    kind: "stock",
    fieldJobId: null,
    projectId: null,
    amount,
  });
}

describe("QC rules", () => {
  it("marks results with a glyph label and keeps the shared file caps", () => {
    assert.equal(qcResultMark("pass").label, "Pass");
    assert.equal(qcResultMark("fail").tone, "danger");
    assert.equal(qcResultMark("na").label, "N/A");
    assert.equal(QC_FILE_MAX, FEEDBACK_FILE_MAX);
    assert.equal(QC_FILE_BYTES, FEEDBACK_FILE_BYTES);
    assert.equal(QC_FILE_TOTAL, FEEDBACK_FILE_TOTAL);
    assert.equal(qcTemplateMenu("view", "folder").some((item) => item.id === "new"), false);
    assert.equal(qcTemplateMenu("edit", "folder").some((item) => item.id === "import"), true);
    assert.equal(ncrMenu("none", "leaf").length, 0);
    assert.equal(ncrMenu("edit", "leaf").some((item) => item.id === "delete"), true);
    assert.equal(parseQcImport("template|Visual|general|no|no\nitem|Labels\n").error, null);
    assert.match(parseNcrImport("Loose lug | landed short | scrap").rows[0]?.disposition ?? "", /scrap/);
    assert.throws(() => prepareQcFile("a.png", new Uint8Array(), { count: 0, bytes: 0 }), /empty/);
    assert.throws(() => prepareQcFile("a.png", new Uint8Array(QC_FILE_BYTES + 1), { count: 0, bytes: 0 }), /8 MB/);
    assert.throws(() => prepareQcFile("a.png", png, { count: QC_FILE_MAX, bytes: 0 }), /3 files/);
    const reasons = qcReleaseReasons(true, [
      { label: "Nameplate", result: "pass", required: true, requireUlInspector: true, inspectorAuthorized: false },
    ]);
    assert.equal(reasons.some((line) => line.includes("not on this work order")), true);
    assert.equal(reasons.some((line) => line.includes("UL-authorized")), true);
    assert.equal(ulReleaseReasons({
      woType: "ul",
      programCode: "508A",
      programActive: true,
      lines: [{ partNumber: "CB-1", description: "Breaker" }],
      approvals: [{ partNumber: "CB-1", status: "approved" }],
      checks: [],
      sccrKa: 10,
      signoffs: [{ code: "release", authorized: true }],
      qc: [{ label: "Nameplate", result: "fail", required: true, requireUlInspector: true, inspectorAuthorized: true }],
      qcMissing: false,
    }).some((line) => line.includes("required QC")), true);
  });
});

describe("QC on a work order", () => {
  it("blocks a UL release until required checks pass with a UL-authorized inspector", async () => {
    const { q } = await openDb();
    const general = await stock(q, "general", "Spare");
    const releasedGeneral = await releaseWorkOrder(q, "shop", "mgr", general.id);
    assert.equal(releasedGeneral.status, "released");

    const order = await stock(q, "ul", "Panel");
    await assert.rejects(releaseWorkOrder(q, "shop", "mgr", order.id), /Required QC/);
    const seeded = await listQcTemplates(q, "shop", "mgr");
    assert.equal(seeded.filter((row) => row.kind === "ul_508a").length, 1);
    assert.equal(seeded[0]?.name, UL_508A_FINAL.name);
    const again = await listQcTemplates(q, "shop", "mgr");
    assert.equal(again.length, seeded.length);

    const programId = Number((await q<{ id: string }>(`select id from ul_programs where code = '508A'`))[0]?.id);
    await setWorkOrderProgram(q, "shop", order.id, programId);
    await q(
      `insert into work_order_bom_lines (shop_id, work_order_id, source, source_key, part_number, description, qty)
       values ('shop', $1, 'manual', 'line-1', 'CB-1', 'Breaker', 1)`,
      [order.id],
    );
    await saveUlComponent(q, "shop", "mgr", {
      id: null,
      programId,
      partNumber: "CB-1",
      description: "Breaker",
      manufacturer: "Shop line",
      fileRef: "E1",
      listingRef: "NKJH",
      notes: "",
      status: "approved",
    });
    await saveSccr(q, "shop", "mgr", order.id, {
      voltage: 480,
      availableKa: 65,
      mainKa: 22,
      mainPart: "Main",
      branchKa: 10,
      branchPart: "CB-1",
      letThroughKa: null,
      notes: "",
    });
    await setUlAuthorized(q, "shop", manager, "signer", true, "floor");
    await signUlCheck(q, "shop", "signer", order.id, "release", "");
    const still = await ulReleaseMessages(q, "shop", order.id);
    assert.equal(still.some((line) => line.includes("Required QC")), true);

    const step = await q<{ id: number }>(
      `insert into work_order_routing_steps (shop_id, work_order_id, step_no, title) values ('shop', $1, 1, 'Final') returning id`,
      [order.id],
    );
    const templateId = seeded.find((row) => row.kind === "ul_508a")!.id;
    const attached = await attachQcTemplate(q, "shop", "mgr", order.id, templateId, Number(step[0]!.id));
    assert.equal(attached.checks, UL_508A_FINAL.items.length);
    const checks = await listWorkOrderChecks(q, "shop", order.id);
    assert.equal(checks.every((row) => row.routingStepId === Number(step[0]!.id)), true);
    for (const check of checks) await recordQcCheck(q, "shop", "mgr", check.id, "pass", "");
    const unauthorized = await ulReleaseMessages(q, "shop", order.id);
    assert.equal(unauthorized.some((line) => line.includes("UL-authorized inspector")), true);
    for (const check of checks) await recordQcCheck(q, "shop", "signer", check.id, "pass", "seen");
    const ready = await ulReleaseMessages(q, "shop", order.id);
    assert.equal(ready.some((line) => /QC|inspector/i.test(line)), false);
    const released = await releaseWorkOrder(q, "shop", "mgr", order.id);
    assert.equal(released.status, "released");
    assert.equal(released.number, "UL-000001");

    const hours = await q<{ hours: number; pay: string }>(
      `insert into time_segments (user_id, work_date, hours, pay) values ('mgr', '2026-10-12', 8, 'straight') returning hours, pay`,
    );
    assert.equal(Number(hours[0]?.hours), 8);
    assert.equal(hours[0]?.pay, "straight");
  });

  it("raises a report from a failed check, logs a visit, and closes on sign-off", async () => {
    const { q } = await openDb();
    const order = await stock(q, "general", "Box");
    const templates = await listQcTemplates(q, "shop", "bea");
    const templateId = templates.find((row) => row.kind === "ul_508a")!.id;
    await attachQcTemplate(q, "shop", "bea", order.id, templateId, null);
    const check = (await listWorkOrderChecks(q, "shop", order.id))[0]!;
    await recordQcCheck(q, "shop", "bea", check.id, "fail", "lug loose");
    await assert.rejects(
      raiseNcr(q, { shopId: "shop", userId: "bea", title: "Too soon", description: "", workOrderId: order.id, qcCheckId: check.id + 999 }),
      /not found/,
    );
    const opened = await raiseNcr(q, {
      shopId: "shop",
      userId: "bea",
      title: check.label,
      description: "lug loose",
      workOrderId: order.id,
      qcCheckId: check.id,
    });
    assert.match(opened.number, /^NCR-000001$/);
    await assert.rejects(askNcrClose(q, "shop", "bea", opened.id, "ready to close"), /disposition/);
    const dispositioned = await setNcrDisposition(q, "shop", "bea", opened.id, "rework", "Replace the lug");
    assert.equal(dispositioned.status, "dispositioned");
    assert.equal(dispositioned.disposition, "rework");
    const visit = await addNcrVisit(q, "shop", "bea", opened.id, "Lug replaced and torqued");
    assert.equal(visit.visitedBy, "bea");
    const waiting = await askNcrClose(q, "shop", "bea", opened.id, "Ready for sign-off");
    assert.equal(waiting.approvalStatus, "pending");
    assert.equal(waiting.status, "dispositioned");
    const queued = await appendNcrQueue(q, owner, [], "pending");
    assert.equal(queued[0]?.kind, "ncr");
    assert.equal(queued[0]?.ref.kind, "ncr");
    assert.equal(queued[0]?.canApprove, true);
    const blocked = await appendNcrQueue(q, raiser, [], "pending");
    assert.equal(blocked[0]?.canApprove, false);
    await assert.rejects(approveItem(q, raiser, { kind: "ncr", id: opened.id }), /cannot approve/);
    await approveItem(q, owner, { kind: "ncr", id: opened.id });
    const closed = await q<{ status: string; approval_status: string; closed_by: string }>(
      `select status, approval_status, closed_by from ncrs where id = $1`,
      [opened.id],
    );
    assert.equal(closed[0]?.status, "closed");
    assert.equal(closed[0]?.approval_status, "approved");
    assert.equal(closed[0]?.closed_by, "ada");
    await assert.rejects(addNcrVisit(q, "shop", "bea", opened.id, "Too late"), /closed/);
  });

  it("puts work order release and NCR close-out on the approvals chain", async () => {
    assert.equal(APPROVAL_KINDS.includes("work_order"), true);
    assert.equal(APPROVAL_KINDS.includes("ncr"), true);
    assert.match(approvalLinks({ kind: "work_order", id: 3 }).href, /tab=shop/);
    assert.match(approvalLinks({ kind: "ncr", id: 4 }).copyHref, /kind=ncr/);
    const routed = routedApproverIds({
      kind: "work_order",
      people: [
        { userId: "bea", role: "estimator", active: true, email: "bea@shop.test", isOwner: false, isDeveloper: false, isManager: true },
        { userId: "ada", role: "owner", active: true, email: "ada@shop.test", isOwner: true, isDeveloper: false, isManager: true },
      ],
      subjectUserId: "bea",
      amount: 250,
      levels: [],
      legacyLevels: false,
      bands: [],
      signoffOn: false,
    });
    assert.deepEqual(routed, ["ada"]);

    const { q } = await openDb();
    await saveReleaseSettings(q, "shop", "ada", { releaseApproval: true, releaseThreshold: 100 });
    const order = await createWorkOrder(q, {
      shopId: "shop",
      userId: "bea",
      title: "Panel",
      woType: "general",
      discipline: "electrical",
      kind: "stock",
      fieldJobId: null,
      projectId: null,
      amount: 250,
    });
    const waiting = await releaseWorkOrder(q, "shop", "bea", order.id);
    assert.equal(waiting.pending, true);
    const queue = await appendWorkOrderQueue(q, owner, [], "pending");
    assert.equal(queue[0]?.kind, "work_order");
    assert.equal(queue[0]?.ref.kind, "work_order");
    assert.equal(queue[0]?.canApprove, true);
    const own = await appendWorkOrderQueue(q, { ...owner, userId: "bea", isOwner: false, role: "estimator" }, [], "pending");
    assert.equal(own[0]?.canApprove, false);
  });

  it("asks for step-up on import and bulk delete, and scans a file before storing it", async () => {
    const { q } = await openDb();
    const text = "template|Visual|general|no|no\nitem|Labels readable\nitem|Doors close\n";
    await assert.rejects(importQcTemplates(q, "shop", "mgr", text, closedGate), /Confirm with your sign-in method/);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from qc_templates where kind = 'general'`))[0]?.n, 0);
    const imported = await importQcTemplates(q, "shop", "mgr", text, openGate);
    assert.equal(imported.templates, 1);
    assert.equal(imported.checks, 2);
    const ids = (await q<{ id: number }>(`select id from qc_templates where kind = 'general'`)).map((row) => Number(row.id));
    await assert.rejects(deleteQcTemplates(q, "shop", ids, closedGate, true), /Confirm with your sign-in method/);
    const one = await deleteQcTemplates(q, "shop", ids, closedGate, false);
    assert.equal(one.deleted, 1);

    await assert.rejects(importNcrs(q, "shop", "mgr", "Bent cover | door hit | repair", closedGate), /Confirm with your sign-in method/);
    const reports = await importNcrs(q, "shop", "mgr", "Bent cover | door hit | repair\nMissing screw | bag short |", openGate);
    assert.equal(reports.reports, 2);
    const ncrIds = (await q<{ id: number }>(`select id from ncrs`)).map((row) => Number(row.id));
    await assert.rejects(deleteNcrs(q, "shop", ncrIds, closedGate, true), /Confirm with your sign-in method/);
    assert.equal((await deleteNcrs(q, "shop", [ncrIds[0]!], closedGate, false)).deleted, 1);

    const order = await stock(q, "general", "Cover");
    const templates = await listQcTemplates(q, "shop", "mgr");
    await attachQcTemplate(q, "shop", "mgr", order.id, templates.find((row) => row.kind === "ul_508a")!.id, null);
    const checkId = (await listWorkOrderChecks(q, "shop", order.id))[0]!.id;
    installFileScan(async () => "clean");
    try {
      for (let n = 0; n < QC_FILE_MAX; n += 1) {
        await addQcCheckFile(q, "shop", "mgr", checkId, `shot-${n}.png`, png);
      }
      await assert.rejects(addQcCheckFile(q, "shop", "mgr", checkId, "shot-extra.png", png), /3 files/);
      assert.equal(Number((await q<{ n: number }>(`select count(*)::int as n from qc_check_files`))[0]?.n), QC_FILE_MAX);
      await assert.rejects(addQcCheckFile(q, "shop", "mgr", checkId, "big.png", new Uint8Array(QC_FILE_BYTES + 1)), /8 MB/);
    } finally {
      installFileScan(null);
    }
    installFileScan(async () => "infected");
    try {
      const other = (await listWorkOrderChecks(q, "shop", order.id))[1]!;
      await assert.rejects(addQcCheckFile(q, "shop", "mgr", other.id, "bad.png", png), /rejected/);
      assert.equal(Number((await q<{ n: number }>(`select count(*)::int as n from qc_check_files where check_id = $1`, [other.id]))[0]?.n), 0);
    } finally {
      installFileScan(null);
    }
  });

  it("drops the QC tables in the down file and keeps the screens behind sign-in", async () => {
    const { db, q } = await openDb();
    await db.exec(down251);
    await assert.rejects(q(`select id from qc_templates`), /does not exist/);
    await assert.rejects(q(`select id from ncrs`), /does not exist/);
    const orders = await q<{ id: number }>(`select id from work_orders`);
    assert.equal(orders.length, 0);
    await db.exec(migration251);
    assert.equal((await q<{ id: number }>(`select id from qc_templates`)).length, 0);
    const ui = readFileSync(new URL("../../components/qc-desk.tsx", import.meta.url), "utf8");
    assert.match(ui, /from "@\/components\/ui\/tree"/);
    assert.match(ui, /ContextMenu/);
    assert.match(ui, /role="tablist"/);
    assert.match(ui, /StatusDot/);
    assert.match(ui, /StepUpButton/);
    assert.match(ui, /data-testid="qc-template-editor"/);
    assert.match(ui, /data-testid="wo-qc-checks"/);
    assert.match(ui, /data-testid="ncr-editor"/);
    assert.doesNotMatch(ui, /\b(?:text|bg|border)-(?:red|green|amber|brown|emerald|lime|rose|yellow|orange)-\d/);
    assert.doesNotMatch(ui, /UTC/);
    const api = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
    const slice = api.slice(api.indexOf("export const listQcTemplatesFile"), api.indexOf("export const listNcrsFile"));
    assert.match(slice, /authMiddleware/);
    assert.match(slice, /MODULE_NOT_FOUND/);
    assert.match(slice, /requireCleanUpload|addQcCheckFile/);
    assert.match(readFileSync(new URL("./qc.ts", import.meta.url), "utf8"), /requireCleanUpload/);
    assert.doesNotMatch(`${migration251}\n${readFileSync(new URL("./qc.ts", import.meta.url), "utf8")}\n${readFileSync(new URL("./ncr.ts", import.meta.url), "utf8")}`, /time_segments/);
    assert.match(migration251, /0156 is reserved/);
    assert.match(migration251, /0178 is unused/);
    assert.match(migration251, /Medium risk/);
    assert.doesNotMatch(`${migration251}\n${down251}`, /Doug|BOSS/i);
    const registry = readFileSync(new URL("../company-archive-registry.ts", import.meta.url), "utf8");
    for (const table of ["qc_templates", "qc_template_items", "qc_checks", "qc_check_files", "ncrs", "ncr_visits", "ncr_events", "ncr_pools"]) {
      assert.match(registry, new RegExp(`"${table}"`));
    }
    assert.match(registry, /qc_check_files", "manufacture", \[bytea\("data"\)\]/);
    assert.match(readFileSync(new URL("../../components/work-order-desk.tsx", import.meta.url), "utf8"), /data-help="manufacture-quality"/);
  });
});
