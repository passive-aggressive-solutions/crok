import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopIdFor } from "@/lib/access";
import { shopUserIds, type Query } from "@/lib/accounting-core";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { JOB_FAVORITES_KEY, parseJobFavorites, toggleJobFavorite } from "@/lib/job-favorites-core";

const READ_SQL = `select (layout -> '${JOB_FAVORITES_KEY}')::text as favorites from user_home_prefs where user_id = $1 limit 1`;

/** $1 user, $2 layout jsonb used only when the row is new, $3 favorites jsonb. */
const WRITE_SQL = `insert into user_home_prefs (user_id, layout, updated_at)
values ($1, jsonb_set('{}'::jsonb, '{${JOB_FAVORITES_KEY}}', $3::jsonb, true), now())
on conflict (user_id) do update set
  layout = jsonb_set(user_home_prefs.layout, '{${JOB_FAVORITES_KEY}}', $3::jsonb, true),
  updated_at = now()
returning (layout -> '${JOB_FAVORITES_KEY}')::text as favorites`;

async function readFavorites(userId: string): Promise<number[]> {
  const sql = await getSql();
  const rows = await sql.query<{ favorites: string | null }>(READ_SQL, [userId]);
  if (!rows[0]?.favorites) return [];
  try {
    return parseJobFavorites(JSON.parse(rows[0].favorites));
  } catch {
    return [];
  }
}

export const getJobFavorites = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<number[]> => readFavorites(context.userId));

export const setJobFavorite = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ jobId: z.number().int().positive(), on: z.boolean() }).parse(input))
  .handler(async ({ context, data }): Promise<number[]> => {
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    const q = ((text: string, params?: unknown[]) => sql.query(text, params ?? [])) as Query;
    const users = await shopUserIds(q, { userId: context.userId, shopId, canEdit: false });
    const job = await sql.query<{ id: number }>(
      `select id from field_jobs where id = $1 and user_id = any($2::text[])`,
      [data.jobId, users],
    );
    if (!job[0]) throw new Error("That job is not on this shop.");
    const next = toggleJobFavorite(await readFavorites(context.userId), data.jobId, data.on);
    const rows = await sql.query<{ favorites: string }>(WRITE_SQL, [context.userId, "{}", JSON.stringify(next)]);
    try {
      return parseJobFavorites(JSON.parse(rows[0]?.favorites ?? "[]"));
    } catch {
      return next;
    }
  });
