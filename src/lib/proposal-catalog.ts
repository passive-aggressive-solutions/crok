import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { getJob } from "@/lib/jobs";
import type { PartCatalog } from "@/lib/proposal-line-print";

/**
 * Current catalog descriptions for the parts on this proposal.
 * A saved revision is not rewritten. Print uses this only when a line
 * still says L.
 */
export const proposalPartDescriptions = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string().min(1).max(80),
      parts: z.array(z.string().max(80)).max(500),
    }).parse(input),
  )
  .handler(async ({ context, data }): Promise<PartCatalog> => {
    await getJob({ data: { ref: data.ref } });
    const wanted = [...new Set(data.parts.map((part) => part.trim().toLowerCase()).filter(Boolean))];
    if (!wanted.length) return {};
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    const rows = await sql.query<{ part_number: string; description: string }>(
      `select part_number, description
         from parts
        where user_id = $1
          and lower(btrim(part_number)) = any($2::text[])`,
      [shopId, wanted],
    );
    const out: Record<string, string> = {};
    for (const row of rows) {
      const key = row.part_number.trim().toLowerCase();
      if (!key || out[key]) continue;
      out[key] = row.description ?? "";
    }
    return out;
  });
