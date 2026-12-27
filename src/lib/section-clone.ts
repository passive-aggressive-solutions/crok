import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { noteChange } from "@/lib/changelog";
import { dbSource, getPglite, getSql, withTransaction } from "@/lib/db";
import { ESTIMATE_READ_ONLY_MESSAGE } from "@/lib/estimate-scope-core";
import { jobEditMiddleware } from "@/lib/job-scope";
import { loadJobForUser } from "@/lib/jobs";
import { copySectionOnto, listCopySources, type CloneQuery, type CopySource } from "@/lib/section-clone-core";

const nameField = z.string().trim().min(1).max(80);

async function inCloneTransaction<T>(fn: (query: CloneQuery) => Promise<T>): Promise<T> {
  if (dbSource !== "postgres") {
    const pg = await getPglite();
    return pg.transaction(async (tx) =>
      fn(async <R>(text: string, params?: unknown[]) => (await tx.query(text, params)).rows as R[]),
    );
  }
  return withTransaction((tx) => fn((text, params) => tx.query(text, params)));
}

async function copyAndReload(
  userId: string,
  actorUserId: string,
  targetRef: string,
  sourceProjectId: number,
  sourceSectionId: number,
  name: string,
  sentence: string,
) {
  const job = await loadJobForUser(userId, targetRef);
  await inCloneTransaction((query) =>
    copySectionOnto(query, {
      userId,
      targetProjectId: job.id,
      sourceProjectId,
      sourceSectionId,
      name,
    }),
  );
  await noteChange(actorUserId, "estimate", sentence);
  return loadJobForUser(userId, job.number);
}

/** Copy a section on this estimate and name the copy. */
export const cloneEstimateSection = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string().min(1).max(80),
      id: z.number().int().positive(),
      name: nameField,
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!context.estimateCanEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
    const job = await loadJobForUser(context.userId, data.ref);
    return copyAndReload(
      context.userId,
      context.actorUserId,
      job.number,
      job.id,
      data.id,
      data.name,
      `{who} copied a section on estimate ${job.number}.`,
    );
  });

/** Copy a section from another proposal on this shop. The source is not changed. */
export const copySectionFromProposal = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string().min(1).max(80),
      sourceRef: z.string().min(1).max(80),
      sourceSectionId: z.number().int().positive(),
      name: nameField,
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!context.estimateCanEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
    const job = await loadJobForUser(context.userId, data.ref);
    const source = await loadJobForUser(context.userId, data.sourceRef);
    if (source.id === job.id) throw new Error("Choose another proposal.");
    return copyAndReload(
      context.userId,
      context.actorUserId,
      job.number,
      source.id,
      data.sourceSectionId,
      data.name,
      `{who} copied a section onto estimate ${job.number}.`,
    );
  });

/** Proposals on this shop that a section can be copied from. */
export const listSectionCopySources = createServerFn({ method: "GET" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }): Promise<CopySource[]> => {
    if (!context.estimateCanEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
    const job = await loadJobForUser(context.userId, data.ref);
    const sql = await getSql();
    return listCopySources((text, params) => sql.query(text, params), context.userId, job.id);
  });
