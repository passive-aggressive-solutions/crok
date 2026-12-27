import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { noteChange } from "@/lib/changelog";
import { dbSource, getPglite, withTransaction } from "@/lib/db";
import {
  CLONE_CONFIRM_MESSAGE,
  cloneConfirmOk,
  cloneEstimateRows,
  type CloneQuery,
} from "@/lib/estimate-clone-core";
import { estimateYear } from "@/lib/estimate-number-core";
import { allocateEstimateNumber } from "@/lib/estimate-number";
import { takeNextNumber } from "@/lib/job-guard-core";
import { jobEditMiddleware } from "@/lib/job-scope";
import { loadJobForUser } from "@/lib/jobs";

/**
 * One transaction for the copy. Postgres uses the pool. PGLite uses its own
 * transaction so a thrown error rolls the new rows back.
 */
async function inCloneTransaction<T>(fn: (query: CloneQuery) => Promise<T>): Promise<T> {
  if (dbSource !== "postgres") {
    const pg = await getPglite();
    return pg.transaction(async (tx) =>
      fn(async <R>(text: string, params?: unknown[]) => (await tx.query(text, params)).rows as R[]),
    );
  }
  return withTransaction((tx) => fn((text, params) => tx.query(text, params)));
}

/** Same gate as creating an estimate. confirm must be YES. */
export const cloneEstimate = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: z.string().trim().min(1).max(80),
        confirm: z.string().max(8),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!cloneConfirmOk(data.confirm)) throw new Error(CLONE_CONFIRM_MESSAGE);
    const source = await loadJobForUser(context.userId, data.ref);
    if (source.status !== "estimate") throw new Error("Open an estimate to clone it.");
    const year = estimateYear();
    const number = await takeNextNumber(async () => {
      const taken = await allocateEstimateNumber(context.userId, context.actorUserId, year);
      const made = await inCloneTransaction((query) =>
        cloneEstimateRows(query, {
          userId: context.userId,
          actorUserId: context.actorUserId,
          sourceId: source.id,
          year,
          seq: taken.seq,
          number: taken.number,
        }),
      );
      return made?.number ?? null;
    });
    await noteChange(
      context.actorUserId,
      "estimate",
      `{who} cloned estimate ${source.number} as ${number}.`,
    );
    return loadJobForUser(context.userId, number);
  });
