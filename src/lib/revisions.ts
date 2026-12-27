import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { ACCEPTED_ESTIMATE_LOCK, PUBLISHED_REVISION_LOCK, assertProposalEditable, copyAcceptedEstimate } from "@/lib/accepted-estimate-lock";
import { refreshDraftLetterDescriptions } from "@/lib/assembly-block-db";
import { jobEditMiddleware, jobViewMiddleware } from "@/lib/job-scope";
import { getSql } from "@/lib/db";
import { fullHourRates } from "@/lib/hour-labor-core";
import { freezeEstimateCostRates, releaseEstimateCostRates } from "@/lib/cost-blocks-db";
import { holdEstimateHourRates, releaseEstimateHourRates } from "@/lib/hour-rates";
import { getJob } from "@/lib/jobs";
import { ensurePartLists } from "@/lib/part-lists-db";
import { noteChange } from "@/lib/changelog";
import { acceptEstimateOnce } from "@/lib/accept-estimate";
import { revisionSignoffs, type RevisionSignoff } from "@/lib/estimate-signoff";
import { gateForRevision, openContractReview, seedWorkingContractReview, voidProjectSignatures } from "@/lib/contract-review-store";
import { isUniqueViolation } from "@/lib/job-guard-core";
import { snapshotBaselineDrift } from "@/lib/math-invariants";
import { NO_PRICED_LINES, parseRevisionSnapshot, pricedSnapshotCount, proposalFromSnapshot, revisionHistoryRef, revisionSnapshotOf, sectionImagesForPrint, type RevisionSnapshotImage } from "@/lib/revision-proposal-core";
import { listProjectSectionImageRows } from "@/lib/section-images-db";
import type { Job } from "@/lib/types";

export type RevisionStatus = "published" | "purchased";

export type EstimateRevision = {
  id: number;
  rev: number;
  status: RevisionStatus;
  notes: string;
  baseline: number;
  publishedAt: string;
  /** Sign-off state kept for a legacy decision. Accept uses review. */
  signoff?: RevisionSignoff;
  /** Contract review gate for this revision. Accept waits on every signature the tier lists. */
  review?: { acceptBlocked: string; signatureNote: string };
};

/** Revision numbers count per estimate (shop-wide), not per person. */
export function nextRevision(maxRev: number | string | null | undefined): number {
  const n = Number(maxRev ?? 0);
  return (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0) + 1;
}

function snapshotImages(rows: { sectionId: number; id: number; imageId: number; width: number; height: number; sortOrder: number }[]): RevisionSnapshotImage[] {
  return rows.map((row) => ({
    sectionId: row.sectionId,
    id: row.id,
    imageId: row.imageId,
    width: row.width,
    height: row.height,
    sortOrder: row.sortOrder,
  }));
}

async function snapshotOf(sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> }, job: Job) {
  const images = await listProjectSectionImageRows(sql, job.id);
  return revisionSnapshotOf({ ...job, sectionImages: snapshotImages(images) });
}

/**
 * Published revisions are stored on the estimate. A job opened by its own
 * number still reads that estimate when the source link is on the row.
 * One hop: the source estimate is not followed again.
 */
async function revisionSourceJob(opened: Job): Promise<Job> {
  const historyRef = revisionHistoryRef(opened);
  if (historyRef !== opened.number) {
    try {
      const source = await getJob({ data: { ref: historyRef } });
      if (source.id !== opened.id) return source;
    } catch {
      /* the estimate number did not open; the source id is the other link */
    }
  }
  const sourceId = Number(opened.sourceEstimateId ?? 0);
  if (opened.status !== "estimate" && sourceId > 0 && sourceId !== opened.id) {
    try {
      const source = await getJob({ data: { ref: String(sourceId) } });
      if (source.id === sourceId && source.id !== opened.id) return source;
    } catch {
      return opened;
    }
  }
  return opened;
}

export const listRevisions = createServerFn({ method: "GET" })
  .middleware([jobViewMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string() }).parse(input))
  .handler(async ({ context, data }): Promise<EstimateRevision[]> => {
    const opened = await getJob({ data: { ref: data.ref } });
    const job = await revisionSourceJob(opened);
    const sql = await getSql();
    const rows = await sql<{
      id: number;
      rev: number;
      status: string;
      notes: string;
      baseline: number;
      published_at: string;
    }>`
      select id, rev, status, notes, baseline, published_at
      from estimate_revisions
      where project_id = ${job.id}
      order by rev desc
    `;
    const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as Parameters<typeof revisionSignoffs>[0];
    const { shopIdFor } = await import("@/lib/access");
    const shopId = await shopIdFor(context.actorUserId);
    const signoffs = await revisionSignoffs(q, job.id, context.actorUserId).catch(() => new Map<number, RevisionSignoff>());
    const reviews = new Map<number, { acceptBlocked: string; signatureNote: string }>();
    for (const row of rows) {
      const gate = await gateForRevision(q, shopId, Number(row.id)).catch(() => null);
      if (gate) reviews.set(Number(row.id), { acceptBlocked: gate.ok ? "" : gate.reason, signatureNote: gate.signatureNote });
    }
    return rows.map((r) => ({
      id: r.id,
      rev: r.rev,
      status: r.status === "purchased" ? "purchased" : "published",
      notes: r.notes,
      baseline: Number(r.baseline) || 0,
      publishedAt: String(r.published_at),
      signoff: signoffs.get(Number(r.id)),
      review: reviews.get(Number(r.id)),
    }));
  });

export const publishRevision = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: z.string(), notes: z.string().optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    let job = await getJob({ data: { ref: data.ref } });
    assertProposalEditable(job.status, job.bidState);
    if (job.status !== "estimate") {
      throw new Error("Only estimates can publish a revision.");
    }
    if ((job.bidState ?? "draft") === "accepted") throw new Error(ACCEPTED_ESTIMATE_LOCK);
    if (job.bidState === "published") throw new Error(PUBLISHED_REVISION_LOCK);
    const sql = await getSql();
    await refreshDraftLetterDescriptions((text, params) => sql.query(text, params), context.userId, job.id);
    job = await getJob({ data: { ref: data.ref } });
    const snapBody = await snapshotOf({ query: (text, params) => sql.query(text, params) }, job);
    if (pricedSnapshotCount(snapBody.items) === 0) throw new Error(NO_PRICED_LINES);
    const snap = JSON.stringify(snapBody);
    const drift = snapshotBaselineDrift(JSON.parse(snap), job.totals.baseline);
    if (drift) throw new Error(drift);
    const notes = data.notes?.trim() ?? "";
    // Race-safe numbering: the next number is taken in the insert itself, and (project_id, rev) is
    // unique, so two people publishing at once each get their own number (the loser retries).
    let rev = 0;
    let publishedId = 0;
    for (let attempt = 0; attempt < 8 && !rev; attempt += 1) {
      try {
        const made = await sql<{ id: number; rev: number }>`
          insert into estimate_revisions (
            user_id, project_id, rev, status, notes, baseline, snapshot, published_by
          )
          select ${context.userId}, ${job.id}, coalesce(max(rev), 0) + 1, 'published', ${notes},
                 ${job.totals.baseline}, ${snap}, ${context.actorUserId}
            from estimate_revisions where project_id = ${job.id}
          on conflict (project_id, rev) do nothing
          returning id, rev
        `;
        rev = Number(made[0]?.rev ?? 0);
        publishedId = Number(made[0]?.id ?? 0);
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    if (!rev) throw new Error("Could not publish just now. Try again.");
    const { shopIdFor } = await import("@/lib/access");
    await openContractReview((text, params) => sql.query(text, params), {
      shopId: await shopIdFor(context.actorUserId),
      projectId: job.id,
      revisionId: publishedId,
      status: job.status,
      bidState: job.bidState,
      amount: job.totals.baseline,
      proposalNumber: job.number,
      projectName: job.name,
      customerName: job.client,
      scopeText: job.description ?? "",
      lines: job.items,
    });
    await holdEstimateHourRates(
      (text, params) => sql.query(text, params),
      job.id,
      fullHourRates(snapBody.hourRates),
      "replace",
      {
        inhouse: snapBody.management?.inhouse.rate ?? 0,
        field: snapBody.management?.field.rate ?? 0,
      },
    );
    await freezeEstimateCostRates((text, params) => sql.query(text, params), {
      projectId: job.id,
      shopId: context.userId,
      bidState: job.bidState ?? "draft",
    });
    await sql`update projects set bid_state = 'published' where id = ${job.id} and user_id = ${context.userId} and bid_state = 'draft'`;
    const { storeContractReviewPdf } = await import("@/lib/contract-review-file");
    await storeContractReviewPdf((text, params) => sql.query(text, params), await shopIdFor(context.actorUserId), job.id, context.actorUserId);
    await noteChange(context.actorUserId, "estimate", `{who} published revision ${rev} of estimate ${job.number}.`);
    const { notifyContractReviewPublished } = await import("@/lib/contract-review-notify");
    await notifyContractReviewPublished({
      shopId: await shopIdFor(context.actorUserId),
      amount: job.totals.baseline,
      authors: [context.userId, context.actorUserId],
      revisionId: publishedId,
      ref: job.number,
      rev,
      name: job.name || "Estimate",
    });
    return listRevisions({ data: { ref: data.ref } });
  });

async function runAccept(
  userId: string,
  actorUserId: string,
  data: { ref: string; revisionId?: number; industry?: string },
) {
  await ensurePartLists();
  const job = await getJob({ data: { ref: data.ref } });
  const result = await acceptEstimateOnce({
    userId,
    actorUserId,
    projectId: job.id,
    revisionId: data.revisionId,
    industry: data.industry,
    name: job.name,
    client: job.client,
  });
  if (!result.already) {
    await noteChange(
      actorUserId,
      "job",
      `{who} marked estimate ${result.estimateNumber} won. Job ${result.jobNumber} opened.`,
    );
  }
  return getJob({ data: { ref: result.jobNumber } });
}

/** Won and Accept. A PO is in: one job number, one field job, then the job itself. */
export const acceptEstimate = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string(),
      revisionId: z.number().int().positive().optional(),
      industry: z.string().trim().min(1).max(80).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => runAccept(context.userId, context.actorUserId, data));

export const purchaseRevision = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string(),
      id: z.number(),
      industry: z.string().trim().min(1).max(80),
    }).parse(input),
  )
  .handler(async ({ context, data }) =>
    runAccept(context.userId, context.actorUserId, {
      ref: data.ref,
      revisionId: data.id,
      industry: data.industry,
    }),
  );

/** New open estimate copied from an accepted or won record. The source row is not changed. */
export const createRevision = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string() }).parse(input))
  .handler(async ({ context, data }) => {
    const job = await getJob({ data: { ref: data.ref } });
    if (job.status !== "estimate" && job.status !== "won") throw new Error("Open the estimate to create a revision.");
    if (job.status === "estimate" && (job.bidState ?? "draft") === "draft") {
      throw new Error("This estimate is still open. Publish a revision.");
    }
    if (job.status === "estimate" && job.bidState === "published") {
      const sql = await getSql();
      const opened = await sql<{ id: number }>`
        update projects set bid_state = 'draft'
        where id = ${job.id} and user_id = ${context.userId} and bid_state = 'published'
        returning id
      `;
      if (!opened[0]) throw new Error("This revision is still submitted.");
      await voidProjectSignatures((text, params) => sql.query(text, params), job.id, "reopened");
      await releaseEstimateHourRates((text, params) => sql.query(text, params), job.id);
      await releaseEstimateCostRates((text, params) => sql.query(text, params), job.id);
      await noteChange(
        context.actorUserId,
        "estimate",
        `{who} opened a new revision of estimate ${job.number}.`,
      );
      const openedJob = await getJob({ data: { ref: job.number } });
      const { shopIdFor } = await import("@/lib/access");
      await seedWorkingContractReview(
        (text, params) => sql.query(text, params),
        await shopIdFor(context.actorUserId),
        openedJob.id,
      );
      return openedJob;
    }
    const [{ estimateYear }, { allocateEstimateNumber }, { withTransaction }, { takeNextNumber }] = await Promise.all([
      import("@/lib/estimate-number-core"),
      import("@/lib/estimate-number"),
      import("@/lib/db"),
      import("@/lib/job-guard-core"),
    ]);
    const year = estimateYear();
    const number = await takeNextNumber(async () => {
      const taken = await allocateEstimateNumber(context.userId, context.actorUserId, year);
      const made = await withTransaction((tx) =>
        copyAcceptedEstimate((text, params) => tx.query(text, params), {
          sourceId: job.id,
          year,
          seq: taken.seq,
          number: taken.number,
          actorUserId: context.actorUserId,
        }),
      );
      return made?.number ?? null;
    });
    await noteChange(
      context.actorUserId,
      "estimate",
      `{who} created a revision of ${job.estimateNumber || job.number} as estimate ${number}.`,
    );
    const made = await getJob({ data: { ref: number } });
    const { shopIdFor } = await import("@/lib/access");
    const copySql = await getSql();
    await seedWorkingContractReview(
      (text, params) => copySql.query(text, params),
      await shopIdFor(context.actorUserId),
      made.id,
      job.id,
    );
    return made;
  });

/**
 * One published revision, read only. The job is loaded through the shop's view
 * scope, then the saved snapshot replaces the live lines. Nothing is written.
 */
export const readRevisionProposal = createServerFn({ method: "GET" })
  .middleware([jobViewMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string().min(1).max(80),
      rev: z.number().int().positive().max(100000),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const opened = await getJob({ data: { ref: data.ref } });
    const job = await revisionSourceJob(opened);
    const sql = await getSql();
    const rows = await sql<{ rev: number; snapshot: string }>`
      select rev, snapshot
      from estimate_revisions
      where project_id = ${job.id} and rev = ${data.rev}
      limit 1
    `;
    const row = rows[0];
    if (!row) throw new Error("That revision is not on this estimate.");
    const snap = parseRevisionSnapshot(row.snapshot);
    if (!snap) throw new Error("Revision snapshot is unreadable");
    const linked = snap.sectionImages
      ? []
      : snapshotImages(await listProjectSectionImageRows({ query: (text, params) => sql.query(text, params) }, job.id));
    return {
      rev: Number(row.rev),
      job: proposalFromSnapshot(job, snap),
      sectionImages: sectionImagesForPrint(snap, linked),
    };
  });
