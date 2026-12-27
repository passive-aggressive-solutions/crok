import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { noteChange } from "@/lib/changelog";
import { THEME_SLOTS, parsePalette } from "@/lib/theme";
import { loadUserTheme, saveUserTheme, type UserTheme } from "@/lib/theme-prefs";

export type { UserTheme } from "@/lib/theme-prefs";

async function ensureTheme() {
  await getSql();
}

export const getUserTheme = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<UserTheme> => {
    await ensureTheme();
    const sql = await getSql();
    return loadUserTheme(sql, context.userId);
  });

export const setUserTheme = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      slot: z.enum(THEME_SLOTS),
      custom: z.record(z.string(), z.string()).optional(),
      colorBlind: z.boolean().optional(),
    }),
  )
  .handler(async ({ context, data }): Promise<UserTheme> => {
    await ensureTheme();
    const sql = await getSql();
    const existing = await loadUserTheme(sql, context.userId);
    const saved = await saveUserTheme(sql, context.userId, {
      slot: data.slot,
      custom: parsePalette(data.custom ?? existing.custom),
      colorBlind: data.colorBlind ?? existing.colorBlind,
    });
    await noteChange(context.userId, "settings", `{who} changed the desk colors.`);
    return saved;
  });
