import { shopIdFor } from "@/lib/access";
import { dbSource, getSql, withTransaction } from "@/lib/db";
import { allocateJobNumber } from "@/lib/estimate-number";
import { estimateYear } from "@/lib/estimate-number-core";
import { assertAcceptable } from "@/lib/estimate-signoff";
import { ensureFieldJobs, openFieldJob } from "@/lib/field-jobs";
import { acceptInside, type AcceptResult } from "@/lib/accept-estimate-core";
import { fileContractReviewOnJob, noteContractReviewInCrm, storeContractReviewPdf } from "@/lib/contract-review-file";
import { awardAcceptedEstimate } from "@/lib/merit";

/**
 * Won and Accept. One transaction: the job number, the purchased lines, and
 * the field job. Shop lookup happens before that transaction opens, and the
 * work stays on the transaction's connection.
 */
export async function acceptEstimateOnce(input: {
  userId: string;
  actorUserId: string;
  projectId: number;
  revisionId?: number | null;
  industry?: string | null;
  name: string;
  client: string;
}): Promise<AcceptResult> {
  const sql = await getSql();
  await ensureFieldJobs(sql);
  const shopId = await shopIdFor(input.actorUserId);
  const year = estimateYear();
  let users = [shopId, input.userId, input.actorUserId];
  try {
    const rows = await sql.query<{ user_id: string }>(
      `select distinct user_id from employees
        where shop_id = $1 and coalesce(btrim(user_id), '') <> ''`,
      [shopId],
    );
    users = [...new Set([...users, ...rows.map((row) => row.user_id)])];
  } catch {
    /* employees is not on this database yet: the shop id is enough */
  }
  return withTransaction(async (tx) => {
    const query = <T>(text: string, params?: unknown[]) => tx.query<T>(text, params);
    await storeContractReviewPdf(query, shopId, input.projectId, input.actorUserId);
    const result = await acceptInside(query, {
      projectId: input.projectId,
      shopId,
      userId: input.userId,
      actorUserId: input.actorUserId,
      revisionId: input.revisionId,
      industry: input.industry,
      allocate: async () => {
        const taken = await allocateJobNumber(shopId, input.actorUserId, year, tx);
        return { seq: taken.seq, number: taken.number };
      },
      assertAcceptable: (revisionId) => assertAcceptable(query, shopId, revisionId),
      openJob: async ({ estimateNumber, rev, name, client, industry, snapshot, jobNumber, jobProjectId }) =>
        openFieldJob({
          userId: input.userId,
          sourceRef: estimateNumber,
          sourceRev: rev,
          name: name || input.name,
          client: client || input.client,
          industry,
          snapshot,
          sourceProjectId: jobProjectId,
          actorUserId: input.actorUserId,
          number: jobNumber,
          shopId,
          users,
          tx,
        }),
    });
    if (!result.already) {
      await awardAcceptedEstimate(query, shopId, input.actorUserId, input.projectId, dbSource === "postgres");
      await fileContractReviewOnJob(query, {
        shopId,
        estimateProjectId: input.projectId,
        fieldJobNumber: result.jobNumber,
        userId: input.userId,
      });
      await noteContractReviewInCrm(query, {
        shopId,
        projectId: input.projectId,
        jobNumber: result.jobNumber,
        actorUserId: input.actorUserId,
      });
    }
    return result;
  });
}
