import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { AUDIENCES, NoticeError, loadRoster, personOr, type Query } from "@/lib/audience";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import {
  SEVERITIES,
  activeBanners,
  createBannerFor,
  listBanners,
  listMutes,
  muteBanner,
  unmuteBanner,
  type BannerInput,
} from "@/lib/banners-core";
import { getSql, withTransaction } from "@/lib/db";
import { assertModuleEdit, canEditModule } from "@/lib/module-grant-core";
import { canOpenScreen, screenByNo } from "@/lib/screens";

const SCREEN = 1030;

async function gate(userId: string, screen = true) {
  const me = await shopAccessFor(userId);
  if (screen) {
    const page = screenByNo(SCREEN);
    if (!page || !canOpenScreen(me, page)) throw new Error("This screen is off for your role.");
  }
  const shopId = await shopIdFor(userId);
  const sql = await getSql();
  const q: Query = (text, params) => sql.query(text, params ?? []);
  const roster = await loadRoster(q, shopId);
  const person = personOr(roster, userId, me.role);
  return { shopId, q, roster, person, me };
}

function friendly(err: unknown): never {
  if (err instanceof NoticeError) throw new Error(err.message);
  throw err;
}

export const getBanners = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { shopId, q, roster, me } = await gate(context.userId);
    return { banners: await listBanners(q, shopId), roster, canEdit: canEditModule(me, "banners") };
  });

export const addBanner = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      message: z.string(),
      severity: z.enum(SEVERITIES),
      audience: z.enum(AUDIENCES),
      role: z.string().optional(),
      department: z.string().optional(),
      people: z.array(z.string()).max(500).optional(),
      startsAt: z.string(),
      endsAt: z.string(),
      timesheet: z.boolean(),
      weekStart: z.string().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    const { shopId, roster, person, me } = await gate(context.userId);
    assertModuleEdit(me, "banners", "Banners");
    const known = new Set(roster.map((p) => p.userId));
    const input: BannerInput = { ...data, people: (data.people ?? []).filter((id) => known.has(id)) };
    return withTransaction((tx) =>
      createBannerFor(me, (text, params) => tx.query(text, params ?? []), shopId, context.userId, person.name, input),
    ).catch(friendly);
  });

/** Signed-in strip. Not gated on the Banners screen: a notice still reaches its audience. */
export const getBannerStrip = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { shopId, q, person } = await gate(context.userId, false);
    return activeBanners(q, shopId, context.userId, person);
  });

export const muteNotice = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ kind: z.enum(["sender", "type"]), key: z.string() }))
  .handler(async ({ context, data }) => {
    const { shopId } = await gate(context.userId, false);
    await withTransaction((tx) => muteBanner((text, params) => tx.query(text, params ?? []), shopId, context.userId, data.kind, data.key)).catch(friendly);
    return { ok: true };
  });

export const unmuteNotice = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ kind: z.enum(["sender", "type"]), key: z.string() }))
  .handler(async ({ context, data }) => {
    const { shopId, q } = await gate(context.userId, false);
    await unmuteBanner(q, shopId, context.userId, data.kind, data.key);
    return { ok: true };
  });

export const getBannerMutes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { shopId, q } = await gate(context.userId, false);
    return listMutes(q, shopId, context.userId);
  });
