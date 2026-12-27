/**
 * Reports: server functions. Runs entirely inside CROK against the live tables;
 * the old external report runner (REPORT_API_URL) is no longer called.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { longJobSql } from "@/lib/long-job";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { deleteReportOwned, moveReportOwned, updateReportOwned } from "@/lib/report-writes";
import {
  DATASETS,
  DATASET_IDS,
  STANDARD_REPORTS,
  ReportSpecError,
  buildReportQuery,
  canMoveReport,
  canSeeReport,
  canWriteReport,
  isReportManager,
  reportSpecSchema,
  standardById,
  validateSpec,
  type ColumnType,
  type ColumnFormat,
  type OutputColumn,
  type ReportDefScope,
  type ReportScope,
  type ReportSpec,
  type ReportViewer,
} from "@/lib/report-spec";

export type DatasetMeta = {
  id: string;
  label: string;
  note: string;
  dateColumn: string;
  columns: { key: string; label: string; type: ColumnType; aggregatable: boolean; format?: ColumnFormat }[];
};

export type SavedReport = {
  id: string;
  name: string;
  scope: ReportDefScope;
  dataset: string;
  spec: ReportSpec;
  baseStandardId: string | null;
  ownerUserId: string;
  ownerName: string;
  canEdit: boolean;
  updatedAt: string;
};

export type ReportResult = {
  columns: OutputColumn[];
  rows: Record<string, string | number | boolean | null>[];
  totals: Record<string, number | string | null>;
  rowCount: number;
  truncated: boolean;
};

type Caller = { viewer: ReportViewer; scope: ReportScope };

/** Everyone in the shop whose time and jobs an owner/admin may report on. */
async function shopUserIds(shopId: string): Promise<string[]> {
  const sql = await getSql();
  const rows = await sql.query<{ id: string }>(
    `select $1::text as id
     union
     select user_id from employees where shop_id = $1 and active = true and user_id is not null
     union
     select u.id from employees e join "user" u on lower(u.email) = lower(e.email)
      where e.shop_id = $1 and e.active = true and trim(e.email) <> ''`,
    [shopId],
  );
  return rows.map((r) => r.id).filter(Boolean);
}

/** Who is asking and what data they may see. Never taken from the client. */
async function callerFor(userId: string): Promise<Caller> {
  const me = await shopAccessFor(userId);
  const shopId = await shopIdFor(userId);
  const sql = await getSql();
  const label = await sql.query<{ label: string }>(
    `select label from shop_roles where shop_id = $1 and slug = $2 limit 1`,
    [shopId, me.role],
  );
  const manager = isReportManager({ ...me, roleLabel: label[0]?.label ?? null });
  if (!manager && (me.access.report ?? "none") === "none") {
    throw new Error("You do not have access to Reports.");
  }
  const userIds = manager ? Array.from(new Set([userId, ...(await shopUserIds(shopId))])) : [userId];
  return { viewer: { userId, shopId, canManageShop: manager }, scope: { userIds } };
}

function friendly(err: unknown): never {
  if (err instanceof ReportSpecError) throw new Error(err.message);
  if (err instanceof z.ZodError) throw new Error(err.issues[0]?.message ?? "Invalid report.");
  throw err;
}

type DefRow = {
  id: string;
  name: string;
  scope: ReportDefScope;
  dataset: string;
  spec: unknown;
  base_standard_id: string | null;
  owner_user_id: string;
  shop_id: string;
  owner_name: string | null;
  updated_at: string | Date;
};

function toSaved(row: DefRow, viewer: ReportViewer): SavedReport | null {
  const own = { scope: row.scope, ownerUserId: row.owner_user_id, shopId: row.shop_id };
  if (!canSeeReport(viewer, own)) return null;
  const parsed = reportSpecSchema.safeParse(typeof row.spec === "string" ? JSON.parse(row.spec) : row.spec);
  if (!parsed.success) return null;
  return {
    id: row.id,
    name: row.name,
    scope: row.scope,
    dataset: row.dataset,
    spec: parsed.data,
    baseStandardId: row.base_standard_id,
    ownerUserId: row.owner_user_id,
    ownerName: row.owner_name || "",
    canEdit: canWriteReport(viewer, own),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

async function loadDef(id: string): Promise<DefRow | undefined> {
  const sql = await getSql();
  const rows = await sql.query<DefRow>(
    `select r.id::text as id, r.name, r.scope, r.dataset, r.spec, r.base_standard_id,
            r.owner_user_id, r.shop_id, u.name as owner_name, r.updated_at
       from report_defs r left join "user" u on u.id = r.owner_user_id
      where r.id = $1::uuid`,
    [id],
  );
  return rows[0];
}

export const listReportDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { viewer } = await callerFor(context.userId);
    const sql = await getSql();
    const rows = await sql.query<DefRow>(
      `select r.id::text as id, r.name, r.scope, r.dataset, r.spec, r.base_standard_id,
              r.owner_user_id, r.shop_id, u.name as owner_name, r.updated_at
         from report_defs r left join "user" u on u.id = r.owner_user_id
        where (r.scope = 'user' and r.owner_user_id = $1)
           or (r.scope = 'shop' and r.shop_id = $2)
        order by lower(r.name)`,
      [viewer.userId, viewer.shopId],
    );
    const saved = rows.map((r) => toSaved(r, viewer)).filter((r): r is SavedReport => r !== null);
    const datasets: DatasetMeta[] = DATASET_IDS.map((id) => {
      const d = DATASETS[id];
      return {
        id: d.id,
        label: d.label,
        note: d.note,
        dateColumn: d.dateColumn,
        columns: d.columns.map((c) => ({ ...c })),
      };
    });
    return {
      viewer: { userId: viewer.userId, canManageShop: viewer.canManageShop },
      datasets,
      standards: STANDARD_REPORTS.map((s) => ({ ...s, spec: reportSpecSchema.parse(s.spec) })),
      mine: saved.filter((r) => r.scope === "user"),
      shared: saved.filter((r) => r.scope === "shop"),
    };
  });

export const runReport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ spec: z.unknown() }))
  .handler(async ({ context, data }): Promise<ReportResult> => {
    const { scope } = await callerFor(context.userId);
    let built;
    try {
      built = buildReportQuery(data.spec, scope);
    } catch (err) {
      friendly(err);
    }
    const sql = await longJobSql();
    const [rows, totalsRows] = await Promise.all([
      sql.query<Record<string, string | number | boolean | null>>(built.text, built.params),
      sql.query<Record<string, number | string | null>>(built.totalsText, built.totalsParams),
    ]);
    const totals = { ...(totalsRows[0] ?? {}) };
    const rowCount = Number(totals.__rows ?? rows.length);
    delete totals.__rows;
    return {
      columns: built.columns,
      rows,
      totals,
      rowCount,
      truncated: rows.length >= built.limit,
    };
  });

export const saveReport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      id: z.string().uuid().optional(),
      name: z.string().trim().min(1).max(80),
      /** New reports land in My reports unless a manager picks Shop reports. */
      scope: z.enum(["user", "shop"]).default("user"),
      spec: z.unknown(),
      baseStandardId: z.string().max(60).nullish(),
    }),
  )
  .handler(async ({ context, data }) => {
    const { viewer } = await callerFor(context.userId);
    let spec: ReportSpec;
    try {
      spec = validateSpec(data.spec).spec;
    } catch (err) {
      friendly(err);
    }
    const base = data.baseStandardId && standardById(data.baseStandardId) ? data.baseStandardId : null;
    const sql = await getSql();
    if (data.id) {
      const cur = await loadDef(data.id);
      const own = cur && { scope: cur.scope, ownerUserId: cur.owner_user_id, shopId: cur.shop_id };
      if (!cur || !own || !canSeeReport(viewer, own)) throw new Error("Report not found.");
      if (!canWriteReport(viewer, own)) throw new Error("Only an admin or the Reporting role can change shop reports.");
      // Save keeps the report where it is; moving is moveReport.
      // The owner/shop predicate is repeated on the write, not only on the check above.
      await updateReportOwned(
        (text, params) => sql.query(text, params ?? []),
        data.id,
        { userId: viewer.userId, shopId: viewer.shopId },
        { name: data.name, dataset: spec.dataset, spec: JSON.stringify(spec), updatedBy: viewer.userId },
      );
      return { id: data.id };
    }
    const own = { scope: data.scope, ownerUserId: viewer.userId, shopId: viewer.shopId };
    if (!canWriteReport(viewer, own)) throw new Error("Only an admin or the Reporting role can save to Shop reports.");
    const rows = await sql.query<{ id: string }>(
      `insert into report_defs
         (shop_id, owner_user_id, scope, name, dataset, spec, base_standard_id, created_by, updated_by)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, $2, $2)
       returning id::text as id`,
      [viewer.shopId, viewer.userId, data.scope, data.name, spec.dataset, JSON.stringify(spec), base],
    );
    return { id: rows[0].id };
  });

export const deleteReport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ context, data }) => {
    const { viewer } = await callerFor(context.userId);
    const cur = await loadDef(data.id);
    const own = cur && { scope: cur.scope, ownerUserId: cur.owner_user_id, shopId: cur.shop_id };
    if (!cur || !own || !canSeeReport(viewer, own)) throw new Error("Report not found.");
    if (!canWriteReport(viewer, own)) throw new Error("Only an admin or the Reporting role can delete shop reports.");
    const sql = await getSql();
    await deleteReportOwned((text, params) => sql.query(text, params ?? []), data.id, {
      userId: viewer.userId,
      shopId: viewer.shopId,
    });
    return { ok: true };
  });

/** Share a report with the shop, or move a shop report into My reports (managers only). */
export const moveReport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string().uuid(), to: z.enum(["user", "shop"]) }))
  .handler(async ({ context, data }) => {
    const { viewer } = await callerFor(context.userId);
    const cur = await loadDef(data.id);
    const own = cur && { scope: cur.scope, ownerUserId: cur.owner_user_id, shopId: cur.shop_id };
    if (!cur || !own || !canSeeReport(viewer, own)) throw new Error("Report not found.");
    if (!canMoveReport(viewer, own, data.to)) {
      throw new Error("Only an admin or the Reporting role can share or move shop reports.");
    }
    const sql = await getSql();
    await moveReportOwned(
      (text, params) => sql.query(text, params ?? []),
      data.id,
      { userId: viewer.userId, shopId: viewer.shopId },
      data.to,
    );
    return { ok: true };
  });
