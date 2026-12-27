/**
 * Receiving desk. Receipts, inspection holds, bins, and the append-only ledger.
 * A purchase-order receipt posts the purchasing receipt line. The Purchasing
 * desk's own receive path does not call this file.
 * Writes re-check the person's Receiving level. A short level is not_found.
 */
import type { Approver } from "../approvals-core.ts";
import type { QueueItem } from "../approvals-core.ts";
import { customLevelRule } from "../approval-levels.ts";
import type { Query } from "../approvals-settings.ts";
import { commitMajorStep } from "../auth/mfa-methods-core.ts";
import { hasRecordedApproval } from "../job-materials-core.ts";
import { assertModuleOpen, isModuleNotFound, MODULE_NOT_FOUND, type ModuleNotFound } from "../module-gate.ts";
import { raiseNcr, setNcrDisposition } from "./ncr.ts";
import { approvalHref } from "./notify-core.ts";
import { leadRecipients, noteMfg } from "./notify.ts";
import { noteStockReady } from "./supply.ts";
import {
  cleanCode,
  cleanText,
  formatReceiptNumber,
  isReceiptKind,
  parseStockImport,
  receiptKindLabel,
  rollupReceipt,
  roundQty,
  type AdjustReason,
  type InspectStatus,
  type LedgerKind,
  type ReceiptKind,
} from "./receiving-core.ts";
import { manufacturingAreaLevel, type ManufacturingAccess, type ManufacturingActor } from "./roles.ts";

export class ReceivingDenied extends Error {
  constructor() {
    super("not_found");
    this.name = "ReceivingDenied";
  }
}

export type StepGate = { userId: string; grantId: string; env: Record<string, string | undefined> };

const APPROVE_LEVELS = [{ from: 0, roles: ["admin", "owner", "manufacturing_manager"], supervisor: false, pm: false }];

function allow(actor: ManufacturingActor, need: ManufacturingAccess) {
  const rank = { none: 0, view: 1, edit: 2, admin: 3 };
  if (rank[manufacturingAreaLevel(actor, "receiving")] < rank[need]) throw new ReceivingDenied();
}

function num(value: string | number | null | undefined): number {
  return Number(value) || 0;
}

function missingRelation(err: unknown): boolean {
  const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  if (code === "42P01" || code === "42703") return true;
  return /does not exist/i.test(err instanceof Error ? err.message : "");
}

/** Closed module, or a level below the action, is the same 404. */
export async function openReceiving(
  sql: { query: Query },
  actor: ManufacturingActor,
  need: ManufacturingAccess,
): Promise<ManufacturingAccess | ModuleNotFound> {
  const gate = await assertModuleOpen(sql, "receiving");
  if (isModuleNotFound(gate)) return MODULE_NOT_FOUND;
  const level = manufacturingAreaLevel(actor, "receiving");
  const rank = { none: 0, view: 1, edit: 2, admin: 3 };
  if (rank[level] < rank[need]) return MODULE_NOT_FOUND;
  return level;
}

export type ReceiptLineView = {
  id: number;
  materialId: number | null;
  stockItemId: number | null;
  partNumber: string;
  description: string;
  unit: string;
  qty: number;
  inspectStatus: InspectStatus;
  holdNote: string;
  ncrId: number | null;
  locationId: number | null;
  binId: number | null;
  putawayAt: string | null;
};

export type ReceiptView = {
  id: number;
  number: string;
  kind: ReceiptKind;
  requestId: number | null;
  status: string;
  party: string;
  note: string;
  receivedAt: string;
  lines: ReceiptLineView[];
};

export type OpenPoLine = {
  materialId: number;
  partNumber: string;
  description: string;
  unit: string;
  qty: number;
  received: number;
};

export type OpenPo = { id: number; orderRef: string; vendor: string; lines: OpenPoLine[] };

export type LocationView = { id: number; code: string; name: string; notes: string };
export type BinView = { id: number; locationId: number; code: string; name: string };
export type OnHandView = {
  stockItemId: number;
  materialId: number | null;
  partNumber: string;
  description: string;
  unit: string;
  locationId: number;
  locationCode: string;
  binId: number;
  binCode: string;
  qty: number;
};
export type LedgerView = {
  id: number;
  at: string;
  kind: string;
  partNumber: string;
  description: string;
  locationCode: string;
  binCode: string;
  qty: number;
  note: string;
  createdBy: string;
};

export type ReceivingDeskView = {
  level: Exclude<ManufacturingAccess, "none">;
  receipts: ReceiptView[];
  locations: LocationView[];
  bins: BinView[];
  onHand: OnHandView[];
  ledger: LedgerView[];
  openOrders: OpenPo[];
};

type DbLine = {
  id: string | number;
  receipt_id: string | number;
  material_id: string | number | null;
  stock_item_id: string | number | null;
  part_number: string;
  description: string;
  unit: string;
  qty: number;
  inspect_status: string;
  hold_note: string;
  ncr_id: string | number | null;
  location_id: string | number | null;
  bin_id: string | number | null;
  putaway_at: string | null;
};

function mapLine(row: DbLine): ReceiptLineView {
  const status = (["pending", "pass", "hold", "returned"] as const).includes(row.inspect_status as InspectStatus)
    ? (row.inspect_status as InspectStatus)
    : "pending";
  return {
    id: num(row.id),
    materialId: row.material_id == null ? null : num(row.material_id),
    stockItemId: row.stock_item_id == null ? null : num(row.stock_item_id),
    partNumber: row.part_number,
    description: row.description,
    unit: row.unit,
    qty: Number(row.qty) || 0,
    inspectStatus: status,
    holdNote: row.hold_note,
    ncrId: row.ncr_id == null ? null : num(row.ncr_id),
    locationId: row.location_id == null ? null : num(row.location_id),
    binId: row.bin_id == null ? null : num(row.bin_id),
    putawayAt: row.putaway_at,
  };
}

async function linesFor(q: Query, shopId: string, receiptIds: number[]): Promise<Map<number, ReceiptLineView[]>> {
  const map = new Map<number, ReceiptLineView[]>();
  if (!receiptIds.length) return map;
  const rows = await q<DbLine>(
    `select id, receipt_id, material_id, stock_item_id, part_number, description, unit, qty,
            inspect_status, hold_note, ncr_id, location_id, bin_id, putaway_at::text as putaway_at
       from recv_receipt_lines
      where shop_id = $1 and receipt_id = any($2::bigint[])
      order by id`,
    [shopId, receiptIds],
  );
  for (const row of rows) {
    const id = num(row.receipt_id);
    const list = map.get(id) ?? [];
    list.push(mapLine(row));
    map.set(id, list);
  }
  return map;
}

async function loadReceipt(q: Query, shopId: string, id: number): Promise<ReceiptView | null> {
  const rows = await q<{
    id: string | number;
    number: string | null;
    kind: string;
    request_id: string | number | null;
    status: string;
    party: string;
    note: string;
    received_at: string;
  }>(
    `select id, number, kind, request_id, status, party, note, received_at::text as received_at
       from recv_receipts where shop_id = $1 and id = $2`,
    [shopId, id],
  );
  const row = rows[0];
  if (!row || !isReceiptKind(row.kind)) return null;
  const lines = (await linesFor(q, shopId, [num(row.id)])).get(num(row.id)) ?? [];
  return {
    id: num(row.id),
    number: row.number || "",
    kind: row.kind,
    requestId: row.request_id == null ? null : num(row.request_id),
    status: row.status,
    party: row.party,
    note: row.note,
    receivedAt: row.received_at,
    lines,
  };
}

async function setReceiptStatus(q: Query, shopId: string, id: number) {
  const lines = (await linesFor(q, shopId, [id])).get(id) ?? [];
  const status = rollupReceipt(lines);
  await q(`update recv_receipts set status = $3, updated_at = now() where shop_id = $1 and id = $2`, [shopId, id, status]);
}

async function takeNumber(q: Query, shopId: string): Promise<string> {
  const rows = await q<{ n: string | number }>(
    `insert into recv_pools (shop_id, next_no) values ($1, 2)
     on conflict (shop_id) do update set next_no = recv_pools.next_no + 1
     returning next_no - 1 as n`,
    [shopId],
  );
  return formatReceiptNumber(num(rows[0]?.n) || 1);
}

async function recipients(q: Query, shopId: string, actorId: string): Promise<string[]> {
  const leads = await leadRecipients(q, shopId, []).catch(() => [] as string[]);
  return [...new Set([actorId, ...leads].map((id) => id.trim()).filter(Boolean))];
}

async function ensureItem(
  q: Query,
  shopId: string,
  userId: string,
  input: { materialId: number | null; partNumber: string; description: string; unit: string },
): Promise<number> {
  if (input.materialId != null) {
    const found = await q<{ id: string | number }>(
      `select id from stock_items where shop_id = $1 and material_id = $2`,
      [shopId, input.materialId],
    );
    if (found[0]) return num(found[0].id);
  } else {
    const found = await q<{ id: string | number }>(
      `select id from stock_items
        where shop_id = $1 and material_id is null and part_number = $2 and description = $3
        limit 1`,
      [shopId, input.partNumber, input.description],
    );
    if (found[0]) return num(found[0].id);
  }
  const rows = await q<{ id: string | number }>(
    `insert into stock_items (shop_id, material_id, part_number, description, unit, created_by)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [shopId, input.materialId, input.partNumber, input.description, input.unit || "ea", userId],
  );
  return num(rows[0]?.id);
}

type PoLine = OpenPoLine & { left: number };

async function loadPo(q: Query, shopId: string, requestId: number): Promise<{ vendor: string; orderRef: string; lines: PoLine[] }> {
  const orders = await q<{ status: string; approved_by: string | null; shop_id: string | null; job_shop: string | null; vendor: string | null; order_ref: string | null }>(
    `select r.status, r.approved_by, r.shop_id, f.shop_id as job_shop, r.vendor, r.order_ref
       from purchase_requests r
       left join field_jobs f on f.id = r.field_job_id
      where r.id = $1`,
    [requestId],
  );
  const order = orders[0];
  if (!order) throw new Error("That purchase order is not on this shop.");
  const shop = order.shop_id || order.job_shop || "";
  if (shop !== shopId) throw new Error("That purchase order is not on this shop.");
  if (!hasRecordedApproval(order.approved_by)) throw new Error("That purchase order has no recorded approval.");
  if (order.status !== "ordered" && order.status !== "partial") throw new Error("Receive against an order that has been placed.");
  let mats = await q<{ id: string | number; part_number: string; description: string; unit: string; qty: number }>(
    `select id, part_number, description, unit, qty from job_materials where request_id = $1 order by id`,
    [requestId],
  );
  if (!mats.length) {
    mats = await q<{ id: string | number; part_number: string; description: string; unit: string; qty: number }>(
      `select id, part_number, description, unit, qty
         from purchase_shortage_links
        where request_id = $1 and shop_id = $2 and released_at is null
        order by id`,
      [requestId, shopId],
    ).catch((err) => {
      if (missingRelation(err)) return [];
      throw err;
    });
  }
  const got = await q<{ material_id: string | number; qty: number }>(
    `select material_id, coalesce(sum(qty), 0) as qty from purchase_receipt_lines where request_id = $1 and material_id is not null group by material_id`,
    [requestId],
  );
  const gotLinks = await q<{ shortage_link_id: string | number; qty: number }>(
    `select shortage_link_id, coalesce(sum(qty), 0) as qty
       from purchase_receipt_lines
      where request_id = $1 and shortage_link_id is not null
      group by shortage_link_id`,
    [requestId],
  ).catch((err) => {
    if (missingRelation(err)) return [];
    throw err;
  });
  const received = new Map(got.map((row) => [num(row.material_id), Number(row.qty) || 0]));
  for (const row of gotLinks) received.set(num(row.shortage_link_id), Number(row.qty) || 0);
  return {
    vendor: order.vendor || "",
    orderRef: order.order_ref || "",
    lines: mats.map((row) => {
      const qty = Number(row.qty) || 0;
      const have = received.get(num(row.id)) ?? 0;
      return {
        materialId: num(row.id),
        partNumber: row.part_number,
        description: row.description,
        unit: row.unit || "ea",
        qty,
        received: have,
        left: roundQty(qty - have),
      };
    }),
  };
}

async function postPoLines(
  q: Query,
  shopId: string,
  userId: string,
  requestId: number,
  number: string,
  lines: { materialId: number; qty: number }[],
) {
  for (const line of lines) {
    const material = await q<{ id: string | number }>(
      `select id from job_materials where request_id = $1 and id = $2`,
      [requestId, line.materialId],
    ).catch((err) => {
      if (missingRelation(err)) return [];
      throw err;
    });
    if (material.length) {
      await q(
        `insert into purchase_receipt_lines (request_id, shop_id, material_id, qty, note, received_by)
         values ($1, $2, $3, $4, $5, $6)`,
        [requestId, shopId, line.materialId, line.qty, `recv:${number}`, userId],
      );
    } else {
      await q(
        `insert into purchase_receipt_lines (request_id, shop_id, material_id, shortage_link_id, qty, note, received_by)
         values ($1, $2, null, $3, $4, $5, $6)`,
        [requestId, shopId, line.materialId, line.qty, `recv:${number}`, userId],
      );
    }
  }
  const after = await loadPo(q, shopId, requestId);
  const full = after.lines.length > 0 && after.lines.every((line) => line.left <= 0.0001);
  const status = full ? "received" : "partial";
  const rows = await q<{ id: string | number }>(
    `update purchase_requests
        set status = $1,
            owner_user_id = coalesce(nullif(owner_user_id, ''), $2)
            ${full ? ", received_by = $2, received_at = now()" : ""}
      where id = $3 and status = any($4::text[])
      returning id`,
    [status, userId, requestId, ["ordered", "partial"]],
  );
  if (!rows.length) throw new Error("That order changed. Refresh and try again.");
  if (full) await q(`update job_materials set status = 'received', updated_at = now() where request_id = $1`, [requestId]);
}

export type ReceiptDraftLine = {
  materialId: number | null;
  partNumber: string;
  description: string;
  unit: string;
  qty: number;
};

export async function createReceipt(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  input: { kind: ReceiptKind; requestId: number | null; party: string; note: string; lines: ReceiptDraftLine[] },
): Promise<ReceiptView> {
  allow(actor, "edit");
  if (!input.lines.length) throw new Error("Enter a line to receive.");
  const note = cleanText(input.note, 500);
  let party = cleanText(input.party, 120);
  const clean: { materialId: number | null; partNumber: string; description: string; unit: string; qty: number }[] = [];
  if (input.kind === "po") {
    if (input.requestId == null) throw new Error("Pick the purchase order.");
    const po = await loadPo(q, shopId, input.requestId);
    if (!party) party = cleanText(po.vendor || po.orderRef, 120);
    const seen = new Set<number>();
    for (const line of input.lines) {
      if (line.materialId == null) throw new Error("A purchase-order line needs its material.");
      if (seen.has(line.materialId)) throw new Error("That material is already on this receipt.");
      seen.add(line.materialId);
      const source = po.lines.find((row) => row.materialId === line.materialId);
      if (!source) throw new Error("That line is not on this order.");
      const qty = roundQty(line.qty);
      if (!(qty > 0)) throw new Error("Quantity received has to be more than zero.");
      if (qty - source.left > 0.0001) throw new Error(`${source.partNumber || source.description} only has ${source.left} ${source.unit} still out.`);
      clean.push({
        materialId: source.materialId,
        partNumber: cleanText(source.partNumber, 80),
        description: cleanText(source.description, 300),
        unit: cleanText(source.unit, 20) || "ea",
        qty,
      });
    }
  } else {
    if ((input.kind === "customer" || input.kind === "return") && !party) {
      throw new Error(input.kind === "customer" ? "Name who supplied the material." : "Name who sent the return.");
    }
    for (const line of input.lines) {
      const description = cleanText(line.description, 300);
      if (!description) throw new Error("Each line needs a description.");
      const qty = roundQty(line.qty);
      if (!(qty > 0)) throw new Error("Quantity received has to be more than zero.");
      clean.push({
        materialId: null,
        partNumber: cleanText(line.partNumber, 80),
        description,
        unit: cleanText(line.unit, 20) || "ea",
        qty,
      });
    }
  }
  const number = await takeNumber(q, shopId);
  const inserted = await q<{ id: string | number }>(
    `insert into recv_receipts (shop_id, number, kind, request_id, status, party, note, received_by)
     values ($1, $2, $3, $4, 'open', $5, $6, $7) returning id`,
    [shopId, number, input.kind, input.kind === "po" ? input.requestId : null, party, note, actor.userId],
  );
  const receiptId = num(inserted[0]?.id);
  for (const line of clean) {
    // A shortage purchase order names its lines by shortage link id, not by a
    // job material. stock_items.material_id and recv_receipt_lines.material_id
    // reference job_materials, so keep the link id for the purchase receipt
    // and store the stock item by part number instead.
    let stockMaterialId = line.materialId;
    if (input.kind === "po" && input.requestId != null && line.materialId != null) {
      const material = await q<{ id: string | number }>(
        `select id from job_materials where request_id = $1 and id = $2`,
        [input.requestId, line.materialId],
      ).catch((err) => {
        if (missingRelation(err)) return [];
        throw err;
      });
      if (!material.length) stockMaterialId = null;
    }
    const itemId = await ensureItem(q, shopId, actor.userId, { ...line, materialId: stockMaterialId });
    await q(
      `insert into recv_receipt_lines
         (shop_id, receipt_id, material_id, stock_item_id, part_number, description, unit, qty)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [shopId, receiptId, stockMaterialId, itemId, line.partNumber, line.description, line.unit, line.qty],
    );
  }
  if (input.kind === "po" && input.requestId != null) {
    await postPoLines(q, shopId, actor.userId, input.requestId, number, clean.map((line) => ({ materialId: line.materialId!, qty: line.qty })));
  }
  await noteMfg(q, {
    shopId,
    kind: "received",
    subjectKind: "receipt",
    subjectId: String(receiptId),
    actorId: actor.userId,
    title: `Received ${number}`,
    detail: [receiptKindLabel(input.kind), party].filter(Boolean).join(" · "),
    href: "/receiving",
    dedupeKey: `recv:${receiptId}`,
    recipientIds: await recipients(q, shopId, actor.userId),
  });
  const saved = await loadReceipt(q, shopId, receiptId);
  if (!saved) throw new Error("That receipt was not stored.");
  return saved;
}

async function lineRow(q: Query, shopId: string, lineId: number) {
  const rows = await q<DbLine & { receipt_id: string | number }>(
    `select id, receipt_id, material_id, stock_item_id, part_number, description, unit, qty,
            inspect_status, hold_note, ncr_id, location_id, bin_id, putaway_at::text as putaway_at
       from recv_receipt_lines where shop_id = $1 and id = $2`,
    [shopId, lineId],
  );
  return rows[0] ? mapLine(rows[0]) : null;
}

export async function inspectLine(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  input: { lineId: number; result: "pass" | "hold"; note: string },
): Promise<ReceiptView> {
  allow(actor, "admin");
  const line = await lineRow(q, shopId, input.lineId);
  if (!line) throw new Error("That line was not found.");
  if (line.inspectStatus !== "pending") throw new Error("That line was already inspected.");
  const note = cleanText(input.note, 500);
  const parent = await q<{ receipt_id: string | number }>(
    `select receipt_id from recv_receipt_lines where shop_id = $1 and id = $2`,
    [shopId, input.lineId],
  );
  const receipt = parent[0] ? await loadReceipt(q, shopId, num(parent[0].receipt_id)) : null;
  if (!receipt) throw new Error("That receipt was not found.");
  if (input.result === "hold" && note.length < 3) throw new Error("Write why it is on hold.");
  let ncrId: number | null = null;
  if (input.result === "hold") {
    const raised = await raiseNcr(q, {
      shopId,
      userId: actor.userId,
      title: cleanText(`Inspection hold ${receipt.number} ${line.partNumber || line.description}`, 160),
      description: note,
      workOrderId: null,
      qcCheckId: null,
    });
    ncrId = raised.id;
    await q(
      `update recv_receipt_lines
          set inspect_status = 'hold', hold_note = $3, ncr_id = $4, inspected_by = $5, inspected_at = now()
        where shop_id = $1 and id = $2 and inspect_status = 'pending'`,
      [shopId, input.lineId, note, ncrId, actor.userId],
    );
    await noteMfg(q, {
      shopId,
      kind: "inspection_hold",
      subjectKind: "receipt_line",
      subjectId: String(input.lineId),
      actorId: actor.userId,
      title: `Inspection hold ${receipt.number}`,
      detail: [line.partNumber || line.description, note].filter(Boolean).join(" · "),
      href: "/receiving",
      dedupeKey: `recv-hold:${input.lineId}`,
      recipientIds: await recipients(q, shopId, actor.userId),
    });
  } else {
    await q(
      `update recv_receipt_lines
          set inspect_status = 'pass', hold_note = $3, inspected_by = $4, inspected_at = now()
        where shop_id = $1 and id = $2 and inspect_status = 'pending'`,
      [shopId, input.lineId, note, actor.userId],
    );
  }
  await setReceiptStatus(q, shopId, receipt.id);
  const saved = await loadReceipt(q, shopId, receipt.id);
  if (!saved) throw new Error("That receipt was not found.");
  return saved;
}

async function placeOf(q: Query, shopId: string, locationId: number, binId: number) {
  const rows = await q<{ location_code: string; bin_code: string }>(
    `select l.code as location_code, b.code as bin_code
       from stock_bins b
       join stock_locations l on l.id = b.location_id
      where b.shop_id = $1 and b.id = $2 and b.location_id = $3 and b.active and l.active and l.shop_id = $1`,
    [shopId, binId, locationId],
  );
  return rows[0] ?? null;
}

export async function putAwayLine(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  input: { lineId: number; locationId: number; binId: number },
): Promise<ReceiptView> {
  allow(actor, "admin");
  const raw = await q<{ receipt_id: string | number }>(
    `select receipt_id from recv_receipt_lines where shop_id = $1 and id = $2`,
    [shopId, input.lineId],
  );
  const line = await lineRow(q, shopId, input.lineId);
  if (!line || !raw[0]) throw new Error("That line was not found.");
  if (line.inspectStatus !== "pass" || line.putawayAt) throw new Error("Put away a line that passed inspection.");
  const place = await placeOf(q, shopId, input.locationId, input.binId);
  if (!place) throw new Error("That bin is not in that location.");
  const receipt = await loadReceipt(q, shopId, num(raw[0].receipt_id));
  if (!receipt) throw new Error("That receipt was not found.");
  const kind: LedgerKind = receipt.kind === "return" ? "return" : "putaway";
  await q(
    `update recv_receipt_lines
        set location_id = $3, bin_id = $4, putaway_by = $5, putaway_at = now()
      where shop_id = $1 and id = $2 and inspect_status = 'pass' and putaway_at is null`,
    [shopId, input.lineId, input.locationId, input.binId, actor.userId],
  );
  await q(
    `insert into stock_ledger
       (shop_id, stock_item_id, location_id, bin_id, qty, kind, receipt_line_id, note, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [shopId, line.stockItemId, input.locationId, input.binId, line.qty, kind, input.lineId, receipt.number, actor.userId],
  );
  await noteStockReady(q, shopId, actor.userId, line.stockItemId, line.partNumber, line.description);
  await noteMfg(q, {
    shopId,
    kind: "putaway_done",
    subjectKind: "receipt_line",
    subjectId: String(input.lineId),
    actorId: actor.userId,
    title: `Put away ${receipt.number}`,
    detail: `${line.partNumber || line.description} · ${place.location_code} / ${place.bin_code}`,
    href: "/receiving",
    dedupeKey: `recv-put:${input.lineId}`,
    recipientIds: await recipients(q, shopId, actor.userId),
  });
  await setReceiptStatus(q, shopId, receipt.id);
  const saved = await loadReceipt(q, shopId, receipt.id);
  if (!saved) throw new Error("That receipt was not found.");
  return saved;
}

export async function returnLineToVendor(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  input: { lineId: number; note: string },
): Promise<ReceiptView> {
  allow(actor, "admin");
  const note = cleanText(input.note, 500);
  if (note.length < 3) throw new Error("Write why it goes back to the vendor.");
  const raw = await q<{ receipt_id: string | number }>(
    `select receipt_id from recv_receipt_lines where shop_id = $1 and id = $2`,
    [shopId, input.lineId],
  );
  const line = await lineRow(q, shopId, input.lineId);
  if (!line || !raw[0]) throw new Error("That line was not found.");
  if (line.inspectStatus !== "hold" || line.putawayAt) throw new Error("Return a line that is on hold.");
  if (line.ncrId != null) await setNcrDisposition(q, shopId, actor.userId, line.ncrId, "return_to_vendor", note);
  await q(
    `update recv_receipt_lines
        set inspect_status = 'returned', hold_note = $3
      where shop_id = $1 and id = $2 and inspect_status = 'hold' and putaway_at is null`,
    [shopId, input.lineId, note],
  );
  const receiptId = num(raw[0].receipt_id);
  await setReceiptStatus(q, shopId, receiptId);
  const saved = await loadReceipt(q, shopId, receiptId);
  if (!saved) throw new Error("That receipt was not found.");
  return saved;
}

export async function saveLocation(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  input: { code: string; name: string; notes: string },
): Promise<LocationView> {
  allow(actor, "edit");
  const code = cleanCode(input.code);
  const name = cleanText(input.name, 120);
  if (!code) throw new Error("Enter a location code.");
  if (!name) throw new Error("Name the location.");
  const rows = await q<{ id: string | number }>(
    `insert into stock_locations (shop_id, code, name, notes, created_by) values ($1, $2, $3, $4, $5) returning id`,
    [shopId, code, name, cleanText(input.notes, 300), actor.userId],
  );
  return { id: num(rows[0]?.id), code, name, notes: cleanText(input.notes, 300) };
}

export async function saveBin(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  input: { locationId: number; code: string; name: string },
): Promise<BinView> {
  allow(actor, "edit");
  const code = cleanCode(input.code);
  const name = cleanText(input.name, 120) || code;
  if (!code) throw new Error("Enter a bin code.");
  const locs = await q<{ id: string | number }>(
    `select id from stock_locations where shop_id = $1 and id = $2 and active`,
    [shopId, input.locationId],
  );
  if (!locs[0]) throw new Error("That location was not found.");
  const rows = await q<{ id: string | number }>(
    `insert into stock_bins (shop_id, location_id, code, name, created_by) values ($1, $2, $3, $4, $5) returning id`,
    [shopId, input.locationId, code, name, actor.userId],
  );
  return { id: num(rows[0]?.id), locationId: input.locationId, code, name };
}

async function onHandAt(q: Query, shopId: string, itemId: number, locationId: number, binId: number): Promise<number> {
  const rows = await q<{ qty: number }>(
    `select coalesce(sum(qty), 0) as qty from stock_ledger
      where shop_id = $1 and stock_item_id = $2 and location_id = $3 and bin_id = $4`,
    [shopId, itemId, locationId, binId],
  );
  return roundQty(Number(rows[0]?.qty) || 0);
}

function mayApprove(actor: Approver, requestedBy: string): { ok: boolean; reason: string } {
  return customLevelRule(APPROVE_LEVELS, 0, actor, { userId: requestedBy }, "timesheet");
}

export async function requestStockAdjust(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  input: { stockItemId: number; locationId: number; binId: number; qty: number; note: string; reason: AdjustReason },
): Promise<{ id: number }> {
  allow(actor, input.reason === "cycle" ? "admin" : "edit");
  const qty = roundQty(input.qty);
  if (qty === 0) throw new Error("Enter a quantity other than zero.");
  const note = cleanText(input.note, 500);
  if (note.length < 3) throw new Error(input.reason === "cycle" ? "Write what the count found." : "Write why the quantity changes.");
  const place = await placeOf(q, shopId, input.locationId, input.binId);
  if (!place) throw new Error("That bin is not in that location.");
  const items = await q<{ id: string | number }>(`select id from stock_items where shop_id = $1 and id = $2`, [shopId, input.stockItemId]);
  if (!items[0]) throw new Error("That item was not found.");
  if (qty < 0) {
    const have = await onHandAt(q, shopId, input.stockItemId, input.locationId, input.binId);
    if (have + qty < -0.0001) throw new Error("That bin does not have enough on hand.");
  }
  const rows = await q<{ id: string | number }>(
    `insert into stock_adjustments
       (shop_id, stock_item_id, location_id, bin_id, qty, note, reason, requested_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [shopId, input.stockItemId, input.locationId, input.binId, qty, note, input.reason, actor.userId],
  );
  return { id: num(rows[0]?.id) };
}

export async function requestCycleCount(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  input: { stockItemId: number; locationId: number; binId: number; counted: number; note: string },
): Promise<{ id: number }> {
  allow(actor, "admin");
  const counted = roundQty(input.counted);
  if (counted < 0) throw new Error("A count cannot be below zero.");
  const have = await onHandAt(q, shopId, input.stockItemId, input.locationId, input.binId);
  const delta = roundQty(counted - have);
  if (delta === 0) throw new Error("That bin already matches the count.");
  return requestStockAdjust(q, actor, shopId, {
    stockItemId: input.stockItemId,
    locationId: input.locationId,
    binId: input.binId,
    qty: delta,
    note: input.note,
    reason: "cycle",
  });
}

export async function decideStockAdjust(
  q: Query,
  actor: Approver,
  id: number,
  decision: "approved" | "rejected",
  reason = "",
): Promise<{ id: number; label: string; submitter: string; amount: number }> {
  const rows = await q<{
    id: string | number;
    stock_item_id: string | number;
    location_id: string | number;
    bin_id: string | number;
    qty: number;
    note: string;
    reason: string;
    requested_by: string;
    part_number: string;
    description: string;
    location_code: string;
    bin_code: string;
  }>(
    `select a.id, a.stock_item_id, a.location_id, a.bin_id, a.qty, a.note, a.reason, a.requested_by,
            i.part_number, i.description, l.code as location_code, b.code as bin_code
       from stock_adjustments a
       join stock_items i on i.id = a.stock_item_id
       join stock_locations l on l.id = a.location_id
       join stock_bins b on b.id = a.bin_id
      where a.shop_id = $1 and a.id = $2 and a.approval_status = 'pending'`,
    [actor.shopId, id],
  );
  const row = rows[0];
  if (!row) throw new Error("That adjustment is not waiting.");
  const rule = mayApprove(actor, row.requested_by);
  if (!rule.ok) throw new Error(rule.reason || "You cannot approve this adjustment.");
  const label = `${row.part_number || row.description} ${formatReceiptQty(Number(row.qty))} ${row.location_code}/${row.bin_code}`;
  if (decision === "rejected") {
    const why = cleanText(reason, 500);
    if (why.length < 3) throw new Error("Write the reason.");
    await q(
      `update stock_adjustments
          set approval_status = 'rejected', decided_by = $3, decided_at = now(), reject_reason = $4
        where shop_id = $1 and id = $2 and approval_status = 'pending'`,
      [actor.shopId, id, actor.userId, why],
    );
    return { id, label, submitter: row.requested_by, amount: 0 };
  }
  const qty = roundQty(Number(row.qty));
  if (qty < 0) {
    const have = await onHandAt(q, actor.shopId, num(row.stock_item_id), num(row.location_id), num(row.bin_id));
    if (have + qty < -0.0001) throw new Error("That bin does not have enough on hand.");
  }
  const ledger = await q<{ id: string | number }>(
    `insert into stock_ledger
       (shop_id, stock_item_id, location_id, bin_id, qty, kind, note, created_by)
     values ($1, $2, $3, $4, $5, 'adjust', $6, $7) returning id`,
    [actor.shopId, num(row.stock_item_id), num(row.location_id), num(row.bin_id), qty, row.note, actor.userId],
  );
  const updated = await q<{ id: string | number }>(
    `update stock_adjustments
        set approval_status = 'approved', decided_by = $3, decided_at = now(), ledger_id = $4
      where shop_id = $1 and id = $2 and approval_status = 'pending'
      returning id`,
    [actor.shopId, id, actor.userId, num(ledger[0]?.id)],
  );
  if (!updated.length) throw new Error("That adjustment changed. Refresh and try again.");
  await noteMfg(q, {
    shopId: actor.shopId,
    kind: "stock_adjusted",
    subjectKind: "stock_adjust",
    subjectId: String(id),
    actorId: actor.userId,
    title: `Stock adjusted ${row.part_number || row.description}`,
    detail: `${formatReceiptQty(qty)} · ${row.location_code} / ${row.bin_code}`,
    href: "/receiving",
    dedupeKey: `stock-adj:${id}`,
    recipientIds: await recipients(q, actor.shopId, row.requested_by),
  });
  return { id, label, submitter: row.requested_by, amount: 0 };
}

function formatReceiptQty(n: number): string {
  const rounded = roundQty(n);
  return rounded > 0 ? `+${rounded}` : String(rounded);
}

export async function moveStock(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  input: { stockItemId: number; fromLocationId: number; fromBinId: number; toLocationId: number; toBinId: number; qty: number },
): Promise<void> {
  allow(actor, "edit");
  const qty = roundQty(input.qty);
  if (!(qty > 0)) throw new Error("Quantity moved has to be more than zero.");
  if (input.fromBinId === input.toBinId) throw new Error("Pick a different bin.");
  const from = await placeOf(q, shopId, input.fromLocationId, input.fromBinId);
  const to = await placeOf(q, shopId, input.toLocationId, input.toBinId);
  if (!from || !to) throw new Error("That bin is not in that location.");
  const have = await onHandAt(q, shopId, input.stockItemId, input.fromLocationId, input.fromBinId);
  if (have + 0.0001 < qty) throw new Error("That bin does not have enough on hand.");
  await q(
    `insert into stock_ledger (shop_id, stock_item_id, location_id, bin_id, qty, kind, note, created_by)
     values ($1, $2, $3, $4, $5, 'move', $6, $7), ($1, $2, $8, $9, $10, 'move', $11, $7)`,
    [
      shopId,
      input.stockItemId,
      input.fromLocationId,
      input.fromBinId,
      -qty,
      `To ${to.location_code}/${to.bin_code}`,
      actor.userId,
      input.toLocationId,
      input.toBinId,
      qty,
      `From ${from.location_code}/${from.bin_code}`,
    ],
  );
}

export async function importStock(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  text: string,
  step: StepGate,
): Promise<{ lines: number }> {
  allow(actor, "admin");
  const parsed = parseStockImport(text);
  if (parsed.error) throw new Error(parsed.error);
  const { value } = await commitMajorStep(q, step.userId, "receiving.stock-import", step.grantId, step.env, "stock-import", async () => {
    for (const row of parsed.rows) {
      let locationId = num((await q<{ id: string | number }>(
        `select id from stock_locations where shop_id = $1 and code = $2`,
        [shopId, row.locationCode],
      ))[0]?.id);
      if (!locationId) {
        const saved = await saveLocation(q, { ...actor, userId: step.userId }, shopId, {
          code: row.locationCode,
          name: row.locationCode,
          notes: "",
        });
        locationId = saved.id;
      }
      let binId = num((await q<{ id: string | number }>(
        `select id from stock_bins where shop_id = $1 and location_id = $2 and code = $3`,
        [shopId, locationId, row.binCode],
      ))[0]?.id);
      if (!binId) {
        const saved = await saveBin(q, { ...actor, userId: step.userId }, shopId, {
          locationId,
          code: row.binCode,
          name: row.binCode,
        });
        binId = saved.id;
      }
      const itemId = await ensureItem(q, shopId, step.userId, {
        materialId: null,
        partNumber: row.partNumber,
        description: row.description,
        unit: row.unit,
      });
      await q(
        `insert into stock_ledger (shop_id, stock_item_id, location_id, bin_id, qty, kind, note, created_by)
         values ($1, $2, $3, $4, $5, 'import', 'Opening balance', $6)`,
        [shopId, itemId, locationId, binId, row.qty, step.userId],
      );
    }
    return { lines: parsed.rows.length };
  });
  return value;
}

export async function deleteLedger(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  ids: number[],
  step: StepGate,
): Promise<{ deleted: number }> {
  allow(actor, "admin");
  const clean = [...new Set(ids.map((id) => Math.floor(id)).filter((id) => id > 0))];
  if (!clean.length) throw new Error("Pick ledger rows to delete.");
  const { value } = await commitMajorStep(
    q,
    step.userId,
    "receiving.ledger-delete",
    step.grantId,
    step.env,
    "ledger",
    async () => {
      const rows = await q<{ id: string | number }>(
        `delete from stock_ledger
          where shop_id = $1 and id = any($2::bigint[])
            and set_config('crok.stock_ledger_delete', 'on', true) = 'on'
          returning id`,
        [shopId, clean],
      );
      return { deleted: rows.length };
    },
  );
  return value;
}

export async function readReceivingDesk(q: Query, actor: ManufacturingActor, shopId: string): Promise<ReceivingDeskView> {
  allow(actor, "view");
  const level = manufacturingAreaLevel(actor, "receiving");
  const receipts = await q<{
    id: string | number;
    number: string | null;
    kind: string;
    request_id: string | number | null;
    status: string;
    party: string;
    note: string;
    received_at: string;
  }>(
    `select id, number, kind, request_id, status, party, note, received_at::text as received_at
       from recv_receipts where shop_id = $1 order by id desc limit 200`,
    [shopId],
  );
  const lineMap = await linesFor(q, shopId, receipts.map((row) => num(row.id)));
  const locations = await q<{ id: string | number; code: string; name: string; notes: string }>(
    `select id, code, name, notes from stock_locations where shop_id = $1 and active order by code`,
    [shopId],
  );
  const bins = await q<{ id: string | number; location_id: string | number; code: string; name: string }>(
    `select id, location_id, code, name from stock_bins where shop_id = $1 and active order by code`,
    [shopId],
  );
  const onHand = await q<{
    stock_item_id: string | number;
    material_id: string | number | null;
    part_number: string;
    description: string;
    unit: string;
    location_id: string | number;
    location_code: string;
    bin_id: string | number;
    bin_code: string;
    qty: number;
  }>(
    `select l.stock_item_id, i.material_id, i.part_number, i.description, i.unit,
            l.location_id, loc.code as location_code, l.bin_id, b.code as bin_code, sum(l.qty) as qty
       from stock_ledger l
       join stock_items i on i.id = l.stock_item_id
       join stock_locations loc on loc.id = l.location_id
       join stock_bins b on b.id = l.bin_id
      where l.shop_id = $1 and l.location_id is not null and l.bin_id is not null
      group by l.stock_item_id, i.material_id, i.part_number, i.description, i.unit,
               l.location_id, loc.code, l.bin_id, b.code
     having abs(sum(l.qty)) > 0.00001
      order by loc.code, b.code, i.part_number`,
    [shopId],
  );
  const ledger = await q<{
    id: string | number;
    at: string;
    kind: string;
    part_number: string;
    description: string;
    location_code: string | null;
    bin_code: string | null;
    qty: number;
    note: string;
    created_by: string;
  }>(
    `select l.id, l.created_at::text as at, l.kind, i.part_number, i.description,
            loc.code as location_code, b.code as bin_code, l.qty, l.note, l.created_by
       from stock_ledger l
       join stock_items i on i.id = l.stock_item_id
       left join stock_locations loc on loc.id = l.location_id
       left join stock_bins b on b.id = l.bin_id
      where l.shop_id = $1
      order by l.id desc
      limit 80`,
    [shopId],
  );
  return {
    level: level === "none" ? "view" : level,
    receipts: receipts.flatMap((row) => {
      if (!isReceiptKind(row.kind)) return [];
      return [{
        id: num(row.id),
        number: row.number || "",
        kind: row.kind,
        requestId: row.request_id == null ? null : num(row.request_id),
        status: row.status,
        party: row.party,
        note: row.note,
        receivedAt: row.received_at,
        lines: lineMap.get(num(row.id)) ?? [],
      }];
    }),
    locations: locations.map((row) => ({ id: num(row.id), code: row.code, name: row.name, notes: row.notes })),
    bins: bins.map((row) => ({ id: num(row.id), locationId: num(row.location_id), code: row.code, name: row.name })),
    onHand: onHand.map((row) => ({
      stockItemId: num(row.stock_item_id),
      materialId: row.material_id == null ? null : num(row.material_id),
      partNumber: row.part_number,
      description: row.description,
      unit: row.unit,
      locationId: num(row.location_id),
      locationCode: row.location_code,
      binId: num(row.bin_id),
      binCode: row.bin_code,
      qty: roundQty(Number(row.qty) || 0),
    })),
    ledger: ledger.map((row) => ({
      id: num(row.id),
      at: row.at,
      kind: row.kind,
      partNumber: row.part_number,
      description: row.description,
      locationCode: row.location_code || "",
      binCode: row.bin_code || "",
      qty: roundQty(Number(row.qty) || 0),
      note: row.note,
      createdBy: row.created_by,
    })),
    openOrders: await listOpenOrders(q, shopId),
  };
}

async function listOpenOrders(q: Query, shopId: string): Promise<OpenPo[]> {
  try {
    const rows = await q<{
      id: string | number;
      order_ref: string | null;
      vendor: string | null;
      material_id: string | number;
      part_number: string;
      description: string;
      unit: string;
      qty: number;
      received: number;
    }>(
      `select r.id, r.order_ref, r.vendor, m.id as material_id, m.part_number, m.description, m.unit, m.qty,
              coalesce((select sum(l.qty) from purchase_receipt_lines l where l.material_id = m.id and l.request_id = r.id), 0) as received
         from purchase_requests r
         join job_materials m on m.request_id = r.id
         left join field_jobs f on f.id = r.field_job_id
        where (r.shop_id = $1 or f.shop_id = $1)
          and r.status in ('ordered', 'partial')
          and coalesce(btrim(r.approved_by), '') <> ''
        order by r.id, m.id`,
      [shopId],
    );
    const map = new Map<number, OpenPo>();
    for (const row of rows) {
      const id = num(row.id);
      const order = map.get(id) ?? { id, orderRef: row.order_ref || `PO ${id}`, vendor: row.vendor || "", lines: [] };
      const qty = Number(row.qty) || 0;
      const received = Number(row.received) || 0;
      if (qty - received > 0.0001) {
        order.lines.push({
          materialId: num(row.material_id),
          partNumber: row.part_number,
          description: row.description,
          unit: row.unit || "ea",
          qty,
          received,
        });
      }
      map.set(id, order);
    }
    return [...map.values()].filter((order) => order.lines.length > 0);
  } catch (err) {
    if (missingRelation(err)) return [];
    throw err;
  }
}

export async function appendStockAdjustQueue(q: Query, actor: Approver, items: QueueItem[], view: string): Promise<QueueItem[]> {
  const status = view === "approved" ? "approved" : view === "rejected" ? "rejected" : view === "pending" ? "pending" : "";
  if (!status) return items;
  try {
    const rows = await q<{
      id: string | number;
      qty: number;
      note: string;
      reason: string;
      requested_by: string;
      requested_at: string;
      decided_by: string;
      decided_at: string | null;
      part_number: string;
      description: string;
      location_code: string;
      bin_code: string;
    }>(
      `select a.id, a.qty, a.note, a.reason, a.requested_by, a.requested_at::text as requested_at,
              a.decided_by, a.decided_at::text as decided_at, i.part_number, i.description,
              l.code as location_code, b.code as bin_code
         from stock_adjustments a
         join stock_items i on i.id = a.stock_item_id
         join stock_locations l on l.id = a.location_id
         join stock_bins b on b.id = a.bin_id
        where a.shop_id = $1 and a.approval_status = $2
        order by a.id`,
      [actor.shopId, status],
    );
    const extra: QueueItem[] = rows.map((row) => {
      const rule = mayApprove(actor, row.requested_by);
      const approvalStatus = status === "approved" ? "approved" : status === "rejected" ? "rejected" : "pending";
      const id = num(row.id);
      return {
        key: `stock_adjust:${id}`,
        ref: { kind: "stock_adjust", id },
        kind: "stock_adjust",
        userId: row.requested_by,
        name: row.requested_by,
        supervisor: "",
        status: approvalStatus,
        title: `Stock ${row.reason === "cycle" ? "count" : "adjust"} ${row.part_number || row.description}`.trim(),
        detail: `${formatReceiptQty(Number(row.qty))} · ${row.location_code} / ${row.bin_code} · ${row.note}`,
        amount: 0,
        hours: 0,
        date: "",
        submittedAt: row.requested_at,
        rejectReason: "",
        decidedBy: row.decided_by,
        decidedAt: row.decided_at ?? "",
        canApprove: approvalStatus === "pending" && rule.ok,
        canReopen: false,
        why: rule.ok ? "" : rule.reason,
        documentId: null,
        filename: "",
      };
    });
    return [...items, ...extra];
  } catch (err) {
    if (missingRelation(err)) return items;
    throw err;
  }
}
