import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { defaultLayout } from "@/lib/home-layout";
import {
  DEFAULT_GAMEPAD_PREFS,
  GAMEPAD_PREFS_READ_SQL,
  GAMEPAD_PREFS_WRITE_SQL,
  parseGamepadPrefs,
  type GamepadPrefs,
} from "@/lib/gamepad/store";

async function readPrefs(userId: string): Promise<GamepadPrefs> {
  const sql = await getSql();
  const rows = await sql.query<{ gamepad: string | null }>(GAMEPAD_PREFS_READ_SQL, [userId]);
  const text = rows[0]?.gamepad;
  if (!text) return { ...DEFAULT_GAMEPAD_PREFS, map: { ...DEFAULT_GAMEPAD_PREFS.map } };
  try {
    return parseGamepadPrefs(JSON.parse(text));
  } catch {
    return { ...DEFAULT_GAMEPAD_PREFS, map: { ...DEFAULT_GAMEPAD_PREFS.map } };
  }
}

/** This person's controller. Off until they turn it on. */
export const getGamepadPrefs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<GamepadPrefs> => readPrefs(context.userId));

export const setGamepadPrefs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      enabled: z.boolean(),
      map: z.record(z.string(), z.number()).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }): Promise<GamepadPrefs> => {
    const current = await readPrefs(context.userId);
    const prefs = parseGamepadPrefs({ enabled: data.enabled, map: data.map ?? current.map });
    const sql = await getSql();
    const existing = await sql.query<{ layout: string | null }>(
      `select layout::text as layout from user_home_prefs where user_id = $1 limit 1`,
      [context.userId],
    );
    const layout = existing[0]?.layout ?? JSON.stringify(defaultLayout());
    await sql.query(GAMEPAD_PREFS_WRITE_SQL, [context.userId, layout, JSON.stringify(prefs)]);
    return prefs;
  });
