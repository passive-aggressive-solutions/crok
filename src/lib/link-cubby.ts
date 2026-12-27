import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import {
  readLinkCubby,
  saveLinkCubbyDrawers,
  saveLinkCubbyPrefs as writeLinkCubbyPrefs,
  type LinkCubbyQuery,
  type LinkCubbyRow,
  type LinkCubbyTheme,
  type LinkCubbyWrite,
} from "@/lib/link-cubby-core";
import { classifyUrl, redactAllTargets } from "@/lib/link-cubby-targets-core";
import { readSaucerPrefsRow, writeSaucerPrefsRow, type SaucerPrefs } from "@/lib/link-cubby-saucer-core";
import { withShopScope } from "@/lib/shop-scope";

function queryOf(sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> }): LinkCubbyQuery {
  return { query: (text, params) => sql.query(text, params) };
}

/** Drawers as this person may see them now. A failed check hides every in-app shortcut. */
async function resolved(userId: string, row: LinkCubbyRow): Promise<LinkCubbyRow> {
  if (!row.drawers.some((d) => d.items.length)) return row;
  try {
    const { resolveForUser } = await import("@/lib/link-cubby-targets.server");
    return { ...row, drawers: await resolveForUser(userId, row.drawers) };
  } catch (err) {
    console.error("[link-cubby] access check failed", err instanceof Error ? err.message : err);
    return { ...row, drawers: redactAllTargets(row.drawers) };
  }
}

export const loadLinkCubby = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<LinkCubbyRow> => {
    const shopId = await shopIdFor(context.userId);
    const row = await withShopScope(shopId, context.userId, async (tx) =>
      readLinkCubby(queryOf(tx), { shopId, userId: context.userId }),
    );
    return resolved(context.userId, row);
  });

export type LinkCubbyOpen =
  | { ok: true; url: string; title: string }
  | { ok: false; access: "no_access" | "gone" };

/** Asked at the moment a shortcut is opened. The address comes from the stored row, not the client. */
export const checkLinkCubbyItem = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ itemId: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/) }).parse(input))
  .handler(async ({ context, data }): Promise<LinkCubbyOpen> => {
    const shopId = await shopIdFor(context.userId);
    const row = await withShopScope(shopId, context.userId, async (tx) =>
      readLinkCubby(queryOf(tx), { shopId, userId: context.userId }),
    );
    const item = row.drawers.flatMap((d) => d.items).find((i) => i.id === data.itemId);
    if (!item) return { ok: false, access: "gone" };
    if (!classifyUrl(item.url)) return { ok: true, url: item.url, title: item.title };
    try {
      const { resolveOne } = await import("@/lib/link-cubby-targets.server");
      const found = await resolveOne(context.userId, item);
      if (found && found.access !== "open") return { ok: false, access: found.access };
      return { ok: true, url: item.url, title: found?.title ?? item.title };
    } catch (err) {
      console.error("[link-cubby] open check failed", err instanceof Error ? err.message : err);
      return { ok: false, access: "no_access" };
    }
  });

const drawersInput = z.object({
  revision: z.number().int().nonnegative(),
  drawers: z.unknown(),
});

export const saveLinkCubby = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => drawersInput.parse(input))
  .handler(async ({ context, data }): Promise<LinkCubbyWrite> => {
    const shopId = await shopIdFor(context.userId);
    return withShopScope(shopId, context.userId, async (tx) =>
      saveLinkCubbyDrawers(queryOf(tx), { shopId, userId: context.userId }, data),
    );
  });

const prefsInput = z.object({
  revision: z.number().int().nonnegative(),
  /** Finishes are retired; old clients may still send one, which is accepted and ignored. */
  theme: z.string().max(20).optional(),
  menuOn: z.boolean().optional(),
});

export const saveLinkCubbyPrefs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => prefsInput.parse(input))
  .handler(async ({ context, data }): Promise<LinkCubbyWrite> => {
    const shopId = await shopIdFor(context.userId);
    const saved = await withShopScope(shopId, context.userId, async (tx) =>
      writeLinkCubbyPrefs(queryOf(tx), { shopId, userId: context.userId }, { revision: data.revision, menuOn: data.menuOn }),
    );
    if (saved.ok) {
      const finish = null;
      const menu = data.menuOn === true ? "on" : data.menuOn === false ? "off" : null;
      const bits = [finish ? `finish ${finish}` : "", menu ? `right-click menu ${menu}` : ""].filter(Boolean).join(" and ");
      if (bits) await noteChange(context.userId, "settings", `{who} set Knapsack ${bits}.`);
    }
    return saved;
  });

export const loadKnapsackPrefs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<SaucerPrefs> => {
    const shopId = await shopIdFor(context.userId);
    return withShopScope(shopId, context.userId, async (tx) => readSaucerPrefsRow(queryOf(tx), { shopId, userId: context.userId }));
  });

export const saveKnapsackPrefs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ prefs: z.unknown() }).parse(input))
  .handler(async ({ context, data }) => {
    const shopId = await shopIdFor(context.userId);
    return withShopScope(shopId, context.userId, async (tx) =>
      writeSaucerPrefsRow(queryOf(tx), { shopId, userId: context.userId }, data.prefs),
    );
  });

export const searchKnapsackPlaces = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ q: z.string().max(60) }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { searchPlacesForUser } = await import("@/lib/link-cubby-targets.server");
      return await searchPlacesForUser(context.userId, data.q);
    } catch (err) {
      console.error("[knapsack] place search failed", err instanceof Error ? err.message : err);
      return [];
    }
  });

export type { LinkCubbyRow, LinkCubbyTheme, LinkCubbyWrite };
