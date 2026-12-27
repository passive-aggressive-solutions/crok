import { createServerFn } from "@tanstack/react-start";
import { requireCleanUpload } from "@/lib/file-scan";
import { insertAccredLogo, logoBytes } from "@/lib/logo-store";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { assertProposalEditable } from "@/lib/accepted-estimate-lock";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { estimateEditMiddleware, estimateViewMiddleware } from "@/lib/estimate-scope";
import {
  ACCRED_ADMIN_ONLY,
  ACCRED_MAX_LOGOS,
  accredLogoUrl,
  canManageAccred,
  cleanAccredName,
  isPlacement,
  moveInOrder,
  parseLogoIds,
  resolveEstimateAccred,
  validateAccredUpload,
  type AccredDefaults,
  type AccredLogo,
  type AccredPlacement,
  type EstimateAccredOverride,
  type ResolvedAccred,
} from "@/lib/accreditation-core";

// Image bytes live in Postgres only (see logo-store.ts). Nothing here touches the disk.
// The logo table is migrations/0059. The shop index is migrations/0140.

type Row = {
  id: number;
  name: string;
  content_type: string;
  storage_key: string | null;
  sort_order: number;
  is_default: boolean;
};

async function shopOf(userId: string) {
  const { shopIdFor } = await import("@/lib/access");
  return shopIdFor(userId);
}

async function assertManager(userId: string) {
  const { shopAccessFor } = await import("@/lib/access");
  const me = await shopAccessFor(userId);
  if (!canManageAccred(me)) throw new Error(ACCRED_ADMIN_ONLY);
}

async function canManage(userId: string) {
  const { shopAccessFor } = await import("@/lib/access");
  return canManageAccred(await shopAccessFor(userId));
}

async function loadLibrary(shopId: string): Promise<AccredLogo[]> {
  const sql = await getSql();
  const rows = await sql<Row>`
    select id, name, content_type, storage_key, sort_order, is_default
    from accreditation_logos where shop_id = ${shopId}
    order by sort_order, id
  `;
  // Logos are served by /api/accred-logo, not inlined: base64 copies of several 3 MB logos
  // would push this response past the ~4.5 MB function body limit.
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    src: accredLogoUrl(r.id, r.storage_key || String(r.id)),
    sortOrder: Number(r.sort_order) || 0,
    isDefault: Boolean(r.is_default),
  }));
}

/** Bytes for one logo, only when it belongs to the caller's shop. */
export async function loadAccredLogoBytes(userId: string, id: number): Promise<{ contentType: string; buf: Buffer } | null> {
  const shopId = await shopOf(userId);
  const sql = await getSql();
  const rows = await sql<Row & { data: unknown }>`
    select id, name, content_type, storage_key, sort_order, is_default, data
    from accreditation_logos where id = ${id} and shop_id = ${shopId} limit 1
  `;
  const row = rows[0];
  if (!row) return null;
  const buf = await logoBytes("accreditation", row);
  return buf ? { contentType: row.content_type, buf } : null;
}

async function loadDefaults(shopId: string): Promise<AccredDefaults> {
  const sql = await getSql();
  const rows = await sql<{ placement: string }>`
    select placement from accreditation_prefs where shop_id = ${shopId} limit 1
  `;
  return { placement: isPlacement(rows[0]?.placement) ? rows[0].placement : "footer" };
}

export type AccredLibraryView = {
  logos: AccredLogo[];
  defaults: AccredDefaults;
  canManage: boolean;
};

async function libraryView(userId: string): Promise<AccredLibraryView> {
  const shopId = await shopOf(userId);
  const [logos, defaults, manage] = await Promise.all([loadLibrary(shopId), loadDefaults(shopId), canManage(userId)]);
  return { logos, defaults, canManage: manage };
}

export const listAccreditation = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => libraryView(context.userId));

export const uploadAccreditation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    if (typeof FormData !== "undefined" && input instanceof FormData) {
      const file = input.get("file");
      const name = input.get("name");
      if (!(file instanceof Blob)) throw new Error("Select an image");
      return { file, name: typeof name === "string" ? name : "" };
    }
    throw new Error("Select an image");
  })
  .handler(async ({ context, data }) => {
    await assertManager(context.userId);
    const shopId = await shopOf(context.userId);
    const buf = Buffer.from(await data.file.arrayBuffer());
    const type = validateAccredUpload(buf);
    await requireCleanUpload(buf);
    const sql = await getSql();
    const count = await sql<{ n: number; m: number | null }>`
      select count(*)::int as n, max(sort_order) as m from accreditation_logos where shop_id = ${shopId}
    `;
    if ((count[0]?.n ?? 0) >= ACCRED_MAX_LOGOS) throw new Error(`The library holds up to ${ACCRED_MAX_LOGOS} logos.`);
    const name = cleanAccredName(data.name || ("name" in data.file ? String(data.file.name) : ""));
    await insertAccredLogo(sql, {
      shopId,
      name,
      contentType: type,
      sortOrder: (count[0]?.m ?? -1) + 1,
      createdBy: context.userId,
      buf,
    });
    await noteChange(context.userId, "settings", `{who} added accreditation logo ${name}.`);
    return libraryView(context.userId);
  });

export const renameAccreditation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int(), name: z.string() }).parse(input))
  .handler(async ({ context, data }) => {
    await assertManager(context.userId);
    const shopId = await shopOf(context.userId);
    const name = cleanAccredName(data.name);
    const sql = await getSql();
    await sql`update accreditation_logos set name = ${name} where id = ${data.id} and shop_id = ${shopId}`;
    await noteChange(context.userId, "settings", `{who} renamed an accreditation logo to ${name}.`);
    return libraryView(context.userId);
  });

export const moveAccreditation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int(), dir: z.enum(["up", "down"]) }).parse(input))
  .handler(async ({ context, data }) => {
    await assertManager(context.userId);
    const shopId = await shopOf(context.userId);
    const sql = await getSql();
    const rows = await sql<{ id: number }>`
      select id from accreditation_logos where shop_id = ${shopId} order by sort_order, id
    `;
    const next = moveInOrder(rows.map((r) => r.id), data.id, data.dir);
    for (let i = 0; i < next.length; i++) {
      await sql`update accreditation_logos set sort_order = ${i} where id = ${next[i]} and shop_id = ${shopId}`;
    }
    return libraryView(context.userId);
  });

export const deleteAccreditation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int() }).parse(input))
  .handler(async ({ context, data }) => {
    await assertManager(context.userId);
    const shopId = await shopOf(context.userId);
    const sql = await getSql();
    const rows = await sql<Row>`
      select id, name, content_type, storage_key, sort_order, is_default
      from accreditation_logos where id = ${data.id} and shop_id = ${shopId} limit 1
    `;
    const row = rows[0];
    if (!row) throw new Error("Logo not found");
    await sql`delete from accreditation_logos where id = ${row.id} and shop_id = ${shopId}`;
    await noteChange(context.userId, "settings", `{who} removed accreditation logo ${row.name}.`);
    return libraryView(context.userId);
  });

export const setAccreditationDefaults = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ defaultIds: z.array(z.number().int()), placement: z.enum(["header", "footer"]) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await assertManager(context.userId);
    const shopId = await shopOf(context.userId);
    const sql = await getSql();
    await sql`update accreditation_logos set is_default = false where shop_id = ${shopId}`;
    for (const id of data.defaultIds) {
      await sql`update accreditation_logos set is_default = true where id = ${id} and shop_id = ${shopId}`;
    }
    await sql`
      insert into accreditation_prefs (shop_id, placement, updated_at)
      values (${shopId}, ${data.placement}, now())
      on conflict (shop_id) do update set placement = excluded.placement, updated_at = now()
    `;
    await noteChange(context.userId, "settings", `{who} saved accreditation logo defaults.`);
    return libraryView(context.userId);
  });

// ---- Per estimate --------------------------------------------------------------------

export type EstimateAccredView = ResolvedAccred & {
  library: AccredLogo[];
  defaults: AccredDefaults;
  override: EstimateAccredOverride;
};

async function projectRow(dataUserId: string, ref: string) {
  const sql = await getSql();
  const trimmed = (() => {
    try {
      return decodeURIComponent(ref).trim();
    } catch {
      return ref.trim();
    }
  })();
  const rows = await sql<{
    id: number;
    number: string;
    status: string;
    bid_state: string | null;
    accred_logo_ids: string | null;
    accred_placement: string | null;
  }>`
    select id, number, status, bid_state, accred_logo_ids, accred_placement
    from projects where user_id = ${dataUserId} and number = ${trimmed} limit 1
  `;
  if (!rows[0]) throw new Error("Estimate not found");
  return rows[0];
}

async function estimateView(dataUserId: string, actorUserId: string, ref: string): Promise<EstimateAccredView> {
  const p = await projectRow(dataUserId, ref);
  const shopId = await shopOf(actorUserId);
  const [library, defaults] = await Promise.all([loadLibrary(shopId), loadDefaults(shopId)]);
  const override: EstimateAccredOverride = {
    logoIds: parseLogoIds(p.accred_logo_ids),
    placement: isPlacement(p.accred_placement) ? p.accred_placement : null,
  };
  return { ...resolveEstimateAccred(library, defaults, override), library, defaults, override };
}

export const getEstimateAccreditation = createServerFn({ method: "GET" })
  .middleware([estimateViewMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string() }).parse(input))
  .handler(async ({ context, data }) => estimateView(context.userId, context.actorUserId, data.ref));

export const setEstimateAccreditation = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: z.string(),
        /** null = follow the admin default picks. */
        logoIds: z.array(z.number().int()).nullable(),
        /** null = follow the admin default placement. */
        placement: z.enum(["header", "footer"]).nullable(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const p = await projectRow(context.userId, data.ref);
    assertProposalEditable(p.status, p.bid_state);
    const ids = data.logoIds ? JSON.stringify([...new Set(data.logoIds)]) : null;
    const placement: AccredPlacement | null = data.placement;
    const sql = await getSql();
    await sql`
      update projects set accred_logo_ids = ${ids}, accred_placement = ${placement}
      where id = ${p.id} and user_id = ${context.userId}
    `;
    await noteChange(
      context.actorUserId,
      "estimate",
      ids === null && placement === null
        ? `{who} reset accreditation logos on estimate ${p.number} to the default.`
        : `{who} changed accreditation logos on estimate ${p.number}.`,
    );
    return estimateView(context.userId, context.actorUserId, data.ref);
  });
