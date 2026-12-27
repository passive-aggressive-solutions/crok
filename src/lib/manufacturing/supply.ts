/**
 * Shortage purchase requests. The purchase approval kind stays `purchase`.
 * Purchasing fulfills. It does not approve. A stock work order has no job,
 * so the band falls through to an owner or admin.
 */
import type { Query } from "../approvals-settings.ts";
import { assertModuleOpen, isModuleNotFound, MODULE_NOT_FOUND, type ModuleNotFound } from "../module-gate.ts";
import { noteMfg, supplyAudience } from "./notify.ts";
import { pickHref } from "./notify-core.ts";
import { manufacturingAreaLevel, type ManufacturingActor } from "./roles.ts";

type GateSql = { query: Query };

function missingRelation(err: unknown): boolean {
  const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  if (code === "42P01" || code === "42703") return true;
  const message = err instanceof Error ? err.message : "";
  return /does not exist/i.test(message);
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export type LineSupply = {
  requestId: number | null;
  status: string;
  orderRef: string;
  vendor: string;
  received: number;
  stock: number;
};

const EMPTY_SUPPLY: LineSupply = {
  requestId: null,
  status: "",
  orderRef: "",
  vendor: "",
  received: 0,
  stock: 0,
};

export type SupplyLineRef = {
  id: number;
  partId: number | null;
  partNumber: string;
  description: string;
  stockItemId: number | null;
};

export async function supplyForLines(q: Query, shopId: string, lines: readonly SupplyLineRef[]): Promise<Map<number, LineSupply>> {
  const out = new Map<number, LineSupply>();
  for (const line of lines) out.set(line.id, { ...EMPTY_SUPPLY });
  if (!lines.length) return out;
  const ids = lines.map((line) => line.id);
  try {
    const links = await q<{
      bom_line_id: string | number;
      request_id: string | number;
      status: string;
      order_ref: string;
      vendor: string;
      received: string | number;
    }>(
      `select l.bom_line_id, l.request_id, r.status, coalesce(r.order_ref, '') as order_ref,
              coalesce(nullif(l.vendor, ''), nullif(r.vendor, ''), '') as vendor,
              coalesce((select sum(p.qty) from purchase_receipt_lines p where p.shortage_link_id = l.id), 0) as received
         from purchase_shortage_links l
         join purchase_requests r on r.id = l.request_id and r.shop_id = l.shop_id
        where l.shop_id = $1 and l.released_at is null and l.bom_line_id = any($2::bigint[])`,
      [shopId, ids],
    );
    for (const row of links) {
      const cur = out.get(Number(row.bom_line_id));
      if (!cur) continue;
      cur.requestId = Number(row.request_id);
      cur.status = row.status;
      cur.orderRef = row.order_ref;
      cur.vendor = row.vendor;
      cur.received = Number(row.received) || 0;
    }
  } catch (err) {
    if (!missingRelation(err)) throw err;
  }
  try {
    const stock = await q<{ id: string | number; part_number: string; description: string; qty: string | number }>(
      `select i.id, i.part_number, i.description, coalesce(sum(l.qty), 0) as qty
         from stock_items i
         left join stock_ledger l on l.stock_item_id = i.id and l.shop_id = i.shop_id
        where i.shop_id = $1
        group by i.id, i.part_number, i.description`,
      [shopId],
    );
    for (const line of lines) {
      const cur = out.get(line.id);
      if (!cur) continue;
      let qty = 0;
      for (const item of stock) {
        const sameItem = line.stockItemId != null && Number(item.id) === line.stockItemId;
        const samePart = line.partNumber !== "" && item.part_number === line.partNumber && item.description === line.description;
        if (sameItem || samePart) qty += Number(item.qty) || 0;
      }
      cur.stock = round3(qty);
    }
  } catch (err) {
    if (!missingRelation(err)) throw err;
  }
  try {
    const partIds = [...new Set(lines.map((line) => line.partId).filter((id): id is number => id != null))];
    if (partIds.length) {
      const parts = await q<{ id: string | number; vendor: string }>(
        `select id, coalesce(vendor, '') as vendor from parts where id = any($1::int[])`,
        [partIds],
      );
      const vendors = new Map(parts.map((row) => [Number(row.id), row.vendor.trim()]));
      for (const line of lines) {
        const cur = out.get(line.id);
        if (!cur || cur.vendor || line.partId == null) continue;
        cur.vendor = vendors.get(line.partId) ?? "";
      }
    }
  } catch (err) {
    if (!missingRelation(err)) throw err;
  }
  return out;
}

async function pmUserId(q: Query, shopId: string, fieldJobId: number | null): Promise<string | null> {
  if (fieldJobId == null) return null;
  try {
    const rows = await q<{ user_id: string | null }>(
      `select e.user_id
         from field_jobs f
         left join employees e on e.id = f.pm_employee_id and e.active is not false
        where f.id = $1 and (f.shop_id = $2 or f.user_id = $2)
        limit 1`,
      [fieldJobId, shopId],
    );
    const id = rows[0]?.user_id?.trim() ?? "";
    return id || null;
  } catch (err) {
    if (missingRelation(err)) return null;
    throw err;
  }
}

export async function noteReadyWorkOrders(q: Query, shopId: string, userId: string, workOrderIds: readonly number[]): Promise<void> {
  const ids = [...new Set(workOrderIds.map((id) => Number(id)).filter((id) => id > 0))];
  for (const workOrderId of ids) {
    let rows: { id: string | number; qty: string | number; part_number: string; description: string; part_id: number | null; stock_item_id: string | number | null; number: string | null; title: string; field_job_id: number | null }[] = [];
    try {
      rows = await q(
        `select b.id, b.qty, b.part_number, b.description, b.part_id, b.stock_item_id,
                w.number, w.title, w.field_job_id
           from work_order_bom_lines b
           join work_orders w on w.id = b.work_order_id and w.shop_id = b.shop_id
          where b.shop_id = $1 and b.work_order_id = $2`,
        [shopId, workOrderId],
      );
    } catch (err) {
      if (missingRelation(err)) return;
      throw err;
    }
    if (!rows.length) continue;
    const supply = await supplyForLines(
      q,
      shopId,
      rows.map((row) => ({
        id: Number(row.id),
        partId: row.part_id == null ? null : Number(row.part_id),
        partNumber: row.part_number,
        description: row.description,
        stockItemId: row.stock_item_id == null ? null : Number(row.stock_item_id),
      })),
    );
    const linked = rows.filter((row) => supply.get(Number(row.id))?.requestId != null);
    if (!linked.length) continue;
    const covered = linked.every((row) => {
      const extra = supply.get(Number(row.id));
      const on = Math.max(extra?.received ?? 0, extra?.stock ?? 0);
      return on + 0.0005 >= Number(row.qty);
    });
    if (!covered) continue;
    const sample = rows[0];
    const label = sample?.number || sample?.title || `Work order ${workOrderId}`;
    await noteMfg(q, {
      shopId,
      kind: "stock.ready_for_wo",
      subjectKind: "work_order",
      subjectId: String(workOrderId),
      actorId: userId,
      title: `Ready to pick: ${label}`,
      detail: "Stock covers the purchased lines. Pick the kit.",
      href: pickHref(workOrderId),
      dedupeKey: `stock-ready:${workOrderId}`,
      recipientIds: await supplyAudience(q, shopId, await pmUserId(q, shopId, sample?.field_job_id ?? null)),
    });
  }
}

export async function noteStockReady(
  q: Query,
  shopId: string,
  userId: string,
  stockItemId: number | null,
  partNumber: string,
  description: string,
): Promise<void> {
  try {
    const rows = await q<{ work_order_id: string | number }>(
      `select distinct l.work_order_id
         from purchase_shortage_links l
         join work_order_bom_lines b on b.id = l.bom_line_id and b.shop_id = l.shop_id
        where l.shop_id = $1 and l.released_at is null
          and (
            ($2::bigint is not null and b.stock_item_id = $2)
            or ($3 <> '' and b.part_number = $3 and b.description = $4)
          )`,
      [shopId, stockItemId, partNumber, description],
    );
    await noteReadyWorkOrders(q, shopId, userId, rows.map((row) => Number(row.work_order_id)));
  } catch (err) {
    if (missingRelation(err)) return;
    throw err;
  }
}

export async function notePoPlaced(q: Query, shopId: string, userId: string, requestId: number): Promise<void> {
  try {
    const rows = await q<{ id: string | number; order_ref: string; vendor: string; field_job_id: number | null; work_order_id: string | number }>(
      `select r.id, coalesce(r.order_ref, '') as order_ref, coalesce(r.vendor, '') as vendor, r.field_job_id, l.work_order_id
         from purchase_requests r
         join purchase_shortage_links l on l.request_id = r.id and l.shop_id = r.shop_id and l.released_at is null
        where r.id = $1 and r.shop_id = $2`,
      [requestId, shopId],
    );
    if (!rows.length) return;
    const first = rows[0];
    const label = first?.order_ref || first?.vendor || `Request ${requestId}`;
    await noteMfg(q, {
      shopId,
      kind: "po.placed",
      subjectKind: "purchase_request",
      subjectId: String(requestId),
      actorId: userId,
      title: `PO placed: ${label}`,
      detail: first?.vendor || "",
      href: "/purchasing",
      dedupeKey: `po-placed:${requestId}`,
      recipientIds: await supplyAudience(q, shopId, await pmUserId(q, shopId, first?.field_job_id ?? null)),
    });
  } catch (err) {
    if (missingRelation(err)) return;
    throw err;
  }
}

export async function notePoReceived(q: Query, shopId: string, userId: string, requestId: number): Promise<void> {
  try {
    const rows = await q<{ work_order_id: string | number }>(
      `select distinct work_order_id from purchase_shortage_links
        where shop_id = $1 and request_id = $2 and released_at is null`,
      [shopId, requestId],
    );
    await noteReadyWorkOrders(q, shopId, userId, rows.map((row) => Number(row.work_order_id)));
  } catch (err) {
    if (missingRelation(err)) return;
    throw err;
  }
}

export async function releaseShortageLinks(q: Query, shopId: string, requestId: number): Promise<void> {
  try {
    await q(
      `update purchase_shortage_links set released_at = now()
        where shop_id = $1 and request_id = $2 and released_at is null`,
      [shopId, requestId],
    );
  } catch (err) {
    if (missingRelation(err)) return;
    throw err;
  }
}

export type SupplyRequestResult = {
  id: number;
  created: boolean;
  vendor: string;
  lineIds: number[];
};

type ShortRow = {
  id: string | number;
  qty: string | number;
  part_id: number | null;
  part_number: string;
  description: string;
  unit: string;
  stock_item_id: string | number | null;
  material_id: number | null;
};

export async function createShortageRequests(
  q: Query,
  actor: ManufacturingActor,
  shopId: string,
  workOrderId: number,
  lineIds: readonly number[],
): Promise<ModuleNotFound | { requests: SupplyRequestResult[] }> {
  const sql: GateSql = { query: q };
  const manufacture = await assertModuleOpen(sql, "manufacture");
  if (isModuleNotFound(manufacture)) return MODULE_NOT_FOUND;
  const material = await assertModuleOpen(sql, "material");
  if (isModuleNotFound(material)) return MODULE_NOT_FOUND;
  const level = manufacturingAreaLevel(actor, "manufacture");
  if (level !== "edit" && level !== "admin") return MODULE_NOT_FOUND;
  const wanted = [...new Set(lineIds.map((id) => Number(id)).filter((id) => id > 0))];
  if (!wanted.length) throw new Error("Pick a shortage.");
  const orders = await q<{ id: string | number; number: string | null; title: string; field_job_id: number | null }>(
    `select id, number, title, field_job_id from work_orders where shop_id = $1 and id = $2`,
    [shopId, workOrderId],
  );
  const order = orders[0];
  if (!order) throw new Error("That work order was not found.");
  const rows = await q<ShortRow>(
    `select id, qty, part_id, part_number, description, unit, stock_item_id, material_id
       from work_order_bom_lines
      where shop_id = $1 and work_order_id = $2 and id = any($3::bigint[])`,
    [shopId, workOrderId, wanted],
  );
  if (rows.length !== wanted.length) throw new Error("That shortage is not on this work order.");
  const supply = await supplyForLines(
    q,
    shopId,
    rows.map((row) => ({
      id: Number(row.id),
      partId: row.part_id == null ? null : Number(row.part_id),
      partNumber: row.part_number,
      description: row.description,
      stockItemId: row.stock_item_id == null ? null : Number(row.stock_item_id),
    })),
  );
  const open = rows.filter((row) => {
    const extra = supply.get(Number(row.id));
    const on = Math.max(extra?.received ?? 0, extra?.stock ?? 0);
    return on + 0.0005 < Number(row.qty);
  });
  if (!open.length) throw new Error("Those lines are not short.");
  const existing = new Map<number, number[]>();
  const fresh: { id: number; qty: number; vendor: string; partNumber: string; description: string; unit: string }[] = [];
  for (const row of open) {
    const extra = supply.get(Number(row.id));
    const requestId = extra?.requestId ?? null;
    if (requestId != null) {
      const bag = existing.get(requestId) ?? [];
      bag.push(Number(row.id));
      existing.set(requestId, bag);
      continue;
    }
    const on = Math.max(extra?.received ?? 0, extra?.stock ?? 0);
    fresh.push({
      id: Number(row.id),
      qty: round3(Math.max(0.001, Number(row.qty) - on)),
      vendor: extra?.vendor ?? "",
      partNumber: row.part_number,
      description: row.description,
      unit: row.unit || "ea",
    });
  }
  const results: SupplyRequestResult[] = [...existing.entries()].map(([id, lineIdsFor]) => ({
    id,
    created: false,
    vendor: supply.get(lineIdsFor[0] ?? 0)?.vendor ?? "",
    lineIds: lineIdsFor,
  }));
  const groups = new Map<string, typeof fresh>();
  for (const line of fresh) {
    const key = line.vendor.trim().toLowerCase();
    const bag = groups.get(key) ?? [];
    bag.push(line);
    groups.set(key, bag);
  }
  const label = order.number || order.title;
  const pm = await pmUserId(q, shopId, order.field_job_id);
  const recipients = await supplyAudience(q, shopId, pm);
  for (const group of groups.values()) {
    const vendor = group[0]?.vendor.trim() ?? "";
    const note = `Work order ${label}${vendor ? ` · ${vendor}` : ""}`.slice(0, 500);
    const inserted = await q<{ id: string | number }>(
      `insert into purchase_requests (field_job_id, status, note, requested_by, shop_id, vendor)
       values ($1, 'requested', $2, $3, $4, $5)
       returning id`,
      [order.field_job_id, note, actor.userId, shopId, vendor],
    );
    const requestId = Number(inserted[0]?.id);
    const kept: number[] = [];
    for (const line of group) {
      const linked = await q<{ id: string | number }>(
        `insert into purchase_shortage_links
           (shop_id, request_id, work_order_id, bom_line_id, qty, vendor, part_number, description, unit, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         on conflict (shop_id, bom_line_id) where released_at is null do nothing
         returning id`,
        [shopId, requestId, workOrderId, line.id, line.qty, vendor, line.partNumber.slice(0, 80), line.description.slice(0, 300), line.unit.slice(0, 20), actor.userId],
      );
      if (linked.length) {
        kept.push(line.id);
        continue;
      }
      const prior = await q<{ request_id: string | number }>(
        `select request_id from purchase_shortage_links
          where shop_id = $1 and bom_line_id = $2 and released_at is null`,
        [shopId, line.id],
      );
      const priorId = Number(prior[0]?.request_id);
      if (priorId) {
        const found = results.find((row) => row.id === priorId);
        if (found) found.lineIds.push(line.id);
        else results.push({ id: priorId, created: false, vendor, lineIds: [line.id] });
      }
    }
    if (!kept.length) {
      await q(`delete from purchase_requests where id = $1 and shop_id = $2`, [requestId, shopId]);
      continue;
    }
    results.push({ id: requestId, created: true, vendor, lineIds: kept });
    await noteMfg(q, {
      shopId,
      kind: "pr.created_from_shortage",
      subjectKind: "purchase_request",
      subjectId: String(requestId),
      actorId: actor.userId,
      title: `Purchase request from ${label}`,
      detail: vendor || `${kept.length} shortage${kept.length === 1 ? "" : "s"}`,
      href: "/approvals?tab=purchase",
      dedupeKey: `pr-short:${requestId}`,
      recipientIds: recipients,
    });
  }
  return { requests: results };
}

export async function linkedWorkOrders(
  q: Query,
  shopId: string,
  requestIds: readonly number[],
): Promise<Map<number, { id: number; number: string; title: string; jobLabel: string }[]>> {
  const map = new Map<number, { id: number; number: string; title: string; jobLabel: string }[]>();
  if (!requestIds.length) return map;
  try {
    const rows = await q<{
      request_id: string | number;
      work_order_id: string | number;
      number: string | null;
      title: string;
      job_number: string | null;
      job_name: string | null;
    }>(
      `select l.request_id, w.id as work_order_id, w.number, w.title, f.number as job_number, f.name as job_name
         from purchase_shortage_links l
         join work_orders w on w.id = l.work_order_id and w.shop_id = l.shop_id
         left join field_jobs f on f.id = w.field_job_id
        where l.shop_id = $1 and l.released_at is null and l.request_id = any($2::int[])
        order by w.id`,
      [shopId, requestIds],
    );
    for (const row of rows) {
      const id = Number(row.request_id);
      const list = map.get(id) ?? [];
      if (!list.some((item) => item.id === Number(row.work_order_id))) {
        const job = row.job_number ? `${row.job_number}${row.job_name ? ` ${row.job_name}` : ""}` : "Stock";
        list.push({
          id: Number(row.work_order_id),
          number: row.number || "",
          title: row.title,
          jobLabel: job,
        });
      }
      map.set(id, list);
    }
  } catch (err) {
    if (!missingRelation(err)) throw err;
  }
  return map;
}
