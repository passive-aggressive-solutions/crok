import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertProposalEditable } from "@/lib/accepted-estimate-lock";
import { isLaborLinkCode } from "@/lib/hour-labor-core";
import { ESTIMATE_READ_ONLY_MESSAGE } from "@/lib/estimate-scope-core";
import { jobEditMiddleware } from "@/lib/job-scope";
import { getSql } from "@/lib/db";
import { loadJobForUser } from "@/lib/jobs";
import { inShopTransaction } from "@/lib/shop-tx";
import { costCategoryOf, type CostBlockKind, type CostCategory } from "@/lib/cost-blocks-core";
import { hourBasisOf } from "@/lib/cost-hours-core";
import { deleteCostRow, saveCostFlags, saveCostRow, type CostRowWrite } from "@/lib/cost-blocks-db";
import { estimateSetupShop } from "@/lib/estimate-setup";

const Kind = z.enum(["project", "field"]);
const Category = z.enum(["engineering", "material", "labor"]);

async function openDraft(userId: string, ref: string) {
  const job = await loadJobForUser(userId, ref);
  assertProposalEditable(job.status, job.bidState);
  return job;
}

function cleanDescription(value: string): string {
  const text = value.trim();
  if (!text) throw new Error("Type a description.");
  if (text.length > 160) throw new Error("Description is 160 characters or fewer.");
  return text;
}

function cleanRow(data: {
  rowKind: "hours" | "fixed";
  description: string;
  hourCode?: string | null;
  tabItemId?: number | null;
  hours?: number;
  category?: CostCategory | null;
  amount?: number;
  multiplier?: number;
  bmPct?: number;
  hoursMode?: "manual" | "auto";
  hoursPct?: number | null;
  hoursBasis?: string | null;
  hoursPctFollows?: boolean;
}): CostRowWrite {
  const description = cleanDescription(data.description);
  const multiplier = Number(data.multiplier ?? 1);
  const bmPct = Number(data.bmPct ?? 0);
  if (!Number.isFinite(multiplier) || multiplier < 0 || multiplier > 1000) throw new Error("Multiplier is 0 or more.");
  if (!Number.isFinite(bmPct) || bmPct < 0 || bmPct > 10) throw new Error("BM is 0 to 10. 0.10 is 10%.");
  if (data.rowKind === "hours") {
    const hourCode = data.hourCode?.trim() || null;
    const tabItemId = data.tabItemId != null && data.tabItemId > 0 ? data.tabItemId : null;
    if (hourCode && tabItemId) throw new Error("Pick one rate.");
    if (hourCode && !isLaborLinkCode(hourCode)) throw new Error("That hour rate is not on this shop.");
    if (!hourCode && !tabItemId) throw new Error("Pick a rate.");
    const hours = Number(data.hours ?? 0);
    if (!Number.isFinite(hours) || hours < 0 || hours > 1_000_000) throw new Error("Hours are 0 or more.");
    const hoursMode = data.hoursMode === "auto" ? "auto" : "manual";
    const follows = hoursMode === "auto" && data.hoursPctFollows !== false;
    const basis = hoursMode === "auto" ? hourBasisOf(data.hoursBasis) : null;
    if (hoursMode === "auto" && !basis) throw new Error("Pick which hours the percent uses.");
    let hoursPct: number | null = null;
    if (hoursMode === "auto" && !follows) {
      const pct = Number(data.hoursPct);
      if (!Number.isFinite(pct) || pct < 0 || pct > 1) throw new Error("Percent is 0 to 100.");
      hoursPct = pct;
    }
    return {
      rowKind: "hours",
      description,
      hourCode,
      tabItemId,
      hours,
      category: null,
      amount: 0,
      multiplier,
      bmPct,
      hoursMode,
      hoursPct,
      hoursBasis: basis,
      hoursPctFollows: follows,
    };
  }
  const category = costCategoryOf(data.category);
  if (!category) throw new Error("Pick Engineering, Material, or Labor.");
  const amount = Number(data.amount ?? 0);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000_000) throw new Error("Amount is 0 or more.");
  return {
    rowKind: "fixed",
    description,
    hourCode: null,
    tabItemId: null,
    hours: 0,
    category,
    amount,
    multiplier,
    bmPct,
  };
}

export const saveEstimateCostFlags = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string().min(1).max(80),
      kind: Kind,
      enabled: z.boolean(),
      spread: z.boolean(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!context.estimateCanEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
    const job = await openDraft(context.userId, data.ref);
    await inShopTransaction((q) => saveCostFlags(q, job.id, data.kind as CostBlockKind, data.enabled, data.spread));
    return loadJobForUser(context.userId, job.number);
  });

export const saveEstimateCostRow = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string().min(1).max(80),
      kind: Kind,
      id: z.number().int().positive().optional(),
      rowKind: z.enum(["hours", "fixed"]),
      description: z.string().max(200),
      hourCode: z.string().max(40).nullable().optional(),
      tabItemId: z.number().int().positive().nullable().optional(),
      hours: z.number().optional(),
      category: Category.nullable().optional(),
      amount: z.number().optional(),
      multiplier: z.number().optional(),
      bmPct: z.number().optional(),
      hoursMode: z.enum(["manual", "auto"]).optional(),
      hoursPct: z.number().nullable().optional(),
      hoursBasis: z.string().max(40).nullable().optional(),
      hoursPctFollows: z.boolean().optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!context.estimateCanEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
    const job = await openDraft(context.userId, data.ref);
    const row = cleanRow(data);
    if (row.tabItemId != null) {
      const sql = await getSql();
      const found = await sql.query<{ id: number }>(
        `select id from tab_items where id = $1 and user_id = $2 and section = 'Labor' and active = true`,
        [row.tabItemId, context.userId],
      );
      if (!found[0]) throw new Error("That labor rate is not on this shop.");
    }
    const shopId = await estimateSetupShop(context.userId);
    await inShopTransaction((q) =>
      saveCostRow(q, job.id, data.kind, { ...row, id: data.id }, { shopId, actorId: context.userId }),
    );
    return loadJobForUser(context.userId, job.number);
  });

export const deleteEstimateCostRow = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string().min(1).max(80),
      id: z.number().int().positive(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!context.estimateCanEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
    const job = await openDraft(context.userId, data.ref);
    await inShopTransaction((q) => deleteCostRow(q, job.id, data.id));
    return loadJobForUser(context.userId, job.number);
  });
