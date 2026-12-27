import { PALETTE_1, THEME_SLOTS, parsePalette, type Palette, type ThemeSlot } from "./theme.ts";
import { readColorBlind } from "./theme-cvd.ts";

export type UserTheme = {
  slot: ThemeSlot;
  custom: Palette;
  /** Overlay on any palette. Stored in the same JSON as the custom colors. */
  colorBlind: boolean;
};

export type ThemeSql = {
  query: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;
};

function asSlot(v: string): ThemeSlot {
  return (THEME_SLOTS as readonly string[]).includes(v) ? (v as ThemeSlot) : "1";
}

export function themeFromRow(row: { slot: string; custom: string } | undefined): UserTheme {
  if (!row) return { slot: "1", custom: { ...PALETTE_1 }, colorBlind: false };
  let customRaw: unknown = {};
  try {
    customRaw = JSON.parse(row.custom || "{}");
  } catch {
    customRaw = {};
  }
  return { slot: asSlot(row.slot), custom: parsePalette(customRaw), colorBlind: readColorBlind(customRaw) };
}

export function themeCustomJson(custom: Palette, colorBlind: boolean): string {
  return JSON.stringify({ ...parsePalette(custom), colorBlind });
}

export async function loadUserTheme(sql: ThemeSql, userId: string): Promise<UserTheme> {
  const rows = await sql.query<{ slot: string; custom: string }>(
    `select slot, custom from user_theme where user_id = $1 limit 1`,
    [userId],
  );
  return themeFromRow(rows[0]);
}

export async function saveUserTheme(
  sql: ThemeSql,
  userId: string,
  data: { slot: ThemeSlot; custom: Palette; colorBlind: boolean },
): Promise<UserTheme> {
  const custom = parsePalette(data.custom);
  const colorBlind = data.colorBlind === true;
  await sql.query(
    `insert into user_theme (user_id, slot, custom)
     values ($1, $2, $3)
     on conflict (user_id) do update set slot = excluded.slot, custom = excluded.custom`,
    [userId, data.slot, themeCustomJson(custom, colorBlind)],
  );
  return { slot: data.slot, custom, colorBlind };
}
