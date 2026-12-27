/**
 * Shipping desk. A shipment starts from a completed work order, a job, or on its own.
 * Stock lines post a stock-out when the shipment ships, and only when Receiving is open.
 * Writes re-check the person's Shipping level. A short level is not_found.
 */
import type { Query } from "../approvals-settings.ts";
import { commitMajorStep } from "../auth/mfa-methods-core.ts";
import { requireCleanUpload } from "../file-scan.ts";
import { assertModuleOpen, isModuleNotFound, MODULE_NOT_FOUND, type ModuleNotFound } from "../module-gate.ts";
import { noteMfg, shipmentAudience } from "./notify.ts";
import { roundQty } from "./receiving-core.ts";
import { manufacturingAreaLevel, type ManufacturingAccess, type ManufacturingActor } from "./roles.ts";
import {
  MANUFACTURE_OFF_NOTE,
  STOCK_OFF_NOTE,
  cleanShipText,
  formatShipmentNumber,
  isShipToKind,
  isShipmentSource,
  nextShipmentStatus,
  parseShipmentImport,
  preparePodFile,
  shipmentStatusLabel,
  shippingAllows,
  stockOutBlock,
  type ShipToKind,
  type ShipmentSource,
  type ShipmentStatus,
} from "./shipping-core.ts";
import { chooseBin, onHandAt, postStockOut, receivingIsOpen } from "./stock-post.ts";

export class ShippingDenied extends Error {
  constructor() {
    super("not_found");
    this.name = "ShippingDenied";
  }
}

export type StepGate = { userId: string; grantId: string; env: Record<string, string | undefined> };

export type ShipmentLineInput = {
  description: string;
  qty: number;
  unit: string;
  partNumber?: string;
  stockItemId?: number | null;
  locationId?: number | null;
  binId?: number | null;
  workOrderId?: number | null;
};

export type ShipmentDraft = {
  source: ShipmentSource;
  workOrderId: number | null;
  jobId: number | null;
  workOrderIds: number[];
  carrier: string;
  service: string;
  shipToKind: ShipToKind;
  shipToName: string;
  shipToLine1: string;
  shipToLine2: string;
  shipToCity: string;
  shipToRegion: string;
  shipToPostal: string;
  note: string;
  lines: ShipmentLineInput[];
};

export type ShipmentLineView = {
  id: number;
  workOrderId: number | null;
  stockItemId: number | null;
  locationId: number | null;
  binId: number | null;
  partNumber: string;
  description: string;
  unit: string;
  qty: number;
  posted: boolean;
};

export type ShipmentPackageView = {
  id: number;
  label: string;
  weight: number;
  weightUnit: string;
  length: number;
  width: number;
  height: number;
  dimUnit: string;
};

export type ShipmentView = {
  id: number;
  number: string;
  source: ShipmentSource;
  status: ShipmentStatus;
  statusLabel: string;
  jobId: number | null;
  jobLabel: string;
  carrier: string;
  service: string;
  shipToKind: ShipToKind;
  shipToName: string;
  shipToLine1: string;
  shipToLine2: string;
  shipToCity: string;
  shipToRegion: string;
  shipToPostal: string;
  note: string;
  stockNote: string;
  workOrderIds: number[];
  workOrderLabels: string[];
  lines: ShipmentLineView[];
  packages: ShipmentPackageView[];
  tracking: { id: number; trackingNumber: string }[];
};

export type StockChoice = {
  stockItemId: number;
  partNumber: string;
  description: string;
  unit: string;
  locationId: number;
  binId: number;
  locationCode: string;
  binCode: string;
  qty: number;
};

export type ShippingDeskView = {
  level: Exclude<ManufacturingAccess, "none">;
  stockLive: boolean;
  manufactureOpen: boolean;
  stockNote: string;
  manufactureNote: string;
  shipments: ShipmentView[];
  jobs: { id: number; number: string; name: string }[];
  completedOrders: { id: number; number: string; title: string; jobId: number | null }[];
  stock: StockChoice[];
};

export type ShipmentNotice = {
  id: number;
  kind: string;
  title: string;
  detail: string;
  href: string;
  mark: string;
  statusLabel: string;
};

export type ShipmentPrint = {
  kind: "pack" | "bol";
  title: string;
  number: string;
  statusLabel: string;
  carrier: string;
  service: string;
  tracking: string[];
  shipTo: string[];
  lines: { partNumber: string; description: string; qty: number; unit: string }[];
  packages: ShipmentPackageView[];
  stockNote: string;
};

function num(value: string | number | null | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function allow(actor: ManufacturingActor, need: ManufacturingAccess) {
  if (!shippingAllows(manufacturingAreaLevel(actor, "shipping"), need)) throw new ShippingDenied();
}

async function moduleOpen(q: Query, moduleId: string): Promise<boolean> {
  const gate = await assertModuleOpen({ query: q }, moduleId);
  return !isModuleNotFound(gate);
}

/** Closed module, or a level below the action, is the same 404. */
export async function openShipping(
  sql: { query: Query },
  actor: ManufacturingActor,
  need: ManufacturingAccess,
): Promise<ManufacturingAccess | ModuleNotFound> {
  const gate = await assertModuleOpen(sql, "shipping");
  if (isModuleNotFound(gate)) return MODULE_NOT_FOUND;
  const level = manufacturingAreaLevel(actor, "shipping");
  if (!shippingAllows(level, need)) return MODULE_NOT_FOUND;
  return level;
}

async function nextNumber(q: Query, shopId: string): Promise<string> {
  const rows = await q<{ n: string | number }>(
    `insert into ship_pools (shop_id, next_no) values ($1, 2)
     on conflict (shop_id) do update set next_no = ship_pools.next_no + 1
     returning next_no - 1 as n`,
    [shopId],
  );
  return formatShipmentNumber(num(rows[0]?.n) || 1);
}

type JobRow = { id: number; number: string; name: string; pm_user: string | null };

async function loadJob(q: Query, shopId: string, jobId: number): Promise<JobRow | null> {
  const rows = await q<{ id: string | number; number: string; name: string; pm_user: string | null }>(
    `select f.id, coalesce(f.number, '') as number, coalesce(f.name, '') as name, e.user_id as pm_user
       from field_jobs f
       left join employees e on e.id = f.pm_employee_id and e.shop_id = f.shop_id and e.active is not false
      where f.id = $1 and f.shop_id = $2`,
    [jobId, shopId],
  ).catch(() => [] as { id: string | number; number: string; name: string; pm_user: string | null }[]);
  const row = rows[0];
  if (!row) return null;
  return { id: num(row.id), number: row.number, name: row.name, pm_user: row.pm_user };
}

type OrderRow = { id: number; number: string; title: string; status: string; fieldJobId: number | null };

async function loadOrder(q: Query, shopId: string, id: number): Promise<OrderRow | null> {
  const rows = await q<{
    id: string | number; number: string | null; title: string; status: string; field_job_id: string | number | null;
  }>(
    `select id, number, title, status, field_job_id from work_orders where shop_id = $1 and id = $2`,
    [shopId, id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: num(row.id),
    number: row.number ?? "",
    title: row.title,
    status: row.status,
    fieldJobId: row.field_job_id == null ? null : num(row.field_job_id),
  };
}

async function assertCompleteOrder(q: Query, shopId: string, id: number, jobId: number | null): Promise<OrderRow> {
  const order = await loadOrder(q, shopId, id);
  if (!order) throw new Error("That work order was not found.");
  if (order.status !== "complete" && order.status !== "shipped") {
    throw new Error("Only a completed work order can ship.");
  }
  if (jobId != null && order.fieldJobId !== jobId) throw new Error("That work order is on a different job.");
  return order;
}

function cleanLine(input: ShipmentLineInput, stockLive: boolean): ShipmentLineInput {
  const description = cleanShipText(input.description, 300);
  const qty = roundQty(input.qty);
  if (!description) throw new Error("Name the line.");
  if (!(qty > 0)) throw new Error("Enter a quantity.");
  const stockItemId = stockLive && input.stockItemId != null && input.stockItemId > 0 ? input.stockItemId : null;
  const binId = stockLive && stockItemId != null && input.binId != null && input.binId > 0 ? input.binId : null;
  return {
    description,
    qty,
    unit: cleanShipText(input.unit || "ea", 20) || "ea",
    partNumber: cleanShipText(input.partNumber ?? "", 80),
    stockItemId,
    binId,
    workOrderId: input.workOrderId != null && input.workOrderId > 0 ? input.workOrderId : null,
  };
}

async function placeForBin(
  q: Query,
  shopId: string,
  binId: number | null,
): Promise<{ locationId: number | null; binId: number | null }> {
  if (binId == null) return { locationId: null, binId: null };
  const place = await chooseBin(q, shopId, 0, binId, null).catch(() => null);
  if (!place) throw new Error("That bin was not found.");
  return place;
}

async function insertLine(q: Query, shopId: string, shipmentId: number, line: ShipmentLineInput, sort: number): Promise<void> {
  const place = line.binId != null ? await placeForBin(q, shopId, line.binId) : { locationId: null, binId: null };
  await q(
    `insert into shipment_lines
       (shop_id, shipment_id, work_order_id, stock_item_id, location_id, bin_id, part_number, description, unit, qty, sort_order)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      shopId,
      shipmentId,
      line.workOrderId ?? null,
      line.stockItemId ?? null,
      place.locationId,
      place.binId,
      line.partNumber ?? "",
      line.description,
      line.unit,
      line.qty,
      sort,
    ],
  );
}

async function linesFromOrders(q: Query, shopId: string, orderIds: number[], stockLive: boolean): Promise<ShipmentLineInput[]> {
  if (!orderIds.length) return [];
  const rows = await q<{
    work_order_id: string | number;
    part_number: string;
    description: string;
    unit: string;
    qty: string | number;
    picked_qty: string | number;
    stock_item_id: string | number | null;
    bin_id: string | number | null;
    title: string;
  }>(
    `select l.work_order_id, l.part_number, l.description, l.unit, l.qty, l.picked_qty, l.stock_item_id, l.bin_id, w.title
       from work_order_bom_lines l
       join work_orders w on w.id = l.work_order_id
      where l.shop_id = $1 and l.work_order_id = any($2::bigint[])
      order by l.work_order_id, l.sort_order, l.id`,
    [shopId, orderIds],
  );
  if (!rows.length) {
    const orders = await q<{ id: string | number; title: string }>(
      `select id, title from work_orders where shop_id = $1 and id = any($2::bigint[]) order by id`,
      [shopId, orderIds],
    );
    return orders.map((order) => ({
      description: cleanShipText(order.title, 300) || "Finished goods",
      qty: 1,
      unit: "ea",
      workOrderId: num(order.id),
    }));
  }
  const out: ShipmentLineInput[] = [];
  for (const row of rows) {
    const picked = roundQty(Number(row.picked_qty) || 0);
    const qty = picked > 0 ? picked : roundQty(Number(row.qty) || 0);
    if (!(qty > 0)) continue;
    const stockItemId = row.stock_item_id == null ? null : num(row.stock_item_id);
    let binId = row.bin_id == null ? null : num(row.bin_id);
    if (stockLive && stockItemId) {
      const chosen = await chooseBin(q, shopId, stockItemId, null, binId);
      binId = chosen?.binId ?? null;
    }
    out.push({
      description: row.description,
      qty,
      unit: row.unit || "ea",
      partNumber: row.part_number,
      stockItemId: stockLive ? stockItemId : null,
      binId: stockLive ? binId : null,
      workOrderId: num(row.work_order_id),
    });
  }
  return out;
}

async function readOne(q: Query, shopId: string, id: number): Promise<ShipmentView> {
  const all = await loadShipments(q, shopId, id);
  const row = all[0];
  if (!row) throw new Error("That shipment was not found.");
  return row;
}

async function loadShipments(q: Query, shopId: string, onlyId?: number): Promise<ShipmentView[]> {
  const heads = await q<{
    id: string | number; number: string | null; source: string; status: string; job_id: string | number | null;
    carrier: string; service: string; ship_to_kind: string; ship_to_name: string; ship_to_line1: string;
    ship_to_line2: string; ship_to_city: string; ship_to_region: string; ship_to_postal: string;
    note: string; stock_note: string;
  }>(
    `select id, number, source, status, job_id, carrier, service, ship_to_kind, ship_to_name,
            ship_to_line1, ship_to_line2, ship_to_city, ship_to_region, ship_to_postal, note, stock_note
       from shipments
      where shop_id = $1 and ($2::bigint is null or id = $2)
      order by id desc
      limit 200`,
    [shopId, onlyId ?? null],
  );
  if (!heads.length) return [];
  const ids = heads.map((row) => num(row.id));
  const [lines, packages, tracking, orders, jobs] = await Promise.all([
    q<{
      id: string | number; shipment_id: string | number; work_order_id: string | number | null;
      stock_item_id: string | number | null; location_id: string | number | null; bin_id: string | number | null;
      part_number: string; description: string; unit: string; qty: string | number; ledger_id: string | number | null;
    }>(
      `select id, shipment_id, work_order_id, stock_item_id, location_id, bin_id, part_number, description, unit, qty, ledger_id
         from shipment_lines where shop_id = $1 and shipment_id = any($2::bigint[])
        order by sort_order, id`,
      [shopId, ids],
    ),
    q<{
      id: string | number; shipment_id: string | number; label: string; weight: string | number; weight_unit: string;
      length: string | number; width: string | number; height: string | number; dim_unit: string;
    }>(
      `select id, shipment_id, label, weight, weight_unit, length, width, height, dim_unit
         from shipment_packages where shop_id = $1 and shipment_id = any($2::bigint[])
        order by sort_order, id`,
      [shopId, ids],
    ),
    q<{ id: string | number; shipment_id: string | number; tracking_number: string }>(
      `select id, shipment_id, tracking_number from shipment_tracking
        where shop_id = $1 and shipment_id = any($2::bigint[])
        order by sort_order, id`,
      [shopId, ids],
    ),
    q<{ shipment_id: string | number; work_order_id: string | number; number: string | null; title: string }>(
      `select o.shipment_id, o.work_order_id, w.number, w.title
         from shipment_orders o
         join work_orders w on w.id = o.work_order_id
        where o.shop_id = $1 and o.shipment_id = any($2::bigint[])
        order by w.id`,
      [shopId, ids],
    ),
    q<{ id: string | number; number: string; name: string }>(
      `select id, coalesce(number, '') as number, coalesce(name, '') as name
         from field_jobs where shop_id = $1 and id = any($2::int[])`,
      [shopId, heads.map((row) => row.job_id).filter((id): id is string | number => id != null).map((id) => num(id))],
    ).catch(() => [] as { id: string | number; number: string; name: string }[]),
  ]);
  const jobName = new Map(jobs.map((row) => [num(row.id), [row.number, row.name].filter(Boolean).join(" ")]));
  const by = <T extends { shipment_id: string | number }>(rows: T[]) => {
    const map = new Map<number, T[]>();
    for (const row of rows) {
      const key = num(row.shipment_id);
      map.set(key, [...(map.get(key) ?? []), row]);
    }
    return map;
  };
  const lineMap = by(lines);
  const packageMap = by(packages);
  const trackMap = by(tracking);
  const orderMap = by(orders);
  return heads.map((row) => {
    const id = num(row.id);
    const linked = orderMap.get(id) ?? [];
    const status = row.status as ShipmentStatus;
    return {
      id,
      number: row.number || "Draft",
      source: row.source as ShipmentSource,
      status,
      statusLabel: shipmentStatusLabel(status),
      jobId: row.job_id == null ? null : num(row.job_id),
      jobLabel: row.job_id == null ? "" : jobName.get(num(row.job_id)) ?? "",
      carrier: row.carrier,
      service: row.service,
      shipToKind: (isShipToKind(row.ship_to_kind) ? row.ship_to_kind : "free") as ShipToKind,
      shipToName: row.ship_to_name,
      shipToLine1: row.ship_to_line1,
      shipToLine2: row.ship_to_line2,
      shipToCity: row.ship_to_city,
      shipToRegion: row.ship_to_region,
      shipToPostal: row.ship_to_postal,
      note: row.note,
      stockNote: row.stock_note,
      workOrderIds: linked.map((item) => num(item.work_order_id)),
      workOrderLabels: linked.map((item) => item.number || item.title),
      lines: (lineMap.get(id) ?? []).map((line) => ({
        id: num(line.id),
        workOrderId: line.work_order_id == null ? null : num(line.work_order_id),
        stockItemId: line.stock_item_id == null ? null : num(line.stock_item_id),
        locationId: line.location_id == null ? null : num(line.location_id),
        binId: line.bin_id == null ? null : num(line.bin_id),
        partNumber: line.part_number,
        description: line.description,
        unit: line.unit,
        qty: roundQty(Number(line.qty) || 0),
        posted: line.ledger_id != null,
      })),
      packages: (packageMap.get(id) ?? []).map((item) => ({
        id: num(item.id),
        label: item.label,
        weight: Number(item.weight) || 0,
        weightUnit: item.weight_unit,
        length: Number(item.length) || 0,
        width: Number(item.width) || 0,
        height: Number(item.height) || 0,
        dimUnit: item.dim_unit,
      })),
      tracking: (trackMap.get(id) ?? []).map((item) => ({ id: num(item.id), trackingNumber: item.tracking_number })),
    };
  });
}

export async function readShippingDesk(q: Query, actor: ManufacturingActor, shopId: string): Promise<ShippingDeskView> {
  allow(actor, "view");
  const [stockLive, manufactureOpen] = await Promise.all([moduleOpen(q, "receiving"), moduleOpen(q, "manufacture")]);
  const shipments = await loadShipments(q, shopId);
  const jobs = await q<{ id: string | number; number: string; name: string }>(
    `select id, coalesce(number, '') as number, coalesce(name, '') as name
       from field_jobs where shop_id = $1 order by id desc limit 100`,
    [shopId],
  ).catch(() => [] as { id: string | number; number: string; name: string }[]);
  const completedOrders = manufactureOpen
    ? await q<{ id: string | number; number: string | null; title: string; field_job_id: string | number | null }>(
        `select id, number, title, field_job_id from work_orders
          where shop_id = $1 and status = 'complete' order by id desc limit 100`,
        [shopId],
      )
    : [];
  const stock = stockLive ? await stockChoices(q, shopId) : [];
  const level = manufacturingAreaLevel(actor, "shipping");
  return {
    level: level === "none" ? "view" : level,
    stockLive,
    manufactureOpen,
    stockNote: stockLive ? "" : STOCK_OFF_NOTE,
    manufactureNote: manufactureOpen ? "" : MANUFACTURE_OFF_NOTE,
    shipments,
    jobs: jobs.map((row) => ({ id: num(row.id), number: row.number, name: row.name })),
    completedOrders: completedOrders.map((row) => ({
      id: num(row.id),
      number: row.number ?? "",
      title: row.title,
      jobId: row.field_job_id == null ? null : num(row.field_job_id),
    })),
    stock,
  };
}

async function stockChoices(q: Query, shopId: string): Promise<StockChoice[]> {
  const rows = await q<{
    id: string | number; part_number: string; description: string; unit: string;
    location_id: string | number; location_code: string; bin_id: string | number; bin_code: string; qty: string | number;
  }>(
    `select i.id, i.part_number, i.description, i.unit,
            l.location_id, loc.code as location_code, l.bin_id, b.code as bin_code, sum(l.qty) as qty
       from stock_items i
       join stock_ledger l on l.stock_item_id = i.id and l.shop_id = i.shop_id
       join stock_locations loc on loc.id = l.location_id
       join stock_bins b on b.id = l.bin_id
      where i.shop_id = $1 and l.location_id is not null and l.bin_id is not null
      group by i.id, i.part_number, i.description, i.unit, l.location_id, loc.code, l.bin_id, b.code
     having sum(l.qty) > 0
      order by i.part_number, b.code
      limit 200`,
    [shopId],
  );
  return rows.map((row) => ({
    stockItemId: num(row.id),
    partNumber: row.part_number,
    description: row.description,
    unit: row.unit,
    locationId: num(row.location_id),
    binId: num(row.bin_id),
    locationCode: row.location_code,
    binCode: row.bin_code,
    qty: roundQty(Number(row.qty) || 0),
  }));
}

export async function createShipment(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  input: ShipmentDraft,
): Promise<ShipmentView> {
  allow(actor, "edit");
  if (!isShipmentSource(input.source)) throw new Error("Choose where this shipment starts.");
  const stockLive = await receivingIsOpen(q);
  const manufactureOpen = await moduleOpen(q, "manufacture");
  let jobId: number | null = null;
  let orderIds: number[] = [];
  if (input.source === "wo") {
    if (!manufactureOpen) throw new Error(MANUFACTURE_OFF_NOTE);
    const id = input.workOrderId ?? 0;
    const order = await assertCompleteOrder(q, shopId, id, null);
    jobId = order.fieldJobId;
    orderIds = [order.id];
  } else if (input.source === "job") {
    const id = input.jobId ?? 0;
    const job = await loadJob(q, shopId, id);
    if (!job) throw new Error("That job was not found.");
    jobId = job.id;
    const wanted = [...new Set(input.workOrderIds.map((item) => Math.floor(item)).filter((item) => item > 0))];
    if (wanted.length && !manufactureOpen) throw new Error(MANUFACTURE_OFF_NOTE);
    for (const orderId of wanted) {
      const order = await assertCompleteOrder(q, shopId, orderId, job.id);
      orderIds.push(order.id);
    }
  } else if (input.workOrderId || input.jobId || input.workOrderIds.length) {
    throw new Error("An ad hoc shipment has no job and no work order.");
  }
  const provided = input.lines.map((line) => cleanLine(line, stockLive));
  const lines = provided.length ? provided : await linesFromOrders(q, shopId, orderIds, stockLive);
  const job = jobId == null ? null : await loadJob(q, shopId, jobId);
  const shipToName = cleanShipText(input.shipToName, 120) || cleanShipText(job?.name ?? "", 120);
  const number = await nextNumber(q, shopId);
  const rows = await q<{ id: string | number }>(
    `insert into shipments (
       shop_id, number, source, status, job_id, carrier, service, ship_to_kind, ship_to_name,
       ship_to_line1, ship_to_line2, ship_to_city, ship_to_region, ship_to_postal, note, created_by
     ) values ($1, $2, $3, 'draft', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     returning id`,
    [
      shopId,
      number,
      input.source,
      jobId,
      cleanShipText(input.carrier, 80),
      cleanShipText(input.service, 80),
      isShipToKind(input.shipToKind) ? input.shipToKind : "free",
      shipToName,
      cleanShipText(input.shipToLine1, 160),
      cleanShipText(input.shipToLine2, 160),
      cleanShipText(input.shipToCity, 80),
      cleanShipText(input.shipToRegion, 40),
      cleanShipText(input.shipToPostal, 20),
      cleanShipText(input.note, 500),
      actor.userId,
    ],
  );
  const id = num(rows[0]?.id);
  for (const orderId of orderIds) {
    await q(
      `insert into shipment_orders (shop_id, shipment_id, work_order_id) values ($1, $2, $3)`,
      [shopId, id, orderId],
    );
  }
  let sort = 0;
  for (const line of lines) {
    await insertLine(q, shopId, id, line, sort);
    sort += 1;
  }
  return readOne(q, shopId, id);
}

async function draftOf(q: Query, shopId: string, id: number, statuses: string[]): Promise<{ id: number; status: string }> {
  const rows = await q<{ id: string | number; status: string }>(
    `select id, status from shipments where shop_id = $1 and id = $2`,
    [shopId, id],
  );
  const row = rows[0];
  if (!row) throw new Error("That shipment was not found.");
  if (!statuses.includes(row.status)) throw new Error("That shipment can no longer be changed.");
  return { id: num(row.id), status: row.status };
}

export async function saveShipmentDraft(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  input: { id: number } & Pick<
    ShipmentDraft,
    "carrier" | "service" | "shipToKind" | "shipToName" | "shipToLine1" | "shipToLine2" | "shipToCity" | "shipToRegion" | "shipToPostal" | "note"
  >,
): Promise<ShipmentView> {
  allow(actor, "edit");
  await draftOf(q, shopId, input.id, ["draft", "packed"]);
  await q(
    `update shipments set carrier = $3, service = $4, ship_to_kind = $5, ship_to_name = $6,
            ship_to_line1 = $7, ship_to_line2 = $8, ship_to_city = $9, ship_to_region = $10,
            ship_to_postal = $11, note = $12, updated_at = now()
      where shop_id = $1 and id = $2`,
    [
      shopId,
      input.id,
      cleanShipText(input.carrier, 80),
      cleanShipText(input.service, 80),
      isShipToKind(input.shipToKind) ? input.shipToKind : "free",
      cleanShipText(input.shipToName, 120),
      cleanShipText(input.shipToLine1, 160),
      cleanShipText(input.shipToLine2, 160),
      cleanShipText(input.shipToCity, 80),
      cleanShipText(input.shipToRegion, 40),
      cleanShipText(input.shipToPostal, 20),
      cleanShipText(input.note, 500),
    ],
  );
  return readOne(q, shopId, input.id);
}

export async function addShipmentLine(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  shipmentId: number,
  input: ShipmentLineInput,
): Promise<ShipmentView> {
  allow(actor, "edit");
  await draftOf(q, shopId, shipmentId, ["draft"]);
  const line = cleanLine(input, await receivingIsOpen(q));
  const count = await q<{ n: string | number }>(
    `select count(*)::int as n from shipment_lines where shop_id = $1 and shipment_id = $2`,
    [shopId, shipmentId],
  );
  await insertLine(q, shopId, shipmentId, line, num(count[0]?.n));
  return readOne(q, shopId, shipmentId);
}

export async function removeShipmentLine(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  lineId: number,
): Promise<ShipmentView> {
  allow(actor, "edit");
  const rows = await q<{ shipment_id: string | number; status: string }>(
    `select l.shipment_id, s.status from shipment_lines l
       join shipments s on s.id = l.shipment_id
      where l.shop_id = $1 and l.id = $2`,
    [shopId, lineId],
  );
  const row = rows[0];
  if (!row) throw new Error("That line was not found.");
  if (row.status !== "draft") throw new Error("That shipment can no longer be changed.");
  await q(`delete from shipment_lines where shop_id = $1 and id = $2`, [shopId, lineId]);
  return readOne(q, shopId, num(row.shipment_id));
}

export async function addShipmentPackage(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  input: { shipmentId: number; label: string; weight: number; weightUnit: string; length: number; width: number; height: number; dimUnit: string },
): Promise<ShipmentView> {
  allow(actor, "edit");
  await draftOf(q, shopId, input.shipmentId, ["draft", "packed"]);
  const weightUnit = input.weightUnit === "kg" ? "kg" : "lb";
  const dimUnit = input.dimUnit === "cm" ? "cm" : "in";
  const weight = Number(input.weight);
  const length = Number(input.length);
  const width = Number(input.width);
  const height = Number(input.height);
  if (![weight, length, width, height].every((n) => Number.isFinite(n) && n >= 0)) throw new Error("Enter the weight and the size.");
  await q(
    `insert into shipment_packages
       (shop_id, shipment_id, label, weight, weight_unit, length, width, height, dim_unit, sort_order)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9,
       (select count(*)::int from shipment_packages where shipment_id = $2))`,
    [shopId, input.shipmentId, cleanShipText(input.label, 40), weight, weightUnit, length, width, height, dimUnit],
  );
  return readOne(q, shopId, input.shipmentId);
}

export async function addShipmentTracking(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  shipmentId: number,
  trackingNumber: string,
): Promise<ShipmentView> {
  allow(actor, "edit");
  await draftOf(q, shopId, shipmentId, ["draft", "packed", "shipped"]);
  const number = cleanShipText(trackingNumber, 80);
  if (!number) throw new Error("Enter a tracking number.");
  await q(
    `insert into shipment_tracking (shop_id, shipment_id, tracking_number, sort_order)
     values ($1, $2, $3, (select count(*)::int from shipment_tracking where shipment_id = $2))`,
    [shopId, shipmentId, number],
  );
  return readOne(q, shopId, shipmentId);
}

export async function packShipment(q: Query, actor: ManufacturingActor, shopId: string, id: number): Promise<ShipmentView> {
  allow(actor, "edit");
  const row = await draftOf(q, shopId, id, ["draft"]);
  const next = nextShipmentStatus(row.status, "pack");
  if (!next) throw new Error("That shipment cannot be packed.");
  const lines = await q<{ n: string | number }>(
    `select count(*)::int as n from shipment_lines where shop_id = $1 and shipment_id = $2`,
    [shopId, id],
  );
  if (num(lines[0]?.n) < 1) throw new Error("Add a line before packing.");
  await q(
    `update shipments set status = 'packed', packed_at = now(), updated_at = now() where shop_id = $1 and id = $2`,
    [shopId, id],
  );
  return readOne(q, shopId, id);
}

async function emitShipment(
  q: Query,
  shopId: string,
  actorId: string,
  view: ShipmentView,
  kind: "shipment.shipped" | "shipment.delivered",
): Promise<void> {
  const job = view.jobId == null ? null : await loadJob(q, shopId, view.jobId);
  const detail = [view.jobLabel, view.workOrderLabels.join(", ")].filter(Boolean).join(" · ") || view.shipToName || "No job";
  await noteMfg(q, {
    shopId,
    kind,
    subjectKind: "shipment",
    subjectId: String(view.id),
    actorId,
    title: kind === "shipment.delivered" ? `Delivered: ${view.number}` : `Shipped: ${view.number}`,
    detail,
    href: `/shipping?shipment=${view.id}`,
    dedupeKey: kind === "shipment.delivered" ? `shipment-delivered:${view.id}` : `shipment-shipped:${view.id}`,
    recipientIds: await shipmentAudience(q, shopId, job?.pm_user ?? null),
  });
}

async function shipmentNeedsOverride(q: Query, shopId: string, id: number): Promise<boolean> {
  if (!(await receivingIsOpen(q))) return false;
  const lines = await q<{
    stock_item_id: string | number | null;
    location_id: string | number | null;
    bin_id: string | number | null;
    qty: string | number;
  }>(
    `select stock_item_id, location_id, bin_id, qty from shipment_lines
      where shop_id = $1 and shipment_id = $2 and stock_item_id is not null and ledger_id is null`,
    [shopId, id],
  );
  const grouped = new Map<string, { item: number; location: number; bin: number; qty: number }>();
  for (const line of lines) {
    if (line.location_id == null || line.bin_id == null) throw new Error("Choose a bin for each stock line.");
    const key = `${num(line.stock_item_id)}:${num(line.location_id)}:${num(line.bin_id)}`;
    const current = grouped.get(key) ?? {
      item: num(line.stock_item_id),
      location: num(line.location_id),
      bin: num(line.bin_id),
      qty: 0,
    };
    current.qty = roundQty(current.qty + Number(line.qty));
    grouped.set(key, current);
  }
  for (const group of grouped.values()) {
    const have = await onHandAt(q, shopId, group.item, group.location, group.bin);
    if (stockOutBlock(have, group.qty, false)) return true;
  }
  return false;
}

async function postShipmentStock(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  id: number,
  override: boolean,
): Promise<string> {
  const stockLive = await receivingIsOpen(q);
  if (!stockLive) return STOCK_OFF_NOTE;
  const lines = await q<{
    id: string | number; stock_item_id: string | number | null; location_id: string | number | null;
    bin_id: string | number | null; qty: string | number; description: string;
  }>(
    `select id, stock_item_id, location_id, bin_id, qty, description
       from shipment_lines where shop_id = $1 and shipment_id = $2 and ledger_id is null
       order by id`,
    [shopId, id],
  );
  const stockLines = lines.filter((line) => line.stock_item_id != null);
  if (!stockLines.length) return "These lines have no bin, so nothing was posted to the stock ledger.";
  for (const line of stockLines) {
    if (line.location_id == null || line.bin_id == null) throw new Error("Choose a bin for each stock line.");
    const have = await onHandAt(q, shopId, num(line.stock_item_id), num(line.location_id), num(line.bin_id));
    const block = stockOutBlock(have, Number(line.qty), override);
    if (block) throw new Error(block);
  }
  for (const line of stockLines) {
    const posted = await postStockOut(q, {
      shopId,
      userId: actor.userId,
      stockItemId: num(line.stock_item_id),
      locationId: num(line.location_id),
      binId: num(line.bin_id),
      qty: Number(line.qty),
      kind: "ship",
      note: `shipment ${id}`,
      override,
      source: "ship",
      sourceId: String(line.id),
    });
    await q(`update shipment_lines set ledger_id = $3 where shop_id = $1 and id = $2`, [shopId, num(line.id), posted.ledgerId]);
  }
  return "";
}

export async function shipShipment(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  id: number,
  override: boolean,
  step: StepGate,
): Promise<ShipmentView> {
  allow(actor, "admin");
  const row = await draftOf(q, shopId, id, ["packed"]);
  if (!nextShipmentStatus(row.status, "ship")) throw new Error("Pack the shipment before it ships.");
  const needsOverride = await shipmentNeedsOverride(q, shopId, id);
  const body = async () => {
    const stockNote = await postShipmentStock(q, actor, shopId, id, needsOverride);
    await q(
      `update shipments set status = 'shipped', shipped_at = now(), stock_note = $3, updated_at = now()
        where shop_id = $1 and id = $2`,
      [shopId, id, stockNote],
    );
    await q(
      `update work_orders set status = 'shipped', updated_at = now()
        where shop_id = $1 and status = 'complete'
          and id in (select work_order_id from shipment_orders where shop_id = $1 and shipment_id = $2)`,
      [shopId, id],
    );
    const view = await readOne(q, shopId, id);
    await emitShipment(q, shopId, actor.userId, view, "shipment.shipped");
    return view;
  };
  if (needsOverride) {
    if (!override) throw new Error("That bin does not have enough on hand.");
    const { value } = await commitMajorStep(q, step.userId, "stock.negative-override", step.grantId, step.env, `ship:${id}`, body);
    return value;
  }
  return body();
}

export async function deliverShipment(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  id: number,
): Promise<ShipmentView> {
  allow(actor, "admin");
  const row = await draftOf(q, shopId, id, ["shipped"]);
  if (!nextShipmentStatus(row.status, "deliver")) throw new Error("That shipment has not shipped.");
  await q(
    `update shipments set status = 'delivered', delivered_at = now(), updated_at = now() where shop_id = $1 and id = $2`,
    [shopId, id],
  );
  const view = await readOne(q, shopId, id);
  await emitShipment(q, shopId, actor.userId, view, "shipment.delivered");
  return view;
}

export async function cancelShipment(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  id: number,
): Promise<ShipmentView> {
  allow(actor, "admin");
  const row = await draftOf(q, shopId, id, ["draft", "packed"]);
  if (!nextShipmentStatus(row.status, "cancel")) throw new Error("A shipped record stays.");
  await q(
    `update shipments set status = 'cancelled', cancelled_at = now(), updated_at = now() where shop_id = $1 and id = $2`,
    [shopId, id],
  );
  return readOne(q, shopId, id);
}

async function deleteBody(q: Query, shopId: string, ids: number[]): Promise<number> {
  let deleted = 0;
  for (const id of ids) {
    const rows = await q<{ id: string | number }>(
      `delete from shipments where shop_id = $1 and id = $2 and status in ('draft', 'cancelled') returning id`,
      [shopId, id],
    );
    deleted += rows.length;
  }
  return deleted;
}

export async function deleteShipments(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  ids: number[],
  bulk: boolean,
  step: StepGate,
): Promise<{ deleted: number }> {
  const clean = [...new Set(ids.map((id) => Math.floor(id)).filter((id) => id > 0))];
  if (!clean.length) throw new Error("Pick shipments to delete.");
  if (bulk || clean.length > 1) {
    allow(actor, "admin");
    const { value } = await commitMajorStep(
      q,
      step.userId,
      "shipping.delete",
      step.grantId,
      step.env,
      `shipments:${shopId}`,
      () => deleteBody(q, shopId, clean),
    );
    return { deleted: value };
  }
  allow(actor, "edit");
  return { deleted: await deleteBody(q, shopId, clean) };
}

export async function importShipments(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  filename: string,
  bytes: Uint8Array,
  step: StepGate,
): Promise<ShipmentView> {
  allow(actor, "admin");
  await requireCleanUpload(bytes, filename || "shipment-import.csv");
  const text = new TextDecoder().decode(bytes);
  const lines = parseShipmentImport(text);
  if (!lines.length) throw new Error("The file has no lines.");
  const { value } = await commitMajorStep(
    q,
    step.userId,
    "shipping.import",
    step.grantId,
    step.env,
    `import:${shopId}`,
    () => createShipment(q, actor, shopId, {
      source: "adhoc",
      workOrderId: null,
      jobId: null,
      workOrderIds: [],
      carrier: "",
      service: "",
      shipToKind: "free",
      shipToName: "",
      shipToLine1: "",
      shipToLine2: "",
      shipToCity: "",
      shipToRegion: "",
      shipToPostal: "",
      note: "Imported",
      lines,
    }),
  );
  return value;
}

export async function addShipmentPod(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  shipmentId: number,
  filename: string,
  bytes: Uint8Array,
): Promise<{ id: number; filename: string }> {
  allow(actor, "edit");
  const row = await draftOf(q, shopId, shipmentId, ["shipped", "delivered"]);
  const roomRows = await q<{ n: string | number; bytes: string | number }>(
    `select count(*)::int as n, coalesce(sum(byte_size), 0)::int as bytes
       from shipment_pod where shop_id = $1 and shipment_id = $2`,
    [shopId, shipmentId],
  );
  const prepared = preparePodFile(filename, bytes, {
    count: num(roomRows[0]?.n),
    bytes: num(roomRows[0]?.bytes),
  });
  await requireCleanUpload(bytes, prepared.filename);
  const saved = await q<{ id: string | number }>(
    `insert into shipment_pod (shop_id, shipment_id, filename, content_type, byte_size, data, created_by)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [shopId, row.id, prepared.filename, prepared.contentType, bytes.byteLength, Buffer.from(bytes), actor.userId],
  );
  return { id: num(saved[0]?.id), filename: prepared.filename };
}

export async function listShipmentPod(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  shipmentId: number,
): Promise<{ id: number; filename: string; byteSize: number }[]> {
  allow(actor, "view");
  const rows = await q<{ id: string | number; filename: string; byte_size: string | number }>(
    `select id, filename, byte_size from shipment_pod where shop_id = $1 and shipment_id = $2 order by id`,
    [shopId, shipmentId],
  );
  return rows.map((row) => ({ id: num(row.id), filename: row.filename, byteSize: num(row.byte_size) }));
}

export async function readShipmentPrint(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  id: number,
  kind: "pack" | "bol",
): Promise<ShipmentPrint> {
  allow(actor, "view");
  const view = await readOne(q, shopId, id);
  const shipTo = [
    view.shipToName,
    view.shipToLine1,
    view.shipToLine2,
    [view.shipToCity, view.shipToRegion, view.shipToPostal].filter(Boolean).join(" "),
  ].map((line) => line.trim()).filter(Boolean);
  return {
    kind,
    title: kind === "bol" ? "Bill of lading" : "Packing list",
    number: view.number,
    statusLabel: view.statusLabel,
    carrier: view.carrier,
    service: view.service,
    tracking: view.tracking.map((row) => row.trackingNumber),
    shipTo,
    lines: view.lines.map((line) => ({
      partNumber: line.partNumber,
      description: line.description,
      qty: line.qty,
      unit: line.unit,
    })),
    packages: view.packages,
    stockNote: view.stockNote,
  };
}

export async function listShipmentNotices(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
): Promise<ShipmentNotice[]> {
  allow(actor, "view");
  const rows = await q<{
    id: string | number; kind: string; title: string; detail: string; href: string;
  }>(
    `select id, kind, title, detail, href from mfg_event_outbox
      where shop_id = $1 and kind in ('shipment.shipped', 'shipment.delivered')
      order by id desc limit 40`,
    [shopId],
  ).catch(() => [] as { id: string | number; kind: string; title: string; detail: string; href: string }[]);
  return rows.map((row) => ({
    id: num(row.id),
    kind: row.kind,
    title: row.title,
    detail: row.detail,
    href: row.href,
    mark: row.kind === "shipment.delivered" ? "Delivered" : "Shipped",
    statusLabel: row.kind === "shipment.delivered" ? "Delivered" : "Shipped",
  }));
}
