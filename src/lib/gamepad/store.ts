import { DEFAULT_GAMEPAD_MAP, sanitizeGamepadMap, type GamepadMap } from "./map.ts";

/**
 * Per-person controller prefs. Stored on the existing user_home_prefs.layout
 * jsonb under the key "gamepad". No new column. The homepage validator
 * ignores that key. Saving the homepage keeps it, keeps splitPicks,
 * keeps split window placement, keeps the desktop style, and keeps job favorites
 * (HOME_LAYOUT_WRITE_SQL). Missing or junk
 * data is off, with the standard map.
 */

export type GamepadPrefs = {
  enabled: boolean;
  map: GamepadMap;
};

export const DEFAULT_GAMEPAD_PREFS: GamepadPrefs = {
  enabled: false,
  map: DEFAULT_GAMEPAD_MAP,
};

export function parseGamepadPrefs(raw: unknown): GamepadPrefs {
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    enabled: record.enabled === true,
    map: sanitizeGamepadMap(record.map),
  };
}

export const GAMEPAD_PREFS_READ_SQL =
  `select (layout -> 'gamepad')::text as gamepad from user_home_prefs where user_id = $1 limit 1`;

/** $1 user, $2 layout jsonb used only when the row is new, $3 prefs jsonb. */
export const GAMEPAD_PREFS_WRITE_SQL = `insert into user_home_prefs (user_id, layout, updated_at)
values ($1, jsonb_set($2::jsonb, '{gamepad}', $3::jsonb, true), now())
on conflict (user_id) do update set
  layout = jsonb_set(user_home_prefs.layout, '{gamepad}', $3::jsonb, true),
  updated_at = now()
returning updated_at::text as updated_at`;

/** Homepage save. Gamepad, split-pick counts, split window placement, desktop style, and job favorites already on the row are copied onto the new layout. */
export const HOME_LAYOUT_WRITE_SQL = `insert into user_home_prefs (user_id, layout, updated_at) values ($1, $2::jsonb, now())
on conflict (user_id) do update set
  layout = excluded.layout || case
    when jsonb_exists(user_home_prefs.layout, 'gamepad')
    then jsonb_build_object('gamepad', user_home_prefs.layout -> 'gamepad')
    else '{}'::jsonb
  end || case
    when jsonb_exists(user_home_prefs.layout, 'splitPicks')
    then jsonb_build_object('splitPicks', user_home_prefs.layout -> 'splitPicks')
    else '{}'::jsonb
  end || case
    when jsonb_exists(user_home_prefs.layout, 'splitWindows')
    then jsonb_build_object('splitWindows', user_home_prefs.layout -> 'splitWindows')
    else '{}'::jsonb
  end || case
    when jsonb_exists(user_home_prefs.layout, 'desktop')
    then jsonb_build_object('desktop', user_home_prefs.layout -> 'desktop')
    else '{}'::jsonb
  end || case
    when jsonb_exists(user_home_prefs.layout, 'jobFavorites')
    then jsonb_build_object('jobFavorites', user_home_prefs.layout -> 'jobFavorites')
    else '{}'::jsonb
  end,
  updated_at = now()
returning updated_at::text as updated_at`;
