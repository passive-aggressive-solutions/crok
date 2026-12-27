import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { shopScopedQuery } from "@/lib/shop-scope";
import type { Query } from "@/lib/accounting-core";
import { ApprovalError } from "@/lib/approvals-core";
import {
  addOffEstimate,
  materialCatalogSelection,
  searchJobCatalog,
  approveRequest,
  canPurchase,
  copyFromEstimate,
  createRequest,
  estimateLinesWithCopies,
  fieldJobForProject,
  jobInShop,
  listMaterials,
  listRequests,
  markOrdered,
  markReceived,
  rejectRequest,
  removeMaterial,
  setJobPm,
  updateMaterial,
  type Actor,
  type EstimateLine,
  type Material,
  type PurchaseRequest,
} from "@/lib/job-materials-core";
import { approverWithLabel } from "@/lib/approval-actor";
import { fanoutApproval } from "@/lib/approval-notify";
import { isApprovalAdmin } from "@/lib/approvals-core";
import { requestTotal } from "@/lib/math-invariants";
import { snapshotHadNoPricedLines } from "@/lib/revision-proposal-core";
import { canEditJobs, JOB_VIEW_ONLY_MESSAGE, receiptPickable } from "@/lib/job-guard-core";

/**
 * Job material, cost codes and purchase requests (Jobs screen card, /approvals Purchases tab).
 * Every call is signed in and scoped to the caller's shop. Until migration 0046 exists (a preview
 * on the shared database) reads answer "not ready" and writes refuse.
 */

export const MATERIALS_NOT_READY = "Job material turns on when this change reaches production.";

export async function materialsReady(q: Query): Promise<boolean> {
  const r = await q<{ t: string | null; c: string | null }>(
    `select to_regclass('job_materials')::text as t, to_regclass('purchase_requests')::text as c`,
  );
  return Boolean(r[0]?.t && r[0]?.c);
}

async function ctx(userId: string): Promise<{ q: Query; a: Actor; ready: boolean; canEdit: boolean }> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  // Reject releases shortage links and lists read them (0257, forced to the shop).
  const q: Query = shopScopedQuery(shopId, userId);
  const a: Actor = await approverWithLabel(q, userId, shopId, me);
  return { q, a, ready: await materialsReady(q), canEdit: canEditJobs(me) };
}

/** Purchase decisions: the approval and Purchasing rules decide who may act. */
async function writable(userId: string) {
  const c = await ctx(userId);
  if (!c.ready) throw new Error(MATERIALS_NOT_READY);
  return c;
}

/** Job material and new purchase requests: view-only Job access is refused. */
async function editable(userId: string) {
  const c = await writable(userId);
  if (!c.canEdit) throw new Error(JOB_VIEW_ONLY_MESSAGE);
  return c;
}

function friendly(err: unknown): never {
  if (err instanceof ApprovalError) throw new Error(err.message);
  throw err;
}

const Id = z.number().int().positive();
/** The screen posts job_materials ids. A numeric string is the same id; anything else is refused. */
const MaterialId = z.union([
  z.number().int().positive(),
  z.string().regex(/^[1-9]\d*$/).transform((s) => Number(s)),
]);

export type JobMaterialsView = {
  ready: boolean;
  estimate: EstimateLine[];
  materials: Material[];
  requests: PurchaseRequest[];
  pmEmployeeId: number | null;
  pmName: string;
  sourceRef: string;
  sourceRev: number;
  /** The revision this job opened from had no priced lines. */
  sourceRevisionEmpty: boolean;
  canSetPm: boolean;
  people: { id: number; name: string }[];
};

export const getJobMaterials = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ fieldJobId: Id }).parse(input))
  .handler(async ({ context, data }): Promise<JobMaterialsView> => {
    const { q, a, ready } = await ctx(context.userId);
    const empty: JobMaterialsView = { ready, estimate: [], materials: [], requests: [], pmEmployeeId: null, pmName: "", sourceRef: "", sourceRev: 0, sourceRevisionEmpty: false, canSetPm: false, people: [] };
    if (!ready) return empty;
    const job = await jobInShop(q, a, data.fieldJobId).catch(friendly);
    const src = (await q<{ source_ref: string; source_rev: number; snapshot: string }>(`select source_ref, source_rev, snapshot from field_jobs where id = $1`, [job.id]))[0];
    const people = await q<{ id: number; name: string }>(
      `select id, name from employees where shop_id = $1 and active and user_id is not null order by name`,
      [a.shopId],
    );
    return {
      ready,
      estimate: await estimateLinesWithCopies(q, a, job.id),
      materials: await listMaterials(q, a, job.id),
      requests: await listRequests(q, a, "history", job.id),
      pmEmployeeId: job.pmEmployeeId,
      pmName: job.pmName,
      sourceRef: src?.source_ref ?? "",
      sourceRev: Number(src?.source_rev ?? 0),
      sourceRevisionEmpty: Boolean(src?.source_ref) && snapshotHadNoPricedLines(src?.snapshot),
      canSetPm: isApprovalAdmin(a),
      people: people.map((p) => ({ id: Number(p.id), name: p.name })),
    };
  });

export const copyEstimateLines = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      fieldJobId: Id,
      picks: z.array(z.object({ lineId: Id, qty: z.number().positive().max(1e7).optional(), costCodeId: Id })).min(1).max(500),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, a } = await editable(context.userId);
    const job = await jobInShop(q, a, data.fieldJobId).catch(friendly);
    const r = await copyFromEstimate(q, a, job.id, data.picks).catch(friendly);
    if (r.ids.length) {
      await noteChange(context.userId, "job", `{who} moved ${r.ids.length} estimate line${r.ids.length === 1 ? "" : "s"} into job material on ${job.number}.`);
    }
    return r;
  });

export const addJobMaterial = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      fieldJobId: Id,
      partId: Id.nullable().optional(),
      partNumber: z.string().max(80).optional(),
      description: z.string().max(300),
      unit: z.string().max(20).optional(),
      unitCost: z.number().min(0).max(1e7).optional(),
      qty: z.number().positive().max(1e7),
      costCodeId: Id,
      note: z.string().max(300).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, a } = await editable(context.userId);
    const job = await jobInShop(q, a, data.fieldJobId).catch(friendly);
    // Whole shop catalog, same rows proposal Find part (listParts) can return.
    // A personal catalog preference is not a permission: workbook parts are stored
    // as part_type Material, which is not one of those catalog names, so filtering
    // here rejected the part the person had just picked. Another shop's part id
    // still fails inside addOffEstimate.
    const r = await addOffEstimate(q, a, job.id, data).catch(friendly);
    await noteChange(context.userId, "job", `{who} added ${data.partNumber || data.description} to job material on ${job.number}.`);
    return r;
  });

/**
 * Personal material-catalog search. The job material add row does not call this.
 * That row uses listParts through PartPicker, the same shop catalog as proposal
 * Find part. This stays signed-in and shop-scoped for any caller that still
 * wants the preference list.
 */
export const searchJobParts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ q: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) return [];
    const catalogs = await materialCatalogSelection(q, context.userId);
    return searchJobCatalog(q, a, { query: data.q, catalogs });
  });

export const editJobMaterial = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ id: Id, qty: z.number().positive().max(1e7).optional(), costCodeId: Id.optional(), note: z.string().max(300).optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, a } = await editable(context.userId);
    const m = await updateMaterial(q, a, data.id, data).catch(friendly);
    await noteChange(context.userId, "job", `{who} changed job material ${m.partNumber || m.description} (qty ${m.qty}, ${m.costCode}).`);
    return m;
  });

export const deleteJobMaterial = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: Id }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, a } = await editable(context.userId);
    const m = await removeMaterial(q, a, data.id).catch(friendly);
    await noteChange(context.userId, "job", `{who} removed job material ${m.partNumber || m.description}.`);
    return { ok: true as const };
  });

export const setJobProjectManager = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ fieldJobId: Id, employeeId: Id.nullable() }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, a } = await writable(context.userId);
    const r = await setJobPm(q, a, data.fieldJobId, data.employeeId).catch(friendly);
    await noteChange(context.userId, "job", r.name ? `{who} made ${r.name} the Project Manager on job ${r.number}.` : `{who} cleared the Project Manager on job ${r.number}.`);
    return { ok: true as const };
  });

// ---------------------------------------------------------------- purchase requests

export const requestPurchase = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ fieldJobId: Id, materialIds: z.array(MaterialId).min(1).max(500), note: z.string().max(500).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, a } = await editable(context.userId);
    const job = await jobInShop(q, a, data.fieldJobId).catch(friendly);
    const id = await createRequest(q, a, job.id, data.materialIds, data.note ?? "").catch(friendly);
    await noteChange(context.userId, "purchasing", `{who} requested ${data.materialIds.length} material line${data.materialIds.length === 1 ? "" : "s"} for job ${job.number} (request #${id}).`);
    const priced = await q<{ qty: number; unit_cost: number }>(
      `select qty, unit_cost from job_materials where request_id = $1`,
      [id],
    ).catch(() => [] as { qty: number; unit_cost: number }[]);
    const amount = requestTotal(priced.map((row) => ({ qty: Number(row.qty) || 0, unitCost: Number(row.unit_cost) || 0 })));
    await fanoutApproval({
      shopId: a.shopId,
      kind: "purchase",
      phase: "request",
      title: `Request #${id} · Job ${job.number}`,
      detail: job.number,
      amount,
      subjectUserId: a.userId,
      pmUserId: job.pmUserId,
      id,
    });
    return { id };
  });

export const getPurchaseQueue = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ view: z.enum(["approve", "purchasing", "history"]).default("approve") }).parse(input ?? {}))
  .handler(async ({ context, data }): Promise<{ ready: boolean; canPurchase: boolean; requests: PurchaseRequest[] }> => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) return { ready, canPurchase: false, requests: [] };
    return { ready, canPurchase: canPurchase(a), requests: await listRequests(q, a, data.view) };
  });

export const getPurchaseCount = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ approve: number; purchasing: number }> => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) return { approve: 0, purchasing: 0 };
    const approve = (await listRequests(q, a, "approve")).length;
    const purchasing = canPurchase(a) ? (await listRequests(q, a, "purchasing")).length : 0;
    return { approve, purchasing };
  });

export const decidePurchase = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: Id,
      step: z.enum(["approve", "reject", "ordered", "received"]),
      reason: z.string().max(2000).optional(),
      vendor: z.string().max(200).optional(),
      orderRef: z.string().max(80).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, a } = await writable(context.userId);
    const purchaseTotal = async (id: number) => {
      const rows = await q<{ qty: number; unit_cost: number }>(
        `select qty, unit_cost from job_materials where request_id = $1`,
        [id],
      ).catch(() => [] as { qty: number; unit_cost: number }[]);
      return requestTotal(rows.map((row) => ({ qty: Number(row.qty) || 0, unitCost: Number(row.unit_cost) || 0 })));
    };
    if (data.step === "approve") {
      const r = await approveRequest(q, a, data.id).catch(friendly);
      await noteChange(context.userId, "purchasing", `{who} approved purchase request #${r.id} for job ${r.jobNumber}.`);
      await fanoutApproval({
        shopId: a.shopId,
        kind: "purchase",
        phase: "approved",
        title: `Request #${r.id} · Job ${r.jobNumber}`,
        detail: r.jobNumber,
        amount: await purchaseTotal(r.id),
        subjectUserId: r.requester,
        id: r.id,
      });
    } else if (data.step === "reject") {
      const r = await rejectRequest(q, a, data.id, data.reason).catch(friendly);
      await noteChange(context.userId, "purchasing", `{who} rejected purchase request #${r.id} for job ${r.jobNumber}: ${r.reason}`);
      await fanoutApproval({
        shopId: a.shopId,
        kind: "purchase",
        phase: "rejected",
        title: `Request #${r.id} · Job ${r.jobNumber}`,
        detail: r.reason,
        amount: await purchaseTotal(r.id),
        subjectUserId: r.requester,
        id: r.id,
      });
    } else if (data.step === "ordered") {
      const r = await markOrdered(q, a, data.id, data).catch(friendly);
      await noteChange(context.userId, "purchasing", `{who} ordered purchase request #${r.id} for job ${r.jobNumber}${data.vendor ? ` from ${data.vendor}` : ""}${data.orderRef ? ` (${data.orderRef})` : ""}.`);
    } else {
      const r = await markReceived(q, a, data.id).catch(friendly);
      await noteChange(context.userId, "purchasing", `{who} received purchase request #${r.id} for job ${r.jobNumber}.`);
    }
    return { ok: true as const };
  });

// ---------------------------------------------------------------- receipts

export type ReceiptCoding = {
  ready: boolean;
  fieldJobId: number | null;
  codes: { id: number; code: string; description: string }[];
  materials: { id: number; label: string; costCodeId: number }[];
};

/** Real cost codes (not TBD) and open material lines for a receipt's job, by the estimate/job record id. */
export const receiptCoding = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ projectId: Id }).parse(input))
  .handler(async ({ context, data }): Promise<ReceiptCoding> => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) return { ready, fieldJobId: null, codes: [], materials: [] };
    const fieldJobId = await fieldJobForProject(q, a, data.projectId);
    if (!fieldJobId) return { ready, fieldJobId: null, codes: [], materials: [] };
    const codes = await q<{ id: number; code: string; description: string }>(
      `select id, code, description from job_cost_codes c
       where field_job_id = $1 and active and not coalesce((to_jsonb(c) ->> 'is_default')::boolean, false)
       order by sort_order, id`,
      [fieldJobId],
    );
    const mats = await listMaterials(q, a, fieldJobId);
    return {
      ready,
      fieldJobId,
      codes: codes.map((c) => ({ id: Number(c.id), code: c.code, description: c.description })),
      materials: mats.filter((m) => !m.costCodeIsDefault && receiptPickable(m.status)).map((m) => ({ id: m.id, label: `${m.partNumber || m.description} · ${m.qty} ${m.unit} · ${m.costCode}`, costCodeId: m.costCodeId })),
    };
  });
