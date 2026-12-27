import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { parseMenuPinPayload, parsePinPayload, sanitizePins } from "@/lib/nav-rail";
import { ensurePrefs } from "@/lib/user-prefs";

export type NavPinRecord = { ids: string[] | null; saved: boolean };
export type MenuPinRecord = { pinned: boolean | null; saved: boolean };

/** Same preference row as temperature. Migrations own the columns. */
export async function ensureNavPins() {
  await ensurePrefs();
}

export async function readNavPinsFor(userId: string): Promise<NavPinRecord> {
  await ensureNavPins();
  const sql = await getSql();
  const rows = await sql.query<{ pinned_modules: string | null }>(
    `select pinned_modules from user_prefs where user_id = $1 limit 1`,
    [userId],
  );
  const raw = rows[0]?.pinned_modules;
  if (raw == null) return { ids: null, saved: false };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return { ids: null, saved: false };
    return { ids: sanitizePins(parsed.filter((id): id is string => typeof id === "string")), saved: true };
  } catch {
    return { ids: null, saved: false };
  }
}

export async function writeNavPinsFor(userId: string, ids: string[]): Promise<NavPinRecord> {
  await ensureNavPins();
  const clean = sanitizePins(ids);
  const sql = await getSql();
  await sql.query(
    `insert into user_prefs (user_id, temp_unit, pinned_modules) values ($1, 'F', $2)
     on conflict (user_id) do update set pinned_modules = excluded.pinned_modules`,
    [userId, JSON.stringify(clean)],
  );
  return { ids: clean, saved: true };
}

export const getNavPins = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<NavPinRecord> => readNavPinsFor(context.userId));

export const setNavPins = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => ({ ids: parsePinPayload(input) }))
  .handler(async ({ context, data }): Promise<NavPinRecord> => writeNavPinsFor(context.userId, data.ids));

function menuPinFromDb(value: unknown): boolean | null {
  if (value === true || value === "t" || value === "true" || value === "1") return true;
  if (value === false || value === "f" || value === "false" || value === "0") return false;
  return null;
}

/** Whether this person keeps the left menu open. Same user_prefs row as the module pins. */
export async function readMenuPinFor(userId: string): Promise<MenuPinRecord> {
  await ensureNavPins();
  const sql = await getSql();
  const rows = await sql.query<{ menu_pinned: boolean | null }>(
    `select menu_pinned from user_prefs where user_id = $1 limit 1`,
    [userId],
  );
  if (!rows.length) return { pinned: null, saved: false };
  const pinned = menuPinFromDb(rows[0]?.menu_pinned);
  if (pinned == null) return { pinned: null, saved: false };
  return { pinned, saved: true };
}

export async function writeMenuPinFor(userId: string, pinned: boolean): Promise<MenuPinRecord> {
  await ensureNavPins();
  const sql = await getSql();
  await sql.query(
    `insert into user_prefs (user_id, temp_unit, menu_pinned) values ($1, 'F', $2)
     on conflict (user_id) do update set menu_pinned = excluded.menu_pinned`,
    [userId, pinned],
  );
  return { pinned, saved: true };
}

export const getMenuPin = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<MenuPinRecord> => readMenuPinFor(context.userId));

export const setMenuPin = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => ({ pinned: parseMenuPinPayload(input) }))
  .handler(async ({ context, data }): Promise<MenuPinRecord> => writeMenuPinFor(context.userId, data.pinned));
