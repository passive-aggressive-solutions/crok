import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { noteChange } from "@/lib/changelog";

export type TempUnit = "F" | "C";

/** Preference columns come from migrations. A request only checks the catalog. */
export async function ensurePrefs() {
  const sql = await getSql();
  const rows = await sql.query<{ t: string | null }>(`select to_regclass('public.user_prefs')::text as t`);
  if (!rows[0]?.t) throw new Error("Preferences are not set up.");
}

export function formatTempC(celsius: number, unit: TempUnit): string {
  if (!Number.isFinite(celsius)) return "";
  if (unit === "C") return `${Math.round(celsius)}°C`;
  return `${Math.round((celsius * 9) / 5 + 32)}°F`;
}

export async function tempUnitFor(userId: string): Promise<TempUnit> {
  await ensurePrefs();
  const sql = await getSql();
  const rows = await sql.query<{ temp_unit: string }>(
    `select temp_unit from user_prefs where user_id = $1 limit 1`,
    [userId],
  );
  return rows[0]?.temp_unit === "C" ? "C" : "F";
}

export const getTempUnit = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<TempUnit> => tempUnitFor(context.userId));

export const setTempUnit = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ unit: z.enum(["F", "C"]) }).parse(input))
  .handler(async ({ context, data }): Promise<TempUnit> => {
    await ensurePrefs();
    const sql = await getSql();
    await sql.query(
      `insert into user_prefs (user_id, temp_unit) values ($1, $2)
       on conflict (user_id) do update set temp_unit = excluded.temp_unit`,
      [context.userId, data.unit],
    );
    await noteChange(
      context.userId,
      "settings",
      `{who} set temperature to ${data.unit === "F" ? "Fahrenheit" : "Celsius"}.`,
    );
    return data.unit;
  });
