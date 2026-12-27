import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { ESTIMATE_READ_ONLY_MESSAGE } from "@/lib/estimate-scope-core";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { jobEditMiddleware } from "@/lib/job-scope";
import { loadJobForUser } from "@/lib/jobs";
import { applySectionPriceChange, type PriceScope } from "@/lib/section-prices-core";

const priceInput = z.object({
  ref: z.string().min(1).max(80),
  allSections: z.boolean(),
  sectionIds: z.array(z.number().int().nonnegative()).max(200),
  key: z.string().min(1).max(600),
  unitCost: z.number().finite().min(0).max(1_000_000_000),
});

/** Sets one unit price on matching lines in the chosen sections of this draft. */
export const applySectionPrices = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => priceInput.parse(input))
  .handler(async ({ context, data }) => {
    if (!context.estimateCanEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
    const job = await loadJobForUser(context.userId, data.ref);
    const scope: PriceScope = data.allSections ? "all" : data.sectionIds;
    const sql = await getSql();
    await applySectionPriceChange((text, params) => sql.query(text, params), {
      userId: context.userId,
      projectId: job.id,
      scope,
      key: data.key,
      unitCost: data.unitCost,
    });
    await noteChange(
      context.actorUserId,
      "estimate",
      `{who} updated a unit price on estimate ${job.number}.`,
    );
    return loadJobForUser(context.userId, job.number);
  });
