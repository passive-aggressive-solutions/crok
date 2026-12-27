import { shopUserIds, type Query } from "./approvals-settings.ts";
import { requireCleanUpload } from "./file-scan.ts";
import { canPurchase, hasRecordedApproval, MaterialError, RECORDED_APPROVAL, type Actor, type Material } from "./job-materials-core.ts";

/**
 * Purchasing fulfills a request that has a recorded approver. A status such as
 * ordered is not enough. It does not approve or reject.
 * Lifecycle: approved → quoting (vendor quotes, one picked) → ordered (PO) →
 * partial receipts → received → closed. The job, cost code and request stay linked.
 */

export const OPEN_ORDER_STATUSES = ["approved", "quoting", "ordered", "partial", "received"] as const;
export const CLOSED_ORDER_STATUSES = ["closed"] as const;
export type OrderStatus = (typeof OPEN_ORDER_STATUSES)[number] | (typeof CLOSED_ORDER_STATUSES)[number];

export const PURCHASING_ONLY = "Only Purchasing, an owner or an admin can work a purchase order.";
export const QUOTE_FIRST = "Record vendor quotes and pick one before placing the order.";
const DOC_MAX = 1_500_000;

export type OrderLine = {
  id: number;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
  costCode: string;
  costCodeId: number;
  receivedQty: number;
};

export type VendorQuote = {
  id: number;
  vendor: string;
  amount: number;
  note: string;
  expectedOn: string;
  picked: boolean;
  quotedBy: string;
  quotedAt: string;
};

export type OrderReceipt = {
  id: number;
  materialId: number | null;
  qty: number;
  note: string;
  receivedBy: string;
  receivedAt: string;
};

export type OrderDocument = {
  id: number;
  filename: string;
  note: string;
  storedBy: string;
  storedAt: string;
};

export type LinkedWorkOrder = {
  id: number;
  number: string;
  title: string;
  jobLabel: string;
};

export type FulfillmentOrder = {
  id: number;
  fieldJobId: number;
  jobNumber: string;
  jobName: string;
  workOrders: LinkedWorkOrder[];
  requestId: number;
  status: OrderStatus;
  note: string;
  requestedBy: string;
  requestedAt: string;
  approvedAt: string;
  ownerUserId: string;
  ownerName: string;
  vendor: string;
  orderRef: string;
  poCost: number | null;
  expectedOn: string;
  lines: OrderLine[];
  quotes: VendorQuote[];
  receipts: OrderReceipt[];
  documents: OrderDocument[];
  total: number;
};

type OrderRow = {
  id: number;
  field_job_id: number;
  status: string;
  note: string;
  requested_by: string;
  requested_at: string;
  approved_by: string | null;
  approved_at: string | null;
  job_number: string;
  job_name: string;
  owner_user_id: string | null;
  vendor: string;
  order_ref: string;
  po_cost: number | null;
  expected_on: string | null;
};

function round(n: number) {
  return Math.round(n * 100) / 100;
}

function day(v: string | null | undefined): string {
  return v ? String(v).slice(0, 10) : "";
}

function missingRelation(err: unknown): boolean {
  const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  if (code === "42P01" || code === "42703") return true;
  const message = err instanceof Error ? err.message : "";
  return /does not exist/i.test(message);
}

const SHOP_ORDER = `(
  (r.field_job_id is not null and f.user_id = any($USERS$::text[]))
  or (r.field_job_id is null and r.shop_id = $SHOP$)
)`;

function shopOrder(users: string, shop: string): string {
  return SHOP_ORDER.replace("$USERS$", users).replace("$SHOP$", shop);
}

const JOB_LABEL = `coalesce(f.number, case when r.field_job_id is null then 'Stock' else '' end) as job_number,
            coalesce(f.name, case when r.field_job_id is null then 'Stock work order' else '' end) as job_name`;

function assertBuyer(a: Actor) {
  if (!canPurchase(a)) throw new MaterialError(PURCHASING_ONLY);
}

function assertRecorded(r: { approved_by: string | null }) {
  if (!hasRecordedApproval(r.approved_by)) throw new MaterialError(RECORDED_APPROVAL);
}

const RECORDED_SQL = "coalesce(btrim(r.approved_by), '') <> ''";

async function shopUsers(q: Query, a: Actor) {
  return shopUserIds(q, { userId: a.userId, shopId: a.shopId, canEdit: false });
}

async function loadOrder(q: Query, a: Actor, id: number): Promise<OrderRow> {
  const r = (await q<OrderRow>(
    `select r.id, r.field_job_id, r.status, r.note, r.requested_by, r.requested_at::text as requested_at,
            r.approved_by, r.approved_at::text as approved_at, ${JOB_LABEL},
            r.owner_user_id, r.vendor, r.order_ref, r.po_cost, r.expected_on::text as expected_on
     from purchase_requests r
     left join field_jobs f on f.id = r.field_job_id
     where r.id = $1 and ${shopOrder("$2", "$3")}`,
    [id, await shopUsers(q, a), a.shopId],
  ))[0];
  if (!r) throw new MaterialError("That purchase order is not on this shop.");
  return r;
}

async function linesFor(q: Query, ids: number[]): Promise<Map<number, OrderLine[]>> {
  const map = new Map<number, OrderLine[]>();
  if (!ids.length) return map;
  const rows = await q<{
    id: number; request_id: number; part_number: string; description: string; qty: number; unit: string;
    unit_cost: number; cost_code: string; cost_code_id: number; received: number;
  }>(
    `select m.id, m.request_id, m.part_number, m.description, m.qty, m.unit, m.unit_cost, m.cost_code, m.cost_code_id,
            coalesce((select sum(l.qty) from purchase_receipt_lines l where l.material_id = m.id and l.request_id = m.request_id), 0) as received
     from job_materials m
     where m.request_id = any($1::int[])
     order by m.id`,
    [ids],
  );
  for (const m of rows) {
    const line: OrderLine = {
      id: Number(m.id),
      partNumber: m.part_number,
      description: m.description,
      qty: Number(m.qty),
      unit: m.unit,
      unitCost: Number(m.unit_cost) || 0,
      costCode: m.cost_code,
      costCodeId: Number(m.cost_code_id),
      receivedQty: Number(m.received) || 0,
    };
    const list = map.get(Number(m.request_id)) ?? [];
    list.push(line);
    map.set(Number(m.request_id), list);
  }
  try {
    const links = await q<{
      id: string | number; request_id: string | number; part_number: string; description: string;
      qty: string | number; unit: string; received: string | number;
    }>(
      `select l.id, l.request_id, l.part_number, l.description, l.qty, l.unit,
              coalesce((select sum(p.qty) from purchase_receipt_lines p where p.shortage_link_id = l.id), 0) as received
         from purchase_shortage_links l
        where l.request_id = any($1::int[]) and l.released_at is null and l.shop_id is not null
        order by l.id`,
      [ids],
    );
    for (const row of links) {
      const requestId = Number(row.request_id);
      const list = map.get(requestId) ?? [];
      const id = Number(row.id);
      if (list.some((line) => line.id === id)) continue;
      list.push({
        id,
        partNumber: row.part_number,
        description: row.description,
        qty: Number(row.qty) || 0,
        unit: row.unit || "ea",
        unitCost: 0,
        costCode: "",
        costCodeId: 0,
        receivedQty: Number(row.received) || 0,
      });
      map.set(requestId, list);
    }
  } catch (err) {
    if (!missingRelation(err)) throw err;
  }
  return map;
}

function nameMap(rows: { user_id: string; name: string }[]) {
  return new Map(rows.map((e) => [e.user_id, e.name]));
}

export async function listFulfillment(q: Query, a: Actor, tab: "open" | "closed"): Promise<FulfillmentOrder[]> {
  if (!canPurchase(a)) return [];
  const statuses = tab === "closed" ? CLOSED_ORDER_STATUSES : OPEN_ORDER_STATUSES;
  const rows = await q<OrderRow>(
    `select r.id, r.field_job_id, r.status, r.note, r.requested_by, r.requested_at::text as requested_at,
            r.approved_by, r.approved_at::text as approved_at, ${JOB_LABEL},
            r.owner_user_id, r.vendor, r.order_ref, r.po_cost, r.expected_on::text as expected_on
     from purchase_requests r
     left join field_jobs f on f.id = r.field_job_id
     where ${shopOrder("$1", "$3")} and r.status = any($2::text[]) and ${RECORDED_SQL}
     order by r.id ${tab === "closed" ? "desc" : "asc"}
     limit 200`,
    [await shopUsers(q, a), [...statuses], a.shopId],
  );
  return hydrate(q, a, rows);
}

async function hydrate(q: Query, a: Actor, rows: OrderRow[]): Promise<FulfillmentOrder[]> {
  const ids = rows.map((r) => Number(r.id));
  const lines = await linesFor(q, ids);
  const quotes = ids.length
    ? await q<{ id: number; request_id: number; vendor: string; amount: number; note: string; expected_on: string | null; picked: boolean; quoted_by: string; quoted_at: string }>(
        `select id, request_id, vendor, amount, note, expected_on::text as expected_on, picked, quoted_by, quoted_at::text as quoted_at
         from purchase_quotes where request_id = any($1::int[]) order by id`,
        [ids],
      )
    : [];
  const receipts = ids.length
    ? await q<{ id: number; request_id: number; material_id: number | null; qty: number; note: string; received_by: string; received_at: string }>(
        `select id, request_id, material_id, qty, note, received_by, received_at::text as received_at
         from purchase_receipt_lines where request_id = any($1::int[]) order by id`,
        [ids],
      )
    : [];
  const docs = ids.length
    ? await q<{ id: number; request_id: number; filename: string; note: string; stored_by: string; stored_at: string }>(
        `select id, request_id, filename, note, stored_by, stored_at::text as stored_at
         from purchase_documents where request_id = any($1::int[]) order by id`,
        [ids],
      )
    : [];
  const names = nameMap(
    await q<{ user_id: string; name: string }>(
      `select user_id, name from employees where shop_id = $1 and user_id is not null`,
      [a.shopId],
    ).catch(() => []),
  );
  const who = (id: string) => names.get(id) || (id === a.shopId ? "Owner" : id);
  const by = <T extends { request_id: number }>(list: T[]) => {
    const m = new Map<number, T[]>();
    for (const row of list) {
      const id = Number(row.request_id);
      const cur = m.get(id) ?? [];
      cur.push(row);
      m.set(id, cur);
    }
    return m;
  };
  const quoteMap = by(quotes);
  const receiptMap = by(receipts);
  const docMap = by(docs);
  const linked = await import("./manufacturing/supply.ts").then((mod) => mod.linkedWorkOrders(q, a.shopId, ids)).catch((err: unknown) => {
    if (missingRelation(err)) return new Map<number, LinkedWorkOrder[]>();
    throw err;
  });
  return rows.map((r) => {
    const id = Number(r.id);
    const orderLines = lines.get(id) ?? [];
    return {
      id,
      fieldJobId: Number(r.field_job_id) || 0,
      jobNumber: r.job_number,
      jobName: r.job_name,
      workOrders: linked.get(id) ?? [],
      requestId: id,
      status: r.status as OrderStatus,
      note: r.note,
      requestedBy: who(r.requested_by),
      requestedAt: r.requested_at,
      approvedAt: r.approved_at || "",
      ownerUserId: r.owner_user_id || "",
      ownerName: r.owner_user_id ? who(r.owner_user_id) : "",
      vendor: r.vendor || "",
      orderRef: r.order_ref || "",
      poCost: r.po_cost == null ? null : Number(r.po_cost),
      expectedOn: day(r.expected_on),
      lines: orderLines,
      quotes: (quoteMap.get(id) ?? []).map((c) => ({
        id: Number(c.id),
        vendor: c.vendor,
        amount: Number(c.amount),
        note: c.note,
        expectedOn: day(c.expected_on),
        picked: Boolean(c.picked),
        quotedBy: who(c.quoted_by),
        quotedAt: c.quoted_at,
      })),
      receipts: (receiptMap.get(id) ?? []).map((c) => ({
        id: Number(c.id),
        materialId: c.material_id == null ? null : Number(c.material_id),
        qty: Number(c.qty),
        note: c.note,
        receivedBy: who(c.received_by),
        receivedAt: c.received_at,
      })),
      documents: (docMap.get(id) ?? []).map((c) => ({
        id: Number(c.id),
        filename: c.filename,
        note: c.note,
        storedBy: who(c.stored_by),
        storedAt: c.stored_at,
      })),
      total: round(orderLines.reduce((s, m) => s + m.qty * m.unitCost, 0)),
    };
  });
}

export async function fulfillmentReady(q: Query): Promise<boolean> {
  const r = await q<{ t: string | null }>(`select to_regclass('purchase_quotes')::text as t`);
  return Boolean(r[0]?.t);
}

async function setStatus(q: Query, id: number, from: string[], status: string, extra: string, params: unknown[]) {
  const n = await q<{ id: number }>(
    `update purchase_requests set status = $${params.length + 1}${extra ? `, ${extra}` : ""}
     where id = $${params.length + 2} and status = any($${params.length + 3}::text[]) returning id`,
    [...params, status, id, from],
  );
  if (!n.length) throw new MaterialError("That order changed. Refresh and try again.");
}

export async function claimOrder(q: Query, a: Actor, id: number): Promise<void> {
  assertBuyer(a);
  const r = await loadOrder(q, a, id);
  assertRecorded(r);
  if (!OPEN_ORDER_STATUSES.includes(r.status as (typeof OPEN_ORDER_STATUSES)[number])) {
    throw new MaterialError("A closed order stays with the person who closed it.");
  }
  await q(`update purchase_requests set owner_user_id = $2, shop_id = coalesce(nullif(shop_id, ''), $3) where id = $1`, [id, a.userId, a.shopId]);
}

export async function addQuote(
  q: Query,
  a: Actor,
  id: number,
  input: { vendor: string; amount: number; note?: string; expectedOn?: string },
): Promise<number> {
  assertBuyer(a);
  const r = await loadOrder(q, a, id);
  assertRecorded(r);
  if (r.status !== "approved" && r.status !== "quoting") throw new MaterialError("Quotes are recorded before the order is placed.");
  const vendor = input.vendor.trim().slice(0, 200);
  if (vendor.length < 1) throw new MaterialError("Name the vendor.");
  const amount = round(Number(input.amount));
  if (!(amount >= 0)) throw new MaterialError("Enter the quote amount.");
  const expected = (input.expectedOn ?? "").slice(0, 10);
  const row = await q<{ id: number }>(
    `insert into purchase_quotes (request_id, shop_id, vendor, amount, note, expected_on, quoted_by)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [id, a.shopId, vendor, amount, (input.note ?? "").trim().slice(0, 500), expected || null, a.userId],
  );
  if (r.status === "approved") {
    await q(
      `update purchase_requests set status = 'quoting', shop_id = coalesce(nullif(shop_id, ''), $2), owner_user_id = coalesce(nullif(owner_user_id, ''), $3) where id = $1 and status = 'approved'`,
      [id, a.shopId, a.userId],
    );
  }
  return Number(row[0].id);
}

export async function pickQuote(q: Query, a: Actor, id: number, quoteId: number): Promise<void> {
  assertBuyer(a);
  const r = await loadOrder(q, a, id);
  assertRecorded(r);
  if (r.status !== "quoting" && r.status !== "approved") throw new MaterialError("Pick a quote before the order is placed.");
  const hit = await q<{ id: number }>(`select id from purchase_quotes where id = $1 and request_id = $2 and shop_id = $3`, [quoteId, id, a.shopId]);
  if (!hit.length) throw new MaterialError("That quote is not on this order.");
  await q(`update purchase_quotes set picked = false where request_id = $1`, [id]);
  await q(`update purchase_quotes set picked = true where id = $1 and request_id = $2`, [quoteId, id]);
  if (r.status === "approved") {
    await q(`update purchase_requests set status = 'quoting' where id = $1 and status = 'approved'`, [id]);
  }
}

export async function placeOrder(
  q: Query,
  a: Actor,
  id: number,
  input: { orderRef: string; expectedOn?: string; cost?: number },
): Promise<void> {
  assertBuyer(a);
  const r = await loadOrder(q, a, id);
  assertRecorded(r);
  if (r.status !== "approved" && r.status !== "quoting") throw new MaterialError("Only an approved order can be placed.");
  const picked = (await q<{ vendor: string; amount: number; expected_on: string | null }>(
    `select vendor, amount, expected_on::text as expected_on from purchase_quotes where request_id = $1 and picked order by id desc limit 1`,
    [id],
  ))[0];
  if (!picked) throw new MaterialError(QUOTE_FIRST);
  const orderRef = input.orderRef.trim().slice(0, 80);
  if (orderRef.length < 1) throw new MaterialError("Enter the PO number.");
  const cost = input.cost == null ? Number(picked.amount) : round(Number(input.cost));
  if (!(cost >= 0)) throw new MaterialError("Enter the order cost.");
  const expected = (input.expectedOn || picked.expected_on || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expected)) throw new MaterialError("Enter the date you expect it.");
  await setStatus(
    q,
    id,
    ["approved", "quoting"],
    "ordered",
    `ordered_by = $1, ordered_at = now(), vendor = $2, order_ref = $3, po_cost = $4, expected_on = $5, owner_user_id = coalesce(nullif(owner_user_id, ''), $1), shop_id = coalesce(nullif(shop_id, ''), $6)`,
    [a.userId, picked.vendor, orderRef, cost, expected, a.shopId],
  );
  await q(`update job_materials set status = 'ordered', updated_at = now() where request_id = $1`, [id]);
  const { notePoPlaced } = await import("./manufacturing/supply.ts");
  await notePoPlaced(q, a.shopId, a.userId, id);
}

export async function receiveLines(
  q: Query,
  a: Actor,
  id: number,
  lines: { materialId: number; qty: number }[],
  note = "",
): Promise<OrderStatus> {
  assertBuyer(a);
  const r = await loadOrder(q, a, id);
  assertRecorded(r);
  if (r.status !== "ordered" && r.status !== "partial") throw new MaterialError("Receive against an order that has been placed.");
  if (!lines.length) throw new MaterialError("Enter a quantity received.");
  const current = (await linesFor(q, [id])).get(id) ?? [];
  const byId = new Map(current.map((m) => [m.id, m]));
  const clean: { materialId: number; qty: number }[] = [];
  for (const line of lines) {
    const m = byId.get(line.materialId);
    if (!m) throw new MaterialError("That line is not on this order.");
    const qty = round(Number(line.qty));
    if (!(qty > 0)) throw new MaterialError("Quantity received has to be more than zero.");
    const left = round(m.qty - m.receivedQty);
    if (qty - left > 0.0001) throw new MaterialError(`${m.partNumber || m.description} only has ${left} ${m.unit} still out.`);
    clean.push({ materialId: m.id, qty });
  }
  for (const line of clean) {
    const material = await q<{ id: number }>(
      `select id from job_materials where request_id = $1 and id = $2`,
      [id, line.materialId],
    ).catch((err) => {
      if (missingRelation(err)) return [];
      throw err;
    });
    if (material.length) {
      await q(
        `insert into purchase_receipt_lines (request_id, shop_id, material_id, qty, note, received_by) values ($1, $2, $3, $4, $5, $6)`,
        [id, a.shopId, line.materialId, line.qty, note.trim().slice(0, 500), a.userId],
      );
    } else {
      await q(
        `insert into purchase_receipt_lines (request_id, shop_id, material_id, shortage_link_id, qty, note, received_by) values ($1, $2, null, $3, $4, $5, $6)`,
        [id, a.shopId, line.materialId, line.qty, note.trim().slice(0, 500), a.userId],
      );
    }
  }
  const after = (await linesFor(q, [id])).get(id) ?? [];
  const full = after.length > 0 && after.every((m) => m.receivedQty + 0.0001 >= m.qty);
  const status: OrderStatus = full ? "received" : "partial";
  await setStatus(
    q,
    id,
    ["ordered", "partial"],
    status,
    full ? `received_by = $1, received_at = now(), owner_user_id = coalesce(nullif(owner_user_id, ''), $1)` : `owner_user_id = coalesce(nullif(owner_user_id, ''), $1)`,
    [a.userId],
  );
  if (full) await q(`update job_materials set status = 'received', updated_at = now() where request_id = $1`, [id]);
  const { notePoReceived } = await import("./manufacturing/supply.ts");
  await notePoReceived(q, a.shopId, a.userId, id);
  return status;
}

export async function storeDocument(
  q: Query,
  a: Actor,
  id: number,
  input: { filename: string; note?: string; content?: Buffer | null },
): Promise<number> {
  assertBuyer(a);
  const order = await loadOrder(q, a, id);
  assertRecorded(order);
  if (order.status === "requested" || order.status === "rejected") throw new MaterialError("Documents are stored on an approved order.");
  const filename = input.filename.trim().slice(0, 300);
  if (filename.length < 1) throw new MaterialError("Name the document.");
  const content = input.content ?? null;
  if (content && content.length > DOC_MAX) throw new MaterialError("That document is over 1.5 MB.");
  if (content && content.length) await requireCleanUpload(content);
  const row = await q<{ id: number }>(
    `insert into purchase_documents (request_id, shop_id, filename, note, content, stored_by) values ($1, $2, $3, $4, $5, $6) returning id`,
    [id, a.shopId, filename, (input.note ?? "").trim().slice(0, 500), content, a.userId],
  );
  return Number(row[0].id);
}

export async function readDocument(q: Query, a: Actor, documentId: number): Promise<{ filename: string; content: Buffer | null }> {
  assertBuyer(a);
  const row = (await q<{ filename: string; content: Buffer | null; approved_by: string | null }>(
    `select d.filename, d.content, r.approved_by
     from purchase_documents d
     join purchase_requests r on r.id = d.request_id
     left join field_jobs f on f.id = r.field_job_id
     where d.id = $1 and d.shop_id = $2 and ${shopOrder("$3", "$2")}`,
    [documentId, a.shopId, await shopUsers(q, a)],
  ))[0];
  if (!row) throw new MaterialError("That document is not on this shop.");
  assertRecorded(row);
  return { filename: row.filename, content: row.content };
}

export async function closeOrder(q: Query, a: Actor, id: number): Promise<void> {
  assertBuyer(a);
  const r = await loadOrder(q, a, id);
  assertRecorded(r);
  if (r.status !== "received") throw new MaterialError("Receive the whole order before closing it.");
  await setStatus(
    q,
    id,
    ["received"],
    "closed",
    `closed_by = $1, closed_at = now(), owner_user_id = coalesce(nullif(owner_user_id, ''), $1)`,
    [a.userId],
  );
}

/** Lines still tied to a request, for callers that already loaded materials. */
export function receivedShort(lines: readonly Pick<Material, "qty">[], got: number): boolean {
  const need = lines.reduce((s, m) => s + m.qty, 0);
  return got + 0.0001 < need;
}
