import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { crokpitMiddleware } from "@/lib/crokpit";
import { getSql } from "@/lib/db";
import { refreshOwners } from "@/lib/owner-store";
import {
  createShowcaseLink,
  listShowcaseLinks,
  revokeShowcaseLink,
  type ShowcaseLinkView,
} from "@/lib/showcase-core";

async function ownerContext(userId: string) {
  await refreshOwners();
  const sql = await getSql();
  const rows = await sql.query<{ email: string }>(
    `select coalesce(email, '') as email from "user" where id = $1`,
    [userId],
  );
  const { dbShowcaseStore } = await import("@/lib/showcase.server");
  return { email: rows[0]?.email ?? "", store: dbShowcaseStore(), now: new Date() };
}

function unwrap<T>(result: { ok: true; data: T } | { ok: false; status: number; error: string }): T {
  if (!result.ok) throw new Error(result.status === 403 ? "Forbidden (403)" : result.error);
  return result.data;
}

/** Current session's showcase banner info (null for normal users). */
export const getShowcaseBanner = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ active: boolean; shopId: string; shopName: string; label: string } | null> => {
    const { showcaseSessionForUser } = await import("@/lib/showcase.server");
    const state = await showcaseSessionForUser(context.userId);
    if (state.kind !== "active") return null;
    const sql = await getSql();
    const rows = await sql.query<{ name: string }>(
      `select name from company where shop_id = $1 limit 1`,
      [state.shopId],
    );
    return {
      active: true,
      shopId: state.shopId,
      shopName: rows[0]?.name ?? state.shopId,
      label: state.label,
    };
  });

/** List all showcase links (software-owner only). */
export const showcaseLinkList = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .handler(async ({ context }): Promise<ShowcaseLinkView[]> => {
    const c = await ownerContext(context.userId);
    return unwrap(await listShowcaseLinks(c.store, c.email, c.now));
  });

/** List companies available as showcase targets (software-owner only). */
export const showcaseCompanyOptions = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .handler(async ({ context }): Promise<{ shopId: string; name: string }[]> => {
    const c = await ownerContext(context.userId);
    const { isOwnerEmail } = await import("@/lib/shop");
    if (!isOwnerEmail(c.email)) throw new Error("Forbidden (403)");
    const sql = await getSql();
    const rows = await sql.query<{ shop_id: string; name: string }>(
      `select shop_id, name from company where length(trim(coalesce(shop_id, ''))) > 0 order by shop_id asc`,
    );
    return rows.map((r) => ({ shopId: r.shop_id, name: r.name }));
  });

/** Create a new per-company showcase link (software-owner only). Returns the raw path once. */
export const showcaseLinkCreate = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator((input: unknown) =>
    z
      .object({
        shopId: z.string().min(1).max(40),
        label: z.string().max(120).optional(),
        hours: z.number().min(1).max(24 * 90).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const c = await ownerContext(context.userId);
    return unwrap(await createShowcaseLink(c.store, c.email, data, c.now));
  });

/** Revoke a showcase link immediately (software-owner only). */
export const showcaseLinkRevoke = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator((input: unknown) => z.object({ id: z.string().min(1).max(20) }).parse(input))
  .handler(async ({ context, data }) => {
    const c = await ownerContext(context.userId);
    return unwrap(await revokeShowcaseLink(c.store, c.email, data.id, c.now));
  });
