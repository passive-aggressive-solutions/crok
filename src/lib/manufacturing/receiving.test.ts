/**
 * Receiving: receipts, inspection holds, bins, the append-only ledger,
 * stock adjustments on the existing approvals chain, and the purchasing
 * receipt path that must keep working on its own.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { Approver } from "../approvals-core.ts";
import { approveItem } from "../approvals-core.ts";
import { APPROVAL_KINDS, approvalLinks } from "../approval-route-core.ts";
import type { Query } from "../approvals-settings.ts";
import { isModuleNotFound } from "../module-gate.ts";
import { receiveLines } from "../purchasing-core.ts";
import type { Actor } from "../job-materials-core.ts";
import {
  binMenu,
  formatQty,
  incomingFolderMenu,
  inspectMark,
  onHandFrom,
  parseStockImport,
  receiptLeafMenu,
  receiptStatusMark,
  rollupReceipt,
} from "./receiving-core.ts";
import {
  createReceipt,
  deleteLedger,
  importStock,
  inspectLine,
  moveStock,
  openReceiving,
  putAwayLine,
  readReceivingDesk,
  ReceivingDenied,
  requestCycleCount,
  requestStockAdjust,
  returnLineToVendor,
  saveBin,
  saveLocation,
  type StepGate,
} from "./receiving.ts";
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
  create table employees (
    id serial primary key,
    shop_id text,
    user_id text,
    name text,
    role text,
    active boolean default true
  );
  create table field_jobs (
    id serial primary key,
    user_id text,
    shop_id text,
    number text,
    name text
  );
  create table purchase_requests (
    id serial primary key,
    field_job_id int,
    status text,
    note text default '',
    requested_by text,
    requested_at timestamptz,
    approved_by text,
    approved_at timestamptz,
    owner_user_id text,
    vendor text,
    order_ref text,
    po_cost double precision,
    expected_on date,
    received_by text,
    received_at timestamptz,
    shop_id text
  );
  create table job_materials (
    id serial primary key,
    field_job_id int,
    request_id int,
    part_number text default '',
    description text not null,
    unit text default 'ea',
    qty double precision not null,
    unit_cost double precision default 0,
    cost_code text default '',
    cost_code_id int,
    status text default 'ordered',
    updated_at timestamptz default now()
  );
  create table purchase_receipt_lines (
    id serial primary key,
    request_id int,
    shop_id text,
    material_id int,
    qty double precision,
    note text,
    received_by text,
    received_at timestamptz default now()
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

const demo: StepGate = { userId: "mgr", grantId: "", env: { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" } };
const locked: StepGate = { userId: "mgr", grantId: "", env: { CROK_AUTH_MODE: "local" } };

const mgr: ManufacturingActor = { userId: "mgr", role: "Manufacturing Manager", isOwner: false, access: {} };
const viewer: ManufacturingActor = { userId: "vie", role: "estimator", isOwner: false, access: { receiving: "view" } };
const editor: ManufacturingActor = { userId: "ed", role: "estimator", isOwner: false, access: { receiving: "edit" } };
const owner: Approver = { userId: "ada", shopId: "shop", role: "owner", isOwner: true, isDeveloper: false, isManager: true };
const buyer: Actor = { userId: "bob", shopId: "shop", role: "Purchasing", isOwner: false, isDeveloper: false };

function overrides(rows: { module_id: string; status: string }[]) {
  return {
    async query<T>(text: string): Promise<T[]> {
      if (text.includes("information_schema")) return [{ ok: true }] as T[];
      if (text.includes("from company_module")) return rows as T[];
      return [] as T[];
    },
  };
}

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
  ]) {
    await db.exec(read(`migrations/${name}`));
  }
  const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  await q(
    `insert into employees (shop_id, user_id, name, role) values
      ('shop', 'mgr', 'Floor lead', 'manufacturing_manager'),
      ('shop', 'ada', 'Owner', 'owner'),
      ('shop', 'bob', 'Buyer', 'Purchasing'),
      ('shop', 'ed', 'Clerk', 'estimator')`,
  );
  return { db, q };
}

async function place(q: Query) {
  const loc = await saveLocation(q, editor, "shop", { code: "dock", name: "Dock", notes: "" });
  const bin = await saveBin(q, editor, "shop", { locationId: loc.id, code: "a1", name: "A1" });
  const other = await saveBin(q, editor, "shop", { locationId: loc.id, code: "b1", name: "B1" });
  return { loc, bin, other };
}

describe("receiving rules", () => {
  it("names every state and hides the menu items a level cannot use", () => {
    assert.equal(receiptStatusMark("hold").label, "Hold");
    assert.equal(inspectMark("pass").label, "Pass");
    assert.equal(inspectMark("returned").tone, "danger");
    assert.equal(formatQty(2), "+2");
    assert.equal(formatQty(-1.5), "-1.5");
    assert.equal(incomingFolderMenu("view").length, 0);
    assert.equal(incomingFolderMenu("edit").some((item) => item.id === "new"), true);
    assert.equal(receiptLeafMenu("edit", [{ inspectStatus: "pending", putawayAt: null }]).some((item) => item.id === "inspect"), false);
    assert.equal(receiptLeafMenu("admin", [{ inspectStatus: "pending", putawayAt: null }]).some((item) => item.id === "inspect"), true);
    assert.equal(receiptLeafMenu("admin", [{ inspectStatus: "pass", putawayAt: null }]).some((item) => item.id === "put-away"), true);
    assert.equal(binMenu("edit").some((item) => item.id === "cycle"), false);
    assert.equal(binMenu("admin").some((item) => item.id === "cycle"), true);
    assert.equal(rollupReceipt([{ inspectStatus: "pending", putawayAt: null }]), "open");
    assert.equal(rollupReceipt([{ inspectStatus: "hold", putawayAt: null }]), "hold");
    assert.equal(rollupReceipt([{ inspectStatus: "pass", putawayAt: null }]), "ready");
    assert.equal(rollupReceipt([{ inspectStatus: "pass", putawayAt: "now" }]), "closed");
    assert.equal(onHandFrom([
      { stockItemId: 1, locationId: 2, binId: 3, qty: 4 },
      { stockItemId: 1, locationId: 2, binId: 3, qty: -4 },
    ]).length, 0);
    assert.equal(parseStockImport("CB-1|Breaker|4|DOCK|A1|ea").rows[0]?.locationCode, "DOCK");
    assert.match(parseStockImport("nope").error ?? "", /location/);
    assert.equal(APPROVAL_KINDS.includes("stock_adjust"), true);
    assert.match(approvalLinks({ kind: "stock_adjust", id: 8 }).href, /tab=shop/);
    assert.match(read("src/lib/manufacturing/receiving-api.ts"), /authMiddleware/);
    assert.doesNotMatch(read("src/lib/manufacturing/receiving.ts"), /from "@\//);
    assert.doesNotMatch(read("src/lib/manufacturing/receiving-core.ts"), /from "@\//);
    assert.doesNotMatch(read("scripts/crok-worker.mjs"), /receiving\.ts/);
    assert.doesNotMatch(read("scripts/job-tasks.mjs"), /receiving\.ts/);
    assert.match(read("src/lib/company-archive-registry.ts"), /stock_ledger/);
    assert.match(read("migrations/down/0254_receiving_stock.sql"), /drop table if exists stock_ledger/);
    assert.match(read("src/components/receiving-desk.tsx"), /data-testid="receiving-receipt"/);
    assert.match(read("src/components/receiving-desk.tsx"), /data-testid="receiving-inventory"/);
    assert.match(read("src/components/receiving-desk.tsx"), /data-testid="receiving-ledger"/);
    assert.doesNotMatch(read("src/lib/manufacturing/receiving.ts"), /update stock_ledger/);
  });
});

describe("receiving gate", () => {
  it("returns not found while the module is closed and for a level of none", async () => {
    const closed = await openReceiving(overrides([]), { userId: "ada", role: "owner", isOwner: true }, "view");
    assert.equal(isModuleNotFound(closed), true);
    const open = await openReceiving(overrides([{ module_id: "receiving", status: "beta" }]), mgr, "admin");
    assert.equal(open, "admin");
    const none = await openReceiving(
      overrides([{ module_id: "receiving", status: "live" }]),
      { userId: "ada", role: "Manufacturing Manager", isOwner: false, access: { receiving: "none" } },
      "view",
    );
    assert.equal(isModuleNotFound(none), true);
  });
});

describe("receipts, inspection, and the ledger", () => {
  it("receives, holds, puts away, adjusts through approvals, and keeps the ledger append-only", async () => {
    const { q } = await openDb();
    await assert.rejects(createReceipt(q, viewer, "shop", {
      kind: "blind",
      requestId: null,
      party: "",
      note: "",
      lines: [{ materialId: null, partNumber: "CB-1", description: "Breaker", unit: "ea", qty: 2 }],
    }), ReceivingDenied);
    const { loc, bin, other } = await place(q);
    const blind = await createReceipt(q, editor, "shop", {
      kind: "blind",
      requestId: null,
      party: "Dock count",
      note: "no order",
      lines: [{ materialId: null, partNumber: "CB-1", description: "Breaker", unit: "ea", qty: 4 }],
    });
    assert.match(blind.number, /^RCV-/);
    assert.equal(blind.lines[0]?.inspectStatus, "pending");
    const held = await inspectLine(q, mgr, "shop", { lineId: blind.lines[0]!.id, result: "hold", note: "Cracked case" });
    assert.equal(held.status, "hold");
    assert.equal(held.lines[0]?.ncrId != null, true);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from ncrs where shop_id = 'shop'`))[0]?.n, 1);
    assert.equal((await q<{ kind: string }>(`select kind from mfg_event_outbox where kind = 'inspection_hold'`))[0]?.kind, "inspection_hold");
    const returned = await returnLineToVendor(q, mgr, "shop", { lineId: blind.lines[0]!.id, note: "Send the cracked case back" });
    assert.equal(returned.lines[0]?.inspectStatus, "returned");
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from stock_ledger`))[0]?.n, 0);

    const customer = await createReceipt(q, editor, "shop", {
      kind: "customer",
      requestId: null,
      party: "North mill",
      note: "",
      lines: [{ materialId: null, partNumber: "CUS-1", description: "Customer lug", unit: "ea", qty: 2 }],
    });
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from purchase_receipt_lines`))[0]?.n, 0);
    const passed = await inspectLine(q, mgr, "shop", { lineId: customer.lines[0]!.id, result: "pass", note: "Clean" });
    assert.equal(passed.status, "ready");
    const put = await putAwayLine(q, mgr, "shop", { lineId: customer.lines[0]!.id, locationId: loc.id, binId: bin.id });
    assert.equal(put.status, "closed");
    const hand = await readReceivingDesk(q, viewer, "shop");
    assert.equal(hand.onHand[0]?.qty, 2);
    assert.equal(hand.onHand[0]?.binCode, "A1");
    assert.equal(hand.onHand[0]?.materialId, null);
    assert.equal((await q<{ kind: string }>(`select kind from mfg_event_outbox where kind = 'putaway_done'`))[0]?.kind, "putaway_done");

    await moveStock(q, editor, "shop", {
      stockItemId: hand.onHand[0]!.stockItemId,
      fromLocationId: loc.id,
      fromBinId: bin.id,
      toLocationId: loc.id,
      toBinId: other.id,
      qty: 1,
    });
    const moved = await readReceivingDesk(q, mgr, "shop");
    const here = moved.onHand.find((row) => row.binId === bin.id);
    const there = moved.onHand.find((row) => row.binId === other.id);
    assert.equal(here?.qty, 1);
    assert.equal(there?.qty, 1);

    const asked = await requestStockAdjust(q, editor, "shop", {
      stockItemId: there!.stockItemId,
      locationId: loc.id,
      binId: other.id,
      qty: 3,
      note: "Found three more",
      reason: "adjust",
    });
    const self = { ...owner, userId: "ed", isOwner: false, role: "estimator", isManager: true };
    await assert.rejects(approveItem(q, self, { kind: "stock_adjust", id: asked.id }), /cannot approve your own/);
    await approveItem(q, owner, { kind: "stock_adjust", id: asked.id });
    const after = await readReceivingDesk(q, mgr, "shop");
    assert.equal(after.onHand.find((row) => row.binId === other.id)?.qty, 4);
    assert.equal((await q<{ kind: string }>(`select kind from mfg_event_outbox where kind = 'stock_adjusted'`))[0]?.kind, "stock_adjusted");
    await assert.rejects(
      requestStockAdjust(q, editor, "shop", {
        stockItemId: there!.stockItemId,
        locationId: loc.id,
        binId: other.id,
        qty: -20,
        note: "Too many",
        reason: "adjust",
      }),
      /enough on hand/,
    );
    const cycle = await requestCycleCount(q, mgr, "shop", {
      stockItemId: there!.stockItemId,
      locationId: loc.id,
      binId: other.id,
      counted: 4,
      note: "Count matches",
    }).catch((err: unknown) => err);
    assert.match(cycle instanceof Error ? cycle.message : "", /already matches/);

    await assert.rejects(importStock(q, mgr, "shop", "CB-9|Spare|1|CAGE|C1|ea", locked), /sign-in method/);
    const imported = await importStock(q, mgr, "shop", "CB-9|Spare breaker|3|CAGE|C1|ea", demo);
    assert.equal(imported.lines, 1);
    const ledgerId = (await q<{ id: number }>(`select id from stock_ledger where kind = 'import'`))[0]?.id ?? 0;
    await assert.rejects(q(`update stock_ledger set note = 'changed' where id = $1`, [ledgerId]), /append-only/);
    await assert.rejects(q(`delete from stock_ledger where id = $1`, [ledgerId]), /append-only/);
    const removed = await deleteLedger(q, mgr, "shop", [ledgerId], demo);
    assert.equal(removed.deleted, 1);
    assert.equal((await q<{ kind: string }>(`select kind from mfg_event_outbox where kind = 'received'`)).length > 0, true);
  });
});

describe("purchasing receipts stay on the purchasing path", () => {
  it("receiveLines does not write stock, and a receiving PO receipt posts the tagged line", async () => {
    const { db, q } = await openDb();
    const job = (await q<{ id: number }>(
      `insert into field_jobs (user_id, shop_id, number, name) values ('bob', 'shop', '000001-2026', 'Mill') returning id`,
    ))[0]!.id;
    const requestId = (await q<{ id: number }>(
      `insert into purchase_requests (field_job_id, status, approved_by, vendor, order_ref, shop_id)
       values ($1, 'ordered', 'ada', 'Graybar', 'PO-44', 'shop') returning id`,
      [job],
    ))[0]!.id;
    const materialId = (await q<{ id: number }>(
      `insert into job_materials (field_job_id, request_id, part_number, description, unit, qty, status)
       values ($1, $2, 'WIRE', 'Wire', 'ft', 10, 'ordered') returning id`,
      [job, requestId],
    ))[0]!.id;

    assert.equal(await receiveLines(q, buyer, requestId, [{ materialId, qty: 4 }], "first box"), "partial");
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from recv_receipts`))[0]?.n, 0);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from stock_ledger`))[0]?.n, 0);
    assert.equal((await q<{ note: string }>(`select note from purchase_receipt_lines where request_id = $1`, [requestId]))[0]?.note, "first box");
    await assert.rejects(
      createReceipt(q, editor, "shop", {
        kind: "po",
        requestId,
        party: "",
        note: "",
        lines: [{ materialId, partNumber: "", description: "", unit: "", qty: 7 }],
      }),
      /still out/,
    );

    const posted = await createReceipt(q, editor, "shop", {
      kind: "po",
      requestId,
      party: "",
      note: "dock",
      lines: [{ materialId, partNumber: "", description: "", unit: "", qty: 6 }],
    });
    assert.equal(posted.lines[0]?.materialId, materialId);
    assert.equal((await q<{ status: string }>(`select status from purchase_requests where id = $1`, [requestId]))[0]?.status, "received");
    assert.equal((await q<{ status: string }>(`select status from job_materials where id = $1`, [materialId]))[0]?.status, "received");
    const notes = await q<{ note: string }>(`select note from purchase_receipt_lines where request_id = $1 order by id`, [requestId]);
    assert.equal(notes[0]?.note, "first box");
    assert.match(notes[1]?.note ?? "", /^recv:RCV-/);
    await assert.rejects(
      createReceipt(q, editor, "shop", {
        kind: "po",
        requestId,
        party: "",
        note: "",
        lines: [{ materialId, partNumber: "", description: "", unit: "", qty: 1 }],
      }),
      /placed/,
    );

    await db.exec(read("migrations/down/0254_receiving_stock.sql"));
    const left = await q<{ note: string }>(`select note from purchase_receipt_lines where request_id = $1`, [requestId]);
    assert.deepEqual(left.map((row) => row.note), ["first box"]);
    assert.equal((await q<{ status: string }>(`select status from purchase_requests where id = $1`, [requestId]))[0]?.status, "partial");
    assert.equal((await q<{ status: string }>(`select status from job_materials where id = $1`, [materialId]))[0]?.status, "ordered");
    const gone = await q<{ ok: boolean }>(`select to_regclass('public.stock_ledger') is null as ok`);
    assert.equal(gone[0]?.ok, true);
  });
});
