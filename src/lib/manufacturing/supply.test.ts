/**
 * Shortage purchase requests: the link, a second submit, shop isolation,
 * a closed Purchasing module, and the ready-to-pick notice.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { Query } from "../approvals-settings.ts";
import { approveRequest, type Actor } from "../job-materials-core.ts";
import { isModuleNotFound } from "../module-gate.ts";
import { addQuote, pickQuote, placeOrder, receiveLines } from "../purchasing-core.ts";
import { deliverMfgOutbox, sweepPoLate } from "./notify.ts";
import { defaultKinds, isSupplyKind } from "./notify-core.ts";
import {
  coveredOnHand,
  groupByVendor,
  poStatusText,
  readyToBuild,
  shortageCsv,
  shortageVisible,
  showPurchaseRequest,
  supplyStatusText,
} from "./supply-core.ts";
import { createShortageRequests, supplyForLines } from "./supply.ts";
import { listBomLines } from "./bom.ts";
import type { ManufacturingActor } from "./roles.ts";

const root = new URL("../../..", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");

const PARENTS = `
  create table time_segments (
    id serial primary key,
    user_id text not null,
    work_date date not null default current_date,
    hours double precision not null default 0
  );
  create table field_jobs (
    id serial primary key,
    user_id text,
    shop_id text,
    number text,
    name text,
    pm_employee_id int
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
  create table company_module (
    module_id text primary key,
    status text
  );
  create table parts (
    id serial primary key,
    part_number text,
    description text,
    vendor text default ''
  );
`;

const editor: ManufacturingActor = { userId: "ed", role: "estimator", isOwner: false, access: { manufacture: "edit" } };
const viewer: ManufacturingActor = { userId: "vie", role: "estimator", isOwner: false, access: { manufacture: "view" } };
const owner: Actor = { userId: "ada", shopId: "shop", role: "owner", isOwner: true, isDeveloper: false, isManager: true };
const buyer: Actor = { userId: "bob", shopId: "shop", role: "Purchasing", isOwner: false, isDeveloper: false };
const pm: Actor = { userId: "pam", shopId: "shop", role: "project manager", isOwner: false, isDeveloper: false, isManager: true };
const outsider: ManufacturingActor = { userId: "zed", role: "estimator", isOwner: false, access: { manufacture: "edit" } };

async function openDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(PARENTS);
  for (const name of [
    "0247_work_orders.sql",
    "0248_work_order_bom.sql",
    "0249_work_order_routing.sql",
    "0250_ul_program.sql",
    "0251_qc_ncr.sql",
    "0253_mfg_notices.sql",
    "0254_receiving_stock.sql",
    "0257_mfg_purchasing.sql",
  ]) {
    await db.exec(read(`migrations/${name}`));
  }
  const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  await q(
    `insert into company_module (module_id, status) values
      ('manufacture', 'live'), ('material', 'live'), ('receiving', 'live')`,
  );
  await q(
    `insert into employees (shop_id, user_id, name, role, email) values
      ('shop', 'ed', 'Editor', 'estimator', 'ed@example.test'),
      ('shop', 'ada', 'Owner', 'owner', 'ada@example.test'),
      ('shop', 'bob', 'Buyer', 'Purchasing', 'bob@example.test'),
      ('shop', 'pam', 'PM', 'project manager', 'pam@example.test'),
      ('shop', 'vie', 'Viewer', 'estimator', 'vie@example.test'),
      ('shop', 'mgr', 'Lead', 'manufacturing_manager', 'mgr@example.test'),
      ('other', 'zed', 'Outsider', 'estimator', 'zed@example.test')`,
  );
  const pamId = (await q<{ id: number }>(`select id from employees where user_id = 'pam'`))[0]?.id;
  const job = (await q<{ id: number }>(
    `insert into field_jobs (user_id, shop_id, number, name, pm_employee_id)
     values ('ada', 'shop', '000001-2026', 'Mill', $1) returning id`,
    [pamId],
  ))[0]?.id;
  await q(
    `insert into parts (id, part_number, description, vendor) values
      (1, 'CB-1', 'Breaker', 'North Supply'),
      (2, 'RL-2', 'Relay', 'South Supply')`,
  );
  const stock = (await q<{ id: string }>(
    `insert into work_orders (shop_id, wo_type, kind, status, discipline, title)
     values ('shop', 'general', 'stock', 'draft', 'electrical', 'Stock panel') returning id`,
  ))[0];
  const jobWo = (await q<{ id: string }>(
    `insert into work_orders (shop_id, wo_type, kind, status, discipline, title, field_job_id, number)
     values ('shop', 'general', 'job', 'draft', 'electrical', 'Mill panel', $1, 'WO-000009') returning id`,
    [job],
  ))[0];
  const stockLine = (await q<{ id: string }>(
    `insert into work_order_bom_lines
       (shop_id, work_order_id, source, source_key, part_id, part_number, description, qty, unit)
     values ('shop', $1, 'manual', 'cb', 1, 'CB-1', 'Breaker', 4, 'ea') returning id`,
    [stock?.id],
  ))[0];
  const relay = (await q<{ id: string }>(
    `insert into work_order_bom_lines
       (shop_id, work_order_id, source, source_key, part_id, part_number, description, qty, unit)
     values ('shop', $1, 'manual', 'rl', 2, 'RL-2', 'Relay', 2, 'ea') returning id`,
    [stock?.id],
  ))[0];
  const jobLine = (await q<{ id: string }>(
    `insert into work_order_bom_lines
       (shop_id, work_order_id, source, source_key, part_id, part_number, description, qty, unit)
     values ('shop', $1, 'manual', 'cb', 1, 'CB-1', 'Breaker', 3, 'ea') returning id`,
    [jobWo?.id],
  ))[0];
  return {
    q,
    stockId: Number(stock?.id),
    jobWoId: Number(jobWo?.id),
    stockLine: Number(stockLine?.id),
    relay: Number(relay?.id),
    jobLine: Number(jobLine?.id),
  };
}

describe("shortage purchase rules", () => {
  it("groups by vendor, names the status, and keeps CSV when the button is hidden", () => {
    const groups = groupByVendor([
      { id: 1, vendor: "North Supply" },
      { id: 2, vendor: "north supply" },
      { id: 3, vendor: "" },
    ]);
    assert.equal(groups.length, 2);
    assert.equal(groups[0]?.lines.length, 2);
    assert.equal(poStatusText("ordered"), "PO ordered");
    assert.equal(supplyStatusText("ordered", "PO-14", true), "PO ordered PO-14 · Ready to pick");
    assert.equal(supplyStatusText("", "", false), "No request");
    assert.equal(showPurchaseRequest(false, "edit"), false);
    assert.equal(showPurchaseRequest(true, "view"), false);
    assert.equal(showPurchaseRequest(true, "admin"), true);
    assert.equal(shortageVisible({ qty: 2, pickedQty: 0, shortQty: 2, supplyRequestId: null }), true);
    assert.equal(shortageVisible({ qty: 2, pickedQty: 0, shortQty: 0, supplyRequestId: 4 }), true);
    assert.equal(shortageVisible({ qty: 2, pickedQty: 2, shortQty: 0, supplyRequestId: 4 }), false);
    assert.equal(readyToBuild([{ qty: 2, pickedQty: 2, shortQty: 0 }]), true);
    assert.equal(coveredOnHand(4, [1, 3, 0]), 3);
    const csv = shortageCsv([{
      workOrder: "WO-1", job: "Stock", partNumber: "CB-1", description: "Breaker, 20A",
      qty: 4, unit: "ea", shortQty: 4, status: "No request",
    }]);
    assert.match(csv, /Work order,Job,Part/);
    assert.match(csv, /"Breaker, 20A"/);
    assert.equal(defaultKinds("Purchasing").includes("po.placed"), true);
    assert.equal(defaultKinds("Purchasing").includes("wo_created"), false);
    assert.equal(defaultKinds("Manufacturing Manager").includes("stock.ready_for_wo"), true);
    assert.equal(isSupplyKind("stock.ready_for_wo"), true);
    assert.match(read("migrations/0257_mfg_purchasing.sql"), /purchase_shortage_links_shop/);
    assert.match(read("migrations/down/0257_mfg_purchasing.sql"), /drop table if exists purchase_shortage_links/);
    assert.match(read("src/lib/company-archive-registry.ts"), /purchase_shortage_links/);
    assert.match(read("src/lib/manufacturing/api.ts"), /createShortageRequestsFile[\s\S]*authMiddleware/);
    const bom = read("src/components/work-order-bom.tsx");
    assert.match(bom, /manufacture-shortage/);
    assert.match(bom, /data-testid="manufacture-pr-dialog"/);
    assert.match(bom, /data-testid="manufacture-create-pr"/);
    assert.match(read("src/components/purchasing-desk.tsx"), /data-testid="purchase-linked-wo"/);
    assert.match(read("src/components/mfg-notices.tsx"), /mfg-ready-notice/);
    assert.doesNotMatch(read("scripts/job-tasks.mjs"), /supply\.ts/);
    assert.doesNotMatch(read("src/lib/manufacturing/supply.ts"), /from "@\//);
    assert.doesNotMatch(read("src/lib/manufacturing/supply-core.ts"), /from "@\//);
  });
});

describe("shortage purchase requests", () => {
  it("links a shortage, refuses a duplicate, and isolates the shop", async () => {
    const db = await openDb();
    const first = await createShortageRequests(db.q, editor, "shop", db.stockId, [db.stockLine, db.relay]);
    assert.equal(isModuleNotFound(first), false);
    if (isModuleNotFound(first)) return;
    assert.equal(first.requests.length, 2);
    assert.equal(first.requests.every((row) => row.created), true);
    const again = await createShortageRequests(db.q, editor, "shop", db.stockId, [db.stockLine, db.relay]);
    if (isModuleNotFound(again)) assert.fail("second submit");
    assert.deepEqual(again.requests.map((row) => row.id).sort(), first.requests.map((row) => row.id).sort());
    assert.equal(again.requests.every((row) => row.created === false), true);
    const count = await db.q<{ n: number }>(`select count(*)::int as n from purchase_requests`);
    assert.equal(count[0]?.n, 2);
    const events = await db.q<{ kind: string }>(`select kind from mfg_event_outbox where kind = 'pr.created_from_shortage'`);
    assert.equal(events.length, 2);
    await assert.rejects(
      () => createShortageRequests(db.q, outsider, "other", db.stockId, [db.stockLine]),
      /not found/i,
    );
    const hidden = await supplyForLines(db.q, "other", [{
      id: db.stockLine, partId: 1, partNumber: "CB-1", description: "Breaker", stockItemId: null,
    }]);
    assert.equal(hidden.get(db.stockLine)?.requestId ?? null, null);
    const seen = await supplyForLines(db.q, "shop", [{
      id: db.stockLine, partId: 1, partNumber: "CB-1", description: "Breaker", stockItemId: null,
    }]);
    assert.equal(typeof seen.get(db.stockLine)?.requestId, "number");
  });

  it("hides the request from a viewer and when Purchasing is off", async () => {
    const db = await openDb();
    const view = await createShortageRequests(db.q, viewer, "shop", db.stockId, [db.stockLine]);
    assert.equal(isModuleNotFound(view), true);
    await db.q(`update company_module set status = 'planned' where module_id = 'material'`);
    const closed = await createShortageRequests(db.q, editor, "shop", db.stockId, [db.stockLine]);
    assert.equal(isModuleNotFound(closed), true);
    const lines = await listBomLines(db.q, "shop", db.stockId);
    assert.equal(lines.find((line) => line.id === db.stockLine)?.shortQty, 4);
    assert.match(shortageCsv([{
      workOrder: "Stock panel", job: "Stock", partNumber: "CB-1", description: "Breaker",
      qty: 4, unit: "ea", shortQty: 4, status: "No request",
    }]), /CB-1/);
  });

  it("lets the owner approve a stock request and the job PM approve a job request", async () => {
    const db = await openDb();
    const stock = await createShortageRequests(db.q, editor, "shop", db.stockId, [db.stockLine]);
    if (isModuleNotFound(stock)) assert.fail("stock request");
    const stockId = stock.requests[0]?.id ?? 0;
    await assert.rejects(() => approveRequest(db.q, buyer, stockId), /owner or admin/i);
    await assert.rejects(() => approveRequest(db.q, pm, stockId), /owner or admin/i);
    const approved = await approveRequest(db.q, owner, stockId);
    assert.equal(approved.jobNumber, "Stock");
    const job = await createShortageRequests(db.q, editor, "shop", db.jobWoId, [db.jobLine]);
    if (isModuleNotFound(job)) assert.fail("job request");
    const jobId = job.requests[0]?.id ?? 0;
    await assert.rejects(() => approveRequest(db.q, buyer, jobId), /Project Manager/i);
    const byPm = await approveRequest(db.q, pm, jobId);
    assert.equal(byPm.jobNumber, "000001-2026");
  });

  it("clears the shortage from the purchasing receipt and notices a late PO", async () => {
    const db = await openDb();
    const made = await createShortageRequests(db.q, editor, "shop", db.jobWoId, [db.jobLine]);
    if (isModuleNotFound(made)) assert.fail("request");
    const requestId = made.requests[0]?.id ?? 0;
    await approveRequest(db.q, pm, requestId);
    const quoteId = await addQuote(db.q, buyer, requestId, { vendor: "North Supply", amount: 40, expectedOn: "2026-11-20" });
    await pickQuote(db.q, buyer, requestId, quoteId);
    await placeOrder(db.q, buyer, requestId, { orderRef: "PO-14", expectedOn: "2026-11-20", cost: 40 });
    const placed = await db.q<{ kind: string }>(`select kind from mfg_event_outbox where kind = 'po.placed' and subject_id = $1`, [String(requestId)]);
    assert.equal(placed.length, 1);
    const link = (await db.q<{ id: string }>(
      `select id from purchase_shortage_links where request_id = $1`,
      [requestId],
    ))[0];
    const status = await receiveLines(db.q, buyer, requestId, [{ materialId: Number(link?.id), qty: 3 }]);
    assert.equal(status, "received");
    const lines = await listBomLines(db.q, "shop", db.jobWoId);
    assert.equal(lines.find((line) => line.id === db.jobLine)?.shortQty, 0);
    assert.match(lines.find((line) => line.id === db.jobLine)?.supplyText ?? "", /PO received/);
    const ready = await db.q<{ href: string; kind: string }>(
      `select kind, href from mfg_event_outbox where kind = 'stock.ready_for_wo'`,
    );
    assert.equal(ready[0]?.kind, "stock.ready_for_wo");
    assert.match(ready[0]?.href ?? "", /tab=pick/);
    await db.q(`update purchase_requests set status = 'ordered', expected_on = '2026-11-01' where id = $1`, [requestId]);
    const late = await sweepPoLate(db.q, new Date("2026-11-28T15:00:00Z"));
    assert.equal(late, 1);
    const sent = await deliverMfgOutbox(db.q, new Date(Date.now() + 60_000));
    assert.ok(sent.delivered >= 1);
    const bell = await db.q<{ user_id: string; kind: string }>(
      `select user_id, kind from mfg_notifications where kind = 'stock.ready_for_wo'`,
    );
    assert.equal(bell.some((row) => row.user_id === "pam"), true);
    assert.equal(bell.some((row) => row.user_id === "bob"), true);
    assert.equal(bell.some((row) => row.user_id === "mgr"), true);
  });
});
