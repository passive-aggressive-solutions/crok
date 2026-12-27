import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { defaultLayout } from "@/lib/home-layout";
import { MODULE_REGISTRY } from "@/lib/modules";
import {
  DESKTOP_COMPANY_DEFAULT,
  DESKTOP_COMPANY_MODULE_ID,
  DESKTOP_COMPANY_READ_SQL,
  DESKTOP_PREFS_READ_SQL,
  DESKTOP_PREFS_WRITE_SQL,
  desktopStyleForAccount,
  explicitDesktopStyle,
  parseActiveWorkspace,
  parseCompanyDesktopVolume,
  parseDesktopPrefs,
  parseLaunchers,
  parseWorkspaces,
  sanitizeFavoriteId,
  type DeskLauncher,
  type DesktopPrefs,
  type DesktopStyle,
} from "@/lib/desktop-style";

const KNOWN_MODULES = new Set(MODULE_REGISTRY.map((mod) => mod.id));

export type DesktopDesk = {
  style: DesktopStyle;
  favorites: string[];
  office: string;
  zone: string;
  workspaces: DesktopPrefs["workspaces"];
  active: string;
  launchers: DeskLauncher[];
};

function knownFavorites(ids: readonly string[]): string[] {
  const out: string[] = [];
  for (const id of ids) {
    if (!KNOWN_MODULES.has(id) || out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

function knownLaunchers(list: readonly DeskLauncher[]): DeskLauncher[] {
  return list.filter((item) => KNOWN_MODULES.has(item.moduleId));
}

async function readCompanyDefault(): Promise<{ style: DesktopStyle; since: string | null }> {
  try {
    const sql = await getSql();
    const rows = await sql.query<{ volume: string | null }>(DESKTOP_COMPANY_READ_SQL, [DESKTOP_COMPANY_MODULE_ID]);
    return parseCompanyDesktopVolume(rows[0]?.volume ?? "");
  } catch {
    return { style: "classic", since: null };
  }
}

async function readCreatedAt(userId: string): Promise<string | null> {
  try {
    const sql = await getSql();
    const rows = await sql.query<{ created_at: string | null }>(
      `select "createdAt"::text as created_at from "user" where id = $1 limit 1`,
      [userId],
    );
    return rows[0]?.created_at ?? null;
  } catch {
    return null;
  }
}

async function writePrefs(userId: string, prefs: DesktopPrefs): Promise<void> {
  const sql = await getSql();
  const existing = await sql.query<{ layout: string | null }>(
    `select layout::text as layout from user_home_prefs where user_id = $1 limit 1`,
    [userId],
  );
  const layout = existing[0]?.layout ?? JSON.stringify(defaultLayout());
  await sql.query(DESKTOP_PREFS_WRITE_SQL, [userId, layout, JSON.stringify(prefs)]);
}

/**
 * A saved style wins. Someone who joined after the company default was set,
 * and has not chosen, gets that style written once so a later change does not move them.
 */
async function readStored(userId: string): Promise<DesktopPrefs> {
  const sql = await getSql();
  const rows = await sql.query<{ desktop: string | null }>(DESKTOP_PREFS_READ_SQL, [userId]);
  const text = rows[0]?.desktop;
  let raw: unknown = null;
  if (text) {
    try {
      raw = JSON.parse(text);
    } catch {
      raw = null;
    }
  }
  const prefs = parseDesktopPrefs(raw, DESKTOP_COMPANY_DEFAULT);
  const storedStyle = explicitDesktopStyle(raw);
  const company = await readCompanyDefault();
  const style = desktopStyleForAccount({
    storedStyle,
    createdAt: await readCreatedAt(userId),
    companyStyle: company.style,
    companySince: company.since,
  });
  const next: DesktopPrefs = {
    ...prefs,
    style,
    favorites: knownFavorites(prefs.favorites),
    launchers: knownLaunchers(prefs.launchers),
  };
  if (storedStyle == null && style === "mint") {
    try {
      await writePrefs(userId, next);
    } catch {
      /* the next save still writes the style they are using */
    }
  }
  return next;
}

/**
 * Home office, or the shop's main office when no home office is set.
 * A missing table leaves the tray with the person's name and the device clock.
 */
async function readDeskPlace(userId: string): Promise<{ office: string; zone: string }> {
  try {
    const sql = await getSql();
    const home = await sql.query<{ office: string | null; zone: string | null }>(
      `select o.name as office, o.time_zone as zone
       from employees e
       left join office_locations o on o.id = e.home_office_id and o.shop_id = e.shop_id
       where e.user_id = $1
       order by e.id
       limit 1`,
      [userId],
    );
    const row = home[0];
    if (row?.office) return { office: row.office, zone: row.zone || "" };
    const { shopIdFor } = await import("@/lib/access");
    const shopId = await shopIdFor(userId);
    const main = await sql.query<{ office: string; zone: string }>(
      `select name as office, time_zone as zone
       from office_locations
       where shop_id = $1 and is_main and active
       order by id
       limit 1`,
      [shopId],
    );
    return { office: main[0]?.office || "", zone: main[0]?.zone || "" };
  } catch {
    return { office: "", zone: "" };
  }
}

async function toDesk(userId: string, prefs: DesktopPrefs): Promise<DesktopDesk> {
  const place = await readDeskPlace(userId);
  return {
    style: prefs.style,
    favorites: prefs.favorites,
    office: place.office,
    zone: place.zone,
    workspaces: prefs.workspaces,
    active: prefs.active,
    launchers: prefs.launchers,
  };
}

export const getDesktopPrefs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<DesktopDesk> => toDesk(context.userId, await readStored(context.userId)));

export const setDesktopPrefs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        style: z.enum(["classic", "mint", "illustrated"]).optional(),
        favorites: z.array(z.string().max(40)).max(8).optional(),
        workspaces: z.array(z.unknown()).max(8).optional(),
        active: z.string().max(8).optional(),
        launchers: z.array(z.unknown()).max(32).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }): Promise<DesktopDesk> => {
    const current = await readStored(context.userId);
    const favorites = data.favorites
      ? knownFavorites(data.favorites.map((id) => sanitizeFavoriteId(id)).filter((id): id is string => Boolean(id)))
      : current.favorites;
    const workspaces = data.workspaces ? parseWorkspaces(data.workspaces) : current.workspaces;
    const launchers = data.launchers ? knownLaunchers(parseLaunchers(data.launchers)) : current.launchers;
    const next: DesktopPrefs = {
      style: data.style ?? current.style,
      favorites,
      workspaces,
      active: data.active ? parseActiveWorkspace(data.active, workspaces) : parseActiveWorkspace(current.active, workspaces),
      launchers,
    };
    await writePrefs(context.userId, next);
    return toDesk(context.userId, next);
  });
