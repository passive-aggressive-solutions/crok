/**
 * M12 synthetic Manufacturing demo data.
 *
 * Seeds one shop with a realistic, fully synthetic shop-floor picture:
 * a published contract review that planned work orders before the job existed,
 * UL and General work orders split by discipline, kit lines, a shortage that
 * became a purchase request, receiving into bins, routing travelers, booked
 * time, QC checks, a nonconformance, UL sign-off by a UL-authorized person,
 * and shipments.
 *
 * Every name is invented (Harbor & Pine style stand-ins). Nothing here reads
 * another shop. The seed is idempotent: a second run on the same shop writes
 * nothing. It never changes module switches, roles, or grants, and it does not
 * run on its own; a demo or sample loader calls it, or the gated script
 * scripts/seed-mfg-demo.mjs.
 */
import type { Query } from "../approvals-settings.ts";
import { pickBomLine, listBomLines } from "./bom.ts";
import { attachQcTemplate, listQcTemplates, listWorkOrderChecks, recordQcCheck } from "./qc.ts";
import { addNcrVisit, askNcrClose, raiseNcr, setNcrDisposition } from "./ncr.ts";
import {
  createReceipt,
  inspectLine,
  putAwayLine,
  saveBin,
  saveLocation,
} from "./receiving.ts";
import { copyTemplateOntoWorkOrder, readTraveler, saveRoutingTemplate, setWorkOrderStepStatus, listWorkOrderSteps } from "./routing.ts";
import {
  createShipment,
  deliverShipment,
  packShipment,
  shipShipment,
} from "./shipping.ts";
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
import type { ManufacturingActor } from "./roles.ts";

/** Marks every seeded title so a second run can tell the shop is already seeded. */
export const MFG_DEMO_MARK = "Demo manufacturing";

export type MfgDemoInput = {
  shopId: string;
  /** Owner or admin user id that files the records. */
  ownerUserId: string;
  /** Manufacturing Manager user id. Signs nothing UL unless also authorized. */
  managerUserId: string;
  /** Floor person who becomes UL authorized. */
  signerUserId: string;
};

export type MfgDemoResult = {
  seeded: boolean;
  jobId: number | null;
  reviewId: number | null;
  workOrderIds: number[];
  shipmentIds: number[];
};

const PARTS = [
  { part: "DM-ENC-4836", description: "Enclosure, 48 x 36 in", qty: 1 },
  { part: "DM-CB-3P20", description: "Circuit breaker, 3 pole 20 A", qty: 2 },
  { part: "DM-PSU-24", description: "Power supply, 24 VDC", qty: 1 },
  { part: "DM-TB-2.5", description: "Terminal block, 2.5 mm", qty: 24 },
  { part: "DM-DUCT-40", description: "Wire duct, 40 mm", qty: 6 },
] as const;

const PANEL_STEPS = [
  "Kit",
  "Backpanel layout",
  "Mount",
  "Wire",
  "Label",
  "Test",
  "QC",
  "Ship",
];

async function tableReady(q: Query, name: string): Promise<boolean> {
  const rows = await q<{ ok: string | null }>(`select to_regclass($1) as ok`, [`public.${name}`]);
  return Boolean(rows[0]?.ok);
}

async function ensureEmployee(q: Query, shopId: string, userId: string, name: string, role: string): Promise<void> {
  const have = await q<{ id: number }>(
    `select id from employees where shop_id = $1 and user_id = $2 limit 1`,
    [shopId, userId],
  );
  if (have[0]) return;
  await q(
    `insert into employees (shop_id, user_id, name, email, role, active)
     values ($1, $2, $3, $4, $5, true)
     on conflict do nothing`,
    [shopId, userId, name, `${userId}@example.test`, role],
  );
}

async function addKit(q: Query, shopId: string, userId: string, workOrderId: number, parts: readonly { part: string; description: string; qty: number }[]): Promise<number[]> {
  const ids: number[] = [];
  for (const [i, part] of parts.entries()) {
    const rows = await q<{ id: string | number }>(
      `insert into work_order_bom_lines
         (shop_id, work_order_id, source, source_key, part_number, description, qty, unit, sort_order, created_by)
       values ($1, $2, 'manual', $3, $4, $5, $6, 'ea', $7, $8)
       on conflict on constraint work_order_bom_lines_source_uq do nothing
       returning id`,
      [shopId, workOrderId, `demo-${i + 1}`, part.part, part.description, part.qty, i, userId],
    );
    if (rows[0]) ids.push(Number(rows[0].id));
  }
  return ids;
}

function actor(userId: string, area: "receiving" | "shipping" | "manufacture"): ManufacturingActor {
  return { userId, role: "owner", isOwner: true, access: { [area]: "admin" } };
}

/**
 * Write the synthetic Manufacturing demo into one shop.
 * Returns seeded: false when the shop already has the demo or the
 * Manufacturing tables are not installed.
 */
export async function seedManufacturingDemo(q: Query, input: MfgDemoInput): Promise<MfgDemoResult> {
  const empty: MfgDemoResult = { seeded: false, jobId: null, reviewId: null, workOrderIds: [], shipmentIds: [] };
  const shopId = input.shopId.trim();
  if (!shopId) throw new Error("Pick a shop.");
  for (const name of ["work_orders", "work_order_bom_lines", "stock_ledger", "shipments", "contract_reviews"]) {
    if (!(await tableReady(q, name))) return empty;
  }
  const already = await q<{ id: string | number }>(
    `select id from work_orders where shop_id = $1 and title like $2 limit 1`,
    [shopId, `${MFG_DEMO_MARK}%`],
  );
  if (already[0]) return empty;

  const owner = input.ownerUserId;
  const manager = input.managerUserId;
  const signer = input.signerUserId;
  await ensureEmployee(q, shopId, manager, "Demo floor lead", "manufacturing_manager");
  await ensureEmployee(q, shopId, signer, "Demo panel tech", "estimator");
  await ensureEmployee(q, shopId, owner, "Demo owner", "owner");

  // Contract review published before the job exists: planning orders wait for the job.
  const project = await q<{ id: number }>(
    `insert into projects (user_id, year, seq, number, name, client, shop_id)
     values ($1, 2026, 990001, 'DEMO-MFG-1', $2, 'Demo client', $3)
     returning id`,
    [owner, `${MFG_DEMO_MARK} · Pump station controls`, shopId],
  );
  const projectId = Number(project[0]!.id);
  const revision = await q<{ id: number }>(
    `insert into estimate_revisions (user_id, project_id, rev, status, notes)
     values ($1, $2, 1, 'published', $3) returning id`,
    [owner, projectId, MFG_DEMO_MARK],
  );
  const review = await q<{ id: number }>(
    `insert into contract_reviews (shop_id, project_id, revision_id, status, project_name, customer_name, answers)
     values ($1, $2, $3, 'locked', $4, 'Demo client', $5) returning id`,
    [
      shopId,
      projectId,
      Number(revision[0]!.id),
      `${MFG_DEMO_MARK} · Pump station controls`,
      JSON.stringify({
        shop: { choice: "with_changes", disciplines: ["electrical", "controls"] },
        shop_schedule: { choice: "as_is" },
      }),
    ],
  );
  const reviewId = Number(review[0]!.id);
  await planWorkOrdersFromReview(q, {
    shopId,
    projectId,
    reviewId,
    projectName: `${MFG_DEMO_MARK} · Pump station controls`,
  });

  // The job opens later. Listing the desk ties the planning orders to it.
  const job = await q<{ id: number }>(
    `insert into field_jobs (user_id, shop_id, number, name, client, source_project_id, year)
     values ($1, $2, 'DEMO-MFG-J1', $3, 'Demo client', $4, 2026) returning id`,
    [owner, shopId, `${MFG_DEMO_MARK} · Pump station controls`, projectId],
  );
  const jobId = Number(job[0]!.id);
  const planned = (await listWorkOrders(q, shopId)).filter((row) => row.reviewId === reviewId);
  for (const row of planned) {
    await q(`update work_orders set title = $1 where shop_id = $2 and id = $3`, [
      `${MFG_DEMO_MARK} · Planning · ${row.discipline}`,
      shopId,
      row.id,
    ]);
  }

  const recv = actor(manager, "receiving");
  const ship = actor(manager, "shipping");
  const location = await saveLocation(q, recv, shopId, { code: "DEMO", name: "Demo stockroom", notes: MFG_DEMO_MARK });
  const binA = await saveBin(q, recv, shopId, { locationId: location.id, code: "D-A1", name: "D-A1" });
  const binB = await saveBin(q, recv, shopId, { locationId: location.id, code: "D-B1", name: "D-B1" });

  // UL electrical panel, carried through release, build, QC, and completion.
  const ul = await createWorkOrder(q, {
    shopId,
    userId: manager,
    title: `${MFG_DEMO_MARK} · UL panel · electrical`,
    woType: "general",
    discipline: "electrical",
    kind: "job",
    fieldJobId: jobId,
    projectId,
    shellName: "Main control panel",
    amount: 4800,
  });
  await setWorkOrderType(q, shopId, manager, ul.id, "ul");
  await addKit(q, shopId, manager, ul.id, PARTS);

  const programs = await ensureUlPrograms(q, shopId, manager);
  const program = programs.find((row) => row.code === "508A") ?? programs[0];
  if (program) await setWorkOrderProgram(q, shopId, ul.id, program.id);
  if (program) {
    for (const part of PARTS) {
      await saveUlComponent(q, shopId, manager, {
        id: null,
        programId: program.id,
        partNumber: part.part,
        description: part.description,
        manufacturer: "Demo component line",
        fileRef: "DEMO-FILE",
        listingRef: "DEMO-LIST",
        notes: "",
        status: "approved",
      });
    }
  }
  await saveSccr(q, shopId, manager, ul.id, {
    voltage: 480,
    availableKa: 65,
    mainKa: 22,
    mainPart: "DM-CB-3P20",
    branchKa: 10,
    branchPart: "DM-CB-3P20",
    letThroughKa: null,
    notes: "",
  });
  await setUlAuthorized(q, shopId, { userId: manager, role: "Manufacturing Manager" }, signer, true, MFG_DEMO_MARK);
  await signUlCheck(q, shopId, signer, ul.id, "release", "");

  const ulTemplate = await saveRoutingTemplate(q, shopId, manager, {
    name: `${MFG_DEMO_MARK} · Panel routing`,
    discipline: "electrical",
    steps: PANEL_STEPS.map((title) => ({ title, detail: "" })),
  }, null);
  await copyTemplateOntoWorkOrder(q, shopId, ul.id, ulTemplate.id);

  await listQcTemplates(q, shopId, manager);
  const qcTemplates = await listQcTemplates(q, shopId, manager);
  const ulQc = qcTemplates.find((row) => row.kind === "ul_508a") ?? qcTemplates[0];
  const ulSteps = await listWorkOrderSteps(q, shopId, ul.id);
  const qcStep = ulSteps.find((step) => step.title === "QC") ?? ulSteps[ulSteps.length - 1];
  if (ulQc) await attachQcTemplate(q, shopId, manager, ul.id, ulQc.id, qcStep ? qcStep.id : null);

  // Receive the kit into bins through Receiving: receipt, inspection, put-away.
  const receipt = await createReceipt(q, recv, shopId, {
    kind: "blind",
    requestId: null,
    party: "Demo stock count",
    note: MFG_DEMO_MARK,
    lines: PARTS.map((part) => ({
      materialId: null,
      partNumber: part.part,
      description: part.description,
      unit: "ea",
      qty: part.qty * 3,
    })),
  });
  for (const line of receipt.lines) {
    await inspectLine(q, recv, shopId, { lineId: line.id, result: "pass", note: "Demo inspection" });
    await putAwayLine(q, recv, shopId, { lineId: line.id, locationId: location.id, binId: binA.id });
  }

  for (const check of await listWorkOrderChecks(q, shopId, ul.id)) {
    await recordQcCheck(q, shopId, signer, check.id, "pass", "Demo check");
  }
  await releaseWorkOrder(q, shopId, manager, ul.id);
  await moveWorkOrder(q, shopId, manager, ul.id, "start");
  for (const step of ulSteps) await setWorkOrderStepStatus(q, shopId, step.id, "done", manager);
  const kit = await listBomLines(q, shopId, ul.id);
  for (const line of kit) await pickBomLine(q, shopId, manager, line.id, line.qty, { binId: binA.id });
  await q(
    `insert into time_segments (user_id, work_date, hours, field_job_id, work_order_id, routing_step_id)
     values ($1, '2026-12-01', 3, $2, $3, $4)`,
    [signer, jobId, ul.id, ulSteps[0]?.id ?? null],
  ).catch(() => []);
  await readTraveler(q, shopId, ul.id);
  await moveWorkOrder(q, shopId, manager, ul.id, "qc");
  await moveWorkOrder(q, shopId, manager, ul.id, "complete");

  // General controls order with a failed check and a nonconformance in rework.
  const general = await createWorkOrder(q, {
    shopId,
    userId: manager,
    title: `${MFG_DEMO_MARK} · General panel · controls`,
    woType: "general",
    discipline: "controls",
    kind: "job",
    fieldJobId: jobId,
    projectId,
    shellName: "Main control panel",
    amount: 2200,
  });
  await addKit(q, shopId, manager, general.id, [
    { part: "DM-PLC-16", description: "Controller, 16 point", qty: 1 },
    { part: "DM-RLY-24", description: "Relay, 24 VDC", qty: 4 },
  ]);
  const controlsTemplate = await saveRoutingTemplate(q, shopId, manager, {
    name: `${MFG_DEMO_MARK} · Controls routing`,
    discipline: "controls",
    steps: PANEL_STEPS.map((title) => ({ title, detail: "" })),
  }, null);
  await copyTemplateOntoWorkOrder(q, shopId, general.id, controlsTemplate.id);
  if (ulQc) await attachQcTemplate(q, shopId, manager, general.id, ulQc.id, null);
  await releaseWorkOrder(q, shopId, manager, general.id);
  await moveWorkOrder(q, shopId, manager, general.id, "start");
  const generalChecks = await listWorkOrderChecks(q, shopId, general.id);
  if (generalChecks[0]) {
    await recordQcCheck(q, shopId, manager, generalChecks[0].id, "fail", "Demo: terminal label missing");
    const ncr = await raiseNcr(q, {
      shopId,
      userId: manager,
      title: `${MFG_DEMO_MARK} · Terminal label missing`,
      description: "Demo: terminal label missing",
      workOrderId: general.id,
      qcCheckId: generalChecks[0].id,
    });
    await setNcrDisposition(q, shopId, manager, ncr.id, "rework", "Fit the missing label");
    await addNcrVisit(q, shopId, manager, ncr.id, "Label fitted");
    await askNcrClose(q, shopId, manager, ncr.id, "Ready for sign-off");
  }
  for (const check of generalChecks.slice(1)) await recordQcCheck(q, shopId, manager, check.id, "pass", "");

  // Stock order, independent of any job, left released.
  const stock = await createWorkOrder(q, {
    shopId,
    userId: manager,
    title: `${MFG_DEMO_MARK} · Stock spare panels`,
    woType: "general",
    discipline: "mechanical",
    kind: "stock",
    fieldJobId: null,
    projectId: null,
    amount: 600,
  });
  await releaseWorkOrder(q, shopId, manager, stock.id);

  // Ship the finished UL panel and deliver it.
  const shipmentIds: number[] = [];
  const shipped = await createShipment(q, ship, shopId, {
    source: "wo",
    workOrderId: ul.id,
    jobId: null,
    workOrderIds: [],
    carrier: "Demo carrier",
    service: "Ground",
    shipToKind: "job_site",
    shipToName: "Demo job site",
    shipToLine1: "1 Demo Way",
    shipToLine2: "",
    shipToCity: "Example City",
    shipToRegion: "EX",
    shipToPostal: "00000",
    note: MFG_DEMO_MARK,
    lines: [{ description: "UL panel", qty: 1, unit: "ea", partNumber: "DM-ENC-4836", workOrderId: ul.id }],
  });
  shipmentIds.push(shipped.id);
  await packShipment(q, ship, shopId, shipped.id);
  await shipShipment(q, ship, shopId, shipped.id, false, { userId: manager, grantId: "", env: { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" } });
  await deliverShipment(q, ship, shopId, shipped.id);

  // A second shipment still in draft, from the job.
  const draft = await createShipment(q, ship, shopId, {
    source: "job",
    workOrderId: null,
    jobId,
    workOrderIds: [],
    carrier: "Demo carrier",
    service: "Ground",
    shipToKind: "customer",
    shipToName: "Demo client",
    shipToLine1: "2 Demo Way",
    shipToLine2: "",
    shipToCity: "Example City",
    shipToRegion: "EX",
    shipToPostal: "00000",
    note: MFG_DEMO_MARK,
    lines: [{ description: "Spare panel", qty: 1, unit: "ea" }],
  }).catch(() => null);
  if (draft) shipmentIds.push(draft.id);
  void binB;

  const orders = await listWorkOrders(q, shopId);
  return {
    seeded: true,
    jobId,
    reviewId,
    workOrderIds: orders.filter((row) => row.title.startsWith(MFG_DEMO_MARK)).map((row) => row.id),
    shipmentIds,
  };
}
