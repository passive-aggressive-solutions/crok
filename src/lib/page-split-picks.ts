import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { defaultLayout } from "@/lib/home-layout";
import { APP_MODULES, normalizeModuleId } from "@/lib/modules";
import {
  SPLIT_PICKS_BUMP_SQL,
  SPLIT_PICKS_READ_SQL,
  SPLIT_WINDOWS_READ_SQL,
  SPLIT_WINDOWS_WRITE_SQL,
  assertSplitPickId,
  assertSplitWindowPlaces,
  parseSplitUsage,
  parseSplitWindowPlaces,
  type SplitUsage,
  type SplitWindowPlace,
} from "@/lib/page-split-core";

/**
 * How often this person opens each module beside the main page.
 * Stored on the existing user_home_prefs.layout JSON under splitPicks,
 * next to the homepage layout and the controller. No new column.
 * The picker reads a browser copy first so opening the list does not wait.
 */

const KNOWN_SPLIT_MODULES = new Set(APP_MODULES.map((mod) => normalizeModuleId(mod.id)));

export async function readSplitPicks(userId: string): Promise<SplitUsage> {
  const sql = await getSql();
  const rows = await sql.query<{ picks: string | null }>(SPLIT_PICKS_READ_SQL, [userId]);
  const text = rows[0]?.picks;
  if (!text) return {};
  try {
    return parseSplitUsage(JSON.parse(text));
  } catch {
    return {};
  }
}

export async function bumpSplitPick(userId: string, id: string): Promise<SplitUsage> {
  const sql = await getSql();
  const rows = await sql.query<{ picks: string | null }>(SPLIT_PICKS_BUMP_SQL, [
    userId,
    JSON.stringify(defaultLayout()),
    id,
    Date.now(),
  ]);
  const text = rows[0]?.picks;
  if (!text) return {};
  try {
    return parseSplitUsage(JSON.parse(text));
  } catch {
    return {};
  }
}

export const getSplitPicks = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<SplitUsage> => readSplitPicks(context.userId));

export const recordSplitPick = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const body = input && typeof input === "object" ? (input as { id?: unknown }).id : input;
    return { id: assertSplitPickId(body, KNOWN_SPLIT_MODULES) };
  })
  .handler(async ({ context, data }): Promise<SplitUsage> => bumpSplitPick(context.userId, data.id));

/**
 * Last window placement for each module this person popped out.
 * Stored on user_home_prefs.layout under splitWindows. No new column.
 */

export async function readSplitWindows(userId: string): Promise<Record<string, SplitWindowPlace>> {
  const sql = await getSql();
  const rows = await sql.query<{ places: string | null }>(SPLIT_WINDOWS_READ_SQL, [userId]);
  const text = rows[0]?.places;
  if (!text) return {};
  try {
    return parseSplitWindowPlaces(JSON.parse(text));
  } catch {
    return {};
  }
}

export async function writeSplitWindows(
  userId: string,
  places: Record<string, SplitWindowPlace>,
): Promise<Record<string, SplitWindowPlace>> {
  const sql = await getSql();
  const clean = assertSplitWindowPlaces(places, KNOWN_SPLIT_MODULES);
  await sql.query(SPLIT_WINDOWS_WRITE_SQL, [userId, JSON.stringify(defaultLayout()), JSON.stringify(clean)]);
  return clean;
}

export const getSplitWindows = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Record<string, SplitWindowPlace>> => readSplitWindows(context.userId));

export const saveSplitWindows = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const body = input && typeof input === "object" ? (input as { places?: unknown }).places : input;
    return { places: assertSplitWindowPlaces(body, KNOWN_SPLIT_MODULES) };
  })
  .handler(async ({ context, data }) => writeSplitWindows(context.userId, data.places));
