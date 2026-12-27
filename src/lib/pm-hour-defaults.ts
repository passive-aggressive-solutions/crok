import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { assertCanEditEstimateSetup, estimateSetupShop } from "@/lib/estimate-setup";
import { DEFAULT_PM_HOUR_DEFAULTS, type PmHourDefaults } from "@/lib/cost-hours-core";
import { readPmHourDefaults, writePmHourDefaults } from "@/lib/cost-blocks-db";

/** Added PM Inhouse and Added PM Field. 0.10 is 10%. */
export const getPmHourDefaults = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<PmHourDefaults> => {
    const shopId = await estimateSetupShop(context.userId);
    const sql = await getSql();
    return readPmHourDefaults((text, params) => sql.query(text, params), shopId);
  });

const saveInput = z.object({
  inhousePct: z.number().min(0).max(1),
  fieldPct: z.number().min(0).max(1),
});

export const setPmHourDefaults = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => saveInput.parse(input))
  .handler(async ({ context, data }) => {
    const shopId = await assertCanEditEstimateSetup(context.userId);
    const sql = await getSql();
    const saved = await writePmHourDefaults(
      (text, params) => sql.query(text, params),
      shopId,
      { inhousePct: data.inhousePct, fieldPct: data.fieldPct },
      context.userId,
    );
    await noteChange(
      context.userId,
      "settings",
      `{who} saved Added PM percents. Inhouse ${Math.round(saved.inhousePct * 1000) / 10}%, field ${Math.round(saved.fieldPct * 1000) / 10}%.`,
    );
    return saved;
  });

export { DEFAULT_PM_HOUR_DEFAULTS };
