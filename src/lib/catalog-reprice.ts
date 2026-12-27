/**
 * Copy the catalog price onto estimate lines only after the shop confirms
 * the lines that would change. The catalog price itself is left as saved.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { ESTIMATE_READ_ONLY_MESSAGE } from "./estimate-scope-core.ts";
import { noteChange } from "./changelog.ts";
import { applyCatalogReprice, previewCatalogReprice } from "./catalog-price-check.ts";
import { getSql } from "./db.ts";
import { jobEditMiddleware } from "./job-scope.ts";
import { loadJobForUser } from "./jobs.ts";

export { applyCatalogReprice, previewCatalogReprice } from "./catalog-price-check.ts";

export const previewEstimateReprice = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    const sql = await getSql();
    return previewCatalogReprice((text, params) => sql.query(text, params), context.userId, job.id);
  });

export const applyEstimateReprice = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: z.string().min(1).max(80),
        lineIds: z.array(z.number().int().positive()).max(500),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!context.estimateCanEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
    const job = await loadJobForUser(context.userId, data.ref);
    const sql = await getSql();
    const result = await applyCatalogReprice((text, params) => sql.query(text, params), context.userId, job.id, data.lineIds);
    if (result.updated > 0) {
      await noteChange(
        context.actorUserId,
        "estimate",
        `{who} re-priced ${result.updated} lines on estimate ${job.number} from the catalog.`,
      );
    }
    return loadJobForUser(context.userId, job.number);
  });
