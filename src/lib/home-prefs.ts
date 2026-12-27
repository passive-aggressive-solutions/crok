import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { HOME_LAYOUT_WRITE_SQL } from "@/lib/gamepad/store";
import { LAYOUT_JSON_MAX, validateLayout, type HomeLayout } from "@/lib/home-layout";

/** Same DDL as migrations/0028_user_home_prefs.sql, so a missing table never breaks /me. */
async function ensureHomePrefs() {
  const sql = await getSql();
}

export type HomePrefs = { layout: HomeLayout; saved: boolean; updatedAt: string | null };

/** The signed-in user's ME layout (the default layout until they customize). */
export const getHomeLayout = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<HomePrefs> => {
    await ensureHomePrefs();
    const sql = await getSql();
    const rows = await sql.query<{ layout: string; updated_at: string }>(
      `select layout::text as layout, updated_at::text as updated_at from user_home_prefs where user_id = $1 limit 1`,
      [context.userId],
    );
    const row = rows[0];
    if (!row) return { layout: validateLayout(null), saved: false, updatedAt: null };
    let raw: unknown = null;
    try {
      raw = JSON.parse(row.layout);
    } catch {
      raw = null;
    }
    return { layout: validateLayout(raw), saved: true, updatedAt: row.updated_at };
  });

export function parseLayoutInput(input: unknown): { layout: HomeLayout } {
  const body = input && typeof input === "object" ? (input as { layout?: unknown }) : {};
  const text = JSON.stringify(body.layout ?? null);
  if (text.length > LAYOUT_JSON_MAX) throw new Error("This homepage layout is too large to save.");
  return { layout: validateLayout(body.layout) };
}

export const saveHomeLayout = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(parseLayoutInput)
  .handler(async ({ context, data }): Promise<HomePrefs> => {
    await ensureHomePrefs();
    const sql = await getSql();
    const rows = await sql.query<{ updated_at: string }>(HOME_LAYOUT_WRITE_SQL, [
      context.userId,
      JSON.stringify(data.layout),
    ]);
    return { layout: data.layout, saved: true, updatedAt: rows[0]?.updated_at ?? null };
  });
