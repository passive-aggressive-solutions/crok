import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { catalogOwner } from "@/lib/catalog-owner";
import { getSql } from "@/lib/db";
import { shopScopeFor } from "@/lib/job-guard";

export type ChargeJob = {
  number: string;
  name: string;
  client: string;
  source: "job" | "estimate";
};

/**
 * Expense charges a shop Open Job, with shop estimates as fallback so the owner
 * keeps the numbers he already uses. Never seeds. Never pins My Jobs.
 */
export const listChargeJobs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<ChargeJob[]> => {
    const owner = await catalogOwner(context.userId);
    const { users, shopId, bypass } = await shopScopeFor(context.userId);
    const sql = await getSql();
    const seen = new Set<string>();
    const out: ChargeJob[] = [];

    try {
      const field = await sql.query<{
        number: string;
        name: string;
        client: string;
      }>(
        `select number, name, client from field_jobs where ($1::boolean or user_id = any($2::text[]) or shop_id = $3) order by created_at desc`,
        [Boolean(bypass), users, shopId],
      );
      for (const row of field) {
        const number = (row.number || "").trim();
        if (!number || seen.has(number)) continue;
        seen.add(number);
        out.push({
          number,
          name: row.name || "",
          client: row.client || "",
          source: "job",
        });
      }
    } catch {
      /* field_jobs may not exist yet */
    }

    const estimates = await sql.query<{
      number: string;
      name: string;
      client: string;
    }>(
      `select number, name, client from projects
       where user_id = $1
       order by year desc, seq desc`,
      [owner],
    );
    for (const row of estimates) {
      const number = (row.number || "").trim();
      if (!number || seen.has(number)) continue;
      seen.add(number);
      out.push({
        number,
        name: row.name || "",
        client: row.client || "",
        source: "estimate",
      });
    }
    return out;
  });

/**
 * Resolve a picker number to a projects row so expense_items.project_id stays NOT NULL.
 * Order: field_jobs.number → source_ref → shop projects.number.
 */
export async function findChargeProject(
  userId: string,
  ref: string,
): Promise<{ id: number; number: string } | null> {
  const owner = await catalogOwner(userId);
  // Only this shop's jobs and estimates. Another shop's number resolves to nothing.
  // Field jobs also match shop_id. Only the platform developer bypasses that filter.
  const { users, shopId, bypass } = await shopScopeFor(userId);
  const sql = await getSql();
  let trimmed = ref.trim();
  try {
    trimmed = decodeURIComponent(trimmed).trim();
  } catch {
    /* keep raw */
  }
  if (!trimmed) return null;

  const candidates = [trimmed];
  try {
    const field = await sql.query<{ number: string; source_ref: string }>(
      `select number, source_ref from field_jobs
       where (number = $1 or source_ref = $1) and ($2::boolean or user_id = any($3::text[]) or shop_id = $4)
       order by id desc limit 1`,
      [trimmed, Boolean(bypass), users, shopId],
    );
    if (field[0]?.source_ref) candidates.push(field[0].source_ref);
    if (field[0]?.number) candidates.push(field[0].number);
  } catch {
    /* field_jobs may not exist yet */
  }

  const tried = new Set<string>();
  for (const number of candidates) {
    const key = number.trim();
    if (!key || tried.has(key)) continue;
    tried.add(key);
    const owned = await sql.query<{ id: number; number: string }>(
      `select id, number from projects where user_id = $1 and number = $2 limit 1`,
      [owner, key],
    );
    if (owned[0]) return { id: Number(owned[0].id), number: owned[0].number };
    const any = await sql.query<{ id: number; number: string }>(
      `select id, number from projects where number = $1 and user_id = any($2::text[]) order by id desc limit 1`,
      [key, users],
    );
    if (any[0]) return { id: Number(any[0].id), number: any[0].number };
  }
  return null;
}
