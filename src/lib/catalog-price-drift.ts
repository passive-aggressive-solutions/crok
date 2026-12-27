/**
 * Catalog price compared with the sub-parts total.
 * The list is a report. It does not write the catalog price.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "./auth/middleware.ts";
import { catalogOwner } from "./catalog-owner.ts";
import { DEFAULT_PRICE_DRIFT_THRESHOLD } from "./catalog-editor.ts";
import { loadCatalogPriceDrift } from "./catalog-price-check.ts";
import { getSql } from "./db.ts";

export type { PriceDriftRow } from "./catalog-price-check.ts";
export { loadCatalogPriceDrift } from "./catalog-price-check.ts";

export const listCatalogPriceDrift = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        threshold: z.number().finite().min(0).max(1_000_000_000).optional(),
        q: z.string().max(120).optional(),
      })
      .parse(input ?? {}),
  )
  .handler(async ({ context, data }) => {
    const owner = await catalogOwner(context.userId);
    const sql = await getSql();
    return loadCatalogPriceDrift((text, params) => sql.query(text, params), owner, {
      threshold: data.threshold ?? DEFAULT_PRICE_DRIFT_THRESHOLD,
      q: data.q,
    });
  });
