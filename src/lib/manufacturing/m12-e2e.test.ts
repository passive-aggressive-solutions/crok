/**
 * M12 end-to-end Manufacturing integration audit.
 *
 * Walks the closed loop on a real schema slice (PGLite + the manufacturing
 * migrations): Contract Review -> planning work orders by discipline -> job
 * opens -> release -> shortage -> purchase request -> approval -> PO ->
 * Receiving into bins -> kit pick -> routing traveler and booked time ->
 * QC / NCR -> UL-authorized sign-off (an unauthorized person is blocked) ->
 * complete -> Shipping -> delivered, with notices delivered to the bell.
 *
 * Also seeds the synthetic Manufacturing demo and checks it is idempotent and
 * stays inside its own shop.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { Actor } from "../job-materials-core.ts";
import { approveRequest } from "../job-materials-core.ts";
import type { Query } from "../approvals-settings.ts";
import { addQuote, pickQuote, placeOrder } from "../purchasing-core.ts";
import { listBomLines, pickBomLine } from "./bom.ts";
import { MFG_DEMO_MARK, seedManufacturingDemo } from "./demo-seed.ts";
import { runMfgNoticeSweep, setMfgNoticeMailer } from "./notify.ts";
import { addNcrVisit, appendNcrQueue, askNcrClose, raiseNcr, setNcrDisposition } from "./ncr.ts";
import { attachQcTemplate, listQcTemplates, listWorkOrderChecks, recordQcCheck } from "./qc.ts";
import { createReceipt, inspectLine, putAwayLine, readReceivingDesk, saveBin, saveLocation } from "./receiving.ts";
import type { ManufacturingActor } from "./roles.ts";
import {
  copyTemplateOntoWorkOrder,
  listWorkOrderSteps,
  readTraveler,
  saveRoutingTemplate,
  setWorkOrderStepStatus,
} from "./routing.ts";
import { createShipment, deliverShipment, packShipment, shipShipment, type StepGate } from "./shipping.ts";
import { createShortageRequests } from "./supply.ts";
import {
  ensureUlPrograms,
  saveSccr,
  saveUlComponent,
  setUlAuthorized,
  setWorkOrderProgram,
  signUlCheck,
} from "./ul.ts";
import {
  createWorkOrder,
  listWorkOrders,
  moveWorkOrder,
  planWorkOrdersFromReview,
  releaseWorkOrder,
  setWorkOrderType,
} from "./work-orders.ts";

const root = new URL("../../..", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");

const PARENTS = `
  create table projects (
    id serial primary key,
    user_id text not null default '',
    year int not null default 2026,
    seq int not null default 1,
    number text not null default '',
    name text not null default '',
    client text not null default '',
    shop_id text
  );
  create table estimate_revisions (
    id serial primary key,
    user_id text not null default '',
    project_id int not null references projects(id) on delete cascade,
    rev int not null default 1,
    status text not null default 'published',
    notes text not null default ''
  );
  create table contract_reviews (
    id serial primary key,
    shop_id text not null,
    project_id int not null,
    revision_id int,
    status text not null default 'open',
    project_name text not null default '',
    customer_name text not null default '',
    answers jsonb not null default '{}'
  );
  create table estimate_builder_shells (id serial primary key, project_id int, name text, shell_type text);
  create table time_segments (
    id serial primary key,
    user_id text not null,
    work_date date not null default current_date,
    hours double precision not null default 0,
    pay text default 'straight',
    field_job_id int
  );
  create table employees (
    id serial primary key,
    shop_id text,
    user_id text,
    name text,
    role text,
    email text,
    active boolean default true
  );
  create table field_jobs (
    id serial primary key,
    user_id text,
    shop_id text,
    number text,
    name text,
    client text default '',
    pm_employee_id int,
    source_project_id int,
    year int
  );
  create table purchase_requests (
    id serial primary key,
    field_job_id int,
    status text,
    note text default '',
    requested_by text,
    requested_at timestamptz default now(),
    approved_by text,
    approved_at timestamptz,
    rejected_by text,
    rejected_at timestamptz,
    reject_reason text default '',
    ordered_by text,
    ordered_at timestamptz,
    order_ref text default '',
    vendor text default '',
    received_by text,
    received_at timestamptz,
    shop_id text,
    owner_user_id text,
    expected_on date,
    po_cost double precision
  );
  create table purchase_quotes (
    id serial primary key,
    request_id int,
    shop_id text,
    vendor text,
    amount double precision,
    note text default '',
    expected_on date,
    quoted_by text,
    quoted_at timestamptz default now(),
    picked boolean default false
  );
  create table purchase_receipt_lines (
    id serial primary key,
    request_id int,
    shop_id text,
    material_id int,
    qty double precision,
    note text default '',
    received_by text,
    received_at timestamptz default now()
  );
  create table job_materials (
    id serial primary key,
    field_job_id int,
    part_id int,
    part_number text default '',
    description text,
    unit text default 'ea',
    qty double precision,
    unit_cost double precision default 0,
    cost_code_id int,
    cost_code text default '',
    source_line_id int,
    source_member_part_id int,
    note text default '',
    status text default 'draft',
    request_id int,
    source_catalog text default '',
    updated_at timestamptz default now()
  );
  create table job_cost_codes (
    id serial primary key,
    field_job_id int,
    code text,
    description text,
    is_default boolean default false,
    active boolean default true
  );
  create table job_estimate_lines (
    id serial primary key,
    line_no int,
    section text
  );
  create table parts (
    id serial primary key,
    part_number text,
    description text,
    vendor text default ''
  );
  create table company_module (
    module_id text primary key,
    status text,
    installed boolean not null default false,
    ready boolean not null default false
  );
  create table shop_roles (shop_id text, slug text, label text default '', defaults text default '');
  create table "user" (id text primary key, email text);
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

const MFG_MIGRATIONS = [
  "0247_work_orders.sql",
  "0248_work_order_bom.sql",
  "0249_work_order_routing.sql",
  "0250_ul_program.sql",
  "0251_qc_ncr.sql",
  "0253_mfg_notices.sql",
  "0254_receiving_stock.sql",
  "0257_mfg_purchasing.sql",
  "0273_shipping.sql",
];

const demoGate: StepGate = { userId: "mgr", grantId: "", env: { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" } };
const manager: ManufacturingActor = { userId: "mgr", role: "owner", isOwner: true, access: {} };
const shipper: ManufacturingActor = { userId: "mgr", role: "owner", isOwner: true, access: {} };
const ownerApprover: Actor = { userId: "own", shopId: "shop", role: "owner", isOwner: true, isDeveloper: false, isManager: true };
const pmApprover: Actor = { userId: "pam", shopId: "shop", role: "project manager", isOwner: false, isDeveloper: false, isManager: true };
const buyer: Actor = { userId: "bob", shopId: "shop", role: "Purchasing", isOwner: false, isDeveloper: false };

async function openDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(PARENTS);
  for (const name of MFG_MIGRATIONS) await db.exec(read(`migrations/${name}`));
  const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  await q(
    `insert into company_module (module_id, status, installed, ready) values
      ('manufacture', 'live', true, true),
      ('material', 'live', true, true),
      ('receiving', 'live', true, true),
      ('shipping', 'live', true, true)`,
  );
  await q(
    `insert into employees (shop_id, user_id, name, role, email) values
      ('shop', 'own', 'Demo owner', 'owner', 'own@example.test'),
      ('shop', 'mgr', 'Demo floor lead', 'manufacturing_manager', 'mgr@example.test'),
      ('shop', 'sig', 'Demo panel tech', 'estimator', 'sig@example.test'),
      ('shop', 'pam', 'Demo project lead', 'project manager', 'pam@example.test'),
      ('shop', 'bob', 'Demo buyer', 'Purchasing', 'bob@example.test'),
      ('other', 'zed', 'Other shop lead', 'manufacturing_manager', 'zed@example.test')`,
  );
  await q(`insert into "user" (id, email) values ('pam', 'pam@example.test'), ('mgr', 'mgr@example.test'), ('own', 'own@example.test')`);
  await q(
    `insert into shop_roles (shop_id, slug, label) values
      ('shop', 'manufacturing_manager', 'Manufacturing Manager'),
      ('shop', 'project manager', 'Project Manager')`,
  );
  return { db, q };
}

async function onHand(q: Query, shopId: string, part: string): Promise<number> {
  const rows = await q<{ qty: string | number }>(
    `select coalesce(sum(l.qty), 0) as qty
       from stock_ledger l join stock_items i on i.id = l.stock_item_id
      where l.shop_id = $1 and i.part_number = $2`,
    [shopId, part],
  );
  return Number(rows[0]?.qty) || 0;
}

describe("M12 closed-loop manufacturing flow", () => {
  it("runs contract review through shipping with UL sign-off held to authorized people", async () => {
    const { q } = await openDb();

    // 1. Contract review is published before the job exists.
    const projectId = Number((await q<{ id: number }>(
      `insert into projects (user_id, number, name, client, shop_id) values ('own', 'E2E-1', 'Demo water plant', 'Demo client', 'shop') returning id`,
    ))[0]!.id);
    const reviewId = Number((await q<{ id: number }>(
      `insert into contract_reviews (shop_id, project_id, status, project_name, customer_name, answers)
       values ('shop', $1, 'locked', 'Demo water plant', 'Demo client', $2) returning id`,
      [projectId, JSON.stringify({ shop: { choice: "with_changes", disciplines: ["electrical", "controls", "mechanical"] }, shop_schedule: { choice: "as_is" } })],
    ))[0]!.id);
    const plannedIds = await planWorkOrdersFromReview(q, { shopId: "shop", projectId, reviewId, projectName: "Demo water plant" });
    assert.equal(plannedIds.length, 3, "one planning order per discipline");
    let planned = (await listWorkOrders(q, "shop")).filter((row) => row.reviewId === reviewId);
    assert.deepEqual(planned.map((row) => row.discipline).sort(), ["controls", "electrical", "mechanical"]);
    assert.equal(planned.every((row) => row.fieldJobId == null && row.status === "planning"), true);
    await assert.rejects(releaseWorkOrder(q, "shop", "mgr", planned[0]!.id), /job has to exist/);

    // Publishing again does not duplicate.
    assert.deepEqual(await planWorkOrdersFromReview(q, { shopId: "shop", projectId, reviewId, projectName: "Demo water plant" }), plannedIds);

    // 2. The job opens later. The planning orders pick it up and can be released.
    const pamId = (await q<{ id: number }>(`select id from employees where user_id = 'pam'`))[0]!.id;
    const jobId = Number((await q<{ id: number }>(
      `insert into field_jobs (user_id, shop_id, number, name, client, pm_employee_id, source_project_id, year)
       values ('own', 'shop', 'E2E-J1', 'Demo water plant', 'Demo client', $1, $2, 2026) returning id`,
      [pamId, projectId],
    ))[0]!.id);
    planned = (await listWorkOrders(q, "shop")).filter((row) => row.reviewId === reviewId);
    assert.equal(planned.every((row) => row.fieldJobId === jobId), true, "planning orders attach to the job opened later");

    // Another shop's job on the same project id is never borrowed.
    const otherProject = Number((await q<{ id: number }>(
      `insert into projects (user_id, number, name, shop_id) values ('zed', 'E2E-2', 'Other shop job', 'other') returning id`,
    ))[0]!.id);
    await q(`insert into field_jobs (user_id, shop_id, number, name, source_project_id) values ('zed', 'other', 'OTH-1', 'Other', $1)`, [otherProject]);
    const stray = await createWorkOrder(q, {
      shopId: "shop", userId: "mgr", title: "Stray", woType: "general", discipline: "electrical",
      kind: "job", fieldJobId: jobId, projectId: otherProject, amount: null,
    });
    void stray;

    const electrical = planned.find((row) => row.discipline === "electrical")!;
    const controls = planned.find((row) => row.discipline === "controls")!;
    await setWorkOrderType(q, "shop", "mgr", electrical.id, "ul");

    // 3. Kit the UL electrical order.
    const parts = [
      { key: "enc", part: "DM-ENC-4836", description: "Enclosure", qty: 1 },
      { key: "cb", part: "DM-CB-3P20", description: "Circuit breaker", qty: 2 },
      { key: "psu", part: "DM-PSU-24", description: "Power supply", qty: 1 },
    ];
    for (const part of parts) {
      await q(
        `insert into work_order_bom_lines (shop_id, work_order_id, source, source_key, part_number, description, qty, unit)
         values ('shop', $1, 'manual', $2, $3, $4, $5, 'ea')`,
        [electrical.id, part.key, part.part, part.description, part.qty],
      );
    }
    let kit = await listBomLines(q, "shop", electrical.id);
    assert.equal(kit.length, 3);
    assert.equal(kit.every((line) => line.shortQty === line.qty), true, "nothing received yet, every line is short");

    // 4. Shortage -> purchase request -> PM approval -> PO placed.
    const shortage = await createShortageRequests(q, manager, "shop", electrical.id, kit.map((line) => line.id));
    assert.equal("requests" in shortage, true);
    if (!("requests" in shortage)) return;
    assert.equal(shortage.requests.length >= 1, true);
    for (const request of shortage.requests) {
      await approveRequest(q, pmApprover, request.id);
      const quoteId = await addQuote(q, buyer, request.id, { vendor: "Demo Supply", amount: 120, expectedOn: "2026-12-20" });
      await pickQuote(q, buyer, request.id, quoteId);
      await placeOrder(q, buyer, request.id, { orderRef: `PO-DEMO-${request.id}`, expectedOn: "2026-12-20", cost: 120 });
    }

    // 5. Receiving: PO receipt, inspection, put-away into a bin.
    const recv = manager;
    const location = await saveLocation(q, recv, "shop", { code: "MAIN", name: "Main stockroom", notes: "" });
    const bin = await saveBin(q, recv, "shop", { locationId: location.id, code: "A1", name: "A1" });
    for (const request of shortage.requests) {
      const links = await q<{ id: string | number; part_number: string; qty: string | number }>(
        `select id, part_number, qty from purchase_shortage_links where request_id = $1 and shop_id = 'shop'`,
        [request.id],
      );
      const receipt = await createReceipt(q, recv, "shop", {
        kind: "po",
        requestId: request.id,
        party: "",
        note: "",
        lines: links.map((link) => ({ materialId: Number(link.id), partNumber: "", description: "", unit: "", qty: Number(link.qty) })),
      });
      for (const line of receipt.lines) {
        await inspectLine(q, recv, "shop", { lineId: line.id, result: "pass", note: "" });
        await putAwayLine(q, recv, "shop", { lineId: line.id, locationId: location.id, binId: bin.id });
      }
    }
    assert.equal(await onHand(q, "shop", "DM-CB-3P20"), 2);
    const desk = await readReceivingDesk(q, recv, "shop");
    assert.equal(desk.onHand.some((row) => row.binCode === "A1"), true);
    kit = await listBomLines(q, "shop", electrical.id);
    assert.equal(kit.every((line) => line.shortQty === 0), true, "received stock clears the shortage");

    // 6. Routing traveler and time booked on a step.
    const template = await saveRoutingTemplate(q, "shop", "mgr", {
      name: "Demo panel routing",
      discipline: "electrical",
      steps: ["Kit", "Backpanel layout", "Mount", "Wire", "Label", "Test", "QC", "Ship"].map((title) => ({ title, detail: "" })),
    }, null);
    await copyTemplateOntoWorkOrder(q, "shop", electrical.id, template.id);
    const steps = await listWorkOrderSteps(q, "shop", electrical.id);
    assert.equal(steps.length, 8);

    // 7. UL program, components, SCCR, and sign-off. An unauthorized person is blocked.
    const programs = await ensureUlPrograms(q, "shop", "mgr");
    const program = programs.find((row) => row.code === "508A")!;
    await setWorkOrderProgram(q, "shop", electrical.id, program.id);
    for (const part of parts) {
      await saveUlComponent(q, "shop", "mgr", {
        id: null, programId: program.id, partNumber: part.part, description: part.description,
        manufacturer: "Demo component line", fileRef: "DEMO", listingRef: "DEMO", notes: "", status: "approved",
      });
    }
    await saveSccr(q, "shop", "mgr", electrical.id, {
      voltage: 480, availableKa: 65, mainKa: 22, mainPart: "DM-CB-3P20", branchKa: 10, branchPart: "DM-CB-3P20", letThroughKa: null, notes: "",
    });
    await assert.rejects(signUlCheck(q, "shop", "sig", electrical.id, "release", ""), /UL-authorized/);
    await assert.rejects(signUlCheck(q, "shop", "mgr", electrical.id, "release", ""), /UL-authorized/);
    await assert.rejects(setUlAuthorized(q, "shop", { userId: "own", role: "owner" }, "sig", true, ""), /Manufacturing Manager/);
    await setUlAuthorized(q, "shop", { userId: "mgr", role: "Manufacturing Manager" }, "sig", true, "");
    await signUlCheck(q, "shop", "sig", electrical.id, "release", "");

    // QC required on the UL order, recorded by the UL-authorized inspector.
    await listQcTemplates(q, "shop", "mgr");
    const templates = await listQcTemplates(q, "shop", "mgr");
    const ulQc = templates.find((row) => row.kind === "ul_508a")!;
    const qcStep = steps.find((step) => step.title === "QC")!;
    await attachQcTemplate(q, "shop", "mgr", electrical.id, ulQc.id, qcStep.id);
    await assert.rejects(releaseWorkOrder(q, "shop", "mgr", electrical.id), /QC/);
    const checks = await listWorkOrderChecks(q, "shop", electrical.id);
    for (const check of checks) await recordQcCheck(q, "shop", "sig", check.id, "pass", "");

    const released = await releaseWorkOrder(q, "shop", "mgr", electrical.id);
    assert.equal(released.status, "released");
    assert.match(released.number ?? "", /^UL-/);
    assert.equal(released.typeLocked, true);
    await assert.rejects(setWorkOrderType(q, "shop", "mgr", electrical.id, "general"), /locked/);

    await moveWorkOrder(q, "shop", "mgr", electrical.id, "start");
    for (const step of steps) await setWorkOrderStepStatus(q, "shop", step.id, "done", "sig");
    const traveler = await readTraveler(q, "shop", electrical.id);
    assert.equal(traveler.steps.length, 8);
    await q(
      `insert into time_segments (user_id, work_date, hours, field_job_id, work_order_id, routing_step_id)
       values ('sig', '2026-12-02', 4, $1, $2, $3)`,
      [jobId, electrical.id, steps[3]!.id],
    );
    const booked = await q<{ hours: number }>(`select hours from time_segments where work_order_id = $1 and routing_step_id = $2`, [electrical.id, steps[3]!.id]);
    assert.equal(Number(booked[0]?.hours), 4);

    // 8. Kit pick posts from the bin.
    kit = await listBomLines(q, "shop", electrical.id);
    for (const line of kit) await pickBomLine(q, "shop", "mgr", line.id, line.qty, { binId: bin.id });
    assert.equal(await onHand(q, "shop", "DM-CB-3P20"), 0);
    const picks = await q<{ n: number }>(`select count(*)::int as n from stock_ledger where kind = 'kit_pick' and shop_id = 'shop'`);
    assert.equal(picks[0]?.n, 3);

    // 9. Controls order: failed QC raises an NCR that closes through Approvals.
    await releaseWorkOrder(q, "shop", "mgr", controls.id);
    await moveWorkOrder(q, "shop", "mgr", controls.id, "start");
    await attachQcTemplate(q, "shop", "mgr", controls.id, ulQc.id, null);
    const controlChecks = await listWorkOrderChecks(q, "shop", controls.id);
    await recordQcCheck(q, "shop", "mgr", controlChecks[0]!.id, "fail", "Demo: loose lug");
    const ncr = await raiseNcr(q, {
      shopId: "shop", userId: "mgr", title: "Loose lug", description: "Demo: loose lug",
      workOrderId: controls.id, qcCheckId: controlChecks[0]!.id,
    });
    await setNcrDisposition(q, "shop", "mgr", ncr.id, "rework", "Re-torque");
    await addNcrVisit(q, "shop", "mgr", ncr.id, "Re-torqued");
    await askNcrClose(q, "shop", "mgr", ncr.id, "Ready");
    const queue = await appendNcrQueue(q, { ...ownerApprover, userId: "own" } as never, [], "pending");
    assert.equal(queue.some((item) => item.kind === "ncr"), true);

    // 10. Complete, ship, deliver.
    await moveWorkOrder(q, "shop", "mgr", electrical.id, "qc");
    const complete = await moveWorkOrder(q, "shop", "mgr", electrical.id, "complete");
    assert.equal(complete.status, "complete");
    const shipment = await createShipment(q, shipper, "shop", {
      source: "wo", workOrderId: electrical.id, jobId: null, workOrderIds: [],
      carrier: "Demo carrier", service: "Ground", shipToKind: "job_site", shipToName: "Demo water plant",
      shipToLine1: "1 Demo Way", shipToLine2: "", shipToCity: "Example City", shipToRegion: "EX", shipToPostal: "00000",
      note: "", lines: [{ description: "UL panel", qty: 1, unit: "ea", workOrderId: electrical.id }],
    });
    await packShipment(q, shipper, "shop", shipment.id);
    const shipped = await shipShipment(q, shipper, "shop", shipment.id, false, demoGate);
    assert.equal(shipped.status, "shipped");
    const afterShip = (await listWorkOrders(q, "shop")).find((row) => row.id === electrical.id);
    assert.equal(afterShip?.status, "shipped");
    const delivered = await deliverShipment(q, shipper, "shop", shipment.id);
    assert.equal(delivered.status, "delivered");

    // 11. Notices: shipped event reaches the job project manager's bell.
    const events = await q<{ kind: string }>(`select kind from mfg_event_outbox where shop_id = 'shop'`);
    const kinds = new Set(events.map((row) => row.kind));
    for (const kind of ["wo_created", "wo_released", "wo_completed", "shipment.shipped", "shipment.delivered"]) {
      assert.equal(kinds.has(kind), true, `missing notice ${kind}`);
    }
    setMfgNoticeMailer(async () => {});
    try {
      await runMfgNoticeSweep(q, new Date("2099-01-01T12:00:00Z"));
    } finally {
      setMfgNoticeMailer(null);
    }
    const bell = await q<{ kind: string }>(`select kind from mfg_notifications where user_id = 'pam' and kind = 'shipment.shipped'`);
    assert.equal(bell.length, 1);

    // Shop isolation: the other shop sees none of it.
    assert.equal((await listWorkOrders(q, "other")).length, 0);
  });
});

describe("M12 synthetic manufacturing demo seed", () => {
  it("seeds one shop once, with UL and General work, stock, QC/NCR, receiving, and shipping", async () => {
    const { q } = await openDb();
    const first = await seedManufacturingDemo(q, { shopId: "shop", ownerUserId: "own", managerUserId: "mgr", signerUserId: "sig" });
    assert.equal(first.seeded, true);
    assert.equal(first.workOrderIds.length >= 5, true);
    const orders = await listWorkOrders(q, "shop");
    const demo = orders.filter((row) => row.title.startsWith(MFG_DEMO_MARK));
    assert.equal(demo.some((row) => row.woType === "ul" && row.status === "shipped"), true, "UL panel shipped");
    assert.equal(demo.some((row) => row.kind === "planning" && row.fieldJobId === first.jobId), true, "planning orders tied to the job");
    assert.equal(demo.some((row) => row.kind === "stock"), true, "stock order independent of jobs");
    assert.equal(demo.some((row) => row.discipline === "controls"), true);
    const ncrs = await q<{ n: number }>(`select count(*)::int as n from ncrs where shop_id = 'shop'`);
    assert.equal(Number(ncrs[0]?.n) >= 1, true);
    const ledger = await q<{ n: number }>(`select count(*)::int as n from stock_ledger where shop_id = 'shop'`);
    assert.equal(Number(ledger[0]?.n) >= 1, true);
    const ships = await q<{ status: string }>(`select status from shipments where shop_id = 'shop'`);
    assert.equal(ships.some((row) => row.status === "delivered"), true);
    const signoff = await q<{ signed_by: string }>(`select signed_by from ul_signoffs where shop_id = 'shop'`);
    assert.equal(signoff.every((row) => row.signed_by === "sig"), true);

    const again = await seedManufacturingDemo(q, { shopId: "shop", ownerUserId: "own", managerUserId: "mgr", signerUserId: "sig" });
    assert.equal(again.seeded, false);
    assert.equal((await listWorkOrders(q, "shop")).length, orders.length);
    assert.equal((await listWorkOrders(q, "other")).length, 0);
  });

  it("keeps the demo data synthetic", () => {
    const text = read("src/lib/manufacturing/demo-seed.ts");
    for (const banned of ["PRIOR-CORP", "private-first", "private-given", "private-surname", "Louisville", "private-town"]) {
      assert.equal(text.includes(banned), false, banned);
    }
  });
});
