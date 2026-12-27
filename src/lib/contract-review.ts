import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { ApprovalSettingsError, canEditApprovalSettings, shopUserIds, type Query, type SettingsActor } from "@/lib/approvals-settings";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { ContractReviewError, signatureScope, type ReviewSlot } from "@/lib/contract-review-core";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { storeContractReviewPdf } from "@/lib/contract-review-file";
import {
  contractReviewQueue,
  loadContractReview,
  loadProjectReview,
  recordContractSignature,
  relationMissing,
  requestContractSigner,
  reviewHeader,
  saveContractReview,
  saveReviewAnswers,
  type ContractReviewForm,
  type ContractReviewSettings,
  type ReviewHeader,
  type ReviewLive,
  type ReviewQueueItem,
} from "@/lib/contract-review-store";
import { getSql, withTransaction } from "@/lib/db";
import { jobEditMiddleware, jobViewMiddleware } from "@/lib/job-scope";
import { getJob } from "@/lib/jobs";
import type { Job } from "@/lib/types";

/**
 * Owner and admin edit contract review tiers and role ranks.
 * Accept waits until every signature or parent-company approval the tier lists is captured.
 * Each signature spends a step-up grant. The person who wrote or published the estimate cannot sign.
 */

export type { ContractReviewForm, ContractReviewSettings, ContractRole } from "@/lib/contract-review-store";

async function actorFor(userId: string): Promise<{ q: Query; actor: SettingsActor }> {
  const [me, shopId, sql] = await Promise.all([shopAccessFor(userId), shopIdFor(userId), getSql()]);
  return {
    q: (text, params) => sql.query(text, params),
    actor: {
      userId,
      shopId,
      role: me.role,
      isOwner: me.isOwner,
      isDeveloper: me.isDeveloper,
      platformDeveloper: me.platformDeveloper === true,
    },
  };
}

const TierZ = z.object({
  sortOrder: z.number().int().min(1).max(10),
  ceiling: z.number().positive().max(1e12).nullable(),
  inclusive: z.boolean(),
  sig1Roles: z.array(z.string().max(80)).max(20),
  sig2Roles: z.array(z.string().max(80)).max(20),
  external: z.boolean(),
});

const SaveZ = z.object({
  required: z.boolean(),
  tiers: z.array(TierZ).max(10),
  ranks: z.array(z.object({ slug: z.string().min(1).max(80), rank: z.number().int().min(0).max(1000).nullable() })).max(200),
});

const AnswerZ = z.object({
  choice: z.enum(["as_is", "with_changes", "not_feasible", "na"]).nullable(),
  comment: z.string().max(500),
});

function liveFromJob(job: Job): ReviewLive {
  return {
    status: job.status,
    bidState: job.bidState,
    amount: job.totals.baseline,
    proposalNumber: job.number,
    projectName: job.name,
    customerName: job.client,
    scopeText: job.description ?? "",
    bidDue: job.bidDue ?? null,
    lines: job.items,
  };
}

export const getContractReview = createServerFn({ method: "GET" })
  .middleware([jobViewMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }): Promise<{ review: ContractReviewForm | null; header: ReviewHeader; canEdit: boolean }> => {
    const job = await getJob({ data: { ref: data.ref } });
    const sql = await getSql();
    const q: Query = (text, params) => sql.query(text, params);
    const shopId = await shopIdFor(context.actorUserId);
    const live = liveFromJob(job);
    let review: ContractReviewForm | null = null;
    try {
      review = await loadProjectReview(q, shopId, job.id, context.actorUserId, live);
    } catch (err) {
      if (!relationMissing(err)) throw err;
    }
    const header = await reviewHeader(q, shopId);
    const canEdit = context.estimateCanEdit !== false && review?.working === true && review.status === "open" && !review.frozen;
    return { review, header, canEdit };
  });

export const saveContractReviewForm = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string().min(1).max(80),
      answers: z.record(z.string(), AnswerZ),
      bidDue: z.string().max(10).nullable(),
      engineeringOn: z.string().max(10).nullable(),
      installOn: z.string().max(10).nullable(),
      shopEstOn: z.string().max(10).nullable(),
      creditOn: z.string().max(10).nullable(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await getJob({ data: { ref: data.ref } });
    if (job.status !== "estimate" || (job.bidState ?? "draft") !== "draft") {
      throw new Error("This revision is published. The contract form is frozen.");
    }
    const sql = await getSql();
    const shopId = await shopIdFor(context.actorUserId);
    try {
      const saved = await saveReviewAnswers((text, params) => sql.query(text, params), shopId, job.id, data, liveFromJob(job));
      await storeContractReviewPdf((text, params) => sql.query(text, params), shopId, job.id, context.actorUserId);
      await noteChange(context.actorUserId, "estimate", `{who} updated the contract review on estimate ${job.number}.`);
      return saved;
    } catch (err) {
      if (err instanceof ContractReviewError) throw new Error(err.message);
      if (relationMissing(err)) throw new Error("Contract review is not ready yet.");
      throw err;
    }
  });

export const requestContractSignature = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string().min(1).max(80),
      slot: z.enum(["sig1", "sig2"]),
      userId: z.string().min(1).max(200),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await getJob({ data: { ref: data.ref } });
    if (job.status !== "estimate" || (job.bidState ?? "draft") !== "published") {
      throw new Error("Publish a revision before choosing a signer.");
    }
    const sql = await getSql();
    const shopId = await shopIdFor(context.actorUserId);
    const q: Query = (text, params) => sql.query(text, params);
    try {
      const review = await loadProjectReview(q, shopId, job.id, context.actorUserId);
      if (!review) throw new ContractReviewError("Publish a revision to open the contract review.");
      await requestContractSigner(q, shopId, review.id, data.slot, data.userId);
      const { notifyContractSignatureRequest } = await import("@/lib/contract-review-notify");
      await notifyContractSignatureRequest({
        shopId,
        userId: data.userId,
        ref: job.number,
        slot: data.slot,
        name: job.name || "Contract review",
      });
      await noteChange(context.actorUserId, "estimate", `{who} asked for ${data.slot === "sig1" ? "signature 1" : "signature 2"} on estimate ${job.number}.`);
      return loadProjectReview(q, shopId, job.id, context.actorUserId);
    } catch (err) {
      if (err instanceof ContractReviewError) throw new Error(err.message);
      if (relationMissing(err)) throw new Error("Contract review is not ready yet.");
      throw err;
    }
  });

export const signContractReview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string().min(1).max(80),
      slot: z.enum(["sig1", "sig2", "external"]),
      grantId: z.string().max(200),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await getJob({ data: { ref: data.ref } });
    const shopId = await shopIdFor(context.userId);
    try {
      return await withTransaction(async (tx) => {
        const q: Query = (text, params) => tx.query(text, params);
        const review = await loadProjectReview(q, shopId, job.id, context.userId);
        if (!review) throw new ContractReviewError("Publish a revision to open the contract review.");
        const slot = data.slot as ReviewSlot;
        const { value } = await commitMajorStep(
          q,
          context.userId,
          "contract.sign",
          data.grantId,
          process.env,
          signatureScope(review.id, slot),
          async () => {
            await recordContractSignature(q, shopId, review.id, slot, context.userId);
            await storeContractReviewPdf(q, shopId, job.id, context.userId);
            return loadProjectReview(q, shopId, job.id, context.userId);
          },
        );
        return value;
      });
    } catch (err) {
      if (err instanceof ContractReviewError) throw new Error(err.message);
      if (relationMissing(err)) throw new Error("Contract review is not ready yet.");
      throw err;
    }
  });

export const listContractReviewQueue = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<ReviewQueueItem[]> => {
    const sql = await getSql();
    const q: Query = (text, params) => sql.query(text, params);
    const shopId = await shopIdFor(context.userId);
    const users = await shopUserIds(q, { shopId, userId: context.userId });
    return contractReviewQueue(q, shopId, users, context.userId);
  });

export const getContractReviewSettings = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<ContractReviewSettings> => {
    const { q, actor } = await actorFor(context.userId);
    return loadContractReview(q, actor);
  });

export const saveContractReviewSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => SaveZ.parse(input))
  .handler(async ({ context, data }) => {
    const { actor } = await actorFor(context.userId);
    if (!canEditApprovalSettings(actor)) throw new Error("Only an owner or admin can change approval settings.");
    try {
      const saved = await withTransaction((tx) => saveContractReview((text, params) => tx.query(text, params), actor, data));
      await noteChange(context.userId, "approvals", "{who} updated contract review tiers and role ranks.");
      return saved;
    } catch (err) {
      if (err instanceof ContractReviewError || err instanceof ApprovalSettingsError) throw new Error(err.message);
      if (relationMissing(err)) throw new Error("Contract review settings are not ready yet.");
      throw err;
    }
  });
