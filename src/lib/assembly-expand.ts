/**
 * Assembly parts under an estimate line. The MISC checkbox writes the catalog
 * part. Drafts pick that up. A published, submitted, accepted, or job copy does not.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopIdFor } from "@/lib/access";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { jobEditMiddleware, jobViewMiddleware } from "@/lib/job-scope";
import { loadJobForUser } from "@/lib/jobs";
import { assertCanEditMiscFlag } from "@/lib/misc-flag";
import {
  assemblyPartNumbers,
  childOnLineAssembly,
  commitAssemblyChildMisc,
  readLineAssembly,
} from "./assembly-expand-db.ts";

export const estimateAssemblyParts = createServerFn({ method: "GET" })
  .middleware([jobViewMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string().min(1) }).parse(input))
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    const partNumbers = await assemblyPartNumbers(
      (text, params) => sql.query(text, params),
      shopId,
      context.userId,
      job.id,
    );
    return { partNumbers };
  });

export const lineAssemblyChildren = createServerFn({ method: "GET" })
  .middleware([jobViewMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string().min(1), lineId: z.number().int() }).parse(input))
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    const line = job.items.find((item) => item.id === data.lineId);
    if (!line) throw new Error("Line not found");
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    const members = await readLineAssembly((text, params) => sql.query(text, params), shopId, line.partNumber);
    return { members };
  });

export const setAssemblyChildMisc = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: z.string().min(1),
        lineId: z.number().int(),
        partId: z.number().int(),
        applies: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const [, job] = await Promise.all([
      assertCanEditMiscFlag(context.actorUserId),
      loadJobForUser(context.userId, data.ref),
    ]);
    const line = job.items.find((item) => item.id === data.lineId);
    if (!line) throw new Error("Line not found");
    const sql = await getSql();
    const query = <T,>(text: string, params?: unknown[]) => sql.query<T>(text, params);
    const shopId = await shopIdFor(context.userId);
    const onLine = await childOnLineAssembly(query, shopId, context.userId, job.id, data.lineId, data.partId);
    if (!onLine) throw new Error("That part is not on this assembly.");
    const result = await commitAssemblyChildMisc(query, {
      shopId,
      actorId: context.actorUserId,
      partId: data.partId,
      applies: data.applies,
    });
    if (result.changed) {
      const from = result.oldValue ? "on" : "off";
      const to = data.applies ? "on" : "off";
      await noteChange(context.actorUserId, "estimate", `{who} set MISC ${to} on a catalog part (was ${from}).`);
    }
    return loadJobForUser(context.userId, data.ref);
  });
