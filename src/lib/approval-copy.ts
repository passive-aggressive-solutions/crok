import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { shopUserIds, type Query } from "@/lib/approvals-settings";
import { copyCanApprove } from "@/lib/developer-test-core";
import { shopScopedQuery } from "@/lib/shop-scope";

/**
 * Read-only view of one approval for a Developer Test Mode copy.
 * Signed in, and only for a row on the caller's shop. There is no approve action.
 */

export type ApprovalCopyView = {
  title: string;
  detail: string;
  status: string;
  canApprove: false;
};

const Input = z.object({
  kind: z.enum(["timesheet", "receipt", "purchase", "estimate", "pto", "work_order", "ncr", "stock_adjust"]),
  id: z.number().int().positive().optional(),
  who: z.string().max(200).optional(),
  week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export const getApprovalCopy = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => Input.parse(input ?? {}))
  .handler(async ({ context, data }): Promise<ApprovalCopyView> => {
    const shopId = await shopIdFor(context.userId);
    const q: Query = shopScopedQuery(shopId, context.userId);
    const users = await shopUserIds(q, { userId: context.userId, shopId });
    const missing = "That approval is not on this shop.";
    if (data.kind === "timesheet") {
      if (!data.who || !data.week) throw new Error(missing);
      const row = (await q<{ status: string; name: string }>(
        `select w.status, coalesce(e.name, w.user_id) as name
           from time_weeks w
           left join employees e on e.user_id = w.user_id and e.shop_id = $4
          where w.user_id = $1 and w.week_start = $2 and w.user_id = any($3::text[])
          limit 1`,
        [data.who, data.week, users, shopId],
      ))[0];
      if (!row) throw new Error(missing);
      return { title: `${row.name} · Week of ${data.week}`, detail: "Timesheet", status: row.status, canApprove: copyCanApprove() };
    }
    if (data.kind === "receipt") {
      if (!data.id) throw new Error(missing);
      const row = (await q<{ title: string; status: string; amount: number }>(
        `select vendor as title, approval_status as status, amount from expense_items
          where id = $1 and user_id = any($2::text[])
          union all
          select person_name as title, approval_status as status, amount from account_items
          where id = $1 and user_id = any($2::text[])
          limit 1`,
        [data.id, users],
      ))[0];
      if (!row) throw new Error(missing);
      const dollars = (Number(row.amount) || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });
      return { title: row.title || "Receipt", detail: dollars, status: row.status, canApprove: copyCanApprove() };
    }
    if (data.kind === "pto") {
      if (!data.id) throw new Error(missing);
      const row = (await q<{ name: string; status: string; start_date: string; end_date: string; hours: number }>(
        `select e.name, r.status, r.start_date::text as start_date, r.end_date::text as end_date, r.hours
           from pto_requests r
           join employees e on e.id = r.employee_id and e.shop_id = r.shop_id
          where r.id = $1 and r.shop_id = $2 and r.user_id = any($3::text[])
          limit 1`,
        [data.id, shopId, users],
      ))[0];
      if (!row) throw new Error(missing);
      return {
        title: `${row.name} · PTO ${String(row.start_date).slice(0, 10)} to ${String(row.end_date).slice(0, 10)}`,
        detail: `${Number(row.hours) || 0} h`,
        status: row.status,
        canApprove: copyCanApprove(),
      };
    }
    if (data.kind === "work_order") {
      if (!data.id) throw new Error(missing);
      const row = (await q<{ title: string; status: string; number: string | null }>(
        `select title, approval_status as status, number from work_orders where id = $1 and shop_id = $2 limit 1`,
        [data.id, shopId],
      ).catch(() => [] as { title: string; status: string; number: string | null }[]))[0];
      if (!row) throw new Error(missing);
      return { title: `Work order ${row.number || row.title}`, detail: row.title, status: row.status, canApprove: copyCanApprove() };
    }
    if (data.kind === "ncr") {
      if (!data.id) throw new Error(missing);
      const row = (await q<{ title: string; status: string; number: string | null }>(
        `select title, approval_status as status, number from ncrs where id = $1 and shop_id = $2 limit 1`,
        [data.id, shopId],
      ).catch(() => [] as { title: string; status: string; number: string | null }[]))[0];
      if (!row) throw new Error(missing);
      return { title: `NCR ${row.number || ""} ${row.title}`.trim(), detail: "Nonconformance", status: row.status, canApprove: copyCanApprove() };
    }
    if (data.kind === "stock_adjust") {
      if (!data.id) throw new Error(missing);
      const row = (await q<{ note: string; status: string; part: string; qty: number }>(
        `select a.note, a.approval_status as status, coalesce(nullif(i.part_number, ''), i.description) as part, a.qty
           from stock_adjustments a
           join stock_items i on i.id = a.stock_item_id
          where a.id = $1 and a.shop_id = $2 limit 1`,
        [data.id, shopId],
      ).catch(() => [] as { note: string; status: string; part: string; qty: number }[]))[0];
      if (!row) throw new Error(missing);
      return { title: `Stock adjust ${row.part}`, detail: row.note, status: row.status, canApprove: copyCanApprove() };
    }
    if (data.kind === "purchase") {
      if (!data.id) throw new Error(missing);
      const row = (await q<{ status: string; number: string }>(
        `select r.status, coalesce(f.number, case when r.field_job_id is null then 'Stock' else '' end) as number
           from purchase_requests r
           left join field_jobs f on f.id = r.field_job_id
          where r.id = $1 and (
            (r.field_job_id is not null and (f.user_id = any($2::text[]) or f.shop_id = $3 or r.shop_id = $3))
            or (r.field_job_id is null and r.shop_id = $3)
          )
          limit 1`,
        [data.id, users, shopId],
      ))[0];
      if (!row) throw new Error(missing);
      const title = row.number === "Stock" ? `Request #${data.id} · Stock` : `Request #${data.id} · Job ${row.number}`;
      return { title, detail: "Purchase", status: row.status, canApprove: copyCanApprove() };
    }
    if (!data.id) throw new Error(missing);
    const row = (await q<{ number: string; name: string; rev: number; status: string | null }>(
      `select p.number, p.name, r.rev, s.status
         from estimate_revisions r
         join projects p on p.id = r.project_id
         left join estimate_signoffs s on s.revision_id = r.id
        where r.id = $1 and p.user_id = any($2::text[])
        limit 1`,
      [data.id, users],
    ))[0];
    if (!row) throw new Error(missing);
    return {
      title: `${row.number} · ${row.name || "Estimate"} · Rev ${row.rev}`,
      detail: "Contract review",
      status: row.status || "pending",
      canApprove: copyCanApprove(),
    };
  });
